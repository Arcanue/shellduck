/**
 * The words over the night: the strip on top, the meters below, and the cards. They are the same in
 * the painted picture and in plain glyphs; only their ink differs.
 *
 * Nothing depends on colour alone: hearts are counted, the meters say their state in words, the lit
 * card has a marker and its key in front.
 */

import type { Color, Rect, RenderCtx, Style, Surface } from '../../engine/contracts/index.js';
import { Attr } from '../../engine/contracts/index.js';
import { GLYPH_CONTRAST, TEXT_CONTRAST, themedAccent } from '../../engine/util/contrast.js';
import { bossIn } from './module-state.js';
import { INK } from './palette.js';
import { CARD_ART } from './sprites.js';
import { cardRects } from './surface-layout.js';
import { CARD_GUARD, CHARGE_MAX, CHARGE_MIN, HULL_MAX, OVER_DELAY, isBoss, multOf } from './tuning.js';
import { Kind, Phase, type BeamState } from './types.js';
import { UPGRADES, Up } from './upgrades.js';
import { BOSS_NAMES, CHAPTERS, chapterOf } from './waves.js';

export type BeamRenderCtx = Pick<RenderCtx, 'theme' | 'reducedMotion' | 'mode'> & Partial<Pick<RenderCtx, 'menuOpen' | 'quitKey'>>;

export interface Scene {
  readonly view: Surface;
  readonly state: BeamState;
  readonly ctx: BeamRenderCtx;
  /** Half-block pixels in colour. */
  readonly picture: boolean;
  readonly mono: boolean;
  /** Unicode marks are safe. */
  readonly marks: boolean;
}

// ─── Ink ─────────────────────────────────────────────────────────────────────────────────────────

interface Inks {
  readonly text: Style;
  readonly dim: Style;
  readonly beam: Style;
  readonly gold: Style;
  readonly heart: Style;
  readonly warn: Style;
  readonly track: Style;
}

/** The strip's ink: its own colours over the picture, the theme's in plain glyphs. */
function inks(sc: Scene): Inks {
  if (sc.mono) {
    const bold: Style = { attrs: Attr.Bold };
    return { text: {}, dim: {}, beam: bold, gold: bold, heart: bold, warn: bold, track: {} };
  }
  if (sc.picture) {
    const on = (fg: Color): Style => ({ fg, bg: INK.strip });
    return { text: on(INK.stripText), dim: on(INK.stripDim), beam: on(INK.beam), gold: on(INK.gold), heart: on(INK.heart), warn: on(INK.warn), track: on(INK.stripDim) };
  }
  const t = sc.ctx.theme;
  const on = (c: Color): Style => ({ fg: themedAccent(c, t, TEXT_CONTRAST), bg: t.surface.base });
  return { text: on(t.text.primary), dim: on(t.text.secondary), beam: on(t.accent.primary), gold: on(t.status.warning), heart: on(t.status.danger), warn: on(t.status.warning), track: on(t.text.secondary) };
}

const commas = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const wide = (text: string): number => [...text].length;

/** Text that ends at column `right` (exclusive). */
function right(view: Surface, x: number, y: number, text: string, style: Style): number {
  view.text(x - wide(text), y, text, style);
  return x - wide(text);
}

function bar(sc: Scene, x: number, y: number, w: number, part: number, full: Style, empty: Style): void {
  const n = part <= 0 ? 0 : Math.max(1, Math.round(w * Math.min(1, part)));
  const [on, off] = sc.marks ? ['━', '─'] : ['=', '-'];
  if (n > 0) sc.view.text(x, y, on.repeat(n), full);
  if (n < w) sc.view.text(x + n, y, off.repeat(w - n), empty);
}

// ─── The strips ──────────────────────────────────────────────────────────────────────────────────

