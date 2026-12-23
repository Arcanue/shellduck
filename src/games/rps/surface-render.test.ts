import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, PixelMode, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { DEFAULT_COLOR, createRng, resolveRgb } from '../../engine/contracts/index.js';
import { DEMO_FRAME_BUDGET_MS, demoFps, runDemoHeadless } from '../../engine/game/demo.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createQuantizer } from '../../engine/render/color-quantize.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES, tokensFor } from '../../tui/themes/index.js';
import { DEMO_SEEDS, RPS_DEMO } from './demo.js';
import { rps } from './engine.js';
import { RPS_KEYMAP } from './module-keymap.js';
import { COUNT_FRAMES, NEXT_DELAY, REVEAL_MIN, TARGET, drainRps, initRps, stepRps, type RpsGame } from './module-state.js';
import { callWidth } from './font.js';
import { SLEEVE_CUT, buttonAt, rpsLayout } from './surface-layout.js';
import { reasonText, seatNames } from './surface-render.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

const SENTINEL = '¤';
const ROCK = 0;
const PAPER = 1;
const SCISSORS = 2;

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

const ctx = (mode: RenderCtx['mode'] = 'vs-ai', player = 0): RenderCtx => ({ timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player, mode, quitKey: 'menu' });

function steps(st: RpsGame, n: number): RpsGame {
  for (let i = 0; i < n; i++) stepRps(st, []);
  drainRps(st);
  return st;
}

function throwBoth(st: RpsGame, a: number, b: number): RpsGame {
  stepRps(st, [{ player: 0, input: { kind: 'throw', move: a } }]);
  stepRps(st, [{ player: 1, input: { kind: 'throw', move: b } }]);
  drainRps(st);
  return st;
}

function revealed(a: number, b: number, settle = 20): RpsGame {
  return steps(throwBoth(initRps(1, {}), a, b), COUNT_FRAMES + 1 + settle);
}

function matchOver(): RpsGame {
  const st = initRps(1, {});
  for (let i = 0; i < TARGET; i++) {
    if (i > 0) {
      steps(st, REVEAL_MIN);
      stepRps(st, [{ player: 0, input: { kind: 'next' } }]);
    }
    throwBoth(st, PAPER, ROCK);
    steps(st, COUNT_FRAMES + 1);
  }
  return steps(st, NEXT_DELAY * 2);
}

function rpsStates(): [string, RpsGame][] {
  const mine = initRps(1, {});
  stepRps(mine, [{ player: 0, input: { kind: 'throw', move: SCISSORS } }]);
  const theirs = initRps(1, {});
  stepRps(theirs, [{ player: 1, input: { kind: 'throw', move: SCISSORS } }]);
  return [
    ['fresh', initRps(1, {})],
    ['my lock', steps(mine, 3)],
    ['their lock', steps(theirs, 3)],
    ['count', steps(throwBoth(initRps(1, {}), ROCK, PAPER), 14)],
    ['shoot', revealed(ROCK, SCISSORS, 2)],
    ['won round', revealed(ROCK, SCISSORS)],
    ['draw', revealed(PAPER, PAPER)],
    ['over', matchOver()],
  ];
}

/** The sizes every renderer test walks: tiny to huge, the three acceptance sizes included. */
const SIZES: readonly (readonly [number, number])[] = [
  [3, 2],
  [12, 6],
  [24, 10],
  [32, 12],
  [44, 18],
  [60, 23],
  [80, 24],
  [100, 30],
  [120, 40],
  [160, 48],
  [200, 60],
];

