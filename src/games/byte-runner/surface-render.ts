/**
 * Byte Runner's renderer: draws a RunnerGame into any view (the 40×14 minimum, an 80×24 window, a
 * slice beside the sessions sidebar, a picker preview of any size, 200×60).
 *
 * One frame:
 * 1. The world window: the level in block art on G1+ colour
 *    terminals (surface-render-world.ts), in ASCII on G0 and monochrome (surface-render-plain.ts).
 * 2. The robot, particles and floating labels; the screen flash and shake.
 * 3. The HUD band (surface-render-hud.ts).
 * 4. The card the state calls for (ready, level intro, results, pause, game over), over a dimmed
 *    world; left out while the host's pause menu is up (`ctx.menuOpen`). Attract mode shows no
 *    prompts and no records.
 *
 * Rendering reads the state and never changes it; everything animated runs on the state's own
 * counters (`frames`, the level clock), so a state always draws the same frame. Reduced motion drops
 * the flash and the shake, and shows cards open and counted.
 */

import type { Color, DrawCtx, Rect, RenderCtx, Surface } from '../../engine/contracts/index.js';
import { Attr, MIN_TEXT_CONTRAST, hex, legibleOn, mix } from '../../engine/contracts/index.js';
import { bigLines, bigWidth } from './font.js';
import { LEVELS } from './levels.js';
import { createGame } from './logic.js';
import { initRunner, type RunnerGame } from './module-state.js';
import { ART, chromePalette, levelArt, skyRows, type ChromePalette } from './palette.js';
import { cameraFor, drawnLayout, type Camera } from './surface-layout.js';
import { cardFor, cardRect, drawCard, drawHud, marksFor } from './surface-render-hud.js';
import { drawHeroPlain, drawParticlesPlain, drawWorldPlain } from './surface-render-plain.js';
import { drawHero, drawParticles, drawWorld, type Pose } from './surface-render-world.js';

/** What `render` needs from its context (DrawCtx plus the match mode; `hud: false` hides the HUD). */
export type RunnerRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'menuOpen'> & { readonly hud?: boolean };

/** How the robot looks this frame, and whether it is drawn (it blinks while invulnerable). */
export function heroPose(st: RunnerGame): { readonly pose: Pose; readonly visible: boolean } {
  const g = st.g;
  const p = g.player;
  if (st.phase === 'dying' || st.phase === 'over' || (st.phase === 'clear' && g.status === 'portal')) return { pose: 'hidden', visible: false };
  if (st.phase === 'portal') {
    const t = st.phaseFrames;
    if (t > 31) return { pose: 'hidden', visible: false };
    if (t > 25) return { pose: 'dot', visible: true };
    if (t > 18) return { pose: 'tiny', visible: true };
    return { pose: 'rise', visible: true };
  }
  const blink = g.invuln > 0 && st.frames % 4 < 2;
  let pose: Pose = 'stand';
  if (p.squash > 0) pose = 'squash';
  else if (!p.onGround) pose = p.vy < 0 ? 'rise' : 'fall';
  else if (Math.abs(p.vx) > 1) pose = 'run';
  return { pose, visible: !blink };
}

const memo = new Map<string, Map<Color, Color>>();

/** A memoized colour map (dimming, flashes): colours repeat a lot within a frame and across frames. */
function mapper(key: string, f: (c: Color) => Color): (c: Color) => Color {
  let m = memo.get(key);
  if (m === undefined) {
    if (memo.size > 64) memo.clear();
    m = new Map();
    memo.set(key, m);
  }
  const table = m;
  return (c: Color): Color => {
    const hit = table.get(c);
    if (hit !== undefined) return hit;
    const out = f(c);
    if (table.size > 4096) table.clear();
    table.set(c, out);
    return out;
  };
}

const FLASH: Readonly<Record<RunnerGame['flashTone'], Color>> = Object.freeze({
  stomp: ART.stompHot,
  gold: ART.chip,
  die: ART.die,
  fire: ART.dieFire,
  portal: ART.violet,
});

/** How strong a flash of the whole picture is at most: a tint. It comes with every stomp (docs/architecture/ui.md, Motion). */
export const FLASH_WASH = 0.14;

/** Cells a preview's camera moves in (see renderRunner). */
export const PREVIEW_STEP = 2;
/** Cells a preview's far layers move in: they fill the sky of a tall view, and every cell that changes is paid for. */
const PREVIEW_FAR_STEP = 4;
/** The step of the far layers: whole cells in play, `PREVIEW_FAR_STEP` in previews. */
export const previewStep = (attract: boolean): number => (attract ? PREVIEW_FAR_STEP : 1);
/** The camera column a frame is drawn with: previews scroll in `PREVIEW_STEP`-cell jumps. */
export const previewCameraX = (x: number, attract: boolean): number => (attract ? x - (((x % PREVIEW_STEP) + PREVIEW_STEP) % PREVIEW_STEP) : x);

