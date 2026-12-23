import { describe, expect, it } from 'vitest';

import type { ControlFrame, InputCtx, InputEvent } from '../../engine/contracts/index.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { bindControls } from '../../engine/input/schemes/bind.js';
import { defaultScheme, schemeHelp, validateControls } from '../../engine/input/schemes/choose.js';
import { createControls, type Controls } from '../../engine/input/schemes/controls.js';
import { wakeRiders } from './engine.js';
import { endCard, setupCard } from './menu.js';
import {
  END_AGAIN,
  END_SETUP,
  IN_BOOST,
  IN_CLICK,
  IN_DOWN,
  IN_GO,
  IN_HOLD,
  IN_LEFT,
  IN_PAUSE,
  IN_REL,
  IN_RIGHT,
  IN_STEER_LEFT,
  IN_STEER_RIGHT,
  IN_UP,
  SETUP_RIVALS,
  SETUP_START,
  SETUP_TARGET,
  WAKE_CODEC,
  endCommand,
  isWakeInput,
  setupCommand,
  withSetupCommand,
  type WakeInput,
} from './module-input.js';
import { ACTION_BOOST, ACTION_QUIT, PAD_QUEUE_MAX, WAKE_CONTROLS, WAKE_KEYMAP, createWakePad } from './module-keymap.js';

const VIEW = { width: 117, height: 39 };
const NO_POINTER = { known: false, x: 0, y: 0, inside: false, buttons: new Set<never>(), moveX: 0, moveY: 0, wheelX: 0, wheelY: 0 };
const cmd = (command: number): WakeInput => withSetupCommand(0, command);

interface More {
  readonly controls?: Partial<ControlFrame>;
  readonly held?: readonly string[];
  readonly view?: { readonly width: number; readonly height: number };
}

/** A pad with a tracker in front of it, stepped by hand. */
function padOf(more: More = {}) {
  const pad = createWakePad();
  const tracker = fakeTracker([WAKE_KEYMAP]);
  const view = more.view ?? VIEW;
  let frame = -1;
  let pauses = 0;
  return {
    pad,
    /** Events that reach the game before its next step. */
    feed(...events: InputEvent[]): void {
      for (const ev of events) pad.input(ev, { actions: tracker.feed(ev), view, frame, pauses });
    },
    /** One step's sample. `pauses`: the host's count of interruptions from this step on. */
    step(over: { readonly pauses?: number; readonly controls?: Partial<ControlFrame> } = {}): WakeInput {
      const controls = over.controls ?? more.controls;
      if (over.pauses !== undefined) pauses = over.pauses;
      return pad.sample({
        isHeld: (a) => more.held?.includes(a) ?? false,
        frame: frame++,
        pauses,
        ...(controls !== undefined ? { controls: controls as ControlFrame } : {}),
      });
    },
    /** Samples until a step comes out empty; the steps before it. */
    drain(max = 40): WakeInput[] {
      const out: WakeInput[] = [];
      for (let n = 0; n < max; n++) {
        const v = this.step();
        if (v === 0 && pad.waiting === 0) break;
        out.push(v);
      }
      return out;
    },
  };
}

/** What the step after one event carries. */
function sampleOf(ev: InputEvent, more: More = {}): WakeInput {
  const p = padOf(more);
  p.feed(ev);
  return p.step();
}

