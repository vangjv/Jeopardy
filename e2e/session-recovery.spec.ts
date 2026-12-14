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
  selectFirstClue,
} from './helpers/game';

const correct = (host: Page) => host.getByRole('button', { name: 'Correct', exact: true });
const incorrect = (host: Page) => host.getByRole('button', { name: 'Incorrect', exact: true });

/** Reload the host window, accepting the "leave a live game?" browser prompt. */
async function reloadHost(host: Page): Promise<void> {
  const acceptLeave = (dialog: import('@playwright/test').Dialog) => {
    if (dialog.type() === 'beforeunload') {
      void dialog.accept();
    }
  };
  host.on('dialog', acceptLeave);
  await host.reload();
  host.off('dialog', acceptLeave);
}

/** Two played clues: Player 1 +$200, then Player 2 -$400 and Player 3 +$400. */
async function playTwoClues(host: Page, board: Page): Promise<void> {
  await selectFirstClue(host, board);
  await buzz(host, board, 'A', 'Player 1');
  await correct(host).click();
  await host.locator('[data-clue-id="clue-1-1-2"]').click();
  await buzz(host, board, 'S', 'Player 2');
  await incorrect(host).click();
  await buzz(host, board, 'D', 'Player 3');
  await correct(host).click();
  await expectRoundOneBoard(board, 28);
}

