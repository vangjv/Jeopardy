# Jeopardy game

An original, game-show-inspired Jeopardy-style game built with Angular. It runs
entirely in the browser with two synchronized windows:

- `/host` is the authoritative operator console. The host loads content, manages
  contestants, selects clues, adjudicates responses, and controls each round.
- `/board` is the read-only audience display, designed for a 1920x1080 screen.

There is no backend and no multi-device networking. Run both windows on the same
computer and in the same browser profile so `BroadcastChannel` synchronization
is available.

## Prerequisites

- Node.js `20.19+`, `22.12+`, or `24+`
- npm `8+`
- A Chromium-based browser for the game
- Playwright's pinned Chromium build if you will run browser verification

## First-time setup

Install the exact dependency versions from the lockfile:

```powershell
npm ci
```

The game itself is now ready to run. To install the browser used by the
Playwright verification suite, keep it with the project dependencies:

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH='0'
npx playwright install chromium
```

On macOS or Linux, use:

```bash
PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium
```

Fonts, icons, and application assets are local dependencies. Building and
running the game does not require a Google Fonts request or another external
runtime asset download.

## Start the game

From the repository root:

```powershell
npm start
```

Then:

1. Open `http://127.0.0.1:4200/host`.
2. Select **Open Board** in the host toolbar.
3. Allow the popup if the browser blocks it, then move the board window to the
   audience display and make it full screen: double-click the board, or move the
   pointer and use the fullscreen button that appears.
4. Contestant buzz keys work while either the host or the board window has
   keyboard focus. Keys typed into a host text field, and key presses combined
   with Ctrl, Alt, or the Windows/Command key, never buzz.

The **Open Board** button requests a 1920x1080 popup. Browser and operating-system
window chrome may affect its initial size, so full-screen the audience window for
the intended presentation. Before a game is loaded the board shows a title card.

To put the board on a projector or second display: in Chrome or Edge, allow the
"manage windows on all your displays" prompt the first time and select **Open
Board** again; the board then opens on the display the host is not using. If the
prompt is dismissed or the browser does not support it, the board opens on the
host's display as before: drag it to the projector. Either way, finish with the
board's fullscreen button (move the pointer over the board to show it, or
double-click the board).

The chip beside **Open Board** reads **Board connected** or **Board not
connected**. It changes as soon as the board window is closed, reloaded, or
navigated away.

## Deploy to Cloudflare

This follows the `WhoWantsToBeARich` repository's deployment pattern:
**Cloudflare Workers static assets**, not Pages or an Angular SSR server.
Cloudflare's [Angular guide](https://developers.cloudflare.com/workers/framework-guides/web-apps/more-web-frameworks/angular/)
supports this approach. No Worker script, database, or runtime backend is needed.
The existing [`wrangler.toml`](wrangler.toml) publishes only
`dist/jeopardy/browser`, not source files or the parent build directory.
Its [SPA routing setting](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/)
serves `index.html` for deep links, including direct navigation and reloads at
`/host` and `/board`.

Cloudflare limits each static asset to **25 MiB**. The unused 53 MiB reference
dataset `public/jeopardy-dataset/200k_questions.json` exceeds this limit.
[`public/.assetsignore`](public/.assetsignore) excludes just that file from
Cloudflare uploads (and local Wrangler serving); it remains available locally.
The playable built-in library is bundled separately and is still deployed.
See Cloudflare's [asset exclusion documentation](https://developers.cloudflare.com/workers/static-assets/binding/#ignoring-assets).

### Build, validate, and publish

Use Node.js **22.12+ or 24+** for deployment: the locally installed Wrangler 4
requires Node 22+, even though Angular itself also supports Node 20.19.
Install dependencies with `npm ci`, then run:

```powershell
# Safe local check: production build + Wrangler validation, no login/upload
npm run deploy:dry-run

# One-time Cloudflare authentication (opens a browser)
npx wrangler login

# Production build + live deployment
npm run deploy

# Production build + version upload, without shifting production traffic
npm run deploy:preview

# Advanced: publish already-built output; ensure it is current first
npm run deploy -- --skip-build

# Options and deployment-script tests
node scripts\deploy.mjs --help
npm run test:deploy
```

