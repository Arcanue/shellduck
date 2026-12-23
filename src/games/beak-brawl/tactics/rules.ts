/**
 * Beak Brawl Tactics: the rules of one beat, as data and one pure function.
 *
 * Each beat both fighters secretly pick one of eight options; then `resolveBeat` says what happened.
 * Nothing here reads a clock or a random number: the same two picks at the same range with the
 * same fighters and the same meter always give the same outcome. TABLE.md (next to this file) is
 * the whole table written out, generated from this code (`tableMarkdown`), and a test keeps the two
 * the same.
 *
 * How a beat resolves, in order:
 * 1. Each option becomes an act for the fighter, the range and its meter (`actOf`): what kind of
 *    thing it is (strike, throw, shot, brace, dodge, parry, move), its damage, its speed, the
 *    distances it reaches and how far it carries its fighter forward (`travel`; Retreat is -1).
 * 2. The distance at contact is the range less both fighters' travel (at least close). An attack
 *    connects when that distance is in its reach.
 * 3. Defences: a Brace blocks strikes and shots (at close it punishes, and always earns a Perfect
 *    Brace's meter) and is thrown; a Dodge slips throws, shots and slow strikes (punishing at close)
 *    but the fast ones catch it; a Parry turns any strike back and is thrown.
 * 4. Two attacks that both connect: a strike beats a throw; otherwise the faster wins and equal
 *    speeds trade. Armour takes the faster hit at half damage and lands anyway: Bruna's Heavy
 *    shrugs off a Strike-L or a shot, EX specials, Supers and Belly Bounce any strike or shot.
 * 5. A fighter hit while attacking takes a counter hit (5/4 damage). A step in (Advance) shoulders a
 *    Strike-L or a shot at half damage; a Retreat rolls with whatever catches it, also at half. A
 *    clean step in that ends close (nobody attacked) pushes a fighter who only braced, dodged or
 *    backed away: `PRESSURE` damage.
 * 6. The range after the beat: both travels (from far the two drift in to mid unless one backs
 *    off), then a landed Heavy or Special strike knocks the victim back a band and a landed throw
 *    leaves them at mid.
 *
 * Every number is an integer; damage is scaled by the victim's guts (Bruna takes less, Zip more).
 */

/** The eight options, in menu order. Stable: saves, inputs and replays hold the index. */
export const Opt = Object.freeze({ SL: 0, SH: 1, TH: 2, BR: 3, DG: 4, SP: 5, AD: 6, RT: 7 } as const);
export const OPTION_COUNT = 8;
export const OPTION_IDS: readonly string[] = Object.freeze(['strike-l', 'strike-h', 'throw', 'brace', 'dodge', 'special', 'advance', 'retreat']);
export const OPTION_NAMES: readonly string[] = Object.freeze(['Strike-L', 'Strike-H', 'Throw', 'Brace', 'Dodge', 'Special', 'Advance', 'Retreat']);
/** One line each, for the how-to-play card and the agent's candidates. */
export const OPTION_BLURBS: readonly string[] = Object.freeze([
  'Fast and short: beats throws, Heavies and dodges up close; trades with another Strike-L.',
  'Slow and long: lunges in, reaches mid, knocks back; catches a Retreat; loses to faster strikes, Braces and Dodges.',
  'Running grab: crosses every band to reach close; beats Brace; loses to any strike, to Dodge and to a Retreat.',
  'Guard: blocks strikes and shots (punishes at close, earns meter); thrown by a Throw.',
  'Slip: beats throws, shots and slow strikes (punishes at close); a fast strike catches it.',
  "The fighter's own move for the range; with Bread it is an armoured EX, with three a Super.",
  'Step in: shoulders a jab or a shot, and pushes a Brace, a Dodge or a Retreat once close; loses to Heavies and throws.',
  'Step back: escapes short strikes and grabs, rolls with a hit that catches it; pushed if the other steps in at close.',
]);

/** Range bands. */
export const Band = Object.freeze({ CLOSE: 0, MID: 1, FAR: 2 } as const);
export const BAND_COUNT = 3;
export const BAND_NAMES: readonly string[] = Object.freeze(['close', 'mid', 'far']);

