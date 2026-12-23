import { describe, expect, it } from 'vitest';
import { parseChord, type Keymap } from '../contracts/index.js';
import { GAME_HOST_KEYMAP } from '../game/index.js';
import { TEST_THEME } from '../game/testing/fakes.js';
import { createTextSurface } from '../game/testing/text-surface.js';
import { BEAK_BRAWL_KEYMAP } from '../../games/beak-brawl/module-keymap.js';
import { ACTION_FLAP, ACTION_RESTART, CLOUD_HOPPER_KEYMAP } from '../../games/cloud-hopper/module-keymap.js';
import { drawHintBar, playHints } from './hints.js';
import { APP_KEYMAP } from './play.js';

const CHAIN: readonly Keymap[] = [CLOUD_HOPPER_KEYMAP, GAME_HOST_KEYMAP, APP_KEYMAP];

describe('playHints', () => {
  it('shows Cloud Hopper’s flap, pause, restart and quit, plus the sidebar key (regression: no hint bar)', () => {
    const chips = playHints(CHAIN, 1);
    expect(chips.map((c) => `${c.chip} ${c.label}`)).toEqual(['Space Flap', 'Q Quit', 'P Pause', 'R Restart', 'F2 Sessions']);
  });

  it('shows two keys of a game with many, and what every game has', () => {
    const chips = playHints([BEAK_BRAWL_KEYMAP, GAME_HOST_KEYMAP, APP_KEYMAP], 1).map((c) => c.label);
    expect(chips).toHaveLength(5);
    expect(chips).toEqual(expect.arrayContaining(['Move', 'Quit', 'Pause', 'Sessions']));
  });

  it('keeps one chip per label: the game’s Pause wins over the host’s', () => {
    const labels = playHints(CHAIN, 1).map((c) => c.label);
    expect(labels.filter((l) => l === 'Pause')).toHaveLength(1);
    expect(playHints([GAME_HOST_KEYMAP], 1).map((c) => c.chip)).toEqual(['Esc']);
  });

  it('follows remapped keys', () => {
    const remapped: Keymap = { ...CLOUD_HOPPER_KEYMAP, bindings: CLOUD_HOPPER_KEYMAP.bindings.map((b) => (b.action.endsWith('.restart') ? { ...b, chords: [parseChord('n')] } : b)) };
    expect(playHints([remapped], 1).find((c) => c.label === 'Restart')?.chip).toBe('N');
  });
});

describe('the keys of a screen that is not play', () => {
  const SCREEN = [
    { action: ACTION_RESTART, label: 'Start' },
    { action: ACTION_FLAP, label: 'Choose' },
  ];
  const named = (tier: 0 | 1, screen: typeof SCREEN | undefined, map: Keymap = CLOUD_HOPPER_KEYMAP): string[] => playHints([map, GAME_HOST_KEYMAP, APP_KEYMAP], tier, screen).map((c) => `${c.chip} ${c.label}`);

  it('stand in place of the play keys, with what every game has', () => {
    expect(named(1, SCREEN)).toEqual(['R Start', 'Space Choose', 'Q Quit', 'P Pause', 'F2 Sessions']);
    expect(named(1, undefined)).toContain('Space Flap');
  });

  it('follow a remapped key, and an action the game does not have is left out', () => {
    const remapped: Keymap = { ...CLOUD_HOPPER_KEYMAP, bindings: CLOUD_HOPPER_KEYMAP.bindings.map((b) => (b.action.endsWith('.restart') ? { ...b, chords: [parseChord('n')] } : b)) };
    expect(named(1, SCREEN, remapped)[0]).toBe('N Start');
    expect(named(1, [{ action: 'cloud-hopper.nope', label: 'Nope' }])).toEqual(['Q Quit', 'P Pause', 'F2 Sessions']);
  });
});

describe('drawHintBar', () => {
  it('paints the whole row and drops the least important chips when narrow', () => {
    const chips = playHints(CHAIN, 1);
    const wide = createTextSurface(80, 1);
    drawHintBar(wide, chips, TEST_THEME);
    expect(wide.rowText(0)).toMatch(/^\s+Space\s+Flap\s+Q\s+Quit\s+P\s+Pause\s+R\s+Restart\s+F2\s+Sessions\s*$/);
    const narrow = createTextSurface(24, 1);
    narrow.text(0, 0, 'x'.repeat(24));
    drawHintBar(narrow, chips, TEST_THEME);
    expect(narrow.rowText(0)).not.toContain('x');
    expect(narrow.rowText(0)).toContain('Flap');
    expect(narrow.rowText(0)).not.toContain('Sessions');
  });
});
