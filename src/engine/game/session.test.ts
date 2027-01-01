import { describe, expect, it } from 'vitest';
import type { GameEvent, GameModule, GameOpts, GameResultEvent, HeldKeysTracker, KeyEvent, Keymap, PauseReason, QualityStep, RenderCtx, SeatInfo } from '../contracts/index.js';
import { FRAME_BUDGETS, Mod, parseChord, rect } from '../contracts/index.js';
import { createQualityLadder, manualClock } from '../loop/index.js';
import { restartSeed } from './match.js';
import { QUIT_KEY_GUARD_MS, startGameSession, type GameSessionOptions } from './session.js';
import { TEST_THEME, TIER_A_INPUT, fakeDisplay, fakeInput, fakeTracker, key, mouse, recordingAudio } from './testing/fakes.js';
import { createTextSurface } from './testing/text-surface.js';
import { WALKER_KEYMAP, turnGame, walker, type TurnState, type WalkerInput, type WalkerState } from './testing/toy-games.js';

const me: SeatInfo = { kind: 'local', name: 'me' };

function gameOpts(over: Partial<GameOpts> = {}): GameOpts {
  return { mode: 'solo', seats: [me], viewport: { width: 40, height: 12 }, options: {}, perks: [], ...over };
}

function setup<S = WalkerState, I = WalkerInput>(over: Partial<GameSessionOptions<S, I>> = {}, size = { width: 40, height: 12 }) {
  const clock = manualClock();
  const surface = createTextSurface(size.width, size.height);
  const display = fakeDisplay(surface);
  const input = fakeInput();
  const tracker = fakeTracker([WALKER_KEYMAP]);
  const audio = recordingAudio();
  const events: { event: GameEvent; frame: number }[] = [];
  const results: { result: GameResultEvent; xp: number }[] = [];
  const pauses: { reasons: PauseReason[]; menu: boolean }[] = [];
  const restarts: number[] = [];
  const qualities: QualityStep[] = [];
  const session = startGameSession<S, I>({
    game: walker as unknown as GameModule<S, I>,
    seed: 1,
    opts: gameOpts(),
    clock,
    display,
    input,
    tracker,
    inputCaps: TIER_A_INPUT,
    viewport: rect(0, 0, size.width, size.height),
    theme: TEST_THEME,
    audio,
    hooks: {
      onEvent: (event, frame) => events.push({ event, frame }),
      onResult: (result, xp) => results.push({ result, xp }),
      onPauseChange: (reasons, menu) => pauses.push({ reasons: [...reasons].sort(), menu }),
      onRestart: (seed) => restarts.push(seed),
      onQuality: (rung) => qualities.push(rung),
    },
    ...over,
  });
  clock.flush();
  return { clock, surface, display, input, tracker, audio, events, results, pauses, restarts, qualities, session };
}

const press = (name: string, mods = 0): KeyEvent => key(name, { mods });

