import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, PixelMode, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { DEFAULT_COLOR } from '../../engine/contracts/index.js';
import { DEMO_FRAME_BUDGET_MS, demoFps, runDemoHeadless } from '../../engine/game/demo.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { DEMO_SEEDS, FORK_SCRIPT, SCRIPT_GAP, TTT_DEMO, TttDemoRun } from './demo.js';
import { ticTacToe } from './engine.js';
import { NEXT_DELAY, drainTtt, initTtt, stepTtt, type TttGame } from './module-state.js';
import { cellAt, cellRect, tttLayout } from './surface-layout.js';
import { seatNames } from './surface-render.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

const SENTINEL = '¤';

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

const ctx = (mode: RenderCtx['mode'] = 'vs-ai', player = 0): RenderCtx => ({ timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player, mode });

function playCells(st: TttGame, cells: readonly number[]): TttGame {
  for (const c of cells) stepTtt(st, [{ player: st.turn, input: { kind: 'place', cell: c } }]);
  drainTtt(st);
  return st;
}

function states(): [string, TttGame][] {
  const won = playCells(initTtt(1, {}), [0, 3, 1, 4, 2]);
  for (let i = 0; i < NEXT_DELAY * 2; i++) stepTtt(won, []);
  return [
    ['empty', initTtt(1, {})],
    ['mid', playCells(initTtt(1, {}), [4, 0, 8])],
    ['won', won],
    ['draw', playCells(initTtt(1, {}), [0, 4, 8, 1, 7, 6, 2, 5, 3])],
  ];
}

const SIZES: readonly (readonly [number, number])[] = [
  [24, 10],
  [32, 11],
  [44, 18],
  [60, 23],
  [60, 28],
  [77, 23],
  [91, 39],
  [117, 39],
  [157, 49],
  [10, 4],
  [3, 2],
];

describe('tic-tac-toe layout', () => {
  it('keeps the board inside the view, cells about square, and maps clicks back', () => {
    for (const [w, h] of SIZES) {
      const lay = tttLayout(w, h);
      const b = lay.board;
      if (w >= 24) {
        expect(b.x + b.width).toBeLessThanOrEqual(w);
        expect(b.y + b.height).toBeLessThanOrEqual(h);
      }
      if (lay.ch > 1) expect(lay.cw).toBe(2 * lay.ch + 1);
      // In the middle of the view, the lines clear of the board.
      expect(Math.abs(2 * b.x + b.width - w), `${w}x${h}`).toBeLessThanOrEqual(1);
      if (lay.header !== undefined) expect(lay.header).toBeLessThan(b.y);
      if (lay.status !== undefined) expect(lay.status).toBeGreaterThanOrEqual(b.y + b.height);
      for (let i = 0; i < 9 && w >= 24; i++) {
        const r = cellRect(lay, i);
        expect(cellAt(lay, r.x + Math.floor(r.width / 2), r.y + Math.floor(r.height / 2))).toBe(i);
      }
    }
    expect(tttLayout(44, 18).header).toBeDefined();
    // The board uses the window: most of its height from 60x20 up.
    for (const [w, h] of [[57, 19], [77, 23], [117, 39], [157, 47]] as const) expect(tttLayout(w, h).board.height, `${w}x${h}`).toBeGreaterThanOrEqual(h * 0.7);
  });
});

