// Integration tests: the real pty host (scripts/harness/ptyrun.py) driving a real Node app
// (fixtures/probe-app.mjs) that logs every byte it receives.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, describe, expect, it } from 'vitest';

import { Seq, kittyPush } from '../contracts/terminal.js';
import { expectNoViolations, expectRestored } from './expect.js';
import { pythonCommand, ptySupported } from './paths.js';
import { HarnessTimeoutError, dslQuote, ptyrunArgs, spawnPty, type PtySession, type TerminalProfileName } from './pty.js';
import { parseRecording, type RecordingEvent, type StateEvent } from './recording.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/probe-app.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'sudocade-pty-test-'));
const sessions: PtySession[] = [];
let n = 0;

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close({ timeoutMs: 3000 })));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** What the fixture's terminal-facing side does on start: the engine's entry sequence. */
const ENTER = `${Seq.altScreenEnter}${Seq.cursorHide}${Seq.mouseSgrOn}${Seq.mouseButtonsOn}${Seq.pasteOn}${Seq.focusOn}`;

interface Started {
  readonly session: PtySession;
  /** Everything the app has read from its terminal so far, decoded as latin1. */
  input(): string;
  /** The fixture's log lines. */
  log(): Record<string, unknown>[];
  /** Polls the log until `pred` holds. */
  until(pred: () => boolean, what: string): Promise<void>;
}

