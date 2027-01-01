// The real composition root, in process: `runHubMain` on a scripted terminal (the engine's
// FakeTerminal answers probes and frame fences like Ghostty), a fake process, fake windows and a
// temporary home. Everything in between is the real thing: session, display, shell, game host,
// preview, session registry, alert dispatcher, IPC server. Each test names the revert it catches.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CommandContext } from '../commands/io.js';
import type { HubArgs } from '../commands/router.js';
import { HeadlessScreen, type ScreenSnapshot } from '../engine/testing/screen.js';
import { FakeProcess, FakeTermIO, FakeTerminal, PERSONAS } from '../engine/term/testkit.js';
import type { ClassicChild, ClassicDeps } from './classic/index.js';
import type { CommandResult, CommandRunner, JumpResult, SessionRecord, SessionSourceContext } from './contracts/index.js';
import { createFakeWindowRunner, type FakeRunnerEntry } from './fake-runner.js';
import { currentUid, pathsFor } from './home/index.js';
import { RAISE_PRUNE_INTERVAL_MS, runHubMain, type HubParts } from './main.js';
import { createHubRegistries } from './registries.js';

const REPO_MAIN = fileURLToPath(new URL('../main.ts', import.meta.url));

/** The bar at the top of Home. */
const HOME = 'Next tab';
/** The search field, open. */
const SEARCH = 'Find a game, a session, a screen';
/** The Settings page: its first and last topics. */
const SETTINGS = /Look[\s\S]*About/;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Polls until `check` holds (the hub runs on real timers). */
async function until(check: () => boolean, what: string, timeoutMs = 8000): Promise<void> {
  const end = performance.now() + timeoutMs;
  while (!check()) {
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

/** A classic child the test ends by hand. */
function fakeClassic() {
  const spawned: { argv: readonly string[]; exit: (code?: number) => void; killed: string[] }[] = [];
  const stdin = { pauses: 0, resumes: 0 };
  const deps: ClassicDeps = {
    spawn: (argv) => {
      let finish: (r: { code: number | null; signal: string | null }) => void = () => undefined;
      const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => (finish = resolve));
      const killed: string[] = [];
      const child: ClassicChild = {
        exited,
        stderrTail: () => '',
        kill: (signal) => {
          killed.push(signal ?? 'SIGTERM');
          if (signal !== 'SIGCONT') finish({ code: null, signal: signal ?? 'SIGTERM' });
        },
      };
      spawned.push({ argv, exit: (code = 0) => finish({ code, signal: null }), killed });
      return child;
    },
    signals: { hold: () => () => undefined },
    onHubExit: () => () => undefined,
    teardown: '',
  };
  return { deps, stdin: { pause: () => void stdin.pauses++, resume: () => void stdin.resumes++ }, spawned, counts: stdin };
}

interface Hub {
  readonly parts: HubParts;
  readonly io: FakeTermIO;
  readonly terminal: FakeTerminal;
  readonly proc: FakeProcess;
  readonly errors: string[];
  readonly runs: FakeRunnerEntry[];
  readonly classic: ReturnType<typeof fakeClassic>;
  readonly paths: ReturnType<typeof pathsFor>;
  /** Reports a session record as a plug-in source would. */
  emit(record: SessionRecord): void;
  /** Types bytes on the terminal (keys, focus reports). */
  type(bytes: string): void;
  /** Taps a key in the encoding the hub asked for (kitty CSI u once it pushed flags). */
  key(name: 'esc' | 'ctrl+k' | 'enter' | string): void;
  /** The screen as a terminal would show it now (xterm headless over everything written). */
  screen(): Promise<ScreenSnapshot>;
  /** Waits until the screen shows `text`. */
  shows(text: string | RegExp, timeoutMs?: number): Promise<ScreenSnapshot>;
  /** Clicks the first cell of `text`. */
  click(text: string): Promise<void>;
  /** Everything written to the terminal since the last call. */
  written(): string;
  /** Quits through the shell's own command and waits for the exit code. */
  quit(): Promise<number>;
  readonly done: Promise<number>;
}

let hubs: Hub[] = [];
let dirs: string[] = [];
afterEach(async () => {
  for (const hub of hubs) await hub.quit().catch(() => undefined);
  hubs = [];
  vi.useRealTimers();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

interface StartOptions {
  readonly args?: Partial<HubArgs>;
  readonly size?: { width: number; height: number };
  readonly env?: Record<string, string | undefined>;
  readonly platform?: string;
  /** Answers for window commands (default: every command fails, as with SUDOCADE_NO_WINDOWS=1). */
  readonly answer?: (argv: readonly string[]) => Partial<CommandResult> | undefined;
  /** 'no-fence-reply': the terminal answers the probe but never a frame fence (DSR 5n); 'silent': it answers nothing at all. */
  readonly terminal?: 'no-fence-reply' | 'silent';
}

/** A tty whose terminal never answers `CSI 5 n`: the fence query never reaches the scripted terminal. */
class FenceDeafIO extends FakeTermIO {
  fencesDropped = 0;
  override write(bytes: Uint8Array | string): void {
    const text = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes);
    this.fencesDropped += text.split('\x1b[5n').length - 1;
    super.write(text.replaceAll('\x1b[5n', ''));
  }
}

/** A session record as a hook writer reports it. */
function record(agent: 'claude' | 'codex', id: string, state: SessionRecord['state'], extra: Partial<SessionRecord> = {}): SessionRecord {
  const now = Date.now();
  return { v: 1, agent, id, seq: now, state, since: now, cwd: `/work/${id}`, env: { TERM_PROGRAM: 'ghostty', TERM_PROGRAM_VERSION: '1.4.0' }, source: 'hook', ...extra } as SessionRecord;
}

/** Standalone BEL bytes (not the terminator of an OSC string). */
function bells(text: string): number {
  return text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').split('\x07').length - 1;
}

/** Desktop notification sequences (OSC 9, 99 or 777). */
function notices(text: string): string[] {
  return text.match(/\x1b\](?:9|99|777);[^\x07\x1b]*(?:\x07|\x1b\\)/g) ?? [];
}

async function startHub(options: StartOptions = {}): Promise<Hub> {
  const home = mkdtempSync(join(tmpdir(), 'sudocade-compose-'));
  dirs.push(home);
  const platform = options.platform ?? process.platform;
  const env: Record<string, string | undefined> = { ...PERSONAS.ghostty.env, SUDOCADE_HOME: home, HOME: home, SUDOCADE_NO_WINDOWS: '1', SUDOCADE_CLASSIC_IDS: 'block-drop', SUDOCADE_INTRO: '0', PATH: process.env.PATH, ...options.env };
  const terminal = new FakeTerminal(options.terminal === 'silent' ? { ...PERSONAS.silent, env: PERSONAS.ghostty.env } : PERSONAS.ghostty, options.size ?? { width: 120, height: 36 });
  const io = options.terminal === 'no-fence-reply' ? new FenceDeafIO(terminal, { env, platform }) : new FakeTermIO(terminal, { env, platform });
  const proc = new FakeProcess(platform);
  const errors: string[] = [];
  const runs: FakeRunnerEntry[] = [];
  const fake = createFakeWindowRunner({ record: (e) => void runs.push(e) });
  const runner: CommandRunner = {
    ...fake,
    run: async (argv, o) => {
      const scripted = options.answer?.(argv);
      if (scripted === undefined) return fake.run(argv, o);
      runs.push({ at: Date.now(), kind: 'run', argv });
      return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false, ms: 1, ...scripted };
    },
  };
  const registries = createHubRegistries();
  let source: SessionSourceContext | undefined;
  registries.sessionSources.register({
    id: 'test.source',
    label: 'Test source',
    agents: ['claude', 'codex'],
    start: async (ctx) => {
      source = ctx;
      return { refresh: async () => undefined, stop: () => undefined };
    },
  });
  const classic = fakeClassic();
  const uid = currentUid();
  const paths = pathsFor({ env, platform, ...(uid !== undefined ? { uid } : {}) });
  const ctx: CommandContext = { env, platform, cwd: home, self: [process.execPath, REPO_MAIN], version: '9.9.9', io: { out: () => undefined, err: (l) => void errors.push(l) } };
  let composed: (parts: HubParts) => void = () => undefined;
  const ready = new Promise<HubParts>((resolve) => (composed = resolve));
  const done = runHubMain({ window: false, ...options.args } as HubArgs, ctx, { io, runner, writer: 'inline', process: proc, registries, classic: { deps: classic.deps, stdin: classic.stdin }, onComposed: composed });
  const parts = await Promise.race([ready, done.then((code) => Promise.reject(new Error(`the hub exited ${code} before it was composed: ${errors.join(' | ')}`)))]);
  let mark = io.output.length;
  const size = terminal.size;
  const emulator = new HeadlessScreen({ cols: size.width, rows: size.height });
  let fed = 0;
  const screen = async (): Promise<ScreenSnapshot> => {
    const text = io.output.slice(fed);
    fed = io.output.length;
    if (text !== '') await emulator.write(text);
    await emulator.flush();
    return emulator.snapshot();
  };
  const shows = async (text: string | RegExp, timeoutMs = 8000): Promise<ScreenSnapshot> => {
    const end = performance.now() + timeoutMs;
    for (;;) {
      const snap = await screen();
      if (snap.contains(text)) return snap;
      if (performance.now() > end) throw new Error(`the screen never showed ${String(text)}:\n${snap.text()}`);
      await sleep(20);
    }
  };
  const KITTY: Record<string, string> = { esc: '\x1b[27u', 'ctrl+k': '\x1b[107;5u', enter: '\x1b[13u' };
  const LEGACY: Record<string, string> = { esc: '\x1b', 'ctrl+k': '\x0b', enter: '\r' };
  const hub: Hub = {
    screen,
    shows,
    key: (name) => terminal.type((terminal.kittyStacks.alt.length > 0 ? KITTY : LEGACY)[name] ?? name),
    click: async (text) => {
      const at = (await shows(text)).find(text);
      if (at === undefined) throw new Error(`"${text}" is not on screen`);
      terminal.type(`\x1b[<0;${at.x + 1};${at.y + 1}M\x1b[<0;${at.x + 1};${at.y + 1}m`);
    },
    parts,
    io,
    terminal,
    proc,
    errors,
    runs,
    classic,
    paths,
    done,
    emit: (record) => {
      if (source === undefined) throw new Error('the session source was not started');
      source.emit(record);
    },
    type: (bytes) => terminal.type(bytes),
    written: () => {
      const text = io.output.slice(mark);
      mark = io.output.length;
      return text;
    },
    quit: async () => {
      parts.bus.command({ type: 'hub.quit', confirmed: true });
      return done;
    },
  };
  hubs.push(hub);
  return hub;
}

