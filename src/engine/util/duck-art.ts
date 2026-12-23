/**
 * The player's duck: its pictures and its breed colours. The hub shows it on the pond, and a game shows
 * its face across from the opponent's (talk-bubble.ts). About 28×18 pixels grown, 18×15 as a duckling.
 */

import type { Color, DuckFace, DuckStageId, ThemeTokens } from '../contracts/index.js';
import { mix } from '../contracts/index.js';
import { GLYPH_CONTRAST, contrastRatio, readableOn } from './contrast.js';
import { putOn, wearColors, wornThings } from './duck-wear.js';
import { blend } from './pixkit.js';

/** Pixel rows of palette letters, `.` transparent. */
export type DuckSprite = readonly string[];

const patchSprite = (s: DuckSprite, patch: readonly (readonly [number, number, string])[]): DuckSprite => {
  const rows = s.map((r) => [...r]);
  for (const [y, x, ch] of patch) if (rows[y]?.[x] !== undefined) rows[y]![x] = ch;
  return rows.map((r) => r.join(''));
};

/*
 * Letters: C head, c its shade, E eye, e the light in it, O bill, o its shade, Y body, y its shade,
 * W wing, w its shade, B bib, F down, N scarf, G gold.
 */
const DUCKLING: DuckSprite = [
  '.......F..........',
  '......FF..F.......',
  '.....CCCCCC.......',
  '....CCCCCCCC......',
  '...CCCCCCCCCC.....',
  '...CCCCCCeECC.....',
  '...CCCCCCEECCOOO..',
  '...CCCCCCCCCOOOO..',
  '....CCCCCCCCCoo...',
  '.Y...cCCCCCc......',
  '.YYYYYYYYYYYY.....',
  '.YYYWWWWWYYYYY....',
  '..YYYWWWwYYYYY....',
  '..yYYYwwYYYYYy....',
  '....yyyyyyyyy.....',
];

/** Its down lies flat under a hat. */
const FLAT: DuckSprite = DUCKLING.map((r, y) => (y < 2 ? r.replaceAll('F', '.') : r));

const FLEDGLING: DuckSprite = [
  '..............CCCC.......',
  '.............CCCCCC......',
  '............CCCCCCCC.....',
  '............CCCCCeEC.....',
  '............CCFCCEECOOO..',
  '............CCCCCCCOOOOO.',
  '............cCCCCCCCooo..',
  '.............cCCCCC......',
  '.F............CCCF.......',
  '.YY..........YFCCB.......',
  '.YYYF....YYYYYYYYBB......',
  '..YYYYYYYYYFYYYYYBBB.....',
  '..YYYYWWWWWWWWYYYBBB.....',
  '..yYYYYWWWWWWwYFYYBB.....',
  '...yYYYYwwwwwYYYYYY......',
  '....yyYYYYYYYYYYYy.......',
  '......yyyyyyyyyy.........',
];

const GROWN: DuckSprite = [
  '.................CCCCC.......',
  '................CCCCCCC......',
  '...............CCCCCCCCC.....',
  '...............CCCCCCeEC.....',
  '...............CCCCCCEECOOO..',
  '...............CCCCCCCCOOOOO.',
  '...............cCCCCCCCCooo..',
  '................cCCCCCC......',
  'Y................cCCCC.......',
  'YY..............YYCCCCB......',
  'YYYY.......YYYYYYYYYYYBB.....',
  '.YYYYYYYYYYYYYYYYYYYYBBBB....',
  '.YYYYYYWWWWWWWWWWWYYYBBBB....',
  '..YYYYYYWWWWWWWWWwYYYYBBB....',
  '..yYYYYYYWWWWWWWwYYYYYBB.....',
  '...yYYYYYYwwwwwwYYYYYYYy.....',
  '....yyYYYYYYYYYYYYYYYyy......',
  '......yyyyyyyyyyyyyyy........',
];

const SEASONED: DuckSprite = patchSprite(GROWN, [
  ...[16, 17, 18, 19, 20, 21].map((x) => [9, x, 'N'] as const),
  ...[15, 16, 17, 18, 19, 20, 21].map((x) => [10, x, 'N'] as const),
  ...[14, 15].map((x) => [11, x, 'N'] as const),
  ...[13, 14].map((x) => [12, x, 'N'] as const),
]);

const CROWN: DuckSprite = ['.................G.G.G.......', '.................GGGGG.......'];
const COLLAR: DuckSprite = patchSprite(GROWN, [...[16, 17, 18, 19, 20, 21].map((x) => [9, x, 'G'] as const), ...[15, 16, 17, 18, 19, 20, 21].map((x) => [10, x, 'G'] as const)]);
const LEGEND: DuckSprite = [...CROWN, ...COLLAR];

