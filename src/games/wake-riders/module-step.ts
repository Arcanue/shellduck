/**
 * Wake Riders' `step`: one sixtieth of a second of the match.
 *
 * Order inside a step (every peer runs exactly this):
 * 1. Seat inputs are folded per rider; computer riders beyond the seats get theirs from the bot.
 * 2. Pause: any seat may pause and resume; nothing else happens on a paused step.
 * 3. The phase's own rules: the setup card, the countdown, the race, the round and match results.
 *
 * A race step moves everyone, then settles every crossing into a new cell at once from the pond as
 * it was before anyone moved, so the outcome never depends on rider order: two riders heading for
 * the same cell are both thrown, and so is one that rides into another's place.
 */

import type { SeatInput } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { FIXED_ONE } from '../../engine/fixed/index.js';
import { ARENAS, DX, DY, GRID_H, GRID_W, cellIndex } from './arena.js';
import { decide } from './bot.js';
import {
  DIR_BIT,
  END_AGAIN,
  END_SETUP,
  IN_BOOST,
  IN_CLICK,
  IN_DOWN,
  IN_GO,
  IN_HOLD,
  IN_KEYS,
  IN_LEFT,
  IN_PAUSE,
  IN_REL,
  IN_RIGHT,
  IN_STEER_LEFT,
  IN_STEER_RIGHT,
  IN_UP,
  SETUP_POND,
  SETUP_RIVALS,
  SETUP_SKILL,
  SETUP_START,
  SETUP_TARGET,
  SETUP_TOUR,
  endCommand,
  isWakeInput,
  setupCommand,
  type WakeInput,
} from './module-input.js';
import {
  ACH_CLEAN_SWEEP,
  ACH_DOUBLE_CUT,
  ACH_REED_DANCER,
  ACH_SPACE_HOG,
  ATTRACT_REMATCH,
  BASE_SPEED,
  BOOST_BURST,
  BOOST_SPEED,
  CAUSE_BANK,
  CAUSE_REEDS,
  CAUSE_RIDER,
  CAUSE_WAKE,
  CLOSE_WARN,
  COUNT_BEAT,
  CUE_BOOST,
  CUE_CONFIRM,
  CUE_COUNT,
  CUE_GO,
  CUE_LOSE,
  CUE_MOVE,
  CUE_PAUSE,
  CUE_REEDS,
  CUE_RESUME,
  CUE_ROUND,
  CUE_RUSTLE,
  CUE_TOGGLE,
  CUE_WIN,
  CUE_WIPEOUT,
  FUEL_MAX,
  FUEL_MIN,
  FUEL_REFILL_EVERY,
  MATCH_END_DELAY,
  MATCH_END_LOCK,
  MAX_RIDERS,
  MODE_ATTRACT,
  MODE_LOCAL,
  PHASE_COUNTDOWN,
  PHASE_MATCH_END,
  PHASE_RACE,
  PHASE_ROUND_END,
  WIPEOUT_CUE_DELAY,
  PHASE_SETUP,
  POND_TOUR,
  REED_DANCER_RINGS,
  ROUND_END_ATTRACT,
  ROUND_END_STEPS,
  ROUND_SKIP_AFTER,
  ROW_POND,
  ROW_RIVALS,
  ROW_SKILL,
  ROW_TARGET,
  SETUP_ROW_COUNT,
  SPACE_HOG_CELLS,
  STAT_CUTS,
  STAT_ROUNDS,
  STAT_ROUNDS_WON,
  STAT_WIPEOUTS,
  TARGETS,
  TURN_QUEUE,
  aliveCount,
  arenaOf,
  award,
  countdownSteps,
  cue,
  nextRingIn,
  openSetup,
  raceSpeed,
  resultEvent,
  riderAt,
  ringsAt,
  scoreEvent,
  soloHuman,
  startMatch,
  startRound,
  stat,
  wakeLeft,
  type Rider,
  type WakeState,
} from './module-state.js';

const CONFIRM = IN_GO | IN_BOOST;
const STEER = IN_STEER_LEFT | IN_STEER_RIGHT;

