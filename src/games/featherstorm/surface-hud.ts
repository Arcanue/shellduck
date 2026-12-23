/**
 * Everything Featherstorm shows around the world: the panel under the view, the few words over it,
 * the cards (ready, paused, level clear, soaked) and the map for terminals that draw with glyphs.
 *
 * The panel is small and says things once: fluff (health), what is in the blaster, the valve wheel
 * once it is found, pests popped, and the mouse pad. In a large window these are pictures, drawn in
 * the panel's own dark colours; in a small one, one row of text in the theme's. A key is named where
 * it does something: `E Open` under the crosshair in front of a door, `X Stop` while a latched walk
 * goes on, and on the pad's own buttons.
 *
 * The ready card shows the few keys a run starts with, of the scheme in use (module-keymap.ts): what
 * a terminal without key-release events is told is not what a kitty-protocol terminal is told.
 */

import type { Color, Style, Surface, ThemeTokens } from '../../engine/contracts/index.js';
import { Attr, MIN_TEXT_CONTRAST, fixedAtan2, fixedCos, fixedSin, legibleOn, wrapAngle } from '../../engine/contracts/index.js';
import { ENEMY_KINDS, F_WATER, T_DOOR, T_EXIT, T_GATE, T_OPEN, T_SECRET, isDoorTile, type Level } from './level.js';
import { schemeOf } from './module-keymap.js';
import { levelSeconds } from './module-state.js';
import { FONT_5, FONT_7, Pix, c, clamp01, easeOut, fitScale, motionOf, textWidth } from '../../engine/util/pixkit.js';
import { castGrid, distance, gridHit, lineOfSight } from './sim-grid.js';
import { CARD_DELAY, DOOR, MESSAGE_FRAMES, PLAYER, WEAPONS, W_CANNON, W_POPPER } from './sim-tuning.js';
import { aimCone, aimLine } from './sim-weapons.js';
import { MODE, SCHEME_UNKNOWN, latches, type FsState } from './sim-types.js';
import { BUTTON_GAP, PAUSE_GO, chipsWidth, type Chips, type FsLayout } from './surface-layout.js';

/** What the text layer needs to know about the frame. */
export interface HudCtx {
  readonly theme: ThemeTokens;
  /** No colour at all: bold and inverse only. */
  readonly mono: boolean;
  /** Half-block pictures: the pictured panel and large letters. */
  readonly pix: boolean;
  /** A bot is playing in a preview: no prompts, no pad, no records. */
  readonly attract: boolean;
  readonly timeMs: number;
  /** Reduced motion: everything is drawn where it ends up. */
  readonly still: boolean;
  /** Development: show the position and heading (dev-play --debug, the pty harness). */
  readonly debug: boolean;
  /** The detail level drawn (debug only). */
  readonly detail?: number;
}

interface Pens {
  readonly base: Style;
  readonly text: Style;
  readonly strong: Style;
  readonly muted: Style;
  readonly accent: Style;
  readonly good: Style;
  readonly warn: Style;
  readonly bad: Style;
  readonly chip: Style;
}

function pensOn(theme: ThemeTokens, bg: Color, mono: boolean): Pens {
  if (mono) {
    const bold: Style = { attrs: Attr.Bold };
    return { base: {}, text: {}, strong: bold, muted: {}, accent: bold, good: bold, warn: bold, bad: { attrs: Attr.Bold | Attr.Inverse }, chip: { attrs: Attr.Inverse } };
  }
  const on = (fg: Color, attrs = 0): Style => ({ fg: legibleOn(fg, bg, MIN_TEXT_CONTRAST, [theme.text.primary, theme.text.onAccent]), bg, ...(attrs !== 0 ? { attrs } : {}) });
  const chipFg = legibleOn(theme.chip.keyFg, theme.chip.keyBg, MIN_TEXT_CONTRAST, [theme.text.primary, theme.text.onAccent]);
  return {
    base: { bg },
    text: on(theme.text.primary),
    strong: on(theme.text.primary, Attr.Bold),
    muted: on(theme.text.secondary),
    accent: on(theme.accent.primary, Attr.Bold),
    good: on(theme.status.success, Attr.Bold),
    warn: on(theme.status.warning, Attr.Bold),
    bad: on(theme.status.danger, Attr.Bold),
    chip: { fg: chipFg, bg: theme.chip.keyBg },
  };
}

