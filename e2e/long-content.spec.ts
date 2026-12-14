import { expect, Page, test } from '@playwright/test';
import {
  boardPodium,
  buzz,
  collectBrowserDiagnostics,
  configurePlayers,
  expectBoardGrid,
  expectNoBrowserErrors,
  loadGame,
  openBoardFromHost,
  openHost,
  startFinalJeopardy,
} from './helpers/game';

const FIXTURE = 'e2e/fixtures/long-content-game.json';
const LONG_NAME = 'Bartholomew Montgomery-Featherstonehaugh';
const UNBROKEN_NAME = 'Wolfeschlegelsteinhausenbergerdorffvoral';
const SHORT_NAME = 'Zoe';

interface FitReport {
  selector: string;
  count: number;
  failures: { text: string; client: number[]; scroll: number[]; rect: number[] }[];
}

/**
 * The fit predicate from the visual rubric, for every element matching each
 * selector: nothing overflows its own box and the box lies inside the viewport.
 */
async function fitReport(board: Page, selectors: string[]): Promise<FitReport[]> {
  return board.evaluate(list => {
    return list.map(selector => {
      const elements = Array.from(document.querySelectorAll<HTMLElement>(selector));
      const failures = elements
        .filter(element => {
          const rect = element.getBoundingClientRect();
          const fits =
            element.scrollHeight <= element.clientHeight &&
            element.scrollWidth <= element.clientWidth;
          const inside =
            rect.left >= 0 &&
            rect.top >= 0 &&
            rect.right <= window.innerWidth &&
            rect.bottom <= window.innerHeight;
          return !fits || !inside;
        })
        .map(element => {
          const rect = element.getBoundingClientRect();
          return {
            text: (element.textContent ?? '').trim().slice(0, 40),
            client: [element.clientWidth, element.clientHeight],
            scroll: [element.scrollWidth, element.scrollHeight],
            rect: [rect.left, rect.top, rect.right, rect.bottom].map(Math.round),
          };
        });
      return { selector, count: elements.length, failures };
    });
  }, selectors);
}

async function expectFits(board: Page, selectors: string[]): Promise<void> {
  // Auto-fit runs after render; poll until every box has settled.
  await expect
    .poll(async () => (await fitReport(board, selectors)).filter(item => item.failures.length > 0))
    .toEqual([]);
  for (const item of await fitReport(board, selectors)) {
    expect(item.count, `${item.selector} is rendered`).toBeGreaterThan(0);
  }
  const page = await board.evaluate(() => ({
    viewport: [window.innerWidth, window.innerHeight],
    horizontalScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    verticalScroll: document.documentElement.scrollHeight > document.documentElement.clientHeight,
  }));
  expect(page).toEqual({ viewport: [1920, 1080], horizontalScroll: false, verticalScroll: false });
}

/** True when the two elements' boxes overlap. */
async function intersects(board: Page, first: string, second: string): Promise<boolean> {
  return board.evaluate(
    ([a, b]) => {
      const one = document.querySelector(a)?.getBoundingClientRect();
      const two = document.querySelector(b)?.getBoundingClientRect();
      if (!one || !two) {
        throw new Error(`Missing ${!one ? a : b}`);
      }
      return !(
        one.right <= two.left ||
        two.right <= one.left ||
        one.bottom <= two.top ||
        two.bottom <= one.top
      );
    },
    [first, second],
  );
}

async function setup(page: Page) {
  expect(LONG_NAME).toHaveLength(40);
  expect(UNBROKEN_NAME).toHaveLength(40);
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await configurePlayers(page, [
    { name: LONG_NAME, buzzerKey: 'A' },
    { name: UNBROKEN_NAME, buzzerKey: 'S' },
    { name: SHORT_NAME, buzzerKey: 'D' },
  ]);
  await loadGame(page, FIXTURE);
  await expectBoardGrid(board);
  await expect(board.locator('.round-transition')).toBeHidden({ timeout: 5_000 });
  return { board, hostDiagnostics, boardDiagnostics };
}

