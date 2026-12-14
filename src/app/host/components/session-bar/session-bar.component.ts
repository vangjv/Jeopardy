/**
 * SessionBarComponent - Round flow, guarded game actions, undo and audio.
 */

import { Component, computed, inject, output } from '@angular/core';
import { MatDividerModule } from '@angular/material/divider';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { BoardRound, GameState } from '../../../shared/models/game-state.model';
import { AudioService } from '../../../shared/services/audio.service';
import { GameStateService } from '../../../shared/services/game-state.service';
import { isRoundComplete } from '../../../shared/utils/game-helpers';
import { HostConfirmService } from '../../ui/confirm.service';

const ROUND_NAMES: Record<BoardRound, string> = {
  round1: 'Round 1',
  round2: 'Round 2 (Double Jeopardy)',
};

function clueCount(state: GameState, round: BoardRound): number {
  return (state.gameSet?.[round]?.categories ?? []).reduce(
    (total, category) => total + category.clues.length,
    0,
  );
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

@Component({
  selector: 'app-session-bar',
  imports: [MatDividerModule, MatIconModule, MatMenuModule],
  templateUrl: './session-bar.component.html',
  styleUrl: './session-bar.component.scss',
})
export class SessionBarComponent {
  private readonly gameState = inject(GameStateService);
  private readonly confirm = inject(HostConfirmService);
  private readonly audio = inject(AudioService);

  /** The operator asked for the soundboard drawer. */
  readonly openSoundboard = output<void>();

  private readonly state = this.gameState.state;
  protected readonly gameLoaded = computed(() => this.state().gameSet !== null);
  protected readonly clueOpen = computed(() => this.state().activeClue !== null);
  protected readonly currentRound = computed(() => this.state().currentRound);
  protected readonly roundComplete = computed(() => isRoundComplete(this.state()));
  protected readonly canAdvance = computed(
    () => this.gameLoaded() && !this.clueOpen() && this.currentRound() !== 'final',
  );
  /** Game menu actions are unavailable without a game or while a clue is open. */
  protected readonly menuLocked = computed(() => !this.gameLoaded() || this.clueOpen());
  protected readonly hasPlayers = computed(() => this.state().players.length > 0);
  protected readonly canUndo = this.gameState.canUndo;
  protected readonly undoLabel = this.gameState.undoLabel;
  protected readonly nowPlaying = this.audio.nowPlaying;

  /** "12 clues in Round 1 are still unplayed. " or '' when the current round is done. */
  private unplayedNote(): string {
    const state = this.state();
    const round = state.currentRound;
    if (round === 'final') return '';
    const left = clueCount(state, round) - state.usedClueIdsByRound[round].length;
    return left > 0
      ? `${plural(left, 'clue')} in ${ROUND_NAMES[round]} ${left === 1 ? 'is' : 'are'} still unplayed. `
      : '';
  }

  protected async advance(): Promise<void> {
    if (!this.canAdvance()) return;
    const round = this.currentRound();
    const unplayed = this.unplayedNote();
    if (unplayed) {
      const next = round === 'round1' ? ROUND_NAMES.round2 : 'Final Jeopardy';
      const confirmed = await this.confirm.confirm({
        title: `Advance to ${next}?`,
        body: `${unplayed}The board moves on to ${next}; scores are unchanged. You can undo this.`,
        confirmLabel: 'Advance',
      });
      if (!confirmed) return;
    }
    this.gameState.advanceRound();
  }

  protected async goToRound(round: BoardRound): Promise<void> {
    if (this.menuLocked()) return;
    const state = this.state();
    const played = state.usedClueIdsByRound[round].length;
    const name = ROUND_NAMES[round];
    const progress =
      played > 0
        ? `${name} keeps its ${plural(played, 'played clue')}`
        : `${name} has no played clues yet`;
    const leaving = state.currentRound === round ? '' : this.unplayedNote();
    const confirmed = await this.confirm.confirm({
      title: `Go to ${name}?`,
      body: `${leaving}The board switches to ${name}. ${progress}; scores are unchanged. You can undo this.`,
      confirmLabel: `Go to ${round === 'round1' ? 'Round 1' : 'Round 2'}`,
    });
    if (confirmed) {
      this.gameState.startRound(round);
    }
  }

  protected async startFinal(): Promise<void> {
    if (this.menuLocked() || this.currentRound() === 'final') return;
    const confirmed = await this.confirm.confirm({
      title: 'Start Final Jeopardy?',
      body:
        `${this.unplayedNote()}The board leaves the clue grid and shows the Final Jeopardy ` +
        'title card. Scores are unchanged. You can undo this.',
      confirmLabel: 'Start Final Jeopardy',
    });
    if (confirmed) {
      this.gameState.startFinalJeopardy();
    }
  }

  protected async resetScores(): Promise<void> {
    if (this.menuLocked()) return;
    const confirmed = await this.confirm.confirm({
      title: 'Reset all scores?',
      body:
        'Every score returns to $0 and any Final Jeopardy wagers, responses and rulings are cleared. ' +
        (this.currentRound() === 'final'
          ? 'Final Jeopardy goes back to the wager stage (the category stays revealed) so wagers are collected again. '
          : '') +
        'Played clues stay played. You can undo this.',
      confirmLabel: 'Reset scores',
      danger: true,
    });
    if (confirmed) {
      this.gameState.resetScores();
    }
  }

  protected async newGame(): Promise<void> {
    if (this.menuLocked()) return;
    const confirmed = await this.confirm.confirm({
      title: 'Start a new game?',
      body:
        'The same players and game set start over: every score returns to $0, every clue ' +
        'returns to the board and the undo history is cleared. This cannot be undone.',
      confirmLabel: 'New game',
      danger: true,
    });
    if (confirmed) {
      this.gameState.newGame();
    }
  }

  protected undo(): void {
    this.gameState.undo();
  }

  protected pauseAudio(): void {
    this.audio.pauseAll();
  }

  protected resumeAudio(): void {
    this.audio.resumeAll();
  }
}
