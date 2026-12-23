/**
 * The rivals as characters: the built-in bot is a wind-up duck, Claude a reader with round glasses,
 * Codex a night owl of a duck in a hood and headphones, and a rival from a plugin a traveller in a
 * straw hat whose colour comes from its id. Original art in theme colours; nobody's logo.
 *
 * The hub shows them whole (`src/hub/app/scene/rivals.ts`), a game shows the face of the one you play
 * (`talk-bubble.ts`): the same duck in both. Only rows of letters and their colours here, so either
 * can draw them its own way.
 */

import type { Color, ThemeTokens } from '../contracts/index.js';
import { Ansi, ColorKind, ansi, colorKind } from '../contracts/index.js';
import { blend, isDarkTheme } from './pixkit.js';

/** Rows of letters, one per pixel; `.` is nothing. */
export type RivalSprite = readonly string[];

/*
 * Letters: C face, c its shade, E eye, e the light in it, O bill, o its shade, Y body, y its shade,
 * W wing, w its shade. Each character adds its own (see `rivalPalette`).
 */
const BOT: RivalSprite = [
  '.................aa.........',
  '.................aa.........',
  '.................dd.........',
  '............CCCCCCCCCCC.....',
  '...........CCCCCCCCCCCCC....',
  '...........CCVVVVVVVVVCC....',
  '...........CCVVVVVEeVVCCOOO.',
  '...........CCVVVVVEEVVCCOOOO',
  '...........CCVVVVVVVVVCCooo.',
  '...........cCCCCCCCCCCCc....',
  '............ccccccccccc.....',
  'KK.KK.........ddddddd.......',
  'KkKkK..........ddddd........',
  '.KKK..YYYYYYYYYYYYYYYYYY....',
  '..KddYYrYYYYYYYYYYYYYrYYY...',
  '.KKK.YYYYTTTTTTTTTYYYYYYYY..',
  'KkKkKYYYYTtTtTtTtTYYYYYYYY..',
  'KK.KKYYYYTTTTTTTTTYYYYYYYY..',
  '.....yYYrYYYYYYYYYYYYrYYYy..',
  '......yYYYYYYYYYYYYYYYYYy...',
  '.......yyyyyyyyyyyyyyyyy....',
  '.........yyyyyyyyyyyyy......',
];

const READER: RivalSprite = [
  '..............CC............',
  '............CC.CC...........',
  '.............CCCC...........',
  '...........CCCCCCCCC........',
  '..........CCCCCCCCCCC.......',
  '.........CCCCCCCCCCCCC......',
  '.........CCCgggggCCgggg.....',
  '.........CCgLLLLLggLLLLg....',
  '.........gggLLLEeLgLLEeg....',
  '.........CCgLLLEELgLLEEgOOO.',
  '.........CCgLLLLLggLLLLgOOOO',
  '.........cCCgggggCCggggooo..',
  '..........cCCCCCCCCCCCC.....',
  '...........cCCCCCCCCCC......',
  '..N.........NNNNNNNNNN......',
  '.NNNN......NNNNNNNNNNNN.....',
  '..NNNNNNNNNNNnnnnnnnNN......',
  'YY.nnnnnYYYYYYYYYYYYYYYYY...',
  'YYYY.YYYYYYYYYYYYYYYYYYYYY..',
  '.YYYYYYYYWWWWWWWWWYYYYYYYY..',
  '.yYYYYYYYWWWWWWWWWWYYYYYYY..',
  '..yYYYYYYYWWWWWWWwYYYYYYY...',
  '...yYYYYYYYwwwwwYYYYYYYYy...',
  '....yyYYYYYYYYYYYYYYYYyy....',
  '......yyyyyyyyyyyyyyyy......',
];

