// End to end: Puddleton Caper from source (dev-play.ts) in a real pty.
//
// As Terminal.app, which never reports a key coming up, a pilot that only reads the screen and taps
// keys makes the whole first delivery: hop on, two loaves, home, paid. As Ghostty, keys act while
// they are held, and the mouse marks a place on the map. The pilot is first run on the simulation at
// several reaction speeds, so that a pty failure is one of the program and not of the pilot.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { FRAME_BUDGETS } from '../../engine/contracts/index.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions, type PtySession } from '../../engine/testing/pty.js';
import type { ScreenSnapshot } from '../../engine/testing/screen.js';
import { cityOf } from './city.js';
import { drainCaper, initCaper, stepCaper } from './module-state.js';
import { BTN } from './sim-types.js';
import { DEV, renderCaper } from './surface-render.js';
import { Pilot, readScreen, type PilotKey, type Reading } from './test-pilot.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-caper-pty-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const screenText = (s: ScreenSnapshot): string => s.region({ x: 0, y: 0, width: s.cols, height: s.rows }).join('\n');

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number, args: readonly string[]): Promise<PtySession> {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'puddleton-caper', 'dev-play.ts'), '--debug', ...args], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 200_000,
  });
}

const TAP: Readonly<Record<PilotKey, number>> = { w: BTN.TAP_UP, a: BTN.TAP_LEFT, s: BTN.TAP_DOWN, d: BTN.TAP_RIGHT, x: BTN.STOP, e: BTN.USE };

/** The pilot on the simulation, its screens `lag` frames old and its waits `stretch` times as long. */
function dryRun(seed: number, lag: number, stretch: number) {
  const surface = createSurface({ size: { width: 96, height: 29 }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: '256' }, measure: defaultMeasure });
  const state = initCaper(seed);
  const pilot = new Pilot(cityOf(seed));
  const due = new Map<number, number>();
  const screens: string[] = [];
  let look = 40;
  let frame = 0;
  const was = DEV.debugHud;
  DEV.debugHud = true;
  try {
    due.set(20, BTN.USE);
    for (; frame < 60 * 180 && state.story === 0; frame++) {
      stepCaper(state, [{ player: 0, input: { b: BTN.CRUISE | (due.get(frame) ?? 0) } }]);
      drainCaper(state);
      if (frame % 2 === 0) {
        renderCaper(state, surface, { mode: 'solo', timeMs: 0, theme: TEST_THEME, reducedMotion: false }, { detail: 0 });
        screens.push(surface.toText());
        if (screens.length > 20) screens.shift();
      }
      if (frame < look) continue;
      const seen = readScreen(screens[Math.max(0, screens.length - 1 - (lag >> 1))]!);
      if (seen === null) throw new Error(`no debug line on the screen:\n${surface.toText()}`);
      let at = frame + 1;
      for (const move of pilot.decide(seen, frame * (1000 / 60))) {
        if (typeof move === 'number') at += Math.max(2, Math.ceil((move * stretch) / (1000 / 60)));
        else {
          due.set(at, (due.get(at) ?? 0) | TAP[move]);
          at += 2;
        }
      }
      look = at + 2;
    }
  } finally {
    DEV.debugHud = was;
  }
  return { state, pilot, seconds: frame / 60 };
}

describe('the screen-reading pilot', { timeout: 60_000 }, () => {
  it('reads where the player is and what the job wants', () => {
    expect(readScreen('…\n x812 y640 a1024 c1 j1.0.2 g901,655 s0 ')).toMatchObject({ x: 812, y: 640, a: 1024, driving: true, job: [1, 0, 2], goal: { x: 901, y: 655 }, story: 0, prompt: false });
    expect(readScreen('nothing here')).toBeNull();
  });

  it.each([
    ['brisk', 2, 1],
    ['unhurried', 6, 1.3],
    ['on a loaded machine', 10, 1.6],
  ] as const)('makes the first delivery with taps alone: %s', (_name, lag, stretch) => {
    for (const seed of [7, 1, 9]) {
      const { state, pilot, seconds } = dryRun(seed, lag, stretch);
      expect(state.story, `seed ${seed} after ${seconds.toFixed(0)} s\n${pilot.log.slice(-12).join('\n')}`).toBe(1);
    }
  });
});

