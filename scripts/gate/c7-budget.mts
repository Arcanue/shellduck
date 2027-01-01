// Gate criterion 7: budgets of the hub process, phase by phase: CPU (ps time deltas over a window),
// present() calls, bytes per frame (average, p95, max), present() timing (perf-preload.mjs wraps
// CellPresenter.prototype.present in the build under test), and how often the hub would have run
// `claude agents --json` (the reconciliation child process, counted from the fake runner's log: with
// SUDOCADE_NO_WINDOWS nothing is spawned, so the child's own CPU is not in these numbers).
//
// What a phase is held to (a broken rule is listed in `failures` and the tool exits 1):
//   - a preview: FRAME_BUDGETS.hubIdle (4 KB) is the AVERAGE frame of the window; one frame may carry
//     a whole repaint of the slot (title card to demo and back, a sky change, the game-over dim), up to
//     PREVIEW_PEAK_BYTES_PER_CELL for each cell of the slot. The same rule as
//     src/hub/game-host.preview-budget.test.ts. A preview that should move and sent no frame at all
//     fails too: "0 over budget" from a preview that went still is not a pass (CR-11).
//   - in-hub play: FRAME_BUDGETS.gpu, strictly. NO frame is over the byte target of the quality rung
//     in force (src/engine/loop/ladder.ts frameTarget: 64 KiB at 30 fps), and none over the 200 KiB
//     hard cap. The hub sets that target as the presenter's frame cap (Presenter.setFrameCap), so a
//     whole-viewport repaint that needs more (a crash flash, a restart: about 83 KB in a 200×60 window)
//     goes out over two frames; `framesHeldToCap` counts them. Play without a cap in force fails. The
//     run must also stay on the 30 fps rung, so the 64 KiB it reports is the limit that was tested: a
//     run in which the ladder stepped down (a machine too loaded to answer in time) fails as not
//     measured, and is run again on a calm machine.
//   - a preview that must be paused (hub unfocused, under the help sheet): no frames.
//
//   - an idle screen (Home, Sessions, Settings, My Duck): under 4 KB a frame on average
//     (docs/architecture/ui.md). Its share of a core is written down, not held: see cpuPct below.
//
// Phases: Home at boot, the Cloud Hopper demo on its page, the largest demo the hub shows (focused,
// unfocused, under the help sheet: demos pause under overlays), the Snake demo, Sessions (focused and
// unfocused), Settings, My Duck, Cloud Hopper in play while flapping, and its pause menu.
//
//   npx tsx scripts/gate/c7-budget.mts [profile] [WxH]     (default ghostty 120x40; C7_WINDOW_MS=15000)
//     -> $SUDOCADE_GATE_OUT/c7-<profile>-<WxH>.json   (needs a build: present() is timed in dist)
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { demoSlot } from '../../src/hub/app/ui/sizes.ts';
import { FRAME_BUDGETS } from '../../src/engine/contracts/index.ts';
import { PREVIEW_PEAK_BYTES_PER_CELL, previewByteBudget } from '../../src/hub/preview.ts';
import { readWorkCounters, workBetween } from '../../src/engine/testing/work-counters.ts';
import { waitForHome, openGamePage, playGame, spawnPty, makeHome, SUDOCADE, GATE_DIR, GATE_ENV, USE_SOURCE, sleep, log, cleanup, restoreCheck, echoCheck, hubPid, cpuOver, fakeRuns, writeResult } from './lib.mts';

const WINDOW = Number(process.env.C7_WINDOW_MS ?? 15_000);
const profile = (process.argv[2] ?? 'ghostty') as 'ghostty';
const [cols, rows] = (process.argv[3] ?? '120x40').split('x').map(Number) as [number, number];
/** The preview rule (src/hub/preview.ts previewByteBudget: FRAME_BUDGETS.hubIdle on average, a slot repaint at most) and the Phase 0 in-hub play target. */
const slot = demoSlot({ width: cols, height: rows });
const { avgBytes: PREVIEW_FRAME_BYTES, peakBytes: PREVIEW_PEAK_BYTES } = previewByteBudget(slot ?? { width: 0, height: 0 });
const PLAY_FRAME_BYTES = FRAME_BUDGETS.gpu.bytesPerFrame;
const PLAY_HARD_CAP_BYTES = FRAME_BUDGETS.gpu.hardCapBytes;
/** The slowest a demo is drawn is 8 fps (DEMO_MIN_FPS): a moving preview sends at least half of that, title cards included. */
const PREVIEW_MIN_FPS = 4;

