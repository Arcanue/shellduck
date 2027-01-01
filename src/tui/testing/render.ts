/**
 * Test kit: renders a tree into an offscreen root surface and drives it with synthetic input.
 * Snapshots come out as plain text (one line per row, wide glyphs once) and as a style grid where
 * each distinct (fg, bg, attrs) gets a letter and a legend names the theme tokens behind it.
 */

import type { ReactNode } from 'react';

import type { ColorDepth, GlyphTier, KeyEvent, Keymap, MouseButton, MouseInputEvent, RootSurface, Surface, ThemeTokens, WheelDirection } from '../../engine/contracts/index.js';
import { Attr, CELL_WORDS, GRAPHEME_FLAG, META_CONTINUATION, Mod, keyText, parseChord } from '../../engine/contracts/index.js';
import { DEFAULT_KEYMAPS } from '../../engine/input/index.js';
import { createGlyphMeasure, createSurface } from '../../engine/render/index.js';
import type { UiDispatchResult } from '../../hub/contracts/index.js';
import { createUiRoot, type SudocadePaintResult, type SudocadeUiRoot } from '../host/root.js';
import { DUCK } from '../themes/index.js';

/** Options for `renderUi`. */
export interface TestUiOptions {
  readonly width?: number;
  readonly height?: number;
  readonly theme?: ThemeTokens;
  readonly tier?: GlyphTier;
  /** Colours the terminal shows (default 24-bit). */
  readonly colorDepth?: ColorDepth;
  readonly keymaps?: readonly Keymap[];
  /** The clock (default: a manual clock starting at 1000, advanced with `advance`). */
  readonly now?: () => number;
  readonly reducedMotion?: boolean;
  readonly onUnhandledAction?: (action: string) => void;
  /**
   * Plays the slot owners' part of a frame: after each UI paint it is called with every slot's name
   * and a view of its rect, then the root re-applies overlays (`paintOverlays`), like the hub does.
   */
  readonly slotOwner?: (slot: string, view: Surface) => void;
}

/** A rendered test UI. */
export interface TestUi {
  readonly root: SudocadeUiRoot;
  readonly surface: RootSurface;
  /** Unhandled actions, in order. */
  readonly unhandled: string[];
  /** How many times the root asked for a paint. */
  readonly paintRequests: number;
  render(element: ReactNode): void;
  paint(): SudocadePaintResult;
  /** Paints, then returns the screen text (trailing spaces trimmed per row). */
  text(): string;
  /** Screen rows (paints first when the UI is dirty). */
  lines(): string[];
  /** The style grid and its legend (paints first when the UI is dirty). */
  styles(region?: { x: number; y: number; width: number; height: number }): string;
  /** The packed fg, bg and attribute bits of a cell. */
  cell(x: number, y: number): { readonly char: string; readonly fg: number; readonly bg: number; readonly attrs: number };
  /** The first cell where `needle` appears on screen. */
  find(needle: string): { readonly x: number; readonly y: number } | undefined;
  /** Presses a key chord ('enter', 'shift+tab', 'ctrl+k', 'j', '?'). */
  key(spec: string, action?: KeyEvent['action']): UiDispatchResult;
  /** Types text, one key per character. */
  type(text: string): void;
  paste(text: string): UiDispatchResult;
  click(x: number, y: number, button?: MouseButton): UiDispatchResult;
  doubleClick(x: number, y: number): UiDispatchResult;
  move(x: number, y: number): UiDispatchResult;
  /** Press at (x0, y0), drag through to (x1, y1) one cell at a time, release there. */
  drag(x0: number, y0: number, x1: number, y1: number): UiDispatchResult;
  wheel(x: number, y: number, direction: WheelDirection, notches?: number): UiDispatchResult;
  /** Advances the manual clock. */
  advance(ms: number): void;
  resize(width: number, height: number): void;
  /** Switches theme (the style legend follows). */
  setTheme(tokens: ThemeTokens): void;
  unmount(): void;
}

