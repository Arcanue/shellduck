// Byte Runner in a real game session (host loop, keymap resolution, held-key inference, the
// pointer), played by drivers that only send what a person would: key presses and releases, key
// repeats with no releases (Tier B), or mouse buttons and drags. Each driver asks the autopilot's
// planner what a good player would do next and turns that into those events, so these tests show
// that every way in can play the levels from start to deploy.
import { describe, expect, it } from 'vitest';
import type { GameEvent, GameResultEvent, InputCaps, KeyName, Rng } from '../../engine/contracts/index.js';
import { createRng, rect, seedRng } from '../../engine/contracts/index.js';
import { startGameSession, type GameSession } from '../../engine/game/session.js';
import { TEST_THEME, TIER_A_INPUT, fakeDisplay, fakeInput, key, mouse, recordingAudio, type FakeInput } from '../../engine/game/testing/fakes.js';
import { createActionTracker, createHeldKeys } from '../../engine/input/index.js';
import { manualClock, type ManualClock } from '../../engine/loop/index.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { choosePlan, type Plan } from './bot.js';
import { byteRunner } from './engine.js';
import { BYTE_RUNNER_KEYMAP, type RunnerInput } from './module-keymap.js';
import { CUE, type RunnerGame } from './module-state.js';
import { cameraFor, drawnLayout } from './surface-layout.js';

const W = 80;
const H = 24;
const STEP_MS = 1000 / 30;

interface Rig {
  readonly clock: ManualClock;
  readonly input: FakeInput;
  readonly session: GameSession<RunnerGame>;
  readonly events: GameEvent[];
  readonly results: GameResultEvent[];
  readonly display: ReturnType<typeof fakeDisplay>;
}

