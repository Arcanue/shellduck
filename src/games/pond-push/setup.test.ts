// The match-setup card and house players: the hub seats you and one Normal bot (meta.players.min),
// and before the first plan the card turns that into two to four players (house players the step
// plays itself), a bot level and a planning time, by keys and by the mouse. Starting gives exactly
// the match `initPond` makes for those options.
import { describe, expect, it } from 'vitest';
import type { InputEvent, SeatInfo } from '../../engine/contracts/index.js';
import { PROVIDER_TIMEOUT_MS, createRng } from '../../engine/contracts/index.js';
import { defaultSeats } from '../../engine/app/index.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME, fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { pondBot } from './bot.js';
import { pondPush } from './engine.js';
import { houseInputs } from './house.js';
import { POND_KEYMAP, pondInput } from './module-keymap.js';
import { deserializePond, serializePond } from './module-save.js';
import { SIM_HZ, drainPond, initPond, type PondState } from './module-state.js';
import { SETUP_LEVEL, SETUP_PLAN, SETUP_PLAYERS, SETUP_START, opensSetup, pondSetupCard, setupOptions, type PondSetup } from './setup.js';
import { inRect, pondLayout } from './surface-layout.js';

const HUB = defaultSeats(pondPush.meta);
const VIEW = { width: 60, height: 22 };

function hubMatch(seed = 9): PondState {
  return pondPush.init(seed, { mode: HUB.mode, seats: HUB.seats, viewport: VIEW, options: {}, perks: [] });
}

function press(st: PondState, ev: InputEvent, view = VIEW): void {
  const input = pondInput(ev, { actions: fakeTracker([POND_KEYMAP]).feed(ev), view });
  pondPush.step(st, input === null ? [] : [{ player: 0, input }], 0);
  drainPond(st);
}

function chip(item: number, value: number, view = VIEW): { x: number; y: number } {
  const card = pondSetupCard(pondLayout(view.width, view.height).pond);
  const c = item === SETUP_START ? card.start : card.chips.find((k) => k.item === item && k.value === value)!;
  return { x: c.rect.x + 1, y: c.rect.y };
}

function core(st: PondState): number {
  const { events: _e, musicOn: _m, ...rest } = st;
  return canonicalHash(rest);
}

function startedWith(seed: number, s: PondSetup): PondState {
  const seats: SeatInfo[] = Array.from({ length: s.seated }, (_, i) => (i === 0 ? { kind: 'local', name: 'You' } : { kind: 'bot', name: 'Bot', level: s.level }));
  const st = initPond(seed, { mode: 'vs-ai', seats, options: setupOptions(s) });
  st.botLevel = s.level;
  return st;
}

