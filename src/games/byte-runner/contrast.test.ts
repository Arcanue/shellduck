// Byte Runner's words and marks read on every built-in theme: the HUD, the cards, the floating
// labels, the robot, bugs, bits, spikes, firewalls and lifts, in every phase, at the three reference
// sizes, plus the title card. The level's own scenery is exempt as decor (WCAG's incidental
// imagery): the sky and its stars, the skyline and racks behind the level, the circuit traces inside
// solid ground, short-lived particles, and the world dimmed behind a card.
import { describe, expect, it } from 'vitest';
import type { Rect, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { byteRunner } from './engine.js';
import { Btn } from './module-keymap.js';
import { createGame, isSolid, tileAt } from './logic.js';
import { INTRO_STEPS, initRunner, stepRunner, type RunnerGame } from './module-state.js';
import { levelArt, skyRows } from './palette.js';
import { cameraFor, drawnLayout } from './surface-layout.js';
import { previewCameraX, previewStep, titleScene, visibleCardRect } from './surface-render.js';
import { drawBackground } from './surface-render-world.js';

const SIZES = [
  [80, 24],
  [120, 40],
  [200, 60],
] as const;

/** Circuit traces, vias and pads drawn inside solid ground. */
const GROUND_TEXTURE = '─│┼┬┴├┤·•▪◉━░╲╱╳';

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

const inside = (r: Rect | undefined, x: number, y: number): boolean => r !== undefined && x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;

/** The decor predicate for `st` drawn into `view`: see the file comment. */
function scenery(st: RunnerGame, view: RootSurface, mode: RenderCtx['mode']): (x: number, y: number, glyph: string) => boolean {
  const lay = drawnLayout(view.width, view.height);
  const wr = lay.world;
  const base = cameraFor(st, lay);
  // The renderer's screen shake (reduced motion off).
  const cam = { ...base, x: previewCameraX(base.x, mode === 'attract') + (st.shake > 0 ? (st.frames % 2 ? 1 : -1) : 0) };
  const art = levelArt(st.g.world.def.theme);
  const back = surface(view.width, view.height);
  drawBackground(back.view(wr), { x: 0, y: 0, width: wr.width, height: wr.height }, art, skyRows(art, wr.height), cam.x, cam.y, st.frames, cam.sc, previewStep(mode === 'attract'));
  const card = visibleCardRect(st, view, { mode });
  const sparks = new Set<string>();
  for (const p of st.particles) for (let dx = -1; dx <= 1; dx++) sparks.add(`${Math.round(p.x * cam.sc) - cam.x + wr.x + dx},${Math.round(p.y) - cam.y + wr.y}`);
  return (x, y, glyph) => {
    if (!inside(wr, x, y) || inside(card, x, y)) return false;
    if (card !== undefined) return true;
    if (back.cellAt(x, y)?.glyph === glyph || sparks.has(`${x},${y}`)) return true;
    const tile = tileAt(st.g.world, Math.floor((x - wr.x + cam.x) / cam.sc), y - wr.y + cam.y);
    return isSolid(tile) && GROUND_TEXTURE.includes(glyph);
  };
}

function states(): [string, RunnerGame, RenderCtx['mode']][] {
  const seats = [{ kind: 'bot' as const, name: 'Bot', level: 'normal' as const }];
  const at = (steps: number): RunnerGame => runSimulation({ game: byteRunner, seed: 0x5b8d, steps, opts: { seats } }).state;
  const ready = initRunner(1, { mode: 'solo', best: 4200 });
  const paused = at(500);
  paused.paused = true;
  const over = initRunner(3, { mode: 'solo' });
  stepRunner(over, [{ player: 0, input: { b: Btn.go } }]);
  for (let i = 0; i < 100; i++) stepRunner(over, []);
  over.g.lives = 1;
  over.g.player.x = 28;
  for (let i = 0; i < 200 && over.phase !== 'over'; i++) stepRunner(over, [{ player: 0, input: { b: Btn.right } }]);
  for (let i = 0; i < 60; i++) stepRunner(over, []);
  const rng = createRng(1);
  /** Level `i`, a few seconds into the autopilot's run (bugs, lifts and pickups on screen). */
  const level = (i: number): RunnerGame => {
    const st = at(INTRO_STEPS + 40);
    st.g = createGame(i);
    st.focusY = st.g.player.y;
    for (let k = 0; k < 150; k++) {
      const input = byteRunner.bot!(st, 0, 'normal', rng);
      stepRunner(st, input === null ? [] : [{ player: 0, input }]);
    }
    return st;
  };
  const out: [string, RunnerGame, RenderCtx['mode']][] = [
    ['ready', ready, 'solo'],
    ['intro', at(30), 'solo'],
    ['boot sector', at(400), 'solo'],
    ['server farm', level(1), 'solo'],
    ['firewall', level(2), 'solo'],
    ['cloud', level(3), 'solo'],
    ['paused', paused, 'solo'],
    ['game over', over, 'solo'],
    ['attract', at(900), 'attract'],
  ];
  // The results card after the first deploy.
  const clear = at(1);
  for (let i = 0; i < 3000 && clear.phase !== 'clear'; i++) {
    const input = byteRunner.bot!(clear, 0, 'normal', rng);
    stepRunner(clear, input === null ? [] : [{ player: 0, input }]);
  }
  // Once the card stands open.
  for (let i = 0; i < 40; i++) stepRunner(clear, []);
  out.push(['results', clear, 'solo']);
  return out;
}

describe('byte-runner: contrast on every built-in theme', () => {
  const all = states();

  it('covers every phase it should', () => {
    expect(all.map(([, st]) => st.phase)).toEqual(expect.arrayContaining(['ready', 'intro', 'play', 'over', 'clear']));
    expect(new Set(all.map(([, st]) => st.g.levelIndex)).size).toBe(4);
  });

  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and marks 3:1 (every phase, 80×24, 120×40, 200×60, title card)`, () => {
      for (const [w, h] of SIZES) {
        for (const [name, state, mode] of all) {
          const s = surface(w, h);
          byteRunner.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode });
          const bad = contrastViolations(s, scenery(state, s, mode));
          expect(bad, `${name} ${w}×${h}: ${describeViolations(bad, 30)}`).toEqual([]);
        }
        const t = surface(w, h);
        byteRunner.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
        // The title card's scene is the staged level (the same scenery rules); its tag line is checked.
        const tagRow = Math.max(0, Math.floor(h / 4) - 2) + 6;
        const tag = ' 4 worlds · one deploy portal ';
        const tagX = Math.floor((w - tag.length + 2) / 2);
        const onTag = (x: number, y: number): boolean => y === tagRow && x >= tagX && x < tagX + tag.length;
        const decor = scenery(titleScene(), t, 'attract');
        const bad = contrastViolations(t, (x, y, glyph) => !onTag(x, y) && decor(x, y, glyph));
        expect(bad, `title card ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
      }
    });
  }
});
