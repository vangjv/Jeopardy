/**
 * Pure game state transitions: one `(state, args, now) => GameState` per command.
 *
 * A transition returns the SAME state reference when the command does not apply,
 * which is how GameStateService tells a no-op from a change. Transitions never
 * mutate their input and never write `Player.score`, `usedClueIds`, `winnerId`,
 * `rev` or `updatedAt`: those are derived by `normalizeState` on every commit.
 */

import {
  ActiveClue,
  BoardRound,
  BuzzResult,
  ClueMediaPlayback,
  DEFAULT_GAME_RULES,
  FinalJeopardyPhase,
  FinalJeopardyState,
  FinalRevealStep,
  GameRules,
  GameState,
  LedgerEntry,
  Ruling,
  UndoFrame,
} from '../models/game-state.model';
import { Category, Clue, GameSet, RoundType } from '../models/game-content.model';
import { Player } from '../models/player.model';
import { generateUUID, getWinners } from './game-helpers';
import {
  appendEntry,
  effectiveFinalRuling,
  effectiveRulings,
  reverseEntry,
  scoreOf,
} from './ledger';
import { formatMoney } from './money';
import { isValidDailyDoubleWager } from './wager-calculator';

const BOARD_ROUNDS: readonly BoardRound[] = ['round1', 'round2'];

export function isBoardRound(round: RoundType): round is BoardRound {
  return round === 'round1' || round === 'round2';
}

// ========== Construction and normalisation ==========

export function createInitialState(now: number): GameState {
  return {
    sessionId: generateUUID(),
    createdAt: new Date(now),
    rev: 0,
    updatedAt: now,
    phase: 'setup',
    players: [],
    controlPlayerId: null,
    gameSet: null,
    currentRound: 'round1',
    usedClueIdsByRound: { round1: [], round2: [] },
    usedClueIds: new Set<string>(),
    ledger: [],
    buzzerEnabled: false,
    buzzLocked: false,
    lockedPlayerId: null,
    lockedOutPlayerIds: new Set<string>(),
    responseTimer: null,
    activeClue: null,
    dailyDoubleWager: null,
    finalJeopardyState: null,
    rules: { ...DEFAULT_GAME_RULES },
    winnerIds: [],
    winnerId: null,
  };
}

/**
 * Recompute every derived field. Called once per commit so that
 * `players[i].score === sum(ledger deltas for that player)` always holds.
 */
export function normalizeState(state: GameState, rev: number, now: number): GameState {
  const adjudications = state.finalJeopardyState?.adjudications;
  const players = state.players.map(player => {
    const score = scoreOf(state.ledger, player.id);
    const finalCorrect = adjudications?.get(player.id);
    if (player.score === score && player.finalCorrect === finalCorrect) {
      return player;
    }
    const next: Player = { ...player, score };
    if (finalCorrect === undefined) {
      delete next.finalCorrect;
    } else {
      next.finalCorrect = finalCorrect;
    }
    return next;
  });

  const usedInRound = isBoardRound(state.currentRound)
    ? state.usedClueIdsByRound[state.currentRound]
    : [];

  return {
    ...state,
    players,
    usedClueIds: new Set(usedInRound),
    winnerId: state.winnerIds[0] ?? null,
    rev,
    updatedAt: now,
  };
}

/**
 * Bring a state read from storage, an export file or an older build up to the
 * current shape. Missing scores history becomes one 'manual' ledger entry per
 * player so the score invariant holds.
 */
