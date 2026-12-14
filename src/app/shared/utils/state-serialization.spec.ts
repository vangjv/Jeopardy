import { GameState } from '../models/game-state.model';
import {
  deserializeState,
  deserializeTagged,
  serializeState,
  serializeTagged,
} from './state-serialization';

function sampleState(): GameState {
  return {
    sessionId: 'session-1',
    createdAt: new Date('2026-03-04T05:06:07.000Z'),
    phase: 'round1',
    players: [{ id: 'p1', name: 'Ada', score: 200, buzzerKey: 'A', color: '#3b82f6' }],
    controlPlayerId: 'p1',
    gameSet: null,
    currentRound: 'round1',
    usedClueIds: new Set(['c1', 'c2']),
    lockedOutPlayerIds: new Set(['p1']),
    finalJeopardyState: {
      phase: 'adjudication',
      wagers: new Map([['p1', 100]]),
      responses: new Map([['p1', 'Who is Ada?']]),
      adjudications: new Map([['p1', true]]),
    },
  } as unknown as GameState;
}

describe('state serialization', () => {
  it('round-trips Sets and Maps at any depth', () => {
    const value = { set: new Set([1, 2]), nested: { map: new Map([['a', { inner: new Set(['x']) }]]) } };
    const restored = deserializeTagged<typeof value>(serializeTagged(value));

    expect(restored.set).toBeInstanceOf(Set);
    expect(Array.from(restored.set)).toEqual([1, 2]);
    expect(restored.nested.map).toBeInstanceOf(Map);
    expect(Array.from(restored.nested.map.get('a')!.inner)).toEqual(['x']);
  });

  it('round-trips a game state including Sets, Maps and createdAt', () => {
    const restored = deserializeState(serializeState(sampleState()))!;

    expect(restored.sessionId).toBe('session-1');
    expect(restored.createdAt).toBeInstanceOf(Date);
    expect(restored.createdAt.toISOString()).toBe('2026-03-04T05:06:07.000Z');
    expect(restored.usedClueIds).toBeInstanceOf(Set);
    expect(Array.from(restored.usedClueIds)).toEqual(['c1', 'c2']);
    expect(restored.lockedOutPlayerIds.has('p1')).toBe(true);
    expect(restored.finalJeopardyState!.wagers.get('p1')).toBe(100);
    expect(restored.finalJeopardyState!.responses.get('p1')).toBe('Who is Ada?');
    expect(restored.finalJeopardyState!.adjudications.get('p1')).toBe(true);
  });

  it('revives the game set creation date', () => {
    const state = {
      ...sampleState(),
      gameSet: { id: 'g', title: 'Game', createdAt: new Date('2026-01-01T00:00:00.000Z') },
    } as unknown as GameState;

    const restored = deserializeState(serializeState(state))!;
    expect(restored.gameSet!.createdAt).toBeInstanceOf(Date);
    expect(restored.gameSet!.createdAt.toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });

  it('returns null for malformed or non-state input', () => {
    expect(deserializeState('{not json')).toBeNull();
    expect(deserializeState('null')).toBeNull();
    expect(deserializeState('[]')).toBeNull();
    expect(deserializeState('{"players":[]}')).toBeNull();
    expect(deserializeState('{"sessionId":"x"}')).toBeNull();
  });

  it('upgrades a snapshot from an older build so the score invariant holds', () => {
    const restored = deserializeState(serializeState(sampleState()))!;

    expect(restored.rev).toBe(0);
    expect(restored.usedClueIdsByRound).toEqual({ round1: ['c1', 'c2'], round2: [] });
    expect(restored.ledger).toHaveLength(1);
    expect(restored.ledger[0]).toMatchObject({ kind: 'manual', playerId: 'p1', delta: 200 });
    expect(restored.players[0].score).toBe(200);
    expect(restored.responseTimer).toBeNull();
    expect(restored.winnerIds).toEqual([]);
    expect(restored.finalJeopardyState).toMatchObject({
      correctResponseRevealed: false,
      playerReveal: {},
    });
    expect(restored.rules.hostOpensBuzzers).toBe(false);
    expect(restored.rules.earlyBuzzLockoutMs).toBe(250);
  });

  it('accepts the previous export format with plain arrays', () => {
    const legacy = JSON.stringify({
      sessionId: 'old',
      createdAt: '2026-01-01T00:00:00.000Z',
      phase: 'round2',
      currentRound: 'round2',
      players: [{ id: 'p1', name: 'Ada', score: -400, buzzerKey: 'A', color: '#3b82f6' }],
      usedClueIds: ['x1'],
      lockedOutPlayerIds: ['p1'],
      finalJeopardyState: {
        phase: 'wager-collection',
        wagers: [['p1', 5]],
        responses: [],
        adjudications: [],
      },
      winnerId: 'p1',
    });

    const restored = deserializeState(legacy)!;
    expect(restored.usedClueIdsByRound).toEqual({ round1: [], round2: ['x1'] });
    expect(Array.from(restored.usedClueIds)).toEqual(['x1']);
    expect(restored.lockedOutPlayerIds.has('p1')).toBe(true);
    expect(restored.finalJeopardyState!.wagers.get('p1')).toBe(5);
    expect(restored.players[0].score).toBe(-400);
    expect(restored.winnerIds).toEqual(['p1']);
  });

  it('keeps rev, ledger and per-round lists of a current snapshot', () => {
    const current = deserializeState(serializeState(sampleState()))!;
    const again = deserializeState(serializeState({ ...current, rev: 12 }))!;
    expect(again.rev).toBe(12);
    expect(again.ledger).toEqual(current.ledger);
    expect(again.usedClueIdsByRound).toEqual(current.usedClueIdsByRound);
  });
});
