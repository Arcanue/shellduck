import { describe, expect, it } from 'vitest';
import { ANGLE_UNITS, type ControlsSpec, type InputEvent, type Keymap, type MouseInputEvent, type Size } from '../../contracts/index.js';
import { createInputActionTracker } from '../actions.js';
import { createHeldKeysTracker } from '../held.js';
import { createControls } from './controls.js';
import { LOOK_DEFAULTS, createMouseLook, type LookPointer } from './look.js';

const VIEW: Size = { width: 100, height: 30 };

/** A pointer that moved `moveX, moveY` cells this step, resting at the view centre. */
const moved = (moveX: number, moveY = 0, over: Partial<LookPointer> = {}): LookPointer => ({ known: true, x: 50, moveX, moveY, wheelX: 0, wheelY: 0, ...over });

describe('mouse look deltas', () => {
  it('turns motion into angle units by the cell gain and sensitivity', () => {
    const look = createMouseLook({ simHz: 60 });
    expect(look.update(moved(2, -1), VIEW)).toEqual({ dx: 2 * LOOK_DEFAULTS.cellGain, dy: -LOOK_DEFAULTS.cellGain });
    const slow = createMouseLook({ simHz: 60, sensitivity: 50 });
    expect(slow.update(moved(2), VIEW).dx).toBe(LOOK_DEFAULTS.cellGain);
    const inverted = createMouseLook({ simHz: 60, invertY: true });
    expect(inverted.update(moved(0, -1), VIEW).dy).toBe(LOOK_DEFAULTS.cellGain);
  });

  it('nothing before the first mouse report', () => {
    expect(createMouseLook({ simHz: 60 }).update({ ...moved(5), known: false }, VIEW)).toEqual({ dx: 0, dy: 0 });
  });

  it('is clamped per step to maxPerSecond / simHz, and the excess is dropped', () => {
    const look = createMouseLook({ simHz: 60 });
    expect(look.maxPerStep).toBe(Math.trunc(LOOK_DEFAULTS.maxPerSecond / 60));
    expect(look.update(moved(45, -14), VIEW)).toEqual({ dx: look.maxPerStep, dy: -look.maxPerStep });
    expect(look.update(moved(0), VIEW)).toEqual({ dx: 0, dy: 0 }); // nothing carried over from the flick
    // The clamp is per second: the same flick over one second turns the same at 30 and 60 Hz.
    const at = (hz: number): number => {
      const l = createMouseLook({ simHz: hz });
      let sum = 0;
      for (let i = 0; i < hz; i++) sum += l.update(moved(48), VIEW).dx;
      return sum;
    };
    expect(Math.abs(at(30) - at(60))).toBeLessThanOrEqual(60);
    expect(at(60)).toBeLessThanOrEqual(LOOK_DEFAULTS.maxPerSecond);
  });

  it('pixel motion is finer than cells and carries fractions exactly', () => {
    const cell = { width: 8, height: 16 };
    const look = createMouseLook({ simHz: 60 });
    const px = (dpx: number, dpy = 0): LookPointer => moved(0, 0, { movePx: dpx, movePy: dpy });
    // 8 px = one cell wide, 16 px = one cell high.
    expect(look.update(px(8, 16), VIEW, cell)).toEqual({ dx: LOOK_DEFAULTS.cellGain, dy: LOOK_DEFAULTS.cellGain });
    // 1 px at a time: 3 units each (24 / 8), nothing lost.
    let sum = 0;
    for (let i = 0; i < 8; i++) sum += look.update(px(1), VIEW, cell).dx;
    expect(sum).toBe(LOOK_DEFAULTS.cellGain);
    // A gain that does not divide evenly: 5 units per cell over 8 px → 5 after 8 single pixels.
    const odd = createMouseLook({ simHz: 60, cellGain: 5 });
    const parts: number[] = [];
    for (let i = 0; i < 8; i++) parts.push(odd.update(px(1), VIEW, cell).dx);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(5);
    expect(parts.every((p) => p === 0 || p === 1)).toBe(true);
    // And backwards the same way (truncation toward zero, symmetric).
    const back: number[] = [];
    for (let i = 0; i < 8; i++) back.push(odd.update(px(-1), VIEW, cell).dx);
    expect(back.reduce((a, b) => a + b, 0)).toBe(-5);
  });

  it('the horizontal wheel turns by notches', () => {
    const look = createMouseLook({ simHz: 60 });
    expect(look.update(moved(0, 0, { wheelX: 3 }), VIEW).dx).toBe(3 * LOOK_DEFAULTS.wheelGain);
    expect(look.update(moved(0, 0, { wheelX: -1 }), VIEW).dx).toBe(-LOOK_DEFAULTS.wheelGain);
  });

  /** What a pointer that arrived at column `x` and stays there turns in `seconds`. */
  const resting = (hz: number, x: number, seconds = 1): number => {
    const l = createMouseLook({ simHz: hz, cellGain: 0 });
    let sum = l.update(moved(x < 50 ? -1 : 1, 0, { x }), VIEW).dx;
    for (let i = 1; i < hz * seconds; i++) sum += l.update(moved(0, 0, { x }), VIEW).dx;
    return sum;
  };

  it('edge zones keep turning at edgeRate per second whatever the sim rate, slower towards the middle', () => {
    expect(resting(30, 99)).toBe(LOOK_DEFAULTS.edgeRate);
    expect(resting(60, 99)).toBe(LOOK_DEFAULTS.edgeRate);
    expect(resting(45, 0)).toBe(-LOOK_DEFAULTS.edgeRate);
    // 6 columns wide: the innermost turns at a sixth of the rate.
    expect(resting(60, 94)).toBe(Math.trunc(LOOK_DEFAULTS.edgeRate / 6));
    expect(resting(60, 5)).toBe(-Math.trunc(LOOK_DEFAULTS.edgeRate / 6));
    expect(resting(60, 93)).toBe(0);
    expect(resting(60, 50)).toBe(0);
  });

  it('a pointer left at the edge stops turning after one turn, until it moves again', () => {
    const l = createMouseLook({ simHz: 60 });
    // Lying there from the start: nobody pushed it.
    expect(l.update(moved(0, 0, { x: 99 }), VIEW).dx).toBe(0);
    const turned = resting(60, 99, 10);
    expect(turned).toBeGreaterThanOrEqual(ANGLE_UNITS);
    expect(turned).toBeLessThan(ANGLE_UNITS + LOOK_DEFAULTS.edgeRate / 60 + 1);
    expect(l.update(moved(1, 0, { x: 99 }), VIEW).dx).toBeGreaterThan(LOOK_DEFAULTS.cellGain);
    expect(l.update(moved(0, 0, { x: 99 }), VIEW).dx).toBeGreaterThan(0);
    l.reset();
    expect(l.update(moved(0, 0, { x: 99 }), VIEW).dx).toBe(0);
  });

  it('going back from the edge ends its turning for good, also when the pointer rests inside the strip', () => {
    const l = createMouseLook({ simHz: 60 });
    l.update(moved(3, 0, { x: 99 }), VIEW);
    expect(l.update(moved(-1, 0, { x: 98 }), VIEW).dx).toBe(-LOOK_DEFAULTS.cellGain);
    for (let i = 0; i < 30; i++) expect(l.update(moved(0, 0, { x: 98 }), VIEW).dx).toBe(0);
  });

  it('a push past the view, over the sessions list, turns on as at its last column; any other way ends it', () => {
    expect(resting(60, 120)).toBe(LOOK_DEFAULTS.edgeRate);
    expect(resting(60, -4)).toBe(-LOOK_DEFAULTS.edgeRate);
    const l = createMouseLook({ simHz: 60, sidewaysOnly: true });
    l.update(moved(30, 0, { x: 120 }), VIEW);
    expect(l.update(moved(0, 0, { x: 120 }), VIEW).dx).toBeGreaterThan(0);
    // Down the list, to click a session.
    for (let i = 0; i < 12; i++) l.update(moved(0, 2, { x: 120 }), VIEW);
    for (let i = 0; i < 30; i++) expect(l.update(moved(0, 0, { x: 120 }), VIEW).dx).toBe(0);
  });

  it('no edge turning with the zones off, or while only drags are reported', () => {
    expect(createMouseLook({ simHz: 60, cellGain: 0, edgePercent: 0 }).update(moved(1, 0, { x: 99 }), VIEW).dx).toBe(0);
    expect(createMouseLook({ simHz: 60, cellGain: 0 }).update(moved(1, 0, { x: 99 }), VIEW, undefined, false).dx).toBe(0);
  });

  // A finger on a trackpad: `n` steps of `dx, dy` pixels each. Returns what the view turned.
  const CELL_PX = { width: 8, height: 16 };
  const stroke = (l: ReturnType<typeof createMouseLook>, n: number, dx: number, dy: number, x = 50): number => {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += l.update(moved(0, 0, { x, movePx: dx, movePy: dy }), VIEW, CELL_PX).dx;
    return sum;
  };

  it('sideways only: strokes up and down turn nothing, whatever their drift', () => {
    const level = (): ReturnType<typeof createMouseLook> => createMouseLook({ simHz: 60, sidewaysOnly: true });
    for (const dy of [9, -9]) for (const drift of [-4, -2, 0, 2, 4]) expect(Math.abs(stroke(level(), 40, drift, dy)), `${drift} ${dy}`).toBe(0);
    // In cells (twice as high as wide) too, and two fingers scrolling.
    const cells = level();
    let sum = 0;
    for (let i = 0; i < 40; i++) sum += cells.update(moved(1, 1), VIEW).dx;
    expect(sum).toBe(0);
    expect(level().update(moved(0, 0, { wheelX: 1, wheelY: 3 }), VIEW).dx).toBe(0);
    // A stroke sideways that drifts up turns by all of its width, and a slanted one by part of it.
    expect(stroke(level(), 40, 8, 5)).toBe(40 * LOOK_DEFAULTS.cellGain);
    const slanted = stroke(level(), 40, 6, 8);
    expect(slanted).toBeGreaterThan(0);
    expect(slanted).toBeLessThan(30 * LOOK_DEFAULTS.cellGain);
    // From one stroke to the next: up right after a turn stops turning within a tenth of a second.
    const l = level();
    stroke(l, 20, 8, 0);
    stroke(l, 6, 3, 9);
    expect(stroke(l, 40, 3, 9)).toBe(0);
    // A free view has an up and down of its own: it takes both.
    expect(stroke(createMouseLook({ simHz: 60 }), 40, 4, 9)).toBe(20 * LOOK_DEFAULTS.cellGain);
  });

  it('sideways only: up and down at the edge ends its turning; a tremble does not', () => {
    const l = createMouseLook({ simHz: 60, sidewaysOnly: true });
    stroke(l, 20, 8, 0, 99);
    expect(stroke(l, 1, 0, 1, 99)).toBeGreaterThan(0);
    expect(stroke(l, 10, 0, 0, 99)).toBeGreaterThan(0);
    stroke(l, 6, 1, 9, 99);
    expect(stroke(l, 40, 1, 9, 99)).toBe(0);
    expect(stroke(l, 40, 0, 0, 99)).toBe(0);
  });

  it('a pointer that left on one side and came back on the other did not turn', () => {
    const l = createMouseLook({ simHz: 60 });
    expect(l.update(moved(-60, 0, { x: 40 }), VIEW)).toEqual({ dx: 0, dy: 0 });
    expect(l.update(moved(0, 0, { moveX: -60, movePx: -480, movePy: 0 }), VIEW, { width: 8, height: 16 })).toEqual({ dx: 0, dy: 0 });
    expect(l.update(moved(-3), VIEW).dx).toBe(-3 * LOOK_DEFAULTS.cellGain);
  });

  it('frame-rate independent: one motion split over steps turns as much as in one step', () => {
    const one = createMouseLook({ simHz: 60 }).update(moved(8), VIEW).dx;
    const split = createMouseLook({ simHz: 60 });
    let sum = 0;
    for (const m of [2, 3, 1, 2]) sum += split.update(moved(m), VIEW).dx;
    expect(sum).toBe(one);
  });
});

