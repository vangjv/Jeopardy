import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Subject } from 'rxjs';
import { AudioService } from '../../../shared/services/audio.service';
import { GameStateService } from '../../../shared/services/game-state.service';
import { createTestGameSet, createTestPlayers } from '../../../shared/testing/sync-test-harness';
import { ScoreAdjudicationComponent } from './score-adjudication.component';

describe('ScoreAdjudicationComponent', () => {
  let game: GameStateService;
  let fixture: ComponentFixture<ScoreAdjudicationComponent>;
  let played: string[];
  let toastAction: Subject<void>;
  let toastDismissals: number;

  const element = () => fixture.nativeElement as HTMLElement;
  const button = (label: string) =>
    element().querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null;
  const text = () => element().textContent ?? '';

  beforeEach(async () => {
    played = [];
    toastAction = new Subject<void>();
    toastDismissals = 0;
    await TestBed.configureTestingModule({
      imports: [ScoreAdjudicationComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: AudioService, useValue: { play: (id: string) => played.push(id) } },
        {
          provide: MatSnackBar,
          useValue: {
            open: () => ({
              onAction: () => toastAction,
              afterDismissed: () => new Subject<void>(),
              dismiss: () => (toastDismissals += 1),
            }),
          },
        },
      ],
    }).compileComponents();
    game = TestBed.inject(GameStateService);
    game.initializeGame(createTestPlayers(), createTestGameSet());
    fixture = TestBed.createComponent(ScoreAdjudicationComponent);
    fixture.detectChanges();
  });

  it('prompts for a clue when none is open', () => {
    expect(text()).toContain('Choose the next clue');
  });

  it('rules through the service: correct scores, closes and plays the cue', () => {
    game.selectClue('r1-category-0', 'r1-clue-0-1');
    fixture.detectChanges();
    expect(text()).toContain('Listening for a buzz');
    expect(button('Correct')).toBeNull();

    game.registerBuzz('p2', Date.now(), 'host');
    fixture.detectChanges();
    expect(element().querySelector('.responder-banner')?.textContent).toContain('Grace');
    expect(element().querySelector('.countdown')?.textContent).toContain('10s');

    button('Correct')!.click();
    expect(game.state().players[1].score).toBe(400);
    expect(game.state().activeClue).toBeNull();
    expect(game.undoLabel()).toBe('Correct – Grace +$400');
    expect(played).toEqual(['correct']);
  });

  it('offers Open buzzers while the host is still reading', () => {
    game.updateRules({ hostOpensBuzzers: true });
    game.selectClue('r1-category-0', 'r1-clue-0-0');
    fixture.detectChanges();
    expect(text()).not.toContain('Listening for a buzz');

    (element().querySelector('.open-buzzers') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(game.state().buzzerEnabled).toBe(true);
    expect(text()).toContain('Listening for a buzz');
  });

  it('prompts when time is up without scoring, and can keep listening', () => {
    game.selectClue('r1-category-0', 'r1-clue-0-0');
    game.registerBuzz('p1', Date.now(), 'host');
    game.markResponseTimerExpired('r1-clue-0-0', 'p1');
    fixture.detectChanges();

    expect(element().querySelector('.time-up')?.textContent).toContain("Time's up");
    expect(game.state().players[0].score).toBe(0);
    expect(played).toEqual([]);

    const keep = Array.from(element().querySelectorAll('.time-up button')).find(
      candidate => candidate.textContent?.trim() === 'Keep listening',
    ) as HTMLButtonElement;
    keep.click();
    fixture.detectChanges();
    expect(element().querySelector('.time-up')).toBeNull();
    expect(game.state().lockedPlayerId).toBe('p1');
  });

  it('cancels a clue back to the board, with an Undo toast that goes stale', () => {
    game.selectClue('r1-category-0', 'r1-clue-0-0');
    game.registerBuzz('p1', Date.now(), 'host');
    game.ruleIncorrect();
    fixture.detectChanges();

    button('Cancel clue')!.click();
    expect(game.state().activeClue).toBeNull();
    expect(game.state().usedClueIdsByRound.round1).toEqual([]);
    expect(game.state().players[0].score).toBe(0);

    toastAction.next();
    expect(game.state().activeClue?.clue.id).toBe('r1-clue-0-0');
    expect(game.state().players[0].score).toBe(-200);

    fixture.componentInstance.cancelClue();
    fixture.detectChanges();
    game.adjustScore('p1', 100);
    fixture.detectChanges();
    expect(toastDismissals).toBeGreaterThan(0);
    toastAction.next();
    expect(game.state().activeClue).toBeNull();
    expect(game.state().players[0].score).toBe(100);
  });

  it('shows the inactive-buzzers banner only while the window is unfocused', () => {
    game.selectClue('r1-category-0', 'r1-clue-0-0');
    fixture.componentRef.setInput('windowFocused', false);
    fixture.detectChanges();
    expect(text()).toContain('Buzzers inactive');

    fixture.componentRef.setInput('windowFocused', true);
    fixture.detectChanges();
    expect(text()).not.toContain('Buzzers inactive');
  });

  it('hosts the Daily Double wager inline and rules with the wager', () => {
    game.selectClue('r1-category-1', 'r1-clue-1-2');
    fixture.detectChanges();
    expect(element().querySelector('app-daily-double-wager #dd-wager-input')).not.toBeNull();
    expect(button('Correct')).toBeNull();

    game.setDailyDoubleWager(700);
    fixture.detectChanges();
    button('Incorrect')!.click();
    expect(game.state().players[0].score).toBe(-700);
  });

  it('keeps a finished clue on the desk with "Back to board" when answers are shown on the board', () => {
    game.updateRules({ showCorrectResponseOnBoard: true });
    game.selectClue('r1-category-0', 'r1-clue-0-1');
    game.registerBuzz('p2', Date.now(), 'host');
    fixture.detectChanges();

    button('Correct')!.click();
    fixture.detectChanges();
    expect(game.state().players[1].score).toBe(400);
    expect(game.state().activeClue?.settled).toBe(true);
    expect(game.state().activeClue?.revealed).toBe(true);
    expect(text()).toContain('Correct response is on the board');
    expect(button('Correct')).toBeNull();
    expect(button('Cancel clue')).toBeNull();

    const back = element().querySelector('[data-testid="back-to-board"]') as HTMLButtonElement;
    // A pointer click straight after the ruling is the tail of a double-click: ignored.
    back.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    expect(game.state().activeClue).not.toBeNull();
    // A keyboard activation (detail 0) goes through.
    back.click();
    expect(game.state().activeClue).toBeNull();
    expect(game.state().players[1].score).toBe(400);
    expect(game.undoLabel()).toBe('Correct – Grace +$400');
  });

  it('shows Play / Pause / Restart only for audio and video clues and drives the transport', () => {
    const gameSet = createTestGameSet();
    gameSet.round1.categories[0].clues[0].media = { type: 'audio', url: '/sounds/x.mp3' };
    gameSet.round1.categories[0].clues[2].media = { type: 'image', url: '/x.png' };
    game.initializeGame(createTestPlayers(), gameSet);

    game.selectClue('r1-category-0', 'r1-clue-0-2');
    fixture.detectChanges();
    expect(element().querySelector('.media-controls')).toBeNull();
    game.cancelActiveClue();

    game.selectClue('r1-category-0', 'r1-clue-0-0');
    fixture.detectChanges();
    const status = () => element().querySelector('[data-testid="media-status"]')?.textContent?.trim();
    expect(status()).toBe('Not started');
    expect(button('Pause clue media')!.disabled).toBe(true);
    expect(button('Restart clue media')!.disabled).toBe(true);

    button('Play clue media')!.click();
    fixture.detectChanges();
    expect(game.state().activeClue?.mediaPlayback?.status).toBe('playing');
    expect(status()).toBe('Playing on board');
    expect(button('Play clue media')!.disabled).toBe(true);

    button('Pause clue media')!.click();
    fixture.detectChanges();
    expect(game.state().activeClue?.mediaPlayback?.status).toBe('paused');
    expect(status()).toBe('Paused');

    button('Restart clue media')!.click();
    fixture.detectChanges();
    expect(game.state().activeClue?.mediaPlayback).toMatchObject({ status: 'playing', positionMs: 0 });
  });
});
