import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { GameStateService } from '../../../shared/services/game-state.service';
import { createTestGameSet, createTestPlayers } from '../../../shared/testing/sync-test-harness';
import { HostConfirmService } from '../../ui/confirm.service';
import { buildRecentClues, RecentClue, RecentCluesComponent } from './recent-clues.component';

interface Actions {
  flip(clue: RecentClue, ruling: RecentClue['rulings'][number]): void;
  voidRuling(clue: RecentClue, ruling: RecentClue['rulings'][number]): void;
  credit(clue: RecentClue, player: RecentClue['creditable'][number]): void;
  returnToBoard(clue: RecentClue): Promise<void>;
}

describe('RecentCluesComponent', () => {
  let game: GameStateService;
  let actions: Actions;
  let confirmAnswer: boolean;
  let confirmBody: string;

  beforeEach(async () => {
    confirmAnswer = true;
    confirmBody = '';
    await TestBed.configureTestingModule({
      imports: [RecentCluesComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: HostConfirmService,
          useValue: {
            confirm: (options: { body: string }) => {
              confirmBody = options.body;
              return Promise.resolve(confirmAnswer);
            },
          },
        },
      ],
    }).compileComponents();
    game = TestBed.inject(GameStateService);
    game.initializeGame(createTestPlayers(), createTestGameSet());
    actions = TestBed.createComponent(RecentCluesComponent).componentInstance as unknown as Actions;

    game.selectClue('r1-category-0', 'r1-clue-0-0');
    game.registerBuzz('p1', Date.now(), 'host');
    game.ruleCorrect();
    game.selectClue('r1-category-0', 'r1-clue-0-1');
    game.closeClueNoResponse();
  });

  it('lists played clues newest first with their effective rulings', () => {
    const clues = buildRecentClues(game.state());
    expect(clues.map(clue => clue.clueId)).toEqual(['r1-clue-0-1', 'r1-clue-0-0']);
    expect(clues[0].rulings).toEqual([]);
    expect(clues[1].rulings).toEqual([
      { playerId: 'p1', name: 'Ada', present: true, ruling: 'correct', delta: 200 },
    ]);
    expect(clues[1].creditable.map(player => player.id)).toEqual(['p2']);
  });

  it('flips and voids a ruling', () => {
    const clue = buildRecentClues(game.state())[1];
    actions.flip(clue, clue.rulings[0]);
    expect(game.state().players[0].score).toBe(-200);

    const flipped = buildRecentClues(game.state())[1];
    actions.voidRuling(flipped, flipped.rulings[0]);
    expect(game.state().players[0].score).toBe(0);
    expect(buildRecentClues(game.state())[1].rulings).toEqual([]);
  });

  it('credits another player in one undo step', () => {
    const clue = buildRecentClues(game.state())[1];
    actions.credit(clue, clue.creditable[0]);
    expect(game.state().players.map(player => player.score)).toEqual([0, 200]);
    expect(game.undoLabel()).toBe('Credit Grace');

    game.undo();
    expect(game.state().players.map(player => player.score)).toEqual([200, 0]);
  });

  it('returns a clue to the board only after confirmation, voiding its rulings', async () => {
    const clue = buildRecentClues(game.state())[1];
    confirmAnswer = false;
    await actions.returnToBoard(clue);
    expect(game.state().usedClueIdsByRound.round1).toContain('r1-clue-0-0');
    expect(confirmBody).toContain('Category 1 $200');
    expect(confirmBody).toContain("Ada's +$200 is removed");

    confirmAnswer = true;
    await actions.returnToBoard(clue);
    expect(game.state().usedClueIdsByRound.round1).toEqual(['r1-clue-0-1']);
    expect(game.state().players[0].score).toBe(0);
  });
});
