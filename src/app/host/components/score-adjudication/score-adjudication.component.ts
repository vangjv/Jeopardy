/**
 * ScoreAdjudicationComponent - The response desk.
 * Shows the open clue and its answer, who is responding, the response
 * countdown, and every ruling/flow control for the clue. All rulings are
 * single undoable GameStateService commands.
 */

import {
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar } from '@angular/material/snack-bar';
import { UndoFrame } from '../../../shared/models/game-state.model';
import { MoneyPipe } from '../../../shared/pipes/money.pipe';
import { AudioService } from '../../../shared/services/audio.service';
import { GameStateService } from '../../../shared/services/game-state.service';
import { ResponseTimerService } from '../../../shared/services/response-timer.service';
import { HostSessionService } from '../../../shared/services/host-session.service';
import { activeResponderId, hasPlayableMedia } from '../../../shared/utils/game-transitions';
import { effectiveRulings } from '../../../shared/utils/ledger';
import { formatMoney } from '../../../shared/utils/money';
import { HostClickGuard } from '../../ui/click-guard.service';
import { DailyDoubleWagerComponent } from '../daily-double-wager/daily-double-wager.component';

@Component({
  selector: 'app-score-adjudication',
  imports: [MatIconModule, MoneyPipe, DailyDoubleWagerComponent],
  templateUrl: './score-adjudication.component.html',
  styleUrl: './score-adjudication.component.scss',
})
export class ScoreAdjudicationComponent {
  private readonly gameState = inject(GameStateService);
  private readonly audio = inject(AudioService);
  private readonly timer = inject(ResponseTimerService);
  private readonly snackBar = inject(MatSnackBar);
  private readonly session = inject(HostSessionService);
  private readonly clickGuard = inject(HostClickGuard);
  private readonly backButton = viewChild<ElementRef<HTMLButtonElement>>('backButton');
  private readonly desk = viewChild<ElementRef<HTMLElement>>('desk');
  private readonly wagerControls = viewChild(DailyDoubleWagerComponent);

  /** Whether the host window has keyboard focus (buzzer keys need it). */
  readonly windowFocused = input(true);

  private readonly state = this.gameState.state;
  protected readonly active = computed(() => this.state().activeClue);
  protected readonly isDailyDouble = computed(() => this.active()?.isDailyDouble === true);
  protected readonly wager = computed(() => this.state().dailyDoubleWager);
  protected readonly buzzerEnabled = computed(() => this.state().buzzerEnabled);
  protected readonly buzzLocked = computed(() => this.state().buzzLocked);
  protected readonly subtracts = computed(() => this.state().rules.wrongAnswerSubtractsValue);
  protected readonly lockedOutPlayers = computed(() => {
    const state = this.state();
    return state.players.filter(player => state.lockedOutPlayerIds.has(player.id));
  });
  /** The contestant a ruling would apply to right now, or null when none is due. */
  protected readonly responder = computed(() => {
    const state = this.state();
    const responderId = activeResponderId(state);
    return state.players.find(player => player.id === responderId) ?? null;
  });
  /** Amount a ruling would add or subtract. */
  protected readonly basis = computed(() => {
    const active = this.active();
    if (!active) return 0;
    return active.isDailyDouble ? (this.wager() ?? 0) : active.clue.value;
  });
  /** Standard clue with buzzing closed and nobody holding the buzz: the reading phase. */
  protected readonly canOpenBuzzers = computed(() => {
    const active = this.active();
    return active !== null && !active.isDailyDouble && !this.buzzerEnabled() && !this.buzzLocked();
  });
  protected readonly secondsLeft = computed(() => {
    const remaining = this.timer.remainingMs();
    return remaining === null ? null : Math.ceil(remaining / 1000);
  });
  protected readonly timeUp = computed(
    () => this.state().responseTimer !== null && this.timer.expired() && this.responder() !== null,
  );
  /**
   * The clue is ruled or passed but stays on the board with its correct
   * response (the "show correct response on board" rule) until Back to board.
   */
  protected readonly settled = computed(() => this.active()?.settled === true);
  /** A connected board window has focus, so buzzer keys pressed there are relayed. */
  protected readonly boardFocused = this.session.boardFocused;
  /** Transport state of an audio/video clue; null for text and image clues. */
  protected readonly media = computed(() => {
    const active = this.active();
    if (!hasPlayableMedia(active)) return null;
    const status = active.mediaPlayback?.status ?? 'idle';
    const labels = {
      idle: 'Not started',
      playing: 'Playing on board',
      paused: 'Paused',
      ended: 'Finished',
    } as const;
    // "Playing" would be untrue while the board is refusing or failing to play.
    const issue = status === 'playing' ? this.mediaIssue() : null;
    return {
      video: active.clue.media?.type === 'video',
      status,
      statusLabel: issue ? 'Not playing on board' : labels[status],
    };
  });
  /** The board could not carry out the last media command for this clue. */
  protected readonly mediaIssue = computed(() => {
    const issue = this.session.boardMediaIssue();
    return issue && issue.clueId === this.active()?.clue.id ? issue : null;
  });
  protected readonly boardConnected = this.session.boardConnected;
  protected readonly statusLabel = computed(() => {
    if (this.settled()) return 'Answer on board';
    if (this.isDailyDouble()) return 'Daily Double';
    if (this.buzzLocked()) return 'Buzz locked';
    return this.buzzerEnabled() ? 'Buzzers open' : 'Buzzers closed';
  });

  /** The "Clue cancelled · Undo" toast, while its Undo would still revert the cancel. */
  private cancelToast: { frame: UndoFrame; dismiss: () => void } | null = null;

