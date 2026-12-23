/**
 * The attract reel's state machine (attract.ts), when it may start, what it shows, how it
 * steps and what each key does. The shell's timers are in shell.test.ts.
 */

import { describe, expect, it } from 'vitest';

import { DEFAULT_SETTINGS, type GameSlot } from '../contracts/index.js';
import { Mod } from '../../engine/contracts/index.js';
import { FAKE_GAMES } from './testing/fakes.js';
import { attractCurrent, attractEligible, attractGames, attractKey, attractStart, attractStep, type AttractConditions } from './attract.js';

const idle: GameSlot = { status: 'idle' };
const ok: AttractConditions = { section: 'games', view: 'hub', overlays: 0, focused: true, reducedMotion: false, slot: idle, tooSmall: false, afterMs: DEFAULT_SETTINGS.preview.attractAfterMs };

describe('attractEligible', () => {
  it('runs only on Games, with no overlay, focused, motion on, no game, a big enough window and a delay', () => {
    expect(DEFAULT_SETTINGS.preview.attractAfterMs).toBe(90_000);
    expect(attractEligible(ok)).toBe(true);
    expect(attractEligible({ ...ok, afterMs: 0 })).toBe(false);
    expect(attractEligible({ ...ok, section: 'sessions' })).toBe(false);
    expect(attractEligible({ ...ok, view: 'play' })).toBe(false);
    expect(attractEligible({ ...ok, overlays: 1 })).toBe(false);
    expect(attractEligible({ ...ok, focused: false })).toBe(false);
    expect(attractEligible({ ...ok, reducedMotion: true })).toBe(false);
    expect(attractEligible({ ...ok, tooSmall: true })).toBe(false);
    expect(attractEligible({ ...ok, slot: { status: 'paused', gameId: 'snake', runtime: 'engine', startedAt: 0, pausedBy: 'menu', menuOpen: true } as GameSlot })).toBe(false);
  });
});

describe('attractGames', () => {
  const base = { entries: FAKE_GAMES, unavailable: () => undefined, random: () => 0.5 };

  it('shows the favourite engine games with a live demo (never classic ones)', () => {
    expect(attractGames({ ...base, favorites: new Set(['snake', 'cloud-hopper', 'sudoku']) })).toEqual(['cloud-hopper', 'snake']);
  });

  it('with fewer than two favourites, the favourite first and then every other engine game, shuffled', () => {
    const engine = FAKE_GAMES.filter((e) => e.runtime.kind === 'engine' && e.preview === 'live').map((e) => e.info.id);
    const one = attractGames({ ...base, favorites: new Set(['snake']) });
    expect(one[0]).toBe('snake');
    expect([...one].sort()).toEqual([...engine].sort());
    const none = attractGames({ ...base, favorites: new Set() });
    expect([...none].sort()).toEqual([...engine].sort());
    // Deterministic in the injected random.
    expect(attractGames({ ...base, favorites: new Set() })).toEqual(none);
    expect(attractGames({ ...base, favorites: new Set(), random: () => 0 })).not.toEqual(attractGames({ ...base, favorites: new Set(), random: () => 0.99 }));
  });

  it('leaves out games that cannot run here', () => {
    const out = attractGames({ ...base, favorites: new Set(['snake', 'cloud-hopper']), unavailable: (id) => (id === 'snake' ? 'needs 30×11' : undefined) });
    expect(out).not.toContain('snake');
    expect(out[0]).toBe('cloud-hopper');
  });
});

describe('the reel', () => {
  it('steps both ways and wraps, and every step restarts the clock', () => {
    let s = attractStart(['a', 'b', 'c'], 5_000)!;
    expect(attractCurrent(s)).toBe('a');
    s = attractStep(s, -1, 6_000);
    expect(attractCurrent(s)).toBe('c');
    s = attractStep(s, 1, 7_000);
    expect(attractCurrent(s)).toBe('a');
    expect(s.shownAt).toBe(7_000);
    expect(attractStart([], 0)).toBeUndefined();
  });

  it('Enter plays, f picks, ←/→ (and h/l) step, Ctrl+C asks to quit, anything else exits', () => {
    const k = (key: string, mods = 0) => attractKey({ key, mods });
    expect(k('enter')).toBe('play');
    expect(k('f')).toBe('pick');
    expect(k('right')).toBe('next');
    expect(k('l')).toBe('next');
    expect(k('left')).toBe('prev');
    expect(k('h')).toBe('prev');
    expect(k('c', Mod.Ctrl)).toBe('quit');
    for (const other of ['escape', 'space', 'q', 'j', '2', 'tab', 'f1']) expect(k(other), other).toBe('exit');
    expect(k('f', Mod.Shift)).toBe('exit');
    expect(k('enter', Mod.Ctrl)).toBe('exit');
  });
});
