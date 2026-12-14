import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDividerModule } from '@angular/material/divider';
import { MatExpansionModule } from '@angular/material/expansion';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { GameStateService } from '../../../shared/services/game-state.service';
import { DEFAULT_GAME_RULES, GameRules } from '../../../shared/models/game-state.model';

/** The rules this panel edits. Deprecated, inert rules are deliberately not offered. */
export type EditableRules = Pick<
  GameRules,
  | 'wrongAnswerSubtractsValue'
  | 'lockoutWrongResponder'
  | 'hostOpensBuzzers'
  | 'responseTimeoutSeconds'
  | 'showCorrectResponseOnBoard'
  | 'showWagersOnBoard'
  | 'showResponsesOnBoard'
>;

export type ToggleRule = Exclude<keyof EditableRules, 'responseTimeoutSeconds'>;

const EDITABLE_KEYS: (keyof EditableRules)[] = [
  'wrongAnswerSubtractsValue',
  'lockoutWrongResponder',
  'hostOpensBuzzers',
  'responseTimeoutSeconds',
  'showCorrectResponseOnBoard',
  'showWagersOnBoard',
  'showResponsesOnBoard',
];

const STORAGE_KEY = 'jeopardy-game-rules';

export function pickEditableRules(rules: Partial<GameRules>): EditableRules {
  const source = { ...DEFAULT_GAME_RULES, ...rules };
  return {
    wrongAnswerSubtractsValue: source.wrongAnswerSubtractsValue,
    lockoutWrongResponder: source.lockoutWrongResponder,
    hostOpensBuzzers: source.hostOpensBuzzers,
    responseTimeoutSeconds: source.responseTimeoutSeconds,
    showCorrectResponseOnBoard: source.showCorrectResponseOnBoard,
    showWagersOnBoard: source.showWagersOnBoard,
    showResponsesOnBoard: source.showResponsesOnBoard,
  };
}

function sameRules(a: EditableRules, b: EditableRules): boolean {
  return EDITABLE_KEYS.every(key => a[key] === b[key]);
}

/**
 * Parse the response-timeout field. Empty or 0 means "no countdown" (null); anything that is
 * not a whole number of seconds from 0 to 600 is an error.
 */
export function parseTimeout(text: string): { value: number | null; error: string | null } {
  const trimmed = text.trim();
  if (trimmed === '') {
    return { value: null, error: null };
  }
  if (!/^\d+$/.test(trimmed)) {
    return { value: null, error: 'Enter whole seconds, or leave empty for no countdown' };
  }
  const seconds = Number(trimmed);
  if (seconds > 600) {
    return { value: null, error: 'Enter 600 seconds or less' };
  }
  return { value: seconds === 0 ? null : seconds, error: null };
}

@Component({
  selector: 'app-game-rules',
  standalone: true,
  imports: [
    MatButtonModule,
    MatDividerModule,
    MatExpansionModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSlideToggleModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './game-rules.component.html',
  styleUrl: './game-rules.component.scss',
})
export class GameRulesComponent {
  private readonly game = inject(GameStateService);

  /** Rules currently in force (as last seen in game state). */
  private readonly applied = signal<EditableRules>(pickEditableRules(this.game.state().rules));
  /** Local draft: unrelated state emissions (a buzz, a score) never overwrite it. */
  protected readonly draft = signal<EditableRules>(this.applied());
  protected readonly timeoutText = signal(this.timeoutToText(this.applied()));

  protected readonly timeout = computed(() => parseTimeout(this.timeoutText()));
  protected readonly dirty = computed(
    () =>
      this.timeout().error !== null ||
      !sameRules({ ...this.draft(), responseTimeoutSeconds: this.timeout().value }, this.applied()),
  );
  protected readonly canApply = computed(() => this.timeout().error === null);

  constructor() {
    this.loadSavedRules();

    // Follow rule changes made elsewhere (resume, another host) unless there are unsaved edits.
    effect(() => {
      const incoming = pickEditableRules(this.game.state().rules);
      untracked(() => {
        if (sameRules(incoming, this.applied())) {
          return;
        }
        const hadEdits = this.dirty();
        this.applied.set(incoming);
        if (!hadEdits) {
          this.setDraft(incoming);
        }
      });
    });
  }

  protected setToggle(key: ToggleRule, value: boolean): void {
    this.draft.update(draft => ({ ...draft, [key]: value }));
  }

  protected onTimeoutInput(text: string): void {
    this.timeoutText.set(text);
  }

  /** Apply the draft to the game and remember it for the next session. */
  applyRules(): void {
    const timeout = this.timeout();
    if (timeout.error !== null) {
      return;
    }
    const rules: EditableRules = { ...this.draft(), responseTimeoutSeconds: timeout.value };
    this.applied.set(rules);
    this.setDraft(rules);
    this.game.updateRules(rules);
    this.saveRules(rules);
  }

  resetToDefaults(): void {
    this.setDraft(pickEditableRules(DEFAULT_GAME_RULES));
    this.applyRules();
  }

  protected discardEdits(): void {
    this.setDraft(this.applied());
  }

  private setDraft(rules: EditableRules): void {
    this.draft.set(rules);
    this.timeoutText.set(this.timeoutToText(rules));
  }

  private timeoutToText(rules: EditableRules): string {
    return rules.responseTimeoutSeconds === null ? '' : String(rules.responseTimeoutSeconds);
  }

  private saveRules(rules: EditableRules): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(rules));
    } catch (error) {
      console.error('Failed to save rules to localStorage:', error);
    }
  }

  /** Rules saved by an earlier session become this session's starting rules. */
  private loadSavedRules(): void {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (!saved) {
        return;
      }
      const parsed: unknown = JSON.parse(saved);
      if (parsed === null || typeof parsed !== 'object') {
        return;
      }
      const merged = pickEditableRules({
        ...this.game.state().rules,
        ...this.sanitize(parsed as Record<string, unknown>),
      });
      if (!sameRules(merged, this.applied())) {
        this.game.updateRules(merged);
      }
      // In a read-only window the update is ignored; show what is actually in force.
      const inForce = pickEditableRules(this.game.state().rules);
      this.applied.set(inForce);
      this.setDraft(inForce);
    } catch (error) {
      console.error('Failed to load rules from localStorage:', error);
    }
  }

  /** Keep only well-typed editable keys from stored JSON (older saves carry dead rules). */
  private sanitize(saved: Record<string, unknown>): Partial<EditableRules> {
    const clean: Partial<EditableRules> = {};
    for (const key of EDITABLE_KEYS) {
      const value = saved[key];
      if (key === 'responseTimeoutSeconds') {
        if (value === null || (typeof value === 'number' && Number.isInteger(value) && value > 0)) {
          clean.responseTimeoutSeconds = value;
        }
      } else if (typeof value === 'boolean') {
        clean[key] = value;
      }
    }
    return clean;
  }
}
