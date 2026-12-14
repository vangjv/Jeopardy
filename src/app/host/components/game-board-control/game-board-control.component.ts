/**
 * GameBoardControlComponent - Clue selection grid for the host.
 * One CSS grid holds the category headers and every clue cell, so columns
 * stay aligned whatever the category titles are.
 */

import { Component, ElementRef, computed, inject, output, viewChild } from '@angular/core';
import { BoardRound, GameState } from '../../../shared/models/game-state.model';
import { Category, Clue } from '../../../shared/models/game-content.model';
import { MoneyPipe } from '../../../shared/pipes/money.pipe';
import { GameStateService } from '../../../shared/services/game-state.service';

export interface ClueCell {
  clue: Clue;
  categoryId: string;
  /** 1-based grid position (row 1 is the category header). */
  column: number;
  row: number;
  used: boolean;
  dailyDouble: boolean;
}

export interface BoardGrid {
  round: BoardRound | null;
  categories: Category[];
  cells: ClueCell[];
  rowCount: number;
  usedCount: number;
}

const EMPTY_GRID: BoardGrid = { round: null, categories: [], cells: [], rowCount: 0, usedCount: 0 };

/** Lay out the current round's clues row by row. */
export function buildBoardGrid(state: GameState): BoardGrid {
  const round = state.currentRound;
  if (round === 'final' || !state.gameSet) return EMPTY_GRID;
  const categories = state.gameSet[round]?.categories ?? [];
  const used = new Set(state.usedClueIdsByRound[round]);
  const rowCount = Math.max(0, ...categories.map(category => category.clues.length));

  const cells: ClueCell[] = [];
  for (let row = 0; row < rowCount; row += 1) {
    categories.forEach((category, column) => {
      const clue = category.clues[row];
      if (clue) {
        cells.push({
          clue,
          categoryId: category.id,
          column: column + 1,
          row: row + 2,
          used: used.has(clue.id),
          dailyDouble: clue.dailyDouble === true,
        });
      }
    });
  }
  return {
    round,
    categories,
    cells,
    rowCount,
    usedCount: cells.filter(cell => cell.used).length,
  };
}

@Component({
  selector: 'app-game-board-control',
  imports: [MoneyPipe],
  templateUrl: './game-board-control.component.html',
  styleUrl: './game-board-control.component.scss',
})
export class GameBoardControlComponent {
  private readonly gameState = inject(GameStateService);
  private readonly gridElement = viewChild<ElementRef<HTMLElement>>('gridEl');

  /** A clue was opened from the grid (the host moves focus to the desk). */
  readonly clueSelected = output<void>();

  private readonly state = this.gameState.state;
  protected readonly grid = computed(() => buildBoardGrid(this.state()));
  protected readonly canSelectClues = computed(() => {
    const state = this.state();
    return (state.phase === 'round1' || state.phase === 'round2') && state.activeClue === null;
  });
  protected readonly activeClueId = computed(() => this.state().activeClue?.clue.id ?? null);
  protected readonly gridColumns = computed(
    () => `repeat(${Math.max(1, this.grid().categories.length)}, minmax(0, 1fr))`,
  );
  protected readonly gridRows = computed(
    () => `auto repeat(${Math.max(1, this.grid().rowCount)}, minmax(56px, 1fr))`,
  );

  /** Put keyboard focus back on the grid (after a clue closes). */
  focusGrid(): void {
    this.gridElement()?.nativeElement.focus({ preventScroll: true });
  }

  protected selectClue(cell: ClueCell): void {
    if (!this.canSelectClues() || cell.used) return;

    this.gameState.selectClue(cell.categoryId, cell.clue.id);
    if (this.activeClueId() === cell.clue.id) {
      this.clueSelected.emit();
    }
  }
}
