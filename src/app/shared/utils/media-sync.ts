/**
 * Maps the authoritative clue media transport onto one media element.
 * Pure: the board calls it with its own clock and the element's duration.
 */

import { ClueMediaPlayback } from '../models/game-state.model';
import { mediaPositionAt } from './game-transitions';

/** A board only seeks when its element is further than this from where it should be. */
export const MEDIA_SEEK_TOLERANCE_SEC = 0.75;

export interface MediaSyncTarget {
  /** Whether the element should be playing. */
  play: boolean;
  /** Where the element should be, in seconds; null = leave it where it is. */
  timeSec: number | null;
  /** The clip is over (the host said so, or the clock ran past its end). */
  ended: boolean;
}

/**
 * What a media element should be doing at `now` for the given transport state.
 * `durationSec` is the clip length when the element knows it, else null.
 *
 * A board that (re)loads while a clip is playing lands at the position the clip
 * has reached, or stays stopped when the clip would already be over.
 */
export function mediaSyncTarget(
  playback: ClueMediaPlayback | null | undefined,
  now: number,
  durationSec: number | null,
): MediaSyncTarget {
  if (!playback) {
    return { play: false, timeSec: 0, ended: false };
  }
  if (playback.status === 'ended') {
    return { play: false, timeSec: null, ended: true };
  }
  const positionSec = mediaPositionAt(playback, now) / 1000;
  if (playback.status === 'paused') {
    return {
      play: false,
      timeSec: durationSec === null ? positionSec : Math.min(positionSec, durationSec),
      ended: false,
    };
  }
  if (durationSec !== null && positionSec >= durationSec) {
    return { play: false, timeSec: null, ended: true };
  }
  return { play: true, timeSec: positionSec, ended: false };
}

/** Whether an element at `currentSec` is far enough from `targetSec` to be moved. */
export function needsSeek(currentSec: number, targetSec: number | null): boolean {
  return targetSec !== null && Math.abs(currentSec - targetSec) > MEDIA_SEEK_TOLERANCE_SEC;
}

export function samePlayback(
  a: ClueMediaPlayback | null | undefined,
  b: ClueMediaPlayback | null | undefined,
): boolean {
  if (!a || !b) return !a && !b;
  return a.status === b.status && a.positionMs === b.positionMs && a.startedAt === b.startedAt;
}
