/**
 * Hangman's renderer: the picture (surface-scene.ts), the word, the on-screen keyboard or the six
 * word offers, two action buttons, and the lines of text around them, drawn into any view.
 *
 * The word's tiles come in four sizes, the largest in the game's own pixel alphabet; the keys in
 * three. On a terminal without colour a key says what it is by its shape: `[Q]` not tried yet, `Q`
 * in reverse video for a letter that is in the word, `.` for one that is not, `>Q<` under the
 * pointer. Hidden letters keep a rule under them, so the word's length always shows.
 *
 * What a seat sees is its own side only. The guesser's view is drawn from the public round facts
 * (pattern, tried letters, balloons, and the word once the round is over), so a state without the
 * secret (module-state.ts `redactHm`) draws the same frame for the guesser. The setter also sees its
 * own offers, and the letters still hidden from the guesser, faintly.
 *
 * Seat names come from the render context ("You", the other seat's name; none in attract previews).
 * Prompts take their key names from the keymap. Text comes from theme tokens checked against what
 * it sits on (4.5:1 for words, 3:1 for marks, on every built-in theme). Rendering never changes the
 * state.
 */

import type { ActionId, Color, DrawCtx, Rect, RenderCtx, SeatInfo, Style, Surface, ThemeTokens } from '../../engine/contracts/index.js';
import { Attr, MIN_TEXT_CONTRAST, legibleOn, mix, resolveRgb } from '../../engine/contracts/index.js';
import { MIN_TEXT, OWN_WORDS, TALK_FACE, drawOwnTalk, drawTalk, talkHeight, talkLayout, type DrawTalkOptions } from '../../engine/util/talk-bubble.js';
import { SECRETS, toughnessRank, type Secret } from './lexicon.js';
import { ACTION_CONFIRM, ACTION_HINT, ACTION_SHUFFLE, ACTION_SWAP, OFFER_ACTIONS, legend } from './module-keymap.js';
import {
  MAX_BALLOONS,
  MAX_SHUFFLES,
  NOTE_SHOW,
  REVEAL_ANIM,
  SINK_POINTS,
  SOLVE_BASE,
  SOLVE_PER_BALLOON,
  balloonsLeft,
  drainHm,
  initHm,
  isLive,
  panelFor,
  setterOf,
  slotAction,
  stepHm,
  type HmGame,
  type SlotAction,
} from './module-state.js';
import { paletteFor, type HmPalette } from './palette.js';
import { FONT_W, plotLetter } from './surface-font.js';
import { T_ACTION, T_NONE, T_OFFER, hmLayout, tileFor, type BoardPanel, type HmLayout } from './surface-layout.js';
import { POP_ORDER, balloonUp, drawScene, type SceneLook } from './surface-scene.js';

/** What the renderer reads from the context (`chrome: false` leaves out the header, the buttons and the status line, for the title card). */
export type HmRenderCtx = DrawCtx & Pick<RenderCtx, 'mode' | 'player' | 'seats' | 'menuOpen'> & Partial<Pick<RenderCtx, 'talk' | 'me'>> & { readonly chrome?: boolean };

interface Look extends SceneLook {
  /** The separator between facts on a line. */
  readonly sep: string;
}

let palMemo: { readonly theme: ThemeTokens; readonly depth: string; readonly pal: HmPalette } | undefined;

function lookFor(view: Surface, ctx: DrawCtx): Look {
  const depth = view.caps.colorDepth;
  const mono = depth === 'mono';
  const tier = view.caps.glyphTier;
  // The palette is a pure function of the theme and the depth: keep the last one.
  if (palMemo === undefined || palMemo.theme !== ctx.theme || palMemo.depth !== depth) palMemo = { theme: ctx.theme, depth, pal: paletteFor(ctx.theme, depth) };
  return { pal: palMemo.pal, mono, half: !mono && tier >= 1 && view.caps.pixelModes.includes('half'), tier, reduced: ctx.reducedMotion, sep: tier >= 1 ? '·' : '-' };
}

/**
 * Seat names for the labels (none in attract previews): "You" for the local seat, the other seat's
 * own name when the host gave seats, else "Bot" ("Rival" over LAN).
 */
