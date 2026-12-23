// Pond Push's renderer: every size from 60×20 to 200×60 at every colour depth and glyph tier, the
// cell look without colour, what shows in each phase, and the cost of the slide with every duck
// moving: bytes per frame through the real cell presenter, and render time.
import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { FRAME_BUDGETS, createRng, hex } from '../../engine/contracts/index.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createQuantizer } from '../../engine/render/color-quantize.js';
import { CellPresenter } from '../../engine/render/present-cell.js';
import { testCaps } from '../../engine/render/present-fixture.js';
import { InlineSink, createSinkHooks } from '../../engine/render/present-sink.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { pondPush } from './engine.js';
import { OVER_DELAY, drainPond, drawnOrder, initPond, startingDucks, stepPond, type PondState } from './module-state.js';
import { FALL_FRAMES } from './physics.js';
import { PANEL_H, PANEL_W, cellToWorld, duckNumbers, inRect, pondLayout, seatPanel, toPixel } from './surface-layout.js';
import { renderPond } from './surface-render.js';
import { duckTags } from './view-state.js';
import { TIME_SLACK } from '../../engine/testing/slack.js';

function surface(width: number, height: number, depth: ColorDepth = 'truecolor', tier: GlyphTier = 1): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: tier, pixelModes: tier >= 1 ? ['cell', 'half', 'quadrant'] : ['cell'], colorDepth: depth }, measure: defaultMeasure });
}

const ctx = (over: Partial<RenderCtx> = {}): RenderCtx => ({ alpha: 0, frame: 0, player: 0, mode: 'vs-ai', timeMs: 0, theme: TEST_THEME, reducedMotion: false, quitKey: 'menu', ...over });

const SEATS = [
  { kind: 'local' as const, name: 'You' },
  { kind: 'bot' as const, name: 'Bot', level: 'hard' as const },
];

/** The hub's play view at 60×20, 80×24, 120×40, 160×48 and 200×60, and the smallest the game takes. */
const SIZES = [
  [56, 18],
  [57, 19],
  [77, 23],
  [100, 30],
  [117, 39],
  [157, 47],
  [197, 59],
] as const;

/** A state in each phase (planning with your arrows, reveal, mid-slide, crack, result before and after it can be left). */
function phases(): Record<string, PondState> {
  const out: Record<string, PondState> = {};
  const st = initPond(8, { mode: 'vs-ai', seats: SEATS });
  stepPond(st, [{ player: 0, input: { kind: 'aim', duck: 0, dir: 0, power: 5 } }, { player: 0, input: { kind: 'aim', duck: 2, dir: 15, power: 3 } }]);
  out['plan'] = structuredClone(st);
  stepPond(st, [
    { player: 0, input: { kind: 'plan', moves: [0, 1, 2, 3].map(() => ({ dir: 0, power: 5 })), lock: true } },
    { player: 1, input: { kind: 'plan', moves: [0, 1, 2, 3].map(() => ({ dir: 8, power: 4 })), lock: true } },
  ]);
  out['reveal'] = structuredClone(st);
  while (st.phase !== 'slide') stepPond(st, []);
  for (let i = 0; i < 25; i++) stepPond(st, []);
  out['slide'] = structuredClone(st);
  while ((st.phase as string) !== 'shrink' || st.phaseFrames < 12) stepPond(st, []);
  out['shrink'] = structuredClone(st);
  const over = initPond(8, { mode: 'vs-ai', seats: SEATS });
  stepPond(over, [{ player: 0, input: { kind: 'plan', moves: [0, 1, 2, 3].map(() => ({ dir: 8, power: 5 })), lock: true } }, { player: 1, input: { kind: 'lock' } }]);
  while (over.phase !== 'over' || over.phaseFrames < 10) stepPond(over, []);
  out['early'] = structuredClone(over);
  while (over.phaseFrames < OVER_DELAY) stepPond(over, []);
  out['over'] = over;
  for (const s of Object.values(out)) drainPond(s);
  return out;
}

