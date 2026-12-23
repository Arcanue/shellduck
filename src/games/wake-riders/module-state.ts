/**
 * Wake Riders: the match state, its rules in numbers, and how a match and a round begin.
 *
 * THE GAME. Two to four ducks ride jet-skis across a pond. A rider never stops: it crosses one grid
 * cell after another and leaves a wake of foam in every cell it leaves. Riding into a wake (anyone's,
 * your own included), a rock, the bank, the reeds or another rider throws you off, and the last
 * rider afloat takes the round. The first to win the agreed number of rounds takes the match.
 *
 * WHAT IS OURS (docs/research/04 §0: genre mechanics only):
 * - Wakes fade. A wake cell is solid for WAKE_LIFE steps and then it is open water again, so a
 *   trapped rider can wait for a gap and the pond never fills up.
 * - Boost. A tank of FUEL_MAX steps at one and a half times the speed. A tap burns a burst, holding
 *   burns while held, and the tank refills when left alone.
 * - Reeds close in. After CLOSE_START steps the reeds take the outermost two cells of the pond every
 *   CLOSE_EVERY steps (they rustle first), so every round ends.
 * - Ponds. Open water, islands, a strait, stepping stones and a puddle; a tour visits them in turn.
 *
 * EVERYTHING IS AN INTEGER. Positions are cells, the way through a cell is a Q16.16 fraction, timers
 * are step counts, and the only randomness is the sfc32 stream in the state, so two machines that
 * apply the same inputs hold the same bits (meta.net 'rollback').
 *
 * Riders 0 … seats−1 are steered by the host's seat inputs (a player, a host bot, a LAN peer). Riders
 * beyond the seats are computer riders the step itself steers, with the bot of bot.ts and the
 * state's own random stream, which is how a match against three rivals runs on a host that seats two.
 */

import type { BotLevel, CueId, GameEvent, GameOpts, GameResultEvent, OptionValue } from '../../engine/contracts/index.js';
import { hash32, seedRng, sfc32Next } from '../../engine/contracts/index.js';
import { FIXED_ONE, fixedMul, toFixed, type Fixed } from '../../engine/fixed/index.js';
import { ARENAS, CELLS, GRID_H, GRID_W, TOUR, arenaById, cellIndex, type Arena } from './arena.js';
import { WAKE_ID } from './meta.js';

/** Steps per second (meta.simHz). */
export const SIM_HZ = 60;
/** Most riders in a match. */
export const MAX_RIDERS = 4;

// ─── Riding ──────────────────────────────────────────────────────────────────────────────────────

/** Way through a cell per step at cruising speed: a fifth of a cell, twelve cells a second. */
export const BASE_SPEED: Fixed = toFixed(0.2);
/** The same while boosting: one and a half times as fast. */
export const BOOST_SPEED: Fixed = fixedMul(BASE_SPEED, toFixed(1.5));
/** Steps a cell takes at cruising speed (for the bots' sense of time). */
export const STEPS_PER_CELL = 5;
/** Steps of boost in a full tank. */
export const FUEL_MAX = 120;
/** A tank run dry boosts again once it holds this much. */
export const FUEL_MIN = 30;
/** Steps of boost one tap asks for. */
export const BOOST_BURST = 30;
/** Steps without boosting per step of fuel regained. */
export const FUEL_REFILL_EVERY = 3;
/** Steps a wake cell stays solid: seven seconds, 84 cells of trail at cruising speed. */
export const WAKE_LIFE = 420;
/** A turn queue holds this many turns ahead. */
export const TURN_QUEUE = 2;

// ─── Reeds ───────────────────────────────────────────────────────────────────────────────────────

/** Race steps before the first ring of reeds closes (25 s); previews close in sooner. */
export const CLOSE_START = 1500;
export const CLOSE_START_ATTRACT = 600;
/** Steps between rings. */
export const CLOSE_EVERY = 150;
/** Steps a ring rustles before it closes. */
export const CLOSE_WARN = 90;

