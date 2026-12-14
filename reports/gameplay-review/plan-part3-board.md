# Part 3 — Board UI plan (wave 2b)

Owns `src/app/board/**` only. Built on the Part 1 contract in `implementation-plan.md`. The app
is zoneless (`provideZonelessChangeDetection`): all view state must be signals or `computed`.

Decisions: branding wording is unchanged. Final reveal respects the existing
`showWagersOnBoard` / `showResponsesOnBoard` rules (defaults unchanged).
"Show Correct Response on Board" for standard clues is driven by the existing
`revealCorrectResponse()` state if wave 1 exposes it on the active clue; otherwise skip it.

## 1. Target layout per state

Fixed 1920x1080 stage with three rows: main (1fr), status rail (88 px in clue states, 0
otherwise), score strip (108 px, always present).

```
GRID                                   CLUE + BUZZ
+------------------------------+       +------------------------------+
| CAT | CAT | CAT | CAT |CAT|CAT|      | +--------------------------+ |
| $200| ... six equal columns   |      | | CATEGORY          $400   | |
| ...   five rows               |      | |   clue text (auto-fit)   | |
| (all used: "Round complete"   |      | |   [media]                | |
|  plate over the dimmed grid)  |      | +--------------------------+ |
+------------------------------+       | rail: (bell) AL  [countdown] |
| Al CONTROL | Priyanka | C-J   |      | [Al BUZZ] | Pri OUT | C-J    |
+------------------------------+       +------------------------------+

DAILY DOUBLE (wager pending)           FINAL, per-player reveal
+------------------------------+       +------------------------------+
| +--------------------------+ |       | CATEGORY   clue text (small) |
| |      DAILY DOUBLE!       | |       | [Correct response: only when |
| |         SCIENCE          | |       |  correctResponseRevealed]    |
| |   WAGERING: AL  $1,200   | |       | +-------+ +-------+ +------+ |
| |    Awaiting wager...     | |       | | AL    | | PRI   | | C-J  | |
| |   (no dollar figure)     | |       | | resp. | | resp. | |      | |
| +--------------------------+ |       | | (x)INC| |       | |      | |
| rail: empty                  |       | | -$5,000 Final Score        | |
| Al | Priyanka | C-J          |       | +-------+ +-------+ +------+ |
+------------------------------+       | strip: displayScore (no leak)|
                                       +------------------------------+
WINNER / TIE
+------------------------------+
| | (trophy svg)             | |
| | CHAMPION / CO-CHAMPIONS  | |
| | NAME $19,000 [NAME $..]  | |
| | runners-up: Pri $0 · Al  | |
| strip: winners highlighted   |
+------------------------------+
```

## 2. Component change list

**`board.component.{ts,html,scss}`**
- Root becomes `.board-container > .board-stage` (CSS grid as above). `app-score-display` moves
  outside the `@if` chain. The grid stays unmounted while a clue is up, because e2e
  `getByText('World Geography')` must match once.
- Views derived by `computed` from `state()`: `!gameSet` → `app-board-title-card`;
  `winnerIds.length` or Final → Final display; `activeClue` → clue display; otherwise → grid.
- Sync: `setAuthority('mirror')`. Delete `applyPatch` and every incremental handler
  (`onBuzzEnabled/Locked/Reset`, `onClueSelected/Cleared`, `onDailyDoubleWager`,
  `onScoresUpdated`, `onFinalPhaseChanged`, `onWinnerAnnounced`). Keep `onStateSync` and
  `onRoundChanged` (splash only).
- Heartbeat: `sendHeartbeat({boardInstanceId, at, rev, visible})` on init, every 2 s and on
  `visibilitychange`. `pagehide` sends `BOARD_CLOSING`.
- Host liveness: record `lastHostSeen` on host heartbeat or `STATE_SYNC`. A 1 s tick sets
  `hostLost = now - lastHostSeen > 5000`. If the heartbeat `rev` differs from the local one, call
  `requestStateSync` (throttled to 1/s).
- Buzz forwarding: `buzzer.keyPress$` → `sync.sendBuzzKey(key, at)`. The board never calls
  `registerBuzz`.
- Splash: shown for `round1`/`round2` only, and only when a `gameSet` exists. Store the timer
  handle; an `effect` dismisses the splash as soon as `activeClue` is set. Final gets no overlay:
  the state-driven `intro` card is the Final splash.
- Chrome: stage scale signal (section 4); `idle` signal (true until the first `mousemove`, then
  again after 3 s) drives `cursor: none` and hides the fullscreen button.
- `hostLost` with a game loaded shows a corner chip `.host-wait-chip` "Waiting for host…" with
  `aria-live="polite"` and NO `role="status"`. The last state stays on screen.