describe('startGameSession(): running', () => {
  it('steps at meta.simHz and renders at the render rate into its view', () => {
    const { clock, display, session } = setup();
    expect(display.presents).toBe(1);
    expect(display.last.split('\n')[0]).toBe('x=0 t=0 f=-1 a=0.00'.padEnd(40));
    clock.advance(1000);
    expect(session.frame).toBe(30);
    expect(display.presents).toBe(31);
    expect(session.loopStats.frame).toBe(30);
    expect(display.last).toContain('t=30 f=29');
    expect(display.last.split('\n')[1]?.trimEnd()).toBe('solo p0 40x12');
  });

  it('passes the interpolation alpha and the last completed step to render()', () => {
    const { clock, display } = setup({ loop: { renderFps: 120 } });
    display.frames.length = 0;
    clock.advance(100);
    const header = display.frames.map((f) => f.split('\n')[0]!.trimEnd().replace(/^x=0 /, ''));
    // Sim 30 Hz, render 120 fps: four renders per step with alpha 0, 0.25, 0.5, 0.75.
    expect(header.slice(0, 8)).toEqual([
      't=0 f=-1 a=0.25',
      't=0 f=-1 a=0.50',
      't=0 f=-1 a=0.75',
      't=1 f=0 a=0.00',
      't=1 f=0 a=0.25',
      't=1 f=0 a=0.50',
      't=1 f=0 a=0.75',
      't=2 f=1 a=0.00',
    ]);
    expect(display.frames).toHaveLength(12);
  });

  it('draws only inside its viewport, with mouse coordinates made view-relative', () => {
    const { clock, display, input, tracker } = setup({ viewport: rect(5, 2, 25, 8), inputCaps: { ...TIER_A_INPUT, cellPx: { width: 8, height: 16 } } });
    clock.advance(40);
    const rows = display.last.split('\n');
    expect(rows[0]).toBe(' '.repeat(40));
    expect(rows[2]?.slice(0, 5)).toBe('     ');
    expect(rows[2]?.slice(5)).toMatch(/^x=0 t=1/);
    expect(rows[3]?.slice(5).trimEnd()).toBe('solo p0 25x8');
    input.emit(mouse('down', 7, 4, { px: 60, py: 70 }));
    const fed = tracker.fed.at(-1);
    expect(fed).toMatchObject({ type: 'mouse', x: 2, y: 2, px: 20, py: 38 });
  });

  it('turns held actions into movement through sample(), and taps into inputs through input()', () => {
    const { clock, input, session, audio, events } = setup();
    input.emit(key('d', { code: 'd' }));
    clock.advance(100);
    expect(session.state.x).toBe(3);
    input.emit(key('d', { action: 'release', code: 'd' }));
    clock.advance(100);
    expect(session.state.x).toBe(3);
    input.emit(press('space'));
    clock.advance(34);
    expect(session.state.jumps).toBe(1);
    expect(audio.cues).toEqual([{ id: 'sfx.jump', options: { pitch: 1 } }]);
    expect(events.find((e) => e.event.type === 'cue')).toEqual({ event: { type: 'cue', cue: 'sfx.jump', pitch: 1 }, frame: 6 });
    expect(audio.tracks).toEqual(['bgm.arcade']);
  });

  it('calls the tracker’s endStep() after every sample', () => {
    const { clock, tracker } = setup();
    clock.advance(100);
    expect(tracker.endSteps).toBe(3);
  });

  it('ticks Tier B hold inference before each step and delivers the synthesized releases', () => {
    const synthesized = key('d', { action: 'release', code: 'd' });
    let ticks = 0;
    const held = {
      tick: () => (++ticks === 2 ? [synthesized] : []),
    } as unknown as HeldKeysTracker;
    const { clock, tracker } = setup({ heldKeys: held });
    clock.advance(100);
    expect(ticks).toBe(3);
    expect(tracker.fed).toContain(synthesized);
  });

  it('renders the local seat and the theme it is given', () => {
    const { clock, display, session, surface } = setup({ opts: gameOpts({ seats: [{ kind: 'bot', name: 'b' }, me], mode: 'vs-ai' }) });
    expect(display.last.split('\n')[1]?.trimEnd()).toBe('vs-ai p1 40x12');
    const other = { ...TEST_THEME, text: { ...TEST_THEME.text, primary: 0x03123456 } };
    session.setTheme(other);
    clock.flush();
    expect(surface.cellAt(0, 0)?.fg).toBe(0x03123456);
  });

  it('keeps drawing after the root is reallocated', () => {
    const { clock, display, surface, session } = setup();
    surface.resize(50, 14);
    session.setViewport(rect(0, 0, 50, 14));
    clock.flush();
    expect(display.last.split('\n')).toHaveLength(14);
    expect(display.last.split('\n')[1]?.trimEnd()).toBe('solo p0 50x14');
    expect(session.state.log).toContain('viewport:50x14');
  });
});

