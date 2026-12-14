/**
 * GameStateService - Manages authoritative game state
 * Host owns this state, board receives synchronized copies.
 *
 * Every command runs a pure transition from `utils/game-transitions.ts` and then
 * commits: derived fields are recomputed (scores come from the ledger), `rev` is
 * bumped, and - when this window is authoritative - the state is persisted and
 * broadcast. Undoable commands push a snapshot frame first.
 */

import { Injectable, Signal, computed, signal } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import {
  ActiveClue,
  AuthorityMode,
  BuzzResult,
  FinalJeopardyPhase,
  FinalRevealStep,
  GameRules,
  GameState,
  Ruling,
  UndoFrame,
} from '../models/game-state.model';
import { Player } from '../models/player.model';
import { GameSet, RoundType } from '../models/game-content.model';
import { ValidationResult } from '../models/validation.model';
import { generateUUID, getWinner, isRoundComplete } from '../utils/game-helpers';
import * as transitions from '../utils/game-transitions';
import { formatMoney } from '../utils/money';
import { deserializeState, serializeState } from '../utils/state-serialization';

/**
 * Interface for SyncService to avoid circular dependency
 */
interface ISyncService {
  broadcastStateSync(state: GameState): void;
  broadcastClueSelected(clue: ActiveClue): void;
  broadcastClueCleared(): void;
  broadcastBuzzEnabled(enabled: boolean): void;
  broadcastBuzzLocked(playerId: string, playerName: string, timestamp: number): void;
  broadcastBuzzReset(): void;
  broadcastScoresUpdated(players: Player[]): void;
  broadcastDailyDoubleWager(wager: number, playerId: string, playerName: string): void;
  broadcastRoundChanged(round: RoundType): void;
  broadcastFinalPhaseChanged(phase: FinalJeopardyPhase, data?: unknown): void;
  broadcastWinnerAnnounced(winnerId: string, winnerName: string, finalScore: number, allPlayers: Player[]): void;
}

/** Where the undo stack is saved. Supplied by HostSessionService. */
export interface UndoPersistence {
  saveUndo(sessionId: string, rev: number, frames: UndoFrame[]): void;
}

export interface BuzzRejection {
  playerId: string;
  reason: BuzzResult;
  at: number;
}

type Transition<A> = (state: GameState, args: A, now: number) => GameState;

interface CommitOptions {
  /** Push an undo frame with this label before applying. */
  undo?: string;
  /** The frame must keep a full ledger copy (the command clears the ledger). */
  keepLedger?: boolean;
  /** Skip the legacy incremental sync events for this commit. */
  silent?: boolean;
}

export const MAX_UNDO_FRAMES = 50;

@Injectable({
  providedIn: 'root'
})
export class GameStateService {
  private stateSubject: BehaviorSubject<GameState>;
  public state$: Observable<GameState>;
  private syncService: ISyncService | null = null;
  private persistence: UndoPersistence | null = null;
  private mode: AuthorityMode = 'authoritative';
  private transactionDepth = 0;
  private transactionFramePushed = false;
  private readonly earlyLockedUntil = new Map<string, number>();

  private readonly stateSignal: ReturnType<typeof signal<GameState>>;
  private readonly frames = signal<UndoFrame[]>([]);
  private readonly modeSignal = signal<AuthorityMode>('authoritative');
  private readonly buzzRejectionSignal = signal<BuzzRejection | null>(null);

  /** Current game state as a signal (same value as `getCurrentState()`). */
  readonly state: Signal<GameState>;
  /** Whether `undo()` would do anything in this window. */
  readonly canUndo: Signal<boolean> = computed(
    () => this.modeSignal() !== 'mirror' && this.frames().length > 0,
  );
  /** Label of the command `undo()` would revert, or null. */
  readonly undoLabel: Signal<string | null> = computed(() => {
    const frames = this.frames();
    return this.modeSignal() !== 'mirror' && frames.length > 0
      ? frames[frames.length - 1].label
      : null;
  });
  /** True in 'mirror' mode: every mutator is ignored. */
  readonly readOnly: Signal<boolean> = computed(() => this.modeSignal() === 'mirror');
  /** The most recent buzz attempt that did not lock (for host feedback). */
  readonly buzzRejection: Signal<BuzzRejection | null> = this.buzzRejectionSignal.asReadonly();

