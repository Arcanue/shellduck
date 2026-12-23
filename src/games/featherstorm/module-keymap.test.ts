/**
 * Featherstorm's controls: which scheme a terminal gets, what each scheme turns keys into, the
 * mouse, and the whole thing inside a real game session with the engine's own action tracker, on
 * Tier A input (key releases) and on Tier B input (presses only).
 *
 * The last block holds a session under load: the engine's quality ladder lowers the frame rate, the
 * game's detail ladder lowers the resolution, both climb back, and the simulation ends in the same
 * state as an unloaded session given the same keys at the same times: nothing typed was dropped.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import type { ActionId, Chord, ControlFrame, InputCaps, MouseButton, MouseInputEvent, PointerState, QualityStep } from '../../engine/contracts/index.js';
import { FRAME_BUDGETS, rect } from '../../engine/contracts/index.js';
import { startGameSession } from '../../engine/game/session.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME, TIER_A_INPUT, fakeDisplay, fakeInput, key, mouse, recordingAudio } from '../../engine/game/testing/fakes.js';
import { LOOK_DEFAULTS, createActionTracker, createControls, createHeldKeys, neutralFrame, schemeHelp, withControls } from '../../engine/input/index.js';
import { createQualityLadder, defaultLadderRungs, manualClock } from '../../engine/loop/index.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { DETAIL_FULL } from './detail.js';
import { featherstorm } from './engine.js';
import { FEATHERSTORM_META } from './meta.js';
import { CUE } from './module-cues.js';
import { ACTION, FEATHERSTORM_CONTROLS, FEATHERSTORM_KEYMAP, SCHEMES, featherstormInput, featherstormSample, schemeFor, schemeOf, type SampleCtx } from './module-keymap.js';
import { initFeatherstorm } from './module-state.js';
import { LATCH, PLAYER } from './sim-tuning.js';
import { BTN, SCHEME_HOLD, SCHEME_LATCH, SCHEME_MOUSE, type FsInput, type FsState } from './sim-types.js';
import { detailLevelOf, resetDetailLadders } from './surface-render.js';
import { PAUSE_GO, featherstormLayout, padButtonAt, pauseChipAt } from './surface-layout.js';
import { tiles } from './test-bench.js';

const TIER_B_INPUT: InputCaps = Object.freeze({ ...TIER_A_INPUT, releaseEvents: false, mouse: false, mouseMotion: false, baseLayoutKeys: false });
const W = 80;
const H = 24;
const LAYOUT = featherstormLayout(W, H);

beforeEach(() => resetDetailLadders());

// ─── Which scheme ────────────────────────────────────────────────────────────────────────────────

describe('the control scheme comes from what the terminal reports', () => {
  it('hold with key-release events, latch without', () => {
    expect(schemeFor(TIER_A_INPUT).id).toBe('hold');
    expect(schemeFor(TIER_B_INPUT).id).toBe('latch');
    expect(schemeFor({ releaseEvents: true }).state).toBe(SCHEME_HOLD);
    expect(schemeFor({ releaseEvents: false }).state).toBe(SCHEME_LATCH);
    expect(schemeOf(SCHEME_HOLD).id).toBe('hold');
    expect(schemeOf(SCHEME_LATCH).id).toBe('latch');
    // A state from somewhere else (a corrupt save) still draws a help card.
    expect(schemeOf(99).id).toBe('hold');
    expect(SCHEMES.map((s) => s.id)).toEqual(['hold', 'latch', 'hold', 'latch']);
    expect(SCHEMES.map((s) => s.state)).toEqual([SCHEME_HOLD, SCHEME_LATCH, SCHEME_HOLD | SCHEME_MOUSE, SCHEME_LATCH | SCHEME_MOUSE]);
    // The game does not need releases: it is listed for every terminal.
    expect(FEATHERSTORM_META.needsReleaseEvents).toBe(false);
  });

  // Every key a help card or a HUD legend names, and the binding that must exist for it.
  const code = (c: string) => (ch: Chord): boolean => ch.kind === 'code' && ch.code === c;
  const named = (k: string) => (ch: Chord): boolean => ch.kind === 'key' && ch.key === k;
  const NAMES: Readonly<Record<string, readonly (readonly [ActionId, (ch: Chord) => boolean])[]>> = {
    W: [[ACTION.forward, code('w')]],
    X: [[ACTION.stop, code('x')]],
    WASD: [[ACTION.forward, code('w')], [ACTION.left, code('a')], [ACTION.back, code('s')], [ACTION.right, code('d')]],
    '◄': [[ACTION.turnLeft, named('left')]],
    '►': [[ACTION.turnRight, named('right')]],
    Space: [[ACTION.fire, named('space')]],
    E: [[ACTION.use, code('e')]],
    C: [[ACTION.weaponNext, code('c')]],
    M: [[ACTION.map, named('m')]],
    Click: [[ACTION.point, (ch) => ch.kind === 'mouse' && ch.button === 'left']],
    // Moving it is no chord: the declaration asks the host for it.
    Mouse: [],
  };
  const bound = (action: ActionId, test: (ch: Chord) => boolean): boolean => FEATHERSTORM_KEYMAP.bindings.some((b) => b.action === action && b.chords.some(test));

  it.each(SCHEMES.map((s) => [s.id, s] as const))('%s: every key its cards name, and every key on the pad, is bound to what they say', (_id, scheme) => {
    for (const keys of [...scheme.keys.map(([k]) => k), ...LAYOUT.pad.flatMap((b) => (b.key === '' ? [] : [b.key]))]) {
      const tokens = keys.split(/[\s/]+/).filter((t) => t !== '');
      expect(tokens.length).toBeGreaterThan(0);
      for (const token of tokens) {
        const needs = NAMES[token];
        expect(needs, `"${token}" in "${keys}" is not a key this test knows`).toBeDefined();
        for (const [action, test] of needs!) expect(bound(action, test), `${token} → ${action}`).toBe(true);
      }
    }
  });

  it('each scheme names the four or five keys a run starts with, and only the latch has a stop key', () => {
    const [hold, latch] = SCHEMES as [typeof SCHEMES[number], typeof SCHEMES[number]];
    expect(hold.summary).toMatch(/Hold the keys/);
    expect(hold.keys.some(([k]) => k === 'X')).toBe(false);
    expect(latch.summary).toMatch(/no key release/);
    expect(latch.keys.slice(0, 2)).toEqual([['W', 'walk'], ['X', 'stop']]);
    for (const scheme of SCHEMES) {
      expect(scheme.keys.length).toBeLessThanOrEqual(5);
      const does = scheme.keys.map(([, d]) => d);
      for (const word of [(scheme.state & SCHEME_MOUSE) !== 0 ? 'look' : 'turn', 'fire', 'open']) expect(does).toContain(word);
    }
  });

  it('says how to walk and turn in one line for the host\'s pause menu', () => {
    expect(FEATHERSTORM_CONTROLS.mouse?.look).toBe('sideways');
    expect(schemeHelp('hold', FEATHERSTORM_CONTROLS, TIER_A_INPUT, { keymap: FEATHERSTORM_KEYMAP })).toEqual(['W A S D walk. Turn with the mouse or ← →.']);
    expect(schemeHelp('latch', FEATHERSTORM_CONTROLS, TIER_B_INPUT, { keymap: FEATHERSTORM_KEYMAP })).toEqual(['W walks on, X stops. Turn with the mouse or ← →.']);
  });

  it('nothing is event-driven: sample reads the action state every step', () => {
    expect(featherstormInput(key('w'), { actions: [ACTION.forward] })).toBeNull();
  });
});

// ─── Sampling, by hand ───────────────────────────────────────────────────────────────────────────

const NO_POINTER: PointerState = Object.freeze({ known: false, x: 0, y: 0, inside: false, buttons: new Set<MouseButton>(), moveX: 0, moveY: 0, wheelX: 0, wheelY: 0 });

interface Hand {
  readonly held?: readonly ActionId[];
  readonly pressed?: readonly ActionId[];
  readonly caps?: InputCaps;
  readonly pointer?: Partial<PointerState> & { readonly down?: readonly MouseButton[] };
  readonly frame?: number;
  readonly view?: { readonly width: number; readonly height: number };
  /** What the host's controls made of this step (a real session always has them). */
  readonly controls?: Partial<ControlFrame>;
}