/** What a phase is held to. */
type Rule = { readonly kind: 'preview' | 'play' | 'idle'; /** Must it send frames (true), must it send none (false), or either (undefined)? */ readonly moving: boolean | undefined } | undefined;
const MOVING: Rule = { kind: 'preview', moving: true };
const STILL: Rule = { kind: 'preview', moving: false };
/** A screen nobody touches. */
const IDLE: Rule = { kind: 'idle', moving: undefined };
const IDLE_FRAME_BYTES = FRAME_BUDGETS.hubIdle.bytesPerFrame;
const PLAY: Rule = { kind: 'play', moving: true };
/** The pause menu over a game: the game holds still, the menu may repaint. */
const PAUSED: Rule = { kind: 'play', moving: undefined };
const failures: string[] = [];

if (USE_SOURCE) log('note: SUDOCADE_GATE_SOURCE=1 runs the hub from source, so present() is not timed (CPU, frames and agent polls still are)');
const h = makeHome('c7');
const perfOut = join(h.dir, 'perf.json');
const env = { ...GATE_ENV, ...h.env, NODE_OPTIONS: `--import ${pathToFileURL(join(GATE_DIR, 'perf-preload.mjs')).href}`, GATE_PERF_OUT: perfOut };
const result: Record<string, unknown> & { phases: Record<string, unknown> } = {
  profile,
  size: `${cols}x${rows}`,
  windowMs: WINDOW,
  budgets: { previewAvgFrameBytes: PREVIEW_FRAME_BYTES, previewPeakFrameBytes: PREVIEW_PEAK_BYTES, previewPeakBytesPerCell: PREVIEW_PEAK_BYTES_PER_CELL, previewSlot: slot === undefined ? null : `${slot.width}x${slot.height}`, playFrameBytes: PLAY_FRAME_BYTES, playHardCapBytes: PLAY_HARD_CAP_BYTES },
  phases: {},
};
const app = await spawnPty([...SUDOCADE, 'hub'], { cols, rows, profile, env, timeoutMs: 600_000 });

/** [startMs, durationMs, bytes, skipped, cellsChanged, fullRepaint, frameCap (0: none), deferredRows] (perf-hooks.mjs). */
type PresentRow = [number, number, number, number, number, number, number, number];
async function presents(): Promise<PresentRow[]> {
  const pid = hubPid(h);
  if (pid === undefined) return [];
  process.kill(pid, 'SIGUSR2');
  await sleep(300);
  return existsSync(perfOut) ? (JSON.parse(readFileSync(perfOut, 'utf8')) as PresentRow[]) : [];
}
function pct(a: readonly number[], p: number): number {
  const s = [...a].sort((x, y) => x - y);
  return s.length === 0 ? NaN : s[Math.min(s.length - 1, Math.floor(s.length * p))]!;
}
/** `claude agents --json` calls the hub made through the fake runner so far. */
const agentCalls = (): number => fakeRuns(h).filter((r) => /(^|[\\/])claude(\.exe)?$/.test(r.argv[0] ?? '') && r.argv.includes('agents')).length;
/** Frames counted from the recording (DEC 2026 closes) and the bytes written, since a mark. */
function recorded(from: number): { frames: number; bytes: number } {
  let frames = 0;
  let bytes = 0;
  for (const e of app.events) {
    if (e.type !== 'out' || e.t < from) continue;
    const s = Buffer.from(e.bytes).toString('latin1');
    bytes += s.length;
    frames += s.split('\x1b[?2026l').length - 1;
  }
  return { frames, bytes };
}

