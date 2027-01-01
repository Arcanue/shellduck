import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { deriveCaps } from './derive.js';
import { fingerprintEnvironment } from './env.js';
import { DEFAULT_SIZE, UTF8_CODE_PAGE, createNodeTermIO, drainTtySync, parseCodePage, runChcp, vtInputState, windowsCodePage, writeFully, type ChcpRunner, type TtyReader } from './node-io.js';
import type { ProbeFacts } from './probe.js';
import { resolveIdentity } from './profiles.js';

function fakeStdin(isTTY = true) {
  const raw: boolean[] = [];
  const stream = Object.assign(new PassThrough(), { isTTY, setRawMode: (r: boolean) => raw.push(r) });
  return { stream: stream as unknown as NodeJS.ReadStream, raw, pt: stream };
}

function fakeStdout(options: { isTTY?: boolean; columns?: number; rows?: number; fd?: number } = {}) {
  const stream = Object.assign(new EventEmitter(), { isTTY: options.isTTY ?? true, columns: options.columns, rows: options.rows, fd: options.fd ?? 7 });
  return stream as unknown as NodeJS.WriteStream & EventEmitter;
}

function recorder() {
  const writes: [number, string][] = [];
  const writeSync = (fd: number, data: Uint8Array): number => {
    writes.push([fd, new TextDecoder().decode(data)]);
    return data.length;
  };
  return { writes, writeSync };
}

describe('writeFully', () => {
  it('retries partial writes until every byte is out', () => {
    const chunks: string[] = [];
    const data = new TextEncoder().encode('abcdefgh');
    writeFully((_fd, d) => {
      const n = Math.min(3, d.length);
      chunks.push(new TextDecoder().decode(d.subarray(0, n)));
      return n;
    }, 1, data);
    expect(chunks).toEqual(['abc', 'def', 'gh']);
  });

  it('retries EAGAIN and rethrows other errors', () => {
    let calls = 0;
    writeFully((_fd, d) => {
      calls += 1;
      if (calls < 3) throw Object.assign(new Error('EAGAIN'), { code: 'EAGAIN' });
      return d.length;
    }, 1, new Uint8Array([1, 2]));
    expect(calls).toBe(3);
    expect(() =>
      writeFully(() => {
        throw Object.assign(new Error('EIO'), { code: 'EIO' });
      }, 1, new Uint8Array([1])),
    ).toThrow('EIO');
  });
});

