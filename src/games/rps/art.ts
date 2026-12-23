/**
 * Pixel-art hands for Rock Paper Scissors, drawn with half blocks (one pixel = one column by half a
 * row, so pixels come out roughly square). Pure data + a renderer into Grid cells. No React.
 */
import type { Cell } from '../../ui/Grid.js';
import { mix } from '../../ui/theme.js';
import type { Move } from './logic.js';

/**
 * Hands face right (yours); Claude's are mirrored. 30 px wide, 16 px tall.
 * K outline · H highlight · S skin · D shadow · A sleeve · B sleeve shadow · W cuff · L sleeve light
 */
const MAPS: Record<Move, string[]> = {
  rock: [
    '..............................',
    '.........KKKKKKKKK............',
    '.......KKHHHHHHHHHKK..........',
    'LLLLLWKHHSSSSSSSSSHHK.........',
    'AAAAAWKSSSSSSSSSSSSSSK........',
    'AAAAAWKSSSSSSKKKKKKKKKK.......',
    'AAAAAWKSSSSSKHHHHHHHHHHK......',
    'AAAAAWKSSSSSKSSSSSSSSSSDK.....',
    'AAAAAWKSSSSSKKKKKKKKKKKKK.....',
    'AAAAAWKSSSSKHHHHHHHHHHHHK.....',
    'BBBBBWKDSSSKSSSSSSSSSSSDK.....',
    'BBBBBWKDDSSKKKKKKKKKKKKK......',
    'BBBBBWKDDDKHHHHHHHHHHHK.......',
    '......KKDDKSSSSSSSSSSDK.......',
    '........KKKKKKKKKKKKKK........',
    '..............................',
  ],
  paper: [
    '..............................',
    '.........KKKKKKKKK............',
    '.......KKHHHHHHHHHKKKKKK......',
    'LLLLLWKHHSSSSSSSSSHHHHHHK.....',
    'AAAAAWKSSSSSSSSSSSSSSSSDDK....',
    'AAAAAWKSSSSSSKKKKKKKKKKKKKKKK.',
    'AAAAAWKSSSSSSHHHHHHHHHHHHHHHHK',
    'AAAAAWKSSSSSSSSSSSSSSSSSSSSSDK',
    'AAAAAWKSSSSSSKKKKKKKKKKKKKKKKK',
    'AAAAAWKSSSSSSHHHHHHHHHHHHHHHK.',
    'BBBBBWKDSSSSSSSSSSSSSSSSSSSDK.',
    'BBBBBWKDDSSSSKKKKKKKKKKKKKKK..',
    'BBBBBWKDDDSSSHHHHHHHHHHHHHK...',
    '......KKDDDDDSSSSSSSSSSSSDK...',
    '........KKKKKKKKKKKKKKKKKK....',
    '..............................',
  ],
  scissors: [
    '...........................KK.',
    '.........KKKKKKKKK......KKKHHK',
    '.......KKHHHHHHHHHK..KKKHHHSSK',
    'LLLLLWKHHSSSSSSSSSHKKHHHSSSDK.',
    'AAAAAWKSSSSSSSSSSSSHHSSSDDKK..',
    'AAAAAWKSSSSSSSSSSSSSSSDKKK....',
    'AAAAAWKSSSSSSSSSSSSSSSKK......',
    'AAAAAWKSSSSSSSSSSSSSSSHHKKK...',
    'AAAAAWKSSSSSSKKKKKKKKSSSHHHKK.',
    'AAAAAWKSSSSSKHHHHHHHK.KKSSSSDK',
    'BBBBBWKDSSSSKSSSSSSDK...KKDDDK',
    'BBBBBWKDDSSSKKKKKKKK......KKK.',
    'BBBBBWKDDDSKHHHHHHHK..........',
    '......KKDDDKSSSSSSDK..........',
    '........KKKKKKKKKKK...........',
    '..............................',
  ],
};

export const HAND_PX_W = 30;
export const HAND_PX_H = 16;

export interface HandPalette {
  K: string;
  H: string;
  S: string;
  D: string;
  A: string;
  B: string;
  W: string;
  L: string;
}

export const YOU_PALETTE: HandPalette = {
  K: '#4A2C20',
  H: '#FFE2C8',
  S: '#F3C39C',
  D: '#CF9670',
  A: '#3FC4BA',
  B: '#2A8E87',
  W: '#E8FFFC',
  L: '#7FEDE4',
};

export const CLAUDE_PALETTE: HandPalette = {
  K: '#4A1F10',
  H: '#F8C2A4',
  S: '#E2825F',
  D: '#B05A36',
  A: '#EDE3D3',
  B: '#B9AD9C',
  W: '#E2825F',
  L: '#FFFFFF',
};

/** Fade a palette toward a color (dimming a loser, greying an idle hand). */
export function fadePalette(p: HandPalette, to: string, t: number): HandPalette {
  const out = { ...p };
  for (const k of Object.keys(out) as (keyof HandPalette)[]) out[k] = mix(out[k], to, t);
  return out;
}

/**
 * Render a hand into terminal cells.
 * `offsetPx` moves the hand down inside a canvas `canvasPxH` pixels tall (for bobbing),
 * `halo` paints a glow around the silhouette, `mirror` flips it to face left.
 */
export function handCells({
  move,
  palette,
  mirror = false,
  offsetPx = 0,
  canvasPxH = HAND_PX_H,
  halo,
  haloBg,
}: {
  move: Move;
  palette: HandPalette;
  mirror?: boolean;
  offsetPx?: number;
  canvasPxH?: number;
  halo?: string;
  /** Fills the empty area of the canvas (behind the halo). */
  haloBg?: string | ((x: number, y: number) => string | undefined);
}): Cell[][] {
  const src = MAPS[move].map((r) => (mirror ? [...r].reverse().join('') : r));
  const W = HAND_PX_W;
  const H = canvasPxH + (canvasPxH % 2);
  const px: (string | undefined)[][] = Array.from({ length: H }, () => Array<string | undefined>(W).fill(undefined));
  src.forEach((row, y) => {
    const yy = y + offsetPx;
    if (yy < 0 || yy >= H) return;
    [...row].forEach((ch, x) => {
      if (ch !== '.') px[yy]![x] = palette[ch as keyof HandPalette];
    });
  });
  if (halo) {
    const solid = px.map((r) => r.map((c) => c !== undefined));
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        if (solid[y]![x]) continue;
        let near = false;
        for (let dy = -2; dy <= 2 && !near; dy++)
          for (let dx = -2; dx <= 2 && !near; dx++) if (Math.abs(dy) + Math.abs(dx) <= 2 && solid[y + dy]?.[x + dx]) near = true;
        if (near) px[y]![x] = halo;
        else if (haloBg) px[y]![x] = typeof haloBg === 'function' ? haloBg(x, y) : haloBg;
      }
  } else if (haloBg) {
    px.forEach((r, y) => {
      for (let x = 0; x < W; x++) r[x] ??= typeof haloBg === 'function' ? haloBg(x, y) : haloBg;
    });
  }
  const rows: Cell[][] = [];
  for (let y = 0; y < H; y += 2) {
    const row: Cell[] = [];
    for (let x = 0; x < W; x++) {
      const t = px[y]![x];
      const b = px[y + 1]![x];
      if (!t && !b) row.push({ ch: ' ' });
      else if (t && !b) row.push({ ch: '▀', fg: t });
      else if (!t && b) row.push({ ch: '▄', fg: b });
      else if (t === b) row.push({ ch: '█', fg: t });
      else row.push({ ch: '▀', fg: t, bg: b });
    }
    rows.push(row);
  }
  return rows;
}
