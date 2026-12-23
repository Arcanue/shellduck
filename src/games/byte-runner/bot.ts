/**
 * Byte Runner's autopilot (`GameModule.bot`): drives the attract preview and the golden replays.
 *
 * A short look-ahead over the real physics: each step it tries a handful of first moves (run right,
 * left or stand, each with no jump, a jump now, a jump and a double jump later, or a double jump a
 * little later), each followed by a handful of second moves (run on, jump, stop), plays them forward
 * on a throwaway copy of the level with logic.ts, and makes the first move of the pair that gets
 * furthest towards the portal and ends standing (or over something to land on). Bugs move, lifts swing and
 * firewalls cycle in the copy exactly as they will in the game, so it waits for a beam to drop,
 * stomps bugs when that is safe, rides lifts and chains jumps over spikes and pits. It plays well,
 * not perfectly: a long detour backwards is beyond its look-ahead.
 *
 * Pure: it never changes the state it looks at (the copy shares only the read-only tiles), and its
 * only randomness is the host's `rng`, used to break near-ties (and, at 'easy', to play loosely).
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { HERO_H, HERO_W, PLATFORM_W, isOneWay, isSolid, pressDir, pressJump, step as rulesStep, tileAt, type Game } from './logic.js';
import { Btn, type RunnerInput } from './module-keymap.js';
import { CLEAR_SKIP, DT, INTRO_SKIP, OVER_SKIP, type RunnerGame } from './module-state.js';

/** One move: a held direction, a jump at its start, and a jump `dj` steps in (or none). */
export interface Plan {
  readonly dir: -1 | 0 | 1;
  readonly jump: boolean;
  readonly dj: number | null;
}

/** Steps the first move is played before the follow-up moves take over. */
export const SPLIT_STEPS = 8;
/** Steps looked ahead in all, by level (normal: about a second). */
export const HORIZON: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 20, normal: 28, hard: 36 });
/** Extra steps a branch may take to come down after its horizon. */
export const LANDING_STEPS = 45;

/** The first move (the one actually played). */
export const PLANS: readonly Plan[] = Object.freeze([
  { dir: 1, jump: false, dj: null },
  { dir: 1, jump: true, dj: null },
  { dir: 1, jump: true, dj: 9 },
  { dir: 1, jump: true, dj: 14 },
  // In the air: wait, then the double jump. (A jump pressed every step would never count as a fresh
  // press, see logic.pressJump, so the planner must be able to choose "not yet".)
  { dir: 1, jump: false, dj: 3 },
  { dir: 1, jump: false, dj: 8 },
  { dir: 0, jump: false, dj: null },
  { dir: 0, jump: true, dj: null },
  { dir: -1, jump: false, dj: null },
  { dir: -1, jump: true, dj: null },
] as const);

/** What may follow the first move: run on, jump (with or without a double jump), jump a little later, or stop. */
export const FOLLOW_UPS: readonly Plan[] = Object.freeze([
  { dir: 1, jump: false, dj: null },
  { dir: 1, jump: true, dj: null },
  { dir: 1, jump: true, dj: 10 },
  { dir: 1, jump: false, dj: 6 },
  { dir: 0, jump: false, dj: null },
] as const);

/** A copy of `g` that a rollout may change freely (pickups and checkpoints left out: they only score). */
export function rolloutCopy(g: Game): Game {
  const w = g.world;
  return {
    ...g,
    world: {
      ...w,
      platforms: w.platforms.map((p) => ({ ...p })),
      enemies: w.enemies.map((e) => ({ ...e })),
      pickups: [],
      checkpoints: [],
      springs: new Map(),
    },
    player: { ...g.player },
    respawn: { ...g.respawn },
    events: [],
  };
}

/** True when something to stand on lies anywhere below the robot's feet (a tile or a lift). */
function floorBelow(g: Game): boolean {
  const p = g.player;
  const c0 = Math.floor(p.x + 0.1);
  const c1 = Math.floor(p.x + HERO_W - 0.1);
  for (let r = Math.floor(p.y + HERO_H); r < g.world.h; r++) {
    for (let c = c0; c <= c1; c++) {
      const t = tileAt(g.world, c, r);
      if (isSolid(t) || isOneWay(t)) return t !== '^';
    }
  }
  for (const pl of g.world.platforms) {
    if (pl.y >= p.y + HERO_H - 0.5 && p.x + HERO_W > pl.x && p.x < pl.x + PLATFORM_W) return true;
  }
  return false;
}

/** Search context: where the decision started and how a stop behaves. */
interface Search {
  readonly x0: number;
  readonly s0: number;
  readonly exactStop: boolean;
}

/**
 * Plays `move` on `sim` (in place) for `steps` steps from look-ahead step `at`, then, when `land`,
 * on until it comes down (at most LANDING_STEPS more). While coming down it steers like a player:
 * it holds the direction only until there is something to land on below, so a jump onto a narrow
 * ledge is not judged by an overshoot. Returns a final value on a death or the portal, else undefined.
 */
function play(sim: Game, move: Plan, at: number, steps: number, land: boolean, ctx: Search): number | undefined {
  if (move.dir === 0 && ctx.exactStop) sim.player.runTimer = 0;
  let steering = false;
  for (let i = 0; i < steps + (land ? LANDING_STEPS : 0) && (i < steps || !sim.player.onGround); i++) {
    if (i >= steps && move.dir !== 0) {
      const over = floorBelow(sim);
      if (over && !steering && ctx.exactStop) sim.player.runTimer = 0;
      steering = over;
      if (!over) pressDir(sim, move.dir);
    } else if (move.dir !== 0) pressDir(sim, move.dir);
    if (i === 0 && move.jump) pressJump(sim);
    if (move.dj !== null && i === move.dj) pressJump(sim);
    rulesStep(sim, DT);
    sim.events.length = 0;
    if (sim.status === 'dead') return -10_000 + (at + i) * 20 + (sim.player.x - ctx.x0);
    if (sim.status === 'portal') return 100_000 - (at + i);
  }
  return undefined;
}