function hand(h: Hand = {}): SampleCtx {
  const { down, ...rest } = h.pointer ?? {};
  const pointer: PointerState = h.pointer === undefined ? NO_POINTER : { ...NO_POINTER, known: true, inside: true, ...rest, buttons: new Set<MouseButton>(down ?? []) };
  return {
    isHeld: (action) => (h.held ?? []).includes(action),
    pressed: (action) => (h.pressed ?? []).includes(action),
    released: () => false,
    pointer,
    caps: h.caps ?? TIER_A_INPUT,
    view: h.view ?? { width: W, height: H },
    frame: h.frame ?? 10,
    ...(h.controls !== undefined ? { controls: { ...neutralFrame('hold', false), ...h.controls } } : {}),
  };
}

const sample = (h: Hand = {}): FsInput | null => featherstormSample(hand(h));

describe('sample: the hold scheme', () => {
  const TABLE: readonly (readonly [string, ActionId, number])[] = [
    ['forward', ACTION.forward, BTN.FWD],
    ['back', ACTION.back, BTN.BACK],
    ['left', ACTION.left, BTN.LEFT],
    ['right', ACTION.right, BTN.RIGHT],
    ['turn left', ACTION.turnLeft, BTN.TURN_L],
    ['turn right', ACTION.turnRight, BTN.TURN_R],
    ['aim left', ACTION.aimLeft, BTN.AIM_L],
    ['aim right', ACTION.aimRight, BTN.AIM_R],
    ['fire', ACTION.fire, BTN.FIRE],
  ];

  it.each(TABLE)('%s acts while its key is down, and a tap between two steps still counts once', (_name, action, bit) => {
    expect(sample({ held: [action] })).toEqual({ b: bit, t: 0 });
    expect(sample({ pressed: [action] })).toEqual({ b: bit, t: 0 });
    expect(sample({ held: [action], pressed: [action] })).toEqual({ b: bit, t: 0 });
  });

  it('keys combine: walk, turn and fire together', () => {
    expect(sample({ held: [ACTION.forward, ACTION.turnRight, ACTION.fire] })).toEqual({ b: BTN.FWD | BTN.TURN_R | BTN.FIRE, t: 0 });
    expect(sample({ held: [ACTION.forward, ACTION.left], pressed: [ACTION.use] })).toEqual({ b: BTN.FWD | BTN.LEFT | BTN.USE, t: 0 });
  });

  it('never sets a latch bit, and the stop key means nothing', () => {
    const all = sample({ held: TABLE.map((r) => r[1]), pressed: [ACTION.stop] })!;
    expect(all.b & (BTN.LATCH | BTN.TAP_FWD | BTN.TAP_BACK | BTN.TAP_STOP | BTN.TAP_LEFT | BTN.TAP_RIGHT | BTN.TAP_TURN_L | BTN.TAP_TURN_R | BTN.TAP_AIM_L | BTN.TAP_AIM_R | BTN.TAP_FIRE)).toBe(0);
    expect(sample({ pressed: [ACTION.stop] })).toBeNull();
  });
});

describe('sample: the latch scheme', () => {
  const TABLE: readonly (readonly [string, ActionId, number])[] = [
    ['walk on', ACTION.forward, BTN.TAP_FWD],
    ['walk back', ACTION.back, BTN.TAP_BACK],
    ['stop', ACTION.stop, BTN.TAP_STOP],
    ['step left', ACTION.left, BTN.TAP_LEFT],
    ['step right', ACTION.right, BTN.TAP_RIGHT],
    ['turn left', ACTION.turnLeft, BTN.TAP_TURN_L],
    ['turn right', ACTION.turnRight, BTN.TAP_TURN_R],
    ['aim left', ACTION.aimLeft, BTN.TAP_AIM_L],
    ['aim right', ACTION.aimRight, BTN.TAP_AIM_R],
    ['fire', ACTION.fire, BTN.TAP_FIRE],
  ];

  it.each(TABLE)('%s is a tap: the press says it once', (_name, action, bit) => {
    expect(sample({ caps: TIER_B_INPUT, pressed: [action] })).toEqual({ b: BTN.LATCH | bit, t: 0 });
  });

  it('reads presses only: a key the engine believes held says nothing by itself', () => {
    // Tier B holds are a guess from auto-repeat; the scheme must not depend on them.
    expect(sample({ caps: TIER_B_INPUT, held: TABLE.map((r) => r[1]) })).toBeNull();
    const taps = sample({ caps: TIER_B_INPUT, held: [ACTION.forward], pressed: [ACTION.turnLeft, ACTION.fire] })!;
    expect(taps.b).toBe(BTN.LATCH | BTN.TAP_TURN_L | BTN.TAP_FIRE);
    expect(taps.b & (BTN.FWD | BTN.BACK | BTN.LEFT | BTN.RIGHT | BTN.TURN_L | BTN.TURN_R | BTN.AIM_L | BTN.AIM_R | BTN.FIRE)).toBe(0);
  });
});