export function migrateState(input: GameState, now: number): GameState {
  const raw = input as unknown as Record<string, unknown>;
  const toSet = (value: unknown): Set<string> =>
    value instanceof Set ? (value as Set<string>) : new Set(Array.isArray(value) ? value : []);
  const toMap = <V>(value: unknown): Map<string, V> =>
    value instanceof Map ? (value as Map<string, V>) : new Map(Array.isArray(value) ? value : []);

  const currentRound = (input.currentRound ?? 'round1') as RoundType;
  const legacyUsed = Array.from(toSet(raw['usedClueIds']));
  const byRound = raw['usedClueIdsByRound'] as Partial<Record<BoardRound, string[]>> | undefined;
  const usedClueIdsByRound: Record<BoardRound, string[]> = {
    round1: [...(byRound?.round1 ?? (currentRound === 'round1' ? legacyUsed : []))],
    round2: [...(byRound?.round2 ?? (currentRound === 'round2' ? legacyUsed : []))],
  };

  const players = (input.players ?? []).map(player => ({ ...player }));
  let ledger: LedgerEntry[];
  if (Array.isArray(raw['ledger'])) {
    ledger = raw['ledger'] as LedgerEntry[];
  } else {
    ledger = [];
    for (const player of players) {
      if (Number.isFinite(player.score) && player.score !== 0) {
        ledger = appendEntry(
          ledger,
          { kind: 'manual', playerId: player.id, delta: player.score, reason: 'Carried over' },
          now,
        );
      }
    }
  }

  const final = input.finalJeopardyState as FinalJeopardyState | null | undefined;
  const finalJeopardyState: FinalJeopardyState | null = final
    ? {
        phase: final.phase,
        wagers: toMap<number>(final.wagers),
        responses: toMap<string>(final.responses),
        adjudications: toMap<boolean>(final.adjudications),
        correctResponseRevealed: final.correctResponseRevealed ?? false,
        playerReveal: { ...(final.playerReveal ?? {}) },
      }
    : null;

  const active = input.activeClue as ActiveClue | null | undefined;
  let activeClue: ActiveClue | null = null;
  if (active) {
    const located = input.gameSet ? findClue(input.gameSet, active.clue.id) : null;
    activeClue = {
      ...active,
      round: active.round ?? located?.round ?? (isBoardRound(currentRound) ? currentRound : 'round1'),
      categoryId: active.categoryId ?? located?.category.id ?? '',
      responderId:
        active.responderId !== undefined
          ? active.responderId
          : active.isDailyDouble
            ? (input.controlPlayerId ?? null)
            : null,
      openedAt: active.openedAt ?? now,
    };
  }

  const winnerIds = Array.isArray(raw['winnerIds'])
    ? (raw['winnerIds'] as string[])
    : typeof raw['winnerId'] === 'string'
      ? [raw['winnerId'] as string]
      : [];

  const migrated: GameState = {
    ...input,
    createdAt: input.createdAt instanceof Date ? input.createdAt : new Date(now),
    phase: input.phase ?? 'setup',
    players,
    controlPlayerId: input.controlPlayerId ?? null,
    gameSet: input.gameSet ?? null,
    currentRound,
    usedClueIdsByRound,
    ledger,
    buzzerEnabled: input.buzzerEnabled ?? false,
    buzzLocked: input.buzzLocked ?? false,
    lockedPlayerId: input.lockedPlayerId ?? null,
    lockedOutPlayerIds: toSet(raw['lockedOutPlayerIds']),
    responseTimer: input.responseTimer ?? null,
    activeClue,
    dailyDoubleWager: input.dailyDoubleWager ?? null,
    finalJeopardyState,
    rules: { ...DEFAULT_GAME_RULES, ...(input.rules ?? {}) },
    winnerIds,
  };

  const rev = typeof raw['rev'] === 'number' ? (raw['rev'] as number) : 0;
  const updatedAt = typeof raw['updatedAt'] === 'number' ? (raw['updatedAt'] as number) : now;
  return normalizeState(migrated, rev, updatedAt);
}

// ========== Lookups ==========

export interface LocatedClue {
  clue: Clue;
  category: Category;
  round: BoardRound;
}

/** Find a board clue in either round of a game set. */
export function findClue(gameSet: GameSet, clueId: string): LocatedClue | null {
  for (const round of BOARD_ROUNDS) {
    for (const category of gameSet[round]?.categories ?? []) {
      const clue = category.clues.find(candidate => candidate.id === clueId);
      if (clue) {
        return { clue, category, round };
      }
    }
  }
  return null;
}

function hasPlayer(state: GameState, playerId: string): boolean {
  return state.players.some(player => player.id === playerId);
}

function playerName(state: GameState, playerId: string): string {
  return state.players.find(player => player.id === playerId)?.name ?? 'Unknown player';
}

/** Buzz and timer fields for "no clue is open". */
function closedBuzzFields(): Pick<
  GameState,
  'buzzerEnabled' | 'buzzLocked' | 'lockedPlayerId' | 'lockedOutPlayerIds' | 'responseTimer'
> {
  return {
    buzzerEnabled: false,
    buzzLocked: false,
    lockedPlayerId: null,
    lockedOutPlayerIds: new Set<string>(),
    responseTimer: null,
  };
}

function withClueUsed(state: GameState, round: BoardRound, clueId: string): Record<BoardRound, string[]> {
  if (state.usedClueIdsByRound[round].includes(clueId)) {
    return state.usedClueIdsByRound;
  }
  return {
    ...state.usedClueIdsByRound,
    [round]: [...state.usedClueIdsByRound[round], clueId],
  };
}

/**
 * End the active clue and mark it used. With the "show correct response on
 * board" rule on, the clue first stays up with its response revealed
 * (`settled`); ending a settled clue (or the rule being off) takes it down.
 */
function closeActiveAsUsed(state: GameState, extra: Partial<GameState> = {}): GameState {
  const active = state.activeClue;
  if (!active) return state;
  if (state.rules.showCorrectResponseOnBoard && !active.settled) {
    return {
      ...state,
      ...closedBuzzFields(),
      activeClue: { ...active, revealed: true, settled: true },
      usedClueIdsByRound: withClueUsed(state, active.round, active.clue.id),
      ...extra,
    };
  }
  return {
    ...state,
    ...closedBuzzFields(),
    activeClue: null,
    dailyDoubleWager: null,
    usedClueIdsByRound: withClueUsed(state, active.round, active.clue.id),
    ...extra,
  };
}

/** The contestant a ruling on the active clue would apply to, if one is due. */
export function activeResponderId(state: GameState): string | null {
  const active = state.activeClue;
  if (!active || active.settled) return null;
  if (active.isDailyDouble) {
    return state.dailyDoubleWager !== null ? active.responderId : null;
  }
  return state.buzzLocked ? state.lockedPlayerId : null;
}

function activeBasis(state: GameState): number {
  const active = state.activeClue as ActiveClue;
  return active.isDailyDouble ? (state.dailyDoubleWager ?? 0) : active.clue.value;
}

