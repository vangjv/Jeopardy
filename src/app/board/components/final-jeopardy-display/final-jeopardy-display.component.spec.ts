import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { GameRules } from '../../../shared/models/game-state.model';
import { GameStateService } from '../../../shared/services/game-state.service';
import { createTestGameSet, createTestPlayers } from '../../../shared/testing/sync-test-harness';
import {
  FinalJeopardyDisplayComponent,
  revealReached,
} from './final-jeopardy-display.component';

describe('revealReached', () => {
  it('orders the reveal steps and treats a missing entry as none', () => {
    expect(revealReached(undefined, 'none')).toBe(true);
    expect(revealReached(undefined, 'response')).toBe(false);
    expect(revealReached('response', 'ruling')).toBe(false);
    expect(revealReached('ruling', 'response')).toBe(true);
    expect(revealReached('ruling', 'score')).toBe(false);
    expect(revealReached('score', 'score')).toBe(true);
  });
});

describe('FinalJeopardyDisplayComponent', () => {
  let game: GameStateService;
  let fixture: ComponentFixture<FinalJeopardyDisplayComponent>;
  let element: HTMLElement;

  function setup(rules: Partial<GameRules> = {}): void {
    TestBed.configureTestingModule({
      imports: [FinalJeopardyDisplayComponent],
      providers: [provideZonelessChangeDetection()],
    });
    game = TestBed.inject(GameStateService);
    game.initializeGame(createTestPlayers(), createTestGameSet(), rules);
    // Ada 400, Grace 200 before Final.
    game.adjustScore('p1', 400);
    game.adjustScore('p2', 200);
    fixture = TestBed.createComponent(FinalJeopardyDisplayComponent);
    element = fixture.nativeElement;
  }

  async function render(): Promise<void> {
    fixture.componentRef.setInput('gameState', game.getCurrentState());
    fixture.detectChanges();
    await fixture.whenStable();
  }

  const text = (): string => (element.textContent ?? '').replace(/\s+/g, ' ').trim();
  const count = (selector: string): number => element.querySelectorAll(selector).length;
  const result = (index: number): HTMLElement =>
    element.querySelectorAll<HTMLElement>('.player-result')[index];

  /** Wagers 100 / 200, responses in, Ada ruled correct and Grace incorrect. */
  function playToRulings(): void {
    game.startFinalJeopardy();
    game.transitionFinalPhase('category-reveal');
    game.transitionFinalPhase('wager-collection');
    game.setFinalWager('p1', 100);
    game.setFinalWager('p2', 200);
    game.transitionFinalPhase('clue-reveal');
    game.transitionFinalPhase('response-collection');
    game.setFinalResponse('p1', 'Ada response');
    game.setFinalResponse('p2', 'Grace response');
    game.setFinalRuling('p1', true);
    game.setFinalRuling('p2', false);
  }

  afterEach(() => TestBed.resetTestingModule());

  it('shows only the title during intro, then the category and phase prompts', async () => {
    setup();
    game.startFinalJeopardy();
    await render();
    expect(text()).toBe('FINAL JEOPARDY');
    expect(count('.category-name')).toBe(0);

    game.transitionFinalPhase('category-reveal');
    await render();
    expect(element.querySelector('.category-name')?.textContent).toContain('Final Category');
    expect(text()).not.toContain('Make your wagers...');

    game.transitionFinalPhase('wager-collection');
    await render();
    expect(text()).toContain('Make your wagers...');

    game.transitionFinalPhase('clue-reveal');
    await render();
    expect(text()).toContain('Wagers locked. Stand by...');
    expect(text()).not.toContain('Final clue');

    game.transitionFinalPhase('response-collection');
    await render();
    expect(text()).toContain('Final clue');
    expect(text()).toContain('Write your responses...');
    expect(count('.category-name')).toBe(1);
  });

  it('reveals nothing about a contestant until the host steps their reveal', async () => {
    setup();
    playToRulings();
    await render();

    expect(count('.player-result')).toBe(2);
    expect(count('.player-adjudication')).toBe(0);
    expect(count('.player-final-score')).toBe(0);
    expect(count('.player-response')).toBe(0);
    expect(count('.player-wager')).toBe(0);
    expect(count('.correct-response-section')).toBe(0);
    expect(text()).not.toContain('Final response');
    expect(text()).not.toContain('$');

    game.setFinalReveal('p1', 'response');
    await render();
    expect(count('.player-adjudication')).toBe(0);

    game.setFinalReveal('p1', 'ruling');
    await render();
    expect(count('.player-adjudication')).toBe(1);
    expect(result(0).querySelector('.player-adjudication')?.classList).toContain('correct');
    expect(result(0).textContent).toContain('CORRECT');
    expect(count('.player-final-score')).toBe(0);

    game.setFinalReveal('p1', 'score');
    game.setFinalReveal('p2', 'ruling');
    await render();
    expect(result(0).querySelector('.player-final-score')?.textContent).toContain(
      'Final Score: $500',
    );
    expect(result(1).querySelector('.player-adjudication')?.classList).toContain('incorrect');
    expect(result(1).textContent).toContain('INCORRECT');
    expect(result(1).querySelector('.player-final-score')).toBeNull();
    // Rules default to keeping responses and wagers off the board.
    expect(count('.player-response')).toBe(0);
    expect(count('.player-wager')).toBe(0);
  });

  it('shows the correct response only after it is revealed', async () => {
    setup();
    playToRulings();
    game.setFinalReveal('p1', 'score');
    game.setFinalReveal('p2', 'score');
    await render();
    expect(count('.correct-response-section')).toBe(0);
    expect(text()).not.toContain('Final response');

    game.revealFinalCorrectResponse();
    await render();
    expect(element.querySelector('.correct-response-section')?.textContent).toContain(
      'Final response',
    );
  });

  it('shows responses and wagers at their steps when the rules allow', async () => {
    setup({ showResponsesOnBoard: true, showWagersOnBoard: true });
    playToRulings();
    await render();
    expect(count('.player-response')).toBe(0);
    expect(count('.player-wager')).toBe(0);

    game.setFinalReveal('p2', 'response');
    await render();
    expect(count('.player-response:not(.empty)')).toBe(1);
    expect(result(1).querySelector('.player-response')?.textContent).toContain('Grace response');
    // Every other card keeps an empty response row so the cards stay lined up.
    expect(count('.player-response')).toBe(count('.player-result'));
    expect(result(0).querySelector('.player-response.empty')?.textContent?.trim()).toBe('');
    expect(count('.player-wager')).toBe(0);

    game.setFinalReveal('p2', 'score');
    await render();
    expect(result(1).querySelector('.player-wager')?.textContent).toContain('Wager: $200');
    expect(result(1).querySelector('.player-final-score')?.textContent).toContain(
      'Final Score: $0',
    );
  });

  it('shows the champion with runners-up once the winner is announced', async () => {
    setup();
    playToRulings();
    expect(game.showWinner()).toBe(true);
    await render();

    expect(count('.player-result')).toBe(0);
    expect(element.querySelector('.winner-title')?.textContent?.trim()).toBe('CHAMPION');
    expect(count('.winner-name')).toBe(1);
    expect(element.querySelector('.winner-name')?.textContent?.trim()).toBe('Ada');
    expect(element.querySelector('.winner-score')?.textContent?.trim()).toBe('$500');
    expect(count('.runner-up')).toBe(1);
    expect(element.querySelector('.runner-up')?.textContent).toContain('Grace');
    expect(element.querySelector('.runner-up')?.textContent).toContain('$0');
  });

  it('shows co-champions on a tie', async () => {
    setup();
    game.adjustScore('p2', 200); // 400 each
    game.startFinalJeopardy();
    game.setFinalWager('p1', 0);
    game.setFinalWager('p2', 0);
    game.setFinalRuling('p1', true);
    game.setFinalRuling('p2', true);
    expect(game.showWinner()).toBe(true);
    await render();

    expect(element.querySelector('.winner-title')?.textContent?.trim()).toBe('CO-CHAMPIONS');
    expect(count('.winner-name')).toBe(2);
    expect(count('.winner-score')).toBe(2);
    expect(count('.runner-up')).toBe(0);
  });
});
