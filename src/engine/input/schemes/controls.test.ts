import { describe, expect, it } from 'vitest';
import type { ControlFrame, ControlSchemeId, ControlsSpec, KeyAction, KeyEvent, MouseButton } from '../../contracts/index.js';
import { CONTROLS_GAP_MS, CONTROLS_GAP_STEPS, createControls, type Controls, type ControlsOptions } from './controls.js';
import { TAP_IMPULSE_MS } from './hold.js';
import { LOOK_DEFAULTS } from './look.js';

const SPEC: ControlsSpec = {
  schemes: ['hold', 'latch', 'cruise', 'turn'],
  actions: { up: 'm.up', down: 'm.down', left: 'm.left', right: 'm.right', stop: 'm.stop', cycle: 'm.cycle' },
  cruise: { min: -1, max: 3 },
};
const ACTION: Record<string, string> = { w: 'm.up', s: 'm.down', a: 'm.left', d: 'm.right', space: 'm.stop', c: 'm.cycle' };

const key = (code: string, action: KeyAction, time: number, source: KeyEvent['source']): KeyEvent => ({ type: 'key', action, key: code, code, mods: 0, source, time });

/**
 * Drives a controls runtime on a virtual clock: events at their times, an `update` every `stepMs`
 * (a 50 Hz game), and a compact log of what each step produced.
 */
class Driver {
  readonly frames: ControlFrame[] = [];
  now = 0;
  /** The host's interruption count passed to `update` (undefined: a host without one). */
  pauses: number | undefined;
  private nextStep: number;
  private readonly source: KeyEvent['source'];
  readonly c: Controls;
  readonly stepMs: number;
  constructor(c: Controls, stepMs = 20) {
    this.c = c;
    this.stepMs = stepMs;
    this.source = c.inferred ? 'legacy' : 'kitty';
    this.nextStep = stepMs;
  }
  /** Feeds a key event now (a release fires no actions, like the real tracker). */
  ev(code: string, action: KeyAction): this {
    this.c.observe(key(code, action, this.now, this.source), action === 'release' ? [] : [ACTION[code]!]);
    return this;
  }
  /** Taps a key: press, and on Tier A a release 30 ms later (inside the same step here). */
  tap(code: string): this {
    this.ev(code, 'press');
    if (!this.c.inferred) {
      this.now += 5;
      this.ev(code, 'release');
    }
    return this;
  }
  /** Lets `ms` pass in steps, updating every step. */
  run(ms: number): this {
    const end = this.now + ms;
    while (this.nextStep <= end) {
      this.now = this.nextStep;
      this.frames.push(this.c.update(this.pauses === undefined ? { now: this.now } : { now: this.now, pauses: this.pauses }));
      this.nextStep += this.stepMs;
    }
    this.now = end;
    return this;
  }
  /** Skips `ms` without sampling (the game was paused, or the machine stalled). */
  pause(ms: number): this {
    this.now += ms;
    while (this.nextStep <= this.now) this.nextStep += this.stepMs;
    return this;
  }
  /** Holds a key on Tier B: press, repeats after `delay` every `interval`, for `ms`; steps in between. */
  holdB(code: string, ms: number, delay = 300, interval = 30): this {
    const start = this.now;
    this.ev(code, 'press');
    let next = start + delay;
    while (this.now < start + ms) {
      const until = Math.min(next, start + ms);
      this.run(until - this.now);
      if (this.now === next && next <= start + ms) {
        this.ev(code, 'press');
        next += interval;
      }
    }
    return this;
  }
  get last(): ControlFrame {
    return this.frames[this.frames.length - 1]!;
  }
  /** Distinct moves seen since frame `from`, as 'x,y' strings in order of change. */
  moves(from = 0): string[] {
    const out: string[] = [];
    for (const f of this.frames.slice(from)) {
      const m = `${f.moveX},${f.moveY}`;
      if (out[out.length - 1] !== m) out.push(m);
    }
    return out;
  }
}

const tierA = (scheme: ControlSchemeId | 'auto' = 'auto', spec = SPEC): Driver => new Driver(createControls(spec, { caps: { releaseEvents: true }, simHz: 50, scheme }));
const tierB = (scheme: ControlSchemeId | 'auto' = 'auto', spec = SPEC): Driver =>
  new Driver(createControls(spec, { caps: { releaseEvents: false }, simHz: 50, scheme, timing: { delayMs: 300, intervalMs: 30, learned: true } }));

