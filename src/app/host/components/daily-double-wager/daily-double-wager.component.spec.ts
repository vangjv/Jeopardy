import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { GameStateService } from '../../../shared/services/game-state.service';
import { createTestGameSet, createTestPlayers } from '../../../shared/testing/sync-test-harness';
import { DailyDoubleWagerComponent, wagerError } from './daily-double-wager.component';

describe('wagerError', () => {
  it('explains each rejected wager', () => {
    expect(wagerError('', 5, 1000, 'Ada')).toBe('Enter a wager.');
    expect(wagerError('abc', 5, 1000, 'Ada')).toBe('Enter a whole dollar amount.');
    expect(wagerError('2.5', 5, 1000, 'Ada')).toBe('Whole dollars only, no cents.');
    expect(wagerError('4', 5, 1000, 'Ada')).toBe('The minimum wager is $5.');
    expect(wagerError('1001', 5, 1000, 'Ada')).toBe('The maximum wager for Ada is $1,000.');
  });

  it('accepts whole dollars inside the range', () => {
    expect(wagerError('5', 5, 1000, 'Ada')).toBeNull();
    expect(wagerError(' 1000 ', 5, 1000, 'Ada')).toBeNull();
  });
});

describe('DailyDoubleWagerComponent', () => {
  let game: GameStateService;
  let fixture: ComponentFixture<DailyDoubleWagerComponent>;

  const input = () => fixture.nativeElement.querySelector('#dd-wager-input') as HTMLInputElement;
  const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';
  function type(value: string): void {
    input().value = value;
    input().dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }
  function pressEnter(): void {
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    fixture.detectChanges();
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DailyDoubleWagerComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
    game = TestBed.inject(GameStateService);
    game.initializeGame(createTestPlayers(), createTestGameSet());
    game.selectClue('r1-category-1', 'r1-clue-1-2');
    fixture = TestBed.createComponent(DailyDoubleWagerComponent);
    fixture.detectChanges();
  });

  it('starts with an empty field and no error', () => {
    expect(input().value).toBe('');
    expect(fixture.nativeElement.querySelector('#dd-wager-error').textContent.trim()).toBe('');
  });

  it('rejects an empty or out-of-range wager and leaves the wager unset', () => {
    pressEnter();
    expect(text()).toContain('Enter a wager.');
    type('5000');
    pressEnter();
    expect(text()).toContain('The maximum wager for Ada is $1,000.');
    expect(game.state().dailyDoubleWager).toBeNull();
  });

  it('sets the wager on Enter and lets it be edited until the ruling', () => {
    type('600');
    pressEnter();
    expect(game.state().dailyDoubleWager).toBe(600);
    expect(input()).toBeNull();

    (fixture.nativeElement.querySelector('[aria-label="Edit wager"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(input().value).toBe('600');
    type('800');
    pressEnter();
    expect(game.state().dailyDoubleWager).toBe(800);

    game.ruleCorrect();
    expect(game.state().players[0].score).toBe(800);
  });

  it('changes the responder without moving board control, and uses their limits', () => {
    game.adjustScore('p2', 3000);
    fixture.detectChanges();
    const segments = fixture.nativeElement.querySelectorAll('.segment') as NodeListOf<HTMLButtonElement>;
    segments[1].click();
    fixture.detectChanges();

    expect(game.state().activeClue?.responderId).toBe('p2');
    expect(game.state().controlPlayerId).toBe('p1');
    expect(text()).toContain('Max $3,000');
  });
});
