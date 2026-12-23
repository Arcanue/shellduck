import { useInput, useStdout, type Key } from 'ink';
import { useEffect, useRef, useState } from 'react';
import { usePaused } from '../app/context.js';
import { inHub } from '../core/mode.js';

export type { Key };

/** setInterval that always calls the latest callback. Pass null delay to stop. */
export function useInterval(cb: () => void, delayMs: number | null): void {
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => {
    if (delayMs === null) return;
    const id = setInterval(() => ref.current(), delayMs);
    return () => clearInterval(id);
  }, [delayMs]);
}

/**
 * Fixed-rate game loop that automatically freezes while the "Claude is done" alert is up.
 * `tick` receives the elapsed ms since the previous tick.
 */
export function useGameLoop(tick: (dtMs: number) => void, fps: number, running = true): void {
  const paused = usePaused();
  const last = useRef(Date.now());
  const active = running && !paused;
  useEffect(() => {
    last.current = Date.now();
  }, [active]);
  useInterval(
    () => {
      const now = Date.now();
      const dt = Math.min(250, now - last.current);
      last.current = now;
      tick(dt);
    },
    active ? Math.round(1000 / fps) : null,
  );
}

const NO_KEY: Key = {
  upArrow: false,
  downArrow: false,
  leftArrow: false,
  rightArrow: false,
  pageDown: false,
  pageUp: false,
  home: false,
  end: false,
  return: false,
  escape: false,
  ctrl: false,
  shift: false,
  tab: false,
  backspace: false,
  delete: false,
  meta: false,
  super: false,
  hyper: false,
  capsLock: false,
  numLock: false,
} as Key;

/**
 * Ink hands printable keys that arrive in one read to the handler as one string ("12", "jjj",
 * "\r\r"), so a fast typist's second key was lost by handlers that compare single characters.
 * Split such a run into one call per key, with Enter, Tab and Backspace as their own keys.
 */
export function splitKeys(input: string, key: Key): [string, Key][] {
  if (input.length <= 1 || key.ctrl || key.meta) return [[input, key]];
  return [...input].map((c): [string, Key] => {
    if (c === '\r' || c === '\n') return ['', { ...NO_KEY, return: true }];
    if (c === '\t') return ['', { ...NO_KEY, tab: true }];
    if (c === '\x7f' || c === '\b') return ['', { ...NO_KEY, backspace: true }];
    return [c, { ...NO_KEY, shift: /[A-Z]/.test(c) }];
  });
}

/**
 * The keys one Ink input event stands for. A key *release* is no key: the classic games never ask
 * for release events, but the hub runs with the kitty keyboard protocol's event types on, and a
 * release that the terminal encodes just before the hub hands the terminal to a classic game
 * (the Enter that launched it, let go a moment later) reaches the game. Ink parses
 * `CSI 13;1:3u` as `return`, so without this the game took it as a second Enter (Block Drop left
 * its title screen by itself, a menu picked its first row).
 */
export function keysOf(input: string, key: Key): [string, Key][] {
  if (key.eventType === 'release') return [];
  return splitKeys(input, key);
}

/** useInput with key runs split into single keys (see splitKeys) and key releases dropped. */
export function useKeys(handler: (input: string, key: Key) => void, options: { isActive?: boolean } = {}): void {
  useInput((input, key) => {
    for (const [i, k] of keysOf(input, key)) handler(i, k);
  }, options);
}

/** Keyboard input for games: disabled while the app shows an alert over the game. */
export function useGameInput(handler: (input: string, key: Key) => void, enabled = true): void {
  const paused = usePaused();
  useKeys(handler, { isActive: enabled && !paused });
}

export function useTerminalSize(): { columns: number; rows: number } {
  const { stdout } = useStdout();
  const [size, setSize] = useState({ columns: stdout.columns || 80, rows: stdout.rows || 24 });
  useEffect(() => {
    const onResize = () => setSize({ columns: stdout.columns || 80, rows: stdout.rows || 24 });
    stdout.on('resize', onResize);
    return () => {
      stdout.off('resize', onResize);
    };
  }, [stdout]);
  return size;
}

/** Space available to a game screen (terminal minus the app header line and one spare line). */
export function useGameArea(): { columns: number; rows: number } {
  const { columns, rows } = useTerminalSize();
  // The legacy header takes a row, and one row stays free so Ink never fills the screen (a full
  // screen makes it clear and redraw every frame). In the hub (no header) the game gets that row.
  return { columns, rows: Math.max(10, rows - (inHub() ? 1 : 2)) };
}

/** Tick counter for simple animations (blinking, shimmer). */
export function useFrame(intervalMs = 120): number {
  const [f, setF] = useState(0);
  useInterval(() => setF((x) => x + 1), intervalMs);
  return f;
}
