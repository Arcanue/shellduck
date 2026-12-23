/**
 * A pilot that plays the waterworks the way a person on a terminal without key-release events
 * does: by looking at the screen and tapping one key at a time. Only tests import this.
 *
 * It reads nothing but the HUD text of `dev-play.ts --debug` (where the duck stands and looks, the
 * nearest pest in sight and whether the crosshair is on it) and answers with key taps of the latch
 * scheme: W walks on, X stops, S backs up, A and D sidestep, the arrows turn a step, J and L aim by
 * a hair, Space fires, E uses, 1 and 2 pick the blaster. It carries the Crumb Popper and takes the
 * Squirt Cannon out for a Snapjaw at arm's length.
 *
 * It plays the way the level asks to be played on such a terminal: it does not walk into the
 * Settling Basin, where two Herons throw from both ends; it shows itself at the mouth, backs into
 * the Sluice Run and meets what comes running where it can only come from the front.
 *
 * The pty harness test drives the real program with it. The same pilot is first run against the
 * simulation directly, at reaction times from brisk to very slow, so a failure in the pty is a
 * failure of the program and not of the pilot's nerves.
 *
 * It is deliberately not the autopilot of bot.ts: that one reads the state and plays through
 * `FsInput`; this one proves the level can be finished through the screen and the keyboard.
 */

/** What the HUD says. Positions are tile coordinates; angles are 4096 to the turn, 0 = east, clockwise. */
export interface Hud {
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly hp: number;
  readonly weapon: 'popper' | 'cannon';
  readonly ammo: number;
  readonly valve: boolean;
  readonly pops: number;
  readonly total: number;
  /**
   * The nearest pest in sight: its kind, how far, where it is relative to the view (negative:
   * left), and whether the blaster in hand would hit it now.
   */
  readonly target: { readonly kind: PestKind; readonly dist: number; readonly bearing: number; readonly on: boolean } | null;
  readonly card: 'ready' | 'paused' | 'won' | 'lost' | null;
}

export type PestKind = 'gnatling' | 'snapjaw' | 'heron';
export type PilotKey = 'w' | 'x' | 's' | 'a' | 'd' | 'left' | 'right' | 'j' | 'l' | 'space' | 'e' | '1' | '2';
/** What to do now, in order: a key to tap, or a number of milliseconds to let pass. */
export type PilotMove = PilotKey | number;

/** Reads the HUD out of a screen's text, or null when the debug HUD is not on it. */
export function parseHud(text: string): Hud | null {
  const pose = /@(\d+\.\d),(\d+\.\d) a(\d+)/.exec(text);
  // The bar's full blocks reach Terminal.app as blanks on a coloured ground.
  const hp = /FLUFF\s+(?:[^\s\d]+\s+)?(\d+)/.exec(text);
  const weapon = /(Crumb Popper|Squirt Cannon|Popper|Cannon)\s+(\d+)/.exec(text);
  const valve = /Valve (yes|no)/.exec(text);
  const pops = /Pops (\d+)\/(\d+)/.exec(text);
  if (pose === null || hp === null || weapon === null || valve === null || pops === null) return null;
  const t = /T (gnatling|snapjaw|heron) (\d+\.\d) (-?\d+) (on|off)/.exec(text);
  const card = text.includes('LEVEL CLEAR') ? 'won' : text.includes('SOAKED!') ? 'lost' : text.includes('PAUSED') ? 'paused' : /to start/.test(text) ? 'ready' : null;
  return {
    // The HUD floors to a tenth: the middle of that tenth is the better guess.
    x: Number(pose[1]) + 0.05,
    y: Number(pose[2]) + 0.05,
    angle: Number(pose[3]),
    hp: Number(hp[1]),
    weapon: weapon[1]!.includes('Cannon') ? 'cannon' : 'popper',
    ammo: Number(weapon[2]),
    valve: valve[1] === 'yes',
    pops: Number(pops[1]),
    total: Number(pops[2]),
    target: t === null ? null : { kind: t[1] as PestKind, dist: Number(t[2]), bearing: Number(t[3]), on: t[4] === 'on' },
    card,
  };
}

