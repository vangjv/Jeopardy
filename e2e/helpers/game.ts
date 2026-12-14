import { expect, Page } from '@playwright/test';
import { resolve } from 'node:path';

export interface BrowserDiagnostics {
  errors: string[];
}

export interface PlayerConfiguration {
  name: string;
  buzzerKey: string;
}

export function collectBrowserDiagnostics(page: Page): BrowserDiagnostics {
  const diagnostics: BrowserDiagnostics = { errors: [] };

  page.on('console', message => {
    if (message.type() === 'error') {
      diagnostics.errors.push(`console: ${message.text()}`);
    }
  });
  page.on('pageerror', error => {
    diagnostics.errors.push(`page: ${error.message}`);
  });

  return diagnostics;
}

export async function openHost(page: Page): Promise<void> {
  await page.goto('/host');
  await expect(page.getByRole('heading', { name: 'Live Control' })).toBeVisible();
}

export async function openBoardFromHost(host: Page): Promise<Page> {
  const popupPromise = host.waitForEvent('popup');
  await host.getByRole('button', { name: 'Open Board' }).click();
  const board = await popupPromise;
  await board.waitForLoadState('domcontentloaded');
  await expect(board).toHaveURL(/\/board$/);
  return board;
}

export async function loadSampleGame(host: Page): Promise<void> {
  if ((await host.getByRole('textbox', { name: 'Player Name' }).count()) === 0) {
    await configurePlayers(host, [
      { name: 'Player 1', buzzerKey: 'A' },
      { name: 'Player 2', buzzerKey: 'S' },
      { name: 'Player 3', buzzerKey: 'D' },
    ]);
  }
  await host.locator('.library-entry').filter({ hasText: 'Sample' }).click();
  await expect(host.getByText('Preview only · not shown on the audience board')).toBeVisible();
  await host.getByRole('button', { name: 'Load game' }).click();
  await expect(
    host.getByRole('button', { name: /Game setup Game loaded · click to edit/ }),
  ).toBeVisible();
}

export async function configurePlayers(
  host: Page,
  players: PlayerConfiguration[],
): Promise<void> {
  for (const _player of players) {
    // Exact: the Undo button's visible text can read "Undo: Add player".
    await host.getByRole('button', { name: 'Add Player', exact: true }).click();
  }

  const names = host.getByRole('textbox', { name: 'Player Name' });
  const keys = host.getByRole('textbox', { name: 'Buzzer Key' });

  for (const [index, player] of players.entries()) {
    await names.nth(index).fill(player.name);
    await names.nth(index).press('Tab');
    await keys.nth(index).fill(player.buzzerKey);
  }
}

export async function loadGame(host: Page, gameSetPath?: string): Promise<void> {
  if (gameSetPath) {
    await host.locator('app-game-import input[type="file"]').setInputFiles(resolve(gameSetPath));
    await expect(host.getByRole('button', { name: 'Load game' })).toBeVisible();
    await host.getByRole('button', { name: 'Load game' }).click();
  } else {
    await loadSampleGame(host);
  }

  await expect(
    host.getByRole('button', { name: /Game setup Game loaded · click to edit/ }),
  ).toBeVisible();
}

export async function expectBoardGrid(board: Page, visibleValues = 30): Promise<void> {
  await expect(board.locator('.category-header')).toHaveCount(6);
  await expect(board.locator('.clue-cell')).toHaveCount(30);
  await expect(board.locator('.clue-cell .value')).toHaveCount(visibleValues);
}

export async function expectRoundOneBoard(board: Page, visibleValues = 30): Promise<void> {
  await expect(board.getByText('World Geography')).toBeVisible();
  await expectBoardGrid(board, visibleValues);
}

export async function selectFirstClue(host: Page, board: Page): Promise<void> {
  await host.locator('app-game-board-control .clue-cell').first().click();
  await expect(board.getByText('This is the capital of France')).toBeVisible();
  await expect(board.getByText('World Geography')).toBeVisible();
}