/** Renders `element` into a fresh root (80×24 duck theme by default) and paints once. */
export function renderUi(element: ReactNode, options: TestUiOptions = {}): TestUi {
  let width = options.width ?? 80;
  let height = options.height ?? 24;
  const tier = options.tier ?? 1;
  let clock = 1000;
  const now = options.now ?? (() => clock);
  const measure = createGlyphMeasure();
  const caps = { glyphTier: tier, pixelModes: ['cell'] as const, colorDepth: 'truecolor' as const };
  let surface = createSurface({ size: { width, height }, caps, measure });
  const maps = new Map((options.keymaps ?? DEFAULT_KEYMAPS).map((m) => [m.context, m]));
  for (const m of DEFAULT_KEYMAPS) if (!maps.has(m.context)) maps.set(m.context, m);
  const unhandled: string[] = [];
  let paintRequests = 0;
  let theme = options.theme ?? DUCK;
  const root = createUiRoot({
    size: { width, height },
    theme,
    glyphTier: tier,
    ...(options.colorDepth !== undefined ? { colorDepth: options.colorDepth } : {}),
    measure,
    reducedMotion: options.reducedMotion ?? false,
    keymap: (ctx) => maps.get(ctx),
    requestPaint: () => void paintRequests++,
    onUnhandledAction: (a) => {
      unhandled.push(a);
      options.onUnhandledAction?.(a);
    },
    now,
  });
  const frame = (): SudocadePaintResult => {
    const result = root.paint(surface);
    if (options.slotOwner !== undefined) {
      for (const [name, rect] of result.slots) options.slotOwner(name, surface.view(rect));
      root.paintOverlays(surface);
    }
    return result;
  };
  let mouseTime = 0;
  const mouse = (action: MouseInputEvent['action'], x: number, y: number, button: MouseButton, extra: Partial<MouseInputEvent> = {}): UiDispatchResult => {
    mouseTime += 1;
    return root.dispatch({ type: 'mouse', action, button, x, y, dx: 0, dy: 0, mods: 0, time: now() + mouseTime, ...extra });
  };

  const fresh = (): void => {
    if (root.dirty) frame();
  };
  const lines = (): string[] => {
    fresh();
    const st = surface.storage;
    const out: string[] = [];
    for (let y = 0; y < st.height; y++) {
      let row = '';
      for (let x = 0; x < st.width; x++) {
        const off = (y * st.width + x) * CELL_WORDS;
        if ((st.cells[off + 4]! & META_CONTINUATION) !== 0) continue;
        row += glyphOf(st.cells[off]!, st.graphemes);
      }
      out.push(row.replace(/\s+$/, ''));
    }
    return out;
  };

  const ui: TestUi = {
    root,
    get surface() {
      return surface;
    },
    unhandled,
    get paintRequests() {
      return paintRequests;
    },
    render: (el) => root.render(el),
    paint: () => frame(),
    text: () => {
      frame();
      return lines().join('\n').replace(/\n+$/, '');
    },
    lines,
    styles: (region) => {
      fresh();
      return styleGrid(surface, theme, region);
    },
    cell: (x, y) => {
      fresh();
      const st = surface.storage;
      const off = (y * st.width + x) * CELL_WORDS;
      return { char: glyphOf(st.cells[off]!, st.graphemes), fg: st.cells[off + 1]!, bg: st.cells[off + 2]!, attrs: st.cells[off + 4]! & 0xfff };
    },
    find: (needle) => {
      const rows = lines();
      for (let y = 0; y < rows.length; y++) {
        const i = rows[y]!.indexOf(needle);
        if (i >= 0) return { x: measure.width(rows[y]!.slice(0, i)), y };
      }
      return undefined;
    },
    key: (spec, action = 'press') => root.dispatch(keyEvent(spec, action, now())),
    type: (text) => {
      for (const ch of text) {
        const lower = ch.toLowerCase();
        const shift = ch !== lower;
        root.dispatch({ type: 'key', action: 'press', key: ch === ' ' ? 'space' : lower, code: lower, text: ch, mods: shift ? Mod.Shift : 0, source: 'legacy', time: now() });
      }
    },
    paste: (text) => root.dispatch({ type: 'paste', text, truncated: false, time: now() }),
    click: (x, y, button = 'left') => {
      mouse('down', x, y, button);
      return mouse('up', x, y, button);
    },
    doubleClick: (x, y) => {
      mouse('down', x, y, 'left');
      mouse('up', x, y, 'left');
      mouse('down', x, y, 'left');
      return mouse('up', x, y, 'left');
    },
    move: (x, y) => mouse('move', x, y, 'none'),
    drag: (x0, y0, x1, y1) => {
      mouse('down', x0, y0, 'left');
      let x = x0;
      let y = y0;
      while (x !== x1 || y !== y1) {
        const dx = Math.sign(x1 - x);
        const dy = Math.sign(y1 - y);
        x += dx;
        y += dy;
        mouse('drag', x, y, 'left', { dx, dy });
      }
      return mouse('up', x1, y1, 'left');
    },
    wheel: (x, y, direction, notches = 1) => mouse('wheel', x, y, 'none', { wheel: direction, notches }),
    advance: (ms) => {
      clock += ms;
    },
    resize: (w, h) => {
      width = w;
      height = h;
      surface = createSurface({ size: { width, height }, caps, measure });
      root.resize({ width, height });
    },
    setTheme: (tokens) => {
      theme = tokens;
      root.setTheme(tokens);
    },
    unmount: () => root.unmount(),
  };
  root.render(element);
  frame();
  return ui;
}