/** One thing to do on the way. */
export type Leg =
  /**
   * Walk to a point: through it (within `r` tiles, or past it) or, with `stop`, to a stand on it.
   * Any leg marked `hunt` is part of going after the Herons: left out when the fluff is low.
   */
  | { readonly go: readonly [number, number]; readonly r?: number; readonly stop?: boolean; readonly hunt?: boolean; readonly name?: string }
  /** Stand, face `angle` and press Use. */
  | { readonly use: number; readonly name: string }
  /** Stand and face `angle` (the nearest turn step to it). */
  | { readonly face: number; readonly hunt?: boolean; readonly name?: string }
  /**
   * Stand (facing `facing`, when given) until nothing has been fought for `hold` ms: let them come.
   * Over at once when `until` pests are popped.
   */
  | { readonly hold: number; readonly facing?: number; readonly until?: number; readonly hunt?: boolean; readonly name?: string }
  /**
   * Walk out to `lure` facing `facing`, be seen for a moment, and walk backwards to `den`: whatever
   * gives chase comes up the way between them, from the front. A biter at arm's length is fought
   * on the way; nothing else is. Skipped when `until` pests are popped.
   */
  | { readonly lure: readonly [number, number]; readonly den: readonly [number, number]; readonly facing: number; readonly until?: number; readonly name?: string }
  /** Sidestep: `times` taps of A (left) or D (right). A wall takes up what is too much. */
  | { readonly sidestep: 'a' | 'd'; readonly times: number; readonly hunt?: boolean; readonly name?: string };

const EAST = 0;
const SOUTH = 1024;
const WEST = 2048;
const NORTH = 3072;

/** Pests popped when only the two Herons are left (four before the gate, three biters in the Basin). */
const ALL_BUT_HERONS = 7;

/**
 * The whole level: the hall door, the loose reeds and the Reed Cache behind them (the secret), the
 * Pump Room past its Snapjaw, the Filter Vault and its valve wheel, the sluice gate, the Settling
 * Basin with its Herons, the outflow hatch. Every Use is made from a stand a little back from the
 * thing, on its axis, so being a third of a tile off does not matter.
 */
export const ROUTE: readonly Leg[] = Object.freeze([
  { go: [4.1, 6.5], stop: true, name: 'the hall door' },
  { use: EAST, name: 'open the hall door' },
  { go: [6.6, 6.5] },
  { go: [8.5, 5.9], stop: true, name: 'under the loose reeds' },
  { use: NORTH, name: 'part the loose reeds' },
  { go: [8.5, 4.5] },
  { go: [8.5, 2.7], stop: true, name: 'the Reed Cache (the secret)' },
  { go: [8.5, 4.5] },
  { go: [8.6, 6.4] },
  { go: [9.5, 7.4], name: 'bread' },
  { go: [11.4, 6.5] },
  { go: [13.1, 6.5], stop: true, name: 'the Pump Room door' },
  { use: EAST, name: 'open the Pump Room door' },
  { go: [15.6, 6.5] },
  { go: [15.6, 8.4] },
  { go: [16.5, 8.5], name: 'the Squirt Cannon' },
  { go: [20.6, 8.5] },
  { go: [20.6, 4.6] },
  { go: [21.2, 4.5], stop: true, name: 'the vault door' },
  { use: EAST, name: 'open the vault door' },
  { go: [23.6, 4.5] },
  { go: [25.5, 4.5], name: 'the valve wheel' },
  { go: [26.4, 5.4], name: 'bread' },
  { go: [25.2, 4.5] },
  { go: [23.9, 4.5], stop: true, name: 'the vault door, from inside' },
  { use: WEST, name: 'open the vault door again' },
  { go: [20.6, 4.5] },
  { go: [20.6, 8.5] },
  { go: [18.5, 9.1], stop: true, name: 'the sluice gate' },
  { use: SOUTH, name: 'turn the sluice gate' },
  // The Basin is the Herons' room, and three biters wait in it. Not in there: show a beak at the
  // mouth of the Sluice Run, back up the run to the gate, and meet what comes running in the run,
  // where it can only come from the front. Twice, for the Snapjaw on its round at the far wall.
  { go: [18.5, 11.5], stop: true, name: 'inside the Sluice Run' },
  { lure: [18.5, 13.3], den: [18.5, 10.7], facing: SOUTH, until: ALL_BUT_HERONS, name: 'show a beak at the mouth' },
  { hold: 4500, facing: SOUTH, until: ALL_BUT_HERONS, name: 'the Basin pests that come running' },
  { lure: [18.5, 13.3], den: [18.5, 10.7], facing: SOUTH, until: ALL_BUT_HERONS, name: 'show a beak again' },
  { hold: 4500, facing: SOUTH, until: ALL_BUT_HERONS, name: 'the Basin pests that come late' },
  // Then the Herons, one at a time: from the west wall of the run only the east one is in sight,
  // from the east wall only the west one. Eight tiles: that is what the aim keys are for.
  { go: [18.5, 12.6], stop: true, r: 0.14, hunt: true, name: 'near the mouth' },
  { face: SOUTH, hunt: true },
  { sidestep: 'd', times: 1, hunt: true, name: 'to the west wall' },
  { hold: 1200, hunt: true, name: 'the east Heron' },
  { sidestep: 'a', times: 2, hunt: true, name: 'to the east wall' },
  { hold: 1200, hunt: true, name: 'the west Heron' },
  { go: [18.6, 14.6] },
  { go: [19.4, 16.8] },
  { go: [19.5, 18.1], stop: true, name: 'the outflow hatch' },
  { use: SOUTH, name: 'leave by the hatch' },
]);