describe('tic-tac-toe renderer', () => {
  for (const [name, st] of states()) {
    for (const tier of [0, 1, 2] as const) {
      for (const depth of ['truecolor', '16', 'mono'] as const) {
        if (tier > 0 && depth === '16') continue;
        it(`draws ${name} at every size (G${tier}, ${depth}) without gaps or broken cells`, () => {
          for (const [w, h] of SIZES) {
            const s = surface(w, h, tier, depth);
            s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
            ticTacToe.render(st, s, ctx());
            expect(s.toText().includes(SENTINEL), `${name} ${w}x${h}`).toBe(false);
            expect(checkSurfaceInvariants(s.storage)).toEqual([]);
            if (tier === 0) expect(s.toText()).toMatch(/^[\x20-\x7e\n]*$/);
          }
        });
      }
    }
  }

  it('names the seats from the local player and mode', () => {
    expect(seatNames('vs-ai', 0)).toEqual(['You', 'Bot']);
    expect(seatNames('vs-ai', 1)).toEqual(['Bot', 'You']);
    expect(seatNames('lan', 0)).toEqual(['You', 'Rival']);
    expect(seatNames('attract', 0)).toEqual(['', '']);
  });

  // GM-08: the renderer ignored the seat the host gave (always "Bot").
  it('draws the other seat’s own name from the match seats', () => {
    const seats = [
      { kind: 'local', name: 'You' },
      { kind: 'bot', name: 'Ada', level: 'hard' },
    ] as const;
    expect(seatNames('vs-ai', 0, seats)).toEqual(['You', 'Ada']);
    expect(seatNames('vs-ai', 1, [{ kind: 'bot', name: 'Turing', level: 'easy' }, { kind: 'local', name: 'Me' }])).toEqual(['Turing', 'You']);
    expect(seatNames('vs-ai', 0, [{ kind: 'local', name: 'You' }, { kind: 'bot', name: '  ', level: 'easy' }])).toEqual(['You', 'Bot']);
    const mid = playCells(initTtt(1, {}), [4, 0, 8]);
    const s = surface(77, 23);
    ticTacToe.render(mid, s, { ...ctx(), seats });
    expect(s.toText()).toContain('Ada is thinking');
    expect(s.toText()).not.toContain('Bot');
  });

  it('says how to place until the first mark is down, and lists no keys after that', () => {
    const text = (st: TttGame, w: number, h: number) => {
      const s = surface(w, h);
      ticTacToe.render(st, s, ctx());
      return s.toText();
    };
    for (const [w, h] of [[57, 19], [77, 23], [117, 39], [157, 47]] as const) {
      expect(text(initTtt(1, {}), w, h), `${w}x${h}`).toContain('Your move · 1-9, or arrows and Enter');
      const played = text(playCells(initTtt(1, {}), [4, 0]), w, h);
      expect(played, `${w}x${h}`).toContain('Your move');
      expect(played, `${w}x${h}`).not.toMatch(/Enter|arrows|1-9|menu|quit/);
    }
  });

  it('writes a mark like by hand, and shows it whole at once with reduced motion', () => {
    const at = (steps: number, reducedMotion: boolean) => {
      const st = playCells(initTtt(1, {}), [4]);
      st.lastFrames = steps;
      const s = surface(157, 47);
      ticTacToe.render(st, s, { ...ctx(), reducedMotion });
      const r = cellRect(tttLayout(157, 47), 4);
      let ink = 0;
      for (let y = r.y * 2; y < (r.y + r.height) * 2; y++) for (let x = r.x; x < r.x + r.width; x++) if (s.pixelAt(x, y) === TEST_THEME.players[0]) ink++;
      return ink;
    };
    expect(at(1, false)).toBeLessThan(at(5, false));
    expect(at(5, false)).toBeLessThan(at(20, false));
    expect(at(1, true)).toBe(at(20, true));
  });

  it('shows whose move it is, the tally, and the end of a round', () => {
    const [, empty, mid, won, draw] = [undefined, ...states().map(([, s]) => s)];
    const text = (st: TttGame, c = ctx(), w = 77, h = 23) => {
      const s = surface(w, h);
      ticTacToe.render(st, s, c);
      return s.toText();
    };
    expect(text(empty!)).toContain('Your move');
    expect(text(mid!)).toContain('Bot is thinking');
    expect(text(won!)).toContain('You win!');
    expect(text(won!, ctx('vs-ai', 1))).toContain('Bot wins');
    expect(text(draw!)).toContain('Draw');
    for (const [w, h] of [[77, 23], [44, 18], [32, 11]] as const) expect(text(won!, ctx(), w, h), `${w}x${h}`).toMatch(/X {2}You {2}1 +0 {2}Bot {2}O/);
    // The hint comes once Enter works.
    expect(text(won!)).toContain('Enter: next round');
    const fresh = structuredClone(won!);
    fresh.overFrames = 3;
    expect(text(fresh)).not.toContain('Enter');
    expect(text(won!, { ...ctx(), menuOpen: true })).not.toContain('Enter');
    expect(text(mid!, ctx(), 77, 23)).toMatch(/[2-9]/);
    expect(text(won!, ctx('attract'))).not.toContain('Enter');
  });

  it('draws marks as ASCII art on plain terminals', () => {
    const st = states()[1]![1];
    const s = surface(77, 23, 0);
    ticTacToe.render(st, s, ctx());
    const t = s.toText();
    expect(t).toContain('\\ /');
    expect(t).toContain('.-.');
  });

  it('never changes the state it draws, and draws a title card everywhere', () => {
    for (const [, st] of states()) {
      const before = canonicalHash(st);
      ticTacToe.render(st, surface(117, 39), ctx());
      expect(canonicalHash(st)).toBe(before);
    }
    for (const [w, h] of SIZES) {
      for (const tier of [0, 1] as const) {
        const s = surface(w, h, tier);
        s.fill({ x: 0, y: 0, width: w, height: h }, {}, SENTINEL);
        ticTacToe.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
        expect(s.toText().includes(SENTINEL)).toBe(false);
        expect(checkSurfaceInvariants(s.storage)).toEqual([]);
      }
    }
    const s = surface(44, 18);
    ticTacToe.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
    expect(s.toText()).toContain('TIC-TAC-TOE');
  });
});

