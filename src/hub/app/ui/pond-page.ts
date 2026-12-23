/**
 * A page that asks one thing: a big title, one line, ducks on the water in the middle, and what can
 * be done under them. The Friends pages are made of it, the table included.
 */

import { useRef, type ReactElement, type ReactNode } from 'react';

import type { ActionId, Color, DuckWear, Keymap, Size } from '../../../engine/contracts/index.js';
import type { ColorRef } from '../../contracts/index.js';
import { Box, Column, Text, h, useGlyphTier, usePictures, useTheme, useUiEnv, type DrawPicture } from '../../../tui/index.js';
import { drawSprite, easeOut, type PixelPainter, type Sprite } from '../../../tui/pixel/index.js';
import { swimmer, useDuck, type DuckStageId } from '../duck.js';
import { drawDuck, duckHeight, fitting, idlePose, lookKey, type DuckLook } from '../scene/ducks.js';
import { drawRipple } from '../scene/pond.js';
import type { PondPalette } from '../scene/palette.js';
import { pickBy } from '../scene/rivals.js';
import { useAutoFocus, useHubUi } from './context.js';
import { BigText, HintRow, PondBackdrop, usePondPalette, type Hint } from './kit.js';
import { useSequence } from './motion.js';
import { Words } from './words.js';

/** A place on the water: a duck, or a free one. */
export interface PondSeat {
  readonly key: string;
  readonly name?: string;
  readonly note?: string;
  readonly noteTone?: ColorRef;
  readonly breed?: string;
  readonly stage?: DuckStageId;
  readonly wear?: DuckWear;
  /** Nobody sits here yet: a lily pad waits. */
  readonly empty?: boolean;
  /** Not answering, or not here: the duck fades. */
  readonly away?: boolean;
  /** A tick over its head. */
  readonly ready?: boolean;
  /** Looks left. */
  readonly flip?: boolean;
}

const BREEDS = ['call', 'pekin', 'mallard', 'rouen', 'khaki-campbell', 'cayuga', 'indian-runner', 'muscovy', 'swedish-blue'] as const;

/** A friend's duck: the name picks its breed, so it is the same bird everywhere. */
export const breedOf = (name: string): string => BREEDS[pickBy(name, BREEDS.length)]!;

/** The player's own duck on the water. */
export function useMySeat(name?: string): PondSeat {
  const ui = useHubUi();
  return { key: 'me', ...swimmer(useDuck(ui.duck)), ...(name !== undefined ? { name } : {}) };
}

/** What the duck on a seat looks like. */
export function seatLook(s: PondSeat): DuckLook {
  return { stage: s.stage ?? 'grown', ...(s.breed !== undefined ? { breed: s.breed } : {}), ...(s.wear !== undefined ? { wear: s.wear } : {}) };
}

/** Pixels of a grown duck. */
export const DUCK = { width: 30, height: 16 };

/** The height the ducks of a page need: a grown one's, or that of the tallest hat. */
export const seatsHeight = (seats: readonly PondSeat[]): number => Math.max(DUCK.height, ...seats.filter((s) => s.empty !== true).map((s) => duckHeight(seatLook(s))));

const TICK: Sprite = ['......xx', '.....xx.', 'x...xx..', 'xx.xx...', '.xxx....', '..x.....'];

export interface PondPageLayout {
  readonly big: boolean;
  /** Rows above the title, the title's own. */
  readonly top: number;
  readonly titleRows: number;
  /** The waterline the ducks sit on (pixels) and how large they are; undefined: no room for them. */
  readonly floor: number;
  readonly scale: 1 | 2 | undefined;
  /** The middle of each duck (cells). */
  readonly at: readonly number[];
  /** First row of the names under them. */
  readonly labelTop: number;
}

/**
 * Where a page puts things. `foot`: rows of the controls; `count`: ducks; `labels`: rows of words under
 * each; `tall`: pixels the tallest needs with its hat on (`seatsHeight`). For a hat the title gets
 * smaller, then the ducks; where it still does not fit, `drawSeat` leaves it off.
 */
