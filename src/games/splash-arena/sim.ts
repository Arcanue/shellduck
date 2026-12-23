/**
 * Splash Arena's simulation: `initSplash` and the pure `stepSplash`.
 *
 * One tick, in order (the order is part of the sim ABI):
 * 1. Every duck's input byte is read. A duck with no byte, or the autopilot byte, is played by the
 *    pond's own bot (bot.ts) from the state as it was before the tick.
 * 2. Commands (pause, help, card rows) apply; while a card is up the pad's new presses move it.
 * 3. In play: ducks act in duck order (drop, kick, move, pick up), seeds slide and count down, due
 *    seeds burst in the order they were dropped, wet cells soak the ducks standing in them, the tide
 *    takes its next cell, timers run, and the round is judged.
 *
 * Bursts: a plus from the seed's cell, `range` cells each way. A stone or deep water stops an arm. A
 * reed stops it too, and bursts. A seed in the way bursts CHAIN_TICKS later (the ripple), and the
 * arm goes on past it. A power-up in the open is washed away.
 *
 * Integers only; no clock; all randomness from `state.rng`.
 */

import type { GameOpts, OptionValue, SeatInput } from '../../engine/contracts/index.js';
import { hash32, seedRng, sfc32Next } from '../../engine/contracts/index.js';
import { SPAWN_X, SPAWN_Y, TIDE_ORDER, POND_CELLS, generateArena } from './arena.js';
import { botByte } from './bot.js';
import { SPLASH_ID } from './meta.js';
import {
  BEST_OF,
  BLAST_TICKS,
  CELLS,
  CELL_X,
  CELL_Y,
  CHAIN_TICKS,
  CMD_AUTOPILOT,
  CMD_CONFIRM,
  CMD_HELP,
  CMD_PAUSE,
  CMD_PICK,
  CMD_SCHEME,
  CMD_SETUP,
  COUNTDOWN_TICKS,
  COUNT_STEP_TICKS,
  DX,
  DY,
  END_GRACE_TICKS,
  FUSE_TICKS,
  FX_CHAIN,
  FX_PICKUP,
  FX_RETURN,
  FX_SHIELD,
  FX_TICKS,
  IN_CMD,
  IN_DIRS,
  IN_DOWN,
  IN_KICK,
  IN_LEFT,
  IN_RIGHT,
  IN_SEED,
  IN_TAPS,
  IN_UP,
  Item,
  LAYOUTS,
  LEVELS,
  MATCH_CARD_TICKS,
  MATCH_ROWS,
  MAX_EVENT_QUADS,
  MATCH_ROW_AGAIN,
  MATCH_ROW_LINE,
  MATCH_ROW_SETUP,
  MAX_DUCKS,
  MAX_FX,
  MAX_ROUND_SECONDS,
  MIN_ROUND_SECONDS,
  MAX_LIVE_SEEDS,
  MAX_RANGE,
  MAX_SEEDS,
  MOVE_TICKS,
  MOVE_TICKS_FAST,
  Mode,
  PAUSE_ROWS,
  PAUSE_ROW_HOWTO,
  PAUSE_ROW_RESUME,
  PAUSE_ROW_SCHEME,
  Phase,
  RESPAWN_SAFE_TICKS,
  RESPAWN_TICKS,
  ROUND_CARD_MIN_TICKS,
  ROUND_CARD_TICKS,
  TICK_HZ,
  ROW_ARENA,
  ROW_HOWTO,
  ROW_LEVEL,
  ROW_MODE,
  ROW_RIVALS,
  ROW_ROUNDS,
  ROW_START,
  SETUP_ROWS,
  SHIELD_SAFE_TICKS,
  SHRINK_EVERY,
  START_RANGE,
  START_SEEDS,
  Tile,
  WET_CENTRE,
  WET_COL,
  WET_REED,
  WET_ROW,
  cellAt,
  centreX,
  centreY,
  dirBit,
  firstDir,
  isSplashInput,
  liveSeeds,
  rngInt,
  seedAt,
  winsNeeded,
  type Duck,
  type Seed,
  type SplashInput,
  type SplashState,
} from './rules.js';

// ─── Event codes (module-events.ts turns the quads into GameEvents) ──────────────────────────────

export const EV_CUE = 1;
export const EV_MUSIC = 2;
export const EV_SCORE = 3;
export const EV_STAT = 4;
export const EV_ACHIEVEMENT = 5;
export const EV_RESULT = 6;

/** Cue numbers (module-events.ts `CUE_BY_NUMBER` names them). */
export const Cue = Object.freeze({
  Count: 0,
  Go: 1,
  Drop: 2,
  Burst: 3,
  Chain: 4,
  Reed: 5,
  Pickup: 6,
  Shield: 7,
  Kick: 8,
  Soak: 9,
  Tide: 10,
  Round: 11,
  Match: 12,
  Return: 13,
  Pause: 14,
  Resume: 15,
  Move: 16,
  Select: 17,
} as const);

/** Stat numbers, in the order of module-events.ts `STAT_KEYS`. */
export const Stat = Object.freeze({ Rounds: 0, Seeds: 1, Reeds: 2, Soaks: 3, Chains: 4, Pickups: 5 } as const);

/** Achievement numbers, in the order of module-events.ts `ACHIEVEMENT_IDS`. */
export const Ach = Object.freeze({ ChainReaction: 0, CleanSweep: 1, TideRider: 2 } as const);
/** Bursts in one chain that earn Chain Reaction. */
export const CHAIN_REACTION = 5;