const NIGHT: RivalSprite = [
  '..........hhhhhhhhhh........',
  '........hhhYYYYYYYYhh.......',
  '.......hhYYYYYYYYYYYYh......',
  '......YYYYYYYYCCCCCCCC......',
  '.....YYYYYYYCCCCCCCCCCC.....',
  '....YYYYYYYCCCCCCCCCCCC.....',
  '....YYYhhhhCCCCCCCCEeCC.....',
  '....YYhPPPPhCCCCCCCEECCOOO..',
  '....YYhPppPhCCCCCCCCCCCOOOO.',
  '....YYhPppPhCCCCCCCCCCCooo..',
  '....yYhPPPPhCCCCCCCCCCC.....',
  '.....yYhhhhYYCCCCCCCCC......',
  '......yYYYYYYYYYYYYYY.......',
  '.......yyyyyyyyyyyyy........',
  'Y......YYYYYYYYsYYYsYYY.....',
  'YYY..YYYYYYYYYYsYYYsYYYY....',
  'YYYYYYYYYYYYYYYsYYYYYYYYY...',
  '.YYYYYYWWWWWWWWWWYYYYYYYY...',
  '.yYYYYYYWWWWWWWWWWYYYYYYY...',
  '..yYYYYYYWWWWWWWWYYYYYYYY...',
  '...yYYYYYYwwwwwwYYYYYYYy....',
  '....yyYYYYYYYYYYYYYYYyy.....',
  '......yyyyyyyyyyyyyyy.......',
];

const TRAVELLER: RivalSprite = [
  '............SSSSSSS.........',
  '...........SSSSSSSSS........',
  '...........SSSSSSSSS........',
  '...........bbbbbbbbb........',
  '......SSSSSSSSSSSSSSSSSSS...',
  '.......sssssssssssssssss....',
  '..........CCCCCCCCCCC.......',
  '.........CCCCCCCCCCCCC......',
  '.........CCCCCCCCCEeCC......',
  '.........CCCCCCCCCEECCOOO...',
  '.........CCCCCCCCCCCCCOOOO..',
  '.........cCCCCCCCCCCCCooo...',
  '..........cCCCCCCCCCC.......',
  '...bbb.....bbbbbbbbb........',
  '..PPPPP...bbCCCCCCCbb.......',
  '..PPPPPPPYYYbYYYYYYYYYY.....',
  '..PppppPYYYYYbYYYYYYYYYY....',
  '..PPPPPPYYYYYYbYYYYYYYYYY...',
  '..pPPPPpYWWWWWWbWYYYYYYYY...',
  'YYYpppYYYYWWWWWWbYYYYYYYY...',
  '.YYYYYYYYYYwwwwwYYYYYYYY....',
  '..yyYYYYYYYYYYYYYYYYYYy.....',
  '....yyyyyyyyyyyyyyyyy.......',
];

export type Character = 'bot' | 'reader' | 'night' | 'traveller';

/** The whole figure of each character. */
export const RIVAL_SPRITES: Readonly<Record<Character, RivalSprite>> = { bot: BOT, reader: READER, night: NIGHT, traveller: TRAVELLER };

/** Pixels of the widest and the tallest character. */
export const RIVAL_SIZE = Object.freeze({ width: 28, height: 25 });

/** Which character a provider is drawn as. */
export function characterOf(id: string): Character {
  return id === 'local' ? 'bot' : id === 'claude' ? 'reader' : id === 'codex' ? 'night' : 'traveller';
}

/** A small stable number for a name or an id (which colour, which breed). */
export function pickBy(id: string, n: number): number {
  let x = 7;
  for (let i = 0; i < id.length; i++) x = (Math.imul(x, 31) + id.charCodeAt(i)) >>> 0;
  return n <= 0 ? 0 : x % n;
}

/** A rival's own colour: its title, its card. */
export function rivalColor(t: ThemeTokens, id: string): Color {
  switch (characterOf(id)) {
    case 'bot':
      return t.brand.pondTeal;
    case 'reader':
      return t.brand.beak;
    case 'night':
      return t.status.info;
    case 'traveller':
      return [t.status.success, t.players[2] ?? t.status.danger, t.brand.duckYellow][pickBy(id, 3)]!;
  }
}