/** Pests further than this are left alone: they are not a danger yet. */
const ENGAGE = 10;
/** Below this much fluff a Heron is not worth standing still for: run for the hatch. */
const FLEE_HP = 50;
/**
 * The Squirt Cannon comes out for a Snapjaw this close (it stops a Snapjaw in its tracks; a Gnatling
 * pops from one crumb anyway), and goes away when its target is further than its reach.
 */
const CANNON_OUT = 3.0;
const CANNON_AWAY = 3.4;
/**
 * A biter this close is at arm's length: it is somewhere else by the time a reading of it is acted
 * on. The pilot turns further at once there, and fires into the turn instead of waiting to read
 * that the crosshair is on it.
 */
const ARMS_LENGTH = 1.6;
const MAX_TAPS_CLOSE = 10;
/** A biter this close ends a walk out to a lure point early. */
const LURE_ENOUGH = 3.5;
/**
 * Where the pilot tries to hold a pest that is dead ahead and still not under the crosshair (angle
 * units to the right of the view; one aim tap is 16): a doorway's corner is in the way of the line,
 * and a hair to one side clears it.
 */
const SWEEP: readonly number[] = [0, 16, -16, 32, -32];
/** A walk is steered when it points this far off its goal, and stopped to turn when this far off. */
const STEER = 44;
const STOP_AND_TURN = 300;
/** Turn taps a single decision may ask for, and the time a pending turn needs to pay out. */
const MAX_TAPS = 6;
const SETTLE_MS = 110;
/** Tiles a second at a walk, and the tiles a stop coasts. */
const WALK = 3.3;
const COAST = 0.17;

const signed = (units: number): number => {
  const a = ((units % 4096) + 4096) % 4096;
  return a > 2048 ? a - 4096 : a;
};
const units = (radians: number): number => Math.round((radians / (2 * Math.PI)) * 4096);
const radians = (angle: number): number => (angle / 4096) * 2 * Math.PI;

/**
 * Plays the route. Give it every HUD reading in turn with the time it was read (milliseconds on any
 * clock that only goes forward); it answers with what to do now.
 */
export class Pilot {
  private leg = 0;
  private walking = false;
  private still = 0;
  private lastX = -1;
  private lastY = -1;
  /** Tiles covered between two readings at a walk (how stale a reading may be). */
  private stride = 0.25;
  private lastPops = 0;
  private aimedAt: PestKind | null = null;
  private used = 0;
  private now = 0;
  /** When something was last fought, or the leg began. */
  private quietAt = 0;
  /** A lure leg: the beak has been shown, the way back is on. */
  private lured = false;
  /** Where in SWEEP the aim is being held. */
  private sweep = 0;
  /** Water in the Squirt Cannon when it was last in hand (-1: not found yet). */
  private water = -1;
  /** Blasters it has fired at a pest. */
  readonly fired = new Set<'popper' | 'cannon'>();
  /** Kinds of pest it has popped, and kinds it has had in its sights. */
  readonly popped = new Set<PestKind>();
  readonly met = new Set<PestKind>();
  /** What it did, for a failure message. */
  readonly log: string[] = [];
  /** The valve wheel was seen in the HUD. */
  valve = false;

