/**
 * Game state models representing the complete game state
 */

import { Player } from './player.model';
import { GameSet, RoundType, Clue } from './game-content.model';

/** The two rounds that have a clue board. */
export type BoardRound = 'round1' | 'round2';

/** A host ruling on a response. */
export type Ruling = 'correct' | 'incorrect';

/**
 * One score-affecting event. The ledger is append-only: corrections are made by
 * appending an entry that reverses an earlier one, never by editing.
 */
export interface LedgerEntry {
  id: string;
  seq: number;                          // 1-based position in the ledger
  at: number;                           // Epoch ms
  kind: 'clue' | 'final' | 'manual';
  playerId: string;
  delta: number;                        // 0 allowed (no-penalty incorrect)
  reason: string;
  clueId?: string;
  round?: RoundType;
  ruling?: Ruling;
  basis?: number;                       // Clue value or wager the delta was derived from
  reversesEntryId?: string;             // This entry cancels that one
}

/** Countdown shown while a contestant who buzzed in is answering. It never rules. */
export interface ResponseTimerState {
  playerId: string;
  clueId: string;
  startedAt: number;                    // Epoch ms (Date.now based)
  durationMs: number;
  expired: boolean;                     // Flagged by the primary host when time runs out
}

/** Outcome of a buzz attempt. Only 'locked' changes game state. */
export type BuzzResult =
  | 'locked'
  | 'closed'
  | 'early'
  | 'early-locked'
  | 'locked-out'
  | 'already-locked'
  | 'unknown-player';

/** Who may change game state in this window. */
export type AuthorityMode = 'authoritative' | 'mirror' | 'suspended';

/**
 * Snapshot taken before an undoable command. Held outside GameState and never
 * broadcast.
 */
export interface UndoFrame {
  label: string;
  at: number;                           // Epoch ms
  state: Omit<GameState, 'gameSet' | 'ledger' | 'rules'>;
  ledgerLength: number;                 // Undo truncates the ledger to this length
  ledger?: LedgerEntry[];               // Only when the command cleared the ledger
}

/**
 * Root state object managed by GameStateService
 * Host owns this state, board receives synchronized updates
 */
export interface GameState {
  // Game session metadata
  sessionId: string;                    // UUID for this game instance
  createdAt: Date;                      // When game was initialized
  rev: number;                          // +1 on every committed change
  updatedAt: number;                    // Epoch ms of the last commit
  
  // Current game phase
  phase: GamePhase;                     // Current phase of the game
  
  // Contestants
  players: Player[];                    // 2-3 contestants
  controlPlayerId: string | null;       // Player who can select next clue
  
  // Game content
  gameSet: GameSet | null;              // Loaded game content
  
  // Active round state
  currentRound: RoundType;              // 'round1' | 'round2' | 'final'
  usedClueIdsByRound: Record<BoardRound, string[]>; // Authoritative, in play order
  /** @deprecated Derived on every commit: the current round's used ids. */
  usedClueIds: Set<string>;

  // Scoring
  ledger: LedgerEntry[];                // Append-only; players[i].score is derived from it
  
  // Buzzer state
  buzzerEnabled: boolean;               // Whether contestants can buzz
  buzzLocked: boolean;                  // Whether a buzz is currently locked
  lockedPlayerId: string | null;        // Player who buzzed in
  lockedOutPlayerIds: Set<string>;      // Players locked out for current clue
  responseTimer: ResponseTimerState | null; // Countdown for the contestant who buzzed in
  
  // Active clue state
  activeClue: ActiveClue | null;        // Currently displayed clue
  
  // Daily Double state
  dailyDoubleWager: number | null;      // Current DD wager
  
  // Final Jeopardy state
  finalJeopardyState: FinalJeopardyState | null;
  
  // Game rules configuration
  rules: GameRules;                     // Configurable game rules
  
  // Winner tracking
  winnerIds: string[];                  // Co-champions; [] until the winner is shown
  /** @deprecated Derived on every commit: winnerIds[0] ?? null. */
  winnerId: string | null;
}

/**
 * Game phase enum representing current state of the game
 */
export type GamePhase = 
  | 'setup'           // Configuring contestants and settings
  | 'round1'          // Playing Jeopardy round
  | 'round2'          // Playing Double Jeopardy round
  | 'final-category'  // Showing Final Jeopardy category
  | 'final-wager'     // Collecting Final Jeopardy wagers
  | 'final-clue'      // Showing Final Jeopardy clue
  | 'final-response'  // Collecting Final Jeopardy responses
  | 'final-reveal'    // Revealing Final Jeopardy results
  | 'complete';       // Game finished, winner determined

/**
 * Currently displayed clue
 */
