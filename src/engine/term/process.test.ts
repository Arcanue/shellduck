import { describe, expect, it } from 'vitest';
import { exitSignals, installExitHooks, nodeProcess, type ExitHookHandlers } from './process.js';
import { FakeProcess } from './testkit.js';

function handlers(overrides: Partial<ExitHookHandlers> = {}) {
  const log: string[] = [];
  const h: ExitHookHandlers = {
    restore: () => void log.push('restore'),
    suspend: () => {
      log.push('suspend');
      return 0;
    },
    resume: () => void log.push('resume'),
    ...overrides,
  };
  return { h, log };
}

describe('exitSignals', () => {
  it('listens for SIGBREAK instead of SIGQUIT on Windows', () => {
    expect(exitSignals('linux')).toEqual(['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']);
    expect(exitSignals('win32')).toEqual(['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']);
  });
});

describe('installExitHooks', () => {
  it('restores on exit and on uncaught exceptions', () => {
    const proc = new FakeProcess();
    const { h, log } = handlers();
    installExitHooks(proc, h);
    proc.emit('exit', 0);
    proc.emit('uncaughtExceptionMonitor', new Error('boom'), 'uncaughtException');
    expect(log).toEqual(['restore', 'restore']);
  });

  it('restores, removes itself and re-raises a terminating signal', () => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']) {
      const proc = new FakeProcess();
      const { h, log } = handlers();
      installExitHooks(proc, h);
      proc.emit(signal);
      expect(log).toEqual(['restore']);
      expect(proc.kills).toEqual([[proc.pid, signal]]);
      expect(proc.totalListeners).toBe(0);
    }
  });

  it('lets the app exit by itself after a signal', () => {
    const proc = new FakeProcess();
    const seen: string[] = [];
    const { h, log } = handlers({ onSignal: (s) => seen.push(s) > 0 });
    installExitHooks(proc, h);
    proc.emit('SIGTERM');
    expect(log).toEqual(['restore']);
    expect(seen).toEqual(['SIGTERM']);
    expect(proc.kills).toEqual([]);
    expect(proc.listenerCount('exit')).toBe(1);
  });

  it('stops with SIGSTOP after suspending on SIGTSTP, and resumes on SIGCONT', () => {
    const proc = new FakeProcess();
    const { h, log } = handlers();
    installExitHooks(proc, h);
    proc.emit('SIGTSTP');
    expect(log).toEqual(['suspend']);
    expect(proc.kills).toEqual([[proc.pid, 'SIGSTOP']]);
    proc.emit('SIGCONT');
    expect(log).toEqual(['suspend', 'resume']);
  });

  /** A manual `schedule`: timers fire only when the test says so, and honour cancellation. */
  function manualSchedule() {
    const timers: { ms: number; run: () => void; cancelled: boolean }[] = [];
    const schedule = (ms: number, run: () => void): (() => void) => {
      const timer = { ms, run, cancelled: false };
      timers.push(timer);
      return () => void (timer.cancelled = true);
    };
    const fireAll = (): void => {
      for (const t of timers.splice(0)) if (!t.cancelled) t.run();
    };
    return { timers, schedule, fireAll };
  }

  it('waits for the writer before stopping when suspend asks for it', () => {
    const proc = new FakeProcess();
    const clock = manualSchedule();
    const { h } = handlers({ suspend: () => 50 });
    installExitHooks(proc, h, clock.schedule);
    proc.emit('SIGTSTP');
    expect(proc.kills).toEqual([]);
    expect(clock.timers[0]?.ms).toBe(50);
    clock.fireAll();
    expect(proc.kills).toEqual([[proc.pid, 'SIGSTOP']]);
  });

  it('cancels its pending SIGSTOP when SIGCONT arrives first (regression: stopped after re-entering)', () => {
    const proc = new FakeProcess();
    const clock = manualSchedule();
    const { h, log } = handlers({ suspend: () => (log.push('suspend'), 50) });
    installExitHooks(proc, h, clock.schedule);
    proc.emit('SIGTSTP');
    proc.emit('SIGCONT');
    expect(log).toEqual(['suspend', 'resume']);
    clock.fireAll();
    // The app re-entered on SIGCONT: a late SIGSTOP would leave the shell a raw, game-mode terminal.
    expect(proc.kills).toEqual([]);
    // The next SIGTSTP still stops normally.
    proc.emit('SIGTSTP');
    clock.fireAll();
    expect(proc.kills).toEqual([[proc.pid, 'SIGSTOP']]);
  });

  it('cancels a pending SIGSTOP when uninstalled', () => {
    const proc = new FakeProcess();
    const clock = manualSchedule();
    const uninstall = installExitHooks(proc, handlers({ suspend: () => 50 }).h, clock.schedule);
    proc.emit('SIGTSTP');
    uninstall();
    clock.fireAll();
    expect(proc.kills).toEqual([]);
  });

  describe('the stop handshake (replies in flight are read before going cooked)', () => {
    it('stops as soon as the app calls stopNow, with beforeStop right before the SIGSTOP', () => {
      const proc = new FakeProcess();
      const clock = manualSchedule();
      let stopNow: (() => void) | undefined;
      const { h, log } = handlers({
        suspend: (now) => {
          stopNow = now;
          log.push('suspend');
          return 300;
        },
        beforeStop: () => void log.push(`beforeStop kills=${proc.kills.length}`),
      });
      installExitHooks(proc, h, clock.schedule);
      proc.emit('SIGTSTP');
      expect(proc.kills).toEqual([]);
      stopNow!();
      expect(log).toEqual(['suspend', 'beforeStop kills=0']);
      expect(proc.kills).toEqual([[proc.pid, 'SIGSTOP']]);
      // The fallback timer was cancelled, and a second stopNow does nothing.
      clock.fireAll();
      stopNow!();
      expect(proc.kills).toHaveLength(1);
    });

    it('falls back to the timer, still through beforeStop', () => {
      const proc = new FakeProcess();
      const clock = manualSchedule();
      const { h, log } = handlers({ suspend: () => 300, beforeStop: () => void log.push('beforeStop') });
      installExitHooks(proc, h, clock.schedule);
      proc.emit('SIGTSTP');
      clock.fireAll();
      expect(log).toEqual(['beforeStop']);
      expect(proc.kills).toEqual([[proc.pid, 'SIGSTOP']]);
    });

    it('ignores stopNow after a SIGCONT cancelled the stop', () => {
      const proc = new FakeProcess();
      const clock = manualSchedule();
      let stopNow: (() => void) | undefined;
      const { h, log } = handlers({ suspend: (now) => ((stopNow = now), 300), beforeStop: () => void log.push('beforeStop') });
      installExitHooks(proc, h, clock.schedule);
      proc.emit('SIGTSTP');
      proc.emit('SIGCONT');
      stopNow!();
      clock.fireAll();
      expect(proc.kills).toEqual([]);
      expect(log).toEqual(['resume']);
    });

    it('still stops when suspend closed the session (and so uninstalled the hooks) on the way', () => {
      const proc = new FakeProcess();
      const clock = manualSchedule();
      let uninstall = (): void => {};
      const { h } = handlers({
        suspend: () => {
          uninstall();
          return 300;
        },
      });
      uninstall = installExitHooks(proc, h, clock.schedule);
      proc.emit('SIGTSTP');
      expect(proc.kills).toEqual([[proc.pid, 'SIGSTOP']]);
    });
  });

  it('uses the soft restore when the app exits by itself, and the full one before re-raising', () => {
    const proc = new FakeProcess();
    const { h, log } = handlers({ restoreSoon: () => void log.push('restoreSoon'), onSignal: () => true });
    installExitHooks(proc, h);
    proc.emit('SIGTERM');
    expect(log).toEqual(['restoreSoon']);
    expect(proc.kills).toEqual([]);

    const proc2 = new FakeProcess();
    const second = handlers({ restoreSoon: () => void second.log.push('restoreSoon'), onSignal: () => false });
    installExitHooks(proc2, second.h);
    proc2.emit('SIGTERM');
    expect(second.log).toEqual(['restoreSoon', 'restore']);
    expect(proc2.kills).toEqual([[proc2.pid, 'SIGTERM']]);
  });

  it('installs no job-control hooks on Windows', () => {
    const proc = new FakeProcess('win32');
    installExitHooks(proc, handlers().h);
    expect(proc.listenerCount('SIGTSTP')).toBe(0);
    expect(proc.listenerCount('SIGCONT')).toBe(0);
    expect(proc.listenerCount('SIGBREAK')).toBe(1);
    expect(proc.listenerCount('SIGQUIT')).toBe(0);
  });

  it('survives signals that cannot be listened for', () => {
    const proc = new FakeProcess();
    const on = proc.on.bind(proc);
    proc.on = (event, listener) => {
      if (event === 'SIGHUP') throw new Error('not supported');
      return on(event, listener);
    };
    const { h, log } = handlers();
    installExitHooks(proc, h);
    proc.emit('SIGINT');
    expect(log).toEqual(['restore']);
  });

  it('uninstalls everything, idempotently', () => {
    const proc = new FakeProcess();
    const uninstall = installExitHooks(proc, handlers().h);
    expect(proc.totalListeners).toBeGreaterThan(0);
    uninstall();
    uninstall();
    expect(proc.totalListeners).toBe(0);
  });
});

describe('nodeProcess', () => {
  it('wraps the real process without touching it', () => {
    const p = nodeProcess();
    expect(p.pid).toBe(process.pid);
    expect(p.platform).toBe(process.platform);
    const listener = (): void => {};
    p.on('SIGUSR2', listener);
    expect(process.listeners('SIGUSR2')).toContain(listener);
    p.removeListener('SIGUSR2', listener);
    expect(process.listeners('SIGUSR2')).not.toContain(listener);
  });
});
