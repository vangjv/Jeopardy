import { Injectable, inject } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { ConfirmDialogComponent, HostConfirmOptions } from './confirm-dialog.component';

export type { HostConfirmOptions } from './confirm-dialog.component';

/**
 * Host-side confirmation prompt. Resolves `true` only when the operator presses the confirm
 * button; Escape, backdrop click and Cancel all resolve `false`.
 */
@Injectable({ providedIn: 'root' })
export class HostConfirmService {
  private readonly dialog = inject(MatDialog);

  async confirm(options: HostConfirmOptions): Promise<boolean> {
    const ref = this.dialog.open<ConfirmDialogComponent, HostConfirmOptions, boolean>(
      ConfirmDialogComponent,
      {
        data: options,
        width: '460px',
        maxWidth: '92vw',
        role: 'alertdialog',
        // Focus starts on Cancel (the safe choice): Enter/Space cancel, Tab reaches Confirm.
        autoFocus: '[cdkFocusInitial]',
        restoreFocus: true,
      },
    );
    return (await firstValueFrom(ref.afterClosed())) === true;
  }
}
