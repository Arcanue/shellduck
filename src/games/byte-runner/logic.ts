/**
 * Byte Runner: pure platformer rules (no React, no I/O).
 *
 * Units: one tile = one terminal cell. x grows right, y grows down. Velocities are cells/second.
 * The hero is a 2×2 box whose (x, y) is its top-left corner, stored as floats for smooth motion.
 *
 * Terminals send no key-up events, so input is modelled as presses:
 *  - a left/right press "holds" the run direction for a short window that each key-repeat refreshes;
 *    when the window runs out the velocity decays smoothly.
 *  - a jump press is buffered for a moment (jump buffering) and also works a moment after walking
 *    off a ledge (coyote time). A fresh second press in mid-air gives a smaller double jump.
 */
import { LEVELS, type LevelDef } from './levels.js';
import { dcos, dsin } from './trig.js';

export const PHYS = {
  gravity: 70,
  fallMul: 1.15, // a bit heavier on the way down: snappier arcs
  maxFall: 28,
  runSpeed: 13,
  accelGround: 85,
  accelAir: 55,
  turnMul: 1.6, // extra grip when reversing
  decelGround: 60,
  decelAir: 9, // momentum carries through jumps (terminals stop repeating a held arrow when space is pressed)
  jumpV: 24.5,
  doubleJumpV: 18,
  springV: 36,
  stompV: 17,
  coyote: 0.1,
  jumpBuffer: 0.14,
  firstHold: 0.34, // first press: long enough to bridge the OS key-repeat delay
  repeatHold: 0.19, // each key-repeat refreshes the run for this long
  repeatGap: 0.12, // presses closer than this count as key-repeat
  conveyor: 6,
  invuln: 1.6,
} as const;

export const HERO_W = 2;
export const HERO_H = 2;
export const ENEMY_W = 2;
export const PLATFORM_W = 4;
export const H_RANGE = 10;
export const V_RANGE = 6;
export const PLATFORM_PERIOD = 4; // seconds
export const FIREWALL_PERIOD = 2; // seconds; on for the first half (shifted per column)
export const FIREWALL_WARN = 0.35;
export const WALKER_SPEED = 3.2;
export const FLYER_RANGE = 3.5;

const EPS = 1e-4;

export type Status = 'play' | 'dead' | 'portal';

export interface Player {
  x: number;
  y: number;
  vx: number;
  vy: number;
  onGround: boolean;
  platform: number; // index of the moving platform we stand on, or -1
  coyote: number;
  jumpBuffer: number;
  jumpFresh: boolean;
  canDouble: boolean;
  runDir: -1 | 0 | 1;
  runTimer: number;
  lastDirT: number;
  lastJumpT: number;
  dropT: number;
  facing: -1 | 1;
  airTime: number;
  squash: number; // > 0 right after a hard landing
  doubleT: number; // > 0 right after a double jump (for a little flourish)
}

export interface Platform {
  kind: 'h' | 'v';
  x0: number;
  y0: number;
  x: number;
  y: number;
  px: number;
  py: number;
  phase: number;
}

export interface Enemy {
  kind: 'walker' | 'flyer';
  x: number;
  y: number;
  vx: number;
  x0: number;
  y0: number;
  phase: number;
  alive: boolean;
  deadT: number;
}

export interface Pickup {
  kind: 'bit' | 'chip';
  x: number;
  y: number;
  taken: boolean;
}

export interface Checkpoint {
  x: number;
  y: number;
  active: boolean;
}

export interface World {
  def: LevelDef;
  w: number;
  h: number;
  tiles: string[][];
  platforms: Platform[];
  enemies: Enemy[];
  pickups: Pickup[];
  checkpoints: Checkpoint[];
  springs: Map<number, number>; // key y*w+x -> time of last bounce
  portal: { x: number; y: number };
  start: { x: number; y: number };
  totalBits: number;
}

export type GameEvent =
  | { type: 'jump' | 'double' | 'land' | 'spring' | 'checkpoint' | 'portal'; x: number; y: number }
  | { type: 'stomp'; x: number; y: number; points: number }
  | { type: 'bit' | 'chip'; x: number; y: number; points: number }
  | { type: 'die'; x: number; y: number; cause: 'spike' | 'firewall' | 'bug' | 'pit' };

