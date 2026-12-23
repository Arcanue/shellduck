/** Test help for the hub's screens: open one, move the clock, press keys, clean up. */

import { afterEach } from 'vitest';

import { renderShell, type RenderedShell, type RenderShellOptions } from './render-shell.js';

export interface Page extends RenderedShell {
  /** Presses each key ("down", "enter", "/") in turn. */
  keys(...keys: string[]): void;
  /** Lets `ms` go by in frames, so what moves arrives. */
  pass(ms: number): void;
  /** Clicks the first place showing `needle`: on the page if it is there, else in the row of tabs. */
  press(needle: string): void;
}

let open: RenderedShell[] = [];

/** Unmounts what a test opened. Call it once per test file. */
export function closePagesAfterEach(): void {
  afterEach(() => {
    for (const s of open) s.done();
    open = [];
  });
}

/**
 * Opens the page `at` ('' is Home) at 160×48, the size the hub asks for. Titles are pictures there;
 * pass `tier: 0` to read them as text.
 */
export function openPage(at: string, options: Omit<RenderShellOptions, 'at'> = {}): Page {
  const s: RenderedShell = renderShell('games', { width: 160, height: 48, ...options, ...(at !== '' ? { at } : {}) });
  open.push(s);
  s.ui.paint();
  return {
    ui: s.ui,
    services: s.services,
    props: s.props,
    sent: s.sent,
    text: s.text,
    lines: s.lines,
    find: s.find,
    done: s.done,
    get commands() {
      return s.commands;
    },
    get overlayOpen() {
      return s.overlayOpen;
    },
    keys(...keys) {
      for (const k of keys) {
        s.ui.key(k);
        s.ui.paint();
      }
    },
    pass(ms) {
      for (let left = ms; left > 0; left -= 33) {
        s.services.clock.advance(Math.min(33, left));
        s.ui.paint();
      }
    },
    press(needle) {
      const row = s.lines().findIndex((l, y) => y > 0 && l.includes(needle));
      const at = row > 0 ? { x: s.lines()[row]!.indexOf(needle), y: row } : s.find(needle);
      if (at === undefined) throw new Error(`"${needle}" is not on screen:\n${s.text()}`);
      s.ui.click(at.x, at.y);
      s.ui.paint();
    },
  };
}