export function seatNames(mode: RenderCtx['mode'], local: number, seats?: readonly SeatInfo[]): readonly [string, string] {
  if (mode === 'attract') return ['', ''];
  const otherSeat = local === 1 ? 0 : 1;
  const given = seats?.[otherSeat]?.name.trim();
  const other = given !== undefined && given !== '' ? (given.length > 12 ? given.slice(0, 12) : given) : mode === 'lan' ? 'Rival' : 'Bot';
  return local === 1 ? [other, 'You'] : ['You', other];
}

/** `GameModule.render`. */
export function renderHm(state: HmGame, view: Surface, ctx: HmRenderCtx): void {
  if (view.width <= 0 || view.height <= 0) return;
  const look = lookFor(view, ctx);
  const lay = hmLayout(view.width, view.height);
  const attract = ctx.mode === 'attract';
  const local: number = attract ? -1 : ctx.player === 1 ? 1 : 0;
  view.fill({ x: 0, y: 0, width: view.width, height: view.height }, look.mono ? {} : { bg: look.pal.base, fg: look.pal.text });
  drawScene(view, lay.scene, look, { lost: state.lost, popFrames: state.popFrames, over: state.phase === 'over', solved: state.winner === state.guesser, overFrames: state.overFrames });
  drawWord(view, lay, look, wordTiles(state, local, look.reduced), state.hitFrames / REVEAL_ANIM, state);
  if (lay.kind === 'mini') return;
  const names = seatNames(ctx.mode, ctx.player, ctx.seats);
  const chrome = ctx.chrome !== false;
  if (chrome && lay.header !== undefined) drawHeader(view, lay, look, state, names);
  if (lay.clue !== undefined) centreParts(view, lay.clue, clueParts(state, names, local, look), lay.main.x, lay.main.width);
  if (lay.info !== undefined) centreParts(view, lay.info, infoParts(state, lay, look, names, local, !chrome || ctx.menuOpen === true), lay.main.x, lay.main.width);
  const panel: BoardPanel = attract ? (state.phase === 'pick' ? 'none' : 'keys') : panelFor(state, local);
  // What the pointer lights up: only a target a press would act on right now (the pointer may have
  // rested on a key since before it was tried).
  const hot = local >= 0 && isLive(state, local, state.hover[local]!) ? state.hover[local]! : T_NONE;
  if (panel === 'keys') drawKeys(view, lay, look, state, hot);
  else if (panel === 'offers') drawOffers(view, lay, look, state, local, hot);
  else drawWaiting(view, lay, look, state, local >= 0 ? names[1 - local]! : '');
  if (!chrome) return;
  if (ctx.me !== undefined) drawBoth(view, lay, ctx, ctx.me.seat === 1 ? 1 : 0);
  else if (ctx.talk !== undefined) drawTalk(view, hmTalkPlace(lay), ctx, { centre: lay.board.x + (lay.board.width >> 1) });
  if (!attract) {
    for (const slot of [0, 1]) {
      const action = slotAction(state, local, slot);
      if (action !== undefined) drawAction(view, lay.actions[slot]!, look, action, hot === T_ACTION + slot, state);
    }
  }
}

/** Where the opponent talks: under the play column, a row away from the buttons where that leaves a bubble its two lines. */
function hmTalkPlace(lay: HmLayout): Rect | undefined {
  const [first] = lay.actions;
  const end = first.y + first.height;
  const free = lay.rows - end;
  if (first.height === 0 || free < 1) return undefined;
  const gap = free >= 5 ? 1 : 0;
  return { x: lay.board.x, y: end + gap, width: lay.board.width, height: free - gap };
}

/**
 * The two who play, side by side under the play column and looking at each other, each at the end
 * their name and score are at.
 */