function emit(state: SplashState, code: number, a: number, b = 0, c = 0): void {
  // The host drains after every step, so this only bites when nobody does: the last few places are
  // kept for scores and results, and past the limit nothing more is held.
  const room = code === EV_RESULT || code === EV_SCORE ? MAX_EVENT_QUADS : MAX_EVENT_QUADS - 8;
  if (state.ev.length >= 4 * room) return;
  state.ev.push(code, a, b, c);
}

function cue(state: SplashState, id: number, x = 0, pitch = 0): void {
  emit(state, EV_CUE, id, x, pitch);
}

// ─── Init ────────────────────────────────────────────────────────────────────────────────────────

function newDuck(level: number): Duck {
  return {
    on: 0,
    alive: 0,
    x: 0,
    y: 0,
    fx: 0,
    fy: 0,
    moveT: 0,
    moveN: MOVE_TICKS,
    moved: 0,
    face: 3,
    mask: 0,
    want: 0,
    queued: 0,
    heading: 0,
    turn: 0,
    flip: 0,
    latch: 0,
    range: START_RANGE,
    cap: START_SEEDS,
    flippers: 0,
    kick: 0,
    shield: 0,
    inv: 0,
    respawn: 0,
    outTick: -1,
    soakT: 0,
    wins: 0,
    soaks: 0,
    points: 0,
    reeds: 0,
    bot: 0,
    level,
    think: 0,
    goal: -1,
    alarm: 0,
  };
}

function clampInt(value: OptionValue | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return fallback;
  return value < min ? min : value > max ? max : value;
}

function levelNumber(value: unknown): number {
  const i = (LEVELS as readonly unknown[]).indexOf(value);
  return i;
}

/**
 * A fresh match. Deterministic in `seed`, `opts.mode`, the number of seats, their bot levels and
 * `opts.options`; it never reads a seat's kind, provider or name, nor the viewport.
 *
 * Options (all optional): `rivals` 1..3, `level` 'easy' | 'normal' | 'hard', `mode` 'classic' |
 * 'party', `bestOf` 1 | 3 | 5, `arena` 0 (random) or 1..5, `quickStart` true to skip the setup card,
 * `roundSeconds` 20..300 for a round clock other than two minutes.
 */
export function initSplash(seed: number, opts: Partial<Pick<GameOpts, 'mode' | 'seats' | 'options'>>): SplashState {
  const options = opts.options ?? {};
  const seatList = opts.seats ?? [];
  const attract = opts.mode === 'attract';
  const seats = seatList.length > MAX_DUCKS ? MAX_DUCKS : seatList.length;
  let level = levelNumber(options['level']);
  for (let i = 0; i < seats && level < 0; i++) level = levelNumber(seatList[i]?.level);
  if (level < 0) level = attract ? 2 : 1;
  const wanted = clampInt(options['rivals'], 1, MAX_DUCKS - 1, attract ? 3 : seats > 2 ? seats - 1 : 1) + 1;
  const ducksN = wanted > seats ? wanted : seats;
  const bestOf = options['bestOf'];
  const rounds = BEST_OF.indexOf(typeof bestOf === 'number' ? bestOf : 3);
  const state: SplashState = {
    seed: seed >>> 0,
    attract: attract ? 1 : 0,
    seats,
    ducksN,
    level,
    mode: options['mode'] === 'party' ? Mode.Party : Mode.Classic,
    rounds: rounds < 0 ? 1 : rounds,
    arenaPick: clampInt(options['arena'], 0, LAYOUTS, 0),
    clock: clampInt(options['roundSeconds'], MIN_ROUND_SECONDS, MAX_ROUND_SECONDS, 120) * TICK_HZ,
    phase: Phase.Setup,
    phaseT: 0,
    tick: 0,
    round: 0,
    matchNo: 0,
    layout: 0,
    paused: 0,
    help: 0,
    menuRow: ROW_START,
    roundWinner: -2,
    matchWinner: -1,
    sudden: 0,
    tideT: 0,
    tideN: 0,
    chainBest: 0,
    played: 0,
    rng: seedRng(0),
    tiles: new Uint8Array(CELLS),
    hidden: new Uint8Array(CELLS),
    items: new Uint8Array(CELLS),
    wet: new Uint8Array(CELLS),
    wetBy: new Uint8Array(CELLS),
    wetAx: new Uint8Array(CELLS),
    ducks: [],
    seeds: [],
    fx: [],
    ev: [],
    musicOn: 0,
  };
  for (let i = 0; i < MAX_DUCKS; i++) {
    const seatLevel = i < seats ? levelNumber(seatList[i]?.level) : -1;
    state.ducks.push(newDuck(seatLevel >= 0 ? seatLevel : level));
  }
  if (attract || options['quickStart'] === true) startMatch(state);
  else backdrop(state);
  return state;
}

/** The pond behind the setup card: the picked layout (or the first), with the ducks at their corners. */
function backdrop(state: SplashState): void {
  state.rng.set(seedRng(hash32(`${SPLASH_ID}/setup/${state.seed}/${state.matchNo}/${state.arenaPick}`)));
  state.layout = state.arenaPick > 0 ? state.arenaPick - 1 : 0;
  generateArena(state, state.layout);
  state.seeds = [];
  state.fx = [];
  placeDucks(state);
}

function placeDucks(state: SplashState): void {
  for (let i = 0; i < MAX_DUCKS; i++) {
    const d = state.ducks[i]!;
    d.on = i < state.ducksN ? 1 : 0;
    d.alive = d.on;
    d.x = d.fx = SPAWN_X[i]!;
    d.y = d.fy = SPAWN_Y[i]!;
    d.moveT = 0;
    d.moveN = MOVE_TICKS;
    d.moved = 0;
    d.face = d.y === 1 ? 3 : 1;
    d.mask = 0;
    d.want = d.queued = d.heading = d.turn = 0;
    d.range = START_RANGE;
    d.cap = START_SEEDS;
    d.flippers = d.kick = d.shield = 0;
    d.inv = 0;
    d.respawn = 0;
    d.outTick = -1;
    d.soakT = 0;
    d.points = 0;
    d.reeds = 0;
    d.think = 0;
    d.goal = -1;
    d.alarm = 0;
  }
}

