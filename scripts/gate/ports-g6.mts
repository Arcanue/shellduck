// Ports gate G6 (a per-game version of c7-budget.mts): the same measurements, one hub per game of the catalog:
// the demo on the game's page and the game in play in the hub, with the same rules. Also fails a
// preview that does more work than engine.md section 8 allows, counted in instructions: its share of a
// core (cpuPct) is three times as high on a slow core as on a fast one. Original description of c7 follows.
//
// Budgets of the hub process, phase by phase: CPU (ps time deltas over a window),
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
// Phases, for each game: the demo on its page, and the game in play while its keys are pressed.
//
//   npx tsx scripts/gate/ports-g6.mts [profile] [WxH] [game,game]    (default ghostty 120x40; C7_WINDOW_MS=15000)
//     -> $SUDOCADE_GATE_OUT/ports-g6-<profile>-<WxH>.json   (needs a build: present() is timed in dist)
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { demoSlot } from '../../src/hub/app/ui/sizes.ts';
import { FRAME_BUDGETS } from '../../src/engine/contracts/index.ts';
import { PREVIEW_PEAK_BYTES_PER_CELL, previewByteBudget } from '../../src/hub/preview.ts';
import { readWorkCounters, workBetween } from '../../src/engine/testing/work-counters.ts';
import { inGame, leaveGame, openGamePage, quitHub, waitForHome, spawnPty, makeHome, SUDOCADE, GATE_DIR, GATE_ENV, USE_SOURCE, sleep, log, cleanup, restoreCheck, echoCheck, hubPid, cpuOver, fakeRuns, writeResult, type PtySession } from './lib.mts';

const WINDOW = Number(process.env.C7_WINDOW_MS ?? 15_000);
const only = process.argv[4]?.split(',');
const profile = (process.argv[2] ?? 'ghostty') as 'ghostty';
const [cols, rows] = (process.argv[3] ?? '120x40').split('x').map(Number) as [number, number];
/** The preview rule (src/hub/preview.ts previewByteBudget: FRAME_BUDGETS.hubIdle on average, a slot repaint at most) and the Phase 0 in-hub play target. */
const slot = demoSlot({ width: cols, height: rows });
const { avgBytes: PREVIEW_FRAME_BYTES, peakBytes: PREVIEW_PEAK_BYTES } = previewByteBudget(slot ?? { width: 0, height: 0 });
const PLAY_FRAME_BYTES = FRAME_BUDGETS.gpu.bytesPerFrame;
const PLAY_HARD_CAP_BYTES = FRAME_BUDGETS.gpu.hardCapBytes;
/** The slowest a demo is drawn is 8 fps (DEMO_MIN_FPS): a moving preview sends at least half of that, title cards included. */
const PREVIEW_MIN_FPS = 4;
/** The most work a demo and the page around it may do (docs/architecture/engine.md section 8). */
const PREVIEW_M_INSTRUCTIONS = 400;

/** What a phase is held to. */
type Rule = { readonly kind: 'preview' | 'play'; /** Must it send frames (true), must it send none (false), or either (undefined)? */ readonly moving: boolean | undefined } | undefined;
const MOVING: Rule = { kind: 'preview', moving: true };
const PLAY: Rule = { kind: 'play', moving: true };
const failures: string[] = [];

if (USE_SOURCE) log('note: SUDOCADE_GATE_SOURCE=1 runs the hub from source, so present() is not timed (CPU, frames and agent polls still are)');
let h = makeHome('portsg6');
let perfOut = join(h.dir, 'perf.json');
let env: Record<string, string> = { ...GATE_ENV, ...h.env, NODE_OPTIONS: `--import ${pathToFileURL(join(GATE_DIR, 'perf-preload.mjs')).href}`, GATE_PERF_OUT: perfOut };
const result: Record<string, unknown> & { phases: Record<string, unknown> } = {
  profile,
  size: `${cols}x${rows}`,
  windowMs: WINDOW,
  budgets: { previewAvgFrameBytes: PREVIEW_FRAME_BYTES, previewPeakFrameBytes: PREVIEW_PEAK_BYTES, previewPeakBytesPerCell: PREVIEW_PEAK_BYTES_PER_CELL, previewSlot: slot === undefined ? null : `${slot.width}x${slot.height}`, playFrameBytes: PLAY_FRAME_BYTES, playHardCapBytes: PLAY_HARD_CAP_BYTES },
  phases: {},
};
let app!: PtySession;
const spawnFor = async (): Promise<void> => {
  cleanup(h);
  h = makeHome('portsg6');
  perfOut = join(h.dir, 'perf.json');
  env = { ...GATE_ENV, ...h.env, NODE_OPTIONS: `--import ${pathToFileURL(join(GATE_DIR, 'perf-preload.mjs')).href}`, GATE_PERF_OUT: perfOut };
  app = await spawnPty([...SUDOCADE, 'hub'], { cols, rows, profile, env, timeoutMs: 120_000 });
};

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

