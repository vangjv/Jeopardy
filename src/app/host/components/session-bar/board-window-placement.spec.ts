import { vi } from 'vitest';
import {
  ScreenInfo,
  boardRectFor,
  boardWindowFeatures,
  defaultBoardRect,
  moveBoardWindow,
  pickBoardScreen,
  requestScreenDetails,
  screenDetailsGranted,
} from './board-window-placement';

const laptop: ScreenInfo = { availLeft: 0, availTop: 0, availWidth: 1536, availHeight: 824, isPrimary: true };
const projector: ScreenInfo = { availLeft: 1536, availTop: 0, availWidth: 1920, availHeight: 1080, isPrimary: false };
const third: ScreenInfo = { availLeft: -1280, availTop: 0, availWidth: 1280, availHeight: 720, isPrimary: false };

describe('board window placement', () => {
  it('keeps the legacy placement with one screen or no screen details', () => {
    expect(pickBoardScreen(null)).toBeNull();
    expect(pickBoardScreen({ screens: [laptop], currentScreen: laptop })).toBeNull();
    expect(boardRectFor(null, 2560)).toEqual(defaultBoardRect(2560));
    expect(boardWindowFeatures(defaultBoardRect(2560))).toBe('width=1920,height=1080,left=640,top=0');
  });

  it('opens on the non-primary screen at its origin and size', () => {
    const details = { screens: [laptop, projector], currentScreen: laptop };
    expect(pickBoardScreen(details)).toBe(projector);
    expect(boardWindowFeatures(boardRectFor(details, 1536))).toBe(
      'width=1920,height=1080,left=1536,top=0',
    );
  });

  it('never picks the screen the host console is on', () => {
    expect(pickBoardScreen({ screens: [laptop, projector], currentScreen: projector })).toBe(laptop);
    expect(pickBoardScreen({ screens: [laptop, projector, third], currentScreen: projector })).toBe(third);
    // `currentScreen` may be a different object describing the same screen.
    expect(pickBoardScreen({ screens: [laptop, projector], currentScreen: { ...laptop } })).toBe(projector);
  });

  it('requestScreenDetails resolves null when the API is missing, denied or throws', async () => {
    expect(await requestScreenDetails({} as Window)).toBeNull();
    const denied = { getScreenDetails: () => Promise.reject(new DOMException('denied', 'NotAllowedError')) };
    expect(await requestScreenDetails(denied as unknown as Window)).toBeNull();
    const throwing = { getScreenDetails: () => { throw new Error('boom'); } };
    expect(await requestScreenDetails(throwing as unknown as Window)).toBeNull();
    const details = { screens: [laptop, projector], currentScreen: laptop };
    const granted = { getScreenDetails: () => Promise.resolve(details) };
    expect(await requestScreenDetails(granted as unknown as Window)).toBe(details);
  });

  it('screenDetailsGranted is false unless the permission is already granted', async () => {
    expect(await screenDetailsGranted({} as Window)).toBe(false);
    const make = (state: string) =>
      ({
        getScreenDetails: () => Promise.resolve(null),
        navigator: { permissions: { query: () => Promise.resolve({ state }) } },
      }) as unknown as Window;
    expect(await screenDetailsGranted(make('prompt'))).toBe(false);
    expect(await screenDetailsGranted(make('granted'))).toBe(true);
    const broken = {
      getScreenDetails: () => Promise.resolve(null),
      navigator: { permissions: { query: () => Promise.reject(new TypeError('unknown name')) } },
    } as unknown as Window;
    expect(await screenDetailsGranted(broken)).toBe(false);
  });

  it('moveBoardWindow moves and resizes, and swallows refusals', () => {
    const board = { closed: false, moveTo: vi.fn(), resizeTo: vi.fn() };
    moveBoardWindow(board as unknown as Window, { left: 1536, top: 0, width: 1920, height: 1080 });
    expect(board.moveTo).toHaveBeenCalledWith(1536, 0);
    expect(board.resizeTo).toHaveBeenCalledWith(1920, 1080);

    const refusing = { closed: false, moveTo: () => { throw new Error('no'); }, resizeTo: vi.fn() };
    expect(() =>
      moveBoardWindow(refusing as unknown as Window, { left: 0, top: 0, width: 1, height: 1 }),
    ).not.toThrow();
    const closed = { closed: true, moveTo: vi.fn(), resizeTo: vi.fn() };
    moveBoardWindow(closed as unknown as Window, { left: 0, top: 0, width: 1, height: 1 });
    expect(closed.moveTo).not.toHaveBeenCalled();
  });
});
