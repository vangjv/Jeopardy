import { expect, test } from '@playwright/test';
import {
  collectBrowserDiagnostics,
  expectNoBrowserErrors,
  expectRoundOneBoard,
  loadSampleGame,
  openBoardFromHost,
  openHost,
} from './helpers/game';

/** Record every window.open call on the host (the real call still happens). */
const RECORD_OPEN = () => {
  const calls: string[] = [];
  (window as unknown as { __openCalls: string[] }).__openCalls = calls;
  const realOpen = window.open.bind(window);
  window.open = (url?: string | URL, target?: string, features?: string) => {
    calls.push(features ?? '');
    return realOpen(url, target, features);
  };
};
const openCalls = (page: import('@playwright/test').Page) =>
  page.evaluate(() => (window as unknown as { __openCalls: string[] }).__openCalls);

test('Open Board uses the second screen when window management is available', async ({ page }) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await page.addInitScript(RECORD_OPEN);
  await page.addInitScript(() => {
    const laptop = { availLeft: 0, availTop: 0, availWidth: 1536, availHeight: 824, isPrimary: true };
    const projector = {
      availLeft: 1536,
      availTop: 0,
      availWidth: 1920,
      availHeight: 1080,
      isPrimary: false,
    };
    (window as unknown as { getScreenDetails: unknown }).getScreenDetails = () =>
      Promise.resolve({ screens: [laptop, projector], currentScreen: laptop });
  });
  await openHost(page);

  // First click: the window opens at once (legacy position) while the screens are learned.
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await expect(page.getByText('Board connected')).toBeVisible();
  const first = (await openCalls(page))[0];
  expect(first).toMatch(/^width=1920,height=1080,left=-?\d+,top=0$/);

  // Once the screens are known the board opens straight onto the projector.
  await page.getByRole('button', { name: 'Open Board' }).click();
  await expect.poll(async () => (await openCalls(page)).length).toBe(2);
  expect((await openCalls(page))[1]).toBe('width=1920,height=1080,left=1536,top=0');
  await expect(page.locator('.popup-alert')).toHaveCount(0);

  await loadSampleGame(page);
  await expectRoundOneBoard(board);
  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('Open Board still works when window management is denied, and a blocked pop-up is explained', async ({
  page,
}) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await page.addInitScript(RECORD_OPEN);
  await page.addInitScript(() => {
    (window as unknown as { getScreenDetails: unknown }).getScreenDetails = () =>
      Promise.reject(new DOMException('Permission denied.', 'NotAllowedError'));
  });
  await openHost(page);

  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await expect(page.getByText('Board connected')).toBeVisible();
  expect((await openCalls(page))[0]).toMatch(/^width=1920,height=1080,left=-?\d+,top=0$/);
  await board.close();
  await expect(page.getByText('Board not connected')).toBeVisible();

  // A blocked pop-up: the alert with the /board link still appears.
  await page.evaluate(() => {
    window.open = () => null;
  });
  await page.getByRole('button', { name: 'Open Board' }).click();
  const alert = page.locator('.popup-alert');
  await expect(alert).toHaveAttribute('role', 'alert');
  await expect(alert).toContainText('The browser blocked the board window');
  await expect(alert.getByRole('link', { name: 'open /board in a new tab' })).toBeVisible();

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
});

test('the board fullscreen button enters and leaves fullscreen and never keeps keyboard focus', async ({
  page,
}) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await loadSampleGame(page);
  await expectRoundOneBoard(board);
  await board.bringToFront();

  const enter = board.getByRole('button', { name: 'Enter fullscreen' });
  await expect(enter).toHaveCount(1);
  await board.mouse.move(400, 400);
  await enter.click();
  await expect(board.getByRole('button', { name: 'Exit fullscreen' })).toHaveCount(1);
  expect(await board.evaluate(() => document.fullscreenElement !== null)).toBe(true);
  // The button gave up focus, so a buzzer key such as Enter cannot press it again.
  expect(await board.evaluate(() => document.activeElement?.tagName)).not.toBe('BUTTON');
  // The grid is still the full picture.
  await expectRoundOneBoard(board);

  await board.mouse.move(420, 420);
  await board.getByRole('button', { name: 'Exit fullscreen' }).click();
  await expect(board.getByRole('button', { name: 'Enter fullscreen' })).toHaveCount(1);
  expect(await board.evaluate(() => document.fullscreenElement === null)).toBe(true);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});
