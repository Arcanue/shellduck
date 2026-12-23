import { describe, expect, it } from 'vitest';
import {
  BONUSES,
  CLEAR_MS,
  DEBUGGER_POINTS,
  DYING_MS,
  EXTRA_LIFE_AT,
  START_LIVES,
  TOKEN_POINTS,
  buildMaze,
  canMove,
  isOpen,
  newGame,
  playerSpeed,
  setWant,
  tick,
  type State,
} from './logic.js';
import { MAZES } from './mazes.js';

/** Game in play phase with all bugs parked in the nest forever, so the player can move alone. */
function solo(seed = 7): State {
  const s = newGame(seed);
  s.phase = 'play';
  s.phaseT = 0;
  for (const b of s.bugs) {
    b.state = 'house';
    b.releaseAt = Infinity;
    b.x = s.maze.home.x;
    b.y = s.maze.home.y;
  }
  return s;
}

/** Advance until the player has taken exactly n more steps (or the phase changes). */
function steps(s: State, n: number): void {
  const ms = 1000 / playerSpeed(s.level);
  for (let i = 0; i < n; i++) tick(s, ms + 0.01);
}

function place(s: State, x: number, y: number, dir: State['player']['dir']) {
  const p = s.player;
  p.x = p.px = x;
  p.y = p.py = y;
  p.dir = dir;
  p.acc = 0;
  p.moving = canMove(s.maze, x, y, dir);
  p.want = null;
}

describe('mazes', () => {
  it('has at least 3 layouts that fit 34x19 tiles', () => {
    expect(MAZES.length).toBeGreaterThanOrEqual(3);
    for (const def of MAZES) {
      expect(def.rows[0]!.length).toBeLessThanOrEqual(34);
      expect(def.rows.length).toBeLessThanOrEqual(19);
      expect(new Set(def.rows.map((r) => r.length)).size).toBe(1);
    }
  });

  it('every layout has a tunnel, a nest with a door, and no dead ends', () => {
    for (const def of MAZES) {
      const m = buildMaze(def);
      expect(m.tiles[m.door.y]![m.door.x]).toBe('-');
      expect(m.tiles[m.home.y]![m.home.x]).toBe('n');
      expect(m.tiles.some((r) => r[0] !== '#' && r[m.w - 1] !== '#')).toBe(true);
      for (let y = 0; y < m.h; y++)
        for (let x = 0; x < m.w; x++) {
          if (!isOpen(m, x, y)) continue;
          const exits = (['up', 'down', 'left', 'right'] as const).filter((d) => canMove(m, x, y, d)).length;
          expect(exits, `${def.name} ${x},${y}`).toBeGreaterThanOrEqual(2);
          // Every open tile is reachable from the exit tile (eyes can always get home).
          expect(m.homeDist[y]![x]).toBeLessThan(Infinity);
        }
    }
  });
});

describe('movement', () => {
  it('moves one tile per step and stops at walls', () => {
    const s = solo();
    // Context Window: row 13 is a long corridor; tile (1,13) has a wall to its left.
    place(s, 3, 13, 'left');
    steps(s, 1);
    expect(s.player.x).toBe(2);
    steps(s, 1);
    expect(s.player.x).toBe(1);
    steps(s, 3);
    expect(s.player.x).toBe(1);
    expect(s.player.moving).toBe(false);
  });

  it('never enters a wall', () => {
    const s = solo();
    place(s, 1, 13, 'down'); // (1,14) is open, (1,15) open, (1,16) border
    steps(s, 6);
    expect(s.player.y).toBe(15);
    expect(isOpen(s.maze, s.player.x, s.player.y)).toBe(true);
  });

  it('buffers a turn until the next opening', () => {
    const s = solo();
    // Moving right along row 13 from x=1; the first opening upward is at x=3 (column 3 runs up through row 12).
    place(s, 1, 13, 'right');
    expect(canMove(s.maze, 2, 13, 'up')).toBe(false);
    expect(canMove(s.maze, 3, 13, 'up')).toBe(true);
    setWant(s, 'up');
    steps(s, 1);
    expect(s.player).toMatchObject({ x: 2, y: 13 });
    steps(s, 1);
    expect(s.player).toMatchObject({ x: 3, y: 13, dir: 'up' });
    steps(s, 1);
    expect(s.player).toMatchObject({ x: 3, y: 12 });
  });

  it('keeps moving straight while the queued direction is blocked', () => {
    const s = solo();
    place(s, 4, 13, 'right');
    setWant(s, 'down'); // (5,14) is a wall, (6,14) is open
    steps(s, 1);
    expect(s.player).toMatchObject({ x: 5, y: 13, dir: 'right' });
    steps(s, 1);
    expect(s.player).toMatchObject({ x: 6, y: 13, dir: 'down' });
  });

  it('reverses instantly', () => {
    const s = solo();
    place(s, 8, 13, 'right');
    steps(s, 1);
    expect(s.player.x).toBe(9);
    setWant(s, 'left');
    steps(s, 1);
    expect(s.player).toMatchObject({ x: 8, dir: 'left' });
  });

  it('wraps through the tunnel', () => {
    const s = solo();
    const m = s.maze;
    const row = m.tiles.findIndex((r) => r[0] === 't');
    place(s, 1, row, 'left');
    steps(s, 1);
    expect(s.player.x).toBe(0);
    steps(s, 1);
    expect(s.player).toMatchObject({ x: m.w - 1, y: row });
    steps(s, 1);
    expect(s.player.x).toBe(m.w - 2);
  });
});