/** The value of where a branch ended (higher is better). */
function settle(sim: Game, ctx: Search): number {
  const p = sim.player;
  let v = (p.x - ctx.x0) * 10 + (sim.score - ctx.s0) * 0.05;
  if (!p.onGround && !floorBelow(sim)) v -= 5_000;
  return v;
}

/** Jumping for nothing costs a little, so it runs on flat ground instead of hopping. */
const cost = (m: Plan): number => (m.jump ? 2 : 0) + (m.dj !== null ? 2 : 0);

/**
 * The value of making `plan` the next move from `g` (higher is better): the better of holding it
 * for the whole horizon, and holding it for SPLIT_STEPS then making the best follow-up move. The
 * follow-ups let a move be judged by what a player could do next (run on to a firewall and wait
 * there, jump the spikes after the beam), so the planner does not freeze in front of a hazard it
 * cannot clear with one move. `exactStop`: letting go stops the robot at once (the bot's Btn.stop,
 * or a key release on Tier A); false models a terminal without key releases, where the robot runs
 * out its hold window.
 */
export function evaluate(g: Game, plan: Plan, horizon: number, exactStop = true): number {
  const ctx: Search = { x0: g.player.x, s0: g.score, exactStop };
  const whole = rolloutCopy(g);
  let best = play(whole, plan, 0, horizon, true, ctx) ?? settle(whole, ctx);
  const head = rolloutCopy(g);
  const end = play(head, plan.dj !== null && plan.dj >= SPLIT_STEPS ? { ...plan, dj: null } : plan, 0, SPLIT_STEPS, false, ctx);
  if (end !== undefined) return Math.max(best, end) - cost(plan);
  for (const next of FOLLOW_UPS) {
    const tail = rolloutCopy(head);
    const v = (play(tail, next, SPLIT_STEPS, horizon - SPLIT_STEPS, true, ctx) ?? settle(tail, ctx)) - cost(next) * 0.5;
    if (v > best) best = v;
  }
  return best - cost(plan);
}

/** Chance per decision that a robot standing still creeps forward to look again (see `choosePlan`). */
export const CREEP_CHANCE = 0.1;

/**
 * The best next move from the current position (`exactStop`: see `evaluate`).
 *
 * A look-ahead this short can freeze: standing still a moment and then running ends the horizon
 * safely at a ledge, while running now ends it in the air over the gap that a later jump would clear.
 * So a robot that has come to a stop on the ground sometimes takes the best forward move instead,
 * as long as that move does not die inside its first segment; a few steps on, the jump that clears
 * the gap is inside the look-ahead. (The rng keeps this a pure function of the seed.)
 */
export function choosePlan(g: Game, level: BotLevel, rng: Rng, exactStop = true): Plan {
  const horizon = HORIZON[level];
  let best = PLANS[0]!;
  let bestV = Number.NEGATIVE_INFINITY;
  let forward: Plan | undefined;
  let forwardV = Number.NEGATIVE_INFINITY;
  const p = g.player;
  for (const plan of PLANS) {
    const noise = level === 'easy' ? rng.next() * 30 : rng.next() * 0.5;
    // "Jump in a few steps" only in the air (to time the double jump): on the ground the next
    // decision would just put the jump off again, so a run-up is planned as run now, jump later.
    if (p.onGround && !plan.jump && plan.dj !== null) continue;
    const v = evaluate(g, plan, horizon, exactStop) + noise;
    if (v > bestV) {
      best = plan;
      bestV = v;
    }
    if (plan.dir === 1 && v > forwardV) {
      forward = plan;
      forwardV = v;
    }
  }
  const stopped = best.dir === 0 && !best.jump && p.onGround && Math.abs(p.vx) < 0.5;
  if (stopped && forward !== undefined && forwardV > -10_000 + (SPLIT_STEPS + 4) * 20 + 50 && rng.next() < CREEP_CHANCE) return forward;
  return best;
}

/** The input for a move's first step (a jump `dj` steps in is pressed by a later decision). */
export function planInput(plan: Plan): RunnerInput {
  let b = 0;
  if (plan.dir < 0) b |= Btn.left;
  if (plan.dir > 0) b |= Btn.right;
  if (plan.jump) b |= Btn.jump;
  if (b === 0) b = Btn.stop;
  return { b };
}

/**
 * `GameModule.bot`: boots the run, lets the level card play, plans every step of play, moves on from
 * the results card after a moment, and plays again two seconds after a game over.
 */
export function runnerBot(state: RunnerGame, _player: number, level: BotLevel, rng: Rng): RunnerInput | null {
  if (state.paused) return null;
  switch (state.phase) {
    case 'ready':
      return { b: Btn.go };
    case 'intro':
      return state.phaseFrames >= INTRO_SKIP + 30 ? { b: Btn.go } : null;
    case 'clear':
      return state.phaseFrames >= CLEAR_SKIP + 30 ? { b: Btn.go } : null;
    case 'over':
      return state.phaseFrames >= OVER_SKIP + 45 ? { b: Btn.go } : null;
    case 'play':
      return planInput(choosePlan(state.g, level, rng));
    default:
      return null;
  }
}
