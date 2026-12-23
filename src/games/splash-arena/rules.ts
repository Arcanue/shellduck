/**
 * Splash Arena: the numbers, codes and state shapes of the simulation. Everything here is an
 * integer; the simulation (sim.ts, arena.ts, danger.ts, bot.ts) never uses a float, a clock or
 * `Math.random` (determinism.test.ts scans those files), so two machines stepping the same input
 * bytes stay bit for bit in sync.
 *
 * One tick is 1/12 s. A match is rounds on a 15×13 grid: a ring of bank around a 13×11 pond.
 */

/** Logic ticks per second (meta.simHz). */
export const TICK_HZ = 12;
/** Grid size in cells, the bank ring included. */
export const GRID_W = 15;
export const GRID_H = 13;
export const CELLS = GRID_W * GRID_H;
/** Ducks a match can hold. */
export const MAX_DUCKS = 4;

/** A Splash Seed bursts this many ticks after it is dropped (2.5 s). */
export const FUSE_TICKS = 30;
/** A burst keeps its cells wet for this many ticks (0.5 s). */
export const BLAST_TICKS = 6;
/** A seed touched by a burst bursts this many ticks later: the delay that makes a chain ripple. */
export const CHAIN_TICKS = 2;
/** Ticks a duck takes from one cell to the next, plain and with Flippers. */
export const MOVE_TICKS = 3;
export const MOVE_TICKS_FAST = 2;
/** Ticks of the 3-2-1 before a round, and of each number in it. */
export const COUNTDOWN_TICKS = 30;
export const COUNT_STEP_TICKS = 10;
/** A round lasts this long before the tide comes in (two minutes), unless the match says otherwise. */
export const ROUND_TICKS = 120 * TICK_HZ;
/** The round clock a match may ask for (option `roundSeconds`), in seconds. */
export const MIN_ROUND_SECONDS = 20;
export const MAX_ROUND_SECONDS = 300;
/** Sudden death: one more cell goes under every this many ticks (the whole pond in 36 seconds). */
export const SHRINK_EVERY = 3;
/** Cells about to go under are marked this many ticks ahead. */
export const TIDE_WARN_TICKS = 12;
/** After the round is decided the pond runs on this long, so a last burst can still make it a draw. */
export const END_GRACE_TICKS = 12;
/** The round card stays this long, and ignores "continue" for the first part of it. */
export const ROUND_CARD_TICKS = 42;
export const ROUND_CARD_MIN_TICKS = 12;
/** Attract matches start the next match by themselves after this long. */
export const MATCH_CARD_TICKS = 60;
/** Party mode: a soaked duck returns after this long, and is safe for a moment. */
export const RESPAWN_TICKS = 36;
export const RESPAWN_SAFE_TICKS = 18;
/** A popped shield keeps its duck dry for this long, so the same burst cannot soak it. */
export const SHIELD_SAFE_TICKS = 12;

/** What a duck starts a round with, and the most power-ups can give. */
export const START_RANGE = 2;
export const MAX_RANGE = 8;
export const START_SEEDS = 1;
export const MAX_SEEDS = 6;
/** Most seeds in the pond at once (every duck at its limit). */
export const MAX_LIVE_SEEDS = MAX_DUCKS * MAX_SEEDS;

/** What a cell is. */
export const Tile = Object.freeze({ Floor: 0, Stone: 1, Reed: 2, Deep: 3 } as const);
/** Power-ups (0 = none). Shapes and names are the game's own. */
export const Item = Object.freeze({ None: 0, Range: 1, Seeds: 2, Flippers: 3, Kick: 4, Shield: 5 } as const);
export const ITEM_KINDS = 5;
/** Match phases. */
export const Phase = Object.freeze({ Setup: 0, Countdown: 1, Play: 2, Ending: 3, RoundOver: 4, MatchOver: 5 } as const);
/** Classic: a soaked duck is out for the round. Party: it comes back and soaks are points. */
export const Mode = Object.freeze({ Classic: 0, Party: 1 } as const);
/** Bot levels as numbers (easy, normal, hard). */
export const LEVELS = Object.freeze(['easy', 'normal', 'hard'] as const);

/** Directions: 0 none, 1 up, 2 right, 3 down, 4 left. */
export const DX: readonly number[] = Object.freeze([0, 0, 1, 0, -1]);
export const DY: readonly number[] = Object.freeze([0, -1, 0, 1, 0]);
export const OPPOSITE: readonly number[] = Object.freeze([0, 3, 4, 1, 2]);
/** Cell index step of each direction. */
export const STEP: readonly number[] = Object.freeze([0, -GRID_W, 1, GRID_W, -1]);

