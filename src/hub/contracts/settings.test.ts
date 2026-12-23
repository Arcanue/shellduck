import { describe, expect, it } from 'vitest';
import { applySettingsPatch, DEFAULT_SETTINGS, migrateSettings, parseSettings, serializeSettings, SETTINGS_VERSION } from './settings.js';

describe('parseSettings', () => {
  it('returns frozen defaults for a missing file', () => {
    const r = parseSettings(undefined);
    expect(r.settings).toBe(DEFAULT_SETTINGS);
    expect(r.problems).toEqual([]);
    expect(Object.isFrozen(DEFAULT_SETTINGS.notifications)).toBe(true);
    // Regression: the default was the 3-column strip, icons with no names, even on wide windows.
    expect(DEFAULT_SETTINGS).toMatchObject({ v: 1, theme: 'duck', sidebar: { default: 'panel' }, hub: { terminal: { kind: 'auto' } } });
  });

  it('reads good values and keeps unknown keys', () => {
    const r = parseSettings({
      v: 1,
      theme: 'gameboy',
      hub: { terminal: { kind: 'argv', argv: ['alacritty', '-e', '{}'] }, startSection: 'sessions' },
      sidebar: { default: 'panel' },
      mouse: { hover: false },
      reduceMotion: true,
      notifications: { done: 'off', osNotify: true },
      preview: { dwellMs: 300 },
      future: { x: 1 },
    });
    expect(r.problems).toEqual([]);
    expect(r.settings.theme).toBe('gameboy');
    expect(r.settings.hub.terminal).toEqual({ kind: 'argv', argv: ['alacritty', '-e', '{}'] });
    expect(r.settings.mouse).toEqual({ enabled: true, hover: false });
    expect(r.settings.notifications.done).toBe('off');
    expect(r.settings.notifications.needsYou).toBe('toast');
    expect(r.settings.preview).toEqual({ dwellMs: 300, attractAfterMs: 90_000 });
    expect(r.extra).toEqual({ future: { x: 1 } });
    expect(serializeSettings(r.settings, r.extra)).toMatchObject({ future: { x: 1 }, theme: 'gameboy', v: 1 });
  });

  it('falls back per field with a problem for each bad value', () => {
    const r = parseSettings({ v: 1, theme: 'neon', sidebar: 'wide', mouse: { enabled: 'yes' }, notifications: { error: 'scream' }, preview: { dwellMs: -5 }, hub: { terminal: { kind: 'argv', argv: [] } } });
    expect(r.settings.theme).toBe('duck');
    expect(r.settings.sidebar.default).toBe('panel');
    expect(r.settings.mouse.enabled).toBe(true);
    expect(r.settings.notifications.error).toBe('toast');
    expect(r.settings.preview.dwellMs).toBe(600);
    expect(r.settings.hub.terminal).toEqual({ kind: 'auto' });
    expect(r.problems).toHaveLength(6);
  });

  it('has an opponent who talks unless the file says otherwise', () => {
    expect(parseSettings({ v: 1 }).settings.opponents.talk).toBe(true);
    const off = parseSettings({ v: 1, opponents: { talk: false } });
    expect(off.settings.opponents).toMatchObject({ talk: false, level: 'easy' });
    expect(off.problems).toEqual([]);
    expect(serializeSettings(off.settings, off.extra)).toMatchObject({ opponents: { talk: false } });
    const odd = parseSettings({ v: 1, opponents: { talk: 'a lot' } });
    expect(odd.settings.opponents.talk).toBe(true);
    expect(odd.problems).toHaveLength(1);
  });

  it('accepts plugin themes when told they exist', () => {
    expect(parseSettings({ v: 1, theme: 'acme.neon' }, (id) => id === 'acme.neon').settings.theme).toBe('acme.neon');
  });

  it('migrates a 0.2 config and reads newer files without rewriting them', () => {
    const old = parseSettings({ theme: 'codex', mouse: false, sound: true });
    expect(old.migratedFrom).toBe(0);
    expect(old.settings.theme).toBe('codex');
    expect(old.settings.mouse.enabled).toBe(false);
    expect(old.extra).toEqual({});
    const newer = parseSettings({ v: SETTINGS_VERSION + 1, theme: 'codex', brandNew: 1 });
    expect(newer.readOnly).toBe(true);
    expect(newer.settings.theme).toBe('codex');
    expect(newer.migratedFrom).toBeUndefined();
    expect(parseSettings([1, 2]).readOnly).toBe(true);
  });

  // IF-4 / DEC-18: the section the hub showed last, for startSection 'last'.
  it('reads hub.lastSection, drops an unknown one with a problem, and writes it back', () => {
    expect(DEFAULT_SETTINGS.hub.lastSection).toBeUndefined();
    const ok = parseSettings({ v: 1, hub: { startSection: 'last', lastSection: 'settings' } });
    expect(ok.problems).toEqual([]);
    expect(ok.settings.hub).toEqual({ terminal: { kind: 'auto' }, startSection: 'last', lastSection: 'settings' });
    expect(serializeSettings(ok.settings, ok.extra)).toMatchObject({ hub: { lastSection: 'settings' } });
    // Kept through a rewrite: what is written reads back the same.
    expect(parseSettings(JSON.parse(JSON.stringify(serializeSettings(ok.settings, ok.extra)))).settings.hub.lastSection).toBe('settings');
    for (const bad of ['arcade', 7, null]) {
      const r = parseSettings({ v: 1, hub: { startSection: 'last', lastSection: bad } });
      expect(r.settings.hub.lastSection, String(bad)).toBeUndefined();
      expect('lastSection' in r.settings.hub).toBe(false);
      expect(r.problems).toEqual(['hub.lastSection has a bad value; using the default']);
      expect(r.settings.hub.startSection).toBe('last');
    }
  });

  it('says which newer version a read-only file has', () => {
    expect(parseSettings({ v: SETTINGS_VERSION + 2 }).newerVersion).toBe(SETTINGS_VERSION + 2);
    expect(parseSettings({ v: SETTINGS_VERSION }).newerVersion).toBeUndefined();
  });

  it('runs custom migrations in order', () => {
    const r = migrateSettings({ v: 0, a: 1 }, [{ from: 0, migrate: (raw) => ({ ...raw, v: 1, b: raw.a }) }]);
    expect(r).toEqual({ raw: { v: 1, a: 1, b: 1 }, from: 0 });
  });
});

