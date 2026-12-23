/**
 * The shell on a real terminal with fake data: every hub screen for the pty harness and screenshots.
 *
 *   scripts/harness/run.sh --cols 120 --rows 36 --keys 'wait 1.5s' -- \
 *     node_modules/.bin/tsx src/hub/app/testing/demo-main.ts [--story games|sessions|play|pause|…] [--theme <id>] [--tier 0|1|2]
 *
 * It plays a small host: the fake host answers bus commands, the preview slot runs the selected
 * game's real attract demo (engine games) or a title card (classic games), the game slot runs the
 * playing game's demo as a stand-in for the game, and the hub pause menu is drawn over it while
 * the menu is open, with the game-focused keys routed the way the hub host routes them.
 *
 * Never run it on a terminal you are using (it takes over the screen); the harness gives it a pty.
 */

import type { AnyGameModule, DecodedEvent, GameMeta, GlyphTier, InputEvent } from '../../../engine/contracts/index.js';
import { Mod } from '../../../engine/contracts/index.js';
import { createCellPresenter, createGlyphMeasure, createNodeTermIO, createQuantizer, createSurface, openTerminal, startDemo, systemClock, type DemoRunner, type GameDisplay } from '../../../engine/index.js';
import { measureUnicodeOf, surfaceCapsOf } from '../../../engine/app/index.js';
import { DEFAULT_KEYMAPS } from '../../../engine/input/index.js';
import { SLOT_GAME, SLOT_PREVIEW, type SectionId } from '../../contracts/index.js';
import { createHubInputRouter, frameIsUrgent } from '../../display.js';
import { paintTitleCard } from '../../preview.js';
import { builtinTheme, createUiRoot, createFrameScheduler, h, tokensFor } from '../../../tui/index.js';
import { createHubPauseOverlay } from '../pause-menu.js';
import { HubShell, SHELL_KEYMAPS } from '../shell.js';
import { connectFakeHost } from './fakes.js';
import { shellStory, storySetup } from './story.js';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const story = shellStory(arg('--story') ?? 'games');
const themeArg = arg('--theme');
const { services, props } = storySetup(story, themeArg !== undefined ? { settings: { ...(story.options.settings ?? (await import('../../contracts/index.js')).DEFAULT_SETTINGS), theme: themeArg } } : {});

const io = createNodeTermIO();
const term = await openTerminal(io, { title: 'Ducky Games (demo)' });
term.enter();
let caps = term.caps;
let size = term.size;
const root = createSurface({ size, caps: surfaceCapsOf(caps), measure: createGlyphMeasure(measureUnicodeOf(caps)) });
const tierArg = arg('--tier');
const tier: GlyphTier = tierArg !== undefined ? (Math.max(0, Math.min(3, Number(tierArg))) as GlyphTier) : root.caps.glyphTier;
const presenter = await createCellPresenter({
  caps,
  quantizer: createQuantizer(caps.colorDepth, caps.palette.ansi16 !== undefined ? { ansi16: caps.palette.ansi16 } : {}),
  budget: caps.budget,
  fd: io.outFd,
  writer: 'inline',
  sink: (bytes: Uint8Array) => io.write(bytes),
  repaint: term.repaint,
});
term.attachWriter(presenter);

const tokens = (): ReturnType<typeof tokensFor> => tokensFor(builtinTheme(services.settings.get().theme), caps.colorDepth);
const keymaps = new Map([...DEFAULT_KEYMAPS, ...SHELL_KEYMAPS].map((m) => [m.context, m]));
let done = false;
let finish: () => void = () => undefined;
const finished = new Promise<void>((resolve) => (finish = resolve));
const quit = (): void => {
  done = true;
  finish();
};

// The fakes' clock stands still; what moves on screen needs one that runs.
const startedAt = performance.now();
const scheduler = createFrameScheduler({ frame: () => frame(), minFrameMs: 33 });
const ui = createUiRoot({
  size,
  theme: tokens(),
  glyphTier: tier,
  measure: root.measure,
  reducedMotion: process.env.NO_MOTION !== undefined,
  keymap: (ctx) => keymaps.get(ctx),
  requestPaint: () => scheduler.request(),
  onUnhandledAction: (action) => {
    if (action === 'app.quit') quit();
  },
  now: () => services.now() + performance.now() - startedAt,
});

