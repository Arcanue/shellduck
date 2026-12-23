/**
 * The picker's preview (hub.md §8): the selected engine game's attract demo runs in the preview slot,
 * a classic game shows a title card. The shell says what to preview (`preview.set`); the host says,
 * after every UI paint, where the preview slot is (`placed`).
 *
 * - One demo runner at a time, on the slot's rect; it stops when the slot goes away (another
 *   section, the play screen) or the selection changes.
 * - Paused while the hub window is unfocused ('focus'), while a UI overlay covers the slot
 *   ('overlay') and while a game is live ('host'): an idle hub in the background costs nothing.
 * - Reduced motion: the demo runner shows still frames itself.
 * - A demo's colours are reduced to `PREVIEW_RGB_BITS` bits a channel before each frame goes out
 *   (`previewDisplay`): neighbouring cells then share colours, which is what keeps a large preview
 *   inside the byte rule below.
 * - The title card is painted by the host on every UI paint (the slot interior is the host's).
 */

import type { AnyGameModule, Color, PauseReason, Rect, Size, Surface, ThemeTokens } from '../engine/contracts/index.js';
import { Attr, FRAME_BUDGETS, pickGlyph } from '../engine/contracts/index.js';
import { DEMO_MIN_FPS, fitPicture, reduceRgbBits, startDemo, type DemoBudgetReport, type DemoRunner, type GameDisplay } from '../engine/index.js';
import type { Clock } from '../engine/contracts/index.js';
import type { HubCatalog, PreviewInfo } from './contracts/index.js';
import { GLYPH_CONTRAST, themedAccent } from '../tui/themes/contrast.js';

/** What the preview needs. */
export interface PreviewDeps {
  readonly catalog: Pick<HubCatalog, 'get' | 'unavailable'>;
  readonly clock: Clock;
  /** Where demo frames go (the hub's root surface and presenter). */
  readonly display: GameDisplay;
  readonly theme: () => ThemeTokens;
  readonly reducedMotion: () => boolean;
  readonly dwellMs: () => number;
  /** A module finished loading or the preview changed: paint again. */
  readonly requestFrame: () => void;
  readonly log: (message: string) => void;
  /** Timers for the demo's frame budget (default: the wall clock and this process's CPU time; tests inject fakes). */
  readonly cost?: PreviewCostClocks;
}

/** What a demo frame is timed with (demo.ts `cpuNow` and `cpuTime`). */
export interface PreviewCostClocks {
  readonly now: () => number;
  /** CPU time of the process in ms; undefined: the wall clock alone. */
  readonly cpuTime: (() => number) | undefined;
}

/**
 * The hub's cost clocks. A frame costs the smaller of its wall time and the process's CPU time over
 * it, so agents keeping the machine busy (the normal state next to a hub) do not count against the
 * preview. Windows counts CPU time in 15.6 ms ticks, too coarse for a 2 ms budget: wall time alone there.
 */
export function previewCostClocks(platform: NodeJS.Platform = process.platform): PreviewCostClocks {
  const now = (): number => performance.now();
  if (platform === 'win32') return { now, cpuTime: undefined };
  return {
    now,
    cpuTime: () => {
      const u = process.cpuUsage();
      return (u.user + u.system) / 1000;
    },
  };
}

/** One preview frame may repaint its whole slot: this many bytes for each cell of the slot at most. */
export const PREVIEW_PEAK_BYTES_PER_CELL = 20;

/** Cells of a preview that stays within the plain hub average; a larger one gets its share more, twice it at most. */
export const PREVIEW_AVG_CELLS = 60 * 36;

/**
 * The byte rule for a preview in a slot of `slot` cells (hub.md §8, DEC-13). `FRAME_BUDGETS.hubIdle`
 * (4 KB up to PREVIEW_AVG_CELLS cells, growing with the picture to 8 KB) is the average frame over a
 * stretch of the demo (the gate measures 15 seconds); a single
 * frame may carry a whole repaint of the slot (title card to demo and back, a change of sky, the dim
 * under a game-over card). src/hub/game-host.preview-budget.test.ts and scripts/gate/c7-budget.mts
 * hold previews to exactly this.
 */
