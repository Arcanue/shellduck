// Bread Lobbers' controls: every key of the design, the mouse slingshot at every window size, clicks
// on chips and buttons, and the check that keeps malformed inputs out of replays.
import { describe, expect, it } from 'vitest';
import type { InputEvent, MouseInputEvent, Rect } from '../../engine/contracts/index.js';
import { Mod } from '../../engine/contracts/index.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { breadLobbers } from './engine.js';
import { arena } from './fixtures.js';
import { ACTION_QUIT, BUTTON_WALK, FAST_STEP, LOB_KEYMAP, WHEEL_POWER, isLobInput } from './module-keymap.js';
import { stepLob } from './module-state.js';
import { MAP_H, MAP_W, MATCH_ROUNDS, NEXT_DELAY, WEAPON_COUNT } from './rules.js';
import { breadsLayout, cellOfMap, inRect, lobLayout, mapAt, overLayout, pauseLayout } from './surface-layout.js';
import { CARD_HELP, CARD_PAUSED, type LobGame, type LobInput } from './types.js';

/** Views the game is played in: the smallest allowed, `sudocade play` inside 80×24, and the larger windows. */
const VIEWS = [
  { width: 56, height: 17 },
  { width: 57, height: 19 },
  { width: 64, height: 20 },
  { width: 77, height: 23 },
  { width: 80, height: 24 },
  { width: 120, height: 40 },
  { width: 200, height: 60 },
] as const;
const VIEW = VIEWS[4];

function feed(ev: InputEvent, view: { width: number; height: number } = VIEW): LobInput | null {
  const tracker = fakeTracker([LOB_KEYMAP]);
  return breadLobbers.input!(ev, { actions: tracker.feed(ev), view } as never);
}

const wheel = (direction: 'up' | 'down', notches = 1): MouseInputEvent => ({ ...mouse('wheel', 10, 10), button: 'none', wheel: direction, notches });