function drawBoth(view: Surface, lay: HmLayout, ctx: HmRenderCtx, mine: 0 | 1): void {
  const under = hmTalkPlace(lay);
  if (under === undefined) return;
  const half = (width: number): number => (width - 1) >> 1;
  // The keyboard's ends, or the column's where only that leaves room for a picture and words. No higher
  // than a face, so that the words stand between the two and not under them.
  const faces = (width: number): boolean => talkLayout(half(width), TALK_FACE.height).form === 'side';
  const room = lay.rows - TALK_FACE.height >= lay.actions[0].y + lay.actions[0].height;
  const pictured = room && faces(lay.main.width) && talkHeight(view, 2 * TALK_FACE.width + MIN_TEXT, TALK_FACE.height) === TALK_FACE.height;
  const { x, width } = pictured && !faces(under.width) ? lay.main : under;
  const y = pictured ? Math.min(under.y, lay.rows - TALK_FACE.height) : under.y;
  const height = Math.min(lay.rows - y, TALK_FACE.height);
  // On a single line the player's phrases are short: the opponent has the rest.
  const single = talkLayout(half(width), height).lines === 1;
  const own = single ? Math.min(OWN_WORDS, half(width)) : half(width);
  const theirs = single ? width - own - 1 : own;
  const at = (seat: number): Rect => {
    const w = seat === mine ? own : theirs;
    return { x: seat === 0 ? x : x + width - w, y, width: w, height };
  };
  const options = (seat: number): DrawTalkOptions => ({ below: false, ...(seat === 0 ? { centre: x } : { looks: 'left', align: 'right', centre: x + width }) });
  drawTalk(view, at(1 - mine), ctx, options(1 - mine));
  drawOwnTalk(view, at(mine), ctx, options(mine));
}

// ─── Text ────────────────────────────────────────────────────────────────────────────────────────

export type Kind = 'text' | 'soft' | 'muted' | 'accent' | 'good' | 'bad';

function styleOf(look: Look, kind: Kind, bold = false): Style {
  const strong = bold || kind === 'accent' || kind === 'good' || kind === 'bad';
  if (look.mono) return strong ? { attrs: Attr.Bold } : {};
  const p = look.pal;
  const fg = kind === 'soft' ? p.soft : kind === 'muted' ? p.muted : kind === 'accent' ? p.accent : kind === 'good' ? p.good : kind === 'bad' ? p.bad : p.text;
  return { fg, bg: p.base, ...(strong ? { attrs: Attr.Bold } : {}) };
}

type Part = readonly [string, Style];

/** Draws the parts as one line centred in `[x0, x0 + width)`. */
function centreParts(view: Surface, y: number, parts: readonly Part[], x0: number, width: number): void {
  let total = 0;
  for (const [t] of parts) total += view.measure.width(t);
  let x = x0 + Math.max(0, Math.floor((width - total) / 2));
  const end = x0 + width;
  for (const [t, style] of parts) {
    if (x >= end) break;
    x += view.text(x, y, t, style, end - x);
  }
}

/** The score over the clue line: a seat at each end of the keyboard's width, the guesser's lit. */
function drawHeader(view: Surface, lay: HmLayout, look: Look, state: HmGame, names: readonly [string, string]): void {
  if (names[0] === '') return;
  const { x, width } = lay.board;
  for (const seat of [0, 1] as const) {
    const text = seat === 0 ? `${names[0]}  ${state.points[0]}` : `${state.points[1]}  ${names[1]}`;
    const lit = state.phase === 'over' ? state.winner === seat : state.guesser === seat;
    view.text(seat === 0 ? x : x + width - view.measure.width(text), lay.header!, text, styleOf(look, lit ? 'text' : 'muted', lit));
  }
}

function clueParts(state: HmGame, names: readonly [string, string], local: number, look: Look): Part[] {
  if (state.phase === 'pick') {
    if (local < 0) return [];
    return [[local === state.guesser ? 'You guess this round' : `Pick a word for ${names[1 - local]!} to guess`, styleOf(look, 'text', true)]];
  }
  const n = state.pattern.length;
  return [
    [state.category, styleOf(look, 'text', true)],
    [` ${look.sep} ${n} letters`, styleOf(look, 'soft')],
  ];
}

/** The line under the word: what the last key did or how the round ended, else the balloons left. */
function infoParts(state: HmGame, lay: HmLayout, look: Look, names: readonly [string, string], local: number, quiet: boolean): Part[] {
  const said = quiet ? undefined : statusText(state, names, local, local < 0, lay.main.width);
  if (said !== undefined && said.text !== '') return [[said.text, styleOf(look, said.kind)]];
  if (state.phase === 'pick') {
    // Short views have no header: the scores show here between rounds.
    if (lay.header !== undefined || names[0] === '') return [];
    return [[`${names[0]} ${state.points[0]} ${look.sep} ${names[1]} ${state.points[1]}`, styleOf(look, 'soft')]];
  }
  const p = look.pal;
  const upGlyph = look.tier >= 1 ? '●' : 'O';
  const goneGlyph = look.tier >= 1 ? '○' : '.';
  // Letters on a plain terminal need the word; dots in the balloons' own colours do not.
  const parts: Part[] = look.half ? [] : [['Balloons ', styleOf(look, 'soft')]];
  // The balloons still up first, in their own colours; the popped ones after them.
  for (let i = MAX_BALLOONS - 1; i >= 0; i--) {
    const slot = POP_ORDER[i]!;
    if (balloonUp(slot, state.lost)) parts.push([upGlyph, look.mono ? { attrs: Attr.Bold } : { fg: p.balloonMarks[slot]!, bg: p.base, attrs: Attr.Bold }]);
    else parts.push([goneGlyph, look.mono ? {} : { fg: p.muted, bg: p.base }]);
  }
  // A tried key without its cap says which letters were wrong; without colour it is only a dot.
  if (look.mono && state.wrong !== '') {
    parts.push(['  Wrong: ', styleOf(look, 'soft')], [[...state.wrong.toUpperCase()].join(' '), styleOf(look, 'bad')]);
  }
  return parts;
}

