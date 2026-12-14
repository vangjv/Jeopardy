/**
 * DailyDoubleWagerComponent - Inline Daily Double controls for the response
 * desk: who answers, and the wager (settable and editable until the ruling).
 */

import { Component, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { MoneyPipe } from '../../../shared/pipes/money.pipe';
import { GameStateService } from '../../../shared/services/game-state.service';
import { formatMoney } from '../../../shared/utils/money';
import {
  getMaxDailyDoubleWager,
  getMinDailyDoubleWager,
} from '../../../shared/utils/wager-calculator';

/** Why `text` is not an acceptable wager, or null when it is. */
export function wagerError(
  text: string,
  min: number,
  max: number,
  responderName: string,
): string | null {
  const trimmed = text.trim();
  if (trimmed === '') return 'Enter a wager.';
  const amount = Number(trimmed);
  if (!Number.isFinite(amount)) return 'Enter a whole dollar amount.';
  if (!Number.isInteger(amount)) return 'Whole dollars only, no cents.';
  if (amount < min) return `The minimum wager is ${formatMoney(min)}.`;
  if (amount > max) return `The maximum wager for ${responderName} is ${formatMoney(max)}.`;
  return null;
}

@Component({
  selector: 'app-daily-double-wager',
  imports: [MoneyPipe],
  templateUrl: './daily-double-wager.component.html',
  styleUrl: './daily-double-wager.component.scss',
})
export class DailyDoubleWagerComponent {
  private readonly gameState = inject(GameStateService);
  private readonly wagerInput = viewChild<ElementRef<HTMLInputElement>>('wagerInput');

  private readonly state = this.gameState.state;
  protected readonly active = computed(() => {
    const active = this.state().activeClue;
    return active?.isDailyDouble ? active : null;
  });
  protected readonly players = computed(() => this.state().players);
  protected readonly responder = computed(() => {
    const responderId = this.active()?.responderId ?? null;
    return this.players().find(player => player.id === responderId) ?? null;
  });
  protected readonly wager = computed(() => this.state().dailyDoubleWager);
  protected readonly minWager = getMinDailyDoubleWager();
  protected readonly maxWager = computed(() => {
    const responder = this.responder();
    return responder ? getMaxDailyDoubleWager(responder, this.state()) : this.minWager;
  });

  protected readonly wagerText = signal('');
  /** The browser could not parse what was typed into the number field. */
  private readonly badInput = signal(false);
  private readonly touched = signal(false);
  protected readonly editing = signal(false);
  protected readonly showField = computed(() => this.wager() === null || this.editing());

  protected readonly error = computed(() => {
    if (this.badInput()) return 'Enter a whole dollar amount.';
    if (!this.touched() && this.wagerText().trim() === '') return null;
    return wagerError(
      this.wagerText(),
      this.minWager,
      this.maxWager(),
      this.responder()?.name ?? 'this player',
    );
  });
  /** The wager already set no longer fits the (changed) responder's range. */
  protected readonly setWagerOutOfRange = computed(() => {
    const wager = this.wager();
    return wager !== null && this.responder() !== null && wager > this.maxWager();
  });

  constructor() {
    // A new Daily Double opening starts with an empty field.
    effect(() => {
      const active = this.active();
      void active?.clue.id;
      void active?.openedAt;
      untracked(() => this.resetField(''));
      this.editing.set(false);
    });
  }

  /** Put the cursor in the wager field (used when a Daily Double opens). */
  focusInput(): boolean {
    const input = this.wagerInput()?.nativeElement;
    input?.focus();
    return input !== undefined;
  }

  private resetField(text: string): void {
    this.wagerText.set(text);
    this.badInput.set(false);
    this.touched.set(false);
  }

  protected onInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.wagerText.set(input.value);
    this.badInput.set(input.validity.badInput);
    this.touched.set(true);
  }

  protected fill(amount: number): void {
    this.resetField(String(amount));
    this.touched.set(true);
    this.wagerInput()?.nativeElement.focus();
  }

  protected submit(): void {
    this.touched.set(true);
    if (this.error() !== null || !this.responder()) return;

    this.gameState.setDailyDoubleWager(Number(this.wagerText().trim()));
    this.editing.set(false);
  }

  protected edit(): void {
    this.resetField(String(this.wager() ?? ''));
    this.editing.set(true);
    setTimeout(() => {
      const input = this.wagerInput()?.nativeElement;
      input?.focus();
      input?.select();
    });
  }

  protected cancelEdit(): void {
    this.editing.set(false);
  }

  protected setResponder(playerId: string): void {
    this.gameState.setDailyDoubleResponder(playerId);
  }
}
