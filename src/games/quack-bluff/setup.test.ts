// The match-setup card: the hub seats you and one Normal bot (meta.players.min), and before the first
// roll the card turns that into two to six ducks, a bot level, wild ones, the exact call and the dice
// each, by keys and by the mouse. Dealing gives exactly the match `init` makes for those options.
import { describe, expect, it } from 'vitest';
import type { InputEvent, RootSurface, SeatInfo } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { defaultSeats } from '../../engine/app/index.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME, fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { qbBot } from './bot.js';
import { quackBluff } from './engine.js';
import { qbLayout } from './layout.js';
import { QB_KEYMAP, isQbInput, qbInput } from './module-keymap.js';
import { deserializeQb, serializeQb } from './module-save.js';
import { SETUP_COME, SETUP_DICE, SETUP_DOWN, SETUP_LEVEL, SETUP_START, SETUP_TABLE, SETUP_WILD, qbSetupCard, setupOptions, type QbSetup, type SetupCard } from './setup.js';
import { FIRST_DICE, FIRST_TABLE, opensSetup, type QbGame } from './state.js';
import { drainQb, newQb } from './step.js';

const HUB = defaultSeats(quackBluff.meta);
const VIEW = { width: 60, height: 22 };

function hubMatch(seed = 9): QbGame {
  return quackBluff.init(seed, { mode: HUB.mode, seats: HUB.seats, viewport: VIEW, options: {}, perks: [] });
}

/** Where the hub's windows put the game: 160×48, 100×30, 80×24 and 60×20. */
const HUB_VIEWS = [
  { width: 157, height: 47 },
  { width: 97, height: 29 },
  { width: 77, height: 23 },
  { width: 57, height: 19 },
];

function cardOf(view: { width: number; height: number }): SetupCard {
  const lay = qbLayout(view.width, view.height, 2, 0);
  return qbSetupCard(view.width, view.height, lay.wheel?.rect.y, lay.pond.y);
}

