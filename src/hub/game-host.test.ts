import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { AnyGameModule, FrameStats, InputCaps, InputCtx, Rect, RenderCtx } from '../engine/contracts/index.js';
import { rect, silentAudio } from '../engine/contracts/index.js';
import { measureUnicodeOf, surfaceCapsOf } from '../engine/app/index.js';
import { TEST_THEME, fakeInput, key, mouse } from '../engine/game/testing/fakes.js';
import { walker } from '../engine/game/testing/toy-games.js';
import { mover } from '../engine/input/schemes/testing/mover.js';
import { manualClock } from '../engine/loop/index.js';
import { createGlyphMeasure, createSurface } from '../engine/index.js';
import { testCaps } from '../engine/render/present-fixture.js';
import { findHubGame } from '../games/catalog.js';
import { SNAKE_META } from '../games/snake/meta.js';
import type { RunStart } from './achievements/index.js';
import { createHubPauseOverlay } from './app/index.js';
import type { ClassicOutcome } from './classic/index.js';
import { classicHubEntry, createHubBus, engineHubEntry, type HubGameEntry, type HubNotice } from './contracts/index.js';
import { FIRST_LAUNCH_OPTION, LAUNCH_HOLD_MS, REPLACE_CONFIRM_MS, createGameHost, resultSummary, type GameHostDeps } from './game-host.js';
import { chess } from '../games/chess/engine.js';
import { CHESS_NET } from '../games/chess/module-net.js';
import { ticTacToe } from '../games/tic-tac-toe/engine.js';
import { TTT_NET } from '../games/tic-tac-toe/module-net.js';
import { createTurnScreen } from '../net/games/index.js';
import { screenMatch } from '../net/games/testkit.js';
import { createAtomicWriter } from './home/index.js';
import { openGameLibrary, type SavedOpponent } from './library.js';
import { matchGame, type MatchGame } from './match.js';
import { heldCard, lanMatch } from './net/match.js';

let dirs: string[] = [];
let libraries: { close(): Promise<void> }[] = [];
afterEach(async () => {
  // Let every library finish its writes before its folder goes (a write landing mid-rm is ENOTEMPTY).
  for (const l of libraries) await l.close().catch(() => undefined);
  for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  dirs = [];
  libraries = [];
});

const WALKER: HubGameEntry = engineHubEntry({ meta: walker.meta, load: async () => walker as unknown as AnyGameModule }, { controls: 'Arrows walk' });
const WALKER2_META = { ...walker.meta, id: 'walker2', title: 'Walker 2' };
const WALKER2: HubGameEntry = engineHubEntry({ meta: WALKER2_META, load: async () => ({ ...walker, meta: WALKER2_META }) as unknown as AnyGameModule }, { controls: 'Arrows walk' });
// Every built-in game runs on the engine now; this keeps a classic (child process) entry under the old id for the hand-over tests.
const BLOCK_DROP = classicHubEntry(findHubGame('block-drop')!.info);
const SNAKE = findHubGame('snake')!;
// A plugin-style game that cannot save its progress (no serialize/deserialize).
const { serialize: _serialize, deserialize: _deserialize, ...walkerNoSave } = walker;
const NOSAVE_META = { ...walker.meta, id: 'diary', title: 'Diary' };
const NOSAVE: HubGameEntry = engineHubEntry({ meta: NOSAVE_META, load: async () => ({ ...walkerNoSave, meta: NOSAVE_META }) as unknown as AnyGameModule }, { controls: 'Arrows walk' });
const STATS: FrameStats = { frameId: 1, bytes: 10, cellsChanged: 1, encodeMs: 0, fullRepaint: false, skipped: false, fenced: false };

async function setup(
  options: {
    readonly classic?: (entry: HubGameEntry) => Promise<ClassicOutcome>;
    readonly unavailable?: string;
    readonly before?: (dir: string) => Promise<void>;
    readonly extra?: readonly HubGameEntry[];
    readonly controls?: GameHostDeps['controls'];
    readonly seating?: GameHostDeps['seating'];
    readonly achievements?: GameHostDeps['achievements'];
    readonly talk?: GameHostDeps['talk'];
    readonly duck?: GameHostDeps['duck'];
    readonly audio?: GameHostDeps['audio'];
    readonly spends?: GameHostDeps['spends'];
    readonly onResult?: GameHostDeps['onResult'];
    readonly writeJson?: ReturnType<typeof createAtomicWriter>['writeJson'];
    readonly size?: { readonly width: number; readonly height: number };
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), 'sudocade-host-'));
  dirs.push(dir);
  await options.before?.(dir);
  const writer = createAtomicWriter();
  const library = await openGameLibrary({ paths: { store: dir, saves: dir }, writer: options.writeJson === undefined ? writer : { ...writer, writeJson: options.writeJson }, now: () => 1_000, debounceMs: 0 });
  libraries.push(library);
  const clock = manualClock();
  const caps = testCaps();
  const root = createSurface({ size: options.size ?? { width: 80, height: 24 }, caps: surfaceCapsOf(caps), measure: createGlyphMeasure(measureUnicodeOf(caps)) });
  const bus = createHubBus();
  const notices: HubNotice[] = [];
  bus.onNotice((n) => notices.push(n));
  const input = fakeInput();
  let presents = 0;
  let frames = 0;
  let nowMs = 5_000;
  const classicRuns: string[] = [];
  const entries = [WALKER, WALKER2, BLOCK_DROP, SNAKE, NOSAVE, ...(options.extra ?? [])];
  const host = createGameHost({
    catalog: { get: (id) => entries.find((e) => e.info.id === id), unavailable: (id) => (id === 'walker' ? options.unavailable : undefined) },
    library,
    bus,
    clock,
    now: () => nowMs,
    root: () => root,
    present: () => {
      presents++;
      return STATS;
    },
    backpressure: () => false,
    input,
    caps: () => caps,
    theme: () => TEST_THEME,
    reducedMotion: () => false,
    overlay: createHubPauseOverlay(bus),
    runClassic: async (entry) => {
      classicRuns.push(entry.info.id);
      return options.classic !== undefined ? options.classic(entry) : { kind: 'exited' };
    },
    requestFrame: () => void frames++,
    log: () => undefined,
    seed: () => 42,
    ...(options.seating !== undefined ? { seating: options.seating } : {}),
    ...(options.controls !== undefined ? { controls: options.controls } : {}),
    ...(options.achievements !== undefined ? { achievements: options.achievements } : {}),
    ...(options.talk !== undefined ? { talk: options.talk } : {}),
    ...(options.duck !== undefined ? { duck: options.duck } : {}),
    ...(options.audio !== undefined ? { audio: options.audio } : {}),
    ...(options.spends !== undefined ? { spends: options.spends } : {}),
    ...(options.onResult !== undefined ? { onResult: options.onResult } : {}),
  });
  bus.onCommand((cmd) => host.handle(cmd));
  const tick = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  const toasts = (): string[] => notices.flatMap((n) => (n.type === 'toast' ? [n.toast.text] : []));
  const setNow = (ms: number): void => void (nowMs = ms);
  return { host, bus, notices, toasts, setNow, library, clock, input, root, classicRuns, tick, presents: () => presents, frames: () => frames, dir };
}

const AREA: Rect = rect(2, 1, 40, 12);