  /**
   * Height the desk keeps after a clue closes (or settles) under the pointer, so
   * the controls below do not slide up to where the host was just clicking.
   * Released when the pointer leaves the desk or the next clue opens.
   */
  protected readonly heldHeight = signal<number | null>(null);
  private pendingHold: number | null = null;

  constructor() {
    effect(() => {
      const active = this.active();
      const pending = this.pendingHold;
      this.pendingHold = null;
      if (active && !active.settled) {
        this.heldHeight.set(null);
      } else if (pending !== null) {
        this.heldHeight.set(pending);
      }
    });

    // Any later command makes the toast's Undo stale: take the toast down.
    effect(() => {
      this.state();
      const toast = this.cancelToast;
      if (toast && !untracked(() => this.isLatestCommand(toast.frame))) {
        toast.dismiss();
      }
    });

    // A settled clue puts keyboard focus on Back to board (Enter/Space continues).
    effect(() => {
      if (this.settled()) {
        untracked(() => setTimeout(() => this.backButton()?.nativeElement.focus({ preventScroll: true })));
      }
    });
  }

  /**
   * Move keyboard focus to the desk (never onto a ruling button). A Daily
   * Double that still needs its wager focuses the wager field instead.
   */
  focusDesk(): void {
    if (this.isDailyDouble() && this.wager() === null && this.wagerControls()?.focusInput()) {
      return;
    }
    this.desk()?.nativeElement.focus({ preventScroll: true });
  }

  /**
   * Before a command that may close the clue: arm the double-click guard and,
   * when the pointer is over the desk, remember its height so it can be held.
   */
  private guardAndHold(): void {
    this.clickGuard.arm();
    const desk = this.desk()?.nativeElement;
    this.pendingHold = desk?.matches(':hover') ? desk.offsetHeight : null;
  }

  protected releaseHeight(): void {
    this.heldHeight.set(null);
  }

  /** Correct: score, control and closing the clue are one undoable command. */
  correct(): void {
    if (!this.responder()) return;
    this.guardAndHold();
    this.audio.play('correct');
    this.gameState.ruleCorrect();
  }

  /** Incorrect: the service applies the penalty, lockout and reopen/close rules. */
  incorrect(): void {
    if (!this.responder()) return;
    this.guardAndHold();
    this.audio.play('incorrect');
    this.gameState.ruleIncorrect();
  }

  /** Close the clue as played without a ruling. */
  noResponse(): void {
    if (!this.active()) return;
    this.guardAndHold();
    this.gameState.closeClueNoResponse();
  }

  /**
   * Take a settled clue off the board. A pointer click that lands here within
   * moments of the ruling is the tail of a double-click and is ignored.
   */
  protected backToBoard(event?: Event): void {
    if (!this.settled() || this.clickGuard.blocks(event)) return;
    this.guardAndHold();
    this.gameState.dismissClue();
  }

  protected playMedia(): void {
    this.gameState.playClueMedia();
  }

  protected pauseMedia(): void {
    this.gameState.pauseClueMedia();
  }

  protected restartMedia(): void {
    this.gameState.restartClueMedia();
  }

  /** Let go of the held buzz without scoring. */
  releaseBuzz(): void {
    this.gameState.releaseBuzz();
  }

  openBuzzers(): void {
    this.gameState.openBuzzers();
  }

  /** Clear lockouts and reopen buzzing for the active clue. */
  protected resetClue(): void {
    this.gameState.resetClue();
  }

  /** Hide the expired countdown and keep waiting for the response. */
  protected keepListening(): void {
    this.gameState.dismissResponseTimer();
  }

  protected showAnswerOnBoard(): void {
    this.gameState.revealCorrectResponse();
  }

  /**
   * Put the open clue back on the board unplayed (rulings made during this
   * opening are voided). Offers Undo in a toast.
   */
  cancelClue(): void {
    const active = this.active();
    // A settled clue is already scored and played: Undo, not Cancel, reverses it.
    if (!active || active.settled) return;
    const state = this.gameState.getCurrentState();
    const voided = effectiveRulings(state.ledger, active.clue.id)
      .filter(ruling => ruling.at >= active.openedAt)
      .map(ruling => {
        const name =
          state.players.find(player => player.id === ruling.playerId)?.name ?? 'Removed player';
        return `${name}'s ${formatMoney(ruling.delta, { sign: 'always' })}`;
      });
    this.guardAndHold();
    this.gameState.cancelActiveClue();

    const frames = this.gameState.getUndoFrames();
    const cancelFrame = frames[frames.length - 1];
    if (!cancelFrame) return;

    const voidedNote =
      voided.length > 0
        ? ` Rulings from this clue were voided: ${voided.join(', ')} ${voided.length === 1 ? 'is' : 'are'} removed.`
        : '';
    const toast = this.snackBar.open(
      `Clue cancelled. It is back on the board, unplayed.${voidedNote}`,
      'Undo',
      { duration: voided.length > 0 ? 12000 : 8000 },
    );
    this.cancelToast = { frame: cancelFrame, dismiss: () => toast.dismiss() };
    toast.onAction().subscribe(() => {
      if (this.isLatestCommand(cancelFrame)) {
        this.gameState.undo();
      }
    });
    toast.afterDismissed().subscribe(() => {
      if (this.cancelToast?.frame === cancelFrame) {
        this.cancelToast = null;
      }
    });
  }

  private isLatestCommand(frame: UndoFrame): boolean {
    const frames = this.gameState.getUndoFrames();
    return frames[frames.length - 1] === frame;
  }
}
