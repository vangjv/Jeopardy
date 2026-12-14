/**
 * RoundTransitionComponent - round splash shown over the stage for a few seconds.
 */

import { Component, computed, input } from '@angular/core';
import { RoundType } from '../../../shared/models/game-content.model';

@Component({
  selector: 'app-round-transition',
  templateUrl: './round-transition.component.html',
  styleUrl: './round-transition.component.scss',
})
export class RoundTransitionComponent {
  readonly round = input<RoundType>('round1');

  protected readonly title = computed(() => {
    switch (this.round()) {
      case 'round2':
        return 'Double Jeopardy!';
      case 'final':
        return 'Final Jeopardy!';
      default:
        return 'Jeopardy!';
    }
  });

  protected readonly subtitle = computed(() => {
    switch (this.round()) {
      case 'round1':
        return 'Round 1';
      case 'round2':
        return 'Round 2 - Values Doubled!';
      case 'final':
        return 'Final Round';
      default:
        return '';
    }
  });
}
