/**
 * The duck shop, a page of My Duck: the duck stands there and tries on whatever is lit, beside one
 * shelf for every place it can wear something. Enter buys, puts on or takes off. Coins are earned by
 * playing; there is nothing else to pay with, and nothing to wait for.
 */

import { useState, type ReactElement } from 'react';

import type { ActionId, Size } from '../../../engine/contracts/index.js';
import { wearColors, wearIcon } from '../../../engine/util/index.js';
import type { ColorRef } from '../../contracts/index.js';
import { Box, Canvas, Column, Spacer, Text, h, useGlyphTier, usePictures, useTheme, useUiEnv, type DrawPicture } from '../../../tui/index.js';
import { blend, drawSprite, spriteWidth, type PixelPainter, type Sprite } from '../../../tui/pixel/index.js';
import { coinsText, lookOf, type DuckView, type DuckWear, type ShopThing, type WearSlot } from '../duck.js';
import { SETTINGS_KEYMAP } from '../keymaps.js';
import { drawDuck, idlePose, lookKey } from '../scene/ducks.js';
import { useAutoFocus, useHubUi, useRemembered } from '../ui/context.js';
import { BigText, CardList, PondBackdrop, Screen, useArrows, wheelStep, type Hint } from '../ui/kit.js';
import { useGlide, useSequence } from '../ui/motion.js';
import { Words } from '../ui/words.js';

/** The shelves, from the head down. */
const PLACES: readonly { readonly slot: WearSlot; readonly label: string }[] = [
  { slot: 'head', label: 'Head' },
  { slot: 'eyes', label: 'Eyes' },
  { slot: 'neck', label: 'Neck' },
  { slot: 'body', label: 'Body' },
];

/** A thing on a shelf (cells): five rows of picture, one of words. */
const TILE = { width: 13, rows: 6, step: 14 };
/** How long a new thing is celebrated, and the hop into one that was there already. */
const NEW_MS = 1_000;
const HOP_MS = 360;

// ─── What is lit, and what Enter does with it ────────────────────────────────────────────────────

/** Whose is it? */
type Standing = 'on' | 'yours' | 'for-sale' | 'too-dear';

const standingOf = (duck: DuckView, item: ShopThing): Standing => (duck.wear[item.slot] === item.id ? 'on' : duck.owned.includes(item.id) ? 'yours' : duck.coins >= item.price ? 'for-sale' : 'too-dear');

/** What Enter does, as its key says it. */
const DOES: Readonly<Record<Standing, string | undefined>> = { on: 'Take off', yours: 'Put on', 'for-sale': 'Buy', 'too-dear': undefined };

/** One line about a thing and the purse. */
function standingLine(duck: DuckView, item: ShopThing): string {
  switch (standingOf(duck, item)) {
    case 'on':
      return 'Wearing it';
    case 'yours':
      return 'Yours';
    case 'for-sale':
      return coinsText(item.price);
    case 'too-dear':
      return `${coinsText(item.price)}, ${(item.price - duck.coins).toLocaleString('en-US')} more to go`;
  }
}

interface Shelves {
  /** The lit place, and the lit thing on every shelf. */
  readonly place: number;
  readonly at: readonly number[];
  readonly things: readonly (readonly ShopThing[])[];
  readonly lit: ShopThing | undefined;
  readonly standing: Standing | undefined;
  /** What the duck has on in front of the mirror. */
  readonly tries: DuckWear;
  /** Counts the times something was bought, put on or refused, and the last of them. */
  readonly done: { readonly n: number; readonly what: 'bought' | 'changed' | 'short' };
  /** Lights a thing; false when there is none. */
  light(place: number, index: number): boolean;
  /** Enter. */
  press(): void;
}