/** Scratch, overwritten every step: each rider's input and the bits of it that are new this step, and each crossing's target cell and outcome. */
const inputOf = new Int32Array(MAX_RIDERS);
const freshOf = new Int32Array(MAX_RIDERS);
const targetOf = new Int32Array(MAX_RIDERS);
const causeOf = new Int32Array(MAX_RIDERS);
const killerOf = new Int32Array(MAX_RIDERS);
const turnOf = new Int32Array(MAX_RIDERS);

/** `GameModule.step`. */
export function stepWake(s: WakeState, inputs: readonly SeatInput<WakeInput>[]): void {
  inputOf.fill(0);
  freshOf.fill(0);
  for (const { player, input } of inputs) {
    if (!Number.isInteger(player) || player < 0 || player >= s.seats || !isWakeInput(input)) continue;
    inputOf[player] = inputOf[player]! | input;
  }
  // A press counts on the step it starts. A key that is still down does nothing more, and neither
  // does a guess that it is: rollback predicts a seat's next input by repeating its last one, and a
  // pause, a confirm or a boost must not fire again on every guessed step.
  let fresh = 0;
  let command = 0;
  for (let i = 0; i < s.seats; i++) {
    const v = inputOf[i]!;
    const now = v & ~s.r[i]!.prev & IN_KEYS;
    freshOf[i] = now;
    fresh |= now;
    // A card command rides on a click; of two clicks in one step the lower seat's counts.
    if ((now & IN_CLICK) !== 0 && command === 0) command = v & ~IN_KEYS;
  }
  stepPhase(s, fresh, command);
  for (let i = 0; i < s.seats; i++) s.r[i]!.prev = inputOf[i]! & IN_KEYS;
}

function stepPhase(s: WakeState, fresh: number, command: number): void {
  if (s.paused) {
    if ((fresh & (IN_PAUSE | CONFIRM | IN_CLICK)) !== 0) {
      s.paused = false;
      cue(s, CUE_RESUME);
    }
    return;
  }
  if ((fresh & IN_PAUSE) !== 0 && (s.phase === PHASE_COUNTDOWN || s.phase === PHASE_RACE || s.phase === PHASE_ROUND_END) && s.mode !== MODE_ATTRACT) {
    s.paused = true;
    cue(s, CUE_PAUSE);
    return;
  }
  switch (s.phase) {
    case PHASE_SETUP:
      stepSetup(s, fresh, setupCommand(command));
      break;
    case PHASE_COUNTDOWN:
      stepCountdown(s);
      break;
    case PHASE_RACE:
      stepRace(s);
      break;
    case PHASE_ROUND_END:
      stepRoundEnd(s, fresh);
      break;
    default:
      stepMatchEnd(s, fresh, endCommand(command));
      break;
  }
}

// ─── The setup card ──────────────────────────────────────────────────────────────────────────────

