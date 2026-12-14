/**
 * Synchronization event models for BroadcastChannel communication
 */

import { Player } from './player.model';
import { RoundType } from './game-content.model';
import { ActiveClue, FinalJeopardyPhase, GameState } from './game-state.model';

/**
 * Base interface for BroadcastChannel messages
 */
export interface SyncEvent<T = unknown> {
  type: SyncEventType;
  timestamp: number;           // DOMHighResTimeStamp
  payload: T;
}

/**
 * Sync event type discriminator
 */
export type SyncEventType =
  | 'STATE_SYNC'                // Full state update
  | 'ROUND_CHANGED'             // Round transition
  | 'CLUE_SELECTED'             // Clue opened
  | 'CLUE_CLEARED'              // Return to board
  | 'BUZZ_ENABLED'              // Buzzer enabled/disabled
  | 'BUZZ_LOCKED'               // Someone buzzed in
  | 'BUZZ_RESET'                // Buzz cleared
  | 'SCORES_UPDATED'            // Score changes
  | 'BOARD_READY'               // Board requests sync
  | 'CORRECT_RESPONSE_REVEALED' // Answer shown
  | 'DAILY_DOUBLE_WAGER'        // Daily Double wager set
  | 'FINAL_PHASE_CHANGED'       // Final Jeopardy phase change
  | 'WINNER_ANNOUNCED'          // Game complete with winner
  | 'BOARD_HEARTBEAT'           // Board -> host, every 2 s
  | 'BOARD_CLOSING'             // Board -> host, on pagehide
  | 'HOST_HEARTBEAT'            // Host -> all, every 2 s
  | 'BUZZ_KEY'                  // Board -> host, a buzzer key pressed in the board window
  | 'BOARD_MEDIA_STATUS'        // Board -> host, what happened to a clue media command
  | 'HOST_HELLO'                // Host <-> host, "is there a primary?"
  | 'HOST_CLAIM';               // Host <-> host, "I am the primary"

/**
 * Event payload interfaces
 */

export interface StateSyncPayload {
  gameState: GameState;
  hostId?: string;             // Sender; absent for states read from storage
}

export interface BoardHeartbeatPayload {
  boardInstanceId: string;
  at: number;                  // Epoch ms
  rev: number;                 // Revision the board is showing
  visible: boolean;            // document.visibilityState === 'visible'
  focused?: boolean;           // document.hasFocus(): buzzer keys pressed there are relayed
}

/** What a board did with the clue media transport it was told to follow. */
export type BoardMediaStatus =
  | 'playing'                  // Playback started (or resumed)
  | 'blocked'                  // The browser refused to play without a click in the board window
  | 'failed'                   // The media could not be loaded or decoded
  | 'ended';                   // The clip played to its end

export interface BoardMediaStatusPayload {
  boardInstanceId: string;
  clueId: string;
  status: BoardMediaStatus;
  startedAt: number | null;    // `mediaPlayback.startedAt` of the run this is about
}

export interface BoardClosingPayload {
  boardInstanceId: string;
}

export interface HostHeartbeatPayload {
  hostId: string;
  rev: number;
  at: number;                  // Epoch ms
}

export interface BuzzKeyPayload {
  key: string;                 // Normalised key; the host resolves it against its own players
  at: number;                  // Epoch ms
}

export interface HostMessagePayload {
  hostId: string;
  takeover?: boolean;          // HOST_CLAIM only: an observer is taking over on purpose
}

export interface HostMessage extends HostMessagePayload {
  type: 'HOST_HELLO' | 'HOST_CLAIM';
}

export interface BoardReadyPayload {
  requestSync: true;
  boardInstanceId: string;
}

export interface RoundChangedPayload {
  round: RoundType;
}

export interface ClueSelectedPayload {
  clue: ActiveClue;
}

export interface BuzzEnabledPayload {
  enabled: boolean;
}

export interface BuzzLockedPayload {
  playerId: string;
  playerName: string;
  timestamp: number;
}

export interface ScoresUpdatedPayload {
  players: Player[];
}

export interface CorrectResponseRevealedPayload {
  correctResponse: string;
}

export interface DailyDoubleWagerPayload {
  wager: number;
  playerId: string;
  playerName: string;
}

export interface FinalPhaseChangedPayload {
  phase: FinalJeopardyPhase;
  data?: unknown;
}

export interface WinnerAnnouncedPayload {
  winnerId: string;
  winnerName: string;
  finalScore: number;
  allPlayers: Player[];
}

/**
 * Type guards for sync events
 */
export function isStateSyncEvent(event: SyncEvent): event is SyncEvent<StateSyncPayload> {
  return event.type === 'STATE_SYNC';
}

export function isBoardReadyEvent(event: SyncEvent): event is SyncEvent<BoardReadyPayload> {
  return event.type === 'BOARD_READY';
}

export function isClueSelectedEvent(event: SyncEvent): event is SyncEvent<ClueSelectedPayload> {
  return event.type === 'CLUE_SELECTED';
}

export function isBuzzLockedEvent(event: SyncEvent): event is SyncEvent<BuzzLockedPayload> {
  return event.type === 'BUZZ_LOCKED';
}
