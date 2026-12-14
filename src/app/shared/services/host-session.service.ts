/**
 * HostSessionService - Owns the host window's wiring: sync, buzz input, the
 * single-primary-host lock, resume after reload, board presence and the
 * leave-page warning.
 *
 * Connection state lives here (signals), not in GameState.
 */

import { Injectable, Signal, computed, inject, signal } from '@angular/core';
import { Subscription } from 'rxjs';
import { GamePhase, GameState, UndoFrame } from '../models/game-state.model';
import { isGameLive } from '../utils/game-helpers';
import { deserializeTagged, serializeTagged } from '../utils/state-serialization';
import { BuzzerService } from './buzzer.service';
import { GameStateService } from './game-state.service';
import { ResponseTimerService } from './response-timer.service';
import { SyncService } from './sync.service';

export const UNDO_STORAGE_KEY = 'jeopardy-host-undo';
export const HOST_LOCK_NAME = 'jeopardy-host';
export const HEARTBEAT_INTERVAL_MS = 2000;
export const BOARD_TIMEOUT_MS = 5000;
export const HOST_HELLO_WAIT_MS = 400;
/** An observer treats the primary as gone after this long without hearing from it. */
export const PRIMARY_TIMEOUT_MS = 5000;

/** A board that could not carry out a clue media command. */
export interface BoardMediaIssue {
  clueId: string;
  status: 'blocked' | 'failed';
}

export type HostRole = 'pending' | 'primary' | 'observer';

export interface ResumeOffer {
  savedAt: number;
  title: string;
  phase: GamePhase;
  players: { name: string; score: number }[];
  playedCount: number;
}

interface PersistedUndo {
  sessionId: string;
  rev: number;
  frames: UndoFrame[];
}

/**
 * Cross-window lock that makes exactly one host window the primary.
 * The default uses the Web Locks API; when it is unavailable (`supported` is
 * false) the session falls back to a HOST_HELLO / HOST_CLAIM exchange.
 */
@Injectable({
  providedIn: 'root',
  useFactory: () => new WebLocksHostLock(),
})
export abstract class HostLock {
  abstract readonly supported: boolean;
  /**
   * Try to become the lock holder. Resolves true when held. With `steal`, the
   * current holder loses the lock and its `onLost` runs.
   */
  abstract acquire(options: { steal: boolean; onLost: () => void }): Promise<boolean>;
  abstract release(): void;
  /** Whether any window holds the lock right now. Absent when it cannot be told. */
  isHeld?(): Promise<boolean>;
}

export class WebLocksHostLock extends HostLock {
  private releaseHeld: (() => void) | null = null;

  private get locks(): LockManager | undefined {
    return typeof navigator !== 'undefined' ? navigator.locks : undefined;
  }

  get supported(): boolean {
    return this.locks !== undefined;
  }

  acquire(options: { steal: boolean; onLost: () => void }): Promise<boolean> {
    const locks = this.locks;
    if (!locks) {
      return Promise.resolve(false);
    }

    return new Promise<boolean>(resolve => {
      let held = false;
      locks
        .request(
          HOST_LOCK_NAME,
          options.steal ? { steal: true } : { ifAvailable: true },
          lock => {
            if (!lock) {
              resolve(false);
              return undefined;
            }
            held = true;
            resolve(true);
            // Hold the lock until release() or until another window steals it.
            return new Promise<void>(release => {
              this.releaseHeld = release;
            });
          },
        )
        .catch(() => {
          // A stolen lock rejects the holder's request with an AbortError.
          if (held) {
            this.releaseHeld = null;
            options.onLost();
          } else {
            resolve(false);
          }
        });
    });
  }

  release(): void {
    this.releaseHeld?.();
    this.releaseHeld = null;
  }

  override async isHeld(): Promise<boolean> {
    const locks = this.locks;
    if (!locks?.query) return true;
    try {
      const snapshot = await locks.query();
      return (snapshot.held ?? []).some(lock => lock.name === HOST_LOCK_NAME);
    } catch {
      return true;
    }
  }
}