export interface Game {
  levelIndex: number;
  world: World;
  player: Player;
  t: number; // level clock (seconds)
  score: number;
  bits: number;
  lives: number;
  status: Status;
  respawn: { x: number; y: number };
  invuln: number;
  chain: number;
  events: GameEvent[];
}

// ---------------------------------------------------------------- tiles

const SOLID = new Set(['#', 'S', '=', '<', '>', 'X']);
export const isSolid = (c: string) => SOLID.has(c);
/** Tiles you can stand on but jump up through. */
export const isOneWay = (c: string) => c === '-';

export function tileAt(w: World, x: number, y: number): string {
  if (x < 0 || x >= w.w) return '#';
  if (y < 0 || y >= w.h) return ' ';
  return w.tiles[y]![x]!;
}

export function firewallState(t: number, x: number): 'on' | 'warn' | 'off' {
  const ph = (((t + x * 0.5) % FIREWALL_PERIOD) + FIREWALL_PERIOD) % FIREWALL_PERIOD;
  if (ph < FIREWALL_PERIOD / 2) return 'on';
  if (ph > FIREWALL_PERIOD - FIREWALL_WARN) return 'warn';
  return 'off';
}

// ---------------------------------------------------------------- level parsing

/**
 * Map legend:
 *   #  circuit board (solid)     S  server rack (solid)     =  steel girder (solid)
 *   <  >  conveyor belts (solid, carry you left/right)     -  data platform (one-way)
 *   ^  spike glitch (deadly)     |  firewall beam (on/off)   s  spring (one-way, launches)
 *   o  bit                       *  golden chip (+1 life)    c  checkpoint
 *   w  crawling bug              f  flying bug               HHHH / VVVV  moving platform (horizontal / vertical)
 *   P  hero start (bottom-left cell)   O  deploy portal (bottom-left cell of a 4×4 ring)
 */
export function parseLevel(def: LevelDef): World {
  const rows = def.map;
  const h = rows.length;
  const w = Math.max(...rows.map((r) => r.length));
  const tiles: string[][] = [];
  const world: World = {
    def,
    w,
    h,
    tiles,
    platforms: [],
    enemies: [],
    pickups: [],
    checkpoints: [],
    springs: new Map(),
    portal: { x: -99, y: -99 },
    start: { x: 2, y: h - 3 },
    totalBits: 0,
  };
  for (let y = 0; y < h; y++) {
    const src = rows[y]!.padEnd(w, ' ');
    const row: string[] = [];
    for (let x = 0; x < w; x++) {
      const c = src[x]!;
      let tile = c;
      switch (c) {
        case 'P':
          world.start = { x, y: y - 1 };
          tile = ' ';
          break;
        case 'O':
          world.portal = { x, y };
          tile = ' ';
          break;
        case 'o':
        case '*':
          world.pickups.push({ kind: c === 'o' ? 'bit' : 'chip', x, y, taken: false });
          if (c === 'o') world.totalBits++;
          tile = ' ';
          break;
        case 'c':
          world.checkpoints.push({ x, y, active: false });
          tile = ' ';
          break;
        case 'w':
        case 'f':
          if (src[x - 1] !== c) {
            world.enemies.push({
              kind: c === 'w' ? 'walker' : 'flyer',
              x,
              y,
              x0: x,
              y0: y,
              vx: c === 'w' ? -WALKER_SPEED : 0,
              phase: (x * 0.37) % (Math.PI * 2),
              alive: true,
              deadT: 0,
            });
          }
          tile = ' ';
          break;
        case 'H':
        case 'V':
          if (src[x - 1] !== c) {
            world.platforms.push({ kind: c === 'H' ? 'h' : 'v', x0: x, y0: y, x, y, px: x, py: y, phase: 0 });
          }
          tile = ' ';
          break;
        case '.':
          tile = ' ';
          break;
      }
      row.push(tile);
    }
    tiles.push(row);
  }
  return world;
}