[`scripts/deploy.mjs`](scripts/deploy.mjs) checks authentication for uploads,
runs Angular's production build (which cleans its own output), checks for
`index.html`, and invokes the project-local Wrangler CLI. Failed commands stop
the script with a nonzero exit code. Unknown flags and combining `--preview`
with `--dry-run` are rejected before any commands run. `--skip-build` also works
with preview/dry-run commands but may publish stale output.

Production is served at `https://jeopardy.<your-subdomain>.workers.dev`;
Wrangler prints the actual URL. Configure your account's Workers subdomain on
first use if prompted. Preview uploads use a
[version URL](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/)
and do not replace the live version. Make the first production deployment before
using preview uploads for an existing Worker. Version URLs are explicitly enabled
in the configuration and are public; use Cloudflare Access if access restriction
is needed. Add an optional custom domain through **Workers & Pages → jeopardy →
Settings → Domains & Routes**. No domain is required for `workers.dev`.

### CI and Cloudflare Workers Builds

Store `CLOUDFLARE_API_TOKEN` (Cloudflare's **Edit Cloudflare Workers** token
template, scoped to the target account) and `CLOUDFLARE_ACCOUNT_ID` in your CI
secret store, not in source control. Use Node 22.12+ or 24+, then run:

```powershell
npm ci
npm run deploy
```

