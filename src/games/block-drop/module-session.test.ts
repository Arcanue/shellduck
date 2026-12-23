import { describe, expect, it } from 'vitest';
import type { GameEvent, GameResultEvent, InputCaps } from '../../engine/contracts/index.js';
import { rect } from '../../engine/contracts/index.js';
import { startGameSession } from '../../engine/game/session.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME, TIER_A_INPUT, fakeDisplay, fakeInput, fakeTracker, key, mouse, recordingAudio } from '../../engine/game/testing/fakes.js';
import { createActionTracker, createHeldKeys } from '../../engine/input/index.js';
import { manualClock } from '../../engine/loop/index.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { blockDrop } from './engine.js';
import { BLOCK_DROP_KEYMAP, type BlockDropInput } from './module-keymap.js';
import { CUE, blockDropXp, type BlockDropGame } from './module-state.js';
import { POND_H } from './rules.js';
import { cellRect, pondLayout } from './surface-layout.js';

const W = 80;
const H = 23;

/** Block Drop in a real game session: host loop, keymap resolution, audio and results. */
function setup(options: { best?: number; caps?: InputCaps; legacy?: boolean; restore?: { data: never; frame: number } } = {}) {
  const clock = manualClock();
  const surface = createSurface({ size: { width: W, height: H }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' }, measure: defaultMeasure });
  const display = fakeDisplay(surface);
  const input = fakeInput();
  const audio = recordingAudio();
  const events: GameEvent[] = [];
  const results: { result: GameResultEvent; xp: number }[] = [];
  const heldKeys = options.legacy === true ? createHeldKeys(true) : undefined;
  const session = startGameSession<BlockDropGame, BlockDropInput>({
    game: blockDrop,
    seed: 0xb10c,
    opts: { mode: 'solo', seats: [{ kind: 'local', name: 'me' }], viewport: { width: W, height: H }, options: {}, perks: [], ...(options.best !== undefined ? { best: options.best } : {}) },
    clock,
    display,
    input,
    tracker: heldKeys !== undefined ? createActionTracker([BLOCK_DROP_KEYMAP], heldKeys) : fakeTracker([BLOCK_DROP_KEYMAP]),
    ...(heldKeys !== undefined ? { heldKeys } : {}),
    inputCaps: options.caps ?? TIER_A_INPUT,
    viewport: rect(0, 0, W, H),
    theme: TEST_THEME,
    audio,
    ...(options.restore !== undefined ? { restore: options.restore } : {}),
    hooks: {
      onEvent: (event) => events.push(event),
      onResult: (result, xp) => results.push({ result, xp }),
    },
  });
  clock.flush();
  return { clock, display, input, audio, events, results, session };
}

describe('Block Drop in a game session', () => {
  it('shows the ready card, starts on Enter and plays its cues', () => {
    const { clock, display, input, audio, session } = setup();
    expect(display.last).toContain('READY?');
    input.emit(key('enter'));
    clock.advance(100);
    expect(session.state.phase).toBe('play');
    expect(audio.cues.map((c) => c.id)).toContain(CUE.start);
    expect(audio.tracks).toContain('bgm.arcade');
    expect(display.last).not.toContain('READY?');
    session.stop();
  });

  it('steers, turns, sinks and drops with keys', () => {
    const { clock, input, session } = setup();
    input.emit(key('enter'));
    clock.advance(50);
    const x = session.state.rules.piece!.x;
    input.emit(key('left'));
    clock.advance(50);
    expect(session.state.rules.piece!.x).toBe(x - 1);
    input.emit(key('up'));
    clock.advance(50);
    expect(session.state.rules.piece!.rot).toBe(session.state.rules.piece!.kind === 1 ? 0 : 1);
    const y = session.state.rules.piece!.y;
    input.emit(key('down'));
    clock.advance(30);
    expect(session.state.rules.piece!.y).toBeGreaterThan(y);
    const dealt = session.state.rules.dealt;
    input.emit(key('space'));
    clock.advance(50);
    expect(session.state.rules.dealt).toBe(dealt + 1);
    session.stop();
  });

  it("pauses with 'p' and lets the host stop ticking while paused", () => {
    const { clock, input, session } = setup();
    input.emit(key('enter'));
    clock.advance(200);
    input.emit(key('p'));
    clock.advance(50);
    expect(session.state.paused).toBe(true);
    const hash = canonicalHash(session.state.rules);
    clock.advance(3000);
    expect(canonicalHash(session.state.rules)).toBe(hash);
    input.emit(key('p'));
    clock.advance(1500);
    expect(session.state.paused).toBe(false);
    expect(canonicalHash(session.state.rules)).not.toBe(hash);
    session.stop();
  });

  it('plays with the mouse: a click starts, a click below the piece drops it there', () => {
    const { clock, input, session } = setup();
    const lay = pondLayout(W, H, true);
    input.emit(mouse('down', 1, 1));
    input.emit(mouse('up', 1, 1));
    clock.advance(50);
    expect(session.state.phase).toBe('play');
    const dealt = session.state.rules.dealt;
    const c = cellRect(lay, 2, POND_H - 1);
    input.emit(mouse('down', c.x, c.y));
    input.emit(mouse('up', c.x, c.y));
    clock.advance(50);
    expect(session.state.rules.dealt).toBe(dealt + 1);
    session.stop();
  });

  it('plays to an end and reports the result with its XP', () => {
    const { clock, input, results, events, session } = setup({ best: 5 });
    input.emit(key('enter'));
    clock.advance(50);
    for (let i = 0; i < 200 && session.state.phase === 'play'; i++) {
      input.emit(key('space'));
      clock.advance(40);
    }
    expect(session.state.phase).toBe('over');
    clock.advance(500);
    expect(results).toHaveLength(1);
    expect(results[0]!.result).toMatchObject({ outcome: 'complete' });
    expect(results[0]!.xp).toBe(blockDropXp(results[0]!.result));
    expect(events.some((e) => e.type === 'cue' && e.cue === CUE.fill)).toBe(true);
    session.stop();
  });

  it('saves a run in flight and continues it from the save, identical', () => {
    const a = setup();
    a.input.emit(key('enter'));
    a.clock.advance(50);
    for (let i = 0; i < 4; i++) {
      a.input.emit(key('space'));
      a.clock.advance(400);
    }
    const data = a.session.serialize();
    expect(data).not.toBeNull();
    const rules = structuredClone(a.session.state.rules);
    a.session.stop();
    const b = setup({ restore: { data: data as never, frame: 1000 } });
    expect(b.session.state.rules).toEqual(rules);
    expect(b.session.state.phase).toBe('play');
    b.session.stop();
  });
});

describe('Block Drop on Tier B input (legacy keys, no release events)', () => {
  it('a held arrow (press plus auto-repeats) slides the piece column by column', () => {
    const { clock, input, session } = setup({ legacy: true, caps: { ...TIER_A_INPUT, releaseEvents: false, mouse: false, mouseMotion: false, baseLayoutKeys: false } });
    input.emit({ ...key('enter', { time: clock.now() }), source: 'legacy' });
    clock.advance(100);
    expect(session.state.phase).toBe('play');
    const x = session.state.rules.piece!.x;
    input.emit({ ...key('left', { time: clock.now() }), source: 'legacy' });
    clock.advance(300);
    for (let i = 0; i < 3; i++) {
      input.emit({ ...key('left', { time: clock.now() }), source: 'legacy' });
      clock.advance(40);
    }
    expect(session.state.rules.piece!.x).toBeLessThanOrEqual(x - 3);
    // Every tap of a drop is one drop (no holds needed anywhere).
    const dealt = session.state.rules.dealt;
    for (let i = 0; i < 3; i++) {
      input.emit({ ...key('space', { time: clock.now() }), source: 'legacy' });
      clock.advance(400);
    }
    expect(session.state.rules.dealt).toBe(dealt + 3);
    session.stop();
  });
});