function startMatch(state: SplashState): void {
  state.matchNo++;
  state.round = 0;
  state.matchWinner = -1;
  state.roundWinner = -2;
  state.chainBest = 0;
  for (const d of state.ducks) {
    d.wins = 0;
    d.soaks = 0;
  }
  startRound(state);
}

function startRound(state: SplashState): void {
  state.round++;
  state.rng.set(seedRng(hash32(`${SPLASH_ID}/round/${state.seed}/${state.matchNo}/${state.round}`)));
  state.layout = state.arenaPick > 0 ? state.arenaPick - 1 : rngInt(state.rng, LAYOUTS, sfc32Next);
  generateArena(state, state.layout);
  state.seeds = [];
  state.fx = [];
  placeDucks(state);
  state.phase = Phase.Countdown;
  state.phaseT = 0;
  state.tick = 0;
  state.sudden = 0;
  state.tideT = 0;
  state.tideN = 0;
  state.played = 0;
  state.paused = 0;
  state.help = 0;
}

// ─── The step ────────────────────────────────────────────────────────────────────────────────────

/** `GameModule.step`: one tick. */
export function stepSplash(state: SplashState, inputs: readonly SeatInput<SplashInput>[]): void {
  if (state.musicOn === 0) {
    state.musicOn = 1;
    emit(state, EV_MUSIC, 1);
  }
  // 1. One byte per duck; -1 where the host gave none.
  const bytes: number[] = [-1, -1, -1, -1];
  for (const si of inputs) {
    if (!Number.isInteger(si.player) || si.player < 0 || si.player >= state.ducksN) continue;
    bytes[si.player] = isSplashInput(si.input) ? si.input : 0;
  }
  const rising: number[] = [0, 0, 0, 0];
  let human = false;
  for (let i = 0; i < state.ducksN; i++) {
    const d = state.ducks[i]!;
    const b = bytes[i]!;
    d.bot = b < 0 || b === CMD_AUTOPILOT ? 1 : 0;
    if (d.bot === 1) continue;
    human = true;
    if ((b & IN_CMD) !== 0) {
      command(state, d, b);
      // A command says nothing about the pad: for this tick it is at rest, of the kind it was
      // (so a latched duck swims on, and the cards keep naming the right scheme).
      bytes[i] = (d.latch ^ d.flip) !== 0 ? IN_TAPS : 0;
      d.mask = 0;
      continue;
    }
    const pad = b & (IN_DIRS | IN_SEED | IN_KICK);
    // What is new in this byte. Seed and kick are presses whenever they are set, and so are the
    // directions of a pad that sends taps; only a held direction needs the byte before it to tell a
    // new press from the same hold. (A card that sleeps between key presses sees no byte in between:
    // a rule that waited for the bit to clear would lose every second press of a key.)
    rising[i] = (b & IN_TAPS) !== 0 ? pad : pad & ~(d.mask & IN_DIRS);
  }

  // 2. A card is up: the pad's new presses work it, and nothing else happens.
  const card = cardRows(state);
  if (card > 0 || state.help !== 0) {
    for (let i = 0; i < state.ducksN; i++) {
      const d = state.ducks[i]!;
      if (d.bot === 1) continue;
      menuPad(state, d, rising[i]!);
      d.mask = bytes[i]! & (IN_DIRS | IN_SEED | IN_KICK);
      noteScheme(d, bytes[i]!);
    }
    if (state.phase === Phase.MatchOver && state.paused === 0 && state.help === 0) {
      if (state.phaseT <= MATCH_CARD_TICKS) state.phaseT++;
      if ((state.attract !== 0 || !human) && state.phaseT >= MATCH_CARD_TICKS) startMatch(state);
    }
    return;
  }

  // 3. The round itself.
  switch (state.phase) {
    case Phase.Countdown:
      for (let i = 0; i < state.ducksN; i++) holdMask(state.ducks[i]!, bytes[i]!);
      if (state.phaseT % COUNT_STEP_TICKS === 0) cue(state, Cue.Count);
      state.phaseT++;
      if (state.phaseT >= COUNTDOWN_TICKS) {
        state.phase = Phase.Play;
        state.phaseT = 0;
        cue(state, Cue.Go);
      }
      return;
    case Phase.Play:
    case Phase.Ending:
      worldTick(state, bytes);
      return;
    case Phase.RoundOver: {
      let go = false;
      for (let i = 0; i < state.ducksN; i++) {
        if ((rising[i]! & IN_SEED) !== 0) go = true;
        holdMask(state.ducks[i]!, bytes[i]!);
      }
      state.phaseT++;
      if (state.phaseT >= ROUND_CARD_TICKS || (go && state.phaseT >= ROUND_CARD_MIN_TICKS)) nextRound(state);
      return;
    }
    default:
      return;
  }
}

/** Keeps a human duck's pad memory current while the pad does nothing (countdown, the round card). */
function holdMask(d: Duck, byte: number): void {
  d.mask = d.bot === 1 || byte < 0 ? 0 : byte & (IN_DIRS | IN_SEED | IN_KICK);
  noteScheme(d, byte);
}

/** Which scheme the duck's pad is on (for the HUD and the pause card), from a pad byte. */
function noteScheme(d: Duck, byte: number): void {
  if (d.bot === 1 || byte < 0 || (byte & IN_CMD) !== 0) return;
  d.latch = ((byte & IN_TAPS) !== 0) !== (d.flip !== 0) ? 1 : 0;
}

