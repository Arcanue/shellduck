/**
 * Byte Runner's attract preview: the real game, driven by the autopilot (bot.ts), at 12 fps.
 *
 * A custom demo rather than the host's 'bot' kind, for three reasons:
 * - **A scripted opening.** Every run starts already playing (no ready screen, no level card) at the
 *   start of one of the four levels (one seed each), so the first three seconds of any preview show
 *   the robot running, jumping and grabbing bits in that level's colours.
 * - **The budget.** The planner plays each candidate move forward through the physics, which costs
 *   about a millisecond a decision: too much for a preview on a busy machine (CR-02, the host fell
 *   back to the title card). The sim is deterministic, so the autopilot's inputs for each preview seed
 *   are recorded once (demo-tapes.ts, a tape per seed, like a golden) and the preview replays them:
 *   a preview frame costs the physics and the drawing only. The live autopilot (planning every third
 *   step, holding the direction in between) recorded them and still runs for a seed with no tape.
 *   demo.test.ts checks every tape against a fresh live recording and measures step plus draw.
 * - **A proper ending.** The run lingers on the results card or the game-over card and then ends,
 *   where the host's bot demo would cut away at the first result.
 * Everything is a pure function of the seed: same seed, same preview.
 */

import type { DemoRun, DemoSpec, DrawCtx, Rng, Size, Surface } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { choosePlan, planInput, type Plan } from './bot.js';
import { LEVELS } from './levels.js';
import { DEMO_TAPES } from './demo-tapes.js';
import { createGame } from './logic.js';
import { Btn, type RunnerInput } from './module-keymap.js';
import { SIM_HZ, drainRunner, initRunner, stepRunner, type RunnerGame } from './module-state.js';
import { renderRunner } from './surface-render.js';

/** Preview frame rate (12: at 10 each frame scrolls further and the 200×60 preview went over its 4 KB average). */
export const DEMO_FPS = 12;
/** Longest a run may last before the host moves on. */
export const DEMO_LOOP_MS = 30_000;
/** Steps the run lingers on a results or game-over card before it ends. */
export const DEMO_LINGER_STEPS = 2 * SIM_HZ;
/** Steps between two plans (the direction is held in between). */
export const DEMO_PLAN_EVERY = 3;
/**
 * Seeds of the preview runs, one per level (the level is the seed modulo the level count). The
 * autopilot's tie-breaks depend on the seed; these are seeds on which it reaches the deploy portal
 * inside the loop (demo.test.ts checks every one).
 */
export const DEMO_SEEDS: readonly number[] = Object.freeze([0xb170, 0xb171, 0xb186, 0xb177]);

/** The level a seed's preview plays. */
export function demoLevel(seed: number): number {
  return (seed >>> 0) % LEVELS.length;
}

/**
 * One step of a tape: '.' sends nothing (not in play); 'a'..'f' send planInput of a direction (-1, 0,
 * 1) and a jump press, code = (dir + 1) * 2 + jump. A tape is run-length coded: each code is followed
 * by its count when that is more than 1 ("c40f1" is written "c40f").
 */
const TAPE_CODES = '.abcdef';

function tapeCode(input: RunnerInput | null): string {
  if (input === null) return '.';
  const b = input.b;
  const dir = b & Btn.left ? -1 : b & Btn.right ? 1 : 0;
  return TAPE_CODES[1 + (dir + 1) * 2 + (b & Btn.jump ? 1 : 0)]!;
}

function tapeInput(code: string): RunnerInput | null {
  const i = TAPE_CODES.indexOf(code);
  if (i <= 0) return null;
  const k = i - 1;
  return planInput({ dir: (Math.floor(k / 2) - 1) as -1 | 0 | 1, jump: (k & 1) === 1, dj: null });
}

/** A run-length coded tape (see TAPE_CODES). */
export function encodeTape(codes: readonly string[]): string {
  let out = '';
  for (let i = 0; i < codes.length; ) {
    let j = i + 1;
    while (j < codes.length && codes[j] === codes[i]) j++;
    out += codes[i]! + (j - i > 1 ? String(j - i) : '');
    i = j;
  }
  return out;
}

