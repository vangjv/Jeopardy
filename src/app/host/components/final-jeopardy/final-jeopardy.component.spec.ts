import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { GameStateService } from '../../../shared/services/game-state.service';
import { createTestGameSet, createTestPlayers } from '../../../shared/testing/sync-test-harness';
import {
  FinalJeopardyComponent,
  RESPONSE_AUTOSAVE_MS,
  joinNames,
  parseFinalWager,
} from './final-jeopardy.component';

describe('FinalJeopardyComponent', () => {
  let game: GameStateService;
  let fixture: ComponentFixture<FinalJeopardyComponent>;
  let element: HTMLElement;

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function button(name: string, index = 0): HTMLButtonElement {
    const matches = Array.from(element.querySelectorAll('button')).filter(
      candidate => candidate.textContent?.trim() === name,
    );
    expect(matches.length, `buttons named "${name}"`).toBeGreaterThan(index);
    return matches[index];
  }

  function input(label: string): HTMLInputElement {
    const found = element.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
    expect(found, `input "${label}"`).not.toBeNull();
    return found!;
  }

  async function type(label: string, value: string): Promise<void> {
    const field = input(label);
    field.value = value;
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new Event('change'));
    await settle();
  }

  async function click(name: string, index = 0): Promise<void> {
    button(name, index).click();
    await settle();
  }

  /** Ada $600, Grace $400, Final at the reveal (adjudication) stage with wagers 600 / 200. */
  async function reachReveal(): Promise<void> {
    await click('Reveal Category');
    await click('Open Wagers');
    await type('Ada Wager', '600');
    await type('Grace Wager', '200');
    await click('Confirm Wagers');
    await click('Reveal Clue');
    await type("Ada's Response", 'Final response');
    await type("Grace's Response", 'Something else');
    await click('Confirm Responses');
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [FinalJeopardyComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();

    game = TestBed.inject(GameStateService);
    game.initializeGame(createTestPlayers(), createTestGameSet());
    game.startRound('round1');
    game.adjustScore('p1', 600);
    game.adjustScore('p2', 400);
    game.startFinalJeopardy();

    fixture = TestBed.createComponent(FinalJeopardyComponent);
    element = fixture.nativeElement;
    await settle();
  });

  it('walks the stages with one primary action each and one row per player', async () => {
    expect(element.querySelectorAll('.player-adjudication').length).toBe(2);
    expect(element.querySelector('.stage.current')?.textContent).toContain('Intro');
    expect(input('Ada Wager').disabled).toBe(true);

    await click('Reveal Category');
    expect(game.state().finalJeopardyState?.phase).toBe('category-reveal');
    await click('Open Wagers');
    expect(game.state().finalJeopardyState?.phase).toBe('wager-collection');
    expect(input('Ada Wager').disabled).toBe(false);
    expect(button('Confirm Wagers').disabled).toBe(true);

    await type('Ada Wager', '600');
    await type('Grace Wager', '200');
    expect(button('Confirm Wagers').disabled).toBe(false);
    await click('Confirm Wagers');
    expect(game.state().finalJeopardyState?.phase).toBe('clue-reveal');
    expect(game.state().finalJeopardyState?.wagers.get('p1')).toBe(600);

    await click('Reveal Clue');
    await type("Ada's Response", 'Final response');
    await click('Confirm Responses');
    expect(game.state().finalJeopardyState?.phase).toBe('adjudication');
    expect(game.state().finalJeopardyState?.responses.get('p1')).toBe('Final response');
    expect(button('Show Winner on Board').disabled).toBe(true);
  });

  it('rejects a decimal or negative wager in red and keeps Confirm disabled', async () => {
    await click('Reveal Category');
    await click('Open Wagers');
    await type('Ada Wager', '1.5');
    await type('Grace Wager', '200');

    expect(element.querySelector('.note-error')?.textContent).toContain('Whole dollars');
    expect(button('Confirm Wagers').disabled).toBe(true);
    expect(game.state().finalJeopardyState?.wagers.has('p1')).toBe(false);
  });

  it('blocks Confirm Wagers while a wager exceeds the pre-Final score', async () => {
    await click('Reveal Category');
    await click('Open Wagers');
    await type('Ada Wager', '601');
    await type('Grace Wager', '0');

    expect(element.querySelector('.note-error')?.textContent).toContain('Maximum wager is $600');
    expect(element.querySelector('.note-warning')).toBeNull();
    expect(button('Confirm Wagers').disabled).toBe(true);
    expect(game.state().finalJeopardyState?.wagers.has('p1')).toBe(false);

    await type('Ada Wager', '600');
    expect(element.querySelector('.note-error')).toBeNull();
    expect(button('Confirm Wagers').disabled).toBe(false);
  });

  it('only warns when a correction lowers the score after wagers were confirmed', async () => {
    await reachReveal();
    game.adjustScore('p1', -100, 'Late correction');
    await settle();

    expect(element.querySelector('.note-warning')?.textContent).toContain('Wager exceeds score ($500)');
    expect(element.querySelector('.note-error')).toBeNull();
    expect(button('Correct', 0).disabled).toBe(false);
  });

  it('stores a typed response shortly after typing stops, without an undo step', async () => {
    await click('Reveal Category');
    await click('Open Wagers');
    await type('Ada Wager', '600');
    await type('Grace Wager', '200');
    await click('Confirm Wagers');
    await click('Reveal Clue');
    const depth = game.getUndoFrames().length;

    const field = input("Ada's Response");
    field.value = 'What is a draft';
    field.dispatchEvent(new Event('input'));
    expect(game.state().finalJeopardyState?.responses.get('p1')).toBeUndefined();
    await new Promise(resolve => setTimeout(resolve, RESPONSE_AUTOSAVE_MS + 50));

    expect(game.state().finalJeopardyState?.responses.get('p1')).toBe('What is a draft');
    expect(game.getUndoFrames().length).toBe(depth);
    await settle();
    expect(input("Ada's Response").value).toBe('What is a draft');
  });

  it('uses a wager edited after Confirm, and locks it once ruled', async () => {
    await reachReveal();
    await type('Grace Wager', '300');

    await click('Incorrect', 1);
    expect(game.state().players.find(player => player.id === 'p2')?.score).toBe(100);
    expect(input('Grace Wager').disabled).toBe(true);
    expect(element.textContent).toContain('Clear ruling to edit');
  });

  it('lets a ruling be flipped or cleared before the winner, re-scoring once', async () => {
    await reachReveal();

    await click('Correct', 0);
    expect(game.state().players[0].score).toBe(1200);
    await click('Incorrect', 0);
    expect(game.state().players[0].score).toBe(0);
    expect(button('Correct', 0).disabled).toBe(false);

    const clear = element.querySelector<HTMLButtonElement>('button[aria-label="Clear ruling for Ada"]')!;
    clear.click();
    await settle();
    expect(game.state().players[0].score).toBe(600);
    expect(input('Ada Wager').disabled).toBe(false);
  });

  it('reveals one board step per press and needs a ruling before revealing it', async () => {
    await reachReveal();
    const reveal = () => element.querySelectorAll<HTMLButtonElement>('.reveal-next')[0];

    // Responses are hidden on the board by default, so the first step is the ruling.
    expect(reveal().textContent?.trim()).toBe('Reveal ruling');
    expect(reveal().disabled).toBe(true);

    await click('Correct', 0);
    reveal().click();
    await settle();
    expect(game.state().finalJeopardyState?.playerReveal['p1']).toBe('ruling');
    reveal().click();
    await settle();
    expect(game.state().finalJeopardyState?.playerReveal['p1']).toBe('score');
    expect(reveal().disabled).toBe(true);
  });

  it('offers the response step when the display rule shows responses', async () => {
    game.updateRules({ showResponsesOnBoard: true });
    await reachReveal();
    const reveal = element.querySelectorAll<HTMLButtonElement>('.reveal-next')[0];

    expect(reveal.textContent?.trim()).toBe('Reveal response');
    reveal.click();
    await settle();
    expect(game.state().finalJeopardyState?.playerReveal['p1']).toBe('response');
  });

  it('shows a tie line naming both players and records co-champions', async () => {
    await reachReveal();
    // Ada 600 - 600 = 0... make it a tie at 600: Ada wrong would be 0, so re-wager.
    await type('Ada Wager', '0');
    await click('Correct', 0); // Ada stays at 600
    await click('Correct', 1); // Grace 400 + 200 = 600

    expect(element.querySelector('.final-outcome')?.textContent).toContain('Tie: Ada and Grace');
    await click('Show Winner on Board');
    expect(game.state().phase).toBe('complete');
    expect(game.state().winnerIds).toEqual(['p1', 'p2']);
    expect(element.querySelector('.final-outcome')?.textContent).toContain('co-champions');
  });

  it('keeps a typed wager when unrelated state changes arrive', async () => {
    await click('Reveal Category');
    await click('Open Wagers');
    const field = input('Ada Wager');
    field.value = '450';
    field.dispatchEvent(new Event('input'));
    await settle();

    game.setControlPlayer('p2');
    await settle();
    expect(input('Ada Wager').value).toBe('450');
  });
});

describe('Final Jeopardy helpers', () => {
  it('parses whole-dollar wagers only', () => {
    expect(parseFinalWager('')).toEqual({ value: null, error: null });
    expect(parseFinalWager('0')).toEqual({ value: 0, error: null });
    expect(parseFinalWager(' 250 ')).toEqual({ value: 250, error: null });
    expect(parseFinalWager('-5').error).not.toBeNull();
    expect(parseFinalWager('1.5').error).not.toBeNull();
    expect(parseFinalWager('1e3').error).not.toBeNull();
  });

  it('joins names for the tie line', () => {
    expect(joinNames(['Al'])).toBe('Al');
    expect(joinNames(['Al', 'CJ'])).toBe('Al and CJ');
    expect(joinNames(['Al', 'CJ', 'Priyanka'])).toBe('Al, CJ and Priyanka');
  });
});
