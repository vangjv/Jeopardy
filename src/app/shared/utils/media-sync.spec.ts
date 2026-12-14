import { ClueMediaPlayback } from '../models/game-state.model';
import { mediaSyncTarget, needsSeek, samePlayback } from './media-sync';

describe('mediaSyncTarget', () => {
  const playing: ClueMediaPlayback = { status: 'playing', positionMs: 2000, startedAt: 10_000 };

  it('holds at the start before the host presses Play', () => {
    expect(mediaSyncTarget(undefined, 0, null)).toEqual({ play: false, timeSec: 0, ended: false });
  });

  it('plays from the position the clip has reached (a board joining mid-clip)', () => {
    expect(mediaSyncTarget(playing, 13_500, 30)).toEqual({ play: true, timeSec: 5.5, ended: false });
    expect(mediaSyncTarget(playing, 13_500, null).timeSec).toBe(5.5);
  });

  it('stays stopped when the clock has run past the end of the clip', () => {
    expect(mediaSyncTarget(playing, 60_000, 30)).toEqual({ play: false, timeSec: null, ended: true });
  });

  it('holds a paused clip where it was paused', () => {
    const paused: ClueMediaPlayback = { status: 'paused', positionMs: 4200, startedAt: null };
    expect(mediaSyncTarget(paused, 99_999, 30)).toEqual({ play: false, timeSec: 4.2, ended: false });
    expect(mediaSyncTarget(paused, 99_999, 3).timeSec).toBe(3);
  });

  it('leaves a finished clip alone', () => {
    const ended: ClueMediaPlayback = { status: 'ended', positionMs: 0, startedAt: null };
    expect(mediaSyncTarget(ended, 0, 30)).toEqual({ play: false, timeSec: null, ended: true });
  });

  it('seeks only when the element is noticeably off', () => {
    expect(needsSeek(5.2, 5.5)).toBe(false);
    expect(needsSeek(0, 5.5)).toBe(true);
    expect(needsSeek(5, null)).toBe(false);
  });

  it('compares transport states by value', () => {
    expect(samePlayback(playing, { ...playing })).toBe(true);
    expect(samePlayback(playing, { ...playing, startedAt: 1 })).toBe(false);
    expect(samePlayback(null, undefined)).toBe(true);
    expect(samePlayback(playing, null)).toBe(false);
  });
});
