/**
 * The rules of a wave: the rocket, its gun, shield and blast, the flock, and everything that falls.
 *
 * Only `+ - * /`, `Math.sqrt` and the engine's sine table touch the state, so a run plays bit for bit
 * the same on every JavaScript engine. Every list is capped (tuning.ts MAX).
 */

import type { CueId, Rng } from '../../engine/contracts/index.js';
import { fixedSin } from '../../engine/contracts/index.js';
import { stepBoss } from './bosses.js';
import { CUE } from './module-cues.js';
import { Bit, burst, popup, ring } from './module-fx.js';
import {
  BLAST_BASE,
  BLAST_DAMAGE,
  BLAST_HW,
  BLAST_HW_PER_CHARGE,
  BLAST_PER_CHARGE,
  CHARGE_BOLT,
  CHARGE_MAX,
  CHARGE_MIN,
  CHARGE_SWEEP,
  COL_GAP,
  EDGE,
  ENTER_STEPS,
  FLOCK_TOP,
  FORK_X,
  GUN_STEPS,
  GUN_STEPS_UP,
  KINDS,
  MAX,
  PERFECT_STEPS,
  ROW_GAP,
  SAFE_STEPS,
  SHIELD_R,
  SHIELD_R_UP,
  SHIELD_STEPS,
  SHIELD_STEPS_UP,
  SHIELD_WAIT,
  SHIP_HH,
  SHIP_HW,
  SHIP_SPEED,
  SHIP_Y,
  SHOT_SPEED,
  SLOW_STEPS,
  SWEEP_BURN,
  SWEEP_HW,
  SWEEP_WARN,
  WATER_Y,
  WORLD_W,
  boltSpeed,
  fireEvery,
  isBoss,
  multOf,
  hullOf,
  sinkSpeed,
  volleySize,
} from './tuning.js';
import { Kind, Mode, type BeamState, type Bolt, type Foe, type Sweep } from './types.js';
import { Up } from './upgrades.js';
import { bossOf, flockOf, isBossWave } from './waves.js';

/** The sine of an angle in 4096ths of a turn, the same on every engine. */
export const sin = (a: number): number => fixedSin(Math.trunc(a) & 4095) / 65536;
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

export function cue(state: BeamState, id: CueId, x = state.x, more: { readonly pitch?: number; readonly volume?: number } = {}): void {
  state.events.push({ type: 'cue', cue: id, pan: Math.round(clamp((x / WORLD_W) * 2 - 1, -1, 1) * 80) / 100, ...more });
}

// ─── What the upgrades change ────────────────────────────────────────────────────────────────────

export const shieldSteps = (s: BeamState): number => SHIELD_STEPS + SHIELD_STEPS_UP * s.ups[Up.Long]!;
export const shieldRadius = (s: BeamState): number => SHIELD_R + SHIELD_R_UP * s.ups[Up.Wide]!;
export const gunSteps = (s: BeamState): number => GUN_STEPS - GUN_STEPS_UP * s.ups[Up.Quick]!;
/** Half width of a blast of this charge. */
export const blastHalf = (power: number): number => BLAST_HW + BLAST_HW_PER_CHARGE * power;
/** The columns a blast burns: the middle one, and the forks. */
export function blastColumns(s: BeamState): { readonly x: number; readonly hw: number; readonly damage: number }[] {
  const hw = blastHalf(s.blastPower);
  const out = [{ x: s.x, hw, damage: BLAST_DAMAGE }];
  const fork = s.ups[Up.Fork]!;
  if (fork > 0) {
    const side = hw * (0.35 + 0.2 * fork);
    for (const dx of [-FORK_X, FORK_X]) out.push({ x: s.x + dx, hw: side, damage: BLAST_DAMAGE * 0.4 * fork });
  }
  return out;
}

// ─── A wave begins ───────────────────────────────────────────────────────────────────────────────

function addFoe(state: BeamState, k: number, x: number, y: number, mode: number, hx: number, hy: number): Foe | undefined {
  if (state.foes.length >= MAX.foes) return undefined;
  const hp = hullOf(k, state.wave);
  const foe: Foe = { id: state.nextId++, k, x, y, hp, max: hp, hx, hy, mode, t: 0, fx: x, fy: y, cd: 0, hit: 0 };
  state.foes.push(foe);
  return foe;
}

