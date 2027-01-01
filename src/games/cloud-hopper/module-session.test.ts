import { describe, expect, it } from 'vitest';
import type { GameEvent, GameResultEvent, PauseReason } from '../../engine/contracts/index.js';
import { rect } from '../../engine/contracts/index.js';
import { startGameSession } from '../../engine/game/session.js';
import { TEST_THEME, TIER_A_INPUT, fakeDisplay, fakeInput, fakeTracker, key, recordingAudio } from '../../engine/game/testing/fakes.js';
import { createActionTracker, createHeldKeys } from '../../engine/input/index.js';
import { manualClock } from '../../engine/loop/index.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { cloudHopper } from './engine.js';
import { CLOUD_HOPPER_KEYMAP, type HopInput } from './module-keymap.js';
import { CUE, hopperXp, type HopperState } from './module-state.js';

/** Cloud Hopper in a real game session: host loop, keymap resolution, audio and results. */
function setup(best?: number) {
  const clock = manualClock();
  const surface = createSurface({ size: { width: 80, height: 24 }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
  const display = fakeDisplay(surface);
  const input = fakeInput();
  const audio = recordingAudio();
  const events: GameEvent[] = [];
  const results: { result: GameResultEvent; xp: number }[] = [];
  const pauses: { reasons: PauseReason[]; menu: boolean }[] = [];
  const session = startGameSession<HopperState, HopInput>({
    game: cloudHopper,
    seed: 0x5eed,
    opts: { mode: 'solo', seats: [{ kind: 'local', name: 'me' }], viewport: { width: 80, height: 24 }, options: {}, perks: [], ...(best !== undefined ? { best } : {}) },
    clock,
    display,
    input,
    tracker: fakeTracker([CLOUD_HOPPER_KEYMAP]),
    inputCaps: TIER_A_INPUT,
    viewport: rect(0, 0, 80, 24),
    theme: TEST_THEME,
    audio,
    hooks: {
      onEvent: (event) => events.push(event),
      onResult: (result, xp) => results.push({ result, xp }),
      onPauseChange: (reasons, menu) => pauses.push({ reasons: [...reasons], menu }),
    },
  });
  clock.flush();
  return { clock, display, input, audio, events, results, pauses, session };
}

describe('Cloud Hopper in a game session', () => {
  it('shows Get Ready, flies on Space and plays the hop cue', () => {
    const { clock, display, input, audio, session } = setup();
    expect(display.last).toContain('GET READY');
    clock.advance(100);
    expect(session.state.sim.phase).toBe('ready');
    input.emit(key('space'));
    clock.advance(100);
    expect(session.state.sim.phase).toBe('play');
    expect(audio.cues.map((c) => c.id)).toContain(CUE.hop);
    expect(audio.tracks).toContain('bgm.arcade');
    expect(display.last).not.toContain('GET READY');
    session.stop();
  });

  it('reports the crash as a result with its XP', () => {
    const { clock, input, results, events, session } = setup(5);
    input.emit(key('up'));
    clock.advance(4000);
    expect(session.state.over).toBe(true);
    expect(results).toHaveLength(1);
    expect(results[0]!.result).toMatchObject({ outcome: 'complete', scores: [0] });
    expect(results[0]!.xp).toBe(hopperXp(results[0]!.result));
    expect(events.some((e) => e.type === 'cue' && e.cue === CUE.crash)).toBe(true);
    session.stop();
  });

  it("pauses in-game with 'p' and lets the host stop ticking while paused", () => {
    const { clock, input, session } = setup();
    input.emit(key('w'));
    clock.advance(200);
    input.emit(key('p'));
    clock.advance(50);
    expect(session.state.paused).toBe(true);
    const t = session.state.sim.t;
    clock.advance(1000);
    expect(session.state.sim.t).toBe(t);
    input.emit(key('p'));
    clock.advance(200);
    expect(session.state.paused).toBe(false);
    expect(session.state.sim.t).toBeGreaterThan(t);
    session.stop();
  });

  it('saves a run in flight for the Continue shelf', () => {
    const { clock, input, session } = setup();
    expect(session.serialize()).toBeNull();
    input.emit(key('space'));
    clock.advance(150);
    expect(session.serialize()).not.toBeNull();
    session.stop();
  });
});

describe('Cloud Hopper on Tier B input (legacy keys, no release events)', () => {
  /** A session with the real held-key inference behind the action tracker, as `sudocade play` builds it. */
  function legacySetup() {
    const clock = manualClock();
    const surface = createSurface({ size: { width: 80, height: 24 }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: '256' }, measure: defaultMeasure });
    const input = fakeInput();
    const audio = recordingAudio();
    const heldKeys = createHeldKeys(true);
    const session = startGameSession<HopperState, HopInput>({
      game: cloudHopper,
      seed: 0x5eed,
      opts: { mode: 'solo', seats: [{ kind: 'local', name: 'me' }], viewport: { width: 80, height: 24 }, options: {}, perks: [] },
      clock,
      display: fakeDisplay(surface),
      input,
      tracker: createActionTracker([CLOUD_HOPPER_KEYMAP], heldKeys),
      heldKeys,
      inputCaps: { ...TIER_A_INPUT, releaseEvents: false, mouse: false, mouseMotion: false, baseLayoutKeys: false },
      viewport: rect(0, 0, 80, 24),
      theme: TEST_THEME,
      audio,
    });
    clock.flush();
    const tap = (): void => input.emit({ ...key('space', { time: clock.now() }), source: 'legacy' });
    return { clock, audio, session, tap };
  }

  it('every tap of a steady 2.5 taps-a-second rhythm flaps (regression: taps 330–630 ms apart were eaten as auto-repeat)', () => {
    const { clock, audio, session, tap } = legacySetup();
    const hops = (): number => audio.cues.filter((c) => c.id === CUE.hop).length;
    tap();
    clock.advance(400);
    const afterFirst = hops();
    expect(afterFirst).toBeGreaterThanOrEqual(1);
    for (let i = 1; i <= 4; i++) {
      tap();
      clock.advance(400);
      expect(hops(), `tap ${i + 1}`).toBe(afterFirst + i);
    }
    expect(session.state.over).toBe(false);
    session.stop();
  });

  it('a held key flaps at most twice (its press and its first repeat), never at the repeat rate', () => {
    const { clock, audio, session, tap } = legacySetup();
    const hops = (): number => audio.cues.filter((c) => c.id === CUE.hop).length;
    tap();
    clock.advance(500);
    const afterPress = hops();
    for (let i = 0; i < 20; i++) {
      tap();
      clock.advance(33);
    }
    expect(hops() - afterPress).toBeLessThanOrEqual(1);
    session.stop();
  });
});
