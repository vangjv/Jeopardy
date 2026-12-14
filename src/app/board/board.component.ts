/**
 * BoardComponent - Main container for board display interface
 *
 * The board is a mirror: STATE_SYNC is its only source of game state. It
 * renders a fixed 1920x1080 stage that is scaled to fit the window.
 */

import { Component, OnDestroy, OnInit, computed, effect, signal } from '@angular/core';
import { Subscription } from 'rxjs';
import { GameStateService } from '../shared/services/game-state.service';
import { SyncService } from '../shared/services/sync.service';
import { BuzzerService } from '../shared/services/buzzer.service';
import { RoundType } from '../shared/models/game-content.model';
import { generateUUID } from '../shared/utils/game-helpers';
import { ClueBoardComponent } from './components/clue-board/clue-board.component';
import {
  ClueDisplayComponent,
  ClueMediaReport,
} from './components/clue-display/clue-display.component';
import { ScoreDisplayComponent } from './components/score-display/score-display.component';
import { BuzzIndicatorComponent } from './components/buzz-indicator/buzz-indicator.component';
import { RoundTransitionComponent } from './components/round-transition/round-transition.component';
import { FinalJeopardyDisplayComponent } from './components/final-jeopardy-display/final-jeopardy-display.component';
import { BoardTitleCardComponent } from './components/board-title-card/board-title-card.component';

const HEARTBEAT_INTERVAL_MS = 2000;
const HOST_TIMEOUT_MS = 5000;
const LIVENESS_TICK_MS = 1000;
const RESYNC_THROTTLE_MS = 1000;
const SPLASH_MS = 3000;
const IDLE_AFTER_MS = 3000;
const STAGE_WIDTH = 1920;
const STAGE_HEIGHT = 1080;

export type BoardView = 'title' | 'final' | 'clue' | 'grid';

@Component({
  selector: 'app-board',
  imports: [
    ClueBoardComponent,
    ClueDisplayComponent,
    ScoreDisplayComponent,
    BuzzIndicatorComponent,
    RoundTransitionComponent,
    FinalJeopardyDisplayComponent,
    BoardTitleCardComponent,
  ],
  templateUrl: './board.component.html',
  styleUrl: './board.component.scss',
})
export class BoardComponent implements OnInit, OnDestroy {
  protected readonly state;

  /** Which main view the mirrored state calls for. */
  protected readonly view = computed<BoardView>(() => {
    const state = this.state();
    if (!state.gameSet) return 'title';
    if (
      state.winnerIds.length > 0 ||
      (state.currentRound === 'final' && state.finalJeopardyState !== null)
    ) {
      return 'final';
    }
    return state.activeClue ? 'clue' : 'grid';
  });
  protected readonly hasGame = computed(() => this.state().gameSet !== null);

  protected readonly showRoundTransition = signal(false);
  protected readonly splashRound = signal<RoundType>('round1');
  /** True after 5 s without a host heartbeat or state sync. */
  protected readonly hostLost = signal(false);
  /** True until the pointer moves, then again after 3 s of stillness. */
  protected readonly idle = signal(true);
  protected readonly isFullscreen = signal(false);
  private readonly scale = signal(1);
  protected readonly stageTransform = computed(
    () => `translate(-50%, -50%) scale(${this.scale()})`,
  );

  private readonly boardInstanceId = generateUUID();
  private subscriptions: Subscription[] = [];
  private heartbeatInterval?: ReturnType<typeof setInterval>;
  private livenessInterval?: ReturnType<typeof setInterval>;
  private transitionTimeout?: ReturnType<typeof setTimeout>;
  private idleTimeout?: ReturnType<typeof setTimeout>;
  private lastHostSeenAt = Date.now();
  private lastResyncAt = 0;

  private readonly pageHideListener = (): void => {
    this.syncService.sendBoardClosing(this.boardInstanceId);
  };
  private readonly visibilityListener = (): void => this.sendHeartbeat();
  /** Tell the host at once when this window gains or loses keyboard focus. */
  private readonly focusListener = (): void => {
    // `document.hasFocus()` is already up to date inside focus/blur handlers.
    this.sendHeartbeat();
  };
  private readonly resizeListener = (): void => this.updateScale();
  private readonly fullscreenListener = (): void => {
    this.isFullscreen.set(document.fullscreenElement !== null);
  };

  constructor(
    private readonly gameStateService: GameStateService,
    private readonly syncService: SyncService,
    private readonly buzzerService: BuzzerService,
  ) {
    this.state = this.gameStateService.state;

    // A clue opened during the round splash dismisses it at once.
    effect(() => {
      if (this.state().activeClue) {
        this.hideSplash();
      }
    });

    // Buzzer keys come from the mirrored players.
    effect(() => {
      this.buzzerService.configurePlayers(this.state().players);
    });
  }