  private readonly route: readonly Leg[];

  constructor(route: readonly Leg[] = ROUTE) {
    this.route = route;
  }

  /** The route has been walked to its end. */
  get done(): boolean {
    return this.leg >= this.route.length;
  }

  /** Where it is on the route, for messages. */
  get at(): string {
    const leg = this.route[this.leg];
    return leg === undefined ? 'the end' : `leg ${this.leg}${leg.name !== undefined ? ` (${leg.name})` : ''}`;
  }

  private note(hud: Hud, what: string): void {
    this.log.push(`@${hud.x.toFixed(1)},${hud.y.toFixed(1)} a${hud.angle} hp${hud.hp} ${what}`);
    if (this.log.length > 400) this.log.shift();
  }

  /** Turn taps towards `diff`, then the time the turn takes to arrive on the screen. */
  private turn(diff: number, most = MAX_TAPS): PilotMove[] {
    const n = Math.max(1, Math.min(most, Math.round(Math.abs(diff) / 64)));
    return [...Array.from({ length: n }, () => (diff < 0 ? 'left' : 'right') as PilotKey), SETTLE_MS];
  }

  private stop(): PilotMove[] {
    if (!this.walking) return [];
    this.walking = false;
    return ['x'];
  }

  private next(hud: Hud): void {
    const leg = this.route[this.leg];
    if (leg?.name !== undefined) this.note(hud, `done: ${leg.name}`);
    this.leg++;
    this.still = 0;
    this.used = 0;
    this.lured = false;
    this.quietAt = this.now;
  }