describe('keys', () => {
  it('steer with arrows, WASD by position and vi keys', () => {
    expect(sampleOf(key('up'))).toBe(IN_UP);
    expect(sampleOf(key('right'))).toBe(IN_RIGHT);
    expect(sampleOf(key('down'))).toBe(IN_DOWN);
    expect(sampleOf(key('left'))).toBe(IN_LEFT);
    expect(sampleOf(key('z', { code: 'w' }))).toBe(IN_UP);
    expect(sampleOf(key('a'))).toBe(IN_LEFT);
    expect(sampleOf(key('s'))).toBe(IN_DOWN);
    expect(sampleOf(key('d'))).toBe(IN_RIGHT);
    expect(sampleOf(key('h'))).toBe(IN_LEFT);
    expect(sampleOf(key('j'))).toBe(IN_DOWN);
    expect(sampleOf(key('k'))).toBe(IN_UP);
    expect(sampleOf(key('l'))).toBe(IN_RIGHT);
  });

  it('Space boosts (a tap is a burst, a hold keeps going), Enter confirms, P pauses, Q is the host\'s', () => {
    expect(sampleOf(key('space'))).toBe(IN_BOOST);
    expect(sampleOf(key('space'), { held: [ACTION_BOOST] })).toBe(IN_BOOST | IN_HOLD);
    expect(sampleOf(key('enter'))).toBe(IN_GO);
    expect(sampleOf(key('p'))).toBe(IN_PAUSE);
    expect(sampleOf(key('q'))).toBe(0);
    expect(sampleOf(key('c'))).toBe(0);
    expect(sampleOf(key('x'))).toBe(0);
    expect(WAKE_KEYMAP.bindings.find((b) => b.action === ACTION_QUIT)).toBeDefined();
  });

  it('direction keys repeat (the setup card scrolls, Tier B holds are inferred from them); the others do not', () => {
    expect(WAKE_KEYMAP.actions.length).toBe(WAKE_KEYMAP.bindings.length);
    for (const action of WAKE_KEYMAP.actions) {
      const direction = /\.(up|down|left|right)$/.test(action.id);
      expect(action.repeat === true, action.id).toBe(direction);
    }
  });

  it('in the Cruise scheme sends one relative turn per tap, and the throttle', () => {
    const cruise = (taps: ControlFrame['taps'], speed: number): Partial<ControlFrame> => ({ scheme: 'cruise', steer: 0, speed, ...(taps !== undefined ? { taps } : {}) });
    expect(sampleOf(key('x'), { controls: cruise(undefined, 0) })).toBe(IN_REL);
    expect(sampleOf(key('x'), { controls: cruise(['left'], 0) })).toBe(IN_REL | IN_STEER_LEFT);
    expect(sampleOf(key('x'), { controls: cruise(['right'], 1) })).toBe(IN_REL | IN_STEER_RIGHT | IN_HOLD);
    expect(sampleOf(key('x'), { controls: cruise(['up'], 1) })).toBe(IN_REL | IN_HOLD);
    // A steer key that is merely still down (or still might be) is no turn.
    expect(sampleOf(key('x'), { controls: { scheme: 'cruise', steer: -1, speed: 0 } })).toBe(IN_REL);
    // In Latch the runtime's frame changes nothing: the taps themselves are the input.
    expect(sampleOf(key('up'), { controls: { scheme: 'latch', steer: 0, speed: 0, taps: ['up'] } })).toBe(IN_UP);
  });

  it('every input it makes is one the codec carries', () => {
    const out = new DataView(new ArrayBuffer(8));
    for (const name of ['up', 'down', 'left', 'right', 'space', 'enter', 'p', 'q'] as const) {
      const v = sampleOf(key(name), { controls: { scheme: 'cruise', steer: 1, speed: 1, taps: ['left', 'right'] } });
      expect(isWakeInput(v)).toBe(true);
      WAKE_CODEC.encode(v, out, 0);
      expect(WAKE_CODEC.decode(out, 0).input).toBe(v);
    }
  });
});

