/**
 * The attract preview: a little film of shots from fixed cameras, each a real state stepped by the
 * real rules. It opens on a bread van sliding round a canal corner with the Goose Patrol behind it.
 *
 * Fixed cameras because a moving one would repaint the whole slot every frame: held still, a shot
 * costs what moves in it, and a cut costs one repaint every few seconds (4 KB a frame on average:
 * src/hub/game-host.preview-budget.test.ts).
 */

import type { DemoRun, DemoSpec, DrawCtx, Size, Surface } from '../../engine/contracts/index.js';
import { CAR, CARS } from './cars.js';
import { cityOf } from './city.js';
import { CITY_H, CITY_W, T, TILE, type City } from './city-types.js';
import { angleOf, cosA, dist, sinA } from './math.js';
import { drainCaper, initCaper, stepCaper } from './module-state.js';
import { driveTo } from './sim-driver.js';
import { forward } from './sim-car.js';
import { newCar } from './sim-traffic.js';
import { BTN, MODE, WHO, type CaperInput, type CaperState } from './sim-types.js';
import { TITLE_SEED, renderCaper } from './surface-render.js';

export const DEMO_FPS = 12;
export const DEMO_STEPS_PER_FRAME = 5;
export const DEMO_LOOP_MS = 30_000;
/** Which reel plays: the seed's place in this list decides the order of the shots. */
export const DEMO_SEEDS: readonly number[] = Object.freeze([1, 2, 3]);

/** One shot: a street corner, what drives through it, and the hour. */
interface Shot {
  /** Rank among the corners by the canal (0 the prettiest). */
  readonly corner: number;
  readonly kind: number;
  readonly paint: number;
  readonly heat: number;
  readonly clock: number;
  /** Steps it lasts. */
  readonly steps: number;
}

const SHOTS: readonly Shot[] = Object.freeze([
  { corner: 0, kind: CAR.VAN, paint: 0, heat: 2.2, clock: 17 * 60, steps: 170 },
  { corner: 1, kind: CAR.COUPE, paint: 3, heat: 3.2, clock: 18 * 60 + 40, steps: 160 },
  { corner: 2, kind: CAR.ICECREAM, paint: 0, heat: 3.3, clock: 22 * 60, steps: 170 },
  { corner: 3, kind: CAR.TAXI, paint: 0, heat: 1.2, clock: 11 * 60, steps: 160 },
  { corner: 4, kind: CAR.TRACTOR, paint: 0, heat: 1.2, clock: 18 * 60, steps: 180 },
  { corner: 5, kind: CAR.SCOOTER, paint: 2, heat: 2.2, clock: 14 * 60, steps: 150 },
  { corner: 6, kind: CAR.VAN, paint: 9, heat: 2.2, clock: 23 * 60, steps: 170 },
  { corner: 7, kind: CAR.CRUISER, paint: 0, heat: 2.2, clock: 16 * 60, steps: 160 },
]);
/** Every reel starts with the van; after it the shots come in another order. */
const REELS: readonly (readonly number[])[] = Object.freeze([[0, 1, 2, 3, 6, 4, 5, 7], [0, 2, 5, 1, 7, 6, 3, 4], [0, 6, 3, 1, 4, 2, 7, 5]]);
export const DEMO_STEPS = SHOTS.reduce((n, s) => n + s.steps, 0);

/** A bend: the crossing, and the ways in and out of it, a right angle apart. */
export interface Bend {
  readonly x: number;
  readonly y: number;
  readonly from: { readonly x: number; readonly y: number };
  readonly to: { readonly x: number; readonly y: number };
}

/** Bends with canal in view, best first. */
export function canalBends(city: City): Bend[] {
  const out: { score: number; bend: Bend }[] = [];
  city.nodes.forEach((n) => {
    if (n.x < 320 || n.y < 320 || n.x > CITY_W * TILE - 320 || n.y > CITY_H * TILE - 320) return;
    // Water nearby: enough to see, not so much that it is the lake.
    let wet = 0;
    const tx = Math.floor(n.x / TILE);
    const ty = Math.floor(n.y / TILE);
    for (let j = -5; j <= 5; j++) for (let i = -8; i <= 8; i++) if (city.kind[(ty + j) * CITY_W + tx + i] === T.WATER) wet++;
    if (wet < 14 || wet > 90) return;
    const arms = city.edges.filter((e) => city.nodes[e.a] === n || city.nodes[e.b] === n).map((e) => ({ e, far: city.nodes[e.a] === n ? city.nodes[e.b]! : city.nodes[e.a]! }));
    const long = arms.filter((a) => dist(a.far.x, a.far.y, n.x, n.y) > 90);
    const across = long.find((a) => !a.e.vertical);
    const upright = long.find((a) => a.e.vertical);
    if (across === undefined || upright === undefined) return;
    const other = (a: { far: { x: number; y: number } }): { x: number; y: number } => ({ x: a.far.x, y: a.far.y });
    out.push({ score: wet - arms.length * 6, bend: { x: n.x, y: n.y, from: other(across), to: other(upright) } });
  });
  out.sort((a, b) => b.score - a.score || a.bend.x - b.bend.x || a.bend.y - b.bend.y);
  // Not twice the same corner of town.
  const kept: Bend[] = [];
  for (const { bend } of out) if (kept.every((k) => dist(k.x, k.y, bend.x, bend.y) > 160)) kept.push(bend);
  return kept;
}