describe('pond-push match setup', () => {
  it('opens for a person against bots with nothing chosen, and only then', () => {
    expect(opensSetup({ mode: HUB.mode, seats: HUB.seats, options: {} })).toBe(true);
    expect(opensSetup({ mode: 'vs-ai', seats: HUB.seats, options: { planSeconds: 10 } })).toBe(false);
    expect(opensSetup({ mode: 'vs-ai', seats: HUB.seats, options: { players: 3 } })).toBe(false);
    expect(opensSetup({ mode: 'attract', seats: HUB.seats, options: {} })).toBe(false);
    expect(opensSetup({ mode: 'lan', seats: HUB.seats, options: {} })).toBe(false);
    expect(hubMatch().setup).toMatchObject({ row: SETUP_PLAYERS, players: 2, level: 'normal', planSeconds: 10, seated: 2 });
    // A model may need 15 s for its answer.
    const agent = pondPush.init(3, { mode: 'vs-ai', seats: [{ kind: 'local', name: 'You' }, { kind: 'provider', name: 'Claude', provider: 'claude' }], viewport: VIEW, options: {}, perks: [] });
    expect(agent.setup?.planSeconds).toBe(20);
    expect(agent.planLimit).toBeGreaterThan((PROVIDER_TIMEOUT_MS / 1000) * SIM_HZ);
  });

  it('holds the floe still while the card is up: no timer, no bot plans, no save, idle', () => {
    const st = hubMatch();
    const before = core(st);
    for (let i = 0; i < 400; i++) {
      expect(pondBot(st, 1, 'hard', createRng(i))).toBeNull();
      pondPush.step(st, [], 0);
    }
    expect(core(st)).toBe(before);
    expect(pondPush.idle!(st)).toBe(true);
    expect(serializePond(st)).toBeNull();
  });

  it('by keys: Right adds players, Down (or Tab) moves rows, Enter starts that exact match', () => {
    const st = hubMatch(21);
    press(st, key('right'));
    press(st, key('right'));
    press(st, key('right')); // four is the most
    press(st, key('down')); // Bots
    press(st, key('left')); // Easy
    press(st, key('tab')); // Plan time
    press(st, key('right')); // 15 s
    press(st, key('right')); // 20 s
    expect(st.setup).toMatchObject({ players: 4, level: 'easy', planSeconds: 20, row: SETUP_PLAN });
    expect([st.players, st.house]).toEqual([4, [false, false, true, true]]);
    const chosen = { ...st.setup! };
    press(st, key('enter'));
    expect(st.setup).toBeNull();
    expect([st.players, st.ducksPer, st.planLimit, st.houseLevel, st.botLevel]).toEqual([4, 3, 20 * SIM_HZ, 'easy', 'easy']);
    expect(core(st)).toBe(core(startedWith(21, chosen)));
  });

  it('by the mouse: click the choices, then START, at the hub and wider sizes', () => {
    for (const view of [VIEW, { width: 80, height: 24 }, { width: 120, height: 40 }, { width: 200, height: 60 }]) {
      const st = hubMatch(33);
      for (const [item, value] of [
        [SETUP_PLAYERS, 3],
        [SETUP_LEVEL, 2],
        [SETUP_PLAN, 30],
      ] as const) {
        const at = chip(item, value, view);
        press(st, mouse('down', at.x, at.y), view);
        press(st, mouse('up', at.x, at.y), view);
      }
      expect(st.setup, `${view.width}×${view.height}`).toMatchObject({ players: 3, level: 'hard', planSeconds: 30 });
      const go = chip(SETUP_START, 0, view);
      press(st, mouse('down', go.x, go.y), view);
      expect(st.setup).toBeNull();
      expect([st.players, st.botLevel, st.planLimit, st.phase]).toEqual([3, 'hard', 30 * SIM_HZ, 'plan']);
      // Once the card is gone a press where a choice was is an ordinary press on the floe.
      const at = chip(SETUP_PLAYERS, 2, view);
      press(st, mouse('down', at.x, at.y), view);
      expect(st.players).toBe(3);
    }
  });

  it('only what the card draws answers a click: every other cell of the screen is dead', () => {
    for (const view of [VIEW, { width: 57, height: 19 }, { width: 77, height: 23 }, { width: 157, height: 47 }]) {
      const st = hubMatch(33);
      const card = pondSetupCard(pondLayout(view.width, view.height).pond);
      const drawn = [card.start, ...card.chips, card.less[st.setup!.row]!, card.more[st.setup!.row]!, ...card.moves].map((c) => c.rect);
      const before = JSON.stringify(st.setup);
      for (let y = 0; y < view.height; y++) {
        for (let x = 0; x < view.width; x++) {
          if (drawn.some((r) => inRect(r, x, y))) continue;
          press(st, mouse('down', x, y), view);
          expect(JSON.stringify(st.setup), `${view.width}×${view.height} at ${x},${y}`).toBe(before);
        }
      }
    }
  });

  it('the arrows on the card can be clicked: along the chosen row, and from row to row', () => {
    for (const view of [VIEW, { width: 157, height: 47 }]) {
      const st = hubMatch(33);
      const card = pondSetupCard(pondLayout(view.width, view.height).pond);
      const click = (r: { x: number; y: number; width: number }): void => press(st, mouse('down', r.x + (r.width >> 1), r.y), view);
      click(card.more[SETUP_PLAYERS]!.rect);
      expect(st.setup).toMatchObject({ row: SETUP_PLAYERS, players: 3 });
      expect(st.players).toBe(3);
      click(card.less[SETUP_PLAYERS]!.rect);
      expect(st.setup!.players).toBe(2);
      // The arrows of a row that is not chosen are not drawn.
      click(card.more[SETUP_LEVEL]!.rect);
      expect(st.setup).toMatchObject({ row: SETUP_PLAYERS, level: 'normal' });
      click(card.moves[1]!.rect);
      click(card.more[SETUP_LEVEL]!.rect);
      expect(st.setup).toMatchObject({ row: SETUP_LEVEL, level: 'hard' });
      click(card.moves[0]!.rect);
      expect(st.setup!.row).toBe(SETUP_PLAYERS);
      // Each stands where it answers.
      const s = createSurface({ size: view, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
      pondPush.render(st, s, { alpha: 0, frame: 0, player: 0, mode: 'vs-ai', timeMs: 0, theme: TEST_THEME, reducedMotion: false, quitKey: 'menu' });
      const glyph = (r: { x: number; y: number; width: number }): string => s.cellAt(r.x + (r.width >> 1), r.y)!.glyph;
      expect([card.less[0]!, card.more[0]!].map((c) => glyph(c.rect))).toEqual(['←', '→']);
      expect(card.moves.map((c) => s.toText().split('\n')[c.rect.y]!.slice(c.rect.x, c.rect.x + c.rect.width).trim())).toEqual(['↑', '↓']);
    }
  });

  it('never seats fewer players than the host did', () => {
    const st = pondPush.init(4, { mode: 'vs-ai', seats: [HUB.seats[0]!, HUB.seats[1]!, HUB.seats[1]!], viewport: VIEW, options: {}, perks: [] });
    expect(st.setup).toMatchObject({ players: 3, seated: 3 });
    press(st, key('left'));
    expect(st.setup!.players).toBe(3);
    const at = chip(SETUP_PLAYERS, 2);
    press(st, mouse('down', at.x, at.y));
    expect(st.setup!.players).toBe(3);
  });

  it('house players plan and lock in every round, from their own streams, never seeing a rival draft', () => {
    const st = initPond(5, { mode: 'vs-ai', seats: HUB.seats, options: { players: 4, level: 'hard', planSeconds: 10 } });
    expect(st.house).toEqual([false, false, true, true]);
    let rounds = 0;
    let lockedBeforeTimer = 0;
    for (let i = 0; i < 30 * 120 && st.phase !== 'over'; i++) {
      if (st.phase === 'plan' && st.phaseFrames === 1) rounds++;
      if (st.phase === 'plan' && st.locked[2] && st.locked[3] && st.phaseFrames < st.planLimit) lockedBeforeTimer++;
      // The house players' choice does not depend on the person's or the bot seat's draft.
      if (st.phase === 'plan' && st.phaseFrames > 40 && !st.locked[2]) {
        const other = structuredClone(st);
        other.plans[0] = other.plans[0]!.map((m) => ({ dir: (m.dir + 5) % 16, power: 3 }));
        expect(houseInputs(other)).toEqual(houseInputs(st));
      }
      const host = [1].map((p) => ({ player: p, bot: pondBot(st, p, 'normal', createRng(i)) })).filter((b) => b.bot !== null);
      pondPush.step(st, host.map((b) => ({ player: b.player, input: b.bot! })), 0);
    }
    expect(rounds).toBeGreaterThan(1);
    expect(lockedBeforeTimer).toBeGreaterThan(0);
  });

  it('saves and restores house players and the chosen level, the same state after', () => {
    const st = hubMatch(14);
    press(st, key('right')); // 3 players
    press(st, key('down'));
    press(st, key('right')); // Hard
    press(st, key('enter'));
    for (let i = 0; i < 90; i++) pondPush.step(st, [], 0);
    drainPond(st);
    const back = deserializePond(JSON.parse(JSON.stringify(serializePond(st))));
    expect(canonicalHash({ ...back, events: [] })).toBe(canonicalHash({ ...st, events: [] }));
    for (let i = 0; i < 300; i++) {
      pondPush.step(st, [], 0);
      pondPush.step(back, [], 0);
    }
    expect(core(back)).toBe(core(st));
  });

  it('draws the card with its choices on screen at the hub size, colour and mono', () => {
    for (const depth of ['truecolor', 'mono'] as const) {
      const st = hubMatch(3);
      const s = createSurface({ size: VIEW, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: depth }, measure: defaultMeasure });
      pondPush.render(st, s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode: 'vs-ai', quitKey: 'menu' });
      const text = s.toText();
      for (const word of ['Players', 'Easy', 'Hard', 'Plan time', '30s', ' Enter  START ', ' ↑ ↓ ', ...(depth === 'mono' ? ['POND PUSH'] : [])]) expect(text, depth).toContain(word);
    }
  });
});
