/**
 * The story, the side jobs, and everything anybody says. Data only: sim-jobs.ts plays it.
 *
 * Lines are short on purpose: one line of a narrow window, read at a glance while driving. A stage
 * has one goal of a few words; there is nothing to read that does not say what to do or make fun of
 * somebody.
 */

/** Who speaks. */
export const CAST = Object.freeze(['Nana Crumpet', 'Fitch', 'Moss', 'Duchess Brie', 'Sgt Honkwell'] as const);
const NANA = 0;
const FITCH = 1;
const MOSS = 2;
const BRIE = 3;
const HONK = 4;

export interface Line {
  readonly who: number;
  readonly text: string;
}
const say = (who: number, text: string): Line => Object.freeze({ who, text });

/** What a passer-by shouts (sim-peds.ts BARK). */
export const BARKS: readonly string[] = Object.freeze(['Bring it back full!', 'Watch it!', 'My feathers!', 'My van!', 'Hey!']);

/** Kinds of stage. */
export const STAGE = Object.freeze({
  /** Get into the job's vehicle. */
  RIDE: 0,
  /** Reach a place (and stop there). */
  GO: 1,
  /** Reach a place and stay for a moment: a photograph. */
  SNAP: 2,
  /** No geese left. */
  SHAKE: 3,
  /** The Pond Spa, in the job's vehicle. */
  PAINT: 4,
  /** Carry crates from a place to the job's vehicle. */
  LOAD: 5,
  /** Follow the limousine: not too close, not too far. */
  TAIL: 6,
  /** Bump the limousine. */
  RAM: 7,
} as const);

export interface Stage {
  readonly k: number;
  /** The goal, a few words. */
  readonly goal: string;
  /** Where (city-types.ts Place id); 'spa' means the nearer of the two. */
  readonly at?: string;
  /** Script said when the stage begins. */
  readonly say?: number;
  /** Seconds on the clock. On the way somewhere the way itself sets it (sim-jobs.ts). */
  readonly secs?: number;
  /** How many (crates, bumps). */
  readonly n?: number;
  /** Geese to start the stage with, at least. */
  readonly heat?: number;
  /** It must be done in the job's vehicle. */
  readonly own?: boolean;
  /** How to do it, for the first time: `{key}` names are filled in by the HUD. */
  readonly tip?: string;
}

export interface Mission {
  readonly title: string;
  /** Who gives it, where. */
  readonly who: number;
  readonly at: string;
  readonly pay: number;
  /** The vehicle it brings along: kind, where it waits, whether it is locked. */
  readonly ride?: { readonly kind: number; readonly at: string; readonly locked: boolean; readonly paint: number };
  /** Minutes after midnight it is set to. */
  readonly clock?: number;
  readonly intro: number;
  readonly outro: number;
  readonly stages: readonly Stage[];
}