describe('bread-lobbers keys', () => {
  it.each<[string, InputEvent, LobInput | null]>([
    ['Space throws', key('space'), { kind: 'fire' }],
    ['Enter throws', key('enter'), { kind: 'fire' }],
    ['Left turns the aim up the scale (towards the left)', key('left'), { kind: 'aim', da: 1, dp: 0 }],
    ['Right turns it down the scale', key('right'), { kind: 'aim', da: -1, dp: 0 }],
    ['Up is more power', key('up'), { kind: 'aim', da: 0, dp: 1 }],
    ['Down is less', key('down'), { kind: 'aim', da: 0, dp: -1 }],
    ['Shift+Left turns five degrees', key('left', { mods: Mod.Shift }), { kind: 'aim', da: FAST_STEP, dp: 0 }],
    ['Shift+Right turns five degrees', key('right', { mods: Mod.Shift }), { kind: 'aim', da: -FAST_STEP, dp: 0 }],
    ['Shift+Up is five more', key('up', { mods: Mod.Shift }), { kind: 'aim', da: 0, dp: FAST_STEP }],
    ['Shift+Down is five less', key('down', { mods: Mod.Shift }), { kind: 'aim', da: 0, dp: -FAST_STEP }],
    ['Page Up is five more', key('pageup'), { kind: 'aim', da: 0, dp: FAST_STEP }],
    ['Page Down is five less', key('pagedown'), { kind: 'aim', da: 0, dp: -FAST_STEP }],
    ['A waddles left', key('a'), { kind: 'walk', dx: -1 }],
    ['D waddles right', key('d'), { kind: 'walk', dx: 1 }],
    ['A is where A is on a QWERTY board (Q on AZERTY)', key('q', { code: 'a' }), { kind: 'walk', dx: -1 }],
    ['1 picks the Crumb Shot', key('1'), { kind: 'weapon', weapon: 0 }],
    ['6 picks the Feather Warp', key('6'), { kind: 'weapon', weapon: 5 }],
    ['the number pad picks too', key('kp3'), { kind: 'weapon', weapon: 2 }],
    ['Tab steps to the next bread', key('tab'), { kind: 'cycle', dir: 1 }],
    ['Shift+Tab steps back', key('tab', { mods: Mod.Shift }), { kind: 'cycle', dir: -1 }],
    ['S is the setup, after a round', key('s'), { kind: 'setup' }],
    ['H is how to play', key('h'), { kind: 'help' }],
    ['P pauses', key('p'), { kind: 'pause' }],
    ['Q is the host\'s (quit or menu)', key('q'), null],
    ['other keys do nothing', key('x'), null],
    ['7 is not a bread', key('7'), null],
  ])('%s', (_name, ev, input) => {
    expect(feed(ev)).toEqual(input);
  });

  it('every digit from 1 to 6 picks its bread', () => {
    for (let i = 0; i < WEAPON_COUNT; i++) expect(feed(key(String(i + 1) as never))).toEqual({ kind: 'weapon', weapon: i });
  });

  it('holding a key works by the terminal\'s own repeat: no key-release events are needed', () => {
    expect(breadLobbers.meta.needsReleaseEvents).toBe(false);
    for (const name of ['left', 'right', 'up', 'down', 'a', 'd'] as const) {
      const input = feed(key(name, { action: 'repeat' }));
      expect(input, name).not.toBeNull();
    }
    // Throwing does not repeat: a held Space throws once.
    expect(feed(key('space', { action: 'repeat' }))).toBeNull();
    expect(feed(key('space', { action: 'release' }))).toBeNull();
  });

  it('binds Q to the host\'s quit, and every action has a label and a way to trigger it', () => {
    expect(LOB_KEYMAP.bindings.find((b) => b.action === ACTION_QUIT)).toBeDefined();
    expect(LOB_KEYMAP.context).toBe('game:bread-lobbers');
    const ids = LOB_KEYMAP.actions.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const a of LOB_KEYMAP.actions) {
      expect(a.label.length, a.id).toBeGreaterThan(0);
      expect(a.description?.length ?? 0, a.id).toBeGreaterThan(8);
      expect(LOB_KEYMAP.bindings.some((b) => b.action === a.id && b.chords.length > 0), a.id).toBe(true);
    }
    for (const b of LOB_KEYMAP.bindings) expect(ids).toContain(b.action);
    // The hint row has the essentials.
    const hinted = LOB_KEYMAP.actions.filter((a) => a.hint !== false).map((a) => a.label);
    for (const label of ['Throw', 'Aim', 'Power', 'Waddle', 'Bread', 'How to play', 'Quit']) expect(hinted).toContain(label);
  });
});

