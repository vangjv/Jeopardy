/**
 * FinalJeopardyDisplayComponent - Final round and winner card for the board.
 *
 * Everything is revealed in stages: the category only after `intro`, each
 * contestant's response / ruling / score only when `playerReveal` reaches that
 * step, and the correct response only when `correctResponseRevealed` is set.
 */

import { Component, computed, input } from '@angular/core';
import { FinalRevealStep, GameState } from '../../../shared/models/game-state.model';
import { MoneyPipe } from '../../../shared/pipes/money.pipe';
import { displayScore } from '../../../shared/utils/ledger';
import { FitTextDirective } from '../../directives/fit-text.directive';

export type FinalStage = 'title' | 'clue' | 'results' | 'winner' | 'none';

const REVEAL_ORDER: readonly FinalRevealStep[] = ['none', 'response', 'ruling', 'score'];

/** Whether a contestant's reveal has reached `step`. */
export function revealReached(current: FinalRevealStep | undefined, step: FinalRevealStep): boolean {
  return REVEAL_ORDER.indexOf(current ?? 'none') >= REVEAL_ORDER.indexOf(step);
}

interface FinalResult {
  id: string;
  name: string;
  color: string;
  revealed: boolean;
  /** Written response; null while hidden or when the rules keep it off the board. */
  response: string | null;
  ruling: 'correct' | 'incorrect' | null;
  wager: number | null;
  finalScore: number | null;
}

interface Standing {
  id: string;
  name: string;
  score: number;
}

@Component({
  selector: 'app-final-jeopardy-display',
  imports: [MoneyPipe, FitTextDirective],
  templateUrl: './final-jeopardy-display.component.html',
  styleUrl: './final-jeopardy-display.component.scss',
})
export class FinalJeopardyDisplayComponent {
  readonly gameState = input<GameState | null>(null);

  protected readonly phase = computed(() => this.gameState()?.finalJeopardyState?.phase ?? null);

  protected readonly stage = computed<FinalStage>(() => {
    const state = this.gameState();
    if (!state) return 'none';
    if (state.winnerIds.length > 0) return 'winner';
    switch (this.phase()) {
      case 'intro':
      case 'category-reveal':
      case 'wager-collection':
      case 'clue-reveal':
        return 'title';
      case 'response-collection':
        return 'clue';
      case 'adjudication':
        return 'results';
      default:
        return 'none';
    }
  });

  protected readonly categoryTitle = computed(
    () => this.gameState()?.gameSet?.final?.category?.title ?? '',
  );
  protected readonly clueText = computed(
    () => this.gameState()?.gameSet?.final?.category?.clue?.clueText ?? '',
  );

  /** Null until the host reveals it. */
  protected readonly correctResponse = computed(() => {
    const state = this.gameState();
    if (!state?.finalJeopardyState?.correctResponseRevealed) return null;
    return state.gameSet?.final?.category?.clue?.correctResponse ?? null;
  });

  protected readonly results = computed<FinalResult[]>(() => {
    const state = this.gameState();
    const final = state?.finalJeopardyState;
    if (!state || !final) return [];

    return state.players.map(player => {
      const step = final.playerReveal?.[player.id];
      const ruling = final.adjudications.get(player.id);
      const wager = final.wagers.get(player.id);
      const response = final.responses.get(player.id);
      const scoreShown = revealReached(step, 'score');

      return {
        id: player.id,
        name: player.name,
        color: player.color,
        revealed: revealReached(step, 'response'),
        response:
          revealReached(step, 'response') && state.rules.showResponsesOnBoard && response
            ? response
            : null,
        ruling:
          revealReached(step, 'ruling') && ruling !== undefined
            ? ruling
              ? 'correct'
              : 'incorrect'
            : null,
        wager: scoreShown && state.rules.showWagersOnBoard && wager !== undefined ? wager : null,
        finalScore: scoreShown ? displayScore(state, player.id) : null,
      };
    });
  });

  /**
   * At least one card shows a written response, so every card reserves that
   * row: the rulings and scores stay on one line across the cards.
   */
  protected readonly responseRowShown = computed(() =>
    this.results().some(result => result.response !== null),
  );

  private readonly standings = computed<Standing[]>(() => {
    const state = this.gameState();
    if (!state) return [];
    return state.players.map(player => ({
      id: player.id,
      name: player.name,
      score: displayScore(state, player.id),
    }));
  });

  /** Champions in winnerIds order (several on a tie). */
  protected readonly winners = computed<Standing[]>(() => {
    const ids = this.gameState()?.winnerIds ?? [];
    const standings = this.standings();
    return ids
      .map(id => standings.find(standing => standing.id === id))
      .filter((standing): standing is Standing => standing !== undefined);
  });

  protected readonly runnersUp = computed<Standing[]>(() => {
    const ids = this.gameState()?.winnerIds ?? [];
    return this.standings()
      .filter(standing => !ids.includes(standing.id))
      .sort((a, b) => b.score - a.score);
  });
}