// ─── The panel's own colours ─────────────────────────────────────────────────────────────────────

const INK = Object.freeze({
  panel: c(0x11171d),
  edge: c(0x2c3843),
  slot: c(0x1e272f),
  dim: c(0x46535f),
  text: c(0xe6e4d8),
  soft: c(0xa9b4bc),
  gold: c(0xffd152),
  goldLow: c(0xe59a2c),
  dark: c(0x0a0e12),
  good: c(0x7bd56a),
  warn: c(0xf2b13c),
  bad: c(0xef5a45),
  down: c(0xffd34a),
  crumb: c(0xe9c98c),
  water: c(0x55a8ee),
  waterLight: c(0xa9d8ff),
  plum: c(0xa46eb8),
  wing: c(0xbedceb),
  button: c(0x2a3641),
  buttonEdge: c(0x3c4b58),
});

/** The styles of words over the world: light on a dark strip, whatever the theme. */
function overPens(ctx: HudCtx): { readonly text: Style; readonly strong: Style; readonly soft: Style; readonly key: Style; readonly go: Style; readonly base: Style } {
  if (ctx.mono) {
    const bold: Style = { attrs: Attr.Bold };
    return { text: {}, strong: bold, soft: {}, key: { attrs: Attr.Inverse }, go: { attrs: Attr.Bold | Attr.Inverse }, base: {} };
  }
  if (!ctx.pix) {
    const pens = pensOn(ctx.theme, ctx.theme.surface.overlay, false);
    return { text: pens.text, strong: pens.accent, soft: pens.muted, key: pens.chip, go: { fg: legibleOn(ctx.theme.text.onAccent, ctx.theme.accent.primary, MIN_TEXT_CONTRAST, [ctx.theme.text.primary, ctx.theme.surface.base]), bg: ctx.theme.accent.primary, attrs: Attr.Bold }, base: pens.base };
  }
  const bg = INK.dark;
  return { text: { fg: INK.text, bg }, strong: { fg: INK.gold, bg, attrs: Attr.Bold }, soft: { fg: INK.soft, bg }, key: { fg: INK.dark, bg: INK.text }, go: { fg: INK.dark, bg: INK.gold, attrs: Attr.Bold }, base: { bg } };
}

/** `m:ss`. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The health bar: `width` cells, filled by the share of fluff left. */
export function fluffBar(hp: number, width: number, g1: boolean): string {
  const filled = Math.max(0, Math.min(width, Math.ceil((hp / PLAYER.maxHp) * width)));
  return (g1 ? '█' : '#').repeat(filled) + (g1 ? '░' : '-').repeat(width - filled);
}

// ─── The panel ───────────────────────────────────────────────────────────────────────────────────

const panel = new Pix(1, 1);

/** Draws the panel under the view: pictures where there is room for them, one row of text elsewhere. */
export function drawHud(view: Surface, layout: FsLayout, state: FsState, ctx: HudCtx): void {
  if (layout.statusRow < 0) return;
  if (ctx.pix && layout.hudRows > 2) drawPanel(view, layout, state, ctx);
  else drawStatus(view, layout, state, ctx);
}

const padWord = (word: string, g1: boolean): string => (g1 ? word : ({ '◄': '<', '▲': '^', '▼': 'v', '►': '>' }[word] ?? word));

