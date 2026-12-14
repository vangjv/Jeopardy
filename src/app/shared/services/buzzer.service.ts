/**
 * BuzzerService - Turns keyboard presses into buzz key events.
 *
 * `keyPress$` is ungated: it reports every accepted press of a mapped buzzer
 * key. Whether that press wins the buzz is decided by
 * `GameStateService.registerBuzz` on the authoritative host.
 */

import { Injectable, OnDestroy } from '@angular/core';
import { Subject, Observable } from 'rxjs';
import { buildBuzzKeyMap, normalizeBuzzKey, resolveBuzzKey } from '../utils/buzz-key';

export interface BuzzEvent {
  playerId: string;
  buzzKey: string;
  timestamp: number; // DOMHighResTimeStamp from performance.now()
}

export interface BuzzKeyPress {
  key: string;      // Normalised key (upper case, 'SPACE' for the space bar)
  playerId: string; // Owner of that key in this window's key map
  at: number;       // Epoch ms (Date.now) when the press was seen
}

@Injectable({
  providedIn: 'root'
})
export class BuzzerService implements OnDestroy {
  private readonly keyPressSubject = new Subject<BuzzKeyPress>();
  private buzzSubject = new Subject<BuzzEvent>();
  private activeKeys = new Map<string, string>(); // normalised key -> playerId
  private buzzerEnabled = false;
  private buzzLocked = false;
  private lockedOutPlayerIds = new Set<string>();
  private keydownListener: ((event: KeyboardEvent) => void) | null = null;

  /**
   * Every accepted press of a mapped buzzer key, regardless of buzzer state.
   * Ignores auto-repeat, ctrl/alt/meta chords and presses inside input,
   * textarea, select or contenteditable elements.
   */
  readonly keyPress$: Observable<BuzzKeyPress> = this.keyPressSubject.asObservable();

  constructor() {
    this.initializeKeyboardListener();
  }

  /**
   * @deprecated Use `keyPress$` and `GameStateService.registerBuzz`. This
   * stream is still gated by the deprecated enable/lock/lockout methods below.
   */
  getBuzzEvents(): Observable<BuzzEvent> {
    return this.buzzSubject.asObservable();
  }

  /**
   * Configure buzzer keys for players
   * @param keyMap Map of buzz key to player ID
   */
  configureBuzzerKeys(keyMap: Map<string, string>): void {
    const normalised = new Map<string, string>();
    keyMap.forEach((playerId, key) => {
      if (key) {
        normalised.set(normalizeBuzzKey(key), playerId);
      }
    });
    this.activeKeys = normalised;
  }

  /** Configure buzzer keys straight from the player list (host or mirrored board). */
  configurePlayers(players: ReadonlyArray<{ id: string; buzzerKey: string }>): void {
    this.activeKeys = buildBuzzKeyMap(players);
  }

  /** Resolve a normalised or raw key to its player in this window's key map. */
  playerForKey(key: string): string | null {
    return this.activeKeys.get(normalizeBuzzKey(key)) ?? null;
  }

  /**
   * @deprecated Eligibility is decided by `GameStateService.registerBuzz`.
   */
  enableBuzzer(): void {
    this.buzzerEnabled = true;
    this.buzzLocked = false;
  }

  /**
   * @deprecated Eligibility is decided by `GameStateService.registerBuzz`.
   */
  disableBuzzer(): void {
    this.buzzerEnabled = false;
  }

  /**
   * @deprecated Eligibility is decided by `GameStateService.registerBuzz`.
   */
  lockBuzzer(): void {
    this.buzzLocked = true;
  }

  /**
   * @deprecated Eligibility is decided by `GameStateService.registerBuzz`.
   */
  resetBuzzer(): void {
    this.buzzLocked = false;
  }

  /**
   * @deprecated Eligibility is decided by `GameStateService.registerBuzz`.
   */
  setLockedOutPlayers(playerIds: Set<string>): void {
    this.lockedOutPlayerIds = new Set(playerIds);
  }

  /**
   * @deprecated Eligibility is decided by `GameStateService.registerBuzz`.
   */
  clearLockouts(): void {
    this.lockedOutPlayerIds.clear();
  }

  /**
   * Initialize keyboard event listener
   */
  private initializeKeyboardListener(): void {
    this.keydownListener = (event: KeyboardEvent) => {
      const playerId = resolveBuzzKey(event, this.activeKeys);
      if (!playerId) {
        return;
      }

      // Only an accepted, mapped key is swallowed.
      event.preventDefault();

      const key = normalizeBuzzKey(event.key);
      this.keyPressSubject.next({ key, playerId, at: Date.now() });

      // Legacy gated stream.
      if (
        this.buzzerEnabled &&
        !this.buzzLocked &&
        !this.lockedOutPlayerIds.has(playerId)
      ) {
        this.buzzLocked = true;
        this.buzzSubject.next({ playerId, buzzKey: key, timestamp: performance.now() });
      }
    };

    document.addEventListener('keydown', this.keydownListener);
  }

  /**
   * Cleanup on service destruction
   */
  ngOnDestroy(): void {
    if (this.keydownListener) {
      document.removeEventListener('keydown', this.keydownListener);
    }
    this.keyPressSubject.complete();
    this.buzzSubject.complete();
  }
}