// ─── The input byte ──────────────────────────────────────────────────────────────────────────────
//
// One byte per duck per tick. Without bit 7 it is the pad: four direction bits, seed, kick, and a
// bit saying the directions are key presses only (a terminal without key-release events). With bit 7
// it is a command, and carries no pad bits that tick.

export const IN_UP = 1;
export const IN_RIGHT = 2;
export const IN_DOWN = 4;
export const IN_LEFT = 8;
export const IN_DIRS = 15;
export const IN_SEED = 16;
export const IN_KICK = 32;
/** The direction bits are presses, not holds (no key-release events): the latched scheme by default. */
export const IN_TAPS = 64;
export const IN_CMD = 128;
/** Opposite directions together mean Stop. */
export const IN_STOP = IN_UP | IN_DOWN;

/** "Let the pond's own bot play this duck this tick" (a bot seat, or a player who stepped away). */
export const CMD_AUTOPILOT = 0x80;
export const CMD_CONFIRM = 0x81;
export const CMD_PAUSE = 0x82;
/** Switches the duck between the hold and the latched control scheme. */
export const CMD_SCHEME = 0x83;
export const CMD_HELP = 0x84;
/** From the match card: back to the setup card. */
export const CMD_SETUP = 0x85;
/**
 * A click: on line l of the card that is up (0..14, menu.ts), in its left (0) or right (1) half, or
 * anywhere else (line 15): `CMD_PICK | l << 1 | side`.
 */
export const CMD_PICK = 0xa0;
export const PICK_ELSEWHERE = 15;

/** The input type: one byte. */
export type SplashInput = number;

/** The bit of direction `dir` (1..4) in the pad. */
export function dirBit(dir: number): number {
  return dir > 0 ? 1 << (dir - 1) : 0;
}

/** The first direction set in `bits` (up, right, down, left), or 0. */
export function firstDir(bits: number): number {
  if (bits & IN_UP) return 1;
  if (bits & IN_RIGHT) return 2;
  if (bits & IN_DOWN) return 3;
  if (bits & IN_LEFT) return 4;
  return 0;
}

/** The pick command for card line `line` and side (0 left, 1 right). */
export function pickCommand(line: number, side: number): number {
  return CMD_PICK | ((line & 15) << 1) | (side & 1);
}

/** True for a byte the simulation understands (peers and replays are untrusted). */
export function isSplashInput(value: unknown): value is SplashInput {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 255) return false;
  if ((value & IN_CMD) === 0) return true;
  return (value >= CMD_AUTOPILOT && value <= CMD_SETUP) || (value >= CMD_PICK && value < CMD_PICK + 32);
}

// ─── Setup card rows (menu.ts draws them; the simulation changes them) ───────────────────────────

export const ROW_RIVALS = 0;
export const ROW_LEVEL = 1;
export const ROW_MODE = 2;
export const ROW_ROUNDS = 3;
export const ROW_ARENA = 4;
export const ROW_START = 5;
export const ROW_HOWTO = 6;
export const SETUP_ROWS = 7;
/** Pause card rows. */
export const PAUSE_ROW_RESUME = 0;
export const PAUSE_ROW_HOWTO = 1;
export const PAUSE_ROW_SCHEME = 2;
export const PAUSE_ROWS = 3;
/** Match card rows. They sit below the final scores: row r is card line MATCH_ROW_LINE + r. */
export const MATCH_ROW_AGAIN = 0;
export const MATCH_ROW_SETUP = 1;
export const MATCH_ROWS = 2;
export const MATCH_ROW_LINE = 5;

/** "Best of" choices. */
export const BEST_OF: readonly number[] = Object.freeze([1, 3, 5]);
/** Arena layouts (arena.ts); pick 0 on the setup card is "Random". */
export const LAYOUT_NAMES: readonly string[] = Object.freeze(['Lily Rings', 'Channels', 'Islands', 'Stepping Stones', 'Open Pond']);
export const LAYOUTS = LAYOUT_NAMES.length;

// ─── State ───────────────────────────────────────────────────────────────────────────────────────