  /** What to do for this reading, in order. */
  decide(hud: Hud, now: number): PilotMove[] {
    this.now = now;
    if (hud.card === 'ready') {
      this.quietAt = now;
      return ['space', 200];
    }
    if (hud.card !== null) return [];
    if (hud.valve) this.valve = true;
    if (hud.pops > this.lastPops) {
      if (this.aimedAt !== null) this.popped.add(this.aimedAt);
      this.note(hud, `pop ${hud.pops}/${hud.total}${this.aimedAt !== null ? ` (${this.aimedAt})` : ''}`);
      this.lastPops = hud.pops;
      this.sweep = 0;
    }
    if (hud.weapon === 'cannon') this.water = hud.ammo;
    const step = this.lastX < 0 ? 0 : Math.hypot(hud.x - this.lastX, hud.y - this.lastY);
    const moved = step > 0.04;
    this.lastX = hud.x;
    this.lastY = hud.y;
    if (this.walking && moved) this.stride = Math.max(step, this.stride * 0.8);

    const leg = this.route[this.leg];
    const t = hud.target;
    if (t === null) this.sweep = 0;
    else this.met.add(t.kind);
    // A pest in reach comes first: stand and shoot. A Heron is left alone when the fluff is low,
    // and on a lure nothing is fought that is not at arm's length.
    const luring = leg !== undefined && 'lure' in leg;
    if (t !== null && t.dist <= ENGAGE && !(t.kind === 'heron' && hud.hp <= FLEE_HP) && (!luring || (t.kind !== 'heron' && t.dist <= ARMS_LENGTH))) return this.fight(hud, t);
    // Between fights the Popper is the one to carry: whatever comes next is seen from afar.
    if (hud.weapon === 'cannon') return ['1', 60];
    if (leg === undefined) return this.stop();
    // With little fluff left the Herons are not worth going after: on to the hatch.
    if ('hunt' in leg && leg.hunt === true && hud.hp <= FLEE_HP) {
      const moves = this.stop();
      this.next(hud);
      return moves;
    }

    if ('hold' in leg) {
      if (this.walking) return this.stop();
      // With little fluff left a Heron's sight is no place to stand and wait: on to the hatch.
      if (now - this.quietAt >= leg.hold || (leg.until !== undefined && hud.pops >= leg.until) || (t !== null && t.kind === 'heron' && hud.hp <= FLEE_HP)) {
        this.next(hud);
        return [];
      }
      if (leg.facing !== undefined && !moved) {
        const off = signed(leg.facing - hud.angle);
        if (Math.abs(off) > 48) return this.turn(off);
      }
      return [];
    }

    if ('lure' in leg) return this.lure(hud, leg, moved);

    if ('sidestep' in leg) {
      if (this.walking) return this.stop();
      this.next(hud);
      return Array.from({ length: leg.times }, () => [leg.sidestep, 330] as PilotMove[]).flat();
    }

    if ('face' in leg) {
      if (this.walking) return this.stop();
      const diff = signed(leg.face - hud.angle);
      if (Math.abs(diff) > 32) return this.turn(diff);
      this.next(hud);
      return [];
    }

    if ('use' in leg) {
      if (this.walking) return this.stop();
      const diff = signed(leg.use - hud.angle);
      if (Math.abs(diff) > 32) return this.turn(diff);
      if (moved) return [];
      // Twice, a moment apart: a door that was just closing does not open on the first.
      if (this.used < 2) {
        this.used++;
        if (this.used === 1) this.note(hud, `use: ${leg.name}`);
        return ['e', 120];
      }
      this.next(hud);
      return [];
    }

    const [gx, gy] = leg.go;
    const dx = gx - hud.x;
    const dy = gy - hud.y;
    const dist = Math.hypot(dx, dy);
    const diff = signed(units(Math.atan2(dy, dx)) - hud.angle);

    if (leg.stop === true) {
      // To a stand on the point: stop short by what a stale reading and the coast will add, then
      // close the rest in measured pulses, forwards or backwards.
      const r = leg.r ?? 0.3;
      if (this.walking) {
        if (dist <= this.stride + COAST + 0.1 || Math.abs(diff) > STOP_AND_TURN) return this.stop();
        return this.steer(hud, diff, moved);
      }
      if (moved) return [];
      if (dist <= r) {
        this.next(hud);
        return [];
      }
      const behind = Math.abs(diff) > 2048 - 260;
      if (dist <= 1.2 && behind) {
        // Overshot: back up rather than turn around.
        const off = signed(diff + 2048);
        if (Math.abs(off) > STEER && dist > 0.5) return this.turn(off);
        return ['s', Math.round(Math.max(40, ((dist - 0.1) / 2.4) * 1000 * 0.8)), 'x', 220];
      }
      if (Math.abs(diff) > STEER) return this.turn(diff);
      if (dist <= 1.2) return ['w', Math.round(Math.max(40, ((dist - COAST) / WALK) * 1000 * 0.8)), 'x', 220];
      this.walking = true;
      this.still = 0;
      return ['w'];
    }

    // Through the point: near it, or past it on the way from the last one.
    const r = leg.r ?? 0.45;
    if (dist <= r || (dist <= this.stride + 0.5 && Math.abs(diff) > 1024)) {
      this.next(hud);
      return [];
    }
    if (Math.abs(diff) > STOP_AND_TURN) return [...this.stop(), ...this.turn(diff)];
    if (!this.walking) {
      const moves: PilotMove[] = Math.abs(diff) > STEER ? this.turn(diff) : [];
      this.walking = true;
      this.still = 0;
      return [...moves, 'w'];
    }
    return this.steer(hud, diff, moved);
  }

