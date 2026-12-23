/**
 * The hands, as data: half-block pixel art (30×16 pixels, one pixel = one column by half a row, so
 * pixels come out about square) and small ASCII art for terminals without half blocks. Both face
 * right (seat 0, on the left); the renderer mirrors them for seat 1. Drawn for the classic game
 * (art.ts) and kept here without its Ink imports, since an engine module reaches only contracts.
 *
 * Pixel keys: K outline · H highlight · S skin · D shadow · A sleeve · B sleeve shadow · W cuff ·
 * L sleeve light · `.` empty.
 */

export const HAND_PX_W = 30;
export const HAND_PX_H = 16;

/** Pixel maps by throw (0 rock, 1 paper, 2 scissors). */
export const HAND_MAPS: readonly (readonly string[])[] = Object.freeze([
  // Rock.
  [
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
  // Paper.
  [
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
  // Scissors.
  [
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
]);

/** ASCII hands by throw, 18 columns by 6 rows, facing right. */
export const HAND_ASCII: readonly (readonly string[])[] = Object.freeze([
  Object.freeze(['    _______', "---'   ____)", '      (_____)', '      (_____)', '      (____)', '---.__(___)']),
  Object.freeze(['    _______', "---'   ____)____", '          ______)', '          _______)', '         _______)', '---.__________)']),
  Object.freeze(['    _______', "---'   ____)____", '          ______)', '       __________)', '      (____)', '---.__(___)']),
]);
export const ASCII_W = 18;

const MIRROR: Readonly<Record<string, string>> = Object.freeze({ '(': ')', ')': '(', '/': '\\', '\\': '/' });

/** An ASCII hand row padded to ASCII_W and, for seat 1, mirrored to face left. */
export function asciiRow(row: string, mirror: boolean): string {
  const padded = row.padEnd(ASCII_W).slice(0, ASCII_W);
  if (!mirror) return padded;
  let out = '';
  for (let i = padded.length - 1; i >= 0; i--) {
    const ch = padded[i]!;
    out += MIRROR[ch] ?? ch;
  }
  return out;
}