describe('startGameSession(): the too-small card', () => {
  it('shows the card instead of the game and pauses the simulation', () => {
    const { clock, display, session } = setup({ viewport: rect(0, 0, 15, 5) });
    clock.advance(1000);
    expect(session.frame).toBe(0);
    expect(session.pausedBy.has('too-small')).toBe(true);
    expect(display.last).not.toContain('x=');
    expect(display.last).toContain('Too small');
    expect(display.last).toContain('Needs 20x6');
  });

  it('resumes when the viewport grows, and tells solo games their new size', () => {
    const { clock, display, session } = setup({ viewport: rect(0, 0, 15, 5) });
    clock.advance(100);
    session.setViewport(rect(0, 0, 30, 10));
    clock.advance(100);
    expect(session.pausedBy.size).toBe(0);
    expect(session.frame).toBe(3);
    expect(display.last).toContain('x=0');
    expect(session.state.log).toContain('viewport:30x10');
    session.setViewport(rect(0, 0, 19, 10));
    clock.advance(100);
    expect(session.frame).toBe(3);
    expect(display.last).toContain('Window too small');
    session.setViewport(rect(0, 0, 40, 5));
    clock.flush();
    expect(display.last).toContain('Make the window bigger');
    expect(display.last).toContain('Needs 20x6, now 40x5');
  });

  it('a real-time game that went too small mid-play comes back in its pause menu, not running', () => {
    const { clock, display, session, pauses } = setup();
    clock.advance(100);
    const before = session.frame;
    expect(before).toBeGreaterThan(0);
    session.setViewport(rect(0, 0, 15, 5));
    clock.advance(100);
    session.setViewport(rect(0, 0, 40, 12));
    clock.advance(200);
    expect(session.frame).toBe(before);
    expect(session.menuOpen).toBe(true);
    expect([...session.pausedBy]).toEqual(['menu']);
    expect(display.last).toContain('Resume');
    // Never unpaused in between.
    expect(pauses.some((p) => p.reasons.length === 0 && pauses.indexOf(p) > 0)).toBe(false);
  });

  it('a game that starts too small just starts when it fits (no menu), and turn-based games never get one', () => {
    const { clock, session } = setup({ viewport: rect(0, 0, 15, 5) });
    clock.advance(100);
    session.setViewport(rect(0, 0, 40, 12));
    expect(session.menuOpen).toBe(false);
    const turn = setup<TurnState, number>({ game: turnGame as unknown as GameModule<TurnState, number> });
    turn.clock.advance(100);
    turn.session.setViewport(rect(0, 0, 15, 5));
    turn.clock.advance(100);
    turn.session.setViewport(rect(0, 0, 40, 12));
    expect(turn.session.menuOpen).toBe(false);
    expect(turn.session.pausedBy.size).toBe(0);
  });

  it('measures the viewport clipped to the surface', () => {
    const { session } = setup({ viewport: rect(30, 0, 40, 12) });
    expect(session.pausedBy.has('too-small')).toBe(true);
  });

  it('never calls onViewport in LAN sessions', () => {
    const { session } = setup({ opts: gameOpts({ mode: 'lan' }) });
    session.setViewport(rect(0, 0, 30, 10));
    expect(session.state.log).not.toContain('viewport:30x10');
  });

  it('fits the card into tiny views', () => {
    for (const [w, h] of [
      [1, 1],
      [3, 1],
      [8, 2],
      [12, 3],
    ] as const) {
      const { display } = setup({ viewport: rect(0, 0, w, h) }, { width: w, height: h });
      expect(display.last.split('\n')).toHaveLength(h);
      expect(display.last.split('\n').every((r) => r.length === w)).toBe(true);
      expect(display.last.trim()).not.toBe('');
    }
  });
});

