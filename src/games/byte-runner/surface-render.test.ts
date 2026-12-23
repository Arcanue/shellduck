import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, PixelMode, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { canonicalHash, runSimulation } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { byteRunner } from './engine.js';
import { createGame } from './logic.js';
import { Btn } from './module-keymap.js';
import { OVER_SKIP, initRunner, stepRunner, type RunnerGame } from './module-state.js';
import { TALLEST, WIDE_FROM, cameraFor, drawnLayout, runnerLayout, worldPointAt } from './surface-layout.js';
import { visibleCardRect } from './surface-render.js';
import { TIME_SLACK } from '../../engine/testing/slack.js';

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

function ctx(mode: RenderCtx['mode'] = 'solo', extra: Partial<RenderCtx> = {}): RenderCtx {
  return { timeMs: 1234, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, ...extra };
}

const seats = [{ kind: 'bot' as const, name: 'Bot', level: 'normal' as const }];
const at = (steps: number): RunnerGame => runSimulation({ game: byteRunner, seed: 0x5b8d, steps, opts: { seats } }).state;

/** Ready, a level card, mid-run in each world, paused, game over and a win. */
function states(): [string, RunnerGame][] {
  const ready = initRunner(1, { mode: 'solo', best: 4200 });
  const play = at(400);
  const paused = at(500);
  paused.paused = true;
  const worlds = [1, 2, 3].map((i): [string, RunnerGame] => {
    const st = at(200);
    st.g = createGame(i);
    st.focusY = st.g.player.y;
    return [`level ${i + 1}`, st];
  });
  const over = initRunner(3, { mode: 'solo' });
  stepRunner(over, [{ player: 0, input: { b: Btn.go } }]);
  for (let i = 0; i < 100; i++) stepRunner(over, []);
  over.g.lives = 1;
  over.g.player.x = 28;
  for (let i = 0; i < 200 && over.phase !== 'over'; i++) stepRunner(over, [{ player: 0, input: { b: Btn.right } }]);
  for (let i = 0; i < OVER_SKIP + 1; i++) stepRunner(over, []);
  return [['ready', ready], ['intro', at(30)], ['play', play], ['paused', paused], ...worlds, ['over', over]];
}

const SIZES: readonly (readonly [number, number])[] = [
  [80, 24],
  [120, 40],
  [200, 60],
  [40, 14],
  [60, 20],
  [91, 30],
  [92, 30],
  [30, 10],
  [12, 5],
  [1, 1],
];

