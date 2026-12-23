// Bug Sweeper's words and marks read on every built-in theme: the numbers on opened tiles, flags and
// bugs on their tiles, the panel, the HUD, the status row, the menu, the pause cover, the end of a
// board and the title card, at G1 and G0.
import { describe, expect, it } from 'vitest';
import type { GlyphTier, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { bugSweeper } from './engine.js';
import { LOSS_ANIM, drainSweep, initSweep, stepSweep, type SweepGame, type SweepInput } from './module-state.js';

const SIZES = [
  [80, 24],
  [120, 40],
  [200, 60],
  [44, 16],
] as const;

function surface(width: number, height: number, glyphTier: GlyphTier): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes: glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

function play(diff: string, ...inputs: SweepInput[]): SweepGame {
  const st = initSweep(6, { mode: 'solo', options: { difficulty: diff } });
  for (const input of inputs) stepSweep(st, [{ player: 0, input }]);
  drainSweep(st);
  return st;
}

function states(): [string, SweepGame, RenderCtx['mode']][] {
  const flagged = play('intermediate', { kind: 'reveal' });
  const bug = flagged.board.bug.indexOf(true);
  stepSweep(flagged, [{ player: 0, input: { kind: 'cell', op: 'flag', cell: bug } }]);
  const wrong = flagged.board.bug.findIndex((v, i) => !v && flagged.board.state[i] === 0);
  stepSweep(flagged, [{ player: 0, input: { kind: 'cell', op: 'flag', cell: wrong } }]);
  const lost = play('intermediate', { kind: 'reveal' });
  stepSweep(lost, [{ player: 0, input: { kind: 'cell', op: 'flag', cell: lost.board.bug.findIndex((v, i) => !v && lost.board.state[i] === 0) } }]);
  stepSweep(lost, [{ player: 0, input: { kind: 'cell', op: 'reveal', cell: lost.board.bug.indexOf(true) } }]);
  for (let i = 0; i < LOSS_ANIM; i++) stepSweep(lost, []);
  const won = play('beginner', { kind: 'reveal' });
  for (let i = 0; i < 81; i++) if (!won.board.bug[i]) stepSweep(won, [{ player: 0, input: { kind: 'cell', op: 'reveal', cell: i } }]);
  for (let i = 0; i < 20; i++) stepSweep(won, []);
  drainSweep(won);
  return [
    ['menu', initSweep(1, { mode: 'solo' }), 'solo'],
    ['ready', play('beginner'), 'solo'],
    ['cascade', play('expert', { kind: 'reveal' }), 'solo'],
    ['flags', flagged, 'solo'],
    ['paused', play('beginner', { kind: 'reveal' }, { kind: 'pause' }), 'solo'],
    ['lost', lost, 'solo'],
    ['won', won, 'solo'],
    ['monorepo', play('monorepo', { kind: 'reveal' }), 'solo'],
    ['attract', play('beginner', { kind: 'reveal' }), 'attract'],
  ];
}

describe('bug-sweeper: contrast on every built-in theme', () => {
  const all = states();
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and glyphs 3:1 (menu, play, pause, end, attract, title card)`, () => {
      for (const tier of [1, 0] as const) {
        for (const [w, h] of SIZES) {
          for (const [name, state, mode] of all) {
            const s = surface(w, h, tier);
            bugSweeper.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, quitKey: 'menu' });
            const bad = contrastViolations(s);
            expect(bad, `${name} G${tier} ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
          }
          const t = surface(w, h, tier);
          bugSweeper.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
          const bad = contrastViolations(t);
          expect(bad, `title card G${tier} ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
        }
      }
    });
  }
});
