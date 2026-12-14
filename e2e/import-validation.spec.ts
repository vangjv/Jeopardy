import { expect, test } from '@playwright/test';
import {
  collectBrowserDiagnostics,
  configurePlayers,
  expectNoBrowserErrors,
  importGameObject,
  openHost,
  readSampleGame,
} from './helpers/game';

test('import errors are listed in plain language with one-based positions and names', async ({
  page,
}) => {
  const diagnostics = collectBrowserDiagnostics(page);
  await openHost(page);

  const game = readSampleGame();
  game.foo = 'bar';
  game.round1.categories[0].clues[2].value = 'six hundred';
  delete game.round2.categories[1].clues[0].correctResponse;
  game.round1.categories[3].clues.pop();
  game.final.category.clue.extra = true;
  await importGameObject(page, game, 'broken-game.json');

  const error = page.locator('app-game-import .error-message');
  await expect(error).toContainText('Validation failed: 5 problems in "broken-game.json"');
  const items = error.getByRole('list', { name: 'Validation problems' }).getByRole('listitem');
  await expect(items).toHaveCount(5);
  await expect(error).toContainText('Unknown property "foo" at the top level');
  await expect(error).toContainText(
    'Round 1, category 1 "World Geography", clue 3: value must be a number',
  );
  await expect(error).toContainText(
    'Round 2 (Double Jeopardy), category 2 "Music", clue 1: correct response is missing',
  );
  await expect(error).toContainText(
    'Round 1, category 4 "Literature": must have exactly 5 clues (found 4)',
  );
  await expect(error).toContainText('Unknown property "extra" in Final Jeopardy, clue');
  // No raw JSON paths or zero-based indexes.
  await expect(error).not.toContainText('/round1');
  await expect(error).not.toContainText('categories/0');
  await expect(page.locator('app-game-import .preview')).toHaveCount(0);

  expectNoBrowserErrors(diagnostics);
});

test('the import preview warns about content the board will shrink, without blocking the load', async ({
  page,
}) => {
  const diagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  await configurePlayers(page, [
    { name: 'Ada', buzzerKey: 'A' },
    { name: 'Grace', buzzerKey: 'S' },
  ]);

  // A clean game shows no warnings.
  await importGameObject(page, readSampleGame(), 'clean.json');
  await expect(page.getByText('Preview only · not shown on the audience board')).toBeVisible();
  await expect(page.getByTestId('content-warnings')).toHaveCount(0);

  const game = readSampleGame();
  game.round1.categories[0].clues[0].clueText = 'A fairly long clue sentence. '.repeat(10).trim();
  game.round1.categories[1].clues[4].clueText = `This ${'x'.repeat(34)} word cannot wrap`;
  game.round2.categories[2].title = 'A Category Title That Runs Well Past The Limit';
  game.final.category.clue.correctResponse = `What is ${'a very long answer '.repeat(7)}?`;
  await importGameObject(page, game, 'long.json');

  const warnings = page.getByTestId('content-warnings');
  await expect(warnings.getByRole('heading')).toContainText('4 content warnings');
  await expect(warnings.getByRole('listitem')).toHaveCount(4);
  await expect(warnings).toContainText(
    'Round 1, category 1 "World Geography", clue 1: clue text is 289 characters (over 250)',
  );
  await expect(warnings).toContainText(
    'Round 1, category 2 "Science", clue 5: contains an unbroken word of 34 characters (over 30)',
  );
  await expect(warnings).toContainText(
    'Round 2 (Double Jeopardy), category 3 "A Category Title That Runs Well Past The Limit": category title is 46 characters (over 35)',
  );
  await expect(warnings).toContainText('Final Jeopardy clue: correct response is');
  await expect(page.locator('app-game-import .error-message')).toHaveCount(0);

  // Warnings never block: the game still loads.
  await page.getByRole('button', { name: 'Load game' }).click();
  await expect(page.getByText(/Game loaded successfully\./)).toBeVisible();

  expectNoBrowserErrors(diagnostics);
});