export function beginWave(state: BeamState, rng: Rng): void {
  state.waveT = 0;
  state.sink = 0;
  state.waveHit = false;
  state.bolts.length = 0;
  state.sweeps.length = 0;
  state.shots.length = 0;
  const w = state.wave;
  state.fireT = ENTER_STEPS + 50;
  if (isBossWave(w)) {
    const k = bossOf(w);
    addFoe(state, k, WORLD_W / 2, -14, Mode.Enter, 0, 9);
  } else {
    for (const p of flockOf(w, rng)) {
      const side = (p.row & 1) === 0 ? -1 : 1;
      const foe = addFoe(state, p.k, WORLD_W / 2 + side * (100 + Math.abs(p.col) * 6), 8 + p.row * 5, Mode.Enter, p.col * COL_GAP, p.row * ROW_GAP);
      // They come in one after the other.
      if (foe !== undefined) foe.t = -Math.round((p.col + 5) * 3 + p.row * 14);
    }
  }
  state.waveSize = state.foes.length;
}

// ─── The rocket ──────────────────────────────────────────────────────────────────────────────────

export function raiseShield(state: BeamState): void {
  if (state.shield > 0 || state.shieldWait > 0 || state.blast > 0) return;
  state.shield = shieldSteps(state);
  state.shieldAge = 0;
  cue(state, CUE.shield);
}

export function fireBlast(state: BeamState): void {
  if (state.blast > 0) return;
  if (state.charge < CHARGE_MIN) {
    cue(state, CUE.empty);
    return;
  }
  state.blastPower = state.charge;
  state.blastLen = Math.round(BLAST_BASE + BLAST_PER_CHARGE * state.charge);
  state.blast = state.blastLen;
  state.blastKills = 0;
  state.charge = 0;
  state.shield = 0;
  state.shake = 10;
  ring(state, state.x, WATER_Y, Bit.Splash);
  cue(state, CUE.blast, state.x, { volume: 0.6 + state.blastPower / 250 });
}

function hurt(state: BeamState, rng: Rng): void {
  if (state.safe > 0) return;
  state.hull--;
  state.safe = SAFE_STEPS;
  state.combo = 0;
  state.waveHit = true;
  state.shake = 14;
  // Room to breathe: what was about to land goes out.
  state.bolts = state.bolts.filter((b) => b.y < SHIP_Y - 30);
  burst(state, rng, state.x, SHIP_Y, 14, [Bit.Ember, Bit.Ember, Bit.Spark], 0.9);
  ring(state, state.x, SHIP_Y, Bit.Ember);
  cue(state, CUE.hurt);
}

export function stepShip(state: BeamState, move: number, fx: Rng): void {
  const before = state.x;
  if (move !== 0) {
    state.goal = -1;
    state.x += move * SHIP_SPEED;
  } else if (state.goal >= 0) {
    const d = state.goal - state.x;
    const step = SHIP_SPEED * 1.25;
    state.x = Math.abs(d) <= step ? state.goal : state.x + (d > 0 ? step : -step);
    if (state.x === state.goal) state.goal = -1;
  }
  state.x = clamp(state.x, EDGE, WORLD_W - EDGE);
  state.lean = state.x > before ? 1 : state.x < before ? -1 : 0;
  if (state.safe > 0) state.safe--;

  if (state.shield > 0) {
    state.shieldAge++;
    if (--state.shield === 0) state.shieldWait = SHIELD_WAIT;
  } else if (state.shieldWait > 0) state.shieldWait--;

  if (state.blast > 0) {
    if (--state.blast === 0) {
      if (state.blastKills >= 6) state.events.push({ type: 'stat', key: 'big-throws', delta: 1 });
      state.blastPower = 0;
    } else if ((state.blast & 1) === 0) burst(state, fx, state.x, SHIP_Y - 4, 1, [Bit.Spark], 0.7);
  }

  // The gun: silent behind the shield and during a blast.
  if (state.gunT > 0) state.gunT--;
  if (state.gunT === 0 && state.shield === 0 && state.blast === 0) {
    state.gunT = gunSteps(state);
    state.gunN++;
    const barrels = 1 + state.ups[Up.Twin]!;
    for (let i = 0; i < barrels; i++) shoot(state, state.x + (i - (barrels - 1) / 2) * 3.4, 0);
    if ((state.gunN & 1) === 0) for (const dx of wingmates(state)) shoot(state, state.x + dx, 0);
    if (state.gunN % 3 === 0) cue(state, CUE.shot, state.x, { volume: 0.25 });
  }
}

