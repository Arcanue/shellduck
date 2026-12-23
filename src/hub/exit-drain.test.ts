// The hub's exit drain (gate §11 O9): the file work after the terminal restore has a time limit, so
// a disk that keeps one step waiting cannot keep the process.
import { describe, expect, it } from 'vitest';

import { HUB_EXIT_DRAIN_MS, HUB_EXIT_SLOW_STEP_MS, describeDrain, drainWithin, type DrainDeps } from './exit-drain.js';

/** A clock and timers the test moves by hand. */
function fakeTime(): DrainDeps & { advance(ms: number): Promise<void> } {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  return {
    now: () => now,
    setTimer(run, ms) {
      const id = next++;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    clearTimer: (id) => void timers.delete(id as number),
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        await settle();
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) break;
        now = due[1].at;
        timers.delete(due[0]);
        due[1].run();
      }
      now = end;
      await settle();
    },
  };
}

/** A step that ends when the test says so (or never). */
function gate(name: string, log: string[]) {
  let open: () => void = () => undefined;
  const done = new Promise<void>((resolve) => (open = resolve));
  return {
    step: {
      name,
      run: () => {
        log.push(`${name}:start`);
        return done.then(() => void log.push(`${name}:end`));
      },
    },
    open,
  };
}

describe('drainWithin()', () => {
  it('runs the steps in order, each after the one before, and reports their times', async () => {
    const time = fakeTime();
    const log: string[] = [];
    const a = gate('ipc', log);
    const b = gate('sessions', log);
    const report = drainWithin([a.step, b.step], 3000, time);
    await time.advance(10);
    expect(log).toEqual(['ipc:start']);
    a.open();
    await time.advance(5);
    expect(log).toEqual(['ipc:start', 'ipc:end', 'sessions:start']);
    b.open();
    await time.advance(0);
    expect(await report).toEqual({ ms: 15, steps: [{ name: 'ipc', ms: 10 }, { name: 'sessions', ms: 5 }], unawaited: [] });
  });

  it('stops waiting when the limit has passed, names the step, and starts the rest without waiting for them', async () => {
    const time = fakeTime();
    const log: string[] = [];
    const a = gate('ipc', log);
    const stuck = gate('sessions', log);
    const c = gate('settings', log);
    const d = gate('library', log);
    let settled = false;
    const pending = drainWithin([a.step, stuck.step, c.step, d.step], 3000, time).then((r) => ((settled = true), r));
    await time.advance(20);
    a.open();
    // The session registry waits for the disk; nothing answers for the rest of the limit.
    await time.advance(2979);
    expect(settled).toBe(false);
    expect(log).toEqual(['ipc:start', 'ipc:end', 'sessions:start']);
    await time.advance(1);
    expect(settled).toBe(true);
    const report = await pending;
    expect(report.gaveUpOn).toBe('sessions');
    expect(report.steps).toEqual([{ name: 'ipc', ms: 20 }]);
    expect(report.unawaited).toEqual(['settings', 'library']);
    expect(report.ms).toBe(3000);
    // The stores still get their flush started: they have until the process ends.
    expect(log).toEqual(['ipc:start', 'ipc:end', 'sessions:start', 'settings:start', 'library:start']);
  });

  it('a step that throws or rejects is recorded and the drain goes on', async () => {
    const time = fakeTime();
    const ran: string[] = [];
    const pending = drainWithin(
      [
        {
          name: 'ipc',
          run: () => {
            throw new Error('EBUSY');
          },
        },
        { name: 'sessions', run: () => Promise.reject(new Error('disk full')) },
        { name: 'settings', run: () => void ran.push('settings') },
      ],
      3000,
      time,
    );
    await time.advance(0);
    const report = await pending;
    expect(report.steps).toEqual([{ name: 'ipc', ms: 0, error: 'EBUSY' }, { name: 'sessions', ms: 0, error: 'disk full' }, { name: 'settings', ms: 0 }]);
    expect(report.gaveUpOn).toBeUndefined();
    expect(ran).toEqual(['settings']);
  });

  it('with real timers: a step that never ends costs the limit, not more', async () => {
    const t0 = performance.now();
    const report = await drainWithin([{ name: 'sessions', run: () => new Promise<void>(() => undefined) }, { name: 'settings', run: () => undefined }], 60);
    const took = performance.now() - t0;
    expect(report.gaveUpOn).toBe('sessions');
    expect(report.unawaited).toEqual(['settings']);
    expect(took).toBeGreaterThanOrEqual(55);
    expect(took).toBeLessThan(1000);
  });

  it('the limit leaves a normal exit alone: it is far above what the steps need', () => {
    expect(HUB_EXIT_DRAIN_MS).toBeGreaterThanOrEqual(2000);
    expect(HUB_EXIT_DRAIN_MS).toBeLessThanOrEqual(5000);
  });
});

describe('describeDrain()', () => {
  it('says nothing about a normal exit', () => {
    expect(describeDrain({ ms: 18, steps: [{ name: 'ipc', ms: 12 }, { name: 'sessions', ms: 6 }], unawaited: [] }, 3000)).toBeUndefined();
  });

  it('names the steps that were slow', () => {
    const line = describeDrain({ ms: 900, steps: [{ name: 'ipc', ms: 12 }, { name: 'sessions', ms: HUB_EXIT_SLOW_STEP_MS + 600 }, { name: 'settings', ms: 3 }], unawaited: [] }, 3000);
    expect(line).toBe('exit waited 900 ms: sessions 850 ms');
  });

  it('names the step the limit ran out on and what was not waited for', () => {
    const line = describeDrain({ ms: 3004, steps: [{ name: 'ipc', ms: 12 }], gaveUpOn: 'sessions', unawaited: ['settings', 'library'] }, 3000);
    expect(line).toBe('exit waited 3004 ms: ipc 12 ms, sessions gave up (limit 3000 ms); not waited for: settings, library');
  });
});