- SCSS: board tokens as custom properties on `.board-stage` (surfaces, gold, card border,
  `--dur-in: 320ms`). `@media (prefers-reduced-motion: reduce)` sets `--dur-in: 0ms`. No
  `position: fixed` and no `vw`/`vh` beneath the stage.

**`score-display`**
- Scores via `displayScore(state, id) | money`.
- `.player-name` holds only the name, with `appFitText` in line mode. `CONTROL` and the new
  `BUZZ`/`OUT` tags move to a sibling `.podium-tags` (still inside `.player-score`).
- Classes: `.control`, `.locked-out` (dimmed, SVG no-entry plus the word "OUT"), new `.buzzed`
  (`lockedPlayerId`), `.responder` (`activeClue.responderId` on a Daily Double), `.winner`.
- Score colours: white for positive and zero; salmon plus the minus sign for negative. Red and
  green are reserved for rulings. Remove the pulse loop and the emoji.

**`buzz-indicator`** (now renders inside the rail)
- `.buzz-indicator` exists only while `buzzLocked && lockedPlayerId`; keeps the child
  `.player-name`; SVG bell.
- "BUZZERS OPEN" cue `.buzzers-open` when `rules.hostOpensBuzzers && buzzerEnabled && !buzzLocked`.
- `.response-countdown` when `responseTimer` is set: a CSS-animated bar, duration `durationMs`,
  negative `animation-delay` from `startedAt`; `ResponseTimerService.expired()` adds `.expired`.
  No ticking digits, no verdict text. Stepped rather than removed under reduced motion.
- The rail wrapper is persistent with `aria-live="assertive"`. Delete `.lockout-indicator`.

**`clue-board`**
- `.category-header` gets `appFitText` (18–40 px). Values via `money` (`$1,000`).
- Used cells come from `usedClueIdsByRound[currentRound]`.
- `.round-complete` plate inside `.clue-board` when `isRoundComplete` (grid stays mounted).

**`clue-display`**
- The card fills the main row: header line (`.category`, `.value`), then `.clue-text` as a
  definite-size box (`flex: 1 1 0; min-height: 0`) with `appFitText` (30–84 px) and
  `aria-live="polite"`. Media sits below with a capped height.
- Daily Double: `.dd-responder` shows "WAGERING: name · displayScore" from
  `activeClue.responderId`. `.value` is omitted unless
  `dailyDoubleWager !== null && rules.showWagersOnBoard`. "Awaiting wager..." kept verbatim.
- Remove the pulse loop and the dead `showResponse` branch.

**`final-jeopardy-display`** (convert to signal `input()` and `computed`)
- Drop the `font-family` override; reuse the clue-card treatment.

| State | Board shows |
|---|---|
| `intro` | Title only |
| `category-reveal` | Title + `.category-name` |
| `wager-collection` | + "Make your wagers..." |
| `clue-reveal` | + "Wagers locked. Stand by..." |
| `response-collection` | Category + fitted clue + "Write your responses..." |
| `adjudication` | `.player-result` cards (below) |
| `winnerIds.length > 0` | Winner card (below) |

- Adjudication cards are gated by `playerReveal[id]`: `response` and later → `.player-response`
  (if `showResponsesOnBoard`); `ruling` and later → `.player-adjudication.correct|incorrect`
  (SVG plus the word); `score` → `.player-wager` (if `showWagersOnBoard`) and
  `.player-final-score` "Final Score: {{ money }}". Neutral borders; player colour is a small
  chip. `.correct-response-section` only when `correctResponseRevealed`.
- Winner: "CHAMPION" or "CO-CHAMPIONS", one `.winner-name`/`.winner-score` pair per id, and a
  `.runner-up` list sorted by score. All infinite `glow`/`bounce` loops removed.

**`round-transition`**: `position: absolute; inset: 0`; one-shot entrance; wording unchanged.