/** What an act is. */
export const Kind = Object.freeze({ NONE: 0, STRIKE: 1, THROW: 2, SHOT: 3, BRACE: 4, DODGE: 5, PARRY: 6, MOVE: 7 } as const);

/** Bread Meter (the same numbers as Versus): three bars of 1000. */
export const BAR = 1000;
export const METER_CAP = 3 * BAR;
export const HEALTH = 1000;

/** Meter for every point of damage dealt and taken, in percent, and the fixed gains. */
export const METER_DEALT_PCT = 150;
export const METER_TAKEN_PCT = 60;
export const METER_PERFECT = 200;
/** Bread for a Retreat that is not hit. */
export const METER_BACKOFF = 20;
export const METER_MOMENTUM = 150;
/** What a step in that ends close does to a fighter who only guards, slips or backs away. */
export const PRESSURE = 70;
/** Counter hits deal this much, in percent. */
export const COUNTER_PCT = 125;
/** Armour takes this much of a hit, in percent. */
export const ARMOR_PCT = 50;

/** How each fighter tilts the table (by fighter index: Quill, Bruna, Zip, Mandy). */
export interface Tilt {
  readonly name: string;
  /** Damage taken, in percent. */
  readonly guts: number;
  readonly lightDamage: number;
  readonly lightSpeed: number;
  /** Bands Strike-L and Strike-H reach (bit 0 close, bit 1 mid, bit 2 far). */
  readonly lightReach: number;
  readonly heavyDamage: number;
  readonly heavyReach: number;
  /** Strike-H shrugs off a Strike-L or a shot (Bruna). */
  readonly heavyArmor: boolean;
  readonly throwDamage: number;
  /** Punish of a Dodge that slips something at close. */
  readonly dodgePunish: number;
  /** Advance carries this many bands (Zip covers ground fast). */
  readonly advance: number;
  /** Bread for an Advance that is not hit. */
  readonly momentum: number;
  /** The special by band. */
  readonly special: readonly [SpecialDef, SpecialDef, SpecialDef];
  /** How much the fighter likes being at each band (for the bots and the balance tests). */
  readonly likes: readonly [number, number, number];
}

/** A fighter's special at one band. */
export interface SpecialDef {
  readonly name: string;
  readonly kind: number;
  readonly damage: number;
  readonly speed: number;
  readonly reach: number;
  readonly travel: number;
  readonly armor: boolean;
  /** The Versus move slot its animation borrows (data.ts `Slot`). */
  readonly slot: number;
}

const R_CLOSE = 1;
const R_MID = 2;
const R_FAR = 4;

const sp = (name: string, kind: number, damage: number, speed: number, reach: number, travel: number, armor: boolean, slot: number): SpecialDef =>
  Object.freeze({ name, kind, damage, speed, reach, travel, armor, slot });

/** Slots of data.ts, copied so this file needs nothing from the real-time rules. */
const SLOT_SN = 6;
const SLOT_SF = 7;
const SLOT_SB = 8;
const SLOT_SD = 9;

