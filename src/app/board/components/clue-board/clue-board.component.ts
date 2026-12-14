/**
 * ClueBoardComponent - Main game board display for contestants/audience
 * Shows 6 categories x 5 clue values on the 1920x1080 stage.
 */

import { Component, computed, inject } from '@angular/core';
import { GameStateService } from '../../../shared/services/game-state.service';
import { MoneyPipe } from '../../../shared/pipes/money.pipe';
import { Category } from '../../../shared/models/game-content.model';
import { isRoundComplete } from '../../../shared/utils/game-helpers';
import { isRound } from '../../../shared/utils/type-guards';
import { FitTextDirective } from '../../directives/fit-text.directive';

interface ClueCell {
  id: string;
  value: number;
  used: boolean;
}

@Component({
  selector: 'app-clue-board',
  imports: [MoneyPipe, FitTextDirective],
  templateUrl: './clue-board.component.html',
  styleUrl: './clue-board.component.scss',
})
export class ClueBoardComponent {
  private readonly state = inject(GameStateService).state;

  protected readonly categories = computed<Category[]>(() => {
    const state = this.state();
    const round = state.gameSet?.[state.currentRound];
    return round && isRound(round) ? round.categories : [];
  });

  /** Rows of cells; used cells come from the per-round used list. */
  protected readonly clueGrid = computed<ClueCell[][]>(() => {
    const state = this.state();
    const categories = this.categories();
    const usedIds =
      state.currentRound === 'final' ? [] : (state.usedClueIdsByRound?.[state.currentRound] ?? []);
    const used = new Set(usedIds);
    const rowCount = Math.max(0, ...categories.map(category => category.clues.length));

    const grid: ClueCell[][] = [];
    for (let row = 0; row < rowCount; row += 1) {
      const cells: ClueCell[] = [];
      for (const category of categories) {
        const clue = category.clues[row];
        if (clue) {
          cells.push({ id: clue.id, value: clue.value, used: used.has(clue.id) });
        }
      }
      grid.push(cells);
    }
    return grid;
  });

  protected readonly roundComplete = computed(() => isRoundComplete(this.state()));
}
