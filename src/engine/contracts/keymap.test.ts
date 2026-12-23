import { describe, expect, it } from 'vitest';
import { Mod, type KeyEvent, type MouseInputEvent } from './input.js';
import { chordMatchesKey, chordMatchesMouse, formatChord, hintsFor, parseChord, type Keymap } from './keymap.js';

const key = (k: string, over: Partial<KeyEvent> = {}): KeyEvent => ({
  type: 'key',
  action: 'press',
  key: k,
  code: k,
  mods: 0,
  source: 'kitty',
  time: 0,
  ...over,
});

describe('parseChord()', () => {
  it('parses named keys, letters and modifiers', () => {
    expect(parseChord('enter')).toEqual({ kind: 'key', key: 'enter' });
    expect(parseChord('Esc')).toEqual({ kind: 'key', key: 'escape' });
    expect(parseChord('ctrl+k')).toEqual({ kind: 'key', key: 'k', mods: Mod.Ctrl });
    expect(parseChord('shift+tab')).toEqual({ kind: 'key', key: 'tab', mods: Mod.Shift });
    expect(parseChord('ctrl+shift+p')).toEqual({ kind: 'key', key: 'p', mods: Mod.Ctrl | Mod.Shift });
    expect(parseChord('F5')).toEqual({ kind: 'key', key: 'f5' });
    expect(parseChord('pgdn')).toEqual({ kind: 'key', key: 'pagedown' });
    expect(parseChord('space')).toEqual({ kind: 'key', key: 'space' });
  });

  it('reads an upper-case letter as Shift + letter', () => {
    expect(parseChord('J')).toEqual({ kind: 'key', key: 'j', mods: Mod.Shift });
  });

  it('reads lone punctuation as a text chord', () => {
    expect(parseChord('?')).toEqual({ kind: 'text', text: '?' });
    expect(parseChord('+')).toEqual({ kind: 'text', text: '+' });
    expect(parseChord('ctrl++')).toEqual({ kind: 'key', key: '+', mods: Mod.Ctrl });
  });

  it('parses base-layout code chords', () => {
    expect(parseChord('code:w')).toEqual({ kind: 'code', code: 'w' });
    expect(parseChord('shift+code:a')).toEqual({ kind: 'code', code: 'a', mods: Mod.Shift });
  });

  it('rejects unknown names and ambiguous specs at load time', () => {
    expect(() => parseChord('')).toThrow(SyntaxError);
    expect(() => parseChord('hyperdrive+x')).toThrow(SyntaxError);
    expect(() => parseChord('ctrl+enterr')).toThrow(SyntaxError);
    expect(() => parseChord('shift+/')).toThrow(SyntaxError);
  });
});

describe('formatChord()', () => {
  it('writes chip legends', () => {
    expect(formatChord(parseChord('ctrl+k'))).toBe('Ctrl+K');
    expect(formatChord(parseChord('J'))).toBe('Shift+J');
    expect(formatChord(parseChord('esc'))).toBe('Esc');
    expect(formatChord(parseChord('?'))).toBe('?');
    expect(formatChord(parseChord('kp5'))).toBe('Num 5');
    expect(formatChord(parseChord('kpenter'))).toBe('Num Enter');
    expect(formatChord(parseChord('kpleft'))).toBe('Num ←');
    expect(formatChord(parseChord('f13'))).toBe('F13');
    expect(formatChord(parseChord('f1'))).toBe('F1');
    expect(formatChord(parseChord('pgup'))).toBe('PgUp');
  });

  it('uses arrow glyphs from G1 and words at G0', () => {
    expect(formatChord(parseChord('up'), 1)).toBe('↑');
    expect(formatChord(parseChord('up'), 0)).toBe('Up');
  });

  it('formats mouse chords', () => {
    expect(formatChord({ kind: 'mouse', button: 'right', action: 'click' })).toBe('Right-Click');
    expect(formatChord({ kind: 'wheel', direction: 'down' })).toBe('Wheel down');
  });
});

describe('chordMatchesKey()', () => {
  it('matches key chords with exact modifiers, ignoring lock keys', () => {
    const chord = parseChord('ctrl+k');
    expect(chordMatchesKey(chord, key('k', { mods: Mod.Ctrl }))).toBe(true);
    expect(chordMatchesKey(chord, key('k', { mods: Mod.Ctrl | Mod.CapsLock | Mod.NumLock }))).toBe(true);
    expect(chordMatchesKey(chord, key('k', { mods: Mod.Ctrl | Mod.Shift }))).toBe(false);
    expect(chordMatchesKey(chord, key('k'))).toBe(false);
  });

  it('fires on press; repeats only when allowed; never on release by default', () => {
    const chord = parseChord('down');
    expect(chordMatchesKey(chord, key('down', { action: 'repeat' }))).toBe(false);
    expect(chordMatchesKey(chord, key('down', { action: 'repeat' }), true)).toBe(true);
    expect(chordMatchesKey(chord, key('down', { action: 'release' }), true)).toBe(false);
    expect(chordMatchesKey({ ...chord, on: 'release' }, key('down', { action: 'release' }))).toBe(true);
  });

  it('matches code chords on the base-layout key whatever the modifiers', () => {
    const chord = parseChord('code:w');
    // AZERTY: the physical W position types 'z'.
    expect(chordMatchesKey(chord, key('z', { code: 'w' }))).toBe(true);
    expect(chordMatchesKey(chord, key('z', { code: 'w', mods: Mod.Shift }))).toBe(true);
    expect(chordMatchesKey(chord, key('w', { code: 'z' }))).toBe(false);
  });

  it('matches text chords whatever key produced them, but not with command modifiers', () => {
    const chord = parseChord('?');
    expect(chordMatchesKey(chord, key('/', { text: '?', mods: Mod.Shift }))).toBe(true);
    expect(chordMatchesKey(chord, key('?', { text: '?', source: 'legacy' }))).toBe(true);
    expect(chordMatchesKey(chord, key('/', { text: '?', mods: Mod.Shift | Mod.Ctrl }))).toBe(false);
    expect(chordMatchesKey(chord, key('/', { text: '/' }))).toBe(false);
  });

  it('matches text chords in kitty game mode, where presses carry no text', () => {
    const chord = parseChord('?');
    expect(chordMatchesKey(chord, key('/', { shifted: '?', mods: Mod.Shift }))).toBe(true);
    expect(chordMatchesKey(chord, key('/', { mods: Mod.Shift }))).toBe(false);
    expect(chordMatchesKey(parseChord('+'), key('kpadd'))).toBe(false);
  });

  it('never matches mouse chords', () => {
    expect(chordMatchesKey({ kind: 'mouse', button: 'left', action: 'down' }, key('enter'))).toBe(false);
  });
});