export const TILTS: readonly Tilt[] = Object.freeze([
  // Quill, the all-rounder: an anti-air that beats a jab up close, a crumb from anywhere else.
  Object.freeze({
    name: 'Quill',
    guts: 100,
    lightDamage: 60,
    lightSpeed: 3,
    lightReach: R_CLOSE,
    heavyDamage: 110,
    heavyReach: R_CLOSE | R_MID,
    heavyArmor: false,
    throwDamage: 100,
    dodgePunish: 50,
    advance: 1,
    momentum: METER_MOMENTUM,
    special: Object.freeze([
      sp('Updraft', Kind.STRIKE, 90, 4, R_CLOSE, 0, false, SLOT_SD),
      sp('Crumb Toss', Kind.SHOT, 70, 2, R_MID | R_FAR, 0, false, SLOT_SN),
      sp('Crumb Toss', Kind.SHOT, 70, 2, R_MID | R_FAR, 0, false, SLOT_SN),
    ] as const),
    likes: Object.freeze([0, 10, 0] as const),
  }),
  // Bruna, the grappler: a command grab that lunges in from mid, an armoured Heavy, heavy throws.
  Object.freeze({
    name: 'Bruna',
    guts: 92,
    lightDamage: 50,
    lightSpeed: 3,
    lightReach: R_CLOSE,
    heavyDamage: 110,
    heavyReach: R_CLOSE | R_MID,
    heavyArmor: true,
    throwDamage: 130,
    dodgePunish: 40,
    advance: 1,
    momentum: METER_MOMENTUM,
    special: Object.freeze([
      sp('Pond Slam', Kind.THROW, 150, 1, R_CLOSE, 0, false, SLOT_SF),
      sp('Pond Slam', Kind.THROW, 150, 1, R_CLOSE, 1, false, SLOT_SF),
      sp('Belly Bounce', Kind.STRIKE, 70, 3, R_CLOSE | R_MID, 1, true, SLOT_SN),
    ] as const),
    likes: Object.freeze([30, 0, -20] as const),
  }),
  // Zip, the rushdown: the fastest jab, a dash that crosses any distance, quick feet.
  Object.freeze({
    name: 'Zip',
    guts: 110,
    lightDamage: 55,
    lightSpeed: 4,
    lightReach: R_CLOSE,
    heavyDamage: 95,
    heavyReach: R_CLOSE | R_MID,
    heavyArmor: false,
    throwDamage: 95,
    dodgePunish: 80,
    advance: 2,
    momentum: 220,
    special: Object.freeze([
      sp('Peck Flurry', Kind.STRIKE, 85, 3, R_CLOSE, 0, false, SLOT_SN),
      sp('Zig Dash', Kind.STRIKE, 75, 3, R_CLOSE, 1, false, SLOT_SF),
      sp('Zig Dash', Kind.STRIKE, 75, 3, R_CLOSE, 2, false, SLOT_SF),
    ] as const),
    likes: Object.freeze([20, 0, -10] as const),
  }),
  // Mandy, the fencer: the longest reach, a parry up close, a thrust from far.
  Object.freeze({
    name: 'Mandy',
    guts: 90,
    lightDamage: 55,
    lightSpeed: 3,
    lightReach: R_CLOSE,
    heavyDamage: 105,
    heavyReach: R_CLOSE | R_MID | R_FAR,
    heavyArmor: false,
    throwDamage: 100,
    dodgePunish: 50,
    advance: 1,
    momentum: METER_MOMENTUM,
    special: Object.freeze([
      sp('Parasol Parry', Kind.PARRY, 90, 5, 0, 0, false, SLOT_SB),
      sp('Parasol Thrust', Kind.STRIKE, 75, 3, R_MID | R_FAR, 0, false, SLOT_SN),
      sp('Parasol Thrust', Kind.STRIKE, 80, 2, R_MID | R_FAR, 0, false, SLOT_SN),
    ] as const),
    likes: Object.freeze([-10, 20, 10] as const),
  }),
]);

export function tiltOf(fighter: number): Tilt {
  return TILTS[fighter] ?? TILTS[0]!;
}

/** What the Special is with this much meter: 0 plain, 1 EX (one bar), 2 Super (three bars). */
export function specialLevel(meter: number): number {
  return meter >= METER_CAP ? 2 : meter >= BAR ? 1 : 0;
}
export const SPECIAL_COST: readonly number[] = Object.freeze([0, BAR, METER_CAP]);

/** One fighter's act in a beat. */
export interface Act {
  readonly opt: number;
  readonly kind: number;
  readonly damage: number;
  readonly speed: number;
  readonly reach: number;
  readonly travel: number;
  /** Armour: 0 none, 1 takes a Strike-L or a shot, 2 takes any strike or shot. */
  readonly armor: number;
  /** Bread spent. */
  readonly cost: number;
  /** A strike that a Dodge can slip: speed 2 or less, or a special that lunges across a band to arrive. */
  readonly slow: boolean;
  /** Display name ('Updraft', 'EX Crumb Toss'). */
  readonly name: string;
}