/**
 * The colours of a character's letters with only the terminal's own sixteen: nothing can be mixed
 * there, and a theme's text and ground are whatever the terminal has.
 */
function palette16(t: ThemeTokens, id: string): Readonly<Record<string, Color>> {
  const [black, grey, white, bright] = [ansi(Ansi.Black), ansi(Ansi.BrightBlack), ansi(Ansi.White), ansi(Ansi.BrightWhite)];
  const [yellow, gold, cyan] = [ansi(Ansi.BrightYellow), ansi(Ansi.Yellow), ansi(Ansi.Cyan)];
  const base = { E: black, e: bright, O: yellow, o: gold };
  switch (characterOf(id)) {
    case 'bot':
      return { ...base, C: white, c: grey, Y: white, y: grey, d: grey, r: grey, V: black, E: cyan, e: bright, a: t.status.danger, T: cyan, t: bright, K: gold, k: grey };
    case 'reader':
      return { ...base, C: yellow, c: gold, Y: yellow, y: gold, W: gold, w: grey, g: black, L: bright, N: cyan, n: grey, O: gold, o: grey };
    case 'night':
      return { ...base, C: bright, c: white, Y: ansi(Ansi.BrightBlue), y: ansi(Ansi.Blue), W: ansi(Ansi.Blue), w: grey, h: grey, P: ansi(Ansi.Magenta), p: grey, s: bright };
    case 'traveller': {
      const own = rivalColor(t, id);
      return { ...base, C: own, c: grey, Y: own, y: grey, W: grey, w: grey, S: gold, s: grey, b: ansi(Ansi.Red), P: gold, p: grey, O: ansi(Ansi.Red), o: grey };
    }
  }
}

/** The colours of a character's letters. */
export function rivalPalette(t: ThemeTokens, id: string): Readonly<Record<string, Color>> {
  if (colorKind(t.text.primary) !== ColorKind.Rgb) return palette16(t, id);
  // Eyes, glasses and faces need a light and a dark that stay so on a light theme.
  const night = isDarkTheme(t);
  const deep = night ? t.surface.sunken : t.text.primary;
  const ink = night ? t.text.primary : t.surface.base;
  const mid = night ? t.surface.base : t.text.primary;
  const own = rivalColor(t, id);
  const shade = (c: Color, k = 0.26): Color => blend(c, deep, k);
  const base = { E: deep, e: ink, O: t.brand.beak, o: shade(t.brand.beak) };
  switch (characterOf(id)) {
    case 'bot': {
      const steel = blend(ink, mid, 0.32);
      const brass = blend(t.brand.duckYellow, mid, 0.12);
      return { ...base, C: steel, c: shade(steel), Y: steel, y: shade(steel, 0.38), d: shade(steel, 0.6), r: shade(steel, 0.5), V: blend(deep, own, 0.12), E: own, e: blend(own, ink, 0.6), a: t.status.danger, T: blend(own, mid, 0.35), t: blend(own, ink, 0.2), K: brass, k: shade(brass, 0.45), O: brass, o: shade(brass) };
    }
    case 'reader': {
      const coat = blend(own, ink, night ? 0.42 : 0.08);
      const wing = blend(own, coat, 0.45);
      const bill = blend(own, t.brand.duckYellow, 0.35);
      return { ...base, C: blend(coat, ink, night ? 0.25 : 0.12), c: shade(coat, 0.2), Y: coat, y: shade(coat), W: wing, w: shade(wing), g: blend(deep, own, 0.1), L: blend(ink, t.status.info, 0.12), N: t.brand.pondTeal, n: shade(t.brand.pondTeal, 0.34), O: bill, o: shade(bill) };
    }
    case 'night': {
      const hood = blend(own, mid, 0.3);
      const face = blend(ink, own, 0.24);
      const cup = t.players[2] ?? t.status.danger;
      return { ...base, C: face, c: shade(face), Y: hood, y: shade(hood, 0.4), W: blend(hood, ink, 0.16), w: shade(hood, 0.24), h: blend(deep, ink, 0.22), P: cup, p: shade(cup, 0.4), s: ink, O: t.brand.duckYellow, o: shade(t.brand.duckYellow) };
    }
    case 'traveller': {
      const straw = blend(t.brand.duckYellow, ink, 0.3);
      const down = blend(own, ink, 0.25);
      const pack = blend(t.brand.beak, mid, 0.4);
      return { ...base, C: blend(down, ink, 0.2), c: shade(down), Y: down, y: shade(down), W: blend(own, mid, 0.2), w: shade(own, 0.36), S: straw, s: shade(straw, 0.45), b: shade(t.brand.beak, 0.4), P: pack, p: shade(pack, 0.4) };
    }
  }
}