describe('the game host: one game at a time in the play screen', () => {
  it('reports the slot at once and starts the session where the shell placed the game', async () => {
    const t = await setup();
    const out = await t.host.launch('walker');
    expect(out).toEqual({ ok: true, started: true });
    expect(t.host.slot()).toMatchObject({ status: 'running', gameId: 'walker', runtime: 'engine' });
    expect(t.host.session()).toBeUndefined();
    expect(t.host.visible).toBe(false);
    t.host.placed(AREA, false);
    expect(t.host.session()).toBeDefined();
    expect(t.host.visible).toBe(true);
    t.clock.advance(100);
    expect(t.presents()).toBeGreaterThan(0);
    expect(t.host.slot()).toMatchObject({ status: 'running', viewport: AREA });
    expect(t.library.shelfContext().recent).toEqual(['walker']);
    expect(t.notices.filter((n) => n.type === 'game.changed').length).toBeGreaterThanOrEqual(1);
  });

  // CR-09: the display keeps the keys typed while a game launches for that game. `launching` is what
  // tells it so, and it must be true in the same turn as the launch command (a key typed right
  // behind the Enter that launched the game is routed before anything is awaited).
  it('says a launch is under way from the launch command until the session starts, and never for long', async () => {
    const t = await setup();
    expect(t.host.launching).toBe(false);
    t.bus.command({ type: 'game.launch', gameId: 'walker' });
    expect(t.host.launching).toBe(true);
    expect(t.host.slot().status).toBe('running');
    await t.tick();
    expect(t.host.launching).toBe(true);
    t.host.placed(AREA, false);
    expect(t.host.session()).toBeDefined();
    expect(t.host.launching).toBe(false);

    // Called off by a quit.
    const off = await setup();
    off.bus.command({ type: 'game.launch', gameId: 'walker' });
    off.bus.command({ type: 'game.quit', save: false });
    expect(off.host.launching).toBe(false);

    // Never placed (a window below the minimum size): the keys are the shell's again after LAUNCH_HOLD_MS.
    const stuck = await setup();
    await stuck.host.launch('walker');
    expect(stuck.host.launching).toBe(true);
    stuck.clock.advance(LAUNCH_HOLD_MS + 1);
    expect(stuck.host.launching).toBe(false);

    // A classic game takes the whole terminal itself: nothing to keep keys for.
    const classic = await setup({ classic: async () => ({ kind: 'exited' }) });
    classic.bus.command({ type: 'game.launch', gameId: 'block-drop' });
    expect(classic.host.slot()).toMatchObject({ status: 'running', runtime: 'classic' });
    expect(classic.host.launching).toBe(false);
  });

  it('pauses for a session jump with the menu open, and game.resume lifts it', async () => {
    const t = await setup();
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.host.pauseForJump();
    expect(t.host.slot()).toMatchObject({ status: 'paused', pausedBy: 'menu', menuOpen: true });
    expect(t.host.session()!.pausedBy.has('session-jump')).toBe(true);
    t.bus.command({ type: 'game.resume' });
    expect(t.host.slot()).toMatchObject({ status: 'running' });
    expect(t.host.session()!.pausedBy.size).toBe(0);
  });

  it('Esc in the pause menu after a jump resumes the game with one key (O3)', async () => {
    const t = await setup();
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.host.pauseForJump();
    t.input.emit(key('escape'));
    await t.tick();
    expect(t.host.session()!.pausedBy.size).toBe(0);
    expect(t.host.slot().status).toBe('running');
  });

  it('pauses with host while hidden behind a hub section and draws nothing on screen', async () => {
    const t = await setup();
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.clock.advance(50);
    t.host.placed(undefined, false);
    expect(t.host.visible).toBe(false);
    expect(t.host.session()!.pausedBy.has('host')).toBe(true);
    const before = t.presents();
    t.clock.advance(500);
    expect(t.presents()).toBe(before);
    t.host.placed(AREA, false);
    expect(t.host.session()!.pausedBy.has('host')).toBe(false);
  });

  it('saves to Continue on Exit game, and resumes from it on the next launch', async () => {
    const t = await setup();
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.clock.advance(1000);
    const frame = t.host.session()!.frame;
    expect(frame).toBeGreaterThan(0);
    t.bus.command({ type: 'game.quit', save: true });
    for (let i = 0; i < 20 && t.host.slot().status !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5));
    expect(t.host.slot()).toEqual({ status: 'idle', last: 'walker' });
    expect(t.library.shelfContext().continue).toEqual(['walker']);
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    expect(t.host.session()!.frame).toBe(frame);
    // The save is consumed once the game is back on screen: a second quit without saving leaves no Continue entry.
    for (let i = 0; i < 40 && t.library.shelfContext().continue.length > 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(t.library.shelfContext().continue).toEqual([]);
  });

  it('gives the achievements every event of a session, in order, and says which runs go on', async () => {
    const starts: RunStart[] = [];
    const heard: string[] = [];
    const t = await setup({
      achievements: {
        start: (run) => {
          starts.push(run);
          return { event: (e) => void heard.push(e.type), restart: (seed) => void heard.push(`restart ${seed}`) };
        },
      },
    });
    await t.host.launch('walker');
    expect(starts).toEqual([]);
    t.host.placed(AREA, false);
    expect(starts).toEqual([{ gameId: 'walker', seed: 42, continued: false }]);
    t.clock.advance(2000);
    expect(heard).toContain('stat');
    t.bus.command({ type: 'game.quit', save: true });
    for (let i = 0; i < 20 && t.host.slot().status !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5));
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    expect(starts[1]).toEqual({ gameId: 'walker', seed: 42, continued: true });
    t.host.session()!.restart();
    t.clock.advance(100);
    expect(heard.some((h) => h.startsWith('restart'))).toBe(true);
  });

  it('a run nobody plays in seat 0, and achievements that throw, leave the game as it is', async () => {
    let started = 0;
    const watched = await setup({
      seating: (_id, module) => ({ module, mode: 'attract', seats: [{ kind: 'bot', name: 'Bot', level: 'hard' }], end: () => undefined }),
      achievements: { start: () => (started++, { event: () => undefined, restart: () => undefined }) },
    });
    await watched.host.launch('walker');
    watched.host.placed(AREA, false);
    expect(watched.host.session()).toBeDefined();
    expect(started).toBe(0);
    const t = await setup({
      achievements: {
        start: () => {
          throw new Error('broken');
        },
      },
    });
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.clock.advance(1000);
    expect(t.host.session()!.frame).toBeGreaterThan(0);
  });

  // CR-13: the save did not record who sat in the opponent's seat, so a continued match was reseated
  // from the settings of the moment (another opponent mid-match when they had changed).
  it('a save keeps the opponent of its match, and a continued run is seated with it', async () => {
    const asked: (string | undefined)[] = [];
    let next: SavedOpponent = { provider: 'claude', level: 'normal', model: 'haiku' };
    const t = await setup({
      seating: (_gameId, module, saved) => {
        asked.push(saved === undefined ? undefined : JSON.stringify(saved));
        const opponent = saved ?? next;
        return { module, mode: 'solo', seats: [{ kind: 'local', player: 0, name: 'You' }] as never, end: () => undefined, opponent };
      },
    });
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.clock.advance(500);
    t.bus.command({ type: 'game.quit', save: true });
    for (let i = 0; i < 20 && t.host.slot().status !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5));
    const file = JSON.parse(await readFile(join(t.dir, 'walker.json'), 'utf8')) as { opponent?: unknown };
    expect(file.opponent).toEqual({ provider: 'claude', level: 'normal', model: 'haiku' });
    // The settings now name another opponent; the continued run keeps its own.
    next = { provider: 'local', level: 'hard' };
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    expect(asked).toEqual([undefined, JSON.stringify({ provider: 'claude', level: 'normal', model: 'haiku' })]);
  });

  // Regression: the quit's save settled after the launch and set the slot idle on top of the new game.
  it('a launch while Exit game is still writing wins: the new game starts and the quit does not idle it', async () => {
    const t = await setup();
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.clock.advance(500);
    t.bus.command({ type: 'game.quit', save: true });
    // Same tick (an IPC `sudocade open walker2`): the quit game is not "replaced", it was already quit.
    const out = await t.host.launch('walker2');
    expect(out).toEqual({ ok: true, started: true });
    expect(t.host.slot()).toMatchObject({ status: 'running', gameId: 'walker2' });
    await new Promise((r) => setTimeout(r, 50));
    expect(t.host.slot()).toMatchObject({ status: 'running', gameId: 'walker2' });
    t.host.placed(AREA, false);
    expect(t.host.session()).toBeDefined();
    expect(t.host.visible).toBe(true);
    expect(t.host.slot()).toMatchObject({ status: 'running', gameId: 'walker2' });
    expect(t.library.shelfContext().continue).toEqual(['walker']);
  });

  it('relaunching the game being quit starts it again from the save just written', async () => {
    const t = await setup();
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.clock.advance(800);
    const frame = t.host.session()!.frame;
    t.bus.command({ type: 'game.quit', save: true });
    // Not a "resume" of a game that is already gone.
    expect(await t.host.launch('walker')).toEqual({ ok: true, started: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(t.host.slot()).toMatchObject({ status: 'running', gameId: 'walker' });
    t.host.placed(AREA, false);
    expect(t.host.session()!.frame).toBe(frame);
  });

  it('a quit while a launch is still loading calls the launch off', async () => {
    const t = await setup();
    const launching = t.host.launch('walker');
    t.bus.command({ type: 'game.quit', save: false });
    expect(await launching).toEqual({ ok: false, started: false });
    t.host.placed(AREA, false);
    expect(t.host.session()).toBeUndefined();
    expect(t.host.slot()).toEqual({ status: 'idle', last: 'walker' });
  });

  it('shutdown waits for a quit whose save is still being written', async () => {
    const t = await setup();
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.clock.advance(300);
    t.bus.command({ type: 'game.quit', save: true });
    expect(await t.host.shutdown()).toEqual({ saved: false });
    expect(t.library.shelfContext().continue).toEqual(['walker']);
  });

  it('launching another game saves the live one and reports what it replaced', async () => {
    const t = await setup();
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.clock.advance(200);
    const out = await t.host.launch('block-drop');
    expect(out).toEqual({ ok: true, started: true, replaced: 'walker' });
    expect(t.library.shelfContext().continue).toEqual(['walker']);
    // The hand-over starts after the launch answers; give it a few turns (file writes under load).
    for (let i = 0; i < 100 && t.classicRuns.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(t.classicRuns).toEqual(['block-drop']);
  });

  it('launching the game already in the slot resumes it instead of restarting', async () => {
    const t = await setup();
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.host.handle({ type: 'game.pause', reason: 'menu' });
    const session = t.host.session();
    expect(await t.host.launch('walker')).toEqual({ ok: true, started: false });
    expect(t.host.session()).toBe(session);
    expect(t.host.slot().status).toBe('running');
  });

  it('runs a classic game through the hand-over and returns the slot to idle after it', async () => {
    let finish: (o: ClassicOutcome) => void = () => undefined;
    const t = await setup({ classic: () => new Promise((resolve) => (finish = resolve)) });
    const out = await t.host.launch('block-drop');
    expect(out.ok).toBe(true);
    expect(t.host.slot()).toMatchObject({ status: 'running', gameId: 'block-drop', runtime: 'classic' });
    expect(await t.host.launch('walker')).toMatchObject({ ok: false, message: 'A classic game has the terminal; quit it first.' });
    finish({ kind: 'failed', code: 1, signal: null, message: 'Block Drop quit unexpectedly (exit code 1).', detail: '' });
    await t.tick();
    expect(t.host.slot()).toEqual({ status: 'idle', last: 'block-drop' });
    expect(t.notices.some((n) => n.type === 'toast' && n.toast.level === 'error' && n.toast.text.includes('Block Drop stopped'))).toBe(true);
  });

  it('refuses a game the terminal cannot run, with the reason as a toast', async () => {
    const t = await setup({ unavailable: 'Walker needs a tier A terminal.' });
    expect(await t.host.launch('walker')).toEqual({ ok: false, started: false, message: 'Walker needs a tier A terminal.' });
    expect(t.host.slot().status).toBe('idle');
    expect(t.notices.some((n) => n.type === 'toast' && n.toast.text === 'Walker needs a tier A terminal.')).toBe(true);
    expect(await t.host.launch('nope')).toMatchObject({ ok: false, message: 'There is no game "nope".' });
  });

  it('restart from the pause menu happens once even though the bus and the engine both ask', async () => {
    const t = await setup();
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.clock.advance(500);
    t.host.handle({ type: 'game.pause', reason: 'menu' });
    // The menu's Restart row: the HubCommand first, then the engine's own 'restart' (R in the menu).
    t.input.emit(key('r'));
    await t.tick();
    expect(t.host.session()!.frame).toBe(0);
  });

  // CR-19(d): after a run ended and the player went back to the hub, the header chip still said
  // "Snake paused · G". The slot now says the run is over, until the player restarts.
  it('marks the slot over once the run ends, and clears it on restart', async () => {
    const meta = { ...walker.meta, id: 'ender', title: 'Ender' };
    const ender = {
      ...walker,
      meta,
      step(state: Parameters<typeof walker.step>[0], inputs: Parameters<typeof walker.step>[1], frame: number) {
        walker.step(state, inputs, frame);
        if (state.ticks === 5) state.events.push({ type: 'result', outcome: 'complete', scores: [7] });
        // Its own "play again" from the end card, which the hub cannot see begin.
        if (state.ticks >= 5 && inputs.some((i) => i.input === 'jump')) state.ticks = 0;
      },
      // As every game: nothing to keep once the run is over.
      serialize: (state: Parameters<typeof walker.step>[0]) => (state.ticks >= 5 ? null : walker.serialize!(state)),
    };
    const entry = engineHubEntry({ meta, load: async () => ender as unknown as AnyGameModule }, { controls: 'Arrows walk' });
    const t = await setup({ extra: [entry] });
    await t.host.launch('ender');
    t.host.placed(AREA, false);
    t.clock.advance(60);
    expect(t.host.slot()).toMatchObject({ status: 'running', gameId: 'ender' });
    expect((t.host.slot() as { over?: boolean }).over).toBeUndefined();
    t.clock.advance(400);
    await t.tick();
    expect(t.notices.some((n) => n.type === 'game.result' && n.gameId === 'ender')).toBe(true);
    expect(t.host.slot()).toMatchObject({ status: 'running', gameId: 'ender', over: true });
    // Behind the hub it stays over (the chip reads "Ender ended · G").
    t.host.placed(undefined, false);
    expect(t.host.slot()).toMatchObject({ status: 'paused', gameId: 'ender', over: true });
    const changes = t.notices.filter((n) => n.type === 'game.changed');
    expect(changes.some((n) => n.type === 'game.changed' && n.slot.status !== 'idle' && n.slot.over === true)).toBe(true);
    // Restart from the pause menu: a new run, no longer over.
    t.host.placed(AREA, false);
    t.host.handle({ type: 'game.pause', reason: 'menu' });
    t.input.emit(key('r'));
    await t.tick();
    expect(t.host.session()!.frame).toBe(0);
    expect((t.host.slot() as { over?: boolean }).over).toBeUndefined();
    // Over again, and played again from inside the game: paused in that run, the hub offers to
    // continue it (it said the game was over, though a run was on).
    t.clock.advance(400);
    await t.tick();
    expect(t.host.slot()).toMatchObject({ over: true });
    t.input.emit(key('space'));
    t.clock.advance(60);
    t.host.placed(undefined, false);
    expect(t.host.slot()).toMatchObject({ status: 'paused', gameId: 'ender' });
    expect((t.host.slot() as { over?: boolean }).over).toBeUndefined();
  });

  // A game of rounds reports its running total with every round (Hangman): the round after a best was
  // paid as another best, even a lost one. A replay inside the game had the best of the start to beat.
  it('a best is a best once: the next result in the session has it to beat', async () => {
    const meta = { ...walker.meta, id: 'rounds', title: 'Rounds' };
    const totals = [5, 5, 3, 8];
    const rounds = {
      ...walker,
      meta,
      step(state: Parameters<typeof walker.step>[0], inputs: Parameters<typeof walker.step>[1], frame: number) {
        walker.step(state, inputs, frame);
        const total = state.ticks % 5 === 0 ? totals[state.ticks / 5 - 1] : undefined;
        if (total !== undefined) state.events.push({ type: 'result', outcome: 'complete', scores: [total] });
      },
    };
    const booked: { score: number | undefined; best: number | undefined }[] = [];
    const t = await setup({
      extra: [engineHubEntry({ meta, load: async () => rounds as unknown as AnyGameModule }, { controls: 'Arrows walk' })],
      onResult: (run) => void booked.push({ score: run.result.scores?.[0], best: run.previousBest }),
    });
    await t.host.launch('rounds');
    t.host.placed(AREA, false);
    t.clock.advance(1000);
    await t.tick();
    expect(booked).toEqual([
      { score: 5, best: undefined },
      { score: 5, best: 5 },
      { score: 3, best: 5 },
      { score: 8, best: 5 },
    ]);
  });

  describe('a match that spends tokens', () => {
    const SEATING: NonNullable<GameHostDeps['seating']> = (_id, module, saved) => ({ module, mode: 'solo', seats: [{ kind: 'local', player: 0, name: 'You' }] as never, end: () => undefined, opponent: saved ?? { provider: 'local', level: 'normal' } });
    const asks = (t: Awaited<ReturnType<typeof setup>>): unknown[] => t.notices.filter((n) => n.type === 'game.opponent');

    // `/play chess` in a session and "last game" started one with a toast only: the shell's own page was never asked.
    it('never starts before its cost was agreed to, wherever the launch came from, and leaves the live game alone', async () => {
      const t = await setup({ seating: SEATING, spends: (id) => (id === 'walker2' ? 'claude' : undefined) });
      await t.host.launch('walker');
      t.host.placed(AREA, false);
      expect(await t.host.launch('walker2')).toEqual({ ok: true, started: false, asksOpponent: true });
      expect(asks(t)).toEqual([{ type: 'game.opponent', gameId: 'walker2' }]);
      expect(t.host.slot()).toMatchObject({ gameId: 'walker' });
      // Agreed to another rival than the one that would sit down: still asked.
      t.bus.command({ type: 'game.launch', gameId: 'walker2', fresh: true, agreed: 'codex' });
      expect(asks(t).at(-1)).toEqual({ type: 'game.opponent', gameId: 'walker2', fresh: true });
      expect(t.host.slot()).toMatchObject({ gameId: 'walker' });
      expect(await t.host.launch('walker2', { agreed: 'claude' })).toEqual({ ok: true, started: true, replaced: 'walker' });
      expect(t.host.slot()).toMatchObject({ gameId: 'walker2' });
    });

    it('goes by the opponent of the saved match, and by the one set now once that save is gone', async () => {
      let outdated = false;
      const spends = (_id: string, saved?: SavedOpponent): string | undefined => (saved === undefined ? 'claude' : saved.provider === 'local' ? undefined : saved.provider);
      const file = async (dir: string): Promise<void> => {
        const save = { v: 1, gameId: 'walker', simAbi: outdated ? 'walker/0' : walker.meta.simAbi, saveVersion: walker.meta.saveVersion, seed: 1, frame: 3, savedAt: 1, data: walker.serialize!(walker.init(1, { mode: 'solo', seats: [], viewport: { width: 40, height: 12 }, options: {}, perks: [] })), opponent: { provider: 'local', level: 'hard' } };
        await writeFile(join(dir, 'walker.json'), JSON.stringify(save));
      };
      // Claude is the rival set now, but the saved match is against the bot: it simply goes on.
      const free = await setup({ seating: SEATING, spends, before: file });
      expect(await free.host.launch('walker')).toEqual({ ok: true, started: true });
      expect(asks(free)).toEqual([]);
      // The save is from another version: what would start is a new match against Claude.
      outdated = true;
      const gone = await setup({ seating: SEATING, spends, before: file });
      expect(await gone.host.launch('walker')).toEqual({ ok: true, started: false, asksOpponent: true });
      expect(asks(gone)).toEqual([{ type: 'game.opponent', gameId: 'walker' }]);
      expect(gone.host.slot()).toEqual({ status: 'idle', last: 'walker' });
      expect(gone.host.launching).toBe(false);
    });

    // The launch saw the bot (Claude was signed out); by the time the rival sat down Claude was ready.
    it('is asked about again where the rival sits down', async () => {
      let ready = false;
      const seated: string[] = [];
      const t = await setup({
        seating: (id, module, saved) => {
          seated.push(id);
          return SEATING(id, module, saved);
        },
        spends: () => (ready ? 'claude' : undefined),
      });
      expect(await t.host.launch('walker', { fresh: true })).toEqual({ ok: true, started: true });
      ready = true;
      t.host.placed(AREA, false);
      expect(seated).toEqual([]);
      expect(asks(t)).toEqual([{ type: 'game.opponent', gameId: 'walker', fresh: true }]);
      expect(t.host.slot()).toEqual({ status: 'idle', last: 'walker' });
      // Agreed to there: it starts.
      await t.host.launch('walker', { fresh: true, agreed: 'claude' });
      t.host.placed(AREA, false);
      expect(seated).toEqual(['walker']);
      expect(t.host.slot()).toMatchObject({ status: 'running', gameId: 'walker' });
    });

    // The save on disk names Claude, while the lookup of a moment ago still said the bot.
    it('goes by the opponent the loaded save names, and keeps that save', async () => {
      const spends = (_id: string, saved?: SavedOpponent): string | undefined => (saved?.provider === 'claude' ? 'claude' : undefined);
      const t = await setup({ seating: SEATING, spends });
      const data = walker.serialize!(walker.init(1, { mode: 'solo', seats: [], viewport: { width: 40, height: 12 }, options: {}, perks: [] }));
      await t.library.saveContinue({ v: 1, gameId: 'walker', simAbi: walker.meta.simAbi, saveVersion: walker.meta.saveVersion, seed: 1, frame: 3, savedAt: 1, data, opponent: { provider: 'claude', level: 'normal' } });
      t.library.savedOpponent = () => ({ provider: 'local', level: 'easy' });
      expect(await t.host.launch('walker')).toEqual({ ok: true, started: true });
      t.host.placed(AREA, false);
      expect(asks(t)).toEqual([{ type: 'game.opponent', gameId: 'walker' }]);
      expect(t.host.session()).toBeUndefined();
      expect(t.library.shelfContext().continue).toEqual(['walker']);
      await t.host.launch('walker', { agreed: 'claude' });
      t.host.placed(AREA, false);
      expect(t.host.session()!.frame).toBe(3);
    });
  });

  it('a run that cannot be written to disk is said, and can still be continued', async () => {
    const t = await setup({ writeJson: async () => Promise.reject(new Error('ENOSPC')) });
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.clock.advance(500);
    const frame = t.host.session()!.frame;
    await t.host.launch('walker2');
    expect(t.toasts()).toContain('Walker could not be saved. Is the disk full? You can still continue it until you quit Sudocade.');
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    expect(t.host.session()!.frame).toBe(frame);
  });

  it('a quit hears which games would be lost: the live one goes to Continue and is tried again', async () => {
    let full = true;
    const real = createAtomicWriter();
    const t = await setup({ writeJson: async (...args) => (full ? Promise.reject(new Error('ENOSPC')) : real.writeJson(...args)) });
    expect(await t.host.settleSaves()).toEqual([]);
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.clock.advance(500);
    const frame = t.host.session()!.frame;
    expect(await t.host.settleSaves()).toEqual(['Walker']);
    expect(t.host.slot()).toEqual({ status: 'idle', last: 'walker' });
    // The player stays, plays on, frees some space and quits again.
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    expect(t.host.session()!.frame).toBe(frame);
    full = false;
    expect(await t.host.settleSaves()).toEqual([]);
    // With everything on disk the game is still the live one: the exit itself stops it.
    expect(t.host.session()).toBeDefined();
  });

  // Puddleton Caper: a story job ends with a result, the city goes on.
  it('a result inside a run that goes on is told, and leaves the game running, not ended', async () => {
    const meta = { ...walker.meta, id: 'chapters', title: 'Chapters' };
    const chapters = {
      ...walker,
      meta,
      step(state: Parameters<typeof walker.step>[0], inputs: Parameters<typeof walker.step>[1], frame: number) {
        walker.step(state, inputs, frame);
        if (state.ticks === 5) state.events.push({ type: 'result', outcome: 'win', scores: [7], continues: true });
      },
    };
    const entry = engineHubEntry({ meta, load: async () => chapters as unknown as AnyGameModule }, { controls: 'Arrows walk' });
    const t = await setup({ extra: [entry] });
    await t.host.launch('chapters');
    t.host.placed(AREA, false);
    t.clock.advance(460);
    await t.tick();
    expect(t.notices.some((n) => n.type === 'game.result' && n.gameId === 'chapters')).toBe(true);
    t.host.placed(undefined, false);
    expect(t.host.slot()).toMatchObject({ status: 'paused', gameId: 'chapters' });
    expect((t.host.slot() as { over?: boolean }).over).toBeUndefined();
  });

  it('switch-last launches the previously played game', async () => {
    const t = await setup();
    await t.host.launch('block-drop');
    await t.tick();
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.bus.command({ type: 'game.switch-last' });
    // The live game is saved to Continue (a file write) before the switch.
    for (let i = 0; i < 200 && t.classicRuns.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
    expect(t.classicRuns).toEqual(['block-drop', 'block-drop']);
    expect(t.library.shelfContext().continue).toEqual(['walker']);
  });

  it('keeps the Continue save until the resumed game is actually on screen (a quit before that loses nothing)', async () => {
    const t = await setup();
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.clock.advance(1000);
    const frame = t.host.session()!.frame;
    t.bus.command({ type: 'game.quit', save: true });
    for (let i = 0; i < 20 && t.host.slot().status !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5));
    expect(t.library.shelfContext().continue).toEqual(['walker']);
    // Launched from Continue, but the hub closes before the shell ever placed the game.
    await t.host.launch('walker');
    await t.tick();
    expect(t.library.shelfContext().continue).toEqual(['walker']);
    expect(await t.host.shutdown()).toEqual({ saved: false });
    expect(t.library.shelfContext().continue).toEqual(['walker']);
    const save = JSON.parse(await readFile(join(t.dir, 'walker.json'), 'utf8')) as { frame?: number };
    expect(save.frame ?? frame).toBe(frame);
  });

  it('shutdown saves the live game and stops it', async () => {
    const t = await setup();
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.clock.advance(300);
    expect(t.host.canSuspend()).toBe(true);
    expect(await t.host.shutdown()).toEqual({ saved: true });
    expect(t.host.session()).toBeUndefined();
    expect(t.library.shelfContext().continue).toEqual(['walker']);
  });

  it('passes options.firstLaunch on a game\'s very first launch only', async () => {
    const seen: Record<string, unknown>[] = [];
    const meta = { ...walker.meta, id: 'tutor', title: 'Tutor' };
    const tutor = engineHubEntry(
      {
        meta,
        load: async () =>
          ({
            ...walker,
            meta,
            init: (seed: number, opts: Parameters<typeof walker.init>[1]) => {
              seen.push({ ...opts.options });
              return walker.init(seed, opts);
            },
          }) as unknown as AnyGameModule,
      },
      { controls: 'Arrows walk' },
    );
    const t = await setup({ extra: [tutor] });
    await t.host.launch('tutor');
    t.host.placed(AREA, false);
    expect(seen.at(-1)).toEqual({ [FIRST_LAUNCH_OPTION]: true });
    t.clock.advance(500);
    t.bus.command({ type: 'game.quit', save: false });
    for (let i = 0; i < 20 && t.host.slot().status !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5));
    await t.host.launch('tutor');
    t.host.placed(AREA, false);
    expect(seen.at(-1)).toEqual({});
    expect(seen).toHaveLength(2);
  });

  it('favourites go to the library', async () => {
    const t = await setup();
    t.bus.command({ type: 'game.favorite', gameId: 'walker', on: true });
    expect([...t.library.shelfContext().favorites]).toEqual(['walker']);
  });
});