export async function selectFirstRegularClue(host: Page, board: Page): Promise<number> {
  const availableClues = host.locator(
    'app-game-board-control button.clue-cell:not([disabled])',
  );
  const clueCount = await availableClues.count();

  for (let index = 0; index < clueCount; index += 1) {
    const clue = availableClues.nth(index);
    const label = (await clue.getAttribute('aria-label')) ?? '';
    if (!label.startsWith('Daily Double')) {
      const value = Number(label.match(/\$(\d+)/)?.[1]);
      await clue.click();
      await expect(board.locator('.clue-display .clue-text')).toBeVisible();
      return value;
    }
  }

  throw new Error('The current round does not contain an available regular clue.');
}

export async function selectDailyDouble(host: Page, board: Page): Promise<void> {
  const dailyDouble = host
    .locator('app-game-board-control button.clue-cell:not([disabled])')
    .filter({ has: host.locator('.dd-indicator') })
    .first();
  await expect(dailyDouble).toBeVisible();
  await dailyDouble.click();
  await expect(board.getByText('DAILY DOUBLE')).toBeVisible();
}

export async function buzz(host: Page, board: Page, key: string, playerName: string): Promise<void> {
  await host.keyboard.press(key);
  await expect(board.locator('.buzz-indicator .player-name')).toHaveText(playerName);
}

export async function completeCurrentRound(host: Page, board: Page): Promise<void> {
  const availableClues = host.locator(
    'app-game-board-control button.clue-cell:not([disabled])',
  );
  // Start from a settled host: while a clue is open every cell is disabled, which
  // would read as "no clues left".
  await expect(host.getByText('Choose the next clue')).toBeVisible();
  for (let clueIndex = 0; clueIndex < 30 && (await availableClues.count()) > 0; clueIndex += 1) {
    const nextClue = availableClues.first();
    const label = (await nextClue.getAttribute('aria-label')) ?? '';
    await nextClue.click();

    if (label.startsWith('Daily Double')) {
      await host.getByRole('spinbutton', { name: 'Wager Amount' }).fill('5');
      await host.getByRole('button', { name: 'Set Wager' }).click();
    } else {
      await host.keyboard.press('A');
    }

    await host.getByRole('button', { name: 'Correct', exact: true }).click();
    await expect(board.locator('.clue-board')).toBeVisible();
    await expect(host.getByText('Choose the next clue')).toBeVisible();
  }
  await expect(host.locator('app-game-board-control button.clue-cell.used')).toHaveCount(
    await host.locator('app-game-board-control button.clue-cell').count(),
  );
}

/** Open the session bar's Game menu and choose an item (does not confirm). */
export async function chooseGameMenuItem(host: Page, item: string): Promise<void> {
  await host.getByRole('button', { name: 'Game menu' }).click();
  await host.getByRole('menuitem', { name: item, exact: true }).click();
}

/** Jump to a board round through the Game menu, confirming the dialog. */
export async function goToRound(host: Page, round: 1 | 2): Promise<void> {
  await chooseGameMenuItem(host, `Round ${round}`);
  const dialog = host.getByRole('alertdialog');
  await expect(dialog).toContainText(`Go to Round ${round}`);
  await dialog.getByRole('button', { name: `Go to Round ${round}`, exact: true }).click();
  await expect(dialog).toBeHidden();
}

/** Start Final Jeopardy through the Game menu, confirming the dialog. */
export async function startFinalJeopardy(host: Page): Promise<void> {
  await chooseGameMenuItem(host, 'Start Final Jeopardy');
  const dialog = host.getByRole('alertdialog');
  await dialog.getByRole('button', { name: 'Start Final Jeopardy', exact: true }).click();
  await expect(dialog).toBeHidden();
}

/** The Final Jeopardy host row for one contestant. */
export function finalRow(host: Page, playerName: string) {
  return host.locator('.player-adjudication').filter({
    has: host.locator('.player-name', { hasText: new RegExp(`^\\s*${escapeRegExp(playerName)}\\s*$`) }),
  });
}

/**
 * Press a contestant's "Reveal next" until the board shows everything the
 * display rules allow (ruling, then score, with default rules).
 */
