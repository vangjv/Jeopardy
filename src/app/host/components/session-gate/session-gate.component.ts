/**
 * SessionGateComponent - Blocks the host until a saved game is resumed or
 * discarded, and shows the read-only (observer) and storage-failure banners.
 */

import { A11yModule } from '@angular/cdk/a11y';
import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { GamePhase } from '../../../shared/models/game-state.model';
import { MoneyPipe } from '../../../shared/pipes/money.pipe';
import { HostSessionService } from '../../../shared/services/host-session.service';

const PHASE_LABELS: Record<GamePhase, string> = {
  setup: 'Setup',
  round1: 'Round 1',
  round2: 'Double Jeopardy',
  'final-category': 'Final Jeopardy',
  'final-wager': 'Final Jeopardy · wagers',
  'final-clue': 'Final Jeopardy · clue',
  'final-response': 'Final Jeopardy · responses',
  'final-reveal': 'Final Jeopardy · reveal',
  complete: 'Game complete',
};

@Component({
  selector: 'app-session-gate',
  imports: [A11yModule, DatePipe, MoneyPipe],
  templateUrl: './session-gate.component.html',
  styleUrl: './session-gate.component.scss',
})
export class SessionGateComponent {
  private readonly session = inject(HostSessionService);

  protected readonly offer = this.session.resumeOffer;
  protected readonly isObserver = computed(() => this.session.role() === 'observer');
  /** The window that was running the game has closed or stopped responding. */
  protected readonly primaryLost = this.session.primaryLost;
  protected readonly persistenceFailed = this.session.persistenceFailed;
  protected readonly takingOver = signal(false);
  protected readonly phaseLabel = computed(() => {
    const offer = this.offer();
    return offer ? PHASE_LABELS[offer.phase] : '';
  });

  protected resume(): void {
    this.session.resume();
  }

  protected startFresh(): void {
    this.session.startFresh();
  }

  protected async takeOver(): Promise<void> {
    if (this.takingOver()) return;
    this.takingOver.set(true);
    try {
      await this.session.takeOver();
    } finally {
      this.takingOver.set(false);
    }
  }
}