test('a reloaded host resumes the saved game with scores, played clues and undo intact', async ({
  page,
}) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);
  await playTwoClues(page, board);

  await reloadHost(page);

  // The saved game is offered in a blocking dialog; the board keeps its last picture.
  const gate = page.getByRole('dialog');
  await expect(gate).toBeVisible();
  await expect(gate).toContainText('Sample Jeopardy Game');
  await expect(gate).toContainText('2 clues played');
  const saved = gate.getByRole('list', { name: 'Saved scores' });
  await expect(saved.getByRole('listitem').nth(0)).toHaveText(/Player 1\s*\$200/);
  await expect(saved.getByRole('listitem').nth(1)).toHaveText(/Player 2\s*-\$400/);
  await expect(saved.getByRole('listitem').nth(2)).toHaveText(/Player 3\s*\$400/);
  await expect(page.locator('.host-shell')).toHaveAttribute('inert', '');
  await expect(board.locator('.clue-cell.used')).toHaveCount(2);

  await gate.getByRole('button', { name: 'Resume game' }).click();
  await expect(gate).toBeHidden();

  await expect(hostScore(page, 'Player 1')).toHaveText('$200');
  await expect(hostScore(page, 'Player 2')).toHaveText('-$400');
  await expect(hostScore(page, 'Player 3')).toHaveText('$400');
  await expect(page.locator('app-buzzer-panel .player-row.active-control')).toContainText('Player 3');
  await expect(page.locator('app-game-board-control .clue-cell.used')).toHaveCount(2);
  await expect(page.locator('li.recent-clue')).toHaveCount(2);
  await expectRoundOneBoard(board, 28);
  await expect(boardPodium(board, 'Player 2')).toContainText('-$400');
  await expect(boardPodium(board, 'Player 3')).toContainText('CONTROL');

  // Undo history survived the reload: the last ruling can still be reverted.
  const undo = page.getByTestId('undo');
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect(hostScore(page, 'Player 3')).toHaveText('$0');
  await expect(page.locator('.responder-banner')).toContainText('Player 3');
  await expect(board.locator('.buzz-indicator .player-name')).toHaveText('Player 3');
  await expect(board.locator('.clue-display .clue-text')).toBeVisible();
  // Player 2's earlier incorrect ruling on the same clue is still in force.
  await expect(hostScore(page, 'Player 2')).toHaveText('-$400');
  await expect(page.locator('.lockout-player')).toHaveText('Player 2');

  // The resumed game is fully playable and the board follows it.
  await correct(page).click();
  await expect(hostScore(page, 'Player 3')).toHaveText('$400');
  await expectRoundOneBoard(board, 28);
  await board.reload();
  await expectRoundOneBoard(board, 28);
  await expect(boardPodium(board, 'Player 3')).toContainText('$400');

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('a host reloaded mid-clue resumes with the clue, the buzz and the lockout', async ({ page }) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);

  await selectFirstClue(page, board);
  await buzz(page, board, 'A', 'Player 1');
  await incorrect(page).click();
  await buzz(page, board, 'S', 'Player 2');

  await reloadHost(page);
  await page.getByRole('dialog').getByRole('button', { name: 'Resume game' }).click();

  await expect(page.getByTestId('host-answer-key')).toContainText('What is Paris?');
  await expect(page.locator('.responder-banner')).toContainText('Player 2');
  await expect(page.locator('.lockout-player')).toHaveText('Player 1');
  await expect(hostScore(page, 'Player 1')).toHaveText('-$200');
  await expect(board.getByText('This is the capital of France')).toBeVisible();
  await expect(board.locator('.buzz-indicator .player-name')).toHaveText('Player 2');

  await correct(page).click();
  await expect(hostScore(page, 'Player 2')).toHaveText('$200');
  await expectRoundOneBoard(board, 29);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('"Start fresh" discards the saved game on the host and the board', async ({ page }) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);
  await playTwoClues(page, board);

  await reloadHost(page);
  const gate = page.getByRole('dialog');
  await expect(gate).toBeVisible();
  await gate.getByRole('button', { name: 'Start fresh' }).click();
  await expect(gate).toBeHidden();

  // Nothing of the old game is left on either screen.
  await expect(page.getByText('No players added yet. Add 2-3 players to start.')).toBeVisible();
  await expect(page.locator('app-game-board-control .clue-cell')).toHaveCount(0);
  await expect(page.getByTestId('undo')).toBeDisabled();
  await expect(board.locator('app-board-title-card')).toBeVisible();
  await expect(board.locator('.category-header')).toHaveCount(0);
  await expect(board.locator('.player-score')).toHaveCount(0);

  // A second reload has nothing to offer.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Live Control' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // A new game starts from zero.
  await loadSampleGame(page);
  await expectRoundOneBoard(board, 30);
  for (const name of ['Player 1', 'Player 2', 'Player 3']) {
    await expect(hostScore(page, name)).toHaveText('$0');
  }

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('a resumed game keeps its own rules even when different rules were saved later', async ({
  page,
}) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  await page.getByRole('button', { name: 'Buzzer Rules' }).click();
  await page.getByRole('spinbutton', { name: 'Response Timeout (seconds)' }).fill('45');
  await page.getByRole('button', { name: 'Apply Rules' }).click();
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);
  await selectFirstClue(page, board);
  await buzz(page, board, 'A', 'Player 1');
  await correct(page).click();

  // Remembered rule preferences that differ from the game in progress.
  await page.evaluate(() => {
    localStorage.setItem(
      'jeopardy-game-rules',
      JSON.stringify({
        wrongAnswerSubtractsValue: false,
        lockoutWrongResponder: false,
        hostOpensBuzzers: true,
        responseTimeoutSeconds: 7,
        showCorrectResponseOnBoard: false,
        showWagersOnBoard: true,
        showResponsesOnBoard: false,
      }),
    );
  });

  await reloadHost(page);
  await page.getByRole('dialog').getByRole('button', { name: 'Resume game' }).click();
  await expect(hostScore(page, 'Player 1')).toHaveText('$200');

  // The resumed game still runs on the rules it was played with.
  await page.locator('[data-clue-id="clue-1-1-2"]').click();
  await expect(page.getByText('Listening for a buzz')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open buzzers' })).toHaveCount(0);
  await buzz(page, board, 'S', 'Player 2');
  await expect(page.locator('.countdown')).toContainText(/4[0-5]s/);
  await incorrect(page).click();
  await expect(hostScore(page, 'Player 2')).toHaveText('-$400');
  await expect(page.locator('.lockout-player')).toHaveText('Player 2');

  // ... and the rules panel shows the rules in force, not the remembered ones.
  await page.getByRole('button', { name: 'Close clue' }).click();
  await page.getByRole('button', { name: /Game setup Game loaded · click to edit/ }).click();
  await page.getByRole('button', { name: 'Buzzer Rules' }).click();
  await expect(page.getByRole('spinbutton', { name: 'Response Timeout (seconds)' })).toHaveValue(
    '45',
  );
  await expect(page.getByRole('switch', { name: 'Host opens buzzers manually' })).toHaveAttribute(
    'aria-checked',
    'false',
  );

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('a second host tab is read-only until it takes over', async ({ page, context }) => {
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
  await expect(second.getByRole('button', { name: 'Take over' })).toBeVisible();
  // No resume dialog here: this window mirrors the running game.
  await expect(second.getByRole('dialog')).toHaveCount(0);
  await expect(hostScore(second, 'Player 1')).toHaveText('$200');
  await expect(second.locator('app-game-board-control .clue-cell.used')).toHaveCount(1);
  await expect(second.locator('.host-content')).toHaveAttribute('inert', '');
  await expect(second.locator('app-session-bar')).toHaveAttribute('inert', '');

  // It follows the primary host live...
  await page.bringToFront();
  await page.locator('[data-clue-id="clue-1-1-2"]').click();
  await buzz(page, board, 'S', 'Player 2');
  await correct(page).click();
  await expect(hostScore(second, 'Player 2')).toHaveText('$400');
  await expect(second.locator('app-game-board-control .clue-cell.used')).toHaveCount(2);

  // ...but cannot change the game: clicks, shortcuts and buzzer keys do nothing.
  await second.bringToFront();
  const target = second.locator('[data-clue-id="clue-1-1-3"]');
  const box = await target.boundingBox();
  expect(box).not.toBeNull();
  await second.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await second.keyboard.press('Control+z');
  await second.keyboard.press('D');
  await second.waitForTimeout(500);
  await expect(board.locator('.clue-display')).toHaveCount(0);
  await expectRoundOneBoard(board, 28);
  await expect(hostScore(page, 'Player 2')).toHaveText('$400');
  await expect(page.locator('app-game-board-control .clue-cell.used')).toHaveCount(2);
  await expect(page.getByText('Choose the next clue')).toBeVisible();

  // Take over swaps the roles.
  await second.getByRole('button', { name: 'Take over' }).click();
  await expect(second.getByText('Read-only')).toHaveCount(0);
  await expect(second.locator('.host-content')).not.toHaveAttribute('inert', '');
  await expect(page.getByText('Read-only')).toBeVisible();
  await expect(page.locator('.host-content')).toHaveAttribute('inert', '');

  await target.click();
  await expect(board.locator('.clue-display .clue-text')).toBeVisible();
  await buzz(second, board, 'D', 'Player 3');
  await second.getByRole('button', { name: 'Correct', exact: true }).click();
  await expectRoundOneBoard(board, 27);
  await expect(boardPodium(board, 'Player 3')).toContainText('$600');
  // The demoted window mirrors the new primary.
  await expect(hostScore(page, 'Player 3')).toHaveText('$600');
  await expect(page.locator('app-game-board-control .clue-cell.used')).toHaveCount(3);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics, secondDiagnostics);
  await second.close();
  await board.close();
});

