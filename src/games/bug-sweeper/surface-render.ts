/**
 * Bug Sweeper's renderer: the menu, the board (five tile sizes, or a scrolling camera on big boards),
 * the small panel or the HUD row, the message row, the pause cover and the end of a board.
 *
 * The look: covered tiles are raised rose plates in a checker, opened tiles sink into the theme's
 * well colour, numbers wear their own hues (each run through `legibleOn`, so they read on every
 * theme), flags are amber pennants and bugs red asterisks. A reveal sends a pale wave out from where
 * it happened; a cleared board ripples in the seat colours; a lost one shows its bugs nearest first.
 * Without colour every state has its own glyph (░ covered, F flag, * bug, @ the hit, x a wrong flag)
 * and the cursor is reverse video.
 *
 * Tiles of three rows and up draw their numbers, flags and bugs in pixels (pictures.ts); smaller ones
 * use a character. The keys are on the host's bottom row, so the panel only counts: the bugs still
 * loose, the clock, and the score once a board is over.
 *
 * Rendering reads the state and never changes it; animation comes from the state's step counters.
 */

import type { Color, DrawCtx, Rect, RenderCtx, Style, Surface, TieredGlyph } from '../../engine/contracts/index.js';
import { Ansi, Attr, MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, ansi, hex, legibleOn, mix, pickGlyph, resolveRgb } from '../../engine/contracts/index.js';
import { DIFFICULTIES } from './difficulty.js';
import { FLAGGED, REVEALED, hasWrongFlag, neighbors } from './logic.js';
import { CASCADE_FRAMES, LOSS_ANIM, RETRY_DELAY, WIN_ANIM, bugsLeft, clearedOf, difficultyOf, initSweep, secondsOf, stepSweep, type SweepGame } from './module-state.js';
import { drawNumber, drawPicture, pictureOf } from './pictures.js';
import { clampCamera, menuLayout, sweepLayout, tileRect, type SweepLayout } from './surface-layout.js';
import { TITLE, drawTitle } from './title.js';

/** What the renderer reads from the context (`chrome: false` draws the board alone). */
export type SweepRenderCtx = DrawCtx & Pick<RenderCtx, 'mode'> & Partial<Pick<RenderCtx, 'quitKey' | 'menuOpen'>> & { readonly chrome?: boolean };

const WHITE = hex('#FFFFFF');
const BLACK = hex('#000000');
/** The game's own art colours (themes restyle the chrome, not the bugs). */
const ART = Object.freeze({
  plate: hex('#E5707A'),
  numbers: Object.freeze(['', '#6FB3FF', '#5FD97A', '#FF6B6B', '#C792EA', '#FF9F43', '#5EE0D6', '#FFE066', '#FF8FC8'].map((c) => (c === '' ? 0 : hex(c)))),
  flag: hex('#FFD34D'),
  bug: hex('#FF5C6A'),
  wave: hex('#9FD8FF'),
});

const G = Object.freeze({
  flag: Object.freeze({ g0: 'F', g1: '⚑' }) as TieredGlyph,
  bug: Object.freeze({ g0: '*', g1: '✱' }) as TieredGlyph,
  hit: Object.freeze({ g0: '@', g1: '✹' }) as TieredGlyph,
  wrong: Object.freeze({ g0: 'x', g1: '✗' }) as TieredGlyph,
  up: Object.freeze({ g0: '^', g1: '▲' }) as TieredGlyph,
  down: Object.freeze({ g0: 'v', g1: '▼' }) as TieredGlyph,
  left: Object.freeze({ g0: '<', g1: '◀' }) as TieredGlyph,
  right: Object.freeze({ g0: '>', g1: '▶' }) as TieredGlyph,
  pick: Object.freeze({ g0: '>', g1: '▶' }) as TieredGlyph,
  dot: Object.freeze({ g0: '-', g1: '·' }) as TieredGlyph,
});

