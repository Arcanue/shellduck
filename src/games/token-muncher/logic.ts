/**
 * Token Muncher rules. Pure and deterministic: all randomness comes from the seeded RNG
 * stored in the state. `tick` mutates the state it is given (and returns it) so the
 * component can keep one object in a ref and render it at 30 fps.
 */
import { MAZES, type MazeDef } from './mazes.js';

export type Dir = 'up' | 'down' | 'left' | 'right';
/** Also the tie-break order when a bug weighs equally good turns. */
export const DIRS: Dir[] = ['up', 'left', 'down', 'right'];
export const VEC: Record<Dir, [number, number]> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
export const OPPOSITE: Record<Dir, Dir> = { up: 'down', down: 'up', left: 'right', right: 'left' };

export interface Pos {
  x: number;
  y: number;
}

export interface Maze {
  index: number;
  def: MazeDef;
  w: number;
  h: number;
  /** Live tiles: '#' wall, '-' door, 'n' nest, 't' tunnel, '.' token, 'o' Debugger, ' ' empty. */
  tiles: string[][];
  start: Pos;
  /** Bug 0 starts on the exit tile above the door; bugs 1-3 inside the nest. */
  bugStarts: Pos[];
  door: Pos;
  exit: Pos;
  /** Nest tile right below the door: where squashed bugs respawn. */
  home: Pos;
  feature: Pos;
  total: number;
  /** BFS distance from every open tile to the exit tile (eyes use it to fly home). */
  homeDist: number[][];
}

export type BugState = 'house' | 'leaving' | 'active' | 'eyes' | 'entering';

export interface Bug {
  id: number;
  x: number;
  y: number;
  px: number;
  py: number;
  dir: Dir;
  acc: number;
  state: BugState;
  frightened: boolean;
  releaseAt: number;
  reverse: boolean;
}

export interface Player {
  x: number;
  y: number;
  px: number;
  py: number;
  dir: Dir;
  /** Buffered turn, taken at the next opening. */
  want: Dir | null;
  acc: number;
  moving: boolean;
}

export interface Popup {
  x: number;
  y: number;
  text: string;
  color: string;
  /** ms left on screen. */
  t: number;
  /** `State.time` when it appeared (renderers float it up from there). */
  born: number;
}

export interface Bonus {
  kind: number;
  x: number;
  y: number;
  t: number;
}

export type Phase = 'ready' | 'play' | 'dying' | 'clear' | 'over';
export type GameEvent = 'token' | 'power' | 'squash' | 'death' | 'extra' | 'clear' | 'bonus' | 'gameover' | 'level';

export interface State {
  mazes: MazeDef[];
  level: number;
  score: number;
  lives: number;
  extraGiven: boolean;
  maze: Maze;
  player: Player;
  bugs: Bug[];
  phase: Phase;
  phaseT: number;
  readyMs: number;
  /** ms since the round (life) started: drives nest releases. */
  roundT: number;
  /** Even = scatter, odd = chase. */
  modeIdx: number;
  modeT: number;
  frightT: number;
  frightTotal: number;
  /** Bugs squashed during the current Debugger. */
  chain: number;
  bonus: Bonus | null;
  bonusesSpawned: number;
  eaten: number;
  collected: number[];
  popups: Popup[];
  freezeT: number;
  rng: number;
  time: number;
  events: GameEvent[];
}

// ─── Tuning ────────────────────────────────────────────────────────────────────

export const START_LIVES = 3;
export const EXTRA_LIFE_AT = 10_000;
export const TOKEN_POINTS = 10;
export const DEBUGGER_POINTS = 50;
export const READY_MS = 2200;
export const FIRST_READY_MS = 2800;
export const DYING_MS = 1900;
export const CLEAR_MS = 2400;
export const SQUASH_FREEZE_MS = 450;
export const BONUS_MS = 9500;
export const EYES_SPEED = 16;
export const LEAVE_SPEED = 4.5;