/** Where the ducklings fly, beside the rocket. */
export function wingmates(state: BeamState): readonly number[] {
  const n = state.ups[Up.Ducklings]!;
  return n === 0 ? [] : n === 1 ? [-12] : [-12, 12];
}

function shoot(state: BeamState, x: number, vx: number): void {
  if (state.shots.length < MAX.shots) state.shots.push({ x, y: SHIP_Y - 5, vx });
}

// ─── What falls ──────────────────────────────────────────────────────────────────────────────────

export function addBolt(state: BeamState, x: number, y: number, vx: number, vy: number, thorn = false): void {
  if (state.bolts.length < MAX.bolts) state.bolts.push({ x, y, vx, vy, thorn });
}

/** A bolt from (`x`, `y`) towards the rocket, turned aside by `off` (a share of its speed). */
export function aimBolt(state: BeamState, x: number, y: number, speed: number, off = 0, thorn = false): void {
  const dx = state.x - x;
  const dy = Math.max(12, SHIP_Y - y);
  const len = Math.sqrt(dx * dx + dy * dy);
  addBolt(state, x, y, (dx / len) * speed + off * speed, (dy / len) * speed, thorn);
}

/** Announces a long beam from `foe`; its foot starts at `from` and walks to `to`. */
export function addSweep(state: BeamState, foe: Foe, from: number, to: number): void {
  if (state.sweeps.length >= MAX.sweeps) return;
  state.sweeps.push({ id: foe.id, ox: foe.x, oy: foe.y, bx: from, v: (to - from) / SWEEP_BURN, t: 0, held: false });
  cue(state, CUE.warn, foe.x);
}

/** Where a long beam crosses height `y`. */
export const sweepAt = (s: Pick<Sweep, 'ox' | 'oy' | 'bx'>, y: number): number => s.ox + ((s.bx - s.ox) * (y - s.oy)) / Math.max(1, WATER_Y - s.oy);

function gain(state: BeamState, charge: number): void {
  const before = state.charge;
  state.charge = Math.min(CHARGE_MAX, state.charge + charge * (1 + 0.25 * state.ups[Up.Battery]!));
  if (before < CHARGE_MAX && state.charge >= CHARGE_MAX) cue(state, CUE.full);
}

function catchBolt(state: BeamState, b: Bolt, fx: Rng): void {
  const perfect = state.shieldAge <= PERFECT_STEPS;
  gain(state, CHARGE_BOLT * (perfect ? 2 : 1));
  state.catches++;
  state.combo++;
  score(state, perfect ? 10 : 3);
  state.events.push({ type: 'stat', key: 'catches', delta: 1 });
  burst(state, fx, b.x, b.y, perfect ? 6 : 3, [Bit.Spark], 0.8);
  if (perfect) {
    state.perfects++;
    state.slow = SLOW_STEPS;
    ring(state, state.x, SHIP_Y - 2, Bit.Spark);
    popup(state, state.x, SHIP_Y - 14, 'Perfect');
    state.events.push({ type: 'stat', key: 'perfects', delta: 1 });
    cue(state, CUE.perfect, b.x, { pitch: Math.min(12, state.combo % 13) });
  } else cue(state, CUE.catch, b.x, { pitch: Math.min(12, state.combo % 13), volume: 0.7 });
}

export function stepBolts(state: BeamState, fx: Rng): void {
  const r = shieldRadius(state);
  const columns = state.blast > 0 ? blastColumns(state) : [];
  let hit = false;
  let n = 0;
  for (const b of state.bolts) {
    b.x += b.vx;
    b.y += b.vy;
    if (b.x < -3 || b.x > WORLD_W + 3 || b.y < -20) continue;
    if (columns.some((c) => Math.abs(b.x - c.x) <= c.hw + 1 && b.y < SHIP_Y)) {
      burst(state, fx, b.x, b.y, 1, [Bit.Spark], 0.4);
      continue;
    }
    const dx = b.x - state.x;
    const dy = b.y - SHIP_Y;
    if (state.shield > 0 && !b.thorn && dx * dx + dy * dy <= r * r) {
      catchBolt(state, b, fx);
      continue;
    }
    if (state.safe === 0 && state.blast === 0 && !hit && Math.abs(dx) <= SHIP_HW && Math.abs(dy) <= SHIP_HH) {
      hit = true;
      continue;
    }
    if (b.y >= WATER_Y) {
      if (b.x >= 0 && b.x <= WORLD_W) ring(state, b.x, WATER_Y, Bit.Splash);
      continue;
    }
    state.bolts[n++] = b;
  }
  state.bolts.length = n;
  if (hit) hurt(state, fx);
}

