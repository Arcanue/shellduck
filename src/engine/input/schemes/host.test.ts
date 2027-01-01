/**
 * The controls runtime inside a real game session (engine host, manual clock, fakes): the host's
 * interruption count drops motion on a pause but not on a stall, and `sudocade play`'s pause menu shows
 * the active scheme's help.
 */

import { describe, expect, it } from 'vitest';
import type { GameModule, InputCaps, SeatInfo } from '../../contracts/index.js';
import { rect } from '../../contracts/index.js';
import { startGameSession, type PauseOverlay } from '../../game/index.js';
import { TEST_THEME, TIER_A_INPUT, fakeDisplay, fakeInput, fakeTracker, key } from '../../game/testing/fakes.js';
import { createTextSurface } from '../../game/testing/text-surface.js';
import { manualClock } from '../../loop/index.js';
import { bindControls } from './bind.js';
import { createControls } from './controls.js';
import { MOVER_KEYMAP, mover, type MoverInput, type MoverState } from './testing/mover.js';

const me: SeatInfo = { kind: 'local', name: 'me' };
const TIER_B_INPUT: InputCaps = { ...TIER_A_INPUT, releaseEvents: false };

function setup(caps: InputCaps, overlay?: PauseOverlay) {
  const clock = manualClock();
  const surface = createTextSurface(60, 24);
  const display = fakeDisplay(surface);
  const input = fakeInput();
  const game: GameModule<MoverState, MoverInput> = bindControls(mover, (spec, c) => createControls(spec, { caps: c, simHz: mover.meta.simHz, scheme: 'latch' }));
  const session = startGameSession<MoverState, MoverInput>({
    game,
    seed: 1,
    opts: { mode: 'solo', seats: [me], viewport: { width: 60, height: 24 }, options: {}, perks: [] },
    clock,
    display,
    input,
    tracker: fakeTracker([MOVER_KEYMAP]),
    inputCaps: caps,
    viewport: rect(0, 0, 60, 24),
    theme: TEST_THEME,
    menuOnBlur: false,
    ...(overlay !== undefined ? { overlay } : {}),
  });
  clock.flush();
  const tap = (name: string): void => {
    input.emit(key(name, { time: clock.now() }));
    if (caps.releaseEvents) input.emit(key(name, { action: 'release', time: clock.now() }));
  };
  return { clock, display, session, tap };
}

describe('controls in a game session', () => {
  for (const [name, caps] of [
    ['Tier A', TIER_A_INPUT],
    ['Tier B', TIER_B_INPUT],
  ] as const) {
    it(`${name}: a latched mover keeps going through a 600 ms stall, and stops after a pause`, () => {
      const { clock, session, tap } = setup(caps);
      clock.advance(100);
      expect(session.state.scheme).toBe('latch');
      tap('s'); // down: the arena is 10 rows, the mover starts at y 4
      clock.advance(100);
      const y0 = session.state.y;
      expect(y0).toBeGreaterThan(4);
      // A stall: the loop catches up at once. Not a pause, so the latch holds.
      clock.advance(600);
      clock.advance(50);
      expect(session.state.y).toBeGreaterThan(y0);
      expect(session.state.y).toBe(9);
      tap('w'); // turn the latch to up
      clock.advance(100);
      const y1 = session.state.y;
      expect(y1).toBeLessThan(9);
      // A short pause (shorter than any gap guess): nothing moves by itself afterwards.
      session.pause('host');
      const paused = session.state.y;
      clock.advance(50);
      session.resume('host');
      clock.advance(500);
      expect(session.state.y).toBe(paused);
      expect(paused).toBeGreaterThan(0);
      session.stop();
    });
  }

  it("the pause menu shows the active scheme's help below the box, a host's own menu too", () => {
    const { clock, display, session } = setup(TIER_B_INPUT);
    clock.advance(100);
    session.openMenu();
    clock.advance(50);
    const shown = display.last;
    expect(shown).toContain('Paused');
    expect(shown).toMatch(/Tap .* to start moving/);
    expect(shown).toContain('changes the controls.');
    session.stop();

    const quiet: PauseOverlay = { draw: () => undefined, input: () => undefined };
    const hub = setup(TIER_B_INPUT, quiet);
    hub.clock.advance(100);
    hub.session.openMenu();
    hub.clock.advance(50);
    expect(hub.display.last).toContain('changes the controls.');
    hub.session.stop();
  });
});