/** Everything one frame draws with. */
interface Look {
  readonly mono: boolean;
  readonly tier: number;
  readonly base: Color;
  readonly text: Color;
  readonly muted: Color;
  readonly accent: Color;
  readonly good: Color;
  readonly bad: Color;
  readonly frame: Color;
  readonly cover: readonly [Color, Color];
  readonly open: readonly [Color, Color];
  readonly ring: Color;
  readonly selBg: Color;
  readonly selFg: Color;
  readonly players: readonly Color[];
  readonly danger: Color;
  readonly g: Readonly<Record<keyof typeof G, string>>;
}

function lookFor(view: Surface, ctx: DrawCtx): Look {
  const t = ctx.theme;
  const mono = view.caps.colorDepth === 'mono';
  const base = t.surface.base;
  const text = (c: Color): Color => legibleOn(c, base, MIN_TEXT_CONTRAST, [t.text.secondary, t.text.primary]);
  const raised = t.surface.raised;
  // In 16 colours the darker plate would come out black, like an open tile: there it is the plain red.
  const cover: [Color, Color] = [mix(raised, ART.plate, 0.58), view.caps.colorDepth === '16' ? ansi(Ansi.Red) : mix(raised, ART.plate, 0.46)];
  const tier = view.caps.glyphTier;
  const g = {} as Record<keyof typeof G, string>;
  for (const k of Object.keys(G) as (keyof typeof G)[]) g[k] = pickGlyph(G[k], tier);
  return {
    mono,
    tier,
    base,
    text: t.text.primary,
    muted: text(t.text.muted),
    accent: text(ART.plate),
    good: text(t.status.success),
    bad: text(t.status.danger),
    frame: legibleOn(mix(base, ART.plate, 0.55), base, MIN_GLYPH_CONTRAST, [t.border.strong, t.text.primary]),
    cover,
    open: [t.surface.sunken, mix(t.surface.sunken, base, 0.5)],
    ring: t.focus.ring,
    selBg: t.focus.selectionBg,
    selFg: legibleOn(t.focus.selectionFg, t.focus.selectionBg, MIN_TEXT_CONTRAST, [t.text.primary, WHITE, BLACK]),
    players: t.players,
    danger: t.status.danger,
    g,
  };
}

/** `c` for pixels. In 16 colours the text is the terminal's own colour, which pixels cannot be: the accent stands in. */
function pixelInk(look: Look, c: Color): Color {
  return resolveRgb(c) === undefined ? look.accent : c;
}

/** Columns the board is off its place in the steps after a bug hit. */
const JOLT: readonly number[] = Object.freeze([1, 1, -1, -1, 1, 1, -1, -1, 0]);

/** `GameModule.render`. */
export function renderSweep(state: SweepGame, view: Surface, ctx: SweepRenderCtx): void {
  if (view.width <= 0 || view.height <= 0) return;
  const look = lookFor(view, ctx);
  view.fill({ x: 0, y: 0, width: view.width, height: view.height }, look.mono ? {} : { bg: look.base, fg: look.text });
  if (state.phase === 'menu') {
    drawMenu(state, view, look, ctx);
    return;
  }
  const b = state.board;
  const still = sweepLayout(view.width, view.height, b.w, b.h);
  // A bug hit shakes the board for a moment.
  const jolt = state.phase === 'over' && b.status === 'lost' && !ctx.reducedMotion ? (JOLT[state.overFrames] ?? 0) : 0;
  const lay = jolt === 0 ? still : { ...still, frame: { ...still.frame, x: still.frame.x + jolt }, area: { ...still.area, x: still.area.x + jolt } };
  const cam = clampCamera(lay, b.w, b.h, state.camX, state.camY);
  const covered = state.paused && !ctx.menuOpen;
  drawFrame(state, view, lay, cam, look, ctx);
  if (covered) drawPauseCover(view, lay, look);
  else drawTiles(state, view, lay, cam, look, ctx);
  if (ctx.chrome === false) return;
  if (lay.panel !== undefined) drawPanel(state, view, lay, look, ctx);
  else if (lay.hud !== undefined) drawHud(state, view, lay, look, ctx);
  if (lay.status !== undefined && !ctx.menuOpen) {
    const s = statusLine(state, ctx.mode === 'attract');
    centreOn(view, still.frame.x + still.frame.width / 2, still.status!, s.text, styleOf(look, s.kind));
  }
}

