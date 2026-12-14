import { expect, test } from '@playwright/test';
import {
  buzz,
  chooseGameMenuItem,
  collectBrowserDiagnostics,
  completeCurrentRound,
  configurePlayers,
  expectBoardGrid,
  expectNoBrowserErrors,
  expectRoundOneBoard,
  finalRow,
  goToRound,
  loadGame,
  loadSampleGame,
  openBoardFromHost,
  openHost,
  playFinalToAdjudication,
  revealFinalPlayer,
  selectFirstClue,
  startFinalJeopardy,
} from './helpers/game';

async function expectBoardGeometry(board: import('@playwright/test').Page): Promise<void> {
  const geometry = await board.evaluate(() => {
    const categoryElements = Array.from(document.querySelectorAll<HTMLElement>('.category-header'));
    const categoryWidths = categoryElements.map(element => element.getBoundingClientRect().width);
    const clipped = Array.from(
      document.querySelectorAll<HTMLElement>(
        '.category-header, .clue-cell, .clue-text, .player-name, .score',
      ),
    )
      .filter(
        element =>
          element.scrollWidth > element.clientWidth + 1 ||
          element.scrollHeight > element.clientHeight + 1,
      )
      .map(element => ({
        className: element.className,
        client: [element.clientWidth, element.clientHeight],
        scroll: [element.scrollWidth, element.scrollHeight],
      }));
    return {
      viewport: [window.innerWidth, window.innerHeight],
      horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      verticalOverflow: document.documentElement.scrollHeight > document.documentElement.clientHeight,
      categoryWidthDelta:
        categoryWidths.length > 0 ? Math.max(...categoryWidths) - Math.min(...categoryWidths) : 0,
      clipped,
    };
  });

  expect(geometry.viewport).toEqual([1920, 1080]);
  expect(geometry.horizontalOverflow).toBe(false);
  expect(geometry.verticalOverflow).toBe(false);
  expect(geometry.categoryWidthDelta).toBeLessThanOrEqual(2);
  expect(geometry.clipped).toEqual([]);
}

