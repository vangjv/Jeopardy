import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { GameStateService } from '../../../shared/services/game-state.service';
import { createTestGameSet, createTestPlayers } from '../../../shared/testing/sync-test-harness';
import { HostConfirmService } from '../../ui/confirm.service';
import { buzzKeyProblem, PlayerSetupComponent } from './player-setup.component';

describe('PlayerSetupComponent', () => {
  let game: GameStateService;
  let fixture: ComponentFixture<PlayerSetupComponent>;
  let element: HTMLElement;
  let confirm: ReturnType<typeof vi.fn>;

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function keyInputs(): HTMLInputElement[] {
    return Array.from(element.querySelectorAll<HTMLInputElement>('.buzz-key input'));
  }

  async function typeKey(index: number, value: string): Promise<void> {
    const field = keyInputs()[index];
    field.value = value;
    field.dispatchEvent(new Event('input'));
    await settle();
  }

  function removeButtons(): HTMLButtonElement[] {
    return Array.from(element.querySelectorAll<HTMLButtonElement>('button[aria-label^="Remove "]'));
  }

  beforeEach(async () => {
    confirm = vi.fn().mockResolvedValue(true);
    await TestBed.configureTestingModule({
      imports: [PlayerSetupComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: HostConfirmService, useValue: { confirm } },
      ],
    }).compileComponents();
    game = TestBed.inject(GameStateService);
    fixture = TestBed.createComponent(PlayerSetupComponent);
    element = fixture.nativeElement;
  });

  describe('before the game', () => {
    beforeEach(async () => {
      for (const player of createTestPlayers()) {
        game.addPlayer({ name: player.name, score: 0, buzzerKey: player.buzzerKey, color: player.color });
      }
      await settle();
    });

    it('stores a duplicate key but flags the conflict', async () => {
      await typeKey(1, 'a');

      expect(game.state().players[1].buzzerKey).toBe('A');
      expect(element.querySelectorAll('.key-conflict').length).toBe(2);
      expect(element.textContent).toContain('Key conflict!');
    });

    it('never accepts space as a buzzer key', async () => {
      await typeKey(0, ' ');

      expect(game.state().players[0].buzzerKey).toBe('A');
      expect(element.querySelector('.key-error')?.textContent).toContain('Space cannot be a buzzer key');
    });

    it('removes a player without asking', async () => {
      removeButtons()[0].click();
      await settle();

      expect(confirm).not.toHaveBeenCalled();
      expect(game.state().players.map(player => player.name)).toEqual(['Grace']);
    });
  });

  describe('while the game is live', () => {
    beforeEach(async () => {
      game.initializeGame(createTestPlayers(), createTestGameSet());
      game.startRound('round1');
      await settle();
    });

    it('rejects a duplicate key and keeps the previous one', async () => {
      await typeKey(1, 'a');

      expect(game.state().players[1].buzzerKey).toBe('S');
      expect(element.querySelector('.key-error')?.textContent).toContain("already another player's key");
    });

    it('rejects an empty key and keeps the previous one', async () => {
      await typeKey(0, '');

      expect(game.state().players[0].buzzerKey).toBe('A');
      expect(element.querySelector('.key-error')?.textContent).toContain('A buzzer key is required');

      keyInputs()[0].dispatchEvent(new Event('blur'));
      await settle();
      expect(keyInputs()[0].value).toBe('A');
      expect(element.querySelector('.key-error')).toBeNull();
    });

    it('accepts a free key immediately', async () => {
      await typeKey(1, 'k');

      expect(game.state().players[1].buzzerKey).toBe('K');
      expect(element.querySelector('.key-error')).toBeNull();
    });

    it('asks before removing a player and keeps them when declined', async () => {
      confirm.mockResolvedValueOnce(false);
      removeButtons()[0].click();
      await settle();

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(confirm.mock.calls[0][0].title).toBe('Remove Ada?');
      expect(game.state().players.length).toBe(2);

      removeButtons()[0].click();
      await settle();
      await settle();
      expect(game.state().players.map(player => player.name)).toEqual(['Grace']);
    });
  });
});

describe('buzzKeyProblem', () => {
  it('explains each rejected key', () => {
    expect(buzzKeyProblem('', ['S'])).toContain('required');
    expect(buzzKeyProblem(' ', ['S'])).toContain('Space');
    expect(buzzKeyProblem('s', ['S'])).toContain('already');
    expect(buzzKeyProblem('k', ['S', ''])).toBeNull();
  });
});
