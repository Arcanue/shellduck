/**
 * Original Token Muncher mazes. Each maze is written as its left half plus the centre column
 * (17 chars, x = 0..16) and mirrored to 33 tiles wide by `mirror`. 17 rows tall.
 *
 *   #  wall              .  token             o  Debugger (power-up)
 *   t  tunnel (no token, slows bugs)          (space)  empty path
 *   -  bug-nest door     n  nest interior     2 3 4  nest start spots (mirroring turns 2 into 4)
 *   1  first bug start / nest exit tile       P  player start
 *   F  feature tile: bonus items and the READY! text appear here
 */

export interface MazeDef {
  name: string;
  /** Wall gradient, top-left to bottom-right. */
  wall: [string, string];
  rows: string[];
}

function mirror(half: string[]): string[] {
  return half.map((row) => {
    const left = row.slice(0, row.length - 1);
    const right = [...left]
      .reverse()
      .map((c) => (c === '2' ? '4' : c))
      .join('');
    return row + right;
  });
}

export const MAZES: MazeDef[] = [
  {
    name: 'Context Window',
    wall: ['#6A7BF2', '#B07CE8'],
    rows: mirror([
      '#################',
      '#o......#........',
      '#.#####.#.###.##.',
      '#................',
      '#.####.######.###',
      '#....#.....#....1',
      '####.#####.#.###-',
      'tttt.......#.#2n3',
      '#######.##.#.####',
      '#.............  F',
      '#.###.####.##.###',
      '#.......#........',
      '###.###.#.###.###',
      '#...............P',
      '#.####.####.#####',
      '#o...............',
      '#################',
    ]),
  },
  {
    name: 'Stack Trace',
    wall: ['#2FB5A4', '#5B8DEF'],
    rows: mirror([
      '#################',
      '#o........#......',
      '#.###.###.#.##.##',
      '#................',
      '###.###.####.###.',
      'ttt.......#......',
      '######.##.#.##.##',
      '#....#.......#..1',
      '#.##.####.##.###-',
      '#..........#.#2n3',
      '#.####.###.#.####',
      '#.............  F',
      '####.###.####.###',
      'ttt.............P',
      '###.###.###.####.',
      '###o.............',
      '#################',
    ]),
  },
  {
    name: 'Token Bucket',
    wall: ['#E0668E', '#8A6BF0'],
    rows: mirror([
      '#################',
      '#o....#.....#....',
      '#.###.#.###.#.###',
      '#...............1',
      '###.####.###.###-',
      '##.........#.#2n3',
      '##.###.###.#.####',
      '#.............  F',
      '#.##.###.###.####',
      '#.....#.........#',
      '#####.#.##.####.#',
      'ttt..............',
      '####.###.###.####',
      '#.........#.....P',
      '#.###.###.#.##.##',
      '#o...............',
      '#################',
    ]),
  },
];
