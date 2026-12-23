import { describe, expect, it } from 'vitest';
import type { ActionId, InputCaps, InputEvent, MouseButton, PointerState } from '../../engine/contracts/index.js';
import { TEST_THEME, TIER_A_INPUT, fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { helpEntries } from '../../engine/input/keymaps.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { byteRunner } from './engine.js';
import {
  ACTION_DOWN,
  ACTION_GO,
  ACTION_JUMP,
  ACTION_LEFT,
  ACTION_PAUSE,
  ACTION_POINT,
  ACTION_QUIT,
  ACTION_RESTART,
  ACTION_RIGHT,
  BYTE_RUNNER_KEYMAP,
  Btn,
  keyLegends,
  runnerInput,
  runnerSample,
  type RunnerInput,
} from './module-keymap.js';
import { CLEAR_SKIP, OVER_SKIP, initRunner, stepRunner, type RunnerGame } from './module-state.js';
import { cameraFor, drawnLayout, runnerLayout, worldPointAt } from './surface-layout.js';

const VIEW = { width: 80, height: 24 };
const TIER_B: InputCaps = { ...TIER_A_INPUT, releaseEvents: false };

/** `input` for one event, through a tracker over the game's keymap. */
function feed(ev: InputEvent): RunnerInput | null {
  const tracker = fakeTracker([BYTE_RUNNER_KEYMAP]);
  return runnerInput(ev, { actions: tracker.feed(ev), view: VIEW });
}

/** `sample` after `events` this step (keys through a tracker; the pointer as given). */
function sample(events: readonly InputEvent[], caps: InputCaps = TIER_A_INPUT, pointer?: Partial<PointerState>, held: readonly ActionId[] = []): RunnerInput | null {
  const tracker = fakeTracker([BYTE_RUNNER_KEYMAP]);
  for (const ev of events) tracker.feed(ev);
  const buttons = new Set<MouseButton>(pointer?.buttons ?? []);
  const ptr: PointerState = { known: false, x: 0, y: 0, inside: false, moveX: 0, moveY: 0, wheelX: 0, wheelY: 0, ...pointer, buttons };
  return runnerSample({
    isHeld: (a) => held.includes(a) || tracker.isHeld(a),
    pressed: (a) => tracker.pressed(a),
    released: (a) => tracker.released(a),
    pointer: ptr,
    view: VIEW,
    caps,
  });
}

describe('byte-runner keys', () => {
  it('binds every action, describes each for help, and repeats only the run keys', () => {
    const bound = new Set(BYTE_RUNNER_KEYMAP.bindings.map((b) => b.action));
    for (const a of BYTE_RUNNER_KEYMAP.actions) {
      expect(bound.has(a.id), a.id).toBe(true);
      expect(a.description, a.id).toBeTruthy();
    }
    expect(BYTE_RUNNER_KEYMAP.actions.filter((a) => a.repeat === true).map((a) => a.id).sort()).toEqual([ACTION_LEFT, ACTION_RIGHT].sort());
    expect(byteRunner.keymap).toBe(BYTE_RUNNER_KEYMAP);
  });

  it('help lists the keys the game reads: arrows, WASD by position, vi keys, Space, Enter, P, R, Q and the mouse', () => {
    const help = new Map(helpEntries([BYTE_RUNNER_KEYMAP]).map((e) => [e.action, e.keys]));
    expect(help.get(ACTION_LEFT)).toEqual(expect.arrayContaining(['←', 'h']));
    expect(help.get(ACTION_RIGHT)).toEqual(expect.arrayContaining(['→', 'l']));
    expect(help.get(ACTION_JUMP)).toEqual(expect.arrayContaining(['Space', '↑', 'k']));
    expect(help.get(ACTION_DOWN)).toEqual(expect.arrayContaining(['↓', 'j']));
    expect(help.get(ACTION_GO)?.join(' ')).toMatch(/Enter/);
    expect(help.get(ACTION_PAUSE)).toEqual(['p']);
    expect(help.get(ACTION_RESTART)).toEqual(['r']);
    expect(help.get(ACTION_QUIT)).toEqual(['q']);
    expect(help.get(ACTION_POINT)?.length).toBe(1);
    expect(keyLegends(ACTION_JUMP, 1)).toEqual(expect.arrayContaining(['Space', '↑']));
  });

  it('runs with arrows, A/D by position and h/l; jumps with Space, Up, W and k; drops with Down, S and j', () => {
    const one = (k: Parameters<typeof key>[0], code?: Parameters<typeof key>[0]) => sample([key(k, code === undefined ? {} : { code })]);
    expect(one('right')).toEqual({ b: Btn.right });
    expect(one('left')).toEqual({ b: Btn.left });
    expect(one('l')).toEqual({ b: Btn.right });
    expect(one('h')).toEqual({ b: Btn.left });
    expect(one('q', { code: 'a' } as never)).toBeNull();
    expect(sample([key('q', { code: 'a' })])).toEqual({ b: Btn.left });
    expect(sample([key('e', { code: 'd' })])).toEqual({ b: Btn.right });
    for (const k of ['space', 'up', 'k'] as const) expect(one(k)).toEqual({ b: Btn.jump });
    expect(sample([key('z', { code: 'w' })])).toEqual({ b: Btn.jump });
    for (const k of ['down', 'j'] as const) expect(one(k)).toEqual({ b: Btn.down });
  });

  it('maps Enter, P and R through input, and leaves Q to the host', () => {
    expect(feed(key('enter'))).toEqual({ b: Btn.go });
    expect(feed(key('p'))).toEqual({ b: Btn.pause });
    expect(feed(key('r'))).toEqual({ b: Btn.restart });
    expect(feed(key('q'))).toBeNull();
    expect(feed(key('right'))).toBeNull();
  });

  it('Tier A: a held key keeps running, its release sends a stop', () => {
    expect(sample([], TIER_A_INPUT, undefined, [ACTION_RIGHT])).toEqual({ b: Btn.right });
    expect(sample([key('right'), key('right', { action: 'release' })])).toEqual({ b: Btn.right });
    expect(sample([key('right', { action: 'release' })])).toEqual({ b: Btn.stop });
  });

  it('Tier B (no releases): each press or auto-repeat runs, and nothing waits on a release', () => {
    expect(sample([key('right')], TIER_B)).toEqual({ b: Btn.right });
    expect(sample([key('right', { action: 'repeat' })], TIER_B)).toEqual({ b: Btn.right });
    // A held key the host inferred is not trusted for running on Tier B: only presses and repeats.
    expect(sample([], TIER_B, undefined, [ACTION_RIGHT])).toBeNull();
    expect(byteRunner.meta.needsReleaseEvents).toBe(false);
  });
});

describe('byte-runner mouse', () => {
  it('in a tall view a click still means the world point drawn under it', () => {
    const st = initRunner(1, { mode: 'solo' });
    for (const [width, height] of [[80, 23], [117, 28], [117, 39], [157, 47], [197, 59]] as const) {
      const drawn = drawnLayout(width, height);
      const sim = runnerLayout(width, height);
      for (let y = drawn.world.y; y < height; y++) {
        const got = runnerSample({ isHeld: () => false, pressed: (a: string) => a === ACTION_POINT, released: () => false, pointer: { known: true, inside: true, x: 20, y, buttons: new Set(['left']), moveX: 0, moveY: 0, wheelX: 0, wheelY: 0 }, view: { width, height }, caps: TIER_A_INPUT } as never)!;
        const seen = worldPointAt(drawn, cameraFor(st, drawn), 20, y)!;
        const meant = worldPointAt(sim, cameraFor(st, sim), got.pt!.x, got.pt!.y)!;
        expect(meant.x, `${width}x${height} row ${y}`).toBe(seen.x);
        // Sky over the step's own window counts as its first row: above the robot either way.
        const top = worldPointAt(sim, cameraFor(st, sim), 20, sim.world.y)!.y;
        expect(meant.y, `${width}x${height} row ${y}`).toBe(Math.max(top, seen.y));
      }
    }
  });

  it('holding the button in the world sends the pointer each step; a fresh press adds the press bit', () => {
    expect(sample([mouse('down', 50, 12)], TIER_A_INPUT, { known: true, inside: true, x: 50, y: 12, buttons: new Set(['left']) })).toEqual({ b: Btn.press, pt: { x: 50, y: 12, w: 80, h: 24 } });
    expect(sample([], TIER_A_INPUT, { known: true, inside: true, x: 52, y: 12, buttons: new Set(['left']) })).toEqual({ b: 0, pt: { x: 52, y: 12, w: 80, h: 24 } });
    expect(sample([], TIER_A_INPUT, { known: true, inside: true, x: 52, y: 12 })).toBeNull();
  });

  it('letting go stops the run', () => {
    const tracker = fakeTracker([BYTE_RUNNER_KEYMAP]);
    tracker.feed(mouse('down', 50, 12));
    tracker.endStep();
    tracker.feed(mouse('up', 50, 12));
    // The fake tracker latches releases for keys only; the real one latches the mouse too.
    expect(runnerSample({ isHeld: () => false, pressed: () => false, released: (a) => a === ACTION_POINT, pointer: { known: true, inside: true, x: 50, y: 12, buttons: new Set(), moveX: 0, moveY: 0, wheelX: 0, wheelY: 0 }, view: VIEW, caps: TIER_A_INPUT })).toEqual({ b: Btn.stop });
  });
});

describe('byte-runner: what the cards say works', () => {
  const st = (): RunnerGame => initRunner(1, { mode: 'solo' });
  const step = (s: RunnerGame, input: RunnerInput | null): void => stepRunner(s, input === null ? [] : [{ player: 0, input }]);
  const click = (x: number, y: number): RunnerInput => ({ b: Btn.press, pt: { x, y, w: 80, h: 24 } });
  const cardText = (s: RunnerGame, w = 120, h = 40): string => {
    const view = createSurface({ size: { width: w, height: h }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
    byteRunner.render(s, view, { timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode: 'solo' });
    return view.toText();
  };

  it("ready: 'Enter to start', and Space or a click do too", () => {
    expect(cardText(st())).toContain('Enter to start');
    for (const input of [sample([key('space')]), feed(key('enter')), click(40, 12)]) {
      const s = st();
      step(s, input);
      expect(s.phase).toBe('intro');
    }
  });

  it("paused: 'P resume', and a click does too; R restarts", () => {
    const s = st();
    step(s, { b: Btn.go });
    for (let i = 0; i < 90; i++) step(s, null);
    step(s, feed(key('p')));
    expect(s.paused).toBe(true);
    expect(cardText(s)).toMatch(/P resume.*R restart/);
    step(s, feed(key('p')));
    expect(s.paused).toBe(false);
    step(s, feed(key('p')));
    step(s, click(40, 12));
    expect(s.paused).toBe(false);
    step(s, feed(key('p')));
    step(s, feed(key('r')));
    expect(s.paused).toBe(false);
    expect(s.run).toBe(1);
  });

  it("results: 'Space: next level'; game over: 'Enter: play again'", () => {
    const s = st();
    step(s, { b: Btn.go });
    for (let i = 0; i < 90; i++) step(s, null);
    s.g.player.x = s.g.world.portal.x - 3;
    s.g.player.y = s.g.world.portal.y - 1;
    for (let i = 0; i < 200 && !(s.phase === 'clear' && s.phaseFrames >= CLEAR_SKIP); i++) step(s, { b: Btn.right });
    expect(cardText(s)).toContain('Space: next level');
    step(s, sample([key('space')]));
    expect(s.phase).toBe('intro');
    expect(s.g.levelIndex).toBe(1);

    const o = st();
    step(o, { b: Btn.go });
    o.phase = 'over';
    o.phaseFrames = OVER_SKIP;
    expect(cardText(o)).toContain('Enter: play again');
    step(o, feed(key('enter')));
    expect(o.phase).toBe('intro');
    o.phase = 'over';
    o.phaseFrames = OVER_SKIP;
    step(o, click(40, 12));
    expect(o.phase).toBe('intro');
  });
});
