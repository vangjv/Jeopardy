/**
 * Buzz key resolution shared by the host and board windows.
 */

/** The subset of KeyboardEvent that buzz resolution reads (keeps the helper testable). */
export interface BuzzKeyEventLike {
  key: string;
  repeat?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  target?: EventTarget | null;
}

/**
 * Normalise a `KeyboardEvent.key` (or a configured buzzer key) to the stored form:
 * upper case, with the space bar spelled `SPACE`.
 */
export function normalizeBuzzKey(key: string): string {
  if (key === ' ' || key === 'Spacebar') {
    return 'SPACE';
  }
  return key.toUpperCase();
}

/** Build the key → player id map used by `resolveBuzzKey`. */
export function buildBuzzKeyMap(
  players: ReadonlyArray<{ id: string; buzzerKey: string }>,
): Map<string, string> {
  const keyMap = new Map<string, string>();
  for (const player of players) {
    if (player.buzzerKey) {
      keyMap.set(normalizeBuzzKey(player.buzzerKey), player.id);
    }
  }
  return keyMap;
}

function isEditableTarget(target: EventTarget | null | undefined): boolean {
  const element = target as (Partial<HTMLElement> & { tagName?: string }) | null | undefined;
  if (!element || typeof element.tagName !== 'string') {
    return false;
  }
  const tag = element.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (element.isContentEditable === true) {
    return true;
  }
  const attribute = element.getAttribute?.('contenteditable');
  return attribute !== null && attribute !== undefined && attribute !== 'false';
}

/**
 * Resolve a key press to the id of the player who owns that buzzer key.
 * Returns null for auto-repeat, ctrl/alt/meta chords, presses inside editable
 * controls (input, textarea, select, contenteditable) and unmapped keys.
 */
export function resolveBuzzKey(
  event: BuzzKeyEventLike,
  keyMap: ReadonlyMap<string, string>,
): string | null {
  if (event.repeat || event.ctrlKey || event.altKey || event.metaKey) {
    return null;
  }
  if (typeof event.key !== 'string' || event.key.length === 0) {
    return null;
  }
  if (isEditableTarget(event.target)) {
    return null;
  }
  return keyMap.get(normalizeBuzzKey(event.key)) ?? null;
}
