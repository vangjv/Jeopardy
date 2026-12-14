# Part 2 — Host UI plan (wave 2a)

Built on the Part 1 contract in `implementation-plan.md`. Does not edit `src/app/shared/**`.
Paths are relative to `src/app/host/` unless stated.

## 1. Unstyled Material controls: root cause and fix

**Cause:** no Material theme is emitted. `angular.json` `styles` lists only `material-icons.css`
and `src/styles.scss`, and `styles.scss` has no `@use '@angular/material'`. Material 20 resolves
colour, shape and spacing through `var(--mat-…, var(--mat-sys-…))`; with no `--mat-sys-*` tokens,
filled buttons get no background, toggles no track, errors no red, and the form-field
`padding-left: max(16px, var(...) + 4px)` is invalid so the `$` prefix touches the border.

**Fix (package B, `src/styles.scss`):**
- `@use '@angular/material' as mat; html { color-scheme: light; @include mat.theme((color: mat.$azure-palette, typography: <existing font stack>, density: -2)); }`.
  Tokens sit on `html` so menu/dialog overlays inherit them. The board uses no Material.
- `color="primary|accent|warn"` does nothing under an M3 theme. Replace with global classes
  `host-btn-success`, `host-btn-danger`, `host-btn-quiet` built from `mat.button-overrides`.
  Delete `!important` hacks and `.mat-warn` selectors.
- Check production budgets: `host.component.scss` is ~9.3 kB against a 10 kB warning / 12 kB
  error, so new shell styles go in new components.

## 2. Layout at 1440x900

Live play (toolbar 48 px, session bar 48 px, 804 px content; nothing primary below the fold):
```
[Title · ROUND 1]                [● Board connected] [Open Board]
[Advance] [Game ▾]  [↶ Undo: Correct – Al +$200]   [Soundboard][Pause][Resume]
┌ left 460px ───────────────┐┌ right (fills) ─────────────────────┐
│ Live Control              ││ Jeopardy board            12/30    │
│ Response desk             ││ one CSS grid: header row + 5 rows  │
│  cat · $ · clue · answer  ││ rows minmax(56px,1fr) fill height  │
│  Buzzed first: Al   ⏱ 7s  ││ DD badge top-right of the cell     │
│  [Correct][Incorrect]     ││                                    │
│  release · no response ·  ││                                    │
│  cancel · show answer     ││                                    │
│ Score & control           ││                                    │
│  ● Al [Control][Buzzed]   ││                                    │
│     $1,200 [−][+][⋯]      ││                                    │
│ Recent clues (5, scrolls) ││                                    │
│ ▸ Game setup (collapsed)  ││                                    │
└───────────────────────────┘└────────────────────────────────────┘
```
Daily Double (same shell; the separate wager card is gone):
```
│ Response desk     [DAILY DOUBLE]
│  cat · clue · answer
│  DD responder: (Al)(Priyanka)(CJ)
│  Wager Amount [ $ ____ ] range $5–$1,000 [Set Wager]
│   after setting: "Wager $600 · Edit"
│  [Correct +$600][Incorrect −$600]   cancel clue (Esc)
```
Final (`.host-content` becomes one column; the grid is not rendered):
```
│ ①Intro ②Category ③Wagers ④Clue ⑤Responses ⑥Reveal ⑦Winner   [primary action]
│ Category · clue · correct response (host only)
│ Player  Score   Wager      Response     Ruling        Board reveal   Result
│ Al      $1,200  [ 300 ]    [________]   [Correct][Incorrect]  [Reveal next]  $1,500
│ … one row per player …           ⚠ wager exceeds score · Tie: Al and CJ
```

## 3. Component changes

