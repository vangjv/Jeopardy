import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  buzz,
  collectBrowserDiagnostics,
  expectNoBrowserErrors,
  expectRoundOneBoard,
  loadSampleGame,
  openBoardFromHost,
  openHost,
  revealFinalPlayer,
  startFinalJeopardy,
} from './helpers/game';

test('host and audience board have no serious automated accessibility violations', async ({
  page,
}, testInfo) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);
  await expectRoundOneBoard(board);

  const hostReport = await new AxeBuilder({ page }).analyze();
  const boardReport = await new AxeBuilder({ page: board }).analyze();
  await testInfo.attach('host-accessibility-report', {
    body: Buffer.from(JSON.stringify(hostReport, null, 2)),
    contentType: 'application/json',
  });
  await testInfo.attach('board-accessibility-report', {
    body: Buffer.from(JSON.stringify(boardReport, null, 2)),
    contentType: 'application/json',
  });

  const seriousViolations = [...hostReport.violations, ...boardReport.violations].filter(
    violation => violation.impact === 'serious' || violation.impact === 'critical',
  );
  expect(seriousViolations).toEqual([]);
  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('the critical clue and adjudication journey is keyboard operable', async ({ page }) => {
  await openHost(page);
  const board = await openBoardFromHost(page);
  await loadSampleGame(page);

  const firstClue = page.locator('[data-clue-id="clue-1-1-1"]');
  await firstClue.focus();
  await page.keyboard.press('Enter');
  await expect(board.getByText('This is the capital of France')).toBeVisible();

  await page.keyboard.press('A');
  const correct = page.getByRole('button', { name: 'Correct', exact: true });
  await correct.focus();
  await page.keyboard.press('Enter');
  await expect(board.locator('.player-score').filter({ hasText: 'Player 1' })).toContainText('$200');
  await board.close();
});

