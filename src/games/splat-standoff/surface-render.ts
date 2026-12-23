/**
 * Splat Standoff's renderer. It draws one seat's view of the match (view.ts), so what the rival
 * hides is not there to be drawn: its duck shows only where the rules made it known.
 *
 * The picture (surface-art.ts) is half-block pixels on terminals that have them, and it carries the
 * plan by itself: your duck stands where it would go, the way of the shot is dotted over the pond,
 * the target has a ring round it. Plain terminals and colourless ones get the same scene in ASCII
 * (`[##]` covers, `(o)` ducks, `o` pellets) with the plan in words. Around it: the rival, the round
 * and the timer on top; your feathers and pellets and the five things to press, each with its key,
 * at the foot. What has to be said stands over the pond, a line or two at a time.
 *
 * The reveal is a short play of the round's public record: ducks move and pop up, a pellet flies
 * straight and a lob in an arc, then it lands: a splat on a duck, a blot on a cover that blocked it,
 * or a burst where nobody was. Feathers and cover hit points change when the shot lands, not before.
 *
 * Rendering reads the state and never changes it.
 */

import type { Color, DrawCtx, Rect, RenderCtx, SeatInfo, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, hex, legibleOn } from '../../engine/contracts/index.js';
import { HOWTO_BRACE, HOWTO_LOB, HOWTO_OUTRO, HOWTO_PLACE, HOWTO_SHOOT, NEXT_DELAY, T_FIRE, T_LAND, initSplat, lessonAccepts, planOfDraft, revealLength, type SplatGame } from './module-state.js';
import { FONT_7, Pix, blend, c, easeOutBack, fitScale, motionOf, type Motion } from '../../engine/util/pixkit.js';
import { drawOwnTalkLabel, drawTalkLabel } from '../../engine/util/talk-bubble.js';
import { FEATHERS, PELLETS, ROUND_LIMIT, SETS_TO_WIN, SPOTS, spotsOf, type Plan, type RoundRecord, type ShotResult } from './rules.js';
import { PIGMENT, PIGMENT_LIGHT, bankOf, drawAim, drawBurst, drawCover, drawDuck, drawIcon, drawPath, drawPellet, muzzle, paintBackdrop, paintWater, spotCentre, toSixteen } from './surface-art.js';
import { BUTTON_KEYS, BUTTON_WORDS, CHIP_WORDS, ICONS_W, chipWidth, skipText, splatLayout, type SplatLayout } from './surface-layout.js';
import { RULES, RULES_SHORT, headline, tellNote, tellPlan, tellSide, wrap } from './text.js';
import { viewOf, type SeatView } from './view.js';

/** What the renderer reads from the context (`chrome: false` draws the picture alone, for the title card). */
export type SplatRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'player' | 'seats' | 'quitKey' | 'menuOpen' | 'talk' | 'me'> & { readonly alpha?: number; readonly chrome?: boolean };

const BLACK = hex('#000000');
const WHITE = hex('#FFFFFF');
/** The header, the panel and the words over the pond stand on this. */
const PANEL = c(0x141c27);
const PANEL_TEXT = c(0xa9b6c3);
const KEY = c(0x2b3a4b);
const OFF = c(0x1b2532);
const GOLD = c(0xffd15c);
const RED = c(0xff8f7f);
const INK = c(0x1a1712);

interface Look {
  readonly mono: boolean;
  /** Half-block pixels are available: the picture is drawn; otherwise the ASCII scene. */
  readonly pix: boolean;
  readonly tier: number;
  readonly base: Color;
  readonly raised: Color;
  readonly overlay: Color;
  readonly hover: Color;
  readonly accentBg: Color;
  /** Text colours, each 4.5:1 on `base`. */
  readonly text: Color;
  readonly muted: Color;
  readonly accent: Color;
  readonly danger: Color;
  readonly pig: readonly [Color, Color];
  /** Marks (pips, borders), 3:1 on `base`. */
  readonly mark: Color;
  readonly line: Color;
}

function lookFor(view: Surface, ctx: DrawCtx): Look {
  const t = ctx.theme;
  const mono = view.caps.colorDepth === 'mono';
  const base = t.surface.base;
  const text = (c: Color): Color => legibleOn(c, base, MIN_TEXT_CONTRAST, [t.text.secondary, t.text.primary]);
  return {
    mono,
    pix: !mono && view.caps.glyphTier >= 1 && view.caps.pixelModes.includes('half') && view.pixelMode !== 'cell',
    tier: view.caps.glyphTier,
    base,
    raised: t.surface.raised,
    overlay: t.surface.overlay,
    hover: t.focus.hoverBg,
    accentBg: t.accent.primary,
    text: text(t.text.primary),
    muted: text(t.text.muted),
    accent: text(t.accent.primary),
    danger: text(t.status.danger),
    pig: [legibleOn(PIGMENT[0]!, base, MIN_TEXT_CONTRAST, [PIGMENT_LIGHT[0]!, t.text.primary]), legibleOn(PIGMENT[1]!, base, MIN_TEXT_CONTRAST, [PIGMENT_LIGHT[1]!, t.text.primary])],
    mark: legibleOn(t.text.muted, base, MIN_GLYPH_CONTRAST, [t.text.secondary, t.text.primary]),
    line: legibleOn(t.border.strong, base, MIN_GLYPH_CONTRAST, [t.text.muted, t.text.secondary]),
  };
}

/** A style for words: `fg` on `bg` (the surface by default); attributes only without colour. */
function st(look: Look, fg: Color, attrs = 0, bg?: Color): Style {
  if (look.mono) return attrs === 0 ? {} : { attrs };
  const on = bg ?? look.base;
  const safe = bg === undefined ? fg : legibleOn(fg, on, MIN_TEXT_CONTRAST, [WHITE, BLACK]);
  return attrs === 0 ? { fg: safe, bg: on } : { fg: safe, bg: on, attrs };
}

function clip(text: string, width: number): string {
  if (width <= 0) return '';
  return text.length <= width ? text : width <= 2 ? text.slice(0, width) : `${text.slice(0, width - 2)}..`;
}

function centre(view: Surface, y: number, text: string, style: Style, x0 = 0, width = view.width): void {
  const shown = clip(text, width);
  view.text(x0 + Math.max(0, Math.floor((width - shown.length) / 2)), y, shown, style);
}

/** The first of `variants` that fits `width`, else the last one. */
function pick(variants: readonly string[], width: number): string {
  for (const v of variants) if (v.length <= width) return v;
  return variants[variants.length - 1] ?? '';
}

/**
 * Names for the two ducks, [mine, the rival's]: "You" and the other seat's own name ("Bot", or
 * "Rival" over LAN, when the host gives none); the crews' colours in attract previews.
 */
export function seatNames(mode: RenderCtx['mode'], local: number, seats?: readonly SeatInfo[]): readonly [string, string] {
  if (mode === 'attract') return ['Pink', 'Blue'];
  const given = seats?.[local === 1 ? 0 : 1]?.name.trim();
  return ['You', given !== undefined && given !== '' ? given : mode === 'lan' ? 'Rival' : 'Bot'];
}

// ─── What to draw ────────────────────────────────────────────────────────────────────────────────

interface Shot {
  /** The rival's shot (far bank to near bank). */
  readonly fromFar: boolean;
  readonly from: number;
  readonly target: number;
  readonly lob: boolean;
  readonly result: ShotResult;
}