/** Rows of the card that is up: the setup, pause or match card; 0 when the pond is showing. */
function cardRows(state: SplashState): number {
  if (state.paused !== 0) return PAUSE_ROWS;
  if (state.phase === Phase.Setup) return SETUP_ROWS;
  if (state.phase === Phase.MatchOver) return MATCH_ROWS;
  return 0;
}

function canPause(state: SplashState): boolean {
  return state.phase === Phase.Countdown || state.phase === Phase.Play || state.phase === Phase.Ending || state.phase === Phase.RoundOver;
}

/**
 * A match card that has only just come up takes no pick yet: the press was meant for the round (a
 * seed, a move), and it must not start the next match before anyone has read the card.
 */
function cardHolds(state: SplashState): boolean {
  return state.phase === Phase.MatchOver && state.paused === 0 && state.help === 0 && state.phaseT < ROUND_CARD_MIN_TICKS;
}

function command(state: SplashState, d: Duck, b: number): void {
  if (state.help !== 0) {
    // Any command closes the how-to card.
    if (b === CMD_HELP || b === CMD_CONFIRM || b === CMD_PAUSE || b >= CMD_PICK) {
      state.help = 0;
      cue(state, Cue.Select);
    }
    return;
  }
  if ((b === CMD_CONFIRM || b === CMD_SETUP || b >= CMD_PICK) && cardHolds(state)) return;
  switch (b) {
    case CMD_PAUSE:
      if (!canPause(state)) return;
      setPaused(state, state.paused === 0);
      return;
    case CMD_HELP:
      if (state.phase === Phase.Setup || state.paused !== 0) state.help = 1;
      else if (canPause(state)) {
        setPaused(state, true);
        state.help = 1;
      }
      return;
    case CMD_SCHEME:
      swapScheme(state, d);
      return;
    case CMD_CONFIRM:
      if (cardRows(state) > 0) activate(state, d, state.menuRow, 1);
      else if (state.phase === Phase.RoundOver && state.phaseT >= ROUND_CARD_MIN_TICKS) nextRound(state);
      return;
    case CMD_SETUP:
      if (state.phase === Phase.MatchOver) toSetup(state);
      return;
    default:
      break;
  }
  if (b >= CMD_PICK) {
    const line = (b - CMD_PICK) >> 1;
    const side = b & 1;
    const rows = cardRows(state);
    if (rows > 0) {
      // The match card's rows sit below the scores.
      const row = state.paused === 0 && state.phase === Phase.MatchOver ? line - MATCH_ROW_LINE : line;
      if (row < 0 || row >= rows) return;
      state.menuRow = row;
      if (state.phase === Phase.Setup && state.paused === 0 && row < ROW_START) adjust(state, row, side === 0 ? -1 : 1);
      else activate(state, d, row, 1);
    } else if (state.phase === Phase.RoundOver && state.phaseT >= ROUND_CARD_MIN_TICKS) {
      nextRound(state);
    }
  }
}

/** The duck whose player asked swaps between hold and latch. */
function swapScheme(state: SplashState, d: Duck): void {
  d.flip ^= 1;
  d.latch ^= 1;
  d.heading = d.turn = d.want = d.queued = 0;
  cue(state, Cue.Select);
}

function setPaused(state: SplashState, paused: boolean): void {
  state.paused = paused ? 1 : 0;
  state.menuRow = PAUSE_ROW_RESUME;
  cue(state, paused ? Cue.Pause : Cue.Resume);
}

function toSetup(state: SplashState): void {
  state.phase = Phase.Setup;
  state.phaseT = 0;
  state.menuRow = ROW_START;
  state.paused = 0;
  backdrop(state);
}

/** New presses of the pad while a card is up: up and down move, left and right change, the seed key picks. */
function menuPad(state: SplashState, d: Duck, rising: number): void {
  if (rising === 0 || cardHolds(state)) return;
  if (state.help !== 0) {
    if ((rising & IN_SEED) !== 0) {
      state.help = 0;
      cue(state, Cue.Select);
    }
    return;
  }
  const rows = cardRows(state);
  if (rows === 0) return;
  if ((rising & IN_UP) !== 0) {
    state.menuRow = (state.menuRow + rows - 1) % rows;
    cue(state, Cue.Move);
  } else if ((rising & IN_DOWN) !== 0) {
    state.menuRow = (state.menuRow + 1) % rows;
    cue(state, Cue.Move);
  }
  if (state.phase === Phase.Setup && state.paused === 0 && state.menuRow < ROW_START) {
    if ((rising & IN_LEFT) !== 0) adjust(state, state.menuRow, -1);
    else if ((rising & IN_RIGHT) !== 0) adjust(state, state.menuRow, 1);
  }
  if ((rising & IN_SEED) !== 0) activate(state, d, state.menuRow, 1);
}

/** Changes a setup row by one step, wrapping. */
function adjust(state: SplashState, row: number, by: number): void {
  const wrap = (v: number, n: number): number => (((v + by) % n) + n) % n;
  switch (row) {
    case ROW_RIVALS: {
      // At least as many ducks as seats: a seated player cannot be dropped from here.
      const min = state.seats > 2 ? state.seats : 2;
      const span = MAX_DUCKS - min + 1;
      state.ducksN = min + wrap(state.ducksN - min, span);
      break;
    }
    case ROW_LEVEL:
      state.level = wrap(state.level, LEVELS.length);
      for (const d of state.ducks) d.level = state.level;
      break;
    case ROW_MODE:
      state.mode = wrap(state.mode, 2);
      break;
    case ROW_ROUNDS:
      state.rounds = wrap(state.rounds, BEST_OF.length);
      break;
    case ROW_ARENA:
      state.arenaPick = wrap(state.arenaPick, LAYOUTS + 1);
      break;
    default:
      return;
  }
  cue(state, Cue.Move);
  backdrop(state);
}

