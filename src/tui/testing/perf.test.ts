/**
 * Performance budget (hub.md §9.4): a full chrome re-render at 160×48 (React render, layout and a
 * whole-screen paint) takes at most 2 ms; an idle frame costs next to nothing.
 *
 * Two kinds of checks (SH-21: wall-clock medians failed under `npm test` load, 2.4–4.1 ms):
 * - **Work counts** always run and do not depend on the machine: an idle frame does no work and
 *   returns the same result, moving the selection repaints the rows that changed (not the screen), and a new
 *   node crosses into yoga only for the props it sets.
 * - **Wall-clock budgets** run when SUDOCADE_PERF=1 (`SUDOCADE_PERF=1 npx vitest run src/tui/testing/perf.test.ts`),
 *   on a quiet machine: medians over many runs after a warm-up. SUDOCADE_PERF_SLACK scales them.
 *   They time React's production build, the one the bundle ships (tsdown defines NODE_ENV): the
 *   development build vitest loads by default takes about twice as long (3.5 ms for the chrome).
 *   The hub's input-to-paint check at 160×48 is in src/hub/hub.harness.test.ts (same switch).
 */

import { describe, expect, it, vi } from 'vitest';

import type { RootSurface } from '../../engine/contracts/index.js';
import { h } from '../components/primitives.js';
import { applyLayoutProps, type YogaNode } from '../host/yoga.js';
import { builtinTheme } from '../themes/index.js';
import { renderUi } from './render.js';
import { ChromeStory } from './stories.js';

// Before the imports load React: the timed checks measure the build that ships.
vi.hoisted(() => {
  if (process.env.SUDOCADE_PERF === '1') process.env.NODE_ENV = 'production';
});

const TIMED = process.env.SUDOCADE_PERF === '1';
const SLACK = Number(process.env.SUDOCADE_PERF_SLACK ?? (process.env.CI !== undefined ? 2 : 1)) || 1;
const BUDGET_MS = 2 * SLACK;