| File | Change | Core API |
|---|---|---|
| `host.component.*` | Remove wiring now in `HostSessionService`. Mount session gate, session bar, banners. Set `inert` on bar and content when `readOnly()`. Switch to Final layout. Global shortcut listener. Window-focus signal. Delete Start Game and the Final expansion panel. `overflow-x: clip` and `min-width: 0` on grid children. | `HostSessionService.start/stop`, `role`, `isGameLive`, `readOnly`, `canDeactivate` |
| NEW `components/session-gate/` | Blocking `role="dialog" aria-modal` with `cdkTrapFocus` while `resumeOffer()` is set: title, phase, players and scores, played count, saved time; "Resume game" / "Start fresh". Observer banner with "Take over". Storage-failure banner. | `resumeOffer`, `resume()`, `startFresh()`, `takeOver()`, `persistenceFailed` |
| NEW `components/session-bar/` (keeps class `.session-bar`) | Advance (disabled with an open clue). "Game" `mat-menu`: Round 1, Round 2, Start Final Jeopardy, Reset scores, New game — each disabled while a clue is open and confirmed with its effect ("Round 1 keeps its 12 played clues; scores unchanged; undoable"). Undo button with `undoLabel`. Board chip beside Open Board. Popup-blocked alert with a `/board` link when `window.open` returns null. Audio buttons. Output: `openSoundboard`. | `startRound`, `startFinalJeopardy`, `advanceRound`, `resetScores`, `newGame`, `undo`, `canUndo`, `undoLabel`, `boardConnected`, `boardCount` |
| `score-adjudication/*` | Use service rulings. Countdown from the timer; on expiry an amber "Time's up" prompt with "Rule incorrect" and "Keep listening". "Open buzzers" primary button when `hostOpensBuzzers` and buzzers closed. Focus-lost banner "Buzzers inactive — click here". "Cancel clue", "Show answer on board". `<kbd>` hints. Focus target (`tabindex="-1"`). Hosts `<app-daily-double-wager>` inline. | `ruleCorrect`, `ruleIncorrect`, `closeClueNoResponse`, `cancelActiveClue`, `releaseBuzz`, `openBuzzers`, `ResponseTimerService`, `dismissResponseTimer`, `revealCorrectResponse` |
| `daily-double-wager/*` | No card. Empty field (not pre-filled; "Min" and "Max" chips fill it). Validate on input; red errors for empty, decimal, out-of-range. Enter submits. "Edit" after set. Responder segmented control. | `setDailyDoubleWager`, `setDailyDoubleResponder`, `activeClue.responderId` |
| `buzzer-panel/*` | Row becomes a `div` (no nested interactive). Explicit "Control" toggle button. Control chip shown together with Buzzed / Locked out. Transient rejection chip ("Too early", "Locked out"). `MoneyPipe`, negative in red. `−`/`+` by current clue value; `⋯` popover for amount and note. | `setControlPlayer`, `buzzRejection`, `adjustScore` |
| NEW `components/recent-clues/` | Reverse play order; per clue: category, value, ruling chips. Menu: Flip, Void, Credit another player, Return to board (confirmed). | `usedClueIdsByRound`, `effectiveRulings`, `setClueRuling`, `returnClueToBoard` |
| `game-board-control/*` | One grid with `repeat(n, minmax(0,1fr))` and `overflow-wrap: anywhere` (fixes long-category misalignment). Fills the column. Corner DD badge. Moves focus to the desk after selection. | `selectClue` |
| `final-jeopardy/*` (rewritten as the workspace, selector kept) | Layout above. Stage button per phase. Wagers editable until ruled (disabled with "clear ruling to edit" hint). Rulings toggle until winner. Per-player "Reveal next" (response → ruling → score). Projected result. Tie line from `getWinners`. Warning when wager exceeds non-Final score. | `transitionFinalPhase`, `setFinalWager`, `setFinalResponse`, `setFinalRuling`, `setFinalReveal`, `revealFinalCorrectResponse`, `showWinner` |
| `player-setup/*` | Confirm Remove when live. When live, reject empty, space or duplicate keys (red error, previous key kept). Before the game, keep the "Key conflict!" hint, now red. Space is never accepted as a buzzer key. | `removePlayer`, `updatePlayer`, `isGameLive` |
| `game-rules/*` | Delete Allow Negative Scores, Buzzer Timeout, Board Values. Add "Host opens buzzers manually". Keep a local draft so state emissions do not discard edits. Label the toggles. | `updateRules` |
| `soundboard/*`, `game-import/*` | Wrapping labels; playing highlight (`AudioService.nowPlaying` if present, else last-clicked). Import: restyle only. | `AudioService` |
| NEW `ui/confirm.service.ts` + `ui/confirm-dialog.component.ts` | MatDialog-based confirm. | — |

Notes: "Credit another player" is void plus credit (two undo frames). "Show answer on board"
uses `revealCorrectResponse()` with a manual close.

## 4. Keyboard and focus

Buzzer keys are any single printable character and the buzzer ignores Ctrl/Alt/Meta. Host
shortcuts therefore use only modifier chords or non-printing keys, matched on `event.code`:

| Key | Action |
|---|---|
| Alt+C / Alt+X | Correct / Incorrect |
| Alt+N | No response, close clue |
| Alt+R | Release buzz |
| Space or Alt+O | Open buzzers (reading phase only) |
| Esc | Cancel open clue (undoable; toast offers Undo) |
| Ctrl/Cmd+Z | Undo |
| Enter in the wager field | Set Wager |

- Ignore shortcuts when the target is editable (Ctrl+Z stays native there), when a dialog or
  menu is open, when read-only, or with AltGr (Ctrl+Alt).