export function pondPageLayout(size: Size, o: { readonly foot: number; readonly count: number; readonly labels: number; readonly lines: number; readonly tall?: number }): PondPageLayout {
  const { width, height } = size;
  const big = height >= 36 && width >= 100;
  const full = big ? 8 : height >= 22 ? 4 : 1;
  const top = big ? 2 : height >= 26 ? 1 : 0;
  // The keys, a row of air over them, the controls, a row of air, the names.
  const labelTop = height - 1 - 1 - o.foot - 1 - o.labels;
  const roomFor = (rows: number): number => (labelTop - (1 + top + rows + o.lines)) * 2 - 2;
  const wide = o.count === 0 ? width : (width - 4) / o.count;
  const bare = roomFor(full) >= DUCK.height * 2 + 4 && wide >= DUCK.width * 2 && big ? 2 : roomFor(full) >= DUCK.height ? 1 : undefined;
  const tall = o.tall ?? DUCK.height;
  const fits = (rows: number, k: number): boolean => roomFor(rows) >= tall * k + (k === 2 ? 4 : 0);
  const small = full > 4 ? 4 : 1;
  const choices = ([[full, 2], [small, 2], [full, 1], [small, 1]] as const).filter(([, k]) => bare !== undefined && k <= bare);
  const [titleRows, scale] = choices.find(([rows, k]) => fits(rows, k)) ?? [full, bare];
  const room = roomFor(titleRows);
  // Ducks rest low in what is free, but not far under the title in a tall window.
  const slack = Math.max(0, room - Math.min(tall, room / (scale ?? 1)) * (scale ?? 1));
  const floor = labelTop * 2 - 2 - Math.round(slack * 0.2);
  const step = Math.min(wide, DUCK.width * (scale ?? 1) + (scale === 2 ? 14 : 8));
  const at = Array.from({ length: o.count }, (_, i) => Math.round(width / 2 + (i - (o.count - 1) / 2) * step));
  return { big, top, titleRows, floor, scale, at, labelTop: Math.min(labelTop, Math.ceil(floor / 2) + 1) };
}

/** Draws a seat with its middle at `x` on the waterline `y`. Nothing goes above the `ceiling`: the tick stays away then, and the hat. */
export function drawSeat(p: PixelPainter, theme: { readonly colors: Parameters<typeof drawDuck>[1]; readonly pond: PondPalette; readonly tick: Color }, s: PondSeat, o: { readonly x: number; readonly y: number; readonly scale: number; readonly t: number; readonly still: boolean; readonly index: number; readonly enter: number; readonly ceiling?: number }): void {
  const { x, scale } = o;
  if (s.empty === true) {
    const r = 9 * scale;
    const y = o.y - 2 * scale;
    p.ellipse(x, y - 1, r + 1, 2.6 * scale, theme.pond.padDark);
    p.ellipse(x, y - 2, r, 2.2 * scale, theme.pond.pad);
    p.poly([[x, y - 2], [x + r, y - 2 - 1.6 * scale], [x + r + 1, y - 1]], theme.pond.water[1] ?? theme.pond.padDark);
    p.rect(x - r * 0.55, y - 2 - 2 * scale, 2 * scale, 2 * scale, theme.pond.flower);
    p.rect(x - r * 0.55 - scale, y - 2 - scale, 4 * scale, scale, theme.pond.flower, 0.8);
    return;
  }
  const { y } = o;
  const slide = Math.round((1 - easeOut(o.enter)) * 46 * (s.flip === true ? 1 : -1));
  const cx = x + slide;
  const bob = !o.still && Math.sin(o.t / 900 + o.index * 1.9) > 0.6 ? 1 : 0;
  if (!o.still && s.away !== true) drawRipple(p, theme.pond, cx, y - 1, ((o.t + o.index * 900) % 2800) / 2800, 20 * scale);
  const pose = o.still || s.away === true ? (s.away === true ? 'blink' : 'idle') : idlePose(o.t, o.index * 3.7);
  const look = seatLook(s);
  const box = drawDuck(p, theme.colors, { ...(o.ceiling !== undefined ? fitting(look, (y - o.ceiling) / scale) : look), x: cx, y: y + bob, scale, swim: true, pose, ...(s.flip === true ? { flip: true } : {}), alpha: s.away === true ? 0.4 : 1 });
  if (s.ready === true && box.y - 8 >= (o.ceiling ?? 0)) drawSprite(p, TICK, { x: theme.tick }, cx + (s.flip === true ? -10 : 2) * scale + (scale - 1) * 4, box.y - 8);
}