test('long categories, names and scores fit the clue grid and the score strip', async ({ page }) => {
  const { board, hostDiagnostics, boardDiagnostics } = await setup(page);

  // 45- and 46-character categories and 40-character names.
  await expect(board.locator('.category-header').first()).toHaveText(
    'INTERNATIONAL ORGANIZATIONS & THEIR ACRONYMS!',
  );
  await expect(boardPodium(board, LONG_NAME).locator('.player-name')).toHaveText(LONG_NAME);
  await expectFits(board, ['.category-header', '.clue-cell', '.player-name', '.score', '.player-score']);

  // Six equal columns even with one very long, unbreakable category title.
  const widths = await board
    .locator('.category-header')
    .evaluateAll(elements => elements.map(element => element.getBoundingClientRect().width));
  expect(widths).toHaveLength(6);
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(2);

  // Large negative and positive scores with thousands separators.
  for (const [name, direction, amount] of [
    [LONG_NAME, 'Subtract', '12600'],
    // One adjustment is capped at $100,000, so the large score takes two.
    [UNBROKEN_NAME, 'Add', '100000'],
    [UNBROKEN_NAME, 'Add', '23400'],
  ] as const) {
    await page.getByRole('button', { name: `Custom score adjustment for ${name}` }).click();
    const form = page.getByRole('group', { name: `Adjust ${name} score` });
    await form.getByRole('spinbutton').fill(amount);
    await form.getByRole('button', { name: direction, exact: true }).click();
  }
  await expect(boardPodium(board, LONG_NAME).locator('.score')).toHaveText('-$12,600');
  await expect(boardPodium(board, UNBROKEN_NAME).locator('.score')).toHaveText('$123,400');
  await expectFits(board, ['.player-name', '.score', '.player-score']);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('long clues fit the clue card and the buzz indicator never covers the clue', async ({ page }) => {
  test.setTimeout(90_000);
  const { board, hostDiagnostics, boardDiagnostics } = await setup(page);

  const clues: { id: string; length: number; buzzKey: string; buzzName: string }[] = [
    { id: 'clue-1-1-4', length: 60, buzzKey: 'D', buzzName: SHORT_NAME },
    { id: 'clue-1-1-3', length: 200, buzzKey: 'A', buzzName: LONG_NAME },
    { id: 'clue-1-1-1', length: 360, buzzKey: 'S', buzzName: UNBROKEN_NAME },
    { id: 'clue-1-1-2', length: 500, buzzKey: 'A', buzzName: LONG_NAME },
    // One unbroken 117-character word.
    { id: 'clue-1-2-1', length: 117, buzzKey: 'S', buzzName: UNBROKEN_NAME },
    // 200 characters plus an image.
    { id: 'clue-1-1-5', length: 200, buzzKey: 'A', buzzName: LONG_NAME },
  ];

  for (const clue of clues) {
    await page.locator(`[data-clue-id="${clue.id}"]`).click();
    const clueText = board.locator('.clue-display .clue-text');
    await expect(clueText).toBeVisible();
    expect(((await clueText.textContent()) ?? '').trim(), clue.id).toHaveLength(clue.length);

    await expectFits(board, [
      '.clue-display .clue-text',
      '.clue-display .category',
      '.clue-display .value',
      '.clue-display .clue-container',
      '.player-name',
      '.score',
    ]);
    // Readable from across a room: never below the 30 px floor.
    expect(Number(await clueText.getAttribute('data-fit-size')), clue.id).toBeGreaterThanOrEqual(30);

    await buzz(page, board, clue.buzzKey, clue.buzzName);
    await expectFits(board, [
      '.clue-display .clue-text',
      '.buzz-indicator',
      '.buzz-indicator .player-name',
      '.player-name',
    ]);
    expect(await intersects(board, '.buzz-indicator', '.clue-display .clue-text'), clue.id).toBe(false);
    expect(await intersects(board, '.buzz-indicator', '.clue-display .clue-container'), clue.id).toBe(
      false,
    );
    expect(await intersects(board, '.buzz-indicator', 'app-score-display'), clue.id).toBe(false);

    // A locked-out marker stays in the score strip, clear of the clue.
    await page.getByRole('button', { name: 'Incorrect', exact: true }).click();
    await expect(boardPodium(board, clue.buzzName)).toHaveClass(/locked-out/);
    await expectFits(board, ['.clue-display .clue-text', '.player-score', '.podium-tags']);
    expect(await intersects(board, '.player-score.locked-out', '.clue-display .clue-container')).toBe(
      false,
    );

    await page.getByRole('button', { name: 'Close clue' }).click();
    await expect(board.locator('.clue-board')).toBeVisible();
  }
  if (await board.getByRole('img').count()) {
    throw new Error('The clue image should be gone once the clue is closed.');
  }

  // A 360-character Daily Double: both the wager card and the clue fit.
  await page.locator('[data-clue-id="clue-1-2-3"]').click();
  await expect(board.getByText('Awaiting wager...')).toBeVisible();
  await expectFits(board, ['.clue-display .category', '.dd-responder', '.dd-name', '.clue-container']);
  await page.getByRole('spinbutton', { name: 'Wager Amount' }).fill('1000');
  await page.getByRole('button', { name: 'Set Wager' }).click();
  await expect(board.locator('.clue-display .clue-text')).not.toHaveText('Awaiting wager...');
  await expectFits(board, [
    '.clue-display .clue-text',
    '.clue-display .category',
    '.clue-display .clue-container',
  ]);
  await page.getByRole('button', { name: 'Correct', exact: true }).click();

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('a long Final Jeopardy category, clue and responses fit every Final state', async ({ page }) => {
  test.setTimeout(60_000);
  const { board, hostDiagnostics, boardDiagnostics } = await setup(page);
  // Show written responses so the longest reveal card is exercised.
  await page.getByRole('button', { name: /Game setup Game loaded · click to edit/ }).click();
  await page.getByRole('button', { name: 'Display Rules' }).click();
  await page.getByRole('switch', { name: 'Show Responses on Board (Final Jeopardy)' }).click();
  await page.getByRole('switch', { name: 'Show Wagers on Board' }).click();
  await page.getByRole('button', { name: 'Apply Rules' }).click();

  await startFinalJeopardy(page);
  await expect(board.getByText('FINAL JEOPARDY')).toBeVisible();
  await expectFits(board, ['.final-card', '.final-jeopardy-title', '.player-name', '.score']);

  await page.getByRole('button', { name: 'Reveal Category' }).click();
  await expect(board.locator('.category-name')).toBeVisible();
  await expectFits(board, ['.final-card', '.category-name', '.player-name']);

  await page.getByRole('button', { name: 'Open Wagers' }).click();
  for (const field of await page.getByRole('spinbutton', { name: /Wager$/ }).all()) {
    await field.fill('0');
  }
  await page.getByRole('button', { name: 'Confirm Wagers' }).click();
  await page.getByRole('button', { name: 'Reveal Clue' }).click();
  await expect(board.getByText('Write your responses...')).toBeVisible();
  await expectFits(board, ['.final-card', '.category-name', '.final-clue-text', '.instruction']);
  expect(
    Number(await board.locator('.final-clue-text').getAttribute('data-fit-size')),
  ).toBeGreaterThanOrEqual(30);

  const longResponse =
    'Who is the general who surrendered at Appomattox Court House, Robert Edward Lee of Virginia?';
  for (const field of await page.getByRole('textbox', { name: /Response$/ }).all()) {
    await field.fill(longResponse);
  }
  await page.getByRole('button', { name: 'Confirm Responses' }).click();
  const rows = page.locator('.player-adjudication');
  for (let index = 0; index < 3; index += 1) {
    await rows.nth(index).getByRole('button', { name: 'Incorrect', exact: true }).click();
    const reveal = rows.nth(index).locator('.reveal-next');
    while (((await reveal.textContent()) ?? '').trim() !== 'Revealed') {
      const before = ((await reveal.textContent()) ?? '').trim();
      await reveal.click();
      await expect(reveal).not.toHaveText(before);
    }
  }
  await page.getByRole('button', { name: 'Show correct response on board' }).click();
  await expect(board.locator('.player-final-score')).toHaveCount(3);
  await expect(board.locator('.player-response')).toHaveCount(3);
  await expectFits(board, [
    '.results-clue',
    '.final-clue-text',
    '.correct-text',
    '.player-result',
    '.player-result .player-name',
    '.player-response',
    '.player-adjudication',
    '.player-final-score',
  ]);

  // A three-way tie with 40-character names.
  await page.getByRole('button', { name: 'Show Winner on Board' }).click();
  await expect(board.getByText('CO-CHAMPIONS')).toBeVisible();
  await expect(board.locator('.winner-name')).toHaveCount(3);
  await expectFits(board, ['.winner-display', '.winner-name', '.winner-score', '.player-name']);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});
