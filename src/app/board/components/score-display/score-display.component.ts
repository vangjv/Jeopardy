/**
 * ScoreDisplayComponent - persistent contestant strip at the bottom of the board.
 * Scores come from `displayScore`, so a Final result cannot leak before its reveal.
 */

import { Component, computed, inject } from '@angular/core';
import { GameStateService } from '../../../shared/services/game-state.service';
import { MoneyPipe } from '../../../shared/pipes/money.pipe';
import { displayScore } from '../../../shared/utils/ledger';
import { FitTextDirective } from '../../directives/fit-text.directive';

interface Podium {
  id: string;
  name: string;
  color: string;
  score: number;
  control: boolean;
  buzzed: boolean;
  lockedOut: boolean;
  responder: boolean;
  winner: boolean;
  label: string;
}

@Component({
  selector: 'app-score-display',
  imports: [MoneyPipe, FitTextDirective],
  templateUrl: './score-display.component.html',
  styleUrl: './score-display.component.scss',
})
export class ScoreDisplayComponent {
  private readonly state = inject(GameStateService).state;

  protected readonly podiums = computed<Podium[]>(() => {
    const state = this.state();
    const inFinal = state.currentRound === 'final' || state.winnerIds.length > 0;
    const dailyDoubleResponderId = state.activeClue?.isDailyDouble
      ? state.activeClue.responderId
      : null;

    return state.players.map(player => {
      const winner = state.winnerIds.includes(player.id);
      const buzzed = state.buzzLocked && state.lockedPlayerId === player.id;
      const lockedOut = !buzzed && state.lockedOutPlayerIds.has(player.id);
      const responder = !buzzed && dailyDoubleResponderId === player.id;
      // Board control means nothing once Final starts.
      const control = !inFinal && state.controlPlayerId === player.id;
      const notes = [
        control ? 'has board control' : '',
        buzzed ? 'buzzed in' : '',
        lockedOut ? 'locked out' : '',
        responder ? 'answering the Daily Double' : '',
        winner ? 'winner' : '',
      ].filter(Boolean);

      return {
        id: player.id,
        name: player.name,
        color: player.color,
        score: displayScore(state, player.id),
        control,
        buzzed,
        lockedOut,
        responder,
        winner,
        label: [player.name, ...notes].join(', '),
      };
    });
  });
}