// ─── Replays: recorded raw input → the same inputs → the same state ─────────────────────────────

const KEYMAP: Keymap = {
  context: 'game:look-test',
  actions: [
    { id: 'lt.up', label: 'Up', group: 'nav', repeat: true },
    { id: 'lt.down', label: 'Down', group: 'nav', repeat: true },
    { id: 'lt.left', label: 'Left', group: 'nav', repeat: true },
    { id: 'lt.right', label: 'Right', group: 'nav', repeat: true },
  ],
  bindings: [
    { action: 'lt.up', chords: [{ kind: 'key', key: 'up' }] },
    { action: 'lt.down', chords: [{ kind: 'key', key: 'down' }] },
    { action: 'lt.left', chords: [{ kind: 'key', key: 'left' }] },
    { action: 'lt.right', chords: [{ kind: 'key', key: 'right' }] },
  ],
};
const SPEC: ControlsSpec = { schemes: ['hold'], actions: { up: 'lt.up', down: 'lt.down', left: 'lt.left', right: 'lt.right' }, mouse: { look: 'free' } };

/** A recorded session: mouse motion with uneven timing, as a terminal would deliver it. */
function recording(): { readonly t: number; readonly ev: InputEvent }[] {
  const out: { t: number; ev: InputEvent }[] = [];
  let x = 50;
  let y = 15;
  // Deterministic pseudo-random walk (no Math.random in tests that pin values).
  let s = 12345;
  const next = (): number => ((s = (s * 1103515245 + 12345) & 0x7fffffff), s);
  for (let t = 3; t < 3000; t += 7 + (next() % 23)) {
    const dx = (next() % 7) - 3;
    const dy = (next() % 3) - 1;
    x = Math.max(0, Math.min(99, x + dx));
    y = Math.max(0, Math.min(29, y + dy));
    const ev: MouseInputEvent = { type: 'mouse', action: 'move', button: 'none', x, y, dx, dy, mods: 0, time: t };
    out.push({ t, ev });
  }
  return out;
}

