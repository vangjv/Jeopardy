import { expect, Page, test } from '@playwright/test';
import {
  boardPodium,
  buzz,
  chooseGameMenuItem,
  collectBrowserDiagnostics,
  configurePlayers,
  expectNoBrowserErrors,
  expectRoundOneBoard,
  finalRow,
  hostScore,
  importGameObject,
  loadGame,
  loadSampleGame,
  openBoardFromHost,
  openHost,
  playFinalToAdjudication,
  readSampleGame,
  revealFinalPlayer,
  selectDailyDouble,
  selectFirstClue,
  setRule,
  startFinalJeopardy,
} from './helpers/game';

const correct = (host: Page) => host.getByRole('button', { name: 'Correct', exact: true });
const incorrect = (host: Page) => host.getByRole('button', { name: 'Incorrect', exact: true });
const controlRow = (host: Page) => host.locator('app-buzzer-panel .player-row.active-control');
const undo = (host: Page) => host.getByTestId('undo');
const backToBoard = (host: Page) => host.getByTestId('back-to-board');

async function start(page: Page) {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);
  await expectRoundOneBoard(board);
  await page.bringToFront();
  return { board, hostDiagnostics, boardDiagnostics };
}

test('a double-click on Incorrect rules once and never lands on a score or control button', async ({
  page,
}) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);

  // Last eligible contestant: the desk collapses under the pointer on the first click.
  await selectFirstClue(page, board);
  await buzz(page, board, 'A', 'Player 1');
  await incorrect(page).click();
  await buzz(page, board, 'S', 'Player 2');
  await incorrect(page).click();
  await buzz(page, board, 'D', 'Player 3');
  await incorrect(page).dblclick();
  // Wherever the layout puts them, the row buttons ignore a pointer click that
  // arrives straight after the ruling (the second half of a double-click).
  await page.getByRole('button', { name: 'Give board control to Player 3' }).click();
  await page.getByRole('button', { name: /^Add \$200 to Player 2/ }).click();
  await page.getByRole('button', { name: 'Custom score adjustment for Player 1' }).click();

  await expect(page.getByText('Choose the next clue')).toBeVisible();
  await expectRoundOneBoard(board, 29);
  for (const name of ['Player 1', 'Player 2', 'Player 3']) {
    await expect(hostScore(page, name)).toHaveText('-$200');
    await expect(boardPodium(board, name)).toContainText('-$200');
  }
  await expect(controlRow(page)).toHaveCount(1);
  await expect(controlRow(page)).toContainText('Player 1');
  await expect(page.locator('app-buzzer-panel .adjust-form')).toHaveCount(0);
  await expect(undo(page)).toHaveText(/Undo: Incorrect – Player 3 -\$200/);

  // The same on a Daily Double, which closes on its only ruling.
  await page.waitForTimeout(700);
  await page.getByRole('button', { name: 'Give board control to Player 2' }).click();
  await expect(controlRow(page)).toContainText('Player 2');
  await selectDailyDouble(page, board);
  await page.getByRole('spinbutton', { name: 'Wager Amount' }).fill('300');
  await page.getByRole('button', { name: 'Set Wager' }).click();
  await incorrect(page).dblclick();
  await page.getByRole('button', { name: 'Give board control to Player 1' }).click();
  await page.getByRole('button', { name: /^Subtract \$\d+ from Player 3/ }).click();
  await expect(page.getByText('Choose the next clue')).toBeVisible();
  await expect(hostScore(page, 'Player 2')).toHaveText('-$500');
  await expect(hostScore(page, 'Player 1')).toHaveText('-$200');
  await expect(hostScore(page, 'Player 3')).toHaveText('-$200');
  await expect(controlRow(page)).toHaveCount(1);
  await expect(controlRow(page)).toContainText('Player 2');
  await expect(page.locator('app-buzzer-panel .adjust-form')).toHaveCount(0);

  // The guard is short: a deliberate click a moment later works.
  await page.waitForTimeout(700);
  await page.getByRole('button', { name: /^Add \$\d+ to Player 3/ }).click();
  await expect(hostScore(page, 'Player 3')).not.toHaveText('-$200');

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('with "Show Correct Response on Board" on, a finished clue stays up with its answer until Back to board', async ({
  page,
}) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);
  await setRule(page, 'Display Rules', 'Show Correct Response on Board');
  const firstCell = page.locator('[data-clue-id="clue-1-1-1"]');
  const boardAnswer = board.locator('.clue-display .correct-response');

  // Correct: scored at once, but the clue and its answer stay on the board.
  await selectFirstClue(page, board);
  await expect(boardAnswer).toHaveCount(0);
  await buzz(page, board, 'S', 'Player 2');
  await correct(page).click();
  await expect(hostScore(page, 'Player 2')).toHaveText('$200');
  await expect(boardPodium(board, 'Player 2')).toContainText('$200');
  await expect(board.getByText('This is the capital of France')).toBeVisible();
  await expect(boardAnswer).toContainText('What is Paris?');
  await expect(board.locator('.buzz-indicator')).not.toBeVisible();
  await expect(page.locator('.status-pill')).toHaveText(/Answer on board/);
  await expect(page.getByText('Correct response is on the board')).toBeVisible();
  await expect(correct(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cancel clue' })).toHaveCount(0);
  await expect(firstCell).toHaveClass(/used/);
  // Buzzer keys do nothing now.
  await page.keyboard.press('A');
  await expect(board.locator('.buzz-indicator')).not.toBeVisible();

  // Undo goes back through the ruling: the clue is open again with the buzz.
  await expect(undo(page)).toHaveText(/Undo: Correct – Player 2 \+\$200/);
  await undo(page).click();
  await expect(hostScore(page, 'Player 2')).toHaveText('$0');
  await expect(page.locator('.responder-banner')).toContainText('Player 2');
  await expect(boardAnswer).toHaveCount(0);
  await expect(firstCell).not.toHaveClass(/used/);

  // Rule again; "Back to board" has focus, so Enter takes the clue down.
  await correct(page).click();
  await expect(boardAnswer).toContainText('What is Paris?');
  await expect(backToBoard(page)).toBeFocused();
  await page.waitForTimeout(700);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Choose the next clue')).toBeVisible();
  await expectRoundOneBoard(board, 29);
  await expect(hostScore(page, 'Player 2')).toHaveText('$200');
  await expect(controlRow(page)).toContainText('Player 2');
  // Going back is not an undo step: one Undo still reverses the ruling.
  await expect(undo(page)).toHaveText(/Undo: Correct – Player 2 \+\$200/);

  // No response also leaves the answer up.
  await page.locator('[data-clue-id="clue-1-1-2"]').click();
  await expect(board.locator('.clue-display .clue-text')).toBeVisible();
  await page.getByRole('button', { name: 'Close clue' }).click();
  await expect(boardAnswer).toBeVisible();
  await expect(page.locator('[data-clue-id="clue-1-1-2"]')).toHaveClass(/used/);
  await page.waitForTimeout(700);
  await backToBoard(page).click();
  await expectRoundOneBoard(board, 28);

  // A Daily Double ruled incorrect stays up with the answer too.
  await selectDailyDouble(page, board);
  await page.getByRole('spinbutton', { name: 'Wager Amount' }).fill('100');
  await page.getByRole('button', { name: 'Set Wager' }).click();
  await incorrect(page).click();
  await expect(hostScore(page, 'Player 2')).toHaveText('$100');
  await expect(boardAnswer).toBeVisible();
  await expect(page.getByRole('spinbutton', { name: 'Wager Amount' })).toHaveCount(0);
  await page.waitForTimeout(700);
  await backToBoard(page).click();
  await expectRoundOneBoard(board, 27);

  // A reload of the board while the answer is up keeps it up.
  await page.locator('[data-clue-id="clue-1-1-3"]').click();
  await buzz(page, board, 'A', 'Player 1');
  await correct(page).click();
  await expect(boardAnswer).toBeVisible();
  await board.reload();
  await expect(boardAnswer).toBeVisible();
  await page.waitForTimeout(700);
  await backToBoard(page).click();
  await expectRoundOneBoard(board, 26);

  // Off (the default): the clue closes on the ruling, as before.
  await setRule(page, 'Display Rules', 'Show Correct Response on Board');
  await page.locator('[data-clue-id="clue-1-1-4"]').click();
  await buzz(page, board, 'A', 'Player 1');
  await correct(page).click();
  await expect(page.getByText('Choose the next clue')).toBeVisible();
  await expectRoundOneBoard(board, 25);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('manual adjustments are listed with their note and can be voided; one adjustment is capped', async ({
  page,
}) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);
  const adjustments = page.getByTestId('manual-adjustment');
  await expect(adjustments).toHaveCount(0);

  await page.getByRole('button', { name: 'Custom score adjustment for Player 3' }).click();
  const form = page.getByRole('group', { name: 'Adjust Player 3 score' });
  const amount = form.getByRole('spinbutton', { name: 'Adjustment amount for Player 3' });

  // Over the cap: explained, nothing applied.
  await amount.fill('100001');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(form.getByRole('alert')).toHaveText(
    'One adjustment can be at most $100,000. Enter a smaller amount.',
  );
  await expect(hostScore(page, 'Player 3')).toHaveText('$0');
  await expect(adjustments).toHaveCount(0);

  // The note field is wide enough to read what is typed.
  const note = form.getByRole('textbox', { name: 'Adjustment note for Player 3' });
  expect((await note.boundingBox())!.width).toBeGreaterThan(250);
  await amount.fill('1250');
  await note.fill('Judges reversed clue 4');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(hostScore(page, 'Player 3')).toHaveText('$1,250');

  await page.getByRole('button', { name: /^Subtract \$200 from Player 1/ }).click();
  await expect(hostScore(page, 'Player 1')).toHaveText('-$200');

  // Newest first, each with amount, player, note and time.
  await expect(adjustments).toHaveCount(2);
  await expect(adjustments.nth(0)).toContainText('-$200');
  await expect(adjustments.nth(0)).toContainText('Player 1');
  await expect(adjustments.nth(1)).toContainText('+$1,250');
  await expect(adjustments.nth(1)).toContainText('Player 3');
  await expect(adjustments.nth(1)).toContainText('Judges reversed clue 4');
  await expect(adjustments.nth(1).locator('.adjust-time')).toHaveText(/^\d{1,2}:\d{2} [AP]M$/);

  await page.getByRole('button', { name: 'Void adjustment: Player 3 +$1,250' }).click();
  await expect(hostScore(page, 'Player 3')).toHaveText('$0');
  await expect(boardPodium(board, 'Player 3')).toContainText('$0');
  await expect(adjustments).toHaveCount(1);
  await expect(undo(page)).toHaveText(/Undo: Void adjustment – Player 3 \+\$1,250/);
  await undo(page).click();
  await expect(hostScore(page, 'Player 3')).toHaveText('$1,250');
  await expect(adjustments).toHaveCount(2);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('buzzer keys are ignored while a menu or confirmation dialog is open, including keys relayed from the board', async ({
  page,
}) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);
  const indicator = board.locator('.buzz-indicator');

  await selectFirstClue(page, board);
  await expect(page.getByText('Listening for a buzz')).toBeVisible();

  // Game menu open.
  await page.getByRole('button', { name: 'Game menu' }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  // 6.13: destructive items sit below a divider and are styled as dangerous.
  await expect(page.getByRole('menu').locator('mat-divider')).toHaveCount(1);
  await expect(page.getByRole('menuitem', { name: 'Reset scores' })).toHaveClass(/menu-danger/);
  await expect(page.getByRole('menuitem', { name: 'New game' })).toHaveClass(/menu-danger/);
  await page.keyboard.press('A');
  await board.bringToFront();
  await board.keyboard.press('S');
  await page.bringToFront();
  await page.waitForTimeout(400);
  await expect(indicator).not.toBeVisible();
  await expect(page.getByText('Listening for a buzz')).toBeVisible();
  await page.locator('.cdk-overlay-backdrop').click({ position: { x: 5, y: 500 } });
  await expect(page.getByRole('menu')).toHaveCount(0);

  // Confirmation dialog open (removing a contestant mid-game).
  await page.getByRole('button', { name: /Game setup/ }).click();
  await page.getByRole('button', { name: 'Remove Player 3', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Remove Player 3?');
  // 6.9: the safe choice has focus, so Enter or Space cannot confirm by accident.
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('S');
  await board.bringToFront();
  await board.keyboard.press('A');
  await page.bringToFront();
  await page.waitForTimeout(400);
  await expect(indicator).not.toBeVisible();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(hostScore(page, 'Player 3')).toHaveText('$0');

  // With nothing in the way the same keys buzz again.
  await board.bringToFront();
  await board.keyboard.press('S');
  await expect(indicator.locator('.player-name')).toHaveText('Player 2');

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('removing a contestant mid-game asks first, removes them everywhere and can be undone', async ({
  page,
}) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);
  await selectFirstClue(page, board);
  await buzz(page, board, 'D', 'Player 3');
  await correct(page).click();
  await expect(hostScore(page, 'Player 3')).toHaveText('$200');

  await page.getByRole('button', { name: /Game setup/ }).click();
  await page.getByRole('button', { name: 'Remove Player 3', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Remove Player 3?');
  await expect(dialog).toContainText('Player 3 leaves the game with $200.');
  await expect(dialog).toContainText('You can bring them back with Undo.');

  // Cancel keeps the contestant.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(hostScore(page, 'Player 3')).toHaveText('$200');
  await expect(boardPodium(board, 'Player 3')).toHaveCount(1);

  // Confirm removes them from the host and the board; control moves off them.
  await page.getByRole('button', { name: 'Remove Player 3', exact: true }).click();
  await dialog.getByRole('button', { name: 'Remove player' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('app-buzzer-panel .player-row')).toHaveCount(2);
  await expect(board.locator('.player-score')).toHaveCount(2);
  await expect(boardPodium(board, 'Player 3')).toHaveCount(0);
  await expect(controlRow(page)).not.toContainText('Player 3');

  // Undo brings them back with their score.
  await undo(page).click();
  await expect(hostScore(page, 'Player 3')).toHaveText('$200');
  await expect(boardPodium(board, 'Player 3')).toContainText('$200');

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('the focus banner tells a focused board window from another application', async ({ page }) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);
  await selectFirstClue(page, board);
  const banner = page.getByTestId('focus-banner');
  await expect(banner).toHaveCount(0);

  // Host loses focus while the board window has it: buzzers still work.
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(banner).toContainText('Board window has focus — buzzers work');
  await expect(banner).not.toContainText('Buzzers inactive');
  await board.keyboard.press('A');
  await expect(board.locator('.buzz-indicator .player-name')).toHaveText('Player 1');

  // Neither window has focus (another application): the warning is shown.
  await board.evaluate(() => {
    document.hasFocus = () => false;
    window.dispatchEvent(new Event('blur'));
  });
  await expect(banner).toContainText('Buzzers inactive — click here');

  // The board gets focus back: the wording follows within one heartbeat.
  await board.evaluate(() => {
    document.hasFocus = () => true;
    window.dispatchEvent(new Event('focus'));
  });
  await expect(banner).toContainText('Board window has focus — buzzers work');

  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(banner).toHaveCount(0);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('an observer whose host window closed is told so and can take over', async ({
  page,
  context,
}) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);
  await selectFirstClue(page, board);
  await buzz(page, board, 'A', 'Player 1');
  await correct(page).click();
  await expectRoundOneBoard(board, 29);

  const second = await context.newPage();
  const secondDiagnostics = collectBrowserDiagnostics(second);
  await second.goto('/host');
  await expect(second.getByText('Read-only')).toBeVisible();
  await expect(second.getByTestId('primary-lost')).toHaveCount(0);

  // The primary host window closes.
  await page.close();
  const lost = second.getByTestId('primary-lost');
  await expect(lost).toBeVisible({ timeout: 15_000 });
  await expect(lost).toHaveAttribute('role', 'alert');
  await expect(lost).toContainText('Host window closed');
  await expect(second.getByText('Another host window is running this game')).toHaveCount(0);
  // It does not promote itself: the console is still read-only until asked.
  await expect(second.locator('.host-content')).toHaveAttribute('inert', '');

  // 6.14: meanwhile the board says it is waiting for the host.
  const chip = board.locator('.host-wait-chip');
  await expect(chip).toBeVisible({ timeout: 15_000 });
  const chipBox = (await chip.boundingBox())!;
  // It sits in the gap between the stage and the podiums: it touches no grid
  // tile, no category header and no podium.
  const overlapped = await board.evaluate(() => {
    const chipRect = document.querySelector('.host-wait-chip')!.getBoundingClientRect();
    return [...document.querySelectorAll('.category-header, .clue-cell, .player-score')].filter(
      element => {
        const rect = element.getBoundingClientRect();
        return (
          rect.left < chipRect.right &&
          rect.right > chipRect.left &&
          rect.top < chipRect.bottom &&
          rect.bottom > chipRect.top
        );
      },
    ).length;
  });
  expect(overlapped).toBe(0);
  expect(Math.abs(chipBox.x + chipBox.width / 2 - 960)).toBeLessThanOrEqual(2);

  await lost.getByRole('button', { name: 'Take over this game' }).click();
  await expect(lost).toHaveCount(0);
  await expect(chip).toHaveCount(0);
  await expect(second.getByText('Read-only')).toHaveCount(0);
  await expect(second.locator('.host-content')).not.toHaveAttribute('inert', '');
  await expect(hostScore(second, 'Player 1')).toHaveText('$200');

  // The game carries on from the surviving window, on the same board.
  await second.locator('[data-clue-id="clue-1-1-2"]').click();
  await expect(board.locator('.clue-display .clue-text')).toBeVisible();
  await buzz(second, board, 'S', 'Player 2');
  await correct(second).click();
  await expectRoundOneBoard(board, 28);
  await expect(boardPodium(board, 'Player 2')).toContainText('$400');

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics, secondDiagnostics);
  await second.close();
  await board.close();
});

test('Final wagers over the score are blocked, and Reset scores returns Final to the wager stage', async ({
  page,
}) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);
  await selectFirstClue(page, board);
  await buzz(page, board, 'A', 'Player 1');
  await correct(page).click();
  await expect(hostScore(page, 'Player 1')).toHaveText('$200');

  await startFinalJeopardy(page);
  await page.getByRole('button', { name: 'Reveal Category' }).click();
  await page.getByRole('button', { name: 'Open Wagers' }).click();
  const wager = (name: string) => page.getByRole('spinbutton', { name: `${name} Wager`, exact: true });
  const confirmWagers = page.getByRole('button', { name: 'Confirm Wagers' });

  // 6.7: a wager above the score cannot be confirmed.
  await wager('Player 1').fill('5000');
  await wager('Player 2').fill('0');
  await wager('Player 3').fill('0');
  const row = page.locator('.player-adjudication').filter({ hasText: 'Player 1' });
  await expect(row.getByRole('alert')).toHaveText('Maximum wager is $200');
  await expect(wager('Player 1')).toHaveAttribute('aria-invalid', 'true');
  await expect(confirmWagers).toBeDisabled();
  await wager('Player 1').fill('200');
  await expect(row.getByRole('alert')).toHaveCount(0);
  await expect(confirmWagers).toBeEnabled();
  await confirmWagers.click();
  await page.getByRole('button', { name: 'Reveal Clue' }).click();

  // 6.16: typed response text is kept without leaving the field, and without one undo step per key.
  const response = page.getByRole('textbox', { name: "Player 1's Response", exact: true });
  await expect(response).toBeEnabled();
  await response.pressSequentially('Who is Ada Lovelace', { delay: 15 });
  await page.waitForTimeout(600);
  await expect(undo(page)).not.toHaveText(/response/i);
  await page.reload();
  await page.getByRole('button', { name: 'Resume game' }).click();
  await expect(response).toHaveValue('Who is Ada Lovelace');

  // 6.6: Reset scores in Final says what happens and goes back to wagers.
  const boardCategory = board.locator('.final-jeopardy-display .category-name');
  const category = ((await boardCategory.textContent()) ?? '').trim();
  expect(category.length).toBeGreaterThan(0);
  await chooseGameMenuItem(page, 'Reset scores');
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText(
    'Final Jeopardy goes back to the wager stage (the category stays revealed)',
  );
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Reset scores' }).click();
  await expect(dialog).toBeHidden();
  await expect(boardPodium(board, 'Player 1')).toContainText('$0');
  await expect(confirmWagers).toBeVisible();
  await expect(wager('Player 1')).toBeVisible();
  await expect(board.getByText('Make your wagers...')).toBeVisible();
  await expect(boardCategory).toHaveText(category);
  // With $0 nobody can wager more than $0 now.
  await wager('Player 1').fill('200');
  await expect(row.getByRole('alert')).toHaveText('Maximum wager is $0');
  await expect(confirmWagers).toBeDisabled();

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('loading another game mid-game asks in the host dialog and says what is lost', async ({
  page,
}) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);
  let nativeDialogs = 0;
  page.on('dialog', dialog => {
    nativeDialogs += 1;
    void dialog.dismiss();
  });
  await selectFirstClue(page, board);
  await buzz(page, board, 'A', 'Player 1');
  await correct(page).click();
  await expect(hostScore(page, 'Player 1')).toHaveText('$200');

  await page.getByRole('button', { name: /Game setup/ }).click();
  await page.locator('.library-entry').filter({ hasText: 'Sample' }).click();
  await page.getByRole('button', { name: 'Load game' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Replace the game in progress?');
  await expect(dialog).toContainText('every score returns to $0');
  await expect(dialog).toContainText('This cannot be undone.');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();

  // Cancel (Enter on the focused button) keeps the game.
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(hostScore(page, 'Player 1')).toHaveText('$200');
  await expectRoundOneBoard(board, 29);

  await page.getByRole('button', { name: 'Load game' }).click();
  await dialog.getByRole('button', { name: 'Load and reset' }).click();
  await expect(dialog).toBeHidden();
  await expect(hostScore(page, 'Player 1')).toHaveText('$0');
  await expectRoundOneBoard(board, 30);
  expect(nativeDialogs).toBe(0);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('lockout, cancel and return-to-board messages say exactly what happened', async ({ page }) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);

  // 6.10: one "Locked out" chip, even after the locked-out contestant buzzes again.
  await selectFirstClue(page, board);
  await buzz(page, board, 'A', 'Player 1');
  await incorrect(page).click();
  const rowOne = page.locator('app-buzzer-panel .player-row').filter({ hasText: 'Player 1' });
  await expect(rowOne.getByText('Locked out', { exact: true })).toHaveCount(1);
  await page.keyboard.press('A');
  await expect(rowOne.locator('.locked-label.rebuzzed')).toHaveCount(1);
  await expect(rowOne.getByText(/locked out/i)).toHaveCount(1);

  // 6.15: cancelling says that the ruling was voided.
  await page.getByRole('button', { name: 'Cancel clue' }).click();
  await expect(page.getByText('Choose the next clue')).toBeVisible();
  await expect(page.locator('mat-snack-bar-container')).toContainText(
    "Rulings from this clue were voided: Player 1's -$200 is removed.",
  );
  await expect(hostScore(page, 'Player 1')).toHaveText('$0');

  // 6.12: the return-to-board dialog names the amounts that go away.
  await selectFirstClue(page, board);
  await buzz(page, board, 'S', 'Player 2');
  await correct(page).click();
  await expect(hostScore(page, 'Player 2')).toHaveText('$200');
  await page.getByRole('button', { name: 'Fix World Geography $200' }).click();
  await page.getByRole('menuitem', { name: 'Return to board…' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText("Its rulings are voided: Player 2's +$200 is removed.");
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(hostScore(page, 'Player 2')).toHaveText('$200');

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('a Daily Double with 40-character names fits a 1440x900 host: no sideways scroll, and the column says more is below', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await configurePlayers(page, [
    { name: 'Bartholomew Montgomery-Featherstonehaugh', buzzerKey: 'A' },
    { name: 'Wolfeschlegelsteinhausenbergerdorffvoral', buzzerKey: 'S' },
    { name: 'Zoe', buzzerKey: 'D' },
  ]);
  await loadGame(page);
  await page.bringToFront();
  const column = page.locator('.left-column');
  const sideways = () => column.evaluate(element => element.scrollWidth - element.clientWidth);
  const hint = page.getByTestId('scroll-hint');
  await expect(hint).toHaveCount(0);

  // Even when setup left the column scrolled down, a new clue shows the top of the desk.
  await column.evaluate(element => element.scrollTo(0, element.scrollHeight));
  await selectDailyDouble(page, board);
  await expect(page.getByTestId('host-answer-key')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('spinbutton', { name: 'Wager Amount' })).toBeFocused();
  expect(await column.evaluate(element => element.scrollTop)).toBe(0);
  expect(await sideways()).toBeLessThanOrEqual(0);

  await page.getByRole('spinbutton', { name: 'Wager Amount' }).fill('300');
  await page.getByRole('button', { name: 'Set Wager' }).click();
  expect(await sideways()).toBeLessThanOrEqual(0);
  // The wrapped 40-character names push the last contestant row below the fold:
  // that is the genuine overflow the hint is for.
  await expect(page.locator('app-buzzer-panel .player-row').last()).not.toBeInViewport({ ratio: 1 });
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText(/More below/);
  // "Edit" is not squeezed to an ellipsis by the long name beside it.
  const edit = page.getByRole('button', { name: 'Edit wager' });
  expect(await edit.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);

  // Scrolling the column brings every contestant row into view and clears the hint.
  await column.evaluate(element => element.scrollTo(0, element.scrollHeight));
  await expect(hint).toHaveCount(0);
  for (const name of ['Bartholomew', 'Wolfeschlegel', 'Zoe']) {
    await expect(page.locator('app-buzzer-panel .player-row').filter({ hasText: name })).toBeInViewport({
      ratio: 1,
    });
  }

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('Final result cards stay lined up when one contestant wrote nothing', async ({ page }) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);
  await setRule(page, 'Display Rules', 'Show Responses on Board (Final Jeopardy)');
  await page.getByRole('button', { name: /^Add \$200 to Player 1/ }).click();
  await page.getByRole('button', { name: /^Add \$200 to Player 3/ }).click();
  await startFinalJeopardy(page);
  await playFinalToAdjudication(page, [
    { name: 'Player 1', wager: '100', response: 'Who is William Henry Harrison?' },
    { name: 'Player 2', wager: '0', response: '' },
    { name: 'Player 3', wager: '200', response: 'Who is Zachary Taylor?' },
  ]);

  const tops = (selector: string) =>
    board
      .locator(`.player-result ${selector}`)
      .evaluateAll(elements => elements.map(element => Math.round(element.getBoundingClientRect().top)));
  const expectAligned = async () => {
    await expect(board.locator('.player-result .player-response')).toHaveCount(3);
    for (const selector of ['.player-response', '.result-ruling', '.result-score']) {
      const values = await tops(selector);
      expect(values).toHaveLength(3);
      expect(Math.max(...values) - Math.min(...values), selector).toBeLessThanOrEqual(1);
    }
  };

  await finalRow(page, 'Player 1').getByRole('button', { name: 'Correct', exact: true }).click();
  await finalRow(page, 'Player 2').getByRole('button', { name: 'Incorrect', exact: true }).click();
  await finalRow(page, 'Player 3').getByRole('button', { name: 'Incorrect', exact: true }).click();
  await revealFinalPlayer(page, 'Player 1');
  await expectAligned();
  await revealFinalPlayer(page, 'Player 2');
  await revealFinalPlayer(page, 'Player 3');
  await expectAligned();
  await expect(boardPodium(board, 'Player 1')).toContainText('$300');
  const emptyCard = board.locator('.player-result').filter({ hasText: 'Player 2' });
  await expect(emptyCard.locator('.player-response')).toHaveText('No response');

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('the desk keeps its place when a clue closes under the pointer', async ({ page }) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);
  const desk = page.locator('app-score-adjudication .score-adjudication');
  const panelTop = () =>
    page.locator('app-buzzer-panel').evaluate(element => Math.round(element.getBoundingClientRect().top));
  const underPointer = (x: number, y: number) =>
    page.evaluate(
      ([px, py]) => {
        const element = document.elementFromPoint(px, py);
        return {
          inDesk: element?.closest('app-score-adjudication') !== null,
          inScorePanel: element?.closest('app-buzzer-panel') !== null,
          button: element?.closest('button')?.getAttribute('aria-label') ?? null,
        };
      },
      [x, y],
    );

  for (const ruling of ['Incorrect', 'Correct'] as const) {
    await page.locator('app-game-board-control button.clue-cell:not([disabled])').first().click();
    await expect(board.locator('.clue-display .clue-text')).toBeVisible();
    if (ruling === 'Incorrect') {
      // Leave one eligible contestant so this Incorrect closes the clue.
      await buzz(page, board, 'A', 'Player 1');
      await incorrect(page).click();
      await buzz(page, board, 'S', 'Player 2');
      await incorrect(page).click();
    }
    await buzz(page, board, 'D', 'Player 3');
    const scoreBefore = await hostScore(page, 'Player 3').textContent();

    const button = page.getByRole('button', { name: ruling, exact: true });
    const box = (await button.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const deskBefore = (await desk.boundingBox())!;
    const panelBefore = await panelTop();

    await page.mouse.click(x, y);
    await expect(page.getByText('Choose the next clue')).toBeVisible();
    await expect(hostScore(page, 'Player 3')).not.toHaveText(scoreBefore!);

    // The point that was just clicked is still the desk, and no control at all.
    expect(await underPointer(x, y)).toEqual({ inDesk: true, inScorePanel: false, button: null });
    const deskAfter = (await desk.boundingBox())!;
    expect(Math.abs(deskAfter.height - deskBefore.height)).toBeLessThanOrEqual(1);
    expect(Math.abs((await panelTop()) - panelBefore)).toBeLessThanOrEqual(1);
    // A second click there (a double-click's tail) changes nothing.
    const scores = await page.locator('app-buzzer-panel .player-score').allTextContents();
    await page.mouse.click(x, y);
    expect(await page.locator('app-buzzer-panel .player-score').allTextContents()).toEqual(scores);
    await expect(page.locator('app-buzzer-panel .adjust-form')).toHaveCount(0);

    // Once the pointer leaves the desk it returns to its compact size.
    await page.mouse.move(1200, 600);
    await expect.poll(async () => (await desk.boundingBox())!.height).toBeLessThan(deskBefore.height - 40);
  }

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('a Daily Double at 1440x900 shows all three contestant rows without scrolling', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);
  const rows = page.locator('app-buzzer-panel .player-row');
  const column = page.locator('.left-column');
  const expectAllRowsVisible = async () => {
    await expect(rows).toHaveCount(3);
    for (let index = 0; index < 3; index += 1) {
      await expect(rows.nth(index)).toBeInViewport({ ratio: 1 });
    }
    expect(await column.evaluate(element => element.scrollTop)).toBe(0);
    // Setup and recent clues below the fold are not what "More below" is for.
    await expect(page.getByTestId('scroll-hint')).toHaveCount(0);
  };

  await selectDailyDouble(page, board);
  await expect(page.getByRole('spinbutton', { name: 'Wager Amount' })).toBeFocused();
  await expect(page.getByTestId('host-answer-key')).toBeInViewport({ ratio: 1 });
  // Amount, Min, Max and Set Wager share one line.
  const tops = await page
    .locator('app-daily-double-wager .wager-controls > *')
    .evaluateAll(elements => elements.map(element => Math.round(element.getBoundingClientRect().top + element.getBoundingClientRect().height / 2)));
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(2);
  await expectAllRowsVisible();

  await page.getByRole('spinbutton', { name: 'Wager Amount' }).fill('300');
  await page.getByRole('button', { name: 'Set Wager' }).click();
  await expect(correct(page)).toBeVisible();
  await expectAllRowsVisible();

  // The same holds for an ordinary clue with a buzz.
  await page.getByRole('button', { name: 'Cancel clue' }).click();
  await selectFirstClue(page, board);
  await buzz(page, board, 'A', 'Player 1');
  await expectAllRowsVisible();

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('the import control does nothing while the resume dialog is showing', async ({ page }) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);
  await selectFirstClue(page, board);
  await buzz(page, board, 'A', 'Player 1');
  await correct(page).click();
  await expect(hostScore(page, 'Player 1')).toHaveText('$200');

  await page.reload();
  const gate = page.getByRole('dialog');
  await expect(gate).toContainText('Resume');
  // Everything behind the dialog is inert, the import control included.
  await expect(page.locator('.host-shell')).toHaveAttribute('inert', '');
  expect(
    await page.locator('app-game-import input[type="file"]').evaluate(element => element.closest('[inert]') !== null),
  ).toBe(true);

  // Even a file pushed in by script is ignored: no error list, no staged preview.
  const broken = readSampleGame();
  broken.foo = 'bar';
  await importGameObject(page, broken, 'broken-game.json');
  await importGameObject(page, readSampleGame(), 'good-game.json');
  await page.waitForTimeout(500);
  await expect(page.locator('app-game-import .error-message')).toHaveCount(0);
  await expect(page.locator('app-game-import .preview')).toHaveCount(0);

  await gate.getByRole('button', { name: 'Resume game' }).click();
  await expect(gate).toHaveCount(0);
  await expect(page.locator('.host-shell')).not.toHaveAttribute('inert', '');
  await expect(hostScore(page, 'Player 1')).toHaveText('$200');
  // With the dialog gone (and the setup panel open) the same control works.
  await page.getByRole('button', { name: /^Game setup/ }).click();
  await importGameObject(page, broken, 'broken-game.json');
  await expect(page.locator('app-game-import .error-message')).toContainText(
    'Unknown property "foo" at the top level',
  );

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});
