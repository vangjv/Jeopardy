/**
 * BuzzerPanelComponent - Contestant scores, board control, buzz state and
 * manual score adjustments.
 */

import { Component, OnDestroy, computed, effect, inject, signal, untracked } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { BuzzResult, GameState } from '../../../shared/models/game-state.model';
import { Player } from '../../../shared/models/player.model';
import { MoneyPipe } from '../../../shared/pipes/money.pipe';
import { GameStateService } from '../../../shared/services/game-state.service';
import { MAX_MANUAL_ADJUSTMENT, findClue } from '../../../shared/utils/game-transitions';
import { formatMoney } from '../../../shared/utils/money';
import { HostClickGuard } from '../../ui/click-guard.service';

const REJECTION_LABELS: Partial<Record<BuzzResult, string>> = {
  early: 'Too early',
  'early-locked': 'Too early',
  'locked-out': 'Locked out',
  'already-locked': 'Too late',
  closed: 'Buzzers closed',
};
export const REJECTION_VISIBLE_MS = 1800;

/**
 * Amount the quick −/+ buttons use: the open clue's value, else the most
 * recently played clue's value, else the smallest value on the board, else $100.
 */
export function quickAdjustStep(state: GameState): number {
  if (state.activeClue) return state.activeClue.clue.value;
  const round = state.currentRound === 'final' ? 'round2' : state.currentRound;
  const used = state.usedClueIdsByRound[round];
  const lastId = used[used.length - 1];
  const last = lastId && state.gameSet ? findClue(state.gameSet, lastId) : null;
  if (last) return last.clue.value;
  const values = (state.gameSet?.[round]?.categories ?? []).flatMap(category =>
    category.clues.map(clue => clue.value),
  );
  return values.length > 0 ? Math.min(...values) : 100;
}

@Component({
  selector: 'app-buzzer-panel',
  imports: [MatIconModule, MoneyPipe],
  templateUrl: './buzzer-panel.component.html',
  styleUrl: './buzzer-panel.component.scss',
})
export class BuzzerPanelComponent implements OnDestroy {
  private readonly gameState = inject(GameStateService);
  private readonly clickGuard = inject(HostClickGuard);
  private rejectionTimeout: ReturnType<typeof setTimeout> | null = null;

  private readonly state = this.gameState.state;
  protected readonly players = computed(() => this.state().players);
  protected readonly controlPlayerId = computed(() => this.state().controlPlayerId);
  protected readonly buzzerEnabled = computed(() => this.state().buzzerEnabled);
  protected readonly buzzLocked = computed(() => this.state().buzzLocked);
  protected readonly lockedPlayerId = computed(() =>
    this.state().buzzLocked ? this.state().lockedPlayerId : null,
  );
  protected readonly lockedOutIds = computed(() => this.state().lockedOutPlayerIds);
  protected readonly step = computed(() => quickAdjustStep(this.state()));

  /** Transient "Too early" / "Locked out" feedback for one player. */
  private readonly lastRejection = signal<{ playerId: string; label: string; clueId: string } | null>(
    null,
  );
  protected readonly rejection = computed(() => {
    const rejected = this.lastRejection();
    return rejected && this.state().activeClue?.clue.id === rejected.clueId ? rejected : null;
  });

  /** Player whose custom adjustment form is open. */
  protected readonly adjustingId = signal<string | null>(null);
  protected readonly amountText = signal('');
  protected readonly noteText = signal('');
  protected readonly adjustError = signal<string | null>(null);

  constructor() {
    effect(() => {
      const rejected = this.gameState.buzzRejection();
      if (!rejected) return;
      const label = REJECTION_LABELS[rejected.reason];
      // Idle key presses with no clue open are not worth flagging.
      const clueId = untracked(this.state).activeClue?.clue.id;
      if (!label || !clueId) return;

      this.lastRejection.set({ playerId: rejected.playerId, label, clueId });
      if (this.rejectionTimeout !== null) clearTimeout(this.rejectionTimeout);
      this.rejectionTimeout = setTimeout(() => {
        this.rejectionTimeout = null;
        this.lastRejection.set(null);
      }, REJECTION_VISIBLE_MS);
    });
  }

  ngOnDestroy(): void {
    if (this.rejectionTimeout !== null) clearTimeout(this.rejectionTimeout);
  }

  /** "Locked out" is already on the row as a chip: do not show it twice. */
  protected showRejection(playerId: string): boolean {
    const rejected = this.rejection();
    if (rejected?.playerId !== playerId) return false;
    return !(rejected.label === REJECTION_LABELS['locked-out'] && this.lockedOutIds().has(playerId));
  }

  /** The locked-out chip pulses when that player presses their buzzer again. */
  protected rebuzzed(playerId: string): boolean {
    return this.rejection()?.playerId === playerId && !this.showRejection(playerId);
  }

  protected setControl(playerId: string, event?: Event): void {
    if (this.clickGuard.blocks(event)) return;
    this.gameState.setControlPlayer(playerId);
  }

  protected quickAdjust(player: Player, direction: 1 | -1, event?: Event): void {
    if (this.clickGuard.blocks(event)) return;
    const step = this.step();
    this.gameState.adjustScore(
      player.id,
      direction * step,
      direction > 0 ? 'Manual credit' : 'Manual deduction',
    );
  }

  protected toggleAdjust(playerId: string, event?: Event): void {
    if (this.clickGuard.blocks(event)) return;
    this.adjustingId.set(this.adjustingId() === playerId ? null : playerId);
    this.amountText.set('');
    this.noteText.set('');
    this.adjustError.set(null);
  }

  protected onAmountInput(event: Event): void {
    this.amountText.set((event.target as HTMLInputElement).value);
    this.adjustError.set(null);
  }

  protected onNoteInput(event: Event): void {
    this.noteText.set((event.target as HTMLInputElement).value);
  }

  /** Apply the custom amount as a credit (+1) or a deduction (-1). */
  protected applyAdjust(player: Player, direction: 1 | -1): void {
    const text = this.amountText().trim();
    const amount = Number(text);
    if (text === '' || !Number.isInteger(amount) || amount <= 0) {
      this.adjustError.set('Enter a whole dollar amount above 0.');
      return;
    }
    if (amount > MAX_MANUAL_ADJUSTMENT) {
      this.adjustError.set(
        `One adjustment can be at most ${formatMoney(MAX_MANUAL_ADJUSTMENT)}. Enter a smaller amount.`,
      );
      return;
    }
    this.gameState.adjustScore(player.id, direction * amount, this.noteText().trim() || undefined);
    this.adjustingId.set(null);
  }
}