function useShelves(duck: DuckView): Shelves {
  const ui = useHubUi();
  const things = PLACES.map((p) => duck.shop.filter((x) => x.slot === p.slot));
  const [place, setPlace] = useRemembered<number>('shop.place', 0);
  const [at, setAt] = useRemembered<readonly number[]>('shop.at', PLACES.map(() => 0));
  // Just taken off: the duck shows itself without it until another thing is lit.
  const [off, setOff] = useState(false);
  const [done, setDone] = useState<Shelves['done']>({ n: 0, what: 'changed' });
  const lit = things[place]?.[at[place] ?? 0];
  const standing = lit !== undefined ? standingOf(duck, lit) : undefined;
  return {
    place,
    at,
    things,
    lit,
    standing,
    tries: lit === undefined || off ? duck.wear : { ...duck.wear, [lit.slot]: lit.id },
    done,
    light(p, i) {
      if (things[p]?.[i] === undefined) return false;
      if (p === place && i === at[p]) return true;
      ui.cue('nav.move');
      setOff(false);
      setPlace(p);
      setAt(at.map((x, k) => (k === p ? i : x)));
      return true;
    },
    press() {
      if (lit === undefined) return;
      let what: Shelves['done']['what'] = 'changed';
      if (standing === 'too-dear') what = 'short';
      else if (standing === 'for-sale') what = ui.duck.buy(lit.id) ? 'bought' : 'short';
      else ui.duck.wear(lit.slot, standing === 'on' ? undefined : lit.id);
      ui.cue(what === 'bought' ? 'progress.unlock' : what === 'short' ? 'duck.quack' : 'ui.toggle');
      setOff(standing === 'on');
      setDone({ n: done.n + 1, what });
    },
  };
}

// ─── The page ────────────────────────────────────────────────────────────────────────────────────

export function ShopPage(props: { readonly duck: DuckView }): ReactElement {
  const shelves = useShelves(props.duck);
  return h(usePictures() ? PictureShop : TextShop, { duck: props.duck, shelves });
}

interface ShopProps {
  readonly duck: DuckView;
  readonly shelves: Shelves;
}

function useShopHints(shelves: Shelves, along: { readonly thing: string; readonly place: string }): readonly Hint[] {
  const arrows = useArrows();
  const does = shelves.standing !== undefined ? DOES[shelves.standing] : undefined;
  return [
    { chip: along.thing, label: 'Choose' },
    { chip: along.place, label: 'Category' },
    ...(does !== undefined ? [{ chip: arrows.enter, label: does, onPress: () => shelves.press() }] : []),
    { chip: 'Esc', label: 'Back', action: 'nav.back' },
  ];
}

/** `● 45 coins`, counting to what is there. */
export function Purse(props: { readonly coins: number; readonly fg?: ColorRef }): ReactElement {
  const tier = useGlyphTier();
  const n = Math.round(useGlide(props.coins, 700));
  return h(Box, { height: 1, columnGap: 1, flexShrink: 0 }, h(Text, { fg: 'accent.primary', bold: true }, tier >= 1 ? '●' : 'o'), h(Text, { bold: true, fg: props.fg ?? 'text.primary', wrap: 'clip' }, coinsText(n)));
}

// ─── With pictures ───────────────────────────────────────────────────────────────────────────────

export interface ShopLayout {
  /** The shelves stand beside the duck (one with a name each); else one lies under it. */
  readonly beside: boolean;
  /** The duck: its middle and its feet (pixels), how large. */
  readonly duck: { readonly x: number; readonly floor: number; readonly scale: 1 | 2 };
  /** The shelves: their box in cells, how many are on screen, and the rows from one to the next. */
  readonly shelf: { readonly left: number; readonly top: number; readonly width: number; readonly height: number; readonly count: number; readonly step: number };
  /** Rows and columns of the words. */
  readonly title: { readonly left: number; readonly top: number; readonly width: number; readonly rows: number };
  readonly about: { readonly left: number; readonly top: number; readonly width: number };
}

/** Rows of the tabs: a screen's own rows begin under them, its picture behind them. */
const TABS = 1;

/** Pixels the duck takes on its stand, with the tallest hat, at scale 1. */
const STANDS = 24;

