/** Every number the rules use that is not a vehicle's (cars.ts) or a mission's (missions.ts). */

export const HZ = 60;
export const DT = 1 / HZ;

// ── The bubble of life round the player, in units ──
/** Nothing appears nearer than this (no window shows more: surface-world.ts tileSize). */
export const SPAWN_NEAR = 152;
export const SPAWN_FAR = 214;
/** What is farther than this is forgotten. */
export const FORGET = 236;
export const TRAFFIC = 46;
export const PEDS = 34;
export const MAX_CARS = 96;

// ── Traffic ──
export const CRUISE_SPEED = 42;
/** Steps a stoplight stays on one way, and the end of it when both are red. */
export const LIGHT_STEPS = 340;
export const LIGHT_CLEAR = 50;

// ── On foot ──
export const WALK_SPEED = 40;
export const SWIM_SPEED = 25;
export const DUCK_R = 2;
/** How close a vehicle must be to get in. */
export const REACH = 13;
/** Faster than this, a driver does not stop for you. */
export const CARJACK_SPEED = 26;

// ── Driving ──
export const BOOST_TOP = 1.3;
export const BOOST_ACCEL = 1.9;
/** Seconds of boost in a full tank, and to fill it again. */
export const BOOST_SECONDS = 2.2;
export const BOOST_REFILL = 9;
/** Slower than this into the water's edge, the kerb holds. */
export const KERB_HOLDS = 46;
/** Sideways speed that counts as a slide. */
export const SLIP = 20;

// ── Heat ──
/** Steps before "NABBED!", in reach of a cruiser and standing still. */
export const NAB_STEPS = 150;
export const NAB_REACH = 21;
export const NAB_SPEED = 13;
/** How far a patrol sees, along a clear line. */
export const SIGHT = 112;
/** Steps out of sight before a goose is lost, plus this many for each goose. */
export const LOSE_BASE = 66;
export const LOSE_PER = 8;
/** What a cruiser gives itself in a chase, u/s: at one goose, and more for each after it. A van does 84. */
export const CHASE_SPEED = 72;
export const CHASE_PER = 4;
/** Share of the crumbs a nabbing costs, and the most. */
export const NAB_SHARE = 0.1;
export const NAB_MOST = 250;
export const COPTER_FROM = 4;
export const BLOCKS_FROM = 3;
export const COPTER_LIGHT = 15;
export const COPTER_SPEED = 66;

// ── Caps on what only decorates ──
export const MAX_FX = 90;
export const MAX_SKIDS = 150;
export const SKID_LIFE = 900;
export const MAX_BROKEN = 48;

// ── Time ──
/** Minutes of the city's day per second of play. */
export const MINUTES_PER_SECOND = 1.5;
/** A run starts in the afternoon: the first evening comes a few minutes in. */
export const START_CLOCK = 15 * 60;

// ── The satchel ──
export const CARGO_MAX = 10;
export const START_CRUMBS = 60;