@Injectable({
  providedIn: 'root'
})
export class HostSessionService {
  private readonly gameState = inject(GameStateService);
  private readonly sync = inject(SyncService);
  private readonly buzzer = inject(BuzzerService);
  private readonly responseTimer = inject(ResponseTimerService);
  private readonly lock = inject(HostLock);

  private readonly roleSignal = signal<HostRole>('pending');
  private readonly resumeOfferSignal = signal<ResumeOffer | null>(null);
  private readonly boardCountSignal = signal(0);
  private readonly undoSaveFailed = signal(false);
  private readonly boardFocusedSignal = signal(false);
  private readonly boardMediaIssueSignal = signal<BoardMediaIssue | null>(null);
  private readonly primaryLostSignal = signal(false);

  private readonly boards = new Map<string, number>();
  private readonly focusedBoards = new Set<string>();
  private lastPrimarySeenAt = 0;
  private buzzBlocker: (() => boolean) | null = null;
  private readonly closedBoards = new Set<string>();
  private subscriptions: Subscription[] = [];
  private heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  private pendingSnapshot: GameState | null = null;
  private started = false;
  private generation = 0;

  private readonly beforeUnloadListener = (event: BeforeUnloadEvent): void => {
    if (this.roleSignal() === 'primary' && this.isGameLive()) {
      event.preventDefault();
      // Legacy browsers need returnValue set to show the prompt.
      event.returnValue = '';
    }
  };

  /** 'pending' until the lock is resolved; one window is 'primary', the rest observe. */
  readonly role: Signal<HostRole> = this.roleSignal.asReadonly();
  /**
   * A saved game the primary host may resume. While non-null, authority is
   * 'suspended': nothing is persisted or broadcast and BOARD_READY is not
   * answered. The UI must block until `resume()` or `startFresh()` is called.
   */
  readonly resumeOffer: Signal<ResumeOffer | null> = this.resumeOfferSignal.asReadonly();
  /** Number of board windows seen within the last 5 s. */
  readonly boardCount: Signal<number> = this.boardCountSignal.asReadonly();
  readonly boardConnected: Signal<boolean> = computed(() => this.boardCountSignal() > 0);
  /**
   * A connected board window has keyboard focus. Buzzer keys pressed there are
   * relayed to this host, so buzzing works even though this window is blurred.
   */
  readonly boardFocused: Signal<boolean> = this.boardFocusedSignal.asReadonly();
  /** The latest clue media command a board could not carry out, or null. */
  readonly boardMediaIssue: Signal<BoardMediaIssue | null> = this.boardMediaIssueSignal.asReadonly();
  /**
   * Observer only: the primary host window has stopped responding (closed or
   * crashed). Nothing is promoted automatically; the operator takes over.
   */
  readonly primaryLost: Signal<boolean> = this.primaryLostSignal.asReadonly();
  /** Content loaded and the game neither in setup nor complete. */
  readonly isGameLive: Signal<boolean> = computed(() => isGameLive(this.gameState.state()));
  /** The last attempt to save the game or its undo history to localStorage failed. */
  readonly persistenceFailed: Signal<boolean> = computed(
    () => this.sync.persistenceFailed() || this.undoSaveFailed(),
  );

  /**
   * Wire up this host window and resolve its role. Safe to call once per
   * `stop()`. Until the role is known nothing is persisted or broadcast.
   */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    const generation = ++this.generation;

    this.sync.initialize('host');
    this.sync.setAuthoritative(false);
    this.gameState.setSyncService(this.sync);
    this.gameState.setAuthority('suspended');
    this.gameState.setPersistence({
      saveUndo: (sessionId, rev, frames) => this.saveUndo(sessionId, rev, frames),
    });