function draw(st: QbGame, view = VIEW, over: { timeMs?: number; reducedMotion?: boolean } = {}): RootSurface {
  const s = createSurface({ size: view, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
  quackBluff.render(st, s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode: 'vs-ai', quitKey: 'menu', ...over });
  return s;
}

function press(st: QbGame, ev: InputEvent, view = VIEW): void {
  const tracker = fakeTracker([QB_KEYMAP]);
  const input = qbInput(ev, { actions: tracker.feed(ev), view, player: 0 });
  quackBluff.step(st, input === null ? [] : [{ player: 0, input }], 0);
  drainQb(st);
}

function chip(item: number, value: number, view = VIEW): { x: number; y: number } {
  const card = qbSetupCard(view.width, view.height, qbLayout(view.width, view.height, 2, 0).wheel?.rect.y, qbLayout(view.width, view.height, 2, 0).pond.y);
  const c = item === SETUP_START ? card.start : card.chips.find((k) => k.item === item && k.value === value)!;
  return { x: c.rect.x + 1, y: c.rect.y };
}

/** The state with the parts that only say how it got there (events, music, how long the card is up) taken off. */
function core(st: QbGame): number {
  const { events: _e, musicOn: _m, setup, ...rest } = st;
  return canonicalHash({ ...rest, setup: setup === null ? null : { ...setup, shown: 0 } });
}

/** The match a host that passed these options would start, with every bot at `level`. */
function startedWith(seed: number, s: QbSetup): QbGame {
  const seats: SeatInfo[] = Array.from({ length: s.seated }, (_, i) => (i === 0 ? { kind: 'local', name: 'You' } : { kind: 'bot', name: 'Bot', level: s.level }));
  const st = newQb(seed, { mode: 'vs-ai', seats, options: setupOptions(s) });
  st.botLevel = s.level;
  return st;
}

describe('quack-bluff match setup', () => {
  it('opens for a person against bots with no table chosen, and only then', () => {
    expect(opensSetup({ mode: HUB.mode, seats: HUB.seats, options: {} })).toBe(true);
    expect(opensSetup({ mode: 'vs-ai', seats: HUB.seats, options: { table: 4 } })).toBe(false);
    expect(opensSetup({ mode: 'attract', seats: HUB.seats, options: {} })).toBe(false);
    expect(opensSetup({ mode: 'lan', seats: HUB.seats, options: {} })).toBe(false);
    expect(opensSetup({ mode: 'vs-ai', seats: HUB.seats.map((s) => ({ ...s, kind: 'bot' as const, level: 'hard' as const })), options: {} })).toBe(false);
    const st = hubMatch();
    expect(st.setup).toMatchObject({ row: SETUP_TABLE, table: FIRST_TABLE, level: 'normal', wild: true, exact: true, dice: FIRST_DICE, seated: 2 });
    expect(st.counts).toEqual([3, 3, 3]);
  });

  it('holds the table still while the card is up: no roll, no bot moves, idle', () => {
    const st = hubMatch();
    const before = core(st);
    for (let i = 0; i < 200; i++) {
      for (let p = 1; p < st.n; p++) expect(qbBot(st, p, 'hard', createRng(1))).toBeNull();
      quackBluff.step(st, [], 0);
    }
    expect(core(st)).toBe(before);
    expect(quackBluff.idle!(st)).toBe(true);
    expect(serializeQb(st)).toBeNull();
  });

  it('by keys: Right adds ducks, Down moves rows, Left lowers the level, Enter deals that exact match', () => {
    const st = hubMatch(21);
    press(st, key('right')); // 4 ducks
    press(st, key('right')); // 5
    press(st, key('right')); // 6
    press(st, key('right')); // stays 6
    press(st, key('down')); // Bots
    press(st, key('right')); // Hard
    press(st, key('down')); // Wild 1s
    press(st, key('right')); // Off
    press(st, key('down'));
    press(st, key('down')); // Dice each
    press(st, key('right')); // 4
    expect(st.setup).toMatchObject({ table: 6, level: 'hard', wild: false, exact: true, dice: 4, row: SETUP_DICE });
    // The table behind the card follows the choices.
    expect(st.n).toBe(6);
    const chosen = { ...st.setup! };
    press(st, key('enter'));
    expect(st.setup).toBeNull();
    expect(st.n).toBe(6);
    expect(st.rules).toEqual({ wild: false, exact: true, startDice: 4 });
    expect(st.houseLevel).toBe('hard');
    expect(st.botLevel).toBe('hard');
    expect(core(st)).toBe(core(startedWith(21, chosen)));
  });

  it('never seats fewer ducks than the host did', () => {
    const st = quackBluff.init(4, { mode: 'vs-ai', seats: [HUB.seats[0]!, HUB.seats[1]!, HUB.seats[1]!], viewport: VIEW, options: {}, perks: [] });
    expect(st.setup).toMatchObject({ table: 3, seated: 3 });
    press(st, key('left'));
    press(st, key('left'));
    expect(st.setup!.table).toBe(3);
    press(st, mouse('down', chip(SETUP_TABLE, 2).x, chip(SETUP_TABLE, 2).y));
    expect(st.setup!.table).toBe(3);
  });

  it('by the mouse at the hub size: click the choices, then START', () => {
    for (const view of [VIEW, { width: 80, height: 24 }, { width: 120, height: 40 }, { width: 48, height: 18 }]) {
      const st = hubMatch(33);
      for (const [item, value] of [
        [SETUP_TABLE, 2],
        [SETUP_LEVEL, 0],
        [SETUP_DICE, 3],
      ] as const) {
        const at = chip(item, value, view);
        press(st, mouse('down', at.x, at.y), view);
      }
      expect(st.setup, `${view.width}×${view.height}`).toMatchObject({ table: 2, level: 'easy', dice: 3 });
      const go = chip(SETUP_START, 0, view);
      press(st, mouse('down', go.x, go.y), view);
      expect(st.setup).toBeNull();
      expect([st.n, st.botLevel, st.rules.startDice, st.phase]).toEqual([2, 'easy', 3, 'roll']);
    }
  });

  it('keeps every choice clear of the bid wheel, so a click is never both', () => {
    for (const [w, h] of [
      [56, 18],
      [57, 19],
      [60, 20],
      [60, 22],
      [80, 24],
      [100, 30],
      [120, 40],
      [200, 60],
    ] as const) {
      const lay = qbLayout(w, h, 2, 0);
      const card = qbSetupCard(w, h, lay.wheel?.rect.y, lay.pond.y);
      expect(card.rect.y + card.rect.height, `${w}×${h}`).toBeLessThanOrEqual(lay.wheel!.rect.y);
      // The name stands above it, inside the view.
      expect(card.titleRows, `${w}×${h}`).toBeGreaterThanOrEqual(4);
      expect(card.titleY).toBeGreaterThanOrEqual(0);
      expect(card.titleY + card.titleRows).toBe(card.rect.y);
      for (const c of [...card.chips, card.start]) {
        expect(c.rect.x + c.rect.width, `${w}×${h}`).toBeLessThan(card.rect.x + card.rect.width);
        expect(c.rect.y >= card.rect.y && c.rect.y + c.rect.height <= card.rect.y + card.rect.height, `${w}×${h} ${c.label}`).toBe(true);
      }
    }
  });

  it('after dealing, a click where a choice was is a click on the pond', () => {
    const st = hubMatch(5);
    press(st, key('enter'));
    const at = chip(SETUP_WILD, 0);
    const ev = mouse('down', at.x, at.y);
    const input = qbInput(ev, { actions: fakeTracker([QB_KEYMAP]).feed(ev), view: VIEW, player: 0 });
    expect(input).toMatchObject({ kind: 'setup', pond: true });
    const rules = st.rules;
    quackBluff.step(st, [{ player: 0, input: input! }], 0);
    expect(st.rules).toBe(rules);
    expect(isQbInput(input)).toBe(true);
    expect(isQbInput({ kind: 'setup', item: SETUP_DOWN + 1, value: 1 })).toBe(false);
    expect(isQbInput({ kind: 'setup', item: SETUP_START, value: 0 })).toBe(true);
  });

  it('bots play at the level chosen on the card, whatever level their seat came with', () => {
    const st = hubMatch(12);
    press(st, key('down'));
    press(st, key('right')); // Hard
    press(st, key('enter'));
    const plain = structuredClone(st);
    plain.botLevel = null;
    for (let i = 0; i < 400; i++) {
      const a = qbBot(st, 1, 'easy', createRng(i));
      const b = qbBot(plain, 1, 'hard', createRng(i));
      expect(a).toEqual(b);
      quackBluff.step(st, a === null ? [] : [{ player: 1, input: a }], 0);
      quackBluff.step(plain, b === null ? [] : [{ player: 1, input: b }], 0);
    }
  });

  it('saves and restores the chosen bot level once play has begun', () => {
    const st = hubMatch(14);
    press(st, key('down'));
    press(st, key('left')); // Easy
    press(st, key('enter'));
    while (st.phase !== 'bid') quackBluff.step(st, [], 0);
    st.history.push({ qty: 1, face: 2, by: st.turn });
    st.bid = st.history[0]!;
    const back = deserializeQb(JSON.parse(JSON.stringify(serializeQb(st))));
    expect(back.botLevel).toBe('easy');
    expect(back.setup).toBeNull();
  });

  it('draws the card with its choices on screen at the hub size', () => {
    const st = hubMatch(3);
    const s = createSurface({ size: VIEW, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
    quackBluff.render(st, s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode: 'vs-ai', quitKey: 'menu' });
    const text = s.toText();
    for (const word of ['Ducks', 'Easy', 'Normal', 'Hard', 'Wild 1s', ' Enter ', 'START', '↑ ↓']) expect(text).toContain(word);
    // The table waits: its controls and its words come with the first roll.
    for (const word of ['BID', 'BLUFF', 'You', 'Round', 'dice']) expect(text).not.toContain(word);
  });

  // A click beside a choice used to deal the dice, and the bid wheel answered before it was there.
  it('answers a click on a choice, on a drawn arrow and on START, and on no other cell', () => {
    for (const view of HUB_VIEWS) {
      const { rect } = cardOf(view).start;
      for (const row of [SETUP_TABLE, SETUP_WILD]) {
        const st = hubMatch(33);
        st.setup!.row = row;
        const shown = draw(st, view);
        const before = core(st);
        for (let y = 0; y < view.height; y++) {
          for (let x = 0; x < view.width; x++) {
            const at = `${view.width}×${view.height}, row ${row}, cell ${x},${y}`;
            const one = structuredClone(st);
            press(one, mouse('down', x, y), view);
            const onStart = x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
            expect(one.setup === null, at).toBe(onStart);
            expect(one.helpOpen[0], at).toBe(false);
            if (onStart || core(one) === before) continue;
            // Whatever changed something is drawn: a word or an arrow on the card, or the air inside a chip.
            const near = [x - 1, x, x + 1].map((cx) => shown.cellAt(cx, y)!.glyph).join('');
            expect(near.trim(), at).not.toBe('');
            expect(y, at).toBeGreaterThanOrEqual(cardOf(view).rowY[0]!);
          }
        }
      }
    }
  });

  it('the scroll wheel does nothing where the bid wheel will be', () => {
    const st = hubMatch(2);
    const before = core(st);
    const wh = qbLayout(VIEW.width, VIEW.height, 2, 0).wheel!;
    for (const r of [wh.qty, wh.face]) press(st, { type: 'mouse', action: 'wheel', wheel: 'up', notches: 1, button: 'none', x: r.x, y: r.y, mods: 0, time: 0 } as unknown as InputEvent);
    expect(core(st)).toBe(before);
  });

  it('the arrows are drawn where a click on them works: ← → change the chosen row, ↑ ↓ choose one', () => {
    for (const view of HUB_VIEWS) {
      const st = hubMatch(8);
      const card = cardOf(view);
      const s = draw(st, view);
      const cells = (r: { x: number; y: number; width: number }): string => Array.from({ length: r.width }, (_, i) => s.cellAt(r.x + i, r.y)!.glyph).join('');
      expect(card.moves).toHaveLength(2);
      for (const a of [card.less[0]!, card.more[0]!, ...card.moves]) expect(cells(a.rect), `${view.width}×${view.height}`).toBe(a.label);
      const click = (a: { rect: { x: number; y: number; width: number } }): void => press(st, mouse('down', a.rect.x + (a.rect.width >> 1), a.rect.y), view);
      click(card.more[0]!);
      expect(st.setup!.table).toBe(4);
      click(card.less[0]!);
      click(card.less[0]!);
      expect(st.setup!.table).toBe(2);
      click(card.moves[1]!);
      expect(st.setup!.row).toBe(SETUP_LEVEL);
      // The first row's arrows are gone with it.
      click(card.more[0]!);
      expect(st.setup!.table).toBe(2);
      click(card.more[SETUP_LEVEL]!);
      expect(st.setup!.level).toBe('hard');
      click(card.moves[0]!);
      expect(st.setup!.row).toBe(SETUP_TABLE);
    }
  });

  it('with the rules open the card under them is dead: a click or Enter only puts the rules away', () => {
    for (const view of HUB_VIEWS) {
      const card = cardOf(view);
      const spots = [...card.chips, card.start, ...card.more, { rect: { x: 0, y: 0 } }, { rect: qbLayout(view.width, view.height, 2, 0).wheel!.bid }];
      for (const { rect } of spots) {
        const st = hubMatch(6);
        const before = core(st);
        press(st, key('?'));
        expect(st.helpOpen[0]).toBe(true);
        press(st, mouse('down', rect.x, rect.y), view);
        expect(st.helpOpen[0]).toBe(false);
        expect(core(st)).toBe(before);
      }
    }
    const st = hubMatch(6);
    const before = core(st);
    press(st, key('?'));
    press(st, key('right'));
    press(st, key('down'));
    expect(st.helpOpen[0]).toBe(true);
    press(st, key('enter'));
    expect(core(st)).toBe(before);
    press(st, key('enter'));
    expect(st.setup).toBeNull();
  });

  it('the name drops into place as the card comes up, once, and only then does the game rest', () => {
    const view = { width: 157, height: 47 };
    const st = hubMatch(4);
    // The title's own rows, above the card.
    const title = (reducedMotion = false): string => {
      const card = cardOf(view);
      const s = draw(st, view, { reducedMotion });
      let out = '';
      for (let y = card.titleY; y < card.titleY + card.titleRows; y++) for (let x = 0; x < view.width; x++) out += `${s.cellAt(x, y)!.fg},${s.cellAt(x, y)!.bg};`;
      return out;
    };
    const frames = [title()];
    const still = title(true);
    expect(quackBluff.idle!(st)).toBe(false);
    for (let i = 0; i < SETUP_COME; i++) {
      quackBluff.step(st, [], 0);
      frames.push(title());
    }
    expect(quackBluff.idle!(st)).toBe(true);
    expect(new Set(frames).size).toBeGreaterThan(3);
    expect(frames[SETUP_COME]).toBe(still);
    // A choice changes the table, not the name.
    press(st, key('right'));
    expect(st.setup!.shown).toBe(SETUP_COME);
    expect(quackBluff.idle!(st)).toBe(true);
  });
});

describe('the name over the setup card', () => {
  // In windows of 100 to 120 columns its large letters went over both edges: "DUACK BLUF".
  it('is whole in every window', () => {
    const LETTERS = new Set([0xffd15c, 0xf0a83c]);
    for (let width = 57; width <= 170; width++)
      for (const height of [19, 23, 29, 35, 47]) {
        const st = hubMatch();
        const s = draw(st, { width, height }, { reducedMotion: true });
        const lit = (x: number): boolean => Array.from({ length: height * 2 }, (_, y) => y).some((y) => LETTERS.has((s.pixelAt(x, y) as number) & 0xffffff));
        expect([0, width - 1].some(lit), `${width}x${height}`).toBe(false);
      }
  });
});
