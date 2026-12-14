/**
 * Where to open the audience board window. With the Window Management API
 * (`window.getScreenDetails`, Chromium) and its permission, the board opens on
 * a second screen at that screen's origin and size; otherwise at the right
 * edge of the current screen, as before.
 */

export const BOARD_WINDOW_NAME = 'jeopardy-board';
const DEFAULT_WIDTH = 1920;
const DEFAULT_HEIGHT = 1080;

/** The parts of a `ScreenDetailed` that placement reads. */
export interface ScreenInfo {
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
  isPrimary?: boolean;
}

/** The parts of `ScreenDetails` that placement reads. */
export interface ScreenDetailsLike {
  screens: readonly ScreenInfo[];
  currentScreen: ScreenInfo;
}

export interface BoardWindowRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The screen the board should go to: one the host console is NOT on,
 * preferring a non-primary screen (the projector or TV). Null when there is
 * only one screen.
 */
export function pickBoardScreen(details: ScreenDetailsLike | null | undefined): ScreenInfo | null {
  if (!details || !Array.isArray(details.screens)) return null;
  const current = details.currentScreen;
  const others = details.screens.filter(
    screen =>
      screen !== current &&
      !(
        current &&
        screen.availLeft === current.availLeft &&
        screen.availTop === current.availTop &&
        screen.availWidth === current.availWidth &&
        screen.availHeight === current.availHeight
      ),
  );
  return others.find(screen => screen.isPrimary === false) ?? others[0] ?? null;
}

/** Today's placement: a 1920x1080 window against the right edge of this screen. */
export function defaultBoardRect(screenWidth: number): BoardWindowRect {
  return { left: screenWidth - DEFAULT_WIDTH, top: 0, width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
}

export function boardRectFor(
  details: ScreenDetailsLike | null | undefined,
  screenWidth: number,
): BoardWindowRect {
  const target = pickBoardScreen(details);
  return target
    ? {
        left: target.availLeft,
        top: target.availTop,
        width: target.availWidth,
        height: target.availHeight,
      }
    : defaultBoardRect(screenWidth);
}

export function boardWindowFeatures(rect: BoardWindowRect): string {
  return `width=${rect.width},height=${rect.height},left=${rect.left},top=${rect.top}`;
}

type ScreenDetailsWindow = Window & {
  getScreenDetails?: () => Promise<ScreenDetailsLike>;
};

/**
 * Ask for screen details without ever throwing. Resolves null when the API is
 * missing, the permission is denied or dismissed, or the call fails.
 * The first call may show the browser's permission prompt.
 */
export async function requestScreenDetails(host: Window): Promise<ScreenDetailsLike | null> {
  try {
    const getScreenDetails = (host as ScreenDetailsWindow).getScreenDetails;
    if (typeof getScreenDetails !== 'function') return null;
    return (await getScreenDetails.call(host)) ?? null;
  } catch {
    return null;
  }
}

/** Whether the window-management permission is already granted (no prompt). */
export async function screenDetailsGranted(host: Window): Promise<boolean> {
  try {
    if (typeof (host as ScreenDetailsWindow).getScreenDetails !== 'function') return false;
    const status = await host.navigator.permissions.query({
      name: 'window-management' as PermissionName,
    });
    return status.state === 'granted';
  } catch {
    return false;
  }
}

/** Move an already open board window onto its screen. Never throws. */
export function moveBoardWindow(board: Window, rect: BoardWindowRect): void {
  try {
    if (board.closed) return;
    board.moveTo(rect.left, rect.top);
    board.resizeTo(rect.width, rect.height);
  } catch {
    // The browser refused (the window was closed, or moving is not allowed).
  }
}