async function phase(name: string, rule: Rule, during?: () => Promise<void>): Promise<void> {
  const pid = hubPid(h)!;
  const before = (await presents()).length;
  const calls0 = agentCalls();
  const t0 = performance.now();
  const rec0 = app.events.length > 0 ? app.events[app.events.length - 1]!.t : 0;
  let stop = false;
  const driver = during ? (async () => { while (!stop) await during(); })() : Promise.resolve();
  const work0 = await readWorkCounters(pid);
  const workT0 = performance.now();
  const cpu = await cpuOver(pid, WINDOW);
  const work = workBetween(work0, await readWorkCounters(pid), (performance.now() - workT0) / 1000);
  stop = true;
  await driver;
  const secs = (performance.now() - t0) / 1000;
  const all = await presents();
  const mine = all.slice(before).filter((r) => r[3] === 0);
  const sent = mine.filter((r) => r[2] > 0);
  const sizes = sent.map((r) => r[2]);
  const ms = mine.map((r) => r[1]);
  /** Frames larger than the cap in force when they were sent, frames sent with no cap, and the caps seen. */
  const overCap = sent.filter((r) => r[6] > 0 && r[2] > r[6]);
  const uncapped = sent.filter((r) => r[6] === 0);
  const caps = [...new Set(sent.map((r) => r[6]))].sort((a, b) => a - b);
  const rec = recorded(rec0);
  const avgFrameBytes = sizes.length === 0 ? 0 : Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length);
  result.phases[name] = {
    cpuPct: cpu === undefined ? null : +cpu.toFixed(2),
    // Instructions, cycles and the share of CPU time on performance cores (macOS; null elsewhere).
    // Compare mInstructionsPerSec between builds: cpuPct moves with the core the scheduler picks.
    work: work ?? null,
    presents: mine.length,
    presentsPerSec: +(mine.length / secs).toFixed(1),
    framesWithBytesPerSec: +(sent.length / secs).toFixed(1),
    recordedFramesPerSec: +(rec.frames / secs).toFixed(1),
    bytesPerSec: Math.round(rec.bytes / secs),
    avgFrameBytes,
    p95FrameBytes: sizes.length === 0 ? 0 : pct(sizes, 0.95),
    maxFrameBytes: sizes.reduce((a, b) => Math.max(a, b), 0),
    ...(rule?.kind === 'preview' ? { avgBudgetBytes: PREVIEW_FRAME_BYTES, peakBudgetBytes: PREVIEW_PEAK_BYTES, framesOverAvgBudget: sizes.filter((b) => b > PREVIEW_FRAME_BYTES).length, framesOverPeak: sizes.filter((b) => b > PREVIEW_PEAK_BYTES).length } : {}),
    ...(rule?.kind === 'play'
      ? { frameBudgetBytes: PLAY_FRAME_BYTES, framesOverBudget: sizes.filter((b) => b > PLAY_FRAME_BYTES).length, frameCapsBytes: caps, framesOverCap: overCap.length, framesWithoutCap: uncapped.length, framesHeldToCap: sent.filter((r) => r[7] > 0).length }
      : {}),
    presentMedianMs: +pct(ms, 0.5).toFixed(3),
    presentP95Ms: +pct(ms, 0.95).toFixed(3),
    presentMaxMs: +pct(ms, 1).toFixed(3),
    claudeAgentsCalls: agentCalls() - calls0,
  };
  const maxFrame = sizes.reduce((a, b) => Math.max(a, b), 0);
  const fail = (what: string): void => {
    failures.push(`${name}: ${what}`);
  };
  if (rule?.kind === 'preview') {
    if (rule.moving === true && sent.length === 0) fail('a preview that should move sent no frame');
    else if (rule.moving === true && sent.length / secs < PREVIEW_MIN_FPS) fail(`a preview that should move sent ${(sent.length / secs).toFixed(1)} frames a second (it went still for part of the window)`);
    if (rule.moving === false && sent.length > 0) fail(`a paused preview sent ${sent.length} frames`);
    if (rule.moving !== false && avgFrameBytes > PREVIEW_FRAME_BYTES) fail(`average frame ${avgFrameBytes} B over ${PREVIEW_FRAME_BYTES} B`);
    if (rule.moving !== false && maxFrame > PREVIEW_PEAK_BYTES) fail(`largest frame ${maxFrame} B over the ${PREVIEW_PEAK_BYTES} B peak allowance`);
  } else if (rule?.kind === 'idle') {
    if (avgFrameBytes > IDLE_FRAME_BYTES) fail(`average frame ${avgFrameBytes} B over ${IDLE_FRAME_BYTES} B`);
  } else if (rule?.kind === 'play') {
    if (rule.moving === true && sent.length === 0) fail('a game in play sent no frame');
    if (uncapped.length > 0) fail(`${uncapped.length} frames were sent with no frame cap in force (the hub sets one while a game is on screen)`);
    if (overCap.length > 0) fail(`${overCap.length} frames over the frame cap in force (largest ${Math.max(...overCap.map((r) => r[2]))} B)`);
    if (caps.some((c) => c > PLAY_FRAME_BYTES)) fail(`not measured at the ${PLAY_FRAME_BYTES} B target: the quality ladder left the 30 fps rung (frame caps seen: ${caps.join(', ')} B); run again on a calm machine`);
    else if (maxFrame > PLAY_FRAME_BYTES) fail(`largest frame ${maxFrame} B over the ${PLAY_FRAME_BYTES} B target`);
    if (maxFrame > PLAY_HARD_CAP_BYTES) fail(`largest frame ${maxFrame} B over the ${PLAY_HARD_CAP_BYTES} B hard cap`);
  }
  log(name, JSON.stringify(result.phases[name]));
}

