/**
 * BuzzIndicatorComponent - content of the status rail below the clue card:
 * who buzzed in, the "buzzers open" cue and the response countdown bar.
 * It never renders over the clue text and never shows a verdict.
 */

import { Component, computed, inject } from '@angular/core';
import { GameStateService } from '../../../shared/services/game-state.service';
import { ResponseTimerService } from '../../../shared/services/response-timer.service';
import { FitTextDirective } from '../../directives/fit-text.directive';

interface Countdown {
  key: string;
  durationMs: number;
  delayMs: number;
}

@Component({
  selector: 'app-buzz-indicator',
  imports: [FitTextDirective],
  templateUrl: './buzz-indicator.component.html',
  styleUrl: './buzz-indicator.component.scss',
})
export class BuzzIndicatorComponent {
  private readonly state = inject(GameStateService).state;
  private readonly responseTimer = inject(ResponseTimerService);

  /** The contestant holding the buzz, if any. */
  protected readonly lockedPlayer = computed(() => {
    const state = this.state();
    if (!state.buzzLocked || !state.lockedPlayerId) return null;
    return state.players.find(player => player.id === state.lockedPlayerId) ?? null;
  });

  /** Only meaningful when the host opens buzzers by hand. */
  protected readonly buzzersOpen = computed(() => {
    const state = this.state();
    return (
      state.activeClue !== null &&
      state.rules.hostOpensBuzzers &&
      state.buzzerEnabled &&
      !state.buzzLocked
    );
  });

  protected readonly countdown = computed<Countdown | null>(() => {
    const timer = this.state().responseTimer;
    if (!timer || timer.durationMs <= 0) return null;
    // A negative delay starts the bar where the clock really is (reload, late join).
    const elapsed = Math.min(Math.max(Date.now() - timer.startedAt, 0), timer.durationMs);
    return {
      key: `${timer.clueId}|${timer.playerId}|${timer.startedAt}`,
      durationMs: timer.durationMs,
      delayMs: -elapsed,
    };
  });

  protected readonly expired = this.responseTimer.expired;
}
