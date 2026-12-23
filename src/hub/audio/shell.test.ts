// Sound in the hub shell, against a fake audio port: the cue of each thing the player does, the
// alert of each toast, the header chip (true to what plays), the `m` key, Settings › Sound and the
// pause menu's M. The shell is rendered offscreen with fake services (render-shell.ts).

import { afterEach, describe, expect, it } from 'vitest';

import { Mod, type AudioStatus, type GameMeta, type KeyEvent } from '../../engine/contracts/index.js';
import { createGlyphMeasure, createSurface } from '../../engine/render/index.js';
import { findHubGame } from '../../games/catalog.js';
import { DUCK } from '../../tui/index.js';
import { soundChip } from '../app/sound.js';
import { chainFor, PICKER_KEYMAP, SHELL_KEYMAP, SHELL_KEYMAP_PAUSED, SHELL_KEYMAP_PAUSED_SOUND, SHELL_KEYMAP_SOUND, shellKeymap } from '../app/keymaps.js';
import { createHubPauseOverlay, type PauseMenuStatus } from '../app/pause-menu.js';
import { soundStatusText } from '../app/screens/settings.js';
import { initialShellState, shellCues, shellReducer, type ShellState } from '../app/state.js';
import { renderShell, type RenderedShell } from '../app/testing/render-shell.js';
import type { HubCommand, ShellAudio, Toast } from '../contracts/index.js';

let open: RenderedShell[] = [];
afterEach(() => {
  for (const s of open) s.done();
  open = [];
});