export function stepSweeps(state: BeamState, fx: Rng): void {
  let n = 0;
  for (const s of state.sweeps) {
    const owner = state.foes.find((f) => f.id === s.id);
    if (owner === undefined || ++s.t >= SWEEP_WARN + SWEEP_BURN) continue;
    s.ox = owner.x;
    s.oy = owner.y + KINDS[owner.k]!.hh;
    s.held = false;
    if (s.t >= SWEEP_WARN) {
      if (s.t === SWEEP_WARN) cue(state, CUE.sweep, s.bx);
      s.bx += s.v;
      const near = Math.abs(sweepAt(s, SHIP_Y - 3) - state.x);
      if (state.shield > 0 && near <= shieldRadius(state)) {
        s.held = true;
        gain(state, CHARGE_SWEEP);
        if ((s.t & 3) === 0) burst(state, fx, state.x, SHIP_Y - 7, 1, [Bit.Spark], 0.8);
      } else if (near <= SWEEP_HW + SHIP_HW && state.blast === 0 && state.safe === 0) {
        s.held = true;
        hurt(state, fx);
      }
      if (!s.held && s.t % 9 === 0) ring(state, s.bx, WATER_Y, Bit.Splash);
    }
    state.sweeps[n++] = s;
  }
  state.sweeps.length = n;
}

// ─── The flock ───────────────────────────────────────────────────────────────────────────────────

function score(state: BeamState, points: number): number {
  const got = points * multOf(state.combo);
  state.score += got;
  state.events.push({ type: 'score', player: 0, score: state.score });
  if (!state.newBest && state.best > 0 && state.score > state.best) {
    state.newBest = true;
    state.events.push({ type: 'best', player: 0, score: state.score, previous: state.best });
    popup(state, state.x, SHIP_Y - 20, 'New best');
    cue(state, CUE.best);
  }
  return got;
}

/** Takes `damage` off a ship; true when that was its last. */
export function strike(state: BeamState, foe: Foe, damage: number, byBlast: boolean, fx: Rng): boolean {
  if (foe.hp <= 0) return false;
  foe.hp -= damage;
  foe.hit = 4;
  if (foe.hp > 0) return false;
  foe.hp = 0;
  const spec = KINDS[foe.k]!;
  state.kills++;
  state.combo++;
  if (byBlast) state.blastKills++;
  const got = score(state, spec.pays);
  state.events.push({ type: 'stat', key: 'ships', delta: 1 });
  if (isBoss(foe.k)) {
    state.bosses++;
    state.shake = 24;
    state.bolts.length = 0;
    // Its launched kites go down with it.
    for (const f of state.foes) if (f !== foe) f.hp = 0;
    state.events.push({ type: 'stat', key: 'bosses', delta: 1 });
    for (let i = 0; i < 5; i++) burst(state, fx, foe.x + (i - 2) * 7, foe.y + ((i * 5) % 7) - 3, 13, [Bit.FeatherDark, Bit.FeatherLight, Bit.Trinket, Bit.Ember], 1.3);
    ring(state, foe.x, foe.y, Bit.Trinket);
    popup(state, foe.x, foe.y, `+${got}`);
    cue(state, CUE.bossDown, foe.x);
    return true;
  }
  burst(state, fx, foe.x, foe.y, foe.k === Kind.Kite ? 6 : 10, [Bit.FeatherDark, Bit.FeatherLight, Bit.Trinket, Bit.Ember], 0.8);
  if (foe.k !== Kind.Kite) popup(state, foe.x, foe.y, `+${got}`);
  cue(state, CUE.pop, foe.x, { pitch: Math.min(12, state.combo % 13), volume: foe.k === Kind.Kite ? 0.6 : 0.9 });
  return true;
}

/** Whether the gun does nothing to this ship now: its mirrors are out. */
export const mirrored = (foe: Foe): boolean => foe.k === Kind.Mirror || (foe.k === Kind.MirrorCount && foe.cd > 0);