describe('defaults from the terminal', () => {
  it('hold with releases, latch without, unless the game prefers another', () => {
    expect(tierA().c.scheme).toBe('hold');
    expect(tierB().c.scheme).toBe('latch');
    expect(tierB('auto', { ...SPEC, tierB: 'turn' }).c.scheme).toBe('turn');
    expect(tierB('hold').c.scheme).toBe('hold');
    expect(tierB('cruise', { ...SPEC, schemes: ['hold', 'latch'] }).c.scheme).toBe('latch');
  });

  it('starts neutral', () => {
    const d = tierA();
    expect(d.c.frame).toMatchObject({ scheme: 'hold', moveX: 0, moveY: 0, speed: 0, steer: 0, advance: false, lookX: 0, lookY: 0, facing: 'right' });
    expect(d.c.frame.target).toBeUndefined();
  });
});

describe('hold scheme', () => {
  it('Tier A: moves exactly while held, diagonals work, the release stops it', () => {
    const d = tierA('hold');
    d.ev('w', 'press').run(100);
    expect(d.last).toMatchObject({ moveX: 0, moveY: -1, facing: 'up' });
    d.ev('a', 'press').run(40);
    expect(d.last).toMatchObject({ moveX: -1, moveY: -1 });
    d.ev('w', 'release').run(40);
    expect(d.last).toMatchObject({ moveX: -1, moveY: 0, facing: 'left' });
    d.ev('a', 'release').run(40);
    expect(d.last).toMatchObject({ moveX: 0, moveY: 0 });
  });

  it('Tier A: a tap between two steps still moves for one step', () => {
    const d = tierA('hold');
    d.tap('d').run(20);
    expect(d.frames.map((f) => f.moveX)).toEqual([1]);
    d.run(40);
    expect(d.last.moveX).toBe(0);
  });

  it('Tier A: a held key whose release the tracker lost (isHeld false) stops', () => {
    const d = tierA('hold');
    d.ev('d', 'press');
    expect(d.c.update({ now: 20, isHeld: () => true }).moveX).toBe(1);
    expect(d.c.update({ now: 40, isHeld: () => false }).moveX).toBe(0);
  });

  it('Tier B: a tap nudges for the tap impulse, a hold stops for the delay then keeps moving', () => {
    const tap = tierB('hold');
    tap.tap('d').run(800);
    const moving = tap.frames.filter((f) => f.moveX === 1).length;
    expect(moving).toBe(TAP_IMPULSE_MS / 20);
    expect(tap.moves()).toEqual(['1,0', '0,0']);

    const hold = tierB('hold');
    hold.holdB('d', 1000).run(300);
    // Nudge, wait out the repeat delay, then move until the repeats stop.
    expect(hold.moves()).toEqual(['1,0', '0,0', '1,0', '0,0']);
    const movingFrom = hold.frames.findIndex((f, i) => i > 6 && f.moveX === 1);
    expect(movingFrom * 20 + 20).toBeGreaterThanOrEqual(300);
    expect(hold.frames.slice(20, 49).every((f) => f.moveX === 1)).toBe(true);
  });
});