/** Enter, the seed key or a click on a row. */
function activate(state: SplashState, d: Duck, row: number, by: number): void {
  if (state.paused !== 0) {
    if (row === PAUSE_ROW_RESUME) setPaused(state, false);
    else if (row === PAUSE_ROW_HOWTO) state.help = 1;
    else if (row === PAUSE_ROW_SCHEME) swapScheme(state, d);
    return;
  }
  if (state.phase === Phase.Setup) {
    if (row === ROW_START) {
      cue(state, Cue.Select);
      startMatch(state);
    } else if (row === ROW_HOWTO) {
      state.help = 1;
      cue(state, Cue.Select);
    } else {
      adjust(state, row, by);
    }
    return;
  }
  if (state.phase === Phase.MatchOver) {
    if (row === MATCH_ROW_AGAIN) {
      cue(state, Cue.Select);
      startMatch(state);
    } else if (row === MATCH_ROW_SETUP) {
      cue(state, Cue.Select);
      toSetup(state);
    }
  }
}

function nextRound(state: SplashState): void {
  startRound(state);
}

// ─── A tick of play ──────────────────────────────────────────────────────────────────────────────

function worldTick(state: SplashState, bytes: number[]): void {
  // The bots look at the pond before anyone moves.
  for (let i = 0; i < state.ducksN; i++) {
    const d = state.ducks[i]!;
    if (d.bot === 1) bytes[i] = d.alive === 1 ? botByte(state, i) : 0;
  }
  for (let i = 0; i < state.ducksN; i++) act(state, i, bytes[i]!);
  tickSeeds(state);
  soakDucks(state);
  if (state.sudden !== 0) tide(state);
  // Timers.
  for (let c = 0; c < CELLS; c++) {
    const w = state.wet[c]!;
    if (w === 0) continue;
    state.wet[c] = w - 1;
    if (w === 1) {
      state.wetBy[c] = 0;
      state.wetAx[c] = 0;
    }
  }
  for (let i = 0; i < state.ducksN; i++) {
    const d = state.ducks[i]!;
    if (d.inv > 0) d.inv--;
    if (d.soakT > 0 && d.soakT < 255) d.soakT++;
    if (d.respawn > 0 && --d.respawn === 0) comeBack(state, i);
  }
  for (let k = state.fx.length - 1; k >= 0; k--) if (--state.fx[k]!.t <= 0) state.fx.splice(k, 1);
  state.tick++;
  judge(state);
}

function addFx(state: SplashState, kind: number, x: number, y: number, a: number): void {
  if (state.fx.length >= MAX_FX) state.fx.shift();
  state.fx.push({ kind, x, y, a, t: FX_TICKS });
}

/** One duck's tick: its pad, then drop, kick and movement. */
function act(state: SplashState, i: number, byte: number): void {
  const d = state.ducks[i]!;
  let pad = byte < 0 ? 0 : byte;
  let dirs = pad & IN_DIRS;
  // Up with Down, or Left with Right, is Stop.
  if ((dirs & (IN_UP | IN_DOWN)) === (IN_UP | IN_DOWN) || (dirs & (IN_LEFT | IN_RIGHT)) === (IN_LEFT | IN_RIGHT)) {
    dirs = 0;
    pad &= ~IN_DIRS;
    d.heading = d.turn = d.want = d.queued = 0;
  }
  const fresh = firstDir(dirs & ~d.mask);
  d.mask = pad & (IN_DIRS | IN_SEED | IN_KICK);
  if (d.alive === 0) return;
  // The scheme: presses-only pads latch by default, T swaps it; the bot always holds.
  const latch = d.bot === 0 && ((pad & IN_TAPS) !== 0) !== (d.flip !== 0);
  d.latch = latch ? 1 : 0;
  if (latch) {
    d.want = d.queued = 0;
    if (fresh !== 0) {
      if (d.heading === 0) d.heading = fresh;
      else if (fresh !== d.heading) d.turn = fresh;
    }
  } else {
    d.heading = d.turn = 0;
    if (fresh !== 0) {
      d.want = fresh;
      d.queued = fresh;
    }
    // Whatever is still held carries on (also a key held through the countdown, which was never "new").
    if (d.want === 0 || (dirs & dirBit(d.want)) === 0) d.want = firstDir(dirs);
  }

  if ((pad & IN_SEED) !== 0) dropSeed(state, i);
  if ((pad & IN_KICK) !== 0) kickSeed(state, i);

  if (d.moveT > 0) {
    d.moveT--;
    d.moved = 1;
    if (d.moveT === 0) arrive(state, i);
    return;
  }
  d.moved = 0;
  d.fx = d.x;
  d.fy = d.y;
  let dir = 0;
  if (latch) {
    if (d.turn !== 0 && open(state, d.x + DX[d.turn]!, d.y + DY[d.turn]!)) {
      d.heading = d.turn;
      d.turn = 0;
    }
    dir = d.heading;
  } else {
    dir = d.queued !== 0 ? d.queued : d.want;
    d.queued = 0;
  }
  if (dir === 0) return;
  d.face = dir;
  if (!startMove(state, i, dir) && latch) {
    // Blocked: a latched duck stops (and faces that way, to aim a kick).
    d.heading = 0;
    d.turn = 0;
  }
}

/** True when a duck may walk into (x, y): open water with no seed in it. */
function open(state: SplashState, x: number, y: number): boolean {
  return state.tiles[cellAt(x, y)] === Tile.Floor && seedAt(state, x, y) === undefined;
}

