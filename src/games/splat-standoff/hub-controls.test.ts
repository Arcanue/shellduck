/**
 * The hub's Controls line for Splat Standoff (src/games/catalog.ts) names the keys the keymap binds
 * for aiming and diving (CR-05): Tab switches to the far bank to choose a target, Shift+Left/Right
 * dives two spots.
 */
import { describe, expect, it } from 'vitest';
import { parseChord } from '../../engine/contracts/index.js';
import { findHubGame } from '../catalog.js';
import { ACTION_DIVE_LEFT, ACTION_DIVE_RIGHT, ACTION_HELP, ACTION_SWITCH, SPLAT_KEYMAP } from './module-keymap.js';

const controls = findHubGame('splat-standoff')!.info.controls;
const bound = (action: string, spec: string): boolean => {
  const want = JSON.stringify(parseChord(spec));
  return SPLAT_KEYMAP.bindings.some((b) => b.action === action && b.chords.some((c) => JSON.stringify(c) === want));
};

describe('Splat Standoff in the hub: the Controls line', () => {
  it('names Tab aim and the Shift+arrow dive the keymap binds', () => {
    expect(bound(ACTION_SWITCH, 'tab')).toBe(true);
    expect(bound(ACTION_DIVE_LEFT, 'shift+left') && bound(ACTION_DIVE_RIGHT, 'shift+right')).toBe(true);
    expect(controls).toMatch(/Tab aim/u);
    expect(controls).toMatch(/Shift\+Left\/Right dive/u);
  });

  it('names the action keys before the extras (the details pane shows about three short lines)', () => {
    expect(controls.indexOf('F shoot')).toBeLessThan(controls.indexOf('Tab aim'));
    expect(controls.indexOf('L lob')).toBeLessThan(controls.indexOf('Tab aim'));
  });

  it('names the rules card and every action key', () => {
    expect(bound(ACTION_HELP, 'h')).toBe(true);
    for (const k of ['F shoot', 'B brace', 'R reload', 'L lob', 'Enter lock in', 'H rules']) expect(controls).toContain(k);
  });
});