/** What the last key did, what the other seat is at, or how the round ended; '' when there is nothing to say. */
export function statusText(state: HmGame, names: readonly [string, string], local: number, attract: boolean, maxWidth: number): { text: string; kind: Kind } {
  const fit = (...options: string[]): string => options.find((o) => o.length <= maxWidth) ?? options[options.length - 1]!;
  const letter = state.lastLetter.toUpperCase();
  const guessing = local === state.guesser;
  const setting = local === setterOf(state);
  const other = local >= 0 ? names[1 - local]! : '';
  const note = state.note !== '' && state.noteFrames <= NOTE_SHOW ? state.note : '';
  if (!attract) {
    // Why the last key did nothing, for the seat that pressed it.
    if (guessing && note === 'repeat') return { text: `${letter} was tried already`, kind: 'muted' };
    if (guessing && note === 'hint-used') return { text: 'One hint a round', kind: 'muted' };
    if (guessing && note === 'hint-last') return { text: fit('The hint costs a balloon, and this is your last one', 'No hint on the last balloon'), kind: 'muted' };
    if (guessing && note === 'hint-solo') return { text: fit('One place left: no hint for that', 'No hint for the last place'), kind: 'muted' };
    if (setting && note === 'no-shuffle') return { text: 'No more new words this round', kind: 'muted' };
    if (note === 'no-swap') return { text: fit('Roles swap between rounds, or before the first guess', 'Swap roles between rounds'), kind: 'muted' };
  }
  if (state.phase === 'pick') return { text: '', kind: 'muted' };
  if (state.phase === 'guess') {
    if (note === 'hit' && (attract || guessing)) return { text: state.lastCount > 1 ? `${letter} is in the word ${state.lastCount} times` : `${letter} is in the word`, kind: 'good' };
    if (note === 'miss' && (attract || guessing)) return { text: fit(`No ${letter}. A balloon pops`, `No ${letter}`), kind: 'bad' };
    if (note === 'hint' && (attract || guessing)) return { text: fit(`Hint: ${letter}, for a balloon`, `Hint: ${letter}`), kind: 'accent' };
    // How to guess, until the first letter; then the line is the balloons'.
    if (guessing && !attract && state.guessed === '') return { text: fit('Type a letter, or click a key', 'Type a letter'), kind: 'accent' };
    if (attract || guessing) return { text: '', kind: 'muted' };
    if (note === 'hit') return { text: `${other} found ${letter}`, kind: 'text' };
    if (note === 'miss') return { text: `${other} missed with ${letter}`, kind: 'text' };
    if (note === 'hint') return { text: `${other} took the hint: ${letter}`, kind: 'text' };
    return { text: `${other} is guessing${'.'.repeat(1 + (Math.floor(state.turnFrames / 8) % 3))}`, kind: 'muted' };
  }
  const solved = state.winner === state.guesser;
  const gained = solved ? SOLVE_BASE + SOLVE_PER_BALLOON * balloonsLeft(state) : SINK_POINTS;
  if (attract) return { text: solved ? 'Solved!' : 'Splash!', kind: 'accent' };
  // The word stands right above, the button for the next round below.
  if (guessing) return solved ? { text: `Solved! +${gained}`, kind: 'good' } : { text: `Splash! +${gained} for ${other}`, kind: 'bad' };
  return solved ? { text: `${other} solved it: +${gained}`, kind: 'text' } : { text: fit(`${other} ran out of balloons: +${gained} for you`, `${other} is sunk: +${gained}`), kind: 'good' };
}

