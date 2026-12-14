import { expect, Page, test } from '@playwright/test';
import {
  boardPodium,
  buzz,
  collectBrowserDiagnostics,
  expectNoBrowserErrors,
  expectRoundOneBoard,
  finalRow,
  loadSampleGame,
  openBoardFromHost,
  openHost,
  playFinalToAdjudication,
  revealFinalPlayer,
  startFinalJeopardy,
} from './helpers/game';

const CORRECT_RESPONSE = 'Who is William Henry Harrison?';

async function scoreClue(host: Page, board: Page, clueId: string, key: string, name: string) {
  await host.locator(`[data-clue-id="${clueId}"]`).click();
  await expect(board.locator('.clue-display .clue-text')).toBeVisible();
  await buzz(host, board, key, name);
  await host.getByRole('button', { name: 'Correct', exact: true }).click();
  await expect(board.locator('.clue-board')).toBeVisible();
}

const rowCorrect = (host: Page, name: string) =>
  finalRow(host, name).getByRole('button', { name: 'Correct', exact: true });
const rowIncorrect = (host: Page, name: string) =>
  finalRow(host, name).getByRole('button', { name: 'Incorrect', exact: true });
const rowResult = (host: Page, name: string) => finalRow(host, name).locator('.cell-result .result');

test('Final Jeopardy uses an edited wager, re-scores a flipped ruling and reveals nothing early', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);
  await scoreClue(page, board, 'clue-1-1-1', 'A', 'Player 1');
  await scoreClue(page, board, 'clue-1-1-2', 'S', 'Player 2');
  await scoreClue(page, board, 'clue-1-1-3', 'D', 'Player 3');
  await expectRoundOneBoard(board, 27);

  // The title card comes first: no category anywhere on the board.
  await startFinalJeopardy(page);
  await expect(board.getByText('FINAL JEOPARDY')).toBeVisible();
  await expect(board.locator('.category-name')).toHaveCount(0);
  await expect(board.getByText('U.S. Presidents')).toHaveCount(0);
  await expect(board.locator('.player-score')).toHaveCount(3);
  // The host sees it (host only) and no clue grid.
  await expect(page.getByTestId('final-answer-key')).toContainText('U.S. Presidents');
  await expect(page.locator('app-game-board-control')).toHaveCount(0);

  await page.getByRole('button', { name: 'Reveal Category' }).click();
  await expect(board.locator('.category-name')).toHaveText('U.S. Presidents');
  await page.getByRole('button', { name: 'Open Wagers' }).click();

  // Confirm is unavailable until every contestant has a wager.
  const confirmWagers = page.getByRole('button', { name: 'Confirm Wagers' });
  await expect(confirmWagers).toBeDisabled();
  const wager = (name: string) => page.getByRole('spinbutton', { name: `${name} Wager`, exact: true });
  await wager('Player 1').fill('200');
  await wager('Player 2').fill('400');
  await expect(confirmWagers).toBeDisabled();
  await wager('Player 3').fill('100');
  await confirmWagers.click();
  await expect(board.getByText('Wagers locked. Stand by...')).toBeVisible();

  // A wager corrected after Confirm is the one that is scored.
  await wager('Player 1').fill('150');
  await wager('Player 1').press('Tab');
  await page.getByRole('button', { name: 'Reveal Clue' }).click();
  await expect(board.getByText('Write your responses...')).toBeVisible();
  const response = (name: string) =>
    page.getByRole('textbox', { name: `${name}'s Response`, exact: true });
  await response('Player 1').fill(CORRECT_RESPONSE);
  await response('Player 2').fill('Who is James Garfield?');
  await response('Player 3').fill('Who is Zachary Taylor?');
  await page.getByRole('button', { name: 'Confirm Responses' }).click();

  // The winner cannot be shown before everyone is ruled.
  const showWinner = page.getByRole('button', { name: 'Show Winner on Board' });
  await expect(showWinner).toBeDisabled();

  await rowCorrect(page, 'Player 1').click();
  await expect(rowResult(page, 'Player 1')).toHaveText('$350');
  await expect(rowCorrect(page, 'Player 1')).toHaveAttribute('aria-pressed', 'true');

  // Rulings stay changeable: flip Player 2 from Correct to Incorrect.
  await rowCorrect(page, 'Player 2').click();
  await expect(rowResult(page, 'Player 2')).toHaveText('$800');
  await expect(rowIncorrect(page, 'Player 2')).toBeEnabled();
  await rowIncorrect(page, 'Player 2').click();
  await expect(rowResult(page, 'Player 2')).toHaveText('$0');
  await expect(rowCorrect(page, 'Player 2')).toHaveAttribute('aria-pressed', 'false');
  await expect(rowIncorrect(page, 'Player 2')).toHaveAttribute('aria-pressed', 'true');

  // A ruled wager is locked until the ruling is cleared; then the new wager scores.
  await rowIncorrect(page, 'Player 3').click();
  await expect(rowResult(page, 'Player 3')).toHaveText('$500');
  await expect(wager('Player 3')).toBeDisabled();
  await page.getByRole('button', { name: 'Clear ruling for Player 3' }).click();
  await expect(wager('Player 3')).toBeEnabled();
  await expect(showWinner).toBeDisabled();
  await wager('Player 3').fill('600');
  await wager('Player 3').press('Tab');
  await rowIncorrect(page, 'Player 3').click();
  await expect(rowResult(page, 'Player 3')).toHaveText('$0');
  await expect(showWinner).toBeEnabled();

  // Nothing of this has reached the audience: no rulings, no totals, pre-Final scores.
  await expect(board.locator('.player-result')).toHaveCount(3);
  await expect(board.locator('.player-adjudication')).toHaveCount(0);
  await expect(board.locator('.player-final-score')).toHaveCount(0);
  await expect(board.locator('.player-wager')).toHaveCount(0);
  await expect(board.locator('.correct-response-section')).toHaveCount(0);
  await expect(board.getByText(CORRECT_RESPONSE)).toHaveCount(0);
  await expect(boardPodium(board, 'Player 1').locator('.score')).toHaveText('$200');
  await expect(boardPodium(board, 'Player 2').locator('.score')).toHaveText('$400');
  await expect(boardPodium(board, 'Player 3').locator('.score')).toHaveText('$600');

  // Reveal Player 1 one step at a time.
  const revealNext = finalRow(page, 'Player 1').locator('.reveal-next');
  await revealNext.click();
  await expect(board.locator('.player-adjudication')).toHaveCount(1);
  await expect(board.locator('.player-adjudication')).toHaveText(/CORRECT/);
  await expect(board.locator('.player-final-score')).toHaveCount(0);
  await expect(boardPodium(board, 'Player 1').locator('.score')).toHaveText('$200');
  await revealNext.click();
  await expect(revealNext).toHaveText('Revealed');
  await expect(board.locator('.player-result').filter({ hasText: 'Player 1' })).toContainText(
    'Final Score: $350',
  );
  await expect(boardPodium(board, 'Player 1').locator('.score')).toHaveText('$350');
  // The others are still hidden.
  await expect(board.locator('.player-final-score')).toHaveCount(1);
  await expect(boardPodium(board, 'Player 2').locator('.score')).toHaveText('$400');

  // The correct response appears only when the host shows it.
  await expect(board.locator('.correct-response-section')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show correct response on board' }).click();
  await expect(board.locator('.correct-response-section')).toContainText(CORRECT_RESPONSE);

  await revealFinalPlayer(page, 'Player 2');
  await revealFinalPlayer(page, 'Player 3');
  await expect(board.locator('.player-adjudication')).toHaveCount(3);
  await expect(board.locator('.player-result').filter({ hasText: 'Player 2' })).toContainText(
    'Final Score: $0',
  );

  await showWinner.click();
  await expect(board.getByText('CHAMPION', { exact: true })).toBeVisible();
  await expect(board.locator('.winner-name')).toHaveText('Player 1');
  await expect(board.locator('.winner-score')).toHaveText('$350');

  // Even the winner card can be taken back: undo, flip a ruling, show the new winner.
  await page.getByTestId('undo').click();
  await expect(board.locator('.winner-name')).toHaveCount(0);
  await expect(board.locator('.player-result')).toHaveCount(3);
  await rowCorrect(page, 'Player 2').click();
  await expect(rowResult(page, 'Player 2')).toHaveText('$800');
  await expect(board.locator('.player-result').filter({ hasText: 'Player 2' })).toContainText(
    'Final Score: $800',
  );
  await showWinner.click();
  await expect(board.locator('.winner-name')).toHaveText('Player 2');
  await expect(board.locator('.winner-score')).toHaveText('$800');
  await board.reload();
  await expect(board.locator('.winner-name')).toHaveText('Player 2');

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('an exact tie after Final Jeopardy shows co-champions', async ({ page }) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);
  await scoreClue(page, board, 'clue-1-1-1', 'A', 'Player 1');
  await scoreClue(page, board, 'clue-1-2-1', 'S', 'Player 2');
  await expect(boardPodium(board, 'Player 1').locator('.score')).toHaveText('$200');
  await expect(boardPodium(board, 'Player 2').locator('.score')).toHaveText('$200');

  await startFinalJeopardy(page);
  await playFinalToAdjudication(page, [
    { name: 'Player 1', wager: '0', response: 'No idea' },
    { name: 'Player 2', wager: '0', response: 'No idea' },
    { name: 'Player 3', wager: '0', response: 'No idea' },
  ]);
  for (const name of ['Player 1', 'Player 2', 'Player 3']) {
    await rowIncorrect(page, name).click();
  }
  await expect(page.locator('.final-outcome.tie')).toContainText('Tie: Player 1 and Player 2');

  await page.getByRole('button', { name: 'Show Winner on Board' }).click();
  await expect(board.getByText('CO-CHAMPIONS')).toBeVisible();
  await expect(board.locator('.winner-name')).toHaveText(['Player 1', 'Player 2']);
  await expect(board.locator('.winner-score')).toHaveText(['$200', '$200']);
  await expect(board.locator('.runner-up')).toHaveCount(1);
  await expect(board.locator('.runner-up')).toContainText('Player 3');
  await expect(board.locator('.player-score.winner')).toHaveCount(2);
  await expect(page.locator('.final-outcome.tie')).toContainText('co-champions');

  await board.reload();
  await expect(board.getByText('CO-CHAMPIONS')).toBeVisible();
  await expect(board.locator('.winner-name')).toHaveText(['Player 1', 'Player 2']);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});