/** The act of `opt` for `fighter` at `band` with `meter` Bread. */
export function actOf(opt: number, fighter: number, band: number, meter: number): Act {
  const t = tiltOf(fighter);
  const base = { opt, armor: 0, cost: 0, travel: 0, reach: 0, damage: 0, speed: 0 };
  switch (opt) {
    // From far every strike and throw is a running one (one band of travel); from mid the throw lunges.
    case Opt.SL:
      return { ...base, kind: Kind.STRIKE, damage: t.lightDamage, speed: t.lightSpeed, reach: t.lightReach, travel: band === Band.FAR ? 1 : 0, slow: t.lightSpeed <= 2, name: 'Strike-L' };
    case Opt.SH:
      return { ...base, kind: Kind.STRIKE, damage: t.heavyDamage, speed: 1, reach: t.heavyReach, travel: 1, armor: t.heavyArmor ? 1 : 0, slow: true, name: 'Strike-H' };
    case Opt.TH:
      return { ...base, kind: Kind.THROW, damage: t.throwDamage, speed: 2, reach: R_CLOSE, travel: band, slow: true, name: 'Throw' };
    case Opt.BR:
      return { ...base, kind: Kind.BRACE, slow: false, name: 'Brace' };
    case Opt.DG:
      // Short of close a Dodge is a roll in: one band of travel, still slipping what it slips.
      return { ...base, kind: Kind.DODGE, travel: band === Band.CLOSE ? 0 : 1, slow: false, name: 'Dodge' };
    case Opt.AD:
      return { ...base, kind: Kind.MOVE, travel: t.advance, slow: false, name: 'Advance' };
    case Opt.RT:
      return { ...base, kind: Kind.MOVE, travel: -1, slow: false, name: 'Retreat' };
    case Opt.SP: {
      const s = t.special[Math.max(0, Math.min(2, band))]!;
      const level = specialLevel(meter);
      // EX: half as much again and armour, one bar. Super: two and a half times, armour, three bars.
      const damage = level === 2 ? (s.damage * 5) >> 1 : level === 1 ? (s.damage * 3) >> 1 : s.damage;
      const prefix = level === 2 ? 'Super ' : level === 1 ? 'EX ' : '';
      return {
        opt,
        kind: s.kind,
        damage,
        speed: s.speed,
        reach: s.reach,
        travel: s.travel,
        armor: s.armor || level > 0 ? 2 : 0,
        cost: SPECIAL_COST[level]!,
        slow: s.speed <= 2 || s.travel > 0,
        name: `${prefix}${s.name}`,
      };
    }
    default:
      return { ...base, kind: Kind.NONE, slow: false, name: 'Nothing' };
  }
}

/** What happened to one fighter in a beat. */
export const Fate = Object.freeze({
  NONE: 0,
  HIT: 1,
  COUNTER: 2,
  BLOCKED: 3,
  PUNISHED: 4,
  THROWN: 5,
  SLIPPED: 6,
  PARRIED: 7,
  ARMORED: 8,
  TRADE: 9,
  WHIFF: 10,
  TECH: 11,
} as const);

/** Why the beat went the way it did (one code; `REASONS` has the words). */
export const Why = Object.freeze({
  NOTHING: 0,
  STRIKE_BEATS_THROW: 1,
  FASTER: 2,
  TRADE: 3,
  BRACE_BLOCKS: 4,
  THROW_BEATS_BRACE: 5,
  DODGE_SLIPS: 6,
  FAST_CATCHES_DODGE: 7,
  PARRY: 8,
  THROW_BEATS_PARRY: 9,
  ARMOR: 10,
  OUT_OF_REACH: 11,
  WALKED_IN: 12,
  CAUGHT_RETREAT: 13,
  THROW_TECH: 14,
  FREE_HIT: 15,
  SHOT_HITS: 16,
  HEAVY_BREAKS_PARRY: 17,
  FASTER_GRAB: 18,
  PRESSURE: 19,
  SHOULDERED: 20,
} as const);