const SPRITES: Readonly<Record<Exclude<DuckStageId, 'egg'>, DuckSprite>> = { duckling: DUCKLING, fledgling: FLEDGLING, grown: GROWN, seasoned: SEASONED, legend: LEGEND };

/** What the duck is doing. */
export type DuckPose = 'idle' | 'blink' | 'quack' | 'flap';

const posed = new Map<string, DuckSprite>();

/** A stage's sprite in a pose (kept: they are drawn every frame). */
export function bigDuck(stage: DuckStageId, pose: DuckPose = 'idle'): DuckSprite {
  const id = stage === 'egg' ? 'duckling' : stage;
  const key = `${id}/${pose}`;
  let s = posed.get(key);
  if (s === undefined) posed.set(key, (s = pose === 'idle' ? SPRITES[id] : strike(SPRITES[id], pose)));
  return s;
}

/** Poses are found from the letters, so every stage has them: closed eyes, an open bill, a raised wing. */
function strike(s: DuckSprite, pose: DuckPose): DuckSprite {
  if (pose === 'blink') return s.map((r, y) => r.replaceAll('E', s[y + 1]?.includes('E') === true ? 'C' : 'E').replaceAll('e', 'C'));
  if (pose === 'quack') {
    const last = s.reduce((n, r, y) => (/[Oo]/.test(r) ? y : n), 0);
    return s.map((r, y) => (y === last ? r.replaceAll('o', 'm') : y === last + 1 ? overlay(r, s[last]!.replace(/[^o]/g, '.').replaceAll('o', 'O')) : r));
  }
  const first = s.findIndex((r) => r.includes('W'));
  const wing = s.slice(first, first + 3).map((r) => r.replace(/[^Ww]/g, '.'));
  return s.map((r, y) => {
    const lifted = wing[y - (first - 4)];
    const cleared = y >= first && y < first + 3 ? r.replaceAll('W', 'Y').replaceAll('w', 'y') : r;
    return lifted === undefined ? cleared : overlay(cleared, lifted);
  });
}

/** Whether a pixel is wing where there was none: the wing is raised there, in front of what the duck wears. */
const raised = (rest: DuckSprite, posed: DuckSprite) => (x: number, y: number): boolean => /[Ww]/.test(posed[y]?.[x] ?? '.') && !/[Ww]/.test(rest[y]?.[x] ?? '.');

const overlay = (under: string, over: string): string => [...under.padEnd(over.length, '.')].map((ch, x) => (over[x] !== undefined && over[x] !== '.' ? over[x]! : ch)).join('');

/** What a duck looks like. */
export type DuckLook = DuckFace;

// ─── With its things on ──────────────────────────────────────────────────────────────────────────

/** A duck with what it wears. */
export interface DressedDuck {
  readonly sprite: DuckSprite;
  /** Columns its things take left and right of the duck itself, and the rows they rise over its head (a legend's own crown too). */
  readonly left: number;
  readonly right: number;
  readonly rise: number;
}

/** The duck under its things: a scarf that is part of the plumage, or a legend's crown, gives way to what is worn there. */
function bareDuck(stage: DuckStageId, neck: boolean, head: boolean): { readonly sprite: DuckSprite; readonly rise: number } {
  if (stage === 'seasoned' && neck) return { sprite: GROWN, rise: 0 };
  if (stage === 'duckling' || stage === 'egg') return { sprite: head ? FLAT : DUCKLING, rise: 0 };
  if (stage !== 'legend') return { sprite: SPRITES[stage], rise: 0 };
  const body = neck ? GROWN : COLLAR;
  return head ? { sprite: body, rise: 0 } : { sprite: [...CROWN, ...body], rise: CROWN.length };
}

const dressed = new Map<string, DressedDuck>();
/** Looks kept at a time: more than a screen of friends in every pose. */
const KEPT = 256;

/** The duck in a pose with everything on that this build has a picture for. */
export function dressedDuck(look: DuckLook, pose: DuckPose = 'idle'): DressedDuck {
  return dress(look, pose, (s) => (pose === 'idle' ? s : strike(s, pose)));
}