describe('sample: both schemes', () => {
  const COMMANDS: readonly (readonly [string, ActionId, number])[] = [
    ['use', ACTION.use, BTN.USE],
    ['Crumb Popper', ACTION.weapon1, BTN.WEAPON_1],
    ['Squirt Cannon', ACTION.weapon2, BTN.WEAPON_2],
    ['swap', ACTION.weaponNext, BTN.WEAPON_NEXT],
    ['map', ACTION.map, BTN.MAP],
    ['pause', ACTION.pause, BTN.PAUSE],
    ['restart', ACTION.restart, BTN.RESTART],
  ];

  it.each(COMMANDS)('%s is a one-shot command on its press, never while held', (_name, action, bit) => {
    expect(sample({ pressed: [action] })).toEqual({ b: bit, t: 0 });
    expect(sample({ held: [action] })).toBeNull();
    expect(sample({ caps: TIER_B_INPUT, pressed: [action] })).toEqual({ b: BTN.LATCH | bit, t: 0 });
    expect(sample({ caps: TIER_B_INPUT, held: [action] })).toBeNull();
  });

  it('announces the scheme on the first step of a match, then is silent while nothing happens', () => {
    // frame is -1 before the first step: the ready card must show the right keys before any press.
    expect(sample({ frame: -1 })).toEqual({ b: 0, t: 0 });
    expect(sample({ frame: 0 })).toEqual({ b: 0, t: 0 });
    expect(sample({ frame: 1 })).toBeNull();
    expect(sample({ caps: TIER_B_INPUT, frame: -1 })).toEqual({ b: BTN.LATCH, t: 0 });
    expect(sample({ caps: TIER_B_INPUT, frame: 0 })).toEqual({ b: BTN.LATCH, t: 0 });
    expect(sample({ caps: TIER_B_INPUT, frame: 1 })).toBeNull();
  });
});