/** Sets a shot up: the player's vehicle on its way in, the patrol behind it, nobody in the way. */
function stage(shot: Shot): { state: CaperState; bend: Bend } {
  const state = initCaper(TITLE_SEED);
  const city = cityOf(TITLE_SEED);
  const bends = canalBends(city);
  const bend = bends[shot.corner % bends.length]!;
  const a = angleOf(bend.x - bend.from.x, bend.y - bend.from.y);
  const cos = cosA(a);
  const sin = sinA(a);
  const back = Math.min(74, dist(bend.x, bend.y, bend.from.x, bend.from.y) - 12);
  /** `far` behind the bend, on the right-hand lane. */
  const spot = (far: number): [number, number] => [bend.x - cos * far - sin * 5, bend.y - sin * far + cos * 5];
  state.mode = MODE.PLAY;
  state.modeT = 100;
  state.clock = shot.clock;
  state.cars = state.cars.filter((c) => c.who === WHO.NONE && dist(c.x, c.y, bend.x, bend.y) < 200);
  const [x, y] = spot(back);
  const speed = CARS[shot.kind]!.top * 0.86;
  const mine = newCar(state, shot.kind, shot.paint, x, y, a, WHO.PLAYER);
  mine.vx = cos * speed;
  mine.vy = sin * speed;
  state.player = { ...state.player, x, y, a, car: mine.id, hop: 0 };
  if (shot.heat > 0) {
    state.heat.pts = shot.heat;
    state.heat.peak = Math.floor(shot.heat);
    state.heat.lx = x;
    state.heat.ly = y;
    state.heat.wait = 400;
    state.heat.blockWait = 4000;
    for (let i = 0; i < Math.min(2, Math.floor(shot.heat)); i++) {
      const [gx, gy] = spot(back + 26 + i * 22);
      const c = newCar(state, CAR.CRUISER, 0, gx, gy, a, WHO.PATROL);
      c.vx = cos * speed;
      c.vy = sin * speed;
    }
  }
  drainCaper(state);
  return { state, bend };
}

/** The stunt driver: down the street, sideways round the bend, away. */
function stunt(state: CaperState, bend: Bend): CaperInput {
  const city = cityOf(state.seed);
  const mine = state.cars.find((c) => c.id === state.player.car);
  if (mine === undefined) return { b: 0 };
  const o = driveTo(city, { ...mine }, bend.to.x, bend.to.y, { speed: CARS[mine.kind]!.top, keep: 4, bold: true });
  let b = o.go > 0.2 ? BTN.UP : o.go < -0.2 && forward(mine) > 40 ? BTN.DOWN : 0;
  if (o.steer > 0.12) b |= BTN.RIGHT;
  else if (o.steer < -0.12) b |= BTN.LEFT;
  if (o.slide) b |= BTN.BRAKE;
  return { b };
}

/** One preview run (exported for tests). */
export class CaperDemoRun implements DemoRun {
  private readonly reel: readonly number[];
  private at = 0;
  private left = 0;
  private steps = 0;
  private scene: { state: CaperState; bend: Bend };

  constructor(_size: Size, seed: number) {
    this.reel = REELS[Math.max(0, DEMO_SEEDS.indexOf(seed)) % REELS.length]!;
    this.scene = this.cut();
  }

  private cut(): { state: CaperState; bend: Bend } {
    const shot = SHOTS[this.reel[this.at++ % this.reel.length]!]!;
    this.left = shot.steps;
    return stage(shot);
  }

  get state(): CaperState {
    return this.scene.state;
  }

  get finished(): boolean {
    return this.steps >= DEMO_STEPS;
  }

  step(): void {
    for (let i = 0; i < DEMO_STEPS_PER_FRAME && !this.finished; i++) {
      if (this.left <= 0) this.scene = this.cut();
      const { state, bend } = this.scene;
      stepCaper(state, [{ player: 0, input: stunt(state, bend) }]);
      drainCaper(state);
      this.left--;
      this.steps++;
    }
  }

  draw(view: Surface, ctx: DrawCtx): void {
    const { bend, state } = this.scene;
    renderCaper(state, view, { ...ctx, mode: 'attract' }, { at: { x: bend.x, y: bend.y } });
  }
}

export const CAPER_DEMO: DemoSpec<CaperInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new CaperDemoRun(size, seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