/** Everything said, by index. */
export const SCRIPTS: readonly (readonly Line[])[] = Object.freeze([
  // 0–2: Special Delivery
  [say(NANA, 'Two hot loaves, two hungry doors.'), say(NANA, 'Take the scooter. Mind the pigeons.')],
  [say(NANA, 'They tipped you? In this town?'), say(NANA, 'My boy Fitch may have work for you.')],
  [say(NANA, 'One more! Smell the crust, dear.')],
  // 3–5: Say Cheese
  [say(FITCH, 'The Bread Factory is hiding a loaf.'), say(FITCH, 'A BIG one. I need pictures.')],
  [say(HONK, 'You there! No photographs! HONK!'), say(FITCH, 'Lose the goose first. Try an alley.')],
  [say(FITCH, 'That loaf is bigger than my flat.'), say(FITCH, 'Moss will want to see this.')],
  // 6–8: The Loaner
  [say(MOSS, 'Big bread needs a bread van.'), say(MOSS, 'The Mill has one. It is locked. Shame.')],
  [say(MOSS, 'Purrs like a toaster. Bring her in.')],
  [say(MOSS, 'We are only borrowing it.'), say(MOSS, 'For ever.')],
  // 9–11: Fresh Paint
  [say(MOSS, 'Every goose in town knows that van.'), say(MOSS, 'Get it a bath and a new face.')],
  [say(FITCH, 'Ooh. Her own mother would not know her.')],
  [say(MOSS, 'Tonight, then. Wear something dark.')],
  // 12–15: The Big Dough
  [say(FITCH, 'Midnight. The yard is empty.'), say(FITCH, 'Three crates before the baker is back.')],
  [say(FITCH, 'Walk over it. You will pick it up.')],
  [say(HONK, 'Who took the Big Dough? HONK! HONK!'), say(FITCH, 'Drive!')],
  [say(MOSS, 'It is still warm.'), say(FITCH, 'Is it... breathing?')],
  // 16–17: Hot Crossed Run
  [say(FITCH, 'They found us! All of them!'), say(MOSS, 'Canals. Geese forget they can swim.')],
  [say(FITCH, 'You drove a van like a swallow.'), say(MOSS, 'Someone told them where we were.')],
  // 18–20: Double-Cross
  [say(FITCH, 'The Duchess paid for a tip-off.'), say(FITCH, 'Follow her car. Do not get close.')],
  [say(BRIE, 'My loaf. My town. My breakfast.')],
  [say(FITCH, 'She has it. The whole Big Dough.'), say(NANA, 'Then go and get it back, dear.')],
  // 21–24: Upper Crust
  [say(NANA, 'The Duchess is on the ring road.'), say(NANA, 'Give her a nudge. Three should do.')],
  [say(BRIE, 'My paintwork! Take it! Take the bread!'), say(NANA, 'To the Bandstand. Everybody is hungry.')],
  [say(HONK, 'Is that... for us as well?'), say(NANA, 'Everybody, I said.')],
  // 24: what Fitch says when there is a tip-off
  [say(FITCH, 'Got a tip for your satchel.')],
]);

