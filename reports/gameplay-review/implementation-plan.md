# Implementation plan: correctable, resumable game

Source review: `reports/gameplay-review/index.html`. Work is split into waves so that
engineers never edit the same files at the same time.

| Wave | Scope | Owns |
|---|---|---|
| 1 | Core state, ledger, undo, persistence, sync, buzzer, timer | `src/app/shared/**`, minimal call-site shims elsewhere |
| 2a | Host console UI | `src/app/host/**` |
| 2b | Audience board UI | `src/app/board/**` |
| 3 | E2E coverage, visual baselines, docs, full verify gate | `e2e/**`, `README.md`, `spec.md`, acceptance matrix |

Decisions fixed for all waves:

- The response timer never rules; it shows a countdown and flags expiry for the host.
- "Host opens buzzers manually" is a rule, default OFF, so the existing flow is unchanged.
- Round jumps keep per-round progress and ask for confirmation in the UI.
- Branding ("JEOPARDY!" wording, archive show titles) is NOT changed; it awaits an owner decision.

---

# Part 1 — Core contract (wave 1)

All paths are under `src/app/shared/` unless stated.

## 1. State model

New fields are plain arrays/records (JSON-safe). Existing `Set`/`Map` fields keep their types
so the UI compiles. `BroadcastChannel` structured-clones them; localStorage uses the tagged
replacer, moved from `SyncService` into `utils/state-serialization.ts`
(`serializeState`/`deserializeState`, also reviving `createdAt`).
`exportGameState`/`importGameState` switch to it.

```ts
type BoardRound = 'round1' | 'round2';
type Ruling = 'correct' | 'incorrect';

interface LedgerEntry {
  id: string; seq: number; at: number;        // epoch ms
  kind: 'clue' | 'final' | 'manual';
  playerId: string; delta: number;            // 0 allowed (no-penalty incorrect)
  reason: string;
  clueId?: string; round?: RoundType;
  ruling?: Ruling; basis?: number;            // clue value or wager used
  reversesEntryId?: string;                   // this entry cancels that one
}

interface ResponseTimerState {
  playerId: string; clueId: string;
  startedAt: number; durationMs: number;      // Date.now() based
  expired: boolean;
}

interface GameState {            // additions
  rev: number; updatedAt: number;             // +1 / stamped on every commit
  ledger: LedgerEntry[];                      // append-only
  usedClueIdsByRound: Record<BoardRound, string[]>;   // authoritative, play order
  /** @deprecated derived = current round's used ids */ usedClueIds: Set<string>;
  responseTimer: ResponseTimerState | null;
  winnerIds: string[];                        // co-champions; [] until shown
  /** @deprecated = winnerIds[0] ?? null */ winnerId: string | null;
}
interface ActiveClue { round: BoardRound; categoryId: string; responderId: string | null; }
// additions; responderId = DD responder, fixed at select
type FinalJeopardyPhase = 'intro' | /* existing five */;   // 'intro' = title card, category hidden
type FinalRevealStep = 'none' | 'response' | 'ruling' | 'score';
interface FinalJeopardyState { correctResponseRevealed: boolean; playerReveal: Record<string, FinalRevealStep>; }
interface GameRules { hostOpensBuzzers: boolean /*false*/; earlyBuzzLockoutMs: number /*250*/; }
```

- **Score invariant:** `players[i].score === sum(ledger deltas for that player)`, recomputed in
  one normalise step on every commit. `Player.score` is never written directly.
- **Undo: bounded snapshot stack (50 frames), held outside `GameState`.**

```ts
interface UndoFrame { label: string; at: number;
  state: Omit<GameState, 'gameSet' | 'ledger' | 'rules'>;
  ledgerLength: number;            // undo = truncate the ledger
  ledger?: LedgerEntry[]; }        // only for resetScores
```
  - Restore keeps the current `rules` and the current name/key/colour of surviving players.
  - A frame is never broadcast. No redo.
- **Persistence:** the host reads state from the existing key `jeopardy-authoritative-state`.
  Frames go to a new key `jeopardy-host-undo` as `{sessionId, rev, frames}`; on mismatch the
  game resumes with an empty stack.
- **Sync payload:** full `GameState` including the ledger.
- **Connection state** is not in `GameState`; it lives in `HostSessionService` signals.

**Dead rules:** `allowNegativeScores` and `buzzerTimeoutSeconds` are marked `@deprecated` and left
inert; the host wave deletes the controls. `getHighestBoardValue` reads the max clue value from
the current round in `gameSet` (rules as fallback); `round1Values`/`round2Values` are deprecated.

