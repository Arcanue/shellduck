/**
 * Byte Runner on the engine: the match state and the pure `step` around the legacy rules in logic.ts.
 *
 * logic.ts is reused as it is (the physics, the four hand-made levels, bugs, firewalls, springs,
 * checkpoints, the deploy portal); its sine and cosine come from trig.ts so a run replays bit for bit
 * on every engine. What this wrapper adds, ported from the legacy scene.ts:
 * - **The flow**: ready, the level intro, play, the death and respawn, the portal, the results card,
 *   the next level, game over and the final deploy. Every timer counts 30 Hz steps.
 * - **No I/O and no Math.random.** The record comes in as `GameOpts.best` and goes out as the
 *   result's score (the host owns persistence); the juice draws from a seeded cosmetic stream.
 * - **A view-independent camera** (`look`, `focusY`): smoothed in the step, applied to any view size
 *   by surface-layout.ts, so a click carried by an input maps to the same world point on replay.
 * - **Pause, restart, game events** (cues, music, score, best, stats, achievements, results).
 *
 * The levels never use the RNG: the seed only varies the juice. A run is fully described by its
 * seed and its inputs, which is what a later best-run ghost needs.
 */

import type { GameEvent, GameOpts, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { hash32, seedRng } from '../../engine/contracts/index.js';
import { LEVELS } from './levels.js';
import { HERO_H, createGame, levelBonus, pressDir, pressDown, pressJump, respawn, step as rulesStep, type Game, type GameEvent as RulesEvent } from './logic.js';
import { BYTE_RUNNER_ID } from './meta.js';
import { Tone, burst, clearJuice, flash, fxRand, popup, spark, tickJuice, type JuiceState } from './module-fx.js';
import { Btn, type RunnerInput } from './module-keymap.js';
import { cameraFor, runnerLayout, worldPointAt } from './surface-layout.js';

/** Steps per second (meta.simHz), and the step length logic.ts integrates with. */
export const SIM_HZ = 30;
export const DT = 1 / SIM_HZ;

/** The level card: shown this long, skippable after INTRO_SKIP steps. */
export const INTRO_STEPS = 78;
export const INTRO_SKIP = 15;
/** The robot breaks apart for this long before it reboots (or the run ends). */
export const DYING_STEPS = 42;
/** The robot is drawn into the portal for this long before the results card. */
export const PORTAL_STEPS = 48;
/** The results card goes on by itself after CLEAR_STEPS, or on a key after CLEAR_SKIP. */
export const CLEAR_STEPS = 240;
export const CLEAR_SKIP = 36;
/** The game-over card ignores "play again" for this long, so a panicked key does not skip it. */
export const OVER_SKIP = 15;
/** A stomp chain this long earns the chain achievement. */
export const CHAIN_GOAL = 4;

/** Cues this game emits (namespaced `byte-runner/<name>`), plus the hub's pause and resume cues. */
export const CUE = Object.freeze({
  start: `${BYTE_RUNNER_ID}/start`,
  jump: `${BYTE_RUNNER_ID}/jump`,
  double: `${BYTE_RUNNER_ID}/double`,
  land: `${BYTE_RUNNER_ID}/land`,
  spring: `${BYTE_RUNNER_ID}/spring`,
  stomp: `${BYTE_RUNNER_ID}/stomp`,
  bit: `${BYTE_RUNNER_ID}/bit`,
  chip: `${BYTE_RUNNER_ID}/chip`,
  checkpoint: `${BYTE_RUNNER_ID}/checkpoint`,
  die: `${BYTE_RUNNER_ID}/die`,
  portal: `${BYTE_RUNNER_ID}/portal`,
  clear: `${BYTE_RUNNER_ID}/clear`,
  best: `${BYTE_RUNNER_ID}/best`,
  over: `${BYTE_RUNNER_ID}/over`,
  win: `${BYTE_RUNNER_ID}/win`,
} as const);

/** Every cue the game may emit (`GameEvents.cues`). */
export const CUES = Object.freeze([...Object.values(CUE), 'game.pause', 'game.resume'] as const);

/** The kit sound each game cue stands in for until Byte Runner has its own patches. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.start]: 'sfx.countdown',
  [CUE.jump]: 'sfx.jump',
  [CUE.double]: 'sfx.jump',
  [CUE.land]: 'sfx.land',
  [CUE.spring]: 'sfx.jump',
  [CUE.stomp]: 'sfx.hit',
  [CUE.bit]: 'sfx.coin',
  [CUE.chip]: 'sfx.powerup',
  [CUE.checkpoint]: 'sfx.powerup',
  [CUE.die]: 'sfx.hurt',
  [CUE.portal]: 'sfx.laser',
  [CUE.clear]: 'sfx.win',
  [CUE.best]: 'sfx.highscore',
  [CUE.over]: 'sfx.lose',
  [CUE.win]: 'sfx.win',
} as const);

/** Achievement ids (stored as `byte-runner/<id>`). */
export const ACHIEVEMENT = Object.freeze({
  allBits: 'all-bits',
  chain: 'stomp-chain',
  flawless: 'flawless',
  shipped: 'shipped',
} as const);

/** Semitone offsets of the bit chime: a quick streak climbs a pentatonic scale. */
export const BIT_SCALE: readonly number[] = Object.freeze([0, 2, 4, 7, 9, 12, 14, 16]);

export type Phase = 'ready' | 'intro' | 'play' | 'dying' | 'portal' | 'clear' | 'over';
export type DeathCause = 'spike' | 'firewall' | 'bug' | 'pit';

export type { Particle, Popup } from './module-fx.js';

/** The results card's numbers. */
export interface LevelBonus {
  readonly clear: number;
  readonly time: number;
  readonly secs: number;
}

/** The whole match. Plain data: the host hashes and saves it. */
export interface RunnerGame extends JuiceState {
  /** Match seed (uint32). */
  readonly seed: number;
  /** Runs started before this one. */
  run: number;
  /** The rules state (logic.ts) of the current level. */
  g: Game;
  phase: Phase;
  /** Steps in the current phase. */
  phaseFrames: number;
  /** In-game pause ('p'). Nothing advances while it is set. */
  paused: boolean;
  /** Steps since the run began. */
  frames: number;
  /** Steps of play this run (intro and cards excluded), for the seconds stat. */
  playFrames: number;
  /** The run ended by deploying the last level. */
  victory: boolean;
  /** How the robot last broke, while dying (the card names it). */
  cause: DeathCause | null;
  // ── camera (view-independent; surface-layout.ts applies it) ──
  look: number;
  focusY: number;
  /** Tiles run on the ground (drives the leg animation). */
  runDist: number;
  // ── score keeping ──
  /** Best score before this run (the record at match start, raised by earlier runs). */
  best: number;
  newBest: boolean;
  bestCalled: boolean;
  /** Bits held when the level started (the HUD counts this level's). */
  levelBits0: number;
  /** Deaths in this level (for the flawless achievement). */
  levelDeaths: number;
  bonus: LevelBonus | null;
  portalFrom: { x: number; y: number };
  /** Steps since the last bit, and the current streak of quick pickups. */
  bitAge: number;
  bitStreak: number;
  stomps: number;
  deaths: number;
  chips: number;
  levelsCleared: number;
  maxChain: number;
  awarded: string[];
  resultSent: boolean;
  musicOn: boolean;
  /** An attract-mode match (picker preview): no prompts, no records. */
  readonly attract: boolean;
  /** Events produced since the last drain. */
  events: GameEvent[];
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function bestOf(opts: Partial<Pick<GameOpts, 'best'>>): number {
  const b = opts.best;
  return b !== undefined && Number.isFinite(b) && b > 0 ? Math.floor(b) : 0;
}

/** Seed of the cosmetic stream. Frozen: changing it changes every replay's juice (bump simAbi). */
export function fxSeed(seed: number): number {
  return hash32(`${BYTE_RUNNER_ID}/fx/${seed >>> 0}`);
}

/** A fresh match on the ready screen. Deterministic in `seed`, `opts.best` and `opts.mode`. */
export function initRunner(seed: number, opts: Partial<Pick<GameOpts, 'best' | 'mode'>>): RunnerGame {
  const s = seed >>> 0;
  const g = createGame(0);
  return {
    seed: s,
    run: 0,
    g,
    phase: 'ready',
    phaseFrames: 0,
    paused: false,
    frames: 0,
    playFrames: 0,
    victory: false,
    cause: null,
    look: 0,
    focusY: g.player.y,
    runDist: 0,
    best: bestOf(opts),
    newBest: false,
    bestCalled: false,
    levelBits0: 0,
    levelDeaths: 0,
    bonus: null,
    portalFrom: { x: 0, y: 0 },
    bitAge: 99,
    bitStreak: 0,
    stomps: 0,
    deaths: 0,
    chips: 0,
    levelsCleared: 0,
    maxChain: 0,
    awarded: [],
    resultSent: false,
    musicOn: false,
    attract: opts.mode === 'attract',
    fx: seedRng(fxSeed(s)),
    particles: [],
    popups: [],
    flash: 0,
    flashMax: 1,
    flashTone: 'stomp',
    shake: 0,
    events: [],
  };
}

// ─── Step ────────────────────────────────────────────────────────────────────────────────────────

/** `GameModule.step`: applies the step's inputs in order, then advances one 30 Hz tick unless paused. */
export function stepRunner(state: RunnerGame, inputs: readonly SeatInput<RunnerInput>[]): void {
  if (!state.musicOn) {
    state.musicOn = true;
    state.events.push({ type: 'music', track: 'bgm.arcade' });
  }
  for (const si of inputs) applyInput(state, si.input);
  if (state.paused) return;
  tick(state);
}

/** `GameEvents.drain`: the events since the last call, cleared from the state. */
export function drainRunner(state: RunnerGame): readonly GameEvent[] {
  if (state.events.length === 0) return NO_EVENTS;
  const out = state.events;
  state.events = [];
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/**
 * `GameModule.idle`: nothing changes without input while paused, or on the ready and game-over
 * screens once the juice has settled. Attract matches never idle (the autopilot drives them).
 */
export function runnerIdle(state: RunnerGame): boolean {
  if (state.paused) return true;
  if (state.attract) return false;
  const settled = state.particles.length === 0 && state.popups.length === 0 && state.flash === 0 && state.shake === 0;
  if (state.phase === 'ready') return settled;
  // The game-over card keeps raining confetti for six seconds after a record or the final deploy.
  return state.phase === 'over' && state.phaseFrames > Math.max(OVER_SKIP, 180) && settled;
}

/**
 * Base XP for a result (before the hub's curve and caps): nothing for an abandoned run or a run that
 * scored nothing, else a point per 100 score, five per level deployed, a bonus for a new best and
 * a big one for shipping all four levels.
 */
export function runnerXp(result: GameResultEvent): number {
  if (result.outcome === 'abandoned') return 0;
  const score = result.scores?.[0] ?? 0;
  if (!(Number.isFinite(score) && score > 0)) return 0;
  const stats = result.stats ?? {};
  const levels = Math.max(0, stats['levels'] ?? 0);
  return Math.floor(score / 100 + levels * 5 + (stats['newBest'] === 1 ? 10 : 0) + (result.outcome === 'win' ? 40 : 0));
}

// ─── Inputs ──────────────────────────────────────────────────────────────────────────────────────

function applyInput(state: RunnerGame, input: RunnerInput): void {
  const b = input.b;
  if ((b & Btn.pause) !== 0) {
    togglePause(state);
    return;
  }
  if ((b & Btn.restart) !== 0) {
    if (state.phase === 'ready' || (state.phase === 'over' && state.phaseFrames < OVER_SKIP)) return;
    restart(state);
    start(state);
    return;
  }
  if (state.paused) {
    // A click anywhere but the pause chip (or Enter) resumes; nothing else reaches a paused run.
    if ((b & (Btn.press | Btn.go)) !== 0) togglePause(state);
    return;
  }
  const confirm = (b & (Btn.go | Btn.jump | Btn.press)) !== 0;
  switch (state.phase) {
    case 'ready':
      if (confirm) start(state);
      return;
    case 'over':
      if ((b & (Btn.go | Btn.press)) !== 0 && state.phaseFrames >= OVER_SKIP) {
        restart(state);
        start(state);
      }
      return;
    case 'clear':
      if (confirm && state.phaseFrames >= CLEAR_SKIP) advance(state);
      return;
    case 'intro':
      if (state.phaseFrames < INTRO_SKIP) return;
      if (!confirm && (b & (Btn.left | Btn.right | Btn.down)) === 0) return;
      setPhase(state, 'play');
      control(state, input);
      return;
    case 'play':
      control(state, input);
      return;
    default:
      return;
  }
}

function togglePause(state: RunnerGame): void {
  if (state.phase === 'ready' || state.phase === 'over') return;
  state.paused = !state.paused;
  state.events.push({ type: 'cue', cue: state.paused ? 'game.pause' : 'game.resume' });
}

/** Run, jump and drop, from keys or the mouse. */
function control(state: RunnerGame, input: RunnerInput): void {
  const g = state.g;
  const p = g.player;
  const b = input.b;
  let dir: -1 | 0 | 1 = 0;
  if ((b & Btn.left) !== 0 && (b & Btn.right) === 0) dir = -1;
  else if ((b & Btn.right) !== 0 && (b & Btn.left) === 0) dir = 1;
  let jump = (b & Btn.jump) !== 0;
  let down = (b & Btn.down) !== 0;
  const pt = input.pt;
  if (pt !== undefined) {
    const lay = runnerLayout(pt.w, pt.h);
    const at = worldPointAt(lay, cameraFor(state, lay), pt.x, pt.y);
    if (at !== undefined) {
      const dx = at.x - (p.x + 1);
      if (dir === 0 && Math.abs(dx) > 0.75) dir = dx < 0 ? -1 : 1;
      if ((b & Btn.press) !== 0) {
        if (at.y < p.y + 0.25) jump = true;
        else if (at.y > p.y + HERO_H + 0.5) down = true;
      }
    }
  }
  if (dir !== 0) pressDir(g, dir);
  else if ((b & Btn.stop) !== 0) {
    // A real release: stop running now instead of gliding out the hold window.
    p.runTimer = 0;
  }
  if (down) pressDown(g);
  if (jump) pressJump(g);
}

// ─── Flow ────────────────────────────────────────────────────────────────────────────────────────

function setPhase(state: RunnerGame, phase: Phase): void {
  state.phase = phase;
  state.phaseFrames = 0;
}

/** Leaves the ready screen: level 1's intro card. */
function start(state: RunnerGame): void {
  if (state.phase !== 'ready') return;
  state.events.push({ type: 'cue', cue: CUE.start }, { type: 'stat', key: 'runs', delta: 1 });
  startLevel(state, 0);
}

function startLevel(state: RunnerGame, index: number, carry?: { score: number; lives: number; bits: number }): void {
  state.g = createGame(index, carry);
  state.levelBits0 = state.g.bits;
  state.levelDeaths = 0;
  state.bonus = null;
  state.portalFrom = { x: 0, y: 0 };
  state.cause = null;
  state.look = 0;
  state.focusY = state.g.player.y;
  clearJuice(state);
  setPhase(state, 'intro');
}

/** From the results card: the next level, or the final deploy after the last one. */
function advance(state: RunnerGame): void {
  const g = state.g;
  if (g.levelIndex + 1 >= LEVELS.length) {
    finish(state, true);
    return;
  }
  startLevel(state, g.levelIndex + 1, { score: g.score, lives: g.lives, bits: g.bits });
}

/** Ends the current run (reporting it if nobody heard its result yet) and returns to ready. */
function restart(state: RunnerGame): void {
  const live = state.phase !== 'ready' && state.phase !== 'over';
  if (!state.resultSent && live && state.frames > 0) endRun(state, 'abandoned');
  state.best = Math.max(state.best, state.g.score);
  state.run++;
  state.g = createGame(0);
  state.phase = 'ready';
  state.phaseFrames = 0;
  state.paused = false;
  state.frames = 0;
  state.playFrames = 0;
  state.victory = false;
  state.cause = null;
  state.look = 0;
  state.focusY = state.g.player.y;
  state.runDist = 0;
  state.newBest = false;
  state.bestCalled = false;
  state.levelBits0 = 0;
  state.levelDeaths = 0;
  state.bonus = null;
  state.bitAge = 99;
  state.bitStreak = 0;
  state.stomps = 0;
  state.deaths = 0;
  state.chips = 0;
  state.levelsCleared = 0;
  state.maxChain = 0;
  state.awarded = [];
  state.resultSent = false;
  clearJuice(state);
}

function finish(state: RunnerGame, victory: boolean): void {
  state.victory = victory;
  setPhase(state, 'over');
  if (victory) award(state, ACHIEVEMENT.shipped);
  state.events.push({ type: 'cue', cue: victory ? CUE.win : CUE.over });
  endRun(state, victory ? 'win' : 'loss');
}

/** One 30 Hz tick of the current phase. */
function tick(state: RunnerGame): void {
  state.frames++;
  state.phaseFrames++;
  if (state.bitAge < 9999) state.bitAge++;
  const g = state.g;
  switch (state.phase) {
    case 'ready':
      break;
    case 'intro':
      followCamera(state);
      if (state.phaseFrames >= INTRO_STEPS) setPhase(state, 'play');
      break;
    case 'play': {
      state.playFrames++;
      rulesStep(g, DT);
      handleRules(state);
      const p = g.player;
      if (p.onGround) state.runDist += Math.abs(p.vx) * DT;
      if (g.status === 'dead') setPhase(state, 'dying');
      else if (g.status === 'portal') {
        setPhase(state, 'portal');
        state.portalFrom = { x: p.x, y: p.y };
      }
      followCamera(state);
      break;
    }
    case 'dying':
      rulesStep(g, DT);
      handleRules(state);
      if (state.phaseFrames >= DYING_STEPS) {
        if (g.lives <= 0) finish(state, false);
        else {
          respawn(g);
          state.cause = null;
          setPhase(state, 'play');
          state.focusY = g.player.y;
          burst(state, g.player.x + 1, g.player.y + 1, 10, Tone.spark, 5, 0, 0.5);
        }
      }
      followCamera(state);
      break;
    case 'portal': {
      rulesStep(g, DT);
      handleRules(state);
      const o = g.world.portal;
      const k = clamp(state.phaseFrames / 21, 0, 1);
      const e = 1 - (1 - k) ** 3;
      g.player.x = state.portalFrom.x + (o.x + 1 - state.portalFrom.x) * e;
      g.player.y = state.portalFrom.y + (o.y - 2.5 - state.portalFrom.y) * e;
      if (state.phaseFrames % 2 === 0 && state.phaseFrames < 33) {
        // A spiral of sparks drawn into the ring (a fixed table of eight directions, turning).
        const [cx, cy] = SPIRAL[(state.phaseFrames >> 1) % SPIRAL.length]!;
        spark(state, o.x + 2 + cx * 4, o.y - 1.5 + cy * 2.5, -cx * 7, -cy * 4.4, 0.55, Tone.portal, state.phaseFrames >> 1);
      }
      if (state.phaseFrames >= PORTAL_STEPS) {
        const b = levelBonus(g);
        state.bonus = { ...b, secs: Math.floor(g.t) };
        g.score += b.clear + b.time;
        state.levelsCleared++;
        state.events.push({ type: 'cue', cue: CUE.clear }, { type: 'score', player: 0, score: g.score }, { type: 'stat', key: 'levels', delta: 1 });
        if (g.bits - state.levelBits0 >= g.world.totalBits) award(state, ACHIEVEMENT.allBits);
        if (state.levelDeaths === 0) award(state, ACHIEVEMENT.flawless);
        scored(state);
        setPhase(state, 'clear');
      }
      break;
    }
    case 'clear':
      if (state.phaseFrames % 2 === 0 && state.phaseFrames < 90) confetti(state);
      if (state.phaseFrames >= CLEAR_STEPS) advance(state);
      break;
    case 'over':
      if ((state.newBest || state.victory) && state.phaseFrames % 3 === 0 && state.phaseFrames < 180) confetti(state);
      break;
  }
  tickJuice(state);
}

const SPIRAL: readonly (readonly [number, number])[] = Object.freeze([
  [1, 0],
  [0.7071, 0.7071],
  [0, 1],
  [-0.7071, 0.7071],
  [-1, 0],
  [-0.7071, -0.7071],
  [0, -1],
  [0.7071, -0.7071],
]);

/** The view-independent camera: a look-ahead that leans where the robot runs, and a lagging focus row. */
function followCamera(state: RunnerGame): void {
  const p = state.g.player;
  const target = Math.abs(p.vx) > 2 ? Math.sign(p.vx) * 8 : p.facing * 3;
  state.look += (target - state.look) * Math.min(1, DT * 2.2);
  state.focusY += (p.y - state.focusY) * Math.min(1, DT * 5);
}

/** Confetti from the top of the level's sky, near the robot. */
function confetti(state: RunnerGame): void {
  const p = state.g.player;
  const x = p.x - 30 + Math.floor(fxRand(state) * 60);
  spark(state, x, Math.max(-2, state.focusY - 16), (fxRand(state) - 0.5) * 3, 4 + fxRand(state) * 4, 4, Tone.confetti, Math.floor(fxRand(state) * 8), 1);
}

/** Turns the rules' events into juice and game events. */
function handleRules(state: RunnerGame): void {
  const g = state.g;
  if (g.events.length === 0) return;
  for (const e of g.events) handle(state, e);
  g.events.length = 0;
}

function handle(state: RunnerGame, e: RulesEvent): void {
  const out = state.events;
  const g = state.g;
  switch (e.type) {
    case 'jump':
      burst(state, e.x, e.y - 0.3, 4, Tone.dust, 3, 0, 0.3);
      out.push({ type: 'cue', cue: CUE.jump, volume: 0.6 });
      return;
    case 'double':
      burst(state, e.x, e.y - 0.2, 8, Tone.spark, 4, 0, 0.35);
      out.push({ type: 'cue', cue: CUE.double, pitch: 5, volume: 0.6 });
      return;
    case 'land':
      for (const d of [-1, 1]) spark(state, e.x + d, e.y - 0.4, d * 6, 0, 0.25, Tone.dust);
      out.push({ type: 'cue', cue: CUE.land, volume: 0.4 });
      return;
    case 'spring':
      burst(state, e.x, e.y, 6, Tone.gold, 4, 10, 0.4);
      out.push({ type: 'cue', cue: CUE.spring, pitch: 7 });
      return;
    case 'stomp': {
      state.stomps++;
      state.maxChain = Math.max(state.maxChain, g.chain);
      burst(state, e.x, e.y, 14, Tone.stomp, 7, 14, 0.6, 3);
      popup(state, e.x, e.y - 3, `+${e.points}${g.chain > 1 ? ` x${g.chain}` : ''}`, g.chain > 1 ? 'chain' : 'score', 1.0);
      state.shake = Math.max(state.shake, 3);
      flash(state, 0.12, 'stomp');
      out.push(
        { type: 'cue', cue: CUE.stomp, pitch: Math.min(12, (g.chain - 1) * 3) },
        { type: 'score', player: 0, score: g.score },
        { type: 'stat', key: 'stomps', delta: 1 },
      );
      if (g.chain >= CHAIN_GOAL) award(state, ACHIEVEMENT.chain);
      scored(state);
      return;
    }
    case 'bit':
      state.bitStreak = state.bitAge < 18 ? state.bitStreak + 1 : 1;
      state.bitAge = 0;
      burst(state, e.x + 0.5, e.y + 0.5, 5, Tone.bit, 3.5, 0, 0.35);
      if (state.bitStreak > 0 && state.bitStreak % 5 === 0) popup(state, e.x + 0.5, e.y - 1, `${state.bitStreak} bits!`, 'bit', 0.8);
      out.push(
        { type: 'cue', cue: CUE.bit, volume: 0.5, pitch: BIT_SCALE[(state.bitStreak - 1) % BIT_SCALE.length]! },
        { type: 'score', player: 0, score: g.score },
        { type: 'stat', key: 'bits', delta: 1 },
      );
      scored(state);
      return;
    case 'chip':
      state.chips++;
      burst(state, e.x + 0.5, e.y + 0.5, 14, Tone.gold, 6, 4, 0.8);
      popup(state, e.x + 0.5, e.y - 1, '1UP! +500', 'gold', 1.4);
      flash(state, 0.25, 'gold');
      out.push({ type: 'cue', cue: CUE.chip }, { type: 'score', player: 0, score: g.score }, { type: 'stat', key: 'chips', delta: 1 });
      scored(state);
      return;
    case 'checkpoint':
      burst(state, e.x + 0.5, e.y, 10, Tone.accent, 4, -3, 0.7);
      popup(state, e.x + 0.5, e.y - 2, 'CHECKPOINT', 'accent', 1.3);
      out.push({ type: 'cue', cue: CUE.checkpoint });
      return;
    case 'die': {
      state.deaths++;
      state.levelDeaths++;
      state.cause = e.cause;
      // Pit deaths happen below the level: the burst shows at its bottom edge instead.
      const y = e.cause === 'pit' ? Math.min(e.y, g.world.h - 2) : e.y;
      burst(state, e.x, y, 18, Tone.die, 9, 22, 1.1, 8);
      flash(state, 0.75, e.cause === 'firewall' ? 'fire' : 'die');
      state.shake = Math.max(state.shake, 9);
      popup(state, e.x, y - 2, DEATH_WORD[e.cause], 'danger', 1.3);
      out.push({ type: 'cue', cue: CUE.die }, { type: 'stat', key: 'deaths', delta: 1 });
      return;
    }
    case 'portal':
      flash(state, 0.35, 'portal');
      out.push({ type: 'cue', cue: CUE.portal });
      return;
  }
}

/** The word that pops up where the robot broke. */
export const DEATH_WORD: Readonly<Record<DeathCause, string>> = Object.freeze({
  spike: 'GLITCHED',
  firewall: 'BLOCKED',
  bug: 'BUGGED OUT',
  pit: 'SEGFAULT',
});

/** After any score change: the "new best" moment, once per run, and only over a real record. */
function scored(state: RunnerGame): void {
  const score = state.g.score;
  if (score > state.best && state.best > 0) state.newBest = true;
  if (!state.bestCalled && state.best > 0 && score > state.best && !state.attract) {
    state.bestCalled = true;
    popup(state, state.g.player.x + 1, state.g.player.y - 2, 'NEW BEST!', 'gold', 1.6);
    state.events.push({ type: 'cue', cue: CUE.best }, { type: 'stat', key: 'new-best', delta: 1 }, { type: 'best', player: 0, score, previous: state.best });
  }
}

function award(state: RunnerGame, id: string): void {
  if (state.awarded.includes(id) || state.attract) return;
  state.awarded.push(id);
  state.events.push({ type: 'achievement', id });
}

/** Sends the run's result once: at game over, the final deploy, or when a restart cuts it short. */
function endRun(state: RunnerGame, outcome: 'win' | 'loss' | 'abandoned'): void {
  if (state.resultSent) return;
  state.resultSent = true;
  const g = state.g;
  if (state.best === 0 && g.score > 0 && outcome !== 'abandoned') state.newBest = true;
  state.events.push({
    type: 'result',
    outcome,
    scores: [g.score],
    stats: {
      bits: g.bits,
      stomps: state.stomps,
      chips: state.chips,
      deaths: state.deaths,
      levels: state.levelsCleared,
      maxChain: state.maxChain,
      seconds: Math.floor(state.playFrames / SIM_HZ),
      newBest: state.newBest ? 1 : 0,
    },
  });
}
