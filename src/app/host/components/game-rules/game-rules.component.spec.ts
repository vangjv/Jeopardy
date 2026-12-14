import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { GameStateService } from '../../../shared/services/game-state.service';
import { createTestGameSet, createTestPlayers } from '../../../shared/testing/sync-test-harness';
import { GameRulesComponent, parseTimeout } from './game-rules.component';

describe('GameRulesComponent', () => {
  let game: GameStateService;
  let fixture: ComponentFixture<GameRulesComponent>;
  let element: HTMLElement;

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function toggle(labelId: string): HTMLButtonElement {
    const found = element.querySelector<HTMLButtonElement>(
      `button[role="switch"][aria-labelledby="${labelId}"]`,
    );
    expect(found, `switch ${labelId}`).not.toBeNull();
    return found!;
  }

  function button(name: string): HTMLButtonElement {
    return Array.from(element.querySelectorAll('button')).find(candidate =>
      candidate.textContent?.includes(name),
    )!;
  }

  async function create(): Promise<void> {
    fixture = TestBed.createComponent(GameRulesComponent);
    element = fixture.nativeElement;
    await settle();
  }

  beforeEach(async () => {
    localStorage.removeItem('jeopardy-game-rules');
    await TestBed.configureTestingModule({
      imports: [GameRulesComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
    game = TestBed.inject(GameStateService);
    game.initializeGame(createTestPlayers(), createTestGameSet());
    game.startRound('round1');
  });

  afterEach(() => localStorage.removeItem('jeopardy-game-rules'));

  it('offers the manual-buzzer rule and none of the inert rules', async () => {
    await create();
    const text = element.textContent ?? '';

    expect(text).toContain('Host opens buzzers manually');
    expect(text).not.toContain('Allow Negative Scores');
    expect(text).not.toContain('Buzzer Timeout');
    expect(text).not.toContain('Board Values');
  });

  it('labels every toggle', async () => {
    await create();
    const switches = Array.from(element.querySelectorAll('button[role="switch"]'));

    expect(switches.length).toBe(6);
    for (const item of switches) {
      const labelId = item.getAttribute('aria-labelledby')!;
      expect(element.querySelector(`#${labelId}`)?.textContent?.trim()).toBeTruthy();
    }
  });

  it('keeps unsaved edits when unrelated state changes arrive, then applies them', async () => {
    await create();
    toggle('rule-host-opens').click();
    await settle();
    expect(game.state().rules.hostOpensBuzzers).toBe(false);

    // A clue is selected and a contestant buzzes while the host is editing rules.
    game.selectClue('r1-category-0', 'r1-clue-0-0');
    game.registerBuzz('p1', Date.now(), 'host');
    await settle();

    expect(toggle('rule-host-opens').getAttribute('aria-checked')).toBe('true');
    expect(element.textContent).toContain('Unsaved changes');

    button('Apply Rules').click();
    await settle();
    expect(game.state().rules.hostOpensBuzzers).toBe(true);
    expect(element.textContent).not.toContain('Unsaved changes');
    expect(JSON.parse(localStorage.getItem('jeopardy-game-rules')!).hostOpensBuzzers).toBe(true);
  });

  it('follows rule changes made elsewhere when there are no unsaved edits', async () => {
    await create();
    game.updateRules({ lockoutWrongResponder: false });
    await settle();

    expect(toggle('rule-lockout').getAttribute('aria-checked')).toBe('false');
    expect(element.textContent).not.toContain('Unsaved changes');
  });

  it('rejects an invalid timeout in red and blocks Apply', async () => {
    await create();
    const field = element.querySelector<HTMLInputElement>(
      'input[aria-label="Response Timeout (seconds)"]',
    )!;
    field.value = '2.5';
    field.dispatchEvent(new Event('input'));
    await settle();

    expect(element.querySelector('.rule-error')?.textContent).toContain('whole seconds');
    expect(button('Apply Rules').disabled).toBe(true);

    field.value = '0';
    field.dispatchEvent(new Event('input'));
    await settle();
    button('Apply Rules').click();
    await settle();
    expect(game.state().rules.responseTimeoutSeconds).toBeNull();
  });

  it('applies saved rules on start and ignores dead or malformed keys', async () => {
    localStorage.setItem(
      'jeopardy-game-rules',
      JSON.stringify({
        hostOpensBuzzers: true,
        responseTimeoutSeconds: 'soon',
        allowNegativeScores: false,
        round1Values: [1, 2, 3],
      }),
    );
    await create();

    const rules = game.state().rules;
    expect(rules.hostOpensBuzzers).toBe(true);
    expect(rules.responseTimeoutSeconds).toBe(10);
    expect(rules.allowNegativeScores).toBe(true);
    expect(rules.round1Values).toEqual([200, 400, 600, 800, 1000]);
  });

  it('resets to defaults', async () => {
    game.updateRules({ hostOpensBuzzers: true, responseTimeoutSeconds: 5 });
    await create();
    button('Reset to Defaults').click();
    await settle();

    expect(game.state().rules.hostOpensBuzzers).toBe(false);
    expect(game.state().rules.responseTimeoutSeconds).toBe(10);
  });
});

describe('parseTimeout', () => {
  it('treats empty and 0 as no countdown', () => {
    expect(parseTimeout('')).toEqual({ value: null, error: null });
    expect(parseTimeout('0')).toEqual({ value: null, error: null });
    expect(parseTimeout('15')).toEqual({ value: 15, error: null });
  });

  it('rejects decimals, negatives and absurd values', () => {
    expect(parseTimeout('1.5').error).not.toBeNull();
    expect(parseTimeout('-3').error).not.toBeNull();
    expect(parseTimeout('601').error).not.toBeNull();
  });
});