describe('presses keep their order and none is lost', () => {
  it('two turns that reach the same step go out in the order pressed, one a step', () => {
    const a = padOf();
    a.feed(key('up'), key('left'));
    expect(a.drain()).toEqual([IN_UP, IN_LEFT]);
    const b = padOf();
    b.feed(key('left'), key('up'));
    expect(b.drain()).toEqual([IN_LEFT, IN_UP]);
  });

  it('the same key twice is two presses to the simulation: an empty step between', () => {
    const p = padOf();
    p.feed(key('up'), key('up'), key('up'), key('up'), key('left'));
    expect(p.drain()).toEqual([IN_UP, 0, IN_UP, 0, IN_UP, 0, IN_UP, IN_LEFT]);
    // Also across steps: a press the step after the same press waits one step.
    const q = padOf();
    q.feed(key('enter'));
    expect(q.step()).toBe(IN_GO);
    q.feed(key('enter'));
    expect(q.step()).toBe(0);
    expect(q.step()).toBe(IN_GO);
    expect(q.step()).toBe(0);
  });

  it('keys that do not depend on each other share a step', () => {
    const p = padOf();
    p.feed(key('space'), key('up'));
    expect(p.drain()).toEqual([IN_BOOST | IN_UP]);
    const q = padOf();
    q.feed(key('left'), key('space'), key('up'), key('p'));
    expect(q.drain()).toEqual([IN_LEFT | IN_BOOST, IN_UP | IN_PAUSE]);
  });

  it('two clicks before one step are two clicks, each on its own control', () => {
    const card = setupCard(VIEW.width, VIEW.height);
    const chips = card.rows.flatMap((r) => r.chips);
    const at = (command: number): InputEvent => {
      const chip = chips.find((c) => c.command === command)!;
      return mouse('down', chip.x + 1, chip.y);
    };
    const p = padOf();
    p.feed(at(SETUP_RIVALS), at(SETUP_TARGET), key('enter'));
    expect(p.drain()).toEqual([cmd(SETUP_RIVALS), 0, cmd(SETUP_TARGET), IN_GO]);
  });

  it('keeps the newest presses when a burst is longer than anyone means', () => {
    const p = padOf();
    for (let n = 0; n < 20; n++) p.feed(key(n % 2 === 0 ? 'up' : 'right'));
    p.feed(key('down'));
    expect(p.pad.waiting).toBe(PAD_QUEUE_MAX);
    const out = p.drain();
    expect(out.length).toBe(PAD_QUEUE_MAX);
    expect(out[out.length - 1]).toBe(IN_DOWN);
  });

  it('drops what waited when the player was away, and when another match starts', () => {
    const p = padOf();
    expect(p.step()).toBe(0);
    p.feed(key('up'), key('left'));
    expect(p.step()).toBe(IN_UP);
    // The host's menu opened and closed: the left turn is stale.
    expect(p.step({ pauses: 1 })).toBe(0);
    expect(p.pad.waiting).toBe(0);
    p.feed(key('right'));
    expect(p.step()).toBe(IN_RIGHT);

    const pad = createWakePad();
    const tracker = fakeTracker([WAKE_KEYMAP]);
    const press = (name: Parameters<typeof key>[0], frame: number): void => {
      const ev = key(name);
      pad.input(ev, { actions: tracker.feed(ev), view: VIEW, frame, pauses: 0 });
    };
    press('up', 499);
    press('left', 499);
    expect(pad.sample({ isHeld: () => false, frame: 499, pauses: 0 })).toBe(IN_UP);
    // A new match counts its steps from the start again. Its first key comes before its first step
    // (the host sleeps on the setup card until a key wakes it): that key is kept, the old turn is not.
    press('down', -1);
    expect(pad.waiting).toBe(1);
    expect(pad.sample({ isHeld: () => false, frame: -1, pauses: 0 })).toBe(IN_DOWN);
    expect(pad.sample({ isHeld: () => false, frame: 0, pauses: 0 })).toBe(0);
  });

  it('keeps the key that wakes a sleeping host: the event comes before the first step', () => {
    const pad = createWakePad();
    const tracker = fakeTracker([WAKE_KEYMAP]);
    const ev = key('enter');
    pad.input(ev, { actions: tracker.feed(ev), view: VIEW, frame: -1, pauses: 0 });
    expect(pad.waiting).toBe(1);
    expect(pad.sample({ isHeld: () => false, frame: -1, pauses: 0 })).toBe(IN_GO);
  });

  it('Cruise turns queue the same way: two taps in a step are two turns', () => {
    const p = padOf();
    const cruise = (taps: ControlFrame['taps']): Partial<ControlFrame> => ({ scheme: 'cruise', steer: 0, speed: 0, ...(taps !== undefined ? { taps } : {}) });
    expect(p.step({ controls: cruise(['left', 'right']) })).toBe(IN_REL | IN_STEER_LEFT);
    expect(p.step({ controls: cruise(undefined) })).toBe(IN_REL | IN_STEER_RIGHT);
    expect(p.step({ controls: cruise(['left']) })).toBe(IN_REL | IN_STEER_LEFT);
    // The same side again waits a step.
    expect(p.step({ controls: cruise(['left']) })).toBe(IN_REL);
    expect(p.step({ controls: cruise(undefined) })).toBe(IN_REL | IN_STEER_LEFT);
    expect(p.step({ controls: cruise(undefined) })).toBe(IN_REL);
    // Back in Latch nothing of it is left.
    expect(p.step({ controls: cruise(['right', 'left']) })).toBe(IN_REL | IN_STEER_RIGHT);
    expect(p.step({ controls: { scheme: 'latch', steer: 0, speed: 0 } })).toBe(0);
    expect(p.pad.waiting).toBe(0);
  });
});