describe('createNodeTermIO', () => {
  it('writes synchronously to the output descriptor', () => {
    const { writes, writeSync } = recorder();
    const io = createNodeTermIO({ stdin: fakeStdin().stream, stdout: fakeStdout({ fd: 9 }), env: {}, platform: 'linux', writeSync });
    io.write('\x1b[?25h');
    io.write(new Uint8Array([0x41]));
    io.write('');
    expect(writes).toEqual([
      [9, '\x1b[?25h'],
      [9, 'A'],
    ]);
    expect(io.outFd).toBe(9);
  });

  it('is a TTY only when both streams are', () => {
    const { writeSync } = recorder();
    expect(createNodeTermIO({ stdin: fakeStdin().stream, stdout: fakeStdout(), env: {}, writeSync }).isTTY).toBe(true);
    expect(createNodeTermIO({ stdin: fakeStdin(false).stream, stdout: fakeStdout(), env: {}, writeSync }).isTTY).toBe(false);
    expect(createNodeTermIO({ stdin: fakeStdin().stream, stdout: fakeStdout({ isTTY: false }), env: {}, writeSync }).isTTY).toBe(false);
  });

  it('reports the size, falling back to 80x24', () => {
    const { writeSync } = recorder();
    expect(createNodeTermIO({ stdin: fakeStdin().stream, stdout: fakeStdout({ columns: 132, rows: 43 }), env: {}, writeSync }).size()).toEqual({ width: 132, height: 43 });
    expect(createNodeTermIO({ stdin: fakeStdin().stream, stdout: fakeStdout({ columns: 0 }), env: {}, writeSync }).size()).toEqual(DEFAULT_SIZE);
  });

  it('delivers stdin as bytes and pauses when the last listener leaves', () => {
    const { writeSync } = recorder();
    const stdin = fakeStdin();
    const io = createNodeTermIO({ stdin: stdin.stream, stdout: fakeStdout(), env: {}, writeSync });
    const got: Uint8Array[] = [];
    const off = io.onData((chunk) => got.push(chunk));
    expect(stdin.pt.isPaused()).toBe(false);
    stdin.pt.emit('data', Buffer.from([0xe2, 0x96]));
    stdin.pt.emit('data', 'x');
    expect(got.map((c) => [...c])).toEqual([[0xe2, 0x96], [0x78]]);
    off();
    off();
    expect(stdin.pt.isPaused()).toBe(true);
    stdin.pt.emit('data', 'y');
    expect(got).toHaveLength(2);
  });

  it('treats a TTY stdin that fails (EIO) or ends while read as a hang-up, once, instead of crashing', () => {
    const { writeSync } = recorder();
    const stdin = fakeStdin();
    let hangups = 0;
    const io = createNodeTermIO({ stdin: stdin.stream, stdout: fakeStdout(), env: {}, writeSync, onHangup: () => void hangups++ });
    const off = io.onData(() => undefined);
    // Without a listener this emit would throw (an uncaught 'read EIO' that skips the app's cleanup).
    expect(() => stdin.pt.emit('error', Object.assign(new Error('read EIO'), { code: 'EIO' }))).not.toThrow();
    stdin.pt.emit('end');
    expect(hangups).toBe(1);
    off();
    expect(stdin.pt.listenerCount('error')).toBe(0);
    expect(stdin.pt.listenerCount('end')).toBe(0);
  });

  it('leaves a piped (non-TTY) stdin alone: its end is not a hang-up', () => {
    const { writeSync } = recorder();
    const stdin = fakeStdin(false);
    let hangups = 0;
    const io = createNodeTermIO({ stdin: stdin.stream, stdout: fakeStdout(), env: {}, writeSync, onHangup: () => void hangups++ });
    io.onData(() => undefined);
    stdin.pt.emit('end');
    expect(hangups).toBe(0);
    expect(stdin.pt.listenerCount('error')).toBe(0);
  });

  it('forwards resize events and unsubscribes', () => {
    const { writeSync } = recorder();
    const stdout = fakeStdout();
    const io = createNodeTermIO({ stdin: fakeStdin().stream, stdout, env: {}, writeSync });
    let n = 0;
    const off = io.onResize(() => (n += 1));
    stdout.emit('resize');
    off();
    stdout.emit('resize');
    expect(n).toBe(1);
  });

  it('switches raw mode only on a TTY', () => {
    const { writeSync } = recorder();
    const tty = fakeStdin();
    createNodeTermIO({ stdin: tty.stream, stdout: fakeStdout(), env: {}, writeSync }).setRawMode(true);
    expect(tty.raw).toEqual([true]);
    const pipe = fakeStdin(false);
    createNodeTermIO({ stdin: pipe.stream, stdout: fakeStdout(), env: {}, writeSync }).setRawMode(true);
    expect(pipe.raw).toEqual([]);
  });

  // RT-05 (DEC-21): Windows Terminal got Tier C input (no mouse, focus or paste) by default.
  it('has VT input under Windows Terminal, not under conhost unless SUDOCADE_VT_INPUT=1; =0 turns it off anywhere', () => {
    const { writeSync } = recorder();
    const make = (platform: string, env: Record<string, string>) => createNodeTermIO({ stdin: fakeStdin().stream, stdout: fakeStdout(), env, platform, writeSync, chcp: () => 'Active code page: 65001' });
    expect(make('linux', {}).vtInput).toBe(true);
    expect(make('darwin', {}).vtInput).toBe(true);
    expect(make('win32', { WT_SESSION: '0b1c2d3e' }).vtInput).toBe(true);
    expect(make('win32', {}).vtInput).toBe(false);
    expect(make('win32', { SUDOCADE_VT_INPUT: '1' }).vtInput).toBe(true);
    expect(make('win32', { SUDOCADE_VT_INPUT: 'nonsense' }).vtInput).toBe(false);
    for (const platform of ['win32', 'linux', 'darwin']) expect(make(platform, { WT_SESSION: 'x', SUDOCADE_VT_INPUT: '0' }).vtInput).toBe(false);
    expect(vtInputState('win32', { WT_SESSION: 'x' })).toEqual({ on: true, source: 'windows-terminal' });
    expect(vtInputState('win32', {})).toEqual({ on: false, source: 'conhost' });
    expect(vtInputState('linux', { SUDOCADE_VT_INPUT: 'no' })).toEqual({ on: false, source: 'env-off' });
  });

  it('gives Windows Terminal mouse, focus events and bracketed paste in the derived caps', () => {
    const env = { WT_SESSION: '0b1c2d3e' };
    const io = createNodeTermIO({ stdin: fakeStdin().stream, stdout: fakeStdout(), env, platform: 'win32', writeSync: recorder().writeSync, chcp: () => 'Active code page: 65001' });
    const fp = fingerprintEnvironment({ env, isTTY: true, platform: 'win32', vtInput: io.vtInput });
    const facts = { answered: true, durationMs: 5, timeoutMs: 250, modes: { '1003': 2, '1004': 2, '1006': 2, '2004': 2, '2026': 2 } } as unknown as ProbeFacts;
    const { identity, profile } = resolveIdentity({ term: fp.term }, env);
    const caps = deriveCaps({ env: fp, facts, identity, profile, overrides: {}, size: { width: 100, height: 30 }, source: 'probe' });
    expect(caps.mouse.sgr).toBe(true);
    expect(caps.focusEvents).toBe(true);
    expect(caps.bracketedPaste).toBe(true);
  });
});