/** Runs the recording through the real tracker and controls at `simHz`; returns per-step look inputs. */
function live(simHz: number): [number, number][] {
  const tracker = createInputActionTracker([KEYMAP], createHeldKeysTracker(false), { view: VIEW });
  const controls = createControls(SPEC, { caps: { releaseEvents: true, mouseMotion: true }, simHz });
  const rec = recording();
  const inputs: [number, number][] = [];
  const stepMs = 1000 / simHz;
  let i = 0;
  for (let step = 1; step * stepMs <= 3100; step++) {
    const now = step * stepMs;
    while (i < rec.length && rec[i]!.t <= now) {
      const { ev } = rec[i++]!;
      controls.observe(ev, tracker.feed(ev));
    }
    const f = controls.update({ now, pointer: tracker.pointer, view: VIEW });
    inputs.push([f.lookX, f.lookY]);
    tracker.endStep();
  }
  return inputs;
}

/** A toy deterministic sim: yaw and pitch in angle units, pitch clamped to ±1/4 turn. */
function simulate(inputs: readonly (readonly [number, number])[]): { yaw: number; pitch: number } {
  let yaw = 0;
  let pitch = 0;
  for (const [dx, dy] of inputs) {
    yaw = (yaw + dx) & (ANGLE_UNITS - 1);
    pitch = Math.max(-ANGLE_UNITS / 4, Math.min(ANGLE_UNITS / 4, pitch - dy));
  }
  return { yaw, pitch };
}

describe('mouse look replays', () => {
  it('the same recorded events give the same inputs every run, and the inputs replay to the same state', () => {
    const a = live(60);
    const b = live(60);
    expect(b).toEqual(a);
    expect(a.every(([x, y]) => Number.isInteger(x) && Number.isInteger(y))).toBe(true);
    // Replaying the recorded inputs (what a replay file or a LAN peer holds) reaches the live state.
    const replayed = simulate(a.map(([x, y]) => [x, y] as const));
    expect(replayed).toEqual(simulate(a));
    expect(a.some(([x]) => x !== 0)).toBe(true);
  });

  it('the total turn does not depend on the sim rate (30 vs 60 Hz) for the same motion', () => {
    const sum = (inputs: [number, number][]): [number, number] => inputs.reduce<[number, number]>((acc, [x, y]) => [acc[0] + x, acc[1] + y], [0, 0]);
    const at30 = sum(live(30));
    const at60 = sum(live(60));
    // Motion totals agree; edge-zone turning agrees per second up to one step's rounding.
    expect(Math.abs(at30[0] - at60[0])).toBeLessThanOrEqual(LOOK_DEFAULTS.edgeRate / 30 + 1);
    expect(at30[1]).toBe(at60[1]);
  });
});
