/**
 * Bread Lobbers' numbers: the map, the physics, the turn and the six kinds of bread.
 *
 * Everything is an integer. Positions and speeds of flying bread are Q16.16 (contracts/fixed.ts);
 * the comments give the plain values. Where the design (research 04 §5.3) left a number open it was
 * chosen here and playtested against the bots; the values are recorded in the stream's decisions.
 *
 * Changing anything in this file changes recorded matches: bump `LOB_SIM_ABI` (meta.ts).
 */

/** Steps per second (meta.simHz). */
export const SIM_HZ = 30;

// ─── The map ─────────────────────────────────────────────────────────────────────────────────────

/** Map size in map pixels. Fixed for every match, so two LAN peers with different windows agree. */
export const MAP_W = 160;
export const MAP_H = 80;
/** The pond's surface at the start of a round: open cells at or below this row are water. */
export const WATER_Y = 72;

/** Terrain cell kinds. */
export const AIR = 0;
/** Loose sand: falls straight down when what was under it is gone. */
export const SAND = 1;
/** Packed clay: stays where it is, so tunnels and overhangs in it hold. */
export const CLAY = 2;
/** Soaked sand left by a Splash Bomb: holds like clay, and waddling over it costs triple fuel. */
export const WET = 3;

// ─── Ducks ───────────────────────────────────────────────────────────────────────────────────────

export const MIN_DUCKS = 2;
export const MAX_DUCKS = 4;
/** Health a duck starts a round with. */
export const START_HP = 100;
/** A duck's hit box: `DUCK_HALF_W` columns either side of its centre, `DUCK_H` rows above its feet. */
export const DUCK_HALF_W = 2;
export const DUCK_H = 5;
/** Aim limits: whole degrees (0 right, 90 up, 180 left) and power 1 to 100. */
export const MIN_ANGLE = 0;
export const MAX_ANGLE = 180;
export const MIN_POWER = 1;
export const MAX_POWER = 100;

// ─── A turn ──────────────────────────────────────────────────────────────────────────────────────

/** Turn limit in seconds on the engine clock (the design's 20 s), and the option to change it. */
export const TURN_SECONDS = 20;
/** Largest turn limit the `turnSeconds` option accepts (0 means no limit). */
export const MAX_TURN_SECONDS = 120;
/** Waddling fuel per turn: one unit a pixel, two uphill, triple on soaked sand. */
export const FUEL = 20;
/** Highest step a duck climbs in one pixel of waddling. */
export const CLIMB = 3;
/** Steps between two pixels of a waddle (so a walk is seen, not teleported). */
export const WALK_STEPS = 2;
/** A drop up to this many pixels does no harm; ducks refuse to waddle off anything higher. */
export const SAFE_FALL = 10;
/** Damage per pixel fallen beyond SAFE_FALL, and the most one fall can do. */
export const FALL_DAMAGE = 2;
export const MAX_FALL_DAMAGE = 40;
/** Wind runs from -MAX_WIND (hard left) to +MAX_WIND (hard right) and drifts by up to WIND_DRIFT a turn. */
export const MAX_WIND = 10;
export const WIND_DRIFT = 4;
/**
 * The tide: once every duck has had TIDE_TURNS turns in a round, the pond rises TIDE_RISE pixels at
 * the start of every turn, so no match lasts for ever.
 */
export const TIDE_TURNS = 6;
export const TIDE_RISE = 2;

// ─── Flight (Q16.16 per step) ────────────────────────────────────────────────────────────────────

/** Gravity: 2392 / 65536 ≈ 0.0365 px per step². */
export const GRAVITY = 2392;
/** Wind acceleration per wind unit: 48 / 65536 ≈ 0.00073 px per step² (a fifth of gravity at full wind). */
export const WIND_ACCEL = 48;
/** Launch speed per unit of power: 1769 / 65536 ≈ 0.027 px per step, so full power lobs about 200 px. */
export const POWER_SPEED = 1769;
/** How far in front of the duck's middle the bread starts, in pixels along the aim. */
export const MUZZLE = 4;
/** Steps after launch during which bread passes through the duck that threw it. */
export const OWN_GRACE = 8;
/** Bread that strays this far past a side of the map is gone. */
export const OUT_MARGIN = 24;
/** A shot still in the air after this many steps is dropped (nothing flies that long). */
export const MAX_FLIGHT_STEPS = 900;