describe('Windows console code page (review: fs.writeSync bytes were decoded as code page 437/1252)', () => {
  /** A fake console whose code page `chcp` reads and sets. */
  function fakeConsole(start: number) {
    let cp = start;
    const calls: string[][] = [];
    const chcp: ChcpRunner = (args) => {
      calls.push([...args]);
      if (args[0] !== undefined) cp = Number(args[0]);
      return `Active code page: ${cp}\r\n`;
    };
    return { chcp, calls, get cp() { return cp; } };
  }

  it('parses chcp output in any language', () => {
    expect(parseCodePage('Active code page: 437\r\n')).toBe(437);
    expect(parseCodePage('Página de códigos activa: 850')).toBe(850);
    expect(parseCodePage('Aktive Codepage: 1252.')).toBe(1252);
    expect(parseCodePage('nonsense')).toBeUndefined();
    expect(parseCodePage(undefined)).toBeUndefined();
  });

  it('runs the console in UTF-8 while raw mode is on and restores the previous code page after', () => {
    const console_ = fakeConsole(437);
    const io = createNodeTermIO({ stdin: fakeStdin().stream, stdout: fakeStdout(), platform: 'win32', env: {}, writeSync: recorder().writeSync, chcp: console_.chcp });
    io.setRawMode(true);
    expect(console_.cp).toBe(UTF8_CODE_PAGE);
    io.setRawMode(true); // idempotent: the code page to restore stays 437
    io.setRawMode(false);
    expect(console_.cp).toBe(437);
    expect(console_.calls).toEqual([[], ['65001'], ['437']]);
  });

  it('leaves a console already in UTF-8 alone, and never runs chcp off Windows or off a TTY', () => {
    const utf8 = fakeConsole(UTF8_CODE_PAGE);
    const io = createNodeTermIO({ stdin: fakeStdin().stream, stdout: fakeStdout(), platform: 'win32', env: {}, chcp: utf8.chcp });
    io.setRawMode(true);
    io.setRawMode(false);
    expect(utf8.calls).toEqual([[]]);
    for (const [platform, isTTY] of [
      ['darwin', true],
      ['linux', true],
      ['win32', false],
    ] as const) {
      const other = fakeConsole(437);
      const io2 = createNodeTermIO({ stdin: fakeStdin().stream, stdout: fakeStdout({ isTTY }), platform, env: {}, chcp: other.chcp });
      io2.setRawMode(true);
      io2.setRawMode(false);
      expect(other.calls).toEqual([]);
    }
  });

  it('does nothing when chcp cannot run or does not take', () => {
    const missing = windowsCodePage(() => undefined);
    missing.enter();
    missing.leave();
    const calls: string[][] = [];
    const stuck = windowsCodePage((args) => {
      calls.push([...args]);
      return 'Active code page: 437';
    });
    stuck.enter();
    stuck.leave();
    expect(calls).toEqual([[], ['65001']]);
  });

  it.runIf(process.platform === 'win32' && process.stdout.isTTY === true)('really switches this console to UTF-8 and back (Windows only)', () => {
    const before = parseCodePage(runChcp([]));
    const cp = windowsCodePage(runChcp);
    cp.enter();
    expect(parseCodePage(runChcp([]))).toBe(UTF8_CODE_PAGE);
    cp.leave();
    expect(parseCodePage(runChcp([]))).toBe(before);
  });
});

/** A scripted terminal device: each `read` takes the next step ('again' = EAGAIN); 1 ms per sleep. */
function scriptedTty(steps: readonly (string | 'again' | 'eof' | 'eio')[], options: { openFails?: boolean } = {}) {
  const log: string[] = [];
  let at = 0;
  let clock = 0;
  const reader: TtyReader = {
    open(fd, platform) {
      log.push(`open ${fd} ${platform}`);
      if (options.openFails === true) throw Object.assign(new Error('ENXIO: no such device or address'), { code: 'ENXIO' });
      return 9;
    },
    read(fd, buffer) {
      const step = steps[at++] ?? 'again';
      log.push(`read ${fd} ${step === 'again' || step === 'eof' || step === 'eio' ? step : JSON.stringify(step)}`);
      if (step === 'again') throw Object.assign(new Error('EAGAIN'), { code: 'EAGAIN' });
      if (step === 'eio') throw Object.assign(new Error('EIO'), { code: 'EIO' });
      if (step === 'eof') return 0;
      const bytes = new TextEncoder().encode(step);
      buffer.set(bytes);
      return bytes.length;
    },
    close: (fd) => void log.push(`close ${fd}`),
    sleep: (ms) => void (clock += ms),
    now: () => clock,
  };
  return { reader, log, elapsed: () => clock };
}

