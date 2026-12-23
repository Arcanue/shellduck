/**
 * Bread Lobbers' renderer: the pond as a picture (surface-render-world.ts), the signs in its sky and
 * the controls under it (surface-render-hud.ts), and the cards (surface-render-cards.ts).
 *
 * Three looks, chosen from what the terminal can draw: colour half-block pixels; coloured glyphs
 * (ASCII-only terminals); and plain glyphs with bold and inverse only (no colour at all). Views too
 * small for the controls (picker previews) show the picture alone and follow the action.
 *
 * One thing at a time: while a card is up the signs and the controls are silent.
 *
 * Pure: the state is never changed, and two renders of one state differ only through `ctx.timeMs`
 * (what stirs by itself, and motion the picture remembers between frames, see pixkit.ts `Motion`).
 */

import type { DrawCtx, Rect, RenderCtx, Style, Surface } from '../../engine/contracts/index.js';
import { Attr } from '../../engine/contracts/index.js';
import { initLob, setupOpen } from './module-state.js';
import { lobArt, lobPalette } from './palette.js';
import { FONT_5, FONT_7, easeOutBack, fitScale, motionOf, textWidth, type Pix } from '../../engine/util/pixkit.js';
import { OWN_WORDS, drawOwnTalkLabel, drawTalkLabel } from '../../engine/util/talk-bubble.js';
import { NEXT_DELAY } from './rules.js';
import { lobLayout } from './surface-layout.js';
import { TITLE, dim, overAt, paintBreads, paintOver, paintPause, paintReady, paintSetup, setupFor, writeBreads, writeOver, writePause, writeReady, writeSetup } from './surface-render-cards.js';
import { on, paintBar, paintMarker, paintSigns, writeBar, writeFlags, writeSigns, type Frame } from './surface-render-hud.js';
import { cameraFor, paintWorldGlyphs, paintWorldPixels } from './surface-render-world.js';
import {
  BANNER_DIRECT,
  BANNER_FIZZLE,
  BANNER_KO,
  BANNER_MISS,
  BANNER_SKIP,
  BANNER_SOAKED,
  BANNER_TIDE,
  BANNER_TIME_UP,
  BANNER_TURN,
  BANNER_WARP,
  CARD_HELP,
  CARD_NONE,
  CARD_PAUSED,
  CTRL_HOUSE,
  type LobGame,
} from './types.js';

export { HURRY_SECONDS } from './surface-render-hud.js';

/** What the renderer reads from the host's render context. */
export type LobRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'player'> & Partial<Pick<RenderCtx, 'seats' | 'quitKey' | 'menuOpen' | 'talk' | 'me'>>;

function seatNames(st: LobGame, ctx: LobRenderCtx): string[] {
  const raw: string[] = [];
  // House ducks (no seat of the host's) are bots like any other.
  for (let i = 0; i < st.seats; i++) raw.push(ctx.seats?.[i]?.name ?? (st.ctrl[i] === CTRL_HOUSE ? 'Bot' : 'Duck'));
  // Two seats with one name ("Bot", "Bot") are told apart by their number.
  return raw.map((n, i) => (raw.indexOf(n) !== raw.lastIndexOf(n) || ctx.seats?.[i] === undefined ? `${n} ${i + 1}` : n));
}

// ─── What just happened ──────────────────────────────────────────────────────────────────────────

/** What just happened, in a few words (empty: nothing to say). */
function bannerText(f: Frame): string {
  const { st, you, names } = f;
  const over = st.phase === 'over' && st.overFrames >= NEXT_DELAY;
  if (f.attract && over) return st.winner >= 0 ? `${names[st.winner]!} wins` : 'Nobody wins';
  const b = st.banner;
  if (b === null || (f.attract && b.kind === BANNER_TURN)) return '';
  const mine = b.seat === you;
  const name = b.seat >= 0 ? names[b.seat]! : '';
  switch (b.kind) {
    case BANNER_TURN:
      return mine ? 'Your turn' : `${name}'s turn`;
    case BANNER_TIME_UP:
      return "Time's up";
    case BANNER_SOAKED:
      return mine ? 'You are in the pond' : `${name} is in the pond`;
    case BANNER_KO:
      return mine ? 'You flap off for a rest' : `${name} flaps off for a rest`;
    case BANNER_TIDE:
      return 'The pond is rising';
    case BANNER_DIRECT:
      return 'Special delivery!';
    case BANNER_SKIP:
      return 'Skipped off the pond!';
    case BANNER_WARP:
      return 'Feather Warp!';
    case BANNER_FIZZLE:
      return 'The feather fizzles';
    case BANNER_MISS:
      return 'Nothing but crumbs';
    default:
      return '';
  }
}