/** A key event from a chord spec. */
export function keyEvent(spec: string, action: KeyEvent['action'] = 'press', time = 0): KeyEvent {
  const chord = parseChord(spec);
  if (chord.kind === 'text') return { type: 'key', action, key: chord.text, code: chord.text, text: chord.text, mods: 0, source: 'legacy', time };
  const key = chord.kind === 'key' ? chord.key : chord.code;
  const mods = chord.mods ?? 0;
  const base = { type: 'key' as const, action, key, code: key, mods, source: 'legacy' as const, time };
  const text = action === 'release' ? undefined : keyText(base);
  return text === undefined ? base : { ...base, text };
}

function glyphOf(word: number, pool: { get(id: number): string }): string {
  if ((word & GRAPHEME_FLAG) !== 0) return pool.get(word & 0x7fffffff);
  return word === 0 ? '' : String.fromCodePoint(word);
}

/** Token paths by colour, for legends ("surface.base"). */
function tokenNames(tokens: ThemeTokens): Map<number, string> {
  const out = new Map<number, string>();
  for (const [group, values] of Object.entries(tokens)) {
    if (Array.isArray(values)) values.forEach((c: number, i) => out.has(c) || out.set(c, `${group}.${i}`));
    else for (const [name, c] of Object.entries(values as Record<string, number>)) if (!out.has(c)) out.set(c, `${group}.${name}`);
  }
  return out;
}

const ATTR_NAMES: readonly [number, string][] = [
  [Attr.Bold, 'bold'],
  [Attr.Dim, 'dim'],
  [Attr.Italic, 'italic'],
  [Attr.Inverse, 'inverse'],
  [Attr.Strike, 'strike'],
  [0x38, 'underline'],
];

/** A letter grid of distinct cell styles with a legend naming theme tokens. */
export function styleGrid(surface: RootSurface, tokens: ThemeTokens, region?: { x: number; y: number; width: number; height: number }): string {
  const st = surface.storage;
  const names = tokenNames(tokens);
  const keys = new Map<string, string>();
  const letters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const x0 = region?.x ?? 0;
  const y0 = region?.y ?? 0;
  const x1 = Math.min(st.width, x0 + (region?.width ?? st.width));
  const y1 = Math.min(st.height, y0 + (region?.height ?? st.height));
  const rows: string[] = [];
  for (let y = y0; y < y1; y++) {
    let row = '';
    for (let x = x0; x < x1; x++) {
      const off = (y * st.width + x) * CELL_WORDS;
      const fg = st.cells[off + 1]!;
      const bg = st.cells[off + 2]!;
      const attrs = st.cells[off + 4]! & 0xfff;
      const name = (c: number): string => names.get(c) ?? `#${(c >>> 0).toString(16)}`;
      const attrText = ATTR_NAMES.filter(([bit]) => (attrs & bit) !== 0).map(([, n]) => n).join('+');
      const key = `${name(fg)} on ${name(bg)}${attrText ? ` ${attrText}` : ''}`;
      let letter = keys.get(key);
      if (letter === undefined) {
        letter = letters[keys.size % letters.length]!;
        keys.set(key, letter);
      }
      row += letter;
    }
    rows.push(row);
  }
  const legend = [...keys].map(([k, l]) => `${l}: ${k}`);
  return `${rows.join('\n')}\n--\n${legend.join('\n')}`;
}
