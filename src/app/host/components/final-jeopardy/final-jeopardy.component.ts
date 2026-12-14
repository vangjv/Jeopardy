import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { GameStateService } from '../../../shared/services/game-state.service';
import { FinalRevealStep } from '../../../shared/models/game-state.model';
import { Player } from '../../../shared/models/player.model';
import { MoneyPipe } from '../../../shared/pipes/money.pipe';
import { getWinners } from '../../../shared/utils/game-helpers';
import { formatMoney } from '../../../shared/utils/money';
import { allPlayersRuled } from '../../../shared/utils/game-transitions';

/** Host-facing stage of Final Jeopardy (the six core phases plus the winner card). */
export type FinalStage =
  | 'intro'
  | 'category'
  | 'wagers'
  | 'clue'
  | 'responses'
  | 'reveal'
  | 'winner';

interface StageDefinition {
  id: FinalStage;
  label: string;
}

/** One contestant's row in the Final workspace. */
export interface FinalRow {
  player: Player;
  /** Score before any Final ruling is applied. */
  baseScore: number;
  wagerDraft: string;
  /** Parsed draft; null when empty or invalid. */
  wager: number | null;
  wagerError: string | null;
  wagerWarning: string | null;
  wagerLocked: boolean;
  responseDraft: string;
  ruling: boolean | null;
  revealStep: FinalRevealStep;
  nextReveal: FinalRevealStep | null;
  nextRevealLabel: string;
  canRevealNext: boolean;
  /** Final score once ruled; null before. */
  result: number | null;
  ifCorrect: number | null;
  ifIncorrect: number | null;
}

const STAGES: StageDefinition[] = [
  { id: 'intro', label: 'Intro' },
  { id: 'category', label: 'Category' },
  { id: 'wagers', label: 'Wagers' },
  { id: 'clue', label: 'Clue' },
  { id: 'responses', label: 'Responses' },
  { id: 'reveal', label: 'Reveal' },
  { id: 'winner', label: 'Winner' },
];

const REVEAL_ORDER: FinalRevealStep[] = ['none', 'response', 'ruling', 'score'];

const REVEAL_STATUS: Record<FinalRevealStep, string> = {
  none: 'Board shows: name only',
  response: 'Board shows: response',
  ruling: 'Board shows: ruling',
  score: 'Board shows: final score',
};

/** How long after the last keystroke a typed Final response is stored. */
export const RESPONSE_AUTOSAVE_MS = 300;

/** Parse a wager field. Returns the whole-dollar amount, or null when empty or invalid. */
export function parseFinalWager(draft: string): { value: number | null; error: string | null } {
  const text = draft.trim();
  if (text === '') {
    return { value: null, error: null };
  }
  if (!/^\d+$/.test(text)) {
    return { value: null, error: 'Whole dollars, 0 or more' };
  }
  return { value: Number(text), error: null };
}

/** "Al", "Al and CJ", "Al, CJ and Priyanka". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) {
    return names[0] ?? '';
  }
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * Final Jeopardy workspace: one stage button and one row per contestant.
 * Self-contained (no inputs or outputs) and registers no global key listeners.
 */