/** Waits (real time) until `check` holds: file writes and the library's async drops. */
async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(check(), what).toBe(true);
}

/** A Continue save envelope for Snake with the given data/version. */
const snakeSave = (data: unknown, saveVersion = SNAKE_META.saveVersion): string =>
  JSON.stringify({ v: 1, gameId: 'snake', simAbi: SNAKE_META.simAbi, saveVersion, seed: 7, frame: 120, savedAt: 1_000, data });

describe('the game host: keys, saves and replacing a live game', () => {
  // GM-01: one stray q next to WASD threw the run away (no save, no confirm).
  it('q in a running Snake opens the hub pause menu; Esc resumes and the run goes on', async () => {
    const t = await setup();
    await t.host.launch('snake');
    t.host.placed(AREA, false);
    t.input.emit(key('down'));
    t.clock.advance(600);
    const session = t.host.session()!;
    const frame = session.frame;
    expect(frame).toBeGreaterThan(0);
    t.input.emit(key('q'));
    expect(session.ended).toBe(false);
    expect(t.host.slot()).toMatchObject({ status: 'paused', gameId: 'snake', pausedBy: 'menu', menuOpen: true });
    t.clock.advance(300);
    expect(session.frame).toBe(frame);
    expect(t.root.toText()).toContain('PAUSED · Snake');
    expect(t.root.toText()).toContain('Exit game');
    t.input.emit(key('escape'));
    await t.tick();
    expect(t.host.slot()).toMatchObject({ status: 'running', gameId: 'snake' });
    t.clock.advance(300);
    expect(t.host.session()).toBe(session);
    expect(session.frame).toBeGreaterThan(frame);
    // Still a live run that Exit game keeps.
    expect(session.serialize()).not.toBeNull();
  });

  // GM-02: a save whose restore throws bricked the game ("Loading Snake…" forever, save kept).
  it('a Continue save that cannot be restored is set aside with a toast, and the game starts fresh', async () => {
    const t = await setup({ before: (dir) => writeFile(join(dir, 'snake.json'), snakeSave({ garbage: true })) });
    expect(t.library.shelfContext().continue).toEqual(['snake']);
    expect(await t.host.launch('snake')).toEqual({ ok: true, started: true });
    t.host.placed(AREA, false);
    const session = t.host.session();
    expect(session, 'a fresh session runs').toBeDefined();
    expect(session!.frame).toBe(0);
    expect(t.host.slot()).toMatchObject({ status: 'running', gameId: 'snake' });
    expect(t.toasts()).toContain('Snake: the saved run could not be restored and was set aside, starting fresh');
    await until(() => !existsSync(join(t.dir, 'snake.json')), 'the bad save is out of the way');
    // Phase 2: never deleted, kept beside the saves.
    await until(() => existsSync(join(t.dir, 'snake.unreadable.json')), 'the bad save is kept');
    expect(t.library.shelfContext().continue).toEqual([]);
    t.clock.advance(200);
    expect(t.root.toText()).toContain('READY?');
  });

  it('a stale save (another saveVersion) is set aside with a toast and the game starts fresh', async () => {
    const t = await setup({ before: (dir) => writeFile(join(dir, 'snake.json'), snakeSave({ old: true }, SNAKE_META.saveVersion + 98)) });
    expect(t.library.shelfContext().continue).toEqual(['snake']);
    await t.host.launch('snake');
    expect(t.toasts()).toContain('Snake: your saved run is from an older version and was set aside');
    expect(existsSync(join(t.dir, 'snake.json'))).toBe(false);
    expect(existsSync(join(t.dir, 'snake.outdated.json'))).toBe(true);
    t.host.placed(AREA, false);
    expect(t.host.session()!.frame).toBe(0);
  });

  // GM-11 / IF-5: a game on its ready or game-over screen has nothing to lose.
  it('canSuspend() is true for a game whose serialize() returns null, and shutdown reports nothing saved', async () => {
    const t = await setup();
    await t.host.launch('snake');
    t.host.placed(AREA, false);
    t.clock.advance(200);
    expect(t.host.session()!.serialize()).toBeNull();
    expect(t.host.canSuspend()).toBe(true);
    expect(await t.host.shutdown()).toEqual({ saved: false });
    expect(t.library.shelfContext().continue).toEqual([]);
  });

  it('canSuspend() is false while a game that cannot save at all runs', async () => {
    const t = await setup();
    await t.host.launch('diary');
    t.host.placed(AREA, false);
    t.clock.advance(200);
    expect(t.host.canSuspend()).toBe(false);
  });

  // GM-06: launching another game silently discarded a live game that cannot be saved.
  it('asks before replacing a live game that cannot be saved: the same launch again goes ahead', async () => {
    const t = await setup();
    await t.host.launch('diary');
    t.host.placed(AREA, false);
    t.clock.advance(300);
    const live = t.host.session()!;
    const first = await t.host.launch('walker');
    expect(first).toMatchObject({ ok: false, started: false, needsConfirm: true });
    expect(first.message).toContain('Diary cannot be saved right now');
    expect(t.toasts().some((x) => x.includes('Launch Walker again to go ahead'))).toBe(true);
    expect(live.ended).toBe(false);
    expect(t.host.slot()).toMatchObject({ gameId: 'diary' });
    // Too late: the warning has expired, so it asks again.
    t.setNow(5_000 + REPLACE_CONFIRM_MS + 1);
    expect(await t.host.launch('walker')).toMatchObject({ needsConfirm: true });
    expect(await t.host.launch('walker')).toEqual({ ok: true, started: true, replaced: 'diary' });
    expect(live.ended).toBe(true);
  });

  it('replace: true confirms at once; a game that can save is replaced without asking', async () => {
    const t = await setup();
    await t.host.launch('diary');
    t.host.placed(AREA, false);
    expect(await t.host.launch('walker', { replace: true })).toEqual({ ok: true, started: true, replaced: 'diary' });
    t.host.placed(AREA, false);
    t.clock.advance(300);
    expect(await t.host.launch('walker2')).toEqual({ ok: true, started: true, replaced: 'walker' });
  });

  // GM-06: a resumed Snake came back in its own 'PAUSED P resume · R restart' box.
  it('a run continued from a save comes back in the hub pause menu, never the game’s own pause box', async () => {
    const t = await setup();
    await t.host.launch('snake');
    t.host.placed(AREA, false);
    t.input.emit(key('down'));
    t.clock.advance(600);
    const frame = t.host.session()!.frame;
    t.bus.command({ type: 'game.quit', save: true });
    await until(() => t.host.slot().status === 'idle' && t.library.shelfContext().continue.includes('snake'), 'saved to Continue');
    await t.host.launch('snake');
    t.host.placed(AREA, false);
    const resumed = t.host.session()!;
    expect(resumed.frame).toBe(frame);
    expect((resumed.state as { paused: boolean }).paused).toBe(false);
    expect(t.host.slot()).toMatchObject({ status: 'paused', pausedBy: 'menu', menuOpen: true });
    t.clock.advance(100);
    const screen = t.root.toText();
    expect(screen).toContain('PAUSED · Snake');
    expect(screen).not.toContain('P resume');
    t.input.emit(key('escape'));
    await t.tick();
    t.clock.advance(300);
    expect(resumed.frame).toBeGreaterThan(frame);
  });
});