function drawStatus(view: Surface, layout: FsLayout, state: FsState, ctx: HudCtx): void {
  const g1 = view.caps.glyphTier >= 1;
  const pens = pensOn(ctx.theme, ctx.theme.surface.base, ctx.mono);
  const p = state.player;
  view.fill({ x: 0, y: layout.statusRow, width: layout.cols, height: layout.hudRows }, pens.base);
  const y = layout.statusRow + (layout.hudRows > 2 ? layout.hudRows >> 1 : 0);
  let x = 1;
  const end = (ctx.attract ? layout.cols : layout.statusWidth) - 1;
  const piece = (...parts: readonly (readonly [string, Style])[]): void => {
    let width = x > 1 ? 2 : 0;
    for (const [text] of parts) width += view.measure.width(text);
    if (x + width > end) return;
    if (x > 1) x += 2;
    for (const [text, style] of parts) x += view.text(x, y, text, style);
  };
  const ammo = p.weapon === W_POPPER ? p.crumbs : p.water;
  piece(
    ['Fluff ', pens.muted],
    [fluffBar(p.hp, layout.cols >= 60 ? 8 : 5, g1), p.hurt > 0 ? pens.bad : p.hp > 50 ? pens.good : p.hp > 25 ? pens.warn : pens.bad],
    [` ${String(p.hp).padStart(3)}`, pens.strong],
  );
  piece([p.weapon === W_POPPER ? 'Crumbs ' : 'Water ', pens.muted], [String(ammo).padStart(2), ammo === 0 ? pens.bad : pens.strong]);
  piece([g1 ? '♦ ' : '* ', pens.muted], [`${state.pops}/${state.enemies.length}`, pens.strong]);
  if (p.valve) piece(['Valve', pens.accent]);
  if (ctx.attract) return;
  for (const b of layout.pad) {
    const row = b.h === 1 ? b.y : y;
    view.fill({ x: b.x, y: row, width: b.w, height: 1 }, pens.chip);
    const word = b.key === '' ? padWord(b.word, g1) : `${b.key} ${b.word}`;
    view.text(b.x + ((b.w - word.length) >> 1), row, word, pens.chip, b.w);
  }
}

/** The feather, the crumb, the drop, the wheel and the gnat, 7 pixels high, at (x, y). */
const ICONS = {
  feather(x: number, y: number): void {
    panel.line(x + 1, y + 6, x + 6, y + 0, INK.down, 1.6);
    panel.line(x + 0, y + 7, x + 4, y + 2, INK.dark);
  },
  crumb(x: number, y: number, on: boolean): void {
    panel.ellipse(x + 3, y + 3.5, 3.2, 2.8, on ? INK.crumb : INK.dim);
    panel.rect(x + 2, y + 2, 1, 1, INK.dark, 0.5);
    panel.rect(x + 4, y + 4, 1, 1, INK.dark, 0.5);
  },
  drop(x: number, y: number, on: boolean): void {
    panel.ellipse(x + 3, y + 4.4, 2.8, 2.6, on ? INK.water : INK.dim);
    panel.rect(x + 2, y + 1, 2, 2, on ? INK.water : INK.dim);
    panel.rect(x + 3, y, 1, 1, on ? INK.water : INK.dim);
    if (on) panel.rect(x + 1, y + 4, 1, 2, INK.waterLight);
  },
  wheel(x: number, y: number, on: boolean): void {
    const color = on ? INK.gold : INK.dim;
    panel.ring(x + 3, y + 3, 3.4, 3.4, color);
    panel.rect(x + 3, y, 1, 7, color);
    panel.rect(x, y + 3, 7, 1, color);
  },
  gnat(x: number, y: number): void {
    panel.ellipse(x + 1.2, y + 1.6, 1.8, 1.5, INK.wing);
    panel.ellipse(x + 6.8, y + 1.6, 1.8, 1.5, INK.wing);
    panel.ellipse(x + 4, y + 4, 2.8, 2.8, INK.plum);
    panel.rect(x + 2, y + 3, 1, 1, INK.bad);
    panel.rect(x + 5, y + 3, 1, 1, INK.bad);
  },
};

