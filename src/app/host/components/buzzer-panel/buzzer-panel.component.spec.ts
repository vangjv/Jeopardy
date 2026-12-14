import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { GameStateService } from '../../../shared/services/game-state.service';
import { createTestGameSet, createTestPlayers } from '../../../shared/testing/sync-test-harness';
import { BuzzerPanelComponent, quickAdjustStep } from './buzzer-panel.component';

describe('BuzzerPanelComponent', () => {
  let game: GameStateService;
  let fixture: ComponentFixture<BuzzerPanelComponent>;

  const element = () => fixture.nativeElement as HTMLElement;
  const button = (label: string) =>
    element().querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [BuzzerPanelComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
    game = TestBed.inject(GameStateService);
    game.initializeGame(createTestPlayers(), createTestGameSet());
    fixture = TestBed.createComponent(BuzzerPanelComponent);
    fixture.detectChanges();
  });

  it('picks the quick-adjust step from the open clue, then the last played clue, then the board', () => {
    expect(quickAdjustStep(game.state())).toBe(200);
    game.selectClue('r1-category-0', 'r1-clue-0-3');
    expect(quickAdjustStep(game.state())).toBe(800);
    game.closeClueNoResponse();
    expect(quickAdjustStep(game.state())).toBe(800);
  });

  it('gives control with the explicit toggle and shows Control beside Buzzed', () => {
    button('Give board control to Grace').click();
    game.selectClue('r1-category-0', 'r1-clue-0-0');
    game.registerBuzz('p2', Date.now(), 'host');
    fixture.detectChanges();

    expect(game.state().controlPlayerId).toBe('p2');
    expect(button('Give board control to Grace').getAttribute('aria-pressed')).toBe('true');
    const chips = Array.from(
      element().querySelectorAll('.player-row')[1].querySelectorAll('.player-state'),
    ).map(chip => chip.textContent?.trim());
    expect(chips).toEqual(['Control', 'Buzzed']);
  });

  it('adjusts scores through the ledger and shows negatives in red', () => {
    button('Subtract $200 from Ada').click();
    fixture.detectChanges();

    const score = element().querySelector('.player-score') as HTMLElement;
    expect(score.textContent?.trim()).toBe('-$200');
    expect(score.classList.contains('negative')).toBe(true);
    expect(game.state().ledger.at(-1)).toMatchObject({ kind: 'manual', playerId: 'p1', delta: -200 });
    expect(game.undoLabel()).toBe('Adjust – Ada -$200');
  });

  it('applies a custom amount with a note and rejects a bad amount', () => {
    button('Custom score adjustment for Grace').click();
    fixture.detectChanges();
    const amount = element().querySelector('.adjust-form input[type="number"]') as HTMLInputElement;
    const note = element().querySelector('.note-input') as HTMLInputElement;
    const add = Array.from(element().querySelectorAll('.adjust-form button')).find(
      candidate => candidate.textContent?.trim() === 'Add',
    ) as HTMLButtonElement;

    add.click();
    fixture.detectChanges();
    expect(element().querySelector('.adjust-error')?.textContent).toContain('whole dollar amount');

    amount.value = '350';
    amount.dispatchEvent(new Event('input'));
    note.value = 'Judges';
    note.dispatchEvent(new Event('input'));
    add.click();
    fixture.detectChanges();

    expect(game.state().players[1].score).toBe(350);
    expect(game.state().ledger.at(-1)?.reason).toBe('Judges');
    expect(element().querySelector('.adjust-form')).toBeNull();
  });

  it('shows why a buzz was rejected', () => {
    game.updateRules({ hostOpensBuzzers: true });
    game.selectClue('r1-category-0', 'r1-clue-0-0');
    game.registerBuzz('p1', Date.now(), 'host');
    fixture.detectChanges();

    expect(element().querySelector('.rejected-label')?.textContent?.trim()).toBe('Too early');
  });
});
