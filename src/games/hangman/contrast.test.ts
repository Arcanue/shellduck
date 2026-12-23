// Hangman's words and marks read on every built-in theme (GM-09): the header, the clue, the word
// tiles, the on-screen keyboard in all its states, the buttons, the status line, the balloons line
// and the title card; while choosing, mid-round, solved, sunk and in attract.
import { describe, expect, it } from 'vitest';
import type { RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { hangman } from './engine.js';
import { ALPHABET, secretIndex } from './lexicon.js';
import { MAX_BALLOONS, NEXT_DELAY, drainHm, initHm, setterOf, stepHm, type HmGame } from './module-state.js';
import { hmLayout } from './surface-layout.js';

const SIZES = [
  [44, 18],
  [80, 24],
  [117, 39],
  [197, 59],
] as const;

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

function played(letters: string, settle: number, mode: RenderCtx['mode'] = 'vs-ai'): HmGame {
  const st = initHm(3, { mode });
  const index = secretIndex('pebble');
  if (!st.offers.includes(index)) st.offers[0] = index;
  stepHm(st, [{ player: setterOf(st), input: { kind: 'pick', index: st.offers.indexOf(index) } }]);
  for (const letter of letters) stepHm(st, [{ player: st.guesser, input: { kind: 'guess', letter } }]);
  for (let i = 0; i < settle; i++) stepHm(st, []);
  drainHm(st);
  return st;
}

const misses = ALPHABET.filter((l) => !'pebble'.includes(l))
  .slice(0, MAX_BALLOONS)
  .join('');

function hovered(w: number, h: number): HmGame {
  const st = played('ez', 70);
  const k = hmLayout(w, h).keys[0]!;
  stepHm(st, [{ player: 0, input: { kind: 'point', x: k.x + 1, y: k.y, w, h, press: false } }]);
  drainHm(st);
  return st;
}

describe('hangman: contrast on every built-in theme', () => {
  const fixed: [string, () => HmGame, RenderCtx['mode'], number][] = [
    ['choosing (setter)', () => initHm(5, { mode: 'vs-ai', options: { role: 'set' } }), 'vs-ai', 0],
    ['waiting (guesser)', () => initHm(5, { mode: 'vs-ai' }), 'vs-ai', 0],
    ['mid-round', () => played('ezq', 70), 'vs-ai', 0],
    ['a note showing', () => played('ezq', 2), 'vs-ai', 0],
    ['the setter watching', () => played('ezq', 70), 'vs-ai', 1],
    ['solved', () => played('zpebl', NEXT_DELAY * 2), 'vs-ai', 0],
    ['sunk', () => played(misses, NEXT_DELAY * 2), 'vs-ai', 0],
    ['attract', () => played('ea', 40, 'attract'), 'attract', 0],
  ];
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and glyphs 3:1 (choosing, play, hover, end of round, attract, title card)`, () => {
      for (const [w, h] of SIZES) {
        const all: [string, HmGame, RenderCtx['mode'], number][] = [...fixed.map(([n, f, m, p]) => [n, f(), m, p] as [string, HmGame, RenderCtx['mode'], number]), ['the pointer on a key', hovered(w, h), 'vs-ai', 0]];
        for (const [name, state, mode, player] of all) {
          const s = surface(w, h);
          hangman.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player, mode, quitKey: 'menu' });
          const bad = contrastViolations(s);
          expect(bad, `${name} ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
        }
        const t = surface(w, h);
        hangman.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
        const bad = contrastViolations(t);
        expect(bad, `title card ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
      }
    });
  }
});
