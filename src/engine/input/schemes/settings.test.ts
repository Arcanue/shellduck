import { describe, expect, it } from 'vitest';
import { DEFAULT_CONTROLS_SETTINGS, parseControlsSettings, schemeFor, serializeControlsSettings, withGameScheme } from './settings.js';

describe('controls settings', () => {
  it('missing means defaults, with no problems', () => {
    expect(parseControlsSettings(undefined)).toEqual({ value: DEFAULT_CONTROLS_SETTINGS, problems: [] });
  });

  it('round-trips a full block, unknown keys included', () => {
    const raw = { scheme: 'latch', games: { 'wake-riders': 'turn' }, mouseLook: false, lookSensitivity: 150, future: { x: 1 } };
    const { value, problems } = parseControlsSettings(raw);
    expect(problems).toEqual([]);
    expect(value).toMatchObject({ scheme: 'latch', games: { 'wake-riders': 'turn' }, mouseLook: false, lookSensitivity: 150 });
    expect(serializeControlsSettings(value)).toEqual(raw);
    expect(parseControlsSettings(JSON.parse(JSON.stringify(serializeControlsSettings(value)))).value).toEqual(value);
  });

  it('bad values fall back with a readable problem each, never throwing', () => {
    const { value, problems } = parseControlsSettings({ scheme: 'warp', games: { 'Bad Id': 'hold', snake: 'fly', 'wake-riders': 'cruise' }, mouseLook: 'yes', lookSensitivity: 9000 });
    expect(value).toMatchObject({ scheme: 'auto', games: { 'wake-riders': 'cruise' }, mouseLook: true, lookSensitivity: 100 });
    expect(problems).toHaveLength(5);
    expect(parseControlsSettings(['x']).problems).toEqual(['controls is not an object; using defaults']);
    expect(parseControlsSettings({ games: [] }).problems).toEqual(['controls.games is not an object; ignored']);
  });

  it('a per-game choice wins over the global one; picking auto clears it; the choice persists', () => {
    let s = parseControlsSettings({ scheme: 'latch' }).value;
    expect(schemeFor(s, 'wake-riders')).toBe('latch');
    s = withGameScheme(s, 'wake-riders', 'cruise');
    expect(schemeFor(s, 'wake-riders')).toBe('cruise');
    expect(schemeFor(s, 'snake')).toBe('latch');
    // Written and read back (what the settings store does between matches).
    const back = parseControlsSettings(JSON.parse(JSON.stringify(serializeControlsSettings(s)))).value;
    expect(schemeFor(back, 'wake-riders')).toBe('cruise');
    expect(schemeFor(withGameScheme(back, 'wake-riders', 'auto'), 'wake-riders')).toBe('latch');
  });
});