/** The page of a game: its demo plays in the largest slot of the hub. */
const showDemo = async (title: string): Promise<void> => {
  await app.key('1');
  await openGamePage(app, title);
  await sleep(1500);
};

try {
  await waitForHome(app, 20_000);
  await sleep(2500);
  await phase('home', IDLE);
  await showDemo('Cloud Hopper');
  await phase('demo-cloud-hopper', MOVING);
  await app.focus(false);
  await sleep(1000);
  await phase('demo-unfocused', STILL);
  await app.focus(true);
  await sleep(500);
  // An overlay over the demo: the help sheet (demos pause while a dialog is open).
  await app.key('?');
  await sleep(1000);
  await phase('demo-help-open', STILL);
  await app.key('escape');
  await sleep(500);
  await showDemo('Snake');
  await phase('demo-snake', MOVING);
  await app.key('2');
  await app.waitForText('Nobody is working', { timeoutMs: 3000 });
  await sleep(2000);
  await phase('sessions', IDLE);
  await app.focus(false);
  await sleep(1000);
  await phase('sessions-unfocused', IDLE);
  await app.focus(true);
  await app.key('7');
  await sleep(2000);
  await phase('settings', IDLE);
  await app.key('4');
  await sleep(2000);
  await phase('my-duck', IDLE);
  await app.key('1');
  await playGame(app, 'Cloud Hopper');
  await app.waitForText('GET READY', { timeoutMs: 8000 });
  await app.key('space');
  // Warm up 3 s, flapping like a player.
  const flap = async (): Promise<void> => {
    await app.key('space');
    await sleep(230 + Math.floor(Math.random() * 160));
  };
  const until = Date.now() + 3000;
  while (Date.now() < until) await flap();
  await phase('cloud-hopper-play', PLAY, flap);
  await app.key('escape');
  await sleep(1500);
  await phase('cloud-hopper-paused-menu', PAUSED);
  await app.key('ctrl+c');
  await app.waitForText('Quit Sudocade?', { timeoutMs: 3000 });
  await app.key('ctrl+c');
  const exit = await app.waitForExit({ timeoutMs: 10_000 });
  result.exit = { code: exit.code, restore: restoreCheck(app).ok, echo: echoCheck(app) ?? null };
} catch (e) {
  result.error = String(e).slice(0, 400);
} finally {
  await app.close();
  cleanup(h);
}
result.failures = failures;
log(JSON.stringify(result.exit ?? result.error));
for (const f of failures) log('FAIL', f);
writeResult(`c7-${profile}-${cols}x${rows}.json`, result);
if (failures.length > 0 || result.error !== undefined) process.exitCode = 1;
