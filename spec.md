## 1) Product overview

Build an **Angular 21+ single-page app** that runs a **Jeopardy-style game** in a browser with **two synchronized UIs**:

* **Host UI**: controls the game, manages contestants, reveals clues, enters/validates responses, scores, timers.
* **Board (Contestant/Audience) UI**: separate **popup window** intended for a second screen; shows the Jeopardy board and clue display (read-only).

The two windows stay synchronized in real time (same machine, same browser profile).

---

## 2) App structure

### Routes

* `/host` — host console
* `/board` — board display (opened by host as popup)

### Window sync

* Primary: **BroadcastChannel**
* Fallback: `window.postMessage` between opener and popup

**Requirement:** if `/board` reloads, it requests a full state sync and resumes.

---

## 3) Data model (game content)

### Game set format (spec-defined)

A “game” consists of:

* **Round 1**: Jeopardy (6 categories × 5 clues)
* **Round 2**: Double Jeopardy (6 categories × 5 clues)
* **Final Jeopardy**: 1 category × 1 clue

Each clue includes:

* `clueText`
* `correctResponse` (host-only until revealed)
* `value` (e.g., 200, 400…; doubles in Round 2)
* optional `dailyDouble: boolean`
* optional `media` (image/audio/video) with safe URL or embedded asset reference

**Validation requirements**

* Exactly 6 categories per round; each has 5 clues
* Values must match configured board values (configurable)
* A clue can only be selected once

---

## 4) Core game flow (MVP)

### A. Setup

Host configures:

* Player names (2–3 players)
* Starting scores (default 0)
* Buzz-in keys per player (configurable; conflict detection)
* Board values set (defaults: Round 1 = 200–1000, Round 2 = 400–2000; configurable)

### B. Round play

1. Board shows unrevealed clue grid.
2. Host selects (or confirms) a clue when a player chooses it.
3. Board switches to **Clue View**:

   * shows category + value + clue text
   * (optional) starts clue read timer
4. Buzz-in phase begins when host enables it (or auto after N seconds).

### C. Buzz-in

* Players buzz using keystrokes.
* First buzz locks in (host can reset/reopen).
* Board displays which player buzzed first.
* Host marks the response:

  * **Correct** → add clue value
  * **Incorrect** → subtract clue value (MVP default), optionally lock out that player until reset
  * **No response / time** → host can reveal correct response and reopen buzz (optional);
    an expired response countdown never rules by itself

* **Clue-ending action with "Show correct response on board" ON**: the action
  that finishes a clue (Correct, last Incorrect, No response, a Daily Double
  ruling) scores it and marks it used immediately but keeps the clue on the
  board with the correct response revealed (the clue is *settled*: no buzzing,
  no further ruling). The host's primary action is then **Back to board**,
  which removes the clue from the board. Back to board is not an undo step;
  Undo reverses the ruling before or after it. With the rule OFF the clue
  closes on the ruling.
* **Media clues**: audio and video clues are played from the host (Play /
  Pause / Restart in the response desk); the transport (`status`, `positionMs`,
  `startedAt`) is part of the active clue in the authoritative state. The board
  has no native media controls and follows the state, including after a
  reload. Image clues need no transport. If the browser refuses playback
  (autoplay policy) the board shows "Click once to enable sound" and reports
  the refusal to the host; an unloadable file shows "Clue media is
  unavailable." (`role="status"`) and is also reported.

### D. Control of board

* The player who answered correctly selects next clue (host can track “control” player).
* Host can override control at any time.

### E. Daily Double (MVP support)

When a Daily Double clue is selected:

* Board indicates “Daily Double” (show-like)
* **Buzzing disabled**
* Host sets/enters **wager** for the selecting player:

  * Minimum: $5 (or configurable)
  * Maximum: the player’s score or the highest value on the board (Jeopardy rule variant; configurable)
  * The range is enforced by the state transition itself: no caller can commit
    an out-of-range wager
* Host marks response correct/incorrect:

  * Correct → add wager
  * Incorrect → subtract wager
* Return to board

### F. Round end

* When all clues are used, host transitions to next round.
* On starting Double Jeopardy, board updates to round 2 categories and values.

### G. Final Jeopardy (MVP support)