/** A flagship on its way in cannot be hurt yet. */
export const arriving = (foe: Pick<Foe, 'k' | 'mode'>): boolean => isBoss(foe.k) && foe.mode === Mode.Enter;

export function stepShots(state: BeamState, fx: Rng): void {
  let n = 0;
  for (const s of state.shots) {
    s.y -= SHOT_SPEED;
    s.x += s.vx;
    if (s.y < -4) continue;
    let gone = false;
    for (const f of state.foes) {
      const spec = KINDS[f.k]!;
      if (f.hp <= 0 || arriving(f) || Math.abs(s.x - f.x) > spec.hw + 0.6 || Math.abs(s.y - f.y) > spec.hh + 1) continue;
      gone = true;
      if (mirrored(f)) {
        // Every fourth shot comes back as a beam: something to catch, and to throw.
        burst(state, fx, s.x, s.y, 1, [Bit.Spark], 0.5);
        if (((state.gunN + f.id) & 3) === 0) addBolt(state, s.x, f.y + spec.hh + 1, 0, boltSpeed(state.wave) * 0.9);
      } else {
        burst(state, fx, s.x, s.y, 1, [Bit.Ember], 0.4);
        strike(state, f, 1, false, fx);
      }
      break;
    }
    if (!gone) state.shots[n++] = s;
  }
  state.shots.length = n;
}

export function stepBlast(state: BeamState, fx: Rng): void {
  if (state.blast <= 0) return;
  for (const c of blastColumns(state)) {
    for (const f of state.foes) {
      const spec = KINDS[f.k]!;
      if (f.hp > 0 && !arriving(f) && f.y < SHIP_Y && Math.abs(f.x - c.x) <= c.hw + spec.hw * 0.8) {
        strike(state, f, c.damage, true, fx);
        if ((state.blast & 3) === 0) burst(state, fx, f.x, f.y + spec.hh, 1, [Bit.Spark, Bit.Ember], 0.9);
      }
    }
  }
}

/** Where a ship's place in the flock is now: the flock sways as one, each column a little later. */
function home(state: BeamState, f: Foe): { x: number; y: number } {
  const t = state.time;
  const crowd = state.waveSize > 0 && Math.abs(f.hx) > 50 ? 7 : 11;
  return { x: WORLD_W / 2 + f.hx + crowd * sin(t * 11), y: FLOCK_TOP + f.hy + state.sink + 1.6 * sin(t * 30 + f.hx * 40) };
}

function splashDown(state: BeamState, f: Foe, fx: Rng): void {
  f.hp = 0;
  burst(state, fx, f.x, WATER_Y - 1, 8, [Bit.Splash], 0.9);
  ring(state, f.x, WATER_Y, Bit.Splash);
  popup(state, f.x, WATER_Y - 6, 'Splash!');
  hurt(state, fx);
}

