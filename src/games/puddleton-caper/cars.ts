/**
 * The vehicles: what each one is and how it drives. Units are world units (8 a tile) and seconds;
 * the step converts them once (sim-car.ts).
 *
 * They are meant to feel apart: the scooter turns on a crumb but bounces off everything, the coupe is
 * fast and loves to slide, the garbage truck shoves cars aside and takes an age to stop, the tractor
 * climbs over anything soft and never slides at all.
 */

/** Vehicle kinds. The order is the saved id: add at the end. */
export const CAR = Object.freeze({
  SCOOTER: 0,
  VAN: 1,
  TAXI: 2,
  COUPE: 3,
  TRACTOR: 4,
  TRUCK: 5,
  ICECREAM: 6,
  CRUISER: 7,
  LIMO: 8,
});

export interface CarSpec {
  readonly name: string;
  /** Length and width in units. */
  readonly len: number;
  readonly wid: number;
  /** Top speed, u/s, and how fast it gets there, u/s². */
  readonly top: number;
  readonly accel: number;
  readonly brake: number;
  /** Most it turns, angle units a second. */
  readonly turn: number;
  /** Share of the sideways slide that is left after a 60th of a second: gripping, and with the handbrake. */
  readonly grip: number;
  readonly slide: number;
  readonly mass: number;
  /** How much of its speed it keeps on grass and dirt. */
  readonly rough: number;
  /** Bumps it can take. */
  readonly hp: number;
}

export const CARS: readonly CarSpec[] = Object.freeze([
  Object.freeze({ name: 'Scooter', len: 9, wid: 4, top: 84, accel: 92, brake: 210, turn: 2700, grip: 0.8, slide: 0.955, mass: 0.35, rough: 0.8, hp: 60 }),
  Object.freeze({ name: 'Bread van', len: 14, wid: 7, top: 84, accel: 70, brake: 170, turn: 2050, grip: 0.86, slide: 0.968, mass: 1.3, rough: 0.72, hp: 120 }),
  Object.freeze({ name: 'Taxi', len: 13, wid: 6.4, top: 94, accel: 88, brake: 200, turn: 2250, grip: 0.86, slide: 0.966, mass: 1, rough: 0.68, hp: 100 }),
  Object.freeze({ name: 'Coupe', len: 12.5, wid: 6.4, top: 114, accel: 116, brake: 230, turn: 2350, grip: 0.89, slide: 0.976, mass: 0.9, rough: 0.6, hp: 80 }),
  Object.freeze({ name: 'Tractor', len: 11, wid: 7, top: 54, accel: 76, brake: 160, turn: 2250, grip: 0.62, slide: 0.86, mass: 1.6, rough: 1, hp: 180 }),
  Object.freeze({ name: 'Garbage truck', len: 17, wid: 8, top: 68, accel: 46, brake: 130, turn: 1650, grip: 0.82, slide: 0.95, mass: 2.6, rough: 0.75, hp: 220 }),
  Object.freeze({ name: 'Ice-cream truck', len: 14, wid: 7, top: 74, accel: 58, brake: 160, turn: 1950, grip: 0.86, slide: 0.966, mass: 1.3, rough: 0.72, hp: 120 }),
  Object.freeze({ name: 'Patrol cruiser', len: 13, wid: 6.4, top: 102, accel: 100, brake: 230, turn: 2350, grip: 0.86, slide: 0.968, mass: 1.1, rough: 0.7, hp: 110 }),
  Object.freeze({ name: "Duchess's limousine", len: 18, wid: 6.6, top: 92, accel: 80, brake: 180, turn: 2000, grip: 0.86, slide: 0.966, mass: 1.5, rough: 0.7, hp: 400 }),
]);