function drawPanel(view: Surface, layout: FsLayout, state: FsState, ctx: HudCtx): void {
  const w = layout.cols;
  const h = layout.hudRows * 2;
  const p = state.player;
  const m = motionOf(state, ctx.timeMs, ctx.still || ctx.attract);
  panel.resize(w, h);
  panel.fill(INK.panel);
  panel.rect(0, 0, w, 1, INK.edge);
  const wide = layout.statusWidth >= 108;
  const number = (text: string, x: number, color: Color): number => panel.letters(text, x, 2, { font: FONT_5, color });

  // Fluff: the feather, the bar with a white ghost of what was just lost, the number.
  let x = 2;
  ICONS.feather(x, 1);
  x += 8;
  // Shorter where the pad would otherwise cover the valve wheel's place.
  const barW = wide ? 20 : Math.max(8, Math.min(18, layout.statusWidth - 50));
  const share = clamp01(p.hp / PLAYER.maxHp);
  const color = p.hp > 50 ? INK.good : p.hp > 25 ? INK.warn : INK.bad;
  panel.roundRect(x, 2, barW, 5, 1, INK.slot);
  const ghost = m.glide('fluff', share, 700);
  if (ghost > share) panel.rect(x, 2, Math.ceil(barW * ghost), 5, INK.text);
  if (share > 0) {
    panel.rect(x, 2, Math.max(1, Math.round(barW * share)), 5, color);
    panel.rect(x, 2, Math.max(1, Math.round(barW * share)), 1, INK.text, 0.35);
  }
  x += barW + 2;
  number(String(p.hp), x, p.hp > 25 ? INK.text : INK.bad);
  x += 13;

  // The blaster: crumbs one by one, or the water in the tank.
  const cannon = p.weapon === W_CANNON;
  const ammo = cannon ? p.water : p.crumbs;
  const most = WEAPONS[cannon ? W_CANNON : W_POPPER]!.capacity;
  if (cannon) ICONS.drop(x, 1, ammo > 0);
  else ICONS.crumb(x, 1, ammo > 0);
  x += 8;
  if (wide) {
    if (cannon) {
      panel.roundRect(x, 2, 17, 5, 1, INK.slot);
      if (ammo > 0) panel.rect(x, 2, Math.max(1, Math.round((17 * ammo) / most)), 5, INK.water);
    } else for (let i = 0; i < most; i++) panel.rect(x + (i % 6) * 3, 2 + Math.floor(i / 6) * 3, 2, 2, i < ammo ? INK.crumb : INK.slot);
    x += 19;
  }
  number(String(ammo), x, ammo > 0 ? INK.text : INK.bad);
  x += 9;

  // The valve wheel's place, empty until it is found; then it jumps in.
  const got = m.since('valve', p.valve ? 1 : 0);
  const hop = p.valve && got < 420 ? Math.sin((got / 420) * Math.PI) : 0;
  ICONS.wheel(x, 1 - Math.round(hop * 2), p.valve);
  x += 9;
  const popped = m.since('pops', state.pops);
  if (x + 10 + textWidth('0/0', FONT_5) < layout.statusWidth) {
    ICONS.gnat(x, popped < 200 ? 0 : 1);
    number(`${state.pops}/${state.enemies.length}`, x + 10, popped < 500 ? INK.gold : INK.text);
  }

  if (!ctx.attract) for (const b of layout.pad) panel.roundRect(b.x, 1, b.w, h - 1, 1, INK.button);
  view.blit({ width: w, height: h, data: panel.data, stride: w }, 0, layout.statusRow * 2, { mode: 'half', transparent: false });
  if (ctx.attract) return;
  const word: Style = { fg: INK.text, bg: INK.button };
  const key: Style = { fg: INK.gold, bg: INK.button, attrs: Attr.Bold };
  for (const b of layout.pad) {
    if (b.key === '') view.text(b.x + (b.w >> 1), b.y + 2, b.word, word);
    else {
      view.text(b.x + ((b.w - b.word.length) >> 1), b.y + 1, b.word, word);
      view.text(b.x + (b.w >> 1), b.y + 2, b.key, key);
    }
  }
}

// ─── Words over the world ────────────────────────────────────────────────────────────────────────

const faceHit = gridHit();

/** What Use would do right now, in a word or two, and whether it would work. */
export function useOffer(state: FsState, level: Level): { readonly text: string; readonly works: boolean } | undefined {
  const p = state.player;
  const closed = state.doorOpen.map((open) => (open >= DOOR.pass ? open : 0));
  castGrid(level, closed, p.x, p.y, fixedCos(p.angle), fixedSin(p.angle), PLAYER.useReach, faceHit);
  if (!faceHit.hit) return undefined;
  const i = faceHit.ty * level.w + faceHit.tx;
  const tile = level.tiles[i]!;
  if (tile === T_EXIT) return { text: 'Leave', works: true };
  // The loose reeds are a secret: they say nothing.
  if (!isDoorTile(tile) || tile === T_SECRET) return undefined;
  const d = level.doorAt[i]!;
  if (state.doorMove[d] === 1 || state.doorOpen[d]! >= DOOR.travel) return undefined;
  if (tile === T_GATE) return p.valve ? { text: 'Turn the wheel', works: true } : { text: 'Needs the valve wheel', works: false };
  return { text: 'Open', works: true };
}