function incorrectDelta(rules: GameRules, basis: number): number {
  return rules.wrongAnswerSubtractsValue && basis !== 0 ? -basis : 0;
}

// ========== Game lifecycle ==========

export function initializeGame(
  state: GameState,
  args: { players: Player[]; gameSet: GameSet; rules?: Partial<GameRules> },
  now: number,
): GameState {
  const players = args.players.map(player => {
    const { finalWager: _w, finalResponse: _r, finalCorrect: _c, ...rest } = player;
    return { ...rest, score: 0 };
  });
  return {
    ...createInitialState(now),
    rev: state.rev,
    phase: 'round1',
    players,
    controlPlayerId: players[0]?.id ?? null,
    gameSet: args.gameSet,
    rules: { ...DEFAULT_GAME_RULES, ...state.rules, ...args.rules },
  };
}

/** Same players and content, scores zeroed, fresh board. */
export function newGame(state: GameState, _args: void, now: number): GameState {
  if (state.gameSet) {
    return initializeGame(state, { players: state.players, gameSet: state.gameSet }, now);
  }
  return {
    ...createInitialState(now),
    rev: state.rev,
    players: state.players.map(player => ({ ...player, score: 0 })),
    controlPlayerId: state.players[0]?.id ?? null,
    rules: state.rules,
  };
}

export function startRound(state: GameState, args: { round: RoundType }, now: number): GameState {
  if (args.round === 'final') {
    return startFinalJeopardy(state, undefined, now);
  }
  return {
    ...state,
    ...closedBuzzFields(),
    phase: args.round,
    currentRound: args.round,
    activeClue: null,
    dailyDoubleWager: null,
    winnerIds: [],
  };
}

export function startFinalJeopardy(state: GameState, _args: void, _now: number): GameState {
  const existing = state.finalJeopardyState;
  if (state.currentRound === 'final' && existing && state.phase !== 'complete') {
    return state;
  }
  return {
    ...state,
    ...closedBuzzFields(),
    phase: 'final-category',
    currentRound: 'final',
    activeClue: null,
    dailyDoubleWager: null,
    winnerIds: [],
    // Re-entering Final keeps wagers and rulings: the ledger already holds their scores.
    finalJeopardyState: existing ?? {
      phase: 'intro',
      wagers: new Map<string, number>(),
      responses: new Map<string, string>(),
      adjudications: new Map<string, boolean>(),
      correctResponseRevealed: false,
      playerReveal: {},
    },
  };
}

export function endGame(state: GameState, _args: void, _now: number): GameState {
  return {
    ...state,
    phase: 'complete',
    winnerIds: getWinners(state.players).map(player => player.id),
  };
}

// ========== Players and rules ==========

export function addPlayer(state: GameState, args: { player: Player }, _now: number): GameState {
  if (hasPlayer(state, args.player.id)) return state;
  const players = [...state.players, { ...args.player, score: 0 }];
  return {
    ...state,
    players,
    controlPlayerId: state.controlPlayerId ?? (players.length === 1 ? args.player.id : null),
  };
}

export function removePlayer(state: GameState, args: { playerId: string }, _now: number): GameState {
  const { playerId } = args;
  if (!hasPlayer(state, playerId)) return state;

  const players = state.players.filter(player => player.id !== playerId);
  const next: GameState = { ...state, players };

  if (state.controlPlayerId === playerId) {
    next.controlPlayerId = players[0]?.id ?? null;
  }
  if (state.lockedPlayerId === playerId) {
    next.buzzLocked = false;
    next.lockedPlayerId = null;
    next.buzzerEnabled =
      state.activeClue !== null && !state.activeClue.isDailyDouble && !state.activeClue.settled;
  }
  if (state.responseTimer?.playerId === playerId) {
    next.responseTimer = null;
  }
  if (state.lockedOutPlayerIds.has(playerId)) {
    const lockedOut = new Set(state.lockedOutPlayerIds);
    lockedOut.delete(playerId);
    next.lockedOutPlayerIds = lockedOut;
  }
  if (state.activeClue?.responderId === playerId) {
    next.activeClue = { ...state.activeClue, responderId: null };
  }
  if (state.finalJeopardyState) {
    const final = state.finalJeopardyState;
    const wagers = new Map(final.wagers);
    const responses = new Map(final.responses);
    const adjudications = new Map(final.adjudications);
    const { [playerId]: _removed, ...playerReveal } = final.playerReveal;
    wagers.delete(playerId);
    responses.delete(playerId);
    adjudications.delete(playerId);
    next.finalJeopardyState = { ...final, wagers, responses, adjudications, playerReveal };
  }
  if (state.winnerIds.includes(playerId)) {
    next.winnerIds = state.winnerIds.filter(id => id !== playerId);
  }
  return next;
}

export function updatePlayer(
  state: GameState,
  args: { playerId: string; updates: Partial<Omit<Player, 'id'>> },
  _now: number,
): GameState {
  if (!hasPlayer(state, args.playerId)) return state;
  // Scores only change through the ledger.
  const { score: _score, ...updates } = args.updates;
  return {
    ...state,
    players: state.players.map(player =>
      player.id === args.playerId ? { ...player, ...updates } : player,
    ),
  };
}