    let claimHeard = false;
    this.subscriptions.push(
      this.gameState.getState().subscribe(state => this.buzzer.configurePlayers(state.players)),
      this.buzzer.keyPress$.subscribe(press => {
        if (this.buzzBlocker?.()) return;
        this.gameState.registerBuzz(press.playerId, press.at, 'host');
      }),
      this.sync.onBuzzKey().subscribe(({ key, at }) => {
        // Re-resolve against this host's own players; never trust a board's mapping.
        const playerId = this.buzzer.playerForKey(key);
        if (playerId && this.isAuthoritative() && !this.buzzBlocker?.()) {
          this.gameState.registerBuzz(playerId, at, 'board');
        }
      }),
      this.sync.onBoardMediaStatus().subscribe(report => this.onBoardMediaStatus(report)),
      this.gameState.getState().subscribe(state => {
        // An issue is about one clue: it goes away with that clue.
        const issue = this.boardMediaIssueSignal();
        if (issue && state.activeClue?.clue.id !== issue.clueId) {
          this.boardMediaIssueSignal.set(null);
        }
      }),
      this.sync.onHostHeartbeat().subscribe(() => this.markPrimarySeen()),
      this.sync.onBoardReady().subscribe(({ boardInstanceId }) => {
        this.markBoardSeen(boardInstanceId);
        if (this.isAuthoritative()) {
          this.gameState.syncStateToBoard();
        }
      }),
      this.sync.onBoardHeartbeat().subscribe(({ boardInstanceId, focused }) => {
        this.markBoardSeen(boardInstanceId, focused === true);
      }),
      this.sync.onBoardClosing().subscribe(({ boardInstanceId }) => {
        this.closedBoards.add(boardInstanceId);
        this.forgetBoard(boardInstanceId);
        this.boardCountSignal.set(this.boards.size);
      }),
      this.sync.onStateSync().subscribe(state => {
        this.markPrimarySeen();
        if (this.roleSignal() === 'observer') {
          this.gameState.loadState(state);
        }
      }),
      this.sync.onHostMessage().subscribe(message => {
        if (message.type === 'HOST_HELLO') {
          if (this.roleSignal() === 'primary') {
            this.sync.sendHostMessage('HOST_CLAIM');
          }
          return;
        }
        claimHeard = true;
        this.markPrimarySeen();
        if (this.roleSignal() !== 'primary') return;
        // Two windows that both believe they are primary: an explicit takeover
        // wins, otherwise the lower hostId keeps the role.
        if (message.takeover || message.hostId < this.sync.hostId) {
          this.becomeObserver();
        } else {
          this.sync.sendHostMessage('HOST_CLAIM');
        }
      }),
    );

    this.heartbeatInterval = setInterval(() => this.onHeartbeatTick(), HEARTBEAT_INTERVAL_MS);
    window.addEventListener('beforeunload', this.beforeUnloadListener);

    let primary: boolean;
    if (this.lock.supported) {
      primary = await this.lock.acquire({ steal: false, onLost: () => this.onLockLost() });
    } else {
      this.sync.sendHostMessage('HOST_HELLO');
      await new Promise<void>(resolve => setTimeout(resolve, HOST_HELLO_WAIT_MS));
      primary = !claimHeard;
    }
    if (!this.started || generation !== this.generation) return;

