/**
 * BoardStatusComponent - Board connection chip, the Open Board button and the
 * pop-up-blocked alert.
 */

import { Component, computed, inject, signal } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { HostSessionService } from '../../../shared/services/host-session.service';
import {
  BOARD_WINDOW_NAME,
  ScreenDetailsLike,
  boardRectFor,
  boardWindowFeatures,
  moveBoardWindow,
  pickBoardScreen,
  requestScreenDetails,
  screenDetailsGranted,
} from './board-window-placement';

@Component({
  selector: 'app-board-status',
  imports: [MatIconModule],
  templateUrl: './board-status.component.html',
  styleUrl: './board-status.component.scss',
})
export class BoardStatusComponent {
  private readonly session = inject(HostSessionService);

  /** Live screen layout, once the operator has allowed window management. */
  private screenDetails: ScreenDetailsLike | null = null;

  protected readonly connected = this.session.boardConnected;
  protected readonly popupBlocked = signal(false);
  protected readonly chipLabel = computed(() => {
    const count = this.session.boardCount();
    if (count === 0) return 'Board not connected';
    return count === 1 ? 'Board connected' : `${count} boards connected`;
  });

  /**
   * Open (or re-focus) the board window. It always opens at once, inside the
   * click, so the browser's permission prompt can never block or orphan it:
   * - screen details already known (permission granted earlier): the window
   *   opens directly on the second screen;
   * - otherwise it opens at the legacy position, and if the operator then
   *   allows window management it is moved to the second screen.
   */
  protected openBoard(): void {
    const known = this.screenDetails;
    // Ask before opening: opening a window uses up the click the permission
    // prompt needs. The request is started here but never awaited.
    const pending = known ? null : requestScreenDetails(window);
    const rect = boardRectFor(known, window.screen.width);
    const opened = window.open('/board', BOARD_WINDOW_NAME, boardWindowFeatures(rect));
    this.popupBlocked.set(opened === null);

    void pending?.then(details => {
      if (!details) return;
      this.screenDetails = details;
      if (opened && pickBoardScreen(details)) {
        moveBoardWindow(opened, boardRectFor(details, window.screen.width));
      }
    });
  }

  constructor() {
    // Permission granted on an earlier visit: learn the screens now (no prompt),
    // so the first click can open the board straight onto the second screen.
    void screenDetailsGranted(window).then(granted => {
      if (!granted) return;
      void requestScreenDetails(window).then(details => {
        this.screenDetails = details ?? this.screenDetails;
      });
    });
  }

  protected dismissAlert(): void {
    this.popupBlocked.set(false);
  }
}
