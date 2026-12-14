import { expect, test } from '@playwright/test';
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

test('typing a buzzer key in a host field or pressing a modifier chord never buzzes', async ({
  page,
}) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);
  await selectFirstClue(page, board);
  await expect(page.getByText('Listening for a buzz')).toBeVisible();

  // Typing the three buzzer keys into a host text field.
  await page.getByRole('button', { name: 'Custom score adjustment for Player 3' }).click();
  const note = page.getByRole('textbox', { name: 'Adjustment note for Player 3' });
  await note.click();
  await page.keyboard.type('sad SAD');
  await expect(note).toHaveValue('sad SAD');
  const amount = page.getByRole('spinbutton', { name: 'Adjustment amount for Player 3' });
  await amount.click();
  await page.keyboard.press('a');
  await page.keyboard.press('d');
  await expect(page.getByText('Listening for a buzz')).toBeVisible();
  await expect(page.locator('.responder-banner')).toHaveCount(0);
  await expect(board.locator('.buzz-indicator')).toHaveCount(0);
  await expect(board.locator('.player-score.buzzed')).toHaveCount(0);

  // Leave the field: modifier chords on buzzer keys are not buzzes either.
  await page.getByRole('button', { name: 'Custom score adjustment for Player 3' }).click();
  await page.locator('.clue-context').click();
  for (const chord of ['Control+a', 'Control+s', 'Alt+d', 'Meta+s', 'Control+Alt+a']) {
    await page.keyboard.press(chord);
  }
  await page.waitForTimeout(300);
  await expect(page.getByText('Listening for a buzz')).toBeVisible();
  await expect(board.locator('.buzz-indicator')).toHaveCount(0);
  for (const name of ['Player 1', 'Player 2', 'Player 3']) {
    await expect(hostScore(page, name)).toHaveText('$0');
  }

  // A plain key press outside a field still buzzes, and later presses are too late.
  await buzz(page, board, 'S', 'Player 2');
  await expect(page.locator('.responder-banner')).toContainText('Player 2');
  await page.keyboard.press('A');
  await expect(board.locator('.buzz-indicator .player-name')).toHaveText('Player 2');
  await expect(boardPodium(board, 'Player 2')).toHaveClass(/buzzed/);
  await expect(board.locator('.player-score.buzzed')).toHaveCount(1);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('a buzzer key pressed while the board window has focus locks that player on the host', async ({
  page,
}) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);
  await selectFirstClue(page, board);

  await board.bringToFront();
  await board.locator('.clue-display').click();
  // A key that belongs to nobody does nothing.
  await board.keyboard.press('Q');
  await expect(board.locator('.buzz-indicator')).toHaveCount(0);

  await board.keyboard.press('S');
  await expect(board.locator('.buzz-indicator .player-name')).toHaveText('Player 2');
  await expect(page.locator('.responder-banner')).toContainText('Player 2');
  await expect(page.locator('app-buzzer-panel .player-row.buzzed')).toContainText('Player 2');

  // First buzz wins, whichever window the second key comes from.
  await board.keyboard.press('A');
  await page.keyboard.press('D');
  await expect(page.locator('.responder-banner')).toContainText('Player 2');

  // The host rules; a locked-out player cannot buzz from the board either.
  await page.bringToFront();
  await page.getByRole('button', { name: 'Incorrect', exact: true }).click();
  await expect(page.locator('.lockout-player')).toHaveText('Player 2');
  await board.bringToFront();
  await board.keyboard.press('S');
  await expect(board.locator('.buzz-indicator')).toHaveCount(0);
  await board.keyboard.press('A');
  await expect(board.locator('.buzz-indicator .player-name')).toHaveText('Player 1');
  await expect(page.locator('.responder-banner')).toContainText('Player 1');

  await page.bringToFront();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expectRoundOneBoard(board, 29);
  await expect(hostScore(page, 'Player 1')).toHaveText('$200');
  await expect(hostScore(page, 'Player 2')).toHaveText('-$200');

  // A Daily Double never opens buzzing, from the board either.
  await page.locator('[data-clue-id="clue-1-2-3"]').click();
  await expect(board.getByText('DAILY DOUBLE')).toBeVisible();
  await board.bringToFront();
  await board.keyboard.press('D');
  await expect(board.locator('.buzz-indicator')).toHaveCount(0);
  await expect(page.locator('.responder-banner')).toHaveCount(0);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('with "Host opens buzzers manually" an early key is rejected until the host opens buzzers', async ({
  page,
}) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  await page.getByRole('button', { name: 'Buzzer Rules' }).click();
  await page.getByRole('switch', { name: 'Host opens buzzers manually' }).click();
  await page.getByRole('button', { name: 'Apply Rules' }).click();
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);

  await selectFirstClue(page, board);
  const openBuzzers = page.getByRole('button', { name: 'Open buzzers' });
  await expect(openBuzzers).toBeVisible();
  await expect(board.locator('.buzzers-open')).toHaveCount(0);

  // Too early: flagged on the host, nothing locks.
  await page.keyboard.press('A');
  await expect(
    page.locator('app-buzzer-panel .player-row').filter({ hasText: 'Player 1' }),
  ).toContainText('Too early');
  await expect(board.locator('.buzz-indicator')).toHaveCount(0);
  await expect(page.locator('.responder-banner')).toHaveCount(0);

  // Space opens the buzzers; the audience sees the cue.
  await page.locator('.clue-context').click();
  await page.keyboard.press('Space');
  await expect(page.getByText('Listening for a buzz')).toBeVisible();
  await expect(board.locator('.buzzers-open')).toBeVisible();

  await page.waitForTimeout(400);
  await buzz(page, board, 'A', 'Player 1');
  await expect(board.locator('.buzzers-open')).toHaveCount(0);

  // After an Incorrect the buzzers reopen on their own.
  await page.getByRole('button', { name: 'Incorrect', exact: true }).click();
  await expect(page.getByText('Listening for a buzz')).toBeVisible();
  await expect(board.locator('.buzzers-open')).toBeVisible();
  await buzz(page, board, 'S', 'Player 2');

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});