// ─── Match flow ──────────────────────────────────────────────────────────────────────────────────

export const PHASE_SETUP = 0;
export const PHASE_COUNTDOWN = 1;
export const PHASE_RACE = 2;
export const PHASE_ROUND_END = 3;
export const PHASE_MATCH_END = 4;

export const MODE_LOCAL = 0;
export const MODE_LAN = 1;
export const MODE_ATTRACT = 2;

/** Steps per count of the countdown (three counts), and the whole countdown in previews. */
export const COUNT_BEAT = 40;
export const COUNTDOWN = COUNT_BEAT * 3;
export const COUNTDOWN_ATTRACT = 30;
/** Steps the round result stays up, and from when a key skips it. */
export const ROUND_END_STEPS = 170;
export const ROUND_END_ATTRACT = 70;
export const ROUND_SKIP_AFTER = 30;
/**
 * Steps between a rider being thrown and its splash being heard. Over a network the throw may be a
 * guess that a late input takes back; the sound waits out most of those corrections (the picture
 * does not: the rider is shown thrown at once). It is part of the simulation, so every peer hears the same.
 */
export const WIPEOUT_CUE_DELAY = 8;
/** Steps between the deciding crash and the match-end card. */
export const MATCH_END_DELAY = 70;
/** Steps the match-end card ignores "play again" for, so a steering key does not skip it. */
export const MATCH_END_LOCK = 45;
/** Steps the setup and match-end cards may move for (longer than MATCH_END_LOCK); after them the host may rest. */
export const CARD_MOVES = 95;
/** Steps after which a preview starts a new match by itself. */
export const ATTRACT_REMATCH = 200;
/** Race steps run per step once every human rider is out and computer riders still race. */
export const FAST_FORWARD = 3;

/** Why a rider is out. */
export const CAUSE_NONE = 0;
export const CAUSE_BANK = 1;
export const CAUSE_WAKE = 2;
export const CAUSE_RIDER = 3;
export const CAUSE_REEDS = 4;

/** Rows of the setup card (the cursor's values), and the match-end card's buttons. */
export const ROW_RIVALS = 0;
export const ROW_SKILL = 1;
export const ROW_POND = 2;
export const ROW_TARGET = 3;
export const ROW_START = 4;
export const SETUP_ROW_COUNT = 5;
/** Rounds-to-win choices. */
export const TARGETS: readonly number[] = Object.freeze([2, 3, 5]);
/** Pond value of a tour. */
export const POND_TOUR = -1;

export const LEVELS: readonly BotLevel[] = Object.freeze(['easy', 'normal', 'hard']);

// ─── Achievements, cues and stats ────────────────────────────────────────────────────────────────

/** Cells ridden in one round for the space-hog achievement. */
export const SPACE_HOG_CELLS = 240;
/** Reed rings a round must have seen for the reed-dancer achievement. */
export const REED_DANCER_RINGS = 3;

/** Achievement ids (stored as `wake-riders/<id>`), in the order of their bit in `WakeState.awarded`. */
export const ACHIEVEMENTS: readonly string[] = Object.freeze(['clean-sweep', 'double-cut', 'reed-dancer', 'space-hog']);
export const ACH_CLEAN_SWEEP = 0;
export const ACH_DOUBLE_CUT = 1;
export const ACH_REED_DANCER = 2;
export const ACH_SPACE_HOG = 3;

/** Cues, by the index events carry. */
export const CUE_LIST: readonly CueId[] = Object.freeze([
  `${WAKE_ID}/count`,
  `${WAKE_ID}/go`,
  `${WAKE_ID}/boost`,
  `${WAKE_ID}/wipeout`,
  `${WAKE_ID}/rustle`,
  `${WAKE_ID}/reeds`,
  `${WAKE_ID}/round`,
  `${WAKE_ID}/win`,
  `${WAKE_ID}/lose`,
  'nav.move',
  'ui.toggle',
  'ui.confirm',
  'game.pause',
  'game.resume',
] as const);
export const CUE_COUNT = 0;
export const CUE_GO = 1;
export const CUE_BOOST = 2;
export const CUE_WIPEOUT = 3;
export const CUE_RUSTLE = 4;
export const CUE_REEDS = 5;
export const CUE_ROUND = 6;
export const CUE_WIN = 7;
export const CUE_LOSE = 8;
export const CUE_MOVE = 9;
export const CUE_TOGGLE = 10;
export const CUE_CONFIRM = 11;
export const CUE_PAUSE = 12;
export const CUE_RESUME = 13;