export const REASONS: readonly string[] = Object.freeze([
  'nothing landed',
  'a strike beats a throw before it grabs',
  'the faster attack lands first',
  'both landed at once: a trade',
  'a Brace blocks strikes and shots',
  'a throw beats a Brace',
  'a Dodge slips throws, shots and slow strikes',
  'a fast strike catches a Dodge',
  'a Parry turns a strike back',
  'a throw beats a Parry',
  'armour takes the hit and swings through',
  'out of reach: it whiffed',
  'walked into it',
  'caught the retreat',
  'two throws: both break free',
  'a free hit on a fighter doing nothing to stop it',
  'the shot flies in',
  'a Heavy breaks through a Parry',
  'the quicker grab gets there first',
  'a step in pushes a Brace, a Dodge or a Retreat off its footing',
  'a step in shoulders a jab or a shot: half damage',
]);

/** A beat's outcome. Seat 0 is `a`, seat 1 is `b`. */
export interface Outcome {
  /** Damage each fighter takes, after guts. */
  readonly damage: readonly [number, number];
  /** Bread each gains (before the cost of its Special) and spends. */
  readonly gain: readonly [number, number];
  readonly cost: readonly [number, number];
  /** The range band after the beat. */
  readonly band: number;
  /** What happened to each (`Fate`). */
  readonly fate: readonly [number, number];
  /** Who came out ahead: 0, 1, -1 nobody, 2 both hit. */
  readonly edge: number;
  /** Why (`Why`). */
  readonly why: number;
  readonly acts: readonly [Act, Act];
  /** Distance at contact. */
  readonly contact: number;
}

/** Whether an act's reach covers distance `d`. */
function reaches(act: Act, d: number): boolean {
  return (act.reach & (1 << d)) !== 0;
}

function isAttack(kind: number): boolean {
  return kind === Kind.STRIKE || kind === Kind.THROW || kind === Kind.SHOT;
}

/** Damage after guts and counter, an integer. */
function hurt(raw: number, guts: number, counter: boolean, armored: boolean): number {
  let d = raw;
  if (counter) d = Math.trunc((d * COUNTER_PCT) / 100);
  if (armored) d = Math.trunc((d * ARMOR_PCT) / 100);
  return Math.trunc((d * guts) / 100);
}

/**
 * The outcome of one beat: fighter indexes `fighters`, range `band`, picks `a` (seat 0) and `b`
 * (seat 1), with `meter` Bread each at the start of the beat.
 */