// ---------------------------------------------------------------- game setup

export function newPlayer(x: number, y: number): Player {
  return {
    x,
    y,
    vx: 0,
    vy: 0,
    onGround: false,
    platform: -1,
    coyote: 0,
    jumpBuffer: 0,
    jumpFresh: false,
    canDouble: true,
    runDir: 0,
    runTimer: 0,
    lastDirT: -1,
    lastJumpT: -1,
    dropT: 0,
    facing: 1,
    airTime: 0,
    squash: 0,
    doubleT: 0,
  };
}

export function createGame(level: number | LevelDef = 0, carry?: { score: number; lives: number; bits: number }): Game {
  const world = parseLevel(typeof level === 'number' ? LEVELS[level]! : level);
  return {
    levelIndex: typeof level === 'number' ? level : -1,
    world,
    player: newPlayer(world.start.x, world.start.y),
    t: 0,
    score: carry?.score ?? 0,
    bits: carry?.bits ?? 0,
    lives: carry?.lives ?? 3,
    status: 'play',
    respawn: { ...world.start },
    invuln: 0,
    chain: 0,
    events: [],
  };
}

// ---------------------------------------------------------------- input

export function pressDir(g: Game, dir: -1 | 1): void {
  const p = g.player;
  const repeat = p.runDir === dir && g.t - p.lastDirT < PHYS.repeatGap;
  p.runDir = dir;
  p.runTimer = Math.max(p.runDir === dir && p.runTimer > 0 ? p.runTimer : 0, repeat ? PHYS.repeatHold : PHYS.firstHold);
  p.lastDirT = g.t;
  p.facing = dir;
}

export function pressJump(g: Game): void {
  const p = g.player;
  const fresh = g.t - p.lastJumpT > PHYS.repeatGap;
  p.lastJumpT = g.t;
  p.jumpBuffer = PHYS.jumpBuffer;
  if (fresh) p.jumpFresh = true;
}

/** Drop through a one-way platform. */
export function pressDown(g: Game): void {
  if (g.player.onGround) g.player.dropT = 0.2;
}

// ---------------------------------------------------------------- physics helpers

function approach(v: number, target: number, d: number): number {
  return v < target ? Math.min(target, v + d) : Math.max(target, v - d);
}

function colsOf(x: number, w: number): [number, number] {
  return [Math.floor(x + EPS), Math.floor(x + w - EPS)];
}

function blocked(w: World, x: number, y: number, bw: number, bh: number): boolean {
  const [c0, c1] = colsOf(x, bw);
  const [r0, r1] = colsOf(y, bh);
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (isSolid(tileAt(w, c, r))) return true;
  return false;
}

function moveX(g: Game, dx: number): void {
  const p = g.player;
  const w = g.world;
  if (dx === 0) return;
  p.x += dx;
  const [r0, r1] = colsOf(p.y, HERO_H);
  const c = dx > 0 ? Math.floor(p.x + HERO_W - EPS) : Math.floor(p.x + EPS);
  for (let r = r0; r <= r1; r++) {
    if (isSolid(tileAt(w, c, r))) {
      p.x = dx > 0 ? c - HERO_W : c + 1;
      p.vx = 0;
      return;
    }
  }
}