function startMove(state: SplashState, i: number, dir: number): boolean {
  const d = state.ducks[i]!;
  const nx = d.x + DX[dir]!;
  const ny = d.y + DY[dir]!;
  if (state.tiles[cellAt(nx, ny)] !== Tile.Floor) return false;
  const seed = seedAt(state, nx, ny);
  if (seed !== undefined) {
    // Walking into a seed with Kick sends it sliding; the duck stays where it is.
    if (d.kick === 1 && seed.dir === 0) {
      seed.dir = dir;
      cue(state, Cue.Kick, nx);
    }
    return false;
  }
  d.fx = d.x;
  d.fy = d.y;
  d.x = nx;
  d.y = ny;
  d.moveN = d.flippers === 1 ? MOVE_TICKS_FAST : MOVE_TICKS;
  d.moveT = d.moveN - 1;
  d.moved = 1;
  if (d.moveT === 0) arrive(state, i);
  return true;
}

function arrive(state: SplashState, i: number): void {
  const d = state.ducks[i]!;
  const c = cellAt(d.x, d.y);
  const item = state.items[c]!;
  if (item === Item.None) return;
  state.items[c] = Item.None;
  switch (item) {
    case Item.Range:
      if (d.range < MAX_RANGE) d.range++;
      break;
    case Item.Seeds:
      if (d.cap < MAX_SEEDS) d.cap++;
      break;
    case Item.Flippers:
      d.flippers = 1;
      break;
    case Item.Kick:
      d.kick = 1;
      break;
    default:
      d.shield = 1;
      break;
  }
  addFx(state, FX_PICKUP, d.x, d.y, item);
  cue(state, Cue.Pickup, d.x);
  if (d.bot === 0) emit(state, EV_STAT, Stat.Pickups, 1);
}

function dropSeed(state: SplashState, i: number): void {
  const d = state.ducks[i]!;
  const x = centreX(d);
  const y = centreY(d);
  const c = cellAt(x, y);
  if (state.tiles[c] !== Tile.Floor || state.seeds.length >= MAX_LIVE_SEEDS) return;
  if (liveSeeds(state, i) >= d.cap || seedAt(state, x, y) !== undefined) return;
  // A seed dropped into a burst goes off with it.
  const fuse = state.wet[c]! > 0 ? CHAIN_TICKS : FUSE_TICKS;
  state.seeds.push({ x, y, owner: i, fuse, range: d.range, dir: 0, slid: 0, link: 0, root: i });
  cue(state, Cue.Drop, x);
  if (d.bot === 0) emit(state, EV_STAT, Stat.Seeds, 1);
}

/** The kick key: with Kick, the seed ahead (or underfoot) slides the way the duck faces. */
function kickSeed(state: SplashState, i: number): void {
  const d = state.ducks[i]!;
  if (d.kick === 0) return;
  const x = centreX(d);
  const y = centreY(d);
  const seed = seedAt(state, x + DX[d.face]!, y + DY[d.face]!) ?? seedAt(state, x, y);
  if (seed === undefined || seed.dir !== 0) return;
  seed.dir = d.face;
  cue(state, Cue.Kick, seed.x);
}

/** True when a sliding seed may enter (x, y): open water, no seed and no duck's middle there. */
function slideOpen(state: SplashState, x: number, y: number): boolean {
  if (state.tiles[cellAt(x, y)] !== Tile.Floor || seedAt(state, x, y) !== undefined) return false;
  for (let i = 0; i < state.ducksN; i++) {
    const d = state.ducks[i]!;
    if (d.alive === 1 && centreX(d) === x && centreY(d) === y) return false;
  }
  return true;
}

function tickSeeds(state: SplashState): void {
  const seeds = state.seeds;
  for (const s of seeds) {
    s.slid = 0;
    if (s.dir !== 0) {
      const nx = s.x + DX[s.dir]!;
      const ny = s.y + DY[s.dir]!;
      if (slideOpen(state, nx, ny)) {
        s.x = nx;
        s.y = ny;
        s.slid = 1;
        // Sliding into a burst sets it off.
        if (state.wet[cellAt(nx, ny)]! > 0 && s.fuse > CHAIN_TICKS) s.fuse = CHAIN_TICKS;
      } else {
        s.dir = 0;
      }
    }
    s.fuse--;
  }
  // Due seeds burst in the order they were dropped. A burst never makes another seed due this tick.
  let due: Seed[] | undefined;
  for (const s of seeds) if (s.fuse <= 0) (due ??= []).push(s);
  if (due === undefined) return;
  for (const s of due) burst(state, s);
}

function wetCell(state: SplashState, c: number, owner: number, shape: number): void {
  state.wet[c] = BLAST_TICKS;
  state.wetBy[c] = owner + 1;
  state.wetAx[c] = state.wetAx[c]! | shape;
}

/** True while the reed that stood in cell `c` is bursting. */
export function burstingReed(state: Pick<SplashState, 'wet' | 'wetAx'>, c: number): boolean {
  return state.wet[c]! > 0 && (state.wetAx[c]! & WET_REED) !== 0;
}

