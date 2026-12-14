/**
 * SyncService - Manages BroadcastChannel communication between host and board
 *
 * STATE_SYNC (the full GameState, ledger included) is the only state source for
 * mirrors. A STATE_SYNC whose `rev` is not newer than the last one accepted for
 * the same `sessionId` is dropped here, before any subscriber sees it.
 */

import { Injectable, Signal, signal } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { filter, map } from 'rxjs/operators';
import {
  SyncEvent,
  SyncEventType,
  StateSyncPayload,
  BoardReadyPayload,
  BoardHeartbeatPayload,
  BoardClosingPayload,
  HostHeartbeatPayload,
  BuzzKeyPayload,
  BoardMediaStatus,
  BoardMediaStatusPayload,
  HostMessage,
  HostMessagePayload,
  RoundChangedPayload,
  ClueSelectedPayload,
  BuzzEnabledPayload,
  BuzzLockedPayload,
  ScoresUpdatedPayload,
  CorrectResponseRevealedPayload,
  DailyDoubleWagerPayload,
  FinalPhaseChangedPayload,
  WinnerAnnouncedPayload,
} from '../models/sync-event.model';
import { GameState, FinalJeopardyPhase, ActiveClue } from '../models/game-state.model';
import { Player } from '../models/player.model';
import { RoundType } from '../models/game-content.model';
import { generateUUID } from '../utils/game-helpers';
import { deserializeState, serializeState } from '../utils/state-serialization';

/** The part of BroadcastChannel this service uses (replaceable in tests). */
export interface SyncChannel {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: MessageEvent) => void) | null;
  onmessageerror?: ((event: MessageEvent) => void) | null;
}

export const SYNC_CHANNEL_NAME = 'jeopardy-sync';
export const STATE_STORAGE_KEY = 'jeopardy-authoritative-state';
/**
 * A closing board also leaves a note here: a BroadcastChannel message posted
 * during `pagehide` is not delivered, a synchronous storage write is.
 */
export const BOARD_CLOSING_STORAGE_KEY = 'jeopardy-board-closing';

@Injectable({
  providedIn: 'root'
})
export class SyncService {
  private channel: SyncChannel | null = null;
  private role: 'host' | 'board' | null = null;
  private authoritative = false;
  private lastAccepted: { sessionId: string; rev: number } | null = null;
  private eventSubject = new Subject<SyncEvent>();
  private readonly persistenceFailedSignal = signal(false);
  private readonly storageListener = (event: StorageEvent): void => {
    if (event.key === BOARD_CLOSING_STORAGE_KEY && event.newValue) {
      this.handleBoardClosingNotice(event.newValue);
      return;
    }
    if (event.key !== STATE_STORAGE_KEY || !event.newValue) return;
    const gameState = deserializeState(event.newValue);
    if (gameState) {
      this.handleMessage({
        type: 'STATE_SYNC',
        timestamp: performance.now(),
        payload: { gameState },
      });
    }
  };

  /** Identifies this window when it acts as a host. */
  readonly hostId: string = generateUUID();

  /** True after the last attempt to save state to localStorage failed (e.g. quota). */
  readonly persistenceFailed: Signal<boolean> = this.persistenceFailedSignal.asReadonly();

  /**
   * Initialize sync service with role
   */
  initialize(role: 'host' | 'board'): void {
    if (this.channel) {
      this.closeChannel();
    }
    this.role = role;
    window.addEventListener('storage', this.storageListener);

    try {
      this.channel = this.createChannel();

      this.channel.onmessage = (event: MessageEvent) => {
        this.handleMessage(event.data);
      };

      this.channel.onmessageerror = (event: MessageEvent) => {
        console.error('BroadcastChannel message error:', event);
      };
    } catch (error) {
      console.error('Failed to create BroadcastChannel:', error);
    }
  }

  /** Create the transport. Overridable so tests can supply an in-memory channel. */
  protected createChannel(): SyncChannel {
    return new BroadcastChannel(SYNC_CHANNEL_NAME);
  }

  /**
   * Whether this window may persist and broadcast game state. Only the primary
   * host, once any resume decision is made, is authoritative.
   */
  setAuthoritative(authoritative: boolean): void {
    this.authoritative = authoritative;
  }

  isAuthoritative(): boolean {
    return this.authoritative;
  }