/** One duck. Every field is an integer. */
export interface Duck {
  /** 1 when the duck takes part in the match. */
  on: number;
  /** 1 while it is in the round (not soaked, not waiting to return). */
  alive: number;
  /** The cell it is in, or is moving into. */
  x: number;
  y: number;
  /** The cell it is moving from (its own cell when it stands). */
  fx: number;
  fy: number;
  /** Ticks left of the move, and the move's length (3, or 2 with Flippers). */
  moveT: number;
  moveN: number;
  /** 1 when it moved in the last tick (the renderer slides it then). */
  moved: number;
  /** The way it faces (1..4). */
  face: number;
  // Controls (the scheme lives here so a replay needs nothing but the bytes).
  /** Direction bits of the last tick, to see new presses. */
  mask: number;
  /** Hold scheme: the newest direction still held, and one buffered tap. */
  want: number;
  queued: number;
  /** Latched scheme: the way it keeps walking, and a turn to take at the next opening. */
  heading: number;
  turn: number;
  /** The player swapped the default scheme (T). */
  flip: number;
  /** 1 when the latched scheme applied in the last tick (the HUD shows it). */
  latch: number;
  // Power-ups.
  range: number;
  cap: number;
  flippers: number;
  kick: number;
  shield: number;
  /** Ticks left during which a burst cannot soak it. */
  inv: number;
  /** Party: ticks until it returns (0 when it is not waiting). */
  respawn: number;
  /** The round tick it went out at (-1 while it is in). */
  outTick: number;
  /** Ticks since it was soaked, for the splash (0 = never, capped at 255). */
  soakT: number;
  // Score.
  wins: number;
  soaks: number;
  /** This round's points: rivals soaked, minus soaking itself. Party plays for them; Classic breaks a tie at the tide with them. */
  points: number;
  /** Reeds this duck's seeds cleared this round (the second tie-break at the tide; stops counting at 255). */
  reeds: number;
  // The bot.
  /** 1 when the bot played it in the last tick. */
  bot: number;
  /** Bot level 0..2. */
  level: number;
  /** Ticks until the bot picks a new goal, the goal cell (-1 none), and its alarm delay (easy). */
  think: number;
  goal: number;
  alarm: number;
}

/** One Splash Seed in the pond. */
export interface Seed {
  x: number;
  y: number;
  owner: number;
  /** Ticks until it bursts. */
  fuse: number;
  range: number;
  /** The way it slides after a kick (0 = at rest), and 1 when it slid in the last tick. */
  dir: number;
  slid: number;
  /** How many bursts led to this one (0 for a seed that burst by itself). */
  link: number;
  /** The duck whose seed started the chain this one is part of (its own owner until chained). */
  root: number;
}

/** A short-lived mark for the renderer (kept in the state so a replay draws the same). */
export interface Fx {
  /** 1 item picked up, 2 shield popped, 3 chain count, 4 duck back. */
  kind: number;
  x: number;
  y: number;
  /** A value (the item kind, the chain length). */
  a: number;
  /** Ticks left. */
  t: number;
}
export const FX_PICKUP = 1;
export const FX_SHIELD = 2;
export const FX_CHAIN = 3;
export const FX_RETURN = 4;
export const FX_TICKS = 14;
export const MAX_FX = 8;
/** Most pending event quads a state holds (a step produces a handful; a snapshot carries them). */
export const MAX_EVENT_QUADS = 256;

/** The whole match. Plain data: typed arrays, arrays of flat records and integers. */
export interface SplashState {
  /** Match seed (uint32). */
  seed: number;
  /** 1 for an attract match: no cards wait for anyone. */
  attract: number;
  /** Seats the host named; ducks from here up never get an input byte and are always bots. */
  seats: number;
  // Settings (the setup card).
  ducksN: number;
  level: number;
  mode: number;
  /** Index into BEST_OF. */
  rounds: number;
  /** 0 random, else layout + 1. */
  arenaPick: number;
  /** Ticks of a round before the tide comes in (ROUND_TICKS unless the match asked otherwise). */
  clock: number;
  // Flow.
  phase: number;
  /** Ticks in the current phase. */
  phaseT: number;
  /** Ticks of play in this round. */
  tick: number;
  /** Rounds started this match, and matches started. */
  round: number;
  matchNo: number;
  /** This round's layout. */
  layout: number;
  paused: number;
  /** The how-to card is up. */
  help: number;
  /** The highlighted row of the card that is up. */
  menuRow: number;
  /** Winner of the last round: a duck, -1 for a draw, -2 before any. */
  roundWinner: number;
  matchWinner: number;
  /** 1 once the tide is in; ticks since, and cells already under. */
  sudden: number;
  tideT: number;
  tideN: number;
  /** The longest chain of this match. */
  chainBest: number;
  /** 1 once somebody (not a bot) has played a duck in this round. */
  played: number;
  /** sfc32 state: the arena and the bots draw from it. */
  rng: Uint32Array;
  // The pond, one entry per cell.
  tiles: Uint8Array;
  /** The power-up under a reed. */
  hidden: Uint8Array;
  /** A power-up lying in the open. */
  items: Uint8Array;
  /** Ticks the cell stays wet, who made it wet (duck + 1), and its shape bits (WET_*). */
  wet: Uint8Array;
  wetBy: Uint8Array;
  wetAx: Uint8Array;
  ducks: Duck[];
  seeds: Seed[];
  fx: Fx[];
  /** Pending events as (code, a, b, c) quads (module-events.ts turns them into GameEvents). */
  ev: number[];
  musicOn: number;
}