// The control-scheme test game (Tier B controls), as a hub entry.
const MOVER: HubGameEntry = engineHubEntry({ meta: mover.meta, load: async () => mover as unknown as AnyGameModule }, { controls: 'Arrows move' });
const MOVER_AREA: Rect = rect(0, 0, 60, 20);

describe('the game host: control schemes (Tier B controls)', () => {
  it('starts a game on the scheme the settings give for it', async () => {
    const asked: string[] = [];
    const t = await setup({ extra: [MOVER], controls: { choice: (id) => (asked.push(id), { scheme: 'cruise' }) } });
    await t.host.launch('controls-mover');
    t.host.placed(MOVER_AREA, false);
    t.clock.advance(200);
    expect(asked).toEqual(['controls-mover']);
    expect(t.root.toText()).toContain('change speed');
  });

  it('gives a game that turns its view with the mouse plain motion, unless the player wants drags only', async () => {
    let caps: InputCaps | undefined;
    const looker = { ...mover, meta: { ...mover.meta, id: 'looker' }, controls: { ...mover.controls!, mouse: { look: 'sideways' } }, sample: (ctx: InputCtx) => ((caps = ctx.caps), null) } as unknown as AnyGameModule;
    const entry = engineHubEntry({ meta: looker.meta, load: async () => looker }, { controls: 'Mouse looks' });
    for (const mouseLook of [true, false]) {
      const t = await setup({ extra: [MOVER, entry], controls: { choice: () => ({ mouseLook }) } });
      expect(t.host.look).toBe(false);
      await t.host.launch('looker');
      t.host.placed(MOVER_AREA, false);
      t.clock.advance(200);
      expect(t.host.look).toBe(true);
      expect(caps!.mouseMotion).toBe(mouseLook);
    }
    // Any other game: hover costs bytes, so none.
    const t = await setup({ extra: [MOVER] });
    await t.host.launch('controls-mover');
    t.host.placed(MOVER_AREA, false);
    expect(t.host.look).toBe(false);
  });

  // CR-01 (finish): C pressed during play switched the scheme but the hub never heard it, so only a
  // switch made inside the pause menu was remembered.
  it('remembers a switch made with C during play, and one made in the pause menu', async () => {
    const chose: [string, string][] = [];
    const t = await setup({ extra: [MOVER], controls: { choice: () => ({ scheme: 'latch' }), chose: (id, scheme) => void chose.push([id, scheme]) } });
    await t.host.launch('controls-mover');
    t.host.placed(MOVER_AREA, false);
    t.clock.advance(200);
    t.input.emit(key('c'));
    t.clock.advance(200);
    expect(chose).toEqual([['controls-mover', 'cruise']]);
    // In the pause menu: C cycles again and is remembered too.
    t.input.emit(key('escape'));
    await t.tick();
    expect(t.host.slot()).toMatchObject({ status: 'paused', menuOpen: true });
    t.input.emit(key('c'));
    await t.tick();
    expect(chose).toEqual([
      ['controls-mover', 'cruise'],
      ['controls-mover', 'turn'],
    ]);
  });
});

