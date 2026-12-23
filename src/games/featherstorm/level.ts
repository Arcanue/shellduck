/**
 * The waterworks level: an ASCII map plus an entity table, parsed once into typed arrays.
 *
 * The map is static. What changes during a run (doors, the loose reeds, which pickups are left)
 * lives in the game state, indexed by the door and pickup order fixed here, so the state stays small
 * and a save never carries the map.
 *
 * Coordinates: x grows east, y grows south, one tile is 1.0 (65536 in fixed point). Angle 0 looks
 * east and angles grow clockwise on the map (contracts/fixed.ts), so 1024 looks south.
 *
 * Changing anything here changes every replay: bump FEATHERSTORM_SIM_ABI (meta.ts).
 */

// ─── Tiles ───────────────────────────────────────────────────────────────────────────────────────

/** Open floor. */
export const T_OPEN = 0;
/** Solid walls, by texture. */
export const T_BRICK = 1;
export const T_PIPES = 2;
export const T_MOSS = 3;
export const T_TANK = 4;
export const T_REEDS = 5;
/** The outflow hatch: a wall face the player uses to finish the level. */
export const T_EXIT = 6;
/** Thin doors in the middle of their tile (first door tile id). */
export const T_DOOR = 8;
/** The sluice gate: a door that needs the valve wheel. */
export const T_GATE = 9;
/** The loose reeds: looks like a reed wall, slides open when used. */
export const T_SECRET = 10;

/** True for a solid wall tile (the hatch included). */
export function isWallTile(tile: number): boolean {
  return tile >= T_BRICK && tile < T_DOOR;
}

/** True for a door, gate or loose-reed tile. */
export function isDoorTile(tile: number): boolean {
  return tile >= T_DOOR;
}

/** Floor kinds (what the floor caster draws under open tiles). */
export const F_STONE = 0;
export const F_WATER = 1;

// ─── Entities ────────────────────────────────────────────────────────────────────────────────────

export type DoorKind = 'door' | 'gate' | 'secret';

/** One door of the level; its index is its id in the game state. */
export interface DoorSpec {
  readonly x: number;
  readonly y: number;
  readonly kind: DoorKind;
  /**
   * True when the passage runs east–west, so the door's plane is the vertical line through the
   * middle of the tile (constant x); false for a north–south passage (constant y).
   */
  readonly eastWest: boolean;
}

/** The three pests of the slice. */
export type EnemyKind = 'gnatling' | 'snapjaw' | 'heron';
export const ENEMY_KINDS: readonly EnemyKind[] = Object.freeze(['gnatling', 'snapjaw', 'heron']);

/** Where an enemy starts. Tiles; the enemy stands in the middle of its tile. */
export interface EnemySpawn {
  readonly kind: EnemyKind;
  readonly x: number;
  readonly y: number;
  /** Direction it faces at rest (angle units). */
  readonly facing: number;
  /** Patrol route as tiles, walked in a loop (Snapjaws). Empty: it holds its post. */
  readonly route: readonly (readonly [number, number])[];
}

export type PickupKind = 'bread' | 'canister' | 'valve' | 'cannon' | 'crumb';
export const PICKUP_KINDS: readonly PickupKind[] = Object.freeze(['bread', 'canister', 'valve', 'cannon', 'crumb']);

/** One pickup of the level; its index is its bit in the state's `taken` list. */
export interface PickupSpawn {
  readonly kind: PickupKind;
  readonly x: number;
  readonly y: number;
}

/** A named part of the level (the HUD shows the name on entering). */
export interface Zone {
  readonly name: string;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  /** Entering it counts as finding a secret. */
  readonly secret?: boolean;
}

/** A parsed level. Everything is frozen or never written after `parseLevel`. */
export interface Level {
  readonly name: string;
  readonly w: number;
  readonly h: number;
  /** Tile ids, row-major (`y * w + x`). */
  readonly tiles: Uint8Array;
  /** Floor kinds, row-major. */
  readonly floor: Uint8Array;
  /** Zone index + 1 per tile (0: none), row-major. */
  readonly zoneOf: Uint8Array;
  /** Door index per tile, or -1. */
  readonly doorAt: Int8Array;
  readonly doors: readonly DoorSpec[];
  readonly enemies: readonly EnemySpawn[];
  readonly pickups: readonly PickupSpawn[];
  readonly zones: readonly Zone[];
  /** Start tile and facing (angle units). */
  readonly start: { readonly x: number; readonly y: number; readonly angle: number };
  /** The hatch tile. */
  readonly exit: { readonly x: number; readonly y: number };
  /** Seconds a brisk run takes; finishing under it pays a bonus. */
  readonly parSeconds: number;
  /** Secrets in the level (zones marked `secret`). */
  readonly secrets: number;
}

