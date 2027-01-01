/**
 * The frame clock on Windows. Windows wakes a process only every 15.6 ms unless it asks for better,
 * and Node cannot ask: a 30 fps loop then waits 31 ms for most frames and 47 ms for the rest, a frame
 * the player sees missing (macOS: within about 1 ms, see clock.ts). Spinning the difference away costs
 * a third of a core.
 *
 * So while timers are short and frequent (a game or an animation runs), a small PowerShell helper
 * sleeps on a high-resolution waitable timer for us: it reads "wait N µs" on stdin and answers one
 * byte. Every deadline keeps its ordinary `setTimeout` as well, and whichever comes first after the
 * deadline runs it, so a helper that is slow, missing or killed only gives the old timing back. The
 * helper starts by itself, ends after IDLE_MS without short timers, and ends with this process (its
 * stdin closes).
 */

import { spawn } from 'node:child_process';
import { systemClock, type PreciseClock } from './clock.js';

/** Deadlines nearer than this are frame timers. */
const SHORT_MS = 60;
/** This many of them within WARM_MS start the helper: one animation, not a stray timer. */
const WARM_COUNT = 12;
const WARM_MS = 1_000;
/** The helper ends after this long without a short timer. */
export const IDLE_MS = 15_000;
/** A pulse aimed at the deadline itself could land just before it. */
const AIM_LATE_US = 60;
/** A helper that died is not started again before this. */
const RETRY_MS = 60_000;

/** Reads 4-byte little-endian microseconds, waits that long, answers one byte; one byte says ready. */
export const WIN_TICKER_SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
public static class SudocadeTicker {
  [DllImport("kernel32.dll")] static extern IntPtr CreateWaitableTimerExW(IntPtr sa, IntPtr name, uint flags, uint access);
  [DllImport("kernel32.dll")] static extern bool SetWaitableTimer(IntPtr t, ref long due, int period, IntPtr fn, IntPtr arg, bool resume);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  public static int Run() {
    IntPtr timer = CreateWaitableTimerExW(IntPtr.Zero, IntPtr.Zero, 2, 0x1F0003);
    if (timer == IntPtr.Zero) return 2;
    Stream input = Console.OpenStandardInput(), output = Console.OpenStandardOutput();
    byte[] b = new byte[4];
    output.WriteByte(1); output.Flush();
    while (true) {
      int got = 0;
      while (got < 4) { int r = input.Read(b, got, 4 - got); if (r <= 0) return 0; got += r; }
      long due = -10L * BitConverter.ToUInt32(b, 0);
      if (due != 0 && SetWaitableTimer(timer, ref due, 0, IntPtr.Zero, IntPtr.Zero, false)) WaitForSingleObject(timer, 1000);
      output.WriteByte(1); output.Flush();
    }
  }
}
'@
exit [SudocadeTicker]::Run()`;

/** A running helper: `wait` asks for one pulse; `onPulse` hears it (the first one means ready). */
export interface Ticker {
  wait(us: number): void;
  close(): void;
}

/** Starts a helper; `onEnd` runs once if it ends or cannot start. */
export type StartTicker = (onPulse: () => void, onEnd: () => void) => Ticker;

/** The real helper. It never keeps this process alive. */
export const startTicker: StartTicker = (onPulse, onEnd) => {
  const root = process.env['SystemRoot'] ?? 'C:\\Windows';
  const child = spawn(
    `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(WIN_TICKER_SCRIPT, 'utf16le').toString('base64')],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, shell: false },
  );
  let ended = false;
  const end = (): void => {
    if (ended) return;
    ended = true;
    onEnd();
  };
  child.once('error', end);
  child.once('exit', end);
  child.stdin.on('error', end);
  child.stdout.on('error', end);
  child.stdout.on('data', () => onPulse());
  child.unref();
  (child.stdin as unknown as { unref?: () => void }).unref?.();
  (child.stdout as unknown as { unref?: () => void }).unref?.();
  const request = (us: number): Buffer => {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(us);
    return b;
  };
  return {
    wait: (us) => void child.stdin.write(request(us)),
    close: () => {
      ended = true;
      child.stdin.end();
    },
  };
};

interface Armed {
  readonly deadline: number;
  readonly run: () => void;
}

/** `base` with short deadlines hit through a helper while there are many of them. */
export function tickedClock(base: PreciseClock, start: StartTicker): PreciseClock {
  const armed = new Set<Armed>();
  let ticker: Ticker | undefined;
  let ready = false;
  let waiting = false;
  let recent: number[] = [];
  let lastShort = Number.NEGATIVE_INFINITY;
  let endedAt = Number.NEGATIVE_INFINITY;
  let cancelIdle: (() => void) | undefined;

  const request = (): void => {
    if (ticker === undefined || !ready || waiting || armed.size === 0) return;
    let next = Number.POSITIVE_INFINITY;
    for (const a of armed) if (a.deadline < next) next = a.deadline;
    waiting = true;
    ticker.wait(Math.max(1, Math.round((next - base.now()) * 1000) + AIM_LATE_US));
  };

  const pulse = (): void => {
    ready = true;
    waiting = false;
    const now = base.now();
    for (const a of [...armed]) if (a.deadline <= now && armed.has(a)) a.run();
    request();
  };

  const stop = (): void => {
    ticker?.close();
    ticker = undefined;
    ready = waiting = false;
    recent = [];
    cancelIdle?.();
    cancelIdle = undefined;
  };

  const watchIdle = (): void => {
    const handle = setTimeout(() => {
      cancelIdle = undefined;
      if (base.now() - lastShort >= IDLE_MS) stop();
      else watchIdle();
    }, IDLE_MS);
    handle.unref();
    cancelIdle = () => clearTimeout(handle);
  };

  const warm = (now: number): void => {
    lastShort = now;
    if (ticker !== undefined || now - endedAt < RETRY_MS) return;
    recent.push(now);
    if (recent.length < WARM_COUNT) return;
    if (now - recent.shift()! > WARM_MS) return;
    try {
      ticker = start(pulse, () => {
        endedAt = base.now();
        ticker = undefined;
        ready = waiting = false;
        recent = [];
      });
      watchIdle();
    } catch {
      endedAt = now;
    }
  };

  const at = (deadline: number, callback: () => void): (() => void) => {
    const now = base.now();
    if (deadline <= now || deadline - now > SHORT_MS) return base.at(deadline, callback);
    let cancel = (): void => {};
    const entry: Armed = {
      deadline,
      run: () => {
        armed.delete(entry);
        cancel();
        callback();
      },
    };
    cancel = base.at(deadline, entry.run);
    armed.add(entry);
    warm(now);
    request();
    return () => {
      armed.delete(entry);
      cancel();
    };
  };

  const atPrecise: PreciseClock['atPrecise'] = (deadline, callback, spinMs = 1.5) => {
    const wakeAt = deadline - Math.max(0, spinMs);
    if (wakeAt <= base.now()) return base.atPrecise(deadline, callback, spinMs);
    let cancel = at(wakeAt, () => {
      cancel = base.atPrecise(deadline, callback, spinMs);
    });
    return () => cancel();
  };

  return { now: () => base.now(), at, atPrecise };
}

/** The clock for a frame loop: `systemClock()`, with the helper on Windows (unit tests start no helper). */
export function frameClock(platform: string = process.platform): PreciseClock {
  return platform === 'win32' && process.env['VITEST'] === undefined ? tickedClock(systemClock(), startTicker) : systemClock();
}