// CR-09 (finish): the controls help assumed the engine's 7-row pause box and covered the bottom of
// the hub's taller menu in a small play area.
describe('the game host: controls help under the hub pause menu', () => {
  it('draws the help below the menu box and never over it', async () => {
    const t = await setup({ extra: [MOVER], controls: { choice: () => ({ scheme: 'latch' }) } });
    await t.host.launch('controls-mover');
    const area = rect(0, 0, 60, 17);
    t.host.placed(area, false);
    t.clock.advance(200);
    t.input.emit(key('escape'));
    await t.tick();
    t.clock.advance(100);
    const lines = t.root.toText().split('\n').slice(0, area.height);
    const top = lines.findIndex((l) => l.includes('PAUSED'));
    const bottom = lines.findIndex((l, i) => i > top && l.includes('╰'));
    // The mover prints the same help at the top; the session's is the last one on screen.
    const help = lines.map((l) => l.includes('to start moving')).lastIndexOf(true);
    expect(top, lines.join('\n')).toBeGreaterThanOrEqual(0);
    expect(bottom, lines.join('\n')).toBeGreaterThan(top);
    expect(help, lines.join('\n')).toBeGreaterThan(bottom);
  });
});

describe('the game host: a match with a friend', () => {
  /** A real match over the simulated network, this computer's end (it hosts, or is the guest) wrapped for the host, and the friend's screen. */
  function match(t: Awaited<ReturnType<typeof setup>>, seat: 0 | 1 = 0, talks = false, atChess = talks) {
    // Chess has a place for both ducks.
    const m = atChess ? screenMatch(chess as never, (link) => createTurnScreen(chess, CHESS_NET, link) as never) : screenMatch(ticTacToe as never, (link) => createTurnScreen(ticTacToe, TTT_NET, link) as never);
    const [mine, friend] = [m.screens[seat], m.screens[1 - seat]] as unknown as [ReturnType<typeof createTurnScreen>, ReturnType<typeof createTurnScreen>];
    const calls: string[] = [];
    const link = m.links[seat]!;
    const tables = [m.m.hostTable, m.m.guestTables[0]!] as const;
    const heard: number[] = [];
    tables[1 - seat]!.onSaid((said) => heard.push(said.what));
    const friendSays = (what: number): boolean => tables[1 - seat]!.say(link.matchId, what);
    const across = { duck: () => ({ stage: 'grown', breed: 'mallard' }) as const, send: (what: number) => void tables[seat].say(link.matchId, what), onSay: (listener: (what: number) => void) => tables[seat].onSaid((said) => listener(said.what)) };
    const offer = (): MatchGame =>
      matchGame(
        lanMatch(atChess ? { id: 'chess', title: 'Chess' } : { id: 'tic-tac-toe', title: 'Tic-Tac-Toe' }, link, mine, () => tables[seat].state, talks ? across : undefined),
        { giveUp: () => (calls.push('gave up'), link.forfeit()), leave: () => (calls.push('left'), t.host.closeMatch()) },
      );
    const pass = (ms: number): void => {
      for (let i = 0; i < ms / 50; i++) {
        t.clock.advance(50);
        friend.step();
        m.m.run(50);
      }
    };
    const screen = (): string => t.root.toText();
    return { m, mine, friend, calls, offer, pass, screen, heard, friendSays };
  }

  /** Until the match has taken the slot (a save is written first). */
  async function inSlot(t: Awaited<ReturnType<typeof setup>>): Promise<void> {
    const there = (): boolean => (t.host.slot() as { match?: boolean }).match === true;
    for (let i = 0; i < 200 && !there(); i++) await new Promise((r) => setTimeout(r, 5));
    expect(t.host.slot()).toMatchObject({ gameId: 'tic-tac-toe', match: true });
  }

  it('comes on screen by itself, takes this player\'s keys and shows the friend\'s moves; nothing is saved or counted as a play', async () => {
    const t = await setup();
    const x = match(t);
    expect(t.host.offerMatch(x.offer())).toBeUndefined();
    expect(t.host.slot()).toMatchObject({ status: 'running', gameId: 'tic-tac-toe', match: true });
    t.host.placed(rect(0, 0, 80, 24), false);
    x.pass(200);
    expect(x.screen()).toContain('Guest 1');
    t.input.emit(key('5'));
    x.pass(600);
    expect((x.friend.state as { board: number[] }).board[4]).toBe(0);
    x.friend.input({ kind: 'place', cell: 0 } as never);
    x.pass(600);
    expect((x.mine.state as { board: number[] }).board[0]).toBe(1);
    // A friend plays too: the hub does not close under them without asking.
    expect(t.host.canSuspend()).toBe(false);
    // Losing the focus does not stop it.
    t.input.emit({ type: 'focus', focused: false, time: 0 });
    expect(t.host.slot().status).toBe('running');
    expect(t.library.shelfContext().recent).toEqual([]);
    expect(t.library.shelfContext().continue).toEqual([]);
  });

  it('a move made in a hold too short for its card is played when it ends; one whose card came up is not', async () => {
    const t = await setup();
    const x = match(t);
    t.host.offerMatch(x.offer());
    t.host.placed(rect(0, 0, 80, 24), false);
    x.pass(200);
    const friend = x.m.m.guestTables[0]!;
    const board = (): number => (x.mine.state as { board: number[] }).board[4]!;
    const held = (want: boolean): void => {
      friend.pause(want);
      for (let i = 0; i < 40 && x.m.links[0]!.held !== want; i++) x.pass(50);
      expect(x.m.links[0]!.held).toBe(want);
    };
    // Long enough for the card: the move is forgotten with it.
    held(true);
    t.input.emit(key('5'));
    x.pass(1000);
    // The card says how long the pause may last.
    expect(x.screen()).toMatch(/1:\d\d/);
    held(false);
    x.pass(600);
    const free = board();
    expect(free).not.toBe(0);
    held(true);
    t.input.emit(key('5'));
    held(false);
    expect(x.screen()).not.toMatch(/1:\d\d/);
    x.pass(600);
    expect(board()).toBe(0);
  });

  it('Esc is the pause menu, giving up ends it with a card, and Enter or Esc on the card leads to the table', async () => {
    const t = await setup();
    const x = match(t);
    t.host.offerMatch(x.offer());
    t.host.placed(rect(0, 0, 80, 24), false);
    x.pass(200);
    t.input.emit(key('escape'));
    expect(t.host.slot()).toMatchObject({ status: 'paused', menuOpen: true, match: true });
    // Restart is not for a match.
    t.bus.command({ type: 'game.restart' });
    t.bus.command({ type: 'game.quit', save: false });
    expect(x.calls).toEqual(['gave up']);
    x.pass(1200);
    expect(t.host.slot()).toMatchObject({ status: 'running', over: true });
    expect(x.screen()).toContain('You gave up.');
    expect(x.screen()).toContain('Back to the table');
    t.input.emit(key('escape'));
    await t.tick();
    expect(x.calls).toEqual(['gave up', 'left']);
    expect(t.host.slot()).toEqual({ status: 'idle', last: 'tic-tac-toe' });
    expect(t.toasts()).toEqual([]);
  });

  it('a paused local game goes to Continue for it; one that is being played keeps the slot until the player goes back to the match', async () => {
    const t = await setup();
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.clock.advance(200);
    const x = match(t);
    expect(t.host.offerMatch(x.offer())).toBe('Walker');
    expect(t.host.slot()).toMatchObject({ gameId: 'walker', status: 'running' });
    // The table's "Back to the game": the local game is saved, the match takes its place.
    t.bus.command({ type: 'game.match' });
    await inSlot(t);
    expect(t.library.shelfContext().continue).toEqual(['walker']);

    const u = await setup();
    await u.host.launch('walker');
    u.host.placed(AREA, false);
    u.clock.advance(200);
    u.bus.command({ type: 'game.pause' });
    const y = match(u);
    expect(u.host.offerMatch(y.offer())).toBeUndefined();
    await inSlot(u);
  });

  it('asks again before a game that cannot be saved ends for the match', async () => {
    const t = await setup();
    await t.host.launch('diary');
    t.host.placed(AREA, false);
    t.clock.advance(200);
    t.bus.command({ type: 'game.pause' });
    const x = match(t);
    expect(t.host.offerMatch(x.offer())).toBe('Diary');
    t.bus.command({ type: 'game.match' });
    await t.tick();
    expect(t.host.slot()).toMatchObject({ gameId: 'diary' });
    expect(t.toasts().at(-1)).toContain('Diary cannot be saved right now');
    t.bus.command({ type: 'game.match' });
    await inSlot(t);
  });

  it('the end card takes no key and no click for a moment: one meant for the game does not close it unread', async () => {
    const t = await setup();
    const x = match(t);
    t.host.offerMatch(x.offer());
    t.host.placed(rect(0, 0, 80, 24), false);
    x.pass(200);
    x.m.links[1]!.forfeit();
    let up = 0;
    // The player goes on pressing what plays the game, and Esc.
    for (let ms = 0; ms < 5000 && x.calls.length === 0; ms += 50) {
      x.pass(50);
      if (x.screen().includes('Guest 1 gave up.')) up += 50;
      const before = x.screen().includes('Back to the table');
      t.input.emit([key('space'), key('escape'), mouse('click', 40, 12)][(ms / 50) % 3]!);
      await t.tick();
      // The hint for it is there exactly when a key works.
      expect(x.calls.length > 0, `${up} ms`).toBe(before);
    }
    expect(x.calls).toEqual(['left']);
    expect(up).toBeGreaterThanOrEqual(600);
    expect(up).toBeLessThan(900);
  });

  it('a guest that gives up sees the picture and a short line until the host has said how it ended', async () => {
    const t = await setup();
    const x = match(t, 1);
    t.host.offerMatch(x.offer());
    t.host.placed(rect(0, 0, 80, 24), false);
    x.pass(200);
    // The host's computer says nothing for a while.
    x.m.m.cut();
    t.input.emit(key('escape'));
    t.bus.command({ type: 'game.quit', save: false });
    expect(x.calls).toEqual(['gave up']);
    // Not behind the menu.
    expect(t.host.slot()).toMatchObject({ status: 'running', match: true });
    x.pass(1000);
    expect(x.m.links[1]!.ended).toBeUndefined();
    expect(x.screen()).not.toContain('Back to the table');
    expect(heldCard(x.m.m.guestTables[0]!.state!)).toEqual({ kind: 'held', title: 'Giving up' });
    x.pass(3000);
    expect(x.screen()).toContain('You gave up.');
    expect(x.screen()).toContain('Back to the table');
  });

  it('the friend talks from across the table, during the match, a hold and the end, and hears this player', async () => {
    const cues: string[] = [];
    const t = await setup({ talk: () => true, duck: () => ({ stage: 'duckling', breed: 'pekin' }), size: { width: 120, height: 36 }, audio: { ...silentAudio(), cue: (id) => void cues.push(id) } });
    const x = match(t, 0, true);
    t.host.offerMatch(x.offer());
    t.host.placed(rect(0, 0, 120, 36), false);
    x.pass(200);
    x.friendSays(0);
    x.pass(1500);
    expect(x.screen()).toContain('Good luck!');
    expect(cues.filter((c) => c === 'alert.toast').length).toBe(1);
    // A phrase of a newer build, and one said too often: nothing to see, nothing to hear.
    x.friendSays(250);
    x.pass(200);
    expect(cues.filter((c) => c === 'alert.toast').length).toBe(1);

    const say = (digit: string): void => {
      t.input.emit(key('/'));
      x.pass(100);
      expect(x.screen()).toContain('Good game!');
      t.input.emit(key(digit));
      x.pass(300);
    };
    say('1');
    expect(x.heard).toEqual([0]);
    // The friend has paused: the card is up, and both can still talk.
    x.m.m.guestTables[0]!.pause(true);
    x.pass(2000);
    expect(x.screen()).toMatch(/1:\d\d/);
    x.friendSays(4);
    x.pass(1500);
    expect(x.screen()).toContain('Let me think…');
    say('4');
    expect(x.heard).toEqual([0, 3]);
    x.m.m.guestTables[0]!.pause(false);
    x.pass(500);

    x.m.links[1]!.forfeit();
    x.pass(3000);
    expect(x.screen()).toContain('Back to the table');
    x.friendSays(2);
    x.pass(1500);
    expect(x.screen()).toContain('Good game!');
    // Enter picks from the quick chat; it does not close the card under it.
    t.input.emit(key('/'));
    x.pass(100);
    t.input.emit(key('3'));
    x.pass(300);
    t.input.emit(key('/'));
    x.pass(700);
    t.input.emit(key('enter'));
    x.pass(300);
    expect(x.heard).toEqual([0, 3, 2, 2]);
    expect(x.calls).toEqual([]);
    expect(x.screen()).toContain('Back to the table');
    t.input.emit(key('enter'));
    await t.tick();
    expect(x.calls).toEqual(['left']);
  });

  // Against a bot the game waits under the quick chat. Here that hid the friend's move while this player's clock ran.
  it('goes on under an open quick chat: the friend moves, gives up, and it is seen at once', async () => {
    const t = await setup({ talk: () => true, duck: () => ({ stage: 'duckling', breed: 'pekin' }), size: { width: 120, height: 36 } });
    const x = match(t, 0, true, false);
    t.host.offerMatch(x.offer());
    t.host.placed(rect(0, 0, 120, 36), false);
    x.pass(200);
    t.input.emit(key('5'));
    x.pass(600);
    t.input.emit(key('/'));
    x.pass(100);
    expect(x.screen()).toContain('Good game!');
    x.friend.input({ kind: 'place', cell: 0 } as never);
    x.pass(600);
    expect((x.mine.state as { board: number[] }).board[0]).toBe(1);
    x.m.links[1]!.forfeit();
    x.pass(3000);
    expect(x.screen()).toContain('Good game!');
    expect(x.screen()).toContain('Back to the table');
  });

  it('a friend with an older Sudocade has no duck and no quick chat; the match is as it was', async () => {
    const t = await setup({ talk: () => true, duck: () => ({ stage: 'duckling', breed: 'pekin' }), size: { width: 120, height: 36 } });
    const x = match(t, 0, false, true);
    t.host.offerMatch(x.offer());
    t.host.placed(rect(0, 0, 120, 36), false);
    x.pass(200);
    t.input.emit(key('/'));
    x.pass(200);
    expect(x.screen()).not.toContain('Good game!');
    for (const k of ['e', '4', 'enter']) t.input.emit(key(k));
    x.pass(600);
    expect((x.friend.state as { moves: unknown[] }).moves.length).toBe(1);
  });

  it('a match that ends while the paused game is being saved for it leaves an empty slot, not a dead game', async () => {
    for (const way of ['offered', 'asked for'] as const) {
      const t = await setup();
      await t.host.launch('walker');
      t.host.placed(AREA, false);
      t.clock.advance(200);
      if (way === 'offered') t.bus.command({ type: 'game.pause' });
      const x = match(t);
      expect(t.host.offerMatch(x.offer())).toBe(way === 'offered' ? undefined : 'Walker');
      if (way === 'asked for') t.bus.command({ type: 'game.match' });
      x.m.links[0]!.forfeit();
      for (let i = 0; i < 200 && t.host.slot().status !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5));
      expect(t.host.slot(), way).toEqual({ status: 'idle', last: 'walker' });
      // It goes on from its save.
      expect(await t.host.launch('walker')).toMatchObject({ ok: true, started: true });
      t.host.placed(AREA, false);
      expect(t.host.session(), way).toBeDefined();
    }
  });

  it('a match that begins while a local game is being quit opens once its save is written', async () => {
    const t = await setup();
    await t.host.launch('walker');
    t.host.placed(AREA, false);
    t.clock.advance(200);
    t.bus.command({ type: 'game.quit', save: true });
    const x = match(t);
    expect(t.host.offerMatch(x.offer())).toBeUndefined();
    await inSlot(t);
    expect(t.library.shelfContext().continue).toEqual(['walker']);
  });

  it('giving up before the match is on screen gives the match up, and leaves the save of the same game alone', async () => {
    const t = await setup({ extra: [findHubGame('tic-tac-toe')!] });
    await t.host.launch('tic-tac-toe');
    t.host.placed(rect(0, 0, 80, 24), false);
    t.clock.advance(200);
    t.input.emit(key('5'));
    t.clock.advance(400);
    t.bus.command({ type: 'game.quit', save: true });
    for (let i = 0; i < 200 && t.host.slot().status !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5));
    expect(t.library.shelfContext().continue).toEqual(['tic-tac-toe']);
    // The window is too small for the game: the match waits for its place.
    const x = match(t, 1);
    t.host.offerMatch(x.offer());
    t.bus.command({ type: 'game.quit', save: false });
    expect(x.calls).toEqual(['gave up']);
    x.pass(500);
    await t.tick();
    expect(x.m.links[0]!.ended).toMatchObject({ reason: 'forfeit', seat: 1 });
    expect(t.host.slot()).toEqual({ status: 'idle', last: 'tic-tac-toe' });
    expect(t.library.shelfContext().continue).toEqual(['tic-tac-toe']);
  });

  it('a match that ends while the player looks at something else leaves the slot; the table says how', async () => {
    const t = await setup();
    const x = match(t);
    t.host.offerMatch(x.offer());
    t.host.placed(rect(0, 0, 80, 24), false);
    x.pass(200);
    t.host.placed(undefined, false);
    x.m.links[1]!.forfeit();
    x.pass(500);
    await t.tick();
    expect(t.host.slot().status).toBe('idle');
    expect(t.host.canSuspend()).toBe(true);
  });
});

