/**
 * Bread Lobbers' state: plain data the host hashes, saves and replays. Everything that changes
 * during a match is in here, cosmetic counters included (contracts/game.ts), so a state always
 * draws the same frame and a copy of it plays on exactly like the original.
 */

import type { BotLevel, GameEvent, RngState } from '../../engine/contracts/index.js';
import type { DirtyRange } from './terrain.js';

/** What the mouse did (`pull`, below). */
export type PullPhase = 'start' | 'press' | 'move' | 'end' | 'cancel';

/**
 * What a step can be told. Every input belongs to a seat, and only the seat whose turn it is can aim,
 * waddle or throw.
 * - `aim`: nudge the angle by `da` degrees and the power by `dp`.
 * - `set`: set angle and power outright, and the bread too when `weapon` is given (bots telegraph
 *   their aim with it before they throw).
 * - `weapon` / `cycle`: pick a kind of bread, or step to the next or previous one in stock.
 * - `walk`: waddle up to `dx` pixels (negative: left) as far as fuel and ground allow.
 * - `fire`: throw with the current aim; on a card it presses the card's button.
 * - `throw`: the THROW button of the bar: throws like `fire`, and does nothing while a card hides it.
 * - `shot`: aim, pick and throw in one message. This is the whole of a turn for a LAN peer (class
 *   A), a bot stand-in or an agent seat: the flight is fully determined by the state and these
 *   three numbers.
 * - `pull`: the mouse, in map pixels. The slingshot: `start` (a press on the pond) anchors the drag,
 *   `move` aims by the vector from the pointer back to the anchor, `end` throws, `cancel` lets go
 *   without throwing. `press` is a press off the pond: nothing to pull there, but a card may answer.
 *   An input cannot know what is on screen, so a press says what it would hit on every card: `pick`
 *   on the match setup (`setupPick`), `card` on the others (TAP_*). The step uses the one that is up.
 *   `power` is where the pointer is on the power gauge: a `press` with it takes hold of the gauge,
 *   and a `move` then sets the power.
 * - `pass`: end the turn without throwing (a LAN host uses it for a turn limit of its own).
 * - `next`: start the match from the how-to-play card, or the next round once one has ended.
 * - `setup`: from the end of a round back to the match setup (never in LAN matches).
 * - `pause`, `help`: the pause card and the how-to-play card (never in LAN matches).
 */
export type LobInput =
  | { readonly kind: 'aim'; readonly da: number; readonly dp: number }
  | { readonly kind: 'set'; readonly angle: number; readonly power: number; readonly weapon?: number }
  | { readonly kind: 'weapon'; readonly weapon: number }
  | { readonly kind: 'cycle'; readonly dir: number }
  | { readonly kind: 'walk'; readonly dx: number }
  | { readonly kind: 'fire' }
  | { readonly kind: 'throw' }
  | { readonly kind: 'shot'; readonly angle: number; readonly power: number; readonly weapon: number }
  | { readonly kind: 'pull'; readonly phase: PullPhase; readonly x: number; readonly y: number; readonly pick?: number; readonly card?: number; readonly power?: number }
  | { readonly kind: 'pass' }
  | { readonly kind: 'next' }
  | { readonly kind: 'setup' }
  | { readonly kind: 'pause' }
  | { readonly kind: 'help' };

/**
 * Who plays a duck. Fixed for the match (kept in the state so a replay, a save and both LAN peers
 * agree; in a LAN match both people are CTRL_PERSON, so the value does not depend on which peer
 * looks at it).
 * - CTRL_PERSON: a person (the local player, or the person on a LAN peer).
 * - CTRL_BOT: a bot seat the host drives through `GameModule.bot`.
 * - CTRL_AGENT: a provider seat (Claude or Codex) that picks from `candidates`.
 * - CTRL_HOUSE: a house duck: a bot the step plays itself, with the very same bot code. Hosts seat
 *   `opts.seats` (the hub seats `meta.players.min`, two); every duck beyond those, chosen on the
 *   match-setup card or with `options.ducks`, is a house duck. Its dice come from `houseRng`, kept
 *   in the state, so a replay and a restored save throw exactly the same bread.
 */
export const CTRL_PERSON = 0;
export const CTRL_BOT = 1;
export const CTRL_AGENT = 2;
export const CTRL_HOUSE = 3;

/** Bot levels by index (`LobGame.levels`). */
export const LEVELS: readonly BotLevel[] = Object.freeze(['easy', 'normal', 'hard'] as const);

/**
 * Match-setup items (the how-to-play card before the first turn, `setupPick`): the number of ducks,
 * each duck's bot level (SETUP_LEVEL + seat) and the turn limit.
 */