/** Shut eyes: a line in the face, the bot's visor or the glasses (`letter`). */
const shut = (s: RivalSprite, letter: string): RivalSprite => s.map((r, y) => (r.includes('E') && s[y + 1]?.includes('E') === true ? r.replaceAll('E', letter).replaceAll('e', letter) : r));

const cache = new Map<string, RivalSprite>();
const kept = (key: string, make: () => RivalSprite): RivalSprite => {
  let s = cache.get(key);
  if (s === undefined) cache.set(key, (s = make()));
  return s;
};

/** The character's sprite at `t` ms of its idle life. Asleep, its eyes stay shut and nothing moves. */
export function posedRival(who: Character, t: number, asleep: boolean): RivalSprite {
  const lid = who === 'bot' ? 'V' : who === 'reader' ? 'L' : 'C';
  const beat = (t / 1000 + (who === 'reader' ? 3 : who === 'night' ? 6 : 0)) % 9;
  const blink = asleep || (beat > 4 && beat < 4.16) || (beat > 7.6 && beat < 7.75);
  // The key on the bot's back turns: every other frame it is seen from its edge.
  const edge = who === 'bot' && !asleep && Math.floor(t / 420) % 2 === 1;
  return kept(`${who}/${blink}/${edge}`, () => {
    let s = RIVAL_SPRITES[who];
    if (blink) s = shut(s, lid);
    if (edge) s = s.map((r, y) => (y >= 11 && y <= 17 ? (y === 14 ? r : `..${y === 11 || y === 17 ? '.' : 'K'}..${r.slice(5)}`) : r));
    return s;
  });
}

// ─── Portraits ───────────────────────────────────────────────────────────────────────────────────

/*
 * The face alone, for a corner of a game: the same characters in 12 × 10 pixels. Two more rows
 * follow, for when it hops.
 */
const BOT_FACE: RivalSprite = [
  '....aa......',
  '....dd......',
  '.CCCCCCCC...',
  'CCVVVVVVCC..',
  'CCVVVVVVCCO.',
  'CCVVVEEVCCOO',
  'CCVVVVVVCCo.',
  '.cCCCCCCc...',
  '...dddd.....',
  '.YYYYYYYYYY.',
  'YrYYYYYYYrYY',
  'YYYYTTTTYYYY',
];

const READER_FACE: RivalSprite = [
  '.....CC.....',
  '...CCCCCC...',
  '..CCCCCCCC..',
  '.CCgggggggg.',
  '.CCgLLgLLLg.',
  '.gggLEgLLEgO',
  '.CCgLLgLLLgO',
  '.cCgggggggg.',
  '..cCCCCCCC..',
  '.NNNNNNNNN..',
  'YYnnnnnnnYY.',
  'YYYYYYYYYYY.',
];

const NIGHT_FACE: RivalSprite = [
  '...hhhhhh...',
  '..hYYYYYYh..',
  '.YYYYCCCCC..',
  '.YYYCCCCCCC.',
  '.hPPhCCCCCC.',
  '.PppPCCCECCO',
  '.PppPCCCCCCO',
  '.hPPhCCCCCC.',
  '..yYYYYYYY..',
  '.YYYYYYYYYY.',
  'YYYYYYsYYsYY',
  'YYYYYYsYYsYY',
];