describe('the game host: the opponent talks', () => {
  /** Tic-Tac-Toe that keeps what it was handed to draw. */
  function watched() {
    const drawn: RenderCtx['talk'][] = [];
    const own: RenderCtx['me'][] = [];
    const game = {
      ...ticTacToe,
      render: (state: never, view: never, ctx: RenderCtx) => {
        drawn.push(ctx.talk);
        own.push(ctx.me);
        ticTacToe.render(state, view, ctx);
      },
    } as unknown as AnyGameModule;
    const entry = engineHubEntry({ meta: ticTacToe.meta, load: async () => game }, { controls: '1-9' });
    return { entry, game, last: () => drawn.at(-1), me: () => own.at(-1) };
  }

  it('against the bot, for as long as the setting is on', async () => {
    let on = true;
    const w = watched();
    const t = await setup({ extra: [w.entry], talk: () => on });
    await t.host.launch('tic-tac-toe');
    t.host.placed(rect(0, 0, 80, 24), false);
    t.clock.advance(3000);
    expect(w.last()).toMatchObject({ seat: 1, name: 'Bot', who: 'local', mood: 'greet' });
    expect(w.last()!.text).not.toBe('');
    // Switched off while the match goes on.
    on = false;
    t.input.emit(key('5'));
    t.clock.advance(3000);
    // Silent: its picture stays where it was, across from the player's duck.
    expect(w.last()).toMatchObject({ seat: 1, text: '' });
    on = true;
    t.input.emit(key('9'));
    t.clock.advance(3000);
    expect(w.last()!.text).not.toBe('');
  });

  it("seats the player's duck across from the bot, and the quick chat makes it talk", async () => {
    const w = watched();
    const t = await setup({ extra: [w.entry], talk: () => true, duck: () => ({ stage: 'grown', breed: 'mallard' }) });
    await t.host.launch('tic-tac-toe');
    t.host.placed(rect(0, 0, 80, 24), false);
    t.clock.advance(3000);
    expect(w.me()).toMatchObject({ seat: 0, name: 'You', duck: { stage: 'grown', breed: 'mallard' }, text: '', key: '/' });
  });

  it('a view with no room for the quick chat has none: no key shown, and `/` stops nothing', async () => {
    const w = watched();
    const t = await setup({ extra: [w.entry], talk: () => true, duck: () => ({ stage: 'grown', breed: 'mallard' }) });
    await t.host.launch('tic-tac-toe');
    t.host.placed(rect(0, 0, 80, 24), false);
    t.clock.advance(1000);
    expect(w.me()).toMatchObject({ key: '/' });
    // Open, and then the window gets narrow: the card goes, and the game does not wait for it.
    t.input.emit(key('/'));
    t.clock.advance(100);
    expect(t.root.toText()).toContain('Good game!');
    t.host.placed(rect(0, 0, 30, 12), false);
    t.clock.advance(500);
    expect(t.root.toText().split('\n').slice(0, 12).map((l) => l.slice(0, 30)).join('\n')).not.toContain('Good game!');
    expect(w.me()).toMatchObject({ duck: { stage: 'grown' } });
    expect(w.me()).not.toHaveProperty('key');
    t.input.emit(key('/'));
    t.input.emit(key('5'));
    t.clock.advance(500);
    expect((t.host.session()!.state as { board: number[] }).board[4]).toBe(0);
  });

  it("puts a provider's own words in the bubble with its move", async () => {
    const w = watched();
    let say: ((text: string) => void) | undefined;
    const seats = [{ kind: 'local', name: 'You' }, { kind: 'provider', name: 'Claude', provider: 'claude' }] as const;
    const t = await setup({ extra: [w.entry], talk: () => true, seating: (_id, module) => ({ module, mode: 'vs-ai', seats, end: () => undefined, onSay: (listener) => void (say = listener) }) });
    await t.host.launch('tic-tac-toe');
    t.host.placed(rect(0, 0, 80, 24), false);
    t.clock.advance(3000);
    t.input.emit(key('5'));
    t.clock.advance(100);
    // The driver hands the words over as it plays the move; they wait for the move to be on the board.
    say!('My corner. I licked it.');
    expect(w.last()!.text).not.toContain('licked');
    t.clock.advance(3000);
    expect(w.last()).toMatchObject({ who: 'claude', name: 'Claude', text: 'My corner. I licked it.' });
  });

  it('never against another person, whatever the setting says', async () => {
    const w = watched();
    const seats = [{ kind: 'local', name: 'You' }, { kind: 'remote', name: 'Sam' }] as const;
    const t = await setup({ extra: [w.entry], talk: () => true, seating: (_id, module) => ({ module, mode: 'lan', seats, end: () => undefined }) });
    await t.host.launch('tic-tac-toe');
    t.host.placed(rect(0, 0, 80, 24), false);
    t.clock.advance(3000);
    expect(w.last()).toBeUndefined();
  });
});