## 2. Service API

**New pure modules**
- `utils/ledger.ts`: `scoreOf`, `appendEntry`, `reverseEntry`,
  `effectiveRulings(ledger, clueId): {playerId, ruling, delta, entryId}[]`,
  `displayScore(state, playerId)` (hides `final` entries until that player's reveal is `'score'`
  or the phase is `complete`).
- `utils/game-transitions.ts`: one pure `(state, args, now) => GameState` per command.
- `utils/money.ts`: `formatMoney(n, {sign?: 'auto' | 'always'})` returning `-$1,200`, `$0`,
  `+$400`; plus standalone `MoneyPipe` (`money`) in `shared/pipes`.
- `utils/buzz-key.ts`: `resolveBuzzKey(event, keyMap): string | null`.
- `utils/game-helpers.ts`: NEW `getWinners(players): Player[]`, `isGameLive(state)`; CHANGED
  `isRoundComplete` uses the per-round list.

**GameStateService** (zero-arg constructor kept; ✔ = pushes an undo frame)

```ts
// signals
readonly state: Signal<GameState>; readonly canUndo: Signal<boolean>;
readonly undoLabel: Signal<string | null>; readonly readOnly: Signal<boolean>;
readonly buzzRejection: Signal<{playerId: string; reason: BuzzResult; at: number} | null>;

// NEW
setAuthority(mode: 'authoritative' | 'mirror' | 'suspended'): void;
setPersistence(store: {saveUndo(sessionId, rev, frames): void} | null): void;
restore(state: GameState, frames: UndoFrame[]): void;
undo(): boolean;
ruleCorrect(): void;      ✔  // +value or wager; control to responder; close as used
ruleIncorrect(): void;    ✔  // -value (or a 0 entry); DD closes; else lockout, reopen, or close if all out
closeClueNoResponse(): void; ✔
cancelActiveClue(opts?: {voidRulings?: boolean /*true*/}): void; ✔  // not marked used
returnClueToBoard(clueId: string, opts?: {voidRulings?: boolean /*true*/}): void; ✔
setClueRuling(clueId: string, playerId: string, ruling: Ruling | null): void; ✔ // flip, void, credit another
adjustScore(playerId: string, delta: number, note?: string): void; ✔
setDailyDoubleResponder(playerId: string): void; ✔
openBuzzers(): void;  releaseBuzz(): void;
registerBuzz(playerId: string, at: number, source: 'host' | 'board'): BuzzResult;
  // 'locked' | 'closed' | 'early' | 'early-locked' | 'locked-out' | 'already-locked' | 'unknown-player'
markResponseTimerExpired(clueId: string, playerId: string): void;  dismissResponseTimer(): void;
setFinalRuling(playerId: string, correct: boolean | null): void; ✔ // re-callable until 'complete'
setFinalReveal(playerId: string, step: FinalRevealStep): void;  revealFinalCorrectResponse(): void;
showWinner(): boolean; ✔  // every current player ruled → winnerIds, 'complete'
resetScores(): void; ✔    // clears ledger and Final data; keeps board progress
newGame(): void;          // same players and gameSet, scores 0, fresh board; clears the stack

// CHANGED (signatures unchanged)
initializeGame      // scores reset to 0 (BREAKING: they carried over); clears the stack
startRound ✔        // keeps per-round used lists; clears activeClue, buzz, dailyDoubleWager, timer
startFinalJeopardy ✔ // phase 'intro'; same clearing
selectClue ✔        // clears dailyDoubleWager; sets responderId; buzzerEnabled = !DD && !hostOpensBuzzers
setDailyDoubleWager ✔ // re-callable until ruled
setFinalWager ✔     // no-op once that player is ruled (clear the ruling first)
removePlayer ✔      // clears their buzz, lockout, timer, DD responder, Final map entries; ledger entries stay
addPlayer ✔, setControlPlayer ✔ (no longer changes the DD responder), transitionFinalPhase ✔
lockBuzz → registerBuzz;  adjudicateFinalResponse → setFinalRuling;  determineWinner → showWinner
clearActiveClue → close as used;  updatePlayerScore / setPlayerScore → ledger entry
// REMOVED: validateDailyDoubleWager, validateFinalWager (uncalled placeholders)
```

**BuzzerService**
- NEW `keyPress$: Observable<{key: string; playerId: string; at: number}>`: ungated, filtered.
  Ignores `event.repeat`; ctrl/alt/meta; targets that are input, textarea, select or
  contenteditable. Calls `preventDefault` only on an accepted mapped key.