describe('tic-tac-toe attract demo', () => {
  it('is a custom demo at a valid rate with 3–5 seeds', () => {
    expect(TTT_DEMO.kind).toBe('custom');
    expect(demoFps(TTT_DEMO)).toBe(10);
    expect(DEMO_SEEDS.length).toBeGreaterThanOrEqual(3);
    expect(DEMO_SEEDS.length).toBeLessThanOrEqual(5);
  });

  it('opens with the scripted fork, won by X inside three seconds', () => {
    for (const seed of DEMO_SEEDS) {
      const run = new TttDemoRun({ width: 44, height: 18 }, seed);
      const frames = Math.ceil((FORK_SCRIPT.length * SCRIPT_GAP) / 3) + 1;
      for (let i = 0; i < frames; i++) run.step();
      expect(frames / 10).toBeLessThan(3);
      expect(run.state.winner).toBe(0);
      expect(run.state.line).toEqual([2, 4, 6]);
    }
  });

  it('plays further rounds with bots', () => {
    const run = new TttDemoRun({ width: 44, height: 18 }, DEMO_SEEDS[1]!);
    for (let i = 0; i < 180; i++) run.step();
    expect(run.state.round).toBeGreaterThanOrEqual(2);
  });

  for (const [w, h] of [
    [32, 11],
    [44, 18],
    [60, 28],
  ] as const) {
    it(`keeps step plus draw within the demo budget at ${w}×${h}`, () => {
      const view = surface(w, h);
      runDemoHeadless(ticTacToe, view, { theme: TEST_THEME, frames: 40 });
      const report = runDemoHeadless(ticTacToe, view, { theme: TEST_THEME, index: 1 });
      expect(report.frameMs.length).toBeGreaterThan(100);
      expect(report.meanFrameMs).toBeLessThan(DEMO_FRAME_BUDGET_MS * TIME_SLACK);
      expect(framesOver(report)).toBeLessThanOrEqual(Math.ceil(report.frameMs.length * 0.05));
    });
  }
});