describe('sample: the mouse', () => {
  const padAt = (id: string): { x: number; y: number } => {
    const b = LAYOUT.pad.find((p) => p.id === id)!;
    return { x: b.x + 1, y: b.y };
  };

  it('has a pad at the end of the panel at 80×24, larger in a large view, and on a row of its own in a narrow one', () => {
    expect(LAYOUT.viewRows).toBe(23);
    const large = featherstormLayout(157, 47);
    expect(large.viewRows).toBe(43);
    for (const layout of [LAYOUT, large]) {
      for (const b of layout.pad) {
        expect(b.x + b.w).toBeLessThanOrEqual(layout.cols);
        expect(b.x).toBeGreaterThan(layout.statusWidth);
        for (const [x, y] of [[b.x, b.y], [b.x + b.w - 1, b.y + b.h - 1]] as const) expect(padButtonAt(layout, x, y)).toBe(b);
      }
    }
    expect(LAYOUT.pad.map((b) => b.id)).toEqual(['turn-left', 'forward', 'back', 'turn-right', 'use', 'swap', 'map']);
    // Below 72 columns the pad has the bottom row to itself, edge to edge, under the numbers.
    for (const [w, h] of [[40, 14], [57, 19], [60, 24], [71, 30]] as const) {
      const narrow = featherstormLayout(w, h);
      expect([narrow.hudRows, narrow.viewRows, narrow.statusRow, narrow.statusWidth]).toEqual([2, h - 2, h - 2, w]);
      expect(narrow.pad.map((b) => b.id)).toEqual(LAYOUT.pad.map((b) => b.id));
      expect(narrow.pad[0]!.x).toBe(0);
      const last = narrow.pad[6]!;
      expect(last.x + last.w).toBe(w);
      narrow.pad.forEach((b, i) => {
        expect(b.y).toBe(h - 1);
        expect(b.w).toBeGreaterThanOrEqual(b.key === '' ? 3 : b.word.length + 2);
        if (i > 0) expect(b.x).toBe(narrow.pad[i - 1]!.x + narrow.pad[i - 1]!.w + 1);
        for (const x of [b.x, b.x + b.w - 1]) expect(padButtonAt(narrow, x, b.y)).toBe(b);
      });
      const forward = narrow.pad[1]!;
      expect(sample({ view: { width: w, height: h }, pointer: { x: forward.x, y: forward.y, down: ['left'] } })).toEqual({ b: BTN.FWD, t: 0 });
      expect(sample({ view: { width: w, height: h }, pressed: [ACTION.point], pointer: { x: narrow.pad[4]!.x, y: h - 1, down: ['left'] } })).toEqual({ b: BTN.USE, t: 0 });
    }
    // A preview keeps no row for it, and a view smaller than the game's least has none.
    expect(featherstormLayout(57, 19, true, false)).toMatchObject({ hudRows: 1, pad: [] });
    expect(featherstormLayout(35, 14).pad).toEqual([]);
  });

  it('a click says when it is on one of the pause card\'s two buttons, where the card draws them', () => {
    for (const [width, height] of [[40, 14], [57, 19], [77, 23], [103, 37], [157, 47]] as const) {
      const layout = featherstormLayout(width, height);
      const state = initFeatherstorm(1, {});
      for (const [b, chips] of [[0, SCHEMES[0]!], [BTN.LATCH, SCHEMES[1]!]] as const) {
        state.phase = 'play';
        state.scheme = chips.state;
        state.paused = true;
        for (const pixels of [true, false]) {
          const s = createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: pixels ? ['cell', 'half'] : ['cell'], colorDepth: pixels ? 'truecolor' : 'mono' }, measure: defaultMeasure });
          featherstorm.render(state, s, { timeMs: 0, theme: TEST_THEME, reducedMotion: true, alpha: 0, frame: 0, player: 0, mode: 'solo', quitKey: 'menu', seats: [] } as never);
          const row = s.rowText(layout.goRow);
          PAUSE_GO.forEach(([key, does], i) => {
            const from = row.indexOf(` ${key}  ${does} `);
            const where = `${width}x${height} ${chips.id} ${key}`;
            expect(from, where).toBeGreaterThanOrEqual(0);
            const to = from + key.length + does.length + 3;
            for (const x of [from, to]) expect(sample({ view: { width, height }, pressed: [ACTION.point], pointer: { x, y: layout.goRow, down: ['left'] } }), where).toEqual({ b: BTN.FIRE | (i === 0 ? BTN.CLICK_GO : BTN.CLICK_AGAIN), t: 0 });
          });
        }
        expect(b & (BTN.CLICK_GO | BTN.CLICK_AGAIN)).toBe(0);
      }
      expect(pauseChipAt(layout, 0, layout.goRow)).toBe(-1);
      // Two buttons, not one strip: the cells between them are neither's.
      const which = Array.from({ length: width }, (_, x) => pauseChipAt(layout, x, layout.goRow)).join(',');
      expect(which, `${width}x${height}`).toMatch(/0,-1,-1,1/);
      expect(pauseChipAt(layout, width >> 1, layout.goRow - 1)).toBe(-1);
    }
  });

  it('the left button fires while it is down on the 3D view, and nowhere else', () => {
    expect(sample({ pointer: { x: 40, y: 10, down: ['left'] } })).toEqual({ b: BTN.FIRE, t: 0 });
    expect(sample({ pointer: { x: 0, y: 0, down: ['left'] } })).toEqual({ b: BTN.FIRE, t: 0 });
    expect(sample({ pointer: { x: 40, y: LAYOUT.viewRows - 1, down: ['left'] } })).toEqual({ b: BTN.FIRE, t: 0 });
    // On the status row, outside the view, with another button, or with no button: no shot.
    expect(sample({ pointer: { x: 40, y: LAYOUT.statusRow, down: ['left'] } })).toBeNull();
    expect(sample({ pointer: { x: 40, y: 10, inside: false, down: ['left'] } })).toBeNull();
    expect(sample({ pointer: { x: 40, y: 10, down: ['right'] } })).toBeNull();
    expect(sample({ pointer: { x: 40, y: 10 } })).toBeNull();
    // A pointer the terminal has not reported yet is not at (0, 0).
    expect(sample({ pointer: { known: false, x: 40, y: 10, down: ['left'] } })).toBeNull();
  });

  it.each([
    ['forward', BTN.FWD],
    ['back', BTN.BACK],
    ['turn-left', BTN.TURN_L],
    ['turn-right', BTN.TURN_R],
  ] as const)('the pad\'s %s button is a true hold under both schemes (mouse buttons report their release everywhere)', (id, bit) => {
    expect(sample({ pointer: { ...padAt(id), down: ['left'] } })).toEqual({ b: bit, t: 0 });
    expect(sample({ caps: { ...TIER_B_INPUT, mouse: true }, pointer: { ...padAt(id), down: ['left'] } })).toEqual({ b: BTN.LATCH | bit, t: 0 });
    // Hovering over it does nothing.
    expect(sample({ pointer: padAt(id) })).toBeNull();
  });

  it.each([
    ['use', BTN.USE],
    ['swap', BTN.WEAPON_NEXT],
    ['map', BTN.MAP],
  ] as const)('the pad\'s %s button acts once on the press', (id, bit) => {
    expect(sample({ pressed: [ACTION.point], pointer: { ...padAt(id), down: ['left'] } })).toEqual({ b: bit, t: 0 });
    // Still down on the next step: nothing more.
    expect(sample({ pointer: { ...padAt(id), down: ['left'] } })).toBeNull();
  });

  it('a press on the view is a shot, never a pad command', () => {
    expect(sample({ pressed: [ACTION.point], pointer: { x: 40, y: 10, down: ['left'] } })).toEqual({ b: BTN.FIRE, t: 0 });
  });

  const DRAG: InputCaps = { ...TIER_A_INPUT, mouseMotion: false };
  const M = BTN.MOUSE;

  it('turns by the host\'s mouse look, over the view only', () => {
    expect(sample({ pointer: { x: 40, y: 10 }, controls: { lookX: 48 } })).toEqual({ b: M, t: 48 });
    expect(sample({ pointer: { x: 40, y: 10, down: ['left'] }, controls: { lookX: -31 } })).toEqual({ b: M | BTN.FIRE, t: -31 });
    // Nothing moved: nothing to say. The first step still says which cards to show.
    expect(sample({ pointer: { x: 40, y: 10 }, controls: {} })).toBeNull();
    expect(sample({ controls: {}, frame: -1 })).toEqual({ b: M, t: 0 });
    // Over the HUD rows the view does not turn: a hand holding a pad button may shake.
    expect(sample({ pointer: { x: 40, y: LAYOUT.statusRow }, controls: { lookX: 48 } })).toBeNull();
    expect(sample({ pointer: { ...padAt('forward'), down: ['left'] }, controls: { lookX: 48 } })).toEqual({ b: M | BTN.FWD, t: 0 });
    // Never more than one step may turn.
    expect(sample({ pointer: { x: 40, y: 10 }, controls: { lookX: 5000 } })!.t).toBe(PLAYER.turnInputMax);
    expect(sample({ pointer: { x: 40, y: 10 }, controls: { lookX: -5000 } })!.t).toBe(-PLAYER.turnInputMax);
  });

  it('the right button uses what is in front; where only drags are reported it looks and does nothing else', () => {
    const right = { x: 40, y: 10, down: ['right'] } as const;
    expect(sample({ pressed: [ACTION.look], pointer: right, controls: {} })).toEqual({ b: M | BTN.USE, t: 0 });
    expect(sample({ pointer: right, controls: {} })).toBeNull();
    expect(sample({ pressed: [ACTION.look], pointer: { ...padAt('map'), down: ['right'] }, controls: {} })).toBeNull();
    expect(sample({ caps: DRAG, pressed: [ACTION.look], pointer: right, controls: { lookX: 24 } })).toEqual({ b: 0, t: 24 });
  });

  it('plays the scheme the host picked, whatever the terminal would call for', () => {
    expect(sample({ held: [ACTION.forward], controls: { scheme: 'latch', taps: ['up'] } })).toEqual({ b: M | BTN.LATCH | BTN.TAP_FWD, t: 0 });
    expect(sample({ caps: TIER_B_INPUT, held: [ACTION.forward], controls: { scheme: 'hold', inferred: true } })).toEqual({ b: BTN.FWD, t: 0 });
    // A key that repeats is one press for the walk: a held S stops it and does not turn it round.
    expect(sample({ caps: TIER_B_INPUT, pressed: [ACTION.back], controls: { scheme: 'latch' } })).toBeNull();
    expect(sample({ caps: TIER_B_INPUT, pressed: [ACTION.back], controls: { scheme: 'latch', taps: ['down'] } })).toEqual({ b: BTN.LATCH | BTN.TAP_BACK, t: 0 });
  });
});

// ─── The engine's tracker ────────────────────────────────────────────────────────────────────────

describe('the keymap in the engine\'s action tracker', () => {
  const wheel = (direction: 'up' | 'down'): MouseInputEvent => ({ type: 'mouse', action: 'wheel', button: 'none', wheel: direction, notches: 1, x: 10, y: 5, dx: 0, dy: 0, mods: 0, time: 0 });

  it('walks by key position (WASD on any layout), turns on the arrows, aims on J and L, and a scrolling finger does nothing', () => {
    const tracker = createActionTracker([FEATHERSTORM_KEYMAP], createHeldKeys(false));
    // AZERTY: the key in W's position types "z".
    tracker.feed(key('z', { code: 'w' }));
    expect(tracker.isHeld(ACTION.forward)).toBe(true);
    expect(tracker.pressed(ACTION.forward)).toBe(true);
    tracker.endStep();
    expect(tracker.pressed(ACTION.forward)).toBe(false);
    expect(tracker.isHeld(ACTION.forward)).toBe(true);
    tracker.feed(key('z', { code: 'w', action: 'release' }));
    expect(tracker.isHeld(ACTION.forward)).toBe(false);
    for (const [name, action] of [['left', ACTION.turnLeft], ['j', ACTION.aimLeft], ['right', ACTION.turnRight], ['l', ACTION.aimRight], ['up', ACTION.forward], ['down', ACTION.back], ['space', ACTION.fire], ['f', ACTION.fire], ['enter', ACTION.use], ['tab', ACTION.map]] as const) {
      expect(tracker.feed(key(name)), name).toContain(action);
      tracker.feed(key(name, { action: 'release' }));
    }
    tracker.endStep();
    expect(tracker.feed(wheel('up'))).toEqual([]);
    expect(tracker.feed(wheel('down'))).toEqual([]);
    expect(tracker.feed(mouse('down', 10, 5))).toContain(ACTION.point);
    expect(tracker.feed(mouse('down', 10, 5, { button: 'right' }))).toContain(ACTION.look);
  });
});

