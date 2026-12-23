/**
 * Everything drawn as text cells over the pixel sky: twinkling glyph stars, crystal glints, sparkles,
 * dizzy stars, "+1" popups, the corner chips, the Get Ready screen and the pause and game-over cards.
 *
 * These go on after the half-block blit, so they overwrite whole cells. A glyph's background is the
 * mean of the two sky pixels it replaces (read back from the finished pixels), so a sparkle sits in
 * the sky instead of punching a hole in it.
 *
 * Colours: the game's own palette for what belongs to the picture (sparkles, medals, the sky chips);
 * the theme's tokens for chrome (card surfaces, borders, text levels, keycaps), so cards match the
 * rest of Ducky Games in every theme. Prompts ("GET READY", keycaps, "fly again") are hidden in
 * attract mode, where nobody is playing, and so is every best score: a bot's record is nobody's.
 */

import type { Color, GlyphTier, Surface, ThemeTokens } from '../../engine/contracts/index.js';
import { Attr, MIN_GLYPH_CONTRAST, legibleOn, pickGlyph } from '../../engine/contracts/index.js';
import { MEDALS, PILLAR_W, medalFor, nextMedal, type Medal } from './logic.js';
import { ACTION_FLAP, ACTION_PAUSE, ACTION_RESTART, keyLegends } from './module-keymap.js';
import type { HopperState } from './module-state.js';
import { RETRY_DELAY_S } from './module-state.js';
import type { Sky } from './palette.js';
import { M_SKY, mix, rgbColor } from './surface-render-fb.js';
import type { HopperLayout } from './surface-render-layout.js';
import { calloutRow, pipRadiusPx, titleRow, worldX, worldY } from './surface-render-layout.js';
import { GLYPHS, SPARK_GLYPHS, centerX, chip, dropShadow, glyphOn, keyRow, miniText, miniWidth, rgbOf, style, textOn, widthOf, type KeyHint } from './surface-render-text.js';

/** Everything the cell passes need about the frame being drawn. */
export interface HudFrame {
  readonly view: Surface;
  readonly state: HopperState;
  readonly lay: HopperLayout;
  readonly tier: GlyphTier;
  /** Half-block pixels are available, so the pixel-font score, title and callouts were drawn. */
  readonly half: boolean;
  readonly theme: ThemeTokens;
  /** Picker preview: no prompts and no best score. */
  readonly attract: boolean;
  readonly reduced: boolean;
  readonly sky: Sky;
  /** World clock (seconds) and backdrop clock (0 under reduced motion). */
  readonly t: number;
  readonly bgT: number;
  readonly bgScrollPx: number;
  /** Finished pixels of the game area (`cols × totalPx`, engine colours). */
  readonly out: Uint32Array;
  /** The framebuffer's mask (before shake). */
  readonly mask: Uint8Array;
  /** Screen shake offset in pixels. */
  readonly sx: number;
  readonly sy: number;
}

/** 0xRRGGBB of a hex string like '#C8794A'. */
function num(h: string): number {
  return parseInt(h.slice(1), 16);
}

/** Medal colours as numbers, in MEDALS order. */
const MEDAL_RGB: readonly { color: number; light: number; dark: number }[] = MEDALS.map((m) => ({ color: num(m.color), light: num(m.light), dark: num(m.dark) }));
const INK = 0x1a1410;
const CREAM = 0xfff6e0;
const GOLD = 0xffc857;
/** The game's accent (meta.ts), for its own card edges. */
const ACCENT = 0xff9a4d;
const TAGLINE = 'Fly Cinder the spark-bird through the crystal spires';

function medalRgb(m: Medal): { color: number; light: number; dark: number } {
  return MEDAL_RGB[MEDALS.indexOf(m)]!;
}

/** Mean of a cell's two finished pixels, for glyphs drawn over the sky. */
function cellBg(F: HudFrame, x: number, row: number): number {
  const W = F.lay.cols;
  if (x < 0 || x >= W || row < 0 || row >= F.lay.rows) return 0;
  const top = F.out[row * 2 * W + x]! & 0xffffff;
  const bottom = F.out[(row * 2 + 1) * W + x]! & 0xffffff;
  return mix(top, bottom, 0.5);
}

/** Writes one glyph over the sky with the cell's own colour behind it. */
function skyGlyph(F: HudFrame, x: number, row: number, ch: string, fg: number, bold = true, bg = cellBg(F, x, row)): void {
  F.view.set(x, row, ch, { fg: rgbColor(fg), bg: rgbColor(bg), attrs: bold ? Attr.Bold : 0 });
}

