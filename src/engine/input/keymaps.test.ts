import { describe, expect, it } from 'vitest';
import { Mod, parseChord, type HintChip, type KeyEvent, type Keymap, type MouseInputEvent } from '../contracts/index.js';
import {
  DEFAULT_KEYMAPS,
  applyRemaps,
  chipWidth,
  chordIdentity,
  compileChain,
  createKeymapSet,
  defineKeymap,
  fitHints,
  helpEntries,
  helpLegend,
  hintsForContext,
  keymapChain,
  mouseHoldActions,
  parseRemaps,
  resolveKey,
  resolveMouse,
  validateKeymap,
  validateKeymaps,
} from './keymaps.js';

const key = (k: string, over: Partial<KeyEvent> = {}): KeyEvent => ({ type: 'key', action: 'press', key: k, code: k, mods: 0, source: 'kitty', time: 0, ...over });
const mouse = (over: Partial<MouseInputEvent>): MouseInputEvent => ({ type: 'mouse', action: 'down', button: 'left', x: 0, y: 0, dx: 0, dy: 0, mods: 0, time: 0, ...over });
const fired = (chain: readonly Keymap[], ev: KeyEvent): string[] => resolveKey(compileChain(chain), ev).map((f) => f.action);

describe('DEFAULT_KEYMAPS', () => {
  it('are consistent: no conflicts, no missing parents or actions, no cycles', () => {
    expect(validateKeymaps(DEFAULT_KEYMAPS)).toEqual([]);
  });

  it('chain the picker through hub and nav to global', () => {
    expect(createKeymapSet().chain('picker').map((m) => m.context)).toEqual(['picker', 'hub', 'nav', 'global']);
  });

  it('keep text fields free of global keys, except Ctrl+C', () => {
    const chain = createKeymapSet().chain('text');
    expect(chain.map((m) => m.context)).toEqual(['text']);
    expect(fired(chain, key('?', { text: '?' }))).toEqual([]);
    expect(fired(chain, key('c', { mods: Mod.Ctrl }))).toEqual(['app.quit']);
  });

  it('bind Ctrl+C to quit everywhere', () => {
    const set = createKeymapSet();
    for (const ctx of ['global', 'nav', 'hub', 'picker', 'pause', 'text', 'game']) expect(fired(set.chain(ctx), key('c', { mods: Mod.Ctrl })), ctx).toEqual(['app.quit']);
  });

  it('play from the picker on Enter, Space or a double click', () => {
    const chain = createKeymapSet().chain('picker');
    expect(fired(chain, key('enter'))).toEqual(['picker.play']);
    expect(fired(chain, key('space'))).toEqual(['picker.play']);
    expect(resolveMouse(compileChain(chain), mouse({ action: 'click', clicks: 2 })).map((f) => f.action)).toEqual(['picker.play']);
    expect(resolveMouse(compileChain(chain), mouse({ action: 'click', clicks: 1 }))).toEqual([]);
  });

  it('go back on Esc, Backspace or a right click, and scroll lists with the wheel', () => {
    const c = compileChain(createKeymapSet().chain('nav'));
    expect(resolveKey(c, key('escape')).map((f) => f.action)).toEqual(['nav.back']);
    expect(resolveMouse(c, mouse({ action: 'click', button: 'right', clicks: 1 })).map((f) => f.action)).toEqual(['nav.back']);
    expect(resolveMouse(c, mouse({ action: 'wheel', button: 'none', wheel: 'down', notches: 3 })).map((f) => f.action)).toEqual(['nav.down']);
  });

  it('handle case: j moves down, Shift+J jumps to the urgent session', () => {
    const chain = createKeymapSet().chain('hub');
    expect(fired(chain, key('j'))).toEqual(['nav.down']);
    expect(fired(chain, key('j', { mods: Mod.Shift, text: 'J' }))).toEqual(['hub.urgent']);
    // Legacy input reports 'J' as key j + Shift too.
    expect(fired(chain, key('j', { mods: Mod.Shift, text: 'J', source: 'legacy' }))).toEqual(['hub.urgent']);
    // Caps Lock alone is not Shift.
    expect(fired(chain, key('j', { mods: Mod.CapsLock }))).toEqual(['nav.down']);
  });

  it('match punctuation by text in both kitty game mode and legacy input', () => {
    const chain = createKeymapSet().chain('hub');
    expect(fired(chain, key('/', { mods: Mod.Shift, shifted: '?' }))).toEqual(['app.help']);
    expect(fired(chain, key('?', { text: '?', source: 'legacy' }))).toEqual(['app.help']);
    expect(fired(chain, key(']', { text: ']' }))).toEqual(['hub.nextSection']);
  });

  it('let a pause menu resume on Esc instead of going back', () => {
    expect(fired(createKeymapSet().chain('pause'), key('escape'))).toEqual(['pause.resume']);
  });
});