describe('startGameSession(): pause menu and lifecycle', () => {
  it('opens the menu on Esc, routes keys to it, and resumes', () => {
    const { clock, display, input, tracker, session, audio, pauses } = setup();
    clock.advance(100);
    input.emit(press('escape'));
    clock.flush();
    expect(session.menuOpen).toBe(true);
    expect([...session.pausedBy]).toEqual(['menu']);
    expect(display.last).toContain('Paused');
    expect(display.last).toContain('Resume');
    expect(audio.cues.at(-1)?.id).toBe('game.pause');
    expect(audio.pauses.at(-1)).toBe(true);
    expect(tracker.releaseAlls).toBe(1);
    const frame = session.frame;
    const fed = tracker.fed.length;
    clock.advance(1000);
    expect(session.frame).toBe(frame);
    input.emit(press('d'));
    input.emit(press('j'));
    expect(tracker.fed).toHaveLength(fed);
    input.emit(press('k'));
    input.emit(press('enter'));
    expect(session.menuOpen).toBe(false);
    expect(audio.cues.at(-1)?.id).toBe('game.resume');
    clock.advance(100);
    expect(session.frame).toBe(frame + 3);
    expect(display.last).not.toContain('Paused');
    expect(pauses.map((p) => p.menu)).toEqual([true, false]);
  });

  it('draws a menu that is still moving again, about 30 times a second, and stops once it stands', () => {
    let draws = 0;
    let moving = false;
    const overlay = { draw: () => void draws++, input: () => undefined, onOpen: () => void (moving = true), animating: () => moving };
    const { clock, input, session } = setup({ overlay });
    const frame = session.frame;
    input.emit(press('escape'));
    clock.flush();
    draws = 0;
    clock.advance(330);
    expect(draws).toBeGreaterThanOrEqual(8);
    expect(draws).toBeLessThanOrEqual(12);
    moving = false;
    clock.advance(100);
    draws = 0;
    clock.advance(2_000);
    expect(draws).toBe(0);
    // The game stood still all the while.
    expect(session.frame).toBe(frame);
    // Closed while it moved: nothing is drawn for it afterwards.
    moving = true;
    input.emit(press('down'));
    clock.flush();
    input.emit(press('escape'));
    clock.flush();
    draws = 0;
    clock.advance(200);
    expect(draws).toBe(0);
    session.stop();
  });

  it('closes the menu with the pause key too', () => {
    const { input, session } = setup();
    input.emit(press('escape'));
    input.emit(press('f1'));
    expect(session.menuOpen).toBe(false);
    input.emit(press('f1'));
    expect(session.menuOpen).toBe(true);
  });

  it('restarts with the next derived seed from the menu', () => {
    const { clock, input, session, restarts } = setup();
    input.emit(press('space'));
    clock.advance(500);
    expect(session.state.jumps).toBe(1);
    input.emit(press('escape'));
    input.emit(press('r'));
    expect(session.menuOpen).toBe(false);
    expect(session.frame).toBe(0);
    expect(session.state.jumps).toBe(0);
    expect(session.seed).toBe(restartSeed(1, 1));
    expect(restarts).toEqual([restartSeed(1, 1)]);
    session.restart(77);
    expect(session.seed).toBe(77);
    clock.advance(100);
    expect(session.frame).toBe(3);
  });

  it('quits from the menu and resolves done', async () => {
    const { input, session, audio } = setup();
    input.emit(press('escape'));
    input.emit(press('q'));
    const end = await session.done;
    expect(end).toEqual({ reason: 'quit', frame: 0 });
    expect(session.ended).toBe(true);
    expect(audio.tracks.at(-1)).toBeUndefined();
  });

  it('quits at once on Ctrl+C, whatever state it is in', async () => {
    const small = setup({ viewport: rect(0, 0, 5, 5) });
    small.input.emit(press('c', Mod.Ctrl));
    expect((await small.session.done).reason).toBe('quit');
    expect(small.input.listeners).toBe(0);
    const playing = setup();
    playing.clock.advance(100);
    playing.input.emit(press('c', Mod.Ctrl));
    expect(await playing.session.done).toEqual({ reason: 'quit', frame: 3 });
    // The game's music stops with the session.
    expect(playing.audio.tracks).toEqual(['bgm.arcade', null]);
    expect(playing.audio.pauses.at(-1)).toBe(false);
  });

  it('pauses on focus loss (with the menu for real-time games) and releases held keys', () => {
    const { clock, input, session, tracker, audio } = setup();
    input.emit(key('d', { code: 'd' }));
    clock.advance(100);
    input.emit({ type: 'focus', focused: false, time: 0 });
    expect([...session.pausedBy].sort()).toEqual(['focus', 'menu']);
    expect(tracker.releaseAlls).toBeGreaterThanOrEqual(1);
    expect(tracker.held.held()).toEqual([]);
    expect(audio.focuses).toEqual([false]);
    input.emit({ type: 'focus', focused: true, time: 0 });
    expect([...session.pausedBy]).toEqual(['menu']);
    input.emit(press('escape'));
    const x = session.state.x;
    clock.advance(100);
    // The key held before the focus loss does not keep walking.
    expect(session.state.x).toBe(x);
  });

  it('playUnfocused: losing the focus lets go of the keys and nothing else', () => {
    const { clock, input, session } = setup({ playUnfocused: true });
    input.emit(press('d'));
    clock.advance(100);
    input.emit({ type: 'focus', focused: false, time: 0 });
    expect([...session.pausedBy]).toEqual([]);
    const at = session.state.x;
    const frame = session.frame;
    clock.advance(500);
    expect(session.frame).toBeGreaterThan(frame);
    expect(session.state.x).toBe(at);
  });

  it('onMenuKey can take the key that would open the menu', () => {
    let take = true;
    const { input, session } = setup({ onMenuKey: () => take });
    input.emit(press('escape'));
    expect(session.menuOpen).toBe(false);
    take = false;
    input.emit(press('escape'));
    expect(session.menuOpen).toBe(true);
  });

  it('wake() draws what changed from outside while a turn-based game stands still', () => {
    const { clock, display, session } = setup<TurnState, never>({ game: turnGame as never });
    clock.advance(1000);
    const still = display.presents;
    clock.advance(1000);
    expect(display.presents).toBe(still);
    session.wake();
    clock.advance(100);
    expect(display.presents).toBeGreaterThan(still);
  });

  it('pauses turn-based games on focus loss without opening the menu', () => {
    const turn = setup<TurnState, number>({ game: turnGame });
    turn.input.emit({ type: 'focus', focused: false, time: 0 });
    expect([...turn.session.pausedBy]).toEqual(['focus']);
    turn.input.emit({ type: 'focus', focused: true, time: 0 });
    expect(turn.session.pausedBy.size).toBe(0);
  });

  it('sleeps while the window is hidden and on embedder pauses', () => {
    const { clock, input, session } = setup();
    input.emit({ type: 'visibility', visible: false, time: 0 });
    session.pause('session-jump');
    clock.advance(1000);
    expect(session.frame).toBe(0);
    input.emit({ type: 'visibility', visible: true, time: 0 });
    session.resume('session-jump');
    clock.advance(100);
    expect(session.frame).toBe(3);
    session.pause();
    expect(session.pausedBy.has('host')).toBe(true);
    session.resume();
    expect(session.pausedBy.size).toBe(0);
  });

  it('drops input that arrives while paused', () => {
    const { clock, input, session } = setup({ viewport: rect(0, 0, 10, 4) });
    input.emit(press('space'));
    session.setViewport(rect(0, 0, 40, 12));
    clock.advance(100);
    expect(session.state.jumps).toBe(0);
  });

  it('repaints on resize events without stepping', () => {
    const { clock, input, display, session } = setup();
    session.pause('host');
    clock.flush();
    const presents = display.presents;
    input.emit({ type: 'resize', cols: 40, rows: 12, time: 0 });
    clock.flush();
    expect(display.presents).toBe(presents + 1);
    expect(session.frame).toBe(0);
  });

  it('stop() ends the session; later calls do nothing', async () => {
    const { clock, input, session, display } = setup();
    session.stop();
    expect(await session.done).toEqual({ reason: 'stopped', frame: 0 });
    const presents = display.presents;
    session.openMenu();
    session.restart();
    session.setViewport(rect(0, 0, 10, 10));
    session.pause();
    input.emit(press('space'));
    clock.advance(1000);
    expect(display.presents).toBe(presents);
    expect(session.menuOpen).toBe(false);
  });
});

