/**
 * PlayerSetupComponent - Contestant configuration interface
 * Allows host to add/remove players and assign buzzer keys
 */

import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { GameStateService } from '../../../shared/services/game-state.service';
import { DEFAULT_PLAYER_COLORS } from '../../../shared/models/player.model';
import { MoneyPipe } from '../../../shared/pipes/money.pipe';
import { normalizeBuzzKey } from '../../../shared/utils/buzz-key';
import { isGameLive } from '../../../shared/utils/game-helpers';
import { HostConfirmService } from '../../ui/confirm.service';

const DEFAULT_KEYS = ['A', 'S', 'D'];

/**
 * Why a typed buzzer key cannot be used, or null when it can.
 * `others` are the keys of the other players.
 */
export function buzzKeyProblem(rawKey: string, others: string[]): string | null {
  if (rawKey === '') {
    return 'A buzzer key is required';
  }
  if (rawKey.trim() === '') {
    return 'Space cannot be a buzzer key';
  }
  if (rawKey.length !== 1) {
    return 'Use a single character';
  }
  const key = normalizeBuzzKey(rawKey);
  if (others.some(other => other !== '' && normalizeBuzzKey(other) === key)) {
    return `${key} is already another player's key`;
  }
  return null;
}

@Component({
  selector: 'app-player-setup',
  standalone: true,
  imports: [MatButtonModule, MatFormFieldModule, MatIconModule, MatInputModule, MoneyPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './player-setup.component.html',
  styleUrl: './player-setup.component.scss',
})
export class PlayerSetupComponent {
  private readonly game = inject(GameStateService);
  private readonly confirmService = inject(HostConfirmService);

  protected readonly players = computed(() => this.game.state().players);
  protected readonly live = computed(() => isGameLive(this.game.state()));
  protected readonly canAddPlayer = computed(() => this.players().length < 3);

  /** Buzzer keys shared by more than one player (possible only before the game starts). */
  protected readonly keyConflicts = computed(() => {
    const seen = new Set<string>();
    const conflicts = new Set<string>();
    for (const player of this.players()) {
      if (!player.buzzerKey) continue;
      const key = normalizeBuzzKey(player.buzzerKey);
      if (seen.has(key)) {
        conflicts.add(key);
      }
      seen.add(key);
    }
    return conflicts;
  });

  /** Rejected live edits: playerId → message. The stored key is unchanged. */
  protected readonly keyErrors = signal<Record<string, string>>({});

  protected addPlayer(): void {
    const usedKeys = new Set(this.players().map(player => normalizeBuzzKey(player.buzzerKey)));
    const nextKey = DEFAULT_KEYS.find(key => !usedKeys.has(key)) ?? '';
    const nextColor = DEFAULT_PLAYER_COLORS[this.players().length] ?? '#808080';

    this.game.addPlayer({
      name: `Player ${this.players().length + 1}`,
      score: 0,
      buzzerKey: nextKey,
      color: nextColor,
    });
  }

  /** Mid-game, removing a contestant asks first: their buzzer and Final entries go with them. */
  protected async removePlayer(id: string): Promise<void> {
    const player = this.players().find(candidate => candidate.id === id);
    if (!player) {
      return;
    }
    if (this.live()) {
      const confirmed = await this.confirmService.confirm({
        title: `Remove ${player.name}?`,
        body:
          `${player.name} leaves the game with ${new MoneyPipe().transform(player.score)}. ` +
          'Their buzzer, lockout and Final Jeopardy entries are cleared. ' +
          'You can bring them back with Undo.',
        confirmLabel: 'Remove player',
        danger: true,
      });
      if (!confirmed) {
        return;
      }
    }
    this.clearKeyError(id);
    this.game.removePlayer(id);
  }

  protected updatePlayerName(id: string, input: HTMLInputElement): void {
    const player = this.players().find(candidate => candidate.id === id);
    if (!player) {
      return;
    }
    const name = input.value.trim();
    if (name === '') {
      // A contestant always needs a name on the board.
      input.value = player.name;
      return;
    }
    if (name !== player.name) {
      this.game.updatePlayer(id, { name });
    }
  }

  /**
   * Before the game any key is stored as typed (conflicts are flagged). Once the game is
   * live an empty, space or duplicate key is rejected and the previous key stays in force.
   */
  protected updateBuzzKey(id: string, rawKey: string): void {
    const player = this.players().find(candidate => candidate.id === id);
    if (!player) {
      return;
    }

    if (rawKey.trim() === '' && rawKey !== '') {
      // Space is never a buzzer key (it is the host's Open buzzers shortcut).
      this.setKeyError(id, 'Space cannot be a buzzer key');
      return;
    }

    if (this.live()) {
      const others = this.players()
        .filter(candidate => candidate.id !== id)
        .map(candidate => candidate.buzzerKey);
      const problem = buzzKeyProblem(rawKey, others);
      if (problem) {
        this.setKeyError(id, `${problem} — still using ${player.buzzerKey || 'no key'}`);
        return;
      }
    }

    this.clearKeyError(id);
    const key = rawKey === '' ? '' : normalizeBuzzKey(rawKey);
    if (key !== player.buzzerKey) {
      this.game.updatePlayer(id, { buzzerKey: key });
    }
  }

  /** Leaving the field with a rejected value puts the key that is in force back on screen. */
  protected restoreBuzzKey(id: string, input: HTMLInputElement): void {
    const player = this.players().find(candidate => candidate.id === id);
    if (player && this.keyErrors()[id]) {
      input.value = player.buzzerKey;
      this.clearKeyError(id);
    }
  }

  protected hasKeyConflict(buzzerKey: string): boolean {
    return buzzerKey !== '' && this.keyConflicts().has(normalizeBuzzKey(buzzerKey));
  }

  private setKeyError(id: string, message: string): void {
    this.keyErrors.update(errors => ({ ...errors, [id]: message }));
  }

  private clearKeyError(id: string): void {
    if (this.keyErrors()[id]) {
      this.keyErrors.update(errors => {
        const { [id]: _removed, ...rest } = errors;
        return rest;
      });
    }
  }
}