function burst(state: SplashState, s: Seed): void {
  const at = state.seeds.indexOf(s);
  if (at < 0) return;
  state.seeds.splice(at, 1);
  const length = s.link + 1;
  if (length > state.chainBest) state.chainBest = length;
  if (s.link > 0) {
    cue(state, Cue.Chain, s.x, s.link > 12 ? 12 : s.link);
    if (length >= 3) addFx(state, FX_CHAIN, s.x, s.y, length);
    const root = state.ducks[s.root];
    if (root !== undefined && root.bot === 0) {
      emit(state, EV_STAT, Stat.Chains, 1);
      if (length === CHAIN_REACTION) emit(state, EV_ACHIEVEMENT, Ach.ChainReaction);
    }
  } else {
    cue(state, Cue.Burst, s.x);
  }
  const origin = cellAt(s.x, s.y);
  if (!burstingReed(state, origin)) state.items[origin] = Item.None;
  wetCell(state, origin, s.owner, WET_CENTRE | WET_ROW | WET_COL);
  for (let dir = 1; dir <= 4; dir++) {
    const shape = dir === 2 || dir === 4 ? WET_ROW : WET_COL;
    let x = s.x;
    let y = s.y;
    for (let k = 0; k < s.range; k++) {
      x += DX[dir]!;
      y += DY[dir]!;
      const c = cellAt(x, y);
      const tile = state.tiles[c]!;
      if (tile === Tile.Stone || tile === Tile.Deep) break;
      if (tile === Tile.Reed) {
        state.tiles[c] = Tile.Floor;
        state.items[c] = state.hidden[c]!;
        state.hidden[c] = Item.None;
        wetCell(state, c, s.owner, shape | WET_REED);
        cue(state, Cue.Reed, x);
        const owner = state.ducks[s.owner];
        if (owner !== undefined && owner.reeds < 255) owner.reeds++;
        if (owner !== undefined && owner.bot === 0) emit(state, EV_STAT, Stat.Reeds, 1);
        break;
      }
      // A reed that is still bursting stops an arm like a standing one (so two bursts in one tick
      // do the same whichever goes first), and shelters the power-up it uncovered.
      if (burstingReed(state, c)) {
        wetCell(state, c, s.owner, shape);
        break;
      }
      // A power-up in the open is washed away.
      state.items[c] = Item.None;
      wetCell(state, c, s.owner, shape);
      const other = seedAt(state, x, y);
      if (other !== undefined && other.fuse > CHAIN_TICKS) {
        other.fuse = CHAIN_TICKS;
        other.link = s.link + 1;
        other.root = s.root;
      } else if (other !== undefined && other.link < s.link + 1 && other.fuse > 0) {
        other.link = s.link + 1;
        other.root = s.root;
      }
    }
  }
}

function soakDucks(state: SplashState): void {
  for (let i = 0; i < state.ducksN; i++) {
    const d = state.ducks[i]!;
    if (d.alive === 0) continue;
    const c = cellAt(centreX(d), centreY(d));
    if (state.tiles[c] === Tile.Deep) {
      soak(state, i, -1);
      continue;
    }
    if (state.wet[c] === 0 || d.inv > 0) continue;
    if (d.shield === 1) {
      d.shield = 0;
      d.inv = SHIELD_SAFE_TICKS;
      addFx(state, FX_SHIELD, d.x, d.y, 0);
      cue(state, Cue.Shield, d.x);
      continue;
    }
    soak(state, i, state.wetBy[c]! - 1);
  }
}

/** Duck `i` is soaked by duck `by` (-1: the tide). */
function soak(state: SplashState, i: number, by: number): void {
  const d = state.ducks[i]!;
  const cx = centreX(d);
  const cy = centreY(d);
  d.alive = 0;
  d.outTick = state.tick;
  d.soakT = 1;
  d.moveT = 0;
  d.moved = 0;
  d.x = d.fx = cx;
  d.y = d.fy = cy;
  d.heading = d.turn = d.want = d.queued = 0;
  cue(state, Cue.Soak, d.x);
  if (by >= 0 && by !== i) {
    const other = state.ducks[by]!;
    other.soaks++;
    other.points++;
    if (other.bot === 0) emit(state, EV_STAT, Stat.Soaks, 1);
  } else if (by === i && d.points > -9) {
    d.points--;
  }
  if (state.mode === Mode.Party && state.sudden === 0) d.respawn = RESPAWN_TICKS;
}

/** Party: a soaked duck returns at a start corner, with what a duck starts a round with. */
function comeBack(state: SplashState, i: number): void {
  const d = state.ducks[i]!;
  for (let k = 0; k < MAX_DUCKS; k++) {
    const corner = (i + k) % MAX_DUCKS;
    const x = SPAWN_X[corner]!;
    const y = SPAWN_Y[corner]!;
    const c = cellAt(x, y);
    if (state.tiles[c] !== Tile.Floor || state.wet[c]! > 0 || seedAt(state, x, y) !== undefined) continue;
    d.alive = 1;
    d.x = d.fx = x;
    d.y = d.fy = y;
    d.moveT = 0;
    d.moved = 0;
    d.range = START_RANGE;
    d.cap = START_SEEDS;
    d.flippers = d.kick = d.shield = 0;
    d.inv = RESPAWN_SAFE_TICKS;
    d.outTick = -1;
    d.soakT = 0;
    d.goal = -1;
    d.think = 0;
    addFx(state, FX_RETURN, x, y, 0);
    cue(state, Cue.Return, x);
    return;
  }
  // No corner is free this tick: try again on the next one (once the tide is in, it stays out).
  d.respawn = state.sudden !== 0 ? 0 : 1;
}

/** Sudden death: the next cell of the spiral goes under every SHRINK_EVERY ticks. */
function tide(state: SplashState): void {
  state.tideT++;
  if (state.tideT % SHRINK_EVERY !== 0 || state.tideN >= POND_CELLS) return;
  const c = TIDE_ORDER[state.tideN]!;
  state.tideN++;
  state.tiles[c] = Tile.Deep;
  state.hidden[c] = Item.None;
  state.items[c] = Item.None;
  state.wet[c] = 0;
  state.wetBy[c] = 0;
  state.wetAx[c] = 0;
  const x = CELL_X[c]!;
  const y = CELL_Y[c]!;
  const seed = seedAt(state, x, y);
  if (seed !== undefined) state.seeds.splice(state.seeds.indexOf(seed), 1);
  for (let i = 0; i < state.ducksN; i++) {
    const d = state.ducks[i]!;
    if (d.alive === 1 && centreX(d) === x && centreY(d) === y) soak(state, i, -1);
  }
}

