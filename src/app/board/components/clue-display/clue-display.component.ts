/**
 * ClueDisplayComponent - the clue card that fills the board's main row.
 * Shows the category, value, auto-fitted clue text and optional media; for a
 * Daily Double it shows who is wagering and hides every dollar figure the
 * rules do not allow.
 */

import {
  Component,
  ElementRef,
  HostListener,
  computed,
  effect,
  inject,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { GameStateService } from '../../../shared/services/game-state.service';
import { MoneyPipe } from '../../../shared/pipes/money.pipe';
import { ClueMedia } from '../../../shared/models/game-content.model';
import { BoardMediaStatus } from '../../../shared/models/sync-event.model';
import { displayScore } from '../../../shared/utils/ledger';
import { mediaSyncTarget, needsSeek, samePlayback } from '../../../shared/utils/media-sync';
import { FitTextDirective } from '../../directives/fit-text.directive';

interface ClueView {
  id: string;
  categoryTitle: string;
  clueText: string;
  /** Clue value, or the Daily Double wager; null when it must stay hidden. */
  value: number | null;
  dailyDouble: boolean;
  waitingForWager: boolean;
  responder: { name: string; score: number } | null;
  correctResponse: string | null;
  media?: ClueMedia;
}

/** What this board did with a clue media command, for the host. */
export interface ClueMediaReport {
  clueId: string;
  status: BoardMediaStatus;
  startedAt: number | null;
}

@Component({
  selector: 'app-clue-display',
  imports: [MoneyPipe, FitTextDirective],
  templateUrl: './clue-display.component.html',
  styleUrl: './clue-display.component.scss',
})
export class ClueDisplayComponent {
  private readonly state = inject(GameStateService).state;
  private readonly failedMediaClueId = signal<string | null>(null);
  private readonly mediaElement = viewChild<ElementRef<HTMLMediaElement>>('mediaEl');
  /** The browser refused to play without a click in this window (autoplay policy). */
  private readonly soundBlocked = signal(false);

  /** Reports for the host: playback started, was blocked, failed or ended. */
  readonly mediaStatus = output<ClueMediaReport>();

  /** Host-driven transport for the clue's audio/video (compared by value). */
  private readonly playback = computed(() => this.state().activeClue?.mediaPlayback ?? null, {
    equal: samePlayback,
  });

  protected readonly clue = computed<ClueView | null>(() => {
    const state = this.state();
    const active = state.activeClue;
    if (!active) return null;

    const wager = state.dailyDoubleWager;
    const responderPlayer = active.isDailyDouble
      ? state.players.find(player => player.id === active.responderId)
      : undefined;

    let value: number | null = active.clue.value;
    if (active.isDailyDouble) {
      // The printed value is meaningless on a Daily Double; only an allowed wager is shown.
      value = wager !== null && state.rules.showWagersOnBoard ? wager : null;
    }

    return {
      id: active.clue.id,
      categoryTitle: active.categoryTitle,
      clueText: active.clue.clueText,
      value,
      dailyDouble: active.isDailyDouble,
      waitingForWager: active.isDailyDouble && wager === null,
      responder: responderPlayer
        ? { name: responderPlayer.name, score: displayScore(state, responderPlayer.id) }
        : null,
      correctResponse: active.revealed ? active.clue.correctResponse : null,
      media: active.clue.media,
    };
  });

  protected readonly mediaFailed = computed(
    () => this.failedMediaClueId() !== null && this.failedMediaClueId() === this.clue()?.id,
  );

  /** The clip is meant to be sounding right now (drives the audio indicator). */
  protected readonly mediaPlaying = computed(
    () => this.playback()?.status === 'playing' && !this.soundBlocked(),
  );
  /** Show "Click once to enable sound": only after a play attempt was refused. */
  protected readonly showSoundUnlock = computed(
    () => this.soundBlocked() && this.playback()?.status === 'playing' && !this.mediaFailed(),
  );

  constructor() {
    // The element follows the host's transport: play, pause and seek from state.
    effect(() => {
      this.playback();
      if (this.mediaElement()) {
        untracked(() => this.syncMedia());
      }
    });
    // A refused play belongs to one clue.
    effect(() => {
      this.clue()?.id;
      untracked(() => this.soundBlocked.set(false));
    });
  }

  /** Any click or key press in the board window lets a refused clip start. */
  @HostListener('document:pointerdown')
  @HostListener('document:keydown')
  protected onUserGesture(): void {
    if (this.showSoundUnlock()) {
      this.syncMedia();
    }
  }

  protected handleMediaError(): void {
    this.failedMediaClueId.set(this.clue()?.id ?? null);
    this.report('failed');
  }

  /** The element now knows its length: re-check where it should be. */
  protected onMediaReady(): void {
    this.syncMedia();
  }

  protected onMediaEnded(): void {
    this.report('ended');
  }

  private report(status: BoardMediaStatus): void {
    const clueId = this.clue()?.id;
    const type = this.clue()?.media?.type;
    if (clueId && (type === 'audio' || type === 'video')) {
      this.mediaStatus.emit({ clueId, status, startedAt: this.playback()?.startedAt ?? null });
    }
  }

  private syncMedia(): void {
    const element = this.mediaElement()?.nativeElement;
    if (!element) return;

    const duration = Number.isFinite(element.duration) ? element.duration : null;
    const target = mediaSyncTarget(this.playback(), Date.now(), duration);
    if (needsSeek(element.currentTime, target.timeSec)) {
      try {
        element.currentTime = target.timeSec as number;
      } catch {
        // Not seekable yet: `loadedmetadata` runs this again.
      }
    }
    if (!target.play) {
      if (!element.paused) element.pause();
      return;
    }
    if (!element.paused) return;

    const startedAt = this.playback()?.startedAt ?? null;
    let attempt: Promise<void> | undefined;
    try {
      attempt = element.play();
    } catch {
      return;
    }
    attempt?.then(
      () => {
        this.soundBlocked.set(false);
        if (this.playback()?.startedAt === startedAt) {
          this.report('playing');
        }
      },
      (error: unknown) => {
        const name =
          error !== null && typeof error === 'object' && 'name' in error ? String(error.name) : '';
        // Interrupted by a pause or a new command; a load failure arrives as an `error` event.
        if (name !== 'NotAllowedError') return;
        this.soundBlocked.set(true);
        this.report('blocked');
      },
    );
  }
}