// ─── Board ───────────────────────────────────────────────────────────────────────────────────────

function drawFrame(state: SweepGame, view: Surface, lay: SweepLayout, cam: { x: number; y: number }, look: Look, ctx: SweepRenderCtx): void {
  if (!lay.border) return;
  const b = state.board;
  const lost = state.phase === 'over' && b.status === 'lost';
  const won = state.phase === 'over' && b.status === 'won';
  const colour = lost ? legibleOn(look.danger, look.base, MIN_GLYPH_CONTRAST, [look.text]) : won ? legibleOn(look.players[0]!, look.base, MIN_GLYPH_CONTRAST, [look.text]) : look.frame;
  view.box(lay.frame, { border: 'rounded', style: look.mono ? {} : { fg: colour, bg: look.base } });
  const f = lay.frame;
  const arrow: Style = look.mono ? { attrs: Attr.Bold } : { fg: look.accent, bg: look.base, attrs: Attr.Bold };
  if (lay.scroll) {
    const mx = f.x + Math.floor(f.width / 2);
    const my = f.y + Math.floor(f.height / 2);
    if (cam.y > 0) view.set(mx, f.y, look.g.up, arrow);
    if (cam.y + lay.visRows < b.h) view.set(mx, f.y + f.height - 1, look.g.down, arrow);
    if (cam.x > 0) view.set(f.x, my, look.g.left, arrow);
    if (cam.x + lay.visCols < b.w) view.set(f.x + f.width - 1, my, look.g.right, arrow);
  }
  // The end of a board, on the top edge.
  if (state.phase === 'over' && !ctx.menuOpen) {
    const label = won ? ' ALL CLEAR ' : ' BUG HIT ';
    if (f.width >= label.length + 2) {
      const bg = won ? legibleOn(look.players[0]!, look.base, MIN_GLYPH_CONTRAST, [look.text]) : legibleOn(look.danger, look.base, MIN_GLYPH_CONTRAST, [look.text]);
      const fg = legibleOn(BLACK, bg, MIN_TEXT_CONTRAST, [WHITE]);
      view.text(f.x + Math.floor((f.width - label.length) / 2), f.y, label, look.mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg, bg, attrs: Attr.Bold });
    }
  }
}

