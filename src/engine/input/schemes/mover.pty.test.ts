// The control schemes end to end: the Mover test game (testing/mover.ts) on a real pty, as terminals
// with key releases (Ghostty and friends: Hold) and without (Terminal.app, WezTerm by default, xterm:
// Latch). The `@` must be controllable on both. Runs from source like engine-play.test.ts; skipped
// where there is no pty (Windows).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectRestored } from '../../testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../testing/paths.js';
import { spawnPty, type PtySession, type TerminalProfileName } from '../../testing/pty.js';
import type { ScreenSnapshot } from '../../testing/screen.js';

const RUNNER = join(REPO_ROOT, 'src', 'engine', 'input', 'schemes', 'testing', 'mover-play.ts');
const home = mkdtempSync(join(tmpdir(), 'sudocade-mover-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function mover(profile: TerminalProfileName, args: readonly string[] = []): Promise<PtySession> {
  return spawnPty([process.execPath, '--import', 'tsx', RUNNER, ...args], {
    cols: 80,
    rows: 24,
    profile,
    cwd: REPO_ROOT,
    env: { HOME: home, SUDOCADE_HOME: join(home, '.sudocade'), SUDOCADE_NO_WINDOWS: '1' },
    timeoutMs: 40_000,
  });
}

/** The `@`'s position and the scheme, from the status line. */
function status(s: ScreenSnapshot): { scheme: string; x: number; y: number; inferred: boolean } {
  const line = s.lines.find((l) => l.startsWith('Scheme: ')) ?? '';
  const m = /^Scheme: (.+?)  pos (\d+),(\d+) .* (real|inferred) holds/.exec(line);
  if (m === null) throw new Error(`no status line on screen:\n${s.text()}`);
  return { scheme: m[1]!, x: Number(m[2]), y: Number(m[3]), inferred: m[4] === 'inferred' };
}

/**
 * The status once the `@` has stopped: the same position in two reads 300 ms apart (a quiet screen
 * alone proves nothing on a busy machine, where the app can stall and then catch up).
 */
async function settled(app: PtySession): Promise<ReturnType<typeof status>> {
  let last = status(await app.waitFor((s) => /Scheme: \w/.test(s.text()), { timeoutMs: 5000 }));
  for (let i = 0; i < 20; i++) {
    await sleep(300);
    const now = status(await app.snapshot());
    if (now.x === last.x && now.y === last.y && now.scheme === last.scheme) return now;
    last = now;
  }
  throw new Error(`the @ never stopped (last ${JSON.stringify(last)})`);
}

/** The status once the `@` has got where `there` says: on a slow machine a step can take a while to show. */
async function moved(app: PtySession, there: (x: number) => boolean): Promise<ReturnType<typeof status>> {
  return status(await app.waitFor((s) => there(status(s).x), { timeoutMs: 3000, what: 'the @ to move' }));
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function quit(app: PtySession): Promise<void> {
  await app.key('q');
  const exit = await app.waitForExit({ timeoutMs: 5000 });
  expect(exit.code).toBe(0);
  expectRestored(app.recording);
}

// Holds without key releases are read from the time between repeats: a shared CI machine that stops for a
// moment makes two taps of one hold, so there (and only there) a test may try again, like the window tests.
const RETRY = process.env['CI'] === undefined ? 0 : 2;

describe.skipIf(!ptySupported())('control schemes under the harness', { retry: RETRY }, () => {
  it('Ghostty (key releases): Hold by default; the @ moves while held, stops on release, a tap nudges', async () => {
    const app = await mover('ghostty');
    try {
      await app.waitForText('Scheme: Hold', { timeoutMs: 15_000 });
      const start = await settled(app);
      expect(start).toMatchObject({ scheme: 'Hold', x: 4, y: 4, inferred: false });
      await app.hold('right', 600);
      const held = await settled(app);
      expect(held.x - start.x).toBeGreaterThanOrEqual(8);
      expect(held.x - start.x).toBeLessThanOrEqual(16);
      // A tap is a short nudge.
      await app.key('down');
      const tapped = await settled(app);
      expect(tapped.y - held.y).toBeGreaterThanOrEqual(1);
      expect(tapped.y - held.y).toBeLessThanOrEqual(2);
      // C switches scheme mid-game.
      await app.key('c');
      await app.waitForText('Scheme: Latch', { timeoutMs: 3000 });
      await quit(app);
    } finally {
      await app.close();
    }
  }, 40_000);

  it('Terminal.app (no key releases): Latch by default; a tap starts moving, another stops; holding never toggles', async () => {
    const app = await mover('terminal-app');
    try {
      await app.waitForText('Scheme: Latch', { timeoutMs: 15_000 });
      const start = await settled(app);
      expect(start).toMatchObject({ scheme: 'Latch', x: 4, y: 4, inferred: true });
      await app.key('right');
      await sleep(400);
      const a = await moved(app, (x) => x > start.x);
      await sleep(300);
      await moved(app, (x) => x > a.x); // still going with no key down
      await app.key('right'); // the same direction again stops it
      const stopped = await settled(app);
      expect(stopped.x).toBeLessThan(39);
      // Hold Left for 500 ms: auto-repeat must not toggle the latch off; it keeps going after the hold.
      await app.hold('left', 500);
      const c = status(await app.snapshot());
      const d = await moved(app, (x) => x < c.x);
      await app.key('space'); // Stop, well before the wall
      const s1 = await settled(app);
      expect(s1.x).toBeGreaterThan(0);
      expect(s1.x).toBeLessThanOrEqual(d.x);
      await quit(app);
    } finally {
      await app.close();
    }
  }, 40_000);

  it('Terminal.app with Hold chosen: inferred holds move the @, and a tap stays a tap', async () => {
    const app = await mover('terminal-app', ['--scheme', 'hold']);
    try {
      await app.waitForText('Scheme: Hold', { timeoutMs: 15_000 });
      const start = await settled(app);
      expect(start.inferred).toBe(true);
      await app.key('right');
      const tapped = await settled(app);
      // The tap impulse: about 120 ms of motion at 20 steps a second.
      expect(tapped.x - start.x).toBeGreaterThanOrEqual(1);
      expect(tapped.x - start.x).toBeLessThanOrEqual(4);
      await app.hold('right', 900);
      const held = await settled(app);
      expect(held.x - tapped.x).toBeGreaterThanOrEqual(10);
      await quit(app);
    } finally {
      await app.close();
    }
  }, 40_000);

  it('each harness terminal gets the scheme its capabilities call for', async () => {
    const expected: Readonly<Record<Exclude<TerminalProfileName, 'dumb'>, 'Hold' | 'Latch'>> = {
      ghostty: 'Hold',
      kitty: 'Hold',
      iterm2: 'Hold',
      alacritty: 'Hold',
      'windows-terminal': 'Hold',
      warp: 'Hold',
      rio: 'Hold',
      vscode: 'Hold',
      'terminal-app': 'Latch',
      'terminal-app-26': 'Latch',
      wezterm: 'Latch',
      cursor: 'Latch',
      windsurf: 'Latch',
      tabby: 'Latch',
      hyper: 'Latch',
      zed: 'Latch',
      jetbrains: 'Latch',
      'xterm-256': 'Latch',
    };
    const seen: Record<string, string> = {};
    const check = async (profile: keyof typeof expected): Promise<void> => {
      const app = await mover(profile);
      try {
        const s = await app.waitFor((x) => /Scheme: \w/.test(x.text()), { timeoutMs: 15_000 });
        const st = status(s);
        seen[profile] = `${st.scheme}/${st.inferred ? 'inferred' : 'real'}`;
        await quit(app);
      } finally {
        await app.close();
      }
    };
    const queue = Object.keys(expected) as (keyof typeof expected)[];
    await Promise.all(
      [1, 2, 3].map(async () => {
        for (let next = queue.shift(); next !== undefined; next = queue.shift()) await check(next);
      }),
    );
    expect(seen).toEqual(Object.fromEntries(Object.entries(expected).map(([p, s]) => [p, `${s}/${s === 'Hold' ? 'real' : 'inferred'}`])));
  }, 120_000);
});
