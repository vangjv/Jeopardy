/**
 * HostComponent - Shell of the host console: session gate, session bar, the
 * live-play columns (or the Final Jeopardy workspace), global keyboard
 * shortcuts and automatic audio cues.
 */

import {
  Component,
  ElementRef,
  HostListener,
  OnDestroy,
  OnInit,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { MatCardModule } from '@angular/material/card';
import { MatExpansionModule } from '@angular/material/expansion';
import { MatIconModule } from '@angular/material/icon';
import { MatSidenavModule } from '@angular/material/sidenav';
import { MatToolbarModule } from '@angular/material/toolbar';
import { Subscription } from 'rxjs';
import { CanComponentDeactivate, confirmDeactivation } from '../shared/guards/can-deactivate.guard';
import { GameState } from '../shared/models/game-state.model';
import { AudioService } from '../shared/services/audio.service';
import { GameStateService } from '../shared/services/game-state.service';
import { HostSessionService } from '../shared/services/host-session.service';
import { BuzzerPanelComponent } from './components/buzzer-panel/buzzer-panel.component';
import { FinalJeopardyComponent } from './components/final-jeopardy/final-jeopardy.component';
import { GameBoardControlComponent } from './components/game-board-control/game-board-control.component';
import { GameImportComponent } from './components/game-import/game-import.component';
import { GameRulesComponent } from './components/game-rules/game-rules.component';
import { PlayerSetupComponent } from './components/player-setup/player-setup.component';
import { RecentCluesComponent } from './components/recent-clues/recent-clues.component';
import { ScoreAdjudicationComponent } from './components/score-adjudication/score-adjudication.component';
import { BoardStatusComponent } from './components/session-bar/board-status.component';
import { SessionBarComponent } from './components/session-bar/session-bar.component';
import { SessionGateComponent } from './components/session-gate/session-gate.component';
import { SoundboardComponent } from './components/soundboard/soundboard.component';

/** What a key press asks the host console to do. */
export type HostShortcut =
  | 'correct'
  | 'incorrect'
  | 'no-response'
  | 'release'
  | 'open-buzzers'
  | 'cancel'
  | 'undo';

/** The parts of a KeyboardEvent that shortcut matching reads. */
export interface ShortcutKeyEvent {
  code: string;
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  getModifierState?: (key: string) => boolean;
}

const ALT_SHORTCUTS: Record<string, HostShortcut> = {
  KeyC: 'correct',
  KeyX: 'incorrect',
  KeyN: 'no-response',
  KeyR: 'release',
  KeyO: 'open-buzzers',
};

/**
 * Map a key press to a host shortcut. Buzzer keys are single printable
 * characters without Ctrl/Alt/Meta, so shortcuts only use modifier chords or
 * non-printing keys (Space is reserved: it can never be a buzzer key).
 */
export function matchHostShortcut(event: ShortcutKeyEvent): HostShortcut | null {
  if (event.repeat) return null;
  // AltGr reports as Ctrl+Alt on Windows: it types characters, never shortcuts.
  if (event.getModifierState?.('AltGraph') || (event.ctrlKey && event.altKey)) return null;

  if ((event.ctrlKey || event.metaKey) && !event.altKey) {
    return event.code === 'KeyZ' && !event.shiftKey ? 'undo' : null;
  }
  if (event.altKey) {
    return event.shiftKey ? null : (ALT_SHORTCUTS[event.code] ?? null);
  }
  if (event.shiftKey) return null;
  if (event.code === 'Space') return 'open-buzzers';
  if (event.code === 'Escape' || event.key === 'Escape') return 'cancel';
  return null;
}

function isEditable(target: EventTarget | null): boolean {
  const element = target instanceof HTMLElement ? target : null;
  if (!element) return false;
  return (
    element.tagName === 'INPUT' ||
    element.tagName === 'TEXTAREA' ||
    element.tagName === 'SELECT' ||
    element.isContentEditable
  );
}

/** Elements whose own Space handling must win over the Open-buzzers shortcut. */
function activatesOnSpace(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.closest('button, a[href], summary, [role="button"], [role="menuitem"], [role="tab"], [role="switch"], [role="checkbox"]') !== null
  );
}