// ─── The word ────────────────────────────────────────────────────────────────────────────────────

/** 'found': shown to all. 'hidden': a blank. 'ghost': the setter's own view of a hidden letter. 'missed': never found, shown once the round is over. */
type TileKind = 'found' | 'hidden' | 'ghost' | 'missed';

interface Tile {
  readonly ch: string;
  readonly kind: TileKind;
  /** Just found: lit for a moment. */
  readonly flash: boolean;
}

/** The word area's tiles for `local` (-1: nobody's side, as in previews). */
export function wordTiles(state: HmGame, local: number, reduced = false): Tile[] {
  const setter = setterOf(state);
  if (state.phase === 'pick') {
    // The setter sees the word it is about to pick; everyone else sees nothing yet.
    if (local !== setter || state.offers.length === 0) return [];
    const hover = state.hover[local]!;
    const at = hover >= T_OFFER && hover < T_OFFER + state.offers.length ? hover - T_OFFER : state.cursor[local]!;
    const word = SECRETS[state.offers[at] ?? -1]?.word ?? '';
    return [...word].map((ch) => ({ ch, kind: 'ghost' as const, flash: false }));
  }
  const flash = !reduced && state.hitFrames < REVEAL_ANIM;
  return [...state.pattern].map((ch, i): Tile => {
    if (ch !== '_') return { ch, kind: 'found', flash: flash && ch === state.lastLetter };
    const shown = state.phase === 'over' ? state.reveal[i] : local === setter && state.secret.length === state.pattern.length ? state.secret[i] : undefined;
    if (shown === undefined) return { ch: '_', kind: 'hidden', flash: false };
    return { ch: shown, kind: state.phase === 'over' ? 'missed' : 'ghost', flash: false };
  });
}

/** Steps the word shakes after a miss, and the columns it is off by at each. */
const SHAKE: readonly number[] = Object.freeze([1, 1, -1, -1, 1, 1, -1, 0]);
/** Steps a tile hops for when the word is solved, and how much later the next one starts. */
const HOP = 8;
const HOP_LAG = 2;

function drawWord(view: Surface, lay: HmLayout, look: Look, tiles: readonly Tile[], flashT: number, state: HmGame): void {
  const area = lay.word;
  if (tiles.length === 0 || area.width <= 0 || area.height <= 0) return;
  const t = tileFor(lay, tiles.length, look.half);
  const total = tiles.length * t.w + (tiles.length - 1) * t.gap;
  const missed = !look.reduced && state.phase === 'guess' && state.note === 'miss' ? (SHAKE[state.noteFrames] ?? 0) : 0;
  const x0 = area.x + Math.max(0, Math.floor((area.width - total) / 2)) + missed;
  const y0 = area.y + Math.floor((area.height - t.h) / 2);
  const solved = !look.reduced && state.phase === 'over' && state.winner === state.guesser;
  tiles.forEach((tile, i) => {
    const at = (state.overFrames - i * HOP_LAG) / HOP;
    const hop = solved && at > 0 && at < 1 ? Math.round(3 * 4 * at * (1 - at)) : 0;
    drawTile(view, look, x0 + i * (t.w + t.gap), y0, t.w, t.h, tile, flashT, hop);
  });
}