  constructor() {
    const initialState = transitions.createInitialState(this.now());
    this.stateSubject = new BehaviorSubject<GameState>(initialState);
    this.state$ = this.stateSubject.asObservable();
    this.stateSignal = signal<GameState>(initialState);
    this.state = this.stateSignal.asReadonly();
  }

  private now(): number {
    return Date.now();
  }

  /**
   * Set sync service reference (called from the host session to avoid circular dependency)
   */
  setSyncService(syncService: ISyncService | null): void {
    this.syncService = syncService;
  }

  /**
   * Choose who owns state in this window.
   * - 'authoritative': mutators apply, persist and broadcast (the default).
   * - 'mirror': mutators are ignored; state arrives through `loadState`.
   * - 'suspended': mutators apply locally but nothing is persisted or broadcast.
   */
  setAuthority(mode: AuthorityMode): void {
    this.mode = mode;
    this.modeSignal.set(mode);
  }

  getAuthority(): AuthorityMode {
    return this.mode;
  }

  /** Where undo frames are saved after each authoritative commit (null = nowhere). */
  setPersistence(store: UndoPersistence | null): void {
    this.persistence = store;
  }

  /**
   * Get current state snapshot
   */
  getCurrentState(): GameState {
    return this.stateSubject.value;
  }

  /**
   * Get state as observable
   */
  getState(): Observable<GameState> {
    return this.state$;
  }

  /** Current undo frames, oldest first (for persistence and diagnostics). */
  getUndoFrames(): UndoFrame[] {
    return this.frames();
  }

  // ========== Commit pipeline ==========

  private publish(state: GameState): void {
    this.stateSubject.next(state);
    this.stateSignal.set(state);
    if (this.mode === 'authoritative') {
      this.syncService?.broadcastStateSync(state);
      this.persistence?.saveUndo(state.sessionId, state.rev, this.frames());
    }
  }

  private pushFrame(label: string, state: GameState, now: number, keepLedger: boolean): void {
    if (this.transactionDepth > 0) {
      if (this.transactionFramePushed) return;
      this.transactionFramePushed = true;
    }
    const frame = transitions.captureFrame(state, label, now, keepLedger);
    this.frames.update(frames => [...frames, frame].slice(-MAX_UNDO_FRAMES));
  }

  /**
   * Run one transition and commit the result. Returns false when the window is
   * a mirror or the transition did not apply.
   */
  private run<A>(transition: Transition<A>, args: A, options: CommitOptions = {}): boolean {
    if (this.mode === 'mirror') return false;

    const previous = this.getCurrentState();
    const now = this.now();
    const changed = transition(previous, args, now);
    if (changed === previous) return false;

    if (options.undo) {
      this.pushFrame(this.transactionLabel ?? options.undo, previous, now, options.keepLedger ?? false);
    }
    const next = transitions.normalizeState(changed, previous.rev + 1, now);
    this.publish(next);
    if (!options.silent) {
      this.emitLegacyEvents(previous, next);
    }
    return true;
  }

  private transactionLabel: string | null = null;

  /**
   * Group several commands into ONE undo frame labelled `label`
   * (e.g. confirming every Final wager at once).
   */
  transaction(label: string, work: () => void): void {
    if (this.transactionDepth === 0) {
      this.transactionFramePushed = false;
      this.transactionLabel = label;
    }
    this.transactionDepth += 1;
    try {
      work();
    } finally {
      this.transactionDepth -= 1;
      if (this.transactionDepth === 0) {
        this.transactionLabel = null;
      }
    }
  }

