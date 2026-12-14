import { expect, Page, test } from '@playwright/test';
import {
  buzz,
  collectBrowserDiagnostics,
  expectNoBrowserErrors,
  loadSampleGame,
  openBoardFromHost,
  openHost,
  selectFirstClue,
} from './helpers/game';

const cue = (host: Page, name: string) =>
  host
    .locator('app-soundboard .sound-button')
    .filter({ has: host.locator('.sound-label').getByText(name, { exact: true }) });

test('think music keeps looping under a sting; Pause, Resume and Stop audio control everything', async ({
  page,
}) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);

  await page.getByRole('button', { name: 'Soundboard' }).click();
  await cue(page, 'Think Music').click();
  await expect(cue(page, 'Think Music')).toHaveAttribute('aria-pressed', 'true');
  await expect(cue(page, 'Think Music')).toContainText('Playing');

  // A sting from the soundboard plays over the music.
  await cue(page, 'Times Up').click();
  await expect(cue(page, 'Times Up')).toHaveAttribute('aria-pressed', 'true');
  await expect(cue(page, 'Think Music')).toHaveAttribute('aria-pressed', 'true');
  // When the sting ends only the music is left playing.
  await expect(cue(page, 'Times Up')).toHaveAttribute('aria-pressed', 'false', { timeout: 15_000 });
  await expect(cue(page, 'Think Music')).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Close soundboard' }).click();

  // The automatic Correct sting does not stop the music either.
  await selectFirstClue(page, board);
  await buzz(page, board, 'A', 'Player 1');
  await page.getByRole('button', { name: 'Correct', exact: true }).click();
  await page.getByRole('button', { name: 'Soundboard' }).click();
  await expect(cue(page, 'Think Music')).toHaveAttribute('aria-pressed', 'true');
  await expect(cue(page, 'Correct Response')).toHaveAttribute('aria-pressed', 'false', {
    timeout: 15_000,
  });
  await expect(cue(page, 'Think Music')).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Close soundboard' }).click();

  // Pause silences everything; Resume brings the music back.
  await page.getByRole('button', { name: 'Pause audio' }).click();
  await expect(page.getByRole('button', { name: 'Pause audio' })).toBeDisabled();
  await page.getByRole('button', { name: 'Resume audio' }).click();
  await expect(page.getByRole('button', { name: 'Pause audio' })).toBeEnabled();

  await page.getByRole('button', { name: 'Soundboard' }).click();
  await expect(cue(page, 'Think Music')).toHaveAttribute('aria-pressed', 'true');
  await cue(page, 'Round Over').click();
  await expect(cue(page, 'Round Over')).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Stop audio' }).click();
  await expect(page.locator('app-soundboard .sound-button[aria-pressed="true"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Stop audio' })).toBeDisabled();

  // Pressing a playing cue stops just that cue.
  await cue(page, 'Think Music').click();
  await cue(page, 'Think Music').click();
  await expect(cue(page, 'Think Music')).toHaveAttribute('aria-pressed', 'false');

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('a cue that cannot be played is shown on the soundboard without a console error', async ({
  page,
}) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  // The file exists but is not audio: the browser cannot decode it.
  await page.route('**/sounds/round-over.mp3', route =>
    route.fulfill({ status: 200, contentType: 'audio/mpeg', body: 'this is not audio' }),
  );
  await openHost(page);
  await page.getByRole('button', { name: 'Soundboard' }).click();
  await cue(page, 'Think Music').click();

  await cue(page, 'Round Over').click();
  const alert = page.locator('app-soundboard .audio-failure');
  await expect(alert).toHaveAttribute('role', 'alert');
  await expect(alert).toContainText('Could not play Round Over');
  await expect(cue(page, 'Round Over')).toHaveAttribute('aria-pressed', 'false');
  await expect(cue(page, 'Round Over')).toContainText('Failed');
  // The music that was playing is untouched.
  await expect(cue(page, 'Think Music')).toHaveAttribute('aria-pressed', 'true');

  // The next cue that starts clears the warning.
  await cue(page, 'Times Up').click();
  await expect(alert).toHaveCount(0);
  await page.getByRole('button', { name: 'Stop audio' }).click();

  expectNoBrowserErrors(hostDiagnostics);
});
