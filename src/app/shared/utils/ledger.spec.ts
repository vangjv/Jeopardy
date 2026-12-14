import { GameState, LedgerEntry } from '../models/game-state.model';
import { createInitialState } from './game-transitions';
import {
  appendEntry,
  displayScore,
  effectiveFinalRuling,
  effectiveRulings,
  isReversed,
  reverseEntry,
  scoreOf,
} from './ledger';

function clueEntry(
  playerId: string,
  delta: number,
  ruling: 'correct' | 'incorrect',
  clueId = 'c1',
): Omit<LedgerEntry, 'id' | 'seq' | 'at'> {
  return {
    kind: 'clue',
    playerId,
    delta,
    reason: 'test',
    clueId,
    round: 'round1',
    ruling,
    basis: Math.abs(delta) || 200,
  };
}

describe('ledger', () => {
  it('appends without mutating and assigns id, seq and timestamp', () => {
    const empty: LedgerEntry[] = [];
    const one = appendEntry(empty, clueEntry('p1', 200, 'correct'), 1000);
    const two = appendEntry(one, clueEntry('p2', -200, 'incorrect'), 2000);

    expect(empty).toEqual([]);
    expect(one).toHaveLength(1);
    expect(two.map(entry => entry.seq)).toEqual([1, 2]);
    expect(two.map(entry => entry.at)).toEqual([1000, 2000]);
    expect(two[0].id).not.toBe(two[1].id);
    expect(two[0]).toBe(one[0]);
  });

  it('sums deltas per player', () => {
    let ledger: LedgerEntry[] = [];
    ledger = appendEntry(ledger, clueEntry('p1', 200, 'correct'), 1);
    ledger = appendEntry(ledger, clueEntry('p2', -400, 'incorrect', 'c2'), 2);
    ledger = appendEntry(ledger, { kind: 'manual', playerId: 'p1', delta: -50, reason: 'fix' }, 3);

    expect(scoreOf(ledger, 'p1')).toBe(150);
    expect(scoreOf(ledger, 'p2')).toBe(-400);
    expect(scoreOf(ledger, 'nobody')).toBe(0);
  });

  it('reverses an entry exactly once and never reverses a reversal', () => {
    const ledger = appendEntry([], clueEntry('p1', 200, 'correct'), 1);
    const reversed = reverseEntry(ledger, ledger[0].id, 2);

    expect(reversed).toHaveLength(2);
    expect(reversed[1]).toMatchObject({
      playerId: 'p1',
      delta: -200,
      reversesEntryId: ledger[0].id,
      clueId: 'c1',
      kind: 'clue',
    });
    expect(reversed[1].ruling).toBeUndefined();
    expect(scoreOf(reversed, 'p1')).toBe(0);
    expect(isReversed(reversed, ledger[0].id)).toBe(true);

    expect(reverseEntry(reversed, ledger[0].id, 3)).toBe(reversed);
    expect(reverseEntry(reversed, reversed[1].id, 3)).toBe(reversed);
    expect(reverseEntry(reversed, 'missing', 3)).toBe(reversed);
  });

  it('reverses a zero-delta entry without producing negative zero', () => {
    const ledger = appendEntry([], clueEntry('p1', 0, 'incorrect'), 1);
    const reversed = reverseEntry(ledger, ledger[0].id, 2);
    expect(Object.is(reversed[1].delta, 0)).toBe(true);
  });

  it('lists only the rulings on a clue that still count', () => {
    let ledger: LedgerEntry[] = [];
    ledger = appendEntry(ledger, clueEntry('p1', -200, 'incorrect'), 1);
    ledger = appendEntry(ledger, clueEntry('p2', 200, 'correct'), 2);
    ledger = appendEntry(ledger, clueEntry('p1', 400, 'correct', 'c2'), 3);
    ledger = appendEntry(ledger, { kind: 'manual', playerId: 'p1', delta: 5, reason: 'fix' }, 4);
    ledger = reverseEntry(ledger, ledger[0].id, 5);

    expect(effectiveRulings(ledger, 'c1')).toEqual([
      { playerId: 'p2', ruling: 'correct', delta: 200, entryId: ledger[1].id, basis: 200, at: 2 },
    ]);
    expect(effectiveRulings(ledger, 'c2').map(item => item.playerId)).toEqual(['p1']);
    expect(effectiveRulings(ledger, 'c3')).toEqual([]);
  });

  it('finds the Final ruling that still counts for a player', () => {
    const finalEntry = (delta: number): Omit<LedgerEntry, 'id' | 'seq' | 'at'> => ({
      kind: 'final',
      playerId: 'p1',
      delta,
      reason: 'final',
      round: 'final',
      ruling: delta >= 0 ? 'correct' : 'incorrect',
      basis: Math.abs(delta),
    });
    let ledger = appendEntry([], finalEntry(300), 1);
    expect(effectiveFinalRuling(ledger, 'p1')?.entryId).toBe(ledger[0].id);
    expect(effectiveFinalRuling(ledger, 'p2')).toBeNull();

    ledger = reverseEntry(ledger, ledger[0].id, 2);
    expect(effectiveFinalRuling(ledger, 'p1')).toBeNull();
    ledger = appendEntry(ledger, finalEntry(-300), 3);
    expect(effectiveFinalRuling(ledger, 'p1')).toMatchObject({ ruling: 'incorrect', delta: -300 });
  });

  describe('displayScore', () => {
    function finalState(): GameState {
      let ledger = appendEntry([], clueEntry('p1', 1000, 'correct'), 1);
      ledger = appendEntry(
        ledger,
        {
          kind: 'final',
          playerId: 'p1',
          delta: -600,
          reason: 'final',
          ruling: 'incorrect',
          basis: 600,
        },
        2,
      );
      return {
        ...createInitialState(0),
        phase: 'final-category',
        currentRound: 'final',
        ledger,
        finalJeopardyState: {
          phase: 'adjudication',
          wagers: new Map([['p1', 600]]),
          responses: new Map(),
          adjudications: new Map([['p1', false]]),
          correctResponseRevealed: false,
          playerReveal: {},
        },
      };
    }

    it('hides Final entries until that player reaches the score step', () => {
      const state = finalState();
      expect(displayScore(state, 'p1')).toBe(1000);

      for (const step of ['none', 'response', 'ruling'] as const) {
        const partial = {
          ...state,
          finalJeopardyState: { ...state.finalJeopardyState!, playerReveal: { p1: step } },
        };
        expect(displayScore(partial, 'p1')).toBe(1000);
      }

      const revealed = {
        ...state,
        finalJeopardyState: {
          ...state.finalJeopardyState!,
          playerReveal: { p1: 'score' as const },
        },
      };
      expect(displayScore(revealed, 'p1')).toBe(400);
    });

    it('shows everything once the game is complete', () => {
      expect(displayScore({ ...finalState(), phase: 'complete' }, 'p1')).toBe(400);
    });

    it('equals the ledger sum outside Final', () => {
      const state = { ...createInitialState(0), ledger: finalState().ledger.slice(0, 1) };
      expect(displayScore(state, 'p1')).toBe(1000);
    });
  });
});