- `getBuzzEvents()`, `enableBuzzer`, `disableBuzzer`, `lockBuzzer` kept but deprecated.
  Eligibility moves to `registerBuzz`.

**ResponseTimerService** (NEW)
- `remainingMs: Signal<number | null>`, `expired: Signal<boolean>`; 250 ms tick from
  `state.responseTimer`. Works on host and board.
- `start()` on the primary host arms the timeout that calls `markResponseTimerExpired`. It never rules.
- Starts on a successful standard-clue buzz when `responseTimeoutSeconds > 0`. Clears on a
  ruling, release or close. None for Daily Doubles.

**HostSessionService** (NEW; owns the wiring now in `host.component.ts` `ngOnInit`)

```ts
start(): Promise<void>;  stop(): void;
readonly role: Signal<'pending' | 'primary' | 'observer'>;
readonly resumeOffer: Signal<{savedAt: number; title: string; phase: GamePhase;
  players: {name: string; score: number}[]; playedCount: number} | null>;
resume(): void;  startFresh(): void;  takeOver(): Promise<void>;
readonly boardConnected: Signal<boolean>;  readonly boardCount: Signal<number>;
readonly isGameLive: Signal<boolean>;
```
- While `resumeOffer()` is non-null, authority is `'suspended'`: nothing is persisted or
  broadcast, and `BOARD_READY` is not answered. The UI must block with a modal.
- A snapshot is resumable if it has a `gameSet` or any player.
- Registers `beforeunload` (primary and live only).
- Injectable `HostLock`: Web Locks `jeopardy-host` with `ifAvailable`; takeover uses `steal`.
  Falls back to channel hello/claim when `navigator.locks` is missing.

**SyncService**
- NEW `sendHeartbeat`, `onBoardHeartbeat`, `sendBuzzKey(key, at)`, `onBuzzKey`,
  `sendHostMessage`, `onHostMessage`, `readPersistedState()`, `clearPersistedState()`, and an
  overridable `createChannel()` for tests.
- CHANGED `broadcastStateSync`: no-op unless authoritative; payload gains `hostId`.

**Guard:** `HostComponent` gains `canDeactivate()` returning `confirmDeactivation(isGameLive())`.

## 3. Sync protocol

| Message | Direction | Payload | Notes |
|---|---|---|---|
| `STATE_SYNC` | host → all | `{gameState, hostId}` | Receivers drop it if same `sessionId` and `rev` ≤ theirs |
| `BOARD_HEARTBEAT` | board → host | `{boardInstanceId, at, rev, visible}` | Every 2 s; connected = seen within 5 s |
| `BOARD_CLOSING` | board → host | `{boardInstanceId}` | On `pagehide` |
| `HOST_HEARTBEAT` | host → all | `{hostId, rev, at}` | Every 2 s |
| `BUZZ_KEY` | board → host | `{key, at}` | Host re-resolves the key against its own players |
| `HOST_HELLO` / `HOST_CLAIM` | host ↔ host | `{hostId}` | `CLAIM` on becoming primary and on takeover |

**The board must** treat `STATE_SYNC` as the only state source (delete the incremental patch
handlers, keep `ROUND_CHANGED` only for the splash); send heartbeat and closing messages; forward
`BuzzerService.keyPress$` through `sendBuzzKey`; send `BOARD_READY` when the host heartbeat `rev`
differs from its own; show "waiting for host" after 5 s without a host heartbeat; render `intro`
with no category. Legacy incremental events are still emitted until the board wave lands.

## 4. Behavioural rules

- **Undo after Correct on a Daily Double:** clue open again and not used; wager, responder and
  prior control restored; ledger truncated.
- **Undo generally:** a buzz is not a frame, but frames capture buzz state. Undoing a ruling
  returns to "that player holds the buzz". No audio, no `ROUND_CHANGED`.
- **Flip a ruling later (`setClueRuling`):** appends a reversal plus a new entry using the
  original `basis` and the current `wrongAnswerSubtractsValue`. Control does not move. Used state,
  lockouts and other entries untouched. Works on the active clue too.
- **Void:** `setClueRuling(…, null)` appends a reversal only.
- **Return clue to board:** removed from its round's used list; rulings voided by default;
  control unchanged; stays a Daily Double. Refused if the clue is active.
- **Cancel clue:** closes without marking used; voids rulings made during this opening; clears
  wager, lockouts and timer; control unchanged.
- **Undo across a round boundary:** restores round, phase and Final state. Board gets
  `STATE_SYNC` only, so no splash.