export function resolveBeat(band: number, a: number, b: number, fighters: readonly [number, number], meter: readonly [number, number] = [0, 0]): Outcome {
  const acts: [Act, Act] = [actOf(a, fighters[0], band, meter[0]), actOf(b, fighters[1], band, meter[1])];
  const tilts = [tiltOf(fighters[0]), tiltOf(fighters[1])] as const;
  const contact = Math.max(0, Math.min(2, band - acts[0].travel - acts[1].travel));
  // Far is no place to stay: unless somebody backs off, the two drift in to mid.
  const after = band === Band.FAR && contact === Band.FAR && acts[0].travel >= 0 && acts[1].travel >= 0 ? Band.MID : contact;
  const damage = [0, 0];
  const fate = [Fate.NONE as number, Fate.NONE as number];
  const gain = [0, 0];
  let why: number = Why.NOTHING;
  let band2 = after;

  // What each attack would do on its own: does it connect at the contact distance?
  const connects = acts.map((act) => isAttack(act.kind) && reaches(act, contact));
  const land = (by: number, raw: number, counter: boolean, armored = false): void => {
    const victim = 1 - by;
    const d = hurt(raw, tilts[victim]!.guts, counter, armored);
    damage[victim]! += d;
    // Knockback: a Heavy or a special strike pushes back a band, a throw leaves the victim at mid.
    const act = acts[by]!;
    if (!armored) {
      if (act.kind === Kind.THROW) band2 = Band.MID;
      else if (act.kind === Kind.STRIKE && (act.opt === Opt.SH || act.opt === Opt.SP)) band2 = Math.min(Band.FAR, Math.max(band2, contact) + 1);
    }
  };
  // A fighter who is attacking, or walking in, when hit takes a counter.
  const exposed = (p: number): boolean => isAttack(acts[p]!.kind);

  const defend = (atk: number): boolean => {
    // `atk` attacks and connects; the other defends or does something else. True when settled.
    const def = 1 - atk;
    const A = acts[atk]!;
    const D = acts[def]!;
    if (D.kind === Kind.BRACE) {
      if (A.kind === Kind.THROW) {
        land(atk, A.damage, false);
        fate[def] = Fate.THROWN;
        fate[atk] = Fate.HIT;
        why = Why.THROW_BEATS_BRACE;
      } else {
        gain[def]! += METER_PERFECT;
        fate[def] = Fate.BLOCKED;
        why = Why.BRACE_BLOCKS;
        // Up close the Brace answers: a punish worth more against a slower attack.
        if (contact === Band.CLOSE && A.kind === Kind.STRIKE) {
          const punish = A.opt === Opt.SL ? 30 : A.opt === Opt.SH ? 60 : 85;
          damage[atk]! += hurt(punish, tilts[atk]!.guts, false, false);
          fate[atk] = Fate.PUNISHED;
        } else fate[atk] = Fate.WHIFF;
      }
      return true;
    }
    if (D.kind === Kind.DODGE) {
      if (A.kind === Kind.STRIKE && !A.slow) {
        land(atk, A.damage, false);
        fate[def] = Fate.HIT;
        fate[atk] = Fate.HIT;
        why = Why.FAST_CATCHES_DODGE;
      } else {
        fate[def] = Fate.SLIPPED;
        why = Why.DODGE_SLIPS;
        if (contact === Band.CLOSE) {
          damage[atk]! += hurt(tilts[def]!.dodgePunish, tilts[atk]!.guts, false, false);
          fate[atk] = Fate.PUNISHED;
        } else fate[atk] = Fate.WHIFF;
      }
      return true;
    }
    if (D.kind === Kind.PARRY) {
      if (A.kind === Kind.THROW || A.opt === Opt.SH) {
        land(atk, A.damage, false);
        fate[def] = Fate.THROWN;
        fate[atk] = Fate.HIT;
        why = A.kind === Kind.THROW ? Why.THROW_BEATS_PARRY : Why.HEAVY_BREAKS_PARRY;
      } else {
        // Strikes and shots alike are turned back.
        damage[atk]! += hurt(D.damage, tilts[atk]!.guts, true, false);
        fate[atk] = Fate.PARRIED;
        fate[def] = Fate.HIT;
        why = Why.PARRY;
        band2 = Math.max(band2, Band.MID);
      }
      return true;
    }
    return false;
  };

  if (connects[0] && connects[1]) {
    const [A, B] = acts;
    if (A.kind === Kind.THROW && B.kind === Kind.THROW && A.speed === B.speed) {
      fate[0] = Fate.TECH;
      fate[1] = Fate.TECH;
      why = Why.THROW_TECH;
      band2 = Band.MID;
    } else {
      // A strike or a shot beats a throw; otherwise the faster lands first; equal speeds trade.
      let first: number;
      if (A.kind === Kind.THROW && B.kind === Kind.THROW) first = A.speed > B.speed ? 0 : 1;
      else if (A.kind === Kind.THROW) first = 1;
      else if (B.kind === Kind.THROW) first = 0;
      else first = A.speed > B.speed ? 0 : B.speed > A.speed ? 1 : -1;
      if (first < 0) {
        land(0, A.damage, false);
        land(1, B.damage, false);
        fate[0] = Fate.TRADE;
        fate[1] = Fate.TRADE;
        why = Why.TRADE;
      } else {
        const slow = 1 - first;
        const W = acts[first]!;
        const L = acts[slow]!;
        const absorbs = L.armor >= 2 || (L.armor === 1 && (W.opt === Opt.SL || W.kind === Kind.SHOT));
        if (absorbs && W.kind !== Kind.THROW && L.kind !== Kind.THROW) {
          // Armour: the faster hit is taken at half and the slower one lands anyway.
          land(first, W.damage, false, true);
          land(slow, L.damage, false);
          fate[slow] = Fate.ARMORED;
          fate[first] = Fate.HIT;
          why = Why.ARMOR;
        } else {
          land(first, W.damage, true);
          fate[slow] = Fate.COUNTER;
          why = W.kind === Kind.THROW ? Why.FASTER_GRAB : L.kind === Kind.THROW ? Why.STRIKE_BEATS_THROW : Why.FASTER;
        }
      }
    }
  } else if (connects[0] || connects[1]) {
    const atk = connects[0] ? 0 : 1;
    const def = 1 - atk;
    if (!defend(atk)) {
      const A = acts[atk]!;
      const D = acts[def]!;
      const counter = exposed(def);
      // A step in shoulders a Strike-L or a shot, and a Retreat rolls with whatever catches it: half damage.
      const shoulder = (D.opt === Opt.AD && (A.opt === Opt.SL || A.kind === Kind.SHOT)) || D.opt === Opt.RT;
      land(atk, A.damage, counter, shoulder);
      fate[def] = shoulder ? Fate.ARMORED : counter ? Fate.COUNTER : Fate.HIT;
      why = D.opt === Opt.RT ? Why.CAUGHT_RETREAT : shoulder ? Why.SHOULDERED : D.opt === Opt.AD ? Why.WALKED_IN : D.opt === Opt.RT ? Why.CAUGHT_RETREAT : isAttack(D.kind) ? Why.OUT_OF_REACH : A.kind === Kind.SHOT ? Why.SHOT_HITS : Why.FREE_HIT;
      if (isAttack(D.kind)) fate[atk] = Fate.HIT;
    }
  } else {
    // Nothing connected: whiffs, and the quiet gains at far.
    for (let p = 0; p < 2; p++) {
      if (isAttack(acts[p]!.kind)) {
        fate[p] = Fate.WHIFF;
        why = Why.OUT_OF_REACH;
      }
    }
  }

  // Pressure: a clean step in that ends close shoves a fighter who only guards, slips or backs away.
  for (let p = 0; p < 2; p++) {
    const q = 1 - p;
    if (acts[p]!.opt !== Opt.AD || damage[p] !== 0 || contact !== Band.CLOSE) continue;
    const other = acts[q]!;
    if (other.kind === Kind.BRACE || other.kind === Kind.DODGE || other.opt === Opt.RT) {
      damage[q]! += hurt(PRESSURE, tilts[q]!.guts, false, false);
      fate[q] = Fate.PUNISHED;
      fate[p] = Fate.HIT;
      why = Why.PRESSURE;
    }
  }

  // Quiet gains: momentum for a clean step in, a little Bread for a clean step back (nothing for standing guard at far, so far is no place to stall).
  for (let p = 0; p < 2; p++) {
    if (acts[p]!.opt === Opt.AD && damage[p] === 0) gain[p]! += tilts[p]!.momentum;
    if (acts[p]!.opt === Opt.RT && damage[p] === 0) gain[p]! += METER_BACKOFF;
  }
  // Bread for damage dealt and taken.
  for (let p = 0; p < 2; p++) {
    gain[p]! += Math.trunc((damage[1 - p]! * METER_DEALT_PCT) / 100) + Math.trunc((damage[p]! * METER_TAKEN_PCT) / 100);
  }
  const edge = damage[0]! > 0 && damage[1]! > 0 ? 2 : damage[1]! > 0 ? 0 : damage[0]! > 0 ? 1 : fate[0] === Fate.BLOCKED ? 0 : fate[1] === Fate.BLOCKED ? 1 : -1;
  return {
    damage: [damage[0]!, damage[1]!],
    gain: [gain[0]!, gain[1]!],
    cost: [acts[0].cost, acts[1].cost],
    band: band2,
    fate: [fate[0]!, fate[1]!],
    edge,
    why,
    acts,
    contact,
  };
}

/**
 * How good `o` is for seat `p`: damage dealt less damage taken, a quarter of the Bread difference,
 * and how much each fighter likes the range it ends at. The bots and the balance tests use it.
 */
export function valueFor(o: Outcome, p: number, fighters: readonly [number, number]): number {
  const q = 1 - p;
  const net = o.damage[q]! - o.damage[p]!;
  const bread = (o.gain[p]! - o.cost[p]! - (o.gain[q]! - o.cost[q]!)) >> 2;
  const place = tiltOf(fighters[p]!).likes[o.band]! - tiltOf(fighters[q]!).likes[o.band]!;
  return net * 4 + bread + (place >> 2);
}
