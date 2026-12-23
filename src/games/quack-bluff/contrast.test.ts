// Quack Bluff's words and marks read on every built-in theme: the speech bubbles, names, dice and
// counts, the bid, the verdict lines, the wheel and buttons, the help card, the log panel and the
// title card, while bidding, counting, at the verdict, at the end and in attract.
import { describe, expect, it } from 'vitest';
import type { RenderCtx, RootSurface, SeatInfo } from '../../engine/contracts/index.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { quackBluff } from './engine.js';
import type { QbGame } from './state.js';
import { drainQb, newQb, stepQb } from './step.js';

const SIZES = [
  [57, 19],
  [44, 16],
  [80, 24],
  [120, 40],
  [160, 48],
  [200, 60],
] as const;

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

const seats = (n: number): SeatInfo[] => Array.from({ length: n }, (_, i) => (i === 0 ? { kind: 'local', name: 'You' } : { kind: 'bot', name: 'Bot', level: 'normal' }));

function settled(n: number, seed: number): QbGame {
  const st = newQb(seed, { mode: 'vs-ai', seats: seats(n), options: { table: n } });
  while (st.phase === 'roll') stepQb(st, []);
  return st;
}

function moments(): [string, QbGame, RenderCtx['mode']][] {
  const bidding = settled(6, 2);
  bidding.dice[0] = [1, 2, 4, 4, 6];
  stepQb(bidding, [{ player: 0, input: { kind: 'bid', qty: 3, face: 4 } }]);
  stepQb(bidding, [{ player: 1, input: { kind: 'bid', qty: 4, face: 4 } }]);
  for (let p = 2; p < 6; p++) stepQb(bidding, [{ player: p, input: { kind: 'bid', qty: 3 + p, face: 4 } }]);
  const counting = settled(4, 3);
  stepQb(counting, [{ player: 0, input: { kind: 'bid', qty: 3, face: 5 } }]);
  stepQb(counting, [{ player: 1, input: { kind: 'call' } }]);
  for (let i = 0; i < 25; i++) stepQb(counting, []);
  const verdict = settled(3, 4);
  stepQb(verdict, [{ player: 0, input: { kind: 'bid', qty: 2, face: 3 } }]);
  stepQb(verdict, [{ player: 1, input: { kind: 'exact' } }]);
  while (verdict.call !== null && verdict.phaseFrames <= verdict.call.verdictAt + 2) stepQb(verdict, []);
  const over = settled(2, 5);
  over.counts = [1, 1];
  over.dice = [[3], [5]];
  stepQb(over, [{ player: 0, input: { kind: 'bid', qty: 1, face: 5 } }]);
  stepQb(over, [{ player: 1, input: { kind: 'call' } }]);
  while (over.phase === 'reveal') stepQb(over, []);
  const help = settled(4, 6);
  stepQb(help, [{ player: 0, input: { kind: 'help' } }]);
  const attract = newQb(7, { mode: 'attract', seats: seats(2).map((s) => ({ ...s, kind: 'bot' as const })), options: {} });
  for (let i = 0; i < 300; i++) stepQb(attract, []);
  for (const s of [bidding, counting, verdict, over, help, attract]) drainQb(s);
  return [
    ['rolling', newQb(1, { mode: 'vs-ai', seats: seats(4), options: {} }), 'vs-ai'],
    ['bidding', bidding, 'vs-ai'],
    ['counting', counting, 'vs-ai'],
    ['verdict', verdict, 'vs-ai'],
    ['over', over, 'vs-ai'],
    ['help', help, 'vs-ai'],
    ['attract', attract, 'attract'],
  ];
}

describe('quack-bluff: contrast on every built-in theme', () => {
  const all = moments();
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and glyphs 3:1 (bidding, count, verdict, end, help, attract, title card)`, () => {
      for (const [w, h] of SIZES) {
        for (const [name, state, mode] of all) {
          const s = surface(w, h);
          quackBluff.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: mode === 'attract' ? -1 : 0, mode, quitKey: 'menu' });
          const bad = contrastViolations(s);
          expect(bad, `${name} ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
        }
        const t = surface(w, h);
        quackBluff.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
        const bad = contrastViolations(t);
        expect(bad, `title card ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
      }
    });
  }
});