For Cloudflare Workers Builds, set the build command to `npm run build` and the
deploy command to `npm run deploy -- --skip-build` to avoid building twice.
For another CI provider, see Cloudflare's
[external CI/CD guidance](https://developers.cloudflare.com/workers/ci-cd/external-cicd/).
Local `.wrangler/`, `.dev.vars*`, and environment secret files are ignored.

### Verify the hosted game

Open the deployed `/host`, select **Open Board**, load the sample game, select a
clue, and reload the audience popup to check state recovery. Keep host and board
on the **same origin** (including preview/custom domain) and browser profile;
hosting does not add cross-device synchronization. Existing browser checks can
also target the deployment or a local Wrangler static-assets server:

```powershell
# Local Cloudflare runtime, after building; leave running in another terminal
npx wrangler dev --ip 127.0.0.1 --port 8787

# Run against that server, or replace with the deployed HTTPS origin
$env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:8787'
node scripts\run-playwright.mjs sync.spec.ts --project=chromium
Remove-Item Env:\PLAYWRIGHT_BASE_URL
```

Cloudflare serves the application files; gameplay still runs locally in the
browser. Bundled games, fonts, and icons need no external runtime downloads.
This does not install a service worker or enable a fresh offline page load:
load both windows before disconnecting. Imported content and any external clue
media retain their existing behavior.

## Set up a game

First-time hosts: **Host guide** in the host toolbar opens an illustrated
walkthrough of a full game night in a new tab. The guide is
`docs/host-guide/index.html`, which the build copies to `/host-guide/index.html`.
Click back in the host console afterwards so buzzer keys and shortcuts register.

### Browse and preview games

**Game Content** contains the offline built-in library: all 22 JSON files in the
repository's `games/` folder, plus the separately labeled **Sample Jeopardy
Game**. These are statically included in the host bundle; choosing a game does
not fetch it from a server. Search by title or Round 1 category, then select a
result to stage it.

The Round 1, Double Jeopardy, and Final Jeopardy tabs show a host-only preview.
Select any clue to read the question; its response stays hidden until **Reveal
answer** is selected. Preview content is not sent to the audience display and
does not alter the live game. **Cancel preview** discards the staged selection.

Both a built-in selection and **Import JSON file** follow the same workflow:

1. Select or import content to validate and stage it. No contestants are
   created or changed, and preview is available before player setup.
2. Configure two or three contestants with unique buzzer keys in **Player
   Setup**. Names, keys, and existing scores remain host-controlled.
3. Review **Game Rules Configuration** and select **Apply Rules** after making
   changes. See [Rules](#rules) below.
4. Select **Load game** to commit the staged question content. An invalid
   roster blocks the load; the staged preview remains available. Replacing a
   game that has progressed asks for confirmation and states that scores and
   progress are reset and that this cannot be undone.
5. Select **Open Board**. Loading starts Round 1 directly (the board shows a
   short round splash); there is no separate start step.

After content loads, **Game setup** collapses so the live controls stay prominent.
Select its summary at any time to reopen the content, contestant, and rules
controls.

### Import custom game content

Select **Import JSON file** to choose a local JSON game set. A valid file is
staged for the same preview and explicit **Load game** commit as built-in
content. Invalid files report validation details and do not discard a valid
staged game or replace the live game. The input resets after selection so the
same file can be selected again. Picker cancellation has no effect. Use
`src/assets/game-sets/sample-game.json` as the reference format.

A valid game set contains:

- Round 1 with exactly six categories and five clues per category
- Double Jeopardy with exactly six categories and five clues per category
- one Final Jeopardy category and clue
- unique IDs, clue text, correct responses, values, and Daily Double flags
- exactly one Round 1 Daily Double and two Double Jeopardy Daily Doubles
- optional image, audio, or video media with a URL and optional alternative text

Invalid JSON or content displays a validation message in the host rather than
starting a partial game. Every problem is listed in plain language with its
position counted from one and the category name where there is one, for example
`Round 1, category 1 "World Geography", clue 3: value must be a number` or
`Unknown property "foo" at the top level`.

A valid file can still carry **content warnings** in the preview. They never
block **Load game**; they point at text the audience board will have to shrink:
clues over 250 characters, a single unbroken word over 30 characters, category
titles over 35 characters, and correct responses over 120 characters. The
heading gives the count and each line gives the location.

### Audio and video clues

A clue with `media` of type `audio` or `video` is played from the host. The
response desk shows **Play**, **Pause**, and **Restart** with the current state
(**Not started**, **Playing on board**, **Paused**, **Finished**, or **Not playing on board** while the board cannot play it); image clues
need no controls. Video is shown on the board in place of an image. The board has no player controls of its own, so nobody has to
click in the audience window and the buzzer keys keep working. A reloaded board
rejoins a playing clip at the position it has reached.

Browsers only allow sound in a window that has been clicked once. If the board
has not been clicked since it opened, it shows a small **Click once to enable
sound** button and the host shows **Board could not play media.** Click anywhere
in the board window; the clip then starts by itself. A media file that cannot be
loaded shows **Clue media is unavailable.** on the board and is also reported in
the response desk.

### Convert J-Archive HTML (developer CLI)

With the project development dependencies installed (`npm ci`), run from the
repository root:

```powershell
npm run import:archive -- --help
npm run import:archive -- --game-id 9553 --output ".\games\game-9553.json"
npm run import:archive -- --game-id 9555 --output ".\games\game-9555.json"
npm run import:archive -- --input ".\games\saved-game.html" --output ".\games\saved-game.json"
```

Use either `--game-id` or `--input`, not both. Output parents are created;
existing output files are never overwritten. Choose a new filename for another
conversion. Invalid/incomplete content fails without publishing a partial JSON
file. Then create contestants and use **Import JSON File** in the host.

This tool uses the existing jsdom parser (no page scripts or external resources
execute), the app's AJV schema, and additional archive coordinate, value, ID, and
Daily Double checks. It extracts visible clue text by board coordinate and only
`em.correct_response` from the matching hidden response node—not contestant
responses, results tables, commentary, play order, or Daily Double wagers.
Final Jeopardy is emitted with `value: 1` and `dailyDouble: false`.

Supported input is a complete modern game: six categories of five clues in each
round, exactly one/two Daily Doubles, $200–$1000/$400–$2000 value ladders, and one
Final clue. Historical hover-JavaScript-only answers, older value ladders,
incomplete boards, and fields exceeding the app limits are rejected, never
guessed or truncated. Category/clue/response limits are 50/500/200 characters;
the game title limit is 100. Whitespace and HTML entities are normalized.

**Media review is required where warnings identify links or embedded media.**
Nothing is downloaded or attached as `media`. Category notes/instructions and
all clue/response/category links are explicitly reported on stderr, including
links that might merely be references. Review them and prepare any necessary
permitted local assets/instructions before offline play; generated JSON alone
may not be playable for media-dependent clues. Save stderr separately if you
need a lasting source/notes report:

```powershell
npm run import:archive -- --input ".\games\saved-game.html" --output ".\games\review.json" 2> ".\games\review-report.txt"
```

The title retains the source episode title/date and `author` identifies
J-Archive. The source URL/path is reported separately to avoid invalid extra
schema properties. `createdAt` uses the deterministic sentinel
`1970-01-01T00:00:00.000Z` (not the episode date); live IDs use the game ID,
while saved-input IDs use a hash of the HTML. Repeating the same input produces
identical JSON, independent of conversion time.

Live mode makes one ordinary HTTPS request with a 15-second total timeout and
5 MiB response limit. It does not follow redirects, retry, evade HTTP denials,
or bypass access controls; failures explain how to use legitimately saved HTML
instead. Use only content you have permission to access and reuse, follow site
terms, retain appropriate attribution, and do not commit archive clues/media
to this repository. Automated tests use only original synthetic content and
stub/local-server networking.

## How the game works

### Regular clues

1. The contestant shown with **CONTROL** chooses the next category and value; the
   host selects that tile in **Game Board**.
2. The audience board switches to the clue. With the default rules buzzing
   opens as soon as a regular clue is selected. With **Host opens buzzers
   manually** on, buzzers stay closed while the host reads and open with
   **Open buzzers** (Space or Alt+O); a key pressed too early briefly locks
   that contestant out. The host's **Response desk** immediately shows the clue
   and the host-only correct response.
3. The first eligible contestant to press their configured key is locked in.
   The response desk highlights that contestant, starts the response countdown,
   and presents the two primary adjudication actions.
4. Select **Correct** (Alt+C) to add the clue value, give that contestant
   control, mark the clue used, and return to the board.
5. Select **Incorrect** (Alt+X) to apply the configured penalty. With the
   default rules, the clue value is deducted, that contestant is locked out for
   the clue (shown as **OUT** on the board), and buzzing reopens for another
   contestant in the same action. When every contestant has been locked out,
   the clue closes automatically and is marked used.
6. Use **No response** (Alt+N) to mark a clue used without changing a score; it
   is available both after a buzz and while listening for one. **Release buzz**
   (Alt+R) clears the current buzz, and **Clear lockouts** lets locked-out
   contestants buzz again.
7. Use **Cancel clue** (Escape) when a clue was opened by mistake. The tile
   returns to the board unplayed and rulings made during that opening are
   reversed. This also works for an accidentally opened Daily Double.

Correct responses stay visible to the host in **Response desk** for the entire
active clue. They remain hidden from the audience unless **Show answer on
board** is used for one clue or **Show Correct Response on Board** is enabled.

With **Show Correct Response on Board** on, the action that finishes a clue
(Correct, the last Incorrect, No response, or a Daily Double ruling) scores it
and marks it played at once, but leaves the clue on the audience board with the
correct response revealed. The response desk then shows one button, **Back to
board** (it has focus, so Enter or Space works), which returns the board to the
grid. **Undo** still reverses the ruling, before or after going back.

When a clue closes under the mouse pointer, the response desk keeps its height
until the pointer leaves it, so the score and control buttons below do not slide
up to where you were just clicking. In addition, for about half a second after a
ruling or after a clue closes, the score and control buttons in **Score &
control** ignore mouse clicks, so the second click of an accidental double-click
cannot change a score or move control.

On a 1440x900 host display all three contestant rows stay in view during a clue,
including a Daily Double. A **More below** marker appears at the bottom of the
left column only when a contestant row is cut off (very long names).

If the host window loses keyboard focus during a clue, the response desk says
which case applies: **Board window has focus — buzzers work** (keys are relayed
from the board) or **Buzzers inactive — click here** (another application has
focus).

### Response countdown

After a buzz the host and the board show a countdown (10 seconds by default).
The countdown never rules on its own and never changes a score. When it reaches
zero the host sees a time-up notice with **Rule incorrect** and **Keep
listening**; the ruling is always the host's.

### Soundboard

**Soundboard** in the toolbar opens the audio cues; they play on the host
computer only. **Think Music** loops as a background bed: a sting such as
**Correct Response** plays over it (the bed is turned down while the sting
sounds) and does not stop it. Press a playing cue to stop just that cue. The
toolbar pause and resume buttons and **Stop audio** act on everything that is
playing. A cue that cannot be played is reported in the soundboard as **Could
not play …** and marked **Failed**.

### Undo and corrections

- **Undo** in the toolbar (Ctrl+Z outside text fields) reverses the last host
  action, including a ruling: the score, the clue, and control are restored.
  The button names the action it will undo, with the contestant and amount
  where there is one (for example **Undo: Correct – Al +$200**).
- **Score & control** has quick add/subtract buttons for each contestant (the
  step is the last played clue value) and a custom adjustment with an optional
  note. One adjustment can be at most $100,000.
- Manual adjustments are listed under **Recent clues** with their amount,
  contestant, note, and time. **Void adjustment** removes one.
- **Recent clues** lists played clues. **Fix** on a clue offers: flip a ruling
  to correct or incorrect, void a ruling, credit a different contestant, or
  return the clue to the board. Fixing an earlier clue re-scores it without
  moving control.
- Removing a contestant during a game asks for confirmation.
- Confirmation dialogs open with **Cancel** focused, so Enter or Space never
  confirms a destructive action by accident.

Keyboard shortcuts act only in the active host window, never while typing in a
field (except Escape in the response desk), and never while a menu or dialog is
open. Buzzer keys are also ignored while a menu or dialog is open, including
keys relayed from the board window.

### Daily Doubles

A Daily Double belongs to the contestant currently in control and never opens
normal buzzing.

1. Select the Daily Double tile. The wager controls appear inside the response
   desk. The responder defaults to the contestant in control; choosing a
   different responder does not move control.
2. Enter an integer wager in the displayed range and select **Set Wager** (or
   press Enter). A wager outside the range is never accepted. The field starts empty; the **Min** and **Max** chips fill it.
   The minimum is $5; the maximum is the greater of the contestant's score and
   the highest value in the current round. **Edit wager** changes it any time
   before the ruling.
3. Read the clue and select **Correct** or **Incorrect**. The wager is added or
   deducted, the clue is marked used, and the board returns to the grid.

The board names the wagering contestant. The wager amount is host-only unless
**Show Wagers on Board** is enabled.

### Round transitions

**Advance** moves to the next round: Round 1 to Double Jeopardy (a fresh
30-clue board), Double Jeopardy to Final Jeopardy. When every clue is played
the board shows a round-complete plate and **Advance** proceeds directly; with
unplayed clues left it asks for confirmation first.

The **Game** menu holds the less frequent controls, each behind a confirmation:
**Round 1**, **Round 2**, **Start Final Jeopardy**, **Reset scores**, and **New
game**. Jumping to a round keeps the clues already played in it. Round jumps
are unavailable while a clue is open.

### Final Jeopardy and the winner

Final Jeopardy opens on a title card; the category stays hidden until revealed.
Use the host's workflow in order:

1. **Reveal Category** sends the category to the audience board.
2. **Open Wagers**, enter a wager from $0 through each contestant's current
   non-negative score, then select **Confirm Wagers**. A wager above the score
   shows **Maximum wager is $X** and blocks **Confirm Wagers**. A wager can
   still be edited afterwards; the edited value is the one scored. If a later
   score correction leaves a confirmed wager above the score, the row shows a
   warning instead of blocking.
3. Select **Reveal Clue** and collect the contestants' written answers.
4. Enter every response and select **Confirm Responses**. Typed responses are
   saved as you type, so a host reload keeps them.
5. Mark every contestant **Correct** or **Incorrect**. Nothing appears on the
   board yet. A ruling can be flipped or cleared (**Clear ruling**) until the
   winner is shown, and the score follows.
6. Reveal each contestant on the board with that row's reveal button. Each
   press reveals the next step (with the default rules: the ruling, then the
   final score) until the button reads **Revealed**. Final scores do not appear
   anywhere on the board before this.
7. Select **Show correct response on board** when ready.
8. Select **Show Winner on Board**. An exact tie for first place shows
   co-champions.

During Final, the **Score corrections** panel in the left column provides the
same score adjustments and recent-clue fixes as during the rounds. **Reset
scores** during Final returns Final to the wager stage (the category stays
revealed) so wagers are collected again against the new scores.

The display settings can keep Final wagers and responses host-only or include
them in the audience reveal.

## Rules

**Game Rules Configuration** offers:

- **Wrong Answer Subtracts Value** (on)
- **Lock Out Wrong Responder** (on)
- **Host opens buzzers manually** (off)
- **Response Timeout (seconds)** (10; empty or 0 hides the countdown)
- **Show Correct Response on Board** (off)
- **Show Wagers on Board** (off)
- **Show Responses on Board (Final Jeopardy)** (off)

Changes take effect with **Apply Rules**. The former **Allow Negative Scores**,
**Buzzer Timeout**, and custom clue-value settings were removed: scores may
always go negative, and clue values come from the loaded game set.

## Synchronization and recovery

The host owns the complete game state and sends updates to the board through
`BroadcastChannel`, with `window.postMessage` support for the popup relationship.
If the board is reloaded during a board, clue, buzz, Daily Double, or Final
Jeopardy state, it requests a fresh authoritative snapshot from the host. A
serialized local snapshot is also available as a recovery fallback.

If synchronization is lost, confirm that both pages use the same origin and
browser profile, keep the host open, and reopen the audience window with
**Open Board**.

### Host reload and session resume

The host saves the game in the browser's local storage after every change.
Reloading or closing the host during a game prompts for confirmation. When the
host opens again and finds a saved game, it offers **Resume game** (scores,
played clues, the game's own rules, and the undo history are restored) or
**Start fresh** (the saved game is discarded). The board shows nothing new
until the choice is made.

Only one host window controls a game. A second `/host` tab in the same browser
profile is **Read-only**: it mirrors the game and cannot change it. **Take
over** makes that tab the controlling host. If the controlling window closes or
stops responding, the read-only tab says **Host window closed** and offers
**Take over this game**; it never takes over by itself.

## Verification

```powershell
npm run verify:quick
npm run test:archive
npm run test:e2e
npm run test:visual
npm run test:receipt
npm run record:game
npm audit --audit-level=high
npm run verify
```

- `verify:quick` creates a production build and runs the app Vitest tests in
  jsdom and deterministic archive-tooling tests in Node.
- `test:archive` covers original HTML conversion, validation failures, CLI
  arguments, safe file publication, and bounded network failures.
- `test:e2e` runs 48 Playwright tests covering setup, popup synchronization,
  reload recovery, scoring, control, Daily Doubles, round transitions, Final
  Jeopardy, undo and corrections, host session resume and the read-only second
  host, buzzer input, the Game menu, long content, media fallbacks, original
  archive-CLI file import, accessibility, and the approved presentation states.
- `test:visual` compares seventeen named host and board states with committed
  screenshots at the required viewports.
- `test:receipt` plays all 60 clues and Final Jeopardy, announces a winner, and
  records screenshots, a trace, both page videos, and an HTML report.
- `record:game` runs that same full episode with the bundled questions and three
  default contestants. It saves named `game-board.webm` and `host-board.webm`
  recordings and attaches both to the HTML report.
- `npm audit --audit-level=high` is the online security check and fails for any
  unresolved high or critical finding.
- `verify` runs the production build, unit tests, complete browser suite
  (including visual comparisons), and the full-game receipt.

Each Playwright command starts and owns an Angular server on an available local
port, so an old process on port 4200 cannot contaminate a run. To test an already
running server instead, set `PLAYWRIGHT_BASE_URL` before invoking the command.

The latest verification artifacts are written to:

- `playwright-report/index.html` — self-contained HTML report
- `test-results/` — traces, screenshots, videos, and test attachments
- `e2e/visual.spec.ts-snapshots/` — seventeen committed visual baselines

Playwright clears its generated output at the start of a run. Run
`npm run test:receipt` last when you want the complete-game evidence to remain in
`test-results/` and `playwright-report/`.

To record a custom question pack and contestant roster, pass a valid game-set JSON
file plus two or three comma-separated `Name:Key` pairs:

```powershell
npm run record:game -- --game-set .\src\assets\game-sets\sample-game.json --players "Ada:A,Grace:S,Linus:D"
```

The automation configures the contestants, imports the questions, explicitly
starts Round 1, plays every regular clue and Daily Double through both rounds,
completes Final Jeopardy, and shows the winner. The host and audience board share
one browser context so synchronization matches production. The named videos,
state assertions, screenshots, trace, and report are emitted beneath
`test-results/` and `playwright-report/`.

Only update visual baselines after reviewing the expected, actual, and diff
images and confirming that the change still satisfies the visual rubric:

```powershell
npm run test:visual:update
```

## Project references

- `spec.md` — product behavior and content model
- `docs/visual-rubric.md` — measurable 1920x1080 presentation criteria
- `docs/verification-status.md` — current test coverage and artifact status
- `docs/security-audit.md` — dependency findings and upgrade record
- `.agents/skills/jeopardy-iteration/references/acceptance-matrix.md` — completion
  evidence for every acceptance criterion
- `AGENTS.md` — repository development and verification workflow