  /**
   * Legacy incremental events, still emitted for older listeners. The board
   * treats STATE_SYNC as its only state source.
   */
  private emitLegacyEvents(previous: GameState, next: GameState): void {
    const sync = this.syncService;
    if (!sync || this.mode !== 'authoritative') return;

    const previousClueId = previous.activeClue?.clue.id ?? null;
    const nextClueId = next.activeClue?.clue.id ?? null;
    if (nextClueId !== previousClueId) {
      if (next.activeClue) {
        sync.broadcastClueSelected(next.activeClue);
      } else {
        sync.broadcastClueCleared();
      }
    }
    if (next.lockedPlayerId && next.lockedPlayerId !== previous.lockedPlayerId) {
      const player = next.players.find(candidate => candidate.id === next.lockedPlayerId);
      if (player) {
        sync.broadcastBuzzLocked(player.id, player.name, next.updatedAt);
      }
    } else if (previous.buzzLocked && !next.buzzLocked && next.activeClue) {
      sync.broadcastBuzzReset();
    }
    if (
      next.players.length !== previous.players.length ||
      next.players.some((player, index) => previous.players[index]?.score !== player.score)
    ) {
      sync.broadcastScoresUpdated(next.players);
    }
    if (next.dailyDoubleWager !== null && next.dailyDoubleWager !== previous.dailyDoubleWager) {
      const responderId = next.activeClue?.responderId;
      const responder = next.players.find(candidate => candidate.id === responderId);
      if (responder) {
        sync.broadcastDailyDoubleWager(next.dailyDoubleWager, responder.id, responder.name);
      }
    }
    const finalPhase = next.finalJeopardyState?.phase;
    if (finalPhase && finalPhase !== previous.finalJeopardyState?.phase) {
      sync.broadcastFinalPhaseChanged(finalPhase);
    }
    if (next.winnerId && next.winnerId !== previous.winnerId) {
      const winner = next.players.find(candidate => candidate.id === next.winnerId);
      if (winner) {
        sync.broadcastWinnerAnnounced(winner.id, winner.name, winner.score, next.players);
      }
    }
  }

  /**
   * Broadcast current state to board (used for board reconnection)
   */
  syncStateToBoard(): void {
    if (this.mode === 'authoritative') {
      const state = this.getCurrentState();
      this.syncService?.broadcastStateSync(state);
      this.persistence?.saveUndo(state.sessionId, state.rev, this.frames());
    }
  }

  /**
   * Load complete state as received from the authoritative host. This is the
   * mirror apply path (board and observer hosts); it never persists or broadcasts.
   */
  loadState(state: GameState): void {
    this.stateSubject.next(state);
    this.stateSignal.set(state);
  }

  /**
   * Adopt a saved game: the state as-is (its `rev` is kept) plus its undo
   * frames. Persists and broadcasts when authoritative.
   */
  restore(state: GameState, frames: UndoFrame[]): void {
    this.frames.set(frames.slice(-MAX_UNDO_FRAMES));
    this.earlyLockedUntil.clear();
    this.publish(transitions.normalizeState(state, state.rev, state.updatedAt));
  }

  /**
   * Revert the most recent undoable command. The restored state keeps the
   * current rules and current player names/keys/colours, and gets a NEW `rev`.
   * No legacy events (so no round splash) are emitted.
   */
  undo(): boolean {
    if (this.mode === 'mirror') return false;
    const frames = this.frames();
    const frame = frames[frames.length - 1];
    if (!frame) return false;

    const current = this.getCurrentState();
    this.frames.set(frames.slice(0, -1));
    this.earlyLockedUntil.clear();
    this.publish(
      transitions.normalizeState(
        transitions.restoreFrame(current, frame),
        current.rev + 1,
        this.now(),
      ),
    );
    return true;
  }

  // ========== Game Lifecycle ==========

  /**
   * Initialize game with players and content. Scores are reset to 0 and the
   * undo stack is cleared.
   */
  initializeGame(players: Player[], gameSet: GameSet, rules?: Partial<GameRules>): void {
    if (this.mode === 'mirror') return;
    this.frames.set([]);
    this.earlyLockedUntil.clear();
    const loaded = this.run(transitions.initializeGame, { players, gameSet, rules }, { silent: true });
    if (loaded && this.mode === 'authoritative') {
      // Same board splash as entering Round 2.
      this.syncService?.broadcastRoundChanged('round1');
    }
  }

  /** Same players and game set, scores 0, fresh board. Clears the undo stack. */
  newGame(): void {
    if (this.mode === 'mirror') return;
    this.frames.set([]);
    this.earlyLockedUntil.clear();
    this.run(transitions.newGame, undefined, { silent: true });
  }