export function drawStrips(sc: Scene): void {
  const { view, state } = sc;
  const ink = inks(sc);
  const W = view.width;
  const last = view.height - 1;
  const ground = sc.mono ? undefined : sc.picture ? { bg: INK.strip } : { bg: sc.ctx.theme.surface.base };
  view.fill({ x: 0, y: 0, width: W, height: 1 }, ground);
  view.fill({ x: 0, y: last, width: W, height: 1 }, ground);

  // Top left: points and multiplier.
  const mult = multOf(state.combo);
  let x = 1 + view.text(1, 0, commas(state.score), { ...ink.text, attrs: Attr.Bold });
  if (mult > 1) x += 1 + view.text(x + 1, 0, `${sc.marks ? '×' : 'x'}${mult}`, { ...ink.gold, attrs: Attr.Bold });

  // Top right: the hull, as hearts.
  const [heart, gone] = sc.marks ? ['♥', '♡'] : ['#', '.'];
  const hearts = Math.max(3, state.hull);
  let r = W - 1;
  if (hearts > state.hull) r = right(view, r, 0, gone.repeat(hearts - state.hull), ink.dim);
  if (state.hull > 0) r = right(view, r, 0, heart.repeat(state.hull), ink.heart);
  if (W >= 60) r = right(view, r - 1, 0, 'Hull', ink.dim);

  // Between them: the flagship and its bar, or where we are.
  const boss = bossIn(state);
  const mid = r - x - 4;
  if (boss !== undefined) {
    const name = BOSS_NAMES[boss.k - Kind.Lamplighter]!;
    const short = name.replace(/^The /, '');
    const label = mid >= wide(name) + 14 ? name : short;
    const w = Math.min(36, mid - wide(label) - 1);
    if (w >= 5) {
      const at = Math.max(x + 2, (W - w - wide(label) - 1) >> 1);
      const from = Math.min(at, r - 2 - w - wide(label) - 1);
      view.text(from, 0, label, { ...ink.warn, attrs: Attr.Bold });
      bar(sc, from + wide(label) + 1, 0, w, boss.hp / boss.max, ink.warn, ink.track);
    }
  } else if (state.phase !== Phase.Ready) {
    const long = `${CHAPTERS[chapterOf(state.wave)]!} · Wave ${state.wave + 1}`;
    const label = mid >= wide(long) ? (sc.marks ? long : long.replace('·', '-')) : `Wave ${state.wave + 1}`;
    if (mid >= wide(label)) view.text(Math.min(Math.max(x + 2, (W - wide(label)) >> 1), r - 2 - wide(label)), 0, label, ink.text);
  }

  // Bottom left: the charge, and what it is good for.
  const ready = state.charge >= CHARGE_MIN;
  const full = state.charge >= CHARGE_MAX;
  const word = state.blast > 0 ? 'Blasting' : full ? 'FULL' : ready ? 'F Blast' : 'Catch beams';
  const label = W >= 60 ? 'Charge ' : '';
  view.text(1, last, label, ink.dim);
  const w = Math.max(8, Math.min(34, Math.floor(W * 0.24)));
  const at = 1 + wide(label);
  bar(sc, at, last, w, state.blast > 0 ? state.blast / state.blastLen : state.charge / CHARGE_MAX, full ? ink.gold : ink.beam, ink.track);
  view.text(at + w + 1, last, word, ready || state.blast > 0 ? { ...(full ? ink.gold : ink.beam), attrs: Attr.Bold } : ink.dim);

  // Bottom right: the shield.
  const up = state.shield > 0;
  const shield = up ? 'Shield up' : state.shieldWait > 0 || state.blast > 0 ? 'Shield ...' : 'Shield ready';
  let s = right(view, W - 1, last, shield.padEnd(12), up ? { ...ink.beam, attrs: Attr.Bold } : state.shieldWait > 0 || state.blast > 0 ? ink.dim : ink.text);
  // The cards taken so far, where there is room for them.
  if (W >= 110) {
    const taken = UPGRADES.map((u, i) => (state.ups[i]! > 0 ? `${u.name}${state.ups[i]! > 1 ? ` ${state.ups[i]}` : ''}` : '')).filter((t) => t !== '');
    let line = taken.join(', ');
    const room = s - (at + w + 16) - 3;
    if (wide(line) > room) line = `${taken.length} upgrades`;
    if (taken.length > 0 && room >= wide(line)) s = right(view, s - 3, last, line, ink.dim);
  }
}

// ─── Panels ──────────────────────────────────────────────────────────────────────────────────────

/** The colours of a card on this theme. */
function paper(sc: Scene): { ground: Style | undefined; text: Style; dim: Style; title: Style; edge: Style; lit: Style; chip: Style } {
  if (sc.mono) return { ground: {}, text: {}, dim: {}, title: { attrs: Attr.Bold }, edge: {}, lit: { attrs: Attr.Bold }, chip: { attrs: Attr.Inverse } };
  const t = sc.ctx.theme;
  const bg = t.surface.overlay;
  const on = (c: Color, min = TEXT_CONTRAST): Style => ({ fg: themedAccent(c, t, min, bg), bg });
  return {
    ground: { bg },
    text: on(t.text.primary),
    dim: on(t.text.secondary),
    title: { ...on(INK.beam), attrs: Attr.Bold },
    edge: on(t.border.strong, GLYPH_CONTRAST),
    lit: { ...on(INK.beam), attrs: Attr.Bold },
    chip: { fg: themedAccent(t.chip.keyFg, t, TEXT_CONTRAST, t.chip.keyBg), bg: t.chip.keyBg },
  };
}

