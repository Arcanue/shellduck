// The classic games' way out (CR-10): ended by a signal while a frame is still queued for the
// terminal, the run used to write its restore behind that frame and call process.exit(0) at once,
// which dropped both. The terminal stayed on the alternate screen with the cursor hidden.
import { describe, expect, it } from 'vitest';

import { EXIT_FLUSH_MS, SIGNAL_EXIT_CODES, installRestore, type RestoreTarget } from './run.js';

/** A process whose terminal takes writes only when the test says so (`flush`). */
function fakeProcess() {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const queued: { text: string; done?: () => void }[] = [];
  const written: string[] = [];
  const exits: number[] = [];
  const errors: string[] = [];
  const timers: { fn: () => void; ms: number; id: number; cleared: boolean }[] = [];
  let unregistered = 0;
  const target: RestoreTarget = {
    write: (text, done) => void queued.push({ text, ...(done !== undefined ? { done } : {}) }),
    on: (event, listener) => void listeners.set(event, [...(listeners.get(event) ?? []), listener]),
    exit: (code) => void exits.push(code),
    setTimeout: (fn, ms) => {
      const t = { fn, ms, id: timers.length + 1, cleared: false };
      timers.push(t);
      return t.id;
    },
    clearTimeout: (id) => {
      const t = timers.find((x) => x.id === id);
      if (t !== undefined) t.cleared = true;
    },
    error: (...args) => void errors.push(args.map(String).join(' ')),
  };
  return {
    target,
    queued,
    written,
    exits,
    errors,
    timers,
    unregister: () => void unregistered++,
    unregistered: () => unregistered,
    emit: (event: string, ...args: unknown[]) => (listeners.get(event) ?? []).forEach((l) => l(...args)),
    /** The terminal takes everything queued, in order. */
    flush: () => {
      for (const q of queued.splice(0)) {
        written.push(q.text);
        q.done?.();
      }
    },
    /** The cap timer fires (the terminal took nothing in time). */
    fireTimers: () => timers.filter((t) => !t.cleared).forEach((t) => t.fn()),
  };
}

describe('installRestore (classic games)', () => {
  for (const sig of ['SIGTERM', 'SIGHUP', 'SIGINT'] as const) {
    it(`${sig}: queues the restore, stops drawing, and exits ${SIGNAL_EXIT_CODES[sig]} only once the terminal has it`, () => {
      const p = fakeProcess();
      const guard = installRestore(p.target, p.unregister);
      expect(guard.ending).toBe(false);
      p.emit(sig);
      // Nothing more may be drawn, the restore is queued, and the process is still alive.
      expect(guard.ending).toBe(true);
      expect(p.queued.map((q) => q.text).join('')).toContain('\x1b[?1049l');
      expect(p.exits).toEqual([]);
      expect(p.unregistered()).toBe(1);
      // The terminal takes the bytes: now it exits, as stopped by that signal.
      p.flush();
      expect(p.exits).toEqual([SIGNAL_EXIT_CODES[sig]]);
      const out = p.written.join('');
      // An open synchronized update is ended and the colours reset before the screen is left.
      expect(out.indexOf('\x1b[?2026l')).toBeGreaterThanOrEqual(0);
      expect(out.indexOf('\x1b[?2026l')).toBeLessThan(out.indexOf('\x1b[?1049l'));
      expect(out).toContain('\x1b[?25h');
      expect(out).toContain('\x1b[0m');
      // The cap was cancelled, and Node's 'exit' event (fired by the exit) writes nothing twice.
      expect(p.timers.every((t) => t.cleared)).toBe(true);
      p.emit('exit', SIGNAL_EXIT_CODES[sig]);
      expect(p.queued).toEqual([]);
      expect(p.exits.length).toBe(1);
    });
  }

  it('exits after EXIT_FLUSH_MS when the terminal takes nothing any more (the window closed)', () => {
    const p = fakeProcess();
    installRestore(p.target, p.unregister);
    p.emit('SIGHUP');
    expect(p.exits).toEqual([]);
    expect(p.timers.map((t) => t.ms)).toEqual([EXIT_FLUSH_MS]);
    p.fireTimers();
    expect(p.exits).toEqual([129]);
    // A write that completes afterwards does not exit a second time.
    p.flush();
    expect(p.exits).toEqual([129]);
  });

  it('a second signal while the first is being flushed changes nothing', () => {
    const p = fakeProcess();
    installRestore(p.target, p.unregister);
    p.emit('SIGTERM');
    p.emit('SIGHUP');
    p.emit('SIGTERM');
    expect(p.queued.length).toBe(1);
    p.flush();
    expect(p.exits).toEqual([143]);
  });

  it('a normal end restores once, and a signal after it exits at once', () => {
    const p = fakeProcess();
    const guard = installRestore(p.target, p.unregister);
    guard.restore();
    guard.restore();
    expect(p.queued.length).toBe(1);
    p.flush();
    expect(p.exits).toEqual([]);
    p.emit('SIGTERM');
    expect(p.exits).toEqual([143]);
    expect(p.queued).toEqual([]);
    expect(p.unregistered()).toBe(1);
  });

  it('a crash restores first, then says what happened, then exits 1', () => {
    const p = fakeProcess();
    installRestore(p.target, p.unregister);
    p.emit('uncaughtException', new Error('boom'));
    expect(p.exits).toEqual([]);
    expect(p.errors).toEqual([]);
    p.flush();
    expect(p.written.join('')).toContain('\x1b[?1049l');
    expect(p.errors.join('\n')).toContain('boom');
    expect(p.exits).toEqual([1]);
  });
});