  /**
   * Start a specific round. Per-round used clues are kept, so re-entering a
   * round shows its progress. Clears the active clue, buzz, wager and timer.
   */
  startRound(round: RoundType): void {
    if (round === 'final') {
      this.startFinalJeopardy();
      return;
    }
    const label = round === 'round1' ? 'Go to Round 1' : 'Go to Round 2';
    if (this.run(transitions.startRound, { round }, { undo: label }) && this.mode === 'authoritative') {
      // Drives the board's round splash. Deliberately not sent on undo.
      this.syncService?.broadcastRoundChanged(round);
    }
  }

  /**
   * Advance to next round
   */
  advanceRound(): void {
    const state = this.getCurrentState();
    if (state.currentRound === 'round1') {
      this.startRound('round2');
    } else if (state.currentRound === 'round2') {
      this.startFinalJeopardy();
    }
  }

  /**
   * End game immediately with the current top scorers as winners
   */
  endGame(): void {
    this.run(transitions.endGame, undefined, { undo: 'End game' });
  }

  // ========== Player Management ==========

  /**
   * Add a new player (always starts at $0; the first player takes control)
   */
  addPlayer(playerData: Omit<Player, 'id'>): string {
    const playerId = generateUUID();
    const player: Player = { ...playerData, id: playerId };
    this.run(transitions.addPlayer, { player }, { undo: `Add ${player.name}` });
    return playerId;
  }

  /**
   * Remove a player. Clears their buzz, lockout, timer, Daily Double responder
   * slot and Final entries. Their ledger entries stay, so undo restores the score.
   */
  removePlayer(playerId: string): void {
    const name = this.getCurrentState().players.find(player => player.id === playerId)?.name;
    this.run(transitions.removePlayer, { playerId }, { undo: `Remove ${name ?? 'player'}` });
  }

  /**
   * Update player properties (name, buzzer key, colour). Scores are ignored here.
   */
  updatePlayer(playerId: string, updates: Partial<Omit<Player, 'id'>>): void {
    this.run(transitions.updatePlayer, { playerId, updates });
  }

  /**
   * Manual score change, recorded in the ledger.
   */
  adjustScore(playerId: string, delta: number, note?: string): void {
    const name = this.playerName(playerId);
    const label = name ? `Adjust – ${name} ${formatMoney(delta, { sign: 'always' })}` : 'Adjust score';
    this.run(transitions.adjustScore, { playerId, delta, note }, { undo: label });
  }

  /** Cancel one manual adjustment (the ledger keeps both entries). */
  voidAdjustment(entryId: string): void {
    const entry = this.getCurrentState().ledger.find(candidate => candidate.id === entryId);
    const name = entry ? this.playerName(entry.playerId) : null;
    const label =
      entry && name
        ? `Void adjustment – ${name} ${formatMoney(entry.delta, { sign: 'always' })}`
        : 'Void adjustment';
    this.run(transitions.voidAdjustment, { entryId }, { undo: label });
  }

  private playerName(playerId: string | null): string | null {
    return this.getCurrentState().players.find(player => player.id === playerId)?.name ?? null;
  }

  /**
   * Undo label for a ruling on the active clue, e.g. "Correct – Al +$200" or
   * "Incorrect – Al -$200" (the amount is what the ruling will change).
   */
  private rulingLabel(ruling: Ruling): string {
    const state = this.getCurrentState();
    const active = state.activeClue;
    const name = this.playerName(transitions.activeResponderId(state));
    const word = ruling === 'correct' ? 'Correct' : 'Incorrect';
    if (!active || !name) return `${word} ruling`;
    const basis = active.isDailyDouble ? (state.dailyDoubleWager ?? 0) : active.clue.value;
    const delta =
      ruling === 'correct' ? basis : state.rules.wrongAnswerSubtractsValue ? -basis : 0;
    return `${word} – ${name} ${formatMoney(delta, { sign: 'always' })}`;
  }