describe('resultSummary', () => {
  it('says how a match ended from the local player’s side', () => {
    expect(resultSummary('Snake', { type: 'result', outcome: 'complete', scores: [1234] }, 0)).toBe('Snake: 1 234');
    expect(resultSummary('Tic-Tac-Toe', { type: 'result', outcome: 'win' }, 0)).toBe('Tic-Tac-Toe: you won');
    expect(resultSummary('Chess', { type: 'result', outcome: 'draw' }, 0)).toBe('Chess: a draw');
    expect(resultSummary('Chess', { type: 'result', outcome: 'loss' }, 0)).toBe('Chess: you lost');
    expect(resultSummary('Chess', { type: 'result', outcome: 'abandoned' }, 0)).toBe('Chess: abandoned');
  });

  it('reads a neutral versus win by the other seat as a loss (the bot won Tic-Tac-Toe)', () => {
    // Tic-Tac-Toe reports each round as outcome 'win' plus the winning seat (module-state.ts).
    expect(resultSummary('Tic-Tac-Toe', { type: 'result', outcome: 'win', winner: 1 }, 0)).toBe('Tic-Tac-Toe: you lost');
    expect(resultSummary('Tic-Tac-Toe', { type: 'result', outcome: 'win', winner: 0 }, 0)).toBe('Tic-Tac-Toe: you won');
    expect(resultSummary('Tic-Tac-Toe', { type: 'result', outcome: 'win', winner: 0 }, 1)).toBe('Tic-Tac-Toe: you lost');
  });
});
