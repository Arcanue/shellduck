// Playing in the hub (`sudocade hub` from source, harness pty, windows faked): Cloud Hopper, Snake and
// Tic-Tac-Toe launched from the search beside the sessions column; pause menu, F2, Exit game
// to Continue; sessions appearing and changing state while a game runs (seeded record files plus
// Codex events from the real hook writer); a click on a sidebar session pausing the game and
// running the jump through the (fake) window chain; a classic game handed the terminal and the hub
// back after it; `sudocade open` from a second shell finding the one hub. Skipped without a pty.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { REPO_ROOT, ptySupported } from '../engine/testing/paths.js';
import type { PtySession } from '../engine/testing/pty.js';
import { eventsOf, findFrames, recordingFromEvents } from '../engine/testing/recording.js';
import { HeadlessScreen, type ScreenSnapshot } from '../engine/testing/screen.js';
import { SUDOCADE_FROM_SOURCE, atHome, codexHookEvent, expectCleanExit, fakeRuns, makeHubHome, playGame, quitHub, seedClaudeSession, selectGame, shot, showContinue, startSudocade, until, waitForHome, type HubHome } from './testing/hub-harness.js';

let homes: HubHome[] = [];
afterEach(() => {
  for (const h of homes) h.cleanup();
  homes = [];
});
const home = (): HubHome => {
  const h = makeHubHome();
  homes.push(h);
  return h;
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** `sudocade open --json` from a second, non-interactive process (what /play and !sudocade run). */
function sudocadeOpen(h: HubHome): Promise<{ readonly code: number | null; readonly out: string }> {
  return new Promise((resolve) => {
    const child = execFile(SUDOCADE_FROM_SOURCE[0]!, [...SUDOCADE_FROM_SOURCE.slice(1), 'open', '--json'], { cwd: REPO_ROOT, env: { ...process.env, ...h.env }, timeout: 20_000 }, (error, stdout) =>
      resolve({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : 1, out: stdout }),
    );
    child.stdin?.end();
  });
}

/** From a running game: its pause menu, then the Sessions screen, with the game paused behind it. */
async function leavePaused(app: PtySession, title: string): Promise<void> {
  await app.key('escape');
  await app.waitForText(`PAUSED · ${title}`, { timeoutMs: 3000 });
  await app.key('2');
  await app.waitFor((s) => new RegExp(`${title} (paused|ended)|▶ ${title}`).test(s.lines[0]!), { timeoutMs: 3000, what: 'the hub over the paused game' });
}

/** Waits until the game shows `text` and the hub's own screen is gone: a game comes in over it in 240 ms. */
function playing(app: PtySession, text: string): Promise<ScreenSnapshot> {
  return app.waitFor((s) => s.contains(text) && !atHome(s) && /Esc +Pause/.test(s.lines.at(-1)!), { timeoutMs: 8000, what: `the game with "${text}"` });
}

/** What the sessions column shows of a working `project`: its name, only its light, or nothing. */
function column(s: ScreenSnapshot, project: string): 'names' | 'lights' | 'none' {
  if (s.contains(project)) return 'names';
  return s.region({ x: s.cols - 4, y: 0, width: 4, height: 6 }).some((l) => l.includes('●')) ? 'lights' : 'none';
}

/** Every whole frame the hub showed between two marks, replayed from the recording. */
async function screensBetween(app: PtySession, from: string, to: string): Promise<ScreenSnapshot[]> {
  const rec = recordingFromEvents(app.events);
  const screen = new HeadlessScreen({ cols: rec.start.cols, rows: rec.start.rows });
  const out: ScreenSnapshot[] = [];
  try {
    let inside = false;
    for (const e of rec.events) {
      if (e.type === 'resize') void screen.resize(e.cols, e.rows);
      else if (e.type === 'mark' && e.label === from) inside = true;
      else if (e.type === 'mark' && e.label === to) break;
      else if (e.type === 'out') {
        void screen.write(e.bytes);
        if (!inside) continue;
        const snap = await screen.capture();
        if (!snap.inSyncUpdate) out.push(snap);
      }
    }
    expect(inside, `mark ${from}`).toBe(true);
    return out;
  } finally {
    screen.dispose();
  }
}

/**
 * Tic-Tac-Toe's status line once the player has moved: the player starts the first round, so the
 * bot only ever "thinks" in answer to a mark the player placed.
 */
const TTT_MOVED = /\bthinking/;

/** The play budget per frame on a GPU terminal (FRAME_BUDGETS.gpu.bytesPerFrame). */
const PLAY_FRAME_BYTES = 64 * 1024;

/** Bytes of each whole (DEC 2026) frame the hub sent between two marks. */
function frameBytesBetween(app: PtySession, from: string, to: string): number[] {
  const rec = recordingFromEvents(app.events);
  const marks = eventsOf(rec, 'mark');
  const a = marks.find((m) => m.label === from)?.t;
  const b = marks.find((m) => m.label === to)?.t;
  expect(a, `mark ${from}`).toBeDefined();
  expect(b, `mark ${to}`).toBeDefined();
  return findFrames(rec).frames.filter((f) => f.t > a! && f.t <= b!).map((f) => f.end - f.start);
}

function p95(values: readonly number[]): number {
  const sorted = [...values].sort((x, y) => x - y);
  return sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!;
}

/**
 * Marks a stretch of play, runs `during` inside it and checks its frames against the play budget:
 * the p95 within it, and no more than two single frames over it (a whole-picture repaint on a busy
 * scene may brush the budget; a run of them, as a per-frame flash or fade makes, may not).
 */
async function measured(app: PtySession, label: string, during: () => Promise<void>): Promise<number[]> {
  await app.mark(`${label}:a`);
  await during();
  await app.mark(`${label}:b`);
  const bytes = frameBytesBetween(app, `${label}:a`, `${label}:b`);
  const what = `${label}: ${bytes.length} frames, max ${Math.max(0, ...bytes)} B`;
  expect(p95(bytes), `p95 of ${what}`).toBeLessThanOrEqual(PLAY_FRAME_BYTES);
  expect(bytes.filter((b) => b > PLAY_FRAME_BYTES).length, `frames over the budget in ${what}`).toBeLessThanOrEqual(2);
  return bytes;
}

describe.skipIf(!ptySupported())('playing in the hub', () => {
  it('plays Cloud Hopper beside the sessions column: pause menu, F2, resume, Exit game to Continue', async () => {
    const h = home();
    // Somebody works: with nobody at work a game has the whole window.
    seedClaudeSession(h, 'web-1', { state: 'working', cwd: '/work/web-app', title: 'Fix login', sinceAgoMs: 30_000 });
    const app = await startSudocade(h, ['hub']);
    try {
      await waitForHome(app);
      await playGame(app, 'Cloud Hopper');
      const ready = await playing(app, 'GET READY');
      expect(ready.lines.at(-1)).toMatch(/F2 +Sessions/);
      await shot(app, 'play-cloud-hopper');
      await app.key('space');
      await sleep(300);
      // Losing focus pauses a realtime game (its menu opens); Esc resumes.
      await app.focus(false);
      await app.waitForText('PAUSED · Cloud Hopper', { timeoutMs: 3000 });
      await app.focus(true);
      await app.key('escape');
      await app.waitFor((s) => !s.contains('PAUSED · Cloud Hopper'), { timeoutMs: 3000, what: 'resumed after focus came back' });
      await app.key('escape');
      const menu = await app.waitForText('PAUSED · Cloud Hopper', { timeoutMs: 3000 });
      expect(menu.contains('Exit game')).toBe(true);
      await shot(app, 'play-pause-menu');
      // The names are the default; F2 cycles names → hidden → lights → names.
      expect(column(menu, 'web-app')).toBe('names');
      await app.key('f2');
      await app.waitFor((s) => column(s, 'web-app') === 'none', { timeoutMs: 3000, what: 'F2 hides the column' });
      await app.key('f2');
      await app.waitFor((s) => column(s, 'web-app') === 'lights', { timeoutMs: 3000, what: 'F2 shows the strip of lights' });
      await app.key('f2');
      await app.waitFor((s) => column(s, 'web-app') === 'names', { timeoutMs: 3000, what: 'F2 shows the names again' });
      await shot(app, 'play-f2-panel');
      await app.key('escape');
      await app.waitFor((s) => !s.contains('PAUSED · Cloud Hopper'), { timeoutMs: 3000, what: 'resumed' });
      await app.key('escape');
      await app.waitForText('PAUSED · Cloud Hopper', { timeoutMs: 3000 });
      await app.key('s');
      await waitForHome(app, 5000);
      // Continue is a card of its own now, left of the first shelf; with one saved game it names it.
      expect(await showContinue(app, 'Cloud Hopper')).toBe(true);
      await shot(app, 'play-continue-shelf');
      await quitHub(app);
      expectCleanExit(app);
      expect(JSON.parse(readFileSync(join(h.sudocade, 'saves', 'cloud-hopper.json'), 'utf8'))).toMatchObject({ v: 1, gameId: 'cloud-hopper' });
    } finally {
      await app.close();
    }
  }, 90_000);

  it('plays Snake and Tic-Tac-Toe from the search, then quits the hub from a live game', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub'], { cols: 160, rows: 48 });
    try {
      await waitForHome(app);
      await playGame(app, 'Snake');
      await app.waitForText('READY?', { timeoutMs: 8000 });
      await app.key('down');
      await app.waitFor((s) => !s.contains('READY?'), { timeoutMs: 3000, what: 'snake running' });
      await shot(app, 'play-snake-160x48');
      // Back to the hub with the game paused behind it, then Tic-Tac-Toe replaces it (Snake goes to Continue).
      await leavePaused(app, 'Snake');
      // Enter and the first move typed in one go (CR-09): the 5 is typed while the launch wipe still
      // runs. It is Tic-Tac-Toe's (the centre cell), never the hub's tab 5 (Trophies).
      await selectGame(app, 'Tic-Tac-Toe');
      await app.mark('ttt-launch');
      await app.key('enter', '5');
      const ttt = await app.waitFor((s) => s.lines.at(-1)!.includes('Tic-Tac-Toe') && s.lines.at(-1)!.includes('F2'), { timeoutMs: 8000, what: 'tic-tac-toe on screen' });
      expect(ttt.contains('Find a game')).toBe(false);
      await sleep(1200);
      await app.mark('ttt-played');
      const shown = await screensBetween(app, 'ttt-launch', 'ttt-played');
      // The player's mark is on the board: the bot answered it.
      expect(shown.some((s) => TTT_MOVED.test(s.text())), 'the 5 typed behind Enter placed a mark (the bot thought about its answer)').toBe(true);
      // Between the launch and now the hub never showed a screen over the game.
      for (const screen of shown) {
        expect(screen.contains('Tic-Tac-Toe paused'), 'the game was never left paused behind a hub screen').toBe(false);
        expect(screen.contains(/\d+ of \d+/), 'Trophies never showed').toBe(false);
      }
      await shot(app, 'play-tic-tac-toe-160x48');
      await quitHub(app);
      expectCleanExit(app);
      expect(JSON.parse(readFileSync(join(h.sudocade, 'saves', 'snake.json'), 'utf8'))).toMatchObject({ gameId: 'snake' });
    } finally {
      await app.close();
    }
  }, 90_000);

  it('q opens the pause menu in every engine game, keeps the run, and frames stay within 64 KB at 160×48', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub'], { cols: 160, rows: 48 });
    try {
      await waitForHome(app);

      // Cloud Hopper, a whole run: flying, a crash (its flash and jolts), the game-over card, a retry
      // and flying again. The crash and the card used to be twenty frames of 75–118 KB (GM-04).
      await playGame(app, 'Cloud Hopper');
      await app.waitForText('GET READY', { timeoutMs: 8000 });
      const run = await measured(app, 'cloud-hopper', async () => {
        for (let i = 0; i < 8; i++) {
          await app.key('space');
          await sleep(280);
        }
        // No more flaps: Cinder falls and the game-over card comes up.
        await app.waitForText('fly again', { timeoutMs: 10_000 });
        await sleep(600);
        await app.key('space');
        await app.waitForText('GET READY', { timeoutMs: 3000 });
        for (let i = 0; i < 6; i++) {
          await app.key('space');
          await sleep(280);
        }
      });
      expect(run.length, 'frames of a Cloud Hopper run with a crash and a retry').toBeGreaterThan(60);

      // P (its own pause card), then Q: the hub's menu, not the end of the run. The stretch holds
      // both whole-picture repaints, the menu sitting open and its closing.
      let chMenu: Awaited<ReturnType<PtySession['snapshot']>> | undefined;
      let menuIdle: number[] = [];
      await measured(app, 'cloud-hopper-menu', async () => {
        await app.key('p');
        await app.waitFor((s) => /\bP +resume/.test(s.text()), { timeoutMs: 3000, what: "Cloud Hopper's own pause card" });
        await app.key('q');
        chMenu = await app.waitForText('PAUSED · Cloud Hopper', { timeoutMs: 3000 });
        await sleep(300);
        // The open menu is a still picture: a few frames at most, none of them a full repaint.
        menuIdle = await measured(app, 'cloud-hopper-menu-idle', () => sleep(1500));
        await app.key('down');
        await app.key('up');
        await sleep(200);
        await shot(app, 'play-cloud-hopper-p-then-q-160x48');
        await app.key('escape');
        await app.waitFor((s) => !s.contains('PAUSED · Cloud Hopper'), { timeoutMs: 3000, what: 'menu closed' });
      });
      expect(chMenu!.contains('Exit game')).toBe(true);
      // The game's own pause card is not drawn under the hub's menu (GM-07).
      expect(chMenu!.contains('P  resume')).toBe(false);
      expect(menuIdle.length, 'frames while the menu sat open').toBeLessThanOrEqual(6);
      expect(Math.max(0, ...menuIdle), 'largest frame while the menu sat open').toBeLessThan(16 * 1024);
      expect((await app.snapshot()).contains('GET READY')).toBe(false);

      // Snake: Esc on READY? opens the menu with no READY card under it (GM-07); q in a running
      // Snake opens the menu too, and Esc resumes the same run.
      await leavePaused(app, 'Cloud Hopper');
      await playGame(app, 'Snake');
      await app.waitForText('READY?', { timeoutMs: 8000 });
      await app.key('escape');
      const readyMenu = await app.waitForText('PAUSED · Snake', { timeoutMs: 3000 });
      expect(readyMenu.contains('READY?')).toBe(false);
      await shot(app, 'play-snake-menu-on-ready-160x48');
      await app.key('escape');
      await app.waitForText('READY?', { timeoutMs: 3000 });
      await app.key('down');
      await app.waitFor((s) => !s.contains('READY?'), { timeoutMs: 3000, what: 'snake running' });
      await measured(app, 'snake', () => sleep(1500));
      let snakeMenu: Awaited<ReturnType<PtySession['snapshot']>> | undefined;
      await measured(app, 'snake-menu', async () => {
        await app.key('q');
        snakeMenu = await app.waitForText('PAUSED · Snake', { timeoutMs: 3000 });
        await sleep(1000);
      });
      expect(snakeMenu!.contains('Exit game')).toBe(true);
      await shot(app, 'play-snake-q-menu-160x48');
      await app.key('escape');
      const resumed = await app.waitFor((s) => !s.contains('PAUSED · Snake'), { timeoutMs: 3000, what: 'snake resumed' });
      expect(resumed.contains('READY?')).toBe(false);
      expect(resumed.lines.at(-1)).toMatch(/Esc +Pause/);

      // Tic-Tac-Toe replaces Snake (which is saved to Continue).
      await leavePaused(app, 'Snake');
      await playGame(app, 'Tic-Tac-Toe');
      // The game's own status line: the launch wipe is over and the board has the keys.
      await app.waitFor((s) => s.contains('Your move') && s.lines.at(-1)!.includes('Tic-Tac-Toe'), { timeoutMs: 8000, what: 'tic-tac-toe on screen' });
      await measured(app, 'tic-tac-toe', async () => {
        await app.key('5');
        await sleep(800);
      });
      await measured(app, 'tic-tac-toe-menu', async () => {
        await app.key('q');
        await app.waitForText('PAUSED · Tic-Tac-Toe', { timeoutMs: 3000 });
        await sleep(800);
      });
      await quitHub(app);
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 120_000);

  // O5: in a 200×60 window the play view is half as large again as at 160×48, and a whole-picture
  // change (a crash flash step, the game-over dim, a restart, the menu's dim) was one frame of 65 to
  // 84 KB: seven to ten frames over the budget in fifteen seconds of play. The hub now holds a game's
  // frames to the byte target of its quality rung (Presenter.setFrameCap), and such a repaint goes
  // out over two frames. Here: NO frame over 64 KiB, and the picture is whole afterwards.
  it('at 200×60 no frame of a Cloud Hopper run is over 64 KB, crash, retry and menu included, and the picture is whole', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub'], { cols: 200, rows: 60 });
    try {
      await waitForHome(app);
      await playGame(app, 'Cloud Hopper');
      await app.waitForText('GET READY', { timeoutMs: 8000 });
      await app.mark('large:a');
      const wallA = Date.now();
      for (let i = 0; i < 8; i++) {
        await app.key('space');
        await sleep(280);
      }
      // No more flaps: Cinder falls (the crash flash and jolts) and the game-over card comes up.
      await app.waitForText('fly again', { timeoutMs: 10_000 });
      await sleep(600);
      await app.key('space');
      await app.waitForText('GET READY', { timeoutMs: 3000 });
      for (let i = 0; i < 6; i++) {
        await app.key('space');
        await sleep(280);
      }
      // The hub's menu dims the whole picture: one more whole-view repaint.
      await app.key('q');
      await app.waitForText('PAUSED · Cloud Hopper', { timeoutMs: 3000 });
      await sleep(500);
      await app.mark('large:b');
      const bytes = frameBytesBetween(app, 'large:a', 'large:b');
      const largest = Math.max(0, ...bytes);
      expect(bytes.length, 'frames of the run').toBeGreaterThan(60);
      // The cap is the byte target of the rung in force: 64 KiB at 30 fps, proportionally more at 20
      // or 15 fps (ladder.ts frameTarget, at most the 200 KiB hard cap). On a loaded machine (the
      // full suite, a CI runner) the ladder may leave 30 fps within the first frames, and then a
      // whole-view repaint of about 80 KB fits its cap and is sent whole, as designed. The hub logs
      // every rung change, so each frame is held to the cap that was in force when it went out.
      const rungs = readFileSync(join(h.sudocade, 'log', 'hub.log'), 'utf8')
        .split('\n')
        .flatMap((line) => {
          const m = /^(\S+) \S+\s+quality: (\d+) fps/.exec(line);
          return m === null ? [] : [{ at: Date.parse(m[1]!), fps: Number(m[2]) }];
        });
      const capAt = (wall: number): number => {
        const fps = rungs.filter((r) => r.at <= wall + 50).at(-1)?.fps ?? 30;
        return Math.min(200 * 1024, fps < 30 ? (PLAY_FRAME_BYTES * 30) / fps : PLAY_FRAME_BYTES);
      };
      const rec = recordingFromEvents(app.events);
      const markA = eventsOf(rec, 'mark').find((m) => m.label === 'large:a')!.t;
      const markB = eventsOf(rec, 'mark').find((m) => m.label === 'large:b')!.t;
      const overCap = findFrames(rec)
        .frames.filter((f) => f.t > markA && f.t <= markB)
        .map((f) => ({ bytes: f.end - f.start, cap: capAt(wallA + (f.t - markA)) }))
        .filter((f) => f.bytes > f.cap);
      expect(overCap, `frames over the cap in force (largest ${largest} B of ${bytes.length}; rungs ${JSON.stringify(rungs.map((r) => r.fps))})`).toEqual([]);
      // The run did hold whole-picture repaints: frames that reached the cap, not a quiet stretch.
      expect(largest, 'the largest frame of the run').toBeGreaterThan(PLAY_FRAME_BYTES * 0.8);
      await shot(app, 'play-cloud-hopper-menu-200x60');

      // The picture under the menu holds still. A change of window size and back makes the hub send
      // everything again: the screen it sent in parts is cell for cell the screen it sends whole.
      // Both pictures are read once the output has gone quiet: under load a whole 200x60 frame (or
      // rows a frame cap held back) can still be on its way after a fixed pause.
      await app.waitForIdle(400, { timeoutMs: 15_000 });
      const parts = await app.snapshot();
      await app.resize(196, 60);
      await app.waitFor((s) => s.cols === 196 && s.contains('PAUSED · Cloud Hopper'), { timeoutMs: 3000, what: 'the hub at 196 columns' });
      await app.resize(200, 60);
      await app.waitFor((s) => s.cols === 200 && s.contains('PAUSED · Cloud Hopper'), { timeoutMs: 3000, what: 'the hub at 200 columns again' });
      await app.waitForIdle(400, { timeoutMs: 15_000 });
      const whole = await app.snapshot();
      const differing: string[] = [];
      for (let y = 0; y < 60; y++) {
        for (let x = 0; x < 200; x++) {
          const a = parts.cells[y]![x]!;
          const b = whole.cells[y]![x]!;
          if (a.chars !== b.chars || JSON.stringify(a.fg) !== JSON.stringify(b.fg) || JSON.stringify(a.bg) !== JSON.stringify(b.bg) || a.dim !== b.dim) differing.push(`${x},${y}`);
        }
      }
      expect(differing.length, `cells that differ from a full repaint: ${differing.slice(0, 12).join(' ')}`).toBe(0);

      await app.key('escape');
      await app.waitFor((s) => !s.contains('PAUSED · Cloud Hopper'), { timeoutMs: 3000, what: 'menu closed' });
      await quitHub(app);
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 90_000);

  it('a save that cannot be read is cleared with a notice, and the game starts fresh', async () => {
    const h = home();
    mkdirSync(join(h.sudocade, 'saves'), { recursive: true });
    const save = join(h.sudocade, 'saves', 'snake.json');
    writeFileSync(save, '{"v":1,"gameId":"snake","data":{"rules":');
    const app = await startSudocade(h, ['hub'], { cols: 160, rows: 48 });
    try {
      await waitForHome(app);
      await playGame(app, 'Snake');
      await playing(app, 'READY?');
      expect(existsSync(save)).toBe(false);
      // Toasts wait while a game runs (notifications.whilePlaying is off by default): the notice is
      // there as soon as the player pauses.
      await app.key('escape');
      await app.waitForText('PAUSED · Snake', { timeoutMs: 3000 });
      await app.waitForText('Snake: the saved run', { timeoutMs: 3000 });
      await shot(app, 'play-snake-unreadable-save');
      await app.key('escape');
      await app.waitForText('READY?', { timeoutMs: 3000 });
      await app.key('down');
      await app.waitFor((s) => !s.contains('READY?'), { timeoutMs: 3000, what: 'the fresh run plays' });
      await quitHub(app);
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 90_000);

  it('shows sessions appear and change while playing; a sidebar click pauses the game and jumps (fake windows)', async () => {
    const h = home();
    seedClaudeSession(h, 'web-1', { state: 'working', cwd: '/work/web-app', title: 'Fix login', sinceAgoMs: 30_000 });
    seedClaudeSession(h, 'api-1', { state: 'done', cwd: '/work/api-server', title: 'Add tests', sinceAgoMs: 5_000 });
    const app = await startSudocade(h, ['hub']);
    try {
      await waitForHome(app);
      await playGame(app, 'Cloud Hopper');
      await app.waitForText('GET READY', { timeoutMs: 8000 });
      // The names are the default column.
      await app.waitFor((s) => s.contains('web-app') && s.contains('api-server'), { timeoutMs: 8000, what: 'seeded sessions in the panel' });
      await shot(app, 'sessions-panel-seeded');
      // A Codex session starts and asks for permission while the game runs (events from a background writer).
      await codexHookEvent(h, 'start', { session_id: 'codex-thread-1', cwd: '/work/infra' });
      await codexHookEvent(h, 'permission', { session_id: 'codex-thread-1', cwd: '/work/infra', tool_name: 'Bash', tool_input: { command: 'terraform apply' } });
      await app.waitFor((s) => s.contains('infra'), { timeoutMs: 8000, what: 'the Codex session in the panel' });
      // A seeded session changes state on disk.
      seedClaudeSession(h, 'web-1', { state: 'needs-input', cwd: '/work/web-app', title: 'Fix login', waitingFor: 'Which branch?' });
      await app.waitFor((s) => s.contains('▲ web-app'), { timeoutMs: 8000, what: 'web-app needs input' });
      await shot(app, 'sessions-panel-changed');
      const row = (await app.snapshot()).find('api-server');
      expect(row).toBeDefined();
      await app.click(row!.x, row!.y);
      const paused = await app.waitForText('PAUSED · Cloud Hopper', { timeoutMs: 5000 });
      expect(paused.contains('Resume')).toBe(true);
      await shot(app, 'sessions-jump-paused');
      // The jump ran through the window chain (the hub logs every jump and its steps); on macOS the
      // AppleScript and app-activation steps reached the fake runner instead of a real window.
      const log = join(h.sudocade, 'log', 'hub.log');
      await until(() => readFileSync(log, 'utf8').includes('windows: claude-api-1 →'), 'the jump in the log');
      if (process.platform === 'darwin') expect(fakeRuns(h).some((r) => r.kind === 'run' && r.argv[0] === 'osascript')).toBe(true);
      // Back from the agent: `sudocade open` (what /play and !sudocade run) finds the same paused game.
      await app.key('2');
      await app.waitFor((s) => /Cloud Hopper paused|▶ Cloud Hopper/.test(s.lines[0]!), { timeoutMs: 3000, what: 'the hub over the paused game' });
      const reopen = await sudocadeOpen(h);
      expect(reopen.code).toBe(0);
      expect(JSON.parse(reopen.out)).toMatchObject({ outcome: 'focused', exitCode: 0 });
      const again = await app.waitForText('PAUSED · Cloud Hopper', { timeoutMs: 5000 });
      expect(again.contains('Resume')).toBe(true);
      await shot(app, 'sessions-reopen-paused');
      await app.key('escape');
      await app.waitFor((s) => !s.contains('PAUSED · Cloud Hopper') && /Esc +Pause/.test(s.lines.at(-1)!), { timeoutMs: 3000, what: 'the game resumed' });
      await quitHub(app);
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 90_000);

  it('hands the terminal to a classic game and comes back when it quits', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub'], { cols: 100, rows: 34 });
    try {
      await waitForHome(app);
      await playGame(app, 'Block Drop');
      // The classic app owns the whole window (its own header and title screen), not the hub's viewport.
      const classic = await app.waitFor((s) => !atHome(s) && s.contains('Block Drop') && s.contains('PRESS SPACE TO START'), { timeoutMs: 30_000, what: 'the classic Block Drop' });
      expect(classic.buffer).toBe('alternate');
      await shot(app, 'classic-block-drop');
      await app.key('q');
      await waitForHome(app, 15_000);
      // The hub knows it was played.
      await until(() => readFileSync(join(h.sudocade, 'store', 'library.json'), 'utf8').includes('block-drop'), 'the game in the library');
      await shot(app, 'classic-back-in-hub');
      await quitHub(app, 'q');
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 120_000);

  it('a closed window (SIGHUP to the job) while a classic game has the terminal ends the hub at once, socket and all', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub'], { cols: 100, rows: 34 });
    try {
      await waitForHome(app);
      await playGame(app, 'Block Drop');
      await app.waitFor((s) => !atHome(s) && s.contains('PRESS SPACE TO START'), { timeoutMs: 30_000, what: 'the classic Block Drop' });
      const sent = Date.now();
      await app.signal('HUP');
      const exit = await app.waitForExit({ timeoutMs: 5000 });
      expect(Date.now() - sent).toBeLessThan(4000);
      expect(exit.code).toBe(129);
      const log = readFileSync(join(h.sudocade, 'log', 'hub.log'), 'utf8');
      expect(log).toContain('hub stopped {"code":129}');
      expect(log).toContain('ipc: closed');
    } finally {
      await app.close();
    }
  }, 120_000);

  // CR-10: ended by SIGTERM or SIGHUP while Block Drop animates, the hub sometimes left the terminal
  // on the alternate screen with the cursor hidden (4 of 16 runs with the signal sent to the hub's
  // pid alone). The child exited with its restore still queued behind a frame, and the closing hub
  // wrote no teardown after a child that said it exited cleanly. A race: several runs of each case.
  it('SIGTERM or SIGHUP while a classic game animates always leaves the terminal restored', async () => {
    const cases = [
      ...Array.from({ length: 3 }, () => 'hub:SIGHUP' as const),
      ...Array.from({ length: 3 }, () => 'hub:SIGTERM' as const),
      'job:HUP' as const,
      'job:TERM' as const,
    ];
    for (const [i, how] of cases.entries()) {
      const h = home();
      const app = await startSudocade(h, ['hub'], { cols: 100, rows: 34 });
      try {
        await waitForHome(app);
        await playGame(app, 'Block Drop');
        await app.waitFor((s) => !atHome(s) && s.contains('PRESS SPACE TO START'), { timeoutMs: 30_000, what: 'the classic Block Drop' });
        // Start the game: whole-screen frames flow from here on. A different moment each run.
        await app.key('space');
        await sleep(500 + i * 41);
        const pid = (JSON.parse(readFileSync(join(h.sudocade, 'run', 'hub.json'), 'utf8')) as { pid: number }).pid;
        if (how === 'hub:SIGHUP' || how === 'hub:SIGTERM') process.kill(pid, how.slice(4) as NodeJS.Signals);
        else await app.signal(how.slice(4));
        const exit = await app.waitForExit({ timeoutMs: 8000 });
        expect(exit.code, `${how} #${i}: exit code`).toBe(how.endsWith('HUP') ? 129 : 143);
        const restore = app.restore();
        expect(restore.problems, `${how} #${i}: the terminal after the hub and the game are gone`).toEqual([]);
        expect(restore.ok).toBe(true);
      } finally {
        await app.close();
        h.cleanup();
      }
    }
  }, 240_000);

  it('`sudocade open` runs the hub here when no window can open; a second `sudocade open` finds the same hub', async () => {
    const h = home();
    const app = await startSudocade(h, ['open']);
    try {
      await waitForHome(app);
      const second = await sudocadeOpen(h);
      expect(second.code).toBe(0);
      expect(JSON.parse(second.out)).toMatchObject({ outcome: 'focused', exitCode: 0 });
      const info = JSON.parse(readFileSync(join(h.sudocade, 'run', 'hub.json'), 'utf8')) as { pid: number };
      expect(info.pid).toBeGreaterThan(0);
      await quitHub(app);
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 90_000);
});