  /**
   * @deprecated Use `adjustScore`. Writes a manual ledger entry.
   */
  updatePlayerScore(playerId: string, delta: number): void {
    this.adjustScore(playerId, delta);
  }

  /**
   * @deprecated Use `adjustScore`. Writes a manual ledger entry for the difference.
   */
  setPlayerScore(playerId: string, score: number): void {
    const player = this.getCurrentState().players.find(candidate => candidate.id === playerId);
    if (!player) return;
    this.adjustScore(playerId, score - player.score, 'Score set');
  }

  /**
   * Set control player (who selects next clue). Does not change the responder
   * of an open Daily Double.
   */
  setControlPlayer(playerId: string | null): void {
    this.run(transitions.setControlPlayer, { playerId }, { undo: 'Change board control' });
  }

  // ========== Clue Management ==========

  /**
   * Select and display a clue
   */
  selectClue(categoryId: string, clueId: string): void {
    this.earlyLockedUntil.clear();
    this.run(transitions.selectClue, { categoryId, clueId }, { undo: 'Select clue' });
  }

  /**
   * @deprecated Mark a clue as used without opening it.
   */
  markClueUsed(clueId: string): void {
    this.run(transitions.markClueUsed, { clueId });
  }

  /** Correct: +value (or wager), control to the responder, clue closes as used. */
  ruleCorrect(): void {
    this.run(transitions.ruleCorrect, undefined, { undo: this.rulingLabel('correct') });
  }

  /**
   * Incorrect: -value (or a $0 entry). A Daily Double closes; a standard clue
   * locks the responder out and reopens, or closes when everyone is out.
   */
  ruleIncorrect(): void {
    this.run(transitions.ruleIncorrect, undefined, { undo: this.rulingLabel('incorrect') });
  }

  /** Close the active clue as used with no ruling. */
  closeClueNoResponse(): void {
    this.run(transitions.closeClueNoResponse, undefined, { undo: 'Close clue' });
  }

  /**
   * Take a settled clue off the board (the "Back to board" step that follows a
   * ruling when the correct response is shown on the board). Not an undo step:
   * Undo goes straight back to before the ruling.
   */
  dismissClue(): void {
    this.run(transitions.dismissClue, undefined);
  }

  /**
   * Close the active clue WITHOUT marking it used. By default, rulings made
   * during this opening are voided. Control is unchanged.
   */
  cancelActiveClue(opts?: { voidRulings?: boolean }): void {
    this.run(transitions.cancelActiveClue, opts, { undo: 'Cancel clue' });
  }

  /**
   * Put a played clue back on the board (rulings voided by default). Refused
   * while that clue is active.
   */
  returnClueToBoard(clueId: string, opts?: { voidRulings?: boolean }): void {
    this.run(
      transitions.returnClueToBoard,
      { clueId, voidRulings: opts?.voidRulings },
      { undo: 'Return clue to board' },
    );
  }

  /**
   * Flip, void (null) or add a ruling for a player on a clue, at any time.
   * Control does not move.
   */
  setClueRuling(clueId: string, playerId: string, ruling: Ruling | null): void {
    this.run(transitions.setClueRuling, { clueId, playerId, ruling }, { undo: 'Change ruling' });
  }

  /**
   * @deprecated Use `closeClueNoResponse`. Closes the active clue as used.
   */
  clearActiveClue(): void {
    this.closeClueNoResponse();
  }

  /**
   * Reveal correct response
   */
  revealCorrectResponse(): void {
    this.run(transitions.revealCorrectResponse, undefined);
  }

  // ========== Clue media transport ==========

  /** Start or continue the active clue's audio/video on every board. */
  playClueMedia(): void {
    this.run(transitions.playClueMedia, undefined);
  }

  /** Hold the active clue's audio/video where it is. */
  pauseClueMedia(): void {
    this.run(transitions.pauseClueMedia, undefined);
  }

  /** Play the active clue's audio/video from the beginning. */
  restartClueMedia(): void {
    this.run(transitions.restartClueMedia, undefined);
  }

  /** A board reported that the clip played to its end. */
  finishClueMedia(clueId: string, startedAt: number): void {
    this.run(transitions.finishClueMedia, { clueId, startedAt });
  }