describe('bread-lobbers mouse', () => {
  it.each(VIEWS)('$width×$height: every chip and button is inside the view, apart from the others, and does its job', (view) => {
    const lay = lobLayout(view.width, view.height);
    expect(lay.crop).toBe(false);
    expect(lay.hud).toBe(true);
    expect(lay.chips).toHaveLength(WEAPON_COUNT);
    const rects = [...lay.chips, lay.walkLeft!, lay.walkRight!, lay.aimLeft!, lay.aimRight!, lay.powerDown!, lay.powerUp!, lay.fire!];
    for (const r of rects) {
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x + r.width).toBeLessThanOrEqual(view.width);
      expect(r.y).toBeGreaterThanOrEqual(lay.world.y + lay.world.height);
      expect(r.y + r.height).toBeLessThanOrEqual(view.height);
      expect(r.width).toBeGreaterThanOrEqual(1);
    }
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]!;
        const b = rects[j]!;
        const apart = a.y + a.height <= b.y || b.y + b.height <= a.y || a.x + a.width <= b.x || b.x + b.width <= a.x;
        expect(apart, `${i} and ${j} overlap`).toBe(true);
      }
    }
    for (let i = 0; i < WEAPON_COUNT; i++) {
      const r = lay.chips[i]!;
      for (const x of [r.x, r.x + r.width - 1]) expect(feed(mouse('down', x, r.y), view)).toEqual({ kind: 'weapon', weapon: i });
    }
    expect(feed(mouse('down', lay.walkLeft!.x, lay.walkLeft!.y), view)).toEqual({ kind: 'walk', dx: -BUTTON_WALK });
    expect(feed(mouse('down', lay.walkRight!.x, lay.walkRight!.y), view)).toEqual({ kind: 'walk', dx: BUTTON_WALK });
    expect(feed(mouse('down', lay.fire!.x + 4, lay.fire!.y), view)).toEqual({ kind: 'throw' });
    for (const [r, da, dp] of [
      [lay.aimLeft!, 1, 0],
      [lay.aimRight!, -1, 0],
      [lay.powerDown!, 0, -1],
      [lay.powerUp!, 0, 1],
    ] as const) expect(feed(mouse('down', r.x, r.y), view)).toEqual({ kind: 'aim', da, dp });
  });

  it.each(VIEWS)('$width×$height: the whole map is on screen and a cell maps back to the map pixel drawn in it', (view) => {
    const lay = lobLayout(view.width, view.height);
    for (const [mx, my] of [
      [0, 0],
      [MAP_W - 1, MAP_H - 1],
      [80, 40],
      [23, 61],
    ] as const) {
      const cell = cellOfMap(lay, mx, my);
      expect(inRect(lay.world, cell.x, cell.y), `map ${mx},${my} is at ${cell.x},${cell.y}`).toBe(true);
      const back = mapAt(lay, cell.x, cell.y);
      // A cell is one screen pixel wide and two tall: 1/scale by 2/scale map pixels.
      expect(Math.abs(back.x - mx)).toBeLessThanOrEqual(Math.ceil(1 / lay.scale));
      expect(Math.abs(back.y - my)).toBeLessThanOrEqual(Math.ceil(2 / lay.scale));
    }
    expect(lay.scale).toBeGreaterThanOrEqual(0.35);
  });

  it.each(VIEWS)('$width×$height: press, drag back and let go is a throw, opposite to the drag', (view) => {
    const lay = lobLayout(view.width, view.height);
    const st = arena({ ducks: [100, 20] });
    const duck = st.ducks[0]!;
    const from = cellOfMap(lay, duck.x, duck.y - 3);
    // Drag 30 map pixels right and 30 down: the throw goes up and to the left, at 135 degrees.
    const to = cellOfMap(lay, duck.x + 30, duck.y - 3 + 30);
    const down = feed(mouse('down', from.x, from.y), view)!;
    const drag = feed(mouse('drag', to.x, to.y), view)!;
    const up = feed(mouse('up', to.x, to.y), view)!;
    expect(down).toMatchObject({ kind: 'pull', phase: 'start' });
    expect(drag).toMatchObject({ kind: 'pull', phase: 'move' });
    expect(up).toMatchObject({ kind: 'pull', phase: 'end' });
    stepLob(st, [{ player: 0, input: down }]);
    expect(st.pull).not.toBeNull();
    stepLob(st, [{ player: 0, input: drag }]);
    // The dotted arc follows the drag before anything is thrown.
    expect(st.phase).toBe('aim');
    expect(Math.abs(st.ducks[0]!.angle - 135)).toBeLessThanOrEqual(8);
    expect(Math.abs(st.ducks[0]!.power - 88)).toBeLessThanOrEqual(12);
    stepLob(st, [{ player: 0, input: up }]);
    expect(st.phase).toBe('flight');
    expect(st.last!.angle).toBe(st.ducks[0]!.angle);
  });

  it('a drag may start anywhere on the map, and run off its edge', () => {
    const lay = lobLayout(VIEW.width, VIEW.height);
    const st = arena({ ducks: [30, 120] });
    const start = feed(mouse('down', lay.world.x + 40, lay.world.y + 4))!;
    const end = feed(mouse('up', lay.world.x - 0, lay.world.y + 4 + 30))!; // below the view's HUD row
    expect(start).toMatchObject({ kind: 'pull', phase: 'start' });
    expect(end).toMatchObject({ kind: 'pull', phase: 'end' });
    stepLob(st, [{ player: 0, input: start }]);
    stepLob(st, [{ player: 0, input: end }]);
    expect(st.phase).toBe('flight');
    expect(st.last!.angle).toBeLessThan(90); // dragged left and down: thrown up and to the right
  });

  it('a right click lets go of a drag without throwing; the wheel trims the power', () => {
    expect(feed(mouse('down', 30, 10, { button: 'right' }))).toEqual({ kind: 'pull', phase: 'cancel', x: 0, y: 0 });
    expect(feed(wheel('up'))).toEqual({ kind: 'aim', da: 0, dp: WHEEL_POWER });
    expect(feed(wheel('down', 3))).toEqual({ kind: 'aim', da: 0, dp: -3 * WHEEL_POWER });
    expect(feed(mouse('move', 30, 10))).toBeNull();
    expect(feed(mouse('down', 30, 10, { button: 'middle' }))).toBeNull();
  });

  it.each(VIEWS)('$width×$height: a card answers where something is drawn on it, and nowhere else', (view) => {
    const lay = lobLayout(view.width, view.height);
    const finished = (wins: number[]): LobGame => {
      const st = arena({ ducks: [30, 120] });
      return Object.assign(st, { phase: 'over', winner: 0, wins, overFrames: NEXT_DELAY });
    };
    const carded = (card: number): LobGame => Object.assign(arena({ ducks: [30, 120] }), { card });
    const pause = pauseLayout(lay);
    const over = overLayout(lay);
    const says = (st: LobGame): string => `${st.phase}/${st.round}/${st.card}`;
    const cards: [string, () => LobGame, [Rect, string][]][] = [
      ['pause', () => carded(CARD_PAUSED), [[pause.goOn, 'aim/0/0'], [pause.breads, `aim/0/${CARD_HELP}`]]],
      ['breads', () => carded(CARD_HELP), [[breadsLayout(lay, true).back, 'aim/0/0']]],
      ['round', () => finished([1, 0]), [[over.next, 'aim/1/0'], [over.setup, 'ready/0/0']]],
      ['match', () => finished([MATCH_ROUNDS, 1]), [[over.next, 'ready/0/0']]],
    ];
    for (const [name, make, zones] of cards) {
      const before = says(make());
      for (let y = 0; y < view.height; y++) {
        for (let x = 0; x < view.width; x++) {
          const input = feed(mouse('down', x, y), view);
          const at = zones.find(([r]) => inRect(r, x, y));
          // Most cells are plain pond: a press there says so, and that is the same press for all of them.
          if (at === undefined && input?.kind === 'pull' && input.card === undefined && (x + y) % 7 !== 0) continue;
          const st = make();
          if (input !== null) stepLob(st, [{ player: 0, input }]);
          expect(says(st), `${name} at ${x},${y}`).toBe(at?.[1] ?? before);
          expect(st.pull).toBeNull();
        }
      }
    }
  });

  it.each(VIEWS)('$width×$height: the power gauge sets the power, pressed or dragged along, and never throws', (view) => {
    const lay = lobLayout(view.width, view.height);
    const g = lay.gauges[2]!;
    const st = arena({ ducks: [30, 120] });
    const send = (ev: InputEvent): void => {
      const input = feed(ev, view);
      if (input !== null) stepLob(st, [{ player: 0, input }]);
    };
    const angle = st.ducks[0]!.angle;
    const fills = (cells: number): void => expect(Math.round((g.width * st.ducks[0]!.power) / 100)).toBe(cells);
    send(mouse('down', g.x + 9, g.y));
    fills(10);
    send(mouse('drag', g.x + 3, g.y));
    fills(4);
    // The hand need not stay on the row, and past the ends the gauge is empty or full.
    send(mouse('drag', g.x + 5, g.y - 6));
    fills(6);
    send(mouse('drag', view.width - 1, g.y));
    expect(st.ducks[0]!.power).toBe(100);
    send(mouse('drag', 0, g.y));
    expect(st.ducks[0]!.power).toBe(1);
    send(mouse('drag', g.x + 6, g.y));
    send(mouse('up', g.x + 6, g.y));
    fills(7);
    expect([st.phase, st.pull, 'slide' in st, st.ducks[0]!.angle]).toEqual(['aim', null, false, angle]);
    // Let go is let go: the pointer passing over the bar changes nothing.
    send(mouse('drag', g.x, g.y));
    fills(7);
    // Nor does any other place in the bar take hold of the slingshot.
    for (let y = lay.bar!.y; y < view.height; y++) {
      for (let x = 0; x < view.width; x++) {
        const input = feed(mouse('down', x, y), view);
        expect(input?.kind === 'pull' && input.phase === 'start', `${x},${y}`).toBe(false);
      }
    }
  });

  it('a pause in the middle of a drag lets go of it, and so does a key: nothing is left hanging', () => {
    const lay = lobLayout(VIEW.width, VIEW.height);
    const drag = (st: LobGame): void => {
      for (const ev of [mouse('down', 40, 12), mouse('drag', 34, 15)]) stepLob(st, [{ player: 0, input: feed(ev)! }]);
      expect(st.pull).not.toBeNull();
    };
    for (const card of ['p', 'h'] as const) {
      const st = arena({ ducks: [30, 120] });
      drag(st);
      stepLob(st, [{ player: 0, input: feed(key(card))! }]);
      expect(st.pull, card).toBeNull();
      // The button comes up while the card is there; afterwards the duck walks as ever.
      stepLob(st, [{ player: 0, input: feed(mouse('up', 34, 15))! }]);
      stepLob(st, [{ player: 0, input: feed(key(card))! }]);
      expect([st.card, st.phase]).toEqual([0, 'aim']);
    }
    // A drag whose end never came (the host's own menu took it) does not hold the duck.
    const st = arena({ ducks: [30, 120] });
    drag(st);
    stepLob(st, [{ player: 0, input: feed(key('d'))! }]);
    for (let i = 0; i < 6; i++) stepLob(st, []);
    expect([st.pull, st.ducks[0]!.x]).toEqual([null, 31]);
    // The same for the gauge.
    stepLob(st, [{ player: 0, input: feed(mouse('down', lay.gauges[2]!.x, lay.gauges[2]!.y))! }]);
    stepLob(st, [{ player: 0, input: feed(key('p'))! }]);
    expect('slide' in st).toBe(false);
  });

  it('in a view too small for the HUD (a preview) a press only means "go on"', () => {
    const view = { width: 40, height: 12 };
    expect(lobLayout(view.width, view.height).crop).toBe(true);
    expect(feed(mouse('down', 5, 5), view)).toEqual({ kind: 'next' });
    expect(feed(mouse('drag', 9, 9), view)).toBeNull();
  });
});