/** The kit sound each of the game's own cues stands in for until Wake Riders has patches. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [`${WAKE_ID}/count`]: 'sfx.countdown',
  [`${WAKE_ID}/go`]: 'sfx.powerup',
  [`${WAKE_ID}/boost`]: 'sfx.jump',
  [`${WAKE_ID}/wipeout`]: 'sfx.hit',
  [`${WAKE_ID}/rustle`]: 'sfx.step',
  [`${WAKE_ID}/reeds`]: 'sfx.land',
  [`${WAKE_ID}/round`]: 'sfx.coin',
  [`${WAKE_ID}/win`]: 'sfx.win',
  [`${WAKE_ID}/lose`]: 'sfx.lose',
} as const);

/** Stat counters, by the index events carry (single-player matches only: they are the player's). */
export const STATS: readonly string[] = Object.freeze(['rounds', 'rounds-won', 'cuts', 'wipeouts']);
export const STAT_ROUNDS = 0;
export const STAT_ROUNDS_WON = 1;
export const STAT_CUTS = 2;
export const STAT_WIPEOUTS = 3;

const EV_CUE = 1;
const EV_SCORE = 2;
const EV_STAT = 3;
const EV_ACHIEVEMENT = 4;
const EV_RESULT = 5;
/** Events a state can hold between drains (three numbers each); more are dropped. */
export const EVENT_CAP = 32;

// ─── State ───────────────────────────────────────────────────────────────────────────────────────

/** One rider. Plain numbers and flags: the snapshot writes every field. */
export interface Rider {
  /** The cell the rider is entering (its place for every rule). */
  x: number;
  y: number;
  /** The cell it is coming from: it is drawn between the two by `progress`. */
  px: number;
  py: number;
  /** Heading 0–3: up, right, down, left. */
  dir: number;
  /** Way from (px, py) to (x, y), Q16.16 in 0 … FIXED_ONE. */
  progress: Fixed;
  alive: boolean;
  /** Race step of the wipeout, -1 while afloat. */
  outAt: number;
  /** CAUSE_* of the wipeout. */
  cause: number;
  /** The rider whose wake or hull it hit, -1 for none. */
  killer: number;
  /** Turns waiting for the next cells (headings), oldest first. */
  q0: number;
  q1: number;
  qn: number;
  /** Boost: steps left in the tank, steps of burst asked for, run dry, boosting now, refill counter. */
  fuel: number;
  burst: number;
  spent: boolean;
  boosting: boolean;
  refill: number;
  /**
   * The key bits (IN_KEYS) of the seat's input on the previous step. A press counts on the step it
   * starts, so a key still down does nothing more, and neither does rollback's guess that it is.
   */
  prev: number;
  /** Skill 0–2 of the bot that may steer this rider. */
  level: number;
  /** A seat without a bot level: a person (here or on the LAN). */
  human: boolean;
  /** Rounds won this match. */
  points: number;
  /** This round: cells ridden, and rivals thrown by this rider's wake. */
  cells: number;
  cuts: number;
}