/** Where the shop puts things (`width × height`: the whole window, tabs and keys included). */
export function shopLayout({ width, height }: Size): ShopLayout {
  // The first row has the tabs, the last one the keys.
  if (width >= 100 && height >= 24) {
    const scale = width >= 120 && height >= 36 ? 2 : 1;
    const left = scale === 2 ? 64 + Math.min(10, Math.floor((width - 120) / 5)) : 38;
    const room = height - 3;
    const count = Math.min(PLACES.length, Math.floor((room + 1) / 8));
    const step = Math.min(10, Math.floor((room + 1) / count));
    const tall = count * step - 1;
    const about = height - 5;
    const big = height >= 44;
    return {
      beside: true,
      duck: { x: scale === 2 ? (left >> 1) + 3 : left >> 1, floor: (about - 1) * 2, scale },
      shelf: { left, top: 2 + ((room - tall) >> 1), width: width - left - 2, height: tall, count, step },
      title: { left: 0, top: big ? 3 : 1, width: left, rows: big ? 8 : 4 },
      about: { left: 0, top: about, width: left },
    };
  }
  const step = TILE.rows + 1;
  const count = Math.max(1, Math.min(PLACES.length, Math.floor((height - 2 - STANDS / 2 + 1) / step)));
  const tall = count * step - 1;
  const top = height - 1 - tall;
  const side = 34;
  return {
    beside: false,
    duck: { x: 17, floor: top * 2, scale: 1 },
    shelf: { left: 1, top, width: width - 2, height: tall, count, step },
    title: { left: side, top: 1, width: width - side - 1, rows: top >= 16 ? 4 : 1 },
    about: { left: side, top: top >= 16 ? 9 : 6, width: width - side - 1 },
  };
}

/** The first pixel column a shelf shows: the lit thing is in the middle, but no shelf ends inside the window. */
export function shelfOffset(at: number, count: number, width: number): number {
  return Math.max(0, Math.min(count * TILE.step - 1 - width, at * TILE.step - ((width - TILE.width) >> 1)));
}

const SPARK: Sprite = ['..x..', '..x..', 'xxxxx', '..x..', '..x..'];
const GLINT: Sprite = ['.x.', 'xxx', '.x.'];

function PictureShop(props: ShopProps): ReactElement {
  const { duck, shelves } = props;
  const ui = useHubUi();
  const theme = useTheme();
  const arrows = useArrows();
  const l = shopLayout(ui.size);
  const { lit, done } = shelves;
  const party = useSequence(done.n, done.what === 'bought' ? NEW_MS : HOP_MS);
  const isNew = done.n > 0 && done.what === 'bought' && party < NEW_MS;
  const hops = done.n > 0 && done.what === 'changed' && party < HOP_MS;
  const refused = done.n > 0 && done.what === 'short' && party < HOP_MS;
  const look = { ...lookOf(duck), wear: shelves.tries };
  const hints = useShopHints(shelves, { thing: arrows.side, place: arrows.updown });

  const over: DrawPicture = (p, ctx) => {
    const { x, floor, scale } = l.duck;
    drawStand(p, theme, x, floor, scale);
    const jump = isNew ? Math.abs(Math.sin((party / NEW_MS) * Math.PI * 3)) * 3 * (1 - party / NEW_MS) : hops ? Math.sin((party / HOP_MS) * Math.PI) * 2 : 0;
    const pose = isNew ? (Math.floor(party / 130) % 2 === 0 ? 'flap' : 'quack') : refused ? 'quack' : ctx.reducedMotion ? 'idle' : idlePose(ctx.t);
    const box = drawDuck(p, theme, { ...look, x, y: floor - Math.round(jump * scale), scale, pose });
    if (isNew) drawSparks(p, theme.accent.primary, theme.text.primary, x, floor - 10 * scale, box.width / 2 + 2, party / NEW_MS);
  };

  const words = h(
    Words,
    { ...(l.beside ? { align: 'center' as const } : {}), maxWidth: l.about.width },
    ...(lit === undefined
      ? []
      : [
          h(Text, { key: 'name', bold: true, fg: 'text.primary', wrap: 'truncate' }, lit.label),
          h(Text, { key: 'line', fg: 'text.secondary', wrap: 'wrap', maxWidth: l.about.width - 2 }, lit.line),
          h(Text, { key: 'coins', bold: true, fg: refused ? 'text.primary' : shelves.standing === 'too-dear' ? 'text.secondary' : 'accent.primary', wrap: 'truncate' }, standingLine(duck, lit)),
        ]),
  );
  return h(
    Screen,
    { backdrop: h(PondBackdrop, { dim: 0.3, horizon: 0.4, pan: 30, over, fps: 8, rev: `${lookKey(look)}/${party}/${done.n}` }), hints },
    h(
      Column,
      { position: 'absolute', left: l.title.left, top: l.title.top - TABS, width: l.title.width, alignItems: l.beside ? 'center' : 'flex-start' },
      h(BigText, { text: 'Shop', width: l.title.width - (l.beside ? 0 : 1), rows: l.title.rows, align: l.beside ? 'center' : 'left', maxScale: l.title.rows >= 8 ? 2 : 1 }),
      h(Words, l.beside ? { align: 'center' } : null, h(Purse, { coins: duck.coins })),
      l.beside ? null : h(Box, { height: 1 }),
      l.beside ? null : h(Words, null, h(Box, { height: 1, columnGap: 2 }, ...PLACES.map((s, i) => h(Text, { key: s.slot, bold: i === shelves.place, fg: i === shelves.place ? 'accent.primary' : 'text.muted', onClick: () => void shelves.light(i, shelves.at[i] ?? 0) }, s.label)))),
    ),
    h(Column, { position: 'absolute', left: l.about.left, top: l.about.top - TABS, width: l.about.width, alignItems: l.beside ? 'center' : 'flex-start' }, words),
    h(Box, { position: 'absolute', left: l.shelf.left, top: l.shelf.top - TABS, width: l.shelf.width, height: l.shelf.height }, h(ShelfBox, { ...props, layout: l })),
  );
}