// ─── Over the sky ────────────────────────────────────────────────────────────────────────────────

/** Night stars, crystal glints, sparkles, dizzy stars and popups. */
export function drawSkyGlyphs(F: HudFrame): void {
  const { state, lay, sky, t, tier } = F;
  const s = state.sim;
  const W = lay.cols;

  if (sky.night > 0.5 && !state.over) {
    const so = Math.floor(F.bgScrollPx * 0.03);
    const rows = Math.floor(lay.skyRows * 0.6);
    for (let row = 0; row < rows; row++) {
      for (let x = 0; x < W; x++) {
        const hh = hash(x + so, row + 900);
        if (hh % 71 !== 0) continue;
        const i0 = row * 2 * W + x;
        if (F.mask[i0] !== M_SKY || F.mask[i0 + W] !== M_SKY) continue;
        const tw = F.reduced ? 0.7 : 0.5 + 0.5 * Math.sin(F.bgT * 2.2 + (hh % 40));
        const bg = cellBg(F, x, row);
        const ch = tw > 0.8 ? pickGlyph(GLYPHS.star, tier) : tw > 0.4 ? '+' : pickGlyph(GLYPHS.tiny, tier);
        skyGlyph(F, x, row, ch, mix(bg, 0xfff6d8, (sky.night - 0.3) * tw), false, bg);
      }
    }
  }

  // Glints that run up and down the crystal tips (not in previews, which keep their bytes for play).
  if (!state.over && !state.paused && !F.reduced && !F.attract) {
    for (const p of s.pillars) {
      if (lay.spawnInView && t - p.born < 0.5) continue;
      const ph = (t * 0.55 + p.id * 0.37) % 1;
      if (ph > 0.14) continue;
      const w = Math.max(3, Math.round(PILLAR_W * lay.scale));
      const gx = Math.round(worldX(lay, p.x)) + Math.floor(w / 2) + F.sx;
      const tips = [Math.floor((worldY(lay, p.gapY - p.gap / 2) - 2) / 2), Math.floor((worldY(lay, p.gapY + p.gap / 2) + 1) / 2)];
      const row = tips[p.id % 2]! + Math.round(F.sy / 2);
      if (gx < 0 || gx >= W || row < 0 || row >= lay.skyRows) continue;
      skyGlyph(F, gx, row, ph < 0.04 || ph > 0.1 ? '+' : pickGlyph(GLYPHS.star, tier), 0xffffff);
    }
  }

  for (const q of state.particles) {
    if (q.kind !== 'glyph') continue;
    const x = Math.floor(worldX(lay, q.x)) + F.sx;
    const row = Math.floor((worldY(lay, q.y) + F.sy) / 2);
    if (x < 0 || x >= W || row < 0 || row >= lay.rows) continue;
    const bg = cellBg(F, x, row);
    const a = 1 - q.life / q.max;
    skyGlyph(F, x, row, pickGlyph(SPARK_GLYPHS[q.glyph] ?? GLYPHS.star, tier), mix(bg, q.color, Math.min(1, a * 1.6)), true, bg);
  }

  if (s.phase === 'dead' && s.grounded && !state.over) {
    const r = pipRadiusPx(lay.scale);
    const cx = worldX(lay, s.pipX) + F.sx;
    const cy = worldY(lay, s.y) + F.sy;
    const row = Math.floor(cy / 2) - Math.ceil(r / 2) - 1;
    const colors = [0xffe066, 0xff8fc8, 0x9ff3ff];
    for (let i = 0; i < 3; i++) {
      const a = t * 4 + (i * Math.PI * 2) / 3;
      const x = Math.round(cx + Math.cos(a) * (r + 1.5));
      const y = row + (Math.sin(a) > 0 ? 0 : -1);
      if (y >= 0 && x >= 0 && x < W) skyGlyph(F, x, y, pickGlyph(GLYPHS.star, tier), colors[i]!);
    }
  }

  for (const p of state.popups) {
    const row = Math.round((worldY(lay, p.y) + F.sy) / 2);
    if (row < 0 || row >= lay.skyRows) continue;
    const x0 = Math.round(worldX(lay, p.x)) + F.sx;
    const k = Math.min(1, (1 - p.life / p.max) * 2);
    let i = 0;
    for (const ch of p.text) {
      const x = x0 + i++;
      if (x < 0 || x >= W) continue;
      const back = mix(cellBg(F, x, row), 0x1a1020, 0.5 * k);
      skyGlyph(F, x, row, ch, mix(back, p.color, k), true, back);
    }
  }
}