const host = connectFakeHost(services, {
  onTheme: () => {
    ui.setTheme(tokens());
    for (const r of runners.values()) r.runner.setTheme(tokens());
  },
});
services.bus.onCommand((c) => {
  if (c.type === 'hub.quit' && c.confirmed === true) setTimeout(quit, 50);
});

// ─── Slot owners: the preview demo and the stand-in game ────────────────────────────────────────
const display: GameDisplay = {
  surface: () => root,
  present: () => {
    // A runner presents on its own clock: keep the pause menu on top of the stand-in game's frames.
    drawMenu();
    ui.paintOverlays(root);
    return ui.presentThrough(root, () => presenter.present(root, { cursor: null }));
  },
  get backpressure() {
    return presenter.backpressure;
  },
};
const modules = new Map<string, AnyGameModule>();
const runners = new Map<string, { gameId: string; runner: DemoRunner }>();
const loading = new Set<string>();
const moduleFor = (gameId: string): AnyGameModule | undefined => {
  const m = modules.get(gameId);
  if (m !== undefined) return m;
  const entry = services.catalog.get(gameId);
  if (entry?.runtime.kind === 'engine' && !loading.has(gameId)) {
    loading.add(gameId);
    void entry.runtime.load().then((mod) => {
      modules.set(gameId, mod);
      scheduler.request(true);
    });
  }
  return undefined;
};
/** Keeps one runner per slot on `gameId`; returns it (or undefined while loading / for classic). */
const runnerFor = (slot: string, gameId: string | undefined, rect: { x: number; y: number; width: number; height: number }): DemoRunner | undefined => {
  const cur = runners.get(slot);
  if (cur !== undefined && cur.gameId !== gameId) {
    cur.runner.stop();
    runners.delete(slot);
  }
  if (gameId === undefined) return undefined;
  const existing = runners.get(slot);
  if (existing !== undefined) {
    existing.runner.setViewport(rect);
    return existing.runner;
  }
  const mod = moduleFor(gameId);
  if (mod === undefined) return undefined;
  const runner = startDemo({ game: mod, clock: systemClock(), display, viewport: rect, theme: tokens(), reducedMotion: services.settings.get().reduceMotion, dwellMs: slot === SLOT_GAME ? 0 : services.settings.get().preview.dwellMs });
  runners.set(slot, { gameId, runner });
  return runner;
};
const stopRunner = (slot: string): void => {
  runners.get(slot)?.runner.stop();
  runners.delete(slot);
};

// The pause menu, as the game session would draw it over the paused game.
const overlay = createHubPauseOverlay(services.bus, {
  status: () => {
    const slot = services.gameSlot();
    return {
      sessions: services.sessions.list().map((v) => ({ key: v.key, project: v.record.cwd.split('/').pop() ?? '?', state: v.shown })),
      lastGame: 'Snake',
      ...(slot.status !== 'idle' ? { playedMs: services.now() - slot.startedAt } : {}),
    };
  },
});
let menuWasOpen = false;

/** Draws the pause menu over the game slot while it is open. */
function drawMenu(): void {
  const slot = services.gameSlot();
  const gameRect = ui.slots().get(SLOT_GAME);
  if (gameRect === undefined || slot.status !== 'paused' || slot.menuOpen !== true) return;
  const entry = services.catalog.get(slot.gameId);
  const meta: GameMeta | undefined = entry?.runtime.kind === 'engine' ? entry.runtime.meta : undefined;
  if (meta !== undefined) overlay.draw(root.view(gameRect), { timeMs: performance.now(), theme: tokens(), reducedMotion: false, meta });
}

function frame(): boolean | number {
  if (done) return false;
  router.flushMove();
  const result = ui.paint(root);
  const previewRect = result.slots.get(SLOT_PREVIEW);
  const previewGame = host.preview?.gameId;
  if (previewRect !== undefined && previewGame !== undefined) {
    const entry = services.catalog.get(previewGame);
    if (entry?.runtime.kind === 'engine') {
      const r = runnerFor(SLOT_PREVIEW, previewGame, previewRect);
      if (r !== undefined) {
        if (ui.overlaysOverSlots()) r.pause('overlay');
        else r.resume('overlay');
      }
    } else {
      stopRunner(SLOT_PREVIEW);
      paintTitleCard(root.view(previewRect), services.catalog.get(previewGame), tokens());
    }
  } else stopRunner(SLOT_PREVIEW);

  const gameRect = result.slots.get(SLOT_GAME);
  const slot = services.gameSlot();
  if (gameRect !== undefined && slot.status !== 'idle') {
    const r = runnerFor(SLOT_GAME, slot.gameId, gameRect);
    if (r !== undefined) {
      if (slot.status === 'paused') r.pause('menu');
      else r.resume('menu');
    }
    const menuOpen = slot.status === 'paused' && slot.menuOpen === true;
    if (menuOpen && !menuWasOpen) overlay.onOpen?.();
    menuWasOpen = menuOpen;
    drawMenu();
  } else stopRunner(SLOT_GAME);

  ui.paintOverlays(root);
  const stats = ui.presentThrough(root, () => presenter.present(root, { cursor: result.cursor }));
  term.setMouseTracking(ui.wantsHover() ? 'motion' : 'drag');
  term.setKeyboardMode(ui.textInputFocused() ? 'text' : 'legacy');
  if (runners.size > 0 || stats.skipReason !== undefined) return true;
  return result.animating ? (result.nextFrameMs ?? true) : false;
}