function drawTile(view: Surface, look: Look, x: number, y: number, w: number, h: number, tile: Tile, flashT: number, hop: number): void {
  const p = look.pal;
  const upper = tile.ch.toUpperCase();
  const cx = x + Math.floor(w / 2);
  if (look.mono) {
    // No colour: a letter over a rule. Found letters are bold capitals, the others small.
    const ly = h >= 2 ? y + h - 2 : y;
    if (tile.kind === 'found') view.set(cx, ly, upper, { attrs: Attr.Bold });
    else if (tile.kind !== 'hidden') view.set(cx, ly, tile.ch, tile.kind === 'ghost' ? { attrs: Attr.Dim } : {});
    else if (h < 2) view.set(cx, ly, '_', {});
    if (h >= 2) view.text(x, y + h - 1, (look.tier >= 1 ? '─' : '-').repeat(w), {});
    return;
  }
  const found = tile.kind === 'found';
  if (w === 1) {
    // No room for tiles: letters on the window itself.
    if (tile.kind === 'hidden') view.set(x, y, '_', { fg: p.line, bg: p.base });
    else view.set(x, y, upper, { fg: found ? p.text : tile.kind === 'missed' ? p.bad : p.muted, bg: p.base, attrs: found ? Attr.Bold : 0 });
    return;
  }
  const bg = !found ? p.slot : tile.flash ? mix(p.tileFlash, p.tile, flashT) : p.tile;
  const fg = !found ? (tile.kind === 'missed' ? p.missedText : p.ghostText) : tile.flash ? legibleOn(p.tileText, bg, MIN_TEXT_CONTRAST, [p.white, p.black]) : p.tileText;
  if (h >= 5 && look.half) {
    // The big tile: the letter in the pixel alphabet, a bar for a hidden one.
    const top = y * 2 - hop;
    if (hop > 0) view.fillPixels({ x, y: top, width: w, height: h * 2 }, bg);
    else view.fill({ x, y, width: w, height: h }, { bg });
    const px = x + Math.floor((w - FONT_W) / 2);
    if (tile.kind === 'hidden') view.fillPixels({ x: px, y: (y + h) * 2 - 2, width: FONT_W, height: 1 }, p.slotMark);
    // In 16 colours the text is the terminal's own colour, which pixels cannot be: the accent stands in.
    else plotLetter(view, px, top + 1, tile.ch, resolveRgb(fg) === undefined ? p.accent : fg);
    if (found && !p.art.flat) view.fillPixels({ x, y: top + h * 2 - 1, width: w, height: 1 }, p.tileEdge);
    return;
  }
  // A two-row tile is one row of face over a half-row lip.
  const faceH = h === 2 ? 1 : h;
  view.fill({ x, y, width: w, height: faceH }, { bg });
  const ly = y + Math.floor(faceH / 2);
  if (tile.kind === 'hidden') view.text(w >= 5 ? x + 1 : cx, ly, w >= 5 ? '___' : '_', { fg: p.slotMark, bg });
  else view.set(cx, ly, upper, { fg, bg, attrs: found ? Attr.Bold : 0 });
  if (h === 2 && look.tier >= 1) view.text(x, y + 1, '▀'.repeat(w), { fg: bg, bg: p.base });
}

// ─── The keyboard, the offers, the buttons ───────────────────────────────────────────────────────

function drawKeys(view: Surface, lay: HmLayout, look: Look, state: HmGame, hover: number): void {
  for (let i = 0; i < 26; i++) {
    const letter = String.fromCharCode(97 + i);
    const tried = state.guessed.includes(letter);
    drawKey(view, lay, look, lay.keys[i]!, letter, !tried ? 'free' : state.wrong.includes(letter) ? 'miss' : 'hit', hover === i);
  }
}

function drawKey(view: Surface, lay: HmLayout, look: Look, r: Rect, letter: string, kind: 'free' | 'hit' | 'miss', hovered: boolean): void {
  if (r.width < 3 || r.height < 1) return;
  const p = look.pal;
  const ch = letter.toUpperCase();
  const cx = r.x + Math.floor(r.width / 2);
  const cy = r.y + Math.floor(r.height / 2);
  if (look.mono) {
    if (kind === 'miss') view.set(cx, cy, '.', {});
    else if (kind === 'hit') view.text(cx - 1, cy, ` ${ch} `, { attrs: Attr.Inverse | Attr.Bold });
    else view.text(cx - 1, cy, hovered ? `>${ch}<` : `[${ch}]`, { attrs: Attr.Bold });
    return;
  }
  if (kind === 'miss') {
    // The cap is gone: the letter stays, faint.
    view.set(cx, cy, ch, { fg: p.muted, bg: p.base });
    return;
  }
  const face = hovered ? p.hover : kind === 'hit' ? p.hit : p.key;
  const fg = hovered ? p.hoverText : kind === 'hit' ? p.hitText : p.keyText;
  if (r.height >= 3 && look.half) {
    // A keycap: its face, and a darker edge along the bottom half-row.
    view.fill(r, { bg: face });
    if (lay.gapY === 0) view.fillPixels({ x: r.x, y: r.y * 2, width: r.width, height: 1 }, p.base);
    view.fillPixels({ x: r.x, y: (r.y + r.height) * 2 - 1, width: r.width, height: 1 }, p.art.flat ? p.base : hovered ? p.keyEdge : kind === 'hit' ? p.hitEdge : p.keyEdge);
  } else {
    // One row of face (the middle row of a tall key on terminals without half blocks).
    view.fill({ x: r.x, y: cy, width: r.width, height: 1 }, { bg: face });
  }
  view.set(cx, cy, ch, { fg, bg: face, attrs: Attr.Bold });
}