/** The ducks of a page, as something to draw over the pond. New ones swim in. */
export function useSeats(seats: readonly PondSeat[], l: Pick<PondPageLayout, 'floor' | 'scale' | 'at'>, ceiling: number): { readonly over: DrawPicture; readonly rev: string } {
  const theme = useTheme();
  const pond = usePondPalette();
  const here = seats.filter((s) => s.empty !== true).map((s) => s.key).join();
  const enter = useSequence(here, 700) / 700;
  // Who was here before the last change stays put; the others swim in.
  const was = useRef<{ readonly now: string; readonly before: readonly string[] }>({ now: '', before: [] });
  if (was.current.now !== here) was.current = { now: here, before: was.current.now === '' ? [] : was.current.now.split(',') };
  const { before } = was.current;
  const over: DrawPicture = (p, ctx) => {
    if (l.scale === undefined) return;
    seats.forEach((s, i) => drawSeat(p, { colors: theme, pond, tick: theme.status.success }, s, { x: l.at[i]!, y: l.floor, scale: l.scale!, t: ctx.t, still: ctx.reducedMotion, index: i, enter: before.includes(s.key) ? 1 : enter, ceiling }));
  };
  return { over, rev: `${enter}/${l.floor}/${seats.map((s) => `${s.key}${lookKey(seatLook(s))}${s.away === true}${s.ready === true}${s.empty === true}`).join()}` };
}

export interface PondPageProps {
  readonly title: string;
  readonly color?: ColorRef;
  /** One line under the title. */
  readonly line?: string;
  readonly tone?: ColorRef;
  readonly hints: readonly Hint[];
  readonly seats?: readonly PondSeat[];
  /** Rows the controls take. */
  readonly foot: number;
  /** Drawn over the ducks. */
  readonly extra?: DrawPicture;
  readonly extraRev?: string | number;
  readonly keymap?: Keymap;
  readonly onAction?: (action: ActionId) => boolean;
  /** Nothing to press here: the page itself takes the focus, so its keys work. */
  readonly quiet?: boolean;
  readonly children?: ReactNode;
}