@Component({
  selector: 'app-host',
  imports: [
    MatToolbarModule,
    MatIconModule,
    MatCardModule,
    MatExpansionModule,
    MatSidenavModule,
    PlayerSetupComponent,
    GameBoardControlComponent,
    BuzzerPanelComponent,
    ScoreAdjudicationComponent,
    RecentCluesComponent,
    GameImportComponent,
    FinalJeopardyComponent,
    GameRulesComponent,
    SoundboardComponent,
    SessionGateComponent,
    SessionBarComponent,
    BoardStatusComponent,
  ],
  templateUrl: './host.component.html',
  styleUrl: './host.component.scss',
})
export class HostComponent implements OnInit, OnDestroy, CanComponentDeactivate {
  private readonly gameState = inject(GameStateService);
  private readonly hostSession = inject(HostSessionService);
  private readonly audio = inject(AudioService);
  private readonly desk = viewChild(ScoreAdjudicationComponent);
  private readonly boardControl = viewChild(GameBoardControlComponent);
  private readonly leftColumn = viewChild<ElementRef<HTMLElement>>('leftColumn');
  /** The control column has content below its visible part (shows "More below"). */
  protected readonly moreBelow = signal(false);
  private scrollHintTimers: ReturnType<typeof setTimeout>[] = [];

  private stateSubscription?: Subscription;
  private lastBoardFillKey: string | null = null;
  private lastDailyDoubleKey: string | null = null;
  private lastUndoDepth = 0;
  private lastSessionId: string | null = null;
  /** True while a saved game is on offer: adopting it must not replay audio cues. */
  private resumePending = false;

  private readonly state = this.gameState.state;
  protected readonly gameLoaded = computed(() => this.state().gameSet !== null);
  protected readonly currentRound = computed(() => this.state().currentRound);
  protected readonly finalActive = computed(
    () => this.gameLoaded() && this.currentRound() === 'final',
  );
  protected readonly readOnly = this.gameState.readOnly;
  /** The resume dialog is modal: everything behind it is inert. */
  protected readonly gateOpen = computed(() => this.hostSession.resumeOffer() !== null);
  /** Whether this window has keyboard focus (buzzer keys and shortcuts need it). */
  protected readonly windowFocused = signal(typeof document === 'undefined' || document.hasFocus());

  constructor() {
    effect(() => {
      this.resumePending = this.hostSession.resumeOffer() !== null;
    });

    // Closing a clue returns keyboard focus to the grid, unless the operator
    // has moved on to another control.
    let hadClue = false;
    effect(() => {
      const hasClue = this.state().activeClue !== null;
      if (hadClue && !hasClue) {
        untracked(() => setTimeout(() => this.restoreFocusToGrid()));
      }
      hadClue = hasClue;
    });

    // A newly opened clue starts with the top of the desk (clue and host answer)
    // in view, even if the column was left scrolled down after setup.
    let shownClueId: string | null = null;
    effect(() => {
      const clueId = this.state().activeClue?.clue.id ?? null;
      const column = this.leftColumn()?.nativeElement;
      if (clueId !== null && clueId !== shownClueId && column) {
        column.scrollTop = 0;
      }
      shownClueId = clueId;
    });

    // The column's height follows the game (a Daily Double desk is tall).
    effect(() => {
      this.state();
      this.leftColumn();
      untracked(() => this.scheduleScrollHint());
    });
  }

  ngOnInit(): void {
    // Sync, buzz input, the primary-host lock and resume are owned by the session.
    // A buzz behind a dialog or menu cannot be seen or ruled: ignore buzzer keys
    // (from this window and relayed from the board) until it is closed.
    this.hostSession.setBuzzBlocker(() => this.gateOpen() || this.modalOpen());
    void this.hostSession.start();
    this.stateSubscription = this.gameState.getState().subscribe(state => this.playCues(state));
  }

  ngOnDestroy(): void {
    this.scrollHintTimers.forEach(timer => clearTimeout(timer));
    this.stateSubscription?.unsubscribe();
    this.hostSession.setBuzzBlocker(null);
    this.hostSession.stop();
  }

  /** Route guard hook: warn before leaving a live game. */
  canDeactivate(): boolean {
    return confirmDeactivation(this.hostSession.isGameLive());
  }

  /**
   * Automatic audio: board fill when a round's board first appears, and the
   * Daily Double sting when one is opened. Never on undo, on resuming a saved
   * game, or in a read-only window.
   */
  private playCues(state: GameState): void {
    const undoDepth = this.gameState.getUndoFrames().length;
    const sameSession = state.sessionId === this.lastSessionId;
    const undone = sameSession && undoDepth < this.lastUndoDepth;
    const silent = undone || this.resumePending || this.hostSession.role() !== 'primary';
    this.lastUndoDepth = undoDepth;
    this.lastSessionId = state.sessionId;

    const onBoard = state.gameSet !== null && state.currentRound !== 'final';
    const boardFillKey = onBoard ? `${state.sessionId}:${state.currentRound}` : null;
    if (boardFillKey && boardFillKey !== this.lastBoardFillKey && !silent) {
      this.audio.play('board-fill');
    }
    this.lastBoardFillKey = boardFillKey;

    const active = state.activeClue;
    const dailyDoubleKey = active?.isDailyDouble ? `${active.clue.id}:${active.openedAt}` : null;
    if (dailyDoubleKey && dailyDoubleKey !== this.lastDailyDoubleKey && !silent) {
      this.audio.play('daily-double');
    }
    this.lastDailyDoubleKey = dailyDoubleKey;
  }

