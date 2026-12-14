import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { GameStateService } from '../../../shared/services/game-state.service';
import { createTestGameSet, createTestPlayers } from '../../../shared/testing/sync-test-harness';
import { ScoreDisplayComponent } from './score-display.component';

describe('ScoreDisplayComponent', () => {
  let game: GameStateService;
  let fixture: ComponentFixture<ScoreDisplayComponent>;
  let element: HTMLElement;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [ScoreDisplayComponent],
      providers: [provideZonelessChangeDetection()],
    });
    game = TestBed.inject(GameStateService);
    game.initializeGame(createTestPlayers(), createTestGameSet());
    fixture = TestBed.createComponent(ScoreDisplayComponent);
    element = fixture.nativeElement;
  });

  afterEach(() => TestBed.resetTestingModule());

  async function render(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
  }

  const podium = (id: string): HTMLElement =>
    element.querySelector<HTMLElement>(`.player-score[data-player-id="${id}"]`)!;
  const score = (id: string): string => podium(id).querySelector('.score')!.textContent!.trim();

  it('renders one podium per player with money-formatted scores', async () => {
    game.adjustScore('p1', 1200);
    game.adjustScore('p2', -1200);
    await render();

    expect(element.querySelectorAll('.player-score').length).toBe(2);
    expect(podium('p1').querySelector('.player-name')!.textContent!.trim()).toBe('Ada');
    expect(score('p1')).toBe('$1,200');
    expect(score('p2')).toBe('-$1,200');
    expect(podium('p2').querySelector('.score')!.classList).toContain('negative');
    expect(podium('p1').querySelector('.score')!.classList).not.toContain('negative');
  });

  it('marks control, the buzzed player and locked-out players with words, not colour alone', async () => {
    game.setControlPlayer('p2');
    game.selectClue('r1-category-0', 'r1-clue-0-0');
    expect(game.registerBuzz('p1', Date.now(), 'host')).toBe('locked');
    await render();

    expect(podium('p1').classList).toContain('buzzed');
    expect(podium('p1').textContent).toContain('BUZZ');
    expect(podium('p2').classList).toContain('control');
    expect(podium('p2').textContent).toContain('CONTROL');
    // The name element holds the name only.
    expect(podium('p2').querySelector('.player-name')!.textContent!.trim()).toBe('Grace');

    game.ruleIncorrect();
    await render();
    expect(podium('p1').classList).toContain('locked-out');
    expect(podium('p1').classList).not.toContain('buzzed');
    expect(podium('p1').textContent).toContain('OUT');
  });

  it('marks the Daily Double responder', async () => {
    game.setControlPlayer('p2');
    game.selectClue('r1-category-1', 'r1-clue-1-2');
    await render();

    expect(game.getCurrentState().activeClue?.isDailyDouble).toBe(true);
    expect(podium('p2').classList).toContain('responder');
    expect(podium('p1').classList).not.toContain('responder');
  });

  it('keeps Final results out of the strip until that player score is revealed', async () => {
    game.adjustScore('p1', 400);
    game.adjustScore('p2', 200);
    game.startFinalJeopardy();
    game.setFinalWager('p1', 100);
    game.setFinalWager('p2', 200);
    game.setFinalRuling('p1', true);
    game.setFinalRuling('p2', false);
    await render();
    expect(score('p1')).toBe('$400');
    expect(score('p2')).toBe('$200');

    game.setFinalReveal('p1', 'ruling');
    await render();
    expect(score('p1')).toBe('$400');

    game.setFinalReveal('p1', 'score');
    await render();
    expect(score('p1')).toBe('$500');
    expect(score('p2')).toBe('$200');

    game.showWinner();
    await render();
    expect(score('p2')).toBe('$0');
    expect(podium('p1').classList).toContain('winner');
    expect(podium('p1').textContent).toContain('WINNER');
    expect(podium('p1').classList).not.toContain('control');
  });
});
