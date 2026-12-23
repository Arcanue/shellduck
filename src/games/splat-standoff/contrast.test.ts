// Splat Standoff's words and marks read on every built-in theme (GM-09): the header and its timer,
// both ducks' lines, the spot labels, the action bar in every state, the status line, the banner
// over the pond, every card and the title card; while planning, mid-reveal, at the end of a set and
// of the match, in Last Feather and in the attract preview.
import { describe, expect, it } from 'vitest';
import type { RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { splatStandoff } from './engine.js';
import { NEXT_DELAY, T_DONE, T_LAND, drainSplat, initSplat, stepSplat, type SplatGame, type SplatInput } from './module-state.js';
import type { ActionKind, Plan } from './rules.js';

const SIZES = [
  [40, 14],
  [44, 18],
  [77, 23],
  [117, 39],
  [197, 59],
] as const;

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

const plan = (spot: number, action: ActionKind, target = -1): Plan => ({ spot, action, target });

function run(mode: 'vs-ai' | 'attract', script: (st: SplatGame, both: (a: Plan, b: Plan) => void, me: (...inputs: SplatInput[]) => void, wait: (n: number) => void) => void, drill = false): SplatGame {
  const st = initSplat(1, drill ? {} : { mode, options: { howto: 'off', planSeconds: 15 } });
  const wait = (n: number): void => {
    for (let i = 0; i < n; i++) stepSplat(st, []);
  };
  const both = (a: Plan, b: Plan): void => stepSplat(st, [{ player: 0, input: { kind: 'commit', plan: a } }, { player: 1, input: { kind: 'commit', plan: b } }]);
  const me = (...inputs: SplatInput[]): void => {
    for (const input of inputs) stepSplat(st, [{ player: 0, input }]);
  };
  script(st, both, me, wait);
  drainSplat(st);
  return st;
}

const skip = (st: SplatGame): void => {
  while (st.phase === 'reveal') stepSplat(st, [{ player: 0, input: { kind: 'next' } }]);
};

describe('splat-standoff: contrast on every built-in theme', () => {
  const all: [string, SplatGame, RenderCtx['mode']][] = [
    ['drill intro', run('vs-ai', () => {}, true), 'vs-ai'],
    ['drill lesson', run('vs-ai', (_s, _b, me, wait) => (wait(NEXT_DELAY), me({ kind: 'lock' }, { kind: 'lock' })), true), 'vs-ai'],
    ['start spots', run('vs-ai', (_s, _b, me) => me({ kind: 'cursor', dir: -1 })), 'vs-ai'],
    ['planning, aiming', run('vs-ai', (_s, both, me) => (both(plan(1, 'place'), plan(3, 'place')), me({ kind: 'action', action: 'shoot' }, { kind: 'digit', spot: 4 }))), 'vs-ai'],
    ['planning, refused', run('vs-ai', (_s, both, me) => (both(plan(1, 'place'), plan(3, 'place')), me({ kind: 'action', action: 'lob' }))), 'vs-ai'],
    ['planning, last seconds', run('vs-ai', (_s, both, _me, wait) => (both(plan(1, 'place'), plan(3, 'place')), wait(400))), 'vs-ai'],
    ['locked in', run('vs-ai', (_s, both, me) => (both(plan(1, 'place'), plan(3, 'place')), me({ kind: 'lock' }))), 'vs-ai'],
    ['reveal, landed', run('vs-ai', (_s, both, _me, wait) => (both(plan(1, 'place'), plan(3, 'place')), both(plan(1, 'shoot', 3), plan(3, 'shoot', 1)), wait(T_LAND + 2))), 'vs-ai'],
    ['reveal, done', run('vs-ai', (_s, both, _me, wait) => (both(plan(1, 'place'), plan(3, 'place')), both(plan(1, 'shoot', 3), plan(3, 'brace')), wait(T_DONE + 4))), 'vs-ai'],
    ['rules card', run('vs-ai', (_s, both, me) => (both(plan(1, 'place'), plan(3, 'place')), me({ kind: 'help', cmd: 'toggle' }))), 'vs-ai'],
    [
      'set over',
      run('vs-ai', (st, both, _me, wait) => {
        both(plan(0, 'place'), plan(4, 'place'));
        for (let i = 0; i < 3; i++) (both(plan(0, 'shoot', 4), plan(4, 'shoot', 2)), skip(st));
        wait(NEXT_DELAY + 2);
      }),
      'vs-ai',
    ],
    [
      'match over',
      run('vs-ai', (st, both, me, wait) => {
        for (let set = 0; set < 2; set++) {
          both(plan(0, 'place'), plan(4, 'place'));
          for (let i = 0; i < 3; i++) (both(plan(0, 'shoot', 2), plan(4, 'shoot', 0)), skip(st));
          wait(NEXT_DELAY + 2);
          if (set === 0) me({ kind: 'next' });
        }
      }),
      'vs-ai',
    ],
    [
      'last feather',
      run('vs-ai', (st, both) => {
        both(plan(1, 'place'), plan(3, 'place'));
        for (let i = 0; i < 3; i++) (both(plan(1, 'shoot', 3), plan(3, 'shoot', 1)), skip(st));
        both(plan(1, 'place'), plan(2, 'place'));
      }),
      'vs-ai',
    ],
    ['attract', run('attract', (_s, both, _me, wait) => (both(plan(1, 'place'), plan(3, 'place')), both(plan(1, 'shoot', 3), plan(3, 'shoot', 2)), wait(T_LAND + 2))), 'attract'],
  ];
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and glyphs 3:1 (every phase, every card, the title card)`, () => {
      for (const [w, h] of SIZES) {
        for (const [name, state, mode] of all) {
          const s = surface(w, h);
          splatStandoff.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, quitKey: 'menu' });
          const bad = contrastViolations(s);
          expect(bad, `${name} ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
        }
        const t = surface(w, h);
        splatStandoff.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
        const bad = contrastViolations(t);
        expect(bad, `title card ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
      }
    });
  }
});
