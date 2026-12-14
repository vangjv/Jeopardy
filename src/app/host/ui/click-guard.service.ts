import { Injectable } from '@angular/core';

/** How long pointer clicks on guarded controls are ignored after a ruling or clue close. */
export const CLICK_GUARD_MS = 600;

/**
 * Stops the second click of an accidental double-click from landing on another
 * control. Ruling or closing a clue reflows the host console, so a second click
 * ~150 ms later can hit a score or control button that moved under the pointer.
 * The response desk arms the guard; score, control and "Back to board" buttons
 * ask it before acting. Keyboard activation is never blocked.
 */
@Injectable({ providedIn: 'root' })
export class HostClickGuard {
  private armedUntil = 0;

  /** Ignore pointer clicks on guarded controls for the next `CLICK_GUARD_MS`. */
  arm(now: number = Date.now()): void {
    this.armedUntil = now + CLICK_GUARD_MS;
  }

  /** Whether this click must be ignored (a pointer click inside the guard window). */
  blocks(event: Event | undefined, now: number = Date.now()): boolean {
    if (now >= this.armedUntil) return false;
    // `detail` is 0 for clicks synthesised from the keyboard (Enter/Space).
    return !(event instanceof MouseEvent) || event.detail > 0;
  }
}
