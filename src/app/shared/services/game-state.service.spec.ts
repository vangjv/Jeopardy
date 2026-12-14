import { vi } from 'vitest';
import { GameSet, Round } from '../models/game-content.model';
import { GameState } from '../models/game-state.model';
import { Player } from '../models/player.model';
import { effectiveRulings, scoreOf } from '../utils/ledger';
import { GameStateService, MAX_UNDO_FRAMES } from './game-state.service';

function createRound(prefix: string, dailyDoubleIds: string[] = []): Round {
  return {
    categories: Array.from({ length: 6 }, (_, categoryIndex) => ({
      id: `${prefix}-category-${categoryIndex}`,
      title: `Category ${categoryIndex + 1}`,
      clues: Array.from({ length: 5 }, (_, clueIndex) => {
        const id = `${prefix}-clue-${categoryIndex}-${clueIndex}`;
        return {
          id,
          clueText: `Clue ${categoryIndex + 1}-${clueIndex + 1}`,
          correctResponse: 'What is the response?',
          value: (clueIndex + 1) * (prefix === 'r1' ? 200 : 400),
          dailyDouble: dailyDoubleIds.includes(id),
        };
      }),
    })),
  };
}

function createGameSet(): GameSet {
  return {
    id: 'game',
    title: 'Deterministic Game',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    round1: createRound('r1', ['r1-clue-1-2']),
    round2: createRound('r2', ['r2-clue-0-1', 'r2-clue-2-3']),
    final: {
      category: {
        id: 'final-category',
        title: 'Final Category',
        clue: {
          id: 'final-clue',
          clueText: 'Final clue',
          correctResponse: 'Final response',
          value: 0,
          dailyDouble: false,
        },
      },
    },
  };
}

function createPlayers(): Player[] {
  return [
    // Non-zero on purpose: initializeGame must reset these to 0.
    { id: 'p1', name: 'Ada', score: 100, buzzerKey: 'A', color: '#3b82f6' },
    { id: 'p2', name: 'Grace', score: 200, buzzerKey: 'S', color: '#ef4444' },
  ];
}

function fakeSync() {
  return {
    broadcastStateSync: vi.fn(),
    broadcastClueSelected: vi.fn(),
    broadcastClueCleared: vi.fn(),
    broadcastBuzzEnabled: vi.fn(),
    broadcastBuzzLocked: vi.fn(),
    broadcastBuzzReset: vi.fn(),
    broadcastScoresUpdated: vi.fn(),
    broadcastDailyDoubleWager: vi.fn(),
    broadcastRoundChanged: vi.fn(),
    broadcastFinalPhaseChanged: vi.fn(),
    broadcastWinnerAnnounced: vi.fn(),
  };
}

const STANDARD = { category: 'r1-category-0', clue: 'r1-clue-0-0', value: 200 };
const STANDARD_2 = { category: 'r1-category-0', clue: 'r1-clue-0-1', value: 400 };
const DAILY_DOUBLE = { category: 'r1-category-1', clue: 'r1-clue-1-2' };

function expectScoresMatchLedger(state: GameState): void {
  for (const player of state.players) {
    expect(player.score, `score of ${player.id}`).toBe(scoreOf(state.ledger, player.id));
  }
}

