/**
 * Home, the first page of the Games tab: the pond and one deck of sections to browse. The deck works
 * like a handheld's system carousel: the chosen section sits large in the middle, its neighbours
 * wait beside it, ←→ spins, Enter opens. No lists, no details: those live inside the sections.
 */

import { type ReactElement } from 'react';

import type { ActionId, Keymap } from '../../../engine/contracts/index.js';
import { defineKeymap } from '../../../engine/input/index.js';
import { CATEGORY_SHELVES, SHELF_LABELS, shelfGames, type ShelfId } from '../../contracts/index.js';
import { Box, Column, Text, h, useIsFocused, usePictures, useTheme, useUiEnv, type DrawPicture } from '../../../tui/index.js';
import { clamp01 } from '../../../tui/pixel/index.js';
import { swimmer, useDuck } from '../duck.js';
import { useLibrary, useServices } from '../hooks.js';
import { drawCard, sectionColor, type SectionArt } from '../scene/art.js';
import { drawDuck, hatRows, idlePose, lookKey } from '../scene/ducks.js';
import { drawRipple } from '../scene/pond.js';
import { useAutoFocus, useHubUi, useRemembered } from '../ui/context.js';
import { BigText, PondBackdrop, Screen, useArrows, usePondPalette, wheelStep } from '../ui/kit.js';
import { useGlide, useSequence } from '../ui/motion.js';

/** The deck: ←→ choose, Enter opens. */
export const HOME_KEYMAP: Keymap = defineKeymap({
  context: 'shell.home',
  parent: 'shell',
  actions: [
    { id: 'nav.right', label: 'Choose', description: 'Next section', group: 'nav', priority: 5, repeat: true, chip: { ascii: 'Lt/Rt', unicode: '←→' }, keys: ['right', 'l'] },
    { id: 'nav.left', label: 'Choose', description: 'Previous section', group: 'nav', priority: 6, repeat: true, hint: false, keys: ['left', 'h'] },
    { id: 'nav.confirm', label: 'Open', description: 'Open the section', group: 'primary', priority: 1, keys: ['enter', 'space'] },
  ],
});

/** One card of the deck. */
export interface DeckItem {
  readonly id: SectionArt;
  readonly label: string;
  readonly note: string;
}

const games = (n: number): string => `${n} ${n === 1 ? 'game' : 'games'}`;

/** What the deck holds: Continue and Favorites only when there is something in them. */
export function deckItems(entries: Parameters<typeof shelfGames>[0], ctx: Parameters<typeof shelfGames>[2]): DeckItem[] {
  const out: DeckItem[] = [];
  const saved = shelfGames(entries, 'continue', ctx);
  if (saved.length > 0) out.push({ id: 'continue', label: 'Continue', note: saved.length === 1 ? saved[0]!.info.title : `${saved.length} saved games` });
  for (const id of CATEGORY_SHELVES) {
    const n = shelfGames(entries, id, ctx).length;
    if (n > 0) out.push({ id, label: SHELF_LABELS[id], note: games(n) });
  }
  const favorites = shelfGames(entries, 'favorites', ctx).length;
  if (favorites > 0) out.push({ id: 'favorites', label: 'Favorites', note: games(favorites) });
  return out;
}

/** Where things go in a window (cells). */
export interface HomeLayout {
  readonly titleTop: number;
  readonly titleRows: number;
  readonly noteTop: number;
  readonly deckTop: number;
  /** The chosen card and its neighbours. */
  readonly big: { readonly w: number; readonly h: number };
  readonly small: { readonly w: number; readonly h: number };
  /** The row the water ends on: the keys are under it. */
  readonly floor: number;
  /** Rows of open water under the deck. */
  readonly water: number;
}

/** Where things go; a duck with a hat on (`hat` rows of it) gets that much more water, from the chosen card. */
export function homeLayout(width: number, height: number, hat = 0): HomeLayout {
  const roomy = height >= 36 && width >= 100;
  const floor = height - 2;
  const titleRows = roomy ? 8 : 4;
  const spare = floor - 1 - titleRows - 1;
  // The lit card's ring reaches a row above and below it.
  const bigH = roomy ? Math.min(20, Math.max(13, spare - 13)) - hat : Math.max(5, Math.min(12, spare - 3));
  const big = { w: Math.round(bigH * 2 * 1.28), h: bigH };
  const smallH = Math.max(5, Math.round(bigH * 0.62));
  const small = { w: Math.round(smallH * 2 * 1.28), h: smallH };
  const duckRows = roomy ? 11 + hat : 0;
  const slack = Math.max(0, spare - bigH - duckRows);
  const titleTop = 1 + Math.min(roomy ? 2 : 1, slack);
  const noteTop = titleTop + titleRows;
  const deckTop = noteTop + 2;
  return { titleTop, titleRows, noteTop, deckTop, big, small, floor, water: floor - deckTop - bigH };
}