- **Tie:** `winnerIds` holds every top scorer.
- **Player removal:** winner readiness compares ids of current players, not counts. Undo
  restores the player and their score.
- **Early buzz (`hostOpensBuzzers` on):** a press before open returns `'early'` and locks that
  player for `earlyBuzzLockoutMs` (transient, not in state). Buzzers reopen automatically after
  an Incorrect.

## 5. Unit tests required

- `utils/ledger.spec.ts`, `utils/money.spec.ts`, `utils/buzz-key.spec.ts`,
  `utils/state-serialization.spec.ts`.
- `services/game-state.service.spec.ts`: score matches ledger after every command; undo Correct
  reopens clue with lockouts and control; undo DD Correct restores wager; undo Incorrect restores
  held buzz; undo keeps renamed player and current rules; stack bounded at 50; flip later does not
  move control; void; credit another player; cancel does not mark used (standard, DD before and
  after wager); return to board voids rulings; round re-entry keeps used clues; `startRound` and
  `startFinalJeopardy` clear clue, buzz and wager; DD wager editable before ruling;
  `setControlPlayer` does not move the responder; Final starts at `intro`; Final ruling
  changeable, re-scores once; Final wager locked after ruling; tie yields co-champions; remove
  player mid-adjudication still allows winner; removing the buzzed player clears the buzz;
  `resetScores` is undoable; `newGame` zeroes scores; `initializeGame` resets scores;
  `registerBuzz` results incl. early lockout; timer set on buzz, expiry flags without scoring;
  mirror mode ignores mutators; suspended mode does not broadcast.
- `services/response-timer.service.spec.ts`, `services/sync.service.spec.ts`,
  `services/host-session.service.spec.ts` (offer when snapshot exists; nothing written before a
  choice; resume restores state and undo; fresh clears keys; second host is observer; takeover
  demotes the first; board connected flips after 5 s; `beforeunload` only when live).

## 6. Order inside wave 1 (each step leaves build and unit tests green)

1. Money, buzz-key and serialization utils with specs; `SyncService` uses the shared serializer.
2. Model additions and `ledger.ts`; commit/normalise pipeline; legacy score methods write the
   ledger. Patch the `GameRules` literals in `host/components/game-rules` to spread defaults.
3. Per-round used lists, round and Final clearing, `intro` phase. Shim: one `intro` title branch
   in the board Final display and a reveal step in the host Final component.
4. Undo stack; ruling commands. Rewire `markCorrect`/`markIncorrect`/`skipClue` in
   `score-adjudication.component.ts` to the service.
5. `setClueRuling`, `returnClueToBoard`, `cancelActiveClue`, `adjustScore`, DD responder.
6. Final rulings, winners, removal, `resetScores`, `newGame`.
7. Buzzer filters, `registerBuzz`, `hostOpensBuzzers`. Timer state and `ResponseTimerService`;
   delete the auto-Incorrect timeout from the component.
8. Sync messages; `HostSessionService`. `host.component.ts` calls `start()`, adds
   `canDeactivate`, and uses a temporary `window.confirm` for the resume offer.

**Existing tests expected to change:** the Final "scores once" unit test (seed with
`adjustScore`); `e2e/adjudication.spec.ts` auto-Incorrect expectation; Final category timing in
`e2e/final-jeopardy.spec.ts`, `e2e/visual.spec.ts`, `e2e/full-episode.spec.ts`.

## 7. Risks and defaults

- Web Locks needs a secure context: channel fallback behind `HostLock`.
- localStorage quota with data-URI media: catch and surface a `persistenceFailed` signal.
- Final wager above a score lowered by a later correction: scoring uses the stored wager; host UI warns.
- Answers still travel to the board and sit in localStorage: unchanged, out of scope.

---

# Part 2 — Host UI plan (wave 2a)

See `plan-part2-host.md` (two parallel packages: A shell and live play; B Final, setup, styling).

# Part 3 — Board UI plan (wave 2b)

See `plan-part3-board.md`.

# Part 4 — Verification (wave 3)

- Update e2e specs for the intentional changes listed in Parts 2 and 3; add scenarios for
  undo, ruling flip, manual adjust, cancel clue, return clue, wager edit, host reload resume,
  second host tab, typing-does-not-buzz, timer expiry, round-jump guard, Final corrections, tie.
- Inspect actual / expected / diff for every changed visual baseline before updating it, and
  record why each change is intentional.
- Run `npm run verify` (quick gate, e2e, receipt). Update README operator instructions,
  `spec.md` timer wording and the acceptance matrix to match the implemented behaviour.