1. Board shows a Final title card; the category stays hidden until the host
   reveals it.
2. Host enters wagers for each player (host-only). A wager above
   `max(score, 0)` blocks "Confirm Wagers". A wager may be edited after
   confirmation; the edited value is the one scored. A confirmed wager that a
   later score correction leaves above the score is flagged with a warning
   (not blocked).
3. Board displays final clue text.
4. Host collects responses (host-only). Typed text is stored shortly after
   the host stops typing (no undo step per keystroke), so a host reload keeps it.
5. Host marks each player correct/incorrect. Rulings are applied to the scores
   but nothing is shown on the board yet; a ruling can be flipped or cleared
   until the winner is shown.
6. Staged reveal, controlled by the host: per player, the response and wager
   (when the display rules enable them), the ruling, then the final score; and
   separately the correct response. The board shows no ruling or final score
   before its reveal step.
7. Host shows the winner. An exact tie for first place shows co-champions.

Resetting scores during Final returns Final to the wager stage (category still
revealed), clearing wagers, responses and rulings.

---

## 5) Host UI specification

### Sections

1. **Game Setup**

   * players (name, score)
   * buzzer keys
   * rule toggles (see section 9)
2. **Game Content**

   * select game set / round
   * category/clue editor (optional)
   * validation errors in operator language: one-based positions, category
     names, the name of any unknown property, and the complete list
   * non-blocking content warnings in the preview (count and location): clue
     text over 250 characters, an unbroken word over 30, a category title over
     35, a correct response over 120
   * replacing a game in progress is confirmed in the host dialog, which states
     that scores and progress are reset and that it cannot be undone
3. **Round Control**

   * start round / next round / final
   * enable/disable buzzing
   * timer controls (start/stop/reset)
4. **Clue Control**

   * show clue
   * reveal correct response (host-only button; optionally board reveal after adjudication)
   * adjudication buttons: Correct / Incorrect / No Answer
   * lockout controls (reopen buzz, reset lockouts)
5. **Daily Double Control**

   * wager entry + validation
   * adjudication
6. **Score Control**

   * manual score adjustment (at most $100,000 per adjustment, optional note);
     adjustments are listed with amount, player, note and time and can be voided
   * undo last action; the label names the player and amount where known
     ("Correct – Al +$200")
   * when a clue closes (or settles) under the pointer the response desk keeps
     its height until the pointer leaves it, so no other control moves under
     the pointer; additionally score-adjust and control buttons ignore pointer
     clicks for 600 ms after a ruling or a clue closing (double-click guard)
   * at 1440x900 every contestant row is visible during a clue, including a
     Daily Double, with ordinary names; a "More below" marker appears only when
     a contestant row is cut off
   * while the resume dialog is showing (or the host is read-only) the content
     import control is inert and ignores files, library choices and Load game
   * confirmation dialogs open with Cancel focused
7. **Board Control**

   * mark clue as used/unused (admin override)
   * set current control player

8. **Audio (soundboard)**

   * looped background cues (think music) and one-shot stings are separate
     layers: a sting plays over the bed (ducked) without stopping it
   * pause, resume and "Stop audio" act on every playing cue
   * a cue that fails to play is reported in the soundboard
9. **Board window**

   * "Open Board" uses the Window Management API, when available and permitted,
     to open the board on a display other than the host's; otherwise it opens
     at the legacy position. It never waits for the permission prompt and the
     pop-up-blocked alert is unchanged
   * when the host window loses focus during a clue, the desk distinguishes
     "board window has focus (buzzers work)" from "buzzers inactive"
   * a read-only host tab whose controlling window has closed or stopped
     responding says so and offers "Take over this game" (never automatic)

### Host-only visibility

* Correct responses
* Player wagers (Daily Double / Final)
* Optional notes per clue

---

## 6) Board (Contestant/Audience) UI specification

### Board view

* 6 category headers
* 5 rows of values (unrevealed clues show the dollar amount)
* used clues show blank / dimmed / logo tile
* footer shows player names + scores + “control” highlight

### Clue view

* category name + value
* clue text (large)
* buzzing indicator (“Buzz In!”)
* shows who buzzed first
* optional timer countdown indicator

### Daily Double view