  // ========== Buzzer Management ==========

  /**
   * A contestant pressed their buzzer. Only 'locked' changes state; an 'early'
   * press (host has not opened buzzers yet) locks that player out for
   * `rules.earlyBuzzLockoutMs`. A successful buzz on a standard clue starts the
   * response timer.
   */
  registerBuzz(playerId: string, at: number, source: 'host' | 'board'): BuzzResult {
    void source;
    if (this.mode === 'mirror') return 'closed';

    const state = this.getCurrentState();
    const now = this.now();
    const earlyLocked = (this.earlyLockedUntil.get(playerId) ?? 0) > now;
    const result = transitions.classifyBuzz(state, playerId, earlyLocked);

    if (result === 'locked') {
      this.earlyLockedUntil.clear();
      this.run(transitions.applyBuzz, { playerId });
      return result;
    }
    if (result === 'early') {
      this.earlyLockedUntil.set(playerId, now + Math.max(0, state.rules.earlyBuzzLockoutMs));
    }
    if (result !== 'unknown-player') {
      this.buzzRejectionSignal.set({ playerId, reason: result, at });
    }
    return result;
  }

  /** Host opens buzzing on the active standard clue (`hostOpensBuzzers` rule). */
  openBuzzers(): void {
    this.run(transitions.openBuzzers, undefined);
  }

  /** Let go of the held buzz without scoring, and reopen buzzing. */
  releaseBuzz(): void {
    this.run(transitions.releaseBuzz, undefined);
  }

  /**
   * @deprecated Use `openBuzzers`.
   */
  enableBuzzer(): void {
    this.run(transitions.enableBuzzer, undefined);
  }

  /**
   * @deprecated Legacy: force buzzing closed.
   */
  disableBuzzer(): void {
    this.run(transitions.disableBuzzer, undefined);
  }

  /**
   * @deprecated Use `registerBuzz`.
   */
  lockBuzz(playerId: string, timestamp: number): void {
    this.registerBuzz(playerId, timestamp, 'host');
  }

  /**
   * @deprecated Use `releaseBuzz`.
   */
  resetBuzz(): void {
    this.releaseBuzz();
  }

  /**
   * Reset the active clue's buzzing state: clear lockouts and reopen the buzzer.
   * Daily Doubles never open buzzing, so this is a no-op for them.
   */
  resetClue(): void {
    this.earlyLockedUntil.clear();
    this.run(transitions.resetClue, undefined);
  }

  /**
   * @deprecated Legacy: lock one player out and reopen buzzing.
   */
  addLockout(playerId: string): void {
    this.run(transitions.addLockout, { playerId });
  }

  /**
   * Clear all lockouts
   */
  clearLockouts(): void {
    this.run(transitions.setLockedOutPlayers, { playerIds: new Set<string>() });
  }

  /**
   * Set locked-out players
   */
  setLockedOutPlayers(playerIds: Set<string>): void {
    this.run(transitions.setLockedOutPlayers, { playerIds });
  }

  // ========== Response timer ==========

  /** Flag the countdown as expired. Never rules; the host decides what happens. */
  markResponseTimerExpired(clueId: string, playerId: string): void {
    this.run(transitions.markResponseTimerExpired, { clueId, playerId });
  }

  /** Hide the countdown without ruling. */
  dismissResponseTimer(): void {
    this.run(transitions.dismissResponseTimer, undefined);
  }

  // ========== Daily Double ==========

  /**
   * Set (or change) the Daily Double wager. Re-callable until the clue is ruled.
   */
  setDailyDoubleWager(wager: number): void {
    const name = this.playerName(this.getCurrentState().activeClue?.responderId ?? null);
    const label = name ? `Daily Double wager – ${name} ${formatMoney(wager)}` : 'Set Daily Double wager';
    this.run(transitions.setDailyDoubleWager, { wager }, { undo: label });
  }

  /** Change who answers the open Daily Double. */
  setDailyDoubleResponder(playerId: string): void {
    this.run(
      transitions.setDailyDoubleResponder,
      { playerId },
      { undo: 'Change Daily Double responder' },
    );
  }

  // ========== Final Jeopardy ==========