// ─── In a session ────────────────────────────────────────────────────────────────────────────────

interface Rig {
  readonly clock: ReturnType<typeof manualClock>;
  readonly display: ReturnType<typeof fakeDisplay>;
  readonly input: ReturnType<typeof fakeInput>;
  readonly audio: ReturnType<typeof recordingAudio>;
  readonly session: ReturnType<typeof startGameSession<FsState, FsInput>>;
  readonly surface: ReturnType<typeof createSurface>;
  readonly qualities: QualityStep[];
  /** A key press now (and its release, on Tier A, `holdMs` later when given). */
  down(name: string, code?: string): void;
  up(name: string, code?: string): void;
  tap(name: string): void;
  cues(id: string): number;
}

function rig(tier: 'A' | 'B', options: { readonly ladder?: boolean; readonly caps?: Partial<InputCaps> } = {}): Rig {
  const clock = manualClock();
  const surface = createSurface({ size: { width: W, height: H }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: tier === 'A' ? 'truecolor' : '256' }, measure: defaultMeasure });
  const display = fakeDisplay(surface);
  const input = fakeInput();
  const audio = recordingAudio();
  const heldKeys = createHeldKeys(tier === 'B');
  const qualities: QualityStep[] = [];
  const ladder = options.ladder === true ? createQualityLadder(FRAME_BUDGETS.gpu, defaultLadderRungs({ budget: FRAME_BUDGETS.gpu, pixelModes: ['cell', 'half'], colorDepth: 'truecolor', gamePixelModes: FEATHERSTORM_META.pixelModes ?? ['half'] })) : undefined;
  // Keys and drags unless a test asks for a pointer that turns the view.
  const inputCaps: InputCaps = { ...(tier === 'A' ? TIER_A_INPUT : TIER_B_INPUT), mouseMotion: false, ...options.caps };
  const session = startGameSession<FsState, FsInput>({
    game: withControls(featherstorm, createControls(FEATHERSTORM_CONTROLS, { caps: inputCaps, simHz: FEATHERSTORM_META.simHz })),
    seed: 5,
    opts: { mode: 'solo', seats: [{ kind: 'local', name: 'me' }], viewport: { width: W, height: H }, options: {}, perks: [] },
    clock,
    display,
    input,
    tracker: createActionTracker([FEATHERSTORM_KEYMAP], heldKeys),
    heldKeys,
    inputCaps,
    viewport: rect(0, 0, W, H),
    theme: TEST_THEME,
    audio,
    ...(ladder !== undefined ? { ladder } : {}),
    hooks: { onQuality: (rung) => qualities.push(rung) },
  });
  clock.flush();
  const source = tier === 'A' ? ('kitty' as const) : ('legacy' as const);
  const down = (name: string, code?: string): void => input.emit({ ...key(name, { time: clock.now(), ...(code !== undefined ? { code } : {}) }), source });
  const up = (name: string, code?: string): void => {
    // Tier B terminals never say a key came up.
    if (tier === 'A') input.emit({ ...key(name, { action: 'release', time: clock.now(), ...(code !== undefined ? { code } : {}) }), source });
  };
  const tap = (name: string): void => {
    down(name);
    clock.advance(20);
    up(name);
  };
  return { clock, display, input, audio, session, surface, qualities, down, up, tap, cues: (id) => audio.cues.filter((c) => c.id === id).length };
}

/** A drag report as the decoder makes it: the new position and the travel since the last report. */
const dragTo = (x: number, y: number, dx: number, button: MouseButton): MouseInputEvent => ({ ...mouse('drag', x, y, { button }), dx });

/** What one cell of pointer travel turns. */
const CELL = LOOK_DEFAULTS.cellGain;

const px = (r: Rig): number => tiles(r.session.state.player.x);
const facing = (r: Rig): number => r.session.state.player.angle;