function drawTiles(state: SweepGame, view: Surface, lay: SweepLayout, cam: { x: number; y: number }, look: Look, ctx: SweepRenderCtx): void {
  const b = state.board;
  const over = state.phase === 'over';
  const lost = over && b.status === 'lost';
  const won = over && b.status === 'won';
  const showCursor = state.phase === 'play' && !(ctx.mode === 'attract' && b.status === 'ready' && state.tick < 3);
  const reduced = ctx.reducedMotion;
  // Covered neighbours of a number under the cursor get a tint (what a chord would open).
  const hint = new Set<number>();
  if (showCursor && b.state[state.cursor] === REVEALED && b.adj[state.cursor]! > 0) for (const n of neighbors(b, state.cursor)) if (b.state[n] !== REVEALED) hint.add(n);
  // Bugs shown so far on a loss, nearest the hit first.
  let shown = 0;
  if (lost) {
    const per = Math.max(1, Math.ceil(state.lossOrder.length / (LOSS_ANIM - 8)));
    shown = reduced ? state.lossOrder.length : Math.max(0, state.overFrames - 4) * per;
  }
  const shownSet = lost ? new Set(state.lossOrder.slice(0, shown)) : undefined;
  const waveAge = state.tick - state.freshTick;
  const fresh = !reduced && waveAge <= CASCADE_FRAMES && state.fresh.length > 0 ? new Set(state.fresh) : undefined;
  const ox = state.freshOrigin % b.w;
  const oy = Math.floor(state.freshOrigin / b.w);
  const blink = reduced ? true : Math.floor(state.overFrames / 4) % 2 === 0;
  for (let vy = 0; vy < lay.visRows; vy++) {
    for (let vx = 0; vx < lay.visCols; vx++) {
      const tx = cam.x + vx;
      const ty = cam.y + vy;
      const i = ty * b.w + tx;
      const r = tileRect(lay, cam, tx, ty)!;
      const par = (tx + ty) & 1;
      const st = b.state[i]!;
      const isCursor = showCursor && i === state.cursor;
      let kind: TileKind;
      if (lost && i === b.hit) kind = 'hit';
      else if (lost && hasWrongFlag(b, i)) kind = 'wrong';
      else if (lost && b.bug[i] && st !== FLAGGED && shownSet!.has(i)) kind = 'bug';
      else if (st === REVEALED) kind = 'open';
      else if (st === FLAGGED) kind = 'flag';
      else kind = 'cover';
      let glow = 0;
      if (fresh !== undefined && kind === 'open' && fresh.has(i)) {
        const ring = Math.max(Math.abs(tx - ox), Math.abs(ty - oy));
        const age = waveAge - Math.min(12, ring);
        if (age >= 0 && age < 8) glow = 1 - age / 8;
      }
      if (won && !reduced && state.overFrames < WIN_ANIM * 3) {
        const d = Math.abs(((state.overFrames * 0.9) % (b.w + b.h + 8)) - (tx + ty));
        if (d < 3) glow = -(1 - d / 3);
      }
      drawTile(view, r, look, kind, par, b.adj[i]!, isCursor, hint.has(i), glow, (tx + ty) % look.players.length, blink, isCursor && !reduced ? Math.max(0, 3 - state.sinceAction) : 0);
    }
  }
}

type TileKind = 'cover' | 'flag' | 'open' | 'bug' | 'hit' | 'wrong';

