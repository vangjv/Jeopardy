import { expect, Page, test } from '@playwright/test';
import {
  boardPodium,
  buzz,
  collectBrowserDiagnostics,
  expectNoBrowserErrors,
  expectRoundOneBoard,
  hostScore,
  loadSampleGame,
  openBoardFromHost,
  openHost,
  playFinalToAdjudication,
  selectFirstClue,
  startFinalJeopardy,
} from './helpers/game';

const correct = (host: Page) => host.getByRole('button', { name: 'Correct', exact: true });
const incorrect = (host: Page) => host.getByRole('button', { name: 'Incorrect', exact: true });
const controlRow = (host: Page) => host.locator('app-buzzer-panel .player-row.active-control');

async function start(page: Page) {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);
  await expectRoundOneBoard(board);
  return { board, hostDiagnostics, boardDiagnostics };
}

/** Open a clue by id, have one player buzz and rule them. */
async function playClue(
  host: Page,
  board: Page,
  clueId: string,
  key: string,
  name: string,
  ruling: 'correct' | 'incorrect' = 'correct',
): Promise<void> {
  await host.locator(`[data-clue-id="${clueId}"]`).click();
  await expect(board.locator('.clue-display .clue-text')).toBeVisible();
  await buzz(host, board, key, name);
  await (ruling === 'correct' ? correct(host) : incorrect(host)).click();
}