describe('latch scheme', () => {
  for (const tier of ['A', 'B'] as const) {
    it(`Tier ${tier}: tap starts, another direction turns, the same again stops, Stop stops`, () => {
      const d = tier === 'A' ? tierA('latch') : tierB('latch');
      d.tap('d').run(200);
      expect(d.last).toMatchObject({ moveX: 1, moveY: 0, facing: 'right' });
      d.run(2000);
      expect(d.last.moveX).toBe(1); // still latched long after the key went up
      d.tap('w').run(200);
      expect(d.last).toMatchObject({ moveX: 0, moveY: -1, facing: 'up' });
      d.tap('w').run(200);
      expect(d.last).toMatchObject({ moveX: 0, moveY: 0 });
      d.tap('a').run(200);
      expect(d.last.moveX).toBe(-1);
      d.tap('space').run(200);
      expect(d.last.moveX).toBe(0);
    });
  }

  it('Tier B: holding the key never toggles it off at its repeats', () => {
    const d = tierB('latch');
    d.holdB('d', 1500).run(500);
    expect(d.moves()).toEqual(['1,0']);
  });

  it('Tier B: two rhythmic taps of one key (start, stop) work at 3 Hz', () => {
    const d = tierB('latch');
    d.tap('d').run(333).tap('d').run(400);
    expect(d.moves()).toEqual(['1,0', '0,0']);
  });

  // Nudging: walk, stop, walk, stop. The second walk waits to be told from a repeat; its stop did not
  // wait for it, came first, and the mover walked off on its own.
  it('Tier B: a stop right after a walk stays behind it, as far as it was pressed', () => {
    const d = tierB('latch');
    d.tap('w').run(40).tap('space').run(300);
    const from = d.frames.length;
    d.tap('w').run(40).tap('space').run(600);
    expect(d.moves(from)).toEqual(['0,0', '0,-1', '0,0']);
    const walked = d.frames.slice(from).filter((f) => f.moveY === -1).length;
    expect(walked * d.stepMs).toBeLessThanOrEqual(60);
    expect(d.frames.slice(from).filter((f) => f.stopped === true)).toHaveLength(1);
  });

  it('Tier B: Stop acts at once, however often it comes, and at once when the walk was only a repeat', () => {
    const d = tierB('latch');
    d.tap('w').run(1000);
    for (let i = 0; i < 3; i++) {
      d.tap('space').run(20);
      expect(d.last).toMatchObject({ moveY: 0, stopped: true });
    }
    // Held: its first repeat waits to be confirmed, the next one says it was none.
    d.run(1000).tap('w').run(300).tap('w').run(20).tap('space').run(10).tap('w').run(20);
    expect(d.last.moveY).toBe(0);
    d.run(500);
    expect(d.last.moveY).toBe(0);
  });

  it('names a stop only when it came after the taps of its step', () => {
    const d = tierA('latch');
    d.tap('w').tap('space').run(20);
    expect(d.last).toMatchObject({ moveY: 0, taps: ['up'], stopped: true });
    d.tap('space').tap('w').run(5);
    expect(d.last).toMatchObject({ moveY: -1, taps: ['up'] });
    expect(d.last.stopped).toBeUndefined();
  });

  it('Tier A: repeats of a held key never toggle', () => {
    const d = tierA('latch');
    d.ev('d', 'press').run(300);
    for (let i = 0; i < 10; i++) d.ev('d', 'repeat').run(30);
    d.ev('d', 'release').run(100);
    expect(d.moves()).toEqual(['1,0']);
  });
});

describe('cruise scheme', () => {
  it('taps step the speed level within the declared range; Stop zeroes; steering follows holds', () => {
    const d = tierA('cruise');
    d.tap('w').run(40).tap('w').run(40);
    expect(d.last.speed).toBe(2);
    d.tap('w').run(40).tap('w').run(40).tap('w').run(40);
    expect(d.last.speed).toBe(3);
    for (let i = 0; i < 6; i++) d.tap('s').run(40);
    expect(d.last.speed).toBe(-1);
    d.tap('space').run(40);
    expect(d.last.speed).toBe(0);
    d.ev('a', 'press').run(60);
    expect(d.last).toMatchObject({ steer: -1, moveX: 0, moveY: 0 });
    d.ev('a', 'release').run(40);
    expect(d.last.steer).toBe(0);
  });

  it('Tier B: holding Up adds one level, not one per repeat; a steering tap is an impulse', () => {
    const d = tierB('cruise');
    d.holdB('w', 1200).run(200);
    expect(d.last.speed).toBe(1);
    const from = d.frames.length;
    d.tap('d').run(600);
    const steering = d.frames.slice(from).filter((f) => f.steer === 1).length;
    expect(steering).toBe(TAP_IMPULSE_MS / 20);
  });
});

describe('turn-in-place scheme', () => {
  it('Tier A: a tap of a new direction turns without moving; a tap of the facing steps; a hold walks', () => {
    const d = tierA('turn');
    expect(d.c.frame.facing).toBe('right');
    d.tap('w').run(20);
    expect(d.last).toMatchObject({ facing: 'up', advance: false, moveX: 0, moveY: 0 });
    d.tap('w').run(20);
    expect(d.last).toMatchObject({ facing: 'up', advance: true, moveX: 0, moveY: 0 });
    d.run(20);
    expect(d.last.advance).toBe(false);
    d.ev('w', 'press').run(100);
    expect(d.frames.slice(-5).map((f) => f.moveY)).toEqual([0, 0, 0, 0, 0]);
    d.run(200);
    expect(d.last).toMatchObject({ moveX: 0, moveY: -1 });
    d.ev('w', 'release').run(20);
    expect(d.last.moveY).toBe(0);
  });

  it('Tier B: holding a new direction turns at once and walks once repeats confirm the hold', () => {
    const d = tierB('turn');
    d.holdB('s', 900).run(300);
    expect(d.frames[0]).toMatchObject({ facing: 'down', advance: false, moveY: 0 });
    expect(d.moves()).toEqual(['0,0', '0,1', '0,0']);
    const walkFrom = d.frames.findIndex((f) => f.moveY === 1) * 20 + 20;
    expect(walkFrom).toBeGreaterThanOrEqual(300);
    expect(walkFrom).toBeLessThanOrEqual(360);
  });
});