export function previewByteBudget(slot: Size): { readonly avgBytes: number; readonly peakBytes: number } {
  const cells = slot.width * slot.height;
  return { avgBytes: Math.round(FRAME_BUDGETS.hubIdle.bytesPerFrame * Math.min(2, Math.max(1, cells / PREVIEW_AVG_CELLS))), peakBytes: cells * PREVIEW_PEAK_BYTES_PER_CELL };
}

/**
 * Bits per colour channel of a demo in the preview slot (truecolor terminals; 256-colour ones
 * quantize further anyway). Most of a preview frame's bytes are colour codes, about 18 bytes for
 * each changed cell at 8 bits: every cell of a sky gradient or a lit spire has its own colour. At 5
 * bits neighbours share one and the code is sent once for the run. Measured on Cloud Hopper in the
 * 60×36 slot (the average frame of the worst 15 seconds): 5056 bytes at 8 bits, 4235 at 6, 3850 at
 * 5. Games in play keep all 8 bits; only the quality ladder lowers those.
 */
export const PREVIEW_RGB_BITS = 5;

/** A demo colour as the preview shows it. Idempotent (Surface.recolor passes unchanged cells through it again). */
export function previewColor(color: Color): Color {
  return reduceRgbBits(color, PREVIEW_RGB_BITS);
}

/**
 * The display a preview's demo presents through: before each frame goes out, the colours in the
 * slot are reduced (`previewColor`). `slot` is read on every frame (undefined: nothing to reduce).
 * The gate's budget test presents through the same wrapper, so it measures what the hub sends.
 */
export function previewDisplay(display: GameDisplay, slot: () => Rect | undefined, scenic: () => boolean = () => false): GameDisplay {
  return {
    surface: () => display.surface(),
    present: () => {
      const rect = slot();
      if (rect !== undefined) {
        display.surface().recolor(rect, previewColor);
        if (scenic()) fitPicture(display.surface(), rect);
      }
      return display.present();
    },
    get backpressure() {
      return display.backpressure;
    },
  };
}

/** One hub.log line for a demo that went over its frame budget (demo.ts DemoBudgetReport). */
export function budgetLogLine(r: DemoBudgetReport): string {
  const cost = `frames cost ${r.meanFrameMs.toFixed(2)} ms on average and up to ${r.maxFrameMs.toFixed(2)} ms against ${r.budgetMs.toFixed(2)} ms at ${r.drawFps} fps (${r.overBudgetFrames} of ${r.frames} over)`;
  if (r.action === 'slower') return `preview: ${r.gameId} demo over its frame budget, drawing at ${DEMO_MIN_FPS} fps: ${cost}`;
  const retry = r.retryInMs === undefined ? 'it stays on the title card' : `title card for ${Math.round(r.retryInMs / 1000)} s, then it tries again`;
  return `preview: ${r.gameId} demo over its frame budget at ${r.drawFps} fps too, ${retry}: ${cost}`;
}

/** The preview controller. */
export interface PreviewHost {
  /** What the shell shows about the preview (services.preview()). */
  info(): PreviewInfo | undefined;
  /** `preview.set` from the shell. */
  set(gameId: string | undefined): void;
  /** After every UI paint: the preview slot rect (undefined: not on screen) and the root to draw a title card on. */
  placed(rect: Rect | undefined, root: Surface): void;
  pause(reason: PauseReason): void;
  resume(reason: PauseReason): void;
  setTheme(theme: ThemeTokens): void;
  setReducedMotion(reduced: boolean): void;
  /** A demo is running (not paused): the host keeps the frame loop alive only for animations it owns. */
  readonly running: boolean;
  stop(): void;
}

/**
 * The stage without a demo (it loads, failed to, or the game has none): the game's mark on an empty
 * stage. Its name and tagline stand next to the stage already (docs/architecture/ui.md).
 */
export function paintTitleCard(view: Surface, entry: ReturnType<HubCatalog['get']>, t: ThemeTokens): void {
  const bg = t.surface.sunken;
  view.fill({ x: 0, y: 0, width: view.width, height: view.height }, { fg: t.text.primary, bg });
  if (entry === undefined) return;
  const mark = pickGlyph(entry.info.icon, view.caps.glyphTier);
  // The accent as the theme can show it on the card (a yellow accent on the Game Boy screen would vanish).
  view.text(Math.max(0, Math.floor((view.width - view.measure.width(mark)) / 2)), Math.floor(view.height / 2), mark, { fg: themedAccent(entry.info.accent, t, GLYPH_CONTRAST, bg), bg, attrs: Attr.Bold }, view.width);
}