/** What the player is after right now, in a few words. */
export function objective(state: FsState, level: Level): string {
  if (!state.player.valve) return 'Find the valve wheel';
  const gate = level.doors.findIndex((d) => d.kind === 'gate');
  if (gate >= 0 && state.doorOpen[gate]! < DOOR.pass) return 'Turn the sluice gate';
  return 'Leave by the outflow hatch';
}

/** Frames the goal stays up when a run starts. */
const GOAL_FRAMES = 240;

/** Breaks `text` into lines of at most `width` columns, at spaces. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line !== '' && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line === '' ? word : `${line} ${word}`;
  }
  lines.push(line);
  return lines;
}

/** The message of the moment, what Use would do, and how to stop: each only while it is of use. */
export function drawWords(view: Surface, layout: FsLayout, state: FsState, level: Level, ctx: HudCtx): void {
  if (ctx.attract || state.phase !== 'play' || state.paused || layout.viewRows < 6) return;
  const pens = overPens(ctx);
  const cols = layout.cols;
  const said = state.messageT > 0 ? state.message : state.mapOpen || state.frame < GOAL_FRAMES ? objective(state, level) : '';
  if (said !== '') {
    // It opens from the middle in an eighth of a second.
    const age = state.messageT > 0 ? MESSAGE_FRAMES - state.messageT : state.frame;
    const open = ctx.still || state.mapOpen ? 1 : easeOut((age + 1) / 8);
    const top = layout.hudRows > 2 ? 2 : state.mapOpen ? 0 : 1;
    wrap(said, cols - 4).forEach((line, i) => {
      const w = view.measure.width(line) + 2;
      const shown = Math.max(2, Math.round(w * open));
      const x = (cols - w) >> 1;
      view.fill({ x: x + ((w - shown) >> 1), y: top + i, width: shown, height: 1 }, pens.base);
      if (open >= 1) view.text(x + 1, top + i, line, pens.strong);
    });
  }
  if (state.mapOpen) return;
  const chip = (x: number, y: number, key: string, does: string): void => {
    const at = x + view.text(x, y, ` ${key} `, pens.key);
    view.text(at, y, ` ${does} `, pens.text);
  };
  const offer = useOffer(state, level);
  if (offer !== undefined) {
    const y = Math.min(layout.viewRows - 1, (layout.viewRows >> 1) + 3);
    const w = offer.text.length + 2 + (offer.works ? 3 : 0);
    const x = (cols - w) >> 1;
    if (offer.works) chip(x, y, 'E', offer.text);
    else view.text(x, y, ` ${offer.text} `, pens.text);
  }
  if (latches(state.scheme) && state.player.latchMove !== 0) chip(2, layout.viewRows - 2, 'X', 'Stop');
}

/** Development: the pose, the nearest pest and the numbers as words, over the top of the view (test-pilot.ts reads them). */
export function drawDebug(view: Surface, layout: FsLayout, state: FsState, level: Level, ctx: HudCtx): void {
  const pens = pensOn(ctx.theme, ctx.theme.surface.base, ctx.mono);
  const p = state.player;
  const g1 = view.caps.glyphTier >= 1;
  const popper = p.weapon === W_POPPER;
  const card = !cardUp(state, false) ? '' : state.paused ? ' PAUSED' : state.phase === 'won' ? ' LEVEL CLEAR' : state.phase === 'lost' ? ' SOAKED!' : ` ${schemeOf(state.scheme).summary}`;
  const top = [
    `FLUFF ${fluffBar(p.hp, 5, g1)} ${String(p.hp).padStart(3)}`,
    `${popper ? 'Popper' : 'Cannon'} ${String(popper ? p.crumbs : p.water).padStart(2)}`,
    `Valve ${p.valve ? 'yes' : 'no'}`,
    `Pops ${state.pops}/${state.enemies.length}`,
    `${debugPose(state)}${ctx.detail === undefined ? '' : ` d${ctx.detail}`}`,
  ].join(' | ');
  view.fill({ x: 0, y: 0, width: layout.cols, height: 2 }, pens.base);
  view.text(1, 0, top, pens.text, layout.cols - 1);
  view.text(1, 1, `${debugTarget(state, level)}${card}`, pens.text, layout.cols - 1);
  // The pad under the names the harness clicks by.
  const names: Readonly<Record<string, string>> = { 'turn-left': '[<]', forward: '[^]', back: '[v]', 'turn-right': '[>]', use: '[USE]', swap: '[SWAP]', map: '[MAP]' };
  for (const b of layout.pad) view.text(b.x, b.y + (b.h >> 1), names[b.id]!, pens.chip, b.w);
}

