import { expect, test } from '@playwright/test';
import {
  buzz,
  chooseGameMenuItem,
  collectBrowserDiagnostics,
  expectBoardGrid,
  expectNoBrowserErrors,
  expectRoundOneBoard,
  goToRound,
  hostScore,
  loadSampleGame,
  openBoardFromHost,
  openHost,
  selectFirstClue,
  selectFirstRegularClue,
} from './helpers/game';

test('round jumps are confirmed, keep each round\'s played clues and are blocked while a clue is open', async ({
  page,
}) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);
  const dialog = page.getByRole('alertdialog');
  const advance = page.getByRole('button', { name: 'Advance' });

  await selectFirstClue(page, board);
  await buzz(page, board, 'A', 'Player 1');
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expectRoundOneBoard(board, 29);

  // With a clue open every Game menu action and Advance are unavailable.
  await page.locator('[data-clue-id="clue-1-1-2"]').click();
  await expect(board.locator('.clue-display .clue-text')).toBeVisible();
  await expect(advance).toBeDisabled();
  await page.getByRole('button', { name: 'Game menu' }).click();
  await expect(page.getByRole('menuitem', { name: 'Finish or cancel the open clue first' })).toBeVisible();
  for (const item of ['Round 1', 'Round 2', 'Start Final Jeopardy', 'Reset scores', 'New game']) {
    await expect(page.getByRole('menuitem', { name: item, exact: true })).toBeDisabled();
  }
  // Escape closes the menu, not the clue.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.getByTestId('host-answer-key')).toBeVisible();
  await expect(board.locator('.clue-display .clue-text')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel clue' }).click();
  await expectRoundOneBoard(board, 29);

  // A jump states its effect and does nothing when declined.
  await chooseGameMenuItem(page, 'Round 2');
  await expect(dialog).toContainText('29 clues in Round 1 are still unplayed');
  await expect(dialog).toContainText('scores are unchanged');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expectRoundOneBoard(board, 29);
  await expect(page.locator('.round-chip')).toHaveText(/Round 1/i);

  // Confirmed: Round 2 with a fresh board; scores carry over.
  await goToRound(page, 2);
  await expect(board.locator('.round-transition')).toBeHidden({ timeout: 5_000 });
  await expect(board.getByText('Movies')).toBeVisible();
  await expectBoardGrid(board, 30);
  await expect(board.locator('.clue-cell .value').first()).toHaveText('$400');
  await expect(hostScore(page, 'Player 1')).toHaveText('$200');

  const roundTwoValue = await selectFirstRegularClue(page, board);
  await buzz(page, board, 'S', 'Player 2');
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expectBoardGrid(board, 29);

  // Back to Round 1: its played clue is still played.
  await chooseGameMenuItem(page, 'Round 1');
  await expect(dialog).toContainText('Round 1 keeps its 1 played clue');
  await dialog.getByRole('button', { name: 'Go to Round 1', exact: true }).click();
  await expectRoundOneBoard(board, 29);
  await expect(board.locator('[data-clue-id="clue-1-1-1"]')).toHaveClass(/used/);
  await expect(page.locator('[data-clue-id="clue-1-1-1"]')).toBeDisabled();
  await expect(hostScore(page, 'Player 1')).toHaveText('$200');
  await expect(hostScore(page, 'Player 2')).toHaveText(`$${roundTwoValue.toLocaleString('en-US')}`);

  // ... and Round 2 kept its own.
  await goToRound(page, 2);
  await expect(board.getByText('Movies')).toBeVisible();
  await expectBoardGrid(board, 29);
  await expect(board.locator('.clue-cell.used')).toHaveCount(1);

  // A round jump is one undo step.
  await page.getByTestId('undo').click();
  await expectRoundOneBoard(board, 29);

  // Advance asks before leaving unplayed clues behind.
  await expect(advance).toBeEnabled();
  await advance.click();
  await expect(dialog).toContainText('29 clues in Round 1 are still unplayed');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expectRoundOneBoard(board, 29);
  await advance.click();
  await dialog.getByRole('button', { name: 'Advance', exact: true }).click();
  await expect(board.getByText('Movies')).toBeVisible();
  await expectBoardGrid(board, 29);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('Reset scores keeps the board and is undoable; New game starts the same game over', async ({
  page,
}) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);
  const dialog = page.getByRole('alertdialog');

  await selectFirstClue(page, board);
  await buzz(page, board, 'A', 'Player 1');
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await page.locator('[data-clue-id="clue-1-1-2"]').click();
  await buzz(page, board, 'S', 'Player 2');
  await page.getByRole('button', { name: 'Incorrect', exact: true }).click();
  await page.getByRole('button', { name: 'Close clue' }).click();
  await expectRoundOneBoard(board, 28);

  await chooseGameMenuItem(page, 'Reset scores');
  await expect(dialog).toContainText('Played clues stay played');
  await dialog.getByRole('button', { name: 'Reset scores', exact: true }).click();
  await expect(hostScore(page, 'Player 1')).toHaveText('$0');
  await expect(hostScore(page, 'Player 2')).toHaveText('$0');
  await expectRoundOneBoard(board, 28);
  await expect(board.locator('.player-score').filter({ hasText: 'Player 2' })).toContainText('$0');

  await page.getByTestId('undo').click();
  await expect(hostScore(page, 'Player 1')).toHaveText('$200');
  await expect(hostScore(page, 'Player 2')).toHaveText('-$400');
  await expect(board.locator('.player-score').filter({ hasText: 'Player 2' })).toContainText(
    '-$400',
  );

  await chooseGameMenuItem(page, 'New game');
  await expect(dialog).toContainText('This cannot be undone');
  await dialog.getByRole('button', { name: 'New game', exact: true }).click();
  await expectRoundOneBoard(board, 30);
  await expect(board.locator('.clue-cell.used')).toHaveCount(0);
  await expect(board.locator('.player-score')).toHaveCount(3);
  for (const name of ['Player 1', 'Player 2', 'Player 3']) {
    await expect(hostScore(page, name)).toHaveText('$0');
  }
  await expect(page.getByTestId('undo')).toBeDisabled();
  await expect(page.locator('li.recent-clue')).toHaveCount(0);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('the Host guide link opens the guide in a new tab without disturbing the host', async ({
  page,
}) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);

  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'Host guide' }).click();
  const guide = await popupPromise;
  const guideDiagnostics = collectBrowserDiagnostics(guide);
  await guide.waitForLoadState('load');

  await expect(guide).toHaveURL(/\/host-guide\/index\.html$/);
  await expect(guide.getByRole('heading', { level: 1 })).toHaveText('Running a Jeopardy game night');
  await expect(page.getByRole('heading', { name: 'Live Control' })).toBeVisible();
  expectNoBrowserErrors(hostDiagnostics);
  expectNoBrowserErrors(guideDiagnostics);
});