@Component({
  selector: 'app-final-jeopardy',
  standalone: true,
  imports: [MatButtonModule, MatIconModule, MoneyPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './final-jeopardy.component.html',
  styleUrl: './final-jeopardy.component.scss',
})
export class FinalJeopardyComponent implements OnDestroy {
  private readonly game = inject(GameStateService);
  /** Pending "store the typed response" timers, per player. */
  private readonly responseTimers = new Map<string, ReturnType<typeof setTimeout>>();

  protected readonly stages = STAGES;
  protected readonly state = this.game.state;
  protected readonly final = computed(() => this.state().finalJeopardyState);

  private readonly wagerDrafts = signal<Record<string, string>>({});
  private readonly responseDrafts = signal<Record<string, string>>({});
  /** Last stored value seen per player, so drafts follow undo and remote changes only. */
  private readonly seenWagers = new Map<string, number | undefined>();
  private readonly seenResponses = new Map<string, string | undefined>();

  protected readonly stage = computed<FinalStage>(() => {
    const state = this.state();
    if (state.phase === 'complete') {
      return 'winner';
    }
    switch (state.finalJeopardyState?.phase) {
      case 'category-reveal':
        return 'category';
      case 'wager-collection':
        return 'wagers';
      case 'clue-reveal':
        return 'clue';
      case 'response-collection':
        return 'responses';
      case 'adjudication':
        return 'reveal';
      default:
        return 'intro';
    }
  });

  protected readonly stageIndex = computed(() =>
    STAGES.findIndex(stage => stage.id === this.stage()),
  );

  protected readonly category = computed(
    () => this.state().gameSet?.final?.category?.title ?? '',
  );
  protected readonly clueText = computed(
    () => this.state().gameSet?.final?.category?.clue?.clueText ?? '',
  );
  protected readonly correctResponse = computed(
    () => this.state().gameSet?.final?.category?.clue?.correctResponse ?? '',
  );

  protected readonly rows = computed<FinalRow[]>(() => {
    const state = this.state();
    const final = state.finalJeopardyState;
    const wagerDrafts = this.wagerDrafts();
    const responseDrafts = this.responseDrafts();

    return state.players.map(player => {
      let baseScore = 0;
      for (const entry of state.ledger) {
        if (entry.playerId === player.id && entry.kind !== 'final') {
          baseScore += entry.delta;
        }
      }

      const storedWager = final?.wagers.get(player.id);
      const ruling = final?.adjudications.get(player.id) ?? null;
      const wagerLocked = ruling !== null;
      const wagerDraft = wagerLocked
        ? String(storedWager ?? 0)
        : (wagerDrafts[player.id] ??
          (storedWager === undefined ? (baseScore <= 0 ? '0' : '') : String(storedWager)));
      const parsed = parseFinalWager(wagerDraft);
      const limit = Math.max(0, baseScore);
      const overLimit = parsed.value !== null && parsed.value > limit;
      // While wagers are being collected an over-limit wager is an error that
      // blocks Confirm Wagers. Later it can only mean a correction lowered the
      // score after the wagers were confirmed: that stays a warning.
      const collecting = this.stage() === 'wagers';
      const wagerError =
        parsed.error ??
        (overLimit && collecting ? `Maximum wager is ${this.money(limit)}` : null);
      const wagerWarning =
        overLimit && !collecting ? `Wager exceeds score (${this.money(baseScore)})` : null;

      const responseDraft = responseDrafts[player.id] ?? final?.responses.get(player.id) ?? '';
      const revealStep = final?.playerReveal?.[player.id] ?? 'none';
      // The board only shows a written response when the display rule allows it, so the
      // 'response' step is skipped when it would change nothing on screen.
      const boardShowsResponse = state.rules.showResponsesOnBoard && responseDraft.trim() !== '';
      let nextReveal = REVEAL_ORDER[REVEAL_ORDER.indexOf(revealStep) + 1] ?? null;
      if (nextReveal === 'response' && !boardShowsResponse) {
        nextReveal = 'ruling';
      }
      const canRevealNext =
        nextReveal !== null && (nextReveal === 'response' || ruling !== null);

      return {
        player,
        baseScore,
        wagerDraft,
        wager: parsed.value,
        wagerError,
        wagerWarning,
        wagerLocked,
        responseDraft,
        ruling,
        revealStep,
        nextReveal,
        nextRevealLabel: nextReveal ? `Reveal ${nextReveal}` : 'Revealed',
        canRevealNext,
        result: ruling === null ? null : player.score,
        ifCorrect: ruling === null && parsed.value !== null ? baseScore + parsed.value : null,
        ifIncorrect: ruling === null && parsed.value !== null ? baseScore - parsed.value : null,
      };
    });
  });

  protected readonly wagersReady = computed(
    () =>
      this.rows().length > 0 &&
      this.rows().every(row => row.wager !== null && row.wagerError === null),
  );
  protected readonly allRuled = computed(() => allPlayersRuled(this.state()));
  protected readonly correctResponseOnBoard = computed(
    () => this.final()?.correctResponseRevealed ?? false,
  );

  /** "Tie: Al and CJ" / "Leader: Al" once every contestant is ruled. */
  protected readonly outcome = computed<{ tie: boolean; text: string } | null>(() => {
    const state = this.state();
    if (state.phase === 'complete') {
      const winners = state.players.filter(player => state.winnerIds.includes(player.id));
      if (winners.length === 0) {
        return null;
      }
      const names = joinNames(winners.map(player => player.name));
      const score = this.money(winners[0].score);
      return winners.length > 1
        ? { tie: true, text: `Tie: ${names} are co-champions with ${score}` }
        : { tie: false, text: `Champion: ${names} with ${score}` };
    }
    if (!this.allRuled()) {
      return null;
    }
    const winners = getWinners(state.players);
    const names = joinNames(winners.map(player => player.name));
    const score = this.money(winners[0]?.score ?? 0);
    return winners.length > 1
      ? { tie: true, text: `Tie: ${names} at ${score} — the board will show co-champions` }
      : { tie: false, text: `Winner will be ${names} with ${score}` };
  });

  protected readonly stageHint = computed(() => {
    switch (this.stage()) {
      case 'intro':
        return 'The board shows the Final Jeopardy title. The category is still hidden.';
      case 'category':
        return 'The category is on the board. Open wagers when contestants are ready.';
      case 'wagers':
        if (this.rows().some(row => row.wagerError !== null && row.wager !== null)) {
          return 'A wager is above that contestant\'s score. Lower it to confirm.';
        }
        return this.wagersReady()
          ? 'Every wager is entered. Confirm to lock them on the board.'
          : 'Enter a wager for every contestant, then confirm.';
      case 'clue':
        return 'Wagers are locked on the board. Reveal the clue to start the response period.';
      case 'responses':
        return 'The clue is on the board. Type each written response, then confirm.';
      case 'reveal':
        return this.allRuled()
          ? 'Reveal each contestant on the board, then show the winner.'
          : 'Rule each response. Use the reveal buttons to show results on the board one step at a time.';
      case 'winner':
        return 'The winner is on the board. Use Undo to return to the reveal.';
    }
  });

  constructor() {
    // Drafts are local so typing is never overwritten by unrelated state emissions; they are
    // replaced only when the stored value itself changes (undo, reset, another host).
    effect(() => {
      const final = this.final();
      const players = this.state().players;
      untracked(() => {
        let wagers = this.wagerDrafts();
        let responses = this.responseDrafts();
        for (const player of players) {
          const storedWager = final?.wagers.get(player.id);
          if (this.seenWagers.has(player.id) && this.seenWagers.get(player.id) !== storedWager) {
            wagers = { ...wagers, [player.id]: storedWager === undefined ? '' : String(storedWager) };
          }
          this.seenWagers.set(player.id, storedWager);

          const storedResponse = final?.responses.get(player.id);
          if (
            this.seenResponses.has(player.id) &&
            this.seenResponses.get(player.id) !== storedResponse
          ) {
            responses = { ...responses, [player.id]: storedResponse ?? '' };
          }
          this.seenResponses.set(player.id, storedResponse);
        }
        if (wagers !== this.wagerDrafts()) {
          this.wagerDrafts.set(wagers);
        }
        if (responses !== this.responseDrafts()) {
          this.responseDrafts.set(responses);
        }
      });
    });
  }

  // ---------- stage flags ----------

  protected stageState(index: number): 'done' | 'current' | 'upcoming' {
    const current = this.stageIndex();
    if (index < current) {
      return 'done';
    }
    return index === current ? 'current' : 'upcoming';
  }

  protected wagersEditable(): boolean {
    const stage = this.stage();
    return stage !== 'intro' && stage !== 'category' && stage !== 'winner';
  }

  protected responsesEditable(): boolean {
    const stage = this.stage();
    return stage === 'responses' || stage === 'reveal';
  }

  protected rulingEnabled(): boolean {
    return this.stage() === 'reveal';
  }

  protected revealStatus(step: FinalRevealStep): string {
    return REVEAL_STATUS[step];
  }

  // ---------- stage actions ----------

  protected startFinalJeopardy(): void {
    this.game.startFinalJeopardy();
  }

  protected revealCategory(): void {
    this.game.transitionFinalPhase('category-reveal');
  }

  protected openWagers(): void {
    this.game.transitionFinalPhase('wager-collection');
  }

  protected confirmWagers(): void {
    if (!this.wagersReady()) {
      return;
    }
    const rows = this.rows();
    this.game.transaction('Confirm Final wagers', () => {
      for (const row of rows) {
        if (!row.wagerLocked && row.wager !== null) {
          this.game.setFinalWager(row.player.id, row.wager);
        }
      }
      this.game.transitionFinalPhase('clue-reveal');
    });
  }

  protected revealClue(): void {
    this.game.transitionFinalPhase('response-collection');
  }

  protected confirmResponses(): void {
    const rows = this.rows();
    this.game.transaction('Confirm Final responses', () => {
      for (const row of rows) {
        this.game.setFinalResponse(row.player.id, row.responseDraft.trim());
      }
      this.game.transitionFinalPhase('adjudication');
    });
  }

  protected showCorrectResponse(): void {
    this.game.revealFinalCorrectResponse();
  }

  protected showWinner(): void {
    this.game.showWinner();
  }

  // ---------- row actions ----------

  protected onWagerInput(playerId: string, value: string): void {
    this.wagerDrafts.update(drafts => ({ ...drafts, [playerId]: value }));
  }

  /** Blur or Enter: store a valid wager so the amount on screen is the amount scored. */
  protected commitWager(row: FinalRow): void {
    const current = this.rows().find(candidate => candidate.player.id === row.player.id);
    if (!current || current.wagerLocked || current.wager === null || current.wagerError !== null) {
      return;
    }
    this.game.setFinalWager(current.player.id, current.wager);
  }

  /**
   * Typing is stored shortly after the operator pauses (not only on blur), so a
   * host reload mid-entry keeps the response. It is not an undo step.
   */
  protected onResponseInput(playerId: string, value: string): void {
    this.responseDrafts.update(drafts => ({ ...drafts, [playerId]: value }));
    this.clearResponseTimer(playerId);
    this.responseTimers.set(
      playerId,
      setTimeout(() => {
        this.responseTimers.delete(playerId);
        const draft = this.responseDrafts()[playerId];
        if (draft !== undefined && this.responsesEditable()) {
          this.game.setFinalResponse(playerId, draft);
        }
      }, RESPONSE_AUTOSAVE_MS),
    );
  }

  ngOnDestroy(): void {
    for (const timer of this.responseTimers.values()) {
      clearTimeout(timer);
    }
    this.responseTimers.clear();
  }

  private clearResponseTimer(playerId: string): void {
    const timer = this.responseTimers.get(playerId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.responseTimers.delete(playerId);
    }
  }

  protected commitResponse(row: FinalRow): void {
    this.clearResponseTimer(row.player.id);
    const current = this.rows().find(candidate => candidate.player.id === row.player.id);
    if (current) {
      this.game.setFinalResponse(current.player.id, current.responseDraft.trim());
    }
  }

  /** Rule, flip or (when the active ruling is passed as null) clear one contestant. */
  protected rule(row: FinalRow, correct: boolean | null): void {
    if (!this.rulingEnabled()) {
      return;
    }
    const current = this.rows().find(candidate => candidate.player.id === row.player.id);
    if (!current || current.ruling === correct) {
      return;
    }
    const name = current.player.name;
    const label =
      correct === null
        ? `Clear Final ruling – ${name}`
        : `Final ${correct ? 'correct' : 'incorrect'} – ${name}`;
    this.game.transaction(label, () => {
      // Pending edits are stored first so the ruling scores what the host sees.
      if (!current.wagerLocked && current.wager !== null) {
        this.game.setFinalWager(current.player.id, current.wager);
      }
      this.game.setFinalResponse(current.player.id, current.responseDraft.trim());
      this.game.setFinalRuling(current.player.id, correct);
    });
  }

  protected revealNext(row: FinalRow): void {
    const current = this.rows().find(candidate => candidate.player.id === row.player.id);
    if (!current || !current.nextReveal || !current.canRevealNext || !this.rulingEnabled()) {
      return;
    }
    this.game.setFinalResponse(current.player.id, current.responseDraft.trim());
    this.game.setFinalReveal(current.player.id, current.nextReveal);
  }

  protected hideReveal(row: FinalRow): void {
    this.game.setFinalReveal(row.player.id, 'none');
  }

  private money(amount: number): string {
    return formatMoney(amount);
  }
}