/** The step codes of a tape; throws on a malformed tape. */
export function decodeTape(tape: string): string[] {
  const out: string[] = [];
  const re = /([.a-f])(\d*)/gy;
  let m: RegExpExecArray | null;
  while (re.lastIndex < tape.length && (m = re.exec(tape)) !== null) {
    const n = m[2] === '' ? 1 : Number(m[2]);
    for (let i = 0; i < n; i++) out.push(m[1]!);
  }
  if (re.lastIndex !== tape.length) throw new Error(`byte-runner: bad demo tape at ${re.lastIndex}`);
  return out;
}

/** Options of a preview run (tests and the tape recorder). */
export interface RunnerDemoOptions {
  /** Plan live even when the seed has a tape (records a tape; checks one). */
  readonly live?: boolean;
}

/** One preview run (exported for tests). */
export class RunnerDemoRun implements DemoRun {
  readonly state: RunnerGame;
  private readonly rng: Rng;
  private plan: Plan | undefined;
  private steps = 0;
  private acc = 0;
  /** The recorded inputs being replayed, or undefined while planning live. */
  private tape: string[] | undefined;
  /** What this run sent, one code a step (the recorder reads it). */
  readonly sent: string[] = [];

  constructor(_size: Size, seed: number, opts: RunnerDemoOptions = {}) {
    const recorded = opts.live === true ? undefined : DEMO_TAPES[seed >>> 0];
    this.tape = recorded === undefined ? undefined : decodeTape(recorded);
    this.state = initRunner(seed, { mode: 'attract' });
    this.rng = createRng(seedRng(hash32(`byte-runner/demo/bot/${seed >>> 0}`)));
    const st = this.state;
    stepRunner(st, [{ player: 0, input: { b: Btn.go } }]);
    drainRunner(st);
    st.g = createGame(demoLevel(seed));
    st.levelBits0 = 0;
    st.phase = 'play';
    st.phaseFrames = 0;
    st.focusY = st.g.player.y;
  }

  /** True once the run has lingered on its card, or the loop's time is up. */
  get finished(): boolean {
    const st = this.state;
    if ((st.phase === 'clear' || st.phase === 'over') && st.phaseFrames >= DEMO_LINGER_STEPS) return true;
    return this.steps >= (DEMO_LOOP_MS / 1000) * SIM_HZ;
  }

  step(): void {
    // 30 steps a second at 12 frames a second: 2 or 3 steps a frame.
    this.acc += SIM_HZ;
    while (this.acc >= DEMO_FPS && !this.finished) {
      this.acc -= DEMO_FPS;
      const st = this.state;
      let input: RunnerInput | null = null;
      const taped = this.tape?.[this.steps];
      if (this.tape !== undefined && taped === undefined) this.tape = undefined; // past its end: plan live
      if (taped !== undefined) input = tapeInput(taped);
      else if (st.phase === 'play') {
        if (this.plan === undefined || this.steps % DEMO_PLAN_EVERY === 0) {
          this.plan = choosePlan(st.g, 'normal', this.rng);
          input = planInput(this.plan);
        } else {
          // Hold the planned direction; the jump was pressed on the planning step.
          input = planInput({ dir: this.plan.dir, jump: false, dj: null });
        }
      } else this.plan = undefined;
      stepRunner(st, input === null ? [] : [{ player: 0, input }]);
      drainRunner(st);
      this.sent.push(tapeCode(input));
      this.steps++;
    }
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderRunner(this.state, view, { ...ctx, mode: 'attract' });
  }
}

/** Records the live autopilot's preview of `seed`: what demo-tapes.ts holds for it. */
export function recordDemoTape(seed: number): string {
  const run = new RunnerDemoRun({ width: 60, height: 20 }, seed, { live: true });
  while (!run.finished) run.step();
  return encodeTape(run.sent);
}

export const BYTE_RUNNER_DEMO: DemoSpec<RunnerInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new RunnerDemoRun(size, seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