/** A fake of the hub's sound: records what the shell asks for. */
function fakeAudio(initial: Partial<AudioStatus & { starting: boolean; pack: boolean }> = {}) {
  let status: AudioStatus & { starting?: boolean; pack?: boolean } = { available: true, backend: 'fake', mode: 'full', ...initial };
  const heard: string[] = [];
  const listeners = new Set<() => void>();
  const audio: ShellAudio = {
    cue: (id) => void heard.push(id),
    alert: (kind) => void heard.push(`alert:${kind}`),
    status: () => status,
    onStatus: (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
  return {
    audio,
    heard,
    listeners,
    set(next: Partial<AudioStatus & { starting: boolean; pack: boolean }>) {
      status = { ...status, ...next };
      for (const l of [...listeners]) l();
    },
  };
}

function shell(story: string, size: { width: number; height: number }, sound = fakeAudio(), extra: Parameters<typeof renderShell>[1] = {}) {
  const s = renderShell(story, { ...size, ...extra, props: { ...extra.props, audio: sound.audio } });
  open.push(s);
  s.text();
  sound.heard.length = 0;
  /** What was heard since the last call (after React has run its effects). */
  const heard = (): string[] => {
    s.text();
    return sound.heard.splice(0);
  };
  return { s, sound, heard };
}

const toast = (id: string, level: Toast['level'], sessionKey?: string): Toast => ({ id, level, text: id, createdAt: 0, ttlMs: 4000, ...(sessionKey !== undefined ? { sessionKey } : {}) });

describe('the cue of a state change (shellCues)', () => {
  const base = initialShellState({ section: 'games', sidebar: 'panel', slot: { status: 'idle' } });
  const after = (state: ShellState, ...actions: Parameters<typeof shellReducer>[1][]): ShellState => actions.reduce(shellReducer, state);

  it('is one sound for where the player went', () => {
    expect(shellCues(base, base)).toEqual([]);
    // From tab to tab, Home's too, is a switch; a page inside one is a step in and a step back.
    const sessions = after(base, { type: 'section', section: 'sessions' });
    expect(shellCues(base, sessions)).toEqual(['nav.section']);
    expect(shellCues(sessions, after(sessions, { type: 'section', section: 'settings' }))).toEqual(['nav.section']);
    expect(shellCues(sessions, after(sessions, { type: 'back' }))).toEqual(['nav.section']);
    const shelf = after(base, { type: 'go', route: { section: 'games', path: ['shelf', 'arcade'] } });
    const game = after(shelf, { type: 'go', route: { section: 'games', path: ['game', 'snake'] } });
    expect(shellCues(base, shelf)).toEqual(['ui.confirm']);
    expect(shellCues(shelf, game)).toEqual(['ui.confirm']);
    expect(shellCues(game, after(game, { type: 'back' }))).toEqual(['ui.back']);
    const help = after(game, { type: 'open', overlay: { kind: 'help' } });
    expect(shellCues(game, help)).toEqual(['nav.page']);
    expect(shellCues(help, after(help, { type: 'close' }))).toEqual(['ui.back']);
    // Focus, a jump in flight, the sidebar: no sound of their own here (the bus has the jump's and the sidebar's).
    expect(shellCues(base, after(base, { type: 'focus', focused: false }))).toEqual([]);
    expect(shellCues(base, after(base, { type: 'jump-start', key: 'k' }))).toEqual([]);
  });

  it('leaving a game that stays paused is a step back; a game coming on screen has its own launch cue', () => {
    const slot = { status: 'running', gameId: 'snake', runtime: 'engine', startedAt: 0, viewport: { x: 0, y: 0, width: 80, height: 24 } } as const;
    const playing = after(base, { type: 'slot', slot });
    expect(playing.view).toBe('play');
    expect(shellCues(base, playing)).toEqual([]);
    expect(shellCues(playing, after(playing, { type: 'section', section: 'sessions' }))).toEqual(['ui.back']);
    // The game ended: the hub is back, with no "back" sound over the game's own ending.
    expect(shellCues(playing, after(playing, { type: 'slot', slot: { status: 'idle' } }))).toEqual([]);
  });

  it('is one sound for the toasts that came up: the most important', () => {
    const one = (t: Toast): string[] => shellCues(base, after(base, { type: 'toast', toast: t }));
    expect(one(toast('a', 'needs-you', 'k1'))).toEqual(['alert.attention']);
    expect(one(toast('a', 'error', 'k1'))).toEqual(['alert.error']);
    expect(one(toast('a', 'success', 'k1'))).toEqual(['alert.done']);
    expect(one(toast('unavailable:x', 'warning'))).toEqual(['ui.error']);
    expect(one(toast('jump:k', 'error'))).toEqual(['ui.error']);
    expect(one(toast('jump:k', 'info'))).toEqual(['alert.toast']);
    // A game's result has its own sound (the game's ending, the jingle).
    expect(one(toast('result:snake', 'success'))).toEqual([]);
    const many = after(base, { type: 'toast', toast: toast('a', 'success', 'k1') }, { type: 'toast', toast: toast('b', 'needs-you', 'k2') }, { type: 'toast', toast: toast('c', 'info') });
    expect(shellCues(base, many)).toEqual(['alert.attention']);
    // A toast that leaves, or one that is already there, is silent.
    expect(shellCues(many, after(many, { type: 'dismiss', id: 'a' }))).toEqual([]);
    expect(shellCues(many, after(many, { type: 'toast', toast: toast('b', 'needs-you', 'k2') }))).toEqual([]);
  });

  it('is silent while the hub closes', () => {
    expect(shellCues(base, after(base, { type: 'section', section: 'sessions' }, { type: 'closing', reason: 'quit' }))).toEqual([]);
  });
});

describe('cues while using the hub', () => {
  it('turning the deck, moving through lists and buttons, and every step in and out is heard', async () => {
    const { s, heard } = shell('games', { width: 120, height: 36 });
    const press = async (key: string): Promise<string[]> => {
      s.ui.key(key);
      await Promise.resolve();
      return heard();
    };
    expect(await press('right')).toEqual(['nav.category']);
    expect(await press('left')).toEqual(['nav.category']);
    // Up to the tabs, one further and back there, and down into the deck.
    expect(await press('up')).toEqual(['nav.move']);
    expect(await press('right')).toEqual(['nav.section']);
    expect(await press('left')).toEqual(['nav.section']);
    expect(await press('down')).toEqual(['nav.move']);
    expect(await press('right')).toEqual(['nav.category']);
    // Into a section, down its list, into a game, down its buttons, and all the way back.
    expect(await press('enter')).toEqual(['ui.confirm']);
    expect(await press('down')).toEqual(['nav.move']);
    expect(await press('enter')).toEqual(['ui.confirm']);
    expect(await press('down')).toEqual(['nav.move']);
    expect(await press('esc')).toEqual(['ui.back']);
    expect(await press('esc')).toEqual(['ui.back']);
    expect(await press('?')).toEqual(['nav.page']);
    expect(await press('esc')).toEqual(['ui.back']);
  });

  it('a key that moves nothing is silent', async () => {
    const { s, heard } = shell('games', { width: 120, height: 36 });
    s.ui.key('7');
    s.ui.key('up');
    await Promise.resolve();
    heard();
    // On the tabs there is nothing further up.
    s.ui.key('up');
    s.ui.key('z');
    await Promise.resolve();
    expect(heard()).toEqual([]);
  });

  it('a session that needs you sounds its alert when its toast shows; a second look does not repeat it', () => {
    const { s, heard } = shell('games', { width: 120, height: 36 });
    s.services.registry.setState('claude-s-infra', 'working');
    heard();
    s.services.registry.setState('claude-s-infra', 'needs-input');
    expect(heard()).toEqual(['alert:attention']);
    s.ui.key('right');
    expect(heard()).toEqual(['nav.category']);
  });

  it('a plain toast pops, an error thuds', () => {
    const { s, heard } = shell('games', { width: 120, height: 36 });
    s.services.bus.notify({ type: 'toast', toast: toast('t1', 'info') });
    expect(heard()).toEqual(['alert.toast']);
    s.services.bus.notify({ type: 'toast', toast: toast('t2', 'error') });
    expect(heard()).toEqual(['ui.error']);
  });

  it('nothing is asked of a hub without sound', () => {
    const s = renderShell('games', { width: 120, height: 36 });
    open.push(s);
    s.ui.key('down');
    s.ui.key('2');
    s.ui.key('m');
    expect(s.text()).not.toContain('muted');
    expect(s.sent('settings.update')).toEqual([]);
  });
});

describe('muting', () => {
  it('says what plays (pure)', () => {
    const on: AudioStatus = { available: true, backend: 'pw-cat', mode: 'full' };
    expect(soundChip(on, { muted: false, master: 0.8 })).toEqual({ text: '80%', on: true, key: true });
    expect(soundChip(on, { muted: false, master: 0.333 })).toMatchObject({ text: '33%' });
    expect(soundChip({ ...on, mode: 'sfx' }, { muted: false, master: 1 })).toMatchObject({ text: '100%', on: true });
    expect(soundChip(on, { muted: true, master: 0.8 })).toEqual({ text: 'muted', on: false, key: true });
    expect(soundChip({ available: false, backend: 'bell', mode: 'bell' }, { muted: false, master: 0.8 })).toEqual({ text: 'bell only', on: false, key: false });
    expect(soundChip({ available: false, backend: 'none', mode: 'off' }, { muted: false, master: 0.8 })).toEqual({ text: 'off', on: false, key: false });
    expect(soundChip({ available: false, backend: 'none', mode: 'bell', starting: true }, { muted: false, master: 0.8 })).toEqual({ text: '…', on: false, key: false });
    // Muted is the user's doing and says so, whatever the player is.
    expect(soundChip({ available: false, backend: 'none', mode: 'off', starting: true }, { muted: true, master: 0.8 }).text).toBe('muted');
  });

  it('the bar says so only while the sound is off for now; m or a click on it brings it back', () => {
    for (const [width, height] of [[120, 40], [160, 48], [200, 60]] as const)
      for (const story of ['games', 'paused-hub']) {
        const { s, heard } = shell(story, { width, height });
        const quiet = s.lines()[0]!;
        expect(quiet).not.toMatch(/muted|%|♪/);
        s.ui.key('m');
        expect(s.sent('settings.update')).toEqual([{ type: 'settings.update', patch: { audio: { muted: true } } }]);
        expect(s.lines()[0], `${width}`).toMatch(/[ ▀▄]muted *$/);
        const at = s.find('muted')!;
        s.ui.click(at.x + 2, at.y);
        expect(s.services.settings.get().audio.muted).toBe(false);
        expect(s.lines()[0]).toBe(quiet);
        // No navigation cue for it: the word is the feedback.
        expect(heard()).toEqual([]);
        s.done();
      }
  });

  // CR-11: the palette offered 'Mute sound' in a window without any (a toggle that changes nothing heard).
  it('the search offers Mute only where there is something to mute', () => {
    const sound = fakeAudio({ available: false, mode: 'off', backend: 'none' });
    const { s } = shell('games', { width: 120, height: 36 }, sound);
    const offered = (): boolean => {
      s.ui.key('ctrl+k');
      expect(s.overlayOpen).toBe(true);
      s.ui.type('mute');
      const there = /Mute sound|Unmute sound/.test(s.text());
      s.ui.key('escape');
      return there;
    };
    expect(offered()).toBe(false);
    sound.set({ available: false, mode: 'bell', backend: 'bell' });
    expect(offered()).toBe(false);
    // A player again: the command is back.
    sound.set({ available: true, mode: 'full', backend: 'jxa' });
    expect(offered()).toBe(true);
  });

  it('m works over a paused game too, and is in the help sheet only when there is sound', () => {
    const { s } = shell('paused-hub', { width: 120, height: 36 });
    s.ui.key('m');
    expect(s.services.settings.get().audio.muted).toBe(true);
    s.ui.key('?');
    expect(s.text()).toMatch(/m\s+Sound on or off/);
    const silent = renderShell('games', { width: 120, height: 36 });
    open.push(silent);
    silent.ui.key('?');
    expect(silent.text()).not.toMatch(/Sound on or off/);
  });

  it('m typed into the search field is a letter, not a mute', () => {
    const { s } = shell('games', { width: 120, height: 36 });
    s.ui.key('/');
    s.ui.type('m');
    expect(s.services.settings.get().audio.muted).toBe(false);
  });
});

describe('the keymaps', () => {
  it('bind m only in the sound variants, and keep every other key', () => {
    const keysOf = (map: typeof SHELL_KEYMAP): string[] => map.bindings.map((b) => b.action);
    expect(keysOf(SHELL_KEYMAP)).not.toContain('hub.mute');
    expect(keysOf(SHELL_KEYMAP_PAUSED)).not.toContain('hub.mute');
    expect(keysOf(SHELL_KEYMAP_SOUND)).toEqual([...keysOf(SHELL_KEYMAP), 'hub.mute']);
    expect(keysOf(SHELL_KEYMAP_PAUSED_SOUND)).toEqual([...keysOf(SHELL_KEYMAP_PAUSED), 'hub.mute']);
    expect(shellKeymap(false, false)).toBe(SHELL_KEYMAP);
    expect(shellKeymap(true, false)).toBe(SHELL_KEYMAP_PAUSED);
    expect(shellKeymap(false, true)).toBe(SHELL_KEYMAP_SOUND);
    expect(shellKeymap(true, true)).toBe(SHELL_KEYMAP_PAUSED_SOUND);
    expect(chainFor(PICKER_KEYMAP, false, false, true)).toContain(SHELL_KEYMAP_SOUND);
    expect(chainFor(PICKER_KEYMAP, true)).toContain(SHELL_KEYMAP_PAUSED);
  });
});

describe('Settings › Sound', () => {
  const openSound = (sound = fakeAudio(), size = { width: 120, height: 36 }) => shell('games', size, sound, { at: 'settings/sound', tier: 0 });

  it('is listed only in a hub with sound', () => {
    expect(shell('games', { width: 120, height: 36 }, fakeAudio(), { at: 'settings', tier: 0 }).s.text()).toContain('Sound');
    const silent = renderShell('games', { width: 120, height: 36, at: 'settings', tier: 0 });
    open.push(silent);
    expect(silent.text()).not.toContain('Sound');
  });

  it('says what is wrong when nothing can play, and nothing when all is well', () => {
    const trouble = (status: Partial<AudioStatus & { starting: boolean }>): string | undefined => soundStatusText({ available: true, backend: 'jxa', mode: 'full', ...status });
    expect(trouble({})).toBeUndefined();
    expect(trouble({ mode: 'sfx' })).toBeUndefined();
    expect(trouble({ available: false, backend: 'none', mode: 'off' })).toBe('Sound is turned off for this run.');
    expect(trouble({ available: false, backend: 'none', mode: 'bell', starting: true })).toBe('Starting…');
    const sound = fakeAudio();
    const { s } = openSound(sound);
    expect(s.text()).not.toContain('No audio player');
    sound.set({ available: false, mode: 'bell', backend: 'bell' });
    expect(s.text()).toContain('No audio player found: alerts ring the bell.');
    // Muted, the player's mode is off too: the switch says so, and nothing is wrong with this run.
    sound.set({ available: true, backend: 'jxa', mode: 'off' });
    expect(s.text()).toContain('Sound is turned off for this run.');
    s.ui.key('m');
    expect(s.services.settings.get().audio.muted).toBe(true);
    expect(s.text()).not.toContain('turned off for this run');
  });

  it('sets the volumes, the switch, the music and the two music habits, and nothing else', () => {
    const { s } = openSound();
    const get = () => s.services.settings.get().audio;
    const change = (label: string, key: string): void => {
      const at = s.find(label)!;
      expect(at, label).toBeDefined();
      s.ui.click(at.x, at.y);
      s.ui.key(key);
    };
    change('Volume', 'left');
    expect(get().master).toBeLessThan(0.8);
    change('Effects', 'left');
    expect(get().effects).toBeLessThan(0.7);
    change('Music style', 'right');
    expect(get().musicSource).not.toBe('pack');
    // A click on a switch flips it.
    const flip = (label: string): void => void s.ui.click(s.find(label)!.x, s.find(label)!.y);
    flip('Quiet in the background');
    expect(get().quietUnfocused).toBe(false);
    flip('Lower music for alerts');
    expect(get().duckOnAlert).toBe(false);
    s.ui.key('home');
    change('Volume', 'up');
    s.ui.key('enter');
    expect(get().muted).toBe(true);
    expect(s.lines()[0]).toMatch(/[ ▀▄]muted *$/);
    for (const c of s.sent('settings.update')) expect(Object.keys(c.patch)).toEqual(['audio']);
  });

  it('fits in every window', () => {
    for (const [width, height] of [[60, 20], [80, 24], [120, 40], [200, 60]] as const) {
      const { s } = openSound(fakeAudio(), { width, height });
      const text = s.text();
      for (const label of ['Sound', 'Volume', 'Music', 'Effects', 'Music style', 'Quiet in the background', 'Lower music for alerts']) expect(text, `${width}: ${label}`).toContain(label);
      s.done();
    }
  });
});

describe("the pause menu's M", () => {
  const key = (k: string, mods = 0): KeyEvent => ({ type: 'key', action: 'press', key: k, code: k, mods, source: 'legacy', time: 0 });
  const entry = findHubGame('cloud-hopper')!;
  const meta: GameMeta = entry.runtime.kind === 'engine' ? entry.runtime.meta : (undefined as never);
  const menu = (status: PauseMenuStatus) => {
    const actions: string[] = [];
    const commands: HubCommand[] = [];
    const overlay = createHubPauseOverlay({ command: (c) => void commands.push(c) }, { status: () => status, onHubAction: (a) => void actions.push(a) });
    const surface = createSurface({ size: { width: 80, height: 24 }, caps: { glyphTier: 1, pixelModes: ['cell'], colorDepth: 'truecolor' }, measure: createGlyphMeasure() });
    const draw = (): string => {
      overlay.draw(surface, { timeMs: 0, theme: DUCK, reducedMotion: false, meta });
      return surface.toText();
    };
    return { overlay, actions, commands, draw };
  };

  it('hands hub.mute to the hub, sends no command and resumes nothing', () => {
    const m = menu({});
    expect(m.overlay.input(key('m'))).toBeUndefined();
    expect(m.overlay.input(key('m', Mod.Shift))).toBeUndefined();
    expect(m.actions).toEqual(['hub.mute', 'hub.mute']);
    expect(m.commands).toEqual([]);
    // Auto-repeat does not flip it back and forth.
    m.overlay.input({ ...key('m'), action: 'repeat' });
    expect(m.actions).toHaveLength(2);
  });

  it('says that the sound is off, and nothing about it while it is on', () => {
    expect(menu({ muted: true, playedMs: 5_000 }).draw()).toMatch(/muted · 0:05/);
    expect(menu({ playedMs: 5_000 }).draw()).not.toMatch(/muted|♪/);
  });
});