/** `GameModule.render`. */
export function renderRunner(st: RunnerGame, view: Surface, ctx: RunnerRenderCtx): void {
  const cols = view.width;
  const rows = view.height;
  if (cols <= 0 || rows <= 0) return;
  const mono = view.caps.colorDepth === 'mono';
  const blocks = !mono && view.caps.glyphTier >= 1;
  const lay = drawnLayout(cols, rows);
  const pal = chromePalette(ctx.theme);
  const attract = ctx.mode === 'attract';
  const g = st.g;
  const art = levelArt(g.world.def.theme);
  const wr = lay.world;
  const sky = skyRows(art, wr.height);
  view.fill({ x: 0, y: 0, width: cols, height: rows }, mono ? {} : { bg: pal.hudBg });

  const base = cameraFor(st, lay);
  const shake = st.shake > 0 && !ctx.reducedMotion ? (st.frames % 2 ? 1 : -1) : 0;
  // Previews scroll the camera in two-cell steps: the picker pays for every changed cell, and a whole-screen
  // scroll every frame would not fit its byte budget (src/hub/game-host.preview-budget.test.ts).
  const camX = previewCameraX(base.x, attract);
  const cam: Camera = { x: camX + shake, y: base.y, sc: base.sc };
  const anim = st.frames;
  const card = ctx.menuOpen === true ? undefined : cardFor(st, wr.width >= 56, marksFor(view.caps.glyphTier), attract, ctx.reducedMotion);
  if (wr.height > 0) {
    const world = view.view(wr);
    const local: Rect = { x: 0, y: 0, width: wr.width, height: wr.height };
    if (blocks) drawWorld(world, local, g, art, sky, cam, anim, previewStep(attract));
    else drawWorldPlain(world, local, g, art, sky, cam, anim, mono);
    const { pose, visible } = heroPose(st);
    if (visible) {
      const p = g.player;
      const sx = Math.round(p.x * cam.sc) - cam.x;
      const sy = Math.round(p.y) - cam.y;
      const run = Math.floor(st.runDist * (cam.sc > 1 ? 0.9 : 0.8));
      if (blocks) drawHero(world, sx, sy, pose, p.facing, run, cam.sc, anim);
      else drawHeroPlain(world, local, sx, sy, pose, p.facing, run, cam.sc, mono);
    }
    if (blocks) drawParticles(world, local, st.particles, cam, art);
    else drawParticlesPlain(world, local, st.particles, cam, art, sky, mono);
    // A label under a card of an ended level would peek out from its side.
    if (card === undefined || st.paused) drawPopups(world, local, st, cam, pal, mono);
    if (!mono && !ctx.reducedMotion && st.flash > 0) {
      const k = Math.round((st.flash / Math.max(1, st.flashMax)) * FLASH_WASH * 50) / 50;
      const to = FLASH[st.flashTone];
      world.recolor(local, mapper(`flash/${to}/${k}`, (c) => mix(c, to, k)));
    }
  }
  if (ctx.hud !== false) drawHud(view, lay, st, pal, mono);
  if (ctx.menuOpen === true || wr.height <= 0) return;
  if (card === undefined) return;
  // A card over a phase opens, and the world dims behind it; the ready and pause cards just stand there.
  const age = st.paused || st.phase === 'ready' || ctx.reducedMotion ? CARD_OPEN : st.phaseFrames + 1;
  if (!mono) {
    const dimBy = ((st.phase === 'intro' ? 0.3 : 0.5) * Math.min(age, CARD_OPEN)) / CARD_OPEN;
    view.recolor(wr, mapper(`dim/${dimBy}`, (c) => mix(c, ART.black, dimBy)));
  }
  const bigColor = card.big?.kind === 'good' ? pal.cardGood : card.big?.kind === 'danger' ? pal.cardDanger : pal.cardTitle;
  drawCard(view, wr, pal, mono, card.lines, card.big, bigColor, age / CARD_OPEN);
}

/** Frames a card takes to open. */
const CARD_OPEN = 5;

/** The card's rect in view cells (for tests and the contrast check), or undefined when none shows. */
export function visibleCardRect(st: RunnerGame, view: Surface, ctx: Pick<RunnerRenderCtx, 'mode' | 'menuOpen'>): Rect | undefined {
  if (ctx.menuOpen === true) return undefined;
  const lay = drawnLayout(view.width, view.height);
  const card = cardFor(st, lay.world.width >= 56, marksFor(view.caps.glyphTier), ctx.mode === 'attract', true);
  if (card === undefined) return undefined;
  return cardRect(view, lay.world, card.lines, card.big) ?? lay.world;
}