/** Ducks still in the round: dry, or (Party) on their way back. */
function inRound(d: Duck): boolean {
  return d.on === 1 && (d.alive === 1 || d.respawn > 0);
}

/** After a tick: the two-minute mark, and whether the round is decided. */
function judge(state: SplashState): void {
  // Classic: when every player is out and two or more bots are left, the tide does not wait for
  // the clock.
  let early = false;
  if (state.sudden === 0 && state.mode === Mode.Classic) {
    let players = 0;
    let bots = 0;
    for (let i = 0; i < state.ducksN; i++) {
      const d = state.ducks[i]!;
      if (d.bot === 1) {
        if (d.alive === 1) bots++;
        continue;
      }
      state.played = 1;
      if (d.alive === 1) players++;
    }
    early = state.played === 1 && players === 0 && bots >= 2;
  }
  if (state.sudden === 0 && (state.tick >= state.clock || early)) {
    if (state.mode === Mode.Party) {
      let best = -99;
      for (let i = 0; i < state.ducksN; i++) if (state.ducks[i]!.points > best) best = state.ducks[i]!.points;
      let leaders = 0;
      let leader = -1;
      for (let i = 0; i < state.ducksN; i++) {
        if (state.ducks[i]!.points === best) {
          leaders++;
          leader = i;
        }
      }
      if (leaders === 1) {
        finishRound(state, leader);
        return;
      }
      // A tie at the top: only the leaders stay, and nobody comes back any more.
      for (let i = 0; i < state.ducksN; i++) {
        const d = state.ducks[i]!;
        if (d.points === best) continue;
        d.alive = 0;
        d.respawn = 0;
        if (d.outTick < 0) d.outTick = state.tick;
      }
    }
    state.sudden = 1;
    state.tideT = 0;
    state.tideN = 0;
    cue(state, Cue.Tide);
  }
  if (state.mode === Mode.Party && state.sudden === 0) return;
  let left = 0;
  let last = -1;
  for (let i = 0; i < state.ducksN; i++) {
    if (inRound(state.ducks[i]!)) {
      left++;
      last = i;
    }
  }
  if (state.phase === Phase.Play) {
    if (left > 1) return;
    state.phase = Phase.Ending;
    state.phaseT = 0;
  } else {
    state.phaseT++;
  }
  if (left === 0) finishRound(state, state.sudden !== 0 ? lastOut(state) : -1);
  else if (state.phaseT >= END_GRACE_TICKS) finishRound(state, left === 1 ? last : -1);
}

/**
 * Once the tide is in, the duck that stayed dry longest wins. When the water takes the last ducks
 * in the same tick, the round goes to the one of them with more points this round (rivals soaked),
 * then to the one whose seeds cleared more reeds; -1 (a draw) only when they are level on both.
 */
function lastOut(state: SplashState): number {
  let best = -1;
  for (let i = 0; i < state.ducksN; i++) if (state.ducks[i]!.outTick > best) best = state.ducks[i]!.outTick;
  let winner = -1;
  let tied = false;
  for (let i = 0; i < state.ducksN; i++) {
    const d = state.ducks[i]!;
    if (d.outTick !== best) continue;
    const w = winner < 0 ? undefined : state.ducks[winner]!;
    if (w === undefined || d.points > w.points || (d.points === w.points && d.reeds > w.reeds)) {
      winner = i;
      tied = false;
    } else if (d.points === w.points && d.reeds === w.reeds) {
      tied = true;
    }
  }
  return tied ? -1 : winner;
}

function finishRound(state: SplashState, winner: number): void {
  state.roundWinner = winner;
  state.phase = Phase.RoundOver;
  state.phaseT = 0;
  state.menuRow = 0;
  emit(state, EV_STAT, Stat.Rounds, 1);
  if (winner < 0) {
    cue(state, Cue.Round);
    return;
  }
  const w = state.ducks[winner]!;
  w.wins++;
  emit(state, EV_SCORE, winner, w.wins);
  if (w.bot === 0 && state.sudden !== 0) emit(state, EV_ACHIEVEMENT, Ach.TideRider);
  if (w.wins < winsNeeded(state)) {
    cue(state, Cue.Round);
    return;
  }
  state.matchWinner = winner;
  state.phase = Phase.MatchOver;
  state.menuRow = MATCH_ROW_AGAIN;
  cue(state, Cue.Match);
  let others = 0;
  let wins = 0;
  let soaks = 0;
  for (let i = MAX_DUCKS - 1; i >= 0; i--) {
    const d = state.ducks[i]!;
    if (i !== winner) others += d.wins;
    wins = (wins << 4) | (d.wins & 15);
    soaks = (soaks << 6) | (d.soaks > 63 ? 63 : d.soaks);
  }
  if (w.bot === 0 && others === 0 && winsNeeded(state) >= 2) emit(state, EV_ACHIEVEMENT, Ach.CleanSweep);
  emit(state, EV_RESULT, winner, wins, soaks);
}

/** `GameModule.idle`: nothing changes until a key on the setup card, the how-to card or the pause card. */
export function splashIdle(state: SplashState): boolean {
  if (state.help !== 0 || state.paused !== 0) return true;
  if (state.phase === Phase.Setup) return true;
  return state.phase === Phase.MatchOver && state.attract === 0 && state.phaseT > MATCH_CARD_TICKS;
}