describe('in a session with key releases (Tier A): the hold scheme', () => {
  it('shows the hold keys on the ready card before any key is pressed, on every frame', () => {
    const r = rig('A');
    r.clock.advance(200);
    expect(r.session.state.phase).toBe('ready');
    expect(r.session.state.scheme).toBe(SCHEME_HOLD);
    expect(r.display.frames.length).toBeGreaterThan(4);
    for (const frame of r.display.frames) {
      expect(frame).toContain('leave by the hatch');
      expect(frame).not.toMatch(/ stop|W {2}to start/);
    }
    // The first frame is drawn before the first step, which is what says which keyboard this is:
    // it names no key. Every frame after it shows this keyboard's.
    expect(r.display.frames[0]).not.toMatch(/WASD|to start/);
    for (const frame of r.display.frames.slice(1)) {
      expect(frame).toMatch(/WASD {2}move/);
      expect(frame).toMatch(/Space {2}to start/);
    }
    r.session.stop();
  });

  it('walks while W is down and stops when it comes up', () => {
    const r = rig('A');
    const x0 = px(r);
    r.down('w');
    r.clock.advance(600);
    expect(r.session.state.phase).toBe('play');
    const walked = px(r) - x0;
    expect(walked).toBeGreaterThan(0.8);
    r.up('w');
    r.clock.advance(400);
    const rest = px(r);
    expect(rest - x0 - walked).toBeLessThan(0.4);
    r.clock.advance(400);
    expect(px(r)).toBe(rest);
    expect(r.session.state.player.vx).toBe(0);
    // The goal is up for a moment, and nobody is told to press X here.
    expect(r.display.last).toContain('Find the valve wheel');
    expect(r.display.last).not.toMatch(/X {2}Stop/);
    r.session.stop();
  });

  it('turns while an arrow is down, both ways, and walks and turns together', () => {
    const r = rig('A');
    r.tap('e');
    r.clock.advance(50);
    expect(facing(r)).toBe(0);
    r.down('right');
    r.clock.advance(300);
    r.up('right');
    r.clock.advance(100);
    const turned = facing(r);
    expect(turned).toBeGreaterThan(100);
    expect(turned).toBeLessThan(1024);
    r.clock.advance(300);
    expect(facing(r)).toBe(turned);
    // J and L aim: the same turn at a fraction of the speed, for something far away.
    r.down('l');
    r.clock.advance(300);
    r.up('l');
    r.clock.advance(100);
    const aimed = facing(r) - turned;
    expect(aimed).toBeGreaterThan(PLAYER.turnAim * 12);
    expect(aimed).toBeLessThan(PLAYER.turnAim * 24);
    expect(aimed).toBeLessThan((turned * PLAYER.turnAim * 1.5) / PLAYER.turnHold);
    r.down('j');
    r.clock.advance(300);
    r.up('j');
    r.clock.advance(100);
    expect(Math.abs(facing(r) - turned)).toBeLessThan(PLAYER.turnAim * 6);
    r.down('left');
    r.clock.advance(300);
    r.up('left');
    r.clock.advance(100);
    expect(Math.abs(facing(r) > 2048 ? facing(r) - 4096 : facing(r))).toBeLessThan(60);
    // Chorded: this is what the hold scheme is for.
    const x0 = px(r);
    r.down('w');
    r.down('left');
    r.clock.advance(250);
    r.up('left');
    r.up('w');
    r.clock.advance(200);
    expect(px(r)).toBeGreaterThan(x0 + 0.2);
    expect(facing(r)).toBeGreaterThan(2048);
    r.session.stop();
  });

  it('fires on Space, once per press of a tap and again while held', () => {
    const r = rig('A');
    // The Space that starts the run spends no crumb.
    r.tap('space');
    r.clock.advance(400);
    expect(r.session.state.phase).toBe('play');
    expect(r.cues(CUE.popper)).toBe(0);
    r.tap('space');
    r.clock.advance(200);
    expect(r.cues(CUE.popper)).toBe(1);
    r.down('space');
    r.clock.advance(1000);
    r.up('space');
    r.clock.advance(100);
    // The Popper's cooldown is 16 frames: about 4 shots in a held second.
    expect(r.cues(CUE.popper)).toBeGreaterThanOrEqual(4);
    expect(r.cues(CUE.popper)).toBeLessThanOrEqual(6);
    r.session.stop();
  });

  it('plays with the mouse alone: click to start and fire, drag to look, the pad to walk, use and open the map', () => {
    const r = rig('A');
    const at = (id: string): [number, number] => {
      const b = LAYOUT.pad.find((p) => p.id === id)!;
      return [b.x + 1, b.y];
    };
    expect(r.display.last).toContain(' ◄   ▲   ▼   ►  E Use C Swap M Map');
    // A click on the view starts the run; the next one fires.
    r.input.emit(mouse('down', 40, 10));
    r.clock.advance(60);
    r.input.emit(mouse('up', 40, 10));
    r.clock.advance(300);
    expect(r.session.state.phase).toBe('play');
    expect(r.cues(CUE.popper)).toBe(0);
    r.input.emit(mouse('down', 40, 10));
    r.clock.advance(60);
    r.input.emit(mouse('up', 40, 10));
    r.clock.advance(200);
    expect(r.cues(CUE.popper)).toBe(1);
    // Right-drag: the view turns by the travel, and nothing fires.
    r.input.emit(mouse('down', 40, 10, { button: 'right' }));
    r.clock.advance(40);
    for (let x = 41; x <= 46; x++) {
      r.input.emit(dragTo(x, 10, 1, 'right'));
      r.clock.advance(20);
    }
    r.input.emit(mouse('up', 46, 10, { button: 'right' }));
    r.clock.advance(100);
    expect(facing(r)).toBe(6 * CELL);
    expect(r.cues(CUE.popper)).toBe(1);
    // Back the other way, past where it started.
    r.input.emit(mouse('down', 46, 10, { button: 'right' }));
    r.clock.advance(40);
    for (let x = 45; x >= 38; x--) {
      r.input.emit(dragTo(x, 10, -1, 'right'));
      r.clock.advance(20);
    }
    r.input.emit(mouse('up', 38, 10, { button: 'right' }));
    r.clock.advance(100);
    expect(facing(r)).toBe(4096 - 2 * CELL);
    // The pad: [>] turns while it is down, [^] walks while it is down.
    r.input.emit(mouse('down', ...at('turn-right')));
    r.clock.advance(100);
    r.input.emit(mouse('up', ...at('turn-right')));
    r.clock.advance(100);
    const turned = facing(r);
    expect(turned > 4096 - 2 * CELL || turned < 512).toBe(true);
    r.clock.advance(200);
    expect(facing(r)).toBe(turned);
    const x0 = px(r);
    r.input.emit(mouse('down', ...at('forward')));
    r.clock.advance(500);
    r.input.emit(mouse('up', ...at('forward')));
    r.clock.advance(400);
    expect(px(r)).toBeGreaterThan(x0 + 0.6);
    const rest = px(r);
    r.clock.advance(300);
    expect(px(r)).toBe(rest);
    expect(r.cues(CUE.popper)).toBe(1);
    // [MAP] toggles on each press, not while held.
    r.input.emit(mouse('down', ...at('map')));
    r.clock.advance(300);
    expect(r.session.state.mapOpen).toBe(true);
    r.input.emit(mouse('up', ...at('map')));
    r.clock.advance(100);
    expect(r.session.state.mapOpen).toBe(true);
    r.input.emit(mouse('down', ...at('map')));
    r.clock.advance(60);
    r.input.emit(mouse('up', ...at('map')));
    r.clock.advance(60);
    expect(r.session.state.mapOpen).toBe(false);
    r.session.stop();
  });

  it('goes on, and starts again, by a click on the pause card', () => {
    const r = rig('A');
    r.tap('e');
    r.clock.advance(300);
    r.tap('p');
    r.clock.advance(400);
    expect(r.session.state.paused).toBe(true);
    const click = (i: number): void => {
      const row = LAYOUT.goRow;
      const x = Array.from({ length: W }, (_, c) => c).find((c) => pauseChipAt(LAYOUT, c, row) === i)! + 1;
      r.input.emit(mouse('down', x, row));
      r.clock.advance(60);
      r.input.emit(mouse('up', x, row));
      r.clock.advance(200);
    };
    // Beside the buttons nothing happens.
    r.input.emit(mouse('down', 2, 2));
    r.clock.advance(60);
    r.input.emit(mouse('up', 2, 2));
    r.clock.advance(100);
    expect(r.session.state.paused).toBe(true);
    click(0);
    expect(r.session.state.paused).toBe(false);
    expect(r.cues(CUE.popper)).toBe(0);
    r.tap('p');
    r.clock.advance(200);
    click(1);
    expect(r.session.state).toMatchObject({ phase: 'ready', run: 1, paused: false });
    r.session.stop();
  });

  it('turns with the pointer, no button down: finer than a cell, on past the edge, and still once it lies there', () => {
    const r = rig('A', { caps: { mouseMotion: true, mousePixels: true, cellPx: { width: 8, height: 16 } } });
    const move = (x: number, dpx: number): void => r.input.emit({ ...mouse('move', x, 8, { button: 'none' }), dx: Math.trunc(dpx / 8), px: x * 8, py: 128, dpx, dpy: 0 });
    r.clock.advance(100);
    expect(r.display.last).toMatch(/Mouse\/◄ ► {2}look {2}Click\/Space {2}fire/);
    r.input.emit(mouse('down', 40, 8));
    r.clock.advance(60);
    r.input.emit(mouse('up', 40, 8));
    r.clock.advance(300);
    expect(r.session.state.phase).toBe('play');
    // One pixel is an eighth of a cell.
    move(40, 1);
    r.clock.advance(50);
    expect(facing(r)).toBe(CELL / 8);
    move(45, 40);
    r.clock.advance(50);
    expect(facing(r)).toBe(CELL / 8 + 5 * CELL);
    // Pushed against the edge the view goes on turning, for one turn at the most.
    move(79, 272);
    r.clock.advance(300);
    const early = facing(r);
    r.clock.advance(300);
    expect(facing(r)).toBeGreaterThan(early);
    r.clock.advance(4000);
    const still = facing(r);
    r.clock.advance(1000);
    expect(facing(r)).toBe(still);
    // Nothing of this fired, and a right click is Use, not a look.
    expect(r.cues(CUE.popper)).toBe(0);
    expect(r.session.state.scheme).toBe(SCHEME_HOLD | SCHEME_MOUSE);
    r.session.stop();
  });

  it('shows the end card to somebody who is still firing', () => {
    const r = rig('A');
    r.tap('space');
    r.clock.advance(400);
    r.down('space');
    r.clock.advance(500);
    r.session.state.player.hp = 0;
    r.clock.advance(5000);
    expect(r.session.state.phase).toBe('lost');
    expect(r.display.last).toMatch(/Space {2}Play again/);
    r.up('space');
    r.clock.advance(50);
    r.tap('space');
    r.clock.advance(300);
    expect(r.session.state.phase).toBe('ready');
    expect(r.display.last).toMatch(/Space {2}to start/);
    r.session.stop();
  });

  it('pauses on P with the hold help, and resumes', () => {
    const r = rig('A');
    r.tap('e');
    r.clock.advance(100);
    r.tap('p');
    r.clock.advance(100);
    expect(r.session.state.paused).toBe(true);
    expect(r.display.last).toMatch(/P {2}Go on {4}R {2}Start again/);
    expect(r.display.last).toMatch(/WASD {2}move/);
    const frame = r.session.state.frame;
    r.clock.advance(500);
    expect(r.session.state.frame).toBe(frame);
    r.tap('p');
    r.clock.advance(200);
    expect(r.session.state.paused).toBe(false);
    expect(r.session.state.frame).toBeGreaterThan(frame);
    r.session.stop();
  });
});