/** Floating labels: they rise and fade, always legible against whatever they pass over. */
function drawPopups(v: Surface, wr: Rect, st: RunnerGame, cam: Camera, pal: ChromePalette, mono: boolean): void {
  for (const p of st.popups) {
    const label = p.tone === 'chain' || p.tone === 'gold' || p.tone === 'danger' ? ` ${p.text} ` : p.text;
    const w = v.measure.width(label);
    const x = Math.max(wr.x, Math.min(wr.x + wr.width - w, wr.x + Math.round(p.x * cam.sc - w / 2) - cam.x));
    const y = wr.y + Math.round(p.y) - cam.y;
    if (y < wr.y || y >= wr.y + wr.height) continue;
    if (mono) {
      v.text(x, y, label, { attrs: Attr.Bold | (p.tone === 'danger' ? Attr.Inverse : 0) });
      continue;
    }
    const chipBg = p.tone === 'chain' || p.tone === 'gold' ? pal.popGold : p.tone === 'danger' ? pal.popDanger : undefined;
    const own = p.tone === 'accent' ? pal.popAccent : p.tone === 'bit' ? ART.bit : ART.white;
    for (let i = 0; i < label.length; i++) {
      const bg = chipBg ?? v.cellAt(x + i, y)?.bg ?? ART.black;
      const fg = chipBg !== undefined ? legibleOn(ART.chipInk, chipBg, MIN_TEXT_CONTRAST, [ART.black, ART.white]) : legibleOn(own, bg, MIN_TEXT_CONTRAST, [ART.white, ART.black]);
      v.set(x + i, y, label[i]!, { fg, bg, attrs: Attr.Bold });
    }
  }
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

let titleState: RunnerGame | undefined;

/** The staged scene of the title card: the boot sector, the robot mid-run over the first gap. */
export function titleScene(): RunnerGame {
  if (titleState !== undefined) return titleState;
  const st = initRunner(0x5b8d, { mode: 'attract' });
  st.g = createGame(0);
  st.phase = 'play';
  st.g.player.x = 24;
  st.g.player.y = 11;
  st.g.player.vx = 12;
  st.g.player.vy = -6;
  st.g.player.onGround = false;
  st.look = 8;
  st.focusY = 11;
  st.frames = 40;
  titleState = st;
  return st;
}

const CHROME = Object.freeze(['#EAF6FF', '#A9D0FF', '#FFFFFF', '#4F86E8', '#3A5FC4'].map(hex));

/** `GameModule.titleCard`: the staged scene with the block-letter title over it (where it fits). */
export function drawRunnerTitleCard(view: Surface, ctx: DrawCtx): void {
  renderRunner(titleScene(), view, { ...ctx, mode: 'attract', hud: false });
  const W = view.width;
  const H = view.height;
  if (W <= 0 || H <= 0) return;
  const mono = view.caps.colorDepth === 'mono';
  const word = 'BYTE RUNNER';
  const bw = bigWidth(word);
  if (view.caps.glyphTier >= 1 && bw + 2 <= W && H >= 9) {
    const lines = bigLines(word);
    const x0 = Math.floor((W - bw) / 2);
    const y0 = Math.max(0, Math.floor(H / 4) - 2);
    lines.forEach((line, r) => {
      for (let c = 0; c < line.length; c++) {
        if (line[c] === ' ') continue;
        const across = mix(hex('#5B8DEF'), hex('#5FE0C8'), bw > 1 ? c / (bw - 1) : 0);
        const col = mix(across, CHROME[r]!, 0.5);
        view.set(x0 + c, y0 + r, '█', mono ? { attrs: Attr.Bold } : { fg: col, attrs: Attr.Bold });
      }
    });
    const tag = `${LEVELS.length} worlds ${view.caps.glyphTier >= 1 ? '·' : '|'} one deploy portal`;
    if (view.measure.width(tag) + 2 <= W && y0 + 6 < H) {
      const pal = chromePalette(ctx.theme);
      view.text(Math.floor((W - tag.length) / 2), y0 + 6, ` ${tag} `, mono ? {} : { fg: pal.accentFg, bg: pal.accentBg, attrs: Attr.Bold });
    }
    return;
  }
  const label = ' BYTE RUNNER ';
  if (label.length > W) return;
  const pal = chromePalette(ctx.theme);
  view.text(Math.floor((W - label.length) / 2), Math.max(0, Math.floor(H / 3)), label, mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg: pal.accentFg, bg: pal.accentBg, attrs: Attr.Bold });
}