/** The whole match. */
export interface WakeState {
  /** Match seed (uint32). */
  readonly seed: number;
  /** MODE_*. */
  readonly mode: number;
  /** Seats the host steers (1–4). */
  readonly seats: number;
  /** Riders in the match (2–4); riders from `seats` on are computer riders. */
  riders: number;
  /** Skill of the computer riders, as chosen on the setup card. */
  level: number;
  /** POND_TOUR or an arena index. */
  pond: number;
  /** Rounds to win. */
  target: number;
  /** Race steps before the reeds start (CLOSE_START, sooner in previews). */
  readonly closeStart: number;
  /** PHASE_*. */
  phase: number;
  /** Steps in this phase. */
  t: number;
  /** Rounds started this match (the current round's number). */
  round: number;
  /** Matches finished since init. */
  matches: number;
  /** Where this match's tour starts in TOUR. */
  tour: number;
  /** Arena index of this round. */
  arena: number;
  /** Race steps so far this round. */
  roundStep: number;
  /** Reed rings closed. */
  rings: number;
  paused: boolean;
  /** Selected row of the setup card, or button of the match-end card. */
  cursor: number;
  /** Winner of the last round (-1: nobody, or still racing) and of the match (-1: undecided). */
  roundWinner: number;
  matchWinner: number;
  /** Rounds nobody won, this match. */
  draws: number;
  /** Bits of the achievements sent this match. */
  awarded: number;
  /** MAX_RIDERS riders; only the first `riders` take part. */
  readonly r: Rider[];
  /** Per cell: 0, or 1 + the rider whose wake lies there. */
  readonly owner: Uint8Array;
  /** Per cell: the race step its wake was laid at. */
  readonly laid: Uint16Array;
  /** sfc32 state: the tour order and the computer riders' choices. */
  readonly rng: Uint32Array;
  /** Events since the last drain: EVENT_CAP triples of (kind, a, b). */
  readonly ev: Int32Array;
  evN: number;
}

function freshRider(): Rider {
  return {
    x: 0,
    y: 0,
    px: 0,
    py: 0,
    dir: 0,
    progress: FIXED_ONE,
    alive: false,
    outAt: -1,
    cause: CAUSE_NONE,
    killer: -1,
    q0: 0,
    q1: 0,
    qn: 0,
    fuel: FUEL_MAX,
    burst: 0,
    spent: false,
    boosting: false,
    refill: 0,
    prev: 0,
    level: 1,
    human: false,
    points: 0,
    cells: 0,
    cuts: 0,
  };
}

/** An empty state: what `init` fills in and `restore` writes into. */
export function blankState(seed: number, mode: number, seats: number, closeStart: number): WakeState {
  return {
    seed: seed >>> 0,
    mode,
    seats,
    riders: 2,
    level: 1,
    pond: POND_TOUR,
    target: 3,
    closeStart,
    phase: PHASE_SETUP,
    t: 0,
    round: 0,
    matches: 0,
    tour: 0,
    arena: 0,
    roundStep: 0,
    rings: 0,
    paused: false,
    cursor: ROW_START,
    roundWinner: -1,
    matchWinner: -1,
    draws: 0,
    awarded: 0,
    r: [freshRider(), freshRider(), freshRider(), freshRider()],
    owner: new Uint8Array(CELLS),
    laid: new Uint16Array(CELLS),
    rng: new Uint32Array(4),
    ev: new Int32Array(EVENT_CAP * 3),
    evN: 0,
  };
}

function levelIndex(value: unknown): number | undefined {
  const i = LEVELS.indexOf(value as BotLevel);
  return i < 0 ? undefined : i;
}

function intOption(value: OptionValue | undefined, lo: number, hi: number): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= lo && value <= hi ? value : undefined;
}

/**
 * `GameModule.init`. Options (all optional): `riders` 2–4 or `rivals` 1–3, `level` 'easy' | 'normal' |
 * 'hard', `pond` 'tour' or a pond id, `rounds` 2 | 3 | 5 (rounds to win), `setup` false to skip the
 * setup card. Only the seats' count and bot levels are read from the seats: who sits where is
 * different on each LAN peer.
 */