/** Moves vertically; reports when the hero landed or bonked a ceiling. */
function moveY(g: Game, dy: number): 'land' | 'bonk' | null {
  const p = g.player;
  const w = g.world;
  if (dy === 0) return null;
  const prevBottom = p.y + HERO_H;
  p.y += dy;
  const [c0, c1] = colsOf(p.x, HERO_W);
  if (dy > 0) {
    const bottom = p.y + HERO_H;
    const r = Math.floor(bottom - EPS);
    for (let c = c0; c <= c1; c++) {
      const t = tileAt(w, c, r);
      if (isSolid(t) || (isOneWay(t) && prevBottom <= r + 0.02 && p.dropT <= 0)) {
        p.y = r - HERO_H;
        p.platform = -1;
        return 'land';
      }
    }
    if (p.dropT <= 0) {
      for (let i = 0; i < w.platforms.length; i++) {
        const pl = w.platforms[i]!;
        if (p.x + HERO_W <= pl.x + 0.15 || p.x >= pl.x + PLATFORM_W - 0.15) continue;
        if (prevBottom <= Math.max(pl.y, pl.py) + 0.05 && bottom >= pl.y) {
          p.y = pl.y - HERO_H;
          p.platform = i;
          return 'land';
        }
      }
    }
  } else {
    const r = Math.floor(p.y + EPS);
    const hit: number[] = [];
    for (let c = c0; c <= c1; c++) if (isSolid(tileAt(w, c, r))) hit.push(c);
    if (hit.length) {
      // Corner correction: if we only clip the edge of a block, slide around it.
      const left = p.x + HERO_W - hit[0]!; // overlap if the block is on our right side
      const right = hit[hit.length - 1]! + 1 - p.x; // overlap if the block is on our left side
      if (hit[0] === c1 && left <= 0.45 && !blocked(w, hit[0]! - HERO_W, p.y, HERO_W, HERO_H)) {
        p.x = hit[0]! - HERO_W;
      } else if (hit[hit.length - 1] === c0 && right <= 0.45 && !blocked(w, hit[hit.length - 1]! + 1, p.y, HERO_W, HERO_H)) {
        p.x = hit[hit.length - 1]! + 1;
      } else {
        p.y = r + 1;
        p.vy = 0;
        return 'bonk';
      }
    }
  }
  return null;
}

function groundBelow(g: Game, maxDist: number): boolean {
  const p = g.player;
  const [c0, c1] = colsOf(p.x, HERO_W);
  const r0 = Math.floor(p.y + HERO_H + EPS);
  const r1 = Math.floor(p.y + HERO_H + maxDist);
  for (let r = r0; r <= r1; r++)
    for (let c = c0; c <= c1; c++) {
      const t = tileAt(g.world, c, r);
      if (isSolid(t) || isOneWay(t)) return true;
    }
  return false;
}

