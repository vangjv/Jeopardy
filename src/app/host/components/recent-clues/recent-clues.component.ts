/**
 * RecentCluesComponent - Played clues, newest first, with their rulings and
 * corrections: flip, void, credit another player, return to board.
 */

import { DatePipe } from '@angular/common';
import { Component, computed, inject } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { BoardRound, GameState, Ruling } from '../../../shared/models/game-state.model';
import { Player } from '../../../shared/models/player.model';
import { MoneyPipe } from '../../../shared/pipes/money.pipe';
import { GameStateService } from '../../../shared/services/game-state.service';
import { effectiveAdjustments, findClue } from '../../../shared/utils/game-transitions';
import { effectiveRulings } from '../../../shared/utils/ledger';
import { formatMoney } from '../../../shared/utils/money';
import { HostConfirmService } from '../../ui/confirm.service';

export interface RecentRuling {
  playerId: string;
  name: string;
  /** False when the player was removed; such a ruling can only be voided. */
  present: boolean;
  ruling: Ruling;
  delta: number;
}

export interface RecentClue {
  clueId: string;
  round: BoardRound;
  categoryTitle: string;
  value: number;
  dailyDouble: boolean;
  rulings: RecentRuling[];
  /** Players with no ruling on this clue (they can be credited). */
  creditable: Player[];
}

/** A manual score adjustment that still counts. */
export interface RecentAdjustment {
  entryId: string;
  name: string;
  delta: number;
  note: string;
  at: number;
}

/** Manual adjustments that have not been voided, newest first. */
export function buildRecentAdjustments(state: GameState): RecentAdjustment[] {
  return effectiveAdjustments(state.ledger)
    .map(entry => ({
      entryId: entry.id,
      name: state.players.find(player => player.id === entry.playerId)?.name ?? 'Removed player',
      delta: entry.delta,
      note: entry.reason,
      at: entry.at,
    }))
    .reverse();
}

/** Played clues: the current round newest first, then the other round. */
export function buildRecentClues(state: GameState): RecentClue[] {
  const gameSet = state.gameSet;
  if (!gameSet) return [];

  const rounds: BoardRound[] = state.currentRound === 'round1' ? ['round1', 'round2'] : ['round2', 'round1'];
  const recent: RecentClue[] = [];
  for (const round of rounds) {
    for (const clueId of [...state.usedClueIdsByRound[round]].reverse()) {
      const located = findClue(gameSet, clueId);
      if (!located) continue;

      const rulings = effectiveRulings(state.ledger, clueId).map(ruling => {
        const player = state.players.find(candidate => candidate.id === ruling.playerId);
        return {
          playerId: ruling.playerId,
          name: player?.name ?? 'Removed player',
          present: player !== undefined,
          ruling: ruling.ruling,
          delta: ruling.delta,
        };
      });
      recent.push({
        clueId,
        round,
        categoryTitle: located.category.title,
        value: located.clue.value,
        dailyDouble: located.clue.dailyDouble,
        rulings,
        creditable: state.players.filter(
          player => !rulings.some(ruling => ruling.playerId === player.id),
        ),
      });
    }
  }
  return recent;
}

@Component({
  selector: 'app-recent-clues',
  imports: [DatePipe, MatIconModule, MatMenuModule, MoneyPipe],
  templateUrl: './recent-clues.component.html',
  styleUrl: './recent-clues.component.scss',
})
export class RecentCluesComponent {
  private readonly gameState = inject(GameStateService);
  private readonly confirm = inject(HostConfirmService);

  protected readonly clues = computed(() => buildRecentClues(this.gameState.state()));
  protected readonly adjustments = computed(() => buildRecentAdjustments(this.gameState.state()));

  /** Cancel one manual adjustment (undoable). */
  protected voidAdjustment(adjustment: RecentAdjustment): void {
    this.gameState.voidAdjustment(adjustment.entryId);
  }

  protected flip(clue: RecentClue, ruling: RecentRuling): void {
    this.gameState.setClueRuling(
      clue.clueId,
      ruling.playerId,
      ruling.ruling === 'correct' ? 'incorrect' : 'correct',
    );
  }

  protected voidRuling(clue: RecentClue, ruling: RecentRuling): void {
    this.gameState.setClueRuling(clue.clueId, ruling.playerId, null);
  }

  /**
   * Give the clue to a different player: they are ruled correct and anyone
   * else's correct ruling on it is voided. One undo step.
   */
  protected credit(clue: RecentClue, player: Player): void {
    this.gameState.transaction(`Credit ${player.name}`, () => {
      // Credit first so the new ruling keeps the clue's original basis (a wager).
      this.gameState.setClueRuling(clue.clueId, player.id, 'correct');
      for (const ruling of clue.rulings) {
        if (ruling.ruling === 'correct') {
          this.gameState.setClueRuling(clue.clueId, ruling.playerId, null);
        }
      }
    });
  }

  protected async returnToBoard(clue: RecentClue): Promise<void> {
    const label = `${clue.categoryTitle} ${formatMoney(clue.value)}`;
    const reversed =
      clue.rulings.length > 0
        ? `Its rulings are voided: ${clue.rulings
            .map(
              ruling =>
                `${ruling.name}'s ${formatMoney(ruling.delta, { sign: 'always' })} is removed`,
            )
            .join(', ')}.`
        : 'It has no rulings, so scores are unchanged.';
    const confirmed = await this.confirm.confirm({
      title: 'Return this clue to the board?',
      body: `${label} becomes selectable again on the host and audience boards. ${reversed} You can undo this.`,
      confirmLabel: 'Return to board',
    });
    if (confirmed) {
      this.gameState.returnClueToBoard(clue.clueId);
    }
  }
}