test('Round 1 board matches the approved 1920x1080 presentation', async ({ page }) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);
  await expectRoundOneBoard(board);
  // Loading a game plays the Round 1 splash first.
  await expect(board.locator('.round-transition')).toBeHidden({ timeout: 5_000 });

  await expectBoardGeometry(board);
  await expect(board).toHaveScreenshot('round-1-board.png', { fullPage: true });

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('standard clue matches the approved presentation', async ({ page }) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);
  await selectFirstClue(page, board);

  await expectBoardGeometry(board);
  await expect(board).toHaveScreenshot('standard-clue.png', { fullPage: true });

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('all remaining broadcast states match their approved presentations', async ({ page }) => {
  test.setTimeout(60_000);
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);

  await selectFirstClue(page, board);
  await buzz(page, board, 'A', 'Player 1');
  await expect(board).toHaveScreenshot('buzz-winner.png', { fullPage: true });
  await page.getByRole('button', { name: 'Correct', exact: true }).click();

  await page.locator('[data-clue-id="clue-1-2-3"]').click();
  await expect(board.getByText('DAILY DOUBLE')).toBeVisible();
  await expect(board).toHaveScreenshot('daily-double.png', { fullPage: true });
  await page.getByRole('spinbutton', { name: 'Wager Amount' }).fill('5');
  await page.getByRole('button', { name: 'Set Wager' }).click();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();

  await goToRound(page, 2);
  await expect(board.locator('.round-transition')).toBeHidden({ timeout: 5_000 });
  await expectBoardGeometry(board);
  await expect(board).toHaveScreenshot('double-jeopardy-board.png', { fullPage: true });

  await startFinalJeopardy(page);
  await expect(board.getByText('FINAL JEOPARDY')).toBeVisible();
  // Final now opens on a title card; the approved category baseline is the
  // state after the host reveals the category.
  await expect(board.getByText('U.S. Presidents')).toHaveCount(0);
  await page.getByRole('button', { name: 'Reveal Category' }).click();
  await expect(board.getByText('U.S. Presidents')).toBeVisible();
  await expect(board).toHaveScreenshot('final-category.png', { fullPage: true });

  await page.getByRole('button', { name: 'Open Wagers' }).click();
  for (const field of await page.getByRole('spinbutton', { name: /Wager/ }).all()) {
    await field.fill('0');
  }
  await page.getByRole('button', { name: 'Confirm Wagers' }).click();
  await page.getByRole('button', { name: 'Reveal Clue' }).click();
  await expect(board.getByText('Write your responses...')).toBeVisible();
  await expect(board).toHaveScreenshot('final-clue.png', { fullPage: true });

  for (const [index, field] of (
    await page.getByRole('textbox', { name: /Response/ }).all()
  ).entries()) {
    await field.fill(index === 0 ? 'Who is William Henry Harrison?' : 'No response');
  }
  await page.getByRole('button', { name: 'Confirm Responses' }).click();
  await page.getByRole('button', { name: 'Correct', exact: true }).nth(0).click();
  await page.getByRole('button', { name: 'Incorrect', exact: true }).nth(1).click();
  await page.getByRole('button', { name: 'Incorrect', exact: true }).nth(2).click();
  for (const name of ['Player 1', 'Player 2', 'Player 3']) {
    await revealFinalPlayer(page, name);
  }
  await page.getByRole('button', { name: 'Show correct response on board' }).click();
  await expect(board.locator('.player-adjudication')).toHaveCount(3);
  await expect(board.locator('.player-final-score')).toHaveCount(3);
  await expect(board).toHaveScreenshot('final-results.png', { fullPage: true });

  await page.getByRole('button', { name: 'Show Winner on Board' }).click();
  await expect(board.getByText('CHAMPION')).toBeVisible();
  await expect(board).toHaveScreenshot('winner.png', { fullPage: true });

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('pre-game, lockout, round-complete and Final reveal states match their approved presentations', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);

  // Before a game is loaded the audience sees a neutral title card.
  await expect(board.locator('app-board-title-card')).toContainText('Game starting soon');
  await expect(board.locator('.category-header')).toHaveCount(0);
  await expectBoardGeometry(board);
  await expect(board).toHaveScreenshot('pre-game.png', { fullPage: true });

  await loadSampleGame(page);

  // An incorrect response: the clue stays up, the buzz rail empties, the podium reads OUT.
  await selectFirstClue(page, board);
  await buzz(page, board, 'A', 'Player 1');
  await page.getByRole('button', { name: 'Incorrect', exact: true }).click();
  await expect(board.locator('.player-score.locked-out')).toHaveCount(1);
  await expect(board.locator('.buzz-indicator')).toHaveCount(0);
  await expectBoardGeometry(board);
  await expect(board).toHaveScreenshot('locked-out.png', { fullPage: true });
  await buzz(page, board, 'S', 'Player 2');
  await page.getByRole('button', { name: 'Correct', exact: true }).click();

  // Every clue played.
  await completeCurrentRound(page, board);
  await expect(board.locator('.round-complete')).toBeVisible();
  await expect(board.locator('.clue-cell.used')).toHaveCount(30);
  await expectBoardGeometry(board);
  await expect(board).toHaveScreenshot('round-complete.png', { fullPage: true });

  // Fixed scores so the Final states do not depend on the round's Daily Double.
  await chooseGameMenuItem(page, 'Reset scores');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Reset scores' }).click();
  for (const [name, amount] of [
    ['Player 1', '800'],
    ['Player 2', '800'],
    ['Player 3', '300'],
  ] as const) {
    await page.getByRole('button', { name: `Custom score adjustment for ${name}` }).click();
    const form = page.getByRole('group', { name: `Adjust ${name} score` });
    await form.getByRole('spinbutton').fill(amount);
    await form.getByRole('button', { name: 'Add', exact: true }).click();
  }
  await expect(board.locator('.player-score').filter({ hasText: 'Player 3' })).toContainText('$300');

  // Final opens on a title card with no category.
  await startFinalJeopardy(page);
  await expect(board.getByText('FINAL JEOPARDY')).toBeVisible();
  await expect(board.locator('.category-name')).toHaveCount(0);
  await expectBoardGeometry(board);
  await expect(board).toHaveScreenshot('final-intro.png', { fullPage: true });

  await playFinalToAdjudication(page, [
    { name: 'Player 1', wager: '200', response: 'Who is William Henry Harrison?' },
    { name: 'Player 2', wager: '200', response: 'Who is William Henry Harrison?' },
    { name: 'Player 3', wager: '0', response: 'No response' },
  ]);
  for (const name of ['Player 1', 'Player 2']) {
    await finalRow(page, name).getByRole('button', { name: 'Correct', exact: true }).click();
  }
  await finalRow(page, 'Player 3').getByRole('button', { name: 'Incorrect', exact: true }).click();

  // Staged reveal: Player 1 fully revealed, Player 2's ruling only, Player 3 not yet.
  await revealFinalPlayer(page, 'Player 1');
  await finalRow(page, 'Player 2').locator('.reveal-next').click();
  await expect(board.locator('.player-adjudication')).toHaveCount(2);
  await expect(board.locator('.player-final-score')).toHaveCount(1);
  await expect(board.locator('.player-final-score')).toHaveText('Final Score: $1,000');
  await expect(board.locator('.correct-response-section')).toHaveCount(0);
  await expectBoardGeometry(board);
  await expect(board).toHaveScreenshot('final-reveal-partial.png', { fullPage: true });

  // An exact tie at the top: co-champions.
  await page.getByRole('button', { name: 'Show Winner on Board' }).click();
  await expect(board.getByText('CO-CHAMPIONS')).toBeVisible();
  await expect(board.locator('.winner-name')).toHaveText(['Player 1', 'Player 2']);
  await expect(board.locator('.winner-score')).toHaveText(['$1,000', '$1,000']);
  await expectBoardGeometry(board);
  await expect(board).toHaveScreenshot('winner-tie.png', { fullPage: true });

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('a 500-character clue with 40-character names matches the approved presentation', async ({
  page,
}) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await configurePlayers(page, [
    { name: 'Bartholomew Montgomery-Featherstonehaugh', buzzerKey: 'A' },
    { name: 'Wolfeschlegelsteinhausenbergerdorffvoral', buzzerKey: 'S' },
    { name: 'Zoe', buzzerKey: 'D' },
  ]);
  await loadGame(page, 'e2e/fixtures/long-content-game.json');
  await expectBoardGrid(board);

  await page.locator('[data-clue-id="clue-1-1-2"]').click();
  const clueText = board.locator('.clue-display .clue-text');
  await expect(clueText).toBeVisible();
  expect(((await clueText.textContent()) ?? '').trim()).toHaveLength(500);
  await buzz(page, board, 'A', 'Bartholomew Montgomery-Featherstonehaugh');
  await expect
    .poll(() => clueText.evaluate(element => element.scrollHeight <= element.clientHeight))
    .toBe(true);
  await expectBoardGeometry(board);
  await expect(board).toHaveScreenshot('long-clue.png', { fullPage: true });

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('host console matches the approved 1440x900 operator layout', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const diagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  await loadSampleGame(page);
  await page.locator('[data-clue-id="clue-1-1-1"]').click();
  await page.keyboard.press('A');
  await page.locator('.left-column').evaluate(element => element.scrollTo(0, 0));

  const geometry = await page.evaluate(() => {
    const selectors = [
      '[data-testid="host-answer-key"]',
      'button[aria-label="Correct"]',
      'button[aria-label="Incorrect"]',
      '[data-clue-id="clue-1-1-1"]',
    ];
    const criticalControls = selectors.map(selector => {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      return rect
        ? {
            selector,
            visible:
              rect.top >= 0 &&
              rect.left >= 0 &&
              rect.bottom <= window.innerHeight &&
              rect.right <= window.innerWidth,
          }
        : { selector, visible: false };
    });
    return {
      viewport: [window.innerWidth, window.innerHeight],
      horizontalOverflow:
        document.documentElement.scrollWidth > document.documentElement.clientWidth,
      criticalControls,
    };
  });
  expect(geometry).toEqual({
    viewport: [1440, 900],
    horizontalOverflow: false,
    criticalControls: [
      { selector: '[data-testid="host-answer-key"]', visible: true },
      { selector: 'button[aria-label="Correct"]', visible: true },
      { selector: 'button[aria-label="Incorrect"]', visible: true },
      { selector: '[data-clue-id="clue-1-1-1"]', visible: true },
    ],
  });
  const playerScoreRightGap = await page.locator('.player-row').first().evaluate(element => {
    const row = element.getBoundingClientRect();
    const score = element.querySelector('.player-score')?.getBoundingClientRect();
    return score ? Math.round(row.right - score.right) : Number.POSITIVE_INFINITY;
  });
  expect(playerScoreRightGap).toBeLessThanOrEqual(16);
  await expect(page.getByRole('button', { name: 'Open Board' })).toBeVisible();
  await expect(page.getByTestId('host-answer-key')).toContainText('What is Paris?');
  await expect(page.locator('.responder-banner')).toContainText('Player 1');
  // The response countdown ticks in real time; everything else on the console is static.
  await expect(page).toHaveScreenshot('host-console.png', { mask: [page.locator('.countdown')] });

  expectNoBrowserErrors(diagnostics);
});
