/**
 * Legibility on every built-in theme: words anywhere on screen (panels, cards, the status row, the
 * title) must read at 4.5:1, and the panels' icons, rules and meters at 3:1 against whatever they
 * sit on. The maze and the title screen are the original's art on its own night-sky colours
 * (dimmed walls behind a card, a faint starfield), so glyphs that are not letters or digits there
 * are decoration; so are the bugs' faces in the roster, which are pictures of the bugs.
 */

import { describe, expect, it } from 'vitest';
import type { RenderCtx, RootSurface, SeatInfo } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { tokenMuncher } from './engine.js';
import { BUGS } from './logic.js';
import { CARD_DELAY, initTokenMuncher, type TmGame } from './module-state.js';
import { col } from './surface-art.js';
import { tmLayout } from './surface-layout.js';

const SIZES = [
  [44, 22],
  [60, 28],
  [97, 23],
  [77, 23],
  [97, 33],
  [117, 39],
  [108, 37],
  [128, 47],
  [157, 47],
] as const;
const HARD: readonly SeatInfo[] = [{ kind: 'bot', name: 'Bot', level: 'hard' }];
const EASY: readonly SeatInfo[] = [{ kind: 'bot', name: 'Bot', level: 'easy' }];
const WORD = /[\p{L}\p{N}]/u;
const FACES = new Set(BUGS.map((b) => col(b.color)));

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

function states(): [string, TmGame][] {
  const out: [string, TmGame][] = [['title', initTokenMuncher(1, { mode: 'solo', best: 4200 })]];
  const seen = new Set<string>();
  const grab = (name: string, s: TmGame, when: boolean): void => {
    if (!when || seen.has(name)) return;
    seen.add(name);
    out.push([name, structuredClone(s)]);
  };
  runSimulation({
    game: tokenMuncher,
    seed: 7,
    steps: 60 * 120,
    opts: { seats: HARD, best: 900 },
    onStep: (s) => {
      grab('ready', s, !s.waiting && s.core.phase === 'ready' && s.core.time > 600);
      grab('play', s, s.core.phase === 'play' && s.core.time > 20_000 && s.core.frightT === 0 && s.core.collected.length === 0);
      grab('fright', s, s.core.frightT > 3000 && s.core.chain > 0);
      grab('bonus out', s, s.core.bonus !== null);
      grab('dying', s, s.core.phase === 'dying' && s.core.phaseT > 300);
      grab('clear', s, s.core.phase === 'clear' && s.core.phaseT > 800);
    },
  });
  runSimulation({ game: tokenMuncher, seed: 1, steps: 60 * 70, opts: { seats: EASY, best: 300 }, onStep: (s) => grab('over', s, s.core.phase === 'over' && s.overFrames > CARD_DELAY + 10) });
  const play = out.find(([n]) => n === 'play')![1];
  const paused = structuredClone(play);
  paused.paused = true;
  out.push(['paused', paused]);
  // Every bonus item in the collected row (the bots rarely stop for them).
  const collected = structuredClone(play);
  collected.core.collected = [0, 1, 2, 3, 4, 5, 6, 7];
  out.push(['collected', collected]);
  return out;
}

const STATES = states();

describe('contrast on every theme', () => {
  it('reaches every state it checks', () => {
    expect(STATES.map(([n]) => n).sort()).toEqual(['bonus out', 'clear', 'collected', 'dying', 'fright', 'over', 'paused', 'play', 'ready', 'title'].sort());
  });

  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: words read, and panel icons stand out`, () => {
      for (const [w, h] of SIZES) {
        const lay = tmLayout(w, h);
        const inMaze = (x: number, y: number): boolean => x >= lay.board.x && x < lay.board.x + lay.board.width && y >= lay.board.y && y < lay.board.y + lay.board.height;
        for (const [name, state] of STATES) {
          for (const mode of ['solo', 'attract'] as const) {
            const s = surface(w, h);
            const ctx: RenderCtx = { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, quitKey: 'menu' };
            tokenMuncher.render(state, s, ctx);
            const decor = (x: number, y: number, glyph: string): boolean => {
              if (WORD.test(glyph)) return false;
              if (state.waiting || inMaze(x, y)) return true;
              return glyph === '•' && FACES.has(s.cellAt(x, y)!.bg);
            };
            const bad = contrastViolations(s, decor);
            expect(bad, `${name} (${mode}) ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
          }
        }
      }
      const t = surface(60, 28);
      tokenMuncher.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
      const bad = contrastViolations(t, (_x, _y, g) => !WORD.test(g));
      expect(bad, `title card: ${describeViolations(bad)}`).toEqual([]);
    });
  }
});
