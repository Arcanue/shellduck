/**
 * Pond Push on the engine: the match state and the pure `step`.
 *
 * A match is rounds of four phases, timed in steps of the engine clock (30 Hz):
 * - **plan** (10 s by default): every player gives each of their ducks a direction (16) and a power
 *   (0 = stay, 1–5), then locks in. Plans are drafts held in `plans`; nobody else's draft is ever
 *   shown, sent to a model or given to a bot (see module-agent.ts and bot.ts `publicView`). When
 *   every player still in has locked, or the timer runs out (drafts as they stand), the round goes on.
 * - **reveal** (about 0.7 s): the plans are copied to `revealed`, which is public from here on, and
 *   every arrow shows.
 * - **slide**: all ducks launch at once and physics.ts runs until everything has stopped and sunk.
 * - **shrink** (1 s): the floe cracks smaller (and shifts, by the state's RNG); ducks left off it
 *   fall in. Then the next round, or the end: the last player with a duck on the ice wins; nobody
 *   left is a draw; after MAX_ROUNDS the most ducks win (equal counts draw).
 *
 * Planning and resolving are separate steps with separate state (`plans` and `locked` before the
 * reveal, `revealed` after), so the LAN commit-reveal protocol (class B) can carry each plan as a
 * commitment and then a reveal: both peers then resolve the same `revealed` plans with the same
 * fixed-point physics.
 *
 * Inputs name their seat and the step checks it: a seat changes only its own draft, only while
 * planning, and never after it has locked. `step` never reads the peer-relative seat fields.
 *
 * The drafts, cursors, drags and open locks differ between LAN peers while planning, so the desync
 * hash (module-sync.ts, `GameModule.hash`) leaves them out; saves and golden replays still cover
 * the whole state.
 */

import type { BotLevel, Fixed, GameEvent, GameOpts, GameResultEvent, RngState, SeatInput } from '../../engine/contracts/index.js';
import { FIXED_ONE, createRng, fixedAtan2, fixedCos, fixedFromInt, fixedMul, fixedSin, fixedSqrt, hash32, seedRng } from '../../engine/contracts/index.js';
import { POND_PUSH_ID } from './meta.js';
import { TICK_VOLUME, bumpVolume, cuePan, launchVolume } from './module-cues.js';
import { DIRECTIONS, DIR_UNITS, FALL_FRAMES, MAX_POWER, launchVelocity, offFloe, settled, stepSlide, type Duck, type Floe } from './physics.js';
import { LEVELS, OPTION, SETUP_START, fromPick, opensSetup, setupClick, setupKey, setupOptions, type PondSetup } from './setup.js';

/** Steps per second (meta.simHz). */
export const SIM_HZ = 30;
/** Planning time by default (10 s), and the range the `planSeconds` option may set. */
export const PLAN_SECONDS = 10;
/** The same with Claude or Codex in a seat: a model may take up to 15 s (PROVIDER_TIMEOUT_MS). Who has locked in does not wait for the timer. */
export const PLAN_SECONDS_AGENT = 20;
export const PLAN_SECONDS_MIN = 5;
export const PLAN_SECONDS_MAX = 30;
/** Planning time in attract previews (bots lock in fast). */
export const ATTRACT_PLAN_FRAMES = 30;
/** Steps the reveal shows every arrow before the launch. */
export const REVEAL_FRAMES = 20;
/** A slide is cut off after this many steps (everything has long stopped by then). */
export const SLIDE_MAX = 300;
/** Steps of the crack: the edge falls away at CRACK_AT, the rest lets ducks sink. */
export const SHRINK_FRAMES = 30;
export const CRACK_AT = 8;
/** Steps after the end before "next match" is accepted. */
export const OVER_DELAY = 30;
/** Rounds before the match is decided on ducks left. */
export const MAX_ROUNDS = 12;
/** The floe: starting radius, shrink per round, smallest radius (units). */
export const FLOE_R0: Fixed = fixedFromInt(15);
export const FLOE_SHRINK: Fixed = FIXED_ONE + (FIXED_ONE >> 1);
export const FLOE_MIN: Fixed = fixedFromInt(5);
/** Ducks per player: four in a duel, three each with three or four players. */
export function ducksPerPlayer(players: number): number {
  return players <= 2 ? 4 : 3;
}
/** How near a press beside a duck still takes it (units from its body). */
export const GRAB_R: Fixed = fixedFromInt(2) + (FIXED_ONE >> 2);
/** Drag length per power level (units). */
export const DRAG_PER_POWER: Fixed = FIXED_ONE + (FIXED_ONE >> 1);

/** Cues (namespaced `pond-push/<name>`). */
export const CUE = Object.freeze({
  lock: `${POND_PUSH_ID}/lock`,
  tick: `${POND_PUSH_ID}/tick`,
  reveal: `${POND_PUSH_ID}/reveal`,
  launch: `${POND_PUSH_ID}/launch`,
  bump: `${POND_PUSH_ID}/bump`,
  splash: `${POND_PUSH_ID}/splash`,
  crack: `${POND_PUSH_ID}/crack`,
  win: `${POND_PUSH_ID}/win`,
  round: `${POND_PUSH_ID}/round`,
  aim: `${POND_PUSH_ID}/aim`,
} as const);