    if (primary) {
      this.becomePrimary();
    } else {
      this.becomeObserver();
    }
  }

  /** Tear everything down (component destroy). */
  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.generation += 1;

    this.subscriptions.forEach(subscription => subscription.unsubscribe());
    this.subscriptions = [];
    if (this.heartbeatInterval !== null) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
    window.removeEventListener('beforeunload', this.beforeUnloadListener);
    this.responseTimer.stop();
    this.lock.release();
    this.gameState.setPersistence(null);
    this.gameState.setSyncService(null);
    this.sync.destroy();

    this.boards.clear();
    this.focusedBoards.clear();
    this.closedBoards.clear();
    this.boardCountSignal.set(0);
    this.boardFocusedSignal.set(false);
    this.boardMediaIssueSignal.set(null);
    this.primaryLostSignal.set(false);
    this.pendingSnapshot = null;
    this.resumeOfferSignal.set(null);
    this.roleSignal.set('pending');
  }

  /** Continue the saved game on offer, with its undo history when it matches. */
  resume(): void {
    const snapshot = this.pendingSnapshot;
    if (!snapshot || !this.resumeOfferSignal()) return;

    this.pendingSnapshot = null;
    this.resumeOfferSignal.set(null);
    this.setAuthoritative(true);
    this.gameState.restore(snapshot, this.readUndoFrames(snapshot));
  }

  /** Discard the saved game on offer and carry on with this window's fresh state. */
  startFresh(): void {
    if (!this.resumeOfferSignal()) return;

    this.pendingSnapshot = null;
    this.resumeOfferSignal.set(null);
    this.sync.clearPersistedState();
    this.clearUndo();
    this.setAuthoritative(true);
    this.gameState.syncStateToBoard();
  }

  /**
   * Observer → primary. Steals the lock (the previous primary is demoted) and
   * continues from the state this window has been mirroring.
   */
  async takeOver(): Promise<void> {
    if (!this.started || this.roleSignal() !== 'observer') return;

    if (this.lock.supported) {
      const acquired = await this.lock.acquire({ steal: true, onLost: () => this.onLockLost() });
      if (!acquired || !this.started) return;
    }

    this.roleSignal.set('primary');
    this.primaryLostSignal.set(false);
    this.sync.sendHostMessage('HOST_CLAIM', { takeover: true });
    this.responseTimer.start();

    const state = this.sync.readPersistedState() ?? this.gameState.getCurrentState();
    const current = this.gameState.getCurrentState();
    const adopted =
      state.sessionId === current.sessionId && state.rev < current.rev ? current : state;
    this.setAuthoritative(true);
    this.gameState.restore(adopted, this.readUndoFrames(adopted));
  }

  // ========== Roles ==========

  private isAuthoritative(): boolean {
    return this.roleSignal() === 'primary' && this.gameState.getAuthority() === 'authoritative';
  }

  private setAuthoritative(authoritative: boolean): void {
    this.sync.setAuthoritative(authoritative);
    this.gameState.setAuthority(authoritative ? 'authoritative' : 'suspended');
  }

  private becomePrimary(): void {
    this.roleSignal.set('primary');
    this.sync.sendHostMessage('HOST_CLAIM');
    this.responseTimer.start();

    const snapshot = this.sync.readPersistedState();
    if (snapshot && (snapshot.gameSet !== null || snapshot.players.length > 0)) {
      // Stay suspended until the operator chooses resume or fresh.
      this.pendingSnapshot = snapshot;
      this.resumeOfferSignal.set({
        savedAt: snapshot.updatedAt,
        title: snapshot.gameSet?.title ?? '',
        phase: snapshot.phase,
        players: snapshot.players.map(player => ({ name: player.name, score: player.score })),
        playedCount:
          snapshot.usedClueIdsByRound.round1.length + snapshot.usedClueIdsByRound.round2.length,
      });
      return;
    }

    this.setAuthoritative(true);
    this.gameState.syncStateToBoard();
  }

  private becomeObserver(): void {
    this.roleSignal.set('observer');
    this.lastPrimarySeenAt = Date.now();
    this.primaryLostSignal.set(false);
    this.pendingSnapshot = null;
    this.resumeOfferSignal.set(null);
    this.responseTimer.stop();
    this.sync.setAuthoritative(false);
    this.gameState.setAuthority('mirror');

    const snapshot = this.sync.readPersistedState();
    if (snapshot) {
      this.gameState.loadState(snapshot);
    }
  }

  private onLockLost(): void {
    if (this.started && this.roleSignal() === 'primary') {
      this.becomeObserver();
    }
  }

  // ========== Presence ==========

  /**
   * Suspend buzzing while `blocker` returns true (the host console sets this to
   * "a dialog or menu is open": the operator cannot see or rule a buzz then).
   * Applies to keys pressed in this window and keys relayed by a board.
   */
  setBuzzBlocker(blocker: (() => boolean) | null): void {
    this.buzzBlocker = blocker;
  }

  /** Forget the current board media issue (the operator has seen it). */
  dismissBoardMediaIssue(): void {
    this.boardMediaIssueSignal.set(null);
  }

  private markBoardSeen(boardInstanceId: string, focused?: boolean): void {
    // A closing board can still deliver a late heartbeat (its visibilitychange
    // fires during unload); an instance id is never reused, so it stays gone.
    if (this.closedBoards.has(boardInstanceId)) return;
    this.boards.set(boardInstanceId, Date.now());
    this.boardCountSignal.set(this.boards.size);
    if (focused !== undefined) {
      if (focused) {
        this.focusedBoards.add(boardInstanceId);
      } else {
        this.focusedBoards.delete(boardInstanceId);
      }
      this.boardFocusedSignal.set(this.focusedBoards.size > 0);
    }
  }

  private forgetBoard(boardInstanceId: string): void {
    this.boards.delete(boardInstanceId);
    this.focusedBoards.delete(boardInstanceId);
    this.boardFocusedSignal.set(this.focusedBoards.size > 0);
  }

  private markPrimarySeen(): void {
    this.lastPrimarySeenAt = Date.now();
    if (this.primaryLostSignal()) {
      this.primaryLostSignal.set(false);
    }
  }

  private onBoardMediaStatus(report: {
    clueId: string;
    status: 'playing' | 'blocked' | 'failed' | 'ended';
    startedAt: number | null;
  }): void {
    if (!this.isAuthoritative()) return;
    const active = this.gameState.getCurrentState().activeClue;
    if (!active || active.clue.id !== report.clueId) return;

    if (report.status === 'blocked' || report.status === 'failed') {
      this.boardMediaIssueSignal.set({ clueId: report.clueId, status: report.status });
      return;
    }
    this.boardMediaIssueSignal.set(null);
    if (report.status === 'ended' && report.startedAt !== null) {
      this.gameState.finishClueMedia(report.clueId, report.startedAt);
    }
  }

  /** Observer: has the primary gone quiet, and (when it can be told) let go of the lock? */
  private checkPrimaryAlive(): void {
    if (this.roleSignal() !== 'observer' || this.primaryLostSignal()) return;
    if (Date.now() - this.lastPrimarySeenAt <= PRIMARY_TIMEOUT_MS) return;
    const generation = this.generation;
    const held = this.lock.supported && this.lock.isHeld ? this.lock.isHeld() : Promise.resolve(false);
    void held.then(isHeld => {
      if (generation !== this.generation || this.roleSignal() !== 'observer') return;
      if (isHeld) {
        // Still open but silent (for example waiting at its own resume prompt).
        return;
      }
      if (Date.now() - this.lastPrimarySeenAt > PRIMARY_TIMEOUT_MS) {
        this.primaryLostSignal.set(true);
      }
    });
  }

  private onHeartbeatTick(): void {
    const cutoff = Date.now() - BOARD_TIMEOUT_MS;
    for (const [boardInstanceId, seenAt] of this.boards) {
      if (seenAt < cutoff) {
        this.forgetBoard(boardInstanceId);
      }
    }
    this.boardCountSignal.set(this.boards.size);
    this.checkPrimaryAlive();

    if (this.isAuthoritative()) {
      this.sync.sendHeartbeat(this.gameState.getCurrentState().rev);
    }
  }

  // ========== Undo persistence ==========

  private saveUndo(sessionId: string, rev: number, frames: UndoFrame[]): void {
    try {
      const payload: PersistedUndo = { sessionId, rev, frames };
      localStorage.setItem(UNDO_STORAGE_KEY, serializeTagged(payload));
      this.undoSaveFailed.set(false);
    } catch {
      this.undoSaveFailed.set(true);
    }
  }

  /** Frames saved for exactly this state; otherwise the game resumes with an empty stack. */
  private readUndoFrames(state: GameState): UndoFrame[] {
    try {
      const serialized = localStorage.getItem(UNDO_STORAGE_KEY);
      if (!serialized) return [];
      const saved = deserializeTagged<PersistedUndo>(serialized);
      if (
        saved &&
        saved.sessionId === state.sessionId &&
        saved.rev === state.rev &&
        Array.isArray(saved.frames)
      ) {
        return saved.frames.map(frame => ({
          ...frame,
          state: { ...frame.state, createdAt: new Date(frame.state.createdAt) },
        }));
      }
    } catch {
      // Corrupt undo history is not worth blocking a resume.
    }
    return [];
  }

  private clearUndo(): void {
    try {
      localStorage.removeItem(UNDO_STORAGE_KEY);
    } catch {
      // Storage unavailable: nothing to clear.
    }
  }
}