/** `@x,y aANGLE`: where the player stands (tenths of a tile) and looks (angle units). */
export function debugPose(state: FsState): string {
  const p = state.player;
  const tenth = (v: number): string => (Math.floor((v * 10) / 65536) / 10).toFixed(1);
  return `@${tenth(p.x)},${tenth(p.y)} a${p.angle}`;
}

/**
 * `T kind dist bearing on|off`: the nearest living enemy with a clear line to the player, how far
 * it is (tenths of a tile), where it is relative to the view (angle units, negative to the left),
 * and whether the blaster in hand would hit it now (`on`: the crosshair is on it, in words; a
 * doorway's corner can be in the way of a pest that is in plain sight). `T none` when there is
 * none. For the pty harness, which plays by reading the screen.
 */
export function debugTarget(state: FsState, level: Level): string {
  const p = state.player;
  let best = -1;
  let bestDist = 0x7fffffff;
  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i]!;
    if (e.mode === MODE.GONE) continue;
    const d = distance(p.x, p.y, e.x, e.y);
    if (d < bestDist && lineOfSight(level, state.doorOpen, p.x, p.y, e.x, e.y)) {
      best = i;
      bestDist = d;
    }
  }
  if (best < 0) return 'T none';
  const e = state.enemies[best]!;
  const bearing = wrapAngle(fixedAtan2(e.y - p.y, e.x - p.x) - p.angle);
  const spec = WEAPONS[p.weapon]!;
  const on =
    p.weapon === W_POPPER
      ? aimLine(level, state.doorOpen, state.enemies, p.x, p.y, p.angle, spec.range, spec.spread).enemy === best
      : aimCone(level, state.doorOpen, state.enemies, p.x, p.y, p.angle, spec.range, spec.spread).includes(best);
  return `T ${ENEMY_KINDS[e.kind]} ${(Math.floor((bestDist * 10) / 65536) / 10).toFixed(1)} ${bearing > 2048 ? bearing - 4096 : bearing} ${on ? 'on' : 'off'}`;
}

// ─── Cards ───────────────────────────────────────────────────────────────────────────────────────

/** True when a card covers the view (the world behind it is drawn darker). */
export function cardUp(state: FsState, attract: boolean): boolean {
  if (state.paused) return true;
  if (state.phase === 'ready') return !attract;
  return (state.phase === 'won' || state.phase === 'lost') && state.endT >= CARD_DELAY;
}

/** A card: its name in large letters, a few lines of words, the way on. */
interface Card {
  readonly title: string;
  /** What the title is drawn in: gold, or water. */
  readonly wet?: boolean;
  readonly lines: readonly { readonly text: string; readonly strong?: boolean }[];
  /** Keys and what they do, on one row (two where it is narrow). */
  readonly keys?: Chips;
  readonly go: Chips;
}