function median(samples: number[]): number {
  const s = [...samples].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

/** Runs `step` `warm + runs` times; the median of the timed runs. */
function measure(runs: number, warm: number, step: (i: number) => void): number {
  const samples: number[] = [];
  for (let i = 0; i < warm + runs; i++) {
    const t = performance.now();
    step(i);
    const dt = performance.now() - t;
    if (i >= warm) samples.push(dt);
  }
  return median(samples);
}

/** Rows the last paint marked dirty (the presenter re-encodes exactly these). */
function dirtyRows(surface: RootSurface): number {
  const d = surface.storage.damage;
  if (d.full) return surface.height;
  let rows = 0;
  for (let y = 0; y < d.start.length; y++) if (d.start[y]! >= 0 && d.end[y]! > d.start[y]!) rows++;
  return rows;
}

describe('chrome work at 160×48 (counts, not clocks)', () => {
  it('does no work on an idle frame: the same result, nothing dirty', () => {
    const ui = renderUi(h(ChromeStory, {}), { width: 160, height: 48 });
    const first = ui.paint();
    ui.surface.storage.damage.reset();
    for (let i = 0; i < 50; i++) expect(ui.paint()).toBe(first);
    expect(ui.surface.storage.damage.any).toBe(false);
  });

  // Regression (SH-21): every commit damaged the root box, so one selection step repainted 48 of 48 rows.
  it('moves the selection with a partial paint (the rows that changed, not the screen)', () => {
    const ui = renderUi(h(ChromeStory, {}), { width: 160, height: 48 });
    ui.paint();
    // The sessions list: the row left and the row entered.
    expect(ui.root.focus('sessions')).toBe(true);
    ui.paint();
    for (let i = 0; i < 6; i++) {
      ui.surface.storage.damage.reset();
      ui.key(i % 2 === 0 ? 'down' : 'up');
      expect(ui.paint().changed).toBe(true);
      expect(dirtyRows(ui.surface), 'rows repainted for one step in the list').toBe(2);
    }
    // The games grid: two cells and the preview beside them (its placeholder names the game). The
    // header, the sidebar's columns and the hint bar are not repainted.
    expect(ui.root.focus('games')).toBe(true);
    ui.paint();
    const sidebar = 26;
    for (let i = 0; i < 6; i++) {
      ui.surface.storage.damage.reset();
      ui.key(i % 2 === 0 ? 'down' : 'up');
      expect(ui.paint().changed).toBe(true);
      const d = ui.surface.storage.damage;
      expect(d.full).toBe(false);
      const dirty = (y: number): boolean => d.start[y]! >= 0 && d.end[y]! > d.start[y]!;
      expect(dirtyRows(ui.surface)).toBeGreaterThan(0);
      expect(dirty(0), 'header row').toBe(false);
      expect(dirty(ui.surface.height - 1), 'hint bar').toBe(false);
      for (let y = 0; y < ui.surface.height; y++) if (dirty(y)) expect(d.start[y]!, `row ${y} starts right of the sidebar`).toBeGreaterThanOrEqual(sidebar);
    }
  });

  // Regression (SH-21): every new node made ~45 yoga calls (one per layout prop, set or not); a
  // section switch mounting a few hundred nodes spent most of its 6–19 ms there.
  it('sets only the layout props a new node has', () => {
    const calls: string[] = [];
    const node = new Proxy({} as YogaNode, {
      get: (_t, key) => (...args: unknown[]) => {
        calls.push(`${String(key)}(${args.map((a) => String(a)).join(',')})`);
      },
    });
    expect(applyLayoutProps(node, { flexGrow: 1, paddingX: 1 }, undefined, true)).toBe(true);
    expect(calls).toEqual(['setFlexGrow(1)', 'setPadding(6,1)']);
    calls.length = 0;
    expect(applyLayoutProps(node, {}, undefined, false)).toBe(true);
    expect(calls).toEqual([]);
    // An update still clears what was unset.
    expect(applyLayoutProps(node, {}, { flexGrow: 1 }, true)).toBe(true);
    expect(calls).toEqual(['setFlexGrow(0)']);
  });
});

describe.runIf(TIMED)('chrome timing at 160×48 (SUDOCADE_PERF=1)', () => {
  const duck = builtinTheme('duck').tokens;
  const codex = builtinTheme('codex').tokens;

  it(`re-renders the whole chrome in ≤ ${BUDGET_MS} ms`, () => {
    const ui = renderUi(h(ChromeStory, {}), { width: 160, height: 48 });
    // A new element tree every time (every component renders), then layout and a full paint.
    const ms = measure(150, 50, (i) => {
      ui.render(h(ChromeStory, { toasts: i % 2 === 0 ? [] : [{ id: `t${i}`, level: 'info', text: 'Saved', createdAt: 0, ttlMs: 1000 }] }));
      ui.setTheme(i % 2 === 0 ? codex : duck);
      expect(ui.paint().changed).toBe(true);
    });
    expect(ms).toBeLessThanOrEqual(BUDGET_MS);
  });

  it(`moves the selection (render, layout, partial paint) in ≤ ${BUDGET_MS} ms`, () => {
    const ui = renderUi(h(ChromeStory, {}), { width: 160, height: 48 });
    const ms = measure(150, 50, (i) => {
      ui.key(i % 2 === 0 ? 'right' : 'left');
      ui.paint();
    });
    expect(ms).toBeLessThanOrEqual(BUDGET_MS);
  });

  it('spends next to nothing on an idle frame', () => {
    const ui = renderUi(h(ChromeStory, {}), { width: 160, height: 48 });
    const first = ui.paint();
    const ms = measure(500, 50, () => {
      expect(ui.paint()).toBe(first);
    });
    expect(ms).toBeLessThan(0.05 * SLACK);
  });
});