describe('rps layout', () => {
  it('keeps hands, buttons and call inside the view without overlaps, at every size', () => {
    for (const [w, h] of SIZES) {
      const lay = rpsLayout(w, h);
      const inside = (r: { x: number; y: number; width: number; height: number }) => r.x >= 0 && r.y >= 0 && r.x + r.width <= w && r.y + r.height <= h;
      if (w >= 24 && h >= 10) {
        for (const r of [lay.call, ...lay.buttons]) expect(inside(r), `${w}x${h} ${JSON.stringify(r)}`).toBe(true);
        // Pixel hands may stand over the sides: sleeve only, the same on both.
        const over = -Math.min(0, lay.hands[0].x);
        expect(over, `${w}x${h}`).toBeLessThanOrEqual(SLEEVE_CUT * lay.scale);
        expect(lay.hands[1].x + lay.hands[1].width - w, `${w}x${h}`).toBeLessThanOrEqual(over);
        for (const r of lay.hands) expect(inside({ ...r, x: 0, width: 1 }), `${w}x${h}`).toBe(true);
        if (lay.letters > 0) expect(lay.call.y + lay.call.height, `${w}x${h}`).toBeLessThanOrEqual(lay.hands[0].y);
        if (lay.tags !== undefined) for (const b of lay.buttons) expect(b.y, `${w}x${h}`).toBeGreaterThan(lay.tags);
        // One column in the middle: the hands and the buttons share its centre.
        expect(Math.abs(lay.hands[0].x + lay.hands[1].x + lay.hands[1].width - w), `${w}x${h}`).toBeLessThanOrEqual(1);
        if (lay.buttons.length === 3) expect(Math.abs(lay.buttons[0]!.x + lay.buttons[2]!.x + lay.buttons[2]!.width - w), `${w}x${h}`).toBeLessThanOrEqual(1);
        expect(lay.hands[0].x + lay.hands[0].width).toBeLessThanOrEqual(lay.hands[1].x);
        const handsBottom = lay.hands[0].y + lay.hands[0].height;
        for (const b of lay.buttons) expect(b.y, `${w}x${h}`).toBeGreaterThanOrEqual(handsBottom);
        if (lay.status !== undefined) for (const b of lay.buttons) expect(b.y + b.height).toBeLessThanOrEqual(lay.status);
        for (let m = 0; m < lay.buttons.length; m++) {
          const b = lay.buttons[m]!;
          expect(buttonAt(lay, b.x + Math.floor(b.width / 2), b.y + Math.floor(b.height / 2))).toBe(m);
        }
      }
    }
  });

  it('fills the window with the hands: twice the size at 120x40, pixels down to 60x20', () => {
    for (const [w, h, scale, boxed] of [
      [57, 19, 1, false],
      [77, 23, 1, true],
      [117, 39, 2, true],
      [157, 47, 2, true],
      [197, 59, 2, true],
    ] as const) {
      const lay = rpsLayout(w, h);
      expect(lay, `${w}x${h}`).toMatchObject({ hand: 'pixel', scale, boxed, labels: 'full' });
      expect(lay.buttons).toHaveLength(3);
      expect(lay.header).toBeDefined();
    }
    // The picker's preview sizes get ASCII hands.
    expect(rpsLayout(44, 18).hand).toBe('ascii');
    expect(rpsLayout(24, 10).hand).toBe('word');
  });
});