describe('drainInputSync (Phase 1 audit RT-14: a crash reads the replies in flight before the tty goes cooked)', () => {
  const text = (chunks: Uint8Array[]): string => chunks.map((c) => new TextDecoder().decode(c)).join('|');

  it('reads until the caller has what it waits for, through its own descriptor, and closes it', () => {
    const tty = scriptedTty(['again', 'again', '\x1b[0n', 'again', '\x1b[?62;22c', 'never read']);
    const chunks: Uint8Array[] = [];
    let ready = 0;
    const done = drainTtySync(tty.reader, 0, 'darwin', 30, (c) => chunks.push(c.slice()) > 0 && text(chunks).includes('c'), () => (ready += 1));
    expect(done).toBe(true);
    expect(ready).toBe(1);
    expect(text(chunks)).toBe('\x1b[0n|\x1b[?62;22c');
    expect(tty.log[0]).toBe('open 0 darwin');
    expect(tty.log.at(-1)).toBe('close 9');
    expect(tty.log).not.toContain('read 9 "never read"');
    // Three empty reads, one millisecond each: nowhere near the bound.
    expect(tty.elapsed()).toBe(3);
  });

  it('stops at the bound when the terminal sends nothing (or not what was waited for)', () => {
    const quiet = scriptedTty([]);
    expect(drainTtySync(quiet.reader, 0, 'linux', 30, () => true)).toBe(true);
    expect(quiet.elapsed()).toBe(30);
    expect(quiet.log.at(-1)).toBe('close 9');
    const typing = scriptedTty(['q', 'again', 'w']);
    const seen: string[] = [];
    expect(drainTtySync(typing.reader, 0, 'linux', 5, (c) => seen.push(new TextDecoder().decode(c)) < 0)).toBe(true);
    expect(seen).toEqual(['q', 'w']);
    expect(typing.elapsed()).toBe(5);
  });

  it('gives up at once when the terminal is gone (end of file, EIO)', () => {
    for (const end of ['eof', 'eio'] as const) {
      const tty = scriptedTty(['again', end, 'late']);
      expect(drainTtySync(tty.reader, 0, 'linux', 30, () => false)).toBe(true);
      expect(tty.elapsed()).toBe(1);
      expect(tty.log.at(-1)).toBe('close 9');
    }
  });

  it('reports that it cannot read on Windows or without a terminal device, and never calls ready then', () => {
    let ready = 0;
    const windows = scriptedTty(['x']);
    expect(drainTtySync(windows.reader, 0, 'win32', 30, () => true, () => (ready += 1))).toBe(false);
    expect(windows.log).toEqual([]);
    const none = scriptedTty(['x'], { openFails: true });
    expect(drainTtySync(none.reader, 0, 'linux', 30, () => true, () => (ready += 1))).toBe(false);
    expect(none.log).toEqual(['open 0 linux']);
    expect(ready).toBe(0);
  });

  it('closes the descriptor when ready throws (the sentinel could not be written)', () => {
    const tty = scriptedTty(['x']);
    expect(() =>
      drainTtySync(tty.reader, 0, 'linux', 30, () => true, () => {
        throw new Error('EIO: write');
      }),
    ).toThrow('EIO');
    expect(tty.log).toEqual(['open 0 linux', 'close 9']);
  });

  it('is wired to stdin: only a TTY is read, with the stream\'s own descriptor', () => {
    const tty = scriptedTty(['\x1b[?62c']);
    const stdin = fakeStdin(true);
    Object.assign(stdin.stream, { fd: 0 });
    const io = createNodeTermIO({ stdin: stdin.stream, stdout: fakeStdout(), env: {}, platform: 'linux', ttyReader: tty.reader, ...recorder() });
    const got: string[] = [];
    expect(io.drainInputSync(30, (c) => got.push(new TextDecoder().decode(c)) > 0)).toBe(true);
    expect(got).toEqual(['\x1b[?62c']);
    const piped = createNodeTermIO({ stdin: fakeStdin(false).stream, stdout: fakeStdout(), env: {}, platform: 'linux', ttyReader: tty.reader, ...recorder() });
    expect(piped.drainInputSync(30, () => true)).toBe(false);
  });
});