/** The seat a banner is about, or whoever's turn it is: it wears that duck's colour. */
const bannerSeat = (st: LobGame): number => (st.phase === 'over' ? Math.max(0, st.winner) : st.banner !== null && st.banner.seat >= 0 ? st.banner.seat : st.turn);

/** Large views: letters on a plate in the duck's colour, dropping into the sky. */
function paintBanner(f: Frame, pix: Pix, text: string): void {
  const { st, pal } = f;
  const font = fitScale(text, pix.width - 16, 1, FONT_7) > 0 ? FONT_7 : FONT_5;
  const w = textWidth(text, font) + 9;
  const h = font.height + 4;
  const seat = bannerSeat(st);
  const age = st.banner === null ? 99 : BANNER_IN - Math.min(BANNER_IN, st.banner.frames - (BANNER_FULL - BANNER_IN));
  const y = 10 - (f.still ? 0 : (1 - easeOutBack(age / BANNER_IN)) * 7);
  const x = (pix.width - w) >> 1;
  pix.roundRect(x, Math.round(y), w, h, 2, pal.seat[seat]!);
  pix.letters(text, pix.width >> 1, Math.round(y) + 2, { font, color: pal.seatFg[seat]!, align: 'center' });
}

/** Steps a banner stays up in all, and those it takes to drop in. */
const BANNER_FULL = 45;
const BANNER_IN = 7;

function writeBanner(f: Frame, text: string): void {
  const { lay, st, pal, view } = f;
  if (lay.cols < text.length + 2) return;
  const seat = bannerSeat(st);
  const y = lay.hud ? Math.min(2, lay.world.height - 1) : 0;
  view.text((lay.cols - text.length - 2) >> 1, y, ` ${text} `, on(f, pal.seatFg[seat]!, pal.seat[seat]!, Attr.Bold, Attr.Bold | Attr.Inverse));
}

// ─── The frame ───────────────────────────────────────────────────────────────────────────────────

type Card = 'setup' | 'ready' | 'pause' | 'breads' | 'over';

/** The card that is up, if any. */
function cardOf(f: Frame, menuOpen: boolean): Card | undefined {
  const { st } = f;
  // The host's pause menu covers the middle: nothing of the game's own may peek out around it.
  if (f.attract || menuOpen) return undefined;
  if (st.card === CARD_PAUSED) return 'pause';
  if (st.card === CARD_HELP) return 'breads';
  if (st.phase === 'ready') return setupOpen(st) && setupFor(f) !== undefined ? 'setup' : 'ready';
  return st.phase === 'over' && st.overFrames >= NEXT_DELAY ? 'over' : undefined;
}

const PAINT: Readonly<Record<Card, (f: Frame, pix: Pix) => void>> = Object.freeze({
  setup: (f: Frame, pix: Pix) => paintSetup(f, pix, setupFor(f)!),
  ready: paintReady,
  pause: paintPause,
  breads: paintBreads,
  over: paintOver,
});
const WRITE: Readonly<Record<Card, (f: Frame) => void>> = Object.freeze({
  setup: (f: Frame) => writeSetup(f, setupFor(f)!),
  ready: writeReady,
  pause: writePause,
  breads: writeBreads,
  over: writeOver,
});