async function start(
  o: { write?: string; env?: Record<string, string>; profile?: TerminalProfileName; cols?: number; rows?: number; record?: string; waitReady?: boolean; escapes?: 'forbid' | 'allow' } = {},
): Promise<Started> {
  const logPath = join(dir, `log-${n++}.ndjson`);
  const session = await spawnPty([process.execPath, FIXTURE], {
    cols: o.cols ?? 40,
    rows: o.rows ?? 8,
    profile: o.profile ?? 'ghostty',
    timeoutMs: 30_000,
    tapMs: 5,
    ...(o.record ? { record: o.record } : {}),
    ...(o.escapes ? { escapes: o.escapes } : {}),
    env: { FIXTURE_OUT: logPath, ...(o.write ? { FIXTURE_WRITE: JSON.stringify(o.write) } : {}), ...o.env },
  });
  sessions.push(session);
  if (o.waitReady !== false) await session.waitForText('READY');
  const log = (): Record<string, unknown>[] => {
    try {
      return readFileSync(logPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Record<string, unknown>);
    } catch {
      return [];
    }
  };
  const input = (): string =>
    log()
      .filter((e) => typeof e['in'] === 'string')
      .map((e) => Buffer.from(e['in'] as string, 'hex').toString('latin1'))
      .join('');
  const until = async (pred: () => boolean, what: string): Promise<void> => {
    const deadline = Date.now() + 5000;
    while (!pred()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; app read ${JSON.stringify(input())}`);
      await new Promise((r) => setTimeout(r, 15));
    }
  };
  return { session, input, log, until };
}

const isState = (state: StateEvent['state']) => (e: RecordingEvent): e is StateEvent => e.type === 'state' && e.state === state;

describe.skipIf(!ptySupported())('spawnPty', () => {
  it('impersonates Ghostty: environment, replies in order, nothing else', async () => {
    const queries = `\x1b[?u\x1b[>0q\x1b[?2026$p\x1b]11;?\x1b\\\x1b[16t\x1b[c`;
    const app = await start({ write: queries });
    const da1 = '\x1b[?62;22;52c';
    await app.until(() => app.input().includes(da1), 'DA1');
    expect(app.input()).toBe(`\x1b[?0u\x1bP>|ghostty 1.4.0\x1b\\\x1b[?2026;2$y\x1b]11;rgb:2828/2c2c/3434\x1b\\\x1b[6;20;10t${da1}`);
    const startLog = app.log()[0]!;
    expect(startLog['env']).toMatchObject({ TERM: 'xterm-ghostty', TERM_PROGRAM: 'ghostty', COLORTERM: 'truecolor', CI: null });
    expect(startLog['size']).toEqual([40, 8]);
    // The app and the host's event stream are two pipes: wait for the last reply event too.
    await app.session.waitForEvent((e): e is RecordingEvent => e.type === 'reply' && e.what === 'da1');
    expect(app.session.events.filter((e) => e.type === 'reply').map((e) => e.type === 'reply' && e.what)).toEqual(['kitty-flags', 'xtversion', 'decrqm', 'osc11', 'window', 'da1']);
    expectNoViolations(app.session.recording);
  });

  it('impersonates Terminal.app: DA1 only, and DCS/APC are violations', async () => {
    const app = await start({ profile: 'terminal-app', write: `\x1b[?u\x1bP+q544e\x1b\\\x1b_Gi=1,a=q;AAAA\x1b\\\x1b[c` });
    await app.until(() => app.input().includes('\x1b[?1;2c'), 'DA1');
    expect(app.input()).toBe('\x1b[?1;2c');
    expect(app.log()[0]!['env']).toMatchObject({ TERM: 'xterm-256color', TERM_PROGRAM: 'Apple_Terminal', COLORTERM: null });
    // The host reports violations as it parses, before the reply that follows them.
    await app.session.waitForEvent((e): e is RecordingEvent => e.type === 'reply');
    expect(app.session.events.filter((e) => e.type === 'violation').map((e) => e.type === 'violation' && e.what)).toEqual(['dcs', 'apc']);
    expect(() => expectNoViolations(app.session.recording)).toThrow(/DCS[\s\S]*APC/);
  });

  // CR-16: the harness had no Windows Terminal profile. This one is what a Linux program sees under
  // WSL; the native Windows console path is not modelled.
  it('impersonates Windows Terminal under WSL: WT_SESSION and no COLORTERM, no XTVERSION, DCS ignored', async () => {
    const app = await start({ profile: 'windows-terminal', write: `\x1b[?u\x1b[>0q\x1bP+q544e\x1b\\\x1b[?2027$p\x1b[c` });
    const da1 = '\x1b[?61;4;6;7;14;21;22;23;24;28;32;42;52c';
    await app.until(() => app.input().includes(da1), 'DA1');
    expect(app.input()).toBe(`\x1b[?0u\x1b[?2027;3$y${da1}`);
    expect(app.log()[0]!['env']).toMatchObject({ TERM: 'xterm-256color', COLORTERM: null, TERM_PROGRAM: null });
    await app.session.waitForEvent((e): e is RecordingEvent => e.type === 'reply' && e.what === 'da1');
    expectNoViolations(app.session.recording);
  });

  it('impersonates a dumb terminal: no replies at all, and every escape is a violation', async () => {
    const app = await start({ profile: 'dumb', write: '\x1b[c\x1b[6n\x1b[5n' });
    await app.session.waitForIdle(200);
    expect(app.input()).toBe('');
    expect(app.log()[0]!['env']).toMatchObject({ TERM: 'dumb' });
    // A Tier D terminal prints escape sequences as text: the host flags them (ptyrun --expect-no-escapes).
    const escapes = app.session.events.filter((e) => e.type === 'violation' && e.what === 'escape');
    expect(escapes.length).toBeGreaterThan(0);
    expect(() => expectNoViolations(app.session.recording)).toThrow(/ESCAPE/);
    const allowed = await start({ profile: 'dumb', write: '\x1b[c', escapes: 'allow' });
    await allowed.session.waitForIdle(200);
    expect(allowed.session.events.filter((e) => e.type === 'violation' && e.what === 'escape')).toEqual([]);
  });

  it('can forbid escapes on any profile', async () => {
    const app = await start({ profile: 'ghostty', escapes: 'forbid' });
    await app.session.waitForEvent((e): e is RecordingEvent => e.type === 'violation' && e.what === 'escape');
    expect(() => expectNoViolations(app.session.recording)).toThrow(/ESCAPE/);
  });

  it('encodes keys as legacy bytes, then as kitty CSI u once the app pushes flags', async () => {
    const app = await start();
    await app.session.key('a', 'up', 'shift+tab', 'enter', 'alt+x');
    await app.until(() => app.input().includes('\x1bx'), 'legacy keys');
    expect(app.input()).toBe('a\x1b[A\x1b[Z\r\x1bx');
    // A real app pushes on its own; here a write through `raw` would go the wrong way (to the app),
    // so the fixture is restarted with the push in its entry sequence.
    const kitty = await start({ write: kittyPush(15) });
    await kitty.session.key('a', 'shift+a');
    await kitty.until(() => kitty.input().includes('\x1b[97:65;2:3u'), 'kitty release');
    expect(kitty.input()).toBe('\x1b[97u\x1b[97;1:3u\x1b[97:65;2u\x1b[97:65;2:3u');
    await kitty.session.key('ctrl+c');
    expect((await kitty.session.waitForExit()).code).toBe(0);
  });

  it('holds a key with press, repeats and release', async () => {
    const app = await start({ write: kittyPush(15) });
    await app.session.hold('right', 400);
    await app.until(() => app.input().includes(':3C'), 'release');
    const events = app.input().match(/\x1b\[1;1:(\d)C|\x1b\[C/g) ?? [];
    expect(events[0]).toBe('\x1b[C');
    expect(events.at(-1)).toBe('\x1b[1;1:3C');
    expect(events.filter((e) => e === '\x1b[1;1:2C').length).toBeGreaterThan(2);
  });

  it('clicks with SGR mouse reports and pastes in brackets', async () => {
    const app = await start({ write: ENTER });
    await app.session.click(3, 2);
    await app.session.paste('hi\nthere');
    await app.until(() => app.input().includes('\x1b[201~'), 'paste end');
    expect(app.input()).toBe('\x1b[<0;4;3M\x1b[<0;4;3m\x1b[200~hi\rthere\x1b[201~');
  });

  it('resizes with SIGWINCH and the 2048 in-band report', async () => {
    const app = await start({ write: Seq.inBandResizeOn });
    await app.until(() => app.input().includes('t'), 'initial 2048 report');
    expect(app.input()).toBe('\x1b[48;8;40;160;400t');
    await app.session.resize(50, 10);
    await app.until(() => app.log().some((e) => e['resize'] !== undefined) && app.input().includes('\x1b[48;10;50;'), 'resize');
    expect(app.log().find((e) => e['resize'])!['resize']).toEqual([50, 10]);
    expect(app.input()).toContain('\x1b[48;10;50;200;500t');
    const screen = await app.session.waitForText('size: 50x10');
    expect([screen.cols, screen.rows]).toEqual([50, 10]);
  });

  it('SIGTERM: the app tears down, exits 0 and the terminal is restored', async () => {
    const app = await start({ write: ENTER + kittyPush(15) });
    expect((await app.session.snapshot()).buffer).toBe('alternate');
    await app.session.signal('TERM');
    const exit = await app.session.waitForExit();
    expect(exit).toMatchObject({ code: 0, signal: null });
    expect(exit.cpu.user + exit.cpu.sys).toBeGreaterThan(0);
    expect(exit.maxrss).toBeGreaterThan(1_000_000);
    const report = expectRestored(app.session.recording);
    expect(report.state.altScreen).toBe(false);
    expect(app.session.stats().cpu?.totalS).toBeGreaterThan(0);
  });

  it('SIGKILL: no teardown, and the restore check says what was left behind', async () => {
    const app = await start({ write: ENTER });
    await app.session.signal('KILL');
    expect(await app.session.waitForExit()).toMatchObject({ code: null, signal: 'KILL' });
    expect(() => expectRestored(app.session.recording)).toThrow(/still on the alternate screen[\s\S]*cursor left hidden/);
  });

  it('SIGTSTP stops the job as a shell would, SIGCONT resumes it', async () => {
    const app = await start({ write: ENTER });
    await app.session.signal('TSTP');
    await app.session.waitForEvent(isState('stopped'));
    // The fixture restored the terminal before stopping, like a well-behaved app.
    expect(app.session.restore().ok).toBe(true);
    await app.session.signal('CONT');
    await app.session.waitForEvent(isState('running'));
    await app.until(() => app.log().some((e) => e['signal'] === 'CONT'), 'CONT');
    expect((await app.session.waitFor((s) => s.buffer === 'alternate')).buffer).toBe('alternate');
    await app.session.key('ctrl+c');
    expect((await app.session.waitForExit()).code).toBe(0);
  });

  it('closing the terminal hangs the job up', async () => {
    const app = await start({ write: ENTER });
    const exit = await app.session.close();
    expect(exit?.code).toBe(0);
    expect(app.log().some((e) => e['signal'] === 'HUP')).toBe(true);
    expect(app.session.events.some((e) => e.type === 'hangup')).toBe(true);
  });

  it('times out with the screen in the error', async () => {
    const app = await start();
    const error = await app.session.waitForText('GAME OVER', { timeoutMs: 150 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HarnessTimeoutError);
    expect((error as HarnessTimeoutError).screen?.contains('READY')).toBe(true);
    expect((error as Error).message).toMatch(/waitForText\(GAME OVER\): not true after 150 ms\n {4}┌─+┐\n {2}0 │READY/);
  });

  it('never matches a torn frame inside a DEC 2026 update', async () => {
    const app = await start({ write: `${Seq.syncBegin}\x1b[4;1HTORN`, waitReady: false });
    await app.session.waitForIdle(100);
    const error = await app.session.waitForText('TORN', { timeoutMs: 200 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HarnessTimeoutError);
    const now = await app.session.snapshot();
    expect(now.inSyncUpdate).toBe(true);
    expect(now.contains('TORN')).toBe(true);
  });

  it('waits for text in a region only', async () => {
    const app = await start();
    await app.session.waitForText('READY', { region: { x: 0, y: 0, width: 5, height: 1 } });
    const miss = await app.session.waitForText('READY', { region: { x: 0, y: 1, width: 40, height: 1 }, timeoutMs: 100 }).catch((e: unknown) => e);
    expect(miss).toBeInstanceOf(HarnessTimeoutError);
  });

  it('writes the same recording to a file, with marks in order', async () => {
    const file = join(dir, 'session.ndjson');
    const app = await start({ record: file });
    await app.session.key('x');
    await app.session.mark('after x');
    await app.session.key('ctrl+c');
    await app.session.waitForExit();
    await app.session.close();
    const rec = parseRecording(readFileSync(file, 'utf8'));
    expect(rec.events.map((e) => e.type)).toEqual(app.session.events.map((e) => e.type));
    const types = rec.events.map((e) => e.type);
    expect(types.indexOf('mark')).toBeLessThan(types.indexOf('exit'));
    expect(rec.events.at(-1)?.type).toBe('end');
  });

  it('rejects bad DSL with the host error and stays usable', async () => {
    const app = await start();
    await expect(app.session.run('frobnicate')).rejects.toThrow(/harness command failed: unknown command 'frobnicate'/);
    await expect(app.session.key('nosuchkey')).rejects.toThrow(/unknown key/);
    await app.session.key('b');
    await app.until(() => app.input() === 'b', 'b');
  });
});

describe.skipIf(!ptySupported())('ptyrun.py lifetime', () => {
  it('takes the job down when the host itself is SIGKILLed', async () => {
    const logPath = join(dir, 'orphan.ndjson');
    const host = spawn(pythonCommand(), ptyrunArgs([process.execPath, FIXTURE], { cols: 20, rows: 4, env: { FIXTURE_OUT: logPath } }), { stdio: ['pipe', 'pipe', 'ignore'] });
    const closed = new Promise<void>((resolve) => host.once('close', () => resolve()));
    let pid: number | undefined;
    for (let i = 0; i < 200 && pid === undefined; i++) {
      await new Promise((r) => setTimeout(r, 25));
      try {
        pid = (JSON.parse(readFileSync(logPath, 'utf8').split('\n')[0]!) as { pid: number }).pid;
      } catch {
        // not written yet
      }
    }
    expect(pid).toBeGreaterThan(0);
    host.kill('SIGKILL');
    // The host's stdio closes at once: the session leader does not hold it.
    await closed;
    const alive = (): boolean => {
      try {
        process.kill(pid!, 0);
        return true;
      } catch {
        return false;
      }
    };
    const deadline = Date.now() + 5000;
    while (alive() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    expect(alive()).toBe(false);
  }, 10_000);
});

describe('ptyrunArgs and dslQuote', () => {
  it('builds the host command line', () => {
    const args = ptyrunArgs(['node', 'x.js'], { cols: 80, rows: 24, profile: 'kitty', px: { width: 800, height: 480 }, env: { A: '1' }, tapMs: 0, timeoutMs: 5000 });
    expect(args.slice(1)).toEqual(['--control', '--cols', '80', '--rows', '24', '--profile', 'kitty', '--px', '800x480', '--tap-ms', '0', '--timeout', '5', '--env', 'A=1', '--', 'node', 'x.js']);
  });

  it('quotes anything as one token', () => {
    expect(dslQuote('a "b" \\ ; # \n')).toBe('"a \\"b\\" \\\\ ; # \\x0a"');
  });
});