/** How tough a word is to guess, in words (by `toughnessRank`, 1–5). */
const TOUGH_LABELS: readonly string[] = Object.freeze(['Gentle', 'Fair', 'Tricky', 'Tough', 'Fiendish']);

function drawOffers(view: Surface, lay: HmLayout, look: Look, state: HmGame, local: number, hover: number): void {
  for (let i = 0; i < state.offers.length && i < lay.offers.length; i++) {
    const word = SECRETS[state.offers[i]!];
    if (word !== undefined) drawOffer(view, lay, look, lay.offers[i]!, i, word, state.cursor[local] === i || hover === T_OFFER + i);
  }
}

function drawOffer(view: Surface, lay: HmLayout, look: Look, r: Rect, index: number, word: Secret, selected: boolean): void {
  if (r.width < 8 || r.height < 1) return;
  const p = look.pal;
  // Tall slots hold two or three lines of text; a row between touching slots stays empty.
  const lines = r.height >= 3 ? (lay.gapY > 0 ? 3 : 2) : 1;
  const digit = legend(OFFER_ACTIONS[index]!);
  const name = word.word.toUpperCase();
  const rank = toughnessRank(word.word);
  // Five pips where there is room, three in one-row slots.
  const pipCount = lines === 1 ? 3 : 5;
  const full = lines === 1 ? (rank <= 2 ? 1 : rank <= 4 ? 2 : 3) : rank;
  const pips = (look.tier >= 1 ? '●' : '#').repeat(full) + (look.tier >= 1 ? '○' : '-').repeat(pipCount - full);
  const tough = `${TOUGH_LABELS[rank - 1]!} to guess`;
  const textW = r.width - (lines === 1 || look.mono ? 4 : 5) - 1;
  const detail = [`${word.category} ${look.sep} ${name.length} letters`, `${word.category} ${look.sep} ${name.length}`, word.category].find((d) => d.length <= textW) ?? word.category;
  if (look.mono) {
    const tx = r.x + 4;
    view.text(r.x, r.y, `${selected ? '>' : ' '}${digit})`, selected ? { attrs: Attr.Bold } : {});
    view.text(tx, r.y, name, { attrs: selected ? Attr.Bold | Attr.Inverse : Attr.Bold }, r.width - 4);
    if (r.width >= 4 + name.length + pipCount) view.text(r.x + r.width - pipCount, r.y, pips, {});
    if (lines >= 2) view.text(tx, r.y + 1, detail, {}, r.width - 4);
    if (lines >= 3) view.text(tx, r.y + 2, tough, {}, r.width - 4);
    return;
  }
  const face = selected ? p.hover : p.key;
  const fg = selected ? p.hoverText : p.keyText;
  const soft = legibleOn(p.soft, face, MIN_TEXT_CONTRAST, [fg]);
  const faint = legibleOn(p.muted, face, MIN_TEXT_CONTRAST, [fg]);
  view.fill({ x: r.x, y: r.y, width: r.width, height: lines }, { bg: face });
  view.text(r.x + (lines === 1 ? 0 : 1), r.y, ` ${digit} `, { fg: p.chipText, bg: p.chip, attrs: Attr.Bold });
  const tx = r.x + (lines === 1 ? 4 : 5);
  view.text(tx, r.y, name, { fg, bg: face, attrs: Attr.Bold }, r.x + r.width - tx);
  const px = r.x + r.width - pipCount - (lines === 1 ? 0 : 1);
  if (px >= tx + name.length) {
    view.text(px, r.y, pips.slice(0, full), { fg: legibleOn(p.accent, face, MIN_TEXT_CONTRAST, [fg]), bg: face });
    view.text(px + full, r.y, pips.slice(full), { fg: faint, bg: face });
  }
  if (lines >= 2) view.text(tx, r.y + 1, detail, { fg: soft, bg: face }, r.x + r.width - tx);
  if (lines >= 3) view.text(tx, r.y + 2, tough, { fg: faint, bg: face }, r.x + r.width - tx);
}