describe('in a session without key releases (Tier B): the latch scheme', () => {
  it('shows the latch keys on the ready card before any key is pressed', () => {
    const r = rig('B');
    r.clock.advance(200);
    expect(r.session.state.phase).toBe('ready');
    expect(r.session.state.scheme).toBe(SCHEME_LATCH);
    expect(r.display.last).toMatch(/W {2}walk {2}X {2}stop/);
    expect(r.display.last).toMatch(/W {2}to start/);
    // No frame ever showed the other scheme's keys, and every frame after the first shows this one's.
    expect(r.display.frames.length).toBeGreaterThan(4);
    for (const frame of r.display.frames) expect(frame).not.toMatch(/WASD|Space {2}to start/);
    expect(r.display.frames[0]).not.toMatch(/walk|to start/);
    for (const frame of r.display.frames.slice(1)) expect(frame).toMatch(/W {2}to start/);
    r.session.stop();
  });

  it('one press of W walks on with no key held, until X', () => {
    const r = rig('B');
    const x0 = px(r);
    r.down('w');
    r.clock.advance(400);
    expect(r.session.state.phase).toBe('play');
    expect(r.session.state.player.latchMove).toBe(1);
    const a = px(r);
    expect(a).toBeGreaterThan(x0 + 0.4);
    // Nothing more arrives from the keyboard: it keeps walking.
    r.clock.advance(400);
    expect(px(r)).toBeGreaterThan(a + 0.4);
    // While it does, the view says how to stop.
    expect(r.display.last).toMatch(/X {2}Stop/);
    r.down('x');
    r.clock.advance(700);
    expect(r.session.state.player.latchMove).toBe(0);
    const rest = px(r);
    r.clock.advance(400);
    expect(px(r)).toBe(rest);
    expect(r.display.last).not.toMatch(/X {2}Stop/);
    r.session.stop();
  });

  it('a W that auto-repeats (a held key on such a terminal) is still one latch, and S stops it then backs away', () => {
    const r = rig('B');
    r.down('w');
    r.clock.advance(450);
    for (let i = 0; i < 12; i++) {
      r.down('w');
      r.clock.advance(33);
    }
    expect(r.session.state.player.latchMove).toBe(1);
    r.down('s');
    r.clock.advance(700);
    expect(r.session.state.player.latchMove).toBe(0);
    const rest = px(r);
    r.clock.advance(600);
    expect(px(r)).toBe(rest);
    r.down('s');
    r.clock.advance(400);
    expect(r.session.state.player.latchMove).toBe(-1);
    expect(px(r)).toBeLessThan(rest - 0.2);
    r.session.stop();
  });

  // Small steps up to a door: W, X, W, X. The second W waits to be told from a repeat; X did not wait
  // for it, came first, and the duck walked off on its own.
  it('stops when X follows W at once, however soon after the last step', () => {
    const r = rig('B');
    r.down('e');
    r.clock.advance(100);
    let at = px(r);
    for (let i = 1; i <= 5; i++) {
      r.down('w');
      r.clock.advance(44);
      r.down('x');
      r.clock.advance(330);
      expect(r.session.state.player.latchMove, `step ${i}`).toBe(0);
      expect(px(r), `step ${i}`).toBeGreaterThan(at);
      expect(px(r) - at, `step ${i}`).toBeLessThan(0.5);
      at = px(r);
    }
    r.session.stop();
  });

  it('turns by exact taps, and keeps turning while the arrow auto-repeats', () => {
    const r = rig('B');
    r.down('e');
    r.clock.advance(100);
    for (let i = 1; i <= 4; i++) {
      r.down('right');
      r.clock.advance(300);
      expect(facing(r), `tap ${i}`).toBe(i * LATCH.turnTap);
    }
    for (let i = 3; i >= -2; i--) {
      r.down('left');
      r.clock.advance(300);
      expect(facing(r)).toBe((i * LATCH.turnTap + 4096) % 4096);
    }
    // Aim taps are a quarter of a turn step each, at once: four of them are one step.
    const coarse = facing(r);
    for (let i = 1; i <= 4; i++) {
      r.down('l');
      r.clock.advance(120);
      expect(facing(r)).toBe((coarse + i * LATCH.aimTap) % 4096);
    }
    expect(LATCH.aimTap * 4).toBe(LATCH.turnTap);
    for (let i = 0; i < 4; i++) {
      r.down('j');
      r.clock.advance(120);
    }
    expect(facing(r)).toBe(coarse);
    // A held arrow: the first press, the terminal's repeat delay, then repeats at 30 a second.
    const from = facing(r);
    r.down('right');
    r.clock.advance(450);
    for (let i = 0; i < 30; i++) {
      r.down('right');
      r.clock.advance(33);
    }
    r.clock.advance(300);
    const swept = (facing(r) - from + 4096) % 4096;
    expect(swept).toBeGreaterThan(600);
    expect(swept).toBeLessThan(2048);
    // And it stops when the repeats stop.
    const rest = facing(r);
    r.clock.advance(300);
    expect(facing(r)).toBe(rest);
    r.session.stop();
  });

  it('sidesteps a stride per tap, fires a shot per tap, and walks, turns and fires in one breath', () => {
    const r = rig('B');
    r.down('e');
    r.clock.advance(100);
    const y0 = tiles(r.session.state.player.y);
    r.down('d');
    r.clock.advance(500);
    const stride = tiles(r.session.state.player.y) - y0;
    expect(stride).toBeGreaterThan(0.15);
    expect(stride).toBeLessThan(1);
    r.down('a');
    r.clock.advance(500);
    expect(Math.abs(tiles(r.session.state.player.y) - y0)).toBeLessThan(0.05);
    for (let i = 1; i <= 3; i++) {
      r.down('space');
      r.clock.advance(400);
      expect(r.cues(CUE.popper), `shot ${i}`).toBe(i);
    }
    // What a single-key terminal could never do with held keys: walk on, turn and fire, one key at a time.
    const x0 = px(r);
    r.down('w');
    r.clock.advance(100);
    r.down('space');
    r.clock.advance(100);
    r.down('left');
    r.clock.advance(300);
    expect(px(r)).toBeGreaterThan(x0 + 0.3);
    expect(r.cues(CUE.popper)).toBe(4);
    expect(facing(r)).toBe(4096 - LATCH.turnTap);
    expect(r.session.state.player.latchMove).toBe(1);
    r.session.stop();
  });

  it('pauses with the latch help, and a restart keeps the scheme on the new ready card', () => {
    const r = rig('B');
    r.down('w');
    r.clock.advance(200);
    r.down('p');
    r.clock.advance(100);
    expect(r.session.state.paused).toBe(true);
    expect(r.display.last).toMatch(/P {2}Go on {4}R {2}Start again/);
    expect(r.display.last).toMatch(/W {2}walk {2}X {2}stop/);
    r.down('r');
    r.clock.advance(200);
    expect(r.session.state.phase).toBe('ready');
    expect(r.session.state.scheme).toBe(SCHEME_LATCH);
    expect(r.display.last).toMatch(/W {2}to start/);
    r.session.stop();
  });
});