describe('startGameSession(): events, results and saves', () => {
  it('reports results with base XP and keeps running unless told to end', () => {
    const { clock, input, session, results, events } = setup({ opts: gameOpts({ options: { endAt: 10 } }) });
    input.emit(press('space'));
    clock.advance(1000);
    expect(results).toEqual([{ result: { type: 'result', outcome: 'complete', scores: [10] }, xp: 10 }]);
    expect(events.some((e) => e.event.type === 'stat')).toBe(true);
    expect(session.ended).toBe(false);
    expect(session.frame).toBe(30);
  });

  it('ends after the result delay when endOnResult is set', async () => {
    const { clock, session } = setup({ opts: gameOpts({ options: { endAt: 3 } }), endOnResult: true, resultDelayMs: 500 });
    clock.advance(100);
    expect(session.ended).toBe(false);
    clock.advance(500);
    const end = await session.done;
    expect(end.reason).toBe('result');
    expect(end.result).toEqual({ type: 'result', outcome: 'complete', scores: [0] });
  });

  it('a restart cancels a pending result end', () => {
    const { clock, session } = setup({ opts: gameOpts({ options: { endAt: 3 } }), endOnResult: true, resultDelayMs: 500 });
    clock.advance(100);
    // The first result (t=100) would end the session at t=600; the restarted game's own result
    // comes three steps later and ends it about 100 ms after that.
    session.restart();
    clock.advance(520);
    expect(session.ended).toBe(false);
    clock.advance(200);
    expect(session.ended).toBe(true);
  });

  it('a queued tap is dropped when the menu opens before the next step', () => {
    const { clock, input, session } = setup();
    input.emit(press('space'));
    input.emit(press('escape'));
    input.emit(press('escape'));
    clock.advance(100);
    expect(session.state.jumps).toBe(0);
  });

  it('is muted in attract mode but still reports every event', () => {
    const { clock, input, audio, events } = setup({ opts: gameOpts({ mode: 'attract', seats: [me] }) });
    input.emit(press('space'));
    clock.advance(100);
    input.emit(press('escape'));
    input.emit(press('escape'));
    expect(audio.cues).toEqual([]);
    expect(audio.tracks).toEqual([]);
    expect(events.map((e) => e.event.type)).toContain('cue');
  });

  it('continues from a save and serializes for the Continue shelf', () => {
    const { session } = setup({ restore: { data: { x: 7, jumps: 1, ticks: 99 }, frame: 99 } });
    expect(session.state.x).toBe(7);
    expect(session.frame).toBe(99);
    expect(session.serialize()).toEqual({ x: 7, jumps: 1, ticks: 99 });
    const turn = setup<TurnState, number>({ game: turnGame });
    expect(turn.session.serialize()).toBeNull();
  });

  it('ends with reason error when the game throws, and stops listening', async () => {
    const broken: GameModule<WalkerState, WalkerInput> = {
      ...walker,
      step: (state) => {
        if (state.ticks++ === 2) throw new Error('boom');
      },
    };
    const { clock, input, session } = setup({ game: broken });
    clock.advance(1000);
    const end = await session.done;
    expect(end.reason).toBe('error');
    expect(String(end.error)).toBe('Error: boom');
    expect(input.listeners).toBe(0);
    expect(clock.pending).toBe(0);
  });

  it('ends with reason error when a hook throws', async () => {
    const { clock, input, session } = setup({
      hooks: {
        onEvent: () => {
          throw new Error('hub bug');
        },
      },
    });
    input.emit(press('space'));
    clock.advance(100);
    expect((await session.done).reason).toBe('error');
  });
});