// ─── In a pty ────────────────────────────────────────────────────────────────────────────────────

const now = async (app: PtySession): Promise<Reading | null> => readScreen(screenText(await app.snapshot()));

describe.skipIf(!ptySupported())('Puddleton Caper under the harness', () => {
  it('is played with taps alone where no key ever comes up (Terminal.app 100×30): the first delivery, saved crumbs and all', async () => {
    const app = await play('terminal-app', 100, 30, ['--seed', '7']);
    try {
      const title = await app.waitForText('start', { timeoutMs: 25_000 });
      expect(title.buffer).toBe('alternate');
      await app.key('enter');
      const pilot = new Pilot(cityOf(7));
      const t0 = performance.now();
      let seen: Reading | null = null;
      while (performance.now() - t0 < 150_000) {
        seen = await now(app);
        if (seen === null) {
          await sleep(30);
          continue;
        }
        if (seen.story > 0) break;
        for (const move of pilot.decide(seen, performance.now() - t0)) await (typeof move === 'number' ? sleep(move) : app.key(move));
        await sleep(35);
      }
      expect(seen?.story, pilot.log.slice(-14).join('\n')).toBe(1);

      // The map over everything, and back.
      await app.key('m');
      const map = await app.waitForText('mark a place', { timeoutMs: 4000 });
      expect(map.contains('Old Town')).toBe(true);
      // (The same key at once would pass for key repeat here.)
      await sleep(800);
      await app.key('m');
      await app.waitFor((s) => !s.contains('mark a place'), { timeoutMs: 4000 });

      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
      const stats = app.stats();
      expect(stats.bytesPerFrame.max).toBeLessThanOrEqual(FRAME_BUDGETS.appleTerminal.bytesPerFrame);
      expect(stats.cpu?.pctOfCore ?? 0).toBeLessThan(25);
    } finally {
      await app.close();
    }
  }, 240_000);

  it('keys act while they are held where a terminal says when they come up (Ghostty 160×48), and the mouse marks the map', async () => {
    const app = await play('ghostty', 160, 48, ['--seed', '7', '--story', '2', '--at', 'race-1', '--drive', '3', '--clock', '660']);
    const here = async (): Promise<Reading> => {
      const r = await now(app);
      if (r === null) throw new Error('no debug line on the screen');
      return r;
    };
    try {
      await app.waitFor((s) => readScreen(screenText(s))?.driving === true, { timeoutMs: 25_000 });
      const a = await here();
      await app.hold('up', 700);
      await sleep(1200);
      const b = await here();
      const went = Math.hypot(b.x - a.x, b.y - a.y);
      expect(went).toBeGreaterThan(15);
      // Let go, it rolls out and stands.
      await sleep(1500);
      const c = await here();
      await sleep(300);
      const d = await here();
      expect(Math.hypot(d.x - c.x, d.y - c.y)).toBeLessThan(3);

      // A mark of one's own, with the mouse; the same place again lifts it.
      await app.key('m');
      await app.waitForText('mark a place', { timeoutMs: 4000 });
      await app.click(70, 20);
      await app.waitForText('lift the mark', { timeoutMs: 4000 });
      await sleep(300);
      await app.key('m');
      await app.waitFor((s) => !s.contains('mark a place'), { timeoutMs: 4000 });

      await app.key('q');
      expect((await app.waitForExit({ timeoutMs: 8000 })).code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
      expect(app.stats().bytesPerFrame.max).toBeLessThanOrEqual(FRAME_BUDGETS.gpu.bytesPerFrame);
    } finally {
      await app.close();
    }
  }, 90_000);
});
