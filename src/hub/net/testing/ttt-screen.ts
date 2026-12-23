/**
 * Reads Tic-Tac-Toe off a screen in the pty harness, as the game draws it between two hubs: which
 * cells are free, whose mark is where, whose move it is and the score. For the LAN harness test and
 * the gates (scripts/gate/net-*.mts); no vitest in here.
 *
 * Read the board on the screen of the player who **waits**: on the other one the cursor hides the
 * number of its cell behind a faint mark. The marks are told apart in windows of 80 columns, where
 * they are drawn one pixel to a half cell; in larger ones a taken cell reads '#'.
 */

export interface TttScreen {
  /** Nine cells: '.' free, 'X', 'O', or '#' for a mark that could not be told. */
  readonly board: string;
  /** This player is to move. */
  readonly yourMove: boolean;
  /** Rounds won by X and by O, and drawn. */
  readonly score: readonly [number, number] | undefined;
  readonly drawn: number;
  /** The middle of each cell, for clicks (column and row). */
  readonly middles: readonly { readonly x: number; readonly y: number }[];
}

const columns = (line: string): string[] => [...line];
const INK = /[\u2580-\u259f]/u;

/** The first and last column with a half block, as a width; 0 without one. */
function inkWidth(cells: readonly string[]): number {
  const at = cells.flatMap((c, i) => (INK.test(c) ? [i] : []));
  return at.length === 0 ? 0 : at.at(-1)! - at[0]! + 1;
}

/** The game on this screen; undefined while its board is not there (or a card lies over it). */
export function readTtt(s: { readonly lines: readonly string[] }): TttScreen | undefined {
  const rows = s.lines.map(columns);
  const crossings = rows.flatMap((r, y) => {
    const at = r.flatMap((c, x) => (c === '┼' ? [x] : []));
    return at.length === 2 ? [{ y, at }] : [];
  });
  if (crossings.length !== 2) return undefined;
  const [top, bottom] = [crossings[0]!, crossings[1]!];
  const [x1, x2] = [top.at[0]!, top.at[1]!];
  const width = x2 - x1 - 1;
  const height = bottom.y - top.y - 1;
  const lefts = [x1 - width, x1 + 1, x2 + 1];
  const tops = [top.y - height, top.y + 1, bottom.y + 1];
  let board = '';
  const middles: { x: number; y: number }[] = [];
  for (const y of tops) {
    for (const x of lefts) {
      const cell = Array.from({ length: height }, (_, i) => (rows[y + i] ?? []).slice(x, x + width));
      const number = String(middles.length + 1);
      middles.push({ x: x + (width >> 1), y: y + (height >> 1) });
      // After the last move the free cells lose their numbers too: they are the empty ones.
      if (cell[0]?.includes(number) === true || cell.every((r) => inkWidth(r) === 0)) {
        board += '.';
        continue;
      }
      // An X is widest at its first row, an O at its second.
      const [first, second] = [inkWidth(cell[0] ?? []), inkWidth(cell[1] ?? [])];
      board += first === 0 || second === 0 || first === second ? '#' : first > second ? 'X' : 'O';
    }
  }
  const text = s.lines.join('\n');
  // A toast may cover the end of the line, after the second number.
  const score = /X +\S+ +(\d+) +(?:(\d+) drawn +)?(\d+)(?!\d)/.exec(text);
  return { board, yourMove: text.includes('Your move'), score: score === null ? undefined : [Number(score[1]), Number(score[3])], drawn: Number(score?.[2] ?? 0), middles };
}