export const CUES = Object.freeze(Object.values(CUE));

/** Achievement ids (stored as `pond-push/<id>`). */
export const ACHIEVEMENT = Object.freeze({ lastDuck: 'last-duck-floating' } as const);

/** Kit stand-ins until the game has its own sounds. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.lock]: 'ui.confirm',
  [CUE.tick]: 'sfx.countdown',
  [CUE.reveal]: 'ui.toggle',
  [CUE.launch]: 'sfx.shoot',
  [CUE.bump]: 'sfx.hit',
  [CUE.splash]: 'sfx.hurt',
  [CUE.crack]: 'sfx.explode',
  [CUE.win]: 'sfx.win',
  [CUE.round]: 'sfx.countdown',
  [CUE.aim]: 'sfx.step',
} as const);

/** One duck's move: a direction 0–15 (0 = east, clockwise) and a power 0–5 (0 = stay put). */
export interface Move {
  readonly dir: number;
  readonly power: number;
}

/** A player's plan: one move per duck of theirs, in duck order. */
export type Plan = readonly Move[];

/**
 * What a step can be told (every input belongs to a seat):
 * - `select`, `cycle`: which of your ducks the keyboard edits.
 * - `rotate`, `power`: turn the selected duck's arrow one direction, or change its power by one.
 * - `aim`: set one duck's move outright.
 * - `drag`: the mouse, in world units (the input layer maps cells to the floe): `start` grabs your
 *   duck under the pointer, `move` and `end` aim it the way the pointer went from there (how far sets
 *   the power). A `start` says what else it hit, each taken only while that is on the screen: a choice
 *   of the match-setup card (`pick`, setup.ts), a duck's `number` in the controls, the pause card
 *   (`resume`). `duck` is how large a duck is drawn on that screen.
 * - `plan`: a whole plan at once (bots, AI seats, a LAN reveal), optionally locking in.
 * - `lock`: lock in your plan as it stands. `by`: with a click on LOCK IN, which is not there yet
 *   while the setup card is up.
 * - `next`: a new match once one has ended. `pause`: pause or resume (not over LAN or in previews).
 */
export interface DuckBox {
  /** Half the width at the head and at the body. */
  readonly head: Fixed;
  readonly body: Fixed;
  /** From the duck's place on the ice: the top of its headgear (by seat), where its body starts, its foot. */
  readonly top: readonly Fixed[];
  readonly neck: Fixed;
  readonly foot: Fixed;
  /** One pixel down the screen: half a cell. */
  readonly pixel: Fixed;
}

export type PondInput =
  | { readonly kind: 'select'; readonly duck: number }
  | { readonly kind: 'cycle'; readonly delta: 1 | -1 }
  | { readonly kind: 'rotate'; readonly delta: 1 | -1 }
  | { readonly kind: 'power'; readonly delta: 1 | -1 }
  | { readonly kind: 'aim'; readonly duck: number; readonly dir: number; readonly power: number }
  | { readonly kind: 'drag'; readonly stage: 'start' | 'move' | 'end'; readonly x: Fixed; readonly y: Fixed; readonly pick?: number; readonly number?: number; readonly resume?: true; readonly duck?: DuckBox }
  | { readonly kind: 'plan'; readonly moves: Plan; readonly lock: boolean }
  | { readonly kind: 'lock'; readonly by?: 'click' }
  | { readonly kind: 'next' }
  | { readonly kind: 'pause' };

export type Phase = 'plan' | 'reveal' | 'slide' | 'shrink' | 'over';