// ─── The six kinds of bread ──────────────────────────────────────────────────────────────────────

export const CRUMB = 0;
export const TRIPLE = 1;
export const ACORN = 2;
export const SPLASH = 3;
export const BURROW = 4;
export const WARP = 5;
export const WEAPON_COUNT = 6;

/** One kind of bread. */
export interface WeaponSpec {
  readonly id: string;
  readonly name: string;
  /** A name of at most six letters, for narrow HUDs. */
  readonly short: string;
  /** Throws per round; -1 means as many as you like. */
  readonly ammo: number;
  /** Crater radius in pixels (0: makes no crater). */
  readonly radius: number;
  /** Damage at the middle of the blast; it falls off to nothing at `reach` pixels. */
  readonly damage: number;
  /** How far the blast reaches, measured to a duck's middle. */
  readonly reach: number;
  /** What it is for, in a line (the how-to-play card and the agent seat's description). */
  readonly use: string;
}

/** Pixels a blast reaches beyond its crater. */
export const BLAST_MARGIN = 4;

export const WEAPONS: readonly WeaponSpec[] = Object.freeze([
  Object.freeze({ id: 'crumb', name: 'Crumb Shot', short: 'Crumb', ammo: -1, radius: 9, damage: 32, reach: 13, use: 'The everyday loaf: one solid blast, never runs out.' }),
  Object.freeze({ id: 'triple', name: 'Triple Seed', short: 'Triple', ammo: 3, radius: 5, damage: 15, reach: 9, use: 'Three small seeds in a fan: forgiving when the wind is hard to read.' }),
  Object.freeze({ id: 'acorn', name: 'Bouncing Acorn', short: 'Acorn', ammo: 3, radius: 8, damage: 28, reach: 12, use: 'Bounces twice before it bursts: reaches into dips and behind ridges, and skips off the pond.' }),
  Object.freeze({ id: 'splash', name: 'Splash Bomb', short: 'Splash', ammo: 2, radius: 4, damage: 14, reach: 15, use: 'A wide soaking: little damage, but the sand stays soggy and slows whoever stands there.' }),
  Object.freeze({ id: 'burrow', name: 'Burrow Loaf', short: 'Burrow', ammo: 2, radius: 8, damage: 30, reach: 12, use: 'Burrows level through the bank and bursts where it comes out, or under a duck: for ducks hiding behind a hill.' }),
  Object.freeze({ id: 'warp', name: 'Feather Warp', short: 'Warp', ammo: 1, radius: 0, damage: 0, reach: 0, use: 'No damage: you appear where the feather lands. Out of a pit, or up to the high ground.' }),
]);

/** Degrees between the three seeds of a Triple Seed. */
export const TRIPLE_SPREAD = 5;
/** Times a Bouncing Acorn bounces before it bursts on the next touch. */
export const ACORN_BOUNCES = 2;
/** Speed an acorn keeps through a bounce, in eighths. */
export const ACORN_KEEP_8 = 5;
/** An acorn slower than this after a bounce (Q16.16 px per step, |vx| + |vy|) bursts where it lies. */
export const ACORN_REST = 19661;
/** Radius of the soggy patch a Splash Bomb leaves. */
export const SPLASH_WET = 11;
/** How far a Burrow Loaf tunnels at most, the tunnel's radius, and pixels dug per step. */
export const BURROW_LENGTH = 30;
export const BURROW_RADIUS = 2;
export const BURROW_SPEED = 2;
/** Pixels a loaf must have dug before breaking back out into the open ends the tunnel. */
export const BURROW_MIN = 4;

/** Pixels a blast shoves a duck sideways per this much damage. */
export const SHOVE_PER = 5;

// ─── Pacing of the show ──────────────────────────────────────────────────────────────────────────

/** Steps the map must have been still before the turn passes on, and the least a settle lasts. */
export const SETTLE_QUIET = 10;
export const SETTLE_MIN = 18;
/** Steps a blast's puff is drawn for. */
export const BLAST_FRAMES = 12;
/** Steps a banner stays up. */
export const BANNER_FRAMES = 45;
/** Steps after a round ends before the next one may start. */
export const NEXT_DELAY = 30;
/** Rounds a duck has to win to win a match at one computer (previews and LAN matches do not count). */
export const MATCH_ROUNDS = 3;
/** Points of the flight trail kept for drawing. */
export const TRAIL_MAX = 120;
