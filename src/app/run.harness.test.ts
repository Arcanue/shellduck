// CR-10, the root cause, on a real terminal (harness pty) with real signals.
//
// A classic game ended by a signal sometimes left the terminal on the alternate screen, inside an
// open synchronized update. What made its stdout hold a frame at that moment was never isolated; it
// is this: Node writes to a TTY with a blocking write(2); a signal during the call makes it return
// a short count; the stream is blocking only through its descriptor, so the rest is retried once
// and, when the next signals cut that short too, left in the stream's queue. The signal handler
// then runs with most of the frame still queued, and a `process.exit` there drops the frame and the
// restore written behind it. Three signals within one frame do it (what a closing hub used to
// deliver: the job's signal and two SIGTERMs of its own).
//
// The child here is the real restore of a classic run (`installRestore` on `processRestoreTarget`,
// as `runApp` wires it) around one large frame; the test sends three SIGTERMs while the frame is
// being written. The run must leave the alternate screen, close the synchronized update, deliver
// the whole frame and exit 143. The child also reports what its stdout held when the first signal
// handler ran, so the test knows the case was really hit. Skipped without a pty and on Windows.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { REPO_ROOT, ptySupported } from '../engine/testing/paths.js';
import { spawnPty, type PtySession } from '../engine/testing/pty.js';

const FRAME_BYTES = 2 * 1024 * 1024;
/** Enough tries that three signals land inside one frame write at least once, on any machine. */
const ATTEMPTS = 6;

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Everything the terminal was sent, as one string of bytes. */
const sent = (app: PtySession): string => {
  let out = '';
  for (const e of app.events) if (e.type === 'out') out += Buffer.from(e.bytes).toString('latin1');
  return out;
};

/** The child: a classic run's restore around one frame of FRAME_BYTES. `leave` picks how a signal ends it. */
function childScript(dir: string, report: string, leave: 'restore-then-exit' | 'exit-at-once'): string {
  const script = join(dir, `child-${leave}.mts`);
  writeFileSync(
    script,
    `import { writeFileSync } from 'node:fs';
import { installRestore, processRestoreTarget } from ${JSON.stringify(pathToFileURL(join(REPO_ROOT, 'src/app/run.tsx')).href)};
const rawWrite = process.stdout.write.bind(process.stdout);
rawWrite('\\x1b[?1049h\\x1b[H\\x1b[?25l');
let seen = false;
// First in line: what the stream holds when the first signal handler runs.
process.on('SIGTERM', () => {
  if (seen) return;
  seen = true;
  writeFileSync(${JSON.stringify(report)}, JSON.stringify({ queuedAtSignal: process.stdout.writableLength }));
  if (${JSON.stringify(leave)} === 'exit-at-once') {
    // What a classic run did before CR-10: write the restore and exit in the handler.
    rawWrite('\\x1b[?2026l\\x1b[0m\\x1b[?25h\\x1b[?1049l');
    process.exit(0);
  }
});
if (${JSON.stringify(leave)} === 'restore-then-exit') installRestore(processRestoreTarget(rawWrite), () => undefined);
setTimeout(() => rawWrite('\\x1b[?2026h' + 'x'.repeat(${FRAME_BYTES}) + '\\x1b[?2026l'), 150);
setTimeout(() => process.exit(9), 20_000);
`,
  );
  return script;
}

interface Run {
  readonly code: number | null | undefined;
  /** Bytes of the frame held by the stream when the first signal handler ran (0: the case was not hit). */
  readonly queuedAtSignal: number;
  readonly frameBytesSeen: number;
  readonly leftAltScreen: boolean;
  readonly syncClosed: boolean;
}

/** Runs the child and sends three SIGTERMs, a few milliseconds apart, once the frame has started to arrive. */
async function signalledRun(dir: string, leave: 'restore-then-exit' | 'exit-at-once', n: number): Promise<Run> {
  const report = join(dir, `report-${leave}-${n}.json`);
  const app = await spawnPty([process.execPath, '--import', 'tsx', childScript(dir, report, leave)], { cols: 100, rows: 30, profile: 'ghostty', cwd: REPO_ROOT, timeoutMs: 60_000 });
  try {
    // The frame is on its way once its first bytes are here.
    for (let i = 0; i < 4000 && !sent(app).includes('\x1b[?2026hxxxx'); i++) await sleep(2);
    for (let i = 0; i < 3; i++) {
      await app.signal('TERM');
      await sleep(4);
    }
    const exit = await app.waitForExit({ timeoutMs: 25_000 }).catch(() => undefined);
    await sleep(100);
    const text = sent(app);
    const frameAt = text.indexOf('\x1b[?2026h');
    const body = frameAt < 0 ? '' : text.slice(frameAt);
    return {
      code: exit?.code,
      queuedAtSignal: existsSync(report) ? (JSON.parse(readFileSync(report, 'utf8')) as { queuedAtSignal: number }).queuedAtSignal : 0,
      frameBytesSeen: (body.match(/x/g) ?? []).length,
      leftAltScreen: text.lastIndexOf('\x1b[?1049l') > text.lastIndexOf('\x1b[?1049h'),
      syncClosed: text.lastIndexOf('\x1b[?2026l') > text.lastIndexOf('\x1b[?2026h'),
    };
  } finally {
    await app.close();
  }
}

describe.skipIf(!ptySupported() || process.platform === 'win32')('a classic run ended by signals in the middle of a frame (CR-10 root cause)', () => {
  it('delivers the frame and the restore and exits 143, although the signal handler found the frame still queued', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sudocade-run-signals-'));
    dirs.push(dir);
    const runs: Run[] = [];
    for (let n = 0; n < ATTEMPTS; n++) {
      const run = await signalledRun(dir, 'restore-then-exit', n);
      runs.push(run);
      // Every run, hit or not, ends restored and whole.
      expect(run, `run ${n}`).toMatchObject({ code: 143, leftAltScreen: true, syncClosed: true, frameBytesSeen: FRAME_BYTES });
      if (runs.filter((r) => r.queuedAtSignal > 0).length >= 2) break;
    }
    // The case itself: the handler ran while the stream still held (most of) the frame.
    expect(runs.some((r) => r.queuedAtSignal > 0), `the signals landed inside the frame write in none of ${runs.length} runs: ${JSON.stringify(runs.map((r) => r.queuedAtSignal))}`).toBe(true);
  }, 120_000);

  it('the same signals with an exit in the handler lose the rest of the frame and the restore (why the exit waits for the write)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sudocade-run-signals-'));
    dirs.push(dir);
    let hit: Run | undefined;
    for (let n = 0; n < ATTEMPTS && hit === undefined; n++) {
      const run = await signalledRun(dir, 'exit-at-once', n);
      if (run.queuedAtSignal > 0) hit = run;
      // When the signals missed the frame write, nothing is lost either way: try again.
      else expect(run, `run ${n} (not hit)`).toMatchObject({ leftAltScreen: true, frameBytesSeen: FRAME_BYTES });
    }
    expect(hit, 'the signals landed inside the frame write at least once').toBeDefined();
    expect(hit!.frameBytesSeen).toBeLessThan(FRAME_BYTES);
    expect(hit!.leftAltScreen).toBe(false);
    expect(hit!.syncClosed).toBe(false);
  }, 120_000);
});
