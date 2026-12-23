import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRegistry } from '../../engine/util/index.js';
import type { AtomicWriter } from '../contracts/home.js';
import type { RefreshReason, SessionSource } from '../contracts/session-registry.js';
import type { SessionRecord } from '../contracts/sessions.js';
import { createRecordPersister } from './persist.js';
import { createSourceHost } from './source-host.js';
import { manualScheduler, record, tempHome, testWriter, type TempHome } from './testkit.js';
import type { BuiltinSourceContext } from './types.js';

let home: TempHome;
beforeEach(() => {
  home = tempHome();
});
afterEach(() => home.cleanup());

describe('createRecordPersister', () => {
  it('writes one record at a time per key, the latest winning', async () => {
    const table = new Map<string, SessionRecord>();
    let release: () => void = () => undefined;
    const inner = testWriter();
    const started: number[] = [];
    const writer: AtomicWriter = {
      writeFile: inner.writeFile,
      async writeJson(target, value) {
        started.push((value as SessionRecord).seq);
        if (started.length === 1) await new Promise<void>((r) => (release = r));
        await inner.writeJson(target, value);
      },
    };
    const p = createRecordPersister({ paths: home.paths, platform: process.platform, writer, current: (k) => table.get(k), log: () => undefined });
    table.set('codex-a', record({ id: 'a', agent: 'codex', seq: 1 }));
    p.persist('codex-a');
    await new Promise((r) => setTimeout(r, 5));
    for (const seq of [2, 3, 4]) {
      table.set('codex-a', record({ id: 'a', agent: 'codex', seq }));
      p.persist('codex-a');
    }
    release();
    await p.settled();
    expect(started).toEqual([1, 4]);
    expect((JSON.parse(readFileSync(join(home.paths.sessions, 'codex-a.json'), 'utf8')) as SessionRecord).seq).toBe(4);
  });

  it('deletes a dropped session after its write, and keeps a revived one', async () => {
    const table = new Map<string, SessionRecord>();
    const p = createRecordPersister({ paths: home.paths, platform: process.platform, writer: testWriter(), current: (k) => table.get(k), log: () => undefined });
    const r = record({ id: 'b', agent: 'codex', seq: 1 });
    table.set('codex-b', r);
    p.persist('codex-b');
    table.delete('codex-b');
    p.remove(r);
    await p.settled();
    expect(existsSync(join(home.paths.sessions, 'codex-b.json'))).toBe(false);
    table.set('codex-b', r);
    p.persist('codex-b');
    p.remove(r);
    await p.settled();
    expect(existsSync(join(home.paths.sessions, 'codex-b.json'))).toBe(true);
  });

  it('logs a failed write and carries on', async () => {
    const logs: string[] = [];
    const writer: AtomicWriter = { writeFile: async () => undefined, writeJson: async () => Promise.reject(new Error('disk full')) };
    const table = new Map([['codex-c', record({ id: 'c', agent: 'codex' })]]);
    const p = createRecordPersister({ paths: home.paths, platform: process.platform, writer, current: (k) => table.get(k), log: (m) => logs.push(m) });
    p.persist('codex-c');
    await p.settled();
    expect(logs).toEqual(['sessions: could not write codex-c: disk full']);
  });
});

describe('createSourceHost', () => {
  function source(id: string, opts: { slow?: boolean; onlyWhenVisible?: boolean; failStart?: boolean } = {}) {
    const reasons: RefreshReason[] = [];
    let active = 0;
    let maxActive = 0;
    const s: SessionSource = {
      id,
      label: id,
      agents: ['x'],
      intervalMs: 100,
      ...(opts.onlyWhenVisible === true ? { onlyWhenVisible: true } : {}),
      async start() {
        if (opts.failStart === true) throw new Error('nope');
        return {
          async refresh(reason) {
            active++;
            maxActive = Math.max(maxActive, active);
            reasons.push(reason);
            if (opts.slow === true) await new Promise((r) => setTimeout(r, 5));
            active--;
          },
          stop: () => undefined,
        };
      },
    };
    return { s, reasons, maxActive: () => maxActive };
  }

  function host(sources: SessionSource[], initiallyVisible = false) {
    let visible = initiallyVisible;
    const registry = createRegistry<SessionSource>('session source', (x) => x.id);
    for (const x of sources) registry.register(x);
    const logs: string[] = [];
    const scheduler = manualScheduler();
    let after = 0;
    const h = createSourceHost({
      sources: registry,
      scheduler,
      context: () => ({}) as unknown as BuiltinSourceContext,
      isVisible: () => visible,
      afterTimer: () => after++,
      log: (m) => logs.push(m),
    });
    return { h, logs, scheduler, registry, after: () => after, setVisible: (on: boolean) => (visible = on) };
  }

  it('never refreshes one source twice at once, and coalesces requests made meanwhile', async () => {
    const a = source('a', { slow: true });
    const { h } = host([a.s]);
    await h.startAll();
    await Promise.all([h.refreshAll('nudge'), h.refreshAll('watch'), h.refreshAll('watch'), h.refreshAll('watch')]);
    expect(a.maxActive()).toBe(1);
    expect(a.reasons.length).toBeLessThanOrEqual(2);
  });

  it('skips only-when-visible sources unless allowed (on screen and focused), and logs a source that fails to start', async () => {
    const vis = source('v', { onlyWhenVisible: true });
    const bad = source('bad', { failStart: true });
    const { h, logs, scheduler, setVisible } = host([vis.s, bad.s]);
    await h.startAll();
    await h.refreshAll('nudge');
    // Neither a 'visible' refresh nor the timer runs it while the registry says no (an unfocused hub).
    await h.refreshAll('visible');
    await h.refreshVisible();
    scheduler.advance(500);
    expect(vis.reasons).toEqual([]);
    setVisible(true);
    await h.refreshVisible();
    expect(vis.reasons).toEqual(['visible']);
    scheduler.advance(100);
    await new Promise((r) => setTimeout(r, 5));
    expect(vis.reasons).toEqual(['visible', 'timer']);
    setVisible(false);
    scheduler.advance(500);
    await new Promise((r) => setTimeout(r, 5));
    expect(vis.reasons).toEqual(['visible', 'timer']);
    expect(logs).toEqual(['sessions/bad: failed to start: nope']);
    await h.stop();
    expect(scheduler.pending()).toBe(0);
  });

  it('polls on the interval and runs maintenance after', async () => {
    const a = source('a');
    const { h, scheduler, after } = host([a.s]);
    await h.startAll();
    scheduler.advance(250);
    await new Promise((r) => setTimeout(r, 5));
    expect(a.reasons).toEqual(['timer', 'timer']);
    expect(after()).toBe(2);
    await h.stop();
  });
});
