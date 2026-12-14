import {
  EnvironmentInjector,
  createEnvironmentInjector,
  provideZonelessChangeDetection,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import {
  FakeChannelHub,
  HubSyncService,
  createTestGameSet,
  createTestPlayers,
} from '../testing/sync-test-harness';
import { BuzzerService } from './buzzer.service';
import { GameStateService } from './game-state.service';
import {
  BOARD_TIMEOUT_MS,
  HEARTBEAT_INTERVAL_MS,
  HOST_HELLO_WAIT_MS,
  HostLock,
  HostSessionService,
  PRIMARY_TIMEOUT_MS,
  UNDO_STORAGE_KEY,
} from './host-session.service';
import { ResponseTimerService } from './response-timer.service';
import { STATE_STORAGE_KEY, SyncService } from './sync.service';

/** One shared lock, like the Web Locks manager shared by same-origin windows. */
class FakeLockManager {
  private holder: { onLost: () => void } | null = null;

  create(): HostLock {
    const manager = this;
    let mine: { onLost: () => void } | null = null;
    return {
      supported: true,
      async acquire(options: { steal: boolean; onLost: () => void }): Promise<boolean> {
        if (manager.holder && !options.steal) return false;
        const previous = manager.holder;
        mine = { onLost: options.onLost };
        manager.holder = mine;
        previous?.onLost();
        return true;
      },
      release(): void {
        if (manager.holder === mine) manager.holder = null;
        mine = null;
      },
    };
  }
}

const UNSUPPORTED_LOCK: HostLock = {
  supported: false,
  acquire: async () => false,
  release: () => undefined,
};

interface HostWindow {
  injector: EnvironmentInjector;
  session: HostSessionService;
  game: GameStateService;
  sync: HubSyncService;
}

describe('HostSessionService', () => {
  let hub: FakeChannelHub;
  let locks: FakeLockManager;
  let windows: HostWindow[];

  function openHost(lock: HostLock = locks.create()): HostWindow {
    const sync = new HubSyncService(hub);
    const injector = createEnvironmentInjector(
      [
        GameStateService,
        BuzzerService,
        ResponseTimerService,
        HostSessionService,
        { provide: SyncService, useValue: sync },
        { provide: HostLock, useValue: lock },
      ],
      TestBed.inject(EnvironmentInjector),
    );
    const host: HostWindow = {
      injector,
      session: injector.get(HostSessionService),
      game: injector.get(GameStateService),
      sync,
    };
    windows.push(host);
    return host;
  }

  function closeHost(host: HostWindow): void {
    host.session.stop();
    host.injector.destroy();
    windows = windows.filter(item => item !== host);
  }

  /** A board window, reduced to its sync endpoint. */
  function openBoard(): HubSyncService {
    const board = new HubSyncService(hub);
    board.initialize('board');
    return board;
  }

  /** Play a little so there is a saved game with undo history. */
  async function playSavedGame(): Promise<{ sessionId: string; rev: number }> {
    const host = openHost();
    await host.session.start();
    host.game.initializeGame(createTestPlayers(), createTestGameSet());
    host.game.selectClue('r1-category-0', 'r1-clue-0-0');
    host.game.registerBuzz('p1', Date.now(), 'host');
    host.game.ruleCorrect();
    const { sessionId, rev } = host.game.getCurrentState();
    closeHost(host);
    return { sessionId, rev };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    hub = new FakeChannelHub();
    locks = new FakeLockManager();
    windows = [];
  });

  afterEach(() => {
    for (const host of [...windows]) closeHost(host);
    TestBed.resetTestingModule();
    vi.useRealTimers();
    localStorage.clear();
  });

  describe('a first host with nothing saved', () => {
    it('becomes primary and authoritative without an offer', async () => {
      const host = openHost();
      expect(host.session.role()).toBe('pending');

      await host.session.start();

      expect(host.session.role()).toBe('primary');
      expect(host.session.resumeOffer()).toBeNull();
      expect(host.game.getAuthority()).toBe('authoritative');
      expect(hub.types()).toContain('HOST_CLAIM');
    });

    it('persists and broadcasts commits', async () => {
      const host = openHost();
      await host.session.start();
      host.game.initializeGame(createTestPlayers(), createTestGameSet());

      const persisted = host.sync.readPersistedState()!;
      expect(persisted.sessionId).toBe(host.game.getCurrentState().sessionId);
      expect(persisted.rev).toBe(host.game.getCurrentState().rev);
      expect(localStorage.getItem(UNDO_STORAGE_KEY)).not.toBeNull();
    });

    it('does not offer to resume a saved state with no game and no players', async () => {
      const first = openHost();
      await first.session.start();
      first.game.updateRules({ responseTimeoutSeconds: 3 });
      expect(first.sync.readPersistedState()).not.toBeNull();
      closeHost(first);

      const second = openHost();
      await second.session.start();
      expect(second.session.resumeOffer()).toBeNull();
      expect(second.game.getAuthority()).toBe('authoritative');
    });

    it('answers a board that asks for state', async () => {
      const host = openHost();
      await host.session.start();
      host.game.initializeGame(createTestPlayers(), createTestGameSet());
      const board = openBoard();
      const before = hub.count('STATE_SYNC');

      board.requestStateSync('board-1');

      expect(hub.count('STATE_SYNC')).toBe(before + 1);
      board.destroy();
    });
  });

  describe('resume', () => {
    it('offers the saved game with a summary', async () => {
      await playSavedGame();
      const host = openHost();
      await host.session.start();

      expect(host.session.role()).toBe('primary');
      expect(host.session.resumeOffer()).toEqual({
        savedAt: Date.now(),
        title: 'Deterministic Game',
        phase: 'round1',
        players: [
          { name: 'Ada', score: 200 },
          { name: 'Grace', score: 0 },
        ],
        playedCount: 1,
      });
    });

    it('offers a saved setup that only has players', async () => {
      const first = openHost();
      await first.session.start();
      first.game.addPlayer({ name: 'Ada', score: 0, buzzerKey: 'A', color: '#3b82f6' });
      closeHost(first);

      const second = openHost();
      await second.session.start();
      expect(second.session.resumeOffer()).toMatchObject({
        title: '',
        phase: 'setup',
        players: [{ name: 'Ada', score: 0 }],
        playedCount: 0,
      });
    });

    it('writes and broadcasts nothing before a choice, and ignores board requests', async () => {
      await playSavedGame();
      const stateBefore = localStorage.getItem(STATE_STORAGE_KEY);
      const undoBefore = localStorage.getItem(UNDO_STORAGE_KEY);
      const host = openHost();
      await host.session.start();
      const board = openBoard();
      const syncsBefore = hub.count('STATE_SYNC');
      const beatsBefore = hub.count('HOST_HEARTBEAT');

      expect(host.game.getAuthority()).toBe('suspended');
      host.game.updateRules({ responseTimeoutSeconds: 3 });
      host.game.addPlayer({ name: 'Stray', score: 0, buzzerKey: 'Z', color: '#000000' });
      board.requestStateSync('board-1');
      vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 3);

      expect(localStorage.getItem(STATE_STORAGE_KEY)).toBe(stateBefore);
      expect(localStorage.getItem(UNDO_STORAGE_KEY)).toBe(undoBefore);
      expect(hub.count('STATE_SYNC')).toBe(syncsBefore);
      expect(hub.count('HOST_HEARTBEAT')).toBe(beatsBefore);
      board.destroy();
    });

    it('resume restores the state and its undo history, then broadcasts', async () => {
      const saved = await playSavedGame();
      const host = openHost();
      await host.session.start();
      const syncsBefore = hub.count('STATE_SYNC');

      host.session.resume();

      const state = host.game.getCurrentState();
      expect(host.session.resumeOffer()).toBeNull();
      expect(host.game.getAuthority()).toBe('authoritative');
      expect(state.sessionId).toBe(saved.sessionId);
      expect(state.rev).toBe(saved.rev);
      expect(state.players[0].score).toBe(200);
      expect(state.usedClueIds.has('r1-clue-0-0')).toBe(true);
      expect(hub.count('STATE_SYNC')).toBe(syncsBefore + 1);

      expect(host.game.undoLabel()).toBe('Correct – Ada +$200');
      expect(host.game.undo()).toBe(true);
      const undone = host.game.getCurrentState();
      expect(undone.players[0].score).toBe(0);
      expect(undone.activeClue?.clue.id).toBe('r1-clue-0-0');
      expect(undone.lockedPlayerId).toBe('p1');
      expect(undone.createdAt).toBeInstanceOf(Date);
    });

    it('resumes with an empty undo stack when the saved history does not match', async () => {
      const saved = await playSavedGame();
      localStorage.setItem(
        UNDO_STORAGE_KEY,
        JSON.stringify({ sessionId: saved.sessionId, rev: saved.rev - 1, frames: [{}] }),
      );
      const host = openHost();
      await host.session.start();
      host.session.resume();

      expect(host.game.getCurrentState().players[0].score).toBe(200);
      expect(host.game.canUndo()).toBe(false);
    });

    it('fresh discards the saved game and its undo history', async () => {
      const saved = await playSavedGame();
      const host = openHost();
      await host.session.start();

      host.session.startFresh();

      expect(host.session.resumeOffer()).toBeNull();
      expect(host.game.getAuthority()).toBe('authoritative');
      expect(host.game.getCurrentState().gameSet).toBeNull();
      const persisted = host.sync.readPersistedState();
      expect(persisted?.sessionId).not.toBe(saved.sessionId);
      expect(persisted?.gameSet ?? null).toBeNull();
      expect(persisted?.players ?? []).toEqual([]);
      const undo = JSON.parse(localStorage.getItem(UNDO_STORAGE_KEY) ?? '{"frames":[]}');
      expect(undo.sessionId).not.toBe(saved.sessionId);
      expect(undo.frames).toEqual([]);

      // Nothing left to offer on the next load.
      closeHost(host);
      const next = openHost();
      await next.session.start();
      expect(next.session.resumeOffer()).toBeNull();
    });
  });

  describe('two host windows', () => {
    it('makes the second host a read-only observer that mirrors the first', async () => {
      const first = openHost();
      await first.session.start();
      first.game.initializeGame(createTestPlayers(), createTestGameSet());
      const second = openHost();
      await second.session.start();

      expect(first.session.role()).toBe('primary');
      expect(second.session.role()).toBe('observer');
      expect(second.session.resumeOffer()).toBeNull();
      expect(second.game.readOnly()).toBe(true);
      expect(second.game.getCurrentState().sessionId).toBe(first.game.getCurrentState().sessionId);

      const before = second.game.getCurrentState();
      second.game.adjustScore('p1', 999);
      expect(second.game.getCurrentState()).toBe(before);

      first.game.adjustScore('p1', 400);
      expect(second.game.getCurrentState().players[0].score).toBe(400);
      expect(second.game.getCurrentState().rev).toBe(first.game.getCurrentState().rev);
    });

    it('takeover makes the observer primary and demotes the first host', async () => {
      const first = openHost();
      await first.session.start();
      first.game.initializeGame(createTestPlayers(), createTestGameSet());
      first.game.adjustScore('p1', 400);
      const second = openHost();
      await second.session.start();

      await second.session.takeOver();

      expect(second.session.role()).toBe('primary');
      expect(second.game.getAuthority()).toBe('authoritative');
      expect(first.session.role()).toBe('observer');
      expect(first.game.readOnly()).toBe(true);
      expect(second.game.getCurrentState().players[0].score).toBe(400);
      expect(second.game.undoLabel()).toBe('Adjust – Ada +$400');

      // The new primary drives the game; the demoted host follows and cannot write.
      second.game.adjustScore('p2', 600);
      expect(first.game.getCurrentState().players[1].score).toBe(600);
      const before = first.game.getCurrentState();
      first.game.adjustScore('p1', 1);
      expect(first.game.getCurrentState()).toBe(before);
      expect(first.sync.readPersistedState()!.players[1].score).toBe(600);
    });

    it('takeOver does nothing for a primary', async () => {
      const first = openHost();
      await first.session.start();
      const claims = hub.count('HOST_CLAIM');
      await first.session.takeOver();
      expect(first.session.role()).toBe('primary');
      expect(hub.count('HOST_CLAIM')).toBe(claims);
    });

    it('without Web Locks, a hello that hears a claim makes the newcomer an observer', async () => {
      const first = openHost(UNSUPPORTED_LOCK);
      const firstStart = first.session.start();
      await vi.advanceTimersByTimeAsync(HOST_HELLO_WAIT_MS);
      await firstStart;
      expect(first.session.role()).toBe('primary');

      const second = openHost(UNSUPPORTED_LOCK);
      const secondStart = second.session.start();
      expect(second.session.role()).toBe('pending');
      await vi.advanceTimersByTimeAsync(HOST_HELLO_WAIT_MS);
      await secondStart;

      expect(second.session.role()).toBe('observer');
      expect(first.session.role()).toBe('primary');

      await second.session.takeOver();
      expect(second.session.role()).toBe('primary');
      expect(first.session.role()).toBe('observer');
    });
  });

  describe('board presence', () => {
    it('is connected while heartbeats arrive and drops 5 s after they stop', async () => {
      const host = openHost();
      await host.session.start();
      const board = openBoard();
      expect(host.session.boardConnected()).toBe(false);

      board.sendHeartbeat(0, { boardInstanceId: 'b1', visible: true });
      expect(host.session.boardConnected()).toBe(true);
      expect(host.session.boardCount()).toBe(1);

      vi.advanceTimersByTime(4000);
      expect(host.session.boardConnected()).toBe(true);
      board.sendHeartbeat(0, { boardInstanceId: 'b1', visible: true });
      vi.advanceTimersByTime(4000);
      expect(host.session.boardConnected()).toBe(true);

      vi.advanceTimersByTime(BOARD_TIMEOUT_MS);
      expect(host.session.boardConnected()).toBe(false);
      expect(host.session.boardCount()).toBe(0);
      board.destroy();
    });

    it('counts boards and removes one as soon as it says it is closing', async () => {
      const host = openHost();
      await host.session.start();
      const board = openBoard();

      board.sendHeartbeat(0, { boardInstanceId: 'b1', visible: true });
      board.sendHeartbeat(0, { boardInstanceId: 'b2', visible: false });
      expect(host.session.boardCount()).toBe(2);

      board.sendBoardClosing('b1');
      expect(host.session.boardCount()).toBe(1);
      board.sendBoardClosing('b2');
      expect(host.session.boardConnected()).toBe(false);
      board.destroy();
    });

    it('ignores a late heartbeat from a board that already said it is closing', async () => {
      const host = openHost();
      await host.session.start();
      const board = openBoard();

      board.sendHeartbeat(0, { boardInstanceId: 'b1', visible: true });
      board.sendBoardClosing('b1');
      board.sendHeartbeat(0, { boardInstanceId: 'b1', visible: false });
      expect(host.session.boardConnected()).toBe(false);

      board.sendHeartbeat(0, { boardInstanceId: 'b2', visible: true });
      expect(host.session.boardCount()).toBe(1);
      board.destroy();
    });

    it('sends a host heartbeat with the current revision every 2 s', async () => {
      const host = openHost();
      await host.session.start();
      host.game.initializeGame(createTestPlayers(), createTestGameSet());
      const board = openBoard();
      const beats: { hostId: string; rev: number }[] = [];
      board.onHostHeartbeat().subscribe(beat => beats.push(beat));

      vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 2);

      expect(beats).toHaveLength(2);
      expect(beats[0]).toMatchObject({
        hostId: host.sync.hostId,
        rev: host.game.getCurrentState().rev,
      });
      board.destroy();
    });
  });

  describe('buzz input', () => {
    async function hostWithOpenClue(): Promise<HostWindow> {
      const host = openHost();
      await host.session.start();
      host.game.initializeGame(createTestPlayers(), createTestGameSet());
      host.game.selectClue('r1-category-0', 'r1-clue-0-0');
      return host;
    }

    it('registers a key pressed in the host window', async () => {
      const host = await hostWithOpenClue();
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true }));
      expect(host.game.getCurrentState().lockedPlayerId).toBe('p2');
    });

    it('ignores a buzzer key typed into a text field', async () => {
      const host = await hostWithOpenClue();
      const input = document.createElement('input');
      document.body.appendChild(input);
      const event = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
      input.dispatchEvent(event);
      input.remove();

      expect(host.game.getCurrentState().buzzLocked).toBe(false);
      expect(event.defaultPrevented).toBe(false);
    });

    it('re-resolves a key forwarded by a board against its own players', async () => {
      const host = await hostWithOpenClue();
      const board = openBoard();

      board.sendBuzzKey('Z', Date.now());
      expect(host.game.getCurrentState().buzzLocked).toBe(false);

      board.sendBuzzKey('A', Date.now());
      expect(host.game.getCurrentState().lockedPlayerId).toBe('p1');
      board.destroy();
    });

    it('flags an expired response timer without ruling', async () => {
      const host = await hostWithOpenClue();
      host.game.registerBuzz('p1', Date.now(), 'host');
      vi.advanceTimersByTime(10_000);

      const state = host.game.getCurrentState();
      expect(state.responseTimer?.expired).toBe(true);
      expect(state.lockedPlayerId).toBe('p1');
      expect(state.ledger).toEqual([]);
    });
  });

  describe('leaving the page', () => {
    function leave(): boolean {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }

    it('warns only while a game is live on the primary host', async () => {
      const host = openHost();
      await host.session.start();
      expect(host.session.isGameLive()).toBe(false);
      expect(leave()).toBe(false);

      host.game.initializeGame(createTestPlayers(), createTestGameSet());
      expect(host.session.isGameLive()).toBe(true);
      expect(leave()).toBe(true);

      host.game.endGame();
      expect(host.session.isGameLive()).toBe(false);
      expect(leave()).toBe(false);
    });

    it('does not warn on an observer or after stop', async () => {
      const first = openHost();
      await first.session.start();
      first.game.initializeGame(createTestPlayers(), createTestGameSet());
      const second = openHost();
      await second.session.start();
      expect(second.session.isGameLive()).toBe(true);

      closeHost(first);
      expect(second.session.role()).toBe('observer');
      expect(leave()).toBe(false);
    });
  });

  it('surfaces a failed save through persistenceFailed', async () => {
    const host = openHost();
    await host.session.start();
    expect(host.session.persistenceFailed()).toBe(false);

    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    host.game.initializeGame(createTestPlayers(), createTestGameSet());
    expect(host.session.persistenceFailed()).toBe(true);
    expect(host.game.getCurrentState().gameSet).not.toBeNull();

    setItem.mockRestore();
    host.game.adjustScore('p1', 100);
    expect(host.session.persistenceFailed()).toBe(false);
  });

  it('stop releases the primary role for the next window', async () => {
    const first = openHost();
    await first.session.start();
    closeHost(first);

    const second = openHost();
    await second.session.start();
    expect(second.session.role()).toBe('primary');
  });
  describe('board focus, media reports and the buzz gate', () => {
    async function liveHost(): Promise<HostWindow> {
      const host = openHost();
      await host.session.start();
      const gameSet = createTestGameSet();
      gameSet.round1.categories[0].clues[0].media = { type: 'audio', url: '/clip.mp3' };
      host.game.initializeGame(createTestPlayers(), gameSet);
      return host;
    }

    it('tracks whether a connected board window has focus', async () => {
      const host = await liveHost();
      const board = openBoard();
      expect(host.session.boardFocused()).toBe(false);

      board.sendHeartbeat(1, { boardInstanceId: 'b1', visible: true, focused: true });
      expect(host.session.boardFocused()).toBe(true);
      board.sendHeartbeat(1, { boardInstanceId: 'b1', visible: true, focused: false });
      expect(host.session.boardFocused()).toBe(false);

      board.sendHeartbeat(1, { boardInstanceId: 'b1', visible: true, focused: true });
      board.sendBoardClosing('b1');
      expect(host.session.boardFocused()).toBe(false);

      // A focused board that goes silent stops counting.
      board.sendHeartbeat(1, { boardInstanceId: 'b2', visible: true, focused: true });
      expect(host.session.boardFocused()).toBe(true);
      vi.advanceTimersByTime(BOARD_TIMEOUT_MS + HEARTBEAT_INTERVAL_MS);
      expect(host.session.boardFocused()).toBe(false);
    });

    it('surfaces a board that could not play media and clears it when it plays or the clue closes', async () => {
      const host = await liveHost();
      const board = openBoard();
      host.game.selectClue('r1-category-0', 'r1-clue-0-0');
      host.game.playClueMedia();
      const startedAt = host.game.getCurrentState().activeClue!.mediaPlayback!.startedAt;

      board.sendBoardMediaStatus('b1', 'other-clue', 'blocked', startedAt);
      expect(host.session.boardMediaIssue()).toBeNull();
      board.sendBoardMediaStatus('b1', 'r1-clue-0-0', 'blocked', startedAt);
      expect(host.session.boardMediaIssue()).toEqual({ clueId: 'r1-clue-0-0', status: 'blocked' });
      board.sendBoardMediaStatus('b1', 'r1-clue-0-0', 'playing', startedAt);
      expect(host.session.boardMediaIssue()).toBeNull();

      board.sendBoardMediaStatus('b1', 'r1-clue-0-0', 'failed', startedAt);
      expect(host.session.boardMediaIssue()?.status).toBe('failed');
      host.game.cancelActiveClue();
      expect(host.session.boardMediaIssue()).toBeNull();
    });

    it('marks the clip finished when a board reports it ended', async () => {
      const host = await liveHost();
      const board = openBoard();
      host.game.selectClue('r1-category-0', 'r1-clue-0-0');
      host.game.playClueMedia();
      const startedAt = host.game.getCurrentState().activeClue!.mediaPlayback!.startedAt;

      board.sendBoardMediaStatus('b1', 'r1-clue-0-0', 'ended', startedAt);
      expect(host.game.getCurrentState().activeClue?.mediaPlayback?.status).toBe('ended');
    });

    it('ignores buzzer keys from the host and the board while the gate is closed', async () => {
      const host = await liveHost();
      const board = openBoard();
      host.game.selectClue('r1-category-0', 'r1-clue-0-1');
      let blocked = true;
      host.session.setBuzzBlocker(() => blocked);

      board.sendBuzzKey('A', Date.now());
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS' }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', bubbles: true }));
      expect(host.game.getCurrentState().buzzLocked).toBe(false);

      blocked = false;
      board.sendBuzzKey('A', Date.now());
      expect(host.game.getCurrentState().lockedPlayerId).toBe('p1');
    });
  });

  describe('an observer whose primary goes away', () => {
    it('flags the primary as lost after it goes silent, and takeover clears it', async () => {
      const first = openHost();
      await first.session.start();
      first.game.initializeGame(createTestPlayers(), createTestGameSet());
      const second = openHost();
      await second.session.start();
      expect(second.session.role()).toBe('observer');

      // While the primary heartbeats, nothing is flagged.
      await vi.advanceTimersByTimeAsync(PRIMARY_TIMEOUT_MS * 3);
      expect(second.session.primaryLost()).toBe(false);

      closeHost(first);
      await vi.advanceTimersByTimeAsync(PRIMARY_TIMEOUT_MS + HEARTBEAT_INTERVAL_MS * 2);
      expect(second.session.primaryLost()).toBe(true);
      // Never promoted silently.
      expect(second.session.role()).toBe('observer');

      await second.session.takeOver();
      expect(second.session.role()).toBe('primary');
      expect(second.session.primaryLost()).toBe(false);
    });

    it('does not flag a silent primary that still holds the lock', async () => {
      const lock = locks.create();
      const first = openHost();
      await first.session.start();
      const observerLock: HostLock = {
        supported: true,
        acquire: options => lock.acquire(options),
        release: () => lock.release(),
        isHeld: async () => true,
      };
      const second = openHost(observerLock);
      await second.session.start();
      expect(second.session.role()).toBe('observer');

      first.sync.setAuthoritative(false); // silent: no heartbeats, no state
      first.game.setAuthority('suspended');
      await vi.advanceTimersByTimeAsync(PRIMARY_TIMEOUT_MS * 3);
      expect(second.session.primaryLost()).toBe(false);
    });
  });
});
