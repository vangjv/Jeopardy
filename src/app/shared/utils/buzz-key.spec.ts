import { buildBuzzKeyMap, normalizeBuzzKey, resolveBuzzKey } from './buzz-key';

describe('buzz key resolution', () => {
  const keyMap = buildBuzzKeyMap([
    { id: 'p1', buzzerKey: 'A' },
    { id: 'p2', buzzerKey: 'SPACE' },
    { id: 'p3', buzzerKey: '' },
  ]);

  it('normalises keys to upper case and names the space bar', () => {
    expect(normalizeBuzzKey('a')).toBe('A');
    expect(normalizeBuzzKey(' ')).toBe('SPACE');
    expect(normalizeBuzzKey('ArrowUp')).toBe('ARROWUP');
  });

  it('skips players without a buzzer key when building the map', () => {
    expect(Array.from(keyMap.entries())).toEqual([
      ['A', 'p1'],
      ['SPACE', 'p2'],
    ]);
  });

  it('resolves mapped keys regardless of case', () => {
    expect(resolveBuzzKey({ key: 'a' }, keyMap)).toBe('p1');
    expect(resolveBuzzKey({ key: 'A' }, keyMap)).toBe('p1');
    expect(resolveBuzzKey({ key: ' ' }, keyMap)).toBe('p2');
  });

  it('returns null for unmapped keys', () => {
    expect(resolveBuzzKey({ key: 'z' }, keyMap)).toBeNull();
    expect(resolveBuzzKey({ key: '' }, keyMap)).toBeNull();
  });

  it('ignores auto-repeat and modifier chords', () => {
    expect(resolveBuzzKey({ key: 'a', repeat: true }, keyMap)).toBeNull();
    expect(resolveBuzzKey({ key: 'a', ctrlKey: true }, keyMap)).toBeNull();
    expect(resolveBuzzKey({ key: 'a', altKey: true }, keyMap)).toBeNull();
    expect(resolveBuzzKey({ key: 'a', metaKey: true }, keyMap)).toBeNull();
  });

  it('ignores presses inside editable controls', () => {
    for (const tag of ['input', 'textarea', 'select']) {
      const target = document.createElement(tag);
      expect(resolveBuzzKey({ key: 'a', target }, keyMap)).toBeNull();
    }
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    expect(resolveBuzzKey({ key: 'a', target: editable }, keyMap)).toBeNull();
  });

  it('accepts presses on non-editable targets', () => {
    expect(resolveBuzzKey({ key: 'a', target: document.createElement('button') }, keyMap)).toBe(
      'p1',
    );
    expect(resolveBuzzKey({ key: 'a', target: document.body }, keyMap)).toBe('p1');
    expect(resolveBuzzKey({ key: 'a', target: document }, keyMap)).toBe('p1');
  });
});