/** What the duck stands on: a low round table. */
function drawStand(p: PixelPainter, theme: ReturnType<typeof useTheme>, x: number, floor: number, scale: number): void {
  const w = 29 * scale;
  const face = blend(theme.surface.overlay, theme.accent.primary, 0.3);
  p.roundRect(x - w / 2, floor, w, 2 * scale, scale, theme.surface.scrim, 0.35);
  p.roundRect(x - w / 2, floor - scale, w, 2 * scale, scale, blend(face, theme.surface.scrim, 0.35));
  p.roundRect(x - w / 2, floor - scale, w, scale, scale === 2 ? 1 : 0, face);
}

/** Stars that fly up around the duck. */
function drawSparks(p: PixelPainter, hot: number, light: number, x: number, y: number, reach: number, k: number): void {
  for (let i = 0; i < 9; i++) {
    const t = k * 1.25 - (i % 3) * 0.1;
    if (t <= 0 || t >= 1) continue;
    const a = Math.PI * (1.08 - (i / 8) * 1.16);
    const r = reach * (0.55 + 0.6 * (1 - (1 - t) ** 2));
    const s = i % 2 === 0 ? SPARK : GLINT;
    drawSprite(p, s, { x: i % 3 === 0 ? light : hot }, Math.round(x + Math.cos(a) * r - spriteWidth(s) / 2), Math.round(y - Math.sin(a) * r * 0.75 - s.length / 2), { alpha: 1 - t * t });
  }
}