/** The card the state calls for, if any. */
export function cardFor(state: FsState, level: Level, attract: boolean, g1: boolean, still = true): Card | undefined {
  const dot = g1 ? '·' : '|';
  const scheme = schemeOf(state.scheme);
  const keys = scheme.keys.map(([key, does]) => [g1 ? key : key.replace('◄ ►', '< >'), does] as const);
  if (state.paused) return { title: 'PAUSED', lines: [], keys, go: PAUSE_GO };
  if (state.phase === 'ready') {
    if (attract) return undefined;
    const story = { title: 'FEATHERSTORM', lines: [{ text: 'Find the valve wheel, open the sluice gate, leave by the hatch.' }] };
    // The keys depend on the keyboard, which the first step's input tells (one frame after the
    // first draw): until then the card names none, so it can never name the wrong ones.
    if (state.scheme === SCHEME_UNKNOWN) return { ...story, go: [] };
    return { ...story, keys, go: [[scheme.start, 'to start']] };
  }
  if ((state.phase !== 'won' && state.phase !== 'lost') || state.endT < CARD_DELAY) return undefined;
  const facts = `Time ${clock(levelSeconds(state))} ${dot} Pops ${state.pops}/${state.enemies.length} ${dot} Secrets ${state.secrets}/${level.secrets}`;
  // The score counts up while the card opens.
  const counted = still ? state.score : Math.round(state.score * easeOut((state.endT - CARD_DELAY) / 50));
  const record = !attract && state.phase === 'won' && state.best > 0 && state.score > state.best;
  const score = `Score ${counted}${record ? ` ${dot} New best!` : !attract && state.best > 0 ? ` ${dot} Best ${state.best}` : ''}`;
  return {
    title: state.phase === 'won' ? 'LEVEL CLEAR' : 'SOAKED!',
    wet: state.phase === 'lost',
    lines: [{ text: facts }, { text: score, strong: true }],
    go: attract ? [] : [[scheme.keys.find(([, does]) => does === 'fire')![0], 'Play again']],
  };
}

/** Where a card's title and its words go. `scale` 0: the title is a row of spaced capitals. */
export interface CardPlace {
  readonly scale: number;
  readonly font: typeof FONT_7;
  /** Top of the large letters, in pixels (two a row). */
  readonly titleY: number;
  /** The words' box, in cells. */
  readonly box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  /** The first row of words, and what each of them holds. */
  readonly first: number;
  readonly rows: readonly (readonly ['title' | 'line' | 'keys' | 'go' | 'gap', number])[];
  readonly keyRows: readonly Chips[];
}

/** Lays a card out over the row of its buttons; what does not fit is left out from the least important on. */
export function placeCard(card: Card, layout: FsLayout, pix: boolean): CardPlace {
  const cols = layout.cols;
  const rows = layout.viewRows;
  let font = FONT_7;
  let scale = pix && rows >= 14 ? fitScale(card.title, cols - 4, rows >= 30 ? 3 : 1, FONT_7) : 0;
  if (scale === 0 && pix && rows >= 12) {
    scale = fitScale(card.title, cols - 2, 1, FONT_5);
    font = FONT_5;
  }
  const keyRows: Chips[] = [];
  const keys = card.keys ?? [];
  if (keys.length > 0) {
    if (chipsWidth(keys) + 4 <= cols) keyRows.push(keys);
    else {
      const half = Math.ceil(keys.length / 2);
      keyRows.push(keys.slice(0, half), keys.slice(half));
    }
  }
  const titleRows = scale > 0 ? Math.ceil((font.height * scale) / 2) + 1 : 0;
  const order: (readonly ['title' | 'line' | 'keys' | 'go' | 'gap', number])[] = [];
  if (scale === 0) order.push(['title', 0]);
  card.lines.forEach((line, i) => {
    if (line.text.length + 2 <= cols) order.push(['line', i]);
  });
  if (keyRows.length > 0) {
    order.push(['gap', 0]);
    keyRows.forEach((_, i) => order.push(['keys', i]));
  }
  if (card.go.length > 0) order.push(['gap', 1], ['go', 0]);
  const room = Math.max(1, layout.goRow - titleRows);
  // Gaps go first, then the story, then the keys; the title and the way on stay.
  for (const kind of ['gap', 'line', 'keys'] as const) {
    while (order.length > room) {
      const at = order.map(([k]) => k).lastIndexOf(kind);
      if (at < 0) break;
      order.splice(at, 1);
    }
  }
  const inner = Math.max(
    1,
    ...order.map(([kind, i]) =>
      kind === 'title' ? spaced(card.title, cols).length : kind === 'line' ? card.lines[i]!.text.length : kind === 'keys' ? chipsWidth(keyRows[i]!) : kind === 'go' ? chipsWidth(card.go, BUTTON_GAP) : 0,
    ),
  );
  const width = Math.min(cols, inner + 6);
  // An empty row above and below the words where the view has them; the title a row above that.
  const first = Math.max(0, layout.goRow - order.length + 1);
  const boxY = first - (first > titleRows ? 1 : 0);
  const height = Math.min(rows - boxY, first - boxY + order.length + 1);
  const titleY = Math.max(0, boxY - titleRows - 1) * 2;
  return { scale, font, titleY, box: { x: (cols - width) >> 1, y: boxY, width, height }, first, rows: order, keyRows };
}