/** Dresses the duck as `pose` makes it; `name` is what that pose is kept under. */
function dress(look: DuckLook, name: string, pose: (s: DuckSprite) => DuckSprite): DressedDuck {
  const things = wornThings(look.wear);
  const key = [look.stage, name, ...things.map((t) => t.id)].join('/');
  const kept = dressed.get(key);
  if (kept !== undefined) return kept;
  if (dressed.size >= KEPT) dressed.clear();
  const { sprite, rise } = bareDuck(look.stage, things.some((t) => t.slot === 'neck'), things.some((t) => t.slot === 'head'));
  const s = pose(sprite);
  const wide = Math.max(...s.map((r) => r.length));
  // Everything is told in pixels of the duck without a crown; a thing may lie past its edges.
  const over = new Map<number, Map<number, string>>();
  const up = raised(sprite, s);
  const at = (x: number, y: number): string => s[y + rise]?.[x] ?? '.';
  const pixels = s.flatMap((r, y) => [...r].flatMap((ch, x) => (ch === '.' ? [] : [[x, y - rise] as const])));
  let [left, right, top] = [0, 0, -rise];
  for (const { id } of things) {
    putOn(id, look.stage, {
      at,
      up: (x, y) => up(x, y + rise),
      pixels,
      set: (x, y, letter) => {
        if (y >= s.length - rise) return;
        left = Math.max(left, -x);
        right = Math.max(right, x - wide + 1);
        top = Math.min(top, y);
        if (!over.has(y)) over.set(y, new Map());
        over.get(y)!.set(x, letter);
      },
    });
  }
  const rows: string[] = [];
  for (let y = top; y < s.length - rise; y++) {
    let r = '';
    for (let x = -left; x < wide + right; x++) r += over.get(y)?.get(x) ?? at(x, y);
    rows.push(r);
  }
  const out = { sprite: rows, left, right, rise: -top };
  dressed.set(key, out);
  return out;
}

/** The colours of a duck at full size. */
export function bigDuckPalette(t: ThemeTokens, look: DuckLook): Readonly<Record<string, Color>> {
  // A duckling is downy yellow whatever it grows into; only its wing gives the breed away.
  const young = look.stage === 'duckling' || look.stage === 'egg';
  const p = young ? { ...duckPalette(t, undefined, 'duckling'), W: duckPalette(t, look.breed, 'duckling')['W']! } : duckPalette(t, look.breed, look.stage);
  const deep = t.surface.sunken;
  return {
    ...p,
    c: blend(p['C']!, deep, 0.22),
    y: blend(p['Y']!, deep, 0.24),
    w: blend(p['W']!, deep, 0.24),
    o: blend(p['O']!, deep, 0.25),
    m: blend(t.status.danger, deep, 0.35),
    e: t.text.primary,
    ...wearColors(t, look.wear),
  };
}

// ─── Colours ─────────────────────────────────────────────────────────────────────────────────────

/** A breed's colours. */
interface BreedColors {
  readonly body: Color;
  readonly head: Color;
  readonly bib: Color;
  readonly wing: Color;
  readonly bill: Color;
}

/**
 * A breed's colours in a theme. They are mixed from the theme's own colours (the brand hues, the
 * text colour as "light" and the base surface as "dark"), so every breed stays inside the theme's
 * palette and keeps its contrast with the background, on dark and on light themes alike.
 */
export function breedColors(t: ThemeTokens, breed: string | undefined): BreedColors {
  const yellow = t.brand.duckYellow;
  const orange = t.brand.beak;
  const teal = t.brand.pondTeal;
  const ink = t.text.primary;
  const paper = t.surface.base;
  const white = mix(ink, yellow, 0.12);
  switch (breed) {
    case 'pekin':
      return { body: mix(ink, yellow, 0.22), head: mix(ink, yellow, 0.22), bib: mix(ink, yellow, 0.22), wing: mix(ink, yellow, 0.55), bill: orange };
    case 'mallard':
      return { body: mix(ink, paper, 0.38), head: mix(teal, t.status.success, 0.5), bib: mix(orange, paper, 0.4), wing: mix(ink, paper, 0.58), bill: yellow };
    case 'rouen':
      return { body: mix(orange, paper, 0.42), head: mix(teal, paper, 0.3), bib: mix(t.status.danger, paper, 0.4), wing: mix(orange, paper, 0.6), bill: yellow };
    case 'khaki-campbell':
      return { body: mix(yellow, paper, 0.35), head: mix(yellow, paper, 0.52), bib: mix(yellow, paper, 0.35), wing: mix(yellow, paper, 0.52), bill: mix(teal, paper, 0.35) };
    case 'cayuga':
      return { body: mix(teal, paper, 0.5), head: mix(teal, paper, 0.38), bib: mix(teal, paper, 0.5), wing: mix(teal, ink, 0.15), bill: mix(ink, paper, 0.45) };
    case 'indian-runner':
      return { body: mix(orange, ink, 0.5), head: mix(orange, ink, 0.5), bib: white, wing: mix(orange, ink, 0.22), bill: yellow };
    case 'muscovy':
      return { body: mix(ink, paper, 0.62), head: white, bib: white, wing: white, bill: t.status.danger };
    case 'swedish-blue':
      return { body: mix(t.status.info, paper, 0.3), head: mix(t.status.info, paper, 0.42), bib: white, wing: mix(t.status.info, paper, 0.5), bill: mix(yellow, paper, 0.25) };
    case 'call':
    default:
      // The classic yellow duck (also the look of a duck whose breed is not known).
      return { body: yellow, head: yellow, bib: yellow, wing: mix(yellow, orange, 0.45), bill: orange };
  }
}