test('undo after Correct restores the score, the open clue and board control', async ({ page }) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);
  const undo = page.getByTestId('undo');
  // The first player holds control when a game is loaded.
  await expect(controlRow(page)).toContainText('Player 1');

  await selectFirstClue(page, board);
  await buzz(page, board, 'S', 'Player 2');
  await correct(page).click();
  await expectRoundOneBoard(board, 29);
  await expect(hostScore(page, 'Player 2')).toHaveText('$200');
  await expect(controlRow(page)).toContainText('Player 2');
  await expect(boardPodium(board, 'Player 2')).toContainText('CONTROL');
  await expect(undo).toBeEnabled();
  await expect(undo).toContainText('Undo: Correct – Player 2 +$200');

  // Undo with the button: the clue is open again with Player 2 still holding the buzz.
  await undo.click();
  await expect(hostScore(page, 'Player 2')).toHaveText('$0');
  await expect(controlRow(page)).toContainText('Player 1');
  await expect(page.locator('.responder-banner')).toContainText('Player 2');
  await expect(board.getByText('This is the capital of France')).toBeVisible();
  await expect(board.locator('.buzz-indicator .player-name')).toHaveText('Player 2');
  await expect(boardPodium(board, 'Player 2')).toContainText('$0');
  await expect(boardPodium(board, 'Player 1')).toContainText('CONTROL');
  await expect(boardPodium(board, 'Player 2')).not.toContainText('CONTROL');

  // Rule again, then undo with the keyboard shortcut.
  await correct(page).click();
  await expect(hostScore(page, 'Player 2')).toHaveText('$200');
  await expect(page.locator('[data-clue-id="clue-1-1-1"]')).toHaveClass(/used/);
  await page.keyboard.press('Control+z');
  await expect(hostScore(page, 'Player 2')).toHaveText('$0');
  await expect(page.locator('[data-clue-id="clue-1-1-1"]')).not.toHaveClass(/used/);
  await expect(board.getByText('This is the capital of France')).toBeVisible();

  // An undone Incorrect gives the deduction back and lifts the lockout.
  await incorrect(page).click();
  await expect(hostScore(page, 'Player 2')).toHaveText('-$200');
  await expect(page.locator('.lockout-player')).toHaveText('Player 2');
  await expect(boardPodium(board, 'Player 2')).toHaveClass(/locked-out/);
  await expect(boardPodium(board, 'Player 2')).toContainText('OUT');
  await page.keyboard.press('Control+z');
  await expect(hostScore(page, 'Player 2')).toHaveText('$0');
  await expect(page.locator('.lockout-player')).toHaveCount(0);
  await expect(boardPodium(board, 'Player 2')).not.toHaveClass(/locked-out/);
  await expect(page.locator('.responder-banner')).toContainText('Player 2');

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('a past ruling can be flipped, voided or credited to another player without moving control', async ({
  page,
}) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);

  await playClue(page, board, 'clue-1-1-1', 'A', 'Player 1');
  await playClue(page, board, 'clue-1-1-2', 'S', 'Player 2');
  await playClue(page, board, 'clue-1-1-3', 'D', 'Player 3');
  await expectRoundOneBoard(board, 27);
  await expect(hostScore(page, 'Player 1')).toHaveText('$200');
  await expect(hostScore(page, 'Player 2')).toHaveText('$400');
  await expect(hostScore(page, 'Player 3')).toHaveText('$600');
  await expect(controlRow(page)).toContainText('Player 3');
  await expect(page.locator('li.recent-clue')).toHaveCount(3);

  // Flip the oldest ruling, three clues later.
  await page.getByRole('button', { name: /^Fix World Geography \$200/ }).click();
  await page.getByRole('menuitem', { name: 'Flip Player 1 to incorrect' }).click();
  await expect(hostScore(page, 'Player 1')).toHaveText('-$200');
  await expect(boardPodium(board, 'Player 1')).toContainText('-$200');
  await expect(controlRow(page)).toContainText('Player 3');
  await expect(boardPodium(board, 'Player 3')).toContainText('CONTROL');

  // Void the second clue's ruling.
  await page.getByRole('button', { name: /^Fix World Geography \$400/ }).click();
  await page.getByRole('menuitem', { name: "Void Player 2's ruling" }).click();
  await expect(hostScore(page, 'Player 2')).toHaveText('$0');
  await expect(boardPodium(board, 'Player 2')).toContainText('$0');
  await expect(
    page.locator('li.recent-clue').filter({ hasText: '$400' }),
  ).toContainText('No ruling');

  // Credit the third clue to a different player.
  await page.getByRole('button', { name: /^Fix World Geography \$600/ }).click();
  await page.getByRole('menuitem', { name: 'Credit Player 1 instead' }).click();
  await expect(hostScore(page, 'Player 1')).toHaveText('$400');
  await expect(hostScore(page, 'Player 3')).toHaveText('$0');
  await expect(boardPodium(board, 'Player 1')).toContainText('$400');
  await expect(boardPodium(board, 'Player 3')).toContainText('$0');

  // None of the corrections moved control or put a clue back.
  await expect(controlRow(page)).toContainText('Player 3');
  await expect(boardPodium(board, 'Player 3')).toContainText('CONTROL');
  await expect(board.locator('.clue-cell.used')).toHaveCount(3);

  // Each correction is one undo step.
  await page.getByTestId('undo').click();
  await expect(hostScore(page, 'Player 1')).toHaveText('-$200');
  await expect(hostScore(page, 'Player 3')).toHaveText('$600');

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('scores can be adjusted manually by the quick step or a custom amount', async ({ page }) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);

  await playClue(page, board, 'clue-1-1-2', 'A', 'Player 1');
  await expect(hostScore(page, 'Player 1')).toHaveText('$400');

  // The quick buttons step by the last played clue's value.
  // (Row buttons ignore pointer clicks for 600 ms after a ruling: double-click guard.)
  await page.waitForTimeout(700);
  await page.getByRole('button', { name: /^Add \$400 to Player 2/ }).click();
  await expect(hostScore(page, 'Player 2')).toHaveText('$400');
  await expect(boardPodium(board, 'Player 2')).toContainText('$400');
  await page.getByRole('button', { name: /^Subtract \$400 from Player 1/ }).click();
  await page.getByRole('button', { name: /^Subtract \$400 from Player 1/ }).click();
  await expect(hostScore(page, 'Player 1')).toHaveText('-$400');
  await expect(boardPodium(board, 'Player 1')).toContainText('-$400');

  // Custom amount: rejected when empty, applied when valid.
  await page.getByRole('button', { name: 'Custom score adjustment for Player 3' }).click();
  const form = page.getByRole('group', { name: 'Adjust Player 3 score' });
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(form.getByRole('alert')).toBeVisible();
  await expect(hostScore(page, 'Player 3')).toHaveText('$0');
  await form.getByRole('spinbutton', { name: 'Adjustment amount for Player 3' }).fill('1250');
  await form.getByRole('textbox', { name: 'Adjustment note for Player 3' }).fill('Judges ruling');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(hostScore(page, 'Player 3')).toHaveText('$1,250');
  await expect(boardPodium(board, 'Player 3')).toContainText('$1,250');

  await page.getByRole('button', { name: 'Custom score adjustment for Player 3' }).click();
  await form.getByRole('spinbutton', { name: 'Adjustment amount for Player 3' }).fill('50');
  await form.getByRole('button', { name: 'Subtract', exact: true }).click();
  await expect(hostScore(page, 'Player 3')).toHaveText('$1,200');
  await expect(boardPodium(board, 'Player 3')).toContainText('$1,200');

  // Manual adjustments never move control and are undoable.
  await expect(controlRow(page)).toContainText('Player 1');
  await page.getByTestId('undo').click();
  await expect(hostScore(page, 'Player 3')).toHaveText('$1,250');

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('an open clue or an accidental Daily Double can be cancelled back to the board unplayed', async ({
  page,
}) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);
  const firstCell = page.locator('[data-clue-id="clue-1-1-1"]');
  const dailyDouble = page.locator('[data-clue-id="clue-1-2-3"]');

  // Escape cancels a clue nobody has answered.
  await selectFirstClue(page, board);
  await page.keyboard.press('Escape');
  await expect(page.getByText('Choose the next clue')).toBeVisible();
  await expectRoundOneBoard(board, 30);
  await expect(firstCell).toBeEnabled();
  await expect(firstCell).not.toHaveClass(/used/);

  // Cancelling after a ruling voids that ruling and clears the lockout.
  await selectFirstClue(page, board);
  await buzz(page, board, 'A', 'Player 1');
  await incorrect(page).click();
  await expect(hostScore(page, 'Player 1')).toHaveText('-$200');
  await page.getByRole('button', { name: 'Cancel clue' }).click();
  await expect(page.getByText('Choose the next clue')).toBeVisible();
  await expect(hostScore(page, 'Player 1')).toHaveText('$0');
  await expect(boardPodium(board, 'Player 1')).toContainText('$0');
  await expect(boardPodium(board, 'Player 1')).not.toHaveClass(/locked-out/);
  await expectRoundOneBoard(board, 30);
  await expect(board.locator('.clue-cell.used')).toHaveCount(0);

  // A Daily Double opened by mistake goes back unplayed and is still a Daily Double.
  await dailyDouble.click();
  await expect(board.getByText('DAILY DOUBLE')).toBeVisible();
  await expect(board.getByText('Awaiting wager...')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Choose the next clue')).toBeVisible();
  await expectRoundOneBoard(board, 30);
  await expect(dailyDouble).toBeEnabled();
  await expect(dailyDouble).not.toHaveClass(/used/);
  await expect(dailyDouble.locator('.dd-indicator')).toBeVisible();
  await expect(dailyDouble).toHaveAttribute('aria-label', /^Daily Double/);

  // ... also after its wager was set.
  await dailyDouble.click();
  await page.getByRole('spinbutton', { name: 'Wager Amount' }).fill('700');
  await page.getByRole('button', { name: 'Set Wager' }).click();
  await expect(board.getByText('The largest planet in our solar system')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel clue' }).click();
  await expectRoundOneBoard(board, 30);
  await expect(dailyDouble).not.toHaveClass(/used/);
  for (const name of ['Player 1', 'Player 2', 'Player 3']) {
    await expect(hostScore(page, name)).toHaveText('$0');
  }

  // Re-opened, it asks for a fresh wager.
  await dailyDouble.click();
  await expect(board.getByText('Awaiting wager...')).toBeVisible();
  await expect(page.getByRole('spinbutton', { name: 'Wager Amount' })).toHaveValue('');

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('a played clue can be returned to the board, voiding its rulings', async ({ page }) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);

  await playClue(page, board, 'clue-1-1-1', 'A', 'Player 1', 'incorrect');
  await buzz(page, board, 'S', 'Player 2');
  await correct(page).click();
  await playClue(page, board, 'clue-1-1-2', 'D', 'Player 3');
  await expectRoundOneBoard(board, 28);
  await expect(hostScore(page, 'Player 1')).toHaveText('-$200');
  await expect(hostScore(page, 'Player 2')).toHaveText('$200');
  await expect(controlRow(page)).toContainText('Player 3');

  await page.getByRole('button', { name: /^Fix World Geography \$200/ }).click();
  await page.getByRole('menuitem', { name: /Return to board/ }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('World Geography $200');
  // Declining leaves everything as it was.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(board.locator('.clue-cell.used')).toHaveCount(2);

  await page.getByRole('button', { name: /^Fix World Geography \$200/ }).click();
  await page.getByRole('menuitem', { name: /Return to board/ }).click();
  await dialog.getByRole('button', { name: 'Return to board' }).click();

  await expectRoundOneBoard(board, 29);
  await expect(board.locator('[data-clue-id="clue-1-1-1"]')).not.toHaveClass(/used/);
  await expect(page.locator('[data-clue-id="clue-1-1-1"]')).toBeEnabled();
  await expect(hostScore(page, 'Player 1')).toHaveText('$0');
  await expect(hostScore(page, 'Player 2')).toHaveText('$0');
  await expect(hostScore(page, 'Player 3')).toHaveText('$400');
  await expect(controlRow(page)).toContainText('Player 3');
  await expect(page.locator('li.recent-clue')).toHaveCount(1);

  // The returned clue can be played again.
  await playClue(page, board, 'clue-1-1-1', 'A', 'Player 1');
  await expect(hostScore(page, 'Player 1')).toHaveText('$200');
  await expectRoundOneBoard(board, 28);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('a Daily Double wager can be edited before the ruling and changing the responder keeps control', async ({
  page,
}) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);
  await expect(controlRow(page)).toContainText('Player 1');

  await page.locator('[data-clue-id="clue-1-2-3"]').click();
  await expect(board.getByText('DAILY DOUBLE')).toBeVisible();
  await expect(board.locator('.dd-responder')).toContainText('Player 1');

  // Someone else answers this Daily Double: control stays where it was.
  const responders = page.getByRole('group', { name: 'Daily Double responder' });
  await responders.getByRole('button', { name: 'Player 2' }).click();
  await expect(responders.getByRole('button', { name: 'Player 2' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(board.locator('.dd-responder')).toContainText('Player 2');
  await expect(controlRow(page)).toHaveCount(1);
  await expect(controlRow(page)).toContainText('Player 1');
  await expect(boardPodium(board, 'Player 1')).toContainText('CONTROL');
  await expect(boardPodium(board, 'Player 2')).not.toContainText('CONTROL');

  // Enter submits the wager.
  const wager = page.getByRole('spinbutton', { name: 'Wager Amount' });
  await wager.fill('300');
  await wager.press('Enter');
  await expect(page.locator('.wager-set')).toContainText('$300');
  await expect(page.locator('.responder-banner')).toContainText('Player 2');
  await expect(correct(page)).toContainText('+$300');

  // Edit it before ruling: the new amount is the one scored.
  await page.getByRole('button', { name: 'Edit wager' }).click();
  await wager.fill('500');
  await page.getByRole('button', { name: 'Set Wager' }).click();
  await expect(page.locator('.wager-set')).toContainText('$500');
  await expect(correct(page)).toContainText('+$500');
  await expect(incorrect(page)).toContainText('-$500');
  await incorrect(page).click();

  await expectRoundOneBoard(board, 29);
  await expect(hostScore(page, 'Player 2')).toHaveText('-$500');
  await expect(boardPodium(board, 'Player 2')).toContainText('-$500');
  await expect(hostScore(page, 'Player 1')).toHaveText('$0');
  // An incorrect Daily Double leaves control with the player who had it.
  await expect(controlRow(page)).toContainText('Player 1');

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('response timer expiry prompts the host and never changes the score', async ({ page }) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  await page.getByRole('button', { name: 'Buzzer Rules' }).click();
  await page.getByRole('spinbutton', { name: 'Response Timeout (seconds)' }).fill('2');
  await page.getByRole('button', { name: 'Apply Rules' }).click();
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);

  await selectFirstClue(page, board);
  await buzz(page, board, 'A', 'Player 1');
  await expect(page.locator('.countdown')).toBeVisible();
  await expect(board.locator('.response-countdown')).toHaveCount(1);
  await expect(page.locator('.time-up')).toHaveCount(0);

  // Time runs out: a prompt, no ruling.
  await expect(page.locator('.time-up')).toBeVisible({ timeout: 6_000 });
  await expect(page.locator('.time-up')).toContainText('Nothing was scored');
  await expect(hostScore(page, 'Player 1')).toHaveText('$0');
  await expect(boardPodium(board, 'Player 1')).toContainText('$0');
  await expect(page.locator('.responder-banner')).toContainText('Player 1');
  await expect(page.locator('.lockout-player')).toHaveCount(0);
  await expect(board.locator('.buzz-indicator .player-name')).toHaveText('Player 1');

  // "Keep listening" dismisses the prompt and still scores nothing.
  await page.getByRole('button', { name: 'Keep listening' }).click();
  await expect(page.locator('.time-up')).toHaveCount(0);
  await expect(page.locator('.responder-banner')).toContainText('Player 1');
  await expect(hostScore(page, 'Player 1')).toHaveText('$0');

  // Only an explicit ruling scores. A late Correct is still allowed.
  await correct(page).click();
  await expect(hostScore(page, 'Player 1')).toHaveText('$200');

  // "Rule incorrect" from the prompt is the host's own ruling.
  await page.locator('[data-clue-id="clue-1-1-2"]').click();
  await buzz(page, board, 'S', 'Player 2');
  await expect(page.locator('.time-up')).toBeVisible({ timeout: 6_000 });
  await expect(hostScore(page, 'Player 2')).toHaveText('$0');
  await page.getByRole('button', { name: 'Rule incorrect' }).click();
  await expect(hostScore(page, 'Player 2')).toHaveText('-$400');
  await expect(page.locator('.lockout-player')).toHaveText('Player 2');
  await expect(page.getByText('Listening for a buzz')).toBeVisible();

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('scores and earlier rulings stay correctable during Final Jeopardy', async ({ page }) => {
  const { board, hostDiagnostics, boardDiagnostics } = await start(page);

  await playClue(page, board, 'clue-1-1-1', 'A', 'Player 1');
  await playClue(page, board, 'clue-1-1-2', 'S', 'Player 2');
  await startFinalJeopardy(page);
  await expect(board.getByText('FINAL JEOPARDY')).toBeVisible();
  await expect(page.locator('app-game-board-control')).toHaveCount(0);

  await page.getByRole('button', { name: /Score corrections/ }).click();
  await page.getByRole('button', { name: 'Custom score adjustment for Player 3' }).click();
  const form = page.getByRole('group', { name: 'Adjust Player 3 score' });
  await form.getByRole('spinbutton', { name: 'Adjustment amount for Player 3' }).fill('300');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(hostScore(page, 'Player 3')).toHaveText('$300');
  await expect(boardPodium(board, 'Player 3')).toContainText('$300');
  // The Final table's pre-Final score follows the correction.
  await expect(
    page.locator('.player-adjudication').nth(2).locator('.cell-score .score'),
  ).toHaveText('$300');

  // An earlier clue ruling can still be flipped.
  await page.getByRole('button', { name: /^Fix World Geography \$400/ }).click();
  await page.getByRole('menuitem', { name: 'Flip Player 2 to incorrect' }).click();
  await expect(hostScore(page, 'Player 2')).toHaveText('-$400');
  await expect(boardPodium(board, 'Player 2')).toContainText('-$400');
  await expect(
    page.locator('.player-adjudication').nth(1).locator('.cell-score .score'),
  ).toHaveText('-$400');

  // Corrections remain possible once responses are being ruled.
  await playFinalToAdjudication(page, [
    { name: 'Player 1', wager: '100', response: 'Who is William Henry Harrison?' },
    { name: 'Player 2', wager: '0', response: 'Who is James Garfield?' },
    { name: 'Player 3', wager: '300', response: 'No response' },
  ]);
  await page.getByRole('button', { name: /^Subtract \$\d+ from Player 3/ }).click();
  await expect(hostScore(page, 'Player 3')).toHaveText('-$100');
  await expect(boardPodium(board, 'Player 3')).toContainText('-$100');

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});
