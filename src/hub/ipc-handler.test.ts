import { describe, expect, it } from 'vitest';

import type { GameSlot, HubNotice, JumpResult, SessionView } from './contracts/index.js';
import { createHubBus } from './contracts/index.js';
import { createIpcHandler, hubStatusReport, slotSummary } from './ipc-handler.js';
import { HubOpError } from './ipc/index.js';

const INFO = { connection: 1 };

function setup(slot: GameSlot = { status: 'idle' }, canSuspend = true, saves: boolean = true) {
  const bus = createHubBus();
  const notices: HubNotice[] = [];
  bus.onNotice((n) => notices.push(n));
  const launched: string[] = [];
  const handled: string[] = [];
  const seen: string[] = [];
  const exits: string[] = [];
  const order: string[] = [];
  let jumps = 0;
  let current = slot;
  const views: SessionView[] = [];
  const handler = createIpcHandler({
    version: '0.3.0',
    pid: 42,
    startedAt: 1000,
    bus,
    games: {
      slot: () => current,
      launch: async (id) => {
        launched.push(id);
        if (id === 'busy') return { ok: false, started: false, message: 'A classic game has the terminal; quit it first.' };
        const replaced = current.status !== 'idle' ? current.gameId : undefined;
        current = { status: 'running', gameId: id, runtime: 'engine', startedAt: 1 };
        return { ok: true, started: true, ...(replaced !== undefined ? { replaced } : {}) };
      },
      pauseForJump: () => void jumps++,
      handle: (cmd) => void handled.push(cmd.type),
      canSuspend: () => canSuspend,
      shutdown: async () => {
        order.push('save');
        const live = current.status !== 'idle';
        current = { status: 'idle' };
        return { saved: live && saves };
      },
    },
    catalog: { get: (id: string) => (id === 'nope' ? undefined : { info: { title: id === 'cloud-hopper' ? 'Cloud Hopper' : id === 'snake' ? 'Snake' : id } }) },
    sessions: {
      list: () => views,
      counts: () => ({ needsYou: 0, working: 0, done: 0, idle: 0, error: 0, total: 0 }) as never,
      markSeen: (key) => void seen.push(key),
      refresh: async () => undefined,
      get: (key) => (key === 'claude-abc' ? ({ key } as SessionView) : undefined),
    },
    focusSelf: async (): Promise<JumpResult> => ({ ok: false, precision: 'none', attempts: [], directions: 'Switch to the window titled "Ducky Games".' }),
    terminal: 'ghostty',
    requestExit: (r) => {
      exits.push(r);
      order.push(`exit:${r}`);
    },
    log: () => undefined,
  });
  return { handler, notices, launched, handled, seen, exits, order, jumps: () => jumps };
}