describe('bread-lobbers input validation', () => {
  it('accepts every well-formed input and refuses the rest', () => {
    for (const ok of [
      { kind: 'aim', da: 1, dp: -1 },
      { kind: 'set', angle: 10, power: 20 },
      { kind: 'set', angle: 10, power: 20, weapon: 3 },
      { kind: 'weapon', weapon: 2 },
      { kind: 'cycle', dir: -1 },
      { kind: 'walk', dx: -3 },
      { kind: 'fire' },
      { kind: 'shot', angle: 45, power: 50, weapon: 0 },
      { kind: 'pull', phase: 'move', x: 3, y: 4 },
      { kind: 'pull', phase: 'press', x: 3, y: 4, power: 50 },
      { kind: 'pull', phase: 'start', x: 3, y: 4, pick: 49, card: 9 },
      { kind: 'throw' },
      { kind: 'setup' },
      { kind: 'pass' },
      { kind: 'next' },
      { kind: 'pause' },
      { kind: 'help' },
    ]) {
      expect(isLobInput(ok), JSON.stringify(ok)).toBe(true);
    }
    for (const bad of [
      null,
      undefined,
      7,
      'fire',
      {},
      { kind: 'boom' },
      { kind: 'aim', da: 1 },
      { kind: 'aim', da: 0.5, dp: 0 },
      { kind: 'set', angle: '10', power: 20 },
      { kind: 'set', angle: 10, power: 20, weapon: 'acorn' },
      { kind: 'cycle', dir: 2 },
      { kind: 'walk' },
      { kind: 'shot', angle: 45, power: 50 },
      { kind: 'pull', phase: 'yank', x: 1, y: 1 },
      { kind: 'pull', phase: 'move', x: 1, y: 1, power: 101 },
      { kind: 'pull', phase: 'start', x: 1, y: 1, card: 32 },
      { kind: 'pull', phase: 'move', x: 1.5, y: 1 },
    ]) {
      expect(isLobInput(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});