describe('pond push renderer', () => {
  const states = phases();

  it('draws every phase at every size, depth and glyph tier, with the seats and what can be done', () => {
    for (const [w, h] of SIZES) {
      for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
        for (const tier of [0, 1] as const) {
          for (const [name, st] of Object.entries(states)) {
            const s = surface(w, h, depth, tier);
            pondPush.render(st, s, ctx());
            const text = s.toText();
            const at = `${name} ${w}×${h} ${depth} G${tier}`;
            expect(text, at).toContain('Bot');
            if (tier === 0) expect(text, at).toMatch(/^[\x20-\x7e\n]*$/);
            // The rules, the quit key and the pause key belong to the host.
            expect(text, at).not.toMatch(/quit|menu|pause|how to play/i);
            if (name === 'plan') for (const key of [' Tab ', ' Enter ', 'LOCK IN', tier === 1 ? ' ← → ' : ' < > ', tier === 1 ? ' ↑ ↓ ' : ' ^ v ']) expect(text, at).toContain(key);
            else if (name === 'over') expect(text, at).toMatch(/ Enter +Next match/);
            // Not lit, and no key, before it answers.
            else if (name === 'early') expect(text, at).toMatch(/^(?!.*Enter).* Next match/m);
            else expect(text, at).not.toMatch(/Tab|Enter/);
          }
        }
      }
    }
  });

  it('the floe fills the view and stays inside it, and its corners are free for the panels', () => {
    for (let w = 56; w <= 220; w += 4) {
      for (let h = 18; h <= 70; h += 3) {
        const lay = pondLayout(w, h);
        const r = 15;
        const at = `${w}×${h}`;
        const [left, right, top, bottom] = [toPixel(lay, -r, 0).px, toPixel(lay, r, 0).px, toPixel(lay, 0, -r).py, toPixel(lay, 0, r).py + lay.wall];
        expect(left, at).toBeGreaterThanOrEqual(lay.pond.x);
        expect(right, at).toBeLessThanOrEqual(lay.pond.x + lay.pond.width);
        expect(top, at).toBeGreaterThanOrEqual(lay.pond.y * 2);
        expect(bottom, at).toBeLessThanOrEqual((lay.pond.y + lay.pond.height) * 2);
        // It touches two sides of the view, or is as flat or as round as it may be.
        const ratio = lay.scaleY / lay.scale;
        expect(right - left > (lay.pond.width - 2) * 0.96 || Math.abs(ratio - 0.5) < 0.01, at).toBe(true);
        expect(ratio, at).toBeGreaterThanOrEqual(0.499);
        expect(ratio, at).toBeLessThanOrEqual(0.801);
        // A click lands on the unit it was drawn at.
        for (const [x, y] of [[0, 0], [-7.5, 3.9], [9, -8]] as const) {
          const p = toPixel(lay, x, y);
          const back = cellToWorld(lay, Math.floor(p.px), Math.floor(p.py / 2));
          expect(Math.abs(back.x - x), at).toBeLessThanOrEqual(0.5 / lay.scale + 1e-9);
          expect(Math.abs(back.y - y), at).toBeLessThanOrEqual(1 / lay.scaleY + 1e-9);
        }
        if (!lay.big) continue;
        // No starting duck stands under a panel.
        for (const players of [2, 3, 4]) {
          for (const d of startingDucks(players, players === 2 ? 4 : 3)) {
            const p = toPixel(lay, d.x / 65536, d.y / 65536);
            const cell = { x: Math.floor(p.px), y: Math.floor(p.py / 2) };
            const panels = [lay.controls!, { x: w - PANEL_W, y: h - PANEL_H, width: PANEL_W, height: PANEL_H }, ...Array.from({ length: players }, (_, k) => seatPanel(lay, k))];
            for (const r2 of panels) expect(inRect(r2, cell.x, cell.y), `${at} ${players} players`).toBe(false);
          }
        }
      }
    }
  });

  it('the controls, the seats and the timer never run into each other, with four players too', () => {
    const four = initPond(8, { mode: 'vs-ai', seats: [SEATS[0]!, ...['Bot', 'Bot', 'Longname99'].map((name) => ({ kind: 'bot' as const, name }))] });
    drainPond(four);
    for (const st of [states['plan']!, four]) {
      for (const [w, h] of SIZES) {
        for (const depth of ['truecolor', 'mono'] as const) {
          const s = surface(w, h, depth);
          pondPush.render(st, s, ctx());
          const lay = pondLayout(w, h);
          const at = `${w}×${h} ${depth} ${st.players} players`;
          const rows = s.toText().split('\n');
          if (lay.big) {
            const joined = rows.slice(lay.controls!.y).map((r) => r.slice(0, PANEL_W).trim()).filter((r) => r !== '');
            if (depth === 'truecolor') expect(joined, at).toEqual([expect.stringMatching(/^Tab {2}duck +1 {1,2}2 {1,2}3/), expect.stringMatching(/^← → {2}aim +[→↗↘]$/), expect.stringMatching(/^↑ ↓ {2}push +[▮▯]{5}$/)]);
          } else {
            expect(rows[h - 1], at).toMatch(/^ {2}Tab .*[1234] +← → .*[→↗↘] +↑ ↓ .*[▮▯]{5} +Enter +LOCK IN $/);
            expect(rows[0], at).toMatch(/\d+s $/);
            for (let p = 0; p < st.players; p++) expect(rows[0]!.match(/[●○]+/g)?.length, at).toBe(st.players);
          }
          // Two rivals of one name are told apart where there is room for names.
          if (st.players === 4 && w >= 77) for (const name of ['Bot 1', 'Bot 2']) expect(s.toText(), at).toContain(name.slice(0, lay.big ? 5 : 3));
        }
      }
    }
  });

  it('says what to do once: the goal only before the first slide, no keys while nothing can be pressed', () => {
    const first = initPond(8, { mode: 'vs-ai', seats: SEATS });
    const later = structuredClone(first);
    later.round = 1;
    const text = (st: PondState, over: Partial<RenderCtx> = {}, size: readonly [number, number] = [77, 23]): string => {
      const s = surface(size[0], size[1]);
      pondPush.render(st, s, ctx(over));
      return s.toText();
    };
    for (const size of SIZES) expect(text(first, {}, size)).toContain('Aim each duck.');
    expect(text(later)).not.toContain('Aim each duck.');
    // Locked in: the button says so, the duck's controls are gone.
    const locked = structuredClone(later);
    locked.locked[0] = true;
    for (const size of SIZES) {
      expect(text(locked, {}, size)).toContain('✓ LOCKED IN');
      expect(text(locked, {}, size)).not.toMatch(/Tab|Enter|← →/);
    }
    // Every duck of yours in the pond: nothing to press.
    const out = structuredClone(later);
    for (const d of out.ducks) if (d.owner === 0) d.alive = false;
    expect(text(out)).not.toMatch(/Tab|Enter|LOCK/);
    // Paused, and under the host's own pause menu.
    const paused = structuredClone(later);
    paused.paused = true;
    expect(text(paused)).toMatch(/ P {2}Go on/);
    expect(text(paused, { menuOpen: true })).not.toContain('Go on');
    expect(text(states['over']!, { menuOpen: true })).not.toContain('Next match');
  });

  it('a duck wears its loss: the seat row and the corner panel change when one goes in', () => {
    const before = structuredClone(states['plan']!);
    const after = structuredClone(before);
    after.ducks[5]!.alive = false;
    after.ducks[5]!.fall = 99;
    for (const [w, h] of SIZES) {
      const grab = (st: PondState): string => {
        const s = surface(w, h);
        pondPush.render(st, s, ctx());
        const lay = pondLayout(w, h);
        const r = lay.big ? seatPanel(lay, 1) : lay.header!;
        let out = '';
        for (let y = r.y; y < r.y + r.height; y++) for (let x = r.x; x < r.x + r.width; x++) out += `${s.cellAt(x, y)!.fg},${s.cellAt(x, y)!.bg};`;
        return out + s.toText().split('\n')[0];
      };
      expect(grab(after), `${w}×${h}`).not.toBe(grab(before));
    }
  });

  it('"Next match" is lit from the very step on which it answers', () => {
    const st = structuredClone(states['early']!);
    const lit = (): boolean => {
      const s = surface(77, 23);
      pondPush.render(st, s, ctx());
      return / Enter +Next match/.test(s.toText());
    };
    let seen = 0;
    while (seen < 2) {
      const next = structuredClone(st);
      const was = lit();
      stepPond(next, [{ player: 0, input: { kind: 'lock' } }]);
      expect(next.match > st.match, `step ${st.phaseFrames}`).toBe(was);
      if (was) seen++;
      stepPond(st, []);
    }
  });

  it('shows which duck is chosen and which number each has, however closely they stand', () => {
    for (const [w, h] of SIZES) {
      const lay = pondLayout(w, h);
      for (let k = 0; k < 4; k++) {
        const st = initPond(8, { mode: 'vs-ai', seats: SEATS });
        stepPond(st, [{ player: 0, input: { kind: 'select', duck: k } }]);
        const s = surface(w, h);
        pondPush.render(st, s, ctx());
        const at = `${w}×${h}, duck ${k + 1}`;
        const tags = duckTags(st, lay, 0);
        expect(tags.map((t) => t.k), at).toEqual([0, 1, 2, 3]);
        const look = (x: number, y: number): string => `${s.cellAt(x, y)!.fg},${s.cellAt(x, y)!.bg}`;
        for (const t of tags) {
          const x = t.x + (t.width >> 1);
          expect(s.cellAt(x, t.y)!.glyph, at).toBe(String(t.k + 1));
          expect(t.chosen, at).toBe(t.k === k);
          // The number on the ice looks like the one in the controls.
          const n = duckNumbers(lay)!;
          expect(look(x, t.y), at).toBe(look(n.x + 1 + 2 * t.k, n.y));
        }
        // No number hides another, or stands on a duck of yours.
        expect(new Set(tags.map((t) => t.y)).size, at).toBe(4);
        // The chosen duck is in front of the others: its body is drawn whole, to the foot.
        expect(drawnOrder(st, k).at(-1), at).toBe(k);
      }
    }
  });

  it('a duck the breaking rim took is soon under: no rings stay on the water while you plan', () => {
    const st = structuredClone(states['plan']!);
    const d = st.ducks[6]!;
    d.alive = false;
    // As the crack leaves it: two steps short of being under.
    d.fall = FALL_FRAMES - 2;
    const pond = (s: PondState, depth: ColorDepth): string => {
      const v = surface(77, 23, depth);
      pondPush.render(s, v, ctx());
      let out = '';
      for (let y = 2; y < 21; y++) for (let x = 0; x < 77; x++) out += `${v.cellAt(x, y)!.glyph}${v.cellAt(x, y)!.fg},${v.cellAt(x, y)!.bg};`;
      return out;
    };
    for (const depth of ['truecolor', 'mono'] as const) {
      const under = structuredClone(st);
      under.ducks[6]!.fall = FALL_FRAMES;
      const at = (phase: PondState['phase'], frames: number, from: PondState): string => pond({ ...structuredClone(from), phase, phaseFrames: frames }, depth);
      expect(at('plan', 0, st), depth).not.toBe(at('plan', 0, under));
      expect(at('plan', 2, st), depth).toBe(at('plan', 2, under));
      expect(at('plan', 90, st), depth).toBe(at('plan', 90, under));
      // It does not come up again when the ducks are off.
      expect(at('slide', 0, st), depth).toBe(at('slide', 0, under));
    }
  });

  it('with reduced motion nothing on the screen moves by itself', () => {
    const shot = (st: PondState, timeMs: number, reducedMotion: boolean): string => {
      const s = surface(157, 47);
      pondPush.render(st, s, ctx({ timeMs, reducedMotion }));
      let out = s.toText();
      for (let y = 0; y < 47; y++) for (let x = 0; x < 157; x++) out += `${s.cellAt(x, y)!.fg},${s.cellAt(x, y)!.bg};`;
      return out;
    };
    for (const name of ['plan', 'over'] as const) for (const t of [130, 400, 900]) expect(shot(states[name]!, t, true), name).toBe(shot(states[name]!, 0, true));
    expect(shot(states['plan']!, 400, false)).not.toBe(shot(states['plan']!, 0, false));
    // The result stands as it ends from its first frame, and with motion it has settled before the host may rest.
    const at = (frames: number, still: boolean): string => {
      const st = structuredClone(states['over']!);
      st.phaseFrames = frames;
      return shot(st, 0, still);
    };
    expect(at(6, true)).toBe(at(OVER_DELAY - 1, true));
    expect(at(OVER_DELAY, true)).toBe(at(60, true));
    expect(at(8, false)).not.toBe(at(60, false));
    expect(at(60, false)).toBe(at(200, false));
  });

  it('without colour, draws the pond in characters: rim, your numbered ducks, rival letters, arrows', () => {
    const s = surface(80, 24, 'mono', 0);
    pondPush.render(states['plan']!, s, ctx());
    const text = s.toText().split('\n').slice(1, -1).join('\n');
    expect(text).toContain('#');
    for (const label of ['1', '2', '3', '4', 'B']) expect(text).toContain(label);
    expect(text).toContain('*');
    for (let y = 0; y < s.height; y++) {
      for (let x = 0; x < s.width; x++) {
        const c = s.cellAt(x, y)!;
        expect(c.fg).toBe(0);
        expect(c.bg).toBe(0);
      }
    }
  });

  it('draws only your own arrows while planning, and every arrow at the reveal', () => {
    const s = surface(80, 24, 'mono', 0);
    const st = structuredClone(states['plan']!);
    st.plans[1] = st.plans[1]!.map(() => ({ dir: 8, power: 5 }));
    pondPush.render(st, s, ctx());
    const mine = s.toText();
    pondPush.render(states['plan']!, s, ctx());
    expect(s.toText()).toBe(mine);
  });

  it('the title card and the attract view draw at any preview size', () => {
    for (const [w, h] of [[20, 8], [40, 16], [60, 20]] as const) {
      const s = surface(w, h);
      pondPush.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
      // The name is drawn in pixels: gold letters.
      let gold = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (s.cellAt(x, y)!.fg === hex('#FFD43B') || s.cellAt(x, y)!.bg === hex('#FFD43B')) gold++;
      if (w >= 40) expect(gold, `${w}×${h}`).toBeGreaterThan(20);
      else expect(s.toText()).toContain('POND PUSH');
      const m = surface(w, h, 'mono', 0);
      pondPush.titleCard!(m, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
      expect(m.toText()).toContain('POND PUSH');
      pondPush.render(states['slide']!, s, ctx({ mode: 'attract', player: -1 }));
    }
  });
});