/** Shape bits of a wet cell: part of a row, part of a column, a burst's centre, a reed bursting. */
export const WET_ROW = 1;
export const WET_COL = 2;
export const WET_CENTRE = 4;
export const WET_REED = 8;

/** The cell index of (x, y). */
export function cellAt(x: number, y: number): number {
  return y * GRID_W + x;
}

/** Column and row of every cell index. */
export const CELL_X: readonly number[] = Object.freeze(cellTable(true));
export const CELL_Y: readonly number[] = Object.freeze(cellTable(false));

function cellTable(column: boolean): number[] {
  const out: number[] = [];
  for (let y = 0; y < GRID_H; y++) for (let x = 0; x < GRID_W; x++) out.push(column ? x : y);
  return out;
}

/**
 * The cell a duck's middle is in: the cell it left for the first half of a move, the cell it enters
 * for the second half. Bursts soak by this cell, and the renderer draws the same thing.
 */
export function centreX(d: Pick<Duck, 'x' | 'fx' | 'moveT' | 'moveN'>): number {
  return d.moveT * 2 > d.moveN ? d.fx : d.x;
}
export function centreY(d: Pick<Duck, 'y' | 'fy' | 'moveT' | 'moveN'>): number {
  return d.moveT * 2 > d.moveN ? d.fy : d.y;
}

/** Rounds a duck must win: 1, 2 or 3 for best of 1, 3 or 5. */
export function winsNeeded(state: Pick<SplashState, 'rounds'>): number {
  return ((BEST_OF[state.rounds] ?? 3) + 1) >> 1;
}

/** Seeds of `owner` in the pond. */
export function liveSeeds(state: Pick<SplashState, 'seeds'>, owner: number): number {
  let n = 0;
  for (const s of state.seeds) if (s.owner === owner) n++;
  return n;
}

/** The seed in cell (x, y), or undefined. */
export function seedAt(state: Pick<SplashState, 'seeds'>, x: number, y: number): Seed | undefined {
  for (const s of state.seeds) if (s.x === x && s.y === y) return s;
  return undefined;
}

/** Uniform integer in [0, n) from an sfc32 state, n in 1..65536 (rejection sampling, integers only). */
export function rngInt(rng: Uint32Array, n: number, next: (state: Uint32Array) => number): number {
  const span = 0x10000;
  const limit = span - (span % n);
  let v = next(rng) >>> 16;
  while (v >= limit) v = next(rng) >>> 16;
  return v % n;
}

/** How the round's winner was told from a duck the tide took in the same tick. */
export const TIE_NONE = 0;
export const TIE_ON_SOAKS = 1;
export const TIE_ON_REEDS = 2;

/**
 * For the round card: TIE_NONE when the round's winner outlasted everyone, else which tie-break
 * gave it the round. Read from a state whose round is over.
 */
export function tieBreak(state: Pick<SplashState, 'ducks' | 'ducksN' | 'roundWinner' | 'sudden'>): number {
  const w = state.ducks[state.roundWinner];
  if (w === undefined || state.sudden === 0 || w.alive === 1) return TIE_NONE;
  let how = TIE_NONE;
  for (let i = 0; i < state.ducksN; i++) {
    const d = state.ducks[i]!;
    if (i === state.roundWinner || d.outTick !== w.outTick) continue;
    if (d.points === w.points) return TIE_ON_REEDS;
    how = TIE_ON_SOAKS;
  }
  return how;
}
