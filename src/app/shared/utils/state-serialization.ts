/**
 * JSON (de)serialization for game state.
 *
 * `BroadcastChannel` structured-clones Sets and Maps, but localStorage needs text.
 * Sets and Maps are written as tagged objects and revived on read.
 */

import { GameState } from '../models/game-state.model';
import { migrateState } from './game-transitions';

const TYPE_TAG = '__syncType';

/** Serialize any value, tagging Sets and Maps so they survive a JSON round trip. */
export function serializeTagged(value: unknown, space?: number): string {
  return JSON.stringify(
    value,
    (_key, item) => {
      if (item instanceof Set) {
        return { [TYPE_TAG]: 'Set', values: Array.from(item) };
      }
      if (item instanceof Map) {
        return { [TYPE_TAG]: 'Map', values: Array.from(item.entries()) };
      }
      return item;
    },
    space,
  );
}

/** Parse text written by `serializeTagged`. Throws on malformed JSON. */
export function deserializeTagged<T = unknown>(serialized: string): T {
  return JSON.parse(serialized, (_key, item) => {
    if (item && typeof item === 'object') {
      if (item[TYPE_TAG] === 'Set' && Array.isArray(item.values)) {
        return new Set(item.values);
      }
      if (item[TYPE_TAG] === 'Map' && Array.isArray(item.values)) {
        return new Map(item.values);
      }
    }
    return item;
  }) as T;
}

function reviveDate(value: unknown): Date {
  if (value instanceof Date) {
    return value;
  }
  const date = new Date(value as string | number);
  return Number.isNaN(date.getTime()) ? new Date(0) : date;
}

/** Serialize a complete game state for localStorage or export. */
export function serializeState(state: GameState, space?: number): string {
  return serializeTagged(state, space);
}

/**
 * Restore a game state written by `serializeState`.
 * Revives Sets, Maps and `createdAt` dates, and upgrades snapshots written by
 * older builds (missing ledger, per-round used lists, …) to the current shape.
 * Returns null when the text is not a usable game state.
 */
export function deserializeState(serialized: string): GameState | null {
  let parsed: unknown;
  try {
    parsed = deserializeTagged(serialized);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }

  const raw = parsed as Record<string, unknown>;
  if (typeof raw['sessionId'] !== 'string' || !Array.isArray(raw['players'])) {
    return null;
  }

  const state = { ...raw } as unknown as GameState;
  state.createdAt = reviveDate(raw['createdAt']);
  if (state.gameSet) {
    state.gameSet = { ...state.gameSet, createdAt: reviveDate(state.gameSet.createdAt) };
  }
  try {
    return migrateState(state, Date.now());
  } catch {
    return null;
  }
}