  /**
   * Close the channel. The service can be initialized again afterwards.
   */
  destroy(): void {
    this.closeChannel();
    this.authoritative = false;
    this.lastAccepted = null;
    this.role = null;
  }

  private closeChannel(): void {
    window.removeEventListener('storage', this.storageListener);
    if (this.channel) {
      this.channel.onmessage = null;
      this.channel.close();
      this.channel = null;
    }
  }

  /**
   * Handle incoming message. Stale STATE_SYNC messages are dropped here.
   */
  private handleMessage(event: SyncEvent): void {
    if (!event || typeof event.type !== 'string') return;
    if (event.type === 'STATE_SYNC') {
      const state = (event.payload as StateSyncPayload | undefined)?.gameState;
      if (!state || !this.acceptRevision(state)) return;
    }
    this.eventSubject.next(event);
  }

  /** Record a state revision; false when it is not newer than the last one seen. */
  private acceptRevision(state: GameState): boolean {
    const rev = typeof state.rev === 'number' ? state.rev : null;
    if (rev === null) return true;
    const last = this.lastAccepted;
    if (last && last.sessionId === state.sessionId && rev <= last.rev) {
      return false;
    }
    this.lastAccepted = { sessionId: state.sessionId, rev };
    return true;
  }

  /**
   * Send sync event
   */
  private sendEvent<T>(type: SyncEventType, payload: T): void {
    if (!this.channel) {
      return;
    }

    const event: SyncEvent<T> = {
      type,
      timestamp: performance.now(),
      payload,
    };

    try {
      this.channel.postMessage(event);
    } catch (error) {
      console.error('Failed to send sync event:', error);
    }
  }

  /**
   * Get observable for specific event type
   */
  private getEventObservable<T>(eventType: SyncEventType): Observable<T> {
    return this.eventSubject.pipe(
      filter(event => event.type === eventType),
      map(event => event.payload as T)
    );
  }

  // ========== Persistence ==========

  /** The last state saved by an authoritative host, or null. */
  readPersistedState(): GameState | null {
    try {
      const serialized = localStorage.getItem(STATE_STORAGE_KEY);
      return serialized ? deserializeState(serialized) : null;
    } catch {
      return null;
    }
  }

  /** Forget the saved state (used when the host starts fresh). */
  clearPersistedState(): void {
    try {
      localStorage.removeItem(STATE_STORAGE_KEY);
    } catch {
      // Storage unavailable: nothing to clear.
    }
  }

  // ========== Publishing Methods (Host) ==========

  /**
   * Persist and broadcast the full state. No-op unless this window is the
   * authoritative host.
   */
  broadcastStateSync(gameState: GameState): void {
    if (!this.authoritative) return;

    try {
      localStorage.setItem(STATE_STORAGE_KEY, serializeState(gameState));
      this.persistenceFailedSignal.set(false);
    } catch {
      // Typically a quota error from data-URI media. The game continues from
      // memory; the host UI surfaces `persistenceFailed`.
      this.persistenceFailedSignal.set(true);
    }
    this.acceptRevision(gameState);
    this.sendEvent<StateSyncPayload>('STATE_SYNC', { gameState, hostId: this.hostId });
  }

  /**
   * Heartbeat for this window's role, sent every 2 s by the owner.
   * Host: HOST_HEARTBEAT `{hostId, rev, at}`. Board: BOARD_HEARTBEAT
   * `{boardInstanceId, at, rev, visible, focused}` (pass `board`).
   */
  sendHeartbeat(
    rev: number,
    board?: { boardInstanceId: string; visible: boolean; focused?: boolean },
  ): void {
    const at = Date.now();
    if (this.role === 'board') {
      if (!board) return;
      this.sendEvent<BoardHeartbeatPayload>('BOARD_HEARTBEAT', {
        boardInstanceId: board.boardInstanceId,
        at,
        rev,
        visible: board.visible,
        focused: board.focused,
      });
    } else if (this.role === 'host') {
      this.sendEvent<HostHeartbeatPayload>('HOST_HEARTBEAT', { hostId: this.hostId, rev, at });
    }
  }

  /** Board tells the host it is going away (call on `pagehide`). */
  sendBoardClosing(boardInstanceId: string): void {
    this.sendEvent<BoardClosingPayload>('BOARD_CLOSING', { boardInstanceId });
    try {
      // Reaches the host through its `storage` listener even while this page unloads.
      localStorage.setItem(
        BOARD_CLOSING_STORAGE_KEY,
        JSON.stringify({ boardInstanceId, at: Date.now() }),
      );
    } catch {
      // Storage unavailable: the host falls back to the heartbeat timeout.
    }
  }