const TRAVELLER_FACE: RivalSprite = [
  '...SSSSSS...',
  '...SSSSSS...',
  '...bbbbbb...',
  'SSSSSSSSSSSS',
  '..CCCCCCCC..',
  '..CCCCCECCOO',
  '..CCCCCCCCo.',
  '..cCCCCCCC..',
  '...bbbbbb...',
  '..bbCCCCbb..',
  '.YYYbYYYYYY.',
  '.YYYYbYYYYY.',
];

const FACES: Readonly<Record<Character, RivalSprite>> = { bot: BOT_FACE, reader: READER_FACE, night: NIGHT_FACE, traveller: TRAVELLER_FACE };

/** A portrait's size in pixels: the face alone, or head and shoulders cut from the whole figure. */
export const PORTRAIT_SIZE = Object.freeze({ face: Object.freeze({ width: 12, height: 10 }), bust: Object.freeze({ width: 24, height: 16 }) });
/** Where the bust is cut from the figure. */
const BUST_X = 4;

/** What the eyes and the bill of a portrait do. */
export interface PortraitPose {
  /** 'up' while it thinks. */
  readonly eyes?: 'ahead' | 'up' | 'shut';
  /** The bill is open: it is saying something. */
  readonly open?: boolean;
}

/** The letters of a portrait, with two rows more than it shows (see `PORTRAIT_SIZE`). */
export function portrait(id: string, size: 'face' | 'bust', pose: PortraitPose = {}): RivalSprite {
  const who = characterOf(id);
  const eyes = pose.eyes ?? 'ahead';
  return kept(`${size}/${who}/${eyes}/${pose.open === true}`, () => {
    let s = size === 'face' ? FACES[who] : RIVAL_SPRITES[who].slice(0, PORTRAIT_SIZE.bust.height + 2).map((r) => r.slice(BUST_X));
    // What hangs behind them is cut through by the edge: the bot's key, the end of the scarf.
    if (size === 'bust' && who === 'bot') s = s.map((r) => r.replace(/[Kk]/g, '.').replace(/^(\.*)d(?=d?Y)/, '$1.'));
    if (size === 'bust' && who === 'reader') s = s.map((r) => r.replace(/^N+(?=\.)/, (n) => '.'.repeat(n.length)));
    if (eyes !== 'ahead') s = moveEyes(s, who === 'bot' ? 'V' : who === 'reader' ? 'L' : 'C', eyes === 'up');
    if (pose.open === true) s = openBill(s);
    return s;
  });
}

/** Takes the eyes out of a face (`lid` in their place); with `up` they are put back one pixel higher. */
function moveEyes(s: RivalSprite, lid: string, up: boolean): RivalSprite {
  const rows = s.map((r) => [...r]);
  s.forEach((r, y) => [...r].forEach((ch, x) => (ch === 'E' || ch === 'e') && (rows[y]![x] = lid)));
  if (up) s.forEach((r, y) => [...r].forEach((ch, x) => (ch === 'E' || ch === 'e') && y > 0 && (rows[y - 1]![x] = ch)));
  return rows.map((r) => r.join(''));
}

/** Drops the lower half of the bill by a pixel. */
function openBill(s: RivalSprite): RivalSprite {
  const rows = s.map((r) => /[Oo]\.*$/.test(r));
  const last = rows.lastIndexOf(true);
  if (last < 0 || last + 1 >= s.length) return s;
  const from = s[last]!.search(/[Oo]+\.*$/);
  const lower = s[last]!.slice(from);
  return s.map((r, y) => (y === last ? r.slice(0, from) + lower.replace(/[Oo]/g, 'E') : y === last + 1 ? r.slice(0, from) + [...r.slice(from)].map((ch, i) => (lower[i] === '.' ? ch : 'o')).join('') : r));
}