export function initWake(seed: number, opts: Pick<GameOpts, 'mode' | 'seats' | 'options'>): WakeState {
  const mode = opts.mode === 'attract' ? MODE_ATTRACT : opts.mode === 'lan' ? MODE_LAN : MODE_LOCAL;
  const seats = Math.max(1, Math.min(MAX_RIDERS, opts.seats.length));
  const o = opts.options;
  const s = blankState(seed, mode, seats, mode === MODE_ATTRACT ? CLOSE_START_ATTRACT : CLOSE_START);
  s.rng.set(seedRng(hash32(`${WAKE_ID}/match/${seed >>> 0}`)));
  const seatLevel = opts.seats.map((seat) => levelIndex(seat.level)).find((l) => l !== undefined);
  s.level = levelIndex(o['level']) ?? seatLevel ?? 1;
  const rivals = intOption(o['rivals'], 1, MAX_RIDERS - 1);
  const wanted = intOption(o['riders'], 2, MAX_RIDERS) ?? (rivals !== undefined ? rivals + 1 : mode === MODE_LAN ? seats : 3);
  s.riders = Math.max(2, seats, wanted);
  const pond = o['pond'];
  s.pond = typeof pond === 'string' && pond !== 'tour' ? (arenaById(pond)?.index ?? POND_TOUR) : POND_TOUR;
  const rounds = o['rounds'];
  s.target = typeof rounds === 'number' && TARGETS.includes(rounds) ? rounds : 3;
  for (let i = 0; i < MAX_RIDERS; i++) {
    const r = s.r[i]!;
    const own = i < seats ? levelIndex(opts.seats[i]?.level) : undefined;
    r.human = i < seats && own === undefined;
    r.level = own ?? s.level;
  }
  if (mode === MODE_LOCAL && o['setup'] !== false) {
    s.phase = PHASE_SETUP;
    s.cursor = ROW_START;
  } else startMatch(s);
  return s;
}

/** People in the match (seats without a bot level). */
export function humanCount(s: WakeState): number {
  let n = 0;
  for (let i = 0; i < s.riders; i++) if (s.r[i]!.human) n++;
  return n;
}

/** The one person of a single-player match (stats, achievements and the win or lose cue are theirs), else -1. */
export function soloHuman(s: WakeState): number {
  let found = -1;
  for (let i = 0; i < s.riders; i++) {
    if (!s.r[i]!.human) continue;
    if (found >= 0) return -1;
    found = i;
  }
  return found;
}

/** Riders still afloat. */
export function aliveCount(s: WakeState): number {
  let n = 0;
  for (let i = 0; i < s.riders; i++) if (s.r[i]!.alive) n++;
  return n;
}

/** The pond of the current round. */
export function arenaOf(s: WakeState): Arena {
  return ARENAS[s.arena] ?? ARENAS[0]!;
}

/** Reed rings closed at race step `step`. */
export function ringsAt(s: Pick<WakeState, 'closeStart'>, arena: Arena, step: number): number {
  if (step < s.closeStart) return 0;
  return Math.min(arena.maxRings, 1 + (((step - s.closeStart) / CLOSE_EVERY) | 0));
}

/** The race step at which the reeds take a cell `edge` cells from the pond's edge. */
export function reedStep(s: Pick<WakeState, 'closeStart'>, edge: number): number {
  return s.closeStart + (edge >> 1) * CLOSE_EVERY;
}

/** Race steps until the next ring closes, or -1 when every ring has. */
export function nextRingIn(s: WakeState): number {
  const arena = arenaOf(s);
  if (s.rings >= arena.maxRings) return -1;
  return s.closeStart + s.rings * CLOSE_EVERY - s.roundStep;
}

/** Steps the wake in cell `i` stays solid (0: open water as far as wakes go). */
export function wakeLeft(s: WakeState, i: number): number {
  if (s.owner[i] === 0) return 0;
  const left = WAKE_LIFE - (s.roundStep - s.laid[i]!);
  return left > 0 ? left : 0;
}

/** Whether cell (x, y) can be ridden into now: inside the pond, no rock, no reeds, no solid wake. */
export function openWater(s: WakeState, arena: Arena, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= GRID_W || y >= GRID_H) return false;
  const i = cellIndex(x, y);
  return arena.rock[i] === 0 && arena.edge[i]! >= s.rings * 2 && wakeLeft(s, i) === 0;
}

