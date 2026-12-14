import { expect, Page, test } from '@playwright/test';
import {
  buzz,
  collectBrowserDiagnostics,
  expectNoBrowserErrors,
  loadGameObject,
  openBoardFromHost,
  openHost,
  readSampleGame,
} from './helpers/game';

const LONG_CLIP = '/sounds/jeopardy-think-music.mp3';
const SHORT_CLIP = '/sounds/times-up.mp3';

function mediaGame() {
  const game = readSampleGame();
  game.round1.categories[0].clues[0].media = { type: 'audio', url: LONG_CLIP };
  game.round1.categories[0].clues[1].media = { type: 'audio', url: SHORT_CLIP };
  game.round1.categories[0].clues[2].media = {
    type: 'audio',
    url: 'data:audio/mpeg;base64,SGVsbG8=',
  };
  return game;
}

const audio = (board: Page) => board.locator('.clue-media audio');
const audioState = (board: Page) =>
  audio(board).evaluate((element: HTMLAudioElement) => ({
    paused: element.paused,
    time: element.currentTime,
    controls: element.controls,
  }));
const mediaStatus = (host: Page) => host.getByTestId('media-status');
const play = (host: Page) => host.getByRole('button', { name: 'Play clue media' });
const pause = (host: Page) => host.getByRole('button', { name: 'Pause clue media' });
const restart = (host: Page) => host.getByRole('button', { name: 'Restart clue media' });