describe('switching schemes mid-game', () => {
  it('cycles through the offered schemes with the cycle action, stopping motion and keeping the facing', () => {
    const d = tierB();
    expect(d.c.scheme).toBe('latch');
    d.tap('w').run(200);
    expect(d.last.moveY).toBe(-1);
    d.tap('c').run(200);
    expect(d.c.scheme).toBe('cruise');
    expect(d.last).toMatchObject({ scheme: 'cruise', moveX: 0, moveY: 0, speed: 0, facing: 'up' });
    d.tap('c').run(200);
    expect(d.c.scheme).toBe('turn');
    d.tap('c').run(200);
    expect(d.c.scheme).toBe('hold');
    d.tap('c').run(200);
    expect(d.c.scheme).toBe('latch');
  });

  it('setScheme refuses schemes the game does not offer and is a no-op for the active one', () => {
    const d = tierA('latch', { ...SPEC, schemes: ['hold', 'latch'] });
    d.tap('d').run(40);
    expect(d.c.setScheme('cruise')).toBe(false);
    expect(d.c.scheme).toBe('latch');
    expect(d.c.setScheme('latch')).toBe(true);
    d.run(40);
    expect(d.last.moveX).toBe(1); // still latched: switching to the active scheme changes nothing
  });

  it('from cruise at speed 3 to latch: speed is gone and the next cruise starts from 0', () => {
    const d = tierA('cruise');
    for (let i = 0; i < 3; i++) d.tap('w').run(40);
    expect(d.last.speed).toBe(3);
    d.c.setScheme('latch');
    d.run(40);
    expect(d.last).toMatchObject({ scheme: 'latch', speed: 0, moveX: 0, moveY: 0 });
    d.c.setScheme('cruise');
    d.run(40);
    expect(d.last.speed).toBe(0);
  });

  it('a key held across a switch to hold keeps moving under hold (Tier A)', () => {
    const d = tierA('latch');
    d.ev('d', 'press').run(40);
    d.c.setScheme('hold');
    d.run(40);
    expect(d.last.moveX).toBe(1);
  });

  // CR-01 (finish): a switch by the cycle key during play must reach the host so it can be remembered.
  it('tells onSchemeChange about every switch (cycle key, cycle(), setScheme), never about a no-op', () => {
    const heard: ControlSchemeId[] = [];
    const c = createControls(SPEC, { caps: { releaseEvents: false }, simHz: 50, scheme: 'latch', onSchemeChange: (s) => void heard.push(s) });
    const d = new Driver(c);
    d.run(40);
    expect(heard).toEqual([]);
    d.tap('c').run(200);
    expect(heard).toEqual(['cruise']);
    c.cycle();
    c.setScheme('turn');
    c.setScheme('hold');
    expect(c.setScheme('nope' as ControlSchemeId)).toBe(false);
    expect(heard).toEqual(['cruise', 'turn', 'hold']);
  });

  it('taps after the cycle in the same step go to the new scheme', () => {
    const d = tierA('latch');
    d.tap('c').tap('w').tap('w').run(20); // cycle to cruise, then two Up taps
    expect(d.last).toMatchObject({ scheme: 'cruise', speed: 2 });
  });
});