describe('chordMatchesMouse()', () => {
  const mouse = (over: Partial<MouseInputEvent>): MouseInputEvent => ({ type: 'mouse', action: 'down', button: 'left', x: 0, y: 0, dx: 0, dy: 0, mods: 0, time: 0, ...over });

  it('matches wheel notches by direction', () => {
    expect(chordMatchesMouse({ kind: 'wheel', direction: 'up' }, mouse({ action: 'wheel', button: 'none', wheel: 'up' }))).toBe(true);
    expect(chordMatchesMouse({ kind: 'wheel', direction: 'up' }, mouse({ action: 'wheel', button: 'none', wheel: 'down' }))).toBe(false);
  });

  it('matches button phases, and click chords only on synthesized clicks', () => {
    expect(chordMatchesMouse({ kind: 'mouse', button: 'right', action: 'down' }, mouse({ button: 'right' }))).toBe(true);
    expect(chordMatchesMouse({ kind: 'mouse', button: 'right', action: 'click' }, mouse({ button: 'right' }))).toBe(false);
    expect(chordMatchesMouse({ kind: 'mouse', button: 'right', action: 'click' }, mouse({ button: 'right', action: 'up' }))).toBe(false);
    expect(chordMatchesMouse({ kind: 'mouse', button: 'right', action: 'click' }, mouse({ button: 'right', action: 'click', clicks: 1 }))).toBe(true);
  });

  it('matches double-click chords only on the second click', () => {
    const double = { kind: 'mouse', button: 'left', action: 'click', clicks: 2 } as const;
    expect(chordMatchesMouse(double, mouse({ action: 'click', clicks: 1 }))).toBe(false);
    expect(chordMatchesMouse(double, mouse({ action: 'click', clicks: 2 }))).toBe(true);
    // A chord without `clicks` fires on every click of a run.
    expect(chordMatchesMouse({ kind: 'mouse', button: 'left', action: 'click' }, mouse({ action: 'click', clicks: 2 }))).toBe(true);
    expect(formatChord(double)).toBe('Double-Click');
  });
});

describe('hintsFor()', () => {
  const picker: Keymap = {
    context: 'picker',
    parent: 'global',
    actions: [
      { id: 'nav.down', label: 'Move', group: 'nav', chip: '↑↓' },
      { id: 'hub.play', label: 'Play', group: 'primary' },
      { id: 'hub.favorite', label: 'Favorite', group: 'context', priority: 10 },
      { id: 'hub.random', label: 'Random', group: 'context', priority: 20 },
      { id: 'hub.secret', label: 'Secret', group: 'context', hint: false },
    ],
    bindings: [
      { action: 'hub.play', chords: [parseChord('enter'), { kind: 'mouse', button: 'left', action: 'click' }] },
      { action: 'hub.favorite', chords: [parseChord('f')] },
      { action: 'hub.random', chords: [parseChord('r')] },
      { action: 'hub.secret', chords: [parseChord('x')] },
    ],
  };
  const global: Keymap = {
    context: 'global',
    actions: [
      { id: 'hub.play', label: 'Shadowed', group: 'primary' },
      { id: 'ui.back', label: 'Back', group: 'back' },
      { id: 'ui.help', label: 'Help', group: 'help' },
    ],
    bindings: [
      { action: 'ui.back', chords: [{ kind: 'mouse', button: 'right', action: 'click' }, parseChord('esc')] },
      { action: 'ui.help', chords: [parseChord('?')] },
    ],
  };

  it('orders chips by group then priority, inner contexts shadowing outer ones', () => {
    const chips = hintsFor([picker, global], { tier: 1 });
    expect(chips.map((c) => `${c.chip} ${c.label}`)).toEqual(['Enter Play', 'Esc Back', '↑↓ Move', 'F Favorite', 'R Random', '? Help']);
  });

  it('hides unavailable and hint-less actions instead of greying them out', () => {
    const chips = hintsFor([picker, global], { tier: 1, available: (a) => a !== 'hub.random' });
    expect(chips.map((c) => c.action)).not.toContain('hub.random');
    expect(chips.map((c) => c.action)).not.toContain('hub.secret');
  });
});
