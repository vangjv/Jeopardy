import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { GameStateService } from '../../../shared/services/game-state.service';
import { createTestGameSet, createTestPlayers } from '../../../shared/testing/sync-test-harness';
import { HostConfirmOptions, HostConfirmService } from '../../ui/confirm.service';
import { SessionBarComponent } from './session-bar.component';

interface Actions {
  advance(): Promise<void>;
  goToRound(round: 'round1' | 'round2'): Promise<void>;
  startFinal(): Promise<void>;
  resetScores(): Promise<void>;
  newGame(): Promise<void>;
}

describe('SessionBarComponent', () => {
  let game: GameStateService;
  let fixture: ComponentFixture<SessionBarComponent>;
  let actions: Actions;
  let prompts: HostConfirmOptions[];
  let answer: boolean;

  const button = (selector: string) =>
    fixture.nativeElement.querySelector(selector) as HTMLButtonElement;

  beforeEach(async () => {
    prompts = [];
    answer = true;
    await TestBed.configureTestingModule({
      imports: [SessionBarComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: HostConfirmService,
          useValue: {
            confirm: (options: HostConfirmOptions) => {
              prompts.push(options);
              return Promise.resolve(answer);
            },
          },
        },
      ],
    }).compileComponents();
    game = TestBed.inject(GameStateService);
    game.initializeGame(createTestPlayers(), createTestGameSet());
    fixture = TestBed.createComponent(SessionBarComponent);
    actions = fixture.componentInstance as unknown as Actions;
    fixture.detectChanges();
  });

  it('links to the host guide in a new tab', () => {
    const link = fixture.nativeElement.querySelector('a.guide-link') as HTMLAnchorElement;
    expect(link.textContent).toContain('Host guide');
    expect(link.getAttribute('href')).toBe('host-guide/index.html');
    expect(link.target).toBe('_blank');
  });

  it('states the effect before jumping rounds and does nothing when declined', async () => {
    game.selectClue('r1-category-0', 'r1-clue-0-0');
    game.closeClueNoResponse();

    answer = false;
    await actions.goToRound('round2');
    expect(game.state().currentRound).toBe('round1');
    expect(prompts[0].body).toContain('29 clues in Round 1 are still unplayed');
    expect(prompts[0].body).toContain('scores are unchanged');

    answer = true;
    await actions.goToRound('round2');
    expect(game.state().currentRound).toBe('round2');

    await actions.goToRound('round1');
    expect(prompts[2].body).toContain('Round 1 keeps its 1 played clue;');
    expect(game.state().currentRound).toBe('round1');
    expect(game.state().usedClueIdsByRound.round1).toEqual(['r1-clue-0-0']);
  });

  it('blocks every game action while a clue is open', async () => {
    game.selectClue('r1-category-0', 'r1-clue-0-0');
    fixture.detectChanges();

    await actions.goToRound('round2');
    await actions.startFinal();
    await actions.resetScores();
    await actions.newGame();
    await actions.advance();

    expect(prompts).toEqual([]);
    expect(game.state().currentRound).toBe('round1');
    expect(game.state().activeClue).not.toBeNull();
    expect(button('.bar-btn.advance').disabled).toBe(true);
  });

  it('confirms Advance only when clues are left', async () => {
    await actions.advance();
    expect(prompts).toHaveLength(1);
    expect(prompts[0].title).toBe('Advance to Round 2 (Double Jeopardy)?');
    expect(game.state().currentRound).toBe('round2');

    for (const category of createTestGameSet().round2.categories) {
      for (const clue of category.clues) {
        game.selectClue(category.id, clue.id);
        game.closeClueNoResponse();
      }
    }
    await actions.advance();
    expect(prompts).toHaveLength(1);
    expect(game.state().currentRound).toBe('final');
  });

  it('confirms Final, Reset scores and New game as distinct effects', async () => {
    game.adjustScore('p1', 500);
    await actions.resetScores();
    expect(prompts[0]).toMatchObject({ title: 'Reset all scores?', danger: true });
    expect(game.state().players[0].score).toBe(0);
    expect(game.canUndo()).toBe(true);

    await actions.startFinal();
    expect(prompts[1].title).toBe('Start Final Jeopardy?');
    expect(game.state().currentRound).toBe('final');

    await actions.newGame();
    expect(prompts[2].body).toContain('cannot be undone');
    expect(game.state().currentRound).toBe('round1');
    expect(game.canUndo()).toBe(false);
  });

  it('shows what Undo would revert and reverts it', () => {
    expect(button('[data-testid="undo"]').disabled).toBe(true);

    game.adjustScore('p1', 500);
    fixture.detectChanges();
    const undo = button('[data-testid="undo"]');
    expect(undo.getAttribute('aria-label')).toBe('Undo');
    expect(undo.textContent).toContain('Undo: Adjust – Ada +$500');

    undo.click();
    expect(game.state().players[0].score).toBe(0);
  });
});