export const playerSpeed = (level: number) => Math.min(9.6, 7 + 0.32 * (level - 1));
export const bugSpeed = (level: number) => Math.min(9.3, 6.3 + 0.42 * (level - 1));
export const FRIGHT_FACTOR = 0.55;
export const TUNNEL_FACTOR = 0.5;
export const frightMs = (level: number) => Math.max(1500, 7000 - 1000 * (level - 1));

export function modeSchedule(level: number): number[] {
  if (level <= 2) return [7000, 20000, 7000, 20000, 5000, 20000, 5000, Infinity];
  if (level <= 4) return [6000, 20000, 6000, 22000, 4000, 25000, 3000, Infinity];
  return [5000, 20000, 5000, 25000, 3000, 30000, 2000, Infinity];
}

export const releaseDelays = (level: number) => {
  const k = Math.max(0.35, 1 - 0.15 * (level - 1));
  return [0, 1500, 5000, 9000].map((d) => d * k);
};

export interface BugInfo {
  name: string;
  color: string;
  role: string;
}

export const BUGS: BugInfo[] = [
  { name: 'Segfault', color: '#F0524A', role: 'chases you' },
  { name: 'Race Condition', color: '#C77DFF', role: 'cuts you off' },
  { name: 'Off-by-One', color: '#4FD06A', role: 'pincers you' },
  { name: 'Heisenbug', color: '#F5D547', role: 'shy up close' },
];

export interface BonusInfo {
  glyph: string;
  name: string;
  points: number;
  color: string;
}

export const BONUSES: BonusInfo[] = [
  { glyph: '◈', name: 'Cache Hit', points: 100, color: '#5FD4D4' },
  { glyph: '§', name: 'Spec', points: 300, color: '#F0EEE6' },
  { glyph: '¶', name: 'Prompt', points: 500, color: '#EBA787' },
  { glyph: '▲', name: 'Deploy', points: 700, color: '#8CD084' },
  { glyph: '★', name: 'Gold Star', points: 1000, color: '#F5D547' },
  { glyph: '✦', name: 'Insight', points: 2000, color: '#C48DE0' },
  { glyph: '♦', name: 'Gem', points: 3000, color: '#F28FB4' },
  { glyph: '∑', name: 'Grand Total', points: 5000, color: '#FFFFFF' },
];

export const bonusKind = (level: number) => Math.min(level - 1, BONUSES.length - 1);
export const squashPoints = (chain: number) => 200 * 2 ** Math.min(chain, 3);

// ─── RNG ───────────────────────────────────────────────────────────────────────

