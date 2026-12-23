import { describe, expect, it } from 'vitest';
import { parseChord, type ControlsSpec, type Keymap } from '../../contracts/index.js';
import { chooseScheme, defaultScheme, schemeHelp, sharedKeyboard, validateControls } from './choose.js';

const ALL: ControlsSpec = { schemes: ['hold', 'latch', 'cruise', 'turn'], actions: { up: 'g.up', down: 'g.down', left: 'g.left', right: 'g.right', stop: 'g.stop', cycle: 'g.cycle' } };
const A = { releaseEvents: true };
const B = { releaseEvents: false };

const KEYMAP: Keymap = {
  context: 'game:g',
  actions: [
    { id: 'g.up', label: 'Up', group: 'nav', repeat: true },
    { id: 'g.down', label: 'Down', group: 'nav', repeat: true },
    { id: 'g.left', label: 'Left', group: 'nav', repeat: true },
    { id: 'g.right', label: 'Right', group: 'nav', repeat: true },
    { id: 'g.stop', label: 'Stop', group: 'primary' },
    { id: 'g.cycle', label: 'Controls', group: 'context' },
  ],
  bindings: [
    { action: 'g.up', chords: [parseChord('code:w'), parseChord('up')] },
    { action: 'g.down', chords: [parseChord('code:s'), parseChord('down')] },
    { action: 'g.left', chords: [parseChord('code:a'), parseChord('left')] },
    { action: 'g.right', chords: [parseChord('code:d'), parseChord('right')] },
    { action: 'g.stop', chords: [parseChord('space')] },
    { action: 'g.cycle', chords: [parseChord('c')] },
  ],
};

describe('scheme choice', () => {
  it('follows the terminal by default', () => {
    expect(defaultScheme(ALL, A)).toBe('hold');
    expect(defaultScheme(ALL, B)).toBe('latch');
    expect(defaultScheme({ schemes: ['hold', 'cruise'] }, B)).toBe('cruise');
    expect(defaultScheme({ schemes: ['hold', 'turn', 'cruise'] }, B)).toBe('turn');
    expect(defaultScheme({ schemes: ['hold'] }, B)).toBe('hold');
    expect(defaultScheme({ schemes: ['latch', 'cruise'] }, A)).toBe('latch');
    expect(defaultScheme({ schemes: ['hold', 'latch', 'cruise'], tierB: 'cruise' }, B)).toBe('cruise');
    // A tierB the game does not offer is ignored.
    expect(defaultScheme({ schemes: ['hold', 'latch'], tierB: 'turn' }, B)).toBe('latch');
  });

  it('an override wins when offered, and is ignored when not', () => {
    expect(chooseScheme(ALL, A, 'latch')).toBe('latch');
    expect(chooseScheme(ALL, B, 'hold')).toBe('hold');
    expect(chooseScheme({ schemes: ['hold', 'latch'] }, B, 'cruise')).toBe('latch');
    expect(chooseScheme(ALL, B, 'auto')).toBe('latch');
  });
});

describe('help text', () => {
  it('is one line that says what the first key of each control does', () => {
    expect(schemeHelp('latch', ALL, B, { keymap: KEYMAP })).toEqual(['Tap W A S D to start moving that way; tap it again or Space to stop. C changes the controls.']);
    expect(schemeHelp('hold', ALL, A, { keymap: KEYMAP })).toEqual(['Hold W A S D to move. C changes the controls.']);
    expect(schemeHelp('cruise', ALL, A, { keymap: KEYMAP })).toEqual(['W and S change speed, A and D steer. Space stops. C changes the controls.']);
    expect(schemeHelp('turn', ALL, A, { keymap: KEYMAP })).toEqual(['Tap W A S D to face that way, tap again to step, hold to walk. C changes the controls.']);
    // Arrow keys have words where the terminal has no arrows.
    const arrows: Keymap = { ...KEYMAP, bindings: KEYMAP.bindings.map((b) => ({ ...b, chords: [...b.chords].reverse() })) };
    expect(schemeHelp('hold', ALL, A, { keymap: arrows })[0]).toContain('Hold ↑ ← ↓ → to move.');
    expect(schemeHelp('hold', ALL, A, { keymap: arrows, tier: 0 })[0]).toContain('Hold Up Left Down Right to move.');
  });

  it('never names a scheme or explains the terminal, but says how a guessed hold feels', () => {
    for (const scheme of ALL.schemes) for (const caps of [A, B]) expect(schemeHelp(scheme, ALL, caps, { keymap: KEYMAP }).join(' ')).not.toMatch(/Controls:|Latch|Cruise|key releases/);
    expect(schemeHelp('hold', ALL, B, { keymap: KEYMAP })[0]).toContain('a held key takes a moment to start');
    expect(schemeHelp('hold', ALL, A, { keymap: KEYMAP })[0]).not.toContain('takes a moment');
  });

  it('says nothing of changing the controls when there is only one way', () => {
    expect(schemeHelp('hold', { ...ALL, schemes: ['hold'] }, A, { keymap: KEYMAP })).toEqual(['Hold W A S D to move.']);
  });
});

describe('two players on one keyboard', () => {
  it('is offered only with key releases, and says so either way', () => {
    expect(sharedKeyboard(A)).toEqual({ available: true, text: expect.stringContaining('reports key releases') });
    const no = sharedKeyboard(B);
    expect(no.available).toBe(false);
    expect(no.text).toContain('needs a terminal that reports key releases');
    expect(no.text).toContain('repeats only the last key pressed');
  });
});

describe('validateControls', () => {
  it('accepts a good declaration', () => {
    expect(validateControls(ALL, KEYMAP)).toEqual([]);
  });

  it('names every problem', () => {
    const bad: ControlsSpec = {
      schemes: ['hold', 'hold', 'warp' as never],
      tierB: 'turn',
      actions: { up: 'g.up', down: 'g.nope', left: 'g.left', right: 'g.stop' },
      cruise: { min: 1, max: 0 },
    };
    expect(validateControls(bad, KEYMAP)).toEqual([
      'unknown control scheme "warp"',
      'controls.schemes lists a scheme twice',
      'controls.tierB "turn" is not offered',
      'controls.cruise needs integers with min ≤ 0 < max',
      'controls.actions.down "g.nope" is not an action of the game\'s keymap',
      'direction action "g.stop" needs repeat: true, so key repeat reaches hold inference on Tier B',
    ]);
    expect(validateControls({ ...ALL, schemes: [] }, KEYMAP)).toContain('controls.schemes is empty');
  });
});