describe('startGameSession(): idle, backpressure and quality', () => {
  it('sleeps while a turn-based game is idle and wakes on input', () => {
    const { clock, input, session, display } = setup<TurnState, number>({ game: turnGame, tracker: fakeTracker([]) });
    clock.advance(200);
    expect(clock.pending).toBe(0);
    const steps = session.loopStats.frame;
    clock.advance(5000);
    expect(session.loopStats.frame).toBe(steps);
    input.emit(press('5'));
    clock.flush();
    expect(session.state.moves).toEqual([5]);
    expect(display.last).toContain('moves 5 anim 3');
    clock.advance(1000);
    expect(session.state.anim).toBe(0);
    expect(clock.pending).toBe(0);
  });

  it('skips frames under backpressure and renders as soon as the fence is acknowledged', () => {
    const { clock, display, session } = setup();
    clock.advance(100);
    display.backpressure = true;
    const presents = display.presents;
    clock.advance(200);
    expect(display.presents).toBe(presents);
    expect(session.loopStats.skippedRenders).toBeGreaterThan(0);
    display.backpressure = false;
    clock.advance(5);
    session.fenceAck({ frameId: 1, latencyMs: 40 });
    clock.flush();
    expect(display.presents).toBe(presents + 1);
    // No render was owed any more: a second ack does not render again.
    session.fenceAck({ frameId: 2, latencyMs: 40 });
    clock.flush();
    expect(display.presents).toBe(presents + 1);
  });

  it('feeds the ladder and applies a lower render rate when frames are too costly', () => {
    const rungs: QualityStep[] = [
      { fps: 30, pixelMode: 'half', colorDepth: 'truecolor', rgbBits: 8 },
      { fps: 15, pixelMode: 'half', colorDepth: 'truecolor', rgbBits: 8 },
    ];
    const ladder = createQualityLadder(FRAME_BUDGETS.gpu, rungs, { cooldownMs: 0, sustainMs: 0 });
    const { clock, display, session, qualities } = setup({ ladder });
    expect(session.quality?.fps).toBe(30);
    display.stats = { encodeMs: 5 };
    clock.advance(500);
    expect(qualities).toEqual([rungs[1]]);
    expect(session.loopStats.renderFps).toBe(15);
    expect(session.quality?.fps).toBe(15);
  });

  it('tells the ladder when a frame was held to its byte cap (rows left for the next frame)', () => {
    const seen: (boolean | undefined)[] = [];
    const ladder = createQualityLadder(FRAME_BUDGETS.gpu, [{ fps: 30, pixelMode: 'half', colorDepth: 'truecolor', rgbBits: 8 }]);
    const spy = { rungs: ladder.rungs, current: ladder.current, reset: () => {}, observe: (s: { deferred?: boolean }) => (seen.push(s.deferred), undefined) };
    const { clock, display } = setup({ ladder: spy });
    clock.advance(100);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((d) => d === undefined)).toBe(true);
    seen.length = 0;
    display.stats = { deferredRows: 7 };
    clock.advance(100);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((d) => d === true)).toBe(true);
  });

  it('passes fence latency to the ladder with the next frame', () => {
    const observed: (number | undefined)[] = [];
    const ladder = { ...createQualityLadder(FRAME_BUDGETS.gpu, [{ fps: 30, pixelMode: 'half', colorDepth: 'truecolor', rgbBits: 8 }]) };
    const spy = { ...ladder, observe: (s: { fenceLatencyMs?: number }) => (observed.push(s.fenceLatencyMs), undefined), rungs: ladder.rungs, current: ladder.current, reset: () => {} };
    const { clock, session } = setup({ ladder: spy });
    session.fenceAck({ frameId: 1, latencyMs: 12 });
    clock.advance(40);
    expect(observed).toContain(12);
    expect(observed.filter((v) => v === 12)).toHaveLength(1);
  });
});