/** palette.ts `hash2`, copied: a per-cell hash read in a loop over every cell. */
function hash(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

// ─── HUD chips and text fallbacks ────────────────────────────────────────────────────────────────

/**
 * In play: the next medal on the left and the best on the right (not in
 * attract mode). Without half-block pixels, also the score (the pixel digits would be a blur) and
 * the callouts in text.
 */
export function drawHud(F: HudFrame): void {
  const { view, state, lay, tier, t } = F;
  const s = state.sim;
  const W = lay.cols;
  if (s.phase === 'ready' || state.over || state.paused) return;

  if (W >= 56) {
    const nx = nextMedal(s.score);
    const m = medalFor(s.score);
    const d = pickGlyph(GLYPHS.diamond, tier);
    const left = nx ? `${d} ${s.score}/${nx.at} ${nx.name}` : `${d} ${m ? m.name : ''}`;
    const lc = nx ? medalRgb(nx).color : m ? medalRgb(m).color : GOLD;
    chip(view, 1, 0, left, rgbColor(INK), rgbColor(lc), tier);
    // A first flight has no record to show yet.
    if (!F.attract && state.best > 0) {
      const best = Math.max(state.best, s.score);
      const beat = s.score > state.best;
      const right = beat ? `${pickGlyph(GLYPHS.up, tier)} NEW BEST ${best}` : `BEST ${best}`;
      const blink = F.reduced ? 0 : Math.floor(t * 4) % 2;
      chip(view, W - widthOf(view, right) - 3, 0, right, rgbColor(beat ? INK : CREAM), rgbColor(beat ? (blink ? 0xff8fc8 : GOLD) : 0x2a2140), tier);
    }
  }

  if (!F.half) {
    const score = ` ${s.score} `;
    view.text(centerX(W, widthOf(view, score)), titleRow(lay), score, style(rgbColor(INK), rgbColor(0xffd34a), true));
  }

  const call = state.callouts[0];
  if (call === undefined) return;
  const a = call.life / call.max;
  const row = calloutRow(lay);
  if (!F.half && a < 0.9) chip(view, centerX(W, widthOf(view, call.text) + 2), Math.min(lay.skyRows - 1, row + 1), call.text, rgbColor(INK), rgbColor(call.color), tier);
  if (call.sub !== '' && a > 0.1 && a < 0.85) {
    chip(view, centerX(W, widthOf(view, call.sub) + 2), Math.min(lay.skyRows - 1, row + (F.half ? 4 : 2)), call.sub, rgbColor(INK), rgbColor(call.color), tier);
  }
}

// ─── Get Ready ───────────────────────────────────────────────────────────────────────────────────

/**
 * The Get Ready screen: title fallback, GET READY, keycaps, the tap arrow and the best; the title
 * card has the tagline instead. `titleRows` is how many cell rows the pixel title took (0 when it was not drawn).
 */
export function drawReady(F: HudFrame, titleRows: number): void {
  const { view, state, lay, tier, theme, t } = F;
  const s = state.sim;
  const W = lay.cols;
  let y = titleRow(lay) + titleRows;
  if (titleRows === 0) {
    const title = 'CLOUD HOPPER';
    const star = pickGlyph(GLYPHS.star, tier);
    const full = `${star} ${title} ${star}`;
    const text = widthOf(view, full) + 2 <= W ? full : title;
    chip(view, centerX(W, widthOf(view, text) + 2), titleRow(lay), text, rgbColor(INK), rgbColor(ACCENT), tier);
    y = titleRow(lay) + 2;
  }
  if (F.attract) {
    if (widthOf(view, TAGLINE) + 4 <= W && lay.skyRows >= 16) chip(view, centerX(W, widthOf(view, TAGLINE) + 2), y, TAGLINE, theme.text.primary, theme.surface.overlay, tier, false);
    return;
  }

  const pulse = mix(GOLD, CREAM, F.reduced ? 0.5 : 0.5 + 0.5 * Math.sin(t * 6));
  const ready = ' GET READY ';
  chip(view, centerX(W, widthOf(view, ready) + 2), y, ready, rgbColor(INK), rgbColor(pulse), tier);

  // Keycaps under Cinder's starting spot when there is room, else under GET READY.
  const r = pipRadiusPx(lay.scale);
  const cx = worldX(lay, s.pipX);
  const cy = worldY(lay, s.y);
  const below = Math.min(lay.skyRows - 2, Math.floor(cy / 2) + Math.ceil(r / 2) + 2);
  const hy = Math.min(lay.skyRows - 1, Math.max(y + 2, below));
  const legends = keyLegends(ACTION_FLAP, tier).slice(0, 2);
  const sep = ' / ';
  const label = ' to flap';
  const inner = legends.reduce((n, k) => n + widthOf(view, k) + 2, 0) + sep.length * (legends.length - 1) + label.length + 2;
  if (inner + 2 <= W) {
    let hx = centerX(W, inner + 2);
    chip(view, hx, hy, ' '.repeat(inner), theme.text.primary, theme.surface.overlay, tier);
    hx += 2;
    legends.forEach((k, i) => {
      if (i > 0) hx += view.text(hx, hy, sep, style(textOn(theme, theme.text.secondary, theme.surface.overlay), theme.surface.overlay));
      hx += view.text(hx, hy, ` ${k} `, style(theme.chip.keyFg, theme.chip.keyBg, true));
    });
    view.text(hx, hy, label, style(theme.text.primary, theme.surface.overlay, true));
  }

  // A little "tap" arrow bobbing above Cinder.
  const ay = Math.floor((cy - r) / 2) - 1 - (F.reduced ? 0 : Math.floor(t * 3) % 2);
  if (ay >= 0 && ay > y) {
    // It sits on the sky: pick a shade of the pulse that shows there, else dark ink or cream.
    const ax = Math.round(cx);
    const under = view.cellAt(ax, ay)?.bg;
    const fg = under === undefined ? rgbColor(pulse) : legibleOn(rgbColor(pulse), under, MIN_GLYPH_CONTRAST, [rgbColor(INK), rgbColor(CREAM)]);
    view.text(ax, ay, pickGlyph(GLYPHS.up, tier), style(fg, undefined, true));
  }

  if (state.best > 0 && hy + 2 < lay.skyRows) {
    const bs = `${pickGlyph(GLYPHS.star, tier)} BEST ${state.best}`;
    chip(view, centerX(W, widthOf(view, bs) + 2), hy + 2, bs, rgbColor(INK), rgbColor(GOLD), tier);
  }
}

// ─── Cards ───────────────────────────────────────────────────────────────────────────────────────

/** Draws a card's box, fill and drop shadow, `rise` rows under the middle; returns its rect. */
function card(F: HudFrame, cw: number, ch: number, edge: number, rise = 0): { x0: number; y0: number; w: number; h: number } {
  const { view, lay, theme } = F;
  const w = Math.max(4, Math.min(cw, lay.cols));
  const h = Math.max(3, Math.min(ch, lay.rows));
  const x0 = centerX(lay.cols, w);
  const y0 = Math.min(lay.rows - h, Math.max(0, Math.floor((lay.rows - h) / 2)) + rise);
  dropShadow(view, x0, y0, w, h);
  view.box({ x: x0, y: y0, width: w, height: h }, { border: 'rounded', style: style(glyphOn(theme, rgbColor(edge), theme.surface.overlay), theme.surface.overlay), fill: style(theme.text.primary, theme.surface.overlay) });
  return { x0, y0, w, h };
}

/** The key hints a card shows, with legends from the keymap. */
function hints(tier: GlyphTier, ...pairs: readonly [string, string, string?][]): KeyHint[] {
  return pairs.map(([action, label, short]) => {
    const key = keyLegends(action, tier)[0] ?? '?';
    return short === undefined ? { key, label } : { key, label, short };
  });
}

/** The pause card: PAUSED and the keys. */
export function drawPauseCard(F: HudFrame): void {
  const { view, lay, tier, theme } = F;
  const { x0, y0, w, h } = card(F, Math.min(lay.cols - 2, 34), 7, ACCENT);
  const pw = miniWidth(view, 'PAUSED', tier);
  miniText(view, x0 + centerX(w, pw), y0 + 1, 'PAUSED', 0xff9a5c, 0xffe9a8, tier);
  keyRow(view, x0 + 1, y0 + h - 2, w - 2, hints(tier, [ACTION_PAUSE, 'resume'], [ACTION_RESTART, 'restart', 'new']), theme.chip.keyFg, theme.chip.keyBg, textOn(theme, theme.chip.label, theme.surface.overlay));
}

/** Width and height of `medalArt`. */
export const MEDAL_ART_W = 5;
export const MEDAL_ART_H = 4;

/** Stand-ins for a medal's ribbon or star when its own colour would not show (3:1) on what is behind. */
const MEDAL_GLYPH_FALLBACKS: readonly Color[] = Object.freeze([rgbColor(0x9a9088), rgbColor(0x3d3530), rgbColor(0xece4dc), rgbColor(0x1a1418)]);

/**
 * A 5×4 medal: ribbon, then a shaded disc with a star. Grey and hollow when not earned. G1 and up.
 * `bg` is the colour around it (a theme Color); the medal's own colours are the game's. The ribbon
 * and the star keep 3:1 against what is behind them on every theme.
 */
export function medalArt(view: Surface, x: number, y: number, m: Medal | undefined, frame: number, bg: Color): void {
  const c = m ? medalRgb(m) : { color: 0x5e5650, light: 0x7a7069, dark: 0x3d3530 };
  const shine = m?.name === 'Starfire' ? [0x9ff3ff, 0xff8fc8, 0xffe066, 0xc792ea][Math.floor(frame / 3) % 4]! : c.light;
  const rib = (col: number): number => (m ? col : 0x5e5650);
  const put = (dx: number, dy: number, ch: string, fg: number, cellBg?: number, bold = false): void => {
    const back = cellBg === undefined ? bg : rgbColor(cellBg);
    const showing = ch === ' ' || ch === '█' || ch === '▄' || ch === '▀' ? rgbColor(fg) : legibleOn(rgbColor(fg), back, MIN_GLYPH_CONTRAST, MEDAL_GLYPH_FALLBACKS);
    view.set(x + dx, y + dy, ch, { fg: showing, bg: back, attrs: bold ? Attr.Bold : 0 });
  };
  put(0, 0, ' ', c.light);
  put(1, 0, '╲', rib(0xff5c6e));
  put(2, 0, '▾', rib(GOLD));
  put(3, 0, '╱', rib(0x6c9bff));
  put(4, 0, ' ', c.light);
  put(0, 1, '▄', c.light);
  put(1, 1, '█', c.light);
  put(2, 1, '█', c.color);
  put(3, 1, '█', c.color);
  put(4, 1, '▄', c.dark);
  put(0, 2, '█', c.light);
  put(1, 2, '█', c.color);
  put(2, 2, m ? '✦' : '·', m ? shine : 0x7a7069, c.color, true);
  put(3, 2, '█', c.color);
  put(4, 2, '█', c.dark);
  put(0, 3, '▀', c.color);
  put(1, 3, '█', c.color);
  put(2, 3, '█', c.dark);
  put(3, 3, '█', c.dark);
  put(4, 3, '▀', c.dark);
}

/**
 * The game-over card: GAME OVER (or NEW BEST!), the medal, score and best, and how to fly again. It
 * rises into place and counts the score up, and a medal is won as the count reaches it. Three sizes: with medal art when roomy, the mini-font title when there is height, and a
 * one-line title in tiny views.
 */
export function drawOverCard(F: HudFrame): void {
  const { view, state, lay, tier, theme } = F;
  const final = state.sim.score;
  const k = F.reduced || F.attract ? 1 : Math.min(1, state.overT / COUNT_S);
  const score = Math.round(final * (1 - (1 - k) * (1 - k)));
  const best = Math.max(state.best, final);
  const medal = medalFor(score);
  const next = nextMedal(score);
  // A bot's run (attract mode) sets no record: no best, no NEW BEST!.
  const record = !F.attract && state.newBest && state.best > 0;
  const beatBy = record ? final - state.best : 0;
  const title = record ? 'NEW BEST!' : 'GAME OVER';
  const titleRgb = title === 'GAME OVER' ? rgbOf(theme.status.danger, 0xff5c6e) : GOLD;
  const art = tier >= 1 && lay.rows >= 24 && lay.cols >= 44;
  const cardW = Math.min(lay.cols - 2, 46);
  // The mini-font title needs height and must fit inside the card's border (GAME OVER is 33 columns,
  // wider than the card in the narrowest views the game allows).
  const mini = lay.rows >= 14 && miniWidth(view, title, tier) <= cardW - 2;
  const showKeys = !F.attract;
  const titleRows = mini ? 4 : 2;
  const statRows = art ? 5 : mini ? 4 : 2;
  const { x0, y0, w, h } = card(F, cardW, 2 + titleRows + statRows + (beatBy > 0 ? 1 : 0) + (showKeys ? 2 : 0), titleRgb, F.reduced || F.attract ? 0 : Math.round(4 * Math.max(0, 1 - state.overT / RISE_S)));
  const bg = theme.surface.overlay;
  const bgRgb = rgbOf(bg, 0x1c1830);
  const inner = w - 2;
  let y = y0 + 1;

  if (mini) {
    const tw = miniWidth(view, title, tier);
    miniText(view, x0 + centerX(w, tw), y, title, titleRgb, mix(titleRgb, 0xffffff, 0.55), tier, F.reduced ? undefined : ((state.overT * 30) % 60) - 10);
    y += 4;
  } else {
    view.text(x0 + centerX(w, widthOf(view, title)), y, title, style(rgbColor(titleRgb), bg, true));
    y += 2;
  }

  const scoreLine = F.attract ? `SCORE ${score}` : `SCORE ${score}   BEST ${best}`;
  const medalLine = medal ? `${medal.name} medal` : 'no medal yet';
  const medalFg = textOn(theme, medal ? rgbColor(medalRgb(medal).color) : theme.text.secondary, bg);
  const secondary = textOn(theme, theme.text.secondary, bg);
  const nextLine = next ? `${next.at - score} more for ${next.name}` : 'every medal won!';
  if (art) {
    const block = 5 + 3 + Math.max(widthOf(view, scoreLine), widthOf(view, medalLine), widthOf(view, nextLine));
    const ax = x0 + Math.max(1, centerX(w, block));
    medalArt(view, ax, y, medal, Math.floor(state.overT * 8), rgbColor(bgRgb));
    const tx = ax + 8;
    statLine(F, tx, y + 1, score, best, x0 + w - 1 - tx);
    view.text(tx, y + 2, medalLine, style(medalFg, bg, medal !== undefined), x0 + w - 1 - tx);
    view.text(tx, y + 3, nextLine, style(secondary, bg), x0 + w - 1 - tx);
    y += 5;
  } else {
    const sx = x0 + Math.max(1, centerX(w, widthOf(view, scoreLine)));
    statLine(F, sx, y, score, best, inner);
    view.text(x0 + Math.max(1, centerX(w, widthOf(view, medalLine))), y + 1, medalLine, style(medalFg, bg, medal !== undefined), inner);
    if (mini) view.text(x0 + Math.max(1, centerX(w, widthOf(view, nextLine))), y + 2, nextLine, style(secondary, bg), inner);
    y += statRows;
  }

  if (beatBy > 0) {
    const beat = `${pickGlyph(GLYPHS.star, tier)} beat ${state.best} by ${beatBy}`;
    view.text(x0 + 1 + Math.max(0, centerX(inner, widthOf(view, beat))), y, beat, style(textOn(theme, rgbColor(GOLD), bg), bg, true), inner);
  }

  if (showKeys) {
    const ready = state.overT >= RETRY_DELAY_S;
    keyRow(
      view,
      x0 + 1,
      y0 + h - 2,
      inner,
      hints(tier, [ACTION_FLAP, 'fly again', 'again']),
      ready ? theme.chip.keyFg : theme.text.disabled,
      ready ? theme.chip.keyBg : theme.surface.sunken,
      textOn(theme, theme.chip.label, theme.surface.overlay),
    );
  }
}

/** Seconds the game-over card takes to rise into place, and to count the score up. */
const RISE_S = 0.2;
const COUNT_S = 0.6;

/** `SCORE n   BEST m` (just `SCORE n` in attract mode), labels muted and numbers bright (gold for a new best). */
function statLine(F: HudFrame, x: number, y: number, score: number, best: number, maxW: number): void {
  const { view, theme, state } = F;
  const bg = theme.surface.overlay;
  const end = x + maxW;
  let cx = x;
  const put = (s: string, fg: number, bold: boolean): void => {
    if (cx < end) cx += view.text(cx, y, s, style(fg, bg, bold), end - cx);
  };
  const muted = textOn(theme, theme.text.muted, bg);
  put('SCORE ', muted, false);
  put(String(score), textOn(theme, rgbColor(CREAM), bg), true);
  if (F.attract) return;
  put('   BEST ', muted, false);
  put(String(best), textOn(theme, state.newBest ? rgbColor(GOLD) : theme.text.primary, bg), true);
}