describe.skipIf(process.platform === 'win32')('runHubMain, composed', () => {
  it('starts on a scripted terminal, draws, and quits with the terminal restored (the rig itself)', async () => {
    const hub = await startHub();
    await hub.shows(HOME);
    expect(hub.terminal.screen).toBe('alt');
    expect(await hub.quit()).toBe(0);
    expect(hub.terminal.pristine).toBe(true);
    expect(hub.io.raw).toBe(false);
    expect(hub.errors).toEqual([]);
  }, 30_000);

  it('an achievement is announced once when it happens, pays the duck, and is in its file after the quit', async () => {
    const hub = await startHub();
    const said: string[] = [];
    hub.parts.bus.onNotice((n) => {
      if (n.type === 'achievement.unlocked') said.push(`${n.gameTitle}: ${n.achievement.title}`);
    });
    expect(hub.parts.achievements.credited).toBe(0);
    hub.parts.duck.hatch('Pip', 'mallard');
    expect(said).toEqual(['Sudocade: Out of the Shell']);
    expect(hub.parts.duck.view().totalXp).toBe(10);
    // A game played in the slot is a run of its own in the file.
    hub.parts.bus.command({ type: 'game.launch', gameId: 'cloud-hopper' });
    await until(() => hub.parts.games.session() !== undefined, 'the game to start');
    expect(await hub.quit()).toBe(0);
    const file = JSON.parse(readFileSync(join(hub.paths.store, 'achievements.json'), 'utf8')) as { v: number; unlocked: Record<string, number>; games: Record<string, unknown> };
    expect(file).toMatchObject({ v: 1, games: { 'cloud-hopper': { run: { stats: {} } } } });
    expect(Object.keys(file.unlocked)).toEqual(['ducky/out-of-the-shell']);
    expect(said).toHaveLength(1);
  }, 30_000);

  // RT-07: catches a revert of onOverlayChange's preview.pause('overlay') / resume('overlay'): the
  // live demo then keeps animating (and spending frames) under the help sheet, the options dialog
  // and the command palette.
  it('a dialog over a section freezes the live demo and the pond, and closing it lets both run again', async () => {
    const hub = await startHub();
    const pause = vi.spyOn(hub.parts.preview, 'pause');
    const resume = vi.spyOn(hub.parts.preview, 'resume');
    // Nothing is saved yet: Home starts on Arcade.
    await hub.shows(HOME);
    hub.key('enter');
    await hub.click('Snake');
    await until(() => hub.parts.preview.info()?.gameId === 'snake' && hub.parts.preview.running, 'the demo to run');

    for (const [key, shown] of [['?', 'Everywhere'], ['ctrl+k', SEARCH]] as const) {
      pause.mockClear();
      resume.mockClear();
      hub.key(key);
      await until(() => pause.mock.calls.some(([reason]) => reason === 'overlay'), `preview.pause('overlay') after ${key}`);
      expect(hub.parts.preview.running, `the demo is stopped under ${key}`).toBe(false);
      const open = await hub.shows(shown);
      // The dialog has painted: from here on nothing may change on screen and no frame is written.
      await sleep(200);
      hub.written();
      const before = (await hub.screen()).text();
      await sleep(700);
      expect(hub.written(), `no frame while ${key} is open`).toBe('');
      expect((await hub.screen()).text()).toBe(before);
      expect(open.contains(shown)).toBe(true);

      hub.key('esc');
      await until(() => resume.mock.calls.some(([reason]) => reason === 'overlay'), `preview.resume('overlay') after closing ${key}`);
      // Animating again within a second.
      await until(() => hub.parts.preview.running, `the demo to run again after ${key}`, 1000);
      hub.written();
      await until(() => hub.written().length > 0, `a demo frame after closing ${key}`, 1000);
    }
  }, 60_000);

  // RT-09: catches a revert of sessionRegistry.setFocused(event.focused) in the focus handler (an
  // unfocused hub then keeps polling `claude agents --json`), of the raise-request pruning timer, or
  // of its unref / clearInterval (a leaked timer keeps a stopped hub alive until the exit backstop).
  it('tells the session registry about window focus, and its housekeeping timer cannot outlive the hub', async () => {
    const intervals = vi.spyOn(globalThis, 'setInterval');
    const cleared = vi.spyOn(globalThis, 'clearInterval');
    const hub = await startHub();
    const setFocused = vi.spyOn(hub.parts.sessions, 'setFocused');
    await hub.shows(HOME);
    hub.type('\x1b[O');
    await until(() => setFocused.mock.calls.length === 1, 'setFocused after focus out');
    expect(setFocused.mock.calls).toEqual([[false]]);
    hub.type('\x1b[I');
    await until(() => setFocused.mock.calls.length === 2, 'setFocused after focus in');
    expect(setFocused.mock.calls).toEqual([[false], [true]]);

    const prune = intervals.mock.results[intervals.mock.calls.findIndex(([, ms]) => ms === RAISE_PRUNE_INTERVAL_MS)]?.value as NodeJS.Timeout | undefined;
    expect(prune, 'the raise-request pruning timer').toBeDefined();
    expect(prune?.hasRef(), 'unref: it never keeps the process alive').toBe(false);
    expect(await hub.quit()).toBe(0);
    expect(cleared.mock.calls.some(([timer]) => timer === prune), 'cleared at shutdown').toBe(true);
  }, 30_000);

  // RT-10: catches a revert to `Date.now() - slot.startedAt` for the pause menu's clock (it then
  // counts the time spent paused) and of the `inGame` context for the duck's line. The arithmetic
  // itself is tested on a fake clock in main.startup.test.ts (createPlayClock); this is the wiring.
  it('the pause menu clock stands still while paused, starts from zero for another game, and the duck talks about the game', async () => {
    const hub = await startHub();
    const { bus, games, pauseStatus } = hub.parts;
    await hub.shows(HOME);
    expect(pauseStatus().playedMs).toBeUndefined();

    bus.command({ type: 'game.launch', gameId: 'cloud-hopper' });
    await until(() => games.slot().status === 'running', 'Cloud Hopper to run');
    await sleep(400);
    bus.command({ type: 'game.pause', reason: 'menu' });
    await until(() => games.slot().status === 'paused', 'the pause');
    const played = pauseStatus().playedMs ?? -1;
    expect(played).toBeGreaterThanOrEqual(350);
    expect(played).toBeLessThan(2500);
    // 1.2 s in the menu: the clock has not moved (the old code read 1.6 s here), and the menu shows it.
    await sleep(1200);
    expect(pauseStatus().playedMs).toBe(played);
    await hub.shows(/PAUSED · Cloud Hopper .* 0:00 /);

    // Playing on adds to it.
    bus.command({ type: 'game.resume' });
    await until(() => games.slot().status === 'running', 'the resume');
    await sleep(300);
    bus.command({ type: 'game.pause', reason: 'menu' });
    await until(() => games.slot().status === 'paused', 'the second pause');
    const more = pauseStatus().playedMs ?? -1;
    expect(more).toBeGreaterThanOrEqual(played + 250);
    expect(more).toBeLessThan(played + 1100);

    // Another game starts from zero (a Restart keeps the clock: it is the same sitting).
    await sleep(700);
    bus.command({ type: 'game.quit', save: false });
    await until(() => games.slot().status === 'idle', 'the slot to empty');
    expect(pauseStatus().playedMs).toBeUndefined();
    bus.command({ type: 'game.launch', gameId: 'snake' });
    await until(() => {
      const slot = games.slot();
      return slot.status === 'running' && slot.gameId === 'snake';
    }, 'Snake to run');
    await sleep(150);
    bus.command({ type: 'game.pause', reason: 'menu' });
    await until(() => games.slot().status === 'paused', 'the pause in Snake');
    const fresh = pauseStatus().playedMs ?? -1;
    expect(fresh).toBeGreaterThanOrEqual(100);
    expect(fresh).toBeLessThan(more);
  }, 30_000);

  // PK-09 / CR-04: Ctrl+K did nothing while the real pause menu was open. The menu asked for the
  // palette through `onHubAction`, and the composition root never passed that option.
  // CR-06: the composition root built the ladder without the game's pixel modes and applied only a
  // rung's pixel mode, never its colours, and never took a rung back. Catches a revert of the
  // quality link's wiring (ladder(meta), onQuality, sync after a paint and on a slot change).
  it('New game on the page of the game that waits opens it: a fresh run, on screen', async () => {
    const hub = await startHub({ size: { width: 160, height: 48 } });
    const { bus, games } = hub.parts;
    await hub.shows(HOME);
    bus.command({ type: 'game.launch', gameId: 'snake' });
    await until(() => games.session() !== undefined && games.visible, 'Snake on screen');
    const first = games.session();
    bus.command({ type: 'game.pause', reason: 'menu' });
    await hub.shows(/PAUSED · Snake/);
    // To the hub through search, then the game's own page: the Arcade shelf, fourth down.
    hub.key('ctrl+k');
    await hub.shows(SEARCH);
    hub.type('settings');
    hub.key('enter');
    await hub.shows(SETTINGS);
    hub.key('esc');
    await hub.shows(HOME);
    await sleep(500);
    hub.key('enter');
    await sleep(900);
    for (let i = 0; i < 3; i++) {
      hub.type('\x1b[B');
      await sleep(80);
    }
    hub.key('enter');
    await hub.shows('New game');
    hub.type('\x1b[B');
    await sleep(100);
    hub.key('enter');
    await until(() => games.session() !== undefined && games.session() !== first && games.visible, 'the new run on screen');
    await sleep(400);
    expect(games.slot()).toMatchObject({ status: 'running', gameId: 'snake' });
    expect(games.visible).toBe(true);
  }, 30_000);

  it('the game in the slot sets the screen’s quality rung, and the hub’s own screens get the terminal’s best back', async () => {
    const hub = await startHub();
    const { bus, games, display } = hub.parts;
    await hub.shows(HOME);
    // This terminal draws finer than half blocks; Snake draws half blocks only.
    const best = display.root().pixelMode;
    expect(best).not.toBe('half');
    expect(display.caps().colorDepth).toBe('truecolor');
    const setQuality = vi.spyOn(display, 'setQuality');
    bus.command({ type: 'game.launch', gameId: 'snake' });
    await until(() => games.session() !== undefined && games.visible, 'Snake on screen');
    const rung = games.session()!.quality!;
    // No rung the game would ignore: its ladder starts at the mode it draws with.
    expect(rung).toMatchObject({ pixelMode: 'half', colorDepth: 'truecolor', rgbBits: 8 });
    expect(setQuality).toHaveBeenCalledWith(rung);
    expect(display.root().pixelMode).toBe('half');

    // A hub section over the paused game: the terminal's best again, for the hub's own drawing.
    bus.command({ type: 'game.pause', reason: 'menu' });
    await hub.shows(/PAUSED · Snake/);
    hub.key('ctrl+k');
    await hub.shows(SEARCH);
    hub.type('settings');
    hub.key('enter');
    await hub.shows(SETTINGS);
    await until(() => !games.visible, 'the game to leave the screen');
    await until(() => display.root().pixelMode === best, 'the best pixel mode back');
    expect(setQuality).toHaveBeenLastCalledWith(undefined);
  }, 30_000);

  // CR-09 (regression from the launch wipe): a key typed right behind the Enter that launched a game
  // went to the shell while the wipe ran. Tic-Tac-Toe is played with digits, and a digit in the shell
  // switches sections: "Enter, 5" landed on Providers with the new game paused behind it.
  it('a digit typed right behind the Enter that launches Tic-Tac-Toe places a mark; the hub never leaves the game', async () => {
    const hub = await startHub();
    const { bus, games } = hub.parts;
    const sections: string[] = [];
    bus.onNotice((n) => {
      if (n.type === 'game.changed' && n.slot.status === 'paused') sections.push(`paused:${n.slot.pausedBy}`);
    });
    await hub.shows(HOME);
    hub.type('/');
    await hub.shows(SEARCH);
    hub.type('tic-tac');
    await hub.shows('Tic-Tac-Toe');
    // One write: the terminal delivers both keys in the same read.
    const kitty = hub.terminal.kittyStacks.alt.length > 0;
    hub.type(kitty ? '\x1b[13u\x1b[53u' : '\r5');
    await until(() => games.session() !== undefined && games.visible, 'Tic-Tac-Toe on screen');
    // The 5 was kept for the game and played into it: the centre cell is the player's.
    await until(() => {
      const save = games.session()?.serialize() as { board?: number[] } | null | undefined;
      return save?.board?.[4] === 0;
    }, 'the mark in the centre cell');
    expect(games.slot()).toMatchObject({ gameId: 'tic-tac-toe', runtime: 'engine' });
    expect(games.slot().status).not.toBe('idle');
    // Never hidden behind a hub section, and the screen is the game's.
    expect(sections).toEqual([]);
    // (The launch wipe takes a moment to clear the last of the hub.)
    const end = performance.now() + 2_000;
    while ((await hub.screen()).contains(HOME) && performance.now() < end) await sleep(20);
    const screen = await hub.screen();
    expect(screen.contains(HOME)).toBe(false);
    expect(screen.contains('Tic-Tac-Toe paused')).toBe(false);
  }, 30_000);

  it('Ctrl+K in the pause menu opens the command palette over the paused game; Esc returns to the menu', async () => {
    const hub = await startHub();
    const { bus, games } = hub.parts;
    await hub.shows(HOME);
    bus.command({ type: 'game.launch', gameId: 'snake' });
    await until(() => games.slot().status === 'running', 'Snake to run');
    // The session starts once the shell has placed the game (after the launch wipe).
    await until(() => games.session() !== undefined, 'the Snake session');
    bus.command({ type: 'game.pause', reason: 'menu' });
    await until(() => {
      const slot = games.slot();
      return slot.status === 'paused' && slot.menuOpen === true;
    }, 'the pause menu');
    await hub.shows(/PAUSED · Snake/);
    expect((await hub.screen()).contains(SEARCH)).toBe(false);

    hub.key('ctrl+k');
    await hub.shows(SEARCH);
    // The game is still paused behind it, in the same run.
    expect(games.slot()).toMatchObject({ status: 'paused', gameId: 'snake', menuOpen: true });

    // Esc closes the palette only: back in the pause menu, which still has the game.
    hub.key('esc');
    await until(() => hub.parts.display.ui !== undefined, 'a frame');
    await sleep(200);
    const back = await hub.screen();
    expect(back.contains(SEARCH)).toBe(false);
    expect(back.contains('PAUSED · Snake')).toBe(true);
    expect(back.contains('Resume')).toBe(true);
    expect(games.slot()).toMatchObject({ status: 'paused', gameId: 'snake', menuOpen: true });

    // Again: the palette takes the keys now. Typing filters it, Enter runs the command (the
    // Settings section), and the game waits paused behind the hub.
    hub.key('ctrl+k');
    await hub.shows(SEARCH);
    hub.type('settings');
    await hub.shows(/Settings/);
    hub.key('enter');
    await hub.shows(SETTINGS);
    expect(games.slot()).toMatchObject({ status: 'paused', gameId: 'snake' });
    // The top row comes in with the ripple, a moment after the page.
    await hub.shows('Snake paused');
  }, 30_000);

  // RT-08 (a): catches a revert of `alerts.releaseHeld()` on game.changed, or of the `playing` dep
  // (the dispatcher then never holds, or holds for ever: the alert is lost).
  it('holds a needs-you alert while an engine game runs with "while playing" off, and releases it exactly once on pause', async () => {
    const hub = await startHub();
    const { bus, games, settings } = hub.parts;
    await hub.shows(HOME);
    settings.update({ notifications: { needsYou: 'loud', whilePlaying: false } });
    bus.command({ type: 'game.launch', gameId: 'cloud-hopper' });
    await until(() => games.slot().status === 'running', 'Cloud Hopper to run');
    let out = '';
    hub.written();
    hub.emit(record('codex', 'held', 'needs-permission'));
    await until(() => hub.parts.sessions.counts().needsYou === 1, 'the registry to see the session');
    await sleep(300);
    out += hub.written();
    expect(bells(out), 'nothing rings while the game runs').toBe(0);
    expect(notices(out)).toEqual([]);

    bus.command({ type: 'game.pause', reason: 'menu' });
    await until(() => games.slot().status === 'paused', 'the pause');
    await until(() => bells((out += hub.written())) > 0, 'the held alert');
    // Once: resuming and pausing again must not ring it a second time.
    bus.command({ type: 'game.resume' });
    await until(() => games.slot().status === 'running', 'the resume');
    bus.command({ type: 'game.pause', reason: 'menu' });
    await until(() => games.slot().status === 'paused', 'the second pause');
    await sleep(200);
    out += hub.written();
    expect(bells(out)).toBe(1);
    expect(notices(out)).toEqual([]);
  }, 30_000);

  // RT-08 (b) and (c): catches a revert of the classic branch of the dispatcher's wiring: `playing`
  // reporting the runtime, the `bell` dep writing to the TTY the classic child owns, and the release
  // of the held desktop notification when the child exits.
  it('rings one bell while a classic game owns the terminal, and sends the desktop notification once the child exits', async () => {
    const hub = await startHub();
    const { bus, games, settings } = hub.parts;
    await hub.shows(HOME);
    settings.update({ notifications: { needsYou: 'loud', osNotify: true } });
    // The hub window lost focus (the player switched to it by `sudocade open block-drop` from elsewhere).
    hub.type('\x1b[O');
    await sleep(100);
    bus.command({ type: 'game.launch', gameId: 'block-drop' });
    await until(() => hub.classic.spawned.length === 1, 'the classic child');
    await until(() => {
      const slot = games.slot();
      return slot.status === 'running' && slot.runtime === 'classic';
    }, 'the classic game to hold the slot');
    expect(hub.terminal.screen, 'the classic child has the main screen').toBe('main');
    let out = '';
    hub.written();

    hub.emit(record('codex', 'during-classic', 'needs-permission'));
    await until(() => bells((out += hub.written())) > 0, 'the bell');
    await sleep(200);
    out += hub.written();
    expect(bells(out), 'exactly one BEL').toBe(1);
    expect(notices(out), 'no desktop notification onto the child\'s screen').toEqual([]);
    // A second session inside the rate limit: no second bell.
    hub.emit(record('claude', 'second', 'needs-input'));
    await until(() => hub.parts.sessions.counts().needsYou === 2, 'the second session');
    await sleep(200);
    out += hub.written();
    expect(bells(out)).toBe(1);

    // The child exits: the hub comes back and the held notification goes out, once.
    hub.classic.spawned[0]?.exit(0);
    await until(() => games.slot().status === 'idle', 'the slot to empty');
    await until(() => notices((out += hub.written())).length > 0, 'the held desktop notification');
    expect(hub.terminal.screen).toBe('alt');
    // Once: another classic run that ends must not send it again.
    bus.command({ type: 'game.launch', gameId: 'block-drop' });
    await until(() => hub.classic.spawned.length === 2, 'the second classic child');
    await until(() => games.slot().status === 'running', 'the second classic run');
    hub.classic.spawned[1]?.exit(0);
    await until(() => games.slot().status === 'idle', 'the slot to empty again');
    await sleep(200);
    out += hub.written();
    expect(notices(out)).toHaveLength(1);
    expect(notices(out)[0]).toMatch(/Codex|sessions need you/);
    expect(bells(out)).toBe(1);
  }, 30_000);

  // RT-08: level 'off' stays silent while a classic game runs.
  it('rings nothing during a classic game when needs-you alerts are off', async () => {
    const hub = await startHub();
    const { bus, games, settings } = hub.parts;
    await hub.shows(HOME);
    settings.update({ notifications: { needsYou: 'off' } });
    bus.command({ type: 'game.launch', gameId: 'block-drop' });
    await until(() => games.slot().status === 'running', 'the classic game');
    hub.written();
    hub.emit(record('codex', 'quiet', 'needs-permission'));
    await until(() => hub.parts.sessions.counts().needsYou === 1, 'the session');
    await sleep(300);
    hub.classic.spawned[0]?.exit(0);
    await until(() => games.slot().status === 'idle', 'the slot to empty');
    await sleep(200);
    const out = hub.written();
    expect(bells(out)).toBe(0);
    expect(notices(out)).toEqual([]);
  }, 30_000);

  // RT-02: catches a hub that waits for ever on a fence the terminal never answers (it then drew one
  // frame and ignored every key, q included). The presenter drops an unanswered fence after its
  // timeout (engine SYNC_RESET_MS), so the next frame goes out; keys are handled all along.
  for (const kind of ['no-fence-reply', 'silent'] as const) {
    it(`still draws and quits on q when the terminal ${kind === 'silent' ? 'answers nothing at all' : 'never answers a frame fence'}`, async () => {
      const hub = await startHub({ terminal: kind });
      await hub.shows(HOME, 15_000);
      if (hub.io instanceof FenceDeafIO) expect(hub.io.fencesDropped, 'fences went out unanswered').toBeGreaterThan(0);
      // Past the fence timeout a key repaints: Settings, a screen the first frame did not show.
      await sleep(1200);
      hub.type('7');
      await hub.shows(SETTINGS, 15_000);
      hub.type('q');
      const code = await Promise.race([hub.done, sleep(10_000).then(() => 'still running' as const)]);
      expect(code).toBe(0);
      expect(hub.terminal.screen).toBe('main');
      expect(hub.terminal.cursorVisible).toBe(true);
      // The process ends here; its exit hook finishes a close still waiting for replies that never come.
      hub.proc.emit('exit', code);
      expect(hub.io.raw).toBe(false);
    }, 60_000);

    it(`quits on q at once when the terminal ${kind === 'silent' ? 'answers nothing at all' : 'never answers a frame fence'} (no wait for the fence)`, async () => {
      const hub = await startHub({ terminal: kind });
      await hub.shows(HOME, 15_000);
      const asked = performance.now();
      hub.type('q');
      const code = await Promise.race([hub.done, sleep(10_000).then(() => 'still running' as const)]);
      expect(code).toBe(0);
      expect(performance.now() - asked, 'no fence timeout in the way of quitting').toBeLessThan(3000);
      expect(hub.terminal.screen).toBe('main');
      hub.proc.emit('exit', code);
      expect(hub.io.raw).toBe(false);
    }, 60_000);
  }

  // RT-23: the real window chain inside the real hub with a runner that succeeds (every other test
  // runs it with an all-failing one). Catches a composition that loses the session's tty or the hub's
  // terminal environment on the way to the adapter (the jump then ends in written directions).
  it('jumps to a Ghostty session exactly, by the session tty, through the real window chain', async () => {
    const FOCUS = 'every terminal whose tty is ttyPath';
    const hub = await startHub({
      platform: 'darwin',
      answer: (argv) => {
        const line = argv.join(' ');
        if (argv[0] === 'pgrep' && argv.includes('ghostty')) return { stdout: '812\n' };
        if (argv[0] === 'ps' && line.includes('comm=') && argv.includes('812')) return { stdout: '/Applications/Ghostty.app/Contents/MacOS/ghostty\n' };
        if (argv[0] === 'plutil') return { stdout: '1.4.0\n' };
        if (argv[0] === 'osascript' && line.includes(FOCUS) && argv.at(-1) === '/dev/ttys004') return { stdout: 'ok 7A1F0C9E-4B6D-4D2A-9E55-0123456789AB\n' };
        return undefined;
      },
    });
    const { bus, sessions } = hub.parts;
    await hub.shows(HOME);
    hub.emit(record('claude', 'jumpme', 'needs-input', { tty: '/dev/ttys004', title: 'fix the build' }));
    await until(() => sessions.list().length === 1, 'the session');
    const key = sessions.list()[0]!.key;
    const results: JumpResult[] = [];
    bus.onNotice((n) => {
      if (n.type === 'jump.result' && n.key === key) results.push(n.result);
    });
    bus.command({ type: 'session.jump', key });
    await until(() => results.length === 1, 'the jump result');
    expect(results[0]).toMatchObject({ ok: true, precision: 'exact', resolved: { kind: 'ghostty-mac', id: '/dev/ttys004', adapter: 'ghostty-mac' } });
    expect(results[0]?.directions).toBeUndefined();
    // One focus script ran, with the tty as its only argument (never spliced into the script).
    const scripts = hub.runs.filter((r) => r.argv[0] === 'osascript' && r.argv.join(' ').includes(FOCUS));
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.argv.at(-1)).toBe('/dev/ttys004');
    expect(scripts[0]?.argv[2]).not.toContain('ttys004');
  }, 30_000);
});