// ─── Under load ──────────────────────────────────────────────────────────────────────────────────

describe('under load: frames get slower and coarser, input does not get lost', () => {
  /** The same keys at the same times for any rig: walking, turning, firing, the map, over 16 s, then a quiet tail. */
  function play(r: Rig, between: (ms: number) => void): void {
    const wait = (ms: number): void => {
      for (let t = 0; t < ms; t += 10) {
        r.clock.advance(10);
        between(r.clock.now());
      }
    };
    r.tap('e');
    wait(180);
    for (let round = 0; round < 8; round++) {
      r.down('w');
      wait(300);
      r.tap('m');
      wait(200);
      r.up('w');
      r.down(round % 2 === 0 ? 'right' : 'left');
      wait(150 + round * 10);
      r.up(round % 2 === 0 ? 'right' : 'left');
      r.tap('space');
      wait(330);
      r.tap('space');
      wait(330);
      r.down('s');
      wait(200);
      r.up('s');
      r.tap('m');
      wait(250);
    }
    // Long enough for both ladders to climb all the way back (two rungs of 5 s, three levels of 3 s).
    wait(22_000);
  }

  it('the frame rate and the detail step down and climb back, and the run is the one an unloaded session plays', () => {
    const calm = rig('A');
    play(calm, () => {});
    const calmDetail = detailLevelOf(calm.surface);
    expect(calmDetail).toBe(DETAIL_FULL);
    resetDetailLadders();

    const busy = rig('A', { ladder: true });
    expect(busy.session.quality?.fps).toBe(30);
    let lowestFps = 30;
    let coarsest = DETAIL_FULL;
    let skipped = 0;
    play(busy, (ms) => {
      // Seconds 1 to 7: every frame takes the terminal too long, and now and then it stops reading.
      const loaded = ms >= 1000 && ms < 7000;
      busy.display.stats = loaded ? { encodeMs: 9, bytes: 90_000 } : {};
      busy.display.backpressure = loaded && Math.floor(ms / 250) % 4 === 3;
      if (busy.display.backpressure) skipped++;
      lowestFps = Math.min(lowestFps, busy.session.quality?.fps ?? 30);
      coarsest = Math.max(coarsest, detailLevelOf(busy.surface));
    });
    expect(skipped).toBeGreaterThan(50);
    // Down: the engine's ladder took the frame rate to its lowest rung, ours took the detail down.
    expect(lowestFps).toBe(15);
    expect(coarsest).toBeGreaterThan(DETAIL_FULL);
    expect(busy.qualities.map((q) => q.fps).slice(0, 2)).toEqual([20, 15]);
    expect(busy.display.presents).toBeLessThan(calm.display.presents * 0.85);
    // And back up once the load has gone.
    expect(busy.session.quality?.fps).toBe(30);
    expect(detailLevelOf(busy.surface)).toBe(DETAIL_FULL);

    // Input: the simulation never noticed. Same steps, same state, same sounds.
    expect(busy.session.frame).toBe(calm.session.frame);
    expect(busy.session.loopStats.droppedSteps).toBe(0);
    expect(calm.session.loopStats.droppedSteps).toBe(0);
    expect(canonicalHash(busy.session.state)).toBe(canonicalHash(calm.session.state));
    expect(busy.audio.cues.map((c) => c.id)).toEqual(calm.audio.cues.map((c) => c.id));
    // The run did something worth comparing: it walked, turned, fired all 16 shots and ended with the map shut.
    expect(calm.session.state.phase).toBe('play');
    expect(calm.cues(CUE.popper)).toBe(16);
    expect(calm.session.state.mapOpen).toBe(false);
    expect(tiles(calm.session.state.player.x)).not.toBe(2.5);
    calm.session.stop();
    busy.session.stop();
  });
});