test('live play, Daily Double, Final Jeopardy, the resume dialog and every board state pass axe', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);

  const findings: { state: string; id: string; impact: string; targets: string[] }[] = [];
  const scan = async (state: string): Promise<void> => {
    for (const [surface, target] of [
      ['host', page],
      ['board', board],
    ] as const) {
      const report = await new AxeBuilder({ page: target }).analyze();
      await testInfo.attach(`${surface}-${state}-accessibility-report`, {
        body: Buffer.from(JSON.stringify(report.violations, null, 2)),
        contentType: 'application/json',
      });
      for (const violation of report.violations) {
        if (violation.impact === 'serious' || violation.impact === 'critical') {
          findings.push({
            state: `${surface}: ${state}`,
            id: violation.id,
            impact: violation.impact,
            targets: violation.nodes.map(
              node => `${node.target.join(' ')} :: ${node.failureSummary ?? ''}`,
            ),
          });
        }
      }
    }
  };

  // Before a game: setup panels open on the host, title card on the board.
  await scan('pre-game');
  await loadSampleGame(page);
  await expectRoundOneBoard(board);
  await expect(board.locator('.round-transition')).toBeHidden({ timeout: 5_000 });

  // Live play: open clue, buzz with countdown, lockout, recent clues, custom adjustment.
  await page.locator('[data-clue-id="clue-1-1-1"]').click();
  await expect(board.getByText('This is the capital of France')).toBeVisible();
  await scan('clue-listening');
  await buzz(page, board, 'A', 'Player 1');
  await expect(page.locator('.countdown')).toBeVisible();
  await scan('clue-buzzed');
  await page.getByRole('button', { name: 'Incorrect', exact: true }).click();
  await expect(page.locator('.lockout-player')).toHaveText('Player 1');
  await buzz(page, board, 'S', 'Player 2');
  await scan('clue-locked-out');
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expectRoundOneBoard(board, 29);
  await page.getByRole('button', { name: 'Custom score adjustment for Player 3' }).click();
  await scan('grid-with-recent-clue-and-adjust-form');
  await page.getByRole('button', { name: 'Custom score adjustment for Player 3' }).click();

  // Corrections menu and a confirmation dialog.
  await page.getByRole('button', { name: /^Fix World Geography \$200/ }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.waitForTimeout(500);
  await scan('recent-clue-menu');
  await page.getByRole('menuitem', { name: /Return to board/ }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  // Let the dialog's fade-in finish: axe measures contrast on the composited colours.
  await page.waitForTimeout(500);
  await scan('confirm-dialog');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('alertdialog')).toBeHidden();

  // Daily Double: wager pending (with a validation error), then the clue.
  await page.locator('[data-clue-id="clue-1-2-3"]').click();
  await expect(board.getByText('Awaiting wager...')).toBeVisible();
  await page.getByRole('button', { name: 'Set Wager' }).click();
  await scan('daily-double-wager');
  await page.getByRole('spinbutton', { name: 'Wager Amount' }).fill('600');
  await page.getByRole('button', { name: 'Set Wager' }).click();
  await expect(board.getByText('The largest planet in our solar system')).toBeVisible();
  await scan('daily-double-clue');

  // Host reload: the blocking resume dialog.
  const acceptLeave = (dialog: import('@playwright/test').Dialog) => {
    if (dialog.type() === 'beforeunload') {
      void dialog.accept();
    }
  };
  page.on('dialog', acceptLeave);
  await page.reload();
  page.off('dialog', acceptLeave);
  const gate = page.getByRole('dialog');
  await expect(gate).toBeVisible();
  await scan('resume-dialog');
  await gate.getByRole('button', { name: 'Resume game' }).click();
  await expect(gate).toBeHidden();
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await expectRoundOneBoard(board, 28);

  // Final Jeopardy, stage by stage.
  await startFinalJeopardy(page);
  await expect(board.getByText('FINAL JEOPARDY')).toBeVisible();
  await page.getByRole('button', { name: /Score corrections/ }).click();
  await scan('final-intro');
  await page.getByRole('button', { name: 'Reveal Category' }).click();
  await page.getByRole('button', { name: 'Open Wagers' }).click();
  await expect(board.getByText('Make your wagers...')).toBeVisible();
  // A wager above the score shows the host warning.
  await page.getByRole('spinbutton', { name: 'Player 1 Wager', exact: true }).fill('5000');
  await scan('final-wagers');
  await page.getByRole('spinbutton', { name: 'Player 1 Wager', exact: true }).fill('0');
  await page.getByRole('spinbutton', { name: 'Player 2 Wager', exact: true }).fill('100');
  await page.getByRole('spinbutton', { name: 'Player 3 Wager', exact: true }).fill('0');
  await page.getByRole('button', { name: 'Confirm Wagers' }).click();
  await page.getByRole('button', { name: 'Reveal Clue' }).click();
  await expect(board.getByText('Write your responses...')).toBeVisible();
  await scan('final-clue');
  await page.getByRole('button', { name: 'Confirm Responses' }).click();
  await page.getByRole('button', { name: 'Correct', exact: true }).nth(0).click();
  await page.getByRole('button', { name: 'Incorrect', exact: true }).nth(1).click();
  await revealFinalPlayer(page, 'Player 1');
  await expect(board.locator('.player-final-score')).toHaveCount(1);
  await scan('final-reveal-partial');
  await page.getByRole('button', { name: 'Incorrect', exact: true }).nth(2).click();
  await revealFinalPlayer(page, 'Player 2');
  await revealFinalPlayer(page, 'Player 3');
  await page.getByRole('button', { name: 'Show correct response on board' }).click();
  await scan('final-results');
  await page.getByRole('button', { name: 'Show Winner on Board' }).click();
  await expect(board.locator('.winner-name').first()).toBeVisible();
  await scan('winner');

  // Read-only second host window.
  const second = await page.context().newPage();
  await second.goto('/host');
  await expect(second.getByText('Read-only')).toBeVisible();
  const observerReport = await new AxeBuilder({ page: second }).analyze();
  for (const violation of observerReport.violations) {
    if (violation.impact === 'serious' || violation.impact === 'critical') {
      findings.push({
        state: 'host: read-only observer',
        id: violation.id,
        impact: violation.impact,
        targets: violation.nodes.map(node => node.target.join(' ')),
      });
    }
  }
  await second.close();

  expect(findings).toEqual([]);
  // The media fallback is the board's only role="status".
  expect(await board.getByRole('status').count()).toBeLessThanOrEqual(1);
  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});