export const SETUP_DUCKS = 0;
export const SETUP_LEVEL = 1;
export const SETUP_TIMER = 5;
/** Rows of the setup card's keyboard focus: ducks, four level rows, the turn limit. */
export const SETUP_ROWS = 6;
/** Turn limits offered on the setup card, in seconds (0: no limit). */
export const TURN_CHOICES: readonly number[] = Object.freeze([20, 30, 45, 60, 0]);

/**
 * What else a press can hit on the setup card, as items after the rows: START, the `↑ ↓` chip (value
 * 0 or 1), and the arrows at the ends of a row (value: the row). Only the focused row wears arrows,
 * and which row that is only the step knows.
 */
export const SETUP_START = 6;
export const SETUP_MOVE = 7;
export const SETUP_LESS = 8;
export const SETUP_MORE = 9;

/** What a press hits on the setup card as one small number (`pull.pick`, one byte on the wire): item × 8 + value. */
export function setupPick(item: number, value: number): number {
  return item * 8 + value;
}

/** What a press hits on the other cards (`pull.card`): one bit each, for they can share a cell. */
export const TAP_GO_ON = 1;
export const TAP_BREADS = 2;
export const TAP_BACK = 4;
export const TAP_NEXT = 8;
export const TAP_SETUP = 16;
export const TAP_ALL = 31;

/**
 * - `ready`: the how-to-play card before the first turn of a match (never in attract mode).
 * - `aim`: the turn's duck waddles, aims and picks; the turn timer runs.
 * - `flight`: bread is in the air.
 * - `settle`: sand collapses and ducks fall until the map is still.
 * - `over`: the round has a winner (or nobody is left).
 */
export type Phase = 'ready' | 'aim' | 'flight' | 'settle' | 'over';

/** Why a duck is out of the round. */
export const IN_PLAY = 0;
/** Health ran out: it flaps off to rest. */
export const OUT_KO = 1;
/** It ended up in the pond. */
export const OUT_SOAKED = 2;

/** Cards that freeze the match while they are up. */
export const CARD_NONE = 0;
export const CARD_PAUSED = 1;
export const CARD_HELP = 2;

/** Banner kinds (the renderer words them). */
export const BANNER_TURN = 0;
export const BANNER_TIME_UP = 1;
export const BANNER_SOAKED = 2;
export const BANNER_KO = 3;
export const BANNER_TIDE = 4;
export const BANNER_DIRECT = 5;
export const BANNER_SKIP = 6;
export const BANNER_WARP = 7;
export const BANNER_FIZZLE = 8;
export const BANNER_MISS = 9;

/** Puff kinds beyond the six kinds of bread (a blast's `kind` is the bread's index otherwise). */
export const PUFF_PLOP = 6;
export const PUFF_WARP = 7;
export const PUFF_OUT = 8;

/** One duck. */
export interface Duck {
  /** Centre column. */
  x: number;
  /** The ground row it stands on (its body is the DUCK_H rows above). */
  y: number;
  hp: number;
  /** IN_PLAY, OUT_KO or OUT_SOAKED. */
  out: number;
  /** Aim, kept from turn to turn: whole degrees (0 right, 90 up, 180 left) and power 1–100. */
  angle: number;
  power: number;
  /** Chosen kind of bread (index into WEAPONS). */
  weapon: number;
  /** Throws left of each kind this round; -1 is unlimited. */
  ammo: number[];
  /** Waddling fuel left this turn. */
  fuel: number;
  /** Hit by a Splash Bomb: the next turn starts with half the fuel. */
  soggy: boolean;
  /** Sideways pixels a blast still owes it (signed). */
  shove: number;
  /** Pixels fallen in the drop it is in. */
  fall: number;
  /** Steps of tumble and of hurt flash left (drawn, and nothing else). */
  tumble: number;
  hurt: number;
  /** Damage dealt to others and taken this round. */
  dealt: number;
  taken: number;
}

/** One piece of bread in the air. Positions and speeds are Q16.16. */
export interface Shot {
  /** Index into WEAPONS. */
  kind: number;
  /** The seat that threw it. */
  seat: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Steps since launch. */
  age: number;
  bounces: number;
  /** It bounced off the pond (the Skip Shot achievement). */
  skipped: boolean;
  /** Burrow Loaf: pixels of tunnel left (0 while flying), the dig direction (Q16.16 unit, level) and pixels dug. */
  dig: number;
  dirX: number;
  dirY: number;
  dug: number;
  live: boolean;
  /** Where its last event happened (map pixels), and the duck it struck directly (-1 for none). */
  hitX: number;
  hitY: number;
  hitDuck: number;
  /** Set for the step in which it bounced or started digging (sound cues). */
  bounced: boolean;
  entered: boolean;
}

/** A puff being drawn: a blast, a plop in the pond, a warp, a duck leaving. */
export interface Blast {
  x: number;
  y: number;
  r: number;
  age: number;
  /** A WEAPONS index, or PUFF_PLOP, PUFF_WARP, PUFF_OUT. */
  kind: number;
}