export interface ActiveClue {
  clue: Clue;                  // The clue data
  categoryTitle: string;       // Category name for display
  revealed: boolean;           // Whether correct response is shown
  startTime: number;           // DOMHighResTimeStamp when clue was selected
  isDailyDouble: boolean;      // Whether this is a Daily Double
  round: BoardRound;           // Round the clue belongs to
  categoryId: string;          // Category the clue belongs to
  responderId: string | null;  // Daily Double responder, fixed when the clue is selected
  openedAt: number;            // Epoch ms when this opening started (scopes cancel/void)
  /**
   * The clue is over (ruled or passed, and already marked used) but stays on
   * the board with its correct response until the host goes back to the board.
   * Only set when the "show correct response on board" rule is on.
   */
  settled?: boolean;
  /** Host-driven transport for an audio/video clue. Absent = not started. */
  mediaPlayback?: ClueMediaPlayback;
}

/**
 * Transport state for the active clue's audio or video. The host commands it;
 * every board plays, pauses and seeks its own element to match.
 */
export interface ClueMediaPlayback {
  status: 'playing' | 'paused' | 'ended';
  positionMs: number;          // Clip position at `startedAt` (playing) or where it is held
  startedAt: number | null;    // Epoch ms when playback (re)started; null unless playing
}

/**
 * Final Jeopardy progression state
 */
export interface FinalJeopardyState {
  phase: FinalJeopardyPhase;
  wagers: Map<string, number>;        // playerId → wager
  responses: Map<string, string>;     // playerId → response text
  adjudications: Map<string, boolean>; // playerId → correct/incorrect
  correctResponseRevealed: boolean;    // Whether the board may show the correct response
  playerReveal: Record<string, FinalRevealStep>; // playerId → how much the board has revealed
}

/**
 * How much of one contestant's Final result the board has revealed.
 * A missing entry means 'none'.
 */
export type FinalRevealStep = 'none' | 'response' | 'ruling' | 'score';

/**
 * Final Jeopardy phase enum
 */
export type FinalJeopardyPhase =
  | 'intro'               // Title card; the category is still hidden
  | 'category-reveal'
  | 'wager-collection'
  | 'clue-reveal'
  | 'response-collection'
  | 'adjudication';

/**
 * Configurable game rules
 */
export interface GameRules {
  // Scoring rules
  wrongAnswerSubtractsValue: boolean;     // Default: true
  /** @deprecated Inert: scores may always go negative. */
  allowNegativeScores: boolean;           // Default: true

  // Buzzer rules
  lockoutWrongResponder: boolean;         // Default: true
  /** @deprecated Inert: nothing reads this timeout. */
  buzzerTimeoutSeconds: number | null;    // Default: null (no timeout)
  responseTimeoutSeconds: number | null;  // Default: 10 seconds (countdown only, never rules)
  hostOpensBuzzers: boolean;              // Default: false (buzzers open when a clue is selected)
  earlyBuzzLockoutMs: number;             // Default: 250 (penalty for buzzing before open)
  
  // Display rules
  showCorrectResponseOnBoard: boolean;    // Default: false (host only)
  showWagersOnBoard: boolean;             // Default: false
  showResponsesOnBoard: boolean;          // Default: false (for Final J)
  
  // Value configuration
  /** @deprecated Clue values come from the loaded game set. */
  round1Values: number[];                 // Default: [200, 400, 600, 800, 1000]
  /** @deprecated Clue values come from the loaded game set. */
  round2Values: number[];                 // Default: [400, 800, 1200, 1600, 2000]
}

/**
 * Default game rules configuration
 */
export const DEFAULT_GAME_RULES: GameRules = {
  wrongAnswerSubtractsValue: true,
  allowNegativeScores: true,
  lockoutWrongResponder: true,
  buzzerTimeoutSeconds: null,
  responseTimeoutSeconds: 10,
  hostOpensBuzzers: false,
  earlyBuzzLockoutMs: 250,
  showCorrectResponseOnBoard: false,
  showWagersOnBoard: false,
  showResponsesOnBoard: false,
  round1Values: [200, 400, 600, 800, 1000],
  round2Values: [400, 800, 1200, 1600, 2000],
};

/**
 * Type guards for game phases
 */
export function isValidGamePhase(phase: string): phase is GamePhase {
  return ['setup', 'round1', 'round2', 'final-category', 'final-wager', 
          'final-clue', 'final-response', 'final-reveal', 'complete']
    .includes(phase);
}

export function isPlayingRound(phase: GamePhase): boolean {
  return phase === 'round1' || phase === 'round2';
}

export function isFinalJeopardy(phase: GamePhase): boolean {
  return phase.startsWith('final-');
}