describe('byte-runner layout', () => {
  it('80×24: a one-row HUD, the world below it at one cell a tile', () => {
    const lay = runnerLayout(80, 24);
    expect(lay.sc).toBe(1);
    expect(lay.hud).toEqual({ x: 0, y: 0, width: 80, height: 1 });
    expect(lay.world).toEqual({ x: 0, y: 1, width: 80, height: 23 });
    expect(drawnLayout(80, 24)).toEqual(lay);
  });

  it('draws the world over the whole view, whatever its size, and never less of it than a level is tall', () => {
    for (const [w, h] of SIZES) {
      const lay = drawnLayout(w, h);
      expect(lay.world.y, `${w}x${h}`).toBe(lay.hud.height);
      expect(lay.world.y + lay.world.height, `${w}x${h}`).toBe(h);
      if (lay.hud.height > 1) expect(lay.world.height, `${w}x${h}`).toBeGreaterThanOrEqual(TALLEST);
    }
  });

  it('120×40: the step maps clicks with two cells a tile and a window near the tallest level', () => {
    const lay = runnerLayout(120, 40);
    expect(lay.sc).toBe(2);
    expect(lay.hud.height).toBe(4);
    expect(lay.world.width).toBe(120);
    expect(lay.world.height).toBeLessThanOrEqual(TALLEST + 8);
    expect(lay.world.y).toBeGreaterThanOrEqual(lay.hud.y + lay.hud.height);
  });

  it('200×60: the same, HUD and world centred together, never taller than the levels plus a margin', () => {
    const lay = runnerLayout(200, 60);
    expect(lay.sc).toBe(2);
    expect(lay.world.width).toBe(200);
    expect(lay.world.height).toBeLessThanOrEqual(TALLEST + 8);
    // The HUD and the world move together, centred in the view.
    expect(lay.world.y).toBe(lay.hud.y + lay.hud.height);
    expect(Math.abs(60 - (lay.world.y + lay.world.height) - lay.hud.y)).toBeLessThanOrEqual(1);
    expect(runnerLayout(WIDE_FROM - 1, 40).sc).toBe(1);
    expect(runnerLayout(WIDE_FROM, 40).sc).toBe(2);
  });

  it('maps a view cell to the world point under it and back, at every size', () => {
    const st = at(300);
    for (const [w, h] of [
      [80, 24],
      [120, 40],
      [200, 60],
    ] as const) {
      const lay = drawnLayout(w, h);
      const cam = cameraFor(st, lay);
      const p = st.g.player;
      const sx = Math.round(p.x * cam.sc) - cam.x + lay.world.x;
      const sy = Math.round(p.y) - cam.y + lay.world.y;
      const pt = worldPointAt(lay, cam, sx, sy);
      expect(pt).toBeDefined();
      expect(Math.abs(pt!.x - p.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(pt!.y - p.y)).toBeLessThanOrEqual(1);
      expect(worldPointAt(lay, cam, 0, 0)).toBeUndefined();
    }
  });

  it('keeps the robot inside the world window as it runs (camera)', () => {
    for (const steps of [100, 400, 900, 1500, 2100]) {
      const st = at(steps);
      if (st.phase !== 'play') continue;
      for (const [w, h] of [
        [80, 24],
        [200, 60],
      ] as const) {
        const lay = drawnLayout(w, h);
        const cam = cameraFor(st, lay);
        const sx = Math.round(st.g.player.x * cam.sc) - cam.x;
        const sy = Math.round(st.g.player.y) - cam.y;
        expect(sx).toBeGreaterThanOrEqual(0);
        expect(sx).toBeLessThan(lay.world.width);
        expect(sy).toBeGreaterThanOrEqual(0);
        expect(sy).toBeLessThan(lay.world.height);
      }
    }
  }, 30_000);
});

describe('byte-runner renderer', () => {
  const all = states();

  it('draws every state at every size and tier without breaking surface invariants or the state', () => {
    for (const [name, st] of all) {
      const before = canonicalHash(st);
      for (const [w, h] of SIZES) {
        for (const tier of [0, 1, 2] as const) {
          for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
            const s = surface(w, h, tier, depth);
            byteRunner.render(st, s, ctx());
            expect(checkSurfaceInvariants(s.storage), `${name} ${w}×${h} G${tier} ${depth}`).toEqual([]);
          }
        }
      }
      expect(canonicalHash(st), `render changed ${name}`).toBe(before);
    }
  });

  it('80×24: HUD with level, lives, bits and score, and none of the keys', () => {
    const s = surface(80, 24);
    byteRunner.render(at(400), s, ctx());
    const top = s.toText().split('\n')[0]!;
    expect(top).toMatch(/1\/4/);
    expect(top).toMatch(/SCORE/);
    expect(s.toText()).not.toMatch(/II|Pause|Quit|Space|Enter/);
    expect(top).toMatch(/\d+\/52/);
  });

  it('120×40 and 200×60: the HUD names the level and has the track on its own row', () => {
    for (const [w, h] of [
      [120, 40],
      [200, 60],
    ] as const) {
      const s = surface(w, h);
      byteRunner.render(at(400), s, ctx());
      const text = s.toText();
      expect(text).toContain('BOOT SECTOR');
      expect(text).toMatch(/SCORE [\d,]+ {2}\d:\d\d/);
      expect(text.split('\n')[1]).toMatch(/━.*◆.*◎/);
    }
  });

  it('cards: ready (with the keys), the level card, pause, game over; none in attract or under the host menu', () => {
    const find = (st: RunnerGame, w: number, h: number, extra: Partial<RenderCtx> = {}, mode: RenderCtx['mode'] = 'solo'): string => {
      const s = surface(w, h);
      byteRunner.render(st, s, ctx(mode, extra));
      return s.toText();
    };
    const map = new Map(all);
    for (const [w, h] of [
      [80, 24],
      [120, 40],
      [200, 60],
    ] as const) {
      expect(find(map.get('ready')!, w, h)).toMatch(/█/);
      expect(find(map.get('ready')!, w, h)).toMatch(/←→ run · Space jump[^]*Enter to start/);
      expect(find(map.get('paused')!, w, h)).toContain('PAUSED');
      expect(find(map.get('over')!, w, h)).toMatch(/Enter: play again/);
      expect(find(map.get('over')!, w, h)).not.toMatch(/Q (menu|quit)/);
      expect(find(map.get('paused')!, w, h, { menuOpen: true })).not.toContain('PAUSED');
      expect(find(map.get('ready')!, w, h, {}, 'attract')).not.toMatch(/Space|Enter/);
    }
    // The level card uses block letters where they fit, plain words where they do not.
    expect(find(map.get('intro')!, 120, 40)).toContain('BOOT SECTOR');
    expect(find(map.get('intro')!, 40, 14)).toMatch(/LEVEL 1|BOOT SECTOR/);
    expect(find(map.get('ready')!, 40, 14)).toMatch(/BYTE RUNNER[^]*Arrows run, Space jumps[^]*Enter to start/);
  });

  it('opens a card and counts its score up; reduced motion shows it finished at once', () => {
    const over = structuredClone(new Map(all).get('over')!);
    over.g.score = 1234;
    over.newBest = false;
    over.best = 5000;
    over.particles = [];
    const draw = (frames: number, reducedMotion: boolean): string => {
      over.phaseFrames = frames;
      const s = surface(120, 40);
      byteRunner.render(over, s, ctx('solo', { reducedMotion }));
      return s.toText();
    };
    expect(draw(0, false)).not.toContain('score');
    expect(draw(8, false)).toMatch(/score [\d,]+ · best 5,000/);
    expect(draw(8, false)).not.toContain('1,234 · best');
    for (const n of [0, 8]) expect(draw(n, true)).toContain('score 1,234 · best 5,000');
    expect(draw(OVER_SKIP, false)).toBe(draw(OVER_SKIP, true));
  });

  it('centres the card in the world window', () => {
    const st = new Map(all).get('paused')!;
    for (const [w, h] of [
      [80, 24],
      [120, 40],
      [200, 60],
    ] as const) {
      const s = surface(w, h);
      const r = visibleCardRect(st, s, { mode: 'solo' })!;
      const wr = drawnLayout(w, h).world;
      expect(Math.abs(r.x + r.width / 2 - (wr.x + wr.width / 2))).toBeLessThanOrEqual(1);
      expect(Math.abs(r.y + r.height / 2 - (wr.y + wr.height / 2))).toBeLessThanOrEqual(1);
    }
  });

  it('G0 and monochrome: plain ASCII for the level, the robot as [o over /\\, inverse in mono', () => {
    const st = at(400);
    const g0 = surface(80, 24, 0, '256');
    byteRunner.render(st, g0, ctx());
    const text = g0.toText();
    expect(text.replace(/\n/g, '')).toMatch(/^[\x20-\x7e]*$/);
    expect(text).toMatch(/\[o|o\]/);
    expect(text).toContain('#');
    const mono = surface(80, 24, 1, 'mono');
    byteRunner.render(st, mono, ctx());
    expect(mono.toText()).toMatch(/\[o|o\]/);
  });

  it('draws the same frame for the same state (no hidden clocks)', () => {
    const st = at(700);
    const a = surface(120, 40);
    const b = surface(120, 40);
    byteRunner.render(st, a, ctx());
    byteRunner.render(st, b, { ...ctx(), timeMs: 99_999 });
    expect(a.toText()).toBe(b.toText());
    for (let y = 0; y < 40; y++) for (let x = 0; x < 120; x++) expect(a.cellAt(x, y)).toEqual(b.cellAt(x, y));
  });

  it('draws a title card at every size', () => {
    for (const [w, h] of SIZES) {
      for (const tier of [0, 1] as const) {
        const s = surface(w, h, tier);
        byteRunner.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
        if (w >= 20 && h >= 5) expect(s.toText().includes('BYTE RUNNER') || s.toText().includes('█'), `${w}×${h} G${tier}`).toBe(true);
      }
    }
  });

  it('stays inside its frame budget at 200×60', () => {
    const st = at(900);
    const s = surface(200, 60);
    for (let i = 0; i < 20; i++) byteRunner.render(st, s, ctx());
    const t0 = performance.now();
    for (let i = 0; i < 50; i++) byteRunner.render(st, s, ctx());
    // A 30 Hz game at the largest size: a frame of drawing must stay well under its 33 ms.
    expect((performance.now() - t0) / 50).toBeLessThan(8 * TIME_SLACK);
  });
});