describe('restart() carries the session forward (review: a restart reused the first match’s opts)', () => {
  /** The walker, recording the opts every match starts with. */
  function recordingWalker(seen: GameOpts[]): GameModule<WalkerState, WalkerInput> {
    return { ...walker, init: (seed, opts) => (seen.push(opts), walker.init(seed, opts)) };
  }

  it('raises best to the score the player reached this session', () => {
    const seen: GameOpts[] = [];
    const { clock, input, session } = setup({ game: recordingWalker(seen), opts: gameOpts({ best: 15, options: { endAt: 30 } }) });
    for (let i = 0; i < 3; i++) {
      input.emit(press('space'));
      clock.advance(20);
    }
    clock.advance(1000); // the match ends with a score of 30
    session.restart();
    expect(seen.map((o) => o.best)).toEqual([15, 30]);
    // A worse run does not lower it.
    clock.advance(1000);
    session.restart();
    expect(seen.at(-1)?.best).toBe(30);
    session.stop();
  });

  it('starts the new match at the current viewport, not the first one', () => {
    const seen: GameOpts[] = [];
    const { session } = setup({ game: recordingWalker(seen) });
    session.setViewport(rect(0, 0, 30, 10));
    session.restart();
    expect(seen.at(-1)?.viewport).toEqual({ width: 30, height: 10 });
    session.stop();
  });

  it('lets the host adjust the opts (optsForRestart) or pass its own (restart(seed, opts))', () => {
    const seen: GameOpts[] = [];
    const { session } = setup({ game: recordingWalker(seen), optsForRestart: (o) => ({ ...o, best: 99 }) });
    session.restart();
    expect(seen.at(-1)?.best).toBe(99);
    session.restart(5, gameOpts({ best: 1 }));
    expect(seen.at(-1)?.best).toBe(1);
    expect(session.seed).toBe(5);
    session.stop();
  });
});