* “Daily Double” splash
* then clue view (without buzzing)
* optionally show wager (configurable; default hidden to audience)

### Final Jeopardy view

* final category splash
* final clue
* optional reveal sequence of player responses and wagers (configurable)

---

## 7) State model & events (recommended)

### Single source of truth

Host window owns authoritative `GameState`. Board subscribes.

### `GameState` (minimal)

* `players: { id, name, score, buzzerKey, lockedOut?: boolean }[]`
* `game: { round: 'J'|'DJ'|'FJ', controlPlayerId?: string }`
* `board: { categories: { id, title, clues: { id, value, used, dailyDouble?, clueText, correctResponse, media? }[] }[] }`
* `activeClue?: { clueId, categoryId, value, phase }`
* `buzz: { enabled, locked, winnerPlayerId?, timestamp? }`
* `timers: { clueSecondsRemaining?, running? }`
* `wagers: { dailyDouble?: { playerId, amount }, final?: { [playerId]: amount } }`
* `settings: { rules toggles }`

### Events (host → board)

* `STATE_SYNC`
* `ROUND_CHANGED`
* `CLUE_SELECTED`
* `BUZZ_ENABLED/BUZZ_DISABLED`
* `BUZZ_LOCKED`
* `CLUE_MARKED_USED`
* `SCORES_UPDATED`
* `FINAL_PHASE_CHANGED`

Board → host (optional)

* `BOARD_READY`
* `RESYNC_REQUEST`
* `BOARD_HEARTBEAT` (`visible`, `focused`)
* `BOARD_MEDIA_STATUS` (`playing` / `blocked` / `failed` / `ended` for the
  active clue's media)

---

## 8) Input handling (buzzers)

### Requirements

* keystroke-based buzzers mapped per player
* first buzz locks in when buzzing is enabled
* optional lockout: wrong responder cannot buzz again until host resets/reopens
* host can:

  * reset buzz lock
  * clear lockouts
  * disable buzzing (Daily Double / pre-read)
* buzzer keys are ignored while a host menu or dialog is open, including keys
  relayed from the board window

---

## 9) Rules configuration (toggles)

Add host-configurable options (defaults in parentheses):

* Wrong answer subtracts value (ON)
* Lock out wrong responder until buzz reset (ON)
* Buzzing enabled immediately vs after host starts it (HOST CONTROL)
* Show wagers on board (OFF)
* Reveal correct response on board automatically afterz (OFF; host-controlled)
* Daily Double max wager rule:

  * max = player score or top board value (configurable)
* Timeouts:

  * clue buzz window seconds (optional)
  * response time seconds (10-second default; 0 or empty hides the countdown)
  * the response countdown is advisory: it is shown on the host and the board
    and never adjudicates. When it expires the host is offered "Rule incorrect"
    or "Keep listening"; no score, lockout, or clue state changes until the
    host rules

---

## 10) Non-functional requirements

* No backend required for MVP (single browser instance)
* Works offline after load (optional PWA)
* Board optimized for 1080p/4K display
* Navigation guard to prevent accidental refresh/close mid-game
* Import validation + warnings (never crash on bad data)

---

## 11) Acceptance criteria (MVP)

1. Host can configure 2–3 players, buzzer keys, and start a game.
2. Host can open `/board` in a popup and it stays in sync.
3. Board displays a 6×5 clue grid for Round 1 and updates to Round 2.
4. Host can select a clue; board shows clue view.
5. Buzzers work via keystrokes only when enabled; first buzz locks; host can reset.
6. Host adjudicates correct/incorrect; scores update accordingly in both views.
7. Used clues are marked and cannot be selected again (unless host override).
8. Daily Double flow works (no buzzing; wager; adjudication).
9. Final Jeopardy flow works (category, wagers host-only, clue, adjudication, final scores).

---

## 12) Out of scope (for MVP)

* Multi-device play over the network (would need server/WebSocket)
* Speech-to-text response matching
* Licensed Jeopardy assets/sounds (can do “inspired-by” styling)
* Full animation package

If you want, I can also draft a **game-set JSON schema** (Round 1/2/Final) plus a simple **importer/validator** spec so you can drop your clue packs in the same way you did for Family Feud.
