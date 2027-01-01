import { describe, expect, it } from 'vitest';
import type { DecodedEvent, GameModule } from '../contracts/index.js';
import { FRAME_BUDGETS, defineGame, rgb } from '../contracts/index.js';
import { key, mouse } from '../game/testing/fakes.js';
import { walker, type WalkerInput, type WalkerState } from '../game/testing/toy-games.js';
import { createDecoder } from '../input/index.js';
import type { CellFrameStats } from '../render/index.js';
import { PERSONAS, createRig, settle, type TerminalPersona, type TestRig } from '../term/testkit.js';
import { SIDEBAR_STRIP_COLS, playLayout } from './layout.js';
import { APP_KEYMAP, playGame, quantizerFor, randomSeed, routeAppEvent, rungChanges, signalExitCode, type PlayGameOptions, type PlayHandle, type PlayOutcome } from './play.js';
import { headlessBenchCaps } from './bench.js';

/** Legacy key bytes, as Terminal.app sends them. */
const F2 = '\x1bOQ';
const CTRL_C = '\x03';
const FOCUS_OUT = '\x1b[O';

interface Running {
  readonly rig: TestRig;
  readonly done: Promise<PlayOutcome>;
  readonly frames: CellFrameStats[];
  handle(): PlayHandle;
  /** Lets replies and frames happen: settles microtasks and moves the clock in small steps. */
  run(ms: number): Promise<void>;
}

async function start(
  persona: TerminalPersona = PERSONAS.appleTerminal,
  options: Partial<PlayGameOptions> & { readonly size?: { width: number; height: number }; readonly tty?: boolean } = {},
): Promise<Running> {
  const rig = createRig(persona, { size: options.size ?? { width: 100, height: 30 }, ...(options.tty === false ? { isTTY: false } : {}) });
  const frames: CellFrameStats[] = [];
  let handle: PlayHandle | undefined;
  const done = playGame({
    game: walker as GameModule<unknown, unknown>,
    io: rig.io,
    clock: rig.clock,
    cache: null,
    process: rig.process,
    decoder: createDecoder(),
    writer: 'inline',
    sink: (bytes) => rig.io.write(bytes),
    seed: 1,
    onStart: (h) => (handle = h),
    onFrame: (s) => frames.push(s),
    ...options,
  });
  let finished = false;
  void done.then(() => (finished = true));
  const run = async (ms: number): Promise<void> => {
    for (let t = 0; t < ms; t += 10) {
      await settle(20);
      rig.clock.advance(10);
    }
    await settle(20);
  };
  // Probe, enter and the first frames.
  for (let i = 0; i < 50 && handle === undefined && !finished; i++) await run(10);
  return {
    rig,
    done,
    frames,
    handle: () => {
      if (handle === undefined) throw new Error('the game did not start');
      return handle;
    },
    run,
  };
}

