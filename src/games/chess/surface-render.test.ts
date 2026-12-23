import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, PixelMode, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { DEFAULT_COLOR } from '../../engine/contracts/index.js';
import { DEMO_FRAME_BUDGET_MS, demoFps, runDemoHeadless } from '../../engine/game/demo.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { CHESS_DEMO, ChessDemoRun, DEMO_GAMES, DEMO_SEEDS, LINGER, MOVE_GAP } from './demo.js';
import { chess } from './engine.js';
import { parseSq } from './logic.js';
import { NEXT_DELAY, drainChess, initChess, setPosition, stepChess, turnSeat, type ChessGame } from './module-state.js';
import { cellAt, cellRect, chessLayout, setupLayout } from './surface-layout.js';
import { boardLook, glyphCol, glyphRow, seatNames } from './surface-render.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

const SENTINEL = '¤';

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

const ctx = (mode: RenderCtx['mode'] = 'vs-ai', player = 0): RenderCtx => ({ timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player, mode });

function playSan(st: ChessGame, sans: readonly string[]): ChessGame {
  for (const san of sans) {
    const i = st.legalSan.findIndex((s) => s === san || s.replace(/[+#]$/, '') === san);
    if (i < 0) throw new Error(`no ${san}`);
    const m = st.legal[i]!;
    stepChess(st, [{ player: turnSeat(st), input: { kind: 'play', from: m & 63, to: (m >> 6) & 63, promo: (m >> 12) & 7 } }]);
  }
  drainChess(st);
  return st;
}

const quick = (): ChessGame => initChess(1, { mode: 'vs-ai', options: { side: 'white' } });

function states(): [string, ChessGame][] {
  const mate = playSan(quick(), ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7']);
  for (let i = 0; i < NEXT_DELAY * 2; i++) stepChess(mate, []);
  const held = playSan(quick(), ['e4', 'e5']);
  stepChess(held, [{ player: 0, input: { kind: 'play', from: parseSq('g1'), to: parseSq('g1'), promo: 0 } }]);
  stepChess(held, [{ player: 0, input: { kind: 'type', text: 'N' } }]);
  const promo = quick();
  setPosition(promo, '8/P6k/8/8/8/8/8/4K3 w - - 0 1');
  stepChess(promo, [{ player: 0, input: { kind: 'play', from: parseSq('a7'), to: parseSq('a8'), promo: 0 } }]);
  const clocked = playSan(initChess(1, { mode: 'vs-ai', options: { side: 'black', clock: '5+3' } }), ['d4', 'Nf6', 'c4']);
  const draw = quick();
  setPosition(draw, 'k7/8/1Q6/8/8/8/8/4K3 w - - 0 1');
  playSan(draw, ['Qc7']);
  return [
    ['setup', initChess(1, { mode: 'vs-ai' })],
    ['start', quick()],
    ['typing', held],
    ['check', playSan(quick(), ['e4', 'f6', 'Qh5'])],
    ['promotion', promo],
    ['clock', clocked],
    ['mate', mate],
    ['stalemate', draw],
  ];
}

/** The three sizes the acceptance names, a hub game area, the minimum, and preview thumbnails. */
const SIZES: readonly (readonly [number, number])[] = [
  [80, 24],
  [120, 40],
  [200, 60],
  [77, 23],
  [117, 39],
  [60, 28],
  [44, 18],
  [36, 12],
  [24, 10],
  [10, 4],
  [3, 2],
];

describe('chess layout', () => {
  it('keeps the board inside the view, squares square, labels and words beside or around it, and maps clicks back', () => {
    for (const [w, h] of SIZES) {
      const lay = chessLayout(w, h);
      const b = lay.board;
      if (w >= 24) {
        expect(b.x + b.width, `${w}x${h}`).toBeLessThanOrEqual(w);
        expect(b.y + b.height, `${w}x${h}`).toBeLessThanOrEqual(h);
        expect(b.x).toBeGreaterThanOrEqual(0);
      }
      if (lay.sw >= 2) expect(lay.sw).toBe(2 * lay.sh);
      // The words under the board, clear of the board and of its file labels.
      if (lay.status >= 0) {
        expect(lay.status, `${w}x${h}`).toBeGreaterThan(lay.fileY);
        expect(lay.status, `${w}x${h}`).toBeLessThan(h);
      }
      for (const [i, p] of lay.buttons.entries()) for (const q of lay.buttons.slice(i + 1)) expect(p.y !== q.y || p.x + p.width <= q.x || q.x + q.width <= p.x, `${w}x${h}`).toBe(true);
      if (lay.panel !== undefined) {
        expect(lay.panel.x).toBeGreaterThanOrEqual(b.x + b.width);
        expect(lay.panel.x + lay.panel.width).toBeLessThanOrEqual(w);
      }
      for (const btn of lay.buttons) {
        expect(btn.x + btn.width).toBeLessThanOrEqual(w);
        expect(btn.y < b.y || btn.y >= b.y + b.height || btn.x >= b.x + b.width).toBe(true);
      }
      for (let cell = 0; cell < 64 && w >= 24; cell++) {
        const r = cellRect(lay, cell);
        expect(cellAt(lay, r.x + Math.floor(r.width / 2), r.y + Math.floor(r.height / 2))).toBe(cell);
      }
      // Every view a game is played in says whose move it is (the line under the board).
      if (w >= 36 && h >= 12) expect(lay.status, `${w}x${h}`).toBeGreaterThanOrEqual(0);
    }
    // The board keeps the middle of the view where the panel fits beside it.
    for (const [w, h] of [[117, 39], [157, 47], [197, 59]] as const) {
      const b = chessLayout(w, h).board;
      expect(Math.abs(2 * b.x + b.width - w), `${w}x${h}`).toBeLessThanOrEqual(1);
    }
    expect(chessLayout(80, 24).sw).toBe(4);
    expect(chessLayout(120, 40).sw).toBe(8);
    expect(chessLayout(200, 60).sw).toBe(14);
    for (const [w, h] of [
      [80, 24],
      [120, 40],
      [200, 60],
    ] as const) {
      expect(chessLayout(w, h).panel).toBeDefined();
      expect(chessLayout(w, h).buttons).toHaveLength(3);
      const card = setupLayout(w, h);
      expect(card.card).toBeDefined();
      expect(card.card!.x + card.card!.width).toBeLessThanOrEqual(w);
    }
  });

  it('picks pixel sprites on big squares, glyphs or tiles on small ones, letters without colour', () => {
    expect(boardLook(false, true, 1, 8)).toBe('pixels');
    expect(boardLook(false, true, 1, 4)).toBe('glyphs');
    expect(boardLook(false, false, 0, 8)).toBe('tiles');
    expect(boardLook(true, true, 2, 14)).toBe('letters');
  });
});

describe('chess renderer', () => {
  for (const [name, st] of states()) {
    for (const tier of [0, 1, 2] as const) {
      for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
        if (tier === 2 && depth !== 'truecolor') continue;
        it(`draws ${name} at every size (G${tier}, ${depth}) without gaps or broken cells`, () => {
          for (const [w, h] of SIZES) {
            const s = surface(w, h, tier, depth);
            s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
            chess.render(st, s, ctx());
            expect(s.toText().includes(SENTINEL), `${name} ${w}x${h}`).toBe(false);
            expect(checkSurfaceInvariants(s.storage)).toEqual([]);
            if (tier === 0) expect(s.toText(), `${name} ${w}x${h}`).toMatch(/^[\x20-\x7e\n]*$/);
          }
        });
      }
    }
  }

  const text = (st: ChessGame, c: RenderCtx = ctx(), w = 80, h = 24, tier: GlyphTier = 1, depth: ColorDepth = 'truecolor'): string => {
    const s = surface(w, h, tier, depth);
    chess.render(st, s, c);
    return s.toText();
  };

  it('shows whose move it is, a check, the setup card, the promotion choice and the end of a game', () => {
    const all = Object.fromEntries(states());
    expect(text(all['setup']!)).toContain('NEW GAME');
    expect(text(all['start']!)).toContain('Your move · type e4, or arrows and Enter');
    expect(text(playSan(quick(), ['e4', 'e5']))).not.toContain('type e4');
    const after = playSan(quick(), ['e4']);
    expect(text(after)).toContain('Bot is thinking');
    expect(text(all['check']!, ctx('vs-ai', 1))).toContain('Check! Your move');
    expect(text(all['typing']!)).toMatch(/N▏ \d+ possible/);
    expect(text(all['promotion']!)).toContain('Promote');
    expect(text(all['mate']!)).toContain('Checkmate · You win');
    expect(text(all['mate']!)).toContain('Enter: new game');
    expect(text(all['mate']!, ctx('vs-ai', 1))).toContain('Checkmate · Bot wins');
    expect(text(all['stalemate']!)).toContain('Draw · Stalemate');
    expect(text(all['clock']!)).toMatch(/\d:\d\d/);
    expect(text(all['mate']!, ctx('attract'))).not.toContain('Enter');
    // The minimum size still says it.
    expect(text(all['start']!, ctx(), 36, 12)).toContain('Your move');
    // Nothing of ours behind the host's own card.
    expect(text(all['mate']!, { ...ctx(), menuOpen: true })).not.toContain('Enter');
    expect(text(all['mate']!, ctx(), 44, 18)).toContain('You win');
  });

  it('marks the squares the piece in hand can go to, and only those', () => {
    const st = quick();
    stepChess(st, [{ player: 0, input: { kind: 'confirm' } }]);
    expect(st.selected[0]).toBe(parseSq('e2'));
    for (const [tier, dot] of [
      [1, '•'],
      [0, '*'],
    ] as const) {
      const s = surface(80, 24, tier);
      chess.render(st, s, ctx());
      const lay = chessLayout(80, 24);
      const at = (sq: string) => s.cellAt(glyphCol(lay, parseSq(sq) & 7), glyphRow(lay, parseSq(sq) >> 3))!.glyph;
      expect(at('e3'), `G${tier}`).toBe(dot);
      expect(at('e4'), `G${tier}`).toBe(dot);
      expect(at('d3'), `G${tier}`).not.toBe(dot);
      expect(at('e5'), `G${tier}`).not.toBe(dot);
    }
  });

  it('names the seats from the local player, the mode and the match seats', () => {
    expect(seatNames('vs-ai', 0)).toEqual(['You', 'Bot']);
    expect(seatNames('vs-ai', 1)).toEqual(['Bot', 'You']);
    expect(seatNames('lan', 0)).toEqual(['You', 'Rival']);
    expect(seatNames('attract', 0)).toEqual(['', '']);
    expect(seatNames('vs-ai', 0, [{ kind: 'local', name: 'You' }, { kind: 'agent', name: 'Claude', provider: 'claude' } as never])).toEqual(['You', 'Claude']);
  });

  // CR-06: with Claude/Codex seats live, the opponent is named; its level is only the stand-in bot.
  it('names a Claude or Codex opponent on the setup card and in the panel instead of calling it a bot', () => {
    const seats = [{ kind: 'local' as const, name: 'You' }, { kind: 'provider' as const, name: 'Claude', provider: 'claude', level: 'normal' as const }];
    const withAgent = { ...ctx(), seats };
    const setup = initChess(1, { mode: 'vs-ai', seats });
    const card = text(setup, withAgent, 120, 40);
    expect(card).toContain('Backup');
    expect(card).not.toContain('Bot:');
    const playing = playSan(initChess(1, { mode: 'vs-ai', seats, options: { side: 'white' } }), ['e4']);
    const panel = text(playing, withAgent, 120, 40);
    expect(panel).toContain('Claude');
    expect(panel).not.toMatch(/Bot: (easy|normal|hard)/);
  });

  it('has its key on every button and says each thing once', () => {
    const st = playSan(quick(), ['e4', 'e5']);
    for (const [w, h] of [[57, 19], [77, 23], [117, 39], [157, 47]] as const) {
      const t = text(st, ctx(), w, h);
      for (const b of ['T Flip', 'U Undo', '^R Resign']) expect(t.split(b), `${b} at ${w}x${h}`).toHaveLength(2);
      expect(t.match(/Your move/g), `${w}x${h}`).toHaveLength(1);
      expect(t.match(/White/g), `${w}x${h}`).toHaveLength(1);
    }
  });

  it('shakes a refused square and lets a taken man crumble, but not with reduced motion', () => {
    const cells = (st: ChessGame, reducedMotion: boolean): string => {
      const s = surface(157, 47);
      chess.render(st, s, { ...ctx(), reducedMotion });
      const lay = chessLayout(157, 47);
      const out: number[] = [];
      for (let y = lay.board.y * 2; y < (lay.board.y + lay.board.height) * 2; y++) for (let x = lay.board.x; x < lay.board.x + lay.board.width; x++) out.push(s.pixelAt(x, y));
      return out.join();
    };
    const at = (st: ChessGame, patch: Partial<ChessGame>): ChessGame => Object.assign(structuredClone(st), patch);
    const st = quick();
    expect(cells(at(st, { bump: [12, 0] }), false)).not.toBe(cells(st, false));
    expect(cells(at(st, { bump: [12, 0] }), true)).toBe(cells(st, true));
    const taken = playSan(quick(), ['e4', 'd5', 'exd5']);
    const mid = cells(at(taken, { moveFrames: 2 }), false);
    expect(mid).not.toBe(cells(at(taken, { moveFrames: 2, captured: [] }), false));
    expect(cells(at(taken, { moveFrames: 2 }), true)).toBe(cells(at(taken, { moveFrames: 90 }), true));
  });

  it('slides a man over a glyph board too, but not with reduced motion', () => {
    const st = playSan(quick(), ['e4', 'e5', 'Qh5']);
    const queen = (moveFrames: number, reducedMotion: boolean): { x: number; y: number }[] => {
      const s = surface(77, 23);
      chess.render(Object.assign(structuredClone(st), { moveFrames }), s, { ...ctx(), reducedMotion });
      const b = chessLayout(77, 23).board;
      const out: { x: number; y: number }[] = [];
      // Her own colour tells White's queen from Black's: she is the one below the top row.
      for (let y = b.y; y < b.y + b.height; y++) for (let x = b.x; x < b.x + b.width; x++) if (s.cellAt(x, y)?.glyph === '♛') out.push({ x, y });
      return out.filter((q) => q.y > glyphRow(chessLayout(77, 23), 0));
    };
    expect(boardLook(false, true, 1, chessLayout(77, 23).sw)).toBe('glyphs');
    const [mid, home] = [queen(1, false), queen(90, false)];
    expect(mid).toHaveLength(1);
    expect(home).toHaveLength(1);
    expect(mid[0]!.x).toBeLessThan(home[0]!.x);
    expect(mid[0]!.y).toBeGreaterThan(home[0]!.y);
    expect(queen(1, true)).toEqual(home);
  });

  it('draws the men readably on every tier: glyphs, ASCII letters on plain terminals, letters without colour', () => {
    const st = states()[1]![1];
    expect(text(st, ctx(), 80, 24, 1)).toContain('♚');
    const plain = text(st, ctx(), 80, 24, 0);
    for (const ch of ['K', 'Q', 'R', 'B', 'N', 'P']) expect(plain).toContain(ch);
    const mono = text(st, ctx(), 80, 24, 1, 'mono');
    expect(mono).toContain('UPPERCASE White, lowercase Black');
    expect(mono).toMatch(/r +n +b +q +k +b +n +r/);
    expect(mono).toMatch(/R +N +B +Q +K +B +N +R/);
  });

  it('turns the board for the seat that plays Black, and back with flip', () => {
    const st = initChess(1, { mode: 'vs-ai', options: { side: 'black' } });
    const lay = chessLayout(80, 24);
    const files = (t: string) => t.split('\n')[lay.fileY]!.replace(/\s+/g, '');
    expect(files(text(st))).toContain('hgfedcba');
    stepChess(st, [{ player: 0, input: { kind: 'flip' } }]);
    expect(files(text(st))).toContain('abcdefgh');
  });

  it('never changes the state it draws, and draws a title card everywhere', () => {
    for (const [, st] of states()) {
      const before = canonicalHash(st);
      chess.render(st, surface(120, 40), ctx());
      chess.render(st, surface(36, 12, 0, 'mono'), ctx());
      expect(canonicalHash(st)).toBe(before);
    }
    for (const [w, h] of SIZES) {
      for (const tier of [0, 1] as const) {
        const s = surface(w, h, tier);
        s.fill({ x: 0, y: 0, width: w, height: h }, {}, SENTINEL);
        chess.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
        expect(s.toText().includes(SENTINEL)).toBe(false);
        expect(checkSurfaceInvariants(s.storage)).toEqual([]);
      }
    }
    const s = surface(44, 18);
    chess.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
    expect(s.toText()).toContain('CHESS');
  });
});

describe('chess attract demo', () => {
  it('is a custom demo at a valid rate with 3–5 seeds', () => {
    expect(CHESS_DEMO.kind).toBe('custom');
    expect(demoFps(CHESS_DEMO)).toBe(10);
    expect(DEMO_SEEDS.length).toBeGreaterThanOrEqual(3);
    expect(DEMO_SEEDS.length).toBeLessThanOrEqual(5);
  });

  it('replays every recorded game legally to a checkmate, then goes on to the next', () => {
    for (let g = 0; g < DEMO_GAMES.length; g++) {
      const run = new ChessDemoRun({ width: 44, height: 18 }, g);
      expect(run.game).toBe(g);
      const plies = DEMO_GAMES[g]!.split(' ').length;
      const frames = Math.ceil(((plies + 1) * MOVE_GAP) / 3) + 2;
      for (let i = 0; i < frames; i++) run.step();
      expect(run.finished, `game ${g}`).toBe(false);
      expect(run.state.phase, `game ${g}`).toBe('over');
      expect(run.state.reason, `game ${g}`).toBe('checkmate');
      for (let i = 0; i < Math.ceil(LINGER / 3) + 2; i++) run.step();
      expect(run.state.game).toBe(1);
      expect(run.game).toBe((g + 1) % DEMO_GAMES.length);
    }
  });

  for (const [w, h] of [
    [24, 10],
    [44, 18],
    [60, 28],
  ] as const) {
    it(`keeps step plus draw within the demo budget at ${w}×${h}`, () => {
      const view = surface(w, h);
      runDemoHeadless(chess, view, { theme: TEST_THEME, frames: 40 });
      const report = runDemoHeadless(chess, view, { theme: TEST_THEME, index: 1 });
      expect(report.frameMs.length).toBeGreaterThan(100);
      expect(report.meanFrameMs).toBeLessThan(DEMO_FRAME_BUDGET_MS * TIME_SLACK);
      expect(framesOver(report)).toBeLessThanOrEqual(Math.ceil(report.frameMs.length * 0.05));
    });
  }
});