/** What the level file gives `parseLevel`. */
export interface LevelSource {
  readonly name: string;
  readonly map: readonly string[];
  readonly start: Level['start'];
  readonly enemies: readonly EnemySpawn[];
  readonly pickups: readonly PickupSpawn[];
  readonly zones: readonly Zone[];
  readonly parSeconds: number;
}

const TILE_CHARS: Readonly<Record<string, number>> = Object.freeze({
  '.': T_OPEN,
  '~': T_OPEN,
  '#': T_BRICK,
  '%': T_PIPES,
  M: T_MOSS,
  T: T_TANK,
  r: T_REEDS,
  X: T_EXIT,
  D: T_DOOR,
  G: T_GATE,
  R: T_SECRET,
});

/** Parses a level source. Throws on a malformed map, so a typo fails at load, not mid-run. */
export function parseLevel(source: LevelSource): Level {
  const h = source.map.length;
  const w = source.map[0]?.length ?? 0;
  if (w === 0 || h === 0) throw new Error(`${source.name}: empty map`);
  if (w > 64 || h > 64) throw new Error(`${source.name}: map larger than 64×64`);
  const tiles = new Uint8Array(w * h);
  const floor = new Uint8Array(w * h);
  const zoneOf = new Uint8Array(w * h);
  const doorAt = new Int8Array(w * h).fill(-1);
  const doors: DoorSpec[] = [];
  let exit: { x: number; y: number } | undefined;
  for (let y = 0; y < h; y++) {
    const row = source.map[y]!;
    if (row.length !== w) throw new Error(`${source.name}: row ${y} is ${row.length} wide, expected ${w}`);
    for (let x = 0; x < w; x++) {
      const ch = row[x]!;
      const tile = TILE_CHARS[ch];
      if (tile === undefined) throw new Error(`${source.name}: unknown tile "${ch}" at ${x},${y}`);
      tiles[y * w + x] = tile;
      if (ch === '~') floor[y * w + x] = F_WATER;
      if (tile === T_EXIT) exit = { x, y };
    }
  }
  const solid = (x: number, y: number): boolean => x < 0 || y < 0 || x >= w || y >= h || isWallTile(tiles[y * w + x]!);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const tile = tiles[y * w + x]!;
      if ((x === 0 || y === 0 || x === w - 1 || y === h - 1) && !isWallTile(tile)) throw new Error(`${source.name}: the map edge is open at ${x},${y}`);
      if (!isDoorTile(tile)) continue;
      const northSouthWalls = solid(x, y - 1) && solid(x, y + 1);
      const eastWestWalls = solid(x - 1, y) && solid(x + 1, y);
      if (northSouthWalls === eastWestWalls) throw new Error(`${source.name}: the door at ${x},${y} needs walls on exactly two opposite sides`);
      doorAt[y * w + x] = doors.length;
      doors.push(Object.freeze({ x, y, kind: tile === T_GATE ? 'gate' : tile === T_SECRET ? 'secret' : 'door', eastWest: northSouthWalls }));
    }
  }
  if (doors.length > 100) throw new Error(`${source.name}: too many doors`);
  if (exit === undefined) throw new Error(`${source.name}: no exit hatch`);
  source.zones.forEach((z, i) => {
    for (let y = z.y0; y <= z.y1; y++) for (let x = z.x0; x <= z.x1; x++) if (zoneOf[y * w + x] === 0) zoneOf[y * w + x] = i + 1;
  });
  const open = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < w && y < h && tiles[y * w + x] === T_OPEN;
  if (!open(source.start.x, source.start.y)) throw new Error(`${source.name}: the start is not on open floor`);
  for (const e of source.enemies) {
    if (!open(e.x, e.y)) throw new Error(`${source.name}: ${e.kind} at ${e.x},${e.y} is not on open floor`);
    for (const [rx, ry] of e.route) if (!open(rx, ry)) throw new Error(`${source.name}: route tile ${rx},${ry} is not open floor`);
  }
  for (const p of source.pickups) if (!open(p.x, p.y)) throw new Error(`${source.name}: ${p.kind} at ${p.x},${p.y} is not on open floor`);
  return Object.freeze({
    name: source.name,
    w,
    h,
    tiles,
    floor,
    zoneOf,
    doorAt,
    doors: Object.freeze(doors),
    enemies: Object.freeze(source.enemies.map((e) => Object.freeze({ ...e, route: Object.freeze(e.route.map((p) => Object.freeze([p[0], p[1]] as const))) }))),
    pickups: Object.freeze(source.pickups.map((p) => Object.freeze({ ...p }))),
    zones: Object.freeze(source.zones.map((z) => Object.freeze({ ...z }))),
    start: Object.freeze({ ...source.start }),
    exit: Object.freeze(exit),
    parSeconds: source.parSeconds,
    secrets: source.zones.filter((z) => z.secret === true).length,
  });
}