  private handleBoardClosingNotice(serialized: string): void {
    try {
      const notice: unknown = JSON.parse(serialized);
      const boardInstanceId = (notice as { boardInstanceId?: unknown } | null)?.boardInstanceId;
      if (typeof boardInstanceId === 'string') {
        this.handleMessage({
          type: 'BOARD_CLOSING',
          timestamp: performance.now(),
          payload: { boardInstanceId },
        });
      }
    } catch {
      // Not a closing notice.
    }
  }

  /** Board forwards a buzzer key pressed in its window. */
  sendBuzzKey(key: string, at: number): void {
    this.sendEvent<BuzzKeyPayload>('BUZZ_KEY', { key, at });
  }

  /** Board tells the host what happened to a clue media command. */
  sendBoardMediaStatus(
    boardInstanceId: string,
    clueId: string,
    status: BoardMediaStatus,
    startedAt: number | null,
  ): void {
    this.sendEvent<BoardMediaStatusPayload>('BOARD_MEDIA_STATUS', {
      boardInstanceId,
      clueId,
      status,
      startedAt,
    });
  }

  /** Host-to-host coordination: HOST_HELLO or HOST_CLAIM, stamped with this hostId. */
  sendHostMessage(type: 'HOST_HELLO' | 'HOST_CLAIM', options: { takeover?: boolean } = {}): void {
    const payload: HostMessagePayload = { hostId: this.hostId };
    if (options.takeover) {
      payload.takeover = true;
    }
    this.sendEvent<HostMessagePayload>(type, payload);
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  broadcastClueSelected(clue: ActiveClue): void {
    this.sendEvent<ClueSelectedPayload>('CLUE_SELECTED', { clue });
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  broadcastClueCleared(): void {
    this.sendEvent('CLUE_CLEARED', {});
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  broadcastBuzzEnabled(enabled: boolean): void {
    this.sendEvent<BuzzEnabledPayload>('BUZZ_ENABLED', { enabled });
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  broadcastBuzzLocked(playerId: string, playerName: string, timestamp: number): void {
    this.sendEvent<BuzzLockedPayload>('BUZZ_LOCKED', { playerId, playerName, timestamp });
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  broadcastBuzzReset(): void {
    this.sendEvent('BUZZ_RESET', {});
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  broadcastScoresUpdated(players: Player[]): void {
    this.sendEvent<ScoresUpdatedPayload>('SCORES_UPDATED', { players });
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  broadcastCorrectResponseRevealed(correctResponse: string): void {
    this.sendEvent<CorrectResponseRevealedPayload>('CORRECT_RESPONSE_REVEALED', { correctResponse });
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  broadcastDailyDoubleWager(wager: number, playerId: string, playerName: string): void {
    this.sendEvent<DailyDoubleWagerPayload>('DAILY_DOUBLE_WAGER', { wager, playerId, playerName });
  }

  /**
   * Broadcast round changed (drives the board's round splash only)
   */
  broadcastRoundChanged(round: RoundType): void {
    this.sendEvent<RoundChangedPayload>('ROUND_CHANGED', { round });
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  broadcastFinalPhaseChanged(phase: FinalJeopardyPhase, data?: unknown): void {
    this.sendEvent<FinalPhaseChangedPayload>('FINAL_PHASE_CHANGED', { phase, data });
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  broadcastWinnerAnnounced(
    winnerId: string,
    winnerName: string,
    finalScore: number,
    allPlayers: Player[]
  ): void {
    this.sendEvent<WinnerAnnouncedPayload>('WINNER_ANNOUNCED', {
      winnerId,
      winnerName,
      finalScore,
      allPlayers
    });
  }

  /**
   * Request sync from host (Board sends this). The saved state, if any, is
   * delivered first so a reloaded board shows something immediately.
   */
  requestStateSync(boardInstanceId: string): void {
    const gameState = this.readPersistedState();
    if (gameState) {
      this.handleMessage({
        type: 'STATE_SYNC',
        timestamp: performance.now(),
        payload: { gameState },
      });
    }
    this.sendEvent<BoardReadyPayload>('BOARD_READY', {
      requestSync: true,
      boardInstanceId
    });
  }

  // ========== Subscription Methods ==========

  /**
   * Subscribe to state sync events (stale revisions are already filtered out)
   */
  onStateSync(): Observable<GameState> {
    return this.getEventObservable<StateSyncPayload>('STATE_SYNC').pipe(
      map(payload => payload.gameState)
    );
  }

  /**
   * Subscribe to board ready requests (Host listens for this)
   */
  onBoardReady(): Observable<BoardReadyPayload> {
    return this.getEventObservable<BoardReadyPayload>('BOARD_READY');
  }

  /** Board heartbeats (Host listens for this). */
  onBoardHeartbeat(): Observable<BoardHeartbeatPayload> {
    return this.getEventObservable<BoardHeartbeatPayload>('BOARD_HEARTBEAT');
  }

  /** A board window is closing (Host listens for this). */
  onBoardClosing(): Observable<BoardClosingPayload> {
    return this.getEventObservable<BoardClosingPayload>('BOARD_CLOSING');
  }

  /** Host heartbeats (Board and observer hosts listen for this). */
  onHostHeartbeat(): Observable<HostHeartbeatPayload> {
    return this.getEventObservable<HostHeartbeatPayload>('HOST_HEARTBEAT');
  }

  /** Buzzer keys pressed in a board window (Host listens for this). */
  onBuzzKey(): Observable<BuzzKeyPayload> {
    return this.getEventObservable<BuzzKeyPayload>('BUZZ_KEY');
  }

  /** Clue media reports from board windows (Host listens for this). */
  onBoardMediaStatus(): Observable<BoardMediaStatusPayload> {
    return this.getEventObservable<BoardMediaStatusPayload>('BOARD_MEDIA_STATUS');
  }

  /** HOST_HELLO and HOST_CLAIM messages from other host windows. */
  onHostMessage(): Observable<HostMessage> {
    return this.eventSubject.pipe(
      filter(event => event.type === 'HOST_HELLO' || event.type === 'HOST_CLAIM'),
      map(event => ({
        ...(event.payload as HostMessagePayload),
        type: event.type as HostMessage['type'],
      })),
      filter(message => message.hostId !== this.hostId)
    );
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  onClueSelected(): Observable<ActiveClue> {
    return this.getEventObservable<ClueSelectedPayload>('CLUE_SELECTED').pipe(
      map(payload => payload.clue)
    );
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  onClueCleared(): Observable<void> {
    return this.getEventObservable('CLUE_CLEARED').pipe(
      map(() => undefined)
    );
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  onBuzzEnabled(): Observable<boolean> {
    return this.getEventObservable<BuzzEnabledPayload>('BUZZ_ENABLED').pipe(
      map(payload => payload.enabled)
    );
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  onBuzzLocked(): Observable<{ playerId: string; playerName: string; timestamp: number }> {
    return this.getEventObservable<BuzzLockedPayload>('BUZZ_LOCKED');
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  onBuzzReset(): Observable<void> {
    return this.getEventObservable('BUZZ_RESET').pipe(
      map(() => undefined)
    );
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  onScoresUpdated(): Observable<Player[]> {
    return this.getEventObservable<ScoresUpdatedPayload>('SCORES_UPDATED').pipe(
      map(payload => payload.players)
    );
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  onCorrectResponseRevealed(): Observable<string> {
    return this.getEventObservable<CorrectResponseRevealedPayload>('CORRECT_RESPONSE_REVEALED').pipe(
      map(payload => payload.correctResponse)
    );
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  onDailyDoubleWager(): Observable<{ wager: number; playerId: string; playerName: string }> {
    return this.getEventObservable<DailyDoubleWagerPayload>('DAILY_DOUBLE_WAGER');
  }

  /**
   * Subscribe to round changed events (the board's round splash)
   */
  onRoundChanged(): Observable<RoundType> {
    return this.getEventObservable<RoundChangedPayload>('ROUND_CHANGED').pipe(
      map(payload => payload.round)
    );
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  onFinalPhaseChanged(): Observable<FinalPhaseChangedPayload> {
    return this.getEventObservable<FinalPhaseChangedPayload>('FINAL_PHASE_CHANGED');
  }

  /**
   * @deprecated Legacy incremental event; mirrors use STATE_SYNC.
   */
  onWinnerAnnounced(): Observable<WinnerAnnouncedPayload> {
    return this.getEventObservable<WinnerAnnouncedPayload>('WINNER_ANNOUNCED');
  }
}
