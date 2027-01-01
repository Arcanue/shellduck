// Realtime gate G5: Wake Riders' cost in the hub, against the engine.md budgets: CPU over a window,
// bytes per frame (average, p95, max) against the 30 fps rung's 64 KiB cap, present() time, for the
// preview, the race and the pause menu; the Phase 1 real-time game (Cloud Hopper) in the same window
// is the baseline. The measuring is c7-budget.mts's (copied, trimmed to these phases); the
// rollback share (resimulated frames, steps per tick, ms per frame) is in realtime-g2.mts.
//
//   npx tsx scripts/gate/realtime-g5.mts [profile] [WxH]     (default ghostty 120x40; C7_WINDOW_MS=15000)
//     -> $SUDOCADE_GATE_OUT/realtime-g5-<profile>-<WxH>.json   (needs a build: present() is timed in dist)
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { demoSlot } from '../../src/hub/app/ui/sizes.ts';
import { FRAME_BUDGETS } from '../../src/engine/contracts/index.ts';
import { PREVIEW_PEAK_BYTES_PER_CELL, previewByteBudget } from '../../src/hub/preview.ts';
import { readWorkCounters, workBetween } from '../../src/engine/testing/work-counters.ts';
import { leaveGame, openGamePage, playGame, quitHub, waitForHome, spawnPty, makeHome, SUDOCADE, GATE_DIR, GATE_ENV, USE_SOURCE, sleep, log, cleanup, restoreCheck, echoCheck, hubPid, cpuOver, fakeRuns, writeResult } from './lib.mts';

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
type Rule = { readonly kind: 'preview' | 'play'; /** Must it send frames (true), must it send none (false), or either (undefined)? */ readonly moving: boolean | undefined } | undefined;
const MOVING: Rule = { kind: 'preview', moving: true };
const PLAY: Rule = { kind: 'play', moving: true };
/** The pause menu over a game: the game holds still, the menu may repaint. */
const PAUSED: Rule = { kind: 'play', moving: undefined };
const failures: string[] = [];

if (USE_SOURCE) log('note: SUDOCADE_GATE_SOURCE=1 runs the hub from source, so present() is not timed (CPU, frames and agent polls still are)');
const h = makeHome('rtg5');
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

/** Plays Wake Riders in the hub by taps for a while, like a player: steer, boost, steer. */
// (Space and Enter also move on a finished round and a finished match, so the window is mostly racing.)
const keysRound = ['up', 'right', 'down', 'right', 'space', 'left', 'up', 'enter', 'right'];
let k = 0;
const steer = async (): Promise<void> => {
  await app.key(keysRound[k++ % keysRound.length]!);
  await sleep(260 + Math.floor(Math.random() * 200));
};

try {
  await waitForHome(app, 20_000);
  // The page of Wake Riders with its demo.
  await openGamePage(app, 'Wake Riders');
  await sleep(2500);
  await phase('wake-riders-preview', MOVING);
  await app.key('enter');
  await app.waitForText('First to', { timeoutMs: 8000 });
  // The default setup (three rivals, first to 3): the race starts after the countdown.
  await app.key('enter');
  await app.waitForText('Round 1:', { timeoutMs: 6000 });
  await app.waitFor((s) => !s.contains('Round 1:'), { timeoutMs: 8000, what: 'the race' });
  const until = Date.now() + 2000;
  while (Date.now() < until) await steer();
  await phase('wake-riders-play', PLAY, steer);
  await app.key('escape');
  await sleep(1500);
  await phase('wake-riders-paused-menu', PAUSED);
  // The baseline: the Phase 1 real-time game, same window.
  await leaveGame(app, 'Wake Riders', 'quit');
  await playGame(app, 'Cloud Hopper');
  await app.waitForText('GET READY', { timeoutMs: 8000 });
  await app.key('space');
  const flap = async (): Promise<void> => {
    await app.key('space');
    await sleep(230 + Math.floor(Math.random() * 160));
  };
  const warm = Date.now() + 2000;
  while (Date.now() < warm) await flap();
  await phase('cloud-hopper-play-baseline', PLAY, flap);
  await quitHub(app);
  result.exit = { code: app.exit?.code, restore: restoreCheck(app).ok, echo: echoCheck(app) ?? null };
} catch (e) {
  result.error = String(e).slice(0, 400);
} finally {
  await app.close();
  cleanup(h);
}
// CPU: Wake Riders in play may cost no more than the Phase 1 game in the same window plus ten points
// of one core (it simulates and draws a 60 Hz game at the 30 fps rung).
const cpuOf = (name: string): number | undefined => ((result.phases[name] as { cpuPct?: number | null } | undefined)?.cpuPct ?? undefined);
const wakeCpu = cpuOf('wake-riders-play');
const baseCpu = cpuOf('cloud-hopper-play-baseline');
if (wakeCpu !== undefined && baseCpu !== undefined && wakeCpu > baseCpu + 10) failures.push(`wake-riders-play: ${wakeCpu}% CPU over the Cloud Hopper baseline ${baseCpu}% + 10`);
result.failures = failures;
log(JSON.stringify(result.exit ?? result.error));
for (const f of failures) log('FAIL', f);
writeResult(`realtime-g5-${profile}-${cols}x${rows}.json`, result);
if (failures.length > 0 || result.error !== undefined) process.exitCode = 1;