export function stepFoes(state: BeamState, rng: Rng, fx: Rng): void {
  const live = state.foes.length;
  if (live > 0) {
    // The fewer are left, the faster they come.
    const alone = 1 - Math.min(1, live / Math.max(1, state.waveSize));
    if (state.waveT > ENTER_STEPS) state.sink += sinkSpeed(state.wave) * (1 + 1.6 * alone);
  }
  const speed = boltSpeed(state.wave);
  for (const f of [...state.foes]) {
    if (f.hit > 0) f.hit--;
    f.t++;
    if (f.hp <= 0) continue;
    const spec = KINDS[f.k]!;
    if (isBoss(f.k)) {
      stepBoss(state, f, rng);
      continue;
    }
    if (f.mode === Mode.Enter) {
      if (f.t < 0) continue;
      const u = Math.min(1, f.t / ENTER_STEPS);
      const e = 1 - (1 - u) * (1 - u) * (1 - u);
      const to = home(state, f);
      f.x = f.fx + (to.x - f.fx) * e;
      f.y = f.fy + (to.y - f.fy) * e + 16 * sin(u * 2048);
      if (u >= 1) {
        f.mode = Mode.Flock;
        f.t = 0;
        f.cd = 120 + rng.int(120);
      }
    } else if (f.mode === Mode.Flock) {
      const to = home(state, f);
      // A diver that went round comes back to its place from above.
      f.x += clamp(to.x - f.x, -2, 2);
      f.y += clamp(to.y - f.y, -1.2, 1.2);
      if (f.cd > 0) f.cd--;
      else if (f.k === Kind.Tinker) {
        const hurtOne = state.foes.find((o) => o !== f && o.hp > 0 && o.hp < o.max);
        f.cd = 70;
        if (hurtOne !== undefined) {
          hurtOne.hp = Math.min(hurtOne.max, hurtOne.hp + 1);
          ring(state, hurtOne.x, hurtOne.y, Bit.FeatherLight);
        }
      } else if (f.k === Kind.Nest) {
        f.cd = Math.max(150, 260 - state.wave * 4);
        addFoe(state, Kind.Kite, f.x, f.y + spec.hh, Mode.Loose, f.x < state.x ? 1 : -1, 0);
        cue(state, CUE.launch, f.x);
      }
    } else if (f.mode === Mode.Dive) {
      const side = f.fx < WORLD_W / 2 ? 1 : -1;
      f.y += 0.42 + 0.004 * f.t;
      f.x = clamp(f.fx + side * 26 * sin(f.t * 26), 5, WORLD_W - 5);
      if (f.t % 34 === 20 && f.y < SHIP_Y - 22) addBolt(state, f.x, f.y + spec.hh, 0, speed * 1.15, true);
      if (f.y > WATER_Y - 14) {
        // It pulls up over the water and comes round again.
        f.mode = Mode.Flock;
        f.y = -8;
        f.cd = 240;
        f.t = 0;
      }
    } else {
      f.y += 0.2 + state.wave * 0.004;
      f.x = clamp(f.x + f.hx * 0.5 * sin(f.t * 24 + 1024), 5, WORLD_W - 5);
      if (f.t % 110 === 60 && f.y < SHIP_Y - 24) addBolt(state, f.x, f.y + spec.hh, 0, speed);
    }
    if (f.y + spec.hh >= WATER_Y) {
      splashDown(state, f, fx);
      continue;
    }
    // Flying into the rocket hurts both; a shield or a blast hurts only the ship.
    if (Math.abs(f.x - state.x) <= spec.hw + SHIP_HW && Math.abs(f.y - SHIP_Y) <= spec.hh + SHIP_HH) {
      if (state.shield === 0 && state.blast === 0) hurt(state, fx);
      strike(state, f, 99, false, fx);
    }
  }
  volley(state, rng, speed);
  let n = 0;
  for (const f of state.foes) if (f.hp > 0) state.foes[n++] = f;
  state.foes.length = n;
}

/** Now and then a few ships of the flock do what their kind does. */
function volley(state: BeamState, rng: Rng, speed: number): void {
  if (--state.fireT > 0) return;
  const every = fireEvery(state.wave);
  state.fireT = every + rng.int(Math.max(1, every >> 1));
  const ready = state.foes.filter((f) => f.hp > 0 && !isBoss(f.k) && f.mode === Mode.Flock && f.k !== Kind.Tinker && f.k !== Kind.Nest && f.y > 0);
  rng.shuffle(ready);
  for (const f of ready.slice(0, volleySize(state.wave))) fire(state, f, rng, speed);
}

function fire(state: BeamState, f: Foe, rng: Rng, speed: number): void {
  const y = f.y + KINDS[f.k]!.hh;
  switch (f.k) {
    case Kind.Lantern:
      if (rng.chance(0.4) && state.sweeps.length < 1 + Math.floor(state.wave / 8)) {
        const left = rng.chance(0.5);
        addSweep(state, f, clamp(state.x + (left ? -34 : 34), 4, WORLD_W - 4), clamp(state.x + (left ? 34 : -34), 4, WORLD_W - 4));
      } else for (const off of [-0.16, 0, 0.16]) aimBolt(state, f.x, y, speed, off);
      break;
    case Kind.Diver:
      if (f.cd === 0) {
        f.mode = Mode.Dive;
        f.t = 0;
        f.fx = f.x;
        f.cd = 240;
        cue(state, CUE.dive, f.x);
      } else addBolt(state, f.x, y, 0, speed);
      break;
    case Kind.Mirror:
      addBolt(state, f.x - 5, y, -0.05, speed);
      addBolt(state, f.x + 5, y, 0.05, speed);
      break;
    default:
      if (rng.chance(0.35)) aimBolt(state, f.x, y, speed);
      else addBolt(state, f.x, y, 0, speed);
  }
  cue(state, CUE.beam, f.x, { volume: 0.4 });
}