describe('playGame', () => {
  it('refuses to run without a terminal, writing nothing', async () => {
    const p = await start(PERSONAS.appleTerminal, { tty: false });
    const outcome = await p.done;
    expect(outcome).toMatchObject({ exitCode: 1, refused: 'not-a-terminal' });
    expect(outcome.message).toContain('interactive terminal');
    expect(p.rig.terminal.received).toBe('');
  });

  it('refuses a game the terminal tier cannot play, leaving the screen untouched', async () => {
    const tierA = defineGame<WalkerState, WalkerInput>({ ...walker, meta: { ...walker.meta, minTier: 'A' } });
    const p = await start(PERSONAS.appleTerminal, { game: tierA as GameModule<unknown, unknown> });
    const outcome = await p.done;
    expect(outcome).toMatchObject({ exitCode: 1, refused: 'tier' });
    expect(outcome.message).toContain('tier A');
    expect(outcome.message).toContain('sudocade doctor');
    expect(p.rig.terminal.screen).toBe('main');
    expect(p.rig.terminal.pristine).toBe(true);
  });

  it('does not refuse on provisional caps: a slow first probe still gets to play (regression)', async () => {
    // The review's lock-out: a first probe slower than the 250 ms timeout derived Tier D. The game
    // must wait for the late replies (bounded) and re-check instead of refusing on the timeout.
    const tierA = defineGame<WalkerState, WalkerInput>({ ...walker, meta: { ...walker.meta, minTier: 'A' } });
    const rig = createRig(PERSONAS.ghostty, { size: { width: 100, height: 30 } });
    rig.terminal.hold = true;
    let handle: PlayHandle | undefined;
    const done = playGame({ game: tierA as GameModule<unknown, unknown>, io: rig.io, clock: rig.clock, cache: null, process: rig.process, decoder: createDecoder(), writer: 'inline', sink: (b) => rig.io.write(b), seed: 1, onStart: (h) => (handle = h) });
    await settle(20);
    rig.clock.advance(250);
    await settle(20);
    rig.clock.advance(150);
    await settle(20);
    rig.terminal.release();
    for (let i = 0; i < 20 && handle === undefined; i++) {
      await settle(20);
      rig.clock.advance(10);
    }
    expect(handle?.term.caps.tier).toBe('A');
    rig.io.input('\x1b[99;5u');
    for (let i = 0; i < 20; i++) {
      await settle(20);
      rig.clock.advance(10);
    }
    const outcome = await done;
    expect(outcome.refused).toBeUndefined();
    expect(rig.terminal.pristine).toBe(true);
  });

  it('refuses only after the replies in flight landed, so none echo into the shell', async () => {
    const tierA = defineGame<WalkerState, WalkerInput>({ ...walker, meta: { ...walker.meta, minTier: 'A' } });
    const rig = createRig(PERSONAS.appleTerminal, { size: { width: 100, height: 30 } });
    const done = playGame({ game: tierA as GameModule<unknown, unknown>, io: rig.io, clock: rig.clock, cache: null, process: rig.process, decoder: createDecoder(), writer: 'inline', seed: 1 });
    for (let i = 0; i < 10; i++) {
      await settle(20);
      rig.clock.advance(10);
    }
    const outcome = await done;
    expect(outcome.refused).toBe('tier');
    expect(rig.io.raw).toBe(false);
    expect(rig.io.dataListeners).toBe(0);
  });

  it('asks the terminal for the mouse, and for nothing of it when the player switched it off', async () => {
    for (const [mouse, tracking] of [[true, 1002], [false, 0]] as const) {
      const p = await start(PERSONAS.ghostty, { mouse });
      p.handle();
      expect(p.rig.terminal.mouseTracking).toBe(tracking);
      p.rig.io.input('\x1b[99;5u');
      await p.run(300);
      expect((await p.done).exitCode).toBe(0);
    }
  });

  it('runs the game beside the sidebar strip, presents frames and quits on Ctrl+C with the terminal restored', async () => {
    const p = await start();
    await p.run(200);
    const h = p.handle();
    expect(p.rig.terminal.screen).toBe('alt');
    // O4: the collapsed sidebar is a strip that stays visible during play.
    expect(h.layout().sidebarMode).toBe('strip');
    // The bottom row is the hint bar.
    expect(h.session.viewport).toEqual({ x: 0, y: 0, width: 100 - SIDEBAR_STRIP_COLS, height: 29 });
    expect(p.frames.filter((f) => !f.skipped).length).toBeGreaterThan(1);
    expect(h.root().rowText(1)).toContain(`solo p0 ${100 - SIDEBAR_STRIP_COLS}x29`);
    // The hint bar: the game's keys, then F2 and the host's pause (regression: no keys were shown).
    expect(h.root().rowText(29)).toMatch(/^\s+Space\s+Jump.*F2\s+Sessions.*Esc\s+Pause/);
    p.rig.io.input(CTRL_C);
    await p.run(50);
    const outcome = await p.done;
    expect(outcome.exitCode).toBe(0);
    expect(outcome.end?.reason).toBe('quit');
    expect(outcome.totals?.frames).toBeGreaterThan(1);
    expect(p.rig.terminal.pristine).toBe(true);
    expect(p.rig.process.totalListeners).toBe(0);
  });

  it('the hint bar names the keys of the screen that is open, then those of play', async () => {
    const setup = [{ action: walker.keymap!.actions[0]!.id, label: 'Start' }];
    let open = true;
    const game = defineGame<WalkerState, WalkerInput>({ ...walker, screenKeys: () => (open ? setup : undefined) });
    const p = await start(PERSONAS.appleTerminal, { game: game as GameModule<unknown, unknown> });
    await p.run(100);
    const h = p.handle();
    expect(h.root().rowText(29)).toMatch(/^\s+\S+\s+Start\s.*Esc\s+Pause/);
    expect(h.root().rowText(29)).not.toContain('Jump');
    open = false;
    p.rig.io.input('d');
    await p.run(200);
    expect(h.root().rowText(29)).toMatch(/^\s+Space\s+Jump/);
    expect(h.root().rowText(29)).not.toContain('Start');
    p.rig.io.input(CTRL_C);
    await p.done;
  });

  it('toggles the sessions sidebar with F2, moving the game viewport', async () => {
    const p = await start();
    await p.run(100);
    const h = p.handle();
    p.rig.io.input(F2);
    await p.run(100);
    expect(h.layout().sidebarMode).toBe('panel');
    expect(h.session.viewport.width).toBe(100 - h.layout().sidebar!.width);
    expect(h.root().toText()).toContain('Sessions');
    expect(h.root().rowText(1)).toContain(`solo p0 ${h.session.viewport.width}x29`);
    p.rig.io.input(F2);
    await p.run(100);
    expect(h.layout().sidebarMode).toBe('strip');
    expect(h.session.viewport.width).toBe(100 - SIDEBAR_STRIP_COLS);
    // Only the hint bar's F2 chip still names it: the panel is gone.
    expect(h.root().toText().split('\n').slice(0, 29).join('\n')).not.toContain('Sessions');
    p.rig.io.input(CTRL_C);
    expect((await p.done).exitCode).toBe(0);
  });

  it('starts with the sidebar open when asked', async () => {
    const p = await start(PERSONAS.appleTerminal, { sidebar: 'expanded' });
    await p.run(50);
    expect(p.handle().layout().sidebarMode).toBe('panel');
    p.handle().session.quit();
    await p.done;
  });

  it('follows window resizes: root, presenter and viewport', async () => {
    const p = await start(PERSONAS.appleTerminal, { sidebar: 'expanded' });
    await p.run(100);
    const h = p.handle();
    p.rig.io.resize({ width: 30, height: 12 });
    await p.run(100);
    expect(h.root().width).toBe(30);
    expect(h.root().height).toBe(12);
    // 30 columns cannot spare a full panel beside a 20-column game: the thin strip.
    expect(h.layout().sidebarMode).toBe('strip');
    expect(h.session.viewport).toEqual({ x: 0, y: 0, width: 27, height: 11 });
    expect(walkerState(h).log).toContain('viewport:27x11');
    p.rig.io.resize({ width: 15, height: 5 });
    await p.run(100);
    expect(h.session.pausedBy.has('too-small')).toBe(true);
    expect(h.root().toText()).toContain('Needs 20x6');
    h.session.quit();
    expect((await p.done).exitCode).toBe(0);
    expect(p.rig.terminal.pristine).toBe(true);
  });

  it('pauses and opens the menu when the terminal loses focus', async () => {
    const p = await start();
    await p.run(100);
    const h = p.handle();
    p.rig.io.input(FOCUS_OUT);
    await p.run(100);
    expect(h.session.pausedBy.has('focus')).toBe(true);
    expect(h.session.menuOpen).toBe(true);
    h.session.quit();
    await p.done;
  });

  // CR-07 / SH-16: the pause menu picks a row on a 'click', but a terminal only reports presses and
  // releases, and the standalone runner sent the game nothing else: the rows could not be picked
  // with the mouse (the hub's router synthesised the click, `sudocade play` did not).
  it('a click on a pause-menu row picks it: Resume resumes, Quit quits', async () => {
    const p = await start();
    await p.run(100);
    const h = p.handle();
    const sgr = (down: boolean, x: number, y: number): string => `\x1b[<0;${x + 1};${y + 1}${down ? 'M' : 'm'}`;
    const rowOf = (label: string): { x: number; y: number } => {
      const lines = h.root().toText().split('\n');
      const y = lines.findIndex((line) => line.includes(label));
      expect(y, `the pause menu shows ${label}`).toBeGreaterThanOrEqual(0);
      return { x: lines[y]!.indexOf(label), y };
    };
    p.rig.io.input('\x1b');
    await p.run(200);
    expect(h.session.menuOpen).toBe(true);

    // A press on a row whose release lands elsewhere is no click: the menu stays.
    const resume = rowOf('Resume');
    p.rig.io.input(sgr(true, resume.x, resume.y) + sgr(false, resume.x + 30, resume.y + 5));
    await p.run(100);
    expect(h.session.menuOpen).toBe(true);

    p.rig.io.input(sgr(true, resume.x, resume.y) + sgr(false, resume.x, resume.y));
    await p.run(100);
    expect(h.session.menuOpen).toBe(false);
    expect(h.session.pausedBy.size).toBe(0);

    p.rig.io.input('\x1b');
    await p.run(200);
    expect(h.session.menuOpen).toBe(true);
    const quit = rowOf('Quit');
    p.rig.io.input(sgr(true, quit.x, quit.y) + sgr(false, quit.x, quit.y));
    await p.run(100);
    const outcome = await p.done;
    expect(outcome.exitCode).toBe(0);
    expect(outcome.end?.reason).toBe('quit');
    expect(p.rig.terminal.pristine).toBe(true);
  });

  // GM-14: `playGame` had no way to choose how well the bot seats play (dev-play.ts overrode the
  // module's bot instead).
  it('seats bots at botLevel (default normal; attract stays hard)', async () => {
    const seen: unknown[] = [];
    const versus = defineGame<WalkerState, WalkerInput>({
      ...walker,
      meta: { ...walker.meta, players: { min: 2, max: 2 }, modes: ['vs-ai'] },
      init: (seed, opts) => {
        seen.push(opts.seats);
        return walker.init(seed, opts);
      },
    });
    for (const options of [{}, { botLevel: 'hard' as const }, { botLevel: 'easy' as const }, { attract: true, botLevel: 'easy' as const }]) {
      const p = await start(PERSONAS.appleTerminal, { game: versus as GameModule<unknown, unknown>, ...options });
      await p.run(50);
      p.handle().session.quit();
      await p.done;
    }
    expect(seen).toEqual([
      [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Bot', level: 'easy' }],
      [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Bot', level: 'hard' }],
      [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Bot', level: 'easy' }],
      [{ kind: 'bot', name: 'Bot', level: 'hard' }, { kind: 'bot', name: 'Bot', level: 'hard' }],
    ]);
  });

  it('exits 128+n after a signal, with the terminal restored first', async () => {
    const heard: string[] = [];
    const p = await start(PERSONAS.appleTerminal, { onSignal: (s) => heard.push(s) });
    await p.run(100);
    p.rig.process.emit('SIGTERM');
    // restore() ran inside the handler, before anything else.
    expect(p.rig.terminal.pristine).toBe(true);
    const outcome = await p.done;
    expect(outcome).toMatchObject({ exitCode: 143, signal: 'SIGTERM' });
    expect(outcome.end?.reason).toBe('stopped');
    expect(heard).toEqual(['SIGTERM']);
    expect(p.rig.process.kills).toEqual([]);
  });

  it('stops after durationMs (the bench) with bots flying', async () => {
    const p = await start(PERSONAS.appleTerminal, { attract: true, durationMs: 300, fps: 30 });
    await p.run(400);
    const outcome = await p.done;
    expect(outcome).toMatchObject({ exitCode: 0 });
    expect(outcome.end?.reason).toBe('stopped');
    const presented = p.frames.filter((f) => !f.skipped).length;
    expect(presented).toBeGreaterThanOrEqual(5);
    expect(presented).toBeLessThanOrEqual(12);
    expect(p.rig.terminal.pristine).toBe(true);
  });

  it('reports a game that throws as exit code 1, after restoring', async () => {
    const broken = defineGame<WalkerState, WalkerInput>({
      ...walker,
      render() {
        throw new Error('boom');
      },
    });
    const p = await start(PERSONAS.appleTerminal, { game: broken as GameModule<unknown, unknown> });
    await p.run(100);
    const outcome = await p.done;
    expect(outcome.exitCode).toBe(1);
    expect(outcome.message).toContain('boom');
    expect(p.rig.terminal.pristine).toBe(true);
  });

  // O5: a game that repaints its whole picture needs about 9 bytes a cell, so in a large window one
  // such frame was over the budget's bytes per frame. `sudocade play` sets the frame cap like the hub.
  it('holds every frame to the budget’s byte target in a large window: a whole-picture change goes out in parts', async () => {
    /** A game that paints every cell in colours of its own, and the whole picture anew twice a second. */
    const loud = defineGame<WalkerState, WalkerInput>({
      ...walker,
      render(state, view) {
        const shade = Math.floor(state.ticks / 30) * 37;
        for (let y = 0; y < view.height; y++) {
          for (let x = 0; x < view.width; x++) view.set(x, y, '▀', { fg: rgb((x * 3 + shade) & 0xff, (y * 5 + shade) & 0xff, 160), bg: rgb((x + y + shade) & 0xff, 90, (x * 2) & 0xff) });
        }
      },
    });
    const p = await start(PERSONAS.ghostty, { game: loud as GameModule<unknown, unknown>, size: { width: 200, height: 60 }, fps: 30 });
    await p.run(2500);
    const budget = p.handle().term.caps.budget;
    expect(budget.bytesPerFrame).toBe(FRAME_BUDGETS.gpu.bytesPerFrame);
    const sent = p.frames.filter((f) => !f.skipped && f.bytes > 0);
    const cut = sent.filter((f) => (f.deferredRows ?? 0) > 0);
    // The picture is about 200×59 cells at 30 to 40 bytes each: several times the budget.
    // The picture is about 200×59 cells at 30 to 40 bytes each, several times the budget: each change
    // is one frame of the game held to the cap, and the rest in frames the presenter sends itself as
    // the terminal answers.
    expect(cut.length, 'frames held to the cap').toBeGreaterThanOrEqual(2);
    const totals = p.handle().presenter.totals;
    expect(totals.deferred).toBeGreaterThan(cut.length * 3);
    expect(totals.frames).toBeGreaterThan(sent.length + cut.length * 3);
    // On the wire: the first frame after entering is a full repaint (never cut: nothing is on screen
    // yet); every frame after it is within the budget's bytes per frame.
    const wire = p.rig.terminal.received
      .split('\x1b[?2026h')
      .slice(1)
      .map((part) => Buffer.byteLength(part.split('\x1b[?2026l')[0]!) + 16);
    const full = wire.findIndex((bytes) => bytes > budget.bytesPerFrame * 3);
    expect(full, 'the full repaint on entering').toBeGreaterThanOrEqual(0);
    const after = wire.slice(full + 1);
    expect(after.length).toBe(totals.frames - 1);
    expect(Math.max(...after), 'the largest frame after the first').toBeLessThanOrEqual(budget.bytesPerFrame);
    expect(Math.max(...after), 'frames reach the cap').toBeGreaterThan(budget.bytesPerFrame * 0.9);
    p.handle().session.quit();
    expect((await p.done).exitCode).toBe(0);
    expect(p.rig.terminal.pristine).toBe(true);
  });

  it('runs on a Tier A terminal too (kitty keyboard, sync output)', async () => {
    const p = await start(PERSONAS.ghostty);
    await p.run(200);
    expect(p.handle().term.caps.tier).toBe('A');
    expect(p.rig.terminal.received).toContain('\x1b[?2026h');
    p.handle().session.quit();
    expect((await p.done).exitCode).toBe(0);
    expect(p.rig.terminal.pristine).toBe(true);
  });
});

function walkerState(h: PlayHandle): WalkerState {
  return h.session.state as WalkerState;
}

describe('routeAppEvent', () => {
  const open = playLayout({ width: 100, height: 30 }, 'expanded', { width: 20, height: 6 });
  const closed = playLayout({ width: 100, height: 30 }, 'collapsed', { width: 20, height: 6 });
  const resize: DecodedEvent = { type: 'resize', cols: 80, rows: 24, time: 0 };

  it('keeps F2 for the app in every phase', () => {
    expect(routeAppEvent(key('f2'), closed)).toBe('toggle-sidebar');
    expect(routeAppEvent(key('f2', { action: 'repeat' }), closed)).toBe('drop');
    expect(routeAppEvent(key('f2', { action: 'release' }), closed)).toBe('drop');
  });

  it('forwards other keys, and F2 with modifiers', () => {
    expect(routeAppEvent(key('space'), open)).toBe('forward');
    expect(routeAppEvent(key('f2', { mods: 1 }), open)).toBe('forward');
  });

  it('drops presses on the sidebar but not releases', () => {
    const x = open.sidebar!.x + 1;
    expect(routeAppEvent(mouse('down', x, 3), open)).toBe('drop');
    expect(routeAppEvent(mouse('wheel', x, 3), open)).toBe('drop');
    expect(routeAppEvent(mouse('up', x, 3), open)).toBe('forward');
    expect(routeAppEvent(mouse('down', 2, 3), open)).toBe('forward');
    expect(routeAppEvent(mouse('down', x, 3), closed)).toBe('forward');
  });

  it('handles resizes itself first', () => {
    expect(routeAppEvent(resize, open)).toBe('resize');
  });

  it('binds F2 in a keymap with a labelled action', () => {
    expect(APP_KEYMAP.actions.map((a) => a.id)).toEqual(['app.sidebar']);
  });
});

describe('helpers', () => {
  it('maps signals to shell exit codes', () => {
    expect(signalExitCode('SIGINT')).toBe(130);
    expect(signalExitCode('SIGTERM')).toBe(143);
    expect(signalExitCode('SIGHUP')).toBe(129);
    expect(signalExitCode('SIGQUIT')).toBe(131);
  });

  it('makes 32-bit seeds', () => {
    for (let i = 0; i < 20; i++) {
      const s = randomSeed();
      expect(Number.isInteger(s) && s >= 0 && s <= 0xffffffff).toBe(true);
    }
  });

  it('quantizes for the rung, else the terminal depth', () => {
    const caps = headlessBenchCaps('darwin');
    expect(quantizerFor(caps, undefined).depth).toBe(caps.colorDepth);
    expect(quantizerFor(caps, { colorDepth: '256', rgbBits: 8 }).depth).toBe('256');
  });
});

describe('rungChanges (review: every ladder move repainted everything)', () => {
  const base = { fps: 30, pixelMode: 'octant', colorDepth: 'truecolor', rgbBits: 8 } as const;
  it('an fps-only move changes neither the pixel mode nor the colours', () => {
    expect(rungChanges(base, { ...base, fps: 20 })).toEqual({ pixelMode: false, colors: false });
  });
  it('a pixel step changes only the pixel mode, a colour step only the colours', () => {
    expect(rungChanges(base, { ...base, pixelMode: 'sextant' })).toEqual({ pixelMode: true, colors: false });
    expect(rungChanges(base, { ...base, rgbBits: 5 })).toEqual({ pixelMode: false, colors: true });
    expect(rungChanges(base, { ...base, colorDepth: '256' })).toEqual({ pixelMode: false, colors: true });
  });
  it('the first rung sets both', () => {
    expect(rungChanges(undefined, base)).toEqual({ pixelMode: true, colors: true });
  });
});