describe('resolution rules', () => {
  const outer = defineKeymap({
    context: 'outer',
    actions: [
      { id: 'o.fire', label: 'Fire', group: 'primary', keys: ['space'] },
      { id: 'o.shared', label: 'Shared', group: 'context', keys: ['x'] },
      { id: 'o.list', label: 'List', group: 'nav', repeat: true, keys: ['down'] },
    ],
  });
  const inner = defineKeymap({
    context: 'inner',
    parent: 'outer',
    actions: [
      { id: 'i.jump', label: 'Jump', group: 'primary', keys: ['space', 'code:w'] },
      { id: 'i.thrust', label: 'Thrust', group: 'primary', keys: ['code:w'] },
      { id: 'o.shared', label: 'Shared (remapped)', group: 'context', keys: ['y'] },
    ],
  });
  const chain = [inner, outer];

  it('lets the innermost matching keymap win', () => {
    expect(fired(chain, key('space'))).toEqual(['i.jump']);
  });

  it('fires every match within that keymap, each action once', () => {
    expect(fired(chain, key('z', { code: 'w' }))).toEqual(['i.jump', 'i.thrust']);
  });

  it('lets an inner binding of an action replace outer bindings of the same id', () => {
    expect(fired(chain, key('x'))).toEqual([]);
    expect(fired(chain, key('y'))).toEqual(['o.shared']);
  });

  it('fires repeats only for actions declared with repeat: true', () => {
    expect(fired(chain, key('down', { action: 'repeat' }))).toEqual(['o.list']);
    expect(fired(chain, key('space', { action: 'repeat' }))).toEqual([]);
  });

  it('marks release-chord firings', () => {
    const map = defineKeymap({ context: 'c', actions: [{ id: 'c.charge', label: 'Charge', group: 'primary', chords: [{ kind: 'code', code: 'f', on: 'release' }] }] });
    expect(resolveKey(compileChain([map]), key('f', { action: 'release' }))).toEqual([{ action: 'c.charge', release: true }]);
  });

  it('finds the actions a mouse button holds', () => {
    const map = defineKeymap({
      context: 'm',
      actions: [
        { id: 'm.aim', label: 'Aim', group: 'primary', chords: [{ kind: 'mouse', button: 'right', action: 'down' }] },
        { id: 'm.fire', label: 'Fire', group: 'primary', chords: [{ kind: 'mouse', button: 'left', action: 'click' }] },
        { id: 'm.alt', label: 'Alt fire', group: 'primary', chords: [{ kind: 'mouse', button: 'left', action: 'click', mods: Mod.Ctrl }] },
      ],
    });
    const c = compileChain([map]);
    expect(mouseHoldActions(c, 'right', 0)).toEqual(['m.aim']);
    expect(mouseHoldActions(c, 'left', 0)).toEqual(['m.fire']);
    expect(mouseHoldActions(c, 'left', Mod.Ctrl | Mod.CapsLock)).toEqual(['m.alt']);
    expect(mouseHoldActions(c, 'middle', 0)).toEqual([]);
  });
});