function drawTile(view: Surface, r: Rect, look: Look, kind: TileKind, par: number, adj: number, cursor: boolean, hint: boolean, glow: number, hue: number, blink: boolean, lift: number): void {
  if (look.mono) {
    drawMonoTile(view, r, look, kind, adj, cursor);
    return;
  }
  let bg: Color;
  let glyph = '';
  let fg: Color = look.text;
  let raisedTile = false;
  switch (kind) {
    case 'cover':
    case 'flag':
      bg = look.cover[par]!;
      if (hint) bg = mix(bg, look.ring, 0.3);
      if (cursor) bg = mix(bg, look.ring, 0.7);
      raisedTile = true;
      if (kind === 'flag') {
        glyph = look.g.flag;
        fg = ART.flag;
      }
      break;
    case 'open':
      bg = look.open[par]!;
      if (glow > 0) bg = mix(bg, ART.wave, 0.5 * glow);
      if (cursor) bg = mix(bg, look.ring, 0.45);
      if (adj > 0) {
        glyph = String(adj);
        fg = ART.numbers[adj]!;
      }
      break;
    case 'bug':
      bg = mix(look.open[par]!, ART.bug, 0.18);
      glyph = look.g.bug;
      fg = ART.bug;
      break;
    case 'hit':
      bg = blink ? look.danger : mix(look.danger, BLACK, 0.45);
      glyph = look.g.hit;
      fg = WHITE;
      break;
    case 'wrong':
      bg = mix(look.open[par]!, ART.bug, 0.3);
      glyph = look.g.wrong;
      fg = ART.flag;
      break;
  }
  if (glow < 0) bg = mix(bg, look.players[hue]!, -0.6 * glow);
  // Letters and digits are text (4.5:1); pennants, asterisks and brackets are marks (3:1).
  const bold = glyph !== '' && /[A-Za-z0-9]/.test(glyph);
  const raised = raisedTile && r.height >= 2;
  const pixels = look.tier >= 1 && view.pixelMode !== 'cell';
  view.fill(r, { bg });
  // A raised plate: light along its top, dark along its foot (half a row each) and its right side.
  if (raised) {
    const top = mix(bg, WHITE, 0.2);
    const foot = mix(bg, BLACK, 0.3);
    if (pixels) {
      const x2 = r.x + r.width - 1;
      view.fillPixels({ x: r.x, y: r.y * 2, width: r.width, height: 1 }, top);
      view.fillPixels({ x: r.x, y: (r.y + r.height) * 2 - 1, width: r.width, height: 1 }, foot);
      view.fillPixels({ x: x2, y: r.y * 2 + 1, width: 1, height: r.height * 2 - 2 }, mix(bg, BLACK, 0.16));
    } else view.fill({ x: r.x, y: r.y, width: r.width, height: 1 }, { bg: mix(bg, WHITE, 0.16) });
  }
  if (cursor && r.width >= 4) {
    // Brackets on the cursor tile's edges (half blocks where the terminal has them).
    for (let y = r.y; y < r.y + r.height; y++) {
      const edge = legibleOn(look.ring, bg, MIN_GLYPH_CONTRAST, [WHITE, BLACK]);
      view.set(r.x, y, look.tier >= 1 ? '▌' : '[', { fg: edge, bg });
      view.set(r.x + r.width - 1, y, look.tier >= 1 ? '▐' : ']', { fg: edge, bg });
    }
  }
  if (glyph === '') return;
  const ink = legibleOn(fg, bg, bold ? MIN_TEXT_CONTRAST : MIN_GLYPH_CONTRAST, [look.text, WHITE, BLACK]);
  if (pixels && r.height >= 3) {
    // A flag just planted drops into its place.
    const dy = kind === 'flag' ? -Math.min(lift, Math.floor((r.height * 2 - 5) / 2)) : 0;
    drawPicture(view, r, pictureOf(kind === 'open' ? adj : kind === 'flag' ? 'flag' : kind === 'wrong' ? 'wrong' : 'bug', r.height), ink, legibleOn(WHITE, bg, MIN_GLYPH_CONTRAST, [BLACK]), dy);
    return;
  }
  const gy = r.y + Math.floor((r.height - 1) / 2);
  view.set(r.x + Math.floor(r.width / 2), gy, glyph, { fg: ink, bg, attrs: Attr.Bold });
}

function drawMonoTile(view: Surface, r: Rect, look: Look, kind: TileKind, adj: number, cursor: boolean): void {
  const attrs = cursor ? Attr.Inverse : 0;
  const fillGlyph = kind === 'cover' || kind === 'flag' ? (look.tier >= 1 ? '░' : ':') : ' ';
  view.fill(r, { attrs }, fillGlyph);
  let glyph = '';
  if (kind === 'flag') glyph = look.g.flag;
  else if (kind === 'open' && adj > 0) glyph = String(adj);
  else if (kind === 'bug') glyph = look.g.bug;
  else if (kind === 'hit') glyph = look.g.hit;
  else if (kind === 'wrong') glyph = look.g.wrong;
  if (glyph !== '') view.set(r.x + Math.floor(r.width / 2), r.y + Math.floor((r.height - 1) / 2), glyph, { attrs: attrs | Attr.Bold | (kind === 'hit' ? Attr.Inverse : 0) });
}