/** Creates the preview controller. */
export function createPreviewHost(deps: PreviewDeps): PreviewHost {
  let gameId: string | undefined;
  let runner: { readonly gameId: string; readonly runner: DemoRunner } | undefined;
  const modules = new Map<string, AnyGameModule>();
  const loading = new Set<string>();
  const failed = new Set<string>();
  const paused = new Set<PauseReason>();
  const cost = deps.cost ?? previewCostClocks();

  /** Where the running demo draws (root cells); undefined with no demo. */
  let slot: Rect | undefined;
  /** The running demo's `meta.scenic`. */
  let scenic = false;
  const demoDisplay = previewDisplay(deps.display, () => slot, () => scenic);
  const stopRunner = (): void => {
    runner?.runner.stop();
    runner = undefined;
    slot = undefined;
  };

  const moduleFor = (id: string): AnyGameModule | undefined => {
    const m = modules.get(id);
    if (m !== undefined || failed.has(id) || loading.has(id)) return m;
    const entry = deps.catalog.get(id);
    if (entry?.runtime.kind !== 'engine') return undefined;
    loading.add(id);
    entry.runtime
      .load()
      .then((mod) => {
        modules.set(id, mod);
      })
      .catch((error: unknown) => {
        failed.add(id);
        deps.log(`preview: ${id} failed to load: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        loading.delete(id);
        deps.requestFrame();
      });
    return undefined;
  };

  return {
    info() {
      if (gameId === undefined) return undefined;
      const entry = deps.catalog.get(gameId);
      if (entry === undefined) return undefined;
      const status: PreviewInfo['status'] =
        deps.catalog.unavailable(gameId) !== undefined ? 'unavailable' : entry.runtime.kind === 'classic' || failed.has(gameId) ? 'title' : modules.has(gameId) ? 'demo' : 'loading';
      return { gameId, accent: entry.info.accent, status, ...(entry.runtime.kind === 'engine' ? { meta: entry.runtime.meta } : {}) };
    },
    set(id) {
      if (id === gameId) return;
      gameId = id;
      if (runner !== undefined && runner.gameId !== id) stopRunner();
      deps.requestFrame();
    },
    placed(rect, root) {
      if (rect === undefined || rect.width <= 0 || rect.height <= 0 || gameId === undefined) {
        stopRunner();
        return;
      }
      const entry = deps.catalog.get(gameId);
      const mod = entry?.runtime.kind === 'engine' ? moduleFor(gameId) : undefined;
      if (entry === undefined || mod === undefined) {
        stopRunner();
        paintTitleCard(root.view(rect), entry, deps.theme());
        return;
      }
      if (runner !== undefined && runner.gameId === gameId) {
        slot = rect;
        runner.runner.setViewport(rect);
        return;
      }
      stopRunner();
      slot = rect;
      scenic = mod.meta.scenic === true;
      const next = startDemo({
        game: mod,
        clock: deps.clock,
        display: demoDisplay,
        viewport: rect,
        theme: deps.theme(),
        reducedMotion: deps.reducedMotion(),
        dwellMs: deps.dwellMs(),
        cpuNow: cost.now,
        ...(cost.cpuTime !== undefined ? { cpuTime: cost.cpuTime } : {}),
        onBudgetExceeded: (report) => deps.log(budgetLogLine(report)),
        onError: (error) => deps.log(`preview: ${gameId ?? '?'} demo error: ${error instanceof Error ? error.message : String(error)}`),
      });
      for (const r of paused) next.pause(r);
      runner = { gameId, runner: next };
    },
    pause(reason) {
      if (paused.has(reason)) return;
      paused.add(reason);
      runner?.runner.pause(reason);
    },
    resume(reason) {
      if (!paused.delete(reason)) return;
      runner?.runner.resume(reason);
    },
    setTheme(theme) {
      runner?.runner.setTheme(theme);
    },
    setReducedMotion(reduced) {
      runner?.runner.setReducedMotion(reduced);
    },
    get running() {
      return runner !== undefined && paused.size === 0 && runner.runner.phase !== 'stopped';
    },
    stop: stopRunner,
  };
}