export function setControlPlayer(
  state: GameState,
  args: { playerId: string | null },
  _now: number,
): GameState {
  if (args.playerId === state.controlPlayerId) return state;
  if (args.playerId !== null && !hasPlayer(state, args.playerId)) return state;
  return { ...state, controlPlayerId: args.playerId };
}

export function updateRules(
  state: GameState,
  args: { rules: Partial<GameRules> },
  _now: number,
): GameState {
  return { ...state, rules: { ...state.rules, ...args.rules } };
}

// ========== Clue lifecycle ==========

export function selectClue(
  state: GameState,
  args: { categoryId: string; clueId: string },
  now: number,
): GameState {
  if (!state.gameSet || state.activeClue || !isBoardRound(state.currentRound)) return state;
  const round = state.currentRound;
  if (state.usedClueIdsByRound[round].includes(args.clueId)) return state;

  const category = state.gameSet[round]?.categories.find(item => item.id === args.categoryId);
  const clue = category?.clues.find(item => item.id === args.clueId);
  if (!category || !clue) return state;

  const activeClue: ActiveClue = {
    clue,
    categoryTitle: category.title,
    revealed: false,
    startTime: now,
    isDailyDouble: clue.dailyDouble,
    round,
    categoryId: category.id,
    responderId: clue.dailyDouble ? state.controlPlayerId : null,
    openedAt: now,
  };

  return {
    ...state,
    ...closedBuzzFields(),
    activeClue,
    dailyDoubleWager: null,
    buzzerEnabled: !clue.dailyDouble && !state.rules.hostOpensBuzzers,
  };
}

/** Legacy: mark a clue used without opening it. */
export function markClueUsed(state: GameState, args: { clueId: string }, _now: number): GameState {
  const located = state.gameSet ? findClue(state.gameSet, args.clueId) : null;
  const round = located?.round ?? (isBoardRound(state.currentRound) ? state.currentRound : null);
  if (!round) return state;
  const usedClueIdsByRound = withClueUsed(state, round, args.clueId);
  return usedClueIdsByRound === state.usedClueIdsByRound ? state : { ...state, usedClueIdsByRound };
}

export function revealCorrectResponse(state: GameState, _args: void, _now: number): GameState {
  if (!state.activeClue || state.activeClue.revealed) return state;
  return { ...state, activeClue: { ...state.activeClue, revealed: true } };
}

/** +value (or wager) to the responder, who takes control; the clue closes as used. */
export function ruleCorrect(state: GameState, _args: void, now: number): GameState {
  const active = state.activeClue;
  const responderId = activeResponderId(state);
  if (!active || !responderId || !hasPlayer(state, responderId)) return state;

  const basis = activeBasis(state);
  const ledger = appendEntry(
    state.ledger,
    {
      kind: 'clue',
      playerId: responderId,
      delta: basis,
      reason: `Correct: ${active.categoryTitle} ${formatMoney(basis)}`,
      clueId: active.clue.id,
      round: active.round,
      ruling: 'correct',
      basis,
    },
    now,
  );
  return closeActiveAsUsed(state, { ledger, controlPlayerId: responderId });
}

/**
 * -value (or a 0 entry when wrong answers do not subtract). A Daily Double closes;
 * a standard clue locks the responder out (when the rule is on) and reopens, or
 * closes when nobody is left to buzz.
 */
export function ruleIncorrect(state: GameState, _args: void, now: number): GameState {
  const active = state.activeClue;
  const responderId = activeResponderId(state);
  if (!active || !responderId || !hasPlayer(state, responderId)) return state;

  const basis = activeBasis(state);
  const ledger = appendEntry(
    state.ledger,
    {
      kind: 'clue',
      playerId: responderId,
      delta: incorrectDelta(state.rules, basis),
      reason: `Incorrect: ${active.categoryTitle} ${formatMoney(basis)}`,
      clueId: active.clue.id,
      round: active.round,
      ruling: 'incorrect',
      basis,
    },
    now,
  );

  if (active.isDailyDouble) {
    return closeActiveAsUsed(state, { ledger });
  }

  let lockedOutPlayerIds = state.lockedOutPlayerIds;
  if (state.rules.lockoutWrongResponder) {
    lockedOutPlayerIds = new Set(state.lockedOutPlayerIds);
    lockedOutPlayerIds.add(responderId);
    const everyoneOut =
      state.players.length > 0 && state.players.every(player => lockedOutPlayerIds.has(player.id));
    if (everyoneOut) {
      return closeActiveAsUsed(state, { ledger });
    }
  }

  return {
    ...state,
    ledger,
    lockedOutPlayerIds,
    buzzLocked: false,
    lockedPlayerId: null,
    buzzerEnabled: true,
    responseTimer: null,
  };
}

export function closeClueNoResponse(state: GameState, _args: void, _now: number): GameState {
  return closeActiveAsUsed(state);
}

/** Take a settled clue (response shown after its ruling) off the board. */
export function dismissClue(state: GameState, _args: void, _now: number): GameState {
  return state.activeClue?.settled ? closeActiveAsUsed(state) : state;
}

function voidRulings(
  ledger: LedgerEntry[],
  clueId: string,
  now: number,
  since = Number.NEGATIVE_INFINITY,
): LedgerEntry[] {
  let next = ledger;
  for (const ruling of effectiveRulings(ledger, clueId)) {
    if (ruling.at >= since) {
      next = reverseEntry(next, ruling.entryId, now, 'Ruling voided');
    }
  }
  return next;
}