describe('chains and remaps', () => {
  it('follows parents and stops at a cycle or a missing context', () => {
    const a = defineKeymap({ context: 'a', parent: 'b', actions: [] });
    const b = defineKeymap({ context: 'b', parent: 'a', actions: [] });
    const lookup = (id: string): Keymap | undefined => ({ a, b })[id];
    expect(keymapChain(lookup, 'a').map((m) => m.context)).toEqual(['a', 'b']);
    expect(keymapChain(lookup, 'nope')).toEqual([]);
    expect(validateKeymaps([a, b])).toContain('a: parent chain has a cycle');
  });

  it('applies remaps to keymaps that own the action', () => {
    const set = createKeymapSet();
    const chain = set.chain('nav', { 'nav.up': [parseChord('w')] });
    expect(fired(chain, key('w'))).toEqual(['nav.up']);
    expect(fired(chain, key('up'))).toEqual([]);
    expect(fired(chain, key('k'))).toEqual([]);
    // Untouched keymaps are returned as they are.
    const global = set.registry.get('global')!;
    expect(applyRemaps(global, { 'nav.up': [] })).toBe(global);
  });

  it('parses remaps from settings, reporting bad specs without dropping good ones', () => {
    const { remaps, errors } = parseRemaps({ 'nav.up': ['w', 'hyperdrive+x'], 'nav.down': ['s'], 'app.help': [] });
    expect(remaps).toEqual({ 'nav.up': [{ kind: 'key', key: 'w' }], 'nav.down': [{ kind: 'key', key: 's' }], 'app.help': [] });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^nav\.up: unknown modifier/);
  });

  it('lets plugins register keymaps for their own contexts', () => {
    const set = createKeymapSet();
    set.registry.register(defineKeymap({ context: 'game:cloud-hopper', parent: 'game', actions: [{ id: 'cloud-hopper.flap', label: 'Flap', group: 'primary', keys: ['space', 'code:w'] }] }));
    const chain = set.chain('game:cloud-hopper');
    expect(chain.map((m) => m.context)).toEqual(['game:cloud-hopper', 'game', 'global']);
    expect(fired(chain, key('escape'))).toEqual(['game.pause']);
    expect(fired(chain, key('space'))).toEqual(['cloud-hopper.flap']);
  });
});

describe('validation', () => {
  it('reports duplicate actions, empty bindings and chord conflicts', () => {
    const bad: Keymap = {
      context: 'bad',
      actions: [
        { id: 'a', label: 'A', group: 'primary' },
        { id: 'a', label: 'A again', group: 'primary' },
        { id: 'b', label: 'B', group: 'primary' },
      ],
      bindings: [
        { action: 'a', chords: [parseChord('enter')] },
        { action: 'b', chords: [parseChord('enter')] },
        { action: 'b', chords: [] },
      ],
    };
    expect(validateKeymap(bad)).toEqual(['bad: action "a" is declared twice', 'bad: Enter is bound to both "a" and "b"', 'bad: "b" has a binding with no chords']);
  });

  it('reports missing parents and undeclared actions', () => {
    const map: Keymap = { context: 'x', parent: 'ghost', actions: [], bindings: [{ action: 'x.nope', chords: [parseChord('q')] }] };
    expect(validateKeymaps([map])).toEqual(['x: parent "ghost" does not exist', 'x: "x.nope" is bound but declared nowhere in its chain']);
  });

  it('does not treat a press chord and a release chord on one key as a conflict', () => {
    const map = defineKeymap({
      context: 'c',
      actions: [
        { id: 'c.down', label: 'Down', group: 'primary', chords: [{ kind: 'code', code: 'f' }] },
        { id: 'c.up', label: 'Up', group: 'primary', chords: [{ kind: 'code', code: 'f', on: 'release' }] },
      ],
    });
    expect(validateKeymap(map)).toEqual([]);
  });

  it('gives equal chords equal identities', () => {
    expect(chordIdentity(parseChord('ctrl+k'))).toBe(chordIdentity({ kind: 'key', key: 'k', mods: Mod.Ctrl }));
    expect(chordIdentity(parseChord('k'))).not.toBe(chordIdentity(parseChord('K')));
    expect(chordIdentity({ kind: 'mouse', button: 'left', action: 'click' })).not.toBe(chordIdentity({ kind: 'mouse', button: 'left', action: 'click', clicks: 2 }));
  });

  it('rejects bad chord specs in defineKeymap at load time', () => {
    expect(() => defineKeymap({ context: 'c', actions: [{ id: 'c.x', label: 'X', group: 'primary', keys: ['ctrl+enterr'] }] })).toThrow(SyntaxError);
  });
});

