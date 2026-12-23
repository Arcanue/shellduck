/**
 * The hub's Controls line for Featherstorm (src/games/catalog.ts) names every key the level needs and
 * agrees with both control schemes (CR-05): the level cannot be finished without Use (doors, the
 * sluice gate, the hatch), and a terminal without key release walks by W and stops by X.
 */
import { describe, expect, it } from 'vitest';
import { findHubGame } from '../catalog.js';
import { ACTION, FEATHERSTORM_KEYMAP, SCHEMES } from './module-keymap.js';

const controls = findHubGame('featherstorm')!.info.controls;
const bound = (action: string, chord: object): boolean =>
  FEATHERSTORM_KEYMAP.bindings.some((b) => b.action === action && b.chords.some((c) => Object.entries(chord).every(([k, v]) => (c as unknown as Record<string, unknown>)[k] === v)));

describe('Featherstorm in the hub: the Controls line', () => {
  it('names Use (E or Enter), which the level cannot be finished without, and the map', () => {
    expect(bound(ACTION.use, { kind: 'code', code: 'e' })).toBe(true);
    expect(controls).toMatch(/\bE use\b/u);
    expect(controls).toMatch(/\bEnter use\b/u);
    expect(controls).toMatch(/\bM map\b/u);
  });

  it('agrees with the latch scheme a terminal without key release gets: W walks on, X stops', () => {
    const latch = SCHEMES.find((s) => s.id === 'latch')!;
    expect(latch.keys.map(([k, does]) => `${k} ${does}`)).toEqual(expect.arrayContaining(['W walk', 'X stop']));
    expect(bound(ACTION.stop, { kind: 'code', code: 'x' })).toBe(true);
    expect(controls).toMatch(/W\/S walk, X stop/u);
  });

  it('keeps the essentials at the front, where the play hint bar truncates it', () => {
    // The hint bar beside a 120x40 play view (sidebar open) shows about 34 characters of it.
    expect(controls.slice(0, 34)).toContain('W/S walk, X stop');
    // Walking, turning, fire and Use come before everything else (the details pane shows three short lines).
    const at = (k: string): number => controls.indexOf(k);
    for (const k of ['Left/Right turn', 'Space fire', 'E use']) expect(at(k), k).toBeLessThan(at('A/D step'));
  });
});