function ShelfBox(props: ShopProps & { readonly layout: ShopLayout }): ReactElement {
  const { duck, shelves } = props;
  const { shelf, beside } = props.layout;
  const theme = useTheme();
  const tier = useGlyphTier();
  const env = useUiEnv();
  const auto = useAutoFocus('shop.shelf', true);
  const { place, at, things } = shelves;
  const offsets = things.map((list, i) => useGlide(shelfOffset(at[i] ?? 0, list.length, shelf.width), 200));
  const first = Math.max(0, Math.min(PLACES.length - shelf.count, place - (shelf.count >> 1)));
  const top = useGlide(first, 200);
  const ring = { x: useGlide(at[place] ?? 0, 160), y: useGlide(place, 160) };
  const head = beside ? 1 : 0;
  /** The first row of a shelf's things. */
  const rowOf = (i: number): number => Math.round((i - top) * shelf.step) + head;
  const step = (by: 1 | -1): void => void shelves.light(place, (at[place] ?? 0) + by);
  const onAction = (a: ActionId): boolean => {
    const i = at[place] ?? 0;
    if (a === 'nav.left' || a === 'nav.right') return shelves.light(place, i + (a === 'nav.left' ? -1 : 1)) || true;
    // Over the first shelf are the tabs.
    if (a === 'nav.up') return place > 0 && shelves.light(place - 1, at[place - 1] ?? 0);
    if (a === 'nav.down') return place < PLACES.length - 1 && shelves.light(place + 1, at[place + 1] ?? 0);
    if (a === 'nav.first' || a === 'nav.last') return shelves.light(place, a === 'nav.first' ? 0 : things[place]!.length - 1);
    if (a !== 'nav.confirm') return false;
    shelves.press();
    return true;
  };
  const draw: DrawPicture = (p) => {
    const faceH = TILE.rows * 2;
    things.forEach((list, s) => {
      const y = rowOf(s) * 2;
      if (y + faceH < 0 || y > p.height) return;
      list.forEach((item, i) => {
        const x = Math.round(i * TILE.step - offsets[s]!);
        if (x + TILE.width < 0 || x > p.width) return;
        const st = standingOf(duck, item);
        // What the duck owns has an edge. The ground stays the same: every thing was made to be seen on it.
        const edge = st === 'on' ? blend(theme.surface.overlay, theme.accent.primary, 0.5) : st === 'yours' ? blend(theme.surface.overlay, theme.text.primary, 0.12) : undefined;
        p.roundRect(x, y, TILE.width, faceH, 2, edge ?? theme.surface.sunken, edge === undefined ? 0.85 : 1);
        // Open at the bottom: the words are there.
        if (edge !== undefined) p.rect(x + 1, y + 1, TILE.width - 2, faceH - 1, theme.surface.sunken);
      });
    });
    const s = Math.round(ring.y);
    const x = Math.round(ring.x * TILE.step - offsets[s]!);
    const y = Math.round((ring.y - top) * shelf.step + head) * 2;
    p.roundRect(x, y, TILE.width, faceH, 2, theme.accent.primary);
    p.roundRect(x + 1, y + 1, TILE.width - 2, faceH - 3, 1, theme.surface.sunken);
    things.forEach((list, k) => {
      const ty = rowOf(k) * 2;
      if (ty + faceH < 0 || ty > p.height) return;
      list.forEach((item, i) => {
        const tx = Math.round(i * TILE.step - offsets[k]!);
        if (tx + TILE.width < 0 || tx > p.width) return;
        const icon = wearIcon(item.id);
        if (icon.length > 0) drawSprite(p, icon, wearColors(theme, { [item.slot]: item.id }, theme.surface.sunken, 2), tx + ((TILE.width - spriteWidth(icon)) >> 1), ty + ((10 - icon.length + 1) >> 1));
      });
    });
  };
  const words = (item: ShopThing, lit: boolean): ReactElement => {
    const st = standingOf(duck, item);
    // The lit one's words are on the ring itself.
    const fg = (own: ColorRef): ColorRef => (lit ? 'text.onAccent' : own);
    if (st === 'on') return h(Text, { bold: true, fg: fg('accent.primary') }, `${tier >= 1 ? '✓' : '*'} wearing`);
    if (st === 'yours') return h(Text, { bold: lit, fg: fg('text.primary') }, 'yours');
    return h(Box, { height: 1, columnGap: 1 }, h(Text, { fg: fg(st === 'too-dear' ? 'text.muted' : 'accent.primary') }, tier >= 1 ? '●' : 'o'), h(Text, { bold: lit, fg: fg(st === 'too-dear' ? 'text.muted' : 'text.primary') }, String(item.price)));
  };
  const marks = things.flat().map((x) => standingOf(duck, x)[0]).join('');
  return h(
    Box,
    { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, overflow: 'hidden', focusable: true, ...auto, focusId: 'shop.shelf', focusStyle: {}, keymap: SETTINGS_KEYMAP, onAction, onWheel: (ev) => wheelStep(ev, 'row', step) },
    h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, draw, rev: `${offsets.join()}/${top}/${ring.x}/${ring.y}/${marks}/${theme.surface.sunken}` }),
    ...things.flatMap((list, s) => {
      const y = rowOf(s);
      if (y < 0 || y + TILE.rows > shelf.height) return [];
      const name = PLACES[s]!;
      return [
        beside ? h(Box, { key: `${name.slot}.name`, position: 'absolute', left: 0, top: y - 1, height: 1 }, h(Words, null, h(Text, { bold: true, fg: s === place ? 'accent.primary' : 'text.secondary' }, name.label))) : null,
        ...list.map((item, i) => {
          const x = Math.round(i * TILE.step - offsets[s]!);
          if (x + TILE.width <= 0 || x >= shelf.width) return null;
          const lit = s === place && i === at[s];
          return h(
            Box,
            { key: item.id, position: 'absolute', left: x, top: y, width: TILE.width, height: TILE.rows, onClick: () => (env.focus('shop.shelf'), lit ? shelves.press() : void shelves.light(s, i)) },
            h(Box, { position: 'absolute', left: 0, right: 0, top: TILE.rows - 1, height: 1, justifyContent: 'center' }, words(item, lit)),
          );
        }),
      ];
    }),
  );
}