function stepSetup(s: WakeState, any: number, command: number): void {
  s.t++;
  const before = s.riders * 1000 + s.level * 100 + (s.pond + 1) * 10 + s.target;
  if (command >= SETUP_RIVALS && command < SETUP_SKILL) {
    setRivals(s, command - SETUP_RIVALS + 1);
    s.cursor = ROW_RIVALS;
  } else if (command >= SETUP_SKILL && command < SETUP_TOUR) {
    setLevel(s, command - SETUP_SKILL);
    s.cursor = ROW_SKILL;
  } else if (command === SETUP_TOUR) {
    s.pond = POND_TOUR;
    s.cursor = ROW_POND;
  } else if (command >= SETUP_POND && command < SETUP_TARGET) {
    if (command - SETUP_POND < ARENAS.length) s.pond = command - SETUP_POND;
    s.cursor = ROW_POND;
  } else if (command >= SETUP_TARGET && command < SETUP_START) {
    s.target = TARGETS[command - SETUP_TARGET] ?? s.target;
    s.cursor = ROW_TARGET;
  }
  if (command === SETUP_START || (any & CONFIRM) !== 0) {
    cue(s, CUE_CONFIRM);
    startMatch(s);
    return;
  }
  if ((any & IN_UP) !== 0 && s.cursor > 0) {
    s.cursor--;
    cue(s, CUE_MOVE);
  }
  if ((any & IN_DOWN) !== 0 && s.cursor < SETUP_ROW_COUNT - 1) {
    s.cursor++;
    cue(s, CUE_MOVE);
  }
  const turn = ((any & IN_RIGHT) !== 0 ? 1 : 0) - ((any & IN_LEFT) !== 0 ? 1 : 0);
  if (turn !== 0) {
    if (s.cursor === ROW_RIVALS) setRivals(s, clamp(s.riders - 1 + turn, minRivals(s), MAX_RIDERS - 1));
    else if (s.cursor === ROW_SKILL) setLevel(s, clamp(s.level + turn, 0, 2));
    else if (s.cursor === ROW_POND) s.pond = clamp(s.pond + turn, POND_TOUR, ARENAS.length - 1);
    else if (s.cursor === ROW_TARGET) s.target = TARGETS[clamp(TARGETS.indexOf(s.target) + turn, 0, TARGETS.length - 1)] ?? s.target;
  }
  if (before !== s.riders * 1000 + s.level * 100 + (s.pond + 1) * 10 + s.target) cue(s, CUE_TOGGLE);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Fewest rivals the seats allow (every seat rides). */
function minRivals(s: WakeState): number {
  return Math.max(1, s.seats - 1);
}

function setRivals(s: WakeState, rivals: number): void {
  s.riders = clamp(rivals, minRivals(s), MAX_RIDERS - 1) + 1;
}

/** The setup card's skill applies to every computer rider, seat bots included. */
function setLevel(s: WakeState, level: number): void {
  s.level = clamp(level, 0, 2);
  for (const r of s.r) if (!r.human) r.level = s.level;
}

// ─── Countdown, round end, match end ─────────────────────────────────────────────────────────────

function stepCountdown(s: WakeState): void {
  if (s.mode !== MODE_ATTRACT && s.t % COUNT_BEAT === 0) cue(s, CUE_COUNT);
  s.t++;
  if (s.t >= countdownSteps(s)) {
    s.phase = PHASE_RACE;
    s.t = 0;
    cue(s, CUE_GO);
  }
}

function stepRoundEnd(s: WakeState, any: number): void {
  s.t++;
  splashes(s, s.roundStep + s.t);
  if (s.matchWinner >= 0) {
    if (s.t >= MATCH_END_DELAY) endMatch(s);
    return;
  }
  const wait = s.mode === MODE_ATTRACT ? ROUND_END_ATTRACT : ROUND_END_STEPS;
  if (s.t >= wait || (s.t >= ROUND_SKIP_AFTER && (any & (CONFIRM | IN_CLICK)) !== 0)) startRound(s);
}

function endMatch(s: WakeState): void {
  s.phase = PHASE_MATCH_END;
  s.t = 0;
  s.cursor = 0;
  s.matches++;
  resultEvent(s, s.matchWinner);
  const me = soloHuman(s);
  cue(s, me >= 0 && me !== s.matchWinner ? CUE_LOSE : CUE_WIN);
  if (me >= 0 && me === s.matchWinner) {
    let others = 0;
    for (let i = 0; i < s.riders; i++) if (i !== me) others += s.r[i]!.points;
    if (others === 0) award(s, ACH_CLEAN_SWEEP);
  }
}

function stepMatchEnd(s: WakeState, any: number, command: number): void {
  s.t++;
  if (s.mode === MODE_ATTRACT) {
    if (s.t >= ATTRACT_REMATCH) startMatch(s);
    return;
  }
  const canSetup = s.mode === MODE_LOCAL;
  if (canSetup && (any & (IN_LEFT | IN_RIGHT | IN_UP | IN_DOWN)) !== 0) {
    const next = (any & (IN_RIGHT | IN_DOWN)) !== 0 ? 1 : 0;
    if (next !== s.cursor) cue(s, CUE_MOVE);
    s.cursor = next;
  }
  if (s.t < MATCH_END_LOCK) return;
  const choice = command === END_AGAIN ? 0 : command === END_SETUP && canSetup ? 1 : (any & CONFIRM) !== 0 ? s.cursor : -1;
  if (choice === 0) {
    cue(s, CUE_CONFIRM);
    startMatch(s);
  } else if (choice === 1 && canSetup) {
    cue(s, CUE_CONFIRM);
    openSetup(s);
  }
}

// ─── The race ────────────────────────────────────────────────────────────────────────────────────

function stepRace(s: WakeState): void {
  // Computer riders beyond the seats choose with the state's own stream, in rider order.
  if (s.riders > s.seats) {
    const rng = createRng(s.rng);
    for (let i = s.seats; i < s.riders; i++) freshOf[i] = inputOf[i] = decide(s, i, s.r[i]!.level, rng);
  }
  for (let i = 0; i < s.riders; i++) {
    const r = s.r[i]!;
    if (!r.alive) continue;
    const now = freshOf[i]!;
    if ((inputOf[i]! & IN_REL) !== 0) {
      // Relative steering: one turn per press, from the heading the rider will have by then.
      if ((now & STEER) !== 0) queueTurn(r, (lastHeading(r) + ((now & IN_STEER_LEFT) !== 0 ? 3 : 1)) & 3);
    } else {
      for (let d = 0; d < 4; d++) if ((now & DIR_BIT[d]!) !== 0) queueTurn(r, d);
    }
    if ((now & IN_BOOST) !== 0 && !r.spent && r.fuel > 0) r.burst = BOOST_BURST;
  }
  // Fast-forward is fixed for the step: every sub-step uses the inputs above.
  const reps = raceSpeed(s);
  for (let k = 0; k < reps && s.phase === PHASE_RACE; k++) raceTick(s);
}

/** The heading the next queued turn starts from. */
function lastHeading(r: Rider): number {
  return r.qn === 0 ? r.dir : r.qn === 1 ? r.q0 : r.q1;
}

/** Queues a turn to heading `d`, unless it is the way the rider will already be going, or straight back. */
function queueTurn(r: Rider, d: number): void {
  const from = lastHeading(r);
  if (d === from || d === ((from + 2) & 3) || r.qn >= TURN_QUEUE) return;
  if (r.qn === 0) r.q0 = d;
  else r.q1 = d;
  r.qn++;
}

function raceTick(s: WakeState): void {
  const arena = arenaOf(s);
  s.roundStep++;
  s.t++;
  splashes(s, s.roundStep);

  // Reeds: a rustle before each ring, then the ring closes over whoever is in it.
  if (nextRingIn(s) === CLOSE_WARN) cue(s, CUE_RUSTLE);
  const rings = ringsAt(s, arena, s.roundStep);
  if (rings !== s.rings) {
    s.rings = rings;
    cue(s, CUE_REEDS);
    for (let i = 0; i < s.riders; i++) {
      const r = s.r[i]!;
      if (r.alive && arena.edge[cellIndex(r.x, r.y)]! < rings * 2) wipe(s, i, CAUSE_REEDS, -1);
    }
    if (aliveCount(s) <= 1) {
      endRound(s);
      return;
    }
  }

  // Boost and motion. A rider whose way through its cell is complete crosses into the next one.
  let crossing = 0;
  for (let i = 0; i < s.riders; i++) {
    const r = s.r[i]!;
    targetOf[i] = -1;
    causeOf[i] = 0;
    killerOf[i] = -1;
    if (!r.alive) continue;
    const boosting = !r.spent && r.fuel > 0 && (r.burst > 0 || (inputOf[i]! & IN_HOLD) !== 0);
    if (boosting) {
      if (!r.boosting) cue(s, CUE_BOOST, r.x);
      r.fuel--;
      if (r.burst > 0) r.burst--;
      r.refill = 0;
      if (r.fuel === 0) {
        r.spent = true;
        r.burst = 0;
      }
    } else {
      r.burst = 0;
      if (r.fuel < FUEL_MAX && ++r.refill >= FUEL_REFILL_EVERY) {
        r.refill = 0;
        r.fuel++;
      }
      if (r.spent && r.fuel >= FUEL_MIN) r.spent = false;
    }
    r.boosting = boosting;
    r.progress = (r.progress + (boosting ? BOOST_SPEED : BASE_SPEED)) | 0;
    if (r.progress < FIXED_ONE) continue;

    crossing++;
    const d = r.qn > 0 ? r.q0 : r.dir;
    turnOf[i] = d;
    const x = r.x + DX[d]!;
    const y = r.y + DY[d]!;
    if (x < 0 || y < 0 || x >= GRID_W || y >= GRID_H) {
      causeOf[i] = CAUSE_BANK;
      continue;
    }
    const c = cellIndex(x, y);
    targetOf[i] = c;
    if (arena.rock[c] !== 0) causeOf[i] = CAUSE_BANK;
    else if (arena.edge[c]! < s.rings * 2) causeOf[i] = CAUSE_REEDS;
    else if (wakeLeft(s, c) > 0) {
      causeOf[i] = CAUSE_WAKE;
      killerOf[i] = s.owner[c]! - 1;
    } else {
      const other = riderAt(s, x, y, i);
      if (other >= 0) {
        causeOf[i] = CAUSE_RIDER;
        killerOf[i] = other;
      }
    }
  }
  if (crossing === 0) return;

  // Two riders after the same open cell throw each other.
  for (let i = 0; i < s.riders; i++) {
    if (targetOf[i]! < 0 || causeOf[i] !== 0) continue;
    for (let j = i + 1; j < s.riders; j++) {
      if (targetOf[j] !== targetOf[i] || (causeOf[j] !== 0 && causeOf[j] !== CAUSE_RIDER)) continue;
      causeOf[i] = CAUSE_RIDER;
      killerOf[i] = j;
      causeOf[j] = CAUSE_RIDER;
      killerOf[j] = i;
    }
  }

  for (let i = 0; i < s.riders; i++) {
    const r = s.r[i]!;
    if (!r.alive || r.progress < FIXED_ONE) continue;
    if (causeOf[i] !== 0) {
      wipe(s, i, causeOf[i]!, killerOf[i]!);
      continue;
    }
    // Across: the turn is taken, the cell left behind becomes wake.
    if (r.qn > 0) {
      r.q0 = r.q1;
      r.qn--;
    }
    r.dir = turnOf[i]!;
    const left = cellIndex(r.x, r.y);
    s.owner[left] = i + 1;
    s.laid[left] = s.roundStep;
    r.px = r.x;
    r.py = r.y;
    r.x += DX[r.dir]!;
    r.y += DY[r.dir]!;
    r.progress = (r.progress - FIXED_ONE) | 0;
    r.cells++;
    if (r.cells === SPACE_HOG_CELLS && i === soloHuman(s)) award(s, ACH_SPACE_HOG);
  }

  if (aliveCount(s) <= 1) endRound(s);
}

/** The splash of every rider thrown WIPEOUT_CUE_DELAY steps before round step `at` (see that constant). */
function splashes(s: WakeState, at: number): void {
  for (let i = 0; i < s.riders; i++) {
    const r = s.r[i]!;
    if (!r.alive && r.outAt >= 0 && r.outAt + WIPEOUT_CUE_DELAY === at) cue(s, CUE_WIPEOUT, r.x);
  }
}

/** Throws rider `i` off: it is out for the round, and its place turns to foam that fades like any wake. */
function wipe(s: WakeState, i: number, cause: number, killer: number): void {
  const r = s.r[i]!;
  if (!r.alive) return;
  r.alive = false;
  r.outAt = s.roundStep;
  r.cause = cause;
  r.killer = killer;
  r.progress = FIXED_ONE;
  r.boosting = false;
  r.burst = 0;
  r.qn = 0;
  const c = cellIndex(r.x, r.y);
  s.owner[c] = i + 1;
  s.laid[c] = s.roundStep;
  const me = soloHuman(s);
  if (i === me) stat(s, STAT_WIPEOUTS, 1);
  if (cause === CAUSE_WAKE && killer >= 0 && killer !== i) {
    const k = s.r[killer]!;
    k.cuts++;
    if (killer === me) {
      stat(s, STAT_CUTS, 1);
      if (k.cuts === 2) award(s, ACH_DOUBLE_CUT);
    }
  }
}

/** The round is decided: the rider still afloat takes it (nobody, if the last ones went together). */
function endRound(s: WakeState): void {
  let winner = -1;
  for (let i = 0; i < s.riders; i++) if (s.r[i]!.alive) winner = i;
  s.roundWinner = winner;
  s.phase = PHASE_ROUND_END;
  s.t = 0;
  const me = soloHuman(s);
  stat(s, STAT_ROUNDS, 1);
  if (winner < 0) {
    s.draws++;
    cue(s, CUE_ROUND);
    return;
  }
  const w = s.r[winner]!;
  w.points++;
  w.boosting = false;
  scoreEvent(s, winner, w.points);
  if (winner === me) {
    stat(s, STAT_ROUNDS_WON, 1);
    if (s.rings >= REED_DANCER_RINGS) award(s, ACH_REED_DANCER);
  }
  if (w.points >= s.target) s.matchWinner = winner;
  else cue(s, CUE_ROUND);
}