/** The whole match. Plain data: hashed, saved and replayed by the host. */
export interface PondState {
  readonly seed: number;
  /** Seats in the match (2–4) and ducks per seat. */
  readonly players: number;
  readonly ducksPer: number;
  /** Planning time in steps. */
  readonly planLimit: number;
  /** The floe's crack RNG (sfc32 state). */
  rng: RngState;
  /** Matches started before this one. */
  match: number;
  /** Rounds played before this one in the match. */
  round: number;
  phase: Phase;
  /** Steps since the phase began. */
  phaseFrames: number;
  floe: Floe;
  /** The floe this round's crack leaves (equal to `floe` outside the shrink phase). */
  nextFloe: Floe;
  /** The floe before the last crack (the renderer breaks the lost rim into sinking chunks). */
  oldFloe: Floe;
  /** Every duck, seat by seat (seat p owns ducks p·ducksPer … p·ducksPer + ducksPer − 1). */
  ducks: Duck[];
  /** Each seat's draft plan. HIDDEN from everyone else until the reveal. */
  plans: Move[][];
  /** Each seat has locked in this round (seats with no duck left count as locked). */
  locked: boolean[];
  /** The plans everyone slid with this round: empty before the reveal, public after it. */
  revealed: Move[][];
  /** Each seat's selected duck (index within its own ducks) and the duck its mouse drag holds (−1). */
  cursor: number[];
  drag: number[];
  /**
   * Where each seat's mouse drag was pressed (x, y pairs, world units), and whether the pointer has
   * since moved away from that spot. Until it has, the drag is only a click: it selects the duck and
   * leaves its move alone (a plain click never wipes the push already set).
   */
  press: Fixed[];
  aimed: boolean[];
  paused: boolean;
  /** −2 while playing, −1 for a draw, else the winning seat. */
  winner: number;
  /** Matches won per seat. */
  wins: number[];
  /** This match's knock-offs per seat (rival ducks bumped into the pond). */
  knockoffs: number[];
  /**
   * House players: seats beyond the host's (the `players` option, or the setup card) that the step
   * plays itself with the same bot, at `houseLevel`, each from its own stream in `houseRng`.
   */
  readonly house: readonly boolean[];
  readonly houseLevel: BotLevel;
  readonly houseRng: RngState[];
  /** The level every bot plays at, chosen on the setup card (null: each seat's own level). */
  botLevel: BotLevel | null;
  /** The match-setup card while it is up (setup.ts), else null. */
  setup: PondSetup | null;
  /**
   * The person's seat in a local match (achievements go to it), else -1: previews and LAN matches
   * award none, since a LAN state must look the same on both peers.
   */
  readonly person: number;
  readonly attract: boolean;
  readonly lan: boolean;
  musicOn: boolean;
  events: GameEvent[];
}