/** What the last throw did, filled in while it flies and settles. The agent seat's predictions are these. */
export interface ShotRecord {
  seat: number;
  weapon: number;
  angle: number;
  power: number;
  /** Where the first piece of bread came down (map pixels), or -1 when it left the map. */
  hitX: number;
  hitY: number;
  /** Health each seat lost to this throw, falls included. */
  damage: number[];
  /** OUT_KO or OUT_SOAKED for each seat this throw put out, else 0. */
  outs: number[];
  bounces: number;
  skipped: boolean;
  /** A piece of bread struck a duck directly. */
  direct: boolean;
  /** The thrower warped (Feather Warp). */
  warped: boolean;
  /** The turn it belongs to has been resolved. */
  done: boolean;
}

/** A slingshot drag in progress: where it was anchored and where the pointer is (map pixels). */
export interface Pull {
  ax: number;
  ay: number;
  px: number;
  py: number;
}

/** A short message over the map. */
export interface Banner {
  kind: number;
  /** The seat it is about (-1 for none). */
  seat: number;
  frames: number;
}

/** The whole match. */
export interface LobGame {
  /** The banks, the wind and the house ducks' dice follow from it (a new match has a new one). */
  seed: number;
  /** sfc32 state: terrain, wind and turn order draw from it. */
  rng: RngState;
  /** Ducks in the match (2–4), one per seat (changes only on the match-setup card). */
  seats: number;
  /** An attract-mode match (picker preview): no how-to-play card, rounds follow one another. */
  readonly attract: boolean;
  /** Pause and help cards are allowed (everything but LAN). */
  readonly pausable: boolean;
  /** Steps a turn may last; 0 for no limit (changes only on the match-setup card). */
  turnSteps: number;
  /** Who plays each duck (CTRL_*). */
  ctrl: number[];
  /** Bot level per duck (index into LEVELS) for bot and house ducks; the agent seats' fallback. */
  levels: number[];
  /** The house ducks' dice (sfc32 state). */
  houseRng: RngState;
  /** The match-setup card's focused row (0 … SETUP_ROWS - 1). */
  setupRow: number;

  /** Rounds started before this one. */
  round: number;
  /** Rounds won per seat, and rounds nobody won. */
  wins: number[];
  draws: number;
  /** Index into terrain.ts SHAPES. */
  shape: number;
  cells: Uint8Array;
  /** The pond's surface row (it rises with the tide). */
  waterY: number;
  ducks: Duck[];

  phase: Phase;
  /** The seat whose turn it is. */
  turn: number;
  /** Turns begun this round. */
  turnCount: number;
  /** -MAX_WIND … MAX_WIND; positive blows right. */
  wind: number;
  /** Steps left of the turn (0 when there is no limit). */
  timer: number;
  /** Steps since the turn began. */
  turnFrames: number;
  /** `turnFrames` when the turn's duck last aimed, or -1 (bots aim first, then throw). */
  aimedAt: number;
  /** Steps in the current phase. */
  phaseFrames: number;
  /** Pixels of waddle still to do (signed) and steps until the next one. */
  walk: number;
  walkWait: number;
  pull: Pull | null;
  /** The mouse holds the power gauge. Absent when it does not, so that recorded matches hash as they always did. */
  slide?: true;

  shots: Shot[];
  /** Flight trail for drawing: points packed as `y * 256 + x`. */
  trail: number[];
  blasts: Blast[];
  dirty: DirtyRange;
  /** Steps the map has been still during a settle. */
  quiet: number;
  last: ShotRecord | null;

  /** Winning seat, -1 for a round nobody won, -2 while playing. */
  winner: number;
  /** Steps since the round ended. */
  overFrames: number;
  /** CARD_NONE, CARD_PAUSED or CARD_HELP. */
  card: number;
  banner: Banner | null;
  /** Steps simulated (paused steps not counted): the time base of everything drawn. */
  frames: number;
  musicOn: boolean;
  events: GameEvent[];
}

/** A deep copy: the copy plays on exactly like the original (predictions, tests). */
export function cloneLob(st: LobGame): LobGame {
  return {
    ...st,
    rng: Uint32Array.from(st.rng),
    ctrl: [...st.ctrl],
    levels: [...st.levels],
    houseRng: Uint32Array.from(st.houseRng),
    wins: [...st.wins],
    cells: Uint8Array.from(st.cells),
    ducks: st.ducks.map((d) => ({ ...d, ammo: [...d.ammo] })),
    pull: st.pull === null ? null : { ...st.pull },
    shots: st.shots.map((s) => ({ ...s })),
    trail: [...st.trail],
    blasts: st.blasts.map((b) => ({ ...b })),
    dirty: { ...st.dirty },
    last: st.last === null ? null : { ...st.last, damage: [...st.last.damage], outs: [...st.last.outs] },
    banner: st.banner === null ? null : { ...st.banner },
    events: [...st.events],
  };
}