  ngOnInit(): void {
    // The board never owns state: local mutators are ignored.
    this.gameStateService.setAuthority('mirror');
    this.syncService.initialize('board');
    this.updateScale();

    // STATE_SYNC is the only state source (stale revisions are dropped by SyncService).
    this.subscriptions.push(
      this.syncService.onStateSync().subscribe(gameState => {
        this.markHostSeen();
        this.gameStateService.loadState(gameState);
      }),
    );

    // ROUND_CHANGED only drives the round splash. Final has no overlay: its
    // state-driven intro card is the splash.
    this.subscriptions.push(
      this.syncService.onRoundChanged().subscribe(round => {
        const state = this.gameStateService.getCurrentState();
        if (round === 'final' || !state.gameSet || state.activeClue) return;
        this.splashRound.set(round);
        this.showRoundTransition.set(true);
        clearTimeout(this.transitionTimeout);
        this.transitionTimeout = setTimeout(() => this.hideSplash(), SPLASH_MS);
      }),
    );

    // A host heartbeat with a different revision means this board missed an update.
    this.subscriptions.push(
      this.syncService.onHostHeartbeat().subscribe(({ rev }) => {
        this.markHostSeen();
        const now = Date.now();
        if (
          rev !== this.gameStateService.getCurrentState().rev &&
          now - this.lastResyncAt >= RESYNC_THROTTLE_MS
        ) {
          this.lastResyncAt = now;
          this.syncService.requestStateSync(this.boardInstanceId);
        }
      }),
    );

    // Buzzer keys pressed while the board window has focus are forwarded to the host.
    this.subscriptions.push(
      this.buzzerService.keyPress$.subscribe(({ key, at }) => {
        this.syncService.sendBuzzKey(key, at);
      }),
    );

    // Subscribe before requesting state so an immediate host response cannot be lost.
    this.lastResyncAt = Date.now();
    this.syncService.requestStateSync(this.boardInstanceId);

    this.sendHeartbeat();
    this.heartbeatInterval = setInterval(() => this.sendHeartbeat(), HEARTBEAT_INTERVAL_MS);
    this.livenessInterval = setInterval(() => {
      this.hostLost.set(Date.now() - this.lastHostSeenAt > HOST_TIMEOUT_MS);
    }, LIVENESS_TICK_MS);

    window.addEventListener('pagehide', this.pageHideListener);
    window.addEventListener('resize', this.resizeListener);
    window.addEventListener('focus', this.focusListener);
    window.addEventListener('blur', this.focusListener);
    document.addEventListener('visibilitychange', this.visibilityListener);
    document.addEventListener('fullscreenchange', this.fullscreenListener);
  }

  ngOnDestroy(): void {
    window.removeEventListener('pagehide', this.pageHideListener);
    window.removeEventListener('resize', this.resizeListener);
    window.removeEventListener('focus', this.focusListener);
    window.removeEventListener('blur', this.focusListener);
    document.removeEventListener('visibilitychange', this.visibilityListener);
    document.removeEventListener('fullscreenchange', this.fullscreenListener);
    this.syncService.sendBoardClosing(this.boardInstanceId);
    this.subscriptions.forEach(sub => sub.unsubscribe());
    this.syncService.destroy();
    clearInterval(this.heartbeatInterval);
    clearInterval(this.livenessInterval);
    clearTimeout(this.transitionTimeout);
    clearTimeout(this.idleTimeout);
  }

  /** Pointer movement shows the cursor and the fullscreen button for 3 s. */
  protected onPointerActivity(): void {
    if (this.idle()) {
      this.idle.set(false);
    }
    clearTimeout(this.idleTimeout);
    this.idleTimeout = setTimeout(() => this.idle.set(true), IDLE_AFTER_MS);
  }

  /** Relay what this board did with a clue media command to the host. */
  protected onMediaStatus(report: ClueMediaReport): void {
    this.syncService.sendBoardMediaStatus(
      this.boardInstanceId,
      report.clueId,
      report.status,
      report.startedAt,
    );
  }

  protected toggleFullscreen(event?: Event): void {
    // Blur so a later buzzer key (Space, Enter) cannot re-activate the button.
    (event?.currentTarget as HTMLElement | null)?.blur?.();
    const request = document.fullscreenElement
      ? document.exitFullscreen?.()
      : document.documentElement.requestFullscreen?.();
    // Fullscreen can be refused (no user activation, policy); that is not an error here.
    void request?.catch(() => undefined);
  }

  private markHostSeen(): void {
    this.lastHostSeenAt = Date.now();
    if (this.hostLost()) {
      this.hostLost.set(false);
    }
  }

  private hideSplash(): void {
    clearTimeout(this.transitionTimeout);
    if (this.showRoundTransition()) {
      this.showRoundTransition.set(false);
    }
  }

  private updateScale(): void {
    const scale = Math.min(window.innerWidth / STAGE_WIDTH, window.innerHeight / STAGE_HEIGHT);
    this.scale.set(scale > 0 && Number.isFinite(scale) ? scale : 1);
  }

  private sendHeartbeat(): void {
    this.syncService.sendHeartbeat(this.gameStateService.getCurrentState().rev, {
      boardInstanceId: this.boardInstanceId,
      visible: document.visibilityState === 'visible',
      focused: document.hasFocus(),
    });
  }
}