const GAMES: { id: string; title: string; keys: string[] }[] = [
  { id: 'cloud-hopper', title: 'Cloud Hopper', keys: ['space'] },
  { id: 'snake', title: 'Snake', keys: ['up', 'right', 'down', 'left'] },
  { id: 'tic-tac-toe', title: 'Tic-Tac-Toe', keys: ['right', 'enter', 'down', 'enter'] },
  { id: 'token-muncher', title: 'Token Muncher', keys: ['left', 'up', 'right', 'down'] },
  { id: 'byte-runner', title: 'Byte Runner', keys: ['right', 'space', 'right'] },
  { id: 'block-drop', title: 'Block Drop', keys: ['left', 'up', 'right', 'space', 'down'] },
  { id: 'chess', title: 'Chess', keys: ['enter', 'right', 'up', 'enter'] },
  { id: 'four-in-a-row', title: 'Four in a Row', keys: ['right', 'space', 'left', 'space'] },
  { id: 'sudoku', title: 'Sudoku', keys: ['right', 'down', '5', 'left', '3'] },
  { id: 'merge-up', title: 'Merge Up', keys: ['left', 'up', 'right', 'down'] },
  { id: 'bug-sweeper', title: 'Bug Sweeper', keys: ['space', 'right', 'down', 'space'] },
  { id: 'rps', title: 'Rock Paper Scissors', keys: ['r', 'p', 's', 'enter'] },
  { id: 'hangman', title: 'Hangman', keys: ['e', 'a', 't', 'o'] },
];
const exits: Record<string, unknown> = {};
for (const g of GAMES) {
  if (only && !only.includes(g.id)) continue;
  await spawnFor();
  try {
    await waitForHome(app, 20_000);
    await openGamePage(app, g.title);
    await sleep(2500);
    await phase(`${g.id}-preview`, MOVING);
    const work = (result.phases[`${g.id}-preview`] as { work?: { mInstructionsPerSec?: number | null } | null }).work?.mInstructionsPerSec;
    if (typeof work === 'number' && work > PREVIEW_M_INSTRUCTIONS) failures.push(`${g.id}-preview: ${work} M instructions a second, over the ${PREVIEW_M_INSTRUCTIONS} M preview budget`);
    await app.key('enter');
    await app.waitFor((s) => inGame(s) && s.lines.at(-1)!.includes(g.title), { timeoutMs: 8000, what: `${g.id} running` });
    await sleep(1500);
    let k = 0;
    const press = async (): Promise<void> => {
      await app.key(g.keys[k++ % g.keys.length]!);
      await sleep(180 + Math.floor(Math.random() * 120));
    };
    const until = Date.now() + 2500;
    while (Date.now() < until) await press();
    await phase(`${g.id}-play`, PLAY, press);
    await leaveGame(app, g.title, 'save');
    await quitHub(app);
    exits[g.id] = { code: app.exit?.code, restore: restoreCheck(app).ok, echo: echoCheck(app) ?? null };
  } catch (e) {
    failures.push(`${g.id}: ${String(e).slice(0, 200)}`);
  } finally {
    await app.close();
    cleanup(h);
  }
}
result.exits = exits;
result.failures = failures;
for (const f of failures) log('FAIL', f);
writeResult(`ports-g6-${profile}-${cols}x${rows}.json`, result);
if (failures.length > 0) process.exitCode = 1;