function drawPauseCover(view: Surface, lay: SweepLayout, look: Look): void {
  const a = lay.area;
  const bg = look.mono ? undefined : mix(look.cover[0], look.base, 0.75);
  if (look.mono) view.fill(a, {}, look.tier >= 1 ? '░' : ':');
  else {
    // The empty board, darker: nothing on it can be studied while the clock stands.
    for (let y = 0; y < lay.visRows; y++) for (let x = 0; x < lay.visCols; x++) view.fill({ x: a.x + x * lay.cw, y: a.y + y * lay.ch, width: lay.cw, height: lay.ch }, { bg: mix(look.cover[(x + y) & 1]!, look.base, 0.6) });
    const w = Math.min(a.width, 30);
    const h = Math.min(a.height, 5);
    view.fill({ x: a.x + Math.floor((a.width - w) / 2), y: a.y + Math.floor((a.height - h) / 2), width: w, height: h }, { bg: bg! });
  }
  const st = (c: Color, bold: boolean): Style => (look.mono ? { attrs: bold ? Attr.Bold | Attr.Inverse : Attr.Inverse } : { fg: legibleOn(c, bg!, MIN_TEXT_CONTRAST, [look.text, WHITE, BLACK]), bg: bg!, ...(bold ? { attrs: Attr.Bold } : {}) });
  const my = a.y + Math.floor((a.height - 1) / 2);
  centreIn(view, a, my - (a.height >= 3 ? 1 : 0), ' PAUSED ', st(look.text, true));
  if (a.height >= 3) centreIn(view, a, my + 1, a.width >= 23 ? ' P or click to resume ' : ' P: resume ', st(look.text, false));
}

// ─── Panel, HUD, status ──────────────────────────────────────────────────────────────────────────

type Kind = 'text' | 'muted' | 'accent' | 'good' | 'bad';

function styleOf(look: Look, kind: Kind): Style {
  if (look.mono) return kind === 'accent' || kind === 'good' || kind === 'bad' ? { attrs: Attr.Bold } : {};
  const fg = kind === 'muted' ? look.muted : kind === 'accent' ? look.accent : kind === 'good' ? look.good : kind === 'bad' ? look.bad : look.text;
  return { fg, bg: look.base, ...(kind !== 'muted' && kind !== 'text' ? { attrs: Attr.Bold } : {}) };
}

/** m:ss. */
export function fmtTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The panel: which board, the clock, how many bugs are loose, and the score once it is over. */
function drawPanel(state: SweepGame, view: Surface, lay: SweepLayout, look: Look, ctx: SweepRenderCtx): void {
  const p = lay.panel!;
  const over = state.phase === 'over';
  const left = bugsLeft(state);
  const put = (dy: number, x: number, text: string, kind: Kind): void => {
    if (dy < p.height) view.text(p.x + x, p.y + dy, text, styleOf(look, kind), p.width - x);
  };
  const time = fmtTime(secondsOf(state));
  put(0, 0, difficultyOf(state).label, 'accent');
  put(0, p.width - time.length, time, 'text');
  // A picture and a number: the bugs still loose, or what the board was worth.
  const won = state.board.status === 'won';
  const value = String(over ? Math.round(state.score * (ctx.reducedMotion ? 1 : Math.min(1, (state.overFrames + 1) / (WIN_ANIM * 0.6)))) : left);
  const kind: Kind = over ? (won ? 'good' : 'text') : left < 0 ? 'bad' : 'text';
  const best = over && state.newBest && state.best > 0;
  const word = over ? (best ? 'new best!' : 'points') : left === 1 ? 'bug left' : 'bugs left';
  if (p.height >= 6 && look.tier >= 1 && !look.mono && view.pixelMode !== 'cell') {
    const x = over ? 0 : 8;
    if (!over) drawPicture(view, { x: p.x, y: p.y + 2, width: 6, height: 3 }, pictureOf('bug', 4), legibleOn(ART.bug, look.base, MIN_GLYPH_CONTRAST, [look.text]), look.text);
    drawNumber(view, p.x + x, p.y + 2, value, pixelInk(look, styleOf(look, kind).fg!));
    put(5, 0, word, best ? 'accent' : 'muted');
  } else put(3, 0, `${over ? '' : `${look.g.bug} `}${value} ${word}`, kind);
  if (!over && ctx.mode !== 'attract') drawFlagKey(view, p.x + p.width - FLAG_KEY.length, p.y + (p.height >= 6 ? 5 : 3), look);
  if (over && !won) put(6, 0, `${Math.floor(clearedOf(state) * 100)}% cleared`, 'muted');
  if (ctx.mode !== 'attract') drawButtons(view, lay, look);
}