/** Close the active clue WITHOUT marking it used; control is unchanged. */
export function cancelActiveClue(
  state: GameState,
  args: { voidRulings?: boolean } | undefined,
  now: number,
): GameState {
  const active = state.activeClue;
  if (!active) return state;
  const ledger =
    (args?.voidRulings ?? true)
      ? voidRulings(state.ledger, active.clue.id, now, active.openedAt)
      : state.ledger;
  return {
    ...state,
    ...closedBuzzFields(),
    ledger,
    activeClue: null,
    dailyDoubleWager: null,
    // A settled clue was already marked used: cancelling puts it back.
    usedClueIdsByRound: active.settled
      ? {
          ...state.usedClueIdsByRound,
          [active.round]: state.usedClueIdsByRound[active.round].filter(id => id !== active.clue.id),
        }
      : state.usedClueIdsByRound,
  };
}

/** Put a played clue back on the board. Refused while that clue is active. */
export function returnClueToBoard(
  state: GameState,
  args: { clueId: string; voidRulings?: boolean },
  now: number,
): GameState {
  if (state.activeClue?.clue.id === args.clueId) return state;
  const round = BOARD_ROUNDS.find(item => state.usedClueIdsByRound[item].includes(args.clueId));
  if (!round) return state;

  return {
    ...state,
    usedClueIdsByRound: {
      ...state.usedClueIdsByRound,
      [round]: state.usedClueIdsByRound[round].filter(id => id !== args.clueId),
    },
    ledger: (args.voidRulings ?? true) ? voidRulings(state.ledger, args.clueId, now) : state.ledger,
  };
}

/**
 * Flip, void (ruling null) or add a ruling for one player on one clue. Uses the
 * original basis and the current wrong-answer rule. Control, used state,
 * lockouts and other entries are untouched.
 */
export function setClueRuling(
  state: GameState,
  args: { clueId: string; playerId: string; ruling: Ruling | null },
  now: number,
): GameState {
  const located = state.gameSet ? findClue(state.gameSet, args.clueId) : null;
  if (!located) return state;

  const rulings = effectiveRulings(state.ledger, args.clueId);
  const existing = rulings.filter(ruling => ruling.playerId === args.playerId).pop() ?? null;
  if ((existing?.ruling ?? null) === args.ruling) return state;
  if (args.ruling !== null && !hasPlayer(state, args.playerId)) return state;

  let ledger = state.ledger;
  if (existing) {
    ledger = reverseEntry(ledger, existing.entryId, now, 'Ruling changed');
  }
  if (args.ruling !== null) {
    const isActive = state.activeClue?.clue.id === args.clueId;
    const basis =
      existing?.basis ??
      rulings[0]?.basis ??
      (isActive && state.activeClue?.isDailyDouble && state.dailyDoubleWager !== null
        ? state.dailyDoubleWager
        : located.clue.value);
    const correct = args.ruling === 'correct';
    ledger = appendEntry(
      ledger,
      {
        kind: 'clue',
        playerId: args.playerId,
        delta: correct ? basis : incorrectDelta(state.rules, basis),
        reason: `${correct ? 'Correct' : 'Incorrect'} (corrected): ${located.category.title} ${formatMoney(basis)}`,
        clueId: args.clueId,
        round: located.round,
        ruling: args.ruling,
        basis,
      },
      now,
    );
  }
  return { ...state, ledger };
}

/** Largest single manual adjustment, in either direction. */
export const MAX_MANUAL_ADJUSTMENT = 100_000;

/** Manual adjustments that still count (not reversals, not reversed), oldest first. */
export function effectiveAdjustments(ledger: readonly LedgerEntry[]): LedgerEntry[] {
  const reversed = new Set(ledger.map(entry => entry.reversesEntryId).filter(Boolean));
  return ledger.filter(
    entry => entry.kind === 'manual' && !entry.reversesEntryId && !reversed.has(entry.id),
  );
}

/** Cancel one manual adjustment by appending its reversal. */
export function voidAdjustment(state: GameState, args: { entryId: string }, now: number): GameState {
  const target = state.ledger.find(entry => entry.id === args.entryId);
  if (!target || target.kind !== 'manual') return state;
  const ledger = reverseEntry(state.ledger, target.id, now, `Voided: ${target.reason}`);
  return ledger === state.ledger ? state : { ...state, ledger };
}

export function adjustScore(
  state: GameState,
  args: { playerId: string; delta: number; note?: string },
  now: number,
): GameState {
  if (!hasPlayer(state, args.playerId) || !Number.isFinite(args.delta) || args.delta === 0) {
    return state;
  }
  if (Math.abs(args.delta) > MAX_MANUAL_ADJUSTMENT) return state;
  const ledger = appendEntry(
    state.ledger,
    {
      kind: 'manual',
      playerId: args.playerId,
      delta: args.delta,
      reason: args.note?.trim() || 'Manual adjustment',
    },
    now,
  );
  return { ...state, ledger };
}

// ========== Clue media transport ==========