/** `TITLE`, spaced out where there is room for it. */
function spaced(title: string, cols: number): string {
  const wide = [...title].join(' ');
  return wide.length + 6 <= cols ? wide : title;
}

/** Draws the card's words (its large title is already in the picture: surface-world.ts paintTitle). */
export function drawCard(view: Surface, card: Card, place: CardPlace, ctx: HudCtx): void {
  const pens = overPens(ctx);
  const { box, first, rows, keyRows } = place;
  if (rows.length === 0) return;
  view.fill(box, pens.base);
  const centred = (text: string, y: number, style: Style): void => {
    view.text(box.x + ((box.width - view.measure.width(text)) >> 1), y, text, style, box.width);
  };
  const chips = (keys: Chips, y: number, style: Style, gap = 0): void => {
    // Centred in the view, not in the box: a click finds them there (surface-layout.ts `pauseChipAt`).
    let x = Math.max(0, (view.width - chipsWidth(keys, gap)) >> 1);
    for (const [key, does] of keys) {
      x += view.text(x, y, ` ${key} `, pens.key);
      x += view.text(x, y, ` ${does} `, style) + gap;
    }
  };
  rows.forEach(([kind, i], r) => {
    const y = first + r;
    if (kind === 'title') centred(spaced(card.title, view.width), y, pens.strong);
    else if (kind === 'line') centred(card.lines[i]!.text, y, card.lines[i]!.strong === true ? pens.strong : pens.text);
    else if (kind === 'keys') chips(keyRows[i]!, y, pens.text);
    else if (kind === 'go') chips(card.go, y, pens.go, BUTTON_GAP);
  });
}

// ─── The map, in glyphs ──────────────────────────────────────────────────────────────────────────

/** The character a tile shows on the glyph map (' ' for a tile not seen yet). */
export function mapGlyph(state: FsState, level: Level, tx: number, ty: number): string {
  const i = ty * level.w + tx;
  if (state.seen[i] !== 1) return ' ';
  const tile = level.tiles[i]!;
  if (tile === T_OPEN) return level.floor[i] === F_WATER ? '~' : '.';
  if (tile === T_EXIT) return 'X';
  if (tile >= T_DOOR) {
    if (state.doorOpen[level.doorAt[i]!]! >= DOOR.pass) return '.';
    return tile === T_GATE ? 'G' : tile === T_SECRET ? '#' : '+';
  }
  return '#';
}

const HEADINGS = ['>', 'v', '<', '^'];

/**
 * The map for terminals that draw with glyphs (16 colours, no colour): one character a tile, two
 * columns wide where there is room so tiles come out square, cropped around the player when the
 * view is smaller than the level.
 */
export function drawGlyphMap(view: Surface, layout: FsLayout, state: FsState, level: Level, ctx: HudCtx): void {
  const tw = layout.cols >= level.w * 2 + 2 ? 2 : 1;
  const visW = Math.min(level.w, Math.floor(layout.cols / tw));
  const visH = Math.min(level.h, layout.viewRows);
  if (visW <= 0 || visH <= 0) return;
  const px = state.player.x >> 16;
  const py = state.player.y >> 16;
  const fromX = Math.max(0, Math.min(level.w - visW, px - (visW >> 1)));
  const fromY = Math.max(0, Math.min(level.h - visH, py - (visH >> 1)));
  const x0 = Math.floor((layout.cols - visW * tw) / 2);
  const y0 = Math.floor((layout.viewRows - visH) / 2);
  const pens = pensOn(ctx.theme, ctx.theme.surface.base, ctx.mono);
  view.fill({ x: x0, y: y0, width: visW * tw, height: visH }, pens.base);
  for (let row = 0; row < visH; row++) {
    let text = '';
    for (let col = 0; col < visW; col++) text += mapGlyph(state, level, fromX + col, fromY + row).repeat(tw);
    view.text(x0, y0 + row, text, pens.muted);
  }
  const heading = HEADINGS[((state.player.angle + 512) >> 10) & 3]!;
  view.text(x0 + (px - fromX) * tw, y0 + (py - fromY), tw === 2 ? `@${heading}` : '@', pens.accent);
}