describe('the hub’s IPC answers', () => {
  it('focus tells the shell, marks the asking session seen and raises the window', async () => {
    const t = setup({ status: 'paused', gameId: 'snake', runtime: 'engine', startedAt: 1, pausedBy: 'session-jump', menuOpen: true });
    const reply = await t.handler.focus({ v: 1, id: 1, op: 'focus', token: 'x', from: 'claude', session: 'abc' } as never, INFO);
    expect(reply).toEqual({ hubVersion: '0.3.0', precision: 'none', game: { status: 'paused', gameId: 'snake', runtime: 'engine' }, directions: 'Switch to the window titled "Ducky Games".' });
    expect(t.notices).toContainEqual({ type: 'ipc.focus', from: 'claude', session: 'abc' });
    expect(t.seen).toEqual(['claude-abc']);
    // A paused game stays paused: the user resumes it with one key.
    expect(t.launched).toEqual([]);
  });

  it('open starts the game (or says why not) and reports what it replaced', async () => {
    const t = setup({ status: 'running', gameId: 'cloud-hopper', runtime: 'engine', startedAt: 1 });
    const reply = await t.handler.open({ op: 'open', game: 'snake', from: 'shell' } as never, INFO);
    expect(reply).toMatchObject({ started: true, replaced: 'cloud-hopper', game: { status: 'running', gameId: 'snake' }, gameTitle: 'Snake' });
    await expect(t.handler.open({ op: 'open', game: 'nope', from: 'shell' } as never, INFO)).rejects.toMatchObject({ code: 'unknown-game' });
    await expect(t.handler.open({ op: 'open', game: 'busy', from: 'shell' } as never, INFO)).rejects.toBeInstanceOf(HubOpError);
  });

  it('open of the game already in the slot (paused or running) neither restarts it nor drops its progress', async () => {
    for (const slot of [
      { status: 'paused', gameId: 'snake', runtime: 'engine', startedAt: 1, pausedBy: 'session-jump', menuOpen: true },
      { status: 'running', gameId: 'snake', runtime: 'engine', startedAt: 1 },
    ] as const) {
      const t = setup(slot);
      const reply = await t.handler.open({ op: 'open', game: 'snake', from: 'claude' } as never, INFO);
      expect(t.launched).toEqual([]);
      // RT-20: the title from the hub's catalog, for "Snake is paused in the hub window".
      expect(reply).toMatchObject({ started: false, game: { status: slot.status, gameId: 'snake' }, gameTitle: 'Snake' });
      expect(reply).not.toHaveProperty('replaced');
    }
  });

  it('pause pauses for a jump or opens the menu', async () => {
    const t = setup({ status: 'running', gameId: 'snake', runtime: 'engine', startedAt: 1 });
    await t.handler.pause({ op: 'pause', reason: 'session-jump' } as never, INFO);
    await t.handler.pause({ op: 'pause' } as never, INFO);
    expect(t.jumps()).toBe(1);
    expect(t.handled).toEqual(['game.pause']);
  });

  it('restart is refused while a live game cannot be saved; quit always ends the hub', async () => {
    const busy = setup({ status: 'running', gameId: 'chess', runtime: 'classic', startedAt: 1 }, false);
    await expect(busy.handler.restart({ op: 'restart', reason: 'upgrade' } as never, INFO)).rejects.toBeInstanceOf(HubOpError);
    expect(busy.exits).toEqual([]);
    const ok = setup({ status: 'running', gameId: 'snake', runtime: 'engine', startedAt: 1 });
    expect(await ok.handler.restart({ op: 'restart', reason: 'user' } as never, INFO)).toEqual({ restarting: true, saved: true });
    expect(await ok.handler.quit({ op: 'quit' } as never, INFO)).toEqual({ quitting: true });
    expect(ok.exits).toEqual(['restart', 'quit']);
  });

  // RT-19 (DEC-7): catches a revert to the old wording that promised a later restart.
  it('the busy refusal promises no later restart', async () => {
    const busy = setup({ status: 'running', gameId: 'chess', runtime: 'classic', startedAt: 1 }, false);
    const error = await Promise.resolve(busy.handler.restart({ op: 'restart', reason: 'upgrade' } as never, INFO)).then(
      () => undefined,
      (e: unknown) => e as HubOpError,
    );
    expect(error?.code).toBe('busy');
    expect(error?.message).not.toMatch(/restarts when|once the game|later|when it ends/i);
  });

  // RT-19: catches a revert to `saved` predicted from the slot before the save ran.
  it('restart saves before it answers, and `saved` is the save\'s own result', async () => {
    const failed = setup({ status: 'running', gameId: 'snake', runtime: 'engine', startedAt: 1 }, true, false);
    expect(await failed.handler.restart({ op: 'restart', reason: 'upgrade' } as never, INFO)).toEqual({ restarting: true, saved: false });
    expect(failed.order).toEqual(['save', 'exit:restart']);
    const idle = setup();
    expect(await idle.handler.restart({ op: 'restart', reason: 'upgrade' } as never, INFO)).toEqual({ restarting: true, saved: false });
    expect(idle.order).toEqual(['exit:restart']);
  });

  it('status reports the hub and the sessions', () => {
    const report = hubStatusReport({ version: '0.3.0', pid: 42, startedAt: 1000, terminal: 'ghostty', games: { slot: () => ({ status: 'idle' }) } as never, sessions: { list: () => [], counts: () => ({ total: 0 }) } as never });
    expect(report).toEqual({ v: 1, hub: { running: true, pid: 42, version: '0.3.0', protocol: 1, startedAt: 1000, game: { status: 'idle' }, terminal: 'ghostty' }, sessions: { counts: { total: 0 }, list: [] } });
    expect(slotSummary({ status: 'paused', gameId: 'x', runtime: 'classic', startedAt: 0, pausedBy: 'menu' })).toEqual({ status: 'paused', gameId: 'x', runtime: 'classic' });
  });

  // SE-05 / DEC-1: with a hub running, `ducky status` left out sessions that ended less than 10 min
  // ago (the handler asked the registry for its default list, which hides them), although the same
  // command lists them when no hub runs.
  it('status lists a session that just ended, last and as gone, without counting it', () => {
    const view = (key: string, shown: SessionView['shown']): SessionView =>
      ({ key, shown, seen: false, hidden: false, record: { v: 1, agent: 'claude', id: key, state: shown === 'gone' ? 'gone' : 'working', since: 5, seq: 6, cwd: `/w/${key}` } }) as unknown as SessionView;
    const asked: unknown[] = [];
    const report = hubStatusReport({
      version: '0.3.0',
      pid: 42,
      startedAt: 1000,
      games: { slot: () => ({ status: 'idle' }) } as never,
      sessions: {
        // The real registry: gone views only when asked for, and then ranked last.
        list: (options?: { includeGone?: boolean }) => {
          asked.push(options);
          return options?.includeGone === true ? [view('alpha', 'working'), view('beta', 'gone')] : [view('alpha', 'working')];
        },
        counts: () => ({ needsYou: 0, working: 1, done: 0, idle: 0, error: 0, gone: 1, total: 1 }),
      } as never,
    });
    expect(asked).toEqual([{ includeGone: true }]);
    expect(report.sessions.list.map((s) => [s.key, s.state])).toEqual([
      ['alpha', 'working'],
      ['beta', 'gone'],
    ]);
    expect(report.sessions.counts.total).toBe(1);
  });
});