describe('rps renderer', () => {
  for (const [name, st] of rpsStates()) {
    for (const tier of [0, 1, 2] as const) {
      for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
        it(`draws ${name} at every size (G${tier}, ${depth}) without gaps or broken cells`, () => {
          for (const [w, h] of SIZES) {
            const s = surface(w, h, tier, depth);
            s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
            rps.render(st, s, ctx());
            expect(s.toText().includes(SENTINEL), `${name} ${w}x${h}`).toBe(false);
            expect(checkSurfaceInvariants(s.storage)).toEqual([]);
            if (tier === 0) expect(s.toText()).toMatch(/^[\x20-\x7e\n]*$/);
          }
        });
      }
    }
  }

  it("never draws the other seat's hidden throw, from either side", () => {
    for (const [w, h] of [
      [80, 24],
      [120, 40],
      [200, 60],
      [44, 18],
      [32, 12],
    ] as const) {
      for (const tier of [0, 1] as const) {
        const draw = (theirs: number, local: number) => {
          const st = initRps(1, {});
          const other = local === 0 ? 1 : 0;
          stepRps(st, [{ player: other, input: { kind: 'throw', move: theirs } }]);
          const s = surface(w, h, tier);
          rps.render(st, s, ctx('vs-ai', local));
          return `${s.toText()}\n${Array.from(s.storage.cells).join(',')}`;
        };
        for (const local of [0, 1]) {
          expect(draw(ROCK, local), `${w}x${h} G${tier} as ${local}`).toBe(draw(SCISSORS, local));
          expect(draw(PAPER, local)).toBe(draw(SCISSORS, local));
        }
      }
    }
    const st = initRps(1, {});
    stepRps(st, [{ player: 1, input: { kind: 'throw', move: SCISSORS } }]);
    const s = surface(80, 24);
    rps.render(st, s, ctx());
    expect(s.toText()).toContain('LOCKED IN');
    expect(s.toText()).not.toContain('SCISSORS');
  });

  it("names the local seat's own locked throw", () => {
    const s = surface(80, 24);
    rps.render(rpsStates()[1]![1], s, ctx());
    expect(s.toText()).toContain('SCISSORS');
    expect(s.toText()).toContain('choosing...');
  });

  it('shows the count, the reveal, the verdict and the end of a match', () => {
    const text = (st: RpsGame, c = ctx(), w = 80, h = 24) => {
      const s = surface(w, h);
      rps.render(st, s, c);
      return s.toText();
    };
    const all = Object.fromEntries(rpsStates());
    // Plain terminals spell the call out; half blocks draw it in letters.
    const plain = (st: RpsGame, c = ctx()) => {
      const s = surface(80, 24, 0);
      rps.render(st, s, c);
      return s.toText();
    };
    expect(text(all['fresh']!)).toContain('your throw?');
    expect(plain(all['count']!)).toContain('PAPER');
    expect(plain(all['shoot']!)).toContain('SHOOT!');
    expect(plain(all['won round']!)).toContain('YOU WIN');
    expect(text(all['won round']!)).toContain('Rock blunts scissors');
    expect(plain(all['draw']!)).toContain('DRAW');
    expect(plain(all['over']!, ctx('vs-ai', 1))).toContain('BOT WINS');
    expect(text(all['over']!)).toContain('Enter: next match');
    expect(text(all['won round']!)).not.toContain('Enter');
    expect(text(all['won round']!, { ...ctx(), seats: [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Ada', level: 'hard' }] })).toContain('ADA');
    expect(text(all['over']!, ctx('attract'))).not.toContain('Enter');
    // The host's own card is up: no prompt of ours behind it.
    expect(text(all['over']!, { ...ctx(), menuOpen: true })).not.toContain('Enter');
  });

  it('draws the call in letters, and a name with other letters as text', () => {
    const draw = (name: string) => {
      const s = surface(80, 24);
      rps.render(revealed(ROCK, PAPER), s, { ...ctx(), seats: [{ kind: 'local', name: 'You' }, { kind: 'bot', name, level: 'hard' }] });
      return s.toText();
    };
    expect(draw('Ada')).not.toContain('ADA WINS');
    expect(draw('Åsa')).toContain('ÅSA WINS');
    expect(callWidth('SHOOT!')).toBeGreaterThan(20);
    expect(callWidth('Å')).toBeUndefined();
  });

  it('never lets two words meet under the hands or in the names', () => {
    const long: RenderCtx['seats'] = [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Claude', level: 'hard' }];
    for (const [w, h] of [[57, 19], [77, 23], [117, 39], [157, 47], [197, 59]] as const) {
      const lay = rpsLayout(w, h);
      for (const [a, b] of [[ROCK, SCISSORS], [SCISSORS, PAPER], [PAPER, ROCK], [SCISSORS, SCISSORS]] as const) {
        const s = surface(w, h);
        rps.render(revealed(a, b), s, { ...ctx(), seats: long });
        const row = s.toText().split('\n')[lay.tags!]!.trim().split(/ (?=[A-Z])/).map((t) => t.trim());
        const reason = w === 57 && a === b ? [] : [reasonText(a, b)];
        expect(row, `${w}x${h}`).toEqual([['ROCK', 'PAPER', 'SCISSORS'][a], ...reason, ['ROCK', 'PAPER', 'SCISSORS'][b]]);
      }
    }
  });

  it('stands still with reduced motion, and moves without it', () => {
    const cells = (st: RpsGame, reducedMotion: boolean) => {
      const s = surface(157, 47);
      rps.render(st, s, { ...ctx(), reducedMotion });
      return Array.from(s.storage.cells).join(',');
    };
    const at = (n: number, reducedMotion: boolean) => cells(revealed(ROCK, SCISSORS, n), reducedMotion);
    expect(at(1, true)).toBe(at(3, true));
    expect(at(10, true)).toBe(at(30, true));
    expect(at(1, false)).not.toBe(at(3, false));
    expect(at(10, false)).not.toBe(at(30, false));
    const count = (n: number) => cells(steps(throwBoth(initRps(1, {}), ROCK, PAPER), n), true);
    expect(count(2)).toBe(count(6));
  });

  it('draws ASCII hands on plain terminals and pixel hands with half blocks', () => {
    const st = revealed(PAPER, ROCK);
    const plain = surface(80, 24, 0);
    rps.render(st, plain, ctx());
    expect(plain.toText()).toContain('_______)');
    const px = surface(80, 24, 1);
    rps.render(st, px, ctx());
    expect(px.toText()).toMatch(/[▀▄█]/);
  });

  it('names the seats and the reasons', () => {
    expect(seatNames('vs-ai', 0)).toEqual(['You', 'Bot']);
    expect(seatNames('vs-ai', 1)).toEqual(['Bot', 'You']);
    expect(seatNames('lan', 0)).toEqual(['You', 'Rival']);
    expect(seatNames('attract', 0)).toEqual(['', '']);
    expect(reasonText(PAPER, ROCK)).toBe('Paper covers rock');
    expect(reasonText(PAPER, SCISSORS)).toBe('Scissors cut paper');
    expect(reasonText(ROCK, ROCK)).toBe('Rock meets rock');
  });

  it('has its key on every throw button, and no list of keys', () => {
    const s = surface(157, 47);
    rps.render(initRps(1, {}), s, ctx());
    expect(s.toText()).toMatch(/R Rock .* P Paper .* S Scissors/);
    expect(s.toText()).not.toMatch(/Enter|Click|R \/ 1/);
    const chords = (id: string) => RPS_KEYMAP.bindings.find((b) => b.action === id)!.chords.map((c) => JSON.stringify(c));
    expect(chords('rps.rock').join()).toContain('"r"');
    expect(chords('rps.rock').join()).toContain('"1"');
    expect(chords('rps.paper').join()).toContain('"p"');
    expect(chords('rps.scissors').join()).toContain('"s"');
    expect(chords('rps.throw').join()).toContain('enter');
    for (const a of RPS_KEYMAP.actions) expect(a.description?.length ?? 0).toBeGreaterThan(0);
  });

  it('never changes the state it draws, and draws a title card everywhere', () => {
    for (const [, st] of rpsStates()) {
      const before = canonicalHash(st);
      rps.render(st, surface(200, 60), ctx());
      expect(canonicalHash(st)).toBe(before);
    }
    for (const [w, h] of SIZES) {
      for (const tier of [0, 1] as const) {
        const s = surface(w, h, tier);
        s.fill({ x: 0, y: 0, width: w, height: h }, {}, SENTINEL);
        rps.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
        expect(s.toText().includes(SENTINEL)).toBe(false);
        expect(checkSurfaceInvariants(s.storage)).toEqual([]);
      }
    }
    const s = surface(44, 18);
    rps.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
    expect(s.toText()).toContain('ROCK PAPER SCISSORS');
  });
});

describe('rps attract demo', () => {
  it('is a hard-bot demo at a valid rate with 3–5 seeds', () => {
    expect(RPS_DEMO.kind).toBe('bot');
    expect(demoFps(RPS_DEMO)).toBe(10);
    expect(DEMO_SEEDS.length).toBeGreaterThanOrEqual(3);
    expect(DEMO_SEEDS.length).toBeLessThanOrEqual(5);
  });

  it('never goes still: resting hands breathe, unless motion is reduced', () => {
    const still = (reducedMotion: boolean, phase: 'choose' | 'reveal', attract: boolean): boolean => {
      const st: RpsGame = { ...(phase === 'reveal' ? revealed(ROCK, PAPER) : initRps(1, {})), attract };
      const looks = [30, 36, 42, 48].map((phaseFrames) => {
        const s = surface(58, 30);
        rps.render({ ...st, phaseFrames }, s, { ...ctx(attract ? 'attract' : 'vs-ai'), reducedMotion });
        return Array.from({ length: 58 * 60 }, (_, i) => s.pixelAt(i % 58, Math.floor(i / 58))).join();
      });
      return new Set(looks).size === 1;
    };
    expect(still(false, 'choose', true)).toBe(false);
    expect(still(false, 'reveal', true)).toBe(false);
    expect(still(false, 'reveal', false)).toBe(false);
    // An open round in play is idle: nothing may move there.
    expect(still(false, 'choose', false)).toBe(true);
    expect(still(true, 'choose', true)).toBe(true);
    expect(still(true, 'reveal', true)).toBe(true);
  });

  it('reveals a round inside the first two seconds and plays whole matches', () => {
    for (const seed of DEMO_SEEDS) {
      const st = initRps(seed, { mode: 'attract' });
      const seats = [
        { kind: 'bot' as const, name: 'L', level: 'hard' as const },
        { kind: 'bot' as const, name: 'R', level: 'hard' as const },
      ];
      let firstReveal = -1;
      const rngs = [createRng(seed), createRng(seed + 1)];
      for (let f = 0; f < 30 * 60 && (firstReveal < 0 || st.match < 2); f++) {
        const inputs = [];
        for (const p of [0, 1]) {
          const i = rps.bot!(st, p, seats[p]!.level, rngs[p]!);
          if (i !== null) inputs.push({ player: p, input: i });
        }
        stepRps(st, inputs);
        drainRps(st);
        if (firstReveal < 0 && st.phase === 'reveal') firstReveal = f;
      }
      expect(firstReveal).toBeGreaterThan(0);
      expect(firstReveal / 30).toBeLessThan(2);
      expect(st.match).toBeGreaterThanOrEqual(2);
    }
  });

  for (const [w, h] of [
    [32, 12],
    [44, 18],
    [60, 28],
  ] as const) {
    it(`keeps step plus draw within the demo budget at ${w}×${h}`, () => {
      const view = surface(w, h);
      runDemoHeadless(rps, view, { theme: TEST_THEME, frames: 40 });
      const report = runDemoHeadless(rps, view, { theme: TEST_THEME, index: 1 });
      expect(report.frameMs.length).toBeGreaterThan(100);
      expect(report.meanFrameMs).toBeLessThan(DEMO_FRAME_BUDGET_MS * TIME_SLACK);
      expect(framesOver(report)).toBeLessThanOrEqual(Math.ceil(report.frameMs.length * 0.05));
    });
  }
});

// In 16 colours the theme's text is the terminal's own colour, which a pixel cannot be: large numbers
// and letters drawn in it left nothing on the screen.
describe('rps in 16 colours', () => {
  it('keeps the beaten hand in sight (a faded colour comes out black there)', () => {
    const s = surface(157, 47, 1, '16');
    rps.render(revealed(ROCK, PAPER, 40), s, { ...ctx(), theme: tokensFor(BUILTIN_THEMES[0]!, '16') });
    const q = createQuantizer('16');
    const lay = rpsLayout(157, 47);
    const slot = lay.hands[0];
    let lit = 0;
    for (let y = slot.y * 2; y < (slot.y + slot.height) * 2; y++) for (let x = slot.x; x < slot.x + slot.width; x++) {
      const c = resolveRgb(q.quantize(s.pixelAt(x, y)));
      if (c !== undefined && c !== 0) lit++;
    }
    expect(lit).toBeGreaterThan(300);
  });
});