/** A card's middle and size (pixels) when it is `d` places from the chosen one. */
function place(l: HomeLayout, center: number, d: number): { readonly x: number; readonly w: number; readonly h: number; readonly k: number } {
  const a = Math.abs(d);
  const k = clamp01(1 - a);
  const gap = Math.max(3, Math.round(l.big.w * 0.1));
  const step = l.big.w / 2 + gap + l.small.w / 2;
  const x = center + Math.sign(d) * (Math.min(1, a) * step + Math.max(0, a - 1) * (l.small.w + gap));
  return { x, w: Math.round(l.small.w + (l.big.w - l.small.w) * k), h: Math.round(2 * (l.small.h + (l.big.h - l.small.h) * k)), k };
}

/** The shortest way round a ring of `n` from `pos` to `i`. */
const around = (i: number, pos: number, n: number): number => {
  const d = (((i - pos) % n) + n) % n;
  return d > n / 2 ? d - n : d;
};

/** How long the duck takes for one round on the water: swim, rest, swim back, rest. */
const ROUND_MS = 34_000;

/** Where the duck is on its round, −1..1, which way it looks, and whether it swims. */
export function duckRound(t: number): { readonly at: number; readonly left: boolean; readonly swims: boolean } {
  const k = (t % ROUND_MS) / ROUND_MS;
  if (k < 0.3) return { at: -1 + (k / 0.3) * 2, left: false, swims: true };
  if (k < 0.5) return { at: 1, left: k > 0.46, swims: false };
  if (k < 0.8) return { at: 1 - ((k - 0.5) / 0.3) * 2, left: true, swims: true };
  return { at: -1, left: k < 0.96, swims: false };
}