describe('applySettingsPatch', () => {
  it('applies a good patch and refuses a bad one whole', () => {
    const ok = applySettingsPatch(DEFAULT_SETTINGS, { sidebar: { default: 'hidden' }, theme: 'r36s-dark' });
    expect(ok.problems).toEqual([]);
    expect(ok.settings.sidebar.default).toBe('hidden');
    expect(ok.settings.theme).toBe('r36s-dark');
    const bad = applySettingsPatch(ok.settings, { theme: 'nope', reduceMotion: true });
    expect(bad.problems).toHaveLength(1);
    expect(bad.settings).toBe(ok.settings);
  });

  it('accepts hub.lastSection in a patch, keeps the other hub fields, and refuses an unknown section', () => {
    const start = applySettingsPatch(DEFAULT_SETTINGS, { hub: { startSection: 'last' } }).settings;
    const ok = applySettingsPatch(start, { hub: { lastSection: 'sessions' } });
    expect(ok.problems).toEqual([]);
    expect(ok.settings.hub).toEqual({ terminal: { kind: 'auto' }, startSection: 'last', lastSection: 'sessions' });
    // Another hub field later keeps it.
    expect(applySettingsPatch(ok.settings, { hub: { terminal: { kind: 'adapter', id: 'kitty' } } }).settings.hub.lastSection).toBe('sessions');
    const bad = applySettingsPatch(ok.settings, { hub: { lastSection: 'lobby' as never } });
    expect(bad.problems).toHaveLength(1);
    expect(bad.settings).toBe(ok.settings);
  });
});

describe('the controls block (Tier B control schemes)', () => {
  it('defaults to auto, reads a scheme per game, and reports bad values by name', () => {
    expect(DEFAULT_SETTINGS.controls).toMatchObject({ scheme: 'auto', games: {}, mouseLook: true, lookSensitivity: 100 });
    const ok = parseSettings({ v: 1, controls: { scheme: 'cruise', games: { 'wake-riders': 'latch' } } });
    expect(ok.problems).toEqual([]);
    expect(ok.settings.controls).toMatchObject({ scheme: 'cruise', games: { 'wake-riders': 'latch' } });
    const bad = parseSettings({ v: 1, controls: { scheme: 'warp', games: { 'wake-riders': 'jump' } } });
    expect(bad.problems.join('\n')).toMatch(/controls\.scheme "warp"/);
    expect(bad.problems.join('\n')).toMatch(/controls\.games\.wake-riders "jump"/);
    expect(bad.settings.controls.scheme).toBe('auto');
  });

  it('round-trips through a patch and the file form, keeping unknown keys without nesting them deeper', () => {
    let s = parseSettings({ v: 1, controls: { scheme: 'hold', futureKey: 7 } }).settings;
    for (let i = 0; i < 3; i++) {
      const r = applySettingsPatch(s, { controls: { scheme: i % 2 === 0 ? 'latch' : 'cruise' } });
      expect(r.problems).toEqual([]);
      s = r.settings;
    }
    expect(s.controls.scheme).toBe('latch');
    expect(s.controls.extra).toEqual({ futureKey: 7 });
    const again = parseSettings(serializeSettings(s));
    expect(again.problems).toEqual([]);
    expect(again.settings.controls).toEqual(s.controls);
    expect((serializeSettings(s)['controls'] as Record<string, unknown>)['futureKey']).toBe(7);
  });

  it('refuses a patch with a bad scheme whole', () => {
    const r = applySettingsPatch(DEFAULT_SETTINGS, { controls: { scheme: 'warp' as never } });
    expect(r.problems.length).toBeGreaterThan(0);
    expect(r.settings).toBe(DEFAULT_SETTINGS);
  });
});