// ─── Without pictures ────────────────────────────────────────────────────────────────────────────

/** The same in words: one shelf at a time as a list, the places over it. */
function TextShop(props: ShopProps): ReactElement {
  const { duck, shelves } = props;
  const { size } = useHubUi();
  const arrows = useArrows();
  const { place, at, things, lit } = shelves;
  const width = Math.min(56, size.width - 6);
  const list = things[place] ?? [];
  const worn = PLACES.flatMap(({ slot }) => duck.shop.filter((x) => x.id === duck.wear[slot]).map((x) => x.label));
  const onAction = (a: ActionId): boolean => {
    if (a !== 'nav.left' && a !== 'nav.right') return false;
    const to = place + (a === 'nav.left' ? -1 : 1);
    if (to >= 0 && to < PLACES.length) shelves.light(to, at[to] ?? 0);
    return true;
  };
  const state = (item: ShopThing): string => {
    const st = standingOf(duck, item);
    return st === 'on' ? 'wearing' : st === 'yours' ? 'yours' : coinsText(item.price);
  };
  return h(
    Screen,
    { backdrop: h(PondBackdrop, { dim: 0.3 }), hints: useShopHints(shelves, { thing: arrows.updown, place: arrows.side }) },
    h(
      Column,
      { flexGrow: 1, alignItems: 'center', overflow: 'hidden' },
      h(Box, { height: 1, flexShrink: 0 }),
      h(Box, { width, height: 1, flexShrink: 0 }, h(Text, { bold: true, fg: 'text.primary' }, 'Shop'), h(Spacer, null), h(Purse, { coins: duck.coins })),
      h(Text, { fg: 'text.muted', wrap: 'truncate', width }, worn.length === 0 ? `${duck.name} wears nothing.` : `${duck.name} wears: ${worn.join(', ')}`),
      h(Box, { height: 1, flexShrink: 0 }),
      h(Box, { width, height: 1, flexShrink: 0, columnGap: 1 }, ...PLACES.map((s, i) => h(Box, { key: s.slot, height: 1, onClick: () => void shelves.light(i, at[i] ?? 0) }, h(Text, { bold: i === place, fg: i === place ? 'accent.primary' : 'text.muted' }, i === place ? `[${s.label}]` : ` ${s.label} `)))),
      h(CardList<ShopThing>, {
        items: list,
        selected: at[place] ?? 0,
        getKey: (x) => x.id,
        onSelect: (i) => void shelves.light(place, i),
        onActivate: () => shelves.press(),
        width,
        rows: Math.max(3, size.height - 11),
        rowHeight: 1,
        focusId: 'shop.shelf',
        autoFocus: true,
        keymap: SETTINGS_KEYMAP,
        onAction,
        render: (item, row) => [h(Text, { key: 'l', fg: row.fg, bold: row.selected, wrap: 'truncate' }, item.label), h(Spacer, { key: 's' }), h(Text, { key: 'p', fg: row.muted, wrap: 'clip', flexShrink: 0 }, state(item))],
      }),
      h(Box, { height: 1, flexShrink: 0 }),
      lit === undefined ? null : h(Text, { fg: 'text.secondary', wrap: 'truncate', width }, lit.line),
      lit === undefined ? null : h(Text, { bold: true, fg: 'text.primary', wrap: 'truncate', width }, standingLine(duck, lit)),
    ),
  );
}