type Line = readonly { readonly text: string; readonly as?: 'dim' | 'title' | 'chip' }[];

/** A centred card of `lines`; the first is its title. Returns its box. */
function panel(sc: Scene, lines: readonly Line[], y?: number): Rect {
  const { view } = sc;
  const p = paper(sc);
  const len = (l: Line): number => l.reduce((n, s) => n + wide(s.text), 0);
  const width = Math.min(view.width, Math.max(...lines.map(len)) + 6);
  const height = Math.min(view.height, lines.length + 2);
  const box = { x: (view.width - width) >> 1, y: Math.max(0, Math.min(view.height - height, y ?? (view.height - height) >> 1)), width, height };
  view.box(box, { border: sc.marks ? 'rounded' : 'ascii', style: p.edge, ...(p.ground !== undefined ? { fill: p.ground } : {}) });
  lines.slice(0, height - 2).forEach((l, i) => {
    let x = box.x + ((width - len(l)) >> 1);
    for (const s of l) x += view.text(x, box.y + 1 + i, s.text, s.as === undefined ? p.text : p[s.as], box.x + width - 1 - x);
  });
  return box;
}

const key = (text: string): { readonly text: string; readonly as: 'chip' } => ({ text: ` ${text} `, as: 'chip' });

/** The first card: what the keys do. */
export function drawReady(sc: Scene, y?: number): void {
  const { state, marks, view } = sc;
  const arrows = marks ? '← →' : 'Arrows';
  const small = view.width < 56 || view.height < 20;
  const lines: Line[] = [
    [{ text: small ? 'Catch beams, throw them back' : 'Catch their beams. Throw them back.', as: 'title' }],
    [],
    [key(arrows), { text: state.latch ? ' tap to fly, ' : ' fly, the gun fires by itself' }, ...(state.latch ? [key(marks ? '↓' : 'Down'), { text: ' to stop' }] : [])],
    [key('Space'), { text: small ? ' shield: catch beams' : ' shield: catches beams, fills the charge' }],
    [key('F'), { text: small ? ' blast it all back' : ' blast: throws all of it back' }],
  ];
  if (!small) lines.push([], [{ text: marks ? '✶ Red thorns cannot be caught: dodge them' : 'Thorns (*) cannot be caught: dodge them', as: 'dim' }]);
  lines.push([], [key('Space'), { text: ' Start' }]);
  if (view.height < 14) lines.splice(1, 1);
  panel(sc, lines, y);
}

export function drawPaused(sc: Scene): void {
  panel(sc, [[{ text: 'Paused', as: 'title' }], [], [key('P'), { text: ' Go on' }], [key('R'), { text: ' New run' }], [key('Q'), { text: sc.ctx.quitKey === 'menu' ? ' Menu' : ' Quit' }]]);
}

export function drawOver(sc: Scene): void {
  const { state, ctx } = sc;
  if (state.phaseT < OVER_DELAY) return;
  const attract = ctx.mode === 'attract';
  const lines: Line[] = [[{ text: state.newBest && !attract ? 'New best!' : 'Rocket down', as: 'title' }], [], [{ text: `${commas(state.score)} points` }], [{ text: `${CHAPTERS[chapterOf(state.wave)]!}, wave ${state.wave + 1}`, as: 'dim' }], [{ text: `${state.kills} ships, ${state.catches} catches, ${state.perfects} perfect`, as: 'dim' }]];
  if (!attract) {
    if (state.best > 0 && !state.newBest) lines.push([{ text: `Best ${commas(state.best)}`, as: 'dim' }]);
    lines.push([], state.phaseT >= OVER_DELAY + CARD_GUARD ? [key('Space'), { text: ' Again   ' }, key('Q'), { text: ctx.quitKey === 'menu' ? ' Menu' : ' Quit' }] : []);
  }
  panel(sc, lines);
}

// ─── The upgrades ────────────────────────────────────────────────────────────────────────────────

/** What a card says of its level: pips, or how much hull there is. */
function levelOf(sc: Scene, i: number): string {
  if (i === Up.Patch) return `Hull ${sc.state.hull} of ${HULL_MAX}`;
  const most = UPGRADES[i]!.most;
  const have = sc.state.ups[i]!;
  const [on, off] = sc.marks ? ['●', '○'] : ['*', '.'];
  return on.repeat(have + 1) + off.repeat(Math.max(0, most - have - 1));
}