/** The one verb of this game that needs its key said: marking a tile. */
const FLAG_KEY = 'F flag';
function drawFlagKey(view: Surface, x: number, y: number, look: Look): void {
  view.text(x, y, FLAG_KEY, styleOf(look, 'muted'));
  view.text(x, y, 'F', styleOf(look, 'accent'));
}

/** The words a click works on. */
function drawButtons(view: Surface, lay: SweepLayout, look: Look): void {
  for (const btn of lay.buttons) {
    view.text(btn.rect.x, btn.rect.y, btn.label, styleOf(look, 'muted'), btn.rect.width);
  }
}

/** The row over the board on narrow views: bugs left, which board, the clock, as wide as the board. */
function drawHud(state: SweepGame, view: Surface, lay: SweepLayout, look: Look, ctx: SweepRenderCtx): void {
  const y = lay.hud!;
  const { x, width } = lay.hudSpan;
  const left = bugsLeft(state);
  const over = state.phase === 'over';
  const count = `${look.g.bug} ${left}`;
  const time = over ? `${state.score} pts` : fmtTime(secondsOf(state));
  const label = difficultyOf(state).label;
  view.text(x, y, count, styleOf(look, left < 0 ? 'bad' : 'accent'), width);
  view.text(x + width - time.length, y, time, styleOf(look, over && state.board.status === 'won' ? 'good' : 'text'), width);
  // The key to flag with stands by the count; the board's name gives way to it.
  let taken = view.measure.width(count);
  if (!over && ctx.mode !== 'attract' && taken + FLAG_KEY.length + 3 + time.length < width) {
    drawFlagKey(view, x + taken + 2, y, look);
    taken += FLAG_KEY.length + 2;
  }
  const lx = x + Math.floor((width - label.length) / 2);
  if (lx > x + taken + 1 && lx + label.length < x + width - time.length) view.text(lx, y, label, styleOf(look, 'muted'), width);
  if (ctx.mode !== 'attract') drawButtons(view, lay, look);
}

/** The message under the board: how to begin, or how to go on after the end. */
export function statusLine(state: SweepGame, attract: boolean): { text: string; kind: Kind } {
  if (attract || state.paused) return { text: '', kind: 'muted' };
  if (state.phase === 'over') return { text: state.overFrames >= RETRY_DELAY ? 'Enter or click: new board' : '', kind: state.board.status === 'won' ? 'good' : 'accent' };
  return { text: state.board.status === 'ready' ? 'The first tile is always safe' : '', kind: 'muted' };
}

/** Writes `text` with its middle at column `cx`, kept inside the view. */
function centreOn(view: Surface, cx: number, y: number, text: string, style: Style): void {
  const w = Math.min(view.measure.width(text), view.width);
  view.text(Math.max(0, Math.min(view.width - w, Math.floor(cx - w / 2))), y, text, style, view.width);
}

function centreIn(view: Surface, r: Rect, y: number, text: string, style: Style): void {
  const w = Math.min(view.measure.width(text), r.width);
  view.text(r.x + Math.max(0, Math.floor((r.width - w) / 2)), y, text, style, r.width);
}

// ─── Menu ────────────────────────────────────────────────────────────────────────────────────────