test('the host plays, pauses and restarts an audio clue on the board, and a reloaded board rejoins mid-clip', async ({
  page,
}) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  await loadGameObject(page, mediaGame());
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  // One click in the board window (as when moving it to the projector) allows sound.
  await board.locator('.board-stage').click({ position: { x: 5, y: 5 } });
  await page.bringToFront();

  // A text clue has no transport.
  await page.locator('[data-clue-id="clue-1-2-1"]').click();
  await expect(page.getByRole('group', { name: 'Clue media' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancel clue' }).click();

  await page.locator('[data-clue-id="clue-1-1-1"]').click();
  await expect(page.getByRole('group', { name: 'Clue media' })).toBeVisible();
  await expect(mediaStatus(page)).toHaveText('Not started');
  await expect(pause(page)).toBeDisabled();
  await expect(restart(page)).toBeDisabled();

  // The board shows an audio marker, no native controls, and stays silent until Play.
  await expect(board.locator('.audio-clue')).toBeVisible();
  await expect(audio(board)).toHaveCount(1);
  expect(await audioState(board)).toMatchObject({ paused: true, controls: false });
  await expect(board.locator('.clue-media video')).toHaveCount(0);

  await play(page).click();
  await expect(mediaStatus(page)).toHaveText('Playing on board');
  await expect(play(page)).toBeDisabled();
  await expect.poll(async () => (await audioState(board)).paused).toBe(false);
  await expect.poll(async () => (await audioState(board)).time).toBeGreaterThan(0.3);
  await expect(board.locator('.audio-clue.playing')).toBeVisible();
  await expect(board.getByTestId('sound-unlock')).toHaveCount(0);
  await expect(page.getByTestId('media-issue')).toHaveCount(0);

  // The host kept keyboard focus: buzzer keys still work while the clip plays.
  await buzz(page, board, 'A', 'Player 1');
  await page.getByRole('button', { name: 'Reset Buzzer' }).click();

  await pause(page).click();
  await expect(mediaStatus(page)).toHaveText('Paused');
  await expect.poll(async () => (await audioState(board)).paused).toBe(true);
  const heldAt = (await audioState(board)).time;
  expect(heldAt).toBeGreaterThan(0.3);
  await expect(board.locator('.audio-clue.playing')).toHaveCount(0);

  // Play continues from where it was paused.
  await play(page).click();
  await expect.poll(async () => (await audioState(board)).paused).toBe(false);
  await expect.poll(async () => (await audioState(board)).time).toBeGreaterThan(heldAt + 0.3);

  await page.waitForTimeout(1500);
  await restart(page).click();
  await expect.poll(async () => (await audioState(board)).time).toBeLessThan(1.2);
  await expect.poll(async () => (await audioState(board)).paused).toBe(false);

  // Reload the board mid-clip: it comes back at the position the clip has reached.
  await expect.poll(async () => (await audioState(board)).time).toBeGreaterThan(2);
  await board.reload();
  await expect(board.locator('.audio-clue')).toBeVisible();
  const unlock = board.getByTestId('sound-unlock');
  await expect
    .poll(async () => (await unlock.count()) > 0 || !(await audioState(board)).paused)
    .toBe(true);
  if ((await unlock.count()) > 0) {
    // A fresh page may not play sound until it is clicked once.
    await expect(unlock).toHaveText('Click once to enable sound');
    await page.waitForTimeout(1500);
  await unlock.click();
  }
  await expect.poll(async () => (await audioState(board)).paused).toBe(false);
  expect((await audioState(board)).time).toBeGreaterThan(2);
  await expect(unlock).toHaveCount(0);
  await expect(mediaStatus(page)).toHaveText('Playing on board');
  await expect(page.getByTestId('media-issue')).toHaveCount(0);

  // Closing the clue stops the clip with it.
  await page.bringToFront();
  await page.getByRole('button', { name: 'Close clue' }).click();
  await expect(audio(board)).toHaveCount(0);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('a board that may not play sound yet asks for one click and tells the host', async ({
  page,
  context,
}) => {
  // Model the browser autoplay policy exactly: play() is refused in the board
  // window until that window has been clicked.
  await context.addInitScript(() => {
    // Decided at call time: a pop-up starts life as about:blank.
    const isBoard = () => location.pathname.startsWith('/board');
    let activated = false;
    window.addEventListener('pointerdown', () => (activated = true), true);
    const realPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function play(this: HTMLMediaElement) {
      return activated || !isBoard()
        ? realPlay.call(this)
        : Promise.reject(new DOMException('play() failed: no user gesture', 'NotAllowedError'));
    };
  });

  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  await loadGameObject(page, mediaGame());
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await page.bringToFront();

  await page.locator('[data-clue-id="clue-1-1-1"]').click();
  await expect(board.locator('.audio-clue')).toBeVisible();
  // Nothing is shown before a play attempt is refused.
  await expect(board.getByTestId('sound-unlock')).toHaveCount(0);

  await play(page).click();
  const unlock = board.getByTestId('sound-unlock');
  await expect(unlock).toHaveText('Click once to enable sound');
  await expect(board.locator('.audio-clue.playing')).toHaveCount(0);
  const issue = page.getByTestId('media-issue');
  await expect(issue).toContainText('Board could not play media.');
  await expect(issue).toContainText('Click once inside the board window');
  await expect(mediaStatus(page)).toHaveText('Not playing on board');
  // The unlock hint is not a second status region on the board.
  expect(await board.getByRole('status').count()).toBe(0);

  await page.waitForTimeout(1500);
  await unlock.click();
  await expect.poll(async () => (await audioState(board)).paused).toBe(false);
  await expect(unlock).toHaveCount(0);
  await expect(issue).toHaveCount(0);
  await expect(mediaStatus(page)).toHaveText('Playing on board');
  // It joined at the position the clip had reached, not at zero.
  expect((await audioState(board)).time).toBeGreaterThan(1);

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('a finished clip is reported to the host and broken clue audio keeps the fallback', async ({
  page,
}) => {
  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  await loadGameObject(page, mediaGame());
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await board.locator('.board-stage').click({ position: { x: 5, y: 5 } });
  await page.bringToFront();

  await page.locator('[data-clue-id="clue-1-1-2"]').click();
  await play(page).click();
  await expect(mediaStatus(page)).toHaveText('Finished', { timeout: 20_000 });
  await expect(play(page)).toBeEnabled();
  await expect(board.locator('.audio-clue.playing')).toHaveCount(0);
  // Play after the end starts the clip over.
  await play(page).click();
  await expect(mediaStatus(page)).toHaveText('Playing on board');
  await page.getByRole('button', { name: 'Close clue' }).click();

  // Audio that cannot be decoded: the board keeps its stable fallback and the host is told.
  await page.locator('[data-clue-id="clue-1-1-3"]').click();
  await expect(board.getByRole('status')).toHaveText('Clue media is unavailable.');
  await expect(page.getByTestId('media-issue')).toContainText('The file could not be loaded');

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});

test('the host plays, pauses and restarts a video clue on the board, and a reloaded board rejoins mid-clip', async ({
  page,
  context,
}) => {
  // An 8-second, 320x180, silent solid-colour WebM generated locally with ffmpeg
  // (e2e/fixtures/clue-video.webm, about 11 kB); served only to this test.
  await context.route('**/e2e-media/clue-video.webm', route =>
    route.fulfill({ path: 'e2e/fixtures/clue-video.webm', contentType: 'video/webm' }),
  );
  const game = readSampleGame();
  game.round1.categories[0].clues[0].media = { type: 'video', url: '/e2e-media/clue-video.webm' };

  const hostDiagnostics = collectBrowserDiagnostics(page);
  await openHost(page);
  await loadGameObject(page, game);
  const board = await openBoardFromHost(page);
  const boardDiagnostics = collectBrowserDiagnostics(board);
  await board.locator('.board-stage').click({ position: { x: 5, y: 5 } });
  await page.bringToFront();

  const video = board.locator('.clue-media video');
  const videoState = () =>
    video.evaluate((element: HTMLVideoElement) => ({
      paused: element.paused,
      time: element.currentTime,
      controls: element.controls,
      width: element.videoWidth,
    }));

  await page.locator('[data-clue-id="clue-1-1-1"]').click();
  await expect(page.getByRole('group', { name: 'Clue media' })).toContainText('Video clue');
  await expect(mediaStatus(page)).toHaveText('Not started');
  await expect(video).toBeVisible();
  await expect(video).toHaveAttribute('aria-label', 'Clue video');
  // The picture decodes; there are no native controls and nothing plays before Play.
  await expect.poll(async () => (await videoState()).width).toBe(320);
  expect(await videoState()).toMatchObject({ paused: true, controls: false });
  await expect(board.locator('.clue-media audio')).toHaveCount(0);

  await play(page).click();
  await expect(mediaStatus(page)).toHaveText('Playing on board');
  await expect.poll(async () => (await videoState()).paused).toBe(false);
  await expect.poll(async () => (await videoState()).time).toBeGreaterThan(0.4);
  await expect(page.getByTestId('media-issue')).toHaveCount(0);

  await pause(page).click();
  await expect(mediaStatus(page)).toHaveText('Paused');
  await expect.poll(async () => (await videoState()).paused).toBe(true);
  const heldAt = (await videoState()).time;
  expect(heldAt).toBeGreaterThan(0.4);
  await page.waitForTimeout(500);
  expect((await videoState()).time).toBeCloseTo(heldAt, 1);

  await play(page).click();
  await expect.poll(async () => (await videoState()).time).toBeGreaterThan(heldAt + 1.2);
  await restart(page).click();
  await expect.poll(async () => (await videoState()).time).toBeLessThan(1);
  await expect.poll(async () => (await videoState()).paused).toBe(false);

  // Reload the board mid-clip: the video comes back playing at the position it has reached.
  await expect.poll(async () => (await videoState()).time).toBeGreaterThan(2);
  await board.reload();
  await expect(video).toBeVisible();
  await expect.poll(async () => (await videoState()).paused).toBe(false);
  // It seeks to the live position once the file's length is known (not back to zero).
  await expect.poll(async () => (await videoState()).time).toBeGreaterThan(2);
  await expect(mediaStatus(page)).toHaveText('Playing on board');
  await expect(board.getByTestId('sound-unlock')).toHaveCount(0);

  // The clip runs out: the host is told.
  await expect(mediaStatus(page)).toHaveText('Finished', { timeout: 15_000 });
  await expect(play(page)).toBeEnabled();

  expectNoBrowserErrors(hostDiagnostics, boardDiagnostics);
  await board.close();
});