  /** Stand and shoot at `t`: the right blaster, the crosshair on it, a crumb. */
  private fight(hud: Hud, t: NonNullable<Hud['target']>): PilotMove[] {
    this.still = 0;
    this.quietAt = this.now;
    const moves = this.stop();
    // The right blaster first: the Cannon reaches under four tiles.
    if (hud.weapon === 'cannon' && (t.dist > CANNON_AWAY || hud.ammo === 0)) return [...moves, '1', 60];
    if (hud.weapon === 'popper' && t.kind === 'snapjaw' && t.dist <= CANNON_OUT && this.water >= 5) return [...moves, '2', 60];
    // An empty pocket: crumbs come back in a moment.
    if (hud.ammo === 0) return moves;
    const shoot = (): void => {
      this.aimedAt = t.kind;
      this.fired.add(hud.weapon);
      moves.push('space');
    };
    if (t.on) {
      shoot();
      return moves;
    }
    const off = Math.abs(t.bearing);
    if (off > 40) {
      // Turn steps for the bulk of it.
      this.sweep = 0;
      const close = t.kind !== 'heron' && t.dist <= ARMS_LENGTH;
      moves.push(...this.turn(t.bearing, close ? MAX_TAPS_CLOSE : MAX_TAPS));
      if (close && off <= MAX_TAPS_CLOSE * 64 + 300) shoot();
      return moves;
    }
    // Aim taps (a quarter of a step each) for the rest. Dead ahead and still not under the
    // crosshair: something is in the way of the line; try a hair to each side, then a step out.
    let taps = Math.round((t.bearing - SWEEP[this.sweep]!) / 16);
    if (taps === 0) {
      this.sweep++;
      if (this.sweep >= SWEEP.length) {
        this.sweep = 0;
        this.note(hud, `no line to the ${t.kind}: a step out`);
        return [...moves, 'w', 80, 'x', 220];
      }
      taps = Math.round((t.bearing - SWEEP[this.sweep]!) / 16);
    }
    moves.push(...Array.from({ length: Math.min(4, Math.abs(taps)) }, () => (taps < 0 ? 'j' : 'l') as PilotKey), 70);
    return moves;
  }

  /** Out to the lure point, a moment in sight, and backwards to the den. */
  private lure(hud: Hud, leg: Extract<Leg, { lure: unknown }>, moved: boolean): PilotMove[] {
    if (!this.lured && leg.until !== undefined && hud.pops >= leg.until) {
      const moves = this.stop();
      this.next(hud);
      return moves;
    }
    const f = radians(leg.facing);
    const t = hud.target;
    if (!this.lured) {
      // How far the lure point still is, along the way the duck is to face.
      const out = (leg.lure[0] - hud.x) * Math.cos(f) + (leg.lure[1] - hud.y) * Math.sin(f);
      if (out <= this.stride + COAST || (t !== null && t.kind !== 'heron' && t.dist <= LURE_ENOUGH)) {
        this.lured = true;
        this.note(hud, 'seen: back up');
        const moves: PilotMove[] = this.walking ? ['x', 160] : [160];
        this.walking = false;
        return moves;
      }
      const diff = signed(units(Math.atan2(leg.lure[1] - hud.y, leg.lure[0] - hud.x)) - hud.angle);
      if (this.walking) return this.steer(hud, diff, moved);
      if (moved) return [];
      if (Math.abs(diff) > STEER) return this.turn(diff);
      this.walking = true;
      this.still = 0;
      return ['w'];
    }
    // How far the duck still is in front of the den. `walking` here means walking backwards.
    const ahead = (hud.x - leg.den[0]) * Math.cos(f) + (hud.y - leg.den[1]) * Math.sin(f);
    if (this.walking) {
      // (A reading or two after the S are older than the S: standing still in them means nothing.)
      this.still = moved ? 0 : this.still + 1;
      if (ahead <= this.stride + 0.25 || this.still >= 5) {
        this.walking = false;
        this.next(hud);
        return ['x', 200];
      }
      return [];
    }
    if (ahead <= 0.35) {
      this.next(hud);
      return [];
    }
    if (moved) return [];
    // Backwards is where the back points: roughly the right way round is enough, quickly.
    const off = signed(leg.facing - hud.angle);
    if (Math.abs(off) > 128) return this.turn(off, MAX_TAPS_CLOSE);
    this.walking = true;
    this.still = 0;
    return ['s'];
  }

  /** Walking: correct the heading, and notice a walk that is getting nowhere. */
  private steer(hud: Hud, diff: number, moved: boolean): PilotMove[] {
    const moves: PilotMove[] = Math.abs(diff) > STEER ? this.turn(diff) : [];
    this.still = moved ? 0 : this.still + 1;
    if (this.still === 3) {
      // A door that shut again.
      this.note(hud, 'stalled: use');
      moves.push('e');
    } else if (this.still >= 7) {
      // Or the latch was lost somewhere: walk on again.
      this.note(hud, 'stalled: walk on again');
      moves.push('w');
      this.still = 0;
    }
    return moves;
  }
}