/** `GameModule.render`. */
export function renderLob(st: LobGame, view: Surface, ctx: LobRenderCtx): void {
  const cols = view.width;
  const rows = view.height;
  if (cols <= 0 || rows <= 0) return;
  const { colorDepth, glyphTier, pixelModes } = view.caps;
  const mono = colorDepth === 'mono';
  const uni = glyphTier >= 1;
  const attract = ctx.mode === 'attract';
  const pal = lobPalette(ctx.theme);
  const art = lobArt(colorDepth);
  const lay = lobLayout(cols, rows);
  const f: Frame = {
    view, lay, cam: cameraFor(st, lay), st, pal, art, mono, uni, pixels: !mono && uni && pixelModes.includes('half'), attract, you: attract ? -1 : ctx.player,
    names: seatNames(st, ctx), motion: motionOf(st, ctx.timeMs, ctx.reducedMotion), timeMs: ctx.timeMs, still: ctx.reducedMotion,
  };
  const card = cardOf(f, ctx.menuOpen === true);
  const play = lay.hud && card === undefined;
  // A round's first frame repaints the whole view already: the signs in the sky follow with the next.
  const signs = play && (ctx.reducedMotion || st.phase !== 'aim' || st.turnCount > 1 || st.turnFrames > 1);
  const banner = card === undefined && ctx.menuOpen !== true && (signs || !lay.hud) ? bannerText(f) : '';
  const letters = f.pixels && lay.big && banner !== '';
  const scene = { timeMs: ctx.timeMs, reducedMotion: ctx.reducedMotion, art, aim: st.card === CARD_NONE && st.phase === 'aim', plain: card !== undefined && card !== 'over' };
  if (f.pixels) {
    const pix = paintWorldPixels(view, f.cam, st, pal, scene);
    if (lay.hud) paintBar(f, pix, card !== undefined);
    if (signs) {
      paintSigns(f, pix);
      paintMarker(f, pix);
    }
    if (letters) paintBanner(f, pix, banner);
    if (card !== undefined) {
      if (card !== 'over') dim(f, pix);
      PAINT[card](f, pix);
    }
    pix.put(view);
  } else {
    const base: Style = mono ? {} : { bg: ctx.theme.surface.base };
    view.fill({ x: 0, y: 0, width: cols, height: rows }, base, ' ');
    paintWorldGlyphs(view, lay, f.cam, st, pal, scene, mono, ctx.theme.surface.base);
  }
  if (card === undefined || (card === 'over' && !f.pixels)) writeFlags(f);
  if (signs) {
    const { free, plates } = writeSigns(f);
    // The plate next to the free sky is the last seat's: anyone else's words begin with their name.
    drawTalkLabel(view, free, ctx, st.seats === 2 && (ctx.talk?.seat ?? 1) === 1 ? { toward: 'left' } : { centre: free.x });
    const plate = plates[ctx.me?.seat ?? -1];
    if (plate !== undefined) drawOwnTalkLabel(view, { x: plate.x, y: plate.y + plate.height, width: OWN_WORDS + 1, height: lay.big ? 2 : 1 }, ctx, { toward: 'up' });
  }
  if (play) writeBar(f);
  if (card !== undefined) WRITE[card](f);
  else if (banner !== '' && !letters) writeBanner(f, banner);
  if (card === 'over' && ctx.me !== undefined) {
    // The two have their last word over and under the result, where the card leaves a row.
    const { titleY, box } = overAt(f);
    const line = (y: number): Rect => ({ x: 0, y, width: cols, height: 1 });
    const last = lay.world.height - 1;
    if (titleY >= 2) drawTalkLabel(view, line(0), ctx, { centre: cols >> 1 });
    if (last >= box.y + box.height) drawOwnTalkLabel(view, line(last), ctx, { centre: cols >> 1 });
  }
}

let titleScene: LobGame | undefined;

/** `GameModule.titleCard`: a still of the pond with the title over it. */
export function drawLobTitleCard(view: Surface, ctx: DrawCtx): void {
  // One fixed scene, built once and never changed (it is a picture, not a match).
  titleScene ??= initLob(0x10af, { mode: 'attract', seats: [{ kind: 'bot', name: 'Duck' }, { kind: 'bot', name: 'Duck' }] });
  renderLob(titleScene, view, { ...ctx, mode: 'attract', player: 0, reducedMotion: true });
  if (view.width < TITLE.length + 2 || view.height < 3) return;
  const mono = view.caps.colorDepth === 'mono';
  const pal = lobPalette(ctx.theme);
  const x = Math.floor((view.width - TITLE.length - 2) / 2);
  const y = Math.max(0, Math.floor(view.height / 4) - 1);
  view.text(x, y, ` ${TITLE} `, mono ? { attrs: Attr.Inverse | Attr.Bold } : { fg: pal.pickFg, bg: pal.pickBg, attrs: Attr.Bold });
}