describe('startGameSession(): the game’s own quit key (quitKey)', () => {
  // Walker with `q` bound to the host's quit action, as Snake, Cloud Hopper and Tic-Tac-Toe do.
  const QUIT_KEYMAP: Keymap = {
    ...WALKER_KEYMAP,
    actions: [...WALKER_KEYMAP.actions, { id: 'game.quit', label: 'Quit', group: 'back' }],
    bindings: [...WALKER_KEYMAP.bindings, { action: 'game.quit', chords: [parseChord('q')] }],
  };
  function quitSetup(quitKey?: 'end' | 'menu') {
    const seen: { quitKey: RenderCtx['quitKey']; menuOpen: RenderCtx['menuOpen'] }[] = [];
    const game: GameModule<WalkerState, WalkerInput> = {
      ...walker,
      render: (state, view, ctx) => {
        seen.push({ quitKey: ctx.quitKey, menuOpen: ctx.menuOpen });
        walker.render(state, view, ctx);
      },
    };
    return { ...setup({ game, tracker: fakeTracker([QUIT_KEYMAP]), ...(quitKey !== undefined ? { quitKey } : {}) }), seen };
  }

  it('ends the session by default (sudocade play), and tells the renderer so', async () => {
    const { clock, input, session, seen } = quitSetup();
    clock.advance(100);
    expect(seen.at(-1)).toEqual({ quitKey: 'end', menuOpen: false });
    input.emit(press('q'));
    expect((await session.done).reason).toBe('quit');
  });

  it("with 'menu', q in a running game opens the pause menu and never ends the run; Esc resumes", () => {
    const { clock, input, session, seen } = quitSetup('menu');
    input.emit(press('space'));
    clock.advance(500);
    const frame = session.frame;
    expect(session.state.jumps).toBe(1);
    input.emit(press('q'));
    expect(session.ended).toBe(false);
    expect(session.menuOpen).toBe(true);
    expect([...session.pausedBy]).toEqual(['menu']);
    clock.advance(100);
    // Paused: the run is kept, and the renderer is told the menu is over it (and what q does).
    expect(session.frame).toBe(frame);
    expect(seen.at(-1)).toEqual({ quitKey: 'menu', menuOpen: true });
    // The q never reached the game.
    expect(session.state.log.join(' ')).not.toContain('q');
    input.emit(press('escape'));
    expect(session.menuOpen).toBe(false);
    clock.advance(100);
    expect(session.ended).toBe(false);
    expect(session.frame).toBeGreaterThan(frame);
    expect(session.state.jumps).toBe(1);
    expect(seen.at(-1)).toEqual({ quitKey: 'menu', menuOpen: false });
  });

  it("with 'menu', a held q (auto-repeat as presses) is swallowed; a deliberate second q is the menu's own key", async () => {
    const { clock, input, session } = quitSetup('menu');
    clock.advance(100);
    input.emit(press('q'));
    expect(session.menuOpen).toBe(true);
    // Legacy terminals send a held key's repeats as presses, ~30 ms apart.
    for (let i = 0; i < 20; i++) {
      clock.advance(33);
      input.emit(press('q'));
    }
    expect(session.ended).toBe(false);
    expect(session.menuOpen).toBe(true);
    // Let go, then press q again on purpose: the default menu's Q row quits.
    clock.advance(QUIT_KEY_GUARD_MS + 50);
    input.emit(press('q'));
    expect((await session.done).reason).toBe('quit');
  });

  it("with 'menu', Ctrl+C (the host's own quit) still ends at once", async () => {
    const { clock, input, session } = quitSetup('menu');
    clock.advance(100);
    input.emit(press('c', Mod.Ctrl));
    expect((await session.done).reason).toBe('quit');
  });
});

describe('startGameSession(): continuing from a save', () => {
  it('starts a real-time game continued from a save in the pause menu (Esc plays on)', () => {
    const { clock, input, session, pauses } = setup({ restore: { data: { x: 4, jumps: 2, ticks: 90 }, frame: 90 } });
    expect(session.menuOpen).toBe(true);
    expect([...session.pausedBy]).toEqual(['menu']);
    expect(pauses.at(-1)).toEqual({ reasons: ['menu'], menu: true });
    clock.advance(200);
    expect(session.frame).toBe(90);
    input.emit(press('escape'));
    clock.advance(200);
    expect(session.frame).toBeGreaterThan(90);
    expect(session.state.x).toBe(4);
  });

  it('starts a game that keeps its menu closed on blur (turn-based) as it was, with no menu', () => {
    const { session } = setup({ menuOnBlur: false, restore: { data: { x: 4, jumps: 2, ticks: 90 }, frame: 90 } });
    expect(session.menuOpen).toBe(false);
    expect(session.pausedBy.size).toBe(0);
  });
});