function setup(caps: InputCaps): Rig {
  const clock = manualClock();
  const surface = createSurface({ size: { width: W, height: H }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
  const display = fakeDisplay(surface);
  const input = fakeInput();
  const heldKeys = createHeldKeys(!caps.releaseEvents);
  const events: GameEvent[] = [];
  const results: GameResultEvent[] = [];
  const session = startGameSession<RunnerGame, RunnerInput>({
    game: byteRunner,
    seed: 0xb17e,
    opts: { mode: 'solo', seats: [{ kind: 'local', name: 'me' }], viewport: { width: W, height: H }, options: {}, perks: [] },
    clock,
    display,
    input,
    tracker: createActionTracker([BYTE_RUNNER_KEYMAP], heldKeys),
    heldKeys,
    inputCaps: caps,
    viewport: rect(0, 0, W, H),
    theme: TEST_THEME,
    audio: recordingAudio(),
    hooks: { onEvent: (e) => events.push(e), onResult: (r) => results.push(r) },
  });
  clock.flush();
  return { clock, input, session, events, results, display };
}

const TIER_B: InputCaps = { ...TIER_A_INPUT, releaseEvents: false, mouse: false, mouseMotion: false, baseLayoutKeys: false };

/** Starts from the ready screen and skips the level card the way a player would (Enter twice). */
function start(rig: Rig, legacy = false): void {
  const tap = (k: KeyName): void => rig.input.emit(legacy ? { ...key(k, { time: rig.clock.now() }), source: 'legacy' } : key(k, { time: rig.clock.now() }));
  expect(rig.display.last).toContain('Enter to start');
  tap('enter');
  rig.clock.advance(700);
  expect(rig.session.state.phase).toBe('intro');
  tap('enter');
  rig.clock.advance(200);
  expect(rig.session.state.phase).toBe('play');
}

/** A planner the drivers share: the autopilot's look-ahead, asked fresh every step. */
function planner(exactStop: boolean): (st: RunnerGame) => Plan {
  const rng: Rng = createRng(seedRng(7));
  return (st) => choosePlan(st.g, 'normal', rng, exactStop);
}

/** Plays until the first level is deployed (or `limitSteps` pass); returns the steps it took. */
function playLevel(rig: Rig, drive: (st: RunnerGame, plan: Plan, step: number) => void, exactStop = true, limitSteps = 30 * 150): number {
  const plan = planner(exactStop);
  const st = (): RunnerGame => rig.session.state;
  let i = 0;
  for (; i < limitSteps && st().levelsCleared === 0; i++) {
    if (st().phase === 'play') drive(st(), plan(st()), i);
    rig.clock.advance(STEP_MS);
  }
  return i;
}

describe('Byte Runner played with real input', () => {
  it('keys with release events (Tier A): holds to run, taps to jump, deploys level 1', () => {
    const rig = setup(TIER_A_INPUT);
    start(rig);
    let held: KeyName | null = null;
    const steps = playLevel(rig, (_st, plan) => {
      const want: KeyName | null = plan.dir > 0 ? 'right' : plan.dir < 0 ? 'left' : null;
      if (want !== held) {
        if (held !== null) rig.input.emit(key(held, { action: 'release', time: rig.clock.now() }));
        if (want !== null) rig.input.emit(key(want, { time: rig.clock.now() }));
        held = want;
      }
      if (plan.jump) {
        rig.input.emit(key('space', { time: rig.clock.now() }));
        rig.input.emit(key('space', { action: 'release', time: rig.clock.now() }));
      }
    });
    expect(rig.session.state.levelsCleared, `stuck at x=${rig.session.state.g.player.x}`).toBe(1);
    expect(rig.events.some((e) => e.type === 'cue' && e.cue === CUE.portal)).toBe(true);
    expect(steps).toBeLessThan(30 * 150);
    rig.session.stop();
  });

  it('keys without release events (Tier B): auto-repeat keeps it running, and it still deploys level 1', () => {
    const rig = setup(TIER_B);
    start(rig, true);
    let held: KeyName | null = null;
    let heldSince = 0;
    let lastTap = -100;
    playLevel(rig, (_st, plan, step) => {
      const want: KeyName | null = plan.dir > 0 ? 'right' : plan.dir < 0 ? 'left' : null;
      const legacy = (k: KeyName): void => rig.input.emit({ ...key(k, { time: rig.clock.now() }), source: 'legacy' });
      if (want !== held) {
        held = want;
        heldSince = step;
        if (want !== null) legacy(want);
      } else if (want !== null && step - heldSince >= 15) {
        // An OS auto-repeat: a 500 ms delay, then a repeat every frame.
        legacy(want);
      }
      // A person taps a few times a second at most; faster taps read as one held key, whose
      // auto-repeats never jump again (the engine cannot tell them apart without releases).
      if (plan.jump && step - lastTap >= 5) {
        legacy('space');
        lastTap = step;
      }
    }, false);
    expect(rig.session.state.levelsCleared, `stuck at x=${rig.session.state.g.player.x}`).toBe(1);
    rig.session.stop();
  });

  it('the mouse alone: hold beside the robot to run there, click above it to jump, deploys level 1', () => {
    const rig = setup(TIER_A_INPUT);
    // Start and skip the card with clicks, too.
    rig.input.emit(mouse('down', 40, 12));
    rig.input.emit(mouse('up', 40, 12));
    rig.clock.advance(700);
    expect(rig.session.state.phase).toBe('intro');
    rig.input.emit(mouse('down', 40, 12));
    rig.input.emit(mouse('up', 40, 12));
    rig.clock.advance(200);
    expect(rig.session.state.phase).toBe('play');

    const lay = drawnLayout(W, H);
    let down = false;
    playLevel(rig, (st, plan) => {
      const cam = cameraFor(st, lay);
      const p = st.g.player;
      // Where to point, in world tiles: well to the side to run, above the head to jump.
      const wx = p.x + 1 + plan.dir * 6;
      const wy = plan.jump ? p.y - 3 : p.y + 1;
      const sx = Math.max(lay.world.x, Math.min(lay.world.x + lay.world.width - 1, Math.round(wx * cam.sc) - cam.x + lay.world.x));
      const sy = Math.max(lay.world.y, Math.min(lay.world.y + lay.world.height - 1, Math.round(wy - cam.y) + lay.world.y));
      if (plan.jump) {
        if (down) rig.input.emit(mouse('up', sx, sy));
        rig.input.emit(mouse('down', sx, sy));
        down = true;
        if (plan.dir === 0) {
          rig.input.emit(mouse('up', sx, sy));
          down = false;
        }
      } else if (plan.dir !== 0) {
        if (down) rig.input.emit(mouse('drag', sx, sy));
        else rig.input.emit(mouse('down', sx, sy));
        down = true;
      } else if (down) {
        rig.input.emit(mouse('up', sx, sy));
        down = false;
      }
    });
    expect(rig.session.state.levelsCleared, `stuck at x=${rig.session.state.g.player.x}`).toBe(1);
    rig.session.stop();
  });

  it('pauses with P and resumes with a click', () => {
    const rig = setup(TIER_A_INPUT);
    start(rig);
    rig.input.emit(key('p'));
    rig.clock.advance(100);
    expect(rig.session.state.paused).toBe(true);
    expect(rig.display.last).toContain('PAUSED');
    rig.input.emit(mouse('down', 40, 12));
    rig.input.emit(mouse('up', 40, 12));
    rig.clock.advance(100);
    expect(rig.session.state.paused).toBe(false);
    rig.session.stop();
  });

  it('reports a finished run once, with its XP, when the last life goes', () => {
    const rig = setup(TIER_A_INPUT);
    start(rig);
    rig.session.state.g.lives = 1;
    rig.session.state.g.player.x = 28;
    rig.input.emit(key('right'));
    rig.clock.advance(6000);
    expect(rig.session.state.phase).toBe('over');
    expect(rig.results).toHaveLength(1);
    expect(rig.results[0]!.outcome).toBe('loss');
    expect(rig.display.last).toMatch(/Level 1 · BOOT SECTOR/);
    rig.session.stop();
  });
});