/** Whether the active clue has audio or video the host can drive. */
export function hasPlayableMedia(active: ActiveClue | null): active is ActiveClue {
  const type = active?.clue.media?.type;
  return type === 'audio' || type === 'video';
}

/** Where a clip is at `now`, in ms from its start (not clamped to its length). */
export function mediaPositionAt(playback: ClueMediaPlayback | undefined, now: number): number {
  if (!playback) return 0;
  if (playback.status === 'playing' && playback.startedAt !== null) {
    return Math.max(0, playback.positionMs + (now - playback.startedAt));
  }
  return Math.max(0, playback.positionMs);
}

function withPlayback(state: GameState, mediaPlayback: ClueMediaPlayback): GameState {
  return { ...state, activeClue: { ...(state.activeClue as ActiveClue), mediaPlayback } };
}

/** Start the clip, or continue it from where it was paused. A finished clip starts over. */
export function playClueMedia(state: GameState, _args: void, now: number): GameState {
  const active = state.activeClue;
  if (!hasPlayableMedia(active)) return state;
  const current = active.mediaPlayback;
  if (current?.status === 'playing') return state;
  const positionMs = current?.status === 'paused' ? current.positionMs : 0;
  return withPlayback(state, { status: 'playing', positionMs, startedAt: now });
}

/** Hold the clip where it is. */
export function pauseClueMedia(state: GameState, _args: void, now: number): GameState {
  const active = state.activeClue;
  if (!hasPlayableMedia(active) || active.mediaPlayback?.status !== 'playing') return state;
  return withPlayback(state, {
    status: 'paused',
    positionMs: mediaPositionAt(active.mediaPlayback, now),
    startedAt: null,
  });
}

/** Play the clip from the beginning, whatever it was doing. */
export function restartClueMedia(state: GameState, _args: void, now: number): GameState {
  const active = state.activeClue;
  if (!hasPlayableMedia(active)) return state;
  return withPlayback(state, { status: 'playing', positionMs: 0, startedAt: now });
}

/**
 * A board reported that the clip played to its end. Ignored unless it is about
 * the playback run that is current (same clue, same start time).
 */
export function finishClueMedia(
  state: GameState,
  args: { clueId: string; startedAt: number },
  _now: number,
): GameState {
  const active = state.activeClue;
  if (!hasPlayableMedia(active) || active.clue.id !== args.clueId) return state;
  const current = active.mediaPlayback;
  if (current?.status !== 'playing' || current.startedAt !== args.startedAt) return state;
  return withPlayback(state, { status: 'ended', positionMs: 0, startedAt: null });
}

// ========== Daily Double ==========

export function setDailyDoubleResponder(
  state: GameState,
  args: { playerId: string },
  _now: number,
): GameState {
  const active = state.activeClue;
  if (!active?.isDailyDouble || active.settled || active.responderId === args.playerId) return state;
  if (!hasPlayer(state, args.playerId)) return state;
  return { ...state, activeClue: { ...active, responderId: args.playerId } };
}

/**
 * Re-callable until the Daily Double is ruled (the ruling closes the clue).
 * Refused unless the wager is a whole dollar amount inside the responder's
 * range ($5 up to the greater of their score and the round's top clue value).
 */
export function setDailyDoubleWager(state: GameState, args: { wager: number }, _now: number): GameState {
  const active = state.activeClue;
  if (!active?.isDailyDouble || active.settled) return state;
  const responder = state.players.find(player => player.id === active.responderId);
  if (!responder) return state;
  // The range is judged on the ledger score, not on a possibly stale `Player.score`.
  const scored = { ...responder, score: scoreOf(state.ledger, responder.id) };
  if (!isValidDailyDoubleWager(args.wager, scored, state)) return state;
  if (state.dailyDoubleWager === args.wager) return state;
  return {
    ...state,
    dailyDoubleWager: args.wager,
    // A Daily Double is answered only by its responder: buzzing never opens.
    buzzerEnabled: false,
    buzzLocked: false,
    lockedPlayerId: null,
    responseTimer: null,
  };
}

// ========== Buzzing ==========

/** Decide what a buzz attempt would do, without changing anything. */
export function classifyBuzz(state: GameState, playerId: string, earlyLocked: boolean): BuzzResult {
  if (!hasPlayer(state, playerId)) return 'unknown-player';
  const active = state.activeClue;
  if (!active || active.isDailyDouble || active.settled) return 'closed';
  if (state.lockedOutPlayerIds.has(playerId)) return 'locked-out';
  if (state.buzzLocked) return 'already-locked';
  if (earlyLocked) return 'early-locked';
  if (!state.buzzerEnabled) return state.rules.hostOpensBuzzers ? 'early' : 'closed';
  return 'locked';
}

/** Lock the buzz for a player (caller has checked `classifyBuzz` is 'locked'). */
export function applyBuzz(state: GameState, args: { playerId: string }, now: number): GameState {
  const active = state.activeClue;
  if (!active) return state;
  const seconds = state.rules.responseTimeoutSeconds;
  return {
    ...state,
    buzzLocked: true,
    lockedPlayerId: args.playerId,
    buzzerEnabled: false,
    responseTimer:
      seconds !== null && seconds > 0
        ? {
            playerId: args.playerId,
            clueId: active.clue.id,
            startedAt: now,
            durationMs: seconds * 1000,
            expired: false,
          }
        : null,
  };
}