/**
 * Routes input with the hub's own router (display.ts `createHubInputRouter`: hub-global keys, the
 * game while it has focus, pointer capture, the launching double click, UI over the game). Only the
 * game end is this harness's: the fake pause menu and the pause keys.
 */
let overlayOpen = false;
const router = createHubInputRouter({
  ui,
  clock: () => performance.now(),
  overlayOpen: () => overlayOpen,
  game: () => {
    const slot = services.gameSlot();
    const rect = ui.slots().get(SLOT_GAME);
    const onScreen = rect !== undefined && slot.status !== 'idle';
    const menuOpen = slot.status === 'paused' && slot.menuOpen === true;
    return { onScreen, hasFocus: onScreen && (slot.status === 'running' || menuOpen) && !overlayOpen, rect: onScreen ? rect : undefined };
  },
  toGame: (event) => {
    const slot = services.gameSlot();
    const gameRect = ui.slots().get(SLOT_GAME);
    const menuOpen = slot.status === 'paused' && slot.menuOpen === true;
    const isPause = event.type === 'key' && event.action === 'press' && (event.key === 'escape' || (event.key === 'p' && (event.mods & ~Mod.Shift) === 0));
    if (menuOpen) {
      if (isPause) services.bus.command({ type: 'game.resume' });
      else {
        const ev = event.type === 'mouse' && gameRect !== undefined ? { ...event, x: event.x - gameRect.x, y: event.y - gameRect.y } : event;
        const cmd = overlay.input(ev);
        if (cmd === 'resume' && services.gameSlot().status === 'paused') services.bus.command({ type: 'game.resume' });
      }
    } else if (isPause) services.bus.command({ type: 'game.pause', reason: 'menu' });
  },
});
function route(event: InputEvent): void {
  router.route(event);
}

term.onEvent((event: DecodedEvent) => {
  if (done) return;
  if (event.type === 'reply') {
    if (event.kind === 'dsr' && event.status === 0) presenter.acknowledge(performance.now());
    return;
  }
  if (event.type === 'resize') {
    size = { width: event.cols, height: event.rows };
    root.resize(size);
    presenter.resize(size);
    ui.resize(size);
    scheduler.request(true);
    return;
  }
  if (event.type !== 'key' && event.type !== 'mouse' && event.type !== 'paste' && event.type !== 'focus') return;
  if (event.type === 'key' && event.key === 'c' && (event.mods & Mod.Ctrl) !== 0 && process.env.DUCKY_DEMO_CTRL_C !== 'ui') {
    // Ctrl+C goes to the shell (it asks first when a game is live); a second one inside the dialog quits.
    ui.dispatch(event);
    scheduler.request(true);
    return;
  }
  route(event as InputEvent);
  scheduler.request(frameIsUrgent(event as InputEvent));
});
term.onCaps((next) => {
  caps = next;
  root.setCaps(surfaceCapsOf(next));
  ui.setTheme(tokens());
});

// `--at profile/trophies/chess`: start on a page (section, then the path inside it).
const [atSection, ...atPath] = (arg('--at') ?? '').split('/').filter((p) => p !== '');
ui.render(h(HubShell, { ...props, ...(atSection !== undefined ? { section: atSection as SectionId, path: atPath } : {}), onOverlayChange: (open) => void (overlayOpen = open) }));
story.after?.(services);
scheduler.request(true);
await finished;
for (const slot of [...runners.keys()]) stopRunner(slot);
scheduler.dispose();
ui.unmount();
await presenter.dispose();
term.attachWriter(undefined);
term.restore();
process.exit(0);
