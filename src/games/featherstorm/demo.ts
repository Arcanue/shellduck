/**
 * Featherstorm's attract preview: the real game, played by the autopilot (bot.ts), at 12 frames a
 * second.
 *
 * A custom demo rather than the host's 'bot' kind, so that each run can open somewhere worth
 * watching instead of always at the first door: one run starts at the intake, one at the door of
 * the pump room with the gallery already cleared, one at the sluice gate with the valve wheel in
 * hand. From its opening the autopilot plays on by the ordinary rules, so what the preview shows is
 * a stretch of a real run. A run ends a little after the hatch (or a soaking), or after
 * DEMO_RUN_STEPS, whichever comes first.
 *
 * Everything is a pure function of the seed: same seed, same preview.
 */

import type { DemoRun, DemoSpec, DrawCtx, Rng, Size, Surface } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { featherstormBot } from './bot.js';
import { T_GATE, type Level } from './level.js';
import { LEVEL, drainFeatherstorm, initFeatherstorm, stepFeatherstorm } from './module-state.js';
import { CARD_DELAY, DOOR, SIM_HZ, WEAPONS, W_CANNON } from './sim-tuning.js';
import { MODE, type FsInput, type FsState } from './sim-types.js';
import { renderFeatherstorm } from './surface-render.js';

/** Preview frame rate, and simulation steps per preview frame. */
export const DEMO_FPS = 12;
export const DEMO_STEPS_PER_FRAME = SIM_HZ / DEMO_FPS;
/** Longest a run is shown, in steps (22 seconds). */
export const DEMO_RUN_STEPS = 22 * SIM_HZ;
/** Longest a run may last before the host moves on. */
export const DEMO_LOOP_MS = 30_000;
/** Steps a run lingers on its end card. */
export const DEMO_LINGER_STEPS = CARD_DELAY + 2 * SIM_HZ;
/** Seeds of the preview runs; `seed % 3` picks the opening. */
export const DEMO_SEEDS: readonly number[] = Object.freeze([0xf0, 0xf1, 0xf2]);

/** The openings, by `seed % 3`. */
export const DEMO_STAGES: readonly string[] = Object.freeze(['intake', 'pump room', 'sluice gate']);

function pop(state: FsState, index: number): void {
  const e = state.enemies[index];
  if (e === undefined || e.mode === MODE.GONE) return;
  e.mode = MODE.GONE;
  e.hp = 0;
  state.pops++;
}

function take(state: FsState, level: Level, kinds: readonly string[], zone?: string): void {
  level.pickups.forEach((p, i) => {
    const inZone = zone === undefined || level.zones[level.zoneOf[p.y * level.w + p.x]! - 1]?.name === zone;
    if (kinds.includes(p.kind) && inZone) state.taken[i] = true;
  });
}

function place(state: FsState, x: number, y: number, angle: number): void {
  const p = state.player;
  p.x = (x << 16) | 0x8000;
  p.y = (y << 16) | 0x8000;
  p.angle = angle;
  state.zone = LEVEL.zoneOf[y * LEVEL.w + x]!;
}

/**
 * Puts a fresh state at the opening of stage `which` (0: the start of the level). The later stages
 * are states a run really passes through, give or take the exact numbers: the rooms behind the
 * player are cleared and what they held is in its pockets.
 */
export function stageOpening(state: FsState, which: number): void {
  const level = LEVEL;
  state.phase = 'play';
  const inZone = (name: string): number[] => level.enemies.map((e, i) => (level.zones[level.zoneOf[e.y * level.w + e.x]! - 1]?.name === name ? i : -1)).filter((i) => i >= 0);
  if (which >= 1) {
    // The gallery is clear and the cache has been found.
    for (const i of inZone('Reed Gallery')) pop(state, i);
    take(state, level, ['crumb', 'canister', 'bread'], 'Reed Cache');
    const cache = level.zones.findIndex((z) => z.secret === true);
    if (cache >= 0) {
      state.secretFound[cache] = true;
      state.secrets = 1;
    }
    state.player.water = 30;
    const door = level.doors.findIndex((d) => d.x === 14 && d.y === 6);
    if (door >= 0) {
      state.doorOpen[door] = DOOR.travel;
      state.doorHold[door] = DOOR.hold;
    }
    place(state, 13, 6, 0);
  }
  if (which >= 2) {
    // The pump room and the vault too: the Squirt Cannon and the valve wheel are in hand.
    for (const i of [...inZone('Pump Room'), ...inZone('Filter Vault')]) pop(state, i);
    take(state, level, ['cannon', 'canister'], 'Pump Room');
    take(state, level, ['valve', 'bread'], 'Filter Vault');
    const p = state.player;
    p.hasCannon = true;
    p.weapon = W_CANNON;
    p.water = WEAPONS[W_CANNON]!.capacity;
    p.valve = true;
    const gate = level.doors.find((d) => level.tiles[d.y * level.w + d.x] === T_GATE);
    if (gate !== undefined) place(state, gate.x, gate.y - 2, 1024);
  }
}

/** One preview run (exported for tests). */
export class FeatherstormDemoRun implements DemoRun {
  readonly state: FsState;
  readonly stage: number;
  private readonly rng: Rng;
  private steps = 0;

  constructor(_size: Size, seed: number) {
    this.state = initFeatherstorm(seed, {});
    this.stage = (seed >>> 0) % DEMO_STAGES.length;
    this.rng = createRng(seedRng(hash32(`featherstorm/demo/bot/${seed >>> 0}`)));
    stageOpening(this.state, this.stage);
    drainFeatherstorm(this.state);
  }

  /** True once the run has had its time, or its end card has. */
  get finished(): boolean {
    const st = this.state;
    return this.steps >= DEMO_RUN_STEPS || ((st.phase === 'won' || st.phase === 'lost') && st.endT >= DEMO_LINGER_STEPS);
  }

  step(): void {
    for (let i = 0; i < DEMO_STEPS_PER_FRAME && !this.finished; i++) {
      const st = this.state;
      const input: FsInput | null = st.phase === 'play' ? featherstormBot(st, 0, 'normal', this.rng) : null;
      stepFeatherstorm(st, input === null ? [] : [{ player: 0, input }]);
      drainFeatherstorm(st);
      this.steps++;
    }
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderFeatherstorm(this.state, view, { ...ctx, mode: 'attract' });
  }
}

export const FEATHERSTORM_DEMO: DemoSpec<FsInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new FeatherstormDemoRun(size, seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
