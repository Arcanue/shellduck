/**
 * The UI host demo: a story on a real terminal, for the pty harness and for screenshots.
 *
 *   scripts/harness/run.sh --cols 120 --rows 36 --keys '…' -- node_modules/.bin/tsx src/tui/testing/demo-main.ts [--story chrome|gallery] [--theme <id>] [--tier 0|1|2]
 *
 * Keys: q / Ctrl+C quit (q asks first in the chrome story), t cycles the theme, Ctrl+K opens the
 * command palette (chrome story). The preview slot shows a small animation painted by a fake slot
 * owner, so overlays over slots (toasts, the palette) can be checked too.
 *
 * Never run it on a terminal you are using for something else (it takes over the screen); the
 * harness gives it its own pty.
 */

import type { ReactNode } from 'react';

import type { DecodedEvent, GlyphTier, Surface } from '../../engine/contracts/index.js';
import { Attr, Mod } from '../../engine/contracts/index.js';
import { createCellPresenter, createGlyphMeasure, createNodeTermIO, createQuantizer, createSurface, openTerminal } from '../../engine/index.js';
import { measureUnicodeOf, surfaceCapsOf } from '../../engine/app/index.js';
import { DEFAULT_KEYMAPS } from '../../engine/input/index.js';
import { HUB_GLOBAL_KEYMAP } from '../../hub/contracts/index.js';
import { h } from '../components/primitives.js';
import { createUiRoot } from '../host/root.js';
import { createFrameScheduler } from '../host/scheduler.js';
import { BUILTIN_THEMES, builtinTheme, tokensFor } from '../themes/index.js';
import { ChromeStory, GalleryStory } from './stories.js';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const io = createNodeTermIO();
const term = await openTerminal(io, { title: 'Shellduck UI demo' });
term.enter();
let caps = term.caps;
let size = term.size;
let root = createSurface({ size, caps: surfaceCapsOf(caps), measure: createGlyphMeasure(measureUnicodeOf(caps)) });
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

let themeIndex = Math.max(0, BUILTIN_THEMES.findIndex((t) => t.id === (arg('--theme') ?? 'duck')));
const tokens = (): ReturnType<typeof tokensFor> => tokensFor(builtinTheme(BUILTIN_THEMES[themeIndex]!.id), caps.colorDepth);
const keymaps = new Map([...DEFAULT_KEYMAPS, HUB_GLOBAL_KEYMAP].map((m) => [m.context, m]));
let done = false;
let finish: () => void = () => undefined;
const finished = new Promise<void>((resolve) => (finish = resolve));
const quit = (): void => {
  done = true;
  finish();
};
const command = (id: string): void => {
  if (id === 'quit') quit();
  else if (id === 'theme:next') nextTheme();
};
const nextTheme = (): void => {
  themeIndex = (themeIndex + 1) % BUILTIN_THEMES.length;
  ui.setTheme(tokens());
};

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
  now: () => performance.now(),
});
const story = arg('--story') ?? 'chrome';
const element: ReactNode = story === 'gallery' ? h(GalleryStory, null) : h(ChromeStory, { onCommand: command });
ui.render(element);

/** A fake slot owner: a pond with a drifting duck, repainted every frame. */
let tick = 0;
const paintPreview = (view: Surface): void => {
  const t = tokens();
  view.fill({ x: 0, y: 0, width: view.width, height: view.height }, { fg: t.brand.pondTeal, bg: t.surface.sunken });
  const wave = tier >= 1 ? '≈' : '~';
  for (let y = 1; y < view.height; y += 2) for (let x = (y + tick) % 6; x < view.width; x += 6) view.set(x, y, wave, { fg: t.brand.pondTeal });
  const dx = view.width > 4 ? tick % (view.width - 3) : 0;
  view.text(dx, Math.floor(view.height / 2), '<o)', { fg: t.brand.duckYellow, attrs: Attr.Bold });
};

function frame(): boolean {
  if (done) return false;
  tick++;
  const result = ui.paint(root);
  for (const [name, rect] of result.slots) if (name === 'preview') paintPreview(root.view(rect));
  ui.paintOverlays(root);
  const stats = presenter.present(root, { cursor: result.cursor });
  term.setMouseTracking(ui.wantsHover() ? 'motion' : 'drag');
  term.setKeyboardMode(ui.textInputFocused() ? 'text' : 'legacy');
  // The preview animates: keep frames coming at the scheduler's rate.
  // A frame the presenter skipped (waiting for a fence) must be tried again.
  return result.animating || result.slots.has('preview') || stats.skipReason !== undefined;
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
  if (event.type === 'key' && event.action === 'press' && !ui.textInputFocused()) {
    if (event.key === 't' && event.mods === 0) {
      nextTheme();
      scheduler.request(true);
      return;
    }
    if (event.key === 'q' && event.mods === 0 && story === 'gallery') return quit();
  }
  if (event.type === 'key' && event.key === 'c' && (event.mods & Mod.Ctrl) !== 0) return quit();
  ui.dispatch(event);
  scheduler.request(true);
});
term.onCaps((next) => {
  caps = next;
  root.setCaps(surfaceCapsOf(next));
  ui.setTheme(tokens());
});

scheduler.request(true);
await finished;
scheduler.dispose();
ui.unmount();
await presenter.dispose();
term.attachWriter(undefined);
term.restore();
process.exit(0);