/** The story: eight jobs, in order. */
export const MISSIONS: readonly Mission[] = Object.freeze([
  {
    title: 'Special Delivery',
    who: NANA,
    at: 'bakery',
    pay: 80,
    ride: { kind: 0, at: 'bakery', locked: false, paint: 0 },
    intro: 0,
    outro: 1,
    stages: [
      { k: STAGE.RIDE, goal: 'Hop on the scooter', tip: '{use} hop on' },
      { k: STAGE.GO, at: 'home-1', goal: 'Drop off a loaf', own: true, tip: '{move} drive   {brake} slide' },
      { k: STAGE.GO, at: 'home-3', goal: 'One more loaf', say: 2, own: true, tip: '{boost} boost   {map} map' },
      { k: STAGE.GO, at: 'bakery', goal: 'Back to Nana' },
    ],
  },
  {
    title: 'Say Cheese',
    who: FITCH,
    at: 'lookout',
    pay: 130,
    intro: 3,
    outro: 5,
    stages: [
      { k: STAGE.SNAP, at: 'photo-a', goal: 'Snap the factory, west side', tip: 'Stop in the ring' },
      { k: STAGE.SNAP, at: 'photo-b', goal: 'Now the east side' },
      { k: STAGE.SHAKE, goal: 'Lose the goose', say: 4, heat: 1, tip: 'Get out of sight' },
      { k: STAGE.GO, at: 'garage', goal: 'Meet Fitch at the garage' },
    ],
  },
  {
    title: 'The Loaner',
    who: MOSS,
    at: 'garage',
    pay: 160,
    ride: { kind: 1, at: 'van', locked: true, paint: 0 },
    intro: 6,
    outro: 8,
    stages: [
      { k: STAGE.RIDE, goal: 'Borrow the bread van' },
      { k: STAGE.GO, at: 'garage', goal: 'Bring it to the garage', say: 7, own: true, heat: 1 },
    ],
  },
  {
    title: 'Fresh Paint',
    who: MOSS,
    at: 'garage',
    pay: 180,
    ride: { kind: 1, at: 'garage', locked: false, paint: 0 },
    intro: 9,
    outro: 11,
    stages: [
      { k: STAGE.RIDE, goal: 'Take the van' },
      { k: STAGE.PAINT, at: 'spa', goal: 'Repaint at the Pond Spa', own: true, heat: 1 },
      { k: STAGE.GO, at: 'garage', goal: 'Back to the garage', say: 10, own: true },
    ],
  },
  {
    title: 'The Big Dough',
    who: FITCH,
    at: 'garage',
    pay: 300,
    ride: { kind: 1, at: 'garage', locked: false, paint: 9 },
    clock: 23 * 60 + 30,
    intro: 12,
    outro: 15,
    stages: [
      { k: STAGE.RIDE, goal: 'Take the van' },
      { k: STAGE.GO, at: 'factory', goal: 'Get to the factory yard', own: true, secs: 80 },
      { k: STAGE.LOAD, at: 'factory', goal: 'Load the crates', say: 13, n: 3, secs: 60, tip: '{use} hop out' },
      { k: STAGE.GO, at: 'garage', goal: 'Get the dough home', say: 14, own: true, heat: 3 },
    ],
  },
  {
    title: 'Hot Crossed Run',
    who: MOSS,
    at: 'garage',
    pay: 320,
    ride: { kind: 1, at: 'garage', locked: false, paint: 9 },
    intro: 16,
    outro: 17,
    stages: [
      { k: STAGE.RIDE, goal: 'Take the van' },
      { k: STAGE.SHAKE, goal: 'Lose the geese', heat: 3, own: true, tip: 'Alleys. Canals. The Pond Spa.' },
      { k: STAGE.GO, at: 'lighthouse', goal: 'Lie low at the Lighthouse' },
    ],
  },
  {
    title: 'Double-Cross',
    who: FITCH,
    at: 'lighthouse',
    pay: 320,
    ride: { kind: 3, at: 'lighthouse', locked: false, paint: 7 },
    intro: 18,
    outro: 20,
    stages: [
      { k: STAGE.RIDE, goal: 'Take the coupe' },
      { k: STAGE.TAIL, at: 'mansion', goal: 'Tail the limousine', own: false, tip: 'Not too close, not too far' },
      { k: STAGE.SNAP, at: 'mansion', goal: 'Get the picture', say: 19 },
    ],
  },
  {
    title: 'Upper Crust',
    who: NANA,
    at: 'bakery',
    pay: 600,
    ride: { kind: 3, at: 'bakery', locked: false, paint: 0 },
    clock: 18 * 60 + 20,
    intro: 21,
    outro: 23,
    stages: [
      { k: STAGE.RIDE, goal: 'Take the coupe' },
      { k: STAGE.RAM, goal: 'Bump the limousine', n: 3 },
      { k: STAGE.GO, at: 'bandstand', goal: 'Bread to the Bandstand', say: 22, heat: 5 },
    ],
  },
]);

/** Side jobs, in the order of `CaperState.medals`. */
export interface Gig {
  /** sim-types.ts JOB. */
  readonly kind: number;
  readonly id: number;
  readonly at: string;
  readonly title: string;
  /** Pay for bronze, silver, gold. */
  readonly pay: readonly [number, number, number];
}
export const GIGS: readonly Gig[] = Object.freeze([
  { kind: 2, id: 0, at: 'courier-1', title: 'Rolls Round', pay: [40, 70, 110] },
  { kind: 2, id: 1, at: 'courier-2', title: 'Garden Bread', pay: [50, 85, 130] },
  { kind: 2, id: 2, at: 'courier-3', title: 'Dockside Dozen', pay: [60, 100, 150] },
  { kind: 3, id: 0, at: 'taxi', title: 'Taxi shift', pay: [40, 60, 90] },
  { kind: 4, id: 0, at: 'race-1', title: 'Downtown Dash', pay: [50, 90, 160] },
  { kind: 4, id: 1, at: 'race-2', title: 'Mill Run', pay: [60, 110, 180] },
  { kind: 4, id: 2, at: 'race-3', title: 'Harbor Lap', pay: [70, 130, 220] },
]);

export function gigIndex(kind: number, id: number): number {
  return GIGS.findIndex((g) => g.kind === kind && g.id === id);
}
