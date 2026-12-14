/**
 * BoardTitleCardComponent - shown before a game is loaded and while no host
 * has been heard from. Neutral copy only: no game content.
 */

import { Component, input } from '@angular/core';

@Component({
  selector: 'app-board-title-card',
  templateUrl: './board-title-card.component.html',
  styleUrl: './board-title-card.component.scss',
})
export class BoardTitleCardComponent {
  /** True when no host heartbeat has arrived for 5 s. */
  readonly hostLost = input(false);
}
