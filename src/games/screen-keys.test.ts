/**
 * The keys a game names for a screen that is not play (`GameModule.screenKeys`), which the key bar of
 * `ducky <game>` shows: each game with a setup card, a menu or a first card names them, and the first
 * one does what it says.
 */

import { describe, expect, it } from 'vitest';
import type { AnyGameModule } from '../engine/contracts/index.js';
import { rect } from '../engine/contracts/index.js';
import { playHints } from '../engine/app/hints.js';
import { startGameSession } from '../engine/game/session.js';
import { TEST_THEME, TIER_A_INPUT, fakeDisplay, fakeInput, key } from '../engine/game/testing/fakes.js';
import { defaultSeats } from '../engine/app/seats.js';
import { createActionTracker, createHeldKeys } from '../engine/input/index.js';
import { manualClock } from '../engine/loop/index.js';
import { createSurface } from '../engine/render/surface.js';
import { defaultMeasure } from '../engine/render/text-measure.js';
import { HUB_GAMES } from './catalog.js';

/** Each game that opens on such a screen: its chips there. */
const FIRST_SCREEN: Readonly<Record<string, readonly string[]>> = {
  'beak-brawl': ['Enter Select', 'WASD Choose'],
  beamcatcher: ['Space Start'],
  'block-drop': ['Enter Start'],
  'bread-lobbers': ['Space Start', '↑↓ Row', '←→ Change'],
  'bug-sweeper': ['Space Start', '←↑↓→ Choose'],
  'byte-runner': ['Enter Start'],
  chess: ['Enter Start', '←↑↓→ Choose'],
  featherstorm: ['Space Start'],
  'pond-push': ['Enter Start', '↑↓ Row', '←→ Change'],
  'quack-bluff': ['Enter Start', '↑↓ Row', '←→ Change'],
  snake: ['Enter Start'],
  'splash-arena': ['Enter Start', '←↑↓→ Choose'],
  'splat-standoff': ['Enter Drill', 'X Skip it'],
  sudoku: ['Enter Start', '←↑↓→ Choose'],
  'wake-riders': ['Space Start', '←↑↓→ Choose'],
};

async function open(id: string) {
  const entry = HUB_GAMES.find((g) => g.info.id === id)!;
  if (entry.runtime.kind !== 'engine') throw new Error(id);
  const game: AnyGameModule = await entry.runtime.load();
  const clock = manualClock();
  const size = { width: 117, height: 39 };
  const surface = createSurface({ size, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
  const input = fakeInput();
  const heldKeys = createHeldKeys(false);
  const seating = defaultSeats(game.meta, { attract: false });
  const session = startGameSession({
    game,
    seed: 5,
    opts: { mode: seating.mode, seats: seating.seats, viewport: size, options: {}, perks: [] },
    clock,
    display: fakeDisplay(surface),
    input,
    tracker: createActionTracker(game.keymap !== undefined ? [game.keymap] : [], heldKeys),
    heldKeys,
    inputCaps: TIER_A_INPUT,
    viewport: rect(0, 0, size.width, size.height),
    theme: TEST_THEME,
  });
  clock.flush();
  clock.advance(1500);
  const keys = () => game.screenKeys?.(session.state);
  const chips = (): string[] => playHints(game.keymap !== undefined ? [game.keymap] : [], 1, keys()).map((c) => `${c.chip} ${c.label}`);
  const tap = (name: string): void => {
    input.emit(key(name, { time: clock.now() }));
    clock.advance(60);
    input.emit(key(name, { action: 'release', time: clock.now() }));
    clock.advance(400);
  };
  return { session, keys, chips, tap };
}

describe('the keys of the first screen', () => {
  it.each(Object.entries(FIRST_SCREEN))('%s: %j, and the first of them opens the next screen', async (id, want) => {
    const t = await open(id);
    expect(t.chips().slice(0, want.length)).toEqual(want);
    // The play keys are not named there.
    expect(t.keys()).toHaveLength(want.length);
    const before = t.keys();
    t.tap(want[0]!.split(' ')[0]!.toLowerCase());
    if (id === 'beak-brawl') expect((t.session.state as { screen: number }).screen).not.toBe(0);
    else {
      expect(t.keys()).not.toBe(before);
      expect(t.chips().slice(0, want.length)).not.toEqual(want);
    }
    t.session.stop();
  });

  it('are the same list on every frame, so the key bar is built once', async () => {
    for (const id of Object.keys(FIRST_SCREEN)) {
      const t = await open(id);
      expect(t.keys(), id).toBe(t.keys());
      t.session.stop();
    }
  });

  it('Splat Standoff: Enter goes on from a reveal, and locks a plan in at any other time', async () => {
    const t = await open('splat-standoff');
    t.tap('x');
    expect(t.keys()).toBeUndefined();
    t.tap('enter'); // a start spot
    t.tap('b');
    t.tap('enter'); // a plan
    expect((t.session.state as { phase: string }).phase).toBe('reveal');
    expect(t.chips()[0]).toBe('Enter Next');
    t.session.stop();
  });

  it('Featherstorm names the click where the mouse turns the view', async () => {
    const t = await open('featherstorm');
    const { default: game } = await import('./featherstorm/engine.js');
    const state = t.session.state as Parameters<NonNullable<typeof game.screenKeys>>[0];
    state.scheme = 2;
    expect(t.chips()[0]).toBe('Click Start');
    t.session.stop();
  });

  it('a game that opens on play names none', async () => {
    for (const id of ['four-in-a-row', 'tic-tac-toe', 'cloud-hopper']) {
      const t = await open(id);
      expect(t.keys(), id).toBeUndefined();
      t.session.stop();
    }
  });
});