describe('GameStateService', () => {
  let service: GameStateService;

  beforeEach(() => {
    service = new GameStateService();
    service.initializeGame(createPlayers(), createGameSet());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function score(playerId: string): number {
    return service.getCurrentState().players.find(player => player.id === playerId)!.score;
  }

  /** Open a standard clue and have a player buzz in. */
  function openAndBuzz(playerId: string, clue = STANDARD): void {
    service.selectClue(clue.category, clue.clue);
    expect(service.registerBuzz(playerId, Date.now(), 'host')).toBe('locked');
  }

  describe('existing behaviour', () => {
    it('defaults the response timeout to 10 seconds', () => {
      expect(service.getCurrentState().rules.responseTimeoutSeconds).toBe(10);
    });

    it('preserves configured game rules when game content is loaded', () => {
      service.updateRules({ responseTimeoutSeconds: 3 });
      service.initializeGame(createPlayers(), createGameSet());

      expect(service.getCurrentState().rules.responseTimeoutSeconds).toBe(3);
    });

    it('does not allow an already-used clue to be selected again', () => {
      service.selectClue('r1-category-0', 'r1-clue-0-0');
      service.clearActiveClue();
      service.selectClue('r1-category-0', 'r1-clue-0-0');

      expect(service.getCurrentState().activeClue).toBeNull();
      expect(service.getCurrentState().usedClueIds.has('r1-clue-0-0')).toBe(true);
    });

    it('keeps buzzing disabled for a Daily Double after the wager is set', () => {
      service.selectClue('r1-category-1', 'r1-clue-1-2');
      service.setDailyDoubleWager(100);

      const state = service.getCurrentState();
      expect(state.dailyDoubleWager).toBe(100);
      expect(state.buzzerEnabled).toBe(false);
      expect(state.lockedPlayerId).toBeNull();
    });

    it('resets an active clue by clearing lockouts and reopening the buzzer', () => {
      service.selectClue('r1-category-0', 'r1-clue-0-0');
      const [first, second] = service.getCurrentState().players;
      service.lockBuzz(first.id, 1);
      service.setLockedOutPlayers(new Set([first.id, second.id]));

      service.resetClue();

      const state = service.getCurrentState();
      expect(state.activeClue?.clue.id).toBe('r1-clue-0-0');
      expect(state.lockedOutPlayerIds.size).toBe(0);
      expect(state.buzzerEnabled).toBe(true);
      expect(state.buzzLocked).toBe(false);
      expect(state.lockedPlayerId).toBeNull();
    });

    it('starts Double Jeopardy with fresh clue usage', () => {
      service.markClueUsed('r1-clue-0-0');
      service.startRound('round2');

      expect(service.getCurrentState().currentRound).toBe('round2');
      expect(service.getCurrentState().usedClueIds.size).toBe(0);
    });

    // Changed for the ledger: initializeGame now zeroes scores, so the opening
    // scores are seeded with adjustScore instead of the players' score field.
    it('scores each Final response once and waits for every adjudication before choosing a winner', () => {
      service.adjustScore('p1', 100);
      service.adjustScore('p2', 200);
      service.startFinalJeopardy();
      service.setFinalWager('p1', 50);
      service.setFinalWager('p2', 100);

      service.adjudicateFinalResponse('p1', true);
      service.adjudicateFinalResponse('p1', true);
      service.determineWinner();
      expect(service.getCurrentState().winnerId).toBeNull();

      service.adjudicateFinalResponse('p2', false);
      service.determineWinner();
      const state = service.getCurrentState();
      expect(state.players.find(player => player.id === 'p1')?.score).toBe(150);
      expect(state.players.find(player => player.id === 'p2')?.score).toBe(100);
      expect(state.winnerId).toBe('p1');
    });
  });

  describe('ledger and commit pipeline', () => {
    it('initializeGame resets scores to zero and starts an empty ledger', () => {
      const state = service.getCurrentState();
      expect(state.players.map(player => player.score)).toEqual([0, 0]);
      expect(state.ledger).toEqual([]);
    });

    it('keeps every score equal to its ledger sum after every command', () => {
      const check = () => expectScoresMatchLedger(service.getCurrentState());

      openAndBuzz('p1');
      service.ruleIncorrect();
      check();
      expect(service.registerBuzz('p2', Date.now(), 'host')).toBe('locked');
      service.ruleCorrect();
      check();
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      service.setDailyDoubleWager(150);
      service.ruleIncorrect();
      check();
      service.adjustScore('p1', 75, 'Judges');
      check();
      service.setClueRuling(STANDARD.clue, 'p1', 'correct');
      check();
      service.returnClueToBoard(STANDARD.clue);
      check();
      service.updatePlayerScore('p2', 30);
      service.setPlayerScore('p1', 500);
      check();
      expect(score('p1')).toBe(500);
      service.startFinalJeopardy();
      service.setFinalWager('p1', 100);
      service.setFinalRuling('p1', true);
      service.setFinalRuling('p1', false);
      check();
      expect(score('p1')).toBe(400);
      service.undo();
      check();
      expect(score('p1')).toBe(600);
      service.resetScores();
      check();

      expect(score('p1')).toBe(0);
    });

    it('bumps rev and stamps updatedAt on every commit, and not on a no-op', () => {
      const before = service.getCurrentState();
      service.selectClue(STANDARD.category, STANDARD.clue);
      const after = service.getCurrentState();
      expect(after.rev).toBe(before.rev + 1);
      expect(after.updatedAt).toBeGreaterThanOrEqual(before.updatedAt);

      service.selectClue(STANDARD_2.category, STANDARD_2.clue); // refused: a clue is open
      expect(service.getCurrentState()).toBe(after);
    });

    it('exposes the state as a signal that tracks the observable', () => {
      service.selectClue(STANDARD.category, STANDARD.clue);
      expect(service.state()).toBe(service.getCurrentState());
      expect(service.state().activeClue?.clue.id).toBe(STANDARD.clue);
    });

    it('legacy score methods write manual ledger entries', () => {
      service.updatePlayerScore('p1', 300);
      service.setPlayerScore('p1', 100);

      const state = service.getCurrentState();
      expect(state.ledger.map(entry => [entry.kind, entry.delta])).toEqual([
        ['manual', 300],
        ['manual', -200],
      ]);
      expect(score('p1')).toBe(100);
    });

    it('updatePlayer cannot write a score directly', () => {
      service.updatePlayer('p1', { name: 'Ada L', score: 9999 });
      const player = service.getCurrentState().players[0];
      expect(player.name).toBe('Ada L');
      expect(player.score).toBe(0);
    });

    it('round-trips through export and import', () => {
      openAndBuzz('p1');
      service.ruleCorrect();
      const json = service.exportGameState();

      const other = new GameStateService();
      expect(other.importGameState(json).valid).toBe(true);
      const restored = other.getCurrentState();
      expect(restored.players[0].score).toBe(200);
      expect(restored.usedClueIds.has(STANDARD.clue)).toBe(true);
      expect(restored.createdAt).toBeInstanceOf(Date);
      expect(other.importGameState('{broken').valid).toBe(false);
    });
  });

  describe('rulings', () => {
    it('Correct adds the value, gives control to the responder and closes the clue as used', () => {
      openAndBuzz('p2');
      service.ruleCorrect();

      const state = service.getCurrentState();
      expect(score('p2')).toBe(200);
      expect(state.controlPlayerId).toBe('p2');
      expect(state.activeClue).toBeNull();
      expect(state.usedClueIdsByRound.round1).toEqual([STANDARD.clue]);
      expect(state.ledger[0]).toMatchObject({
        kind: 'clue',
        playerId: 'p2',
        delta: 200,
        ruling: 'correct',
        basis: 200,
        clueId: STANDARD.clue,
        round: 'round1',
        seq: 1,
      });
    });

    it('Incorrect deducts, locks the responder out and reopens buzzing', () => {
      openAndBuzz('p1');
      service.ruleIncorrect();

      const state = service.getCurrentState();
      expect(score('p1')).toBe(-200);
      expect(state.activeClue?.clue.id).toBe(STANDARD.clue);
      expect(state.lockedOutPlayerIds.has('p1')).toBe(true);
      expect(state.buzzerEnabled).toBe(true);
      expect(state.buzzLocked).toBe(false);
      expect(state.controlPlayerId).toBe('p1');
    });

    it('Incorrect writes a zero entry when wrong answers do not subtract', () => {
      service.updateRules({ wrongAnswerSubtractsValue: false });
      openAndBuzz('p1');
      service.ruleIncorrect();

      const state = service.getCurrentState();
      expect(score('p1')).toBe(0);
      expect(state.ledger).toHaveLength(1);
      expect(state.ledger[0]).toMatchObject({ delta: 0, ruling: 'incorrect', basis: 200 });
      expect(state.lockedOutPlayerIds.has('p1')).toBe(true);
    });

    it('Incorrect closes the clue as used once every player is locked out', () => {
      openAndBuzz('p1');
      service.ruleIncorrect();
      expect(service.registerBuzz('p2', Date.now(), 'host')).toBe('locked');
      service.ruleIncorrect();

      const state = service.getCurrentState();
      expect(state.activeClue).toBeNull();
      expect(state.usedClueIds.has(STANDARD.clue)).toBe(true);
      expect(state.lockedOutPlayerIds.size).toBe(0);
      expect(score('p1')).toBe(-200);
      expect(score('p2')).toBe(-200);
    });

    it('Incorrect without the lockout rule reopens buzzing for everyone', () => {
      service.updateRules({ lockoutWrongResponder: false });
      openAndBuzz('p1');
      service.ruleIncorrect();

      expect(service.getCurrentState().lockedOutPlayerIds.size).toBe(0);
      expect(service.registerBuzz('p1', Date.now(), 'host')).toBe('locked');
    });

    it('rulings are refused when nobody is due to answer', () => {
      service.selectClue(STANDARD.category, STANDARD.clue);
      const before = service.getCurrentState();
      service.ruleCorrect();
      service.ruleIncorrect();
      expect(service.getCurrentState()).toBe(before);
    });

    it('a Daily Double scores the wager for the responder and closes either way', () => {
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      service.ruleCorrect(); // no wager yet: refused
      expect(service.getCurrentState().activeClue).not.toBeNull();

      service.setDailyDoubleWager(350);
      service.ruleIncorrect();

      const state = service.getCurrentState();
      expect(score('p1')).toBe(-350);
      expect(state.activeClue).toBeNull();
      expect(state.dailyDoubleWager).toBeNull();
      expect(state.usedClueIds.has(DAILY_DOUBLE.clue)).toBe(true);
      expect(state.ledger[0]).toMatchObject({ basis: 350, ruling: 'incorrect' });
    });

    it('closeClueNoResponse marks the clue used without a ledger entry', () => {
      service.selectClue(STANDARD.category, STANDARD.clue);
      service.closeClueNoResponse();

      const state = service.getCurrentState();
      expect(state.activeClue).toBeNull();
      expect(state.usedClueIds.has(STANDARD.clue)).toBe(true);
      expect(state.ledger).toEqual([]);
    });
  });

  describe('undo', () => {
    it('reports whether undo is available and what it would revert', () => {
      expect(service.canUndo()).toBe(false);
      expect(service.undoLabel()).toBeNull();
      expect(service.undo()).toBe(false);

      service.selectClue(STANDARD.category, STANDARD.clue);
      expect(service.canUndo()).toBe(true);
      expect(service.undoLabel()).toBe('Select clue');
    });

    it('undo Correct reopens the clue with lockouts, held buzz and prior control', () => {
      openAndBuzz('p1');
      service.ruleIncorrect();
      expect(service.registerBuzz('p2', Date.now(), 'host')).toBe('locked');
      service.ruleCorrect();
      expect(service.getCurrentState().controlPlayerId).toBe('p2');

      expect(service.undo()).toBe(true);

      const state = service.getCurrentState();
      expect(state.activeClue?.clue.id).toBe(STANDARD.clue);
      expect(state.usedClueIds.has(STANDARD.clue)).toBe(false);
      expect(state.usedClueIdsByRound.round1).toEqual([]);
      expect(Array.from(state.lockedOutPlayerIds)).toEqual(['p1']);
      expect(state.buzzLocked).toBe(true);
      expect(state.lockedPlayerId).toBe('p2');
      expect(state.controlPlayerId).toBe('p1');
      expect(score('p2')).toBe(0);
      expect(score('p1')).toBe(-200);
      expect(state.ledger).toHaveLength(1);
    });

    it('undo Daily Double Correct restores the wager, responder and prior control', () => {
      service.setControlPlayer('p2');
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      service.setDailyDoubleWager(450);
      service.setControlPlayer('p1');
      service.ruleCorrect();
      expect(score('p2')).toBe(450);
      expect(service.getCurrentState().controlPlayerId).toBe('p2');

      service.undo();

      const state = service.getCurrentState();
      expect(state.activeClue?.clue.id).toBe(DAILY_DOUBLE.clue);
      expect(state.activeClue?.responderId).toBe('p2');
      expect(state.dailyDoubleWager).toBe(450);
      expect(state.controlPlayerId).toBe('p1');
      expect(state.usedClueIds.has(DAILY_DOUBLE.clue)).toBe(false);
      expect(state.ledger).toEqual([]);
      expect(score('p2')).toBe(0);
    });

    it('undo Incorrect restores the held buzz and removes the lockout', () => {
      openAndBuzz('p1');
      service.ruleIncorrect();

      service.undo();

      const state = service.getCurrentState();
      expect(state.buzzLocked).toBe(true);
      expect(state.lockedPlayerId).toBe('p1');
      expect(state.lockedOutPlayerIds.size).toBe(0);
      expect(state.buzzerEnabled).toBe(false);
      expect(score('p1')).toBe(0);
    });

    it('undo keeps a player rename and the current rules', () => {
      openAndBuzz('p1');
      service.ruleCorrect();
      service.updatePlayer('p1', { name: 'Countess', buzzerKey: 'Q', color: '#000000' });
      service.updateRules({ responseTimeoutSeconds: 4, hostOpensBuzzers: true });

      service.undo();

      const state = service.getCurrentState();
      expect(state.players[0]).toMatchObject({
        name: 'Countess',
        buzzerKey: 'Q',
        color: '#000000',
        score: 0,
      });
      expect(state.rules.responseTimeoutSeconds).toBe(4);
      expect(state.rules.hostOpensBuzzers).toBe(true);
      expect(state.activeClue?.clue.id).toBe(STANDARD.clue);
    });

    it('undo gives the restored state a newer rev', () => {
      service.selectClue(STANDARD.category, STANDARD.clue);
      const rev = service.getCurrentState().rev;
      service.undo();
      expect(service.getCurrentState().rev).toBe(rev + 1);
    });

    it('bounds the stack at 50 frames', () => {
      for (let index = 0; index < MAX_UNDO_FRAMES + 15; index += 1) {
        service.adjustScore('p1', 1);
      }
      expect(service.getUndoFrames()).toHaveLength(50);

      let undone = 0;
      while (service.undo()) undone += 1;
      expect(undone).toBe(50);
      expect(score('p1')).toBe(15);
    });

    it('a buzz is not a frame', () => {
      service.selectClue(STANDARD.category, STANDARD.clue);
      service.registerBuzz('p1', Date.now(), 'host');
      expect(service.getUndoFrames()).toHaveLength(1);
      expect(service.undoLabel()).toBe('Select clue');
    });

    it('undo across a round boundary restores the round, phase and Final state', () => {
      service.selectClue(STANDARD.category, STANDARD.clue);
      service.closeClueNoResponse();
      service.startRound('round2');
      service.startFinalJeopardy();
      service.undo();

      let state = service.getCurrentState();
      expect(state.currentRound).toBe('round2');
      expect(state.phase).toBe('round2');
      expect(state.finalJeopardyState).toBeNull();

      service.undo();
      state = service.getCurrentState();
      expect(state.currentRound).toBe('round1');
      expect(state.phase).toBe('round1');
      expect(state.usedClueIds.has(STANDARD.clue)).toBe(true);
    });

    it('undo does not send the round splash event', () => {
      const sync = fakeSync();
      service.setSyncService(sync);
      service.startRound('round2');
      expect(sync.broadcastRoundChanged).toHaveBeenCalledTimes(1);
      const syncsBefore = sync.broadcastStateSync.mock.calls.length;

      service.undo();
      expect(sync.broadcastRoundChanged).toHaveBeenCalledTimes(1);
      expect(sync.broadcastStateSync).toHaveBeenCalledTimes(syncsBefore + 1);
      expect(service.getCurrentState().currentRound).toBe('round1');
    });

    it('a transaction collapses several commands into one frame', () => {
      service.startFinalJeopardy();
      const frames = service.getUndoFrames().length;
      service.transaction('Confirm Final wagers', () => {
        service.setFinalWager('p1', 0);
        service.setFinalWager('p2', 0);
        service.adjustScore('p1', 10);
        service.transitionFinalPhase('clue-reveal');
      });

      expect(service.getUndoFrames()).toHaveLength(frames + 1);
      expect(service.undoLabel()).toBe('Confirm Final wagers');
      service.undo();
      expect(service.getCurrentState().finalJeopardyState?.phase).toBe('intro');
      expect(service.getCurrentState().finalJeopardyState?.wagers.size).toBe(0);
      expect(score('p1')).toBe(0);
    });
  });

  describe('corrections', () => {
    function playStandardClue(): void {
      openAndBuzz('p1');
      service.ruleIncorrect();
      expect(service.registerBuzz('p2', Date.now(), 'host')).toBe('locked');
      service.ruleCorrect();
    }

    it('flipping a ruling later re-scores without moving control or the used state', () => {
      playStandardClue();
      service.setControlPlayer('p1');
      service.selectClue(STANDARD_2.category, STANDARD_2.clue);
      const before = service.getCurrentState();

      service.setClueRuling(STANDARD.clue, 'p2', 'incorrect');

      const state = service.getCurrentState();
      expect(score('p2')).toBe(-200);
      expect(score('p1')).toBe(-200);
      expect(state.controlPlayerId).toBe('p1');
      expect(state.usedClueIdsByRound).toEqual(before.usedClueIdsByRound);
      expect(state.activeClue).toBe(before.activeClue);
      expect(state.lockedOutPlayerIds).toBe(before.lockedOutPlayerIds);
      // reversal + replacement appended; nothing rewritten
      expect(state.ledger).toHaveLength(before.ledger.length + 2);
      expect(state.ledger.slice(0, before.ledger.length)).toEqual(before.ledger);
      expect(state.ledger[state.ledger.length - 2].reversesEntryId).toBe(before.ledger[1].id);
    });

    it('a flip uses the original basis and the current wrong-answer rule', () => {
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      service.setDailyDoubleWager(700);
      service.ruleCorrect();
      expect(score('p1')).toBe(700);

      service.updateRules({ wrongAnswerSubtractsValue: false });
      service.setClueRuling(DAILY_DOUBLE.clue, 'p1', 'incorrect');
      expect(score('p1')).toBe(0);

      service.updateRules({ wrongAnswerSubtractsValue: true });
      service.setClueRuling(DAILY_DOUBLE.clue, 'p1', 'correct');
      expect(score('p1')).toBe(700);
      service.setClueRuling(DAILY_DOUBLE.clue, 'p1', 'incorrect');
      expect(score('p1')).toBe(-700);
    });

    it('voiding a ruling appends a reversal only', () => {
      playStandardClue();
      const length = service.getCurrentState().ledger.length;

      service.setClueRuling(STANDARD.clue, 'p1', null);

      const state = service.getCurrentState();
      expect(state.ledger).toHaveLength(length + 1);
      expect(state.ledger[length].ruling).toBeUndefined();
      expect(score('p1')).toBe(0);
      expect(effectiveRulings(state.ledger, STANDARD.clue).map(item => item.playerId)).toEqual([
        'p2',
      ]);

      service.setClueRuling(STANDARD.clue, 'p1', null); // nothing left to void
      expect(service.getCurrentState().ledger).toHaveLength(length + 1);
    });

    it('credits another player without touching the original ruling', () => {
      openAndBuzz('p1');
      service.ruleCorrect();

      service.setClueRuling(STANDARD.clue, 'p2', 'correct');

      expect(score('p1')).toBe(200);
      expect(score('p2')).toBe(200);
      expect(service.getCurrentState().controlPlayerId).toBe('p1');
    });

    it('setting the same ruling again is a no-op', () => {
      openAndBuzz('p1');
      service.ruleCorrect();
      const before = service.getCurrentState();
      service.setClueRuling(STANDARD.clue, 'p1', 'correct');
      expect(service.getCurrentState()).toBe(before);
    });

    it('works on the active clue too', () => {
      openAndBuzz('p1');
      service.ruleIncorrect();
      service.setClueRuling(STANDARD.clue, 'p1', null);

      const state = service.getCurrentState();
      expect(score('p1')).toBe(0);
      expect(state.activeClue?.clue.id).toBe(STANDARD.clue);
      expect(state.lockedOutPlayerIds.has('p1')).toBe(true);
    });

    it('cancelling a standard clue does not mark it used and voids its rulings', () => {
      openAndBuzz('p1');
      service.ruleIncorrect();
      service.registerBuzz('p2', Date.now(), 'host');
      const control = service.getCurrentState().controlPlayerId;

      service.cancelActiveClue();

      const state = service.getCurrentState();
      expect(state.activeClue).toBeNull();
      expect(state.usedClueIdsByRound.round1).toEqual([]);
      expect(state.lockedOutPlayerIds.size).toBe(0);
      expect(state.buzzLocked).toBe(false);
      expect(state.responseTimer).toBeNull();
      expect(state.controlPlayerId).toBe(control);
      expect(score('p1')).toBe(0);

      service.selectClue(STANDARD.category, STANDARD.clue);
      expect(service.getCurrentState().activeClue?.clue.id).toBe(STANDARD.clue);
    });

    it('cancelling can keep the rulings when asked', () => {
      openAndBuzz('p1');
      service.ruleIncorrect();
      service.cancelActiveClue({ voidRulings: false });
      expect(score('p1')).toBe(-200);
      expect(service.getCurrentState().usedClueIds.size).toBe(0);
    });

    it('cancelling a Daily Double before the wager leaves it playable', () => {
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      service.cancelActiveClue();

      const state = service.getCurrentState();
      expect(state.activeClue).toBeNull();
      expect(state.dailyDoubleWager).toBeNull();
      expect(state.usedClueIds.has(DAILY_DOUBLE.clue)).toBe(false);
    });

    it('cancelling a Daily Double after the wager clears the wager and stays unused', () => {
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      service.setDailyDoubleWager(500);
      service.cancelActiveClue();

      let state = service.getCurrentState();
      expect(state.dailyDoubleWager).toBeNull();
      expect(state.usedClueIds.has(DAILY_DOUBLE.clue)).toBe(false);
      expect(state.ledger).toEqual([]);

      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      state = service.getCurrentState();
      expect(state.activeClue?.isDailyDouble).toBe(true);
      expect(state.dailyDoubleWager).toBeNull();
    });

    it('returning a clue to the board voids its rulings and keeps control', () => {
      playStandardClue();
      expect(service.getCurrentState().controlPlayerId).toBe('p2');

      service.returnClueToBoard(STANDARD.clue);

      const state = service.getCurrentState();
      expect(state.usedClueIdsByRound.round1).toEqual([]);
      expect(score('p1')).toBe(0);
      expect(score('p2')).toBe(0);
      expect(effectiveRulings(state.ledger, STANDARD.clue)).toEqual([]);
      expect(state.controlPlayerId).toBe('p2');
    });

    it('returning a Daily Double keeps it a Daily Double', () => {
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      service.setDailyDoubleWager(100);
      service.ruleCorrect();
      service.returnClueToBoard(DAILY_DOUBLE.clue, { voidRulings: false });
      expect(score('p1')).toBe(100);

      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      expect(service.getCurrentState().activeClue?.isDailyDouble).toBe(true);
    });

    it('refuses to return the active clue or one that was never played', () => {
      service.selectClue(STANDARD.category, STANDARD.clue);
      const before = service.getCurrentState();
      service.returnClueToBoard(STANDARD.clue);
      service.returnClueToBoard(STANDARD_2.clue);
      expect(service.getCurrentState()).toBe(before);
    });
  });

  describe('rounds', () => {
    it('re-entering a round keeps its used clues', () => {
      service.selectClue(STANDARD.category, STANDARD.clue);
      service.closeClueNoResponse();
      service.startRound('round2');
      service.selectClue('r2-category-1', 'r2-clue-1-0');
      service.closeClueNoResponse();

      service.startRound('round1');
      let state = service.getCurrentState();
      expect(Array.from(state.usedClueIds)).toEqual([STANDARD.clue]);

      service.startRound('round2');
      state = service.getCurrentState();
      expect(Array.from(state.usedClueIds)).toEqual(['r2-clue-1-0']);
      expect(state.usedClueIdsByRound).toEqual({
        round1: [STANDARD.clue],
        round2: ['r2-clue-1-0'],
      });
    });

    it('startRound clears the active clue, buzz, wager and timer', () => {
      openAndBuzz('p1');
      service.startRound('round2');
      let state = service.getCurrentState();
      expect(state.activeClue).toBeNull();
      expect(state.buzzLocked).toBe(false);
      expect(state.lockedPlayerId).toBeNull();
      expect(state.buzzerEnabled).toBe(false);
      expect(state.responseTimer).toBeNull();
      expect(state.usedClueIdsByRound.round1).toEqual([]);

      service.selectClue('r2-category-0', 'r2-clue-0-1');
      service.setDailyDoubleWager(800);
      service.startRound('round1');
      state = service.getCurrentState();
      expect(state.activeClue).toBeNull();
      expect(state.dailyDoubleWager).toBeNull();
    });

    it('startFinalJeopardy clears the active clue, buzz and wager and starts at intro', () => {
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      service.setDailyDoubleWager(300);
      service.startFinalJeopardy();

      const state = service.getCurrentState();
      expect(state.activeClue).toBeNull();
      expect(state.dailyDoubleWager).toBeNull();
      expect(state.buzzLocked).toBe(false);
      expect(state.currentRound).toBe('final');
      expect(state.phase).toBe('final-category');
      expect(state.finalJeopardyState).toMatchObject({
        phase: 'intro',
        correctResponseRevealed: false,
        playerReveal: {},
      });
      expect(state.usedClueIds.size).toBe(0);
    });

    it('startFinalJeopardy also clears a held buzz and its timer', () => {
      openAndBuzz('p1');
      service.startFinalJeopardy();
      const state = service.getCurrentState();
      expect(state.activeClue).toBeNull();
      expect(state.lockedPlayerId).toBeNull();
      expect(state.responseTimer).toBeNull();
    });

    it('reports round completion from the per-round list', () => {
      expect(service.isRoundComplete()).toBe(false);
      for (const category of createGameSet().round1.categories) {
        for (const clue of category.clues) {
          service.markClueUsed(clue.id);
        }
      }
      expect(service.isRoundComplete()).toBe(true);
      service.startRound('round2');
      expect(service.isRoundComplete()).toBe(false);
    });
  });

  describe('Daily Double', () => {
    it('lets the wager be edited until the clue is ruled', () => {
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      service.setDailyDoubleWager(100);
      service.setDailyDoubleWager(900);
      expect(service.getCurrentState().dailyDoubleWager).toBe(900);

      service.ruleCorrect();
      expect(score('p1')).toBe(900);
      service.setDailyDoubleWager(5); // no open Daily Double: refused
      expect(service.getCurrentState().dailyDoubleWager).toBeNull();
    });

    it('clears a stale wager when the next clue is selected', () => {
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      service.setDailyDoubleWager(100);
      service.cancelActiveClue();
      service.selectClue(STANDARD.category, STANDARD.clue);
      expect(service.getCurrentState().dailyDoubleWager).toBeNull();
    });

    it('fixes the responder at selection: setControlPlayer does not move it', () => {
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      expect(service.getCurrentState().activeClue?.responderId).toBe('p1');

      service.setControlPlayer('p2');
      expect(service.getCurrentState().controlPlayerId).toBe('p2');
      expect(service.getCurrentState().activeClue?.responderId).toBe('p1');

      service.setDailyDoubleWager(250);
      service.ruleCorrect();
      expect(score('p1')).toBe(250);
      expect(score('p2')).toBe(0);
    });

    it('setDailyDoubleResponder changes who is scored', () => {
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      service.setDailyDoubleResponder('p2');
      service.setDailyDoubleWager(250);
      service.ruleIncorrect();
      expect(score('p2')).toBe(-250);
      expect(score('p1')).toBe(0);
    });

    it('never accepts a buzz', () => {
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      expect(service.registerBuzz('p2', Date.now(), 'host')).toBe('closed');
      service.setDailyDoubleWager(100);
      expect(service.registerBuzz('p2', Date.now(), 'board')).toBe('closed');
      expect(service.getCurrentState().buzzLocked).toBe(false);
      expect(service.getCurrentState().responseTimer).toBeNull();
    });
  });

  describe('Final Jeopardy', () => {
    beforeEach(() => {
      service.adjustScore('p1', 1000);
      service.adjustScore('p2', 1000);
      service.startFinalJeopardy();
    });

    it('lets a ruling be changed and scores the player exactly once', () => {
      service.setFinalWager('p1', 400);
      service.setFinalRuling('p1', true);
      expect(score('p1')).toBe(1400);

      service.setFinalRuling('p1', true);
      expect(score('p1')).toBe(1400);

      service.setFinalRuling('p1', false);
      expect(score('p1')).toBe(600);
      expect(service.getCurrentState().finalJeopardyState?.adjudications.get('p1')).toBe(false);

      service.setFinalRuling('p1', null);
      expect(score('p1')).toBe(1000);
      expect(service.getCurrentState().finalJeopardyState?.adjudications.has('p1')).toBe(false);
    });

    it('locks a wager once that player is ruled, until the ruling is cleared', () => {
      service.setFinalWager('p1', 400);
      service.setFinalRuling('p1', true);

      service.setFinalWager('p1', 999);
      expect(service.getCurrentState().finalJeopardyState?.wagers.get('p1')).toBe(400);

      service.setFinalRuling('p1', null);
      service.setFinalWager('p1', 999);
      service.setFinalRuling('p1', true);
      expect(score('p1')).toBe(1999);
    });

    it('records co-champions on a tie', () => {
      service.setFinalWager('p1', 500);
      service.setFinalWager('p2', 500);
      service.setFinalRuling('p1', true);
      expect(service.showWinner()).toBe(false);
      expect(service.getCurrentState().winnerIds).toEqual([]);

      service.setFinalRuling('p2', true);
      expect(service.showWinner()).toBe(true);

      const state = service.getCurrentState();
      expect(state.winnerIds).toEqual(['p1', 'p2']);
      expect(state.winnerId).toBe('p1');
      expect(state.phase).toBe('complete');
    });

    it('freezes Final rulings once the winner is shown, and undo reopens them', () => {
      service.setFinalRuling('p1', true);
      service.setFinalRuling('p2', false);
      service.showWinner();
      service.setFinalRuling('p2', true);
      expect(service.getCurrentState().finalJeopardyState?.adjudications.get('p2')).toBe(false);

      service.undo();
      expect(service.getCurrentState().phase).toBe('final-category');
      expect(service.getCurrentState().winnerIds).toEqual([]);
    });

    it('still allows a winner after a player is removed mid-adjudication', () => {
      service.addPlayer({ name: 'Linus', score: 0, buzzerKey: 'D', color: '#10b981' });
      service.setFinalWager('p1', 100);
      service.setFinalRuling('p1', true);
      service.setFinalRuling('p2', false);
      expect(service.showWinner()).toBe(false);

      const linus = service.getCurrentState().players[2].id;
      service.setFinalWager(linus, 0);
      service.removePlayer(linus);

      expect(service.getCurrentState().finalJeopardyState?.wagers.has(linus)).toBe(false);
      expect(service.showWinner()).toBe(true);
      expect(service.getCurrentState().winnerIds).toEqual(['p1']);
    });

    it('tracks the board reveal steps without scoring', () => {
      const ledger = service.getCurrentState().ledger;
      service.setFinalReveal('p1', 'response');
      service.setFinalReveal('p1', 'score');
      service.revealFinalCorrectResponse();

      const final = service.getCurrentState().finalJeopardyState!;
      expect(final.playerReveal).toEqual({ p1: 'score' });
      expect(final.correctResponseRevealed).toBe(true);
      expect(service.getCurrentState().ledger).toBe(ledger);
    });

    it('re-entering Final after a round jump keeps wagers and rulings', () => {
      service.setFinalWager('p1', 400);
      service.setFinalRuling('p1', true);
      service.startRound('round2');
      service.startFinalJeopardy();

      const state = service.getCurrentState();
      expect(state.finalJeopardyState?.adjudications.get('p1')).toBe(true);
      expect(score('p1')).toBe(1400);
    });
  });

  describe('players', () => {
    it('removing the buzzed player clears the buzz, timer and lockout', () => {
      service.addPlayer({ name: 'Linus', score: 0, buzzerKey: 'D', color: '#10b981' });
      openAndBuzz('p1');
      service.ruleIncorrect();
      expect(service.registerBuzz('p2', Date.now(), 'host')).toBe('locked');
      expect(service.getCurrentState().responseTimer?.playerId).toBe('p2');

      service.removePlayer('p2');
      let state = service.getCurrentState();
      expect(state.buzzLocked).toBe(false);
      expect(state.lockedPlayerId).toBeNull();
      expect(state.responseTimer).toBeNull();
      expect(state.buzzerEnabled).toBe(true);

      service.removePlayer('p1');
      state = service.getCurrentState();
      expect(state.lockedOutPlayerIds.has('p1')).toBe(false);
      expect(state.controlPlayerId).toBe(state.players[0].id);
    });

    it('removing the Daily Double responder clears the responder slot', () => {
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      service.removePlayer('p1');
      expect(service.getCurrentState().activeClue?.responderId).toBeNull();
    });

    it('undoing a removal restores the player and their score', () => {
      openAndBuzz('p2');
      service.ruleCorrect();
      service.removePlayer('p2');
      expect(service.getCurrentState().players.map(player => player.id)).toEqual(['p1']);
      expect(service.getCurrentState().ledger).toHaveLength(1);

      service.undo();
      expect(service.getCurrentState().players.map(player => player.id)).toEqual(['p1', 'p2']);
      expect(score('p2')).toBe(200);
      expect(service.getCurrentState().controlPlayerId).toBe('p2');
    });

    it('a new player starts at zero and the first player takes control', () => {
      const fresh = new GameStateService();
      const id = fresh.addPlayer({ name: 'Solo', score: 500, buzzerKey: 'A', color: '#3b82f6' });
      const state = fresh.getCurrentState();
      expect(state.players[0].score).toBe(0);
      expect(state.controlPlayerId).toBe(id);
      expect(fresh.getUndoFrames()).toHaveLength(1);
    });
  });

  describe('resets', () => {
    it('resetScores clears the ledger and Final data, keeps the board, and is undoable', () => {
      openAndBuzz('p1');
      service.ruleCorrect();
      service.startFinalJeopardy();
      service.setFinalWager('p1', 100);
      service.setFinalRuling('p1', true);
      const ledgerBefore = service.getCurrentState().ledger;

      service.resetScores();
      let state = service.getCurrentState();
      expect(state.ledger).toEqual([]);
      expect(score('p1')).toBe(0);
      expect(state.finalJeopardyState?.wagers.size).toBe(0);
      expect(state.finalJeopardyState?.adjudications.size).toBe(0);
      expect(state.usedClueIdsByRound.round1).toEqual([STANDARD.clue]);

      expect(service.undoLabel()).toBe('Reset scores');
      service.undo();
      state = service.getCurrentState();
      expect(state.ledger).toEqual(ledgerBefore);
      expect(score('p1')).toBe(300);
      expect(state.finalJeopardyState?.adjudications.get('p1')).toBe(true);
    });

    it('newGame zeroes scores, clears the board and the undo stack, and keeps players and content', () => {
      openAndBuzz('p1');
      service.ruleCorrect();
      const before = service.getCurrentState();

      service.newGame();

      const state = service.getCurrentState();
      expect(state.players.map(player => [player.id, player.score])).toEqual([
        ['p1', 0],
        ['p2', 0],
      ]);
      expect(state.gameSet).toBe(before.gameSet);
      expect(state.ledger).toEqual([]);
      expect(state.usedClueIdsByRound).toEqual({ round1: [], round2: [] });
      expect(state.phase).toBe('round1');
      expect(state.sessionId).not.toBe(before.sessionId);
      expect(state.rev).toBeGreaterThan(before.rev);
      expect(service.canUndo()).toBe(false);
    });

    it('initializeGame resets scores and clears the undo stack', () => {
      openAndBuzz('p1');
      service.ruleCorrect();
      const players = service.getCurrentState().players;
      expect(players[0].score).toBe(200);

      service.initializeGame(players, createGameSet());

      expect(service.getCurrentState().players.map(player => player.score)).toEqual([0, 0]);
      expect(service.getCurrentState().ledger).toEqual([]);
      expect(service.canUndo()).toBe(false);
    });
  });

  describe('buzzing', () => {
    it('returns a result for every kind of attempt', () => {
      expect(service.registerBuzz('p1', 1, 'host')).toBe('closed'); // no clue
      expect(service.registerBuzz('nobody', 1, 'host')).toBe('unknown-player');

      service.selectClue(STANDARD.category, STANDARD.clue);
      expect(service.registerBuzz('p1', 2, 'board')).toBe('locked');
      expect(service.registerBuzz('p2', 3, 'host')).toBe('already-locked');
      expect(service.registerBuzz('p1', 4, 'host')).toBe('already-locked');

      service.ruleIncorrect();
      expect(service.registerBuzz('p1', 5, 'host')).toBe('locked-out');
      expect(service.registerBuzz('p2', 6, 'host')).toBe('locked');
    });

    it('locks only the first eligible player', () => {
      service.selectClue(STANDARD.category, STANDARD.clue);
      service.registerBuzz('p2', 1, 'host');
      service.registerBuzz('p1', 2, 'host');

      const state = service.getCurrentState();
      expect(state.lockedPlayerId).toBe('p2');
      expect(state.buzzLocked).toBe(true);
      expect(state.buzzerEnabled).toBe(false);
    });

    it('publishes the last rejected buzz for host feedback', () => {
      expect(service.buzzRejection()).toBeNull();
      service.registerBuzz('p1', 42, 'board');
      expect(service.buzzRejection()).toEqual({ playerId: 'p1', reason: 'closed', at: 42 });
    });

    it('opens buzzers on select by default', () => {
      service.selectClue(STANDARD.category, STANDARD.clue);
      expect(service.getCurrentState().buzzerEnabled).toBe(true);
    });

    it('with hostOpensBuzzers, an early press locks that player out briefly', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
      service.updateRules({ hostOpensBuzzers: true, earlyBuzzLockoutMs: 250 });
      service.selectClue(STANDARD.category, STANDARD.clue);
      expect(service.getCurrentState().buzzerEnabled).toBe(false);

      expect(service.registerBuzz('p1', Date.now(), 'host')).toBe('early');
      expect(service.getCurrentState().buzzLocked).toBe(false);
      expect(service.getCurrentState().lockedOutPlayerIds.size).toBe(0); // transient, not in state

      service.openBuzzers();
      expect(service.getCurrentState().buzzerEnabled).toBe(true);
      vi.advanceTimersByTime(100);
      expect(service.registerBuzz('p1', Date.now(), 'host')).toBe('early-locked');
      expect(service.buzzRejection()?.reason).toBe('early-locked');

      vi.advanceTimersByTime(200);
      expect(service.registerBuzz('p1', Date.now(), 'host')).toBe('locked');
    });

    it('an early press does not stop another player from buzzing once open', () => {
      service.updateRules({ hostOpensBuzzers: true });
      service.selectClue(STANDARD.category, STANDARD.clue);
      expect(service.registerBuzz('p1', Date.now(), 'host')).toBe('early');
      service.openBuzzers();
      expect(service.registerBuzz('p2', Date.now(), 'host')).toBe('locked');
    });

    it('with hostOpensBuzzers, buzzers reopen automatically after an Incorrect', () => {
      service.updateRules({ hostOpensBuzzers: true });
      service.selectClue(STANDARD.category, STANDARD.clue);
      service.openBuzzers();
      service.registerBuzz('p1', Date.now(), 'host');
      service.ruleIncorrect();

      expect(service.getCurrentState().buzzerEnabled).toBe(true);
      expect(service.registerBuzz('p2', Date.now(), 'host')).toBe('locked');
    });

    it('releaseBuzz frees the held buzz without scoring or lockout', () => {
      openAndBuzz('p1');
      service.releaseBuzz();

      const state = service.getCurrentState();
      expect(state.buzzLocked).toBe(false);
      expect(state.buzzerEnabled).toBe(true);
      expect(state.responseTimer).toBeNull();
      expect(state.lockedOutPlayerIds.size).toBe(0);
      expect(state.ledger).toEqual([]);
      expect(service.registerBuzz('p1', Date.now(), 'host')).toBe('locked');
    });

    it('clearLockouts lets a locked-out player buzz again', () => {
      openAndBuzz('p1');
      service.ruleIncorrect();
      service.clearLockouts();
      expect(service.registerBuzz('p1', Date.now(), 'host')).toBe('locked');
    });
  });

  describe('response timer state', () => {
    it('starts on a successful standard-clue buzz', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
      service.updateRules({ responseTimeoutSeconds: 7 });
      openAndBuzz('p1');

      expect(service.getCurrentState().responseTimer).toEqual({
        playerId: 'p1',
        clueId: STANDARD.clue,
        startedAt: Date.now(),
        durationMs: 7000,
        expired: false,
      });
    });

    it('does not start when the timeout is off', () => {
      service.updateRules({ responseTimeoutSeconds: null });
      openAndBuzz('p1');
      expect(service.getCurrentState().responseTimer).toBeNull();

      service.releaseBuzz();
      service.updateRules({ responseTimeoutSeconds: 0 });
      service.registerBuzz('p1', Date.now(), 'host');
      expect(service.getCurrentState().buzzLocked).toBe(true);
      expect(service.getCurrentState().responseTimer).toBeNull();
    });

    it('expiry only flags the timer: no score, lockout or ruling', () => {
      openAndBuzz('p1');
      const before = service.getCurrentState();

      service.markResponseTimerExpired(STANDARD.clue, 'p2'); // wrong player: ignored
      expect(service.getCurrentState()).toBe(before);

      service.markResponseTimerExpired(STANDARD.clue, 'p1');
      const state = service.getCurrentState();
      expect(state.responseTimer?.expired).toBe(true);
      expect(state.ledger).toEqual([]);
      expect(state.buzzLocked).toBe(true);
      expect(state.lockedPlayerId).toBe('p1');
      expect(state.lockedOutPlayerIds.size).toBe(0);
      expect(state.activeClue?.clue.id).toBe(STANDARD.clue);
    });

    it('clears on a ruling, a release, a close and a dismissal', () => {
      openAndBuzz('p1');
      service.ruleIncorrect();
      expect(service.getCurrentState().responseTimer).toBeNull();

      service.registerBuzz('p2', Date.now(), 'host');
      expect(service.getCurrentState().responseTimer).not.toBeNull();
      service.dismissResponseTimer();
      expect(service.getCurrentState().responseTimer).toBeNull();
      expect(service.getCurrentState().buzzLocked).toBe(true);

      service.releaseBuzz();
      service.registerBuzz('p2', Date.now(), 'host');
      expect(service.getCurrentState().responseTimer).not.toBeNull();
      service.releaseBuzz();
      expect(service.getCurrentState().responseTimer).toBeNull();

      service.registerBuzz('p2', Date.now(), 'host');
      expect(service.getCurrentState().responseTimer).not.toBeNull();
      service.closeClueNoResponse();
      expect(service.getCurrentState().responseTimer).toBeNull();
    });
  });

  describe('authority', () => {
    it('mirror mode ignores every mutator and reports read-only', () => {
      service.selectClue(STANDARD.category, STANDARD.clue);
      service.setAuthority('mirror');
      const before = service.getCurrentState();
      const frames = service.getUndoFrames();

      service.registerBuzz('p1', 1, 'host');
      service.closeClueNoResponse();
      service.adjustScore('p1', 100);
      service.startRound('round2');
      service.updateRules({ hostOpensBuzzers: true });
      service.addPlayer({ name: 'X', score: 0, buzzerKey: 'X', color: '#000000' });
      service.initializeGame(createPlayers(), createGameSet());
      service.newGame();
      expect(service.undo()).toBe(false);

      expect(service.getCurrentState()).toBe(before);
      expect(service.getUndoFrames()).toBe(frames);
      expect(service.readOnly()).toBe(true);
      expect(service.canUndo()).toBe(false);
      expect(service.registerBuzz('p1', 1, 'host')).toBe('closed');
    });

    it('mirror mode still applies state received from the host', () => {
      const host = new GameStateService();
      host.initializeGame(createPlayers(), createGameSet());
      host.adjustScore('p1', 300);

      service.setAuthority('mirror');
      service.loadState(host.getCurrentState());
      expect(service.getCurrentState().players[0].score).toBe(300);
      expect(service.state().players[0].score).toBe(300);
    });

    it('suspended mode applies locally but does not broadcast or save undo', () => {
      const sync = fakeSync();
      const saveUndo = vi.fn();
      service.setSyncService(sync);
      service.setPersistence({ saveUndo });
      service.setAuthority('suspended');

      service.selectClue(STANDARD.category, STANDARD.clue);
      service.startRound('round2');
      service.syncStateToBoard();

      expect(service.getCurrentState().currentRound).toBe('round2');
      for (const spy of Object.values(sync)) {
        expect(spy).not.toHaveBeenCalled();
      }
      expect(saveUndo).not.toHaveBeenCalled();
      expect(service.readOnly()).toBe(false);
    });

    it('authoritative mode broadcasts each commit and saves the undo stack', () => {
      const sync = fakeSync();
      const saveUndo = vi.fn();
      service.setSyncService(sync);
      service.setPersistence({ saveUndo });

      service.selectClue(STANDARD.category, STANDARD.clue);

      const state = service.getCurrentState();
      expect(sync.broadcastStateSync).toHaveBeenCalledTimes(1);
      expect(sync.broadcastStateSync).toHaveBeenCalledWith(state);
      expect(saveUndo).toHaveBeenCalledWith(state.sessionId, state.rev, service.getUndoFrames());
    });

    it('restore adopts a saved state and its frames without changing rev', () => {
      openAndBuzz('p1');
      service.ruleCorrect();
      const saved = service.getCurrentState();
      const frames = service.getUndoFrames();

      const resumed = new GameStateService();
      resumed.restore(saved, frames);

      expect(resumed.getCurrentState().rev).toBe(saved.rev);
      expect(resumed.getCurrentState().players[0].score).toBe(200);
      expect(resumed.undoLabel()).toBe('Correct – Ada +$200');
      resumed.undo();
      expect(resumed.getCurrentState().activeClue?.clue.id).toBe(STANDARD.clue);
      expect(resumed.getCurrentState().players[0].score).toBe(0);
    });
  });
  describe('Daily Double wager range (core guard)', () => {
    it('refuses wagers below $5, above the maximum, or not whole dollars', () => {
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      for (const wager of [0, 4, -50, 12.5, 1001, Number.NaN, Number.POSITIVE_INFINITY]) {
        service.setDailyDoubleWager(wager);
        expect(service.getCurrentState().dailyDoubleWager, `wager ${wager}`).toBeNull();
      }
      service.setDailyDoubleWager(1000); // top clue value in round 1
      expect(service.getCurrentState().dailyDoubleWager).toBe(1000);
    });

    it('allows up to the responder\'s score when it is above the top clue value', () => {
      service.adjustScore('p1', 3000);
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      service.setDailyDoubleWager(3001);
      expect(service.getCurrentState().dailyDoubleWager).toBeNull();
      service.setDailyDoubleWager(3000);
      expect(service.getCurrentState().dailyDoubleWager).toBe(3000);

      // The range follows the responder: Grace ($0) may only wager up to $1,000.
      service.setDailyDoubleResponder('p2');
      service.setDailyDoubleWager(2000);
      expect(service.getCurrentState().dailyDoubleWager).toBe(3000);
    });

    it('refuses a wager when the responder is gone', () => {
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      service.removePlayer('p1');
      service.setDailyDoubleWager(100);
      expect(service.getCurrentState().dailyDoubleWager).toBeNull();
    });
  });

  describe('undo labels', () => {
    it('name the player and the amount for rulings', () => {
      openAndBuzz('p1');
      service.ruleIncorrect();
      expect(service.undoLabel()).toBe('Incorrect – Ada -$200');
      service.registerBuzz('p2', Date.now(), 'host');
      service.ruleCorrect();
      expect(service.undoLabel()).toBe('Correct – Grace +$200');
    });

    it('show $0 for an incorrect ruling when wrong answers do not subtract', () => {
      service.updateRules({ wrongAnswerSubtractsValue: false });
      openAndBuzz('p1');
      service.ruleIncorrect();
      expect(service.undoLabel()).toBe('Incorrect – Ada $0');
    });

    it('cover Daily Double wagers and rulings, adjustments and Final rulings', () => {
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      service.setDailyDoubleWager(700);
      expect(service.undoLabel()).toBe('Daily Double wager – Ada $700');
      service.ruleIncorrect();
      expect(service.undoLabel()).toBe('Incorrect – Ada -$700');

      service.adjustScore('p2', 1500, 'Judges');
      expect(service.undoLabel()).toBe('Adjust – Grace +$1,500');

      service.startFinalJeopardy();
      service.setFinalWager('p2', 500);
      service.setFinalRuling('p2', false);
      expect(service.undoLabel()).toBe('Final incorrect – Grace -$500');
      service.setFinalRuling('p2', null);
      expect(service.undoLabel()).toBe('Final ruling cleared – Grace');
    });
  });

  describe('clue media transport', () => {
    const MEDIA = { category: 'r1-category-2', clue: 'r1-clue-2-0' };

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
      const gameSet = createGameSet();
      gameSet.round1.categories[2].clues[0].media = { type: 'audio', url: '/clip.mp3' };
      gameSet.round1.categories[2].clues[1].media = { type: 'image', url: '/pic.png' };
      service.initializeGame(createPlayers(), gameSet);
    });

    const playback = () => service.getCurrentState().activeClue?.mediaPlayback;

    it('does nothing for clues without audio or video', () => {
      service.selectClue(STANDARD.category, STANDARD.clue);
      service.playClueMedia();
      expect(playback()).toBeUndefined();
      service.cancelActiveClue();
      service.selectClue('r1-category-2', 'r1-clue-2-1'); // image
      service.playClueMedia();
      service.restartClueMedia();
      expect(playback()).toBeUndefined();
    });

    it('plays, pauses where it is, resumes from there and restarts from 0', () => {
      service.selectClue(MEDIA.category, MEDIA.clue);
      expect(playback()).toBeUndefined();
      const depth = service.getUndoFrames().length;

      const t0 = Date.now();
      service.playClueMedia();
      expect(playback()).toEqual({ status: 'playing', positionMs: 0, startedAt: t0 });
      const rev = service.getCurrentState().rev;
      service.playClueMedia(); // already playing: no-op
      expect(service.getCurrentState().rev).toBe(rev);

      vi.advanceTimersByTime(2500);
      service.pauseClueMedia();
      expect(playback()).toEqual({ status: 'paused', positionMs: 2500, startedAt: null });

      vi.advanceTimersByTime(10_000);
      service.playClueMedia();
      expect(playback()).toEqual({ status: 'playing', positionMs: 2500, startedAt: t0 + 12_500 });

      vi.advanceTimersByTime(1000);
      service.restartClueMedia();
      expect(playback()).toEqual({ status: 'playing', positionMs: 0, startedAt: t0 + 13_500 });
      // Transport is not an undo step.
      expect(service.getUndoFrames().length).toBe(depth);
    });

    it('finishClueMedia only ends the run it was reported for', () => {
      service.selectClue(MEDIA.category, MEDIA.clue);
      service.playClueMedia();
      const startedAt = playback()!.startedAt!;
      service.finishClueMedia(MEDIA.clue, startedAt - 1);
      service.finishClueMedia('other-clue', startedAt);
      expect(playback()?.status).toBe('playing');

      service.finishClueMedia(MEDIA.clue, startedAt);
      expect(playback()).toEqual({ status: 'ended', positionMs: 0, startedAt: null });
      vi.advanceTimersByTime(500);
      service.playClueMedia(); // a finished clip starts over
      expect(playback()).toEqual({ status: 'playing', positionMs: 0, startedAt: startedAt + 500 });
    });

    it('undo brings back a clip that was playing as paused, never mid-flight', () => {
      service.selectClue(MEDIA.category, MEDIA.clue);
      service.playClueMedia();
      service.registerBuzz('p1', Date.now(), 'host');
      service.ruleCorrect();
      expect(service.getCurrentState().activeClue).toBeNull();

      service.undo();
      expect(service.getCurrentState().activeClue?.clue.id).toBe(MEDIA.clue);
      expect(playback()).toEqual({ status: 'paused', positionMs: 0, startedAt: null });
    });

    it('survives serialization (a reloaded board gets the transport state)', () => {
      service.selectClue(MEDIA.category, MEDIA.clue);
      service.playClueMedia();
      const copy = new GameStateService();
      expect(copy.importGameState(service.exportGameState()).valid).toBe(true);
      expect(copy.getCurrentState().activeClue?.mediaPlayback).toEqual(playback());
    });
  });

  describe('show correct response on board (settled clues)', () => {
    beforeEach(() => {
      service.updateRules({ showCorrectResponseOnBoard: true });
    });

    const active = () => service.getCurrentState().activeClue;

    it('Correct scores at once and keeps the clue up, revealed, until dismissed', () => {
      openAndBuzz('p2');
      service.ruleCorrect();

      expect(score('p2')).toBe(200);
      expect(service.getCurrentState().controlPlayerId).toBe('p2');
      expect(active()?.settled).toBe(true);
      expect(active()?.revealed).toBe(true);
      expect(service.getCurrentState().usedClueIds.has(STANDARD.clue)).toBe(true);
      expect(service.getCurrentState().buzzLocked).toBe(false);
      expect(service.getCurrentState().buzzerEnabled).toBe(false);
      expect(service.getCurrentState().responseTimer).toBeNull();

      // Nothing can be ruled, buzzed or selected while it is up.
      expect(service.registerBuzz('p1', Date.now(), 'host')).toBe('closed');
      service.ruleCorrect();
      service.ruleIncorrect();
      service.openBuzzers();
      service.resetClue();
      service.selectClue(STANDARD_2.category, STANDARD_2.clue);
      expect(score('p2')).toBe(200);
      expect(active()?.clue.id).toBe(STANDARD.clue);
      expect(service.getCurrentState().buzzerEnabled).toBe(false);

      const frames = service.getUndoFrames().length;
      service.dismissClue();
      expect(active()).toBeNull();
      expect(service.getUndoFrames().length).toBe(frames);
      expect(service.getCurrentState().usedClueIds.has(STANDARD.clue)).toBe(true);
    });

    it('No response and the last Incorrect also settle; a non-final Incorrect reopens', () => {
      service.selectClue(STANDARD.category, STANDARD.clue);
      service.closeClueNoResponse();
      expect(active()?.settled).toBe(true);
      service.closeClueNoResponse(); // again = Back to board
      expect(active()).toBeNull();

      openAndBuzz('p1', STANDARD_2);
      service.ruleIncorrect();
      expect(active()?.settled).toBeUndefined();
      expect(service.getCurrentState().buzzerEnabled).toBe(true);
      service.registerBuzz('p2', Date.now(), 'host');
      service.ruleIncorrect();
      expect(active()?.settled).toBe(true);
      expect(active()?.revealed).toBe(true);
      expect(score('p1')).toBe(-400);
      expect(score('p2')).toBe(-400);
    });

    it('a Daily Double ruling settles and keeps the wager for the board', () => {
      service.selectClue(DAILY_DOUBLE.category, DAILY_DOUBLE.clue);
      service.setDailyDoubleWager(500);
      service.ruleIncorrect();
      expect(score('p1')).toBe(-500);
      expect(active()?.settled).toBe(true);
      expect(service.getCurrentState().dailyDoubleWager).toBe(500);
      service.setDailyDoubleWager(5);
      expect(service.getCurrentState().dailyDoubleWager).toBe(500);

      service.dismissClue();
      expect(active()).toBeNull();
      expect(service.getCurrentState().dailyDoubleWager).toBeNull();
    });

    it('undo works through it: after Back to board one undo reverses the ruling', () => {
      openAndBuzz('p1');
      service.ruleCorrect();
      service.dismissClue();
      expect(service.undoLabel()).toBe('Correct – Ada +$200');

      service.undo();
      expect(score('p1')).toBe(0);
      expect(active()?.clue.id).toBe(STANDARD.clue);
      expect(active()?.settled).toBeUndefined();
      expect(service.getCurrentState().lockedPlayerId).toBe('p1');
      expect(service.getCurrentState().usedClueIds.has(STANDARD.clue)).toBe(false);
      expectScoresMatchLedger(service.getCurrentState());
    });

    it('undo while settled also returns to before the ruling', () => {
      openAndBuzz('p1');
      service.ruleCorrect();
      service.undo();
      expect(active()?.settled).toBeUndefined();
      expect(score('p1')).toBe(0);
    });

    it('cancelling a settled clue voids its rulings and puts it back unplayed', () => {
      openAndBuzz('p1');
      service.ruleCorrect();
      service.cancelActiveClue();
      expect(active()).toBeNull();
      expect(score('p1')).toBe(0);
      expect(service.getCurrentState().usedClueIds.has(STANDARD.clue)).toBe(false);
    });

    it('dismissClue does nothing for a clue that is still in play; rule off closes at once', () => {
      service.selectClue(STANDARD.category, STANDARD.clue);
      service.dismissClue();
      expect(active()?.clue.id).toBe(STANDARD.clue);

      service.updateRules({ showCorrectResponseOnBoard: false });
      service.registerBuzz('p1', Date.now(), 'host');
      service.ruleCorrect();
      expect(active()).toBeNull();
    });
  });

  describe('manual adjustments', () => {
    it('caps one adjustment at 100,000 either way', () => {
      service.adjustScore('p1', 100_001);
      service.adjustScore('p1', -100_001);
      expect(score('p1')).toBe(0);
      service.adjustScore('p1', 100_000);
      expect(score('p1')).toBe(100_000);
    });

    it('voidAdjustment reverses one adjustment once, and is undoable', () => {
      service.adjustScore('p1', 300, 'Judges ruling');
      service.adjustScore('p1', -100);
      const entry = service.getCurrentState().ledger.find(item => item.reason === 'Judges ruling')!;

      service.voidAdjustment(entry.id);
      expect(score('p1')).toBe(-100);
      expect(service.undoLabel()).toBe('Void adjustment – Ada +$300');
      const length = service.getCurrentState().ledger.length;
      service.voidAdjustment(entry.id); // already voided
      service.voidAdjustment('missing');
      expect(service.getCurrentState().ledger.length).toBe(length);

      service.undo();
      expect(score('p1')).toBe(200);
      expectScoresMatchLedger(service.getCurrentState());
    });

    it('voidAdjustment refuses clue rulings', () => {
      openAndBuzz('p1');
      service.ruleCorrect();
      const ruling = service.getCurrentState().ledger[0];
      service.voidAdjustment(ruling.id);
      expect(score('p1')).toBe(200);
    });
  });

  describe('reset scores during Final', () => {
    it('returns Final to the wager stage with the category still revealed', () => {
      service.adjustScore('p1', 1000);
      service.startFinalJeopardy();
      service.transitionFinalPhase('category-reveal');
      service.transitionFinalPhase('wager-collection');
      service.setFinalWager('p1', 400);
      service.transitionFinalPhase('clue-reveal');
      service.transitionFinalPhase('response-collection');
      service.transitionFinalPhase('adjudication');
      service.setFinalRuling('p1', true);

      service.resetScores();
      const final = service.getCurrentState().finalJeopardyState!;
      expect(final.phase).toBe('wager-collection');
      expect(final.wagers.size).toBe(0);
      expect(final.adjudications.size).toBe(0);
      expect(score('p1')).toBe(0);

      service.undo();
      expect(service.getCurrentState().finalJeopardyState?.phase).toBe('adjudication');
      expect(score('p1')).toBe(1400);
    });

    it('keeps an earlier Final stage where it is', () => {
      service.startFinalJeopardy();
      service.resetScores();
      expect(service.getCurrentState().finalJeopardyState?.phase).toBe('intro');
      service.transitionFinalPhase('category-reveal');
      service.adjustScore('p1', 5);
      service.resetScores();
      expect(service.getCurrentState().finalJeopardyState?.phase).toBe('category-reveal');
    });
  });
});