export function PondPage(props: PondPageProps): ReactElement {
  const { size } = useHubUi();
  const pictures = usePictures();
  const tier = useGlyphTier();
  const quiet = useAutoFocus('pond.page', props.quiet);
  const seats = props.seats ?? [];
  const labels = seats.some((s) => s.note !== undefined) ? 2 : seats.some((s) => s.name !== undefined) ? 1 : 0;
  // A sentence from the network code can be long: it wraps, and the ducks give way.
  const room = Math.min(76, size.width - 8);
  const lines = props.line === undefined ? 0 : Math.min(4, Math.ceil(props.line.length / (room - 6)));
  const l = pondPageLayout(size, { foot: props.foot, count: seats.length, labels, lines, tall: seatsHeight(seats) });
  const picture = useSeats(seats, l, (1 + l.top + l.titleRows + lines) * 2);
  const each = seats.length === 0 ? 0 : Math.max(8, Math.min(30, Math.floor((size.width - 4) / seats.length) - 1));
  const over: DrawPicture = (p, ctx) => {
    picture.over(p, ctx);
    props.extra?.(p, ctx);
  };
  return h(
    Column,
    { flexGrow: 1, overflow: 'hidden', ...(props.quiet === true ? { focusable: true, ...quiet, focusId: 'pond.page', focusStyle: {} } : {}), ...(props.keymap !== undefined ? { keymap: props.keymap } : {}), ...(props.onAction !== undefined ? { onAction: (a: ActionId) => props.onAction!(a) } : {}) },
    h(PondBackdrop, { dim: 0.2, horizon: Math.min(0.62, Math.max(0.3, (l.floor - DUCK.height * (l.scale ?? 1) * 0.5) / (size.height * 2))), pan: 8, over, rev: `${picture.rev}/${props.extraRev ?? ''}`, fps: 8 }),
    h(Box, { height: 1, flexShrink: 0 }),
    h(Box, { height: l.top, flexShrink: 0 }),
    h(
      Column,
      { alignItems: 'center', flexShrink: 0 },
      h(BigText, { text: props.title, width: size.width - 6, rows: l.titleRows, maxScale: l.big ? 2 : 1, color: props.color ?? 'accent.primary' }),
      props.line !== undefined && props.line !== '' ? h(Words, { align: 'center', maxWidth: room }, h(Text, { fg: props.tone ?? 'text.secondary', align: 'center', wrap: 'wrap', maxWidth: room - 2 }, props.line)) : null,
    ),
    ...seats.map((s, i) =>
      labels === 0
        ? null
        : h(
            Column,
            { key: s.key, position: 'absolute', left: Math.max(0, l.at[i]! - (each >> 1)), top: l.labelTop, width: each, alignItems: 'center' },
            h(SeatTag, { width: each, note: s.note, tone: s.noteTone }, h(Text, { bold: s.empty !== true, fg: s.empty === true || s.away === true ? 'text.muted' : 'text.primary', wrap: 'truncate' }, pictures || s.empty === true ? (s.name ?? '') : `${tier >= 1 ? (s.away === true ? '○' : '●') : s.away === true ? 'o' : '*'} ${s.name ?? ''}`)),
          ),
    ),
    h(Box, { flexGrow: 1 }),
    h(Column, { height: props.foot, flexShrink: 0, alignItems: 'center', justifyContent: 'flex-end' }, props.children),
    h(Box, { height: 1, flexShrink: 0 }),
    h(HintRow, { hints: props.hints }),
  );
}

/** Under a duck: its name, and a word about it. */
export function SeatTag(props: { readonly width: number; readonly note?: string | undefined; readonly tone?: ColorRef | undefined; readonly children?: ReactNode }): ReactElement {
  return h(Words, { align: 'center', maxWidth: props.width }, props.children, props.note !== undefined && props.note !== '' ? h(Text, { fg: props.tone ?? 'text.muted', wrap: 'truncate' }, props.note) : null);
}

/**
 * Controls side by side. ← and → step through them in order: left to itself, the arrow goes to the
 * control with the nearest centre, which for unequal buttons is often one in the next row. Past
 * either end the arrow is not taken, so it can leave the row.
 */
export function Row(props: { readonly ids: readonly string[]; readonly gap?: number; readonly width?: number; readonly children?: ReactNode }): ReactElement {
  const env = useUiEnv();
  const onAction = (action: ActionId): boolean => {
    const step = action === 'nav.right' ? 1 : action === 'nav.left' ? -1 : 0;
    const at = props.ids.indexOf(env.focusedId.get() ?? '');
    if (step === 0 || at < 0) return false;
    for (let i = at + step; i >= 0 && i < props.ids.length; i += step) if (env.focus(props.ids[i]!)) return true;
    return false;
  };
  return h(Box, { columnGap: props.gap ?? 1, flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', flexShrink: 0, onAction, ...(props.width !== undefined ? { width: props.width } : {}) }, props.children);
}