describe('eating', () => {
  it('eats tokens for points', () => {
    const s = solo();
    place(s, 3, 13, 'left');
    expect(s.maze.tiles[13]![2]).toBe('.');
    steps(s, 1);
    expect(s.maze.tiles[13]![2]).toBe(' ');
    expect(s.score).toBe(TOKEN_POINTS);
    expect(s.eaten).toBe(1);
  });

  it('a Debugger frightens the bugs and squashing them scores 200, 400, 800, 1600', () => {
    const s = solo();
    place(s, 1, 14, 'down'); // Debugger at (1,15)
    for (const b of s.bugs) {
      b.state = 'active';
      b.x = 20;
      b.y = 13;
      b.dir = 'left';
    }
    steps(s, 1);
    expect(s.score).toBe(DEBUGGER_POINTS);
    expect(s.frightT).toBeGreaterThan(0);
    expect(s.bugs.every((b) => b.frightened)).toBe(true);
    const points: number[] = [];
    for (const b of s.bugs) {
      // Drop each bug right where the player stands.
      b.x = s.player.x;
      b.y = s.player.y;
      const before = s.score;
      tick(s, 1);
      expect(b.state).toBe('eyes');
      points.push(s.score - before);
      s.freezeT = 0;
    }
    expect(points).toEqual([200, 400, 800, 1600]);
  });

  it('touching a bug that is not frightened costs a life', () => {
    const s = solo();
    place(s, 5, 13, 'left');
    const b = s.bugs[0]!;
    b.state = 'active';
    b.x = 4;
    b.y = 13;
    b.dir = 'right';
    tick(s, 200);
    expect(s.phase).toBe('dying');
    tick(s, DYING_MS);
    expect(s.lives).toBe(START_LIVES - 1);
    expect(s.phase).toBe('ready');
    expect(s.player).toMatchObject(s.maze.start);
  });

  it('losing the last life ends the game', () => {
    const s = solo();
    s.lives = 1;
    s.phase = 'dying';
    tick(s, DYING_MS);
    expect(s.phase).toBe('over');
    expect(s.events).toContain('gameover');
  });

  it('awards an extra life at 10,000', () => {
    const s = solo();
    s.score = EXTRA_LIFE_AT - TOKEN_POINTS;
    place(s, 3, 13, 'left');
    steps(s, 1);
    expect(s.lives).toBe(START_LIVES + 1);
    steps(s, 1);
    expect(s.lives).toBe(START_LIVES + 1);
  });

  it('spawns a bonus item after 30% of the tokens and it can be eaten', () => {
    const s = solo();
    const m = s.maze;
    // Pretend most of the first 30% is gone, then eat one more token.
    s.eaten = Math.ceil(m.total * 0.3) - 1;
    place(s, 3, 13, 'left');
    steps(s, 1);
    expect(s.bonus).not.toBeNull();
    const f = m.feature;
    place(s, f.x + 1, f.y, 'left');
    const before = s.score;
    steps(s, 1);
    expect(s.score - before).toBe(BONUSES[0]!.points);
    expect(s.collected).toEqual([0]);
  });

  it('clears the level when the last token is eaten, then moves on to the next maze', () => {
    const s = solo();
    const m = s.maze;
    for (const row of m.tiles) for (let x = 0; x < row.length; x++) if (row[x] === '.' || row[x] === 'o') row[x] = ' ';
    m.tiles[13]![2] = '.';
    s.eaten = m.total - 1;
    place(s, 3, 13, 'left');
    steps(s, 1);
    expect(s.phase).toBe('clear');
    tick(s, CLEAR_MS);
    expect(s.level).toBe(2);
    expect(s.maze.def.name).toBe(MAZES[1]!.name);
    expect(s.phase).toBe('ready');
    expect(s.eaten).toBe(0);
  });
});

describe('bugs', () => {
  it('leave the nest and chase deterministically for a given seed', () => {
    const run = () => {
      const s = newGame(42);
      for (let i = 0; i < 600; i++) tick(s, 33);
      return s.bugs.map((b) => `${b.state}:${b.x},${b.y}`).join(' ');
    };
    expect(run()).toBe(run());
  });

  it('eyes fly home and the bug respawns', () => {
    const s = solo();
    place(s, 1, 13, 'left');
    const b = s.bugs[0]!;
    b.state = 'eyes';
    b.x = 1;
    b.y = 1;
    b.dir = 'right';
    for (let i = 0; i < 400 && (b.state as string) !== 'active'; i++) tick(s, 33);
    expect(b.state).toBe('active');
    expect({ x: b.x, y: b.y }).toEqual(s.maze.exit);
  });

  it('the tunnel slows bugs down', () => {
    const s = solo();
    const m = s.maze;
    const row = m.tiles.findIndex((r) => r[0] === 't');
    const b = s.bugs[0]!;
    b.state = 'active';
    b.x = 2;
    b.y = row;
    b.dir = 'left';
    const b2 = s.bugs[1]!;
    b2.state = 'active';
    b2.x = 9;
    b2.y = 13;
    b2.dir = 'left';
    place(s, 30, 3, 'left');
    tick(s, 300);
    const inTunnel = 2 - b.x;
    const outside = 9 - b2.x;
    expect(inTunnel).toBeLessThan(outside);
  });
});