/**
 * The sprite palette for a theme, a breed and a stage. A duckling is downy yellow whatever its
 * breed (with a hint of what it will become); an egg has no breed yet.
 */
export function duckPalette(t: ThemeTokens, breed?: string, stage: DuckStageId = 'grown'): Readonly<Record<string, Color>> {
  const b = breedColors(t, breed);
  const down = mix(t.brand.duckYellow, t.text.primary, 0.3);
  const young = stage === 'duckling';
  // Whatever the breed and the theme, the bird stands out from the background: a colour too close
  // to the base surface (a black duck on a dark theme) is pulled towards the text colour until it reads.
  const seen = (c: Color): Color => readableOn(c, t.surface.base, t.text.primary, GLYPH_CONTRAST) ?? c;
  const head = seen(young ? mix(down, b.head, 0.25) : b.head);
  const dark = t.surface.sunken;
  const light = t.text.primary;
  return {
    Y: seen(young ? mix(down, b.body, 0.25) : b.body),
    C: head,
    B: seen(young ? mix(down, b.body, 0.25) : b.bib),
    W: seen(young ? mix(down, b.wing, 0.5) : b.wing),
    O: b.bill,
    // The eye is whichever of the theme's darkest and lightest reads better on the head.
    E: (contrastRatio(head, dark) ?? 1) >= (contrastRatio(head, light) ?? 0) ? dark : light,
    F: seen(down),
    S: seen(mix(t.text.primary, t.brand.duckYellow, 0.25)),
    s: mix(t.brand.beak, t.surface.base, 0.25),
    N: t.brand.pondTeal,
    G: seen(mix(t.brand.duckYellow, t.text.primary, 0.4)),
  };
}

// ─── Portraits ───────────────────────────────────────────────────────────────────────────────────

/** Where the head begins in each stage's picture: the face is 12 pixels wide from there. */
const FACE_X: Readonly<Record<Exclude<DuckStageId, 'egg'>, number>> = { duckling: 3, fledgling: 11, grown: 15, seasoned: 15, legend: 15 };
/** The row the bill ends on, counted without a crown: under a hat a face ends there. */
const BILL_Y: Readonly<Record<Exclude<DuckStageId, 'egg'>, number>> = { duckling: 8, fledgling: 6, grown: 6, seasoned: 6, legend: 6 };
/** Rows of a hat that show on head and shoulders. */
const BRIM = 4;

/**
 * The player's duck as a portrait, in the sizes of the opponents' (rival-art.ts `PORTRAIT_SIZE`, with
 * two rows more than is shown): the face, or head and shoulders, with what it wears. A hat stays in
 * the frame: the duck moves down for it.
 */
export function duckPortrait(look: DuckFace, size: 'face' | 'bust', pose: { readonly eyes?: 'ahead' | 'up' | 'shut'; readonly open?: boolean } = {}): DuckSprite {
  const id = look.stage === 'egg' ? 'duckling' : look.stage;
  const open = pose.open === true;
  const eyes = pose.eyes ?? 'ahead';
  const d = dress(look, `${open ? 'open' : 'shut'}-${eyes}`, (rest) => {
    const s = open ? strike(rest, 'quack') : rest;
    return eyes === 'shut' ? strike(s, 'blink') : eyes === 'up' ? lookUp(s) : s;
  });
  const hatted = wornThings(look.wear).some((w) => w.slot === 'head');
  const [width, height] = size === 'face' ? [12, 12] : [24, 18];
  const shown = height - 2;
  const wide = d.sprite[0]!.length - d.left - d.right;
  const tall = d.sprite.length - d.rise;
  // In pixels of the duck without a crown or a hat. A duckling is smaller than the frame: it stands in it.
  const x0 = size === 'face' ? FACE_X[id] - (hatted ? 1 : 0) : wide >= width ? wide - width - 1 : -((width - wide) >> 1);
  let y0 = Math.min(0, tall - shown);
  if (size === 'face') y0 = hatted ? BILL_Y[id] - shown + 1 : id === 'legend' ? -1 : y0;
  else if (hatted || id === 'legend') y0 = Math.min(y0, -Math.min(BRIM, d.rise));
  return Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => d.sprite[y + y0 + d.rise]?.[x + x0 + d.left] ?? '.').join(''));
}

/** The eyes one pixel higher. */
function lookUp(s: DuckSprite): DuckSprite {
  const rows = s.map((r) => [...r]);
  s.forEach((r, y) => [...r].forEach((ch, x) => (ch === 'E' || ch === 'e') && (rows[y]![x] = 'C')));
  s.forEach((r, y) => [...r].forEach((ch, x) => (ch === 'E' || ch === 'e') && y > 0 && (rows[y - 1]![x] = ch)));
  return rows.map((r) => r.join(''));
}
