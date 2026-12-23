/**
 * The chessmen as pixel sprites, set by hand for this game in two sizes (8 × 8 and 12 × 12 pixels).
 * Nothing is traced or copied from an existing set: they are the plainest silhouettes that still
 * read at this size (a ball on a cone, a tower with merlons, a horse's head, a cut mitre, a coronet
 * of five points, a crown under a cross).
 *
 * A sprite is a square grid of `size × size` cells: 0 nothing, 1 the outline, 2 the body, 3 a body
 * cell on the lit side (its top or left neighbour is not body) and 4 one on the shaded side. The
 * outline and the shading are derived from the body, so the art below is only the body.
 *
 * A board square of 8 or 12 pixels takes its sprite edge to edge; one of 10 or 14 pixels takes the
 * smaller sprite with a pixel of air all round (`spriteFor`). The 8-pixel sprites are drawn without
 * their outline.
 */

import { BISHOP, KING, KNIGHT, PAWN, QUEEN, ROOK } from './logic.js';

/** Sprite cell codes. */
export const CELL_NONE = 0;
export const CELL_OUTLINE = 1;
export const CELL_BODY = 2;
export const CELL_LIT = 3;
export const CELL_SHADE = 4;

/** Sprite sizes there is art for. */
export const SPRITE_SIZES: readonly number[] = Object.freeze([8, 12]);

// '#' is body; anything else is empty.
const ART_8: Readonly<Record<number, readonly string[]>> = Object.freeze({
  [PAWN]: ['........', '...##...', '..####..', '...##...', '...##...', '..####..', '.######.', '........'],
  [ROOK]: ['........', '.#.##.#.', '.######.', '..####..', '..####..', '..####..', '.######.', '........'],
  [KNIGHT]: ['........', '...##...', '..####..', '.######.', '.##.###.', '...####.', '.######.', '........'],
  [BISHOP]: ['........', '...##...', '..#.##..', '..####..', '...##...', '..####..', '.######.', '........'],
  [QUEEN]: ['.#.##.#.', '.#.##.#.', '.######.', '..####..', '...##...', '..####..', '.######.', '........'],
  [KING]: ['...##...', '.######.', '...##...', '.######.', '.######.', '..####..', '.######.', '........'],
});

const ART_12: Readonly<Record<number, readonly string[]>> = Object.freeze({
  [PAWN]: [
    '............',
    '............',
    '.....##.....',
    '....####....',
    '....####....',
    '.....##.....',
    '....####....',
    '.....##.....',
    '....####....',
    '...######...',
    '..########..',
    '............',
  ],
  [ROOK]: [
    '............',
    '............',
    '..##.##.##..',
    '..########..',
    '..########..',
    '...######...',
    '...######...',
    '...######...',
    '...######...',
    '..########..',
    '.##########.',
    '............',
  ],
  [KNIGHT]: [
    '............',
    '......##....',
    '.....####...',
    '....######..',
    '...##.#####.',
    '..#########.',
    '.####..####.',
    '.###..#####.',
    '.....#####..',
    '....######..',
    '..#########.',
    '............',
  ],
  [BISHOP]: [
    '............',
    '.....##.....',
    '....####....',
    '...###.##...',
    '...##.###...',
    '...######...',
    '....####....',
    '.....##.....',
    '....####....',
    '...######...',
    '..########..',
    '............',
  ],
  [QUEEN]: [
    '............',
    '.#...##...#.',
    '.#.#.##.#.#.',
    '.##########.',
    '..########..',
    '..########..',
    '...######...',
    '...######...',
    '...######...',
    '..########..',
    '.##########.',
    '............',
  ],
  [KING]: [
    '.....##.....',
    '...######...',
    '.....##.....',
    '..###..###..',
    '.##########.',
    '.##########.',
    '..########..',
    '...######...',
    '...######...',
    '..########..',
    '.##########.',
    '............',
  ],
});

const ART: Readonly<Record<number, Readonly<Record<number, readonly string[]>>>> = Object.freeze({ 8: ART_8, 12: ART_12 });

function build(piece: number, size: number): Uint8Array {
  const art = ART[size]?.[piece];
  const out = new Uint8Array(size * size);
  if (art === undefined) return out;
  const at = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < size && y < size && art[y]![x] === '#';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (at(x, y)) {
        const lit = !at(x - 1, y) || !at(x, y - 1);
        const shade = !at(x + 1, y) || !at(x, y + 1);
        out[i] = lit && !shade ? CELL_LIT : shade && !lit ? CELL_SHADE : CELL_BODY;
      } else if (at(x - 1, y) || at(x + 1, y) || at(x, y - 1) || at(x, y + 1)) out[i] = CELL_OUTLINE;
    }
  }
  return out;
}

const cache = new Map<number, Uint8Array>();

/** The sprite of `piece` (1 pawn … 6 king) at `size` (8 or 12): row-major cell codes. */
export function sprite(piece: number, size: number): Uint8Array {
  const key = piece * 64 + size;
  let s = cache.get(key);
  if (s === undefined) {
    s = build(piece, size);
    cache.set(key, s);
  }
  return s;
}

/**
 * The sprite for a board square of `px × px` pixels: its size, its inset, and whether its outline
 * is drawn (the small sprites go without: at eight pixels an outline is a third of the picture, and
 * cream and ink both stand clear of the mid-tone squares anyway). Undefined below 8 pixels.
 */
export function spriteFor(px: number): { readonly size: number; readonly inset: number; readonly outline: boolean } | undefined {
  if (px >= 12) return { size: 12, inset: Math.floor((px - 12) / 2), outline: true };
  if (px >= 8) return { size: 8, inset: Math.floor((px - 8) / 2), outline: false };
  return undefined;
}

/** A sprite as text (tests and debugging): '#' body, '+' lit, '%' shade, 'o' outline, '.' nothing. */
export function spriteText(piece: number, size: number): string[] {
  const s = sprite(piece, size);
  const rows: string[] = [];
  for (let y = 0; y < size; y++) {
    let row = '';
    for (let x = 0; x < size; x++) row += '.o#+%'[s[y * size + x]!];
    rows.push(row);
  }
  return rows;
}

/** The piece types there are sprites for. */
export const SPRITE_PIECES: readonly number[] = Object.freeze([PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING]);