describe('the mouse on the cards', () => {
  it.each([
    [80, 24],
    [77, 23],
    [117, 39],
    [197, 59],
    [58, 18],
    [56, 18],
  ])('every setup control is clickable at %i×%i, over its whole width, and only there', (width, height) => {
    const view = { width, height };
    const card = setupCard(width, height);
    const commands = new Set<number>();
    for (const row of card.rows) {
      for (const chip of row.chips) {
        for (let x = chip.x; x < chip.x + chip.width; x++) {
          const v = sampleOf(mouse('down', x, chip.y), { view });
          expect(v & IN_CLICK).toBe(IN_CLICK);
          expect(setupCommand(v), `${chip.text} at ${x},${chip.y}`).toBe(chip.command);
        }
        commands.add(chip.command);
        expect(chip.x).toBeGreaterThanOrEqual(card.x + 1);
        expect(chip.x + chip.width).toBeLessThanOrEqual(card.x + card.width - 1);
        // The cells between two choices are neither's.
        expect(setupCommand(sampleOf(mouse('down', chip.x + chip.width, chip.y), { view }))).toBe(0);
        expect(setupCommand(sampleOf(mouse('down', chip.x - 1, chip.y), { view }))).toBe(0);
      }
    }
    for (let x = card.start.x; x < card.start.x + card.start.width; x++) expect(setupCommand(sampleOf(mouse('down', x, card.start.y), { view }))).toBe(SETUP_START);
    // 3 rivals, 3 skills, tour + 5 ponds, 3 targets.
    expect(commands.size).toBe(15);
    // The card fits the view.
    expect(card.x).toBeGreaterThanOrEqual(0);
    expect(card.y).toBeGreaterThanOrEqual(0);
    expect(card.x + card.width).toBeLessThanOrEqual(width);
    expect(card.y + card.height).toBeLessThanOrEqual(height);
    // A click beside the controls is a click and nothing more.
    expect(sampleOf(mouse('down', card.x, card.y), { view })).toBe(IN_CLICK);
    expect(sampleOf(mouse('down', 0, 0), { view })).toBe(IN_CLICK);
  });

  it('both buttons of the match-end card are clickable', () => {
    for (const view of [VIEW, { width: 77, height: 23 }, { width: 58, height: 18 }]) {
      const card = endCard(view.width, view.height);
      expect([card.again.command, card.setup.command]).toEqual([END_AGAIN, END_SETUP]);
      for (const button of [card.again, card.setup]) {
        for (let x = button.x; x < button.x + button.width; x++) expect(endCommand(sampleOf(mouse('down', x, button.y), { view }))).toBe(button.command);
      }
      expect(card.again.x + card.again.width).toBeLessThanOrEqual(card.setup.x);
      expect(endCommand(sampleOf(mouse('down', card.x, card.y), { view }))).toBe(0);
      expect(card.x + card.width).toBeLessThanOrEqual(view.width);
      expect(card.y + card.height).toBeLessThanOrEqual(view.height);
    }
  });

  it('a pointer outside the view, a release and a move are no clicks on a control', () => {
    const card = setupCard(VIEW.width, VIEW.height);
    expect(sampleOf(mouse('up', card.start.x, card.start.y))).toBe(0);
    expect(sampleOf(mouse('move', card.start.x, card.start.y))).toBe(0);
    expect(sampleOf(mouse('down', card.start.x, card.start.y, { button: 'right' }))).toBe(0);
  });
});