function overlaps(ax: number, ay: number, aw: number, ah: number, bx: number, by: number, bw: number, bh: number): boolean {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

export function platformPos(pl: Platform, t: number): { x: number; y: number } {
  const s = (1 - dcos((2 * Math.PI * t) / PLATFORM_PERIOD + pl.phase)) / 2;
  return pl.kind === 'h' ? { x: pl.x0 + s * H_RANGE, y: pl.y0 } : { x: pl.x0, y: pl.y0 - s * V_RANGE };
}

export function die(g: Game, cause: 'spike' | 'firewall' | 'bug' | 'pit'): void {
  if (g.status !== 'play') return;
  g.status = 'dead';
  g.lives -= 1;
  g.events.push({ type: 'die', x: g.player.x + 1, y: g.player.y + 1, cause });
}

/** Put the hero back at the last checkpoint after a death. */
export function respawn(g: Game): void {
  g.player = newPlayer(g.respawn.x, g.respawn.y);
  g.status = 'play';
  g.invuln = PHYS.invuln;
  g.chain = 0;
}

/** Points for finishing a level: a flat bonus plus a time bonus under par. */
export function levelBonus(g: Game): { clear: number; time: number } {
  const secs = Math.floor(g.t);
  return { clear: 1000, time: Math.max(0, g.world.def.par - secs) * 25 };
}

// ---------------------------------------------------------------- the step

export function step(g: Game, dt: number): void {
  const w = g.world;
  g.t += dt;
  for (const pl of w.platforms) {
    pl.px = pl.x;
    pl.py = pl.y;
    const pos = platformPos(pl, g.t);
    pl.x = pos.x;
    pl.y = pos.y;
  }
  updateEnemies(g, dt);
  if (g.status !== 'play') return;

  const p = g.player;
  p.runTimer -= dt;
  p.jumpBuffer -= dt;
  p.coyote -= dt;
  p.dropT -= dt;
  p.squash -= dt;
  p.doubleT -= dt;
  g.invuln -= dt;
  if (p.jumpBuffer <= 0) p.jumpFresh = false;

  // Run: accelerate toward the held direction, glide to a stop when the hold window expires.
  const target = p.runTimer > 0 ? p.runDir * PHYS.runSpeed : 0;
  let accel: number;
  if (target === 0) accel = p.onGround ? PHYS.decelGround : PHYS.decelAir;
  else {
    accel = p.onGround ? PHYS.accelGround : PHYS.accelAir;
    if (p.vx !== 0 && Math.sign(p.vx) !== Math.sign(target)) accel *= PHYS.turnMul;
  }
  p.vx = approach(p.vx, target, accel * dt);

  // Ride moving platforms and conveyors.
  let carryX = 0;
  if (p.onGround && p.platform >= 0) {
    const pl = w.platforms[p.platform]!;
    carryX += pl.x - pl.px;
    p.y = pl.y - HERO_H;
  }
  if (p.onGround) {
    const [c0, c1] = colsOf(p.x, HERO_W);
    const r = Math.round(p.y + HERO_H);
    for (let c = c0; c <= c1; c++) {
      const t = tileAt(w, c, r);
      if (t === '>' || t === '<') {
        carryX += (t === '>' ? 1 : -1) * PHYS.conveyor * dt;
        break;
      }
    }
  }

  // Jump (buffered, with coyote time) or double jump.
  if (p.jumpBuffer > 0) {
    if (p.onGround || p.coyote > 0) {
      p.vy = -PHYS.jumpV;
      p.onGround = false;
      p.platform = -1;
      p.coyote = 0;
      p.jumpBuffer = 0;
      p.jumpFresh = false;
      p.airTime = 0;
      g.events.push({ type: 'jump', x: p.x + 1, y: p.y + HERO_H });
    } else if (p.jumpFresh && p.canDouble && p.airTime > 0.06 && !(p.vy > 0 && groundBelow(g, 1.2))) {
      p.vy = -PHYS.doubleJumpV;
      p.canDouble = false;
      p.jumpBuffer = 0;
      p.jumpFresh = false;
      p.doubleT = 0.25;
      g.events.push({ type: 'double', x: p.x + 1, y: p.y + HERO_H });
    }
  }

  // Gravity.
  p.vy = Math.min(PHYS.maxFall, p.vy + PHYS.gravity * (p.vy > 0 ? PHYS.fallMul : 1) * dt);

  // Move in small substeps so nothing tunnels.
  const frameBottom = p.y + HERO_H;
  const dx = p.vx * dt + carryX;
  const dy = p.vy * dt;
  const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 0.4));
  let landed = false;
  let stopY = false;
  const wasGround = p.onGround;
  for (let i = 0; i < n; i++) {
    moveX(g, dx / n);
    if (stopY) continue;
    const res = moveY(g, dy / n);
    if (res) {
      stopY = true;
      landed = res === 'land';
    }
  }
  if (landed) {
    p.vy = 0;
    if (!wasGround) {
      if (p.airTime > 0.22) {
        p.squash = 0.14;
        g.events.push({ type: 'land', x: p.x + 1, y: p.y + HERO_H });
      }
      g.chain = 0;
    }
    p.onGround = true;
    p.canDouble = true;
    p.coyote = PHYS.coyote;
    p.airTime = 0;
  } else {
    if (p.onGround) p.platform = -1;
    p.onGround = false;
    p.airTime += dt;
  }

  // Springs: touching one with your feet launches you.
  if (p.vy >= 0) {
    const [sc0, sc1] = colsOf(p.x + 0.3, HERO_W - 0.6);
    const fr = Math.floor(p.y + HERO_H - 0.3);
    for (let c = sc0; c <= sc1; c++) {
      if (tileAt(w, c, fr) !== 's') continue;
      p.vy = -PHYS.springV;
      p.onGround = false;
      p.platform = -1;
      p.canDouble = true;
      p.airTime = 0;
      w.springs.set(fr * w.w + c, g.t);
      g.events.push({ type: 'spring', x: c, y: fr });
      break;
    }
  }

  // Hazards.
  const hx = p.x + 0.2;
  const hy = p.y + 0.2;
  const [c0, c1] = colsOf(p.x, HERO_W);
  const [r0, r1] = colsOf(p.y, HERO_H);
  for (let r = r0; r <= r1 && g.status === 'play'; r++) {
    for (let c = c0; c <= c1; c++) {
      const t = tileAt(w, c, r);
      if (t === '^' && overlaps(hx, hy, HERO_W - 0.4, HERO_H - 0.2, c + 0.2, r + 0.45, 0.6, 0.55)) die(g, 'spike');
      else if (t === '|' && firewallState(g.t, c) === 'on' && overlaps(hx, hy, HERO_W - 0.4, HERO_H - 0.4, c + 0.3, r, 0.4, 1))
        die(g, 'firewall');
    }
  }
  if (p.y > w.h + 1) die(g, 'pit');
  if (g.status !== 'play') return;

  // Bugs: stomp from above, otherwise they get you.
  for (const e of w.enemies) {
    if (!e.alive) continue;
    if (!overlaps(p.x + 0.1, p.y + 0.1, HERO_W - 0.2, HERO_H - 0.1, e.x + 0.15, e.y + 0.2, ENEMY_W - 0.3, 0.8)) continue;
    if (p.vy > 0 && frameBottom <= e.y + 0.65) {
      e.alive = false;
      e.deadT = 0;
      g.chain++;
      const points = 100 * Math.min(8, 2 ** (g.chain - 1));
      g.score += points;
      p.vy = p.jumpBuffer > 0 ? -PHYS.jumpV : -PHYS.stompV;
      p.jumpBuffer = 0;
      p.canDouble = true;
      g.events.push({ type: 'stomp', x: e.x + 1, y: e.y, points });
    } else if (g.invuln <= 0) {
      die(g, 'bug');
      return;
    }
  }

  // Pickups.
  for (const k of w.pickups) {
    if (k.taken) continue;
    if (!overlaps(p.x, p.y, HERO_W, HERO_H, k.x + 0.1, k.y + 0.1, 0.8, 0.8)) continue;
    k.taken = true;
    if (k.kind === 'bit') {
      g.bits++;
      g.score += 10;
      g.events.push({ type: 'bit', x: k.x, y: k.y, points: 10 });
    } else {
      g.lives++;
      g.score += 500;
      g.events.push({ type: 'chip', x: k.x, y: k.y, points: 500 });
    }
  }

  // Checkpoints.
  for (const cp of w.checkpoints) {
    if (cp.active) continue;
    if (overlaps(p.x, p.y, HERO_W, HERO_H, cp.x, cp.y - 1, 1, 2)) {
      cp.active = true;
      g.respawn = { x: cp.x, y: cp.y - 1 };
      g.events.push({ type: 'checkpoint', x: cp.x, y: cp.y - 1 });
    }
  }

  // The deploy portal.
  const o = w.portal;
  if (overlaps(p.x + 0.5, p.y, 1, HERO_H, o.x + 1, o.y - 3, 2, 4)) {
    g.status = 'portal';
    g.events.push({ type: 'portal', x: o.x + 2, y: o.y - 1.5 });
  }
}

function supportsWalker(t: string): boolean {
  return isSolid(t) || isOneWay(t);
}

function updateEnemies(g: Game, dt: number): void {
  const w = g.world;
  for (const e of w.enemies) {
    if (!e.alive) {
      e.deadT += dt;
      continue;
    }
    if (e.kind === 'walker') {
      const nx = e.x + e.vx * dt;
      const front = e.vx > 0 ? Math.floor(nx + ENEMY_W - EPS) : Math.floor(nx + EPS);
      const row = Math.round(e.y);
      const t = tileAt(w, front, row);
      if (isSolid(t) || t === '^' || !supportsWalker(tileAt(w, front, row + 1))) e.vx = -e.vx;
      else e.x = nx;
    } else {
      const ox = dsin(g.t * 0.9 + e.phase) * FLYER_RANGE;
      e.vx = dcos(g.t * 0.9 + e.phase);
      e.x = e.x0 + ox;
      e.y = e.y0 + dsin(g.t * 2.3 + e.phase) * 1.2;
    }
  }
}