// ─── Reachability (tests, and the autopilot's route planner) ─────────────────────────────────────

/** Which door kinds a walker may pass. */
export interface PassRules {
  readonly door: boolean;
  readonly gate: boolean;
  readonly secret: boolean;
}

/**
 * Steps from `from` to every tile a walker can reach (4-connected, through open tiles and the doors
 * `pass` allows), or -1. Row-major, like the tiles.
 */
export function distancesFrom(level: Level, from: { readonly x: number; readonly y: number }, pass: PassRules): Int16Array {
  const { w, h, tiles } = level;
  const dist = new Int16Array(w * h).fill(-1);
  const queue = new Int16Array(w * h);
  let head = 0;
  let tail = 0;
  const start = from.y * w + from.x;
  dist[start] = 0;
  queue[tail++] = start;
  const passable = (i: number): boolean => {
    const t = tiles[i]!;
    if (t === T_OPEN) return true;
    if (t === T_DOOR) return pass.door;
    if (t === T_GATE) return pass.gate;
    if (t === T_SECRET) return pass.secret;
    return false;
  };
  while (head < tail) {
    const i = queue[head++]!;
    const d = dist[i]! + 1;
    const x = i % w;
    // The map edge is solid (parseLevel), so the four neighbours always exist for an open tile.
    for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
      if (j < 0 || j >= w * h || dist[j] !== -1 || !passable(j)) continue;
      dist[j] = d;
      queue[tail++] = j;
    }
  }
  return dist;
}

/** Problems that would make a level unfinishable or unfair, as sentences (empty when it is sound). */
export function validateLevel(level: Level): string[] {
  const problems: string[] = [];
  const at = (d: Int16Array, x: number, y: number): number => d[y * level.w + x]!;
  const beside = (d: Int16Array, x: number, y: number): boolean => [at(d, x - 1, y), at(d, x + 1, y), at(d, x, y - 1), at(d, x, y + 1)].some((v) => v >= 0);
  const noKey = distancesFrom(level, level.start, { door: true, gate: false, secret: false });
  const withKey = distancesFrom(level, level.start, { door: true, gate: true, secret: false });
  const all = distancesFrom(level, level.start, { door: true, gate: true, secret: true });
  const valves = level.pickups.filter((p) => p.kind === 'valve');
  const gates = level.doors.filter((d) => d.kind === 'gate');
  if (gates.length > 0 && valves.length === 0) problems.push('a sluice gate but no valve wheel');
  for (const v of valves) if (at(noKey, v.x, v.y) < 0) problems.push(`the valve wheel at ${v.x},${v.y} cannot be reached before the gate`);
  if (!beside(withKey, level.exit.x, level.exit.y)) problems.push('the hatch cannot be reached');
  if (gates.length > 0 && beside(noKey, level.exit.x, level.exit.y)) problems.push('the hatch can be reached without the valve wheel');
  for (const p of level.pickups) if (at(all, p.x, p.y) < 0) problems.push(`${p.kind} at ${p.x},${p.y} cannot be reached`);
  for (const e of level.enemies) if (at(all, e.x, e.y) < 0) problems.push(`${e.kind} at ${e.x},${e.y} cannot be reached`);
  const secretZones = level.zones.filter((z) => z.secret === true);
  for (const z of secretZones) {
    if (at(withKey, z.x0, z.y0) >= 0) problems.push(`the secret "${z.name}" is reachable without its loose reeds`);
    if (at(all, z.x0, z.y0) < 0) problems.push(`the secret "${z.name}" cannot be reached`);
  }
  if (level.doors.filter((d) => d.kind === 'secret').length !== secretZones.length) problems.push('every secret zone needs exactly one loose-reed wall');
  // Nobody is awake in sight of the start: the first seconds belong to the player.
  for (const e of level.enemies) {
    const d = at(noKey, e.x, e.y);
    if (d >= 0 && d < 6) problems.push(`${e.kind} at ${e.x},${e.y} starts ${d} tiles from the player`);
  }
  return problems;
}

// ─── The waterworks ──────────────────────────────────────────────────────────────────────────────

const EAST = 0;
const SOUTH = 1024;
const WEST = 2048;
const NORTH = 3072;