describe('control schemes', () => {
  it('are declared so the engine accepts them', () => {
    expect(validateControls(WAKE_CONTROLS, WAKE_KEYMAP)).toEqual([]);
    expect(wakeRiders.controls).toBe(WAKE_CONTROLS);
    expect(wakeRiders.meta.needsReleaseEvents).toBe(false);
  });

  it('Latch is the default with and without key-release events; Cruise is offered', () => {
    expect(defaultScheme(WAKE_CONTROLS, { releaseEvents: false })).toBe('latch');
    expect(defaultScheme(WAKE_CONTROLS, { releaseEvents: true })).toBe('latch');
    expect(WAKE_CONTROLS.schemes).toEqual(['latch', 'cruise']);
  });

  it('the help names the active scheme in words that are true for this game', () => {
    const latch = schemeHelp('latch', WAKE_CONTROLS, { releaseEvents: false }, { keymap: WAKE_KEYMAP });
    expect(latch).toEqual(['Tap ← ↑ ↓ → to turn that way. Space boosts. C changes the controls.']);
    const cruise = schemeHelp('cruise', WAKE_CONTROLS, { releaseEvents: true }, { keymap: WAKE_KEYMAP });
    expect(cruise).toEqual(['← → turn the rider left and right. ↑ speeds up, ↓ slows down. Space boosts. C changes the controls.']);
    // The keys named are the keys bound.
    expect(latch[0]).toContain('↑');
    expect(latch[0]).toContain('Space');
  });

  it("the control frame's `taps` name each fresh press once, in every scheme, and never a key repeat", () => {
    for (const releaseEvents of [true, false]) {
      for (const scheme of ['latch', 'cruise'] as const) {
        const controls = createControls(WAKE_CONTROLS, { caps: { releaseEvents }, simHz: 60, scheme });
        const tracker = fakeTracker([WAKE_KEYMAP]);
        let now = 1000;
        const seen: string[] = [];
        const step = (): void => {
          now += 17;
          const frame = controls.update({ now, isHeld: (a: string) => tracker.isHeld(a) } as unknown as InputCtx);
          for (const tap of frame.taps ?? []) seen.push(tap);
        };
        const send = (action: 'press' | 'repeat' | 'release', name: 'left' | 'up'): void => {
          const ev = key(name, { action, time: now });
          controls.observe(ev, tracker.feed(ev));
        };
        // A tap of Left, a pause, then Up held for a second (repeats every 33 ms after 400 ms).
        send('press', 'left');
        step();
        if (releaseEvents) send('release', 'left');
        for (let k = 0; k < 50; k++) step();
        send('press', 'up');
        step();
        for (let k = 0; k < 60; k++) {
          if (k > 23 && k % 2 === 0) send(releaseEvents ? 'repeat' : 'press', 'up');
          step();
        }
        if (releaseEvents) send('release', 'up');
        for (let k = 0; k < 60; k++) step();
        expect(seen, `${scheme}, key releases ${releaseEvents}`).toEqual(['left', 'up']);
      }
    }
  });

  it('plays on a terminal without key releases: taps alone steer, boost, confirm and switch schemes', () => {
    let runtime: Controls | undefined;
    const game = bindControls(wakeRiders, (spec, caps) => createControls(spec, { caps, simHz: wakeRiders.meta.simHz }), (c) => (runtime = c));
    const tracker = fakeTracker([WAKE_KEYMAP]);
    let now = 0;
    let fired: readonly string[] = [];
    const ctx = (): InputCtx =>
      ({
        isHeld: () => false,
        pressed: (a: string) => fired.includes(a),
        released: () => false,
        player: 0,
        frame: 0,
        now,
        view: VIEW,
        actions: fired,
        held: { isHeld: () => false, heldMs: () => 0, held: () => [], inferred: true },
        pointer: NO_POINTER,
        // Terminal.app, tmux, ssh from an old client: presses and repeats only.
        caps: { releaseEvents: false, mouse: true, mouseMotion: false, mousePixels: false, baseLayoutKeys: false },
      }) as unknown as InputCtx;
    /** One press event (never a release), then the step's sample. */
    const press = (name: Parameters<typeof key>[0]): WakeInput => {
      now += 100;
      const ev = key(name, { time: now });
      fired = tracker.feed(ev);
      game.input(ev, ctx());
      const v = game.sample!(ctx()) as WakeInput;
      fired = [];
      return v;
    };
    const idle = (): WakeInput => {
      now += 17;
      return game.sample!(ctx()) as WakeInput;
    };

    expect(game.controlsHelp!()).toEqual([]);
    expect(press('up')).toBe(IN_UP);
    expect(runtime!.scheme).toBe('latch');
    expect(runtime!.inferred).toBe(true);
    expect(game.controlsHelp!()[0]).toMatch(/^Tap .* to turn that way/);
    // Nothing is held, nothing needs a release: the next step is empty, the next tap is a turn.
    expect(idle()).toBe(0);
    expect(press('left')).toBe(IN_LEFT);
    expect(press('space')).toBe(IN_BOOST);
    expect(press('enter')).toBe(IN_GO);
    expect(idle()).toBe(0);

    // C switches to Cruise: left and right become relative, up is the throttle.
    press('c');
    expect(runtime!.scheme).toBe('cruise');
    expect(game.controlsHelp!()[0]).toMatch(/turn the rider left and right/);
    expect(idle()).toBe(IN_REL);
    // (Well after the taps above: a press about one repeat delay after another of the same key
    // could be its auto-repeat, and the engine waits to see which before it calls it a tap.)
    now += 900;
    const left = press('left');
    expect(left & (IN_REL | IN_STEER_LEFT)).toBe(IN_REL | IN_STEER_LEFT);
    // One turn per tap: the step after it carries none, though no release will ever come …
    expect(idle() & (IN_STEER_LEFT | IN_STEER_RIGHT)).toBe(0);
    // … and a quick second tap is a second turn (a U-turn is two taps). Without releases the
    // engine first makes sure it is no key repeat, which takes about a tenth of a second.
    let turns = (press('left') & IN_STEER_LEFT) !== 0 ? 1 : 0;
    for (let k = 0; k < 12; k++) if ((idle() & IN_STEER_LEFT) !== 0) turns++;
    expect(turns).toBe(1);
    // The other key is a tap at once.
    expect(press('right') & IN_STEER_RIGHT).toBe(IN_STEER_RIGHT);
    now += 400;
    expect(idle() & (IN_STEER_LEFT | IN_STEER_RIGHT)).toBe(0);
    // A held key (press, then repeats) is one turn, not a spin.
    now += 1200;
    let spins = (press('left') & IN_STEER_LEFT) !== 0 ? 1 : 0;
    now += 380;
    for (let k = 0; k < 20; k++) {
      now += 33;
      const ev = key('left', { time: now });
      fired = tracker.feed(ev);
      game.input(ev, ctx());
      if (((game.sample!(ctx()) as WakeInput) & IN_STEER_LEFT) !== 0) spins++;
      fired = [];
    }
    for (let k = 0; k < 30; k++) if ((idle() & IN_STEER_LEFT) !== 0) spins++;
    expect(spins).toBe(1);
    now += 1200;
    idle();
    expect(press('up') & IN_HOLD).toBe(IN_HOLD);
    expect(idle() & IN_HOLD).toBe(IN_HOLD);
    expect(press('down') & IN_HOLD).toBe(0);
    press('c');
    expect(runtime!.scheme).toBe('latch');
  });
});