function drawMenu(state: SweepGame, view: Surface, look: Look, ctx: SweepRenderCtx): void {
  const m = menuLayout(view.width, view.height);
  if (m.title !== undefined) {
    // A sheen passes over the letters once as the menu opens.
    const sheen = pixelInk(look, look.text);
    const at = (px: number): Color => {
      const d = ctx.reducedMotion ? 9 : Math.abs(state.tick * 2 - 6 - px);
      return d < 6 ? mix(look.accent, sheen, 1 - d / 6) : look.accent;
    };
    drawTitle(view, Math.floor(view.width / 2), m.title, m.titleRows, at, styleOf(look, 'accent'), look.mono || look.tier === 0 ? '#' : ' ');
  }
  DIFFICULTIES.forEach((d, i) => {
    const e = m.entries[i]!;
    const sel = i === state.menuSel;
    const st: Style = look.mono ? (sel ? { attrs: Attr.Inverse | Attr.Bold } : {}) : sel ? { fg: look.selFg, bg: look.selBg, attrs: Attr.Bold } : styleOf(look, 'text');
    if (sel) view.fill(e, look.mono ? { attrs: Attr.Inverse } : { bg: look.selBg });
    const y = e.y + Math.floor((e.height - 1) / 2);
    const size = `${d.w}x${d.h}`;
    view.text(e.x + 1, y, `${sel ? look.g.pick : ' '} ${d.label}`, st, e.width - 1);
    view.text(e.x + e.width - size.length - 2, y, size, sel || look.mono ? st : styleOf(look, 'muted'));
  });
  const pick = DIFFICULTIES[state.menuSel];
  if (m.blurb !== undefined && pick !== undefined && !ctx.menuOpen) centreOn(view, view.width / 2, m.blurb, `${pick.blurb}, ${pick.bugs} bugs`, styleOf(look, 'muted'));
  if (m.keys !== undefined && !ctx.menuOpen && ctx.mode !== 'attract') drawKeyLine(view, m.keys, look, [['Enter', 'start'], [look.tier >= 1 ? '←↑↓→' : 'Arrows', 'move'], ['Space', 'open'], ['F', 'flag']]);
}

/** Keys and what they do, as one centred line: the keys bright, the words quiet. */
function drawKeyLine(view: Surface, y: number, look: Look, keys: readonly (readonly [string, string])[]): void {
  const width = keys.reduce((n, [k, w]) => n + view.measure.width(k) + w.length + 4, -3);
  let x = Math.max(0, Math.floor((view.width - width) / 2));
  for (const [k, w] of keys) {
    x += view.text(x, y, k, look.mono ? { attrs: Attr.Bold } : styleOf(look, 'text')) + 1;
    x += view.text(x, y, w, styleOf(look, 'muted')) + 3;
  }
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

/** `GameModule.titleCard`: a Beginner board mid-game (one reveal, one flag) under the game's name. */
export function drawSweepTitleCard(view: Surface, ctx: DrawCtx): void {
  const st = initSweep(0x5eed, { mode: 'attract', options: { difficulty: 'beginner' }, viewport: { width: view.width, height: view.height } });
  stepSweep(st, [{ player: 0, input: { kind: 'reveal' } }]);
  // Flag the first sure bug, so the card shows a pennant too.
  for (let i = 0; i < st.board.bug.length; i++) {
    if (st.board.bug[i] && neighbors(st.board, i).some((n) => st.board.state[n] === REVEALED)) {
      stepSweep(st, [{ player: 0, input: { kind: 'cell', op: 'flag', cell: i } }]);
      break;
    }
  }
  for (let i = 0; i < CASCADE_FRAMES + 2; i++) stepSweep(st, []);
  st.cursor = -1;
  renderSweep(st, view, { ...ctx, mode: 'attract', chrome: false });
  const title = ` ${TITLE} `;
  if (view.width >= title.length && view.height >= 3) {
    const look = lookFor(view, ctx);
    const lay = sweepLayout(view.width, view.height, st.board.w, st.board.h);
    const y = lay.border ? lay.frame.y : 0;
    const fg = legibleOn(BLACK, ART.plate, MIN_TEXT_CONTRAST, [ctx.theme.text.onAccent, WHITE]);
    view.text(Math.max(0, Math.floor((view.width - title.length) / 2)), y, title, look.mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg, bg: ART.plate, attrs: Attr.Bold });
  }
}