**New `components/board-title-card/`**: pre-game and no-host card with neutral copy ("Game
starting soon" / "Waiting for host…"). Must not use `.category-header` or `.clue-text` classes.

**New `directives/fit-text.directive.ts`** under `board/`.

## 3. Auto-fit: `[appFitText]`

Integer binary search on `font-size`, triggered by `ResizeObserver` and a content key.

- Inputs: `appFitText` (content key), `fitMin`, `fitMax`, `fitMode: 'box' | 'line'`.
- The host element is the text box and must have a definite size from layout. Centre with
  `display: grid; align-content: safe center` so overflow is always measurable.
- Fit predicate: `scrollHeight <= clientHeight && scrollWidth <= clientWidth`.
- Phase A, with `overflow-wrap: normal`: try `fitMax`; otherwise search `[min, max]` for the
  largest fitting size. Whole words never split.
- Phase B, only if the minimum still overflows: add `.fit-break` (`overflow-wrap: anywhere`) and
  search again.
- In `line` mode phase A uses `white-space: nowrap`; phase B allows two lines. No ellipsis.
- Runs in `afterNextRender`, when the key changes, and in the observer callback. Memoise
  `(width, height, key)` to prevent loops. Run once more on `document.fonts.ready`.
- Writes `style.fontSize` and `data-fit-size` directly; no signals.

## 4. Scale and fullscreen

Fixed 1920x1080 stage with `transform: scale(min(innerWidth / 1920, innerHeight / 1080))`,
centred, letterbox bars in the stage background colour. At 1920x1080 the scale is 1, so rubric
geometry is unchanged. Convert board `vw`/`vh`/`rem` to px (1vw = 19.2 px, 1vh = 10.8 px).

Fullscreen: `<button class="fullscreen-toggle" aria-label="Enter fullscreen">` with an inline
SVG, calling `requestFullscreen()`. Double-clicking the stage also toggles. Visible only when
not idle or on `:focus-visible`; blurs after click. No letter shortcut (any key may be a buzzer).

## 5. E2E contract

**Preserve**
- Classes: `.category-header` (6), `.clue-cell` (30, `.used`, `[data-clue-id]`),
  `.clue-cell .value`, `.clue-board`, `.clue-display .clue-text`, `.player-score` (containing
  the name, score and `CONTROL`), `.player-name`, `.score`, `.buzz-indicator .player-name`
  (absent when no buzz is held), `.round-transition`, `.player-result`, `.player-adjudication`,
  `.winner-name`, `.winner-score`.
- Text, each matching exactly one element: "DAILY DOUBLE", "Awaiting wager...", "FINAL
  JEOPARDY", "Make your wagers...", "Wagers locked. Stand by...", "Write your responses...",
  "CHAMPION", "Double Jeopardy!", "Clue media is unavailable.".
- `role="status"` stays unique to the media fallback. Live regions use `aria-live` on existing
  elements; never duplicate clue or name text in hidden nodes.
- Scores under 1,000 render the same (`-$200`, `$600`).

**Intentional changes for wave 3**
- Daily Double `getByText('$600')` on the board fails with the default rule.
- "U.S. Presidents" is not visible until Reveal Category.
- `.player-adjudication` count, "Final Score: $…" and the correct response need host reveal steps.
- A tie yields several `.winner-name` elements. Grid values ≥ 1,000 gain a comma.
- The board-side `.lockout-indicator` is gone.

## 6. Visual baselines

All nine board baselines change (`round-1-board`, `double-jeopardy-board`, `standard-clue`,
`buzz-winner`, `daily-double`, `final-category`, `final-clue`, `final-results`, `winner`).
Do NOT update baselines in this wave; wave 3 inspects actual/expected/diff and records why each
change is intentional. New baselines worth adding later: `pre-game`, `locked-out`,
`daily-double-clue`, `round-complete`, `final-intro`, `final-reveal-partial`, `winner-tie`,
`long-clue-500`, `long-names`.

## 7. Acceptance checks (Playwright)

1. For clues of 60, 200, 360 and 500 characters, with media and on a Daily Double: no document
   scrollbars; `.clue-text`, `.category`, `.value` and the card rect lie inside the viewport;
   the fit predicate holds; `data-fit-size >= 30`.
2. A 117-character unbroken word: `.clue-text` `scrollWidth <= clientWidth`.
3. `.buzz-indicator`, `.buzzers-open` and any lockout marker do not intersect the `.clue-text`
   or card rect.
4. `app-score-display` is visible with one `.player-score` per player in grid, clue, Daily
   Double (both phases), every Final phase and winner.
5. During Final, after rulings but before reveal, strip scores equal pre-Final scores.
6. Final `intro`: category text count is 0. Correct response count is 0 until revealed.
7. Daily Double: name and score of `responderId` shown; no `$` inside the card before the wager.
8. 40-character names: `.player-name` passes the fit predicate; negatives render `-$1,200`.
9. A 45-character category passes the fit predicate; short sample headers compute ≥ 32 px.
10. A clue opened during the splash hides `.round-transition` within 300 ms.
11. With the host page closed, the wait indicator appears between 5 and 7 s. Pre-game shows the
    title card and no `.category-header`.
12. A buzz key pressed with the board focused locks that player on the host.
13. After a board reload in every state, the same view returns from `STATE_SYNC` alone.
14. With `reducedMotion: 'reduce'`, no running animations except the countdown. In normal mode
    no animation has infinite iterations.
15. No emoji code points in board `innerText`.
16. At 3840x2160 and 1600x900 the stage rect is 16:9, centred and inside the viewport.
17. axe reports no serious or critical violations; `getByRole('status')` count ≤ 1.