describe('hints and help', () => {
  it('generates the picker hint bar: primary, back, context, help', () => {
    const chips = hintsForContext(createKeymapSet(), 'picker', { tier: 1 });
    expect(chips.map((c) => `${c.chip} ${c.label}`)).toEqual(['Enter Play', 'Esc Back', 'Q Quit hub', 'Shift+J Urgent session', 'Shift+G Resume game', 'F Favorite', 'O Options', 'R Random', '/ Search', '? Help']);
  });

  it('leaves out actions whose keys an inner context took over', () => {
    const set = createKeymapSet();
    expect(hintsForContext(set, 'nav', { tier: 1 }).map((c) => c.action)).toContain('nav.confirm');
    expect(hintsForContext(set, 'picker', { tier: 1 }).map((c) => c.action)).not.toContain('nav.confirm');
    expect(helpEntries(set.chain('picker')).map((e) => e.action)).not.toContain('nav.confirm');
    // Esc in the pause menu resumes; Backspace still goes back.
    expect(helpEntries(set.chain('pause')).find((e) => e.action === 'nav.back')!.keys).toEqual(['Bksp', 'Right-Click']);
  });

  it('hides actions that are unavailable right now', () => {
    const chips = hintsForContext(createKeymapSet(), 'picker', { tier: 1, available: (a) => a !== 'hub.resume' });
    expect(chips.map((c) => c.action)).not.toContain('hub.resume');
  });

  it('follows remaps in chip legends', () => {
    const chips = hintsForContext(createKeymapSet(), 'picker', { tier: 1 }, { 'picker.favourite': [parseChord('ctrl+f')] });
    expect(chips.find((c) => c.action === 'picker.favourite')!.chip).toBe('Ctrl+F');
  });

  it('fits chips to a width, dropping the least important first and keeping order', () => {
    const chips: HintChip[] = [
      { action: 'a', chip: 'Enter', label: 'Play', group: 'primary', priority: 1 },
      { action: 'b', chip: 'Esc', label: 'Back', group: 'back', priority: 10 },
      { action: 'c', chip: 'F', label: 'Favorite', group: 'context', priority: 30 },
      { action: 'd', chip: '?', label: 'Help', group: 'help', priority: 900 },
    ];
    expect(chipWidth(chips[0]!)).toBe('[Enter] Play'.length);
    const all = chips.reduce((s, c) => s + chipWidth(c), 0) + 2 * 3;
    expect(fitHints(chips, all)).toEqual(chips);
    expect(fitHints(chips, all - 1).map((c) => c.action)).toEqual(['a', 'b', 'c']);
    expect(fitHints(chips, chipWidth(chips[0]!)).map((c) => c.action)).toEqual(['a']);
    expect(fitHints(chips, 3)).toEqual([]);
  });

  it('lists every action and every legend in help, hidden hints included', () => {
    const entries = helpEntries(createKeymapSet().chain('nav'));
    const up = entries.find((e) => e.action === 'nav.up')!;
    expect(up.keys).toEqual(['↑', 'k', 'Wheel up']);
    expect(entries.find((e) => e.action === 'nav.back')!.keys).toEqual(['Esc', 'Bksp', 'Right-Click']);
    expect(entries.find((e) => e.action === 'app.quit')).toMatchObject({ keys: ['Ctrl+C'], description: 'Quit (asks first while a game is running)' });
    expect(entries[0]!.group).toBe('primary');
    expect(entries[entries.length - 1]!.group).toBe('help');
  });

  it('uses ASCII legends at glyph tier 0', () => {
    expect(helpEntries(createKeymapSet().chain('nav'), 0).find((e) => e.action === 'nav.up')!.keys[0]).toBe('Up');
  });

  // SH-13: '↓ J Move' read like 'J Jump' beside it; letters show in the case they are typed.
  it('shows letters in help in the case they are typed (Shift+J as J), other chords as chips do', () => {
    const entries = helpEntries(createKeymapSet().chain('picker'));
    expect(entries.find((e) => e.action === 'nav.down')!.keys).toContain('j');
    expect(entries.find((e) => e.action === 'picker.favourite')!.keys).toEqual(['f']);
    expect(entries.find((e) => e.action === 'hub.quit')!.keys).toEqual(['q']);
    expect(entries.find((e) => e.action === 'hub.urgent')!.keys).toEqual(['J']);
    expect(helpLegend(parseChord('ctrl+k'))).toBe('Ctrl+K');
    expect(helpLegend(parseChord('ctrl+shift+j'))).toBe('Ctrl+Shift+J');
    expect(helpLegend(parseChord('enter'))).toBe('Enter');
  });

  // SH-01 / DEC-3: no sound key until Phase 2's audio engine exists.
  it('binds nothing to m in the hub', () => {
    const entries = helpEntries(createKeymapSet().chain('hub'));
    expect(entries.some((e) => e.action === 'hub.mute' || e.keys.includes('m') || e.keys.includes('M'))).toBe(false);
  });
});
