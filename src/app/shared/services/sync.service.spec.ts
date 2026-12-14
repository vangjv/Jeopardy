import { vi } from 'vitest';
import { GameState } from '../models/game-state.model';
import {
  FakeChannelHub,
  HubSyncService,
  createTestGameSet,
  createTestPlayers,
} from '../testing/sync-test-harness';
import { GameStateService } from './game-state.service';
import { BOARD_CLOSING_STORAGE_KEY, STATE_STORAGE_KEY } from './sync.service';

describe('SyncService', () => {
  let hub: FakeChannelHub;
  let host: HubSyncService;
  let board: HubSyncService;
  let game: GameStateService;

  function received(): GameState[] {
    const states: GameState[] = [];
    board.onStateSync().subscribe(state => states.push(state));
    return states;
  }

  beforeEach(() => {
    localStorage.clear();
    hub = new FakeChannelHub();
    host = new HubSyncService(hub);
    board = new HubSyncService(hub);
    host.initialize('host');
    board.initialize('board');
    game = new GameStateService();
    game.initializeGame(createTestPlayers(), createTestGameSet());
  });

  afterEach(() => {
    host.destroy();
    board.destroy();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('does not persist or broadcast state unless authoritative', () => {
    const states = received();
    host.broadcastStateSync(game.getCurrentState());

    expect(states).toEqual([]);
    expect(localStorage.getItem(STATE_STORAGE_KEY)).toBeNull();
    expect(hub.count('STATE_SYNC')).toBe(0);
  });

  it('persists and broadcasts the full state with the host id when authoritative', () => {
    const states = received();
    host.setAuthoritative(true);
    game.adjustScore('p1', 200);
    const state = game.getCurrentState();

    host.broadcastStateSync(state);

    expect(states).toEqual([state]);
    expect(states[0].ledger).toHaveLength(1);
    expect(hub.log[0]).toEqual({
      type: 'STATE_SYNC',
      payload: { gameState: state, hostId: host.hostId },
    });
    const persisted = host.readPersistedState()!;
    expect(persisted.sessionId).toBe(state.sessionId);
    expect(persisted.rev).toBe(state.rev);
    expect(persisted.players[0].score).toBe(200);
    expect(persisted.usedClueIds).toBeInstanceOf(Set);
  });

  it('drops a STATE_SYNC that is not newer than the last one for the same session', () => {
    const states = received();
    host.setAuthoritative(true);

    const first = game.getCurrentState();
    game.adjustScore('p1', 100);
    const second = game.getCurrentState();

    host.broadcastStateSync(second);
    // A second host window replaying older and identical revisions.
    const other = new HubSyncService(hub);
    other.initialize('host');
    other.setAuthoritative(true);
    other.broadcastStateSync(first);
    other.broadcastStateSync(second);
    expect(states).toEqual([second]);

    game.adjustScore('p1', 100);
    const third = game.getCurrentState();
    other.broadcastStateSync(third);
    expect(states).toEqual([second, third]);
    other.destroy();
  });

  it('accepts a lower revision when the session changed', () => {
    const states = received();
    host.setAuthoritative(true);
    game.adjustScore('p1', 100);
    game.adjustScore('p1', 100);
    host.broadcastStateSync(game.getCurrentState());

    const fresh = new GameStateService();
    expect(fresh.getCurrentState().rev).toBeLessThan(game.getCurrentState().rev);
    host.broadcastStateSync(fresh.getCurrentState());

    expect(states.map(state => state.sessionId)).toEqual([
      game.getCurrentState().sessionId,
      fresh.getCurrentState().sessionId,
    ]);
  });

  it('a board asking for state gets the saved state first, then asks the host', () => {
    host.setAuthoritative(true);
    host.broadcastStateSync(game.getCurrentState());

    const reloaded = new HubSyncService(hub);
    reloaded.initialize('board');
    const states: GameState[] = [];
    const ready: string[] = [];
    reloaded.onStateSync().subscribe(state => states.push(state));
    host.onBoardReady().subscribe(payload => ready.push(payload.boardInstanceId));

    reloaded.requestStateSync('board-7');

    expect(states).toHaveLength(1);
    expect(states[0].sessionId).toBe(game.getCurrentState().sessionId);
    expect(ready).toEqual(['board-7']);

    // The host's reply carries the same revision, so it is not delivered twice.
    host.broadcastStateSync(game.getCurrentState());
    expect(states).toHaveLength(1);
    reloaded.destroy();
  });

  it('sends role-specific heartbeats', () => {
    vi.spyOn(Date, 'now').mockReturnValue(5000);
    const boardBeats: unknown[] = [];
    const hostBeats: unknown[] = [];
    host.onBoardHeartbeat().subscribe(beat => boardBeats.push(beat));
    board.onHostHeartbeat().subscribe(beat => hostBeats.push(beat));

    board.sendHeartbeat(7, { boardInstanceId: 'b1', visible: true });
    host.sendHeartbeat(9);

    expect(boardBeats).toEqual([{ boardInstanceId: 'b1', at: 5000, rev: 7, visible: true }]);
    expect(hostBeats).toEqual([{ hostId: host.hostId, rev: 9, at: 5000 }]);
  });

  it('carries board closing and buzz key messages to the host', () => {
    const closing: string[] = [];
    const keys: unknown[] = [];
    host.onBoardClosing().subscribe(payload => closing.push(payload.boardInstanceId));
    host.onBuzzKey().subscribe(payload => keys.push(payload));

    board.sendBoardClosing('b1');
    board.sendBuzzKey('A', 1234);

    expect(closing).toEqual(['b1']);
    expect(keys).toEqual([{ key: 'A', at: 1234 }]);
  });

  it('also announces a closing board through localStorage, which survives page unload', () => {
    const closing: string[] = [];
    host.onBoardClosing().subscribe(payload => closing.push(payload.boardInstanceId));

    board.sendBoardClosing('b7');
    const notice = localStorage.getItem(BOARD_CLOSING_STORAGE_KEY);
    expect(JSON.parse(notice ?? 'null')).toMatchObject({ boardInstanceId: 'b7' });

    // The channel message is lost while a page unloads; the storage event still arrives.
    closing.length = 0;
    window.dispatchEvent(
      new StorageEvent('storage', { key: BOARD_CLOSING_STORAGE_KEY, newValue: notice }),
    );
    window.dispatchEvent(
      new StorageEvent('storage', { key: BOARD_CLOSING_STORAGE_KEY, newValue: 'not json' }),
    );
    expect(closing).toEqual(['b7']);
  });

  it('delivers host hello and claim messages to other hosts only', () => {
    const second = new HubSyncService(hub);
    second.initialize('host');
    const seenBySecond: unknown[] = [];
    const seenByHost: unknown[] = [];
    second.onHostMessage().subscribe(message => seenBySecond.push(message));
    host.onHostMessage().subscribe(message => seenByHost.push(message));

    host.sendHostMessage('HOST_HELLO');
    host.sendHostMessage('HOST_CLAIM', { takeover: true });

    expect(seenBySecond).toEqual([
      { type: 'HOST_HELLO', hostId: host.hostId },
      { type: 'HOST_CLAIM', hostId: host.hostId, takeover: true },
    ]);
    expect(seenByHost).toEqual([]);
    second.destroy();
  });

  it('flags a failed save and keeps broadcasting', () => {
    const states = received();
    host.setAuthoritative(true);
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });

    host.broadcastStateSync(game.getCurrentState());
    expect(host.persistenceFailed()).toBe(true);
    expect(states).toHaveLength(1);

    setItem.mockRestore();
    game.adjustScore('p1', 1);
    host.broadcastStateSync(game.getCurrentState());
    expect(host.persistenceFailed()).toBe(false);
  });

  it('clears the saved state', () => {
    host.setAuthoritative(true);
    host.broadcastStateSync(game.getCurrentState());
    expect(host.readPersistedState()).not.toBeNull();

    host.clearPersistedState();
    expect(host.readPersistedState()).toBeNull();
    expect(localStorage.getItem(STATE_STORAGE_KEY)).toBeNull();
  });

  it('stops delivering after destroy and can be initialized again', () => {
    const states = received();
    host.setAuthoritative(true);
    board.destroy();
    host.broadcastStateSync(game.getCurrentState());
    expect(states).toEqual([]);

    board.initialize('board');
    game.adjustScore('p1', 1);
    host.broadcastStateSync(game.getCurrentState());
    expect(states).toHaveLength(1);
  });
});