/** The picture's content at this instant, the same for the pixel and the ASCII scene. */
interface Scene {
  /** The round on show (the reveal, and the cards after it), and how far its play has run. */
  readonly rec: RoundRecord | null;
  readonly t: number;
  readonly landAt: number;
  readonly landed: boolean;
  readonly done: boolean;
  /** My duck: its spot (-1 none), how far it still is from it (in spots, signed), popped up, splat growth (-1 none). */
  readonly me: { readonly spot: number; readonly off: number; readonly up: boolean; readonly splat: number };
  readonly rival: { readonly spot: number; readonly off: number; readonly up: boolean; readonly splat: number };
  /** Where my draft would put me (-1: nowhere new) and what it aims at (-1: nothing). */
  readonly ghost: number;
  readonly reticle: number;
  /** Cover hit points and feathers as they stand at this instant: [mine, the rival's]. */
  readonly cover: readonly [readonly number[], readonly number[]];
  readonly feathers: readonly [number, number];
  readonly shots: readonly Shot[];
  /** The plan in the making, or the locked one. */
  readonly plan: Plan | null;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

function sceneOf(sv: SeatView, alpha: number): Scene {
  const after = sv.phase === 'set-over' || sv.phase === 'match-over';
  const rec = sv.phase === 'reveal' || after ? sv.last : null;
  const planning = sv.phase === 'place' || sv.phase === 'plan';
  const plan = planning && !sv.spectator ? (sv.myPlan ?? planOfDraft(sv.draft, sv.me)) : null;
  if (rec === null) {
    return {
      rec,
      t: -1,
      landAt: 0,
      landed: false,
      done: false,
      me: { spot: sv.me.pos, off: 0, up: false, splat: -1 },
      rival: { spot: sv.rival.pos, off: 0, up: false, splat: -1 },
      ghost: plan !== null && plan.spot !== sv.me.pos ? plan.spot : -1,
      reticle: plan !== null && plan.target >= 0 ? plan.target : -1,
      cover: [sv.me.cover, sv.rival.cover],
      feathers: [sv.me.feathers, sv.rival.feathers],
      shots: [],
      plan,
    };
  }
  const len = revealLength(rec);
  const t = after ? len : Math.min(len, sv.phaseFrames + (sv.phaseFrames < len ? alpha : 0));
  const mine = rec.sides[sv.seat]!;
  const theirs = rec.sides[1 - sv.seat]!;
  const fires = (a: string): boolean => a === 'shoot' || a === 'lob';
  const landAt = fires(mine.action) || fires(theirs.action) ? T_LAND : 8;
  const landed = t >= landAt;
  const upAt = (a: string): boolean => fires(a) && t >= T_FIRE - 5 && t < T_LAND + 4;
  // A step slides over the first third of a second; a Dive goes under and comes up at its new spot.
  const slide = (from: number, to: number, dove: boolean): number => {
    if (from < 0 || from === to) return 0;
    if (dove) return t < 6 ? from - to : 0;
    return (from - to) * (1 - clamp01(t / 10));
  };
  // The rival shows when it fires, when a shot finds it, or when the round left it one spot to be on.
  const seenAt = theirs.at >= 0 ? theirs.at : sv.rival.pos;
  const rivalSpot = sv.spectator ? sv.rival.pos : seenAt >= 0 && t >= (fires(theirs.action) ? 4 : landAt) ? seenAt : -1;
  const cover = (own: readonly number[], spot: number, chipped: boolean): readonly number[] => (chipped && !landed && spot >= 0 ? own.map((hp, i) => (i === spot ? hp + 1 : hp)) : own);
  const shots: Shot[] = [];
  if (fires(mine.action)) shots.push({ fromFar: false, from: sv.me.pos, target: mine.target, lob: mine.action === 'lob', result: mine.result });
  if (fires(theirs.action) && theirs.at >= 0) shots.push({ fromFar: true, from: theirs.at, target: theirs.target, lob: theirs.action === 'lob', result: theirs.result });
  return {
    rec,
    t,
    landAt,
    landed,
    done: t >= len,
    me: { spot: sv.me.pos, off: slide(sv.myFrom, sv.me.pos, mine.action === 'dive'), up: upAt(mine.action), splat: mine.hurt && landed ? clamp01((t - landAt + 1) / 5) : -1 },
    rival: { spot: rivalSpot, off: sv.spectator ? slide(sv.rival.from, sv.rival.pos, theirs.action === 'dive') : 0, up: upAt(theirs.action), splat: theirs.hurt && landed ? clamp01((t - landAt + 1) / 5) : -1 },
    ghost: -1,
    reticle: -1,
    cover: [cover(sv.me.cover, sv.me.pos, mine.chipped), cover(sv.rival.cover, theirs.at, theirs.chipped)],
    feathers: [sv.me.feathers + (mine.hurt && !landed ? 1 : 0), sv.rival.feathers + (theirs.hurt && !landed ? 1 : 0)],
    shots,
    plan: null,
  };
}

const flooded = (sv: SeatView, spot: number): boolean => spot < sv.arena.lo || spot > sv.arena.hi;

// ─── The render ──────────────────────────────────────────────────────────────────────────────────

/** `GameModule.render`. */
export function renderSplat(state: SplatGame, view: Surface, ctx: SplatRenderCtx): void {
  if (view.width <= 0 || view.height <= 0) return;
  const attract = ctx.mode === 'attract';
  const seat = attract ? 0 : ctx.player === 1 ? 1 : 0;
  const sv = viewOf(state, seat, attract);
  const look = lookFor(view, ctx);
  const lay = splatLayout(view.width, view.height, attract);
  const names = seatNames(ctx.mode, seat, ctx.seats);
  const sc = sceneOf(sv, ctx.reducedMotion ? 0 : (ctx.alpha ?? 0));
  const m = motionOf(state, ctx.timeMs, ctx.reducedMotion);
  view.fill({ x: 0, y: 0, width: view.width, height: view.height }, look.mono ? {} : { bg: look.base, fg: look.text });
  const chrome = ctx.chrome !== false;
  const quiet = ctx.menuOpen === true || sv.help || !chrome;
  const said = quiet ? undefined : placeWords(lay, look, wordsFor(sv, sc, names, look));
  if (look.pix) {
    const few = view.caps.colorDepth === '16';
    const art = drawPicture(lay, sv, sc, ctx, m, few);
    if (few) toSixteen(art);
    if (said !== undefined) drawLetters(art, lay, said, m);
    art.put(view, lay.scene.x, lay.scene.y);
  } else drawTextScene(view, lay, look, sv, sc);
  if (!chrome) return;
  if (lay.mini) drawMiniLines(view, lay, look, sv, sc, names);
  else {
    drawSpots(view, lay, look, sv, sc);
    const free = drawHeader(view, lay, look, sv, sc, names, m);
    // In the tall header the words begin at one place; in the sky they stand in the middle.
    if (free === undefined && ctx.me !== undefined && sv.howto < 0 && !lay.big) drawTalkLabel(view, lowSky(lay, sc), ctx, { centre: sc.rival.spot < 0 ? view.width >> 1 : sc.rival.spot > 2 ? 0 : view.width });
    else drawTalkLabel(view, free, ctx, { centre: lay.big ? 0 : view.width >> 1 });
    drawOwnTalkLabel(view, drawPanel(view, lay, look, sv, sc, names, m), ctx, { toward: 'left' });
  }
  if (said !== undefined) drawWords(view, lay, look, said);
  if (sv.help && ctx.menuOpen !== true) {
    const w = Math.min(view.width - 4, 72);
    const rows = view.height - 4;
    const fit = (texts: readonly string[]): string[] | undefined => {
      const out = texts.flatMap((t) => wrap(t, w));
      return out.length <= rows ? out : undefined;
    };
    drawCard(view, look, 'HOW IT WORKS', fit(RULES) ?? fit(RULES_SHORT) ?? RULES_SHORT.slice(0, Math.max(1, rows)), 'Enter or H: back');
  }
}

// ─── The picture ─────────────────────────────────────────────────────────────────────────────────

let canvas: Pix | undefined;
/** The painted background, and the one before it while the new one is wiped in. */
let scenery: { readonly of: Motion; readonly size: string; readonly key: string; readonly now: Pix; readonly old: Pix | undefined; readonly at: number } | undefined;
const WIPE_MS = 500;
let faded: Pix | undefined;

const planningNow = (sv: SeatView): boolean => (sv.phase === 'place' || sv.phase === 'plan') && !sv.spectator;
const open = (sv: SeatView): boolean => planningNow(sv) && sv.myPlan === null;

/** The scene's pixels, not yet on the view. */
function drawPicture(lay: SplatLayout, sv: SeatView, sc: Scene, ctx: SplatRenderCtx, m: Motion, few: boolean): Pix {
  const { width, height } = lay.scene;
  const art = (canvas ??= new Pix(1, 1)).resize(width, height * 2);
  // The set wears on towards dusk: eight steps, so the backdrop is painted once a round.
  const late = sv.lastFeather ? 1 : sv.howto >= 0 ? 0.2 : Math.max(0, Math.min(1, (sv.round - 1) / (ROUND_LIMIT - 1)));
  const size = `${width}x${height}:${few}:${lay.mini}`;
  const key = `${late}:${sv.arena.lo}:${sv.arena.hi}`;
  if (scenery === undefined || scenery.size !== size || scenery.key !== key || scenery.of !== m) {
    const now = new Pix(width, height * 2);
    paintBackdrop(now, lay, late, sv.arena.lo, sv.arena.hi, few);
    scenery = { of: m, size, key, now, old: scenery?.of === m && scenery.size === size && !m.still ? scenery.now : undefined, at: ctx.timeMs };
  }
  art.data.set(scenery.now.data);
  // The next hour comes in from the left, a strip a frame: the whole sky at once is a heavy frame.
  const edge = Math.round((width * Math.max(0, ctx.timeMs - scenery.at + 30)) / WIPE_MS);
  if (scenery.old !== undefined && edge < width) for (let y = 0; y < height * 2; y++) art.data.set(scenery.old.data.subarray(y * width + edge, (y + 1) * width), y * width + edge);
  paintWater(art, lay, m.still ? 0 : Math.floor(ctx.timeMs / (sv.spectator ? 400 : 900)), few);

  const far = bankOf(lay, true);
  const near = bankOf(lay, false);
  const mine = sv.seat;
  const theirs = 1 - sv.seat;
  const at = (spot: number): number => spotCentre(lay, spot);
  const age = sc.t - sc.landAt;
  const aimed = (shot: Shot | undefined): number => (shot === undefined ? 0 : Math.sign(at(shot.target) - at(shot.from)));
  const myShot = sc.shots.find((s) => !s.fromFar);
  const theirShot = sc.shots.find((s) => s.fromFar);
  const recoil = (hurt: number): number => (hurt < 0 || m.still || age >= 6 ? 0 : [2, -2, 1, -1, 1, 0][Math.max(0, Math.floor(age))]!);
  const flash = (hurt: number): boolean => hurt >= 0 && !m.still && age >= 0 && age < 2;
  const breath = m.still ? 0 : Math.sin(ctx.timeMs / 600) > 0.4 ? 1 : 0;
  const blink = !m.still && ctx.timeMs % 3900 < 140;

  // Far side: the duck stands behind its cover, peeping over it, or up to fire.
  const fx = sc.rival.spot >= 0 ? at(sc.rival.spot) + sc.rival.off * lay.spotW + recoil(sc.rival.splat) : 0;
  const lift = m.glide('rival', sc.rival.spot < 0 ? 0 : sc.rival.up || sc.rival.splat >= 0 ? 4.6 : 2.6, 110) * far.u;
  const farBase = far.coverBase - lift;
  const farFace = aimed(theirShot) || (sc.me.spot >= 0 && sc.rival.spot >= 0 && sc.me.spot > sc.rival.spot ? 1 : -1);
  if (sc.rival.spot >= 0) drawDuck(art, fx, farBase, far.u, farFace, theirs, { aim: sc.rival.up, splat: sc.rival.splat, by: mine, flash: flash(sc.rival.splat), shut: sc.rival.splat >= 0 });
  for (let i = 0; i < SPOTS; i++) if (!flooded(sv, i)) drawCover(art, far, at(i) + (sc.landed && age < 5 && !m.still && myShot?.target === i && myShot.result === 'blocked' ? recoil(0) : 0), i, sc.cover[1][i] ?? 0, mine);

  // Near side: covers, then my duck in front of its own.
  for (let i = 0; i < SPOTS; i++) if (!flooded(sv, i)) drawCover(art, near, at(i) + (sc.landed && age < 5 && !m.still && theirShot?.target === i && theirShot.result === 'blocked' ? recoil(0) : 0), i, sc.cover[0][i] ?? 0, theirs);
  const plan = sc.plan;
  const aims = plan !== null && (plan.action === 'shoot' || plan.action === 'lob') && plan.target >= 0;
  const stand = plan?.spot ?? sc.me.spot;
  const face = aims ? Math.sign(at(plan.target) - at(stand)) || 1 : aimed(myShot) || (stand <= 2 ? 1 : -1);
  if (sc.me.spot >= 0) {
    const hop = Math.abs(Math.sin(sc.me.off * Math.PI * 3)) * 2 * near.u;
    drawDuck(art, at(sc.me.spot) + sc.me.off * lay.spotW + recoil(sc.me.splat), near.duckBase - hop - (sc.me.up ? near.u : 0) + (sc.me.splat < 0 ? breath : 0), near.u, face, mine, {
      aim: sc.me.up || (aims && plan.spot === sc.me.spot),
      low: plan !== null && plan.action === 'brace' && sc.ghost < 0,
      splat: sc.me.splat,
      by: theirs,
      flash: flash(sc.me.splat),
      shut: blink || sc.me.splat >= 0,
    });
  }
  if (sc.ghost >= 0) {
    // Where I would go: on a start spot it is the duck itself; from another spot, its faint double.
    const gx = m.glide('ghost', at(sc.ghost), 130);
    if (sc.me.spot < 0) drawDuck(art, gx, near.duckBase + breath, near.u, face, mine, { shut: blink });
    else {
      const w = Math.ceil(18 * near.u);
      const h = Math.ceil(13 * near.u);
      const double = (faded ??= new Pix(1, 1)).resize(w, h);
      double.fill(0xfe000000);
      drawDuck(double, w / 2, h - 1, near.u, face, mine, { aim: aims, low: plan?.action === 'dive' });
      art.stamp(double, gx - w / 2, near.duckBase - h + 1, { alpha: 0.6 });
      if (plan?.action === 'dive') art.ring(gx, near.duckBase - near.u, 7 * near.u, 1.6 * near.u, WHITE, 0.8);
      const from = at(sc.me.spot);
      const high = near.duckBase - 10.5 * near.u;
      const size = near.u >= 1.5 ? 2 : 1;
      for (let i = 1; i < 6; i++) art.rect(from + ((gx - from) * i) / 6, high - Math.sin((Math.PI * i) / 6) * 1.5 * near.u, size, size, WHITE, 0.8);
    }
  }
  if (aims) {
    const beat = m.still ? 0 : Math.floor(ctx.timeMs / 300) % 2;
    const lob = plan.action === 'lob';
    const tx = m.glide('target', at(plan.target), 130);
    const ty = far.coverBase - 4 * far.u;
    drawPath(art, muzzle(at(stand), near.duckBase, near.u, face), [tx, ty + 5.6 * far.u], lob ? 9 * near.u : 0, m.still ? 0 : (Math.floor(ctx.timeMs / 300) % 4) / 4, mine, near.u >= 1.5 ? 2 : 1);
    drawAim(art, tx, ty, far.u, beat, mine);
  }

  for (const shot of sc.shots) {
    const from = shot.fromFar ? far : near;
    const to = shot.fromFar ? near : far;
    const f = (shot.fromFar ? farFace : face) || 1;
    const [sx, sy] = muzzle(at(shot.from), shot.fromFar ? farBase : near.duckBase - near.u, from.u, f);
    const ex = at(shot.target);
    const ey = shot.result === 'blocked' ? to.coverBase - 4.2 * to.u : shot.fromFar ? near.duckBase - 4.5 * near.u : shot.result === 'hit' ? farBase - 5 * far.u : far.coverBase - 5 * far.u;
    const fly = (sc.t - T_FIRE) / (T_LAND - T_FIRE);
    const by = shot.fromFar ? theirs : mine;
    if (fly < 0) continue;
    if (fly >= 1) {
      // What stays of it is on the cover or the duck.
      if (sc.done) continue;
      drawBurst(art, ex, ey, to.u, by, shot.result === 'hit' ? Math.max(9, age) : age, shot.result === 'near' ? 1.8 : 1);
      continue;
    }
    const high = shot.lob ? Math.min(13 * near.u, height * 0.7) : 0;
    const where = (v: number): readonly [number, number] => [sx + (ex - sx) * v, sy + (ey - sy) * v - Math.sin(Math.PI * v) * high];
    const [x, y] = where(fly);
    const [bx, by0] = where(fly - 0.06);
    const size = (from.u + (to.u - from.u) * fly) * (shot.lob ? 1.1 + Math.sin(Math.PI * fly) * 0.9 : 1);
    if (shot.lob) art.ellipse(x, sy + (ey - sy) * fly + 3 * to.u, size * 1.2, size * 0.5, BLACK, 0.25);
    if (fly < 0.16) art.ellipse(sx, sy, 1.8 * from.u, 1.5 * from.u, PIGMENT_LIGHT[by]!);
    drawPellet(art, x, y, x - bx, y - by0, Math.max(0.6, size), by);
  }
  return art;
}

function drawTextScene(view: Surface, lay: SplatLayout, look: Look, sv: SeatView, sc: Scene): void {
  const g1 = look.tier >= 1 && !look.mono;
  const far = lay.farBank;
  const near = lay.nearBank;
  // The last row of a bank holds the numbers; the cover stands on it, the duck next to that.
  const farCover = far.y + far.height - (far.height >= 3 && !lay.mini ? 2 : 1);
  const farDuck = farCover > far.y ? farCover - 1 : -1;
  const nearCover = near.y;
  const nearDuck = near.height >= 2 ? nearCover + 1 : -1;
  const cx = (i: number): number => lay.spotX[i]! + Math.floor(lay.spotW / 2);
  const dim: Style = look.mono ? { attrs: Attr.Dim } : { fg: look.mark, bg: look.base };
  // Water.
  for (let y = lay.pond.y; y < lay.pond.y + lay.pond.height; y++) for (let x = (y * 5) % 7; x < view.width; x += 7) view.set(x, y, '~', dim);
  const coverText = (hp: number): string => (hp >= 2 ? '[##]' : hp === 1 ? '[#.]' : '[..]');
  for (let i = 0; i < SPOTS; i++) {
    const wet = flooded(sv, i);
    const aimed = sc.reticle === i;
    view.text(cx(i) - 2, farCover, wet ? '~~~~' : coverText(sc.cover[1][i] ?? 0), wet ? dim : st(look, look.text, aimed ? Attr.Bold : 0));
    if (aimed) {
      view.set(cx(i) - 3, farCover, '>', st(look, look.accent, Attr.Bold));
      view.set(cx(i) + 2, farCover, '<', st(look, look.accent, Attr.Bold));
    }
    view.text(cx(i) - 2, nearCover, wet ? '~~~~' : coverText(sc.cover[0][i] ?? 0), wet ? dim : st(look, look.text));
  }
  const duck = (row: number, fallback: number, d: Scene['me'], seat: number, bold: boolean): void => {
    if (d.spot < 0) return;
    const x = cx(d.spot) + Math.round(d.off * lay.spotW) - 1;
    const glyphs = d.splat >= 0 ? '(*)' : d.up ? '\\o/' : '(o)';
    view.text(x, row >= 0 ? row : fallback, glyphs, st(look, look.pig[seat]!, bold ? Attr.Bold : 0));
  };
  duck(farDuck, farCover, sc.rival, 1 - sv.seat, false);
  if (sc.ghost >= 0) view.text(cx(sc.ghost) - 1, nearDuck >= 0 ? nearDuck : nearCover, '(.)', dim);
  duck(nearDuck, nearCover, sc.me, sv.seat, true);
  // Shots: `o` for a pellet, `O` for a lob, then `*` where it burst or `.` where it plopped.
  for (const shot of sc.shots) {
    const u = (sc.t - T_FIRE) / (T_LAND - T_FIRE);
    if (u < 0) continue;
    const seat = shot.fromFar ? 1 - sv.seat : sv.seat;
    const y0 = shot.fromFar ? farCover + 1 : nearCover - 1;
    const hitRow = shot.fromFar ? (nearDuck >= 0 ? nearDuck : nearCover) : farDuck >= 0 ? farDuck : farCover;
    const y1 = shot.result === 'blocked' ? (shot.fromFar ? nearCover : farCover) : hitRow;
    const x0 = cx(shot.from);
    const x1 = cx(shot.target);
    if (u < 1) {
      const bow = shot.lob ? Math.round(Math.sin(Math.PI * u) * 2) * (x0 + x1 < view.width ? 1 : -1) : 0;
      view.set(Math.round(x0 + (x1 - x0) * u) + bow, Math.round(y0 + (y1 - y0) * u), shot.lob ? 'O' : g1 ? '•' : 'o', st(look, look.pig[seat]!, Attr.Bold));
    } else if (shot.result === 'blocked') view.text(x1 - 1, y1, '**', st(look, look.pig[seat]!, Attr.Bold));
    else if (shot.result !== 'hit') view.set(x1, y1, '.', st(look, look.pig[seat]!, Attr.Bold));
  }
}

// ─── Around the picture ──────────────────────────────────────────────────────────────────────────

/** A style on the dark panel (or attributes alone without colour). */
function on(look: Look, fg: Color, attrs = 0, bg: Color = PANEL): Style {
  if (look.mono) return attrs === 0 ? {} : { attrs };
  return { fg: legibleOn(fg, bg, MIN_TEXT_CONTRAST, [WHITE, BLACK]), bg, ...(attrs === 0 ? {} : { attrs }) };
}

function pips(have: number, of: number, full: string, empty: string): string {
  const n = Math.max(0, Math.min(of, have));
  return full.repeat(n) + empty.repeat(of - n);
}

/** A duck's feathers, pellets and Charge. */
function resources(look: Look, feathers: number, pellets: number, charge: number, lastFeather: boolean): string {
  if (look.tier < 1) return `F${feathers} P${pellets} C${charge}`;
  return `${pips(feathers, lastFeather ? 1 : FEATHERS, '◆', '◇')} ${pips(pellets, PELLETS, '●', '○')} ${charge > 0 ? '▲' : '△'}`;
}

function roundText(sv: SeatView, short: boolean): string {
  const set = short ? `S${sv.set + 1}` : `Set ${sv.set + 1}`;
  if (sv.howto >= 0) return sv.howto >= HOWTO_PLACE && sv.howto <= HOWTO_LOB ? `Drill ${sv.howto}/4` : 'Drill';
  if (sv.lastFeather) return short ? `${set} Last` : `${set}: Last Feather`;
  if (sv.round <= 0) return set;
  return short ? `${set} R${sv.round}/${ROUND_LIMIT}` : `${set}, round ${sv.round} of ${ROUND_LIMIT}`;
}

let strip: Pix | undefined;

/** Cells `drawIcons` takes with all three feathers. */
const ICONS_CELLS = FEATHERS * 6 + 2 + PELLETS * 5 + 2 + 4;

/** Feathers, pellets and Charge as icons from (`x`, `y`); returns the width. A lost feather drops out of its place. */
function drawIcons(art: Pix, x: number, y: number, sv: SeatView, sc: Scene, far: boolean, m: Motion): number {
  const seat = far ? 1 - sv.seat : sv.seat;
  const d = far ? sv.rival : sv.me;
  const have = sc.feathers[far ? 1 : 0];
  const lost = m.since(`feathers${far}`, have);
  let at = x;
  for (let i = 0; i < (sv.lastFeather ? 1 : FEATHERS); i++) {
    const on1 = i < have;
    drawIcon(art, 'feather', at, y, on1 ? c(0xf4f1e6) : OFF, on1 ? c(0xc9c2ae) : OFF);
    if (i === have && lost < 450 && have < m.before(`feathers${far}`)) drawIcon(art, 'feather', at, y + Math.round(lost / 90), blend(RED, PANEL, lost / 450), blend(RED, PANEL, lost / 450));
    at += 6;
  }
  at += 2;
  for (let i = 0; i < PELLETS; i++, at += 5) drawIcon(art, 'pellet', at, y + 1, i < d.pellets ? PIGMENT[seat]! : OFF, i < d.pellets ? PIGMENT_LIGHT[seat]! : OFF);
  at += 2;
  drawIcon(art, 'charge', at, y, d.charge > 0 ? GOLD : OFF, GOLD);
  return at + 4 - x;
}

/**
 * The rival, the round and the timer. Returns where the rival can talk without covering anything: in a
 * tall header between the round and the timer, else the first row of the sky, over every head.
 */
function drawHeader(view: Surface, lay: SplatLayout, look: Look, sv: SeatView, sc: Scene, names: readonly [string, string], m: Motion): Rect | undefined {
  const w = view.width;
  const y = lay.header + (lay.headerRows >> 1);
  const wide = w >= 64;
  const pictured = look.pix && lay.big;
  const skippable = sv.howto >= HOWTO_PLACE && sv.howto < HOWTO_OUTRO;
  // The rival's name gets what the rest of the row can spare: the round, and at the right the timer or the way out of the drill.
  const cells = lay.big ? 20 : wide ? 10 : 5;
  const atRight = Math.max(cells + 4, skippable ? skipText(w).length : 0) + (pictured ? 2 : 1);
  const signs = pictured ? ICONS_CELLS + 2 + 3 + SETS_TO_WIN * 4 : 1 + resources(look, 0, 0, 0, sv.lastFeather).length + 1;
  const name = clip(names[1], Math.max(6, Math.min(24, w - atRight - (pictured ? 2 : 1) - signs - (wide ? 6 : 0) - roundText(sv, true).length - 3)));
  const seat = 1 - sv.seat;
  view.fill({ x: 0, y: lay.header, width: w, height: lay.headerRows }, look.mono ? {} : { bg: PANEL, fg: WHITE });
  let x = 1;
  if (pictured) {
    const art = (strip ??= new Pix(1, 1)).resize(w, lay.headerRows * 2);
    art.fill(PANEL);
    x = 2 + name.length + 2;
    x += drawIcons(art, x, 0, sv, sc, true, m) + 3;
    for (let i = 0; i < SETS_TO_WIN; i++, x += 4) art.roundRect(x, 1, 3, 3, 1, i < sv.sets[1] ? GOLD : OFF);
    art.put(view, 0, lay.header);
    view.text(2, y, name, on(look, PIGMENT_LIGHT[seat]!, Attr.Bold));
  } else {
    x += view.text(x, y, name, on(look, PIGMENT_LIGHT[seat]!, Attr.Bold)) + 1;
    x += view.text(x, y, resources(look, sc.feathers[1], sv.rival.pellets, sv.rival.charge, sv.lastFeather), on(look, WHITE)) + 1;
  }
  if (sv.phase === 'plan' && sv.rival.locked && wide) x += view.text(x, y, 'ready', on(look, GOLD)) + 1;
  // The planning timer: a bar that runs down, and the seconds.
  let right = w - (pictured ? 2 : 1);
  if (skippable) {
    const text = skipText(w);
    view.text((right -= text.length), y, text, on(look, PANEL_TEXT));
  } else if (sv.timeLeft >= 0 && sv.planFrames > 0) {
    const secs = Math.ceil(sv.timeLeft / 30);
    const left = Math.max(0, Math.min(cells, Math.ceil((sv.timeLeft / sv.planFrames) * cells)));
    const bar = look.tier >= 1 ? '█'.repeat(left) + '░'.repeat(cells - left) : `[${'#'.repeat(left)}${'-'.repeat(cells - left)}]`;
    const label = `${secs}s`;
    view.text((right -= label.length), y, label, on(look, secs <= 3 ? RED : WHITE, Attr.Bold));
    view.text((right -= bar.length + 1), y, bar, on(look, secs <= 3 ? RED : GOLD));
  } else if (sv.help && sv.planFrames > 0 && planningNow(sv)) view.text((right -= 12), y, 'Timer paused', on(look, PANEL_TEXT));
  const round = pick([roundText(sv, !wide), roundText(sv, true)], right - x - 2);
  const at = Math.max(x + 1, (w - round.length) >> 1);
  if (at + round.length < right) view.text(at, y, round, on(look, WHITE, Attr.Bold));
  if (skippable) return undefined;
  if (!lay.big) return lay.farBank.height >= 8 ? { x: 1, y: lay.farBank.y, width: w - 2, height: 1 } : undefined;
  // The place does not depend on what the round or the timer say now, so the words stand still.
  const from = (w >> 1) + 12;
  return at + round.length + 1 > from ? undefined : { x: from, y: lay.header, width: w - atRight - 3 - from, height: lay.headerRows };
}

/**
 * Small views: the sky is so low that a head can be in its first row. While the rival is hidden the
 * words have all of it, else the half it is not in.
 */
function lowSky(lay: SplatLayout, sc: Scene): Rect {
  const { spot } = sc.rival;
  const from = spot < 0 || spot > 2 ? 1 : lay.spotX[3]!;
  const to = spot < 0 || spot <= 2 ? lay.cols - 1 : lay.spotX[spot]!;
  return { x: from, y: lay.farBank.y, width: to - from, height: 1 };
}

/** A spot's number at the foot of its cover, a `?` over the covers the rival may be behind. */
function drawSpots(view: Surface, lay: SplatLayout, look: Look, sv: SeatView, sc: Scene): void {
  const farY = lay.farBank.y + lay.farBank.height - 1;
  const last = lay.nearBank.y + lay.nearBank.height - 1;
  const nearY = look.pix ? last : Math.min(last, lay.nearBank.y + 2);
  const far = bankOf(lay, true);
  const over = look.pix ? Math.max(lay.farBank.y, lay.scene.y + Math.floor((far.coverBase - 11 * far.u) / 2)) : Math.max(lay.farBank.y, farY - 2);
  const [back, on2, tab] = look.tier >= 1 ? ['◄ ', ' ►', 'Tab'] : ['< ', ' >', 'Tab'];
  for (let i = 0; i < SPOTS; i++) {
    if (flooded(sv, i)) continue;
    const mid = lay.spotX[i]! + (lay.spotW >> 1);
    for (const bank of [true, false]) {
      const chosen = sc.plan !== null && (bank ? sc.plan.target === i : sc.plan.spot === i);
      const focused = open(sv) && chosen && (sv.phase === 'place' ? !bank : sv.draft.far === bank);
      // The arrows beside a number are the keys that move it; Tab goes to the one without them.
      const text = focused ? `${back}${i + 1}${on2}` : chosen && open(sv) && sv.phase === 'plan' ? ` ${i + 1} ${tab} ` : ` ${i + 1} `;
      const style: Style = look.mono ? { attrs: focused ? Attr.Inverse | Attr.Bold : chosen ? Attr.Bold : Attr.Dim } : chosen ? { fg: INK, bg: GOLD, attrs: Attr.Bold } : { fg: WHITE, bg: PANEL };
      view.text(mid - (text.length >> 1), bank ? farY : nearY, text, style);
    }
    if (sc.rec === null && sv.phase === 'plan' && sv.rival.pos < 0 && (sv.rival.mask & (1 << i)) !== 0) view.text(mid - 1, over, look.mono ? ' ? ' : ' ? ', look.mono ? { attrs: Attr.Bold } : { fg: GOLD, bg: PANEL, attrs: Attr.Bold });
  }
}

/** Which of the four actions the duck could choose now: Shoot, Brace, Reload, Lob. */
function available(sv: SeatView): readonly boolean[] {
  if (sv.phase !== 'plan') return [false, false, false, false];
  return [sv.me.pellets > 0, !sv.lastFeather, sv.me.pellets < PELLETS, sv.me.charge > 0];
}

/** What the last button does now ('' when nothing goes on yet). */
function goOn(sv: SeatView, sc: Scene): string {
  if (planningNow(sv)) return sv.myPlan !== null ? 'LOCKED' : 'LOCK IN';
  if (sv.phase === 'reveal') return !sc.done ? 'SKIP' : sv.howto >= 0 ? 'NEXT' : 'NEXT ROUND';
  if (sv.phaseFrames < NEXT_DELAY) return '';
  return sv.phase === 'set-over' ? 'NEXT SET' : sv.phase === 'match-over' ? 'PLAY AGAIN' : '';
}

/** My feathers and pellets, and the five things to press. */
function drawPanel(view: Surface, lay: SplatLayout, look: Look, sv: SeatView, sc: Scene, names: readonly [string, string], m: Motion): Rect | undefined {
  const p = lay.panel;
  const pictured = look.pix && lay.big;
  const art = look.pix ? (strip ??= new Pix(1, 1)).resize(p.width, p.height * 2) : undefined;
  art?.fill(PANEL);
  if (art === undefined) view.fill(p, look.mono ? {} : { bg: PANEL, fg: WHITE });
  const can = available(sv);
  const next = goOn(sv, sc);
  const order = ['shoot', 'brace', 'reload', 'lob'];
  const intro = sv.phase === 'howto';
  const keys = lay.buttons.map((b, i) => {
    const last = i === 4;
    const mine = sc.rec?.sides[sv.seat]?.action;
    const chosen = !last && (sc.plan !== null ? sc.plan.action === order[i] : mine === order[i]);
    // In the drill the button lights once the plan is the one the lesson asks for.
    const fits = sv.howto < 0 || sc.plan === null || lessonAccepts(sv.howto, sc.plan);
    const live = last ? next !== '' && next !== 'LOCKED' && fits : can[i] === true && sv.myPlan === null;
    const bg = last ? (live ? GOLD : OFF) : chosen ? PIGMENT[sv.seat]! : live ? KEY : OFF;
    const fg = last && live ? INK : chosen || live ? legibleOn(WHITE, bg, MIN_TEXT_CONTRAST, [INK]) : PANEL_TEXT;
    const word = !last ? BUTTON_WORDS[i]! : next === '' ? BUTTON_WORDS[4]! : next.length + 2 <= b.width ? next : next.split(' ')[0]!;
    return { b, last, chosen, live, bg, fg, word, key: BUTTON_KEYS[i]!, icon: last ? 'lock' : order[i]! };
  });
  if (art !== undefined && !intro) {
    for (const k of keys) {
      const y = (k.b.y - p.y) * 2;
      if (k.b.height === 1) continue;
      // A pressed choice sits a pixel lower; a fresh one lights up at once.
      art.roundRect(k.b.x, y, k.b.width, k.b.height * 2, 1, k.bg);
      if (pictured) {
        const icon = k.icon === 'lock' ? 7 : k.icon === 'shoot' || k.icon === 'lob' ? 9 : k.icon === 'reload' ? 8 : 7;
        drawIcon(art, k.icon, k.b.x + ((k.b.width - icon) >> 1), y + 1, k.fg, k.chosen ? PIGMENT_LIGHT[sv.seat]! : blend(k.fg, k.bg, 0.5));
      }
    }
  }
  if (art !== undefined && pictured) {
    drawIcons(art, 2, 5, sv, sc, false, m);
    for (let i = 0; i < SETS_TO_WIN; i++) art.roundRect(8 + i * 4, 1, 3, 3, 1, i < sv.sets[0] ? GOLD : OFF);
  }
  art?.put(view, 0, p.y);
  // Me: at the left of a big panel, else on a line of my own.
  const me = clip(names[0], 6);
  const name = on(look, PIGMENT_LIGHT[sv.seat]!, Attr.Bold);
  const known = sv.phase === 'plan' && !sv.lastFeather ? (spotsOf(sv.myMask).length === 1 ? 'seen' : 'hidden') : '';
  const y = lay.nearHud;
  if (pictured) {
    view.text(2, y, me, name);
    if (known !== '') view.text(18, y, known, on(look, known === 'seen' ? RED : PANEL_TEXT));
  } else {
    const x = 2 + view.text(1, y, me, name);
    const hurt = sc.rec !== null && sc.landed && sc.rec.sides[sv.seat]!.hurt && sc.t < sc.landAt + 14;
    view.text(x, y, resources(look, sc.feathers[0], sv.me.pellets, sv.me.charge, sv.lastFeather), on(look, hurt ? RED : WHITE, hurt ? Attr.Bold : 0));
    if (known !== '') view.text(view.width - 1 - known.length, y, known, on(look, known === 'seen' ? RED : PANEL_TEXT));
  }
  if (intro) return undefined;
  for (const k of keys) {
    const { b } = k;
    const style = (attrs: number): Style => (look.mono ? { attrs: k.chosen || (k.last && k.live) ? Attr.Inverse | attrs : k.live ? attrs : Attr.Dim } : { fg: k.fg, bg: b.height === 1 && !k.live && !k.chosen ? PANEL : k.bg, ...(k.live || k.chosen ? { attrs } : {}) });
    if (b.height === 1) {
      view.text(b.x, b.y, k.last ? k.key : `${k.key} ${k.word}`, style(k.last || k.chosen ? Attr.Bold : 0));
      continue;
    }
    if (art === undefined) view.fill(b, style(0));
    const line = (text: string, row: number, attrs: number): void => void view.text(b.x + ((b.width - text.length) >> 1), b.y + row, text, style(attrs));
    line(k.word, b.height - 2, Attr.Bold);
    line(k.key, b.height - 1, 0);
  }
  // Where the player talks: on their own line, between what they have and whether they are hidden.
  if (pictured) return { x: 25, y, width: ICONS_W - 26, height: 1 };
  const from = 2 + me.length + resources(look, 0, 0, 0, sv.lastFeather).length + 1;
  return { x: from, y, width: view.width - HIDDEN_W - 1 - from, height: 1 };
}

/** Cells at the end of the player's line for "hidden" or "seen". */
const HIDDEN_W = 7;

// ─── The words over the pond ─────────────────────────────────────────────────────────────────────

type Tone = 'plain' | 'good' | 'bad';

/** What is said now: one loud word or two, a line or two under it, and keys to begin with. */
interface Words {
  readonly loud: string;
  readonly lines: readonly { readonly text: string; readonly tone: Tone }[];
  readonly keys: readonly (readonly [key: string, what: string])[];
}

const say = (loud: string, ...lines: (string | readonly [string, Tone])[]): Words => ({ loud, lines: lines.map((l) => (typeof l === 'string' ? { text: l, tone: 'plain' as const } : { text: l[0], tone: l[1] })), keys: [] });

/** The drill's coach line. */
function coach(sv: SeatView, sc: Scene): string {
  if (sv.phase === 'reveal') {
    if (!sc.landed) return '';
    switch (sv.howto) {
      case HOWTO_SHOOT:
        return 'A Brace blocked it. But now you know its spot.';
      case HOWTO_BRACE:
        return 'Your Brace blocked the shot and earned you a Charge.';
      default:
        return 'A Lob flies over cover: a Brace cannot stop it.';
    }
  }
  if (sv.myPlan !== null) return '';
  switch (sv.howto) {
    case HOWTO_PLACE:
      return 'Pick a spot to hide, then lock in.';
    case HOWTO_SHOOT:
      return 'Shoot: take aim, then lock in.';
    case HOWTO_BRACE:
      return 'It is about to shoot. Brace, then lock in.';
    case HOWTO_LOB:
      return 'You have a Charge. Lob, take aim, lock in.';
    default:
      return '';
  }
}

function wordsFor(sv: SeatView, sc: Scene, names: readonly [string, string], look: Look): Words {
  const won = (sv.phase === 'match-over' ? sv.matchWinner : sv.setWinner) === sv.seat;
  if (sv.spectator) {
    if (sv.phase === 'set-over' || sv.phase === 'match-over') return say(`${names[won ? 0 : 1].toUpperCase()} WINS THE ${sv.phase === 'match-over' ? 'MATCH' : 'SET'}`);
    return say(sv.phase === 'reveal' && sc.rec !== null && sc.landed ? headline(sc.rec) : '');
  }
  const refused = sv.note !== '' && sv.note !== 'late' && sv.note !== 'locked' ? tellNote(sv.note) : '';
  if (sv.howto >= HOWTO_PLACE && planningNow(sv)) {
    // A refusal never takes the place of the lesson's step: that is what it refers to.
    if (sv.note === 'lesson') return say('', [`${refused} ${coach(sv, sc)}`, 'bad']);
    return say('', [refused, 'bad'], [coach(sv, sc), 'good']);
  }
  if (refused !== '') return say('', [refused, 'bad']);
  if (sv.phase === 'howto') {
    if (sv.howto === HOWTO_OUTRO) return { ...say('READY!', 'Shooting shows where you are. The rest keeps you hidden.'), keys: [['Enter', 'Start the match']] };
    return { ...say('SPLAT STANDOFF', 'Plan in secret. Both act at once.', `${FEATHERS} splats win a set.`), keys: CHIP_WORDS };
  }
  if (sv.phase === 'place') {
    if (sv.myPlan !== null) return say('', 'Waiting for the rival.');
    return sv.lastFeather ? say('LAST FEATHER!', 'No Brace now: the next splat wins. Pick a start spot.') : say(`SET ${sv.set + 1}`, 'Pick a start spot');
  }
  if (sv.phase === 'plan') {
    if (sv.myPlan !== null) return say('', 'Waiting for the rival.');
    const plan = sc.plan;
    const lines: string[] = [];
    // The picture shows the plan; without one it is told.
    if (!look.pix && plan !== null) lines.push(`Your plan: ${tellPlan(plan, sv.me.pos)}`);
    else if (plan?.action === 'dive') lines.push('A Dive is your whole round.');
    return say(!sv.lastFeather && sv.round === ROUND_LIMIT ? 'LAST ROUND' : '', ...lines);
  }
  if (sv.phase === 'reveal') {
    if (sc.rec === null || !sc.landed) return say('');
    if (sv.howto >= 0) return say(headline(sc.rec), [coach(sv, sc), 'good']);
    const [mine, theirs] = [sc.rec.sides[sv.seat]!, sc.rec.sides[1 - sv.seat]!];
    return say(headline(sc.rec), [tellSide(sc.rec, sv.seat, names[0], true, -1, true), mine.result === 'hit' ? 'good' : 'plain'], [tellSide(sc.rec, 1 - sv.seat, names[1], false, -1, true), theirs.result === 'hit' ? 'bad' : 'plain']);
  }
  const loser = won ? sv.rival : sv.me;
  const why = sv.lastFeather ? 'Last Feather decided it.' : loser.feathers <= 0 ? (won ? `${names[1]} is drenched.` : 'You are drenched.') : `More dry feathers at dusk: ${won ? sv.me.feathers : sv.rival.feathers} to ${loser.feathers}.`;
  const what = sv.phase === 'match-over' ? 'MATCH' : 'SET';
  return say(won ? `YOU WIN THE ${what}!` : `${names[1].toUpperCase()} WINS THE ${what}`, [why, won ? 'good' : 'bad'], `Sets: ${names[0]} ${sv.sets[0]}, ${names[1]} ${sv.sets[1]}`);
}

interface Placed {
  readonly words: Words;
  /** Scale of the pixel letters (0: the loud words are a line of text), and the rows they take. */
  readonly scale: number;
  readonly loudRows: number;
  readonly y: number;
  readonly lines: readonly { readonly text: string; readonly tone: Tone }[];
}

/** Finds the words a place on the pond: letters as large as fit, then the lines. */
function placeWords(lay: SplatLayout, look: Look, words: Words): Placed | undefined {
  if (words.loud === '' && words.lines.length === 0) return undefined;
  const room = lay.cols - 4;
  const lines = words.lines.filter((l) => l.text !== '').flatMap((l) => wrap(l.text, room).map((text) => ({ text, tone: l.tone })));
  if (words.loud === '' && lines.length === 0) return undefined;
  const keyed = words.keys.length > 0;
  const rest = lines.length + (keyed ? 1 : 0);
  // The pond, and the first row of the near bank when it is a tight squeeze: never the row of the far numbers.
  const most = keyed ? lay.chips[0]!.y - lay.pond.y : lay.pond.height + (lay.mini ? 0 : 1);
  let scale = look.pix && words.loud !== '' && !lay.mini ? fitScale(words.loud, room, 2) : 0;
  while (scale > 0 && scale * 4 + rest > most) scale--;
  let loudRows = words.loud === '' ? 0 : scale > 0 ? scale * 4 : 1;
  if (scale > 0 && loudRows + 1 + rest <= (keyed ? most : lay.pond.height)) loudRows++;
  const rows = loudRows + rest;
  const y = Math.max(lay.mini ? lay.scene.y : lay.pond.y, lay.pond.y + Math.floor(((keyed ? most : lay.pond.height) - rows) / 2));
  return { words, scale, loudRows, y, lines };
}

function drawLetters(art: Pix, lay: SplatLayout, said: Placed, m: Motion): void {
  if (said.scale === 0) return;
  let key = 0;
  for (const ch of said.words.loud) key = (key * 31 + ch.charCodeAt(0)) | 0;
  const age = m.since('loud', key);
  const good = !/^BOT|WINS|MISS|QUIET/.test(said.words.loud) || said.words.loud.startsWith('YOU');
  // The letters drop in one after the other.
  art.letters(said.words.loud, lay.cols / 2, (said.y - lay.scene.y) * 2, {
    font: FONT_7,
    scale: said.scale,
    color: good ? c(0xfff0b0) : WHITE,
    low: good ? c(0xffc64a) : c(0xd9e4ee),
    shadow: PANEL,
    align: 'center',
    dy: (i) => (1 - easeOutBack(Math.max(0, Math.min(1, (age - i * 14) / 200)))) * -5 * said.scale,
  });
}

function drawWords(view: Surface, lay: SplatLayout, look: Look, said: Placed): void {
  let y = said.y;
  const limit = lay.scene.y + lay.scene.height;
  const chip = (text: string, style: Style): void => {
    if (y < limit) view.text(Math.max(0, (view.width - text.length) >> 1), y, clip(text, view.width), style);
    y++;
  };
  if (said.words.loud !== '') {
    if (said.scale > 0) y += said.loudRows;
    else chip(` ${clip(said.words.loud, view.width - 4)} `, look.mono ? { attrs: Attr.Inverse | Attr.Bold } : on(look, GOLD, Attr.Bold));
  }
  const wide = Math.max(0, ...said.lines.map((l) => l.text.length));
  for (const l of said.lines) {
    const pad = (wide - l.text.length) / 2;
    chip(` ${' '.repeat(Math.floor(pad))}${l.text}${' '.repeat(Math.ceil(pad))} `, look.mono ? { attrs: l.tone === 'plain' ? 0 : Attr.Bold } : on(look, l.tone === 'bad' ? RED : l.tone === 'good' ? GOLD : WHITE, l.tone === 'plain' ? 0 : Attr.Bold));
  }
  if (said.words.keys.length === 0) return;
  // Keys to begin with: a lit key and what it does, where a click finds them.
  said.words.keys.forEach(([key, what], i) => {
    y = lay.chips[i]!.y;
    let x = said.words.keys.length > 1 ? lay.chips[i]!.x : Math.max(0, (view.width - chipWidth([key, what])) >> 1);
    x += view.text(x, y, ` ${key} `, look.mono ? { attrs: Attr.Inverse | Attr.Bold } : { fg: INK, bg: i === 0 ? GOLD : PANEL_TEXT, attrs: Attr.Bold });
    view.text(x, y, ` ${what} `, look.mono ? {} : on(look, WHITE));
  });
}

function drawMiniLines(view: Surface, lay: SplatLayout, look: Look, sv: SeatView, sc: Scene, names: readonly [string, string]): void {
  const w = view.width;
  if (lay.header >= 0) {
    const res = resources(look, sc.feathers[1], sv.rival.pellets, sv.rival.charge, sv.lastFeather);
    const x = 1 + view.text(1, lay.header, pick([`${names[1]} ${res}`, res], w - 2), st(look, look.pig[1 - sv.seat]!, Attr.Bold));
    const round = roundText(sv, true);
    if (x + 1 + round.length < w) view.text(w - 1 - round.length, lay.header, round, st(look, look.muted));
  }
  if (lay.status >= 0) {
    const res = resources(look, sc.feathers[0], sv.me.pellets, sv.me.charge, sv.lastFeather);
    const x = 1 + view.text(1, lay.status, pick([`${names[0]} ${res}`, res], w - 2), st(look, look.pig[sv.seat]!, Attr.Bold));
    if (sc.rec !== null && sc.landed) {
      const said = pick([`${tellSide(sc.rec, sv.seat, names[0], true, -1, true)}`, ''], w - x - 3);
      if (said !== '') view.text(w - 1 - said.length, lay.status, said, st(look, look.muted));
    }
  }
}

/** A centred card: a title on the border, lines of text, and a muted last line. */
function drawCard(view: Surface, look: Look, title: string, lines: readonly string[], hint: string): boolean {
  const body = hint === '' ? lines : [...lines, '', hint];
  const inner = Math.min(view.width - 4, Math.max(title.length + 2, ...body.map((l) => l.length)));
  const width = inner + 4;
  const height = body.length + 2;
  if (inner < 12 || height > view.height) return false;
  const x = Math.floor((view.width - width) / 2);
  const y = Math.max(0, Math.floor((view.height - height) / 2));
  const fill: Style = look.mono ? {} : { bg: look.overlay, fg: look.text };
  const edge: Style = look.mono ? {} : { fg: legibleOn(look.line, look.overlay, MIN_GLYPH_CONTRAST, [look.text, WHITE, BLACK]), bg: look.overlay };
  view.box({ x, y, width, height }, { border: 'rounded', style: edge, fill, title, titleStyle: st(look, look.accent, Attr.Bold, look.overlay), titleAlign: 'center' });
  for (let i = 0; i < body.length; i++) {
    const last = hint !== '' && i === body.length - 1;
    centre(view, y + 1 + i, body[i]!, st(look, last ? look.muted : look.text, 0, look.overlay), x + 2, inner);
  }
  return true;
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

let titleState: SplatGame | undefined;

/** A staged moment for the title card: pink has just fired across the pond at blue. */
function titleScene(): SplatGame {
  if (titleState !== undefined) return titleState;
  const st0 = initSplat(1, { mode: 'attract' });
  st0.ducks[0].pos = 1;
  st0.ducks[1].pos = 3;
  st0.ducks[0].pellets = 2;
  st0.ducks[1].cover[3] = 1;
  st0.masks = [1 << 1, 1 << 3];
  st0.from = [1, 3];
  st0.round = 2;
  st0.phase = 'reveal';
  st0.phaseFrames = 24;
  st0.last = {
    set: 0,
    round: 2,
    lastFeather: false,
    sides: [
      { action: 'shoot', target: 3, result: 'blocked', at: 1, dive: 0, hurt: false, chipped: false, late: false },
      { action: 'brace', target: -1, result: 'none', at: 3, dive: 0, hurt: false, chipped: false, late: false },
    ],
  };
  titleState = st0;
  return st0;
}

/** `GameModule.titleCard`: the pond with a shot in the air, and the name. */
export function splatTitleCard(view: Surface, ctx: DrawCtx): void {
  if (view.width <= 0 || view.height <= 0) return;
  renderSplat(titleScene(), view, { ...ctx, mode: 'attract', player: 0, chrome: false });
  const look = lookFor(view, ctx);
  const lay = splatLayout(view.width, view.height, true);
  if (lay.header >= 0) centre(view, lay.header, 'SPLAT STANDOFF', st(look, look.accent, Attr.Bold));
  else centre(view, view.height >> 1, 'SPLAT STANDOFF', look.mono ? { attrs: Attr.Inverse | Attr.Bold } : on(look, GOLD, Attr.Bold));
  if (lay.status >= 0) centre(view, lay.status, pick(['A blind paintball duel across the pond', 'A blind paintball duel', 'Paintball duel'], view.width - 2), st(look, look.muted));
}