/** Clamps an integer option. */
function intOption(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === 'number' && Number.isInteger(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

/**
 * The seat count of a match: the seats the host gave, or more with the `players` option (house
 * players fill the rest; not over LAN, where every seat is a peer's), 2–4.
 */
export function playersOf(opts: Partial<Pick<GameOpts, 'seats' | 'mode' | 'options'>>): number {
  const n = opts.seats?.length ?? 2;
  const asked = opts.mode === 'lan' ? 0 : intOption(opts.options?.[OPTION.players], 2, 4, 0);
  return Math.min(4, Math.max(2, n, asked));
}

function levelOf(v: unknown): BotLevel | undefined {
  return (LEVELS as readonly unknown[]).includes(v) ? (v as BotLevel) : undefined;
}

/** The seed of house player `p`'s decision stream. */
export function houseSeed(seed: number, p: number): number {
  return hash32(`pond-push/house/${seed >>> 0}/${p}`);
}

/** A fresh match. Deterministic in its arguments. */
export function initPond(seed: number, opts: Partial<Pick<GameOpts, 'mode' | 'seats' | 'options'>>): PondState {
  const players = playersOf(opts);
  const attract = opts.mode === 'attract';
  const usual = (opts.seats ?? []).some((s) => s.kind === 'provider') ? PLAN_SECONDS_AGENT : PLAN_SECONDS;
  const planLimit = attract ? ATTRACT_PLAN_FRAMES : intOption(opts.options?.[OPTION.planSeconds], PLAN_SECONDS_MIN, PLAN_SECONDS_MAX, usual) * SIM_HZ;
  const seated = Math.min(players, opts.seats?.length ?? 2);
  const house = Array.from({ length: players }, (_, p) => p >= seated);
  const houseLevel = levelOf(opts.options?.[OPTION.level]) ?? levelOf(opts.seats?.find((s) => s.kind === 'bot')?.level) ?? 'normal';
  const ducksPer = ducksPerPlayer(players);
  const floe: Floe = { cx: 0, cy: 0, r: FLOE_R0 };
  const st: PondState = {
    seed: seed >>> 0,
    players,
    ducksPer,
    planLimit,
    rng: seedRng(seed >>> 0),
    match: 0,
    round: 0,
    phase: 'plan',
    phaseFrames: 0,
    floe,
    nextFloe: { ...floe },
    oldFloe: { ...floe },
    ducks: startingDucks(players, ducksPer),
    plans: [],
    locked: [],
    revealed: [],
    cursor: Array.from({ length: players }, () => 0),
    drag: Array.from({ length: players }, () => -1),
    press: Array.from({ length: players * 2 }, () => 0),
    aimed: Array.from({ length: players }, () => false),
    paused: false,
    winner: -2,
    wins: Array.from({ length: players }, () => 0),
    knockoffs: Array.from({ length: players }, () => 0),
    house,
    houseLevel,
    houseRng: house.map((h, p) => (h ? seedRng(houseSeed(seed, p)) : new Uint32Array(4))),
    botLevel: null,
    setup: null,
    person: attract || opts.mode === 'lan' ? -1 : (opts.seats ?? []).findIndex((x) => x.kind === 'local'),
    attract,
    lan: opts.mode === 'lan',
    musicOn: false,
    events: [],
  };
  resetPlans(st);
  return st;
}

/**
 * `GameModule.init`: `initPond`, with the match-setup card up when the host left the choices open
 * (setup.ts `opensSetup`: a person against bots, no players or planning time passed).
 */
export function initPondMatch(seed: number, opts: Partial<Pick<GameOpts, 'mode' | 'seats' | 'options'>>): PondState {
  const st = initPond(seed, opts);
  if (opensSetup(opts)) st.setup = { row: 0, players: st.players, level: st.houseLevel, planSeconds: Math.round(st.planLimit / SIM_HZ), seated: Math.max(2, Math.min(4, opts.seats?.length ?? 2)) };
  return st;
}

/**
 * The starting line-ups: each seat's ducks in a row across the radius at its own bearing (seat 0
 * west, the others spread evenly around), half way out, facing the centre.
 */
export function startingDucks(players: number, ducksPer: number): Duck[] {
  const ducks: Duck[] = [];
  const out = FLOE_R0 >> 1;
  const gap = fixedFromInt(2) + fixedMul(FIXED_ONE, 39322); // 2.6 units apart
  for (let p = 0; p < players; p++) {
    const bearing = (2048 + Math.floor((p * 4096) / players)) & 4095;
    const c = fixedCos(bearing);
    const s = fixedSin(bearing);
    const cx = fixedMul(c, out);
    const cy = fixedMul(s, out);
    for (let k = 0; k < ducksPer; k++) {
      // Offsets −1.5, −0.5, 0.5, 1.5 gaps (four ducks) or −1, 0, 1 (three), along the tangent.
      const off = fixedMul(gap, ((2 * k - (ducksPer - 1)) * FIXED_ONE) >> 1);
      ducks.push({ owner: p, x: (cx - fixedMul(s, off)) | 0, y: (cy + fixedMul(c, off)) | 0, vx: 0, vy: 0, alive: true, fall: -1, lastHit: -1 });
    }
  }
  return ducks;
}

/** The direction (0–15) from a duck towards the floe's centre: a fresh plan's arrows point inwards. */
export function inwardDir(duck: Pick<Duck, 'x' | 'y'>, floe: Floe): number {
  return dirTowards(floe.cx - duck.x, floe.cy - duck.y);
}

/** The direction (0–15) nearest the vector (dx, dy). */
export function dirTowards(dx: Fixed, dy: Fixed): number {
  return ((fixedAtan2(dy, dx) + (DIR_UNITS >> 1)) >> 8) & (DIRECTIONS - 1);
}

/** Index of seat `p`'s duck `k` in `ducks`. */
export function duckIndex(state: Pick<PondState, 'ducksPer'>, p: number, k: number): number {
  return p * state.ducksPer + k;
}

/** Ducks of seat `p` still on the ice. */
export function ducksLeft(state: Pick<PondState, 'ducks'>, p: number): number {
  let n = 0;
  for (const d of state.ducks) if (d.owner === p && d.alive) n++;
  return n;
}

/** Seats with at least one duck on the ice. */
export function seatsIn(state: Pick<PondState, 'ducks' | 'players'>): number[] {
  const out: number[] = [];
  for (let p = 0; p < state.players; p++) if (ducksLeft(state, p) > 0) out.push(p);
  return out;
}

/** Fresh drafts (every duck stays, arrows facing inwards), nobody locked but seats already out. */
function resetPlans(st: PondState): void {
  st.plans = [];
  st.locked = [];
  for (let p = 0; p < st.players; p++) {
    const plan: Move[] = [];
    for (let k = 0; k < st.ducksPer; k++) plan.push({ dir: inwardDir(st.ducks[duckIndex(st, p, k)]!, st.floe), power: 0 });
    st.plans.push(plan);
    st.locked.push(ducksLeft(st, p) === 0);
    releaseDrag(st, p);
    // Keep the cursor on a duck that is still on the ice.
    st.cursor[p] = firstAlive(st, p, st.cursor[p] ?? 0, 1);
  }
  st.revealed = [];
}

/** The first of seat `p`'s ducks on the ice from `from` in direction `delta` (wrapping), or `from`. */
function firstAlive(st: PondState, p: number, from: number, delta: 1 | -1): number {
  for (let i = 0; i < st.ducksPer; i++) {
    const k = (((from + delta * i) % st.ducksPer) + st.ducksPer) % st.ducksPer;
    if (st.ducks[duckIndex(st, p, k)]!.alive) return k;
  }
  return from;
}

/** `GameModule.step`. */
export function stepPond(state: PondState, inputs: readonly SeatInput<PondInput>[]): void {
  if (!state.musicOn) {
    state.musicOn = true;
    state.events.push({ type: 'music', track: 'bgm.party' });
  }
  if (state.setup !== null) {
    for (const si of inputs) applySetup(state, si.player, si.input);
    return;
  }
  for (const si of inputs) apply(state, si.player, si.input);
  if (state.paused) return;
  state.phaseFrames = Math.min(state.phaseFrames + 1, 0x7fff);
  switch (state.phase) {
    case 'plan':
      stepPlan(state);
      return;
    case 'reveal':
      if (state.phaseFrames >= REVEAL_FRAMES) launch(state);
      return;
    case 'slide':
      stepSlidePhase(state);
      return;
    case 'shrink':
      stepShrink(state);
      return;
    default:
      return;
  }
}

function stepPlan(st: PondState): void {
  const left = st.planLimit - st.phaseFrames;
  if (left > 0 && left <= 3 * SIM_HZ && left % SIM_HZ === 0 && !st.attract) st.events.push({ type: 'cue', cue: CUE.tick, volume: TICK_VOLUME });
  if (st.locked.every((l) => l) || st.phaseFrames >= st.planLimit) reveal(st);
}

/** Ends planning: the drafts become the revealed plans. */
function reveal(st: PondState): void {
  st.revealed = st.plans.map((plan, p) =>
    plan.map((m, k) => (st.ducks[duckIndex(st, p, k)]!.alive ? { dir: m.dir, power: m.power } : { dir: m.dir, power: 0 })),
  );
  for (let p = 0; p < st.players; p++) {
    st.locked[p] = true;
    releaseDrag(st, p);
  }
  st.phase = 'reveal';
  st.phaseFrames = 0;
  st.events.push({ type: 'cue', cue: CUE.reveal });
}

/** Every duck takes its revealed move at once. */
function launch(st: PondState): void {
  let moving = 0;
  for (let p = 0; p < st.players; p++) {
    for (let k = 0; k < st.ducksPer; k++) {
      const d = st.ducks[duckIndex(st, p, k)]!;
      d.lastHit = -1;
      if (!d.alive) continue;
      const m = st.revealed[p]![k]!;
      const v = launchVelocity(m.dir, m.power);
      d.vx = v.vx;
      d.vy = v.vy;
      if (m.power > 0) moving++;
    }
  }
  st.phase = 'slide';
  st.phaseFrames = 0;
  if (moving > 0) st.events.push({ type: 'cue', cue: CUE.launch, volume: launchVolume(moving) });
}

function stepSlidePhase(st: PondState): void {
  const report = stepSlide(st.ducks, st.floe);
  for (const b of report.bumps) {
    st.events.push({ type: 'cue', cue: CUE.bump, volume: bumpVolume(b.impulse), pan: cuePan(st.ducks[b.a]!.x, st.floe.r) });
  }
  for (const i of report.falls) fell(st, i);
  if (settled(st.ducks) || st.phaseFrames >= SLIDE_MAX) {
    for (const d of st.ducks) {
      d.vx = 0;
      d.vy = 0;
      if (!d.alive) d.fall = Math.max(d.fall, FALL_FRAMES);
    }
    beginShrink(st);
  }
}

/** A duck went in: splash, and knock-off credit to the last rival that touched it. */
function fell(st: PondState, i: number): void {
  const d = st.ducks[i]!;
  st.events.push({ type: 'cue', cue: CUE.splash, pan: cuePan(d.x, st.floe.r) });
  if (d.lastHit >= 0 && d.lastHit !== d.owner) {
    st.knockoffs[d.lastHit]!++;
    st.events.push({ type: 'stat', key: 'knockoffs', delta: 1 });
  }
}

/**
 * Picks this round's crack: the floe shrinks by FLOE_SHRINK (not below FLOE_MIN) and its centre
 * shifts by up to the shrink, in one of 16 directions from the state's RNG, so the new disc stays
 * inside the old one and the bite comes off one side.
 */
function beginShrink(st: PondState): void {
  const r = st.floe.r - FLOE_SHRINK < FLOE_MIN ? FLOE_MIN : st.floe.r - FLOE_SHRINK;
  const room = st.floe.r - r;
  const rng = createRng(st.rng);
  const dir = rng.int(DIRECTIONS);
  const amount = room === 0 ? 0 : fixedMul(room, (rng.int(3) + 2) * 16384); // 50%, 75% or 100% of the room
  const a = dir * DIR_UNITS;
  // Keep the floe's centre near the middle of the pond: shift back towards it if it wandered far.
  let cx = (st.floe.cx + fixedMul(fixedCos(a), amount)) | 0;
  let cy = (st.floe.cy + fixedMul(fixedSin(a), amount)) | 0;
  const far = fixedFromInt(4);
  if (fixedSqrt(fixedMul(cx, cx) + fixedMul(cy, cy)) > far) {
    cx = (st.floe.cx - fixedMul(fixedCos(a), amount)) | 0;
    cy = (st.floe.cy - fixedMul(fixedSin(a), amount)) | 0;
  }
  st.nextFloe = { cx, cy, r };
  st.oldFloe = { ...st.floe };
  st.phase = 'shrink';
  st.phaseFrames = 0;
}

function stepShrink(st: PondState): void {
  if (st.phaseFrames === CRACK_AT) {
    st.floe = { ...st.nextFloe };
    st.events.push({ type: 'cue', cue: CUE.crack });
    st.ducks.forEach((d, i) => {
      if (d.alive && offFloe(st.floe, d.x, d.y)) {
        d.alive = false;
        d.fall = 0;
        // The crack takes it: no rival gets the credit.
        d.lastHit = -1;
        fell(st, i);
      }
    });
  } else if (st.phaseFrames > CRACK_AT) {
    for (const d of st.ducks) if (!d.alive && d.fall >= 0 && d.fall < FALL_FRAMES) d.fall++;
  }
  if (st.phaseFrames < SHRINK_FRAMES) return;
  const standing = seatsIn(st);
  if (standing.length <= 1) {
    end(st, standing.length === 1 ? standing[0]! : -1);
    return;
  }
  if (st.round + 1 >= MAX_ROUNDS) {
    const counts = standing.map((p) => ducksLeft(st, p));
    const best = Math.max(...counts);
    const leaders = standing.filter((_, i) => counts[i] === best);
    end(st, leaders.length === 1 ? leaders[0]! : -1);
    return;
  }
  st.round++;
  st.phase = 'plan';
  st.phaseFrames = 0;
  resetPlans(st);
  st.events.push({ type: 'cue', cue: CUE.round });
}

function end(st: PondState, winner: number): void {
  st.phase = 'over';
  st.phaseFrames = 0;
  st.winner = winner;
  const stats = { rounds: st.round + 1, ducksLeft: winner >= 0 ? ducksLeft(st, winner) : 0 };
  if (winner >= 0) {
    st.wins[winner]!++;
    // Last Duck Floating: the person wins with a single duck left on the ice.
    if (winner === st.person && ducksLeft(st, winner) === 1) st.events.push({ type: 'achievement', id: ACHIEVEMENT.lastDuck });
    st.events.push(
      { type: 'cue', cue: CUE.win },
      { type: 'score', player: winner, score: st.wins[winner]! },
      { type: 'stat', key: 'matches', delta: 1 },
      { type: 'result', outcome: 'win', winner, scores: [...st.wins], stats },
    );
  } else {
    st.events.push({ type: 'cue', cue: CUE.splash }, { type: 'stat', key: 'matches', delta: 1 }, { type: 'result', outcome: 'draw', scores: [...st.wins], stats });
  }
}

/** Starts the next match on a fresh floe (the tally carries on). */
function nextMatch(st: PondState): void {
  if (st.phaseFrames < OVER_DELAY) return;
  st.match++;
  st.round = 0;
  st.phase = 'plan';
  st.phaseFrames = 0;
  st.floe = { cx: 0, cy: 0, r: FLOE_R0 };
  st.nextFloe = { ...st.floe };
  st.oldFloe = { ...st.floe };
  st.ducks = startingDucks(st.players, st.ducksPer);
  st.winner = -2;
  st.knockoffs = st.knockoffs.map(() => 0);
  st.cursor = st.cursor.map(() => 0);
  resetPlans(st);
  st.events.push({ type: 'cue', cue: CUE.round });
}

// ─── Inputs ──────────────────────────────────────────────────────────────────────────────────────

/** Whether `seat` may still change its draft. */
export function canPlan(st: PondState, seat: number): boolean {
  return st.phase === 'plan' && !st.paused && seat >= 0 && seat < st.players && st.locked[seat] === false;
}

function clampMove(dir: number, power: number): Move {
  const d = Number.isInteger(dir) ? dir & (DIRECTIONS - 1) : 0;
  const p = Number.isInteger(power) ? Math.max(0, Math.min(MAX_POWER, power)) : 0;
  return { dir: d, power: p };
}

function apply(st: PondState, seat: number, input: PondInput): void {
  if (!Number.isInteger(seat) || seat < 0 || seat >= st.players) return;
  if (input.kind === 'pause') {
    if (!st.attract && !st.lan && st.phase !== 'over') st.paused = !st.paused;
    return;
  }
  // On the result card, Enter (lock) and a click (a drag's start) mean "next match" too.
  if (input.kind === 'next' || (st.phase === 'over' && (input.kind === 'lock' || (input.kind === 'drag' && input.stage === 'start')))) {
    if (st.phase === 'over' && !st.paused) nextMatch(st);
    return;
  }
  if (st.paused && input.kind === 'drag' && input.stage === 'start' && input.resume === true) {
    st.paused = false;
    return;
  }
  if (!canPlan(st, seat)) return;
  const plan = st.plans[seat]!;
  const n = st.ducksPer;
  switch (input.kind) {
    case 'select':
      if (Number.isInteger(input.duck) && input.duck >= 0 && input.duck < n && st.ducks[duckIndex(st, seat, input.duck)]!.alive) st.cursor[seat] = input.duck;
      return;
    case 'cycle':
      st.cursor[seat] = firstAlive(st, seat, (st.cursor[seat]! + input.delta + n) % n, input.delta);
      return;
    case 'rotate': {
      const k = st.cursor[seat]!;
      const m = plan[k]!;
      plan[k] = { dir: (m.dir + input.delta + DIRECTIONS) % DIRECTIONS, power: m.power };
      return;
    }
    case 'power': {
      const k = st.cursor[seat]!;
      const m = plan[k]!;
      plan[k] = clampMove(m.dir, m.power + input.delta);
      return;
    }
    case 'aim':
      if (!Number.isInteger(input.duck) || input.duck < 0 || input.duck >= n) return;
      if (!st.ducks[duckIndex(st, seat, input.duck)]!.alive) return;
      plan[input.duck] = clampMove(input.dir, input.power);
      st.cursor[seat] = input.duck;
      return;
    case 'drag':
      if (input.stage === 'start' && input.number !== undefined) apply(st, seat, { kind: 'select', duck: input.number });
      else drag(st, seat, input.stage, input.x | 0, input.y | 0, input.duck);
      return;
    case 'plan':
      if (!Array.isArray(input.moves) || input.moves.length !== n) return;
      for (let k = 0; k < n; k++) {
        const m = input.moves[k];
        if (m === null || typeof m !== 'object') return;
      }
      for (let k = 0; k < n; k++) {
        const m = input.moves[k]!;
        plan[k] = st.ducks[duckIndex(st, seat, k)]!.alive ? clampMove(m.dir, m.power) : { dir: plan[k]!.dir, power: 0 };
      }
      if (input.lock) lock(st, seat);
      return;
    case 'lock':
      lock(st, seat);
      return;
    default:
      return;
  }
}

// ─── The setup card ──────────────────────────────────────────────────────────────────────────────

/** Inputs while the setup card is up: change a choice, or start. Duck controls double as the card's. */
function applySetup(st: PondState, seat: number, input: PondInput): void {
  const s = st.setup;
  if (s === null || !Number.isInteger(seat) || seat < 0 || seat >= st.players || st.house[seat]) return;
  let moved = false;
  switch (input.kind) {
    case 'power':
      // ↑ (more power) moves up a row, ↓ down.
      moved = setupKey(s, -input.delta, 0);
      break;
    case 'cycle':
      moved = setupKey(s, input.delta, 0);
      break;
    case 'rotate':
      moved = setupKey(s, 0, input.delta);
      break;
    case 'lock':
      // LOCK IN is not on the screen yet: a click where it will be is a click on the water.
      if (input.by !== 'click') startFromSetup(st);
      return;
    case 'next':
      startFromSetup(st);
      return;
    case 'drag': {
      if (input.stage !== 'start' || input.pick === undefined) return;
      const chip = fromPick(input.pick);
      if (chip === undefined) return;
      if (chip.item === SETUP_START) {
        startFromSetup(st);
        return;
      }
      moved = setupClick(s, chip.item, chip.value);
      break;
    }
    default:
      return;
  }
  if (moved) {
    st.events.push({ type: 'cue', cue: CUE.aim });
    rebuild(st);
  }
}

/**
 * Lays the match the card describes on the floe behind it: exactly the match `initPond` makes for
 * `setupOptions` (house players, planning time), every bot at the chosen level. The card stays up.
 */
function rebuild(st: PondState): void {
  const s = st.setup!;
  const seats = Array.from({ length: s.seated }, () => ({ kind: 'bot' as const, name: '', level: s.level }));
  const fresh = initPond(st.seed, { mode: 'vs-ai', seats, options: setupOptions(s) });
  Object.assign(st, fresh, { events: st.events, musicOn: st.musicOn, setup: s, botLevel: s.level, person: st.person });
}

/** Starts planning the match the card describes. */
function startFromSetup(st: PondState): void {
  rebuild(st);
  st.setup = null;
  st.events.push({ type: 'cue', cue: CUE.round });
}

function lock(st: PondState, seat: number): void {
  st.locked[seat] = true;
  releaseDrag(st, seat);
  st.events.push({ type: 'cue', cue: CUE.lock, pitch: seat * 2 });
}

/** Lets go of seat `p`'s mouse drag. */
function releaseDrag(st: PondState, p: number): void {
  st.drag[p] = -1;
  st.aimed[p] = false;
  st.press[2 * p] = 0;
  st.press[2 * p + 1] = 0;
}

/** How far (each axis, world units) the pointer must move from the press before a drag aims. */
export const CLICK_SLOP: Fixed = FIXED_ONE >> 2;

/**
 * The ducks (indices) in the order they are drawn: nearer ones stand in front, and the one being
 * aimed (`chosen`, or -1) in front of them all.
 */
export function drawnOrder(st: Pick<PondState, 'ducks'>, chosen: number): number[] {
  return st.ducks.map((_, i) => i).sort((a, b) => (a === chosen ? 1 : 0) - (b === chosen ? 1 : 0) || st.ducks[a]!.y - st.ducks[b]!.y || a - b);
}

/**
 * Which of `seat`'s ducks a press at (x, y) takes: the one drawn there, front to back (a rival drawn
 * there cannot be taken), else the nearest whose body is within reach (its number stands there), else
 * -1. Without a `box` a duck is only its place on the ice.
 */
function duckUnder(st: PondState, seat: number, x: Fixed, y: Fixed, box: DuckBox | undefined): number {
  if (box !== undefined) {
    const front = drawnOrder(st, duckIndex(st, seat, st.cursor[seat]!)).reverse();
    // A cell is two pixels high: one that a duck fills by half only goes to a duck that fills it.
    for (const inset of [box.pixel, 0]) {
      for (const i of front) {
        const d = st.ducks[i]!;
        const dy = y - d.y;
        if (!d.alive || dy < box.top[d.owner]! + inset || dy > box.foot - inset || Math.abs(x - d.x) > (dy < box.neck ? box.head : box.body)) continue;
        return d.owner === seat ? i - seat * st.ducksPer : -1;
      }
    }
  }
  const rise = box === undefined ? 0 : (box.neck + box.foot) >> 1;
  const wide = box === undefined ? 0 : box.body;
  let best = -1;
  let bestD = 0;
  for (let k = 0; k < st.ducksPer; k++) {
    const d = st.ducks[duckIndex(st, seat, k)]!;
    if (!d.alive) continue;
    const dx = Math.max(0, Math.abs(x - d.x) - wide);
    const dy = y - d.y - rise;
    if (dx > GRAB_R || Math.abs(dy) > GRAB_R) continue;
    const dist = fixedMul(dx, dx) + fixedMul(dy, dy);
    if (dist <= fixedMul(GRAB_R, GRAB_R) && (best < 0 || dist < bestD)) {
      best = k;
      bestD = dist;
    }
  }
  return best;
}

/**
 * The mouse: grab your duck under the pointer, then aim it the way the pointer goes (how far sets the
 * power). A press and release without moving is a click: it selects the duck and keeps its move. Once
 * the pointer has moved off the press point the arrow goes with it, and pulling back means "stay".
 * The way is measured from the press, not from the duck's foot: a duck is taken by its head as well.
 */
function drag(st: PondState, seat: number, stage: 'start' | 'move' | 'end', x: Fixed, y: Fixed, box?: DuckBox): void {
  if (stage === 'start') {
    const best = duckUnder(st, seat, x, y, box);
    releaseDrag(st, seat);
    st.drag[seat] = best;
    if (best >= 0) {
      st.cursor[seat] = best;
      st.press[2 * seat] = x;
      st.press[2 * seat + 1] = y;
    }
    return;
  }
  const k = st.drag[seat]!;
  if (k < 0) return;
  if (!st.aimed[seat] && (Math.abs(x - st.press[2 * seat]!) > CLICK_SLOP || Math.abs(y - st.press[2 * seat + 1]!) > CLICK_SLOP)) st.aimed[seat] = true;
  if (st.aimed[seat]) {
    const move = moveFromDrag(x - st.press[2 * seat]!, y - st.press[2 * seat + 1]!);
    const before = st.plans[seat]![k]!;
    st.plans[seat]![k] = move === undefined ? { dir: before.dir, power: 0 } : move;
  }
  if (stage === 'end') releaseDrag(st, seat);
}

/** The move a drag of (dx, dy) from a duck stands for, or undefined for "stay" (a short drag). */
export function moveFromDrag(dx: Fixed, dy: Fixed): Move | undefined {
  // Coarse first so the square cannot overflow on a wild pointer far off the floe.
  const cx = Math.max(-fixedFromInt(60), Math.min(fixedFromInt(60), dx));
  const cy = Math.max(-fixedFromInt(60), Math.min(fixedFromInt(60), dy));
  const len = fixedSqrt(fixedMul(cx, cx) + fixedMul(cy, cy));
  if (len < (FIXED_ONE * 3) >> 2) return undefined;
  const power = Math.max(1, Math.min(MAX_POWER, Math.floor((len + (DRAG_PER_POWER >> 1)) / DRAG_PER_POWER)));
  return { dir: dirTowards(cx, cy), power };
}

// ─── Events, idling, XP ──────────────────────────────────────────────────────────────────────────

/** `GameEvents.drain`. */
export function drainPond(state: PondState): readonly GameEvent[] {
  if (state.events.length === 0) return NO_EVENTS;
  const out = state.events;
  state.events = [];
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/**
 * `GameModule.idle`: nothing changes without input once a match has ended and its card settled, or
 * while paused. Planning runs a timer, and slides animate, so neither idles. Previews never idle.
 */
export function pondIdle(state: PondState): boolean {
  if (state.attract) return false;
  if (state.setup !== null) return true;
  if (state.paused) return true;
  return state.phase === 'over' && state.phaseFrames > OVER_DELAY + 30;
}

/** Base XP of a finished match for the local seat. */
export const POND_XP = Object.freeze({ win: 18, draw: 8, loss: 4 });

/** `GameEvents.xpFor`: a match won, drawn or lost by `player` (results are neutral, naming the winner). */
export function pondXp(result: GameResultEvent, player = 0): number {
  if (result.outcome === 'abandoned' || result.outcome === 'complete') return 0;
  if (result.outcome === 'draw') return POND_XP.draw;
  if (result.outcome === 'loss') return POND_XP.loss;
  return result.winner === undefined || result.winner === player ? POND_XP.win : POND_XP.loss;
}