/** The rider (afloat) whose place is cell (x, y), other than `except`; -1 for none. */
export function riderAt(s: WakeState, x: number, y: number, except: number): number {
  for (let j = 0; j < s.riders; j++) {
    const o = s.r[j]!;
    if (j !== except && o.alive && o.x === x && o.y === y) return j;
  }
  return -1;
}

/** Race steps run per step right now (FAST_FORWARD once only computer riders are left of a match with people). */
export function raceSpeed(s: WakeState): number {
  if (s.mode === MODE_ATTRACT) return 1;
  let humans = 0;
  let humansAlive = 0;
  for (let i = 0; i < s.riders; i++) {
    const r = s.r[i]!;
    if (!r.human) continue;
    humans++;
    if (r.alive) humansAlive++;
  }
  return humans > 0 && humansAlive === 0 ? FAST_FORWARD : 1;
}

// ─── Events ──────────────────────────────────────────────────────────────────────────────────────

function push(s: WakeState, kind: number, a: number, b: number): void {
  if (s.evN >= EVENT_CAP) return;
  const o = s.evN * 3;
  s.ev[o] = kind;
  s.ev[o + 1] = a;
  s.ev[o + 2] = b;
  s.evN++;
}

/** A cue; `x` (a cell column, or -1) pans it across the pond. */
export function cue(s: WakeState, index: number, x = -1): void {
  if (s.mode === MODE_ATTRACT) return;
  push(s, EV_CUE, index, x);
}

export function scoreEvent(s: WakeState, player: number, score: number): void {
  if (player < s.seats) push(s, EV_SCORE, player, score);
}

/** A counter of the single player (nothing in matches with several people or none). */
export function stat(s: WakeState, index: number, delta: number): void {
  if (s.mode === MODE_LOCAL && soloHuman(s) >= 0) push(s, EV_STAT, index, delta);
}

/** An achievement of the single player, once per match. */
export function award(s: WakeState, index: number): void {
  if (s.mode !== MODE_LOCAL || soloHuman(s) < 0 || (s.awarded & (1 << index)) !== 0) return;
  s.awarded |= 1 << index;
  push(s, EV_ACHIEVEMENT, index, 0);
}

export function resultEvent(s: WakeState, winner: number): void {
  push(s, EV_RESULT, winner, 0);
}

