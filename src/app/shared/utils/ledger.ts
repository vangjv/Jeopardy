/**
 * Score ledger helpers. The ledger is append-only; every function returns a new
 * array (or the same reference when nothing changed) and never mutates input.
 */

import { GameState, LedgerEntry, Ruling } from '../models/game-state.model';
import { generateUUID } from './game-helpers';

/** Fields a caller supplies; id, seq and at are assigned on append. */
export type LedgerEntryInput = Omit<LedgerEntry, 'id' | 'seq' | 'at'>;

/** A ruling that still counts (has not been reversed). */
export interface EffectiveRuling {
  playerId: string;
  ruling: Ruling;
  delta: number;
  entryId: string;
  basis: number;
  at: number;
}

/** Sum of every ledger delta for one player. */
export function scoreOf(ledger: readonly LedgerEntry[], playerId: string): number {
  let total = 0;
  for (const entry of ledger) {
    if (entry.playerId === playerId) {
      total += entry.delta;
    }
  }
  return total;
}

/** Append one entry, assigning its id, sequence number and timestamp. */
export function appendEntry(
  ledger: readonly LedgerEntry[],
  input: LedgerEntryInput,
  now: number,
): LedgerEntry[] {
  const lastSeq = ledger.length > 0 ? ledger[ledger.length - 1].seq : 0;
  return [...ledger, { ...input, id: generateUUID(), seq: lastSeq + 1, at: now }];
}

/** Whether a later entry already cancels this one. */
export function isReversed(ledger: readonly LedgerEntry[], entryId: string): boolean {
  return ledger.some(entry => entry.reversesEntryId === entryId);
}

/**
 * Append an entry that cancels `entryId`. Returns the same ledger when the entry
 * does not exist, is itself a reversal, or has already been reversed.
 */
export function reverseEntry(
  ledger: readonly LedgerEntry[],
  entryId: string,
  now: number,
  reason?: string,
): LedgerEntry[] {
  const target = ledger.find(entry => entry.id === entryId);
  if (!target || target.reversesEntryId || isReversed(ledger, entryId)) {
    return ledger as LedgerEntry[];
  }
  return appendEntry(
    ledger,
    {
      kind: target.kind,
      playerId: target.playerId,
      delta: target.delta === 0 ? 0 : -target.delta,
      reason: reason ?? `Reversed: ${target.reason}`,
      clueId: target.clueId,
      round: target.round,
      reversesEntryId: target.id,
    },
    now,
  );
}

function toEffective(entry: LedgerEntry): EffectiveRuling {
  return {
    playerId: entry.playerId,
    ruling: entry.ruling as Ruling,
    delta: entry.delta,
    entryId: entry.id,
    basis: entry.basis ?? Math.abs(entry.delta),
    at: entry.at,
  };
}

function effectiveEntries(
  ledger: readonly LedgerEntry[],
  matches: (entry: LedgerEntry) => boolean,
): EffectiveRuling[] {
  const reversed = new Set<string>();
  for (const entry of ledger) {
    if (entry.reversesEntryId) {
      reversed.add(entry.reversesEntryId);
    }
  }
  return ledger
    .filter(
      entry =>
        entry.ruling !== undefined &&
        !entry.reversesEntryId &&
        !reversed.has(entry.id) &&
        matches(entry),
    )
    .map(toEffective);
}

/** Rulings on one clue that still count, in the order they were made. */
export function effectiveRulings(
  ledger: readonly LedgerEntry[],
  clueId: string,
): EffectiveRuling[] {
  return effectiveEntries(ledger, entry => entry.kind === 'clue' && entry.clueId === clueId);
}

/** The Final ruling that still counts for one player, if any. */
export function effectiveFinalRuling(
  ledger: readonly LedgerEntry[],
  playerId: string,
): EffectiveRuling | null {
  const rulings = effectiveEntries(
    ledger,
    entry => entry.kind === 'final' && entry.playerId === playerId,
  );
  return rulings[rulings.length - 1] ?? null;
}

/**
 * Score to show an audience. Final entries stay hidden until that player's
 * reveal reaches 'score' or the game is complete, so the board cannot leak a
 * Final result early.
 */
export function displayScore(state: GameState, playerId: string): number {
  const revealStep = state.finalJeopardyState?.playerReveal?.[playerId] ?? 'none';
  const showFinal = state.phase === 'complete' || revealStep === 'score';
  let total = 0;
  for (const entry of state.ledger) {
    if (entry.playerId !== playerId) continue;
    if (entry.kind === 'final' && !showFinal) continue;
    total += entry.delta;
  }
  return total;
}