/** The guesser's board while the other seat chooses: one line saying so. */
function drawWaiting(view: Surface, lay: HmLayout, look: Look, state: HmGame, other: string): void {
  const b = lay.board;
  if (b.width <= 0 || b.height <= 0) return;
  const dots = '.'.repeat(1 + (Math.floor(state.turnFrames / 8) % 3));
  const text = other === '' ? 'A new word is on its way' : `${other} is choosing a word${dots}`;
  centreParts(view, b.y + Math.floor(b.height / 2), [[text, styleOf(look, 'muted')]], b.x, b.width);
}

const ACTION_KEY: Readonly<Record<SlotAction, ActionId>> = { hint: ACTION_HINT, shuffle: ACTION_SHUFFLE, next: ACTION_CONFIRM, swap: ACTION_SWAP };

/** A button's label, longest first. */
function actionLabels(action: SlotAction, state: HmGame): readonly string[] {
  const left = MAX_SHUFFLES - state.shuffles;
  if (action === 'hint') return ['Hint (costs a balloon)', 'Hint'];
  if (action === 'shuffle') return [`New words (${left} left)`, `New words (${left})`, 'New'];
  if (action === 'next') return ['Next round', 'Next'];
  return ['Swap roles', 'Swap'];
}

function drawAction(view: Surface, r: Rect, look: Look, action: SlotAction, hovered: boolean, state: HmGame): void {
  if (r.width < 6 || r.height < 1) return;
  const p = look.pal;
  const key = legend(ACTION_KEY[action]);
  const chip = look.mono ? `[${key}]` : ` ${key} `;
  const labels = actionLabels(action, state);
  const label = labels.find((l) => chip.length + 1 + l.length <= r.width - 2) ?? labels[labels.length - 1]!;
  const y = r.y + Math.floor(r.height / 2);
  const x = r.x + Math.max(0, Math.floor((r.width - chip.length - 1 - label.length) / 2));
  if (look.mono) {
    view.text(x, y, chip, { attrs: Attr.Bold });
    view.text(x + chip.length + 1, y, label, hovered ? { attrs: Attr.Inverse } : {}, r.x + r.width - x - chip.length - 1);
    return;
  }
  const face = hovered ? p.hover : p.key;
  // As wide as its words: the whole slot takes the click.
  const width = Math.min(r.width, chip.length + 1 + label.length + (r.height >= 3 ? 6 : 2));
  view.fill({ x: r.x + Math.floor((r.width - width) / 2), y: r.y, width, height: r.height }, { bg: face });
  view.text(x, y, chip, { fg: p.chipText, bg: p.chip, attrs: Attr.Bold });
  view.text(x + chip.length + 1, y, label, { fg: hovered ? p.hoverText : p.keyText, bg: face }, r.x + r.width - x - chip.length - 1);
}

// ─── Title card ──────────────────────────────────────────────────────────────────────────────────

let cardMemo: HmGame | undefined;

/** A round in full flight for the title card: most of a word found, two balloons gone. */
function cardState(): HmGame {
  if (cardMemo !== undefined) return cardMemo;
  const st = initHm(7, { mode: 'attract' });
  stepHm(st, [{ player: setterOf(st), input: { kind: 'pick', index: 0 } }]);
  const letters = [...new Set(st.secret)];
  for (const letter of letters.slice(0, Math.max(1, letters.length - 2))) stepHm(st, [{ player: st.guesser, input: { kind: 'guess', letter } }]);
  for (const letter of 'qzxjvk') {
    if (st.wrong.length >= 2) break;
    if (!st.secret.includes(letter)) stepHm(st, [{ player: st.guesser, input: { kind: 'guess', letter } }]);
  }
  for (let i = 0; i < 90; i++) stepHm(st, []);
  drainHm(st);
  cardMemo = st;
  return st;
}

/** `GameModule.titleCard`: the balloon ride mid-round under the game's name. */
export function drawHmTitleCard(view: Surface, ctx: DrawCtx): void {
  renderHm(cardState(), view, { ...ctx, mode: 'attract', player: 0, chrome: false });
  const title = 'HANGMAN';
  if (view.width < title.length + 2 || view.height < 3) return;
  const look = lookFor(view, ctx);
  const x = Math.max(0, Math.floor((view.width - title.length - 2) / 2));
  const accent: Color = ctx.theme.accent.primary;
  const fg = legibleOn(ctx.theme.text.onAccent, accent, MIN_TEXT_CONTRAST, [look.pal.black, look.pal.white]);
  view.text(x, 0, ` ${title} `, look.mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg, bg: accent, attrs: Attr.Bold });
}