- Space is ignored when a button has focus, so native activation still works.
- Selecting a clue moves focus to the desk container, never onto Correct or Incorrect. Closing a
  clue returns focus to the grid.
- Buttons carry `aria-keyshortcuts`.

## 5. Work packages (disjoint ownership, run in parallel)

**A — shell and live play.** Owns `host.component.*`, `components/score-adjudication/**`,
`daily-double-wager/**`, `buzzer-panel/**`, `game-board-control/**`, and new `session-gate/**`,
`session-bar/**`, `recent-clues/**`.

**B — Final, setup and styling.** Owns `components/final-jeopardy/**`, `player-setup/**`,
`game-rules/**`, `game-import/**`, `soundboard/**`, new `ui/**`, and `src/styles.scss`.

Interface:
1. A mounts `<app-final-jeopardy>` with no inputs or outputs when `currentRound === 'final'`.
2. B delivers first: `HostConfirmService.confirm({title, body, confirmLabel, danger?}): Promise<boolean>`
   in `src/app/host/ui/confirm.service.ts`.
3. B's global classes `host-btn-success|danger|quiet`.
4. B registers no global key listeners.

## 6. E2E selectors

**Preserve:**
- Heading `Live Control`; `.left-column`; `.session-bar`.
- Buttons `Open Board`, `Advance`, `Add Player`, `Load game`, `Apply Rules`, `Buzzer Rules`,
  `Reveal Category`, `Confirm Wagers`, `Reveal Clue`, `Confirm Responses`, `Show Winner on Board`.
- Exact-name buttons `Correct` and `Incorrect`, on the desk and per Final row in player order.
- aria-labels `Skip`, `Reset Buzzer`, `Reset clue`, `Close clue`, `Give board control to {name}`.
- Spinbuttons `Wager Amount`, `{name} Wager`, `Response Timeout (seconds)`; textboxes
  `{name}'s Response`, `Player Name`, `Buzzer Key`.
- `[data-testid=host-answer-key]`, `.responder-banner`, `.lockout-player`, `.player-row`,
  `.player-adjudication` (Final row).
- `app-game-board-control button.clue-cell`, `[data-clue-id]`, `.dd-indicator`, `.clue-cell.used`.
- Clue cell aria-label stays `"$1000 clue"` with no thousands separator (the e2e helper parses
  `/\$(\d+)/`). Visible text uses `MoneyPipe`.
- Texts `Choose the next clue`, `Listening for a buzz`, `Buzzed first`, `Cannot rebuzz:`,
  `Key conflict!`.
- Expansion header `Game setup Game loaded · click to edit`.

**Intentional changes (wave 3 updates the specs):**
- `Round 1`, `Round 2`, `Start Final Jeopardy` become Game menu items plus a confirm.
- `tab 'Collect Wagers'` clicks are removed (no stepper).
- An "Open wagers" step and reveal steps are added before board assertions.
- `host-console` visual baseline changes.
- Final `Correct`/`Incorrect` no longer disable after ruling.

## 7. Acceptance checks

**Package A**
- A stored snapshot shows the blocking dialog; nothing is broadcast until a choice is made.
- A second host tab shows the read-only banner; Take over swaps roles.
- The board chip flips within 5 s of closing the board. A blocked popup shows the alert.
- Correct, then Ctrl+Z reopens the clue with the score restored; the Undo label matches.
- Esc on a Daily Double returns the cell unplayed.
- The wager field is empty and Enter submits it; Edit changes the amount used by Correct.
- Changing the DD responder does not move Control.
- The countdown is visible; expiry prompts and leaves the score unchanged.
- With `hostOpensBuzzers`, a key before Space shows "Too early".
- Blurring the window shows the inactive banner.
- Flip, void and return-to-board update the score and the cell.
- Game menu items are disabled with a clue open; the confirm text states the effect.
- At 1440x900 Correct, Incorrect, Set Wager and the last grid row are inside the viewport; no
  element has `scrollLeft > 0`.
- Typing a buzzer key never triggers a shortcut.

**Package B**
- A `mat-flat-button` has a non-transparent computed background; the toggle track renders;
  `mat-error` is red; the form-field left padding is at least 16 px.
- In Final the grid is absent and all rows and the primary action are visible without scrolling
  at 1440x900.
- A ruling can be flipped before winner and the result recomputes.
- A wager edited after Confirm is the one used. A tie shows both names.
- A wager above the score shows the warning. Each reveal press changes the board once.
- Remove player asks for confirmation. A duplicate or empty key mid-game is rejected in red.
- The rules panel no longer has the three dead controls, and edits survive a buzz.
- Soundboard labels are not clipped.
- Axe reports no serious or critical violations in live play, Final, or with the dialog open.
