/**
 * ResponseTimerService - Countdown for the contestant who buzzed in.
 *
 * Reads `GameState.responseTimer`, so it works in the host and board windows
 * alike. It never rules: on the primary host, `start()` arms a timeout that
 * only FLAGS the timer as expired; the host decides what happens next.
 */

import { Injectable, OnDestroy, Signal, inject, signal } from '@angular/core';
import { Subscription } from 'rxjs';
import { ResponseTimerState } from '../models/game-state.model';
import { GameStateService } from './game-state.service';

export const RESPONSE_TIMER_TICK_MS = 250;

@Injectable({
  providedIn: 'root'
})
export class ResponseTimerService implements OnDestroy {
  private readonly gameState = inject(GameStateService);
  private readonly remainingSignal = signal<number | null>(null);
  private readonly expiredSignal = signal(false);
  private readonly subscription: Subscription;

  private timer: ResponseTimerState | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private expiryTimeout: ReturnType<typeof setTimeout> | null = null;
  private armed = false;

  /** Milliseconds left for the active response, or null when no timer runs. */
  readonly remainingMs: Signal<number | null> = this.remainingSignal.asReadonly();
  /** True once the countdown reached zero or the host flagged it expired. */
  readonly expired: Signal<boolean> = this.expiredSignal.asReadonly();

  constructor() {
    this.subscription = this.gameState.getState().subscribe(state => {
      this.onTimerChanged(state.responseTimer);
    });
  }

  /** Primary host only: flag the timer in game state when time runs out. */
  start(): void {
    this.armed = true;
    this.armExpiry();
  }

  /** Stop flagging expiry (the countdown signals keep working). */
  stop(): void {
    this.armed = false;
    this.clearExpiry();
  }

  ngOnDestroy(): void {
    this.subscription.unsubscribe();
    this.clearTick();
    this.clearExpiry();
  }

  private onTimerChanged(next: ResponseTimerState | null): void {
    const previous = this.timer;
    this.timer = next;

    if (!next) {
      this.clearTick();
      this.clearExpiry();
      this.remainingSignal.set(null);
      this.expiredSignal.set(false);
      return;
    }

    const restarted =
      !previous ||
      previous.playerId !== next.playerId ||
      previous.clueId !== next.clueId ||
      previous.startedAt !== next.startedAt ||
      previous.durationMs !== next.durationMs;

    this.refresh();
    if (restarted) {
      this.clearTick();
      this.tick = setInterval(() => this.refresh(), RESPONSE_TIMER_TICK_MS);
      this.armExpiry();
    }
  }

  private remaining(timer: ResponseTimerState): number {
    return Math.max(0, timer.startedAt + timer.durationMs - Date.now());
  }

  private refresh(): void {
    const timer = this.timer;
    if (!timer) return;

    const remaining = timer.expired ? 0 : this.remaining(timer);
    this.remainingSignal.set(remaining);
    this.expiredSignal.set(timer.expired || remaining <= 0);
    if (remaining <= 0) {
      this.clearTick();
    }
  }

  private armExpiry(): void {
    this.clearExpiry();
    const timer = this.timer;
    if (!this.armed || !timer || timer.expired) return;

    this.expiryTimeout = setTimeout(() => {
      this.expiryTimeout = null;
      this.gameState.markResponseTimerExpired(timer.clueId, timer.playerId);
    }, this.remaining(timer));
  }

  private clearTick(): void {
    if (this.tick !== null) {
      clearInterval(this.tick);
      this.tick = null;
    }
  }

  private clearExpiry(): void {
    if (this.expiryTimeout !== null) {
      clearTimeout(this.expiryTimeout);
      this.expiryTimeout = null;
    }
  }
}