export function drawCards(sc: Scene): void {
  const { view, state } = sc;
  const p = paper(sc);
  const rects = cardRects(view.width, view.height);
  const beside = rects[0]!.y === rects[1]!.y;
  const title = 'Pick an upgrade';
  const head = sc.mono ? { attrs: Attr.Bold } : { ...p.title };
  const ty = rects[0]!.y - 2;
  if (ty > 0) view.text((view.width - title.length - 2) >> 1, ty, ` ${title} `, head);
  state.offer.forEach((up, i) => {
    const r = rects[i]!;
    const u = UPGRADES[up]!;
    const lit = i === state.pick;
    const edge = lit ? p.lit : p.edge;
    view.box(r, { border: !sc.marks ? 'ascii' : lit ? 'heavy' : 'rounded', style: edge, ...(p.ground !== undefined ? { fill: p.ground } : {}) });
    const inner = r.width - 2;
    const middle = (text: string, y: number, style: Style): void => {
      view.text(r.x + 1 + Math.max(0, (inner - wide(text)) >> 1), r.y + y, text, style, inner);
    };
    if (beside) {
      const art = CARD_ART[up]!;
      if (sc.picture) art.put(view, r.x + ((r.width - art.width) >> 1), r.y + 1 + ((5 - ((art.height + 1) >> 1)) >> 1));
      else middle(levelOf(sc, up), 3, p.dim);
      middle(u.name, 6, lit ? p.lit : { ...p.text, attrs: Attr.Bold });
      middle(u.does, 7, p.text);
      if (sc.picture) middle(levelOf(sc, up), 8, p.dim);
      view.text(r.x + ((r.width - 3) >> 1), r.y + 9, ` ${i + 1} `, p.chip);
    } else {
      view.text(r.x + 2, r.y + 1, ` ${i + 1} `, p.chip);
      view.text(r.x + 6, r.y + 1, u.name, lit ? p.lit : { ...p.text, attrs: Attr.Bold }, r.width - 8);
      const level = levelOf(sc, up);
      if (r.width - 8 - wide(u.name) > wide(level)) view.text(r.x + r.width - 2 - wide(level), r.y + 1, level, p.dim);
      if (r.height >= 4) view.text(r.x + 6, r.y + 2, u.does, p.text, r.width - 8);
    }
    if (lit) view.text(r.x, r.y + (beside ? 6 : 1), sc.marks ? '▸' : '>', p.lit);
  });
  if (sc.ctx.mode === 'attract') return;
  const low = rects[2]!.y + rects[2]!.height;
  const hint = beside ? low + 1 : low;
  if (hint < view.height - 1) {
    const text = [` ${sc.marks ? '← →' : 'Arrows'} `, ' choose  ', ' Space ', ' take '];
    let x = (view.width - text.reduce((n, t) => n + wide(t), 0)) >> 1;
    text.forEach((t, i) => {
      x += view.text(x, hint, t, (i & 1) === 0 ? p.chip : p.text);
    });
  }
}

// ─── The opening of a wave ───────────────────────────────────────────────────────────────────────

/** What a wave is announced with: a big line, a small one, and how long. Undefined once it is over. */
export function bannerOf(state: BeamState): { readonly big: string; readonly small: string } | undefined {
  if (state.phase === Phase.Clear) return state.phaseT > 6 ? { big: 'Clear', small: '' } : undefined;
  if (state.phase !== Phase.Play || state.waveT > 95) return undefined;
  const boss = state.foes.find((f) => isBoss(f.k));
  if (boss !== undefined) return { big: BOSS_NAMES[boss.k - Kind.Lamplighter]!, small: 'Flagship' };
  if (state.wave % 5 === 0 && state.wave <= 15) return { big: CHAPTERS[chapterOf(state.wave)]!, small: `Wave ${state.wave + 1}` };
  return { big: `Wave ${state.wave + 1}`, small: '' };
}

/** A line of text on its own strip, centred: where big letters do not fit. */
export function chipLine(sc: Scene, text: string, y: number, x?: number): void {
  if (y < 1 || y >= sc.view.height - 1) return;
  const ink = inks(sc);
  const at = x === undefined ? (sc.view.width - wide(text) - 2) >> 1 : Math.max(0, Math.min(sc.view.width - wide(text) - 2, Math.round(x - wide(text) / 2 - 1)));
  sc.view.text(at, y, ` ${text} `, { ...ink.text, attrs: Attr.Bold });
}