export async function revealFinalPlayer(host: Page, playerName: string): Promise<void> {
  const button = finalRow(host, playerName).locator('.reveal-next');
  for (let press = 0; press < 4; press += 1) {
    if (((await button.textContent()) ?? '').trim() === 'Revealed') {
      return;
    }
    const before = ((await button.textContent()) ?? '').trim();
    await button.click();
    await expect(button).not.toHaveText(before);
  }
  await expect(button).toHaveText('Revealed');
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Drive Final Jeopardy from the title card to the adjudication stage. */
export async function playFinalToAdjudication(
  host: Page,
  entries: { name: string; wager: string; response: string }[],
): Promise<void> {
  await host.getByRole('button', { name: 'Reveal Category' }).click();
  await host.getByRole('button', { name: 'Open Wagers' }).click();
  for (const entry of entries) {
    await host.getByRole('spinbutton', { name: `${entry.name} Wager`, exact: true }).fill(entry.wager);
  }
  await host.getByRole('button', { name: 'Confirm Wagers' }).click();
  await host.getByRole('button', { name: 'Reveal Clue' }).click();
  for (const entry of entries) {
    await host
      .getByRole('textbox', { name: `${entry.name}'s Response`, exact: true })
      .fill(entry.response);
  }
  await host.getByRole('button', { name: 'Confirm Responses' }).click();
}

/** Score shown for a player in the host's Score & control panel. */
export function hostScore(host: Page, playerName: string) {
  return host
    .locator('app-buzzer-panel .player-row')
    .filter({ hasText: playerName })
    .locator('.player-score');
}

/** A player's podium on the audience board. */
export function boardPodium(board: Page, playerName: string) {
  return board.locator('.player-score').filter({
    has: board.locator('.player-name', {
      hasText: new RegExp(`^\\s*${escapeRegExp(playerName)}\\s*$`),
    }),
  });
}

export function expectNoBrowserErrors(...diagnostics: BrowserDiagnostics[]): void {
  expect(diagnostics.flatMap(item => item.errors)).toEqual([]);
}

/** The sample game as a plain object a test can modify before loading it. */
export function readSampleGame(): any {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { readFileSync } = require('node:fs') as typeof import('node:fs');
  return JSON.parse(readFileSync('src/assets/game-sets/sample-game.json', 'utf8'));
}

/** Put a game object into the import file field (stages it, or shows its errors). */
export async function importGameObject(host: Page, game: unknown, name = 'game.json'): Promise<void> {
  await host.locator('app-game-import input[type="file"]').setInputFiles({
    name,
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(game)),
  });
}

/** Configure three players and load a (possibly modified) game object through the import. */
export async function loadGameObject(host: Page, game: unknown): Promise<void> {
  if ((await host.getByRole('textbox', { name: 'Player Name' }).count()) === 0) {
    await configurePlayers(host, [
      { name: 'Player 1', buzzerKey: 'A' },
      { name: 'Player 2', buzzerKey: 'S' },
      { name: 'Player 3', buzzerKey: 'D' },
    ]);
  }
  await importGameObject(host, game);
  await expect(host.getByRole('button', { name: 'Load game' })).toBeVisible();
  await host.getByRole('button', { name: 'Load game' }).click();
  await expect(
    host.getByRole('button', { name: /Game setup Game loaded · click to edit/ }),
  ).toBeVisible();
}

/** Turn one rule switch on or off and apply. `group` is the rules section button. */
export async function setRule(
  host: Page,
  group: 'Scoring Rules' | 'Buzzer Rules' | 'Display Rules',
  rule: string,
): Promise<void> {
  // After a game is loaded the setup panel is collapsed.
  const setup = host.getByRole('button', { name: /^Game setup/ });
  if ((await setup.getAttribute('aria-expanded')) !== 'true') {
    await setup.click();
  }
  const section = host.getByRole('button', { name: group });
  if ((await section.getAttribute('aria-expanded')) !== 'true') {
    await section.click();
  }
  const toggle = host.getByRole('switch', { name: rule });
  await toggle.click();
  await host.getByRole('button', { name: 'Apply Rules' }).click();
}