test('the board connection chip follows the board window', async ({ page }) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const chip = page.locator('.board-chip');
  await expect(chip).toHaveText('Board not connected');

  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await expect(chip).toHaveText('Board connected');
  await loadSampleGame(page);
  await expectRoundOneBoard(board);

  // A reload is not a disconnect once the board is back.
  await board.reload();
  await expectRoundOneBoard(board);
  await expect(chip).toHaveText('Board connected', { timeout: 1_500 });

  // Closing the board tells the host at once (well inside the 5 s heartbeat timeout).
  // (window.close() is what closing the popup does; Playwright's page.close() tears the
  // target down without firing pagehide, which only the heartbeat timeout would catch.)
  const closedAt = Date.now();
  await Promise.all([
    board.waitForEvent('close'),
    board.evaluate(() => window.close()).catch(() => undefined),
  ]);
  await expect(chip).toHaveText('Board not connected', { timeout: 2_500 });
  expect(Date.now() - closedAt).toBeLessThan(3_000);

  // Reopening reconnects and restores the picture.
  const reopened = await openBoardFromHost(page);
  const reopenedDiagnostics = collectBrowserDiagnostics(reopened);
  await expect(chip).toHaveText('Board connected');
  await expectRoundOneBoard(reopened);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics, reopenedDiagnostics);
  await reopened.close();
});