/** Host opens buzzing on a standard clue (used when `hostOpensBuzzers` is on). */
export function openBuzzers(state: GameState, _args: void, _now: number): GameState {
  const active = state.activeClue;
  if (!active || active.isDailyDouble || active.settled) return state;
  if (state.buzzLocked || state.buzzerEnabled) return state;
  return { ...state, buzzerEnabled: true };
}

/** Let go of the held buzz without scoring and reopen buzzing. */
export function releaseBuzz(state: GameState, _args: void, _now: number): GameState {
  const active = state.activeClue;
  if (!active || active.isDailyDouble || active.settled || !state.buzzLocked) return state;
  return {
    ...state,
    buzzLocked: false,
    lockedPlayerId: null,
    buzzerEnabled: true,
    responseTimer: null,
  };
}

/** Clear lockouts and the held buzz on a standard clue, and reopen buzzing. */
export function resetClue(state: GameState, _args: void, _now: number): GameState {
  const active = state.activeClue;
  if (!active || active.isDailyDouble || active.settled) return state;
  return { ...state, ...closedBuzzFields(), buzzerEnabled: true };
}

/** Legacy: force buzzing open. No effect without a standard clue. */
export function enableBuzzer(state: GameState, _args: void, _now: number): GameState {
  const active = state.activeClue;
  if (!active || active.isDailyDouble || active.settled) return state;
  return {
    ...state,
    buzzerEnabled: true,
    buzzLocked: false,
    lockedPlayerId: null,
    responseTimer: null,
  };
}

/** Legacy: force buzzing closed. */
export function disableBuzzer(state: GameState, _args: void, _now: number): GameState {
  return state.buzzerEnabled ? { ...state, buzzerEnabled: false } : state;
}

/** Legacy: lock one player out and reopen buzzing. */
export function addLockout(state: GameState, args: { playerId: string }, _now: number): GameState {
  const active = state.activeClue;
  if (!active || active.isDailyDouble || active.settled) return state;
  const lockedOutPlayerIds = new Set(state.lockedOutPlayerIds);
  lockedOutPlayerIds.add(args.playerId);
  return {
    ...state,
    lockedOutPlayerIds,
    buzzLocked: false,
    lockedPlayerId: null,
    buzzerEnabled: true,
    responseTimer: null,
  };
}

export function setLockedOutPlayers(
  state: GameState,
  args: { playerIds: ReadonlySet<string> },
  _now: number,
): GameState {
  const same =
    args.playerIds.size === state.lockedOutPlayerIds.size &&
    Array.from(args.playerIds).every(id => state.lockedOutPlayerIds.has(id));
  return same ? state : { ...state, lockedOutPlayerIds: new Set(args.playerIds) };
}

// ========== Response timer ==========

export function markResponseTimerExpired(
  state: GameState,
  args: { clueId: string; playerId: string },
  _now: number,
): GameState {
  const timer = state.responseTimer;
  if (!timer || timer.expired || timer.clueId !== args.clueId || timer.playerId !== args.playerId) {
    return state;
  }
  return { ...state, responseTimer: { ...timer, expired: true } };
}

export function dismissResponseTimer(state: GameState, _args: void, _now: number): GameState {
  return state.responseTimer ? { ...state, responseTimer: null } : state;
}

// ========== Final Jeopardy ==========

/** No-op once that player has been ruled: clear the ruling first. */
export function setFinalWager(
  state: GameState,
  args: { playerId: string; wager: number },
  _now: number,
): GameState {
  const final = state.finalJeopardyState;
  if (!final || !hasPlayer(state, args.playerId)) return state;
  if (!Number.isFinite(args.wager) || args.wager < 0) return state;
  if (final.adjudications.has(args.playerId)) return state;
  if (final.wagers.get(args.playerId) === args.wager) return state;

  const wagers = new Map(final.wagers);
  wagers.set(args.playerId, args.wager);
  return { ...state, finalJeopardyState: { ...final, wagers } };
}

export function setFinalResponse(
  state: GameState,
  args: { playerId: string; response: string },
  _now: number,
): GameState {
  const final = state.finalJeopardyState;
  if (!final || !hasPlayer(state, args.playerId)) return state;
  if (final.responses.get(args.playerId) === args.response) return state;

  const responses = new Map(final.responses);
  responses.set(args.playerId, args.response);
  return { ...state, finalJeopardyState: { ...final, responses } };
}

/**
 * Rule, re-rule or clear (correct null) one Final response. Each change replaces
 * the previous score entry, so a player is only ever scored once. Uses the
 * stored wager. Refused once the game is complete.
 */