  /** Re-measure now-ish and again after panel animations have finished. */
  @HostListener('window:resize')
  protected scheduleScrollHint(): void {
    this.scrollHintTimers.forEach(timer => clearTimeout(timer));
    this.scrollHintTimers = [0, 400].map(delay => setTimeout(() => this.updateScrollHint(), delay));
  }

  protected updateScrollHint(): void {
    const column = this.leftColumn()?.nativeElement;
    if (!column) return;
    // Only while a clue is open, and only when a contestant's score row is cut off:
    // setup and recent clues below the fold do not matter mid-clue.
    const clueOpen = this.state().activeClue !== null;
    const rows = column.querySelectorAll('app-buzzer-panel .player-row');
    const lastRow = rows.length > 0 ? rows[rows.length - 1] : null;
    const cutOff =
      lastRow !== null &&
      lastRow.getBoundingClientRect().bottom > column.getBoundingClientRect().bottom + 2;
    this.moreBelow.set(clueOpen && column.clientHeight > 0 && cutOff);
  }

  @HostListener('window:focus')
  protected onWindowFocus(): void {
    this.windowFocused.set(true);
  }

  @HostListener('window:blur')
  protected onWindowBlur(): void {
    this.windowFocused.set(false);
  }

  protected onClueSelected(): void {
    // Wait for the desk to render the clue (and the wager field of a Daily Double).
    setTimeout(() => {
      this.desk()?.focusDesk();
      // Focusing the wager field must not scroll the clue and host answer away.
      const column = this.leftColumn()?.nativeElement;
      if (column) column.scrollTop = 0;
      this.scheduleScrollHint();
    });
  }

  private restoreFocusToGrid(): void {
    const focused = document.activeElement;
    const deskElement = document.querySelector('app-score-adjudication');
    if (!focused || focused === document.body || deskElement?.contains(focused)) {
      this.boardControl()?.focusGrid();
    }
  }

  /** A confirm dialog or a menu covers the console (the soundboard drawer does not count). */
  private modalOpen(): boolean {
    return (
      document.querySelector(
        '.cdk-overlay-container [role="dialog"], .cdk-overlay-container [role="alertdialog"], ' +
          '.cdk-overlay-container [role="menu"], .cdk-overlay-container [role="listbox"]',
      ) !== null
    );
  }

  /** A dialog, menu or the soundboard drawer is open and owns the keyboard. */
  private overlayOpen(): boolean {
    return (
      document.querySelector(
        '.cdk-overlay-container [role="dialog"], .cdk-overlay-container [role="alertdialog"], ' +
          '.cdk-overlay-container [role="menu"], .cdk-overlay-container [role="listbox"], ' +
          '.mat-drawer-opened',
      ) !== null
    );
  }

  @HostListener('document:keydown', ['$event'])
  protected onKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing) return;
    const shortcut = matchHostShortcut(event);
    if (!shortcut || this.readOnly() || this.gateOpen() || this.overlayOpen()) return;

    const desk = this.desk();
    if (isEditable(event.target)) {
      // Typing is never a shortcut (Ctrl+Z stays the field's own undo). The one
      // exception: Esc inside the desk (the wager field) still cancels the clue.
      const inDesk = (event.target as HTMLElement).closest('app-score-adjudication') !== null;
      if (!(shortcut === 'cancel' && inDesk)) return;
    }

    const state = this.gameState.getCurrentState();
    switch (shortcut) {
      case 'undo':
        if (!this.gameState.canUndo()) return;
        this.gameState.undo();
        break;
      case 'cancel':
        if (!desk || !state.activeClue) return;
        desk.cancelClue();
        break;
      case 'open-buzzers': {
        const active = state.activeClue;
        const reading =
          active !== null && !active.isDailyDouble && !state.buzzerEnabled && !state.buzzLocked;
        if (!desk || !reading) return;
        // A focused button keeps its native Space activation.
        if (event.code === 'Space' && activatesOnSpace(event.target)) return;
        desk.openBuzzers();
        break;
      }
      case 'correct':
        if (!desk || !state.activeClue) return;
        desk.correct();
        break;
      case 'incorrect':
        if (!desk || !state.activeClue) return;
        desk.incorrect();
        break;
      case 'no-response':
        if (!desk || !state.activeClue) return;
        desk.noResponse();
        break;
      case 'release':
        if (!desk || !state.buzzLocked) return;
        desk.releaseBuzz();
        break;
    }
    event.preventDefault();
  }
}