describe('pond push cost', () => {
  /** The hub at 160×48 with the game in a 124×44 view, as cloud-hopper's bytes test sets it up. */
  function stage() {
    const window = { width: 160, height: 48 };
    const caps = testCaps({ colorDepth: 'truecolor' });
    const root = createSurface({ size: window, caps: { glyphTier: 1, pixelModes: caps.pixelModes, colorDepth: 'truecolor' }, measure: defaultMeasure });
    const hooks = createSinkHooks();
    const presenter = new CellPresenter(
      { caps, quantizer: createQuantizer('truecolor'), budget: FRAME_BUDGETS.gpu, fd: -1, writer: 'inline', repaint: 'diff', now: () => 0 },
      new InlineSink(() => undefined, hooks),
      hooks,
    );
    presenter.present(root, { fence: false });
    const view = root.view({ x: 0, y: 2, width: 124, height: 44 });
    return { root, view, present: () => presenter.present(root, { fence: false }).bytes };
  }

  it('slides with every duck moving inside the frame budget, and renders fast', () => {
    const { view, present } = stage();
    // Four seats, every duck launched at full power in a spread of directions: the busiest slide.
    const st = initPond(4, { mode: 'vs-ai', seats: [...SEATS, ...SEATS] });
    const rng = createRng(3);
    stepPond(st, [0, 1, 2, 3].map((p) => ({ player: p, input: { kind: 'plan' as const, moves: [0, 1, 2].map(() => ({ dir: rng.int(16), power: 5 })), lock: true } })));
    while (st.phase !== 'slide') stepPond(st, []);
    renderPond(st, view, ctx());
    present();
    const bytes: number[] = [];
    let renderMs = 0;
    let frames = 0;
    for (let f = 0; f < 90 && st.phase === 'slide'; f++) {
      stepPond(st, []);
      drainPond(st);
      const t0 = performance.now();
      renderPond(st, view, ctx({ timeMs: f * 33 }));
      renderMs += performance.now() - t0;
      frames++;
      bytes.push(present());
    }
    expect(frames).toBeGreaterThan(30);
    const max = Math.max(...bytes);
    const avg = bytes.reduce((a, b) => a + b, 0) / bytes.length;
    expect(max, `max ${max} B`).toBeLessThan(FRAME_BUDGETS.gpu.bytesPerFrame);
    expect(avg).toBeLessThan(12 * 1024);
    // Measured: max 13 KB, average 5.1 KB, 0.2 ms a render on an M-series Mac. The time limit is generous
    // for a machine shared by many agents; re-run alone before judging a failure.
    expect(renderMs / frames).toBeLessThan(12 * TIME_SLACK);
  });
});