describe('pauses', () => {
  it('a gap in sampling (paused) drops the latch and the speed', () => {
    const d = tierA('latch');
    d.tap('d').run(40);
    expect(d.last.moveX).toBe(1);
    d.pause(5000).run(20);
    expect(d.last.moveX).toBe(0);
  });

  it('the host count: a stall without a pause keeps the latch and the cruise speed (Tier A and B)', () => {
    for (const make of [tierA, tierB]) {
      const l = make('latch');
      l.pauses = 0;
      l.tap('d').run(200);
      l.pause(600).run(40); // a 600 ms stall: GC, a busy machine, SSH
      expect(l.last.moveX).toBe(1);
      const c = make('cruise');
      c.pauses = 0;
      c.tap('w').run(200).tap('w').run(200);
      c.pause(2000).run(40);
      expect(c.last.speed).toBe(2);
    }
  });

  it('the host count: a pause drops the latch and the speed even when the gap is short', () => {
    const l = tierA('latch');
    l.pauses = 0;
    l.tap('d').run(40);
    l.pauses = 1; // paused and resumed between two steps
    l.run(20);
    expect(l.last.moveX).toBe(0);
    l.run(200);
    expect(l.last.moveX).toBe(0);
    l.tap('d').run(40);
    expect(l.last.moveX).toBe(1);
    const c = tierB('cruise');
    c.pauses = 3;
    c.tap('w').run(200);
    expect(c.last.speed).toBe(1);
    c.pauses = 4;
    c.run(20);
    expect(c.last.speed).toBe(0);
  });

  it('without a host count, the gap guess ignores short stalls and scales with simHz', () => {
    const fast = tierA('latch');
    fast.tap('d').run(40);
    fast.pause(400).run(20); // a stall well over the old fixed 250 ms
    expect(fast.last.moveX).toBe(1);
    expect(CONTROLS_GAP_MS).toBeGreaterThanOrEqual(1000);
    // A 2 Hz game (500 ms steps): every step is a long gap, and must not reset the latch.
    const slow = new Driver(createControls(SPEC, { caps: { releaseEvents: true }, simHz: 2, scheme: 'latch' }), 500);
    slow.tap('d').run(500);
    slow.run(2000);
    expect(slow.frames.map((f) => f.moveX)).toEqual([1, 1, 1, 1, 1]);
    // ...while a gap of CONTROLS_GAP_STEPS of its steps is still a pause.
    slow.pause(500 * CONTROLS_GAP_STEPS + 1).run(500);
    expect(slow.last.moveX).toBe(0);
  });

  it('releaseAll stops everything', () => {
    const d = tierB('cruise');
    d.tap('w').run(200);
    d.c.releaseAll();
    d.run(20);
    expect(d.last.speed).toBe(0);
  });
});

describe('mouse look', () => {
  const SPOT = { known: true, x: 50, y: 15, inside: true, moveX: 2, moveY: 0, wheelX: 0, wheelY: 0 };
  const lookX = (caps: { mouseMotion?: boolean }, buttons: readonly MouseButton[], options: Partial<ControlsOptions> = {}, spec: ControlsSpec = { ...SPEC, mouse: { look: 'free' } }): number =>
    createControls(spec, { caps: { releaseEvents: true, ...caps }, simHz: 60, ...options }).update({ now: 20, pointer: { ...SPOT, buttons: new Set(buttons) }, view: { width: 100, height: 30 } }).lookX;

  it('follows the pointer where its motion is reported, and a drag anywhere', () => {
    expect(lookX({ mouseMotion: true }, [])).toBe(2 * LOOK_DEFAULTS.cellGain);
    expect(lookX({}, [])).toBe(0);
    expect(lookX({}, ['right'])).toBe(2 * LOOK_DEFAULTS.cellGain);
  });

  it('takes the player\'s settings: the speed, or a drag only', () => {
    expect(lookX({ mouseMotion: true }, [], { look: { sensitivity: 50 } })).toBe(LOOK_DEFAULTS.cellGain);
    expect(lookX({ mouseMotion: true }, [], { mouseLook: false })).toBe(0);
    expect(lookX({ mouseMotion: true }, ['left'], { mouseLook: false })).toBe(2 * LOOK_DEFAULTS.cellGain);
    // A setting never gives mouse look to a game without it.
    expect(lookX({ mouseMotion: true }, ['left'], { mouseLook: true }, SPEC)).toBe(0);
  });
});

describe('click-to-move', () => {
  it('a left press or drag inside the view sets the target for one step; other buttons do not', () => {
    const c = createControls({ ...SPEC, mouse: { clickToMove: true } }, { caps: { releaseEvents: true }, simHz: 50 });
    const m = (action: 'down' | 'drag' | 'up', button: 'left' | 'right', x: number, y: number) =>
      c.observe({ type: 'mouse', action, button, x, y, dx: 0, dy: 0, mods: 0, time: 0 }, []);
    m('down', 'right', 3, 3);
    expect(c.update({ now: 20 }).target).toBeUndefined();
    m('down', 'left', 5, 6);
    expect(c.update({ now: 40 }).target).toEqual({ x: 5, y: 6 });
    expect(c.update({ now: 60 }).target).toBeUndefined();
    m('drag', 'left', 7, 6);
    m('drag', 'left', 9, 7);
    expect(c.update({ now: 80 }).target).toEqual({ x: 9, y: 7 });
    m('down', 'left', -1, 4); // outside the view (in the sidebar)
    expect(c.update({ now: 100 }).target).toBeUndefined();
  });

  it('is off unless the game asks for it', () => {
    const c = createControls(SPEC, { caps: { releaseEvents: true }, simHz: 50 });
    c.observe({ type: 'mouse', action: 'down', button: 'left', x: 5, y: 6, dx: 0, dy: 0, mods: 0, time: 0 }, []);
    expect(c.update({ now: 20 }).target).toBeUndefined();
  });
});