/** `GameEvents.drain`: the events of the last step as objects; clears them and nothing else. */
export function drainWake(s: WakeState): readonly GameEvent[] {
  if (s.evN === 0) return NO_EVENTS;
  const out: GameEvent[] = [];
  for (let k = 0; k < s.evN; k++) {
    const kind = s.ev[k * 3]!;
    const a = s.ev[k * 3 + 1]!;
    const b = s.ev[k * 3 + 2]!;
    if (kind === EV_CUE) {
      const id = CUE_LIST[a];
      if (id !== undefined) out.push(b < 0 ? { type: 'cue', cue: id } : { type: 'cue', cue: id, pan: (b * 2 - (GRID_W - 1)) / (GRID_W - 1) });
    } else if (kind === EV_SCORE) out.push({ type: 'score', player: a, score: b });
    else if (kind === EV_STAT) out.push({ type: 'stat', key: STATS[a] ?? 'rounds', delta: b });
    else if (kind === EV_ACHIEVEMENT) out.push({ type: 'achievement', id: ACHIEVEMENTS[a] ?? ACHIEVEMENTS[0]! });
    else if (kind === EV_RESULT) out.push(resultOf(s, a));
  }
  s.evN = 0;
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/**
 * The match result. Neutral, like every versus game's: `outcome` 'win' with the winning rider in
 * `winner`; the host reads it from the local seat's side. `scores` are rounds won per rider.
 */
function resultOf(s: WakeState, winner: number): GameResultEvent {
  const scores: number[] = [];
  let rounds = 0;
  for (let i = 0; i < s.riders; i++) {
    scores.push(s.r[i]!.points);
    rounds += s.r[i]!.points;
  }
  return { type: 'result', outcome: 'win', winner, scores, stats: { rounds: rounds + s.draws, draws: s.draws, riders: s.riders } };
}

/** XP for the winner and for everyone else who finished the match. */
export const WAKE_XP = Object.freeze({ win: 60, loss: 20, perRound: 8 });

/**
 * `GameEvents.xpFor`: a match won or lost by `player` (the local seat), plus a little for every round
 * it took. A match nobody finished earns nothing.
 */
export function wakeXp(result: GameResultEvent, player = 0): number {
  if (result.outcome !== 'win' || result.winner === undefined) return 0;
  const mine = result.scores?.[player] ?? 0;
  return (result.winner === player ? WAKE_XP.win : WAKE_XP.loss) + mine * WAKE_XP.perRound;
}

// ─── Starting a match and a round ────────────────────────────────────────────────────────────────

/** A new match with the current settings: scores cleared, round one counting down. */
export function startMatch(s: WakeState): void {
  for (const r of s.r) r.points = 0;
  s.round = 0;
  s.matchWinner = -1;
  s.draws = 0;
  s.awarded = 0;
  s.paused = false;
  // The tour starts on a pond picked by the match's own stream, so rematches travel differently.
  s.tour = sfc32Next(s.rng) % TOUR.length;
  startRound(s);
}

/** The next round: a clean pond, everyone at a starting place, the countdown running. */
export function startRound(s: WakeState): void {
  s.round++;
  s.arena = s.pond >= 0 && s.pond < ARENAS.length ? s.pond : TOUR[(s.tour + s.round - 1) % TOUR.length]!;
  const arena = arenaOf(s);
  s.owner.fill(0);
  s.laid.fill(0);
  s.roundStep = 0;
  s.rings = 0;
  s.roundWinner = -1;
  s.phase = PHASE_COUNTDOWN;
  s.t = 0;
  for (let i = 0; i < MAX_RIDERS; i++) {
    const r = s.r[i]!;
    const taking = i < s.riders;
    // Starting places rotate, so nobody keeps the same side of the pond.
    const spawn = arena.spawns[(i + s.round - 1) % s.riders] ?? arena.spawns[0]!;
    r.x = r.px = taking ? spawn.x : 0;
    r.y = r.py = taking ? spawn.y : 0;
    r.dir = taking ? spawn.dir : 0;
    r.progress = FIXED_ONE;
    r.alive = taking;
    r.outAt = -1;
    r.cause = CAUSE_NONE;
    r.killer = -1;
    r.q0 = r.q1 = r.qn = 0;
    r.fuel = FUEL_MAX;
    r.burst = 0;
    r.spent = false;
    r.boosting = false;
    r.refill = 0;
    r.cells = 0;
    r.cuts = 0;
  }
}

/** Back to the setup card: an empty pond behind it. */
export function openSetup(s: WakeState): void {
  s.phase = PHASE_SETUP;
  s.t = 0;
  s.cursor = ROW_START;
  s.owner.fill(0);
  s.laid.fill(0);
  s.roundStep = 0;
  s.rings = 0;
  for (const r of s.r) r.alive = false;
}

/** Steps the countdown runs in this match. */
export function countdownSteps(s: WakeState): number {
  return s.mode === MODE_ATTRACT ? COUNTDOWN_ATTRACT : COUNTDOWN;
}

/** `GameModule.idle`: nothing moves until a key comes (the setup card, a pause, the match-end card). */
export function wakeIdle(s: WakeState): boolean {
  if (s.mode === MODE_ATTRACT || s.evN > 0) return false;
  // Both cards move for a moment after they open.
  return s.paused || (s.phase === PHASE_SETUP && s.t > CARD_MOVES) || (s.phase === PHASE_MATCH_END && s.t > CARD_MOVES);
}