/** mulberry32 on the state's seed. */
export function rand(s: { rng: number }): number {
  let t = (s.rng = (s.rng + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// ─── Maze ──────────────────────────────────────────────────────────────────────

export function buildMaze(def: MazeDef, index = 0): Maze {
  const h = def.rows.length;
  const w = def.rows[0]!.length;
  const tiles: string[][] = [];
  let start: Pos = { x: 1, y: 1 };
  let exit: Pos = { x: 1, y: 1 };
  let door: Pos = { x: 1, y: 1 };
  let feature: Pos | null = null;
  const nest: Record<string, Pos> = {};
  let total = 0;
  def.rows.forEach((row, y) => {
    tiles.push(
      [...row].map((c, x) => {
        switch (c) {
          case 'P':
            start = { x, y };
            return ' ';
          case '1':
            exit = { x, y };
            return ' ';
          case 'F':
            feature = { x, y };
            return ' ';
          case '-':
            door = { x, y };
            return '-';
          case '2':
          case '3':
          case '4':
            nest[c] = { x, y };
            return 'n';
          case '.':
          case 'o':
            total++;
            return c;
          default:
            return c;
        }
      }),
    );
  });
  const home = { x: door.x, y: door.y + 1 };
  const bugStarts = [exit, nest['2'] ?? home, nest['3'] ?? home, nest['4'] ?? home];
  const m: Maze = {
    index,
    def,
    w,
    h,
    tiles,
    start,
    bugStarts,
    door,
    exit,
    home,
    feature: feature ?? { x: exit.x, y: exit.y },
    total,
    homeDist: [],
  };
  m.homeDist = bfs(m, exit);
  return m;
}

export function isOpen(m: Maze, x: number, y: number): boolean {
  if (y < 0 || y >= m.h) return false;
  const c = m.tiles[y]![wrapX(m, x)]!;
  return c !== '#' && c !== '-' && c !== 'n';
}

export const wrapX = (m: Maze, x: number) => ((x % m.w) + m.w) % m.w;

/** Can an actor in the open maze move from (x,y) one tile in d? (Tunnels wrap.) */
export function canMove(m: Maze, x: number, y: number, d: Dir): boolean {
  const [dx, dy] = VEC[d];
  return isOpen(m, x + dx, y + dy);
}

function bfs(m: Maze, from: Pos): number[][] {
  const dist = m.tiles.map((r) => r.map(() => Infinity));
  dist[from.y]![from.x] = 0;
  const q: Pos[] = [from];
  for (let i = 0; i < q.length; i++) {
    const p = q[i]!;
    for (const d of DIRS) {
      const [dx, dy] = VEC[d];
      const nx = wrapX(m, p.x + dx);
      const ny = p.y + dy;
      if (!isOpen(m, nx, ny) || dist[ny]![nx] !== Infinity) continue;
      dist[ny]![nx] = dist[p.y]![p.x]! + 1;
      q.push({ x: nx, y: ny });
    }
  }
  return dist;
}

// ─── Setup ─────────────────────────────────────────────────────────────────────

export function newGame(seed = 1, mazes: MazeDef[] = MAZES): State {
  const s: State = {
    mazes,
    level: 1,
    score: 0,
    lives: START_LIVES,
    extraGiven: false,
    maze: buildMaze(mazes[0]!, 0),
    player: { x: 0, y: 0, px: 0, py: 0, dir: 'left', want: null, acc: 0, moving: false },
    bugs: [],
    phase: 'ready',
    phaseT: 0,
    readyMs: FIRST_READY_MS,
    roundT: 0,
    modeIdx: 0,
    modeT: 0,
    frightT: 0,
    frightTotal: 1,
    chain: 0,
    bonus: null,
    bonusesSpawned: 0,
    eaten: 0,
    collected: [],
    popups: [],
    freezeT: 0,
    rng: seed | 0,
    time: 0,
    events: [],
  };
  resetRound(s);
  return s;
}

export function startLevel(s: State, level: number): void {
  s.level = level;
  const idx = (level - 1) % s.mazes.length;
  s.maze = buildMaze(s.mazes[idx]!, idx);
  s.eaten = 0;
  s.bonusesSpawned = 0;
  s.bonus = null;
  resetRound(s);
  s.phase = 'ready';
  s.phaseT = 0;
  s.readyMs = READY_MS;
}

/** Put everyone back on their start tiles (new life or new level). Tokens stay as they are. */
export function resetRound(s: State): void {
  const m = s.maze;
  const p = s.player;
  p.x = p.px = m.start.x;
  p.y = p.py = m.start.y;
  p.dir = 'left';
  p.want = null;
  p.acc = 0;
  p.moving = canMove(m, p.x, p.y, 'left');
  const delays = releaseDelays(s.level);
  s.bugs = m.bugStarts.map((b, id) => ({
    id,
    x: b.x,
    y: b.y,
    px: b.x,
    py: b.y,
    dir: id === 0 ? 'left' : 'up',
    acc: 0,
    state: id === 0 ? 'active' : 'house',
    frightened: false,
    releaseAt: delays[id]!,
    reverse: false,
  }));
  s.roundT = 0;
  s.modeIdx = 0;
  s.modeT = 0;
  s.frightT = 0;
  s.chain = 0;
  s.freezeT = 0;
  s.bonus = null;
  s.popups = [];
}

/** Queue a direction: taken at once if possible, otherwise at the next opening. */
export function setWant(s: State, d: Dir): void {
  s.player.want = d;
}

// ─── Tick ──────────────────────────────────────────────────────────────────────

export function tick(s: State, dt: number): State {
  s.events = [];
  s.time += dt;
  for (const p of s.popups) p.t -= dt;
  s.popups = s.popups.filter((p) => p.t > 0);

  switch (s.phase) {
    case 'ready':
      s.phaseT += dt;
      if (s.phaseT >= s.readyMs) {
        s.phase = 'play';
        s.phaseT = 0;
      }
      break;
    case 'dying':
      s.phaseT += dt;
      if (s.phaseT >= DYING_MS) {
        s.lives -= 1;
        if (s.lives <= 0) {
          s.phase = 'over';
          s.phaseT = 0;
          s.events.push('gameover');
        } else {
          resetRound(s);
          s.phase = 'ready';
          s.phaseT = 0;
          s.readyMs = READY_MS;
        }
      }
      break;
    case 'clear':
      s.phaseT += dt;
      if (s.phaseT >= CLEAR_MS) {
        startLevel(s, s.level + 1);
        s.events.push('level');
      }
      break;
    case 'over':
      s.phaseT += dt;
      break;
    case 'play':
      if (s.freezeT > 0) {
        s.freezeT = Math.max(0, s.freezeT - dt);
        break;
      }
      update(s, dt);
      break;
  }
  return s;
}

function update(s: State, dt: number): void {
  s.roundT += dt;
  s.phaseT += dt;

  // Debugger timer, or the scatter/chase clock (which pauses while bugs are frightened).
  if (s.frightT > 0) {
    s.frightT -= dt;
    if (s.frightT <= 0) {
      s.frightT = 0;
      for (const b of s.bugs) b.frightened = false;
    }
  } else {
    s.modeT += dt;
    const sched = modeSchedule(s.level);
    if (s.modeT >= sched[Math.min(s.modeIdx, sched.length - 1)]!) {
      s.modeT = 0;
      s.modeIdx++;
      for (const b of s.bugs) if (b.state === 'active') b.reverse = true;
    }
  }

  for (const b of s.bugs) if (b.state === 'house' && s.roundT >= b.releaseAt) b.state = 'leaving';

  if (s.bonus) {
    s.bonus.t -= dt;
    if (s.bonus.t <= 0) s.bonus = null;
  }

  const p = s.player;
  p.px = p.x;
  p.py = p.y;
  for (const b of s.bugs) {
    b.px = b.x;
    b.py = b.y;
  }

  movePlayer(s, dt);
  if (s.phase !== 'play' || collide(s)) return;
  for (const b of s.bugs) moveBug(s, b, dt);
  collide(s);
}

// ─── Player ────────────────────────────────────────────────────────────────────

function stepPlayer(s: State): void {
  const p = s.player;
  const [dx, dy] = VEC[p.dir];
  p.x = wrapX(s.maze, p.x + dx);
  p.y += dy;
  eat(s, p.x, p.y);
}

export function movePlayer(s: State, dt: number): void {
  const p = s.player;
  const m = s.maze;

  if (p.want && p.moving && p.want === OPPOSITE[p.dir]) {
    // Instant reversal. Past the half-way mark we finish the step first, so the sprite doesn't jump.
    if (p.acc >= 0.5) {
      stepPlayer(s);
      if (s.phase !== 'play') return;
      p.acc = 0.5;
    } else p.acc = 0;
    p.dir = p.want;
    p.want = null;
  } else if (p.want && p.moving && p.want !== p.dir && p.acc < 0.35 && canMove(m, p.x, p.y, p.want)) {
    // Forgiving corners: a turn pressed just after passing an opening still takes it.
    p.dir = p.want;
    p.want = null;
    p.acc = 0;
  }

  if (!p.moving) {
    if (p.want && canMove(m, p.x, p.y, p.want)) {
      p.dir = p.want;
      p.want = null;
      p.moving = true;
    } else return;
  }

  p.acc += (playerSpeed(s.level) * dt) / 1000;
  while (p.acc >= 1) {
    p.acc -= 1;
    stepPlayer(s);
    if (s.phase !== 'play') return;
    if (p.want && canMove(m, p.x, p.y, p.want)) {
      p.dir = p.want;
      p.want = null;
    }
    if (!canMove(m, p.x, p.y, p.dir)) {
      p.moving = false;
      p.acc = 0;
      break;
    }
  }
}

function addScore(s: State, n: number): void {
  s.score += n;
  if (!s.extraGiven && s.score >= EXTRA_LIFE_AT) {
    s.extraGiven = true;
    s.lives += 1;
    s.events.push('extra');
    s.popups.push({ x: s.player.x, y: s.player.y - 1, text: '+1 LIFE', color: '#8CE08C', t: 1600, born: s.time });
  }
}

export function eat(s: State, x: number, y: number): void {
  const m = s.maze;
  const c = m.tiles[y]![x]!;
  if (c === '.' || c === 'o') {
    m.tiles[y]![x] = ' ';
    s.eaten++;
    if (c === '.') {
      addScore(s, TOKEN_POINTS);
      s.events.push('token');
    } else {
      addScore(s, DEBUGGER_POINTS);
      power(s);
    }
    const spawnAt = [0.3, 0.7];
    if (s.bonusesSpawned < spawnAt.length && s.eaten >= m.total * spawnAt[s.bonusesSpawned]!) {
      s.bonusesSpawned++;
      s.bonus = { kind: bonusKind(s.level), x: m.feature.x, y: m.feature.y, t: BONUS_MS };
    }
  }
  if (s.bonus && s.bonus.x === x && s.bonus.y === y) {
    const info = BONUSES[s.bonus.kind]!;
    addScore(s, info.points);
    s.collected.push(s.bonus.kind);
    s.popups.push({ x, y, text: String(info.points), color: info.color, t: 1400, born: s.time });
    s.events.push('bonus');
    s.bonus = null;
  }
  if (s.eaten >= m.total) {
    s.phase = 'clear';
    s.phaseT = 0;
    s.bonus = null;
    s.events.push('clear');
  }
}

function power(s: State): void {
  s.frightT = s.frightTotal = frightMs(s.level);
  s.chain = 0;
  for (const b of s.bugs) {
    if (b.state === 'eyes' || b.state === 'entering') continue;
    b.frightened = true;
    if (b.state === 'active') b.reverse = true;
  }
  s.events.push('power');
}

// ─── Bugs ──────────────────────────────────────────────────────────────────────

export const isScatter = (s: State) => s.modeIdx % 2 === 0;

export function scatterCorner(m: Maze, id: number): Pos {
  return [
    { x: m.w - 3, y: -3 },
    { x: 2, y: -3 },
    { x: m.w - 1, y: m.h + 2 },
    { x: 0, y: m.h + 2 },
  ][id]!;
}

/** Where a bug is heading in scatter/chase mode: each bug has its own personality. */
export function bugTarget(s: State, b: Bug): Pos {
  const m = s.maze;
  const p = s.player;
  if (isScatter(s)) return scatterCorner(m, b.id);
  switch (b.id) {
    case 0: // Segfault: straight at you.
      return { x: p.x, y: p.y };
    case 1: {
      // Race Condition: gets there first, four tiles ahead of you.
      const [dx, dy] = VEC[p.dir];
      return { x: p.x + 4 * dx, y: p.y + 4 * dy };
    }
    case 2: {
      // Off-by-One: the mirror image of Segfault around you, so the two close in like pincers.
      const sf = s.bugs[0]!;
      return { x: 2 * p.x - sf.x, y: 2 * p.y - sf.y };
    }
    default: {
      // Heisenbug: bold from afar, but loses its nerve when you get close.
      const d2 = (b.x - p.x) ** 2 + (b.y - p.y) ** 2;
      return d2 > 36 ? { x: p.x, y: p.y } : scatterCorner(m, b.id);
    }
  }
}

export function chooseDir(s: State, b: Bug): Dir {
  const m = s.maze;
  if (b.state === 'eyes') {
    let best = b.dir;
    let bestD = Infinity;
    for (const d of DIRS) {
      if (!canMove(m, b.x, b.y, d)) continue;
      const [dx, dy] = VEC[d];
      const dist = m.homeDist[b.y + dy]![wrapX(m, b.x + dx)]!;
      if (dist < bestD) {
        bestD = dist;
        best = d;
      }
    }
    return best;
  }
  const back = OPPOSITE[b.dir];
  if (b.reverse) {
    b.reverse = false;
    if (canMove(m, b.x, b.y, back)) return back;
  }
  const opts = DIRS.filter((d) => d !== back && canMove(m, b.x, b.y, d));
  if (opts.length === 0) return back;
  if (b.frightened) return opts[Math.floor(rand(s) * opts.length)]!;
  const t = bugTarget(s, b);
  let best = opts[0]!;
  let bestD = Infinity;
  for (const d of opts) {
    const [dx, dy] = VEC[d];
    const dist = (b.x + dx - t.x) ** 2 + (b.y + dy - t.y) ** 2;
    if (dist < bestD) {
      bestD = dist;
      best = d;
    }
  }
  return best;
}

export function bugSpeedNow(s: State, b: Bug): number {
  switch (b.state) {
    case 'house':
      return 0;
    case 'leaving':
      return LEAVE_SPEED;
    case 'eyes':
    case 'entering':
      return EYES_SPEED;
    default: {
      let v = bugSpeed(s.level);
      if (b.frightened) v *= FRIGHT_FACTOR;
      if (s.maze.tiles[b.y]![b.x] === 't') v *= TUNNEL_FACTOR;
      return v;
    }
  }
}

export function moveBug(s: State, b: Bug, dt: number): void {
  const m = s.maze;
  b.acc += (bugSpeedNow(s, b) * dt) / 1000;
  while (b.acc >= 1) {
    b.acc -= 1;
    switch (b.state) {
      case 'leaving':
        if (b.x !== m.door.x) {
          b.dir = b.x < m.door.x ? 'right' : 'left';
          b.x += b.x < m.door.x ? 1 : -1;
        } else {
          b.dir = 'up';
          b.y -= 1;
          if (b.y <= m.exit.y) {
            b.y = m.exit.y;
            b.state = 'active';
            b.dir = canMove(m, b.x, b.y, 'left') ? 'left' : 'right';
            b.acc = 0;
          }
        }
        break;
      case 'entering':
        b.dir = 'down';
        b.y += 1;
        if (b.y >= m.home.y) {
          b.y = m.home.y;
          b.state = 'leaving';
          b.frightened = false;
          b.acc = 0;
        }
        break;
      case 'active':
      case 'eyes': {
        const [dx, dy] = VEC[b.dir];
        b.x = wrapX(m, b.x + dx);
        b.y += dy;
        if (b.state === 'eyes' && b.x === m.exit.x && b.y === m.exit.y) {
          b.state = 'entering';
          b.dir = 'down';
          break;
        }
        b.dir = chooseDir(s, b);
        break;
      }
      default:
        b.acc = 0;
    }
  }
}

// ─── Collisions ────────────────────────────────────────────────────────────────

/** Returns true if the player died. */
export function collide(s: State): boolean {
  const p = s.player;
  for (const b of s.bugs) {
    if (b.state !== 'active') continue;
    const same = b.x === p.x && b.y === p.y;
    const swapped = b.x === p.px && b.y === p.py && b.px === p.x && b.py === p.y;
    if (!same && !swapped) continue;
    if (b.frightened) {
      const pts = squashPoints(s.chain);
      s.chain++;
      addScore(s, pts);
      b.state = 'eyes';
      b.frightened = false;
      s.popups.push({ x: b.x, y: b.y, text: String(pts), color: '#7FE8FF', t: 1100, born: s.time });
      s.freezeT = SQUASH_FREEZE_MS;
      s.events.push('squash');
    } else {
      s.phase = 'dying';
      s.phaseT = 0;
      s.frightT = 0;
      s.events.push('death');
      return true;
    }
  }
  return false;
}
