import { matchHostShortcut, ShortcutKeyEvent } from './host.component';

function key(code: string, modifiers: Partial<ShortcutKeyEvent> = {}): ShortcutKeyEvent {
  return {
    code,
    key: code.startsWith('Key') ? code.slice(3).toLowerCase() : code,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    ...modifiers,
  };
}

describe('matchHostShortcut', () => {
  it('maps the Alt chords to rulings and clue flow', () => {
    expect(matchHostShortcut(key('KeyC', { altKey: true }))).toBe('correct');
    expect(matchHostShortcut(key('KeyX', { altKey: true }))).toBe('incorrect');
    expect(matchHostShortcut(key('KeyN', { altKey: true }))).toBe('no-response');
    expect(matchHostShortcut(key('KeyR', { altKey: true }))).toBe('release');
    expect(matchHostShortcut(key('KeyO', { altKey: true }))).toBe('open-buzzers');
  });

  it('maps Space, Escape and Ctrl/Cmd+Z', () => {
    expect(matchHostShortcut(key('Space'))).toBe('open-buzzers');
    expect(matchHostShortcut(key('Escape'))).toBe('cancel');
    expect(matchHostShortcut(key('KeyZ', { ctrlKey: true }))).toBe('undo');
    expect(matchHostShortcut(key('KeyZ', { metaKey: true }))).toBe('undo');
  });

  it('never treats a plain printable key (a possible buzzer key) as a shortcut', () => {
    for (const code of ['KeyC', 'KeyX', 'KeyN', 'KeyR', 'KeyO', 'KeyZ', 'KeyA', 'Digit1', 'Enter']) {
      expect(matchHostShortcut(key(code))).toBeNull();
      expect(matchHostShortcut(key(code, { shiftKey: true }))).toBeNull();
    }
  });

  it('ignores AltGr (Ctrl+Alt), auto-repeat and redo', () => {
    expect(matchHostShortcut(key('KeyC', { altKey: true, ctrlKey: true }))).toBeNull();
    expect(
      matchHostShortcut(key('KeyC', { altKey: true, getModifierState: name => name === 'AltGraph' })),
    ).toBeNull();
    expect(matchHostShortcut(key('KeyC', { altKey: true, repeat: true }))).toBeNull();
    expect(matchHostShortcut(key('KeyZ', { ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(matchHostShortcut(key('KeyC', { ctrlKey: true }))).toBeNull();
  });
});