export function setFinalRuling(
  state: GameState,
  args: { playerId: string; correct: boolean | null },
  now: number,
): GameState {
  const final = state.finalJeopardyState;
  if (!final || state.phase === 'complete' || !hasPlayer(state, args.playerId)) return state;

  const current = final.adjudications.get(args.playerId) ?? null;
  if (current === args.correct) return state;

  let ledger = state.ledger;
  const existing = effectiveFinalRuling(ledger, args.playerId);
  if (existing) {
    ledger = reverseEntry(ledger, existing.entryId, now, 'Final ruling changed');
  }

  const adjudications = new Map(final.adjudications);
  if (args.correct === null) {
    adjudications.delete(args.playerId);
  } else {
    const wager = final.wagers.get(args.playerId) ?? 0;
    adjudications.set(args.playerId, args.correct);
    ledger = appendEntry(
      ledger,
      {
        kind: 'final',
        playerId: args.playerId,
        delta: args.correct ? wager : wager === 0 ? 0 : -wager,
        reason: `Final ${args.correct ? 'correct' : 'incorrect'}: ${playerName(state, args.playerId)} wagered ${formatMoney(wager)}`,
        round: 'final',
        ruling: args.correct ? 'correct' : 'incorrect',
        basis: wager,
      },
      now,
    );
  }

  return {
    ...state,
    ledger,
    finalJeopardyState: {
      ...final,
      adjudications,
      phase: args.correct === null ? final.phase : 'adjudication',
    },
  };
}

export function setFinalReveal(
  state: GameState,
  args: { playerId: string; step: FinalRevealStep },
  _now: number,
): GameState {
  const final = state.finalJeopardyState;
  if (!final || !hasPlayer(state, args.playerId)) return state;
  if ((final.playerReveal[args.playerId] ?? 'none') === args.step) return state;
  return {
    ...state,
    finalJeopardyState: {
      ...final,
      playerReveal: { ...final.playerReveal, [args.playerId]: args.step },
    },
  };
}

export function revealFinalCorrectResponse(state: GameState, _args: void, _now: number): GameState {
  const final = state.finalJeopardyState;
  if (!final || final.correctResponseRevealed) return state;
  return { ...state, finalJeopardyState: { ...final, correctResponseRevealed: true } };
}

export function transitionFinalPhase(
  state: GameState,
  args: { phase: FinalJeopardyPhase },
  _now: number,
): GameState {
  const final = state.finalJeopardyState;
  if (!final || final.phase === args.phase) return state;
  return { ...state, finalJeopardyState: { ...final, phase: args.phase } };
}

/** Whether every CURRENT player has a Final ruling (compares ids, not counts). */
export function allPlayersRuled(state: GameState): boolean {
  const final = state.finalJeopardyState;
  return (
    final !== null &&
    state.players.length > 0 &&
    state.players.every(player => final.adjudications.has(player.id))
  );
}

/** Every current player ruled → winnerIds (all top scorers) and phase 'complete'. */
export function showWinner(state: GameState, _args: void, _now: number): GameState {
  if (state.phase === 'complete' || !allPlayersRuled(state)) return state;
  const scored = state.players.map(player => ({
    ...player,
    score: scoreOf(state.ledger, player.id),
  }));
  return {
    ...state,
    phase: 'complete',
    winnerIds: getWinners(scored).map(player => player.id),
  };
}

/** Clear the ledger and Final data; board progress is kept. */
export function resetScores(state: GameState, _args: void, _now: number): GameState {
  const final = state.finalJeopardyState;
  return {
    ...state,
    ledger: [],
    winnerIds: [],
    phase: state.phase === 'complete' && state.currentRound === 'final' ? 'final-category' : state.phase,
    finalJeopardyState: final
      ? {
          ...final,
          // Wagers are gone, so anything past the wager stage goes back to it
          // (the category stays revealed) and wagers are collected again.
          phase:
            final.phase === 'intro' || final.phase === 'category-reveal'
              ? final.phase
              : 'wager-collection',
          wagers: new Map<string, number>(),
          responses: new Map<string, string>(),
          adjudications: new Map<string, boolean>(),
          correctResponseRevealed: false,
          playerReveal: {},
        }
      : null,
  };
}

// ========== Undo ==========

export function captureFrame(
  state: GameState,
  label: string,
  now: number,
  includeLedger = false,
): UndoFrame {
  const { gameSet: _gameSet, ledger, rules: _rules, ...rest } = state;
  const frame: UndoFrame = { label, at: now, state: rest, ledgerLength: ledger.length };
  if (includeLedger) {
    frame.ledger = ledger;
  }
  return frame;
}

/**
 * Rebuild the state a frame captured. Keeps the CURRENT rules and game set, and
 * the current name, buzzer key and colour of players who still exist. The
 * ledger is truncated to its length at capture time. Clue media that was
 * playing comes back paused.
 */
export function restoreFrame(current: GameState, frame: UndoFrame): GameState {
  const currentPlayers = new Map(current.players.map(player => [player.id, player]));
  const players = frame.state.players.map(player => {
    const survivor = currentPlayers.get(player.id);
    return survivor
      ? { ...player, name: survivor.name, buzzerKey: survivor.buzzerKey, color: survivor.color }
      : player;
  });
  // A clip that was playing when the frame was taken is held, not resumed at a
  // position derived from a start time that is now in the past.
  const frameClue = frame.state.activeClue;
  const activeClue: ActiveClue | null =
    frameClue?.mediaPlayback?.status === 'playing'
      ? {
          ...frameClue,
          mediaPlayback: {
            status: 'paused',
            positionMs: frameClue.mediaPlayback.positionMs,
            startedAt: null,
          },
        }
      : frameClue;
  return {
    ...frame.state,
    activeClue,
    players,
    gameSet: current.gameSet,
    rules: current.rules,
    ledger: frame.ledger ?? current.ledger.slice(0, frame.ledgerLength),
  };
}