/** The Home screen. */
export function HomeScreen(): ReactElement {
  const ui = useHubUi();
  const services = useServices();
  const theme = useTheme();
  const pictures = usePictures();
  const env = useUiEnv();
  const pond = usePondPalette();
  const arrows = useArrows();
  const library = useLibrary(services);
  const look = swimmer(useDuck(ui.duck));
  const items = deckItems(services.catalog.entries, library.shelves);
  const n = Math.max(1, items.length);
  const { width, height } = ui.size;
  const hat = hatRows(look);
  const l = homeLayout(width, height, hat);

  // The choice is kept by id (the deck changes when a save or a favourite appears); the spin counts
  // on past the ends, so the deck turns the way the key points.
  const [chosen, setChosen] = useRemembered<SectionArt>('home.section', items[0]?.id ?? 'arcade');
  const [spin, setSpin] = useRemembered<number>('home.spin', Math.max(0, items.findIndex((i) => i.id === chosen)));
  const index = Math.max(0, items.findIndex((i) => i.id === chosen));
  const turn = ((spin % n) + n) % n === index ? spin : index;
  const pos = useGlide(turn, 260);
  const item = items[index];
  const onDeck = useIsFocused('home.deck');
  const deckFocus = useAutoFocus('home.deck', true);
  const enter = useSequence(item?.id, 420) / 420;

  const step = (by: number): void => {
    if (items.length === 0) return;
    const next = turn + by;
    setSpin(next);
    setChosen(items[((next % n) + n) % n]!.id);
    ui.cue('nav.category');
  };
  const open = (): void => {
    if (item === undefined) return;
    if (item.id === 'continue') {
      const saved = shelfGames(services.catalog.entries, 'continue', library.shelves);
      if (saved.length === 1) {
        ui.play(saved[0]!.info.id);
        return;
      }
    }
    ui.go({ section: 'games', path: ['shelf', item.id], shelf: item.id as ShelfId });
  };
  const onAction = (action: ActionId): boolean => {
    if (action === 'nav.left' || action === 'nav.right') {
      step(action === 'nav.left' ? -1 : 1);
      return true;
    }
    if (action === 'nav.confirm') {
      open();
      return true;
    }
    return false;
  };

  const deckMid = l.deckTop * 2 + l.big.h;
  const pawing = l.water >= 9;
  const draw: DrawPicture = (p, ctx) => {
    // The deck, from the far cards to the near one.
    const cards = items.map((it, i) => ({ it, d: around(i, pos, n) })).sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
    for (const { it, d } of cards) {
      const c = place(l, width / 2, d);
      if (c.x + c.w / 2 < 0 || c.x - c.w / 2 > width) continue;
      const y = deckMid - c.h / 2 + Math.round((1 - c.k) * l.big.h * 0.16);
      drawCard(p, theme, it.id, Math.round(c.x - c.w / 2), Math.round(y), c.w, c.h, c.k * (onDeck ? 1 : 0.35), pond.fit);
    }
    if (pawing) {
      const r = ctx.reducedMotion ? { at: 0.3, left: false, swims: false } : duckRound(ctx.t);
      const x = width / 2 + r.at * Math.min(width * 0.3, 52);
      const y = (l.floor - (hat > 0 ? 1 : 2)) * 2 - 1 + (r.swims ? 0 : Math.round(0.5 + 0.5 * Math.sin(ctx.t / 900)));
      const age = (ctx.t % 2600) / 2600;
      if (!ctx.reducedMotion) drawRipple(p, pond, x + (r.left ? 6 : -6) * (r.swims ? 1 : 0), y, age, 20);
      drawDuck(p, theme, { ...look, x, y, flip: r.left, swim: true, pose: ctx.reducedMotion ? 'idle' : idlePose(ctx.t) });
    }
  };

  const color = item !== undefined ? sectionColor(theme, item.id) : theme.accent.primary;
  const targets = items
    .map((it, i) => ({ it, i, d: around(i, turn, n) }))
    .filter(({ d }) => Math.abs(d) <= 2)
    .flatMap(({ it, d }) => {
      const c = place(l, width / 2, d);
      // What of the card is inside the window: one past the edge is cut there, not pushed back in.
      const left = Math.max(0, Math.round(c.x - c.w / 2));
      const right = Math.min(width, Math.round(c.x - c.w / 2) + c.w);
      if (right - left < 3) return [];
      const whole = right - left === c.w;
      return h(Box, {
        key: it.id,
        position: 'absolute',
        left,
        top: Math.round((deckMid - c.h / 2) / 2),
        width: right - left,
        height: Math.ceil(c.h / 2),
        onClick: () => {
          env.focus('home.deck');
          if (d === 0) open();
          else step(d);
        },
        onWheel: (ev) => wheelStep(ev, 'row', step),
        ...(pictures ? {} : { border: 'rounded' as const, borderColor: d === 0 ? ('accent.primary' as const) : ('border.subtle' as const), justifyContent: 'center' as const, alignItems: 'center' as const }),
      }, pictures || !whole ? null : h(Text, { bold: d === 0, fg: d === 0 ? 'text.primary' : 'text.muted', wrap: 'truncate' }, it.label));
    });

  return h(
    Screen,
    {
      backdrop: h(PondBackdrop, { horizon: l.deckTop * 2 > height ? 0.5 : (deckMid + 4) / (height * 2), pan: pos * 14, over: draw, rev: `${pos}/${onDeck}/${items.map((i) => i.id).join()}/${lookKey(look)}`, ...(pawing ? { fps: 8 } : {}) }),
      hints: [
        { chip: arrows.enter, label: 'Open', action: 'nav.confirm' },
        { chip: 'Tab', label: 'Next tab', action: 'hub.nextSection' },
        { chip: '/', label: 'Search', action: 'hub.palette' },
        { chip: '?', label: 'Keys', action: 'app.help' },
      ],
    },
    h(
      Box,
      { position: 'absolute', left: 0, top: 0, width, height: l.floor - 1, focusable: true, ...deckFocus, focusId: 'home.deck', focusStyle: {}, keymap: HOME_KEYMAP, onAction },
      h(Column, { position: 'absolute', left: 0, right: 0, top: l.titleTop - 1, alignItems: 'center' }, h(BigText, { text: item?.label ?? 'No games', width: width - 4, rows: l.titleRows, color, enter, maxScale: l.titleRows >= 8 ? 2 : 1 })),
      h(Box, { position: 'absolute', left: 0, right: 0, top: l.noteTop - 1, height: 1, justifyContent: 'center' }, h(Text, { fg: 'text.primary', wrap: 'truncate' }, item?.note ?? '')),
      ...targets.map((t) => t),
    ),
  );
}