  /**
   * Start Final Jeopardy at the 'intro' title card (category hidden). Clears
   * the active clue, buzz, wager and timer.
   */
  startFinalJeopardy(): void {
    this.run(transitions.startFinalJeopardy, undefined, { undo: 'Start Final Jeopardy' });
  }

  /**
   * Set Final Jeopardy wager for a player. No-op once that player is ruled.
   */
  setFinalWager(playerId: string, wager: number): void {
    this.run(transitions.setFinalWager, { playerId, wager }, { undo: 'Set Final wager' });
  }

  /**
   * Set Final Jeopardy response for a player
   */
  setFinalResponse(playerId: string, response: string): void {
    this.run(transitions.setFinalResponse, { playerId, response });
  }

  /**
   * Rule, re-rule or clear (null) a Final response. Re-callable until the game
   * is complete; each player is only ever scored once.
   */
  setFinalRuling(playerId: string, correct: boolean | null): void {
    const state = this.getCurrentState();
    const name = this.playerName(playerId);
    let label = 'Final ruling';
    if (name && correct === null) {
      label = `Final ruling cleared – ${name}`;
    } else if (name) {
      const wager = state.finalJeopardyState?.wagers.get(playerId) ?? 0;
      label = `Final ${correct ? 'correct' : 'incorrect'} – ${name} ${formatMoney(correct ? wager : -wager, { sign: 'always' })}`;
    }
    this.run(transitions.setFinalRuling, { playerId, correct }, { undo: label });
  }

  /**
   * @deprecated Use `setFinalRuling`.
   */
  adjudicateFinalResponse(playerId: string, correct: boolean): void {
    this.setFinalRuling(playerId, correct);
  }

  /** Set how much of one contestant's Final result the board shows. */
  setFinalReveal(playerId: string, step: FinalRevealStep): void {
    this.run(transitions.setFinalReveal, { playerId, step });
  }

  /** Allow the board to show the Final correct response. */
  revealFinalCorrectResponse(): void {
    this.run(transitions.revealFinalCorrectResponse, undefined);
  }

  /**
   * Transition Final Jeopardy phase
   */
  transitionFinalPhase(phase: FinalJeopardyPhase): void {
    this.run(transitions.transitionFinalPhase, { phase }, { undo: 'Final Jeopardy step' });
  }

  /**
   * Once every current player has a Final ruling: record all top scorers in
   * `winnerIds` and complete the game. Returns whether the winner was shown.
   */
  showWinner(): boolean {
    return this.run(transitions.showWinner, undefined, { undo: 'Show winner' });
  }

  /**
   * @deprecated Use `showWinner`.
   */
  determineWinner(): void {
    this.showWinner();
  }

  /** Clear the ledger and Final data; board progress is kept. Undoable. */
  resetScores(): void {
    this.run(transitions.resetScores, undefined, { undo: 'Reset scores', keepLedger: true });
  }

  // ========== Rules Management ==========

  /**
   * Update game rules
   */
  updateRules(rules: Partial<GameRules>): void {
    this.run(transitions.updateRules, { rules });
  }

  /**
   * Get current rules
   */
  getRules(): GameRules {
    return this.getCurrentState().rules;
  }

  // ========== Utility ==========

  /**
   * Check if current round is complete
   */
  isRoundComplete(): boolean {
    return isRoundComplete(this.getCurrentState());
  }

  /**
   * Get winner
   */
  getWinner(): Player | null {
    return getWinner(this.getCurrentState().players);
  }

  /**
   * Export game state as JSON
   */
  exportGameState(): string {
    return serializeState(this.getCurrentState(), 2);
  }

  /**
   * Import game state from JSON written by `exportGameState`. Clears the undo stack.
   */
  importGameState(json: string): ValidationResult {
    const state = deserializeState(json);
    if (!state) {
      return {
        valid: false,
        errors: [{
          path: '/',
          message: 'Failed to parse JSON: not a saved game state',
          code: 'PARSE_ERROR',
          severity: 'error',
        }],
      };
    }
    if (this.mode !== 'mirror') {
      this.restore(state, []);
    }
    return { valid: true, errors: [] };
  }
}