/**
 * Level 1, "The Waterworks". Legend: `#` brick, `%` pipes, `M` mossy stone, `T` tank plate,
 * `r` reeds, `R` loose reeds (the secret), `D` door, `G` sluice gate, `X` outflow hatch, `.` floor,
 * `~` shallow water (walkable; it refills the Squirt Cannon).
 *
 *   Intake Hall → Reed Gallery (loose reeds lead north to the Reed Cache) → Pump Room, with the
 *   Filter Vault and its valve wheel to the east → the sluice gate → Sluice Run → Settling Basin →
 *   the outflow hatch in its south wall.
 */
export const WATERWORKS: Level = parseLevel({
  name: 'The Waterworks',
  map: [
    //         1         2
    // 23456789012345678901234567890
    '##############################', //  0
    '######.....###################', //  1
    '######.....###%%%%%%%%%TTTTT##', //  2
    '######.....###%.......%....T##', //  3
    '#....#rrRrrrrr%.......D....T##', //  4
    '#....#........%..%%%..%....T##', //  5
    '#....D........D..%%%..%TTTTT##', //  6
    '#....#........%..%%%..%#######', //  7
    '#....#########%.......%#######', //  8
    '##############%.......%#######', //  9
    '##############%%%%G%%%%#######', // 10
    '###########MMMMMMM.MMMMMMMM###', // 11
    '###########MMMMMMM.MMMMMMMM###', // 12
    '###########M..............M###', // 13
    '###########M..............M###', // 14
    '###########M~~~~~~~~~~~~~~M###', // 15
    '###########M~~~~~~~~~~~~~~M###', // 16
    '###########M..............M###', // 17
    '###########M..............M###', // 18
    '###########MMMMMMMMXMMMMMMM###', // 19
  ],
  start: { x: 2, y: 6, angle: EAST },
  enemies: [
    // Reed Gallery: two Gnatlings at the far end rush whoever opens the hall door.
    { kind: 'gnatling', x: 12, y: 5, facing: WEST, route: [] },
    { kind: 'gnatling', x: 13, y: 7, facing: WEST, route: [] },
    // Pump Room: a Snapjaw walks the loop around the pump block.
    {
      kind: 'snapjaw',
      x: 21,
      y: 3,
      facing: SOUTH,
      route: [
        [21, 9],
        [15, 9],
        [15, 3],
        [21, 3],
      ],
    },
    // Filter Vault: one Gnatling keeps the valve wheel company.
    { kind: 'gnatling', x: 26, y: 3, facing: WEST, route: [] },
    // Settling Basin: Heron Sentries on the far bank, a Snapjaw walking it, Gnatlings in the corners.
    { kind: 'heron', x: 13, y: 18, facing: NORTH, route: [] },
    { kind: 'heron', x: 24, y: 17, facing: NORTH, route: [] },
    {
      kind: 'snapjaw',
      x: 22,
      y: 18,
      facing: WEST,
      route: [
        [15, 18],
        [22, 18],
      ],
    },
    { kind: 'gnatling', x: 25, y: 13, facing: WEST, route: [] },
    { kind: 'gnatling', x: 12, y: 14, facing: EAST, route: [] },
  ],
  pickups: [
    { kind: 'bread', x: 9, y: 7 },
    // The Reed Cache.
    { kind: 'crumb', x: 8, y: 1 },
    { kind: 'bread', x: 6, y: 2 },
    { kind: 'canister', x: 10, y: 2 },
    // Pump Room.
    { kind: 'cannon', x: 16, y: 8 },
    { kind: 'canister', x: 20, y: 9 },
    // Filter Vault.
    { kind: 'valve', x: 25, y: 4 },
    { kind: 'bread', x: 26, y: 5 },
    // Settling Basin.
    { kind: 'canister', x: 12, y: 13 },
    { kind: 'bread', x: 25, y: 18 },
  ],
  zones: [
    { name: 'Intake Hall', x0: 1, y0: 4, x1: 5, y1: 8 },
    { name: 'Reed Cache', x0: 6, y0: 1, x1: 10, y1: 3, secret: true },
    { name: 'Reed Gallery', x0: 6, y0: 4, x1: 14, y1: 7 },
    { name: 'Pump Room', x0: 15, y0: 3, x1: 21, y1: 9 },
    { name: 'Filter Vault', x0: 22, y0: 3, x1: 26, y1: 5 },
    { name: 'Sluice Run', x0: 18, y0: 10, x1: 18, y1: 12 },
    { name: 'Settling Basin', x0: 12, y0: 13, x1: 25, y1: 18 },
  ],
  parSeconds: 150,
});
