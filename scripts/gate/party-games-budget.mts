// Party-games gate G5: the hub's budgets with each of the four games, as c7-budget.mts measures them
// for Cloud Hopper and Snake. For each game: the demo on its page (average frame at most FRAME_BUDGETS.hubIdle,
// one slot repaint at most, at most 400 M instructions a second), and the game in play in the hub (no frame over
// the cap in force, none over the 64 KiB target, none over the hard cap), with CPU and present() time.
// Play is driven the way a person plays: a key or a click every few hundred milliseconds. Splash Arena
// is played with a terminal that sends no key-release events (the harness profile can turn them off).
//
//   npx tsx scripts/gate/party-games-budget.mts [profile] [WxH] [game,...]     (PG_WINDOW_MS=10000)
//     -> $SUDOCADE_GATE_OUT/party-games-budget-<profile>-<WxH>.json     (needs a build: present() is timed in dist)
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { FRAME_BUDGETS } from '../../src/engine/contracts/index.ts';
import { readWorkCounters, workBetween } from '../../src/engine/testing/work-counters.ts';
import { demoSlot } from '../../src/hub/app/ui/sizes.ts';
import { previewByteBudget } from '../../src/hub/preview.ts';
import { inGame, openGamePage, waitForHome, spawnPty, makeHome, SUDOCADE, GATE_DIR, GATE_ENV, USE_SOURCE, sleep, log, cleanup, restoreCheck, hubPid, cpuOver, writeResult, type PtySession } from './lib.mts';

const WINDOW = Number(process.env.PG_WINDOW_MS ?? 10_000);
const profile = (process.argv[2] ?? 'ghostty') as 'ghostty';
const [cols, rows] = (process.argv[3] ?? '120x40').split('x').map(Number) as [number, number];
const ONLY = (process.argv[4] ?? 'bread-lobbers,quack-bluff,pond-push,splash-arena').split(',');
// The same demo takes 3 % or 10 % of a core, depending on the core macOS picks: its work is counted in
// instructions (as in ports-g6.mts), and in CPU time only where a system does not count them.
const PREVIEW_M_INSTRUCTIONS = 400;
const PREVIEW_CPU_PCT = 3;
const slot = demoSlot({ width: cols, height: rows });
const { avgBytes: PREVIEW_AVG, peakBytes: PREVIEW_PEAK } = previewByteBudget(slot ?? { width: 0, height: 0 });
const PLAY_BYTES = FRAME_BUDGETS.gpu.bytesPerFrame;
const PLAY_HARD = FRAME_BUDGETS.gpu.hardCapBytes;

/** Each opens on a card of options with one gold button. */
const START = /\bSTART\b/;
/** Presses `key` on that card and waits until the game itself is there. */
const start = async (a: PtySession, key: string, playing: RegExp): Promise<void> => {
  await a.key(key);
  await a.waitFor((s) => !START.test(s.text()) && playing.test(s.text()), { timeoutMs: 15_000, what: `play (${playing.source})` });
};
const GAMES = [
  { id: 'bread-lobbers', title: 'Bread Lobbers', start: (a: PtySession) => start(a, 'space', /waddle/), act: async (a: PtySession, i: number) => { await a.key(i % 3 === 0 ? 'left' : 'up'); await sleep(300); if (i % 12 === 11) await a.key('space'); } },
  { id: 'quack-bluff', title: 'Quack Bluff', start: (a: PtySession) => start(a, 'enter', /Round 1/), act: async (a: PtySession, i: number) => { await a.key(i % 2 === 0 ? 'up' : 'right'); await sleep(350); if (i % 9 === 8) await a.key('enter'); } },
  { id: 'pond-push', title: 'Pond Push', start: (a: PtySession) => start(a, 'enter', /LOCK IN/), act: async (a: PtySession, i: number) => { await a.key(i % 4 === 3 ? 'tab' : 'up'); await sleep(300); if (i % 20 === 19) await a.key('enter'); } },
  { id: 'splash-arena', title: 'Splash Arena', start: (a: PtySession) => start(a, 'enter', /Tide in/), act: async (a: PtySession, i: number) => { await a.key(['right', 'down', 'left', 'up'][Math.floor(i / 3) % 4]!); await sleep(250); if (i % 10 === 9) await a.key('space'); } },
].filter((g) => ONLY.includes(g.id));

const failures: string[] = [];
const result: Record<string, unknown> & { phases: Record<string, unknown> } = { profile, size: `${cols}x${rows}`, windowMs: WINDOW, budgets: { previewAvg: PREVIEW_AVG, previewPeak: PREVIEW_PEAK, previewMInstructions: PREVIEW_M_INSTRUCTIONS, previewCpuPct: PREVIEW_CPU_PCT, playBytes: PLAY_BYTES, playHard: PLAY_HARD }, phases: {} };
if (USE_SOURCE) log('note: SUDOCADE_GATE_SOURCE=1 runs the hub from source, so present() is not timed');
// One hub per game.
let h = makeHome('pgb');
let perfOut = '';
let app: PtySession;
async function boot(): Promise<void> {
  h = makeHome('pgb');
  perfOut = join(h.dir, 'perf.json');
  const env = { ...GATE_ENV, ...h.env, NODE_OPTIONS: `--import ${pathToFileURL(join(GATE_DIR, 'perf-preload.mjs')).href}`, GATE_PERF_OUT: perfOut };
  app = await spawnPty([...SUDOCADE, 'hub'], { cols, rows, profile, env, timeoutMs: 900_000 });
}

type PresentRow = [number, number, number, number, number, number, number, number];
async function presents(): Promise<PresentRow[]> {
  const pid = hubPid(h);
  if (pid === undefined) return [];
  process.kill(pid, 'SIGUSR2');
  await sleep(300);
  return existsSync(perfOut) ? (JSON.parse(readFileSync(perfOut, 'utf8')) as PresentRow[]) : [];
}
const pct = (a: readonly number[], p: number): number => { const s = [...a].sort((x, y) => x - y); return s.length === 0 ? NaN : s[Math.min(s.length - 1, Math.floor(s.length * p))]!; };

async function phase(name: string, kind: 'preview' | 'play', during?: () => Promise<void>): Promise<void> {
  const pid = hubPid(h)!;
  const before = (await presents()).length;
  const t0 = performance.now();
  let stop = false;
  const driver = during ? (async () => { while (!stop) await during(); })() : Promise.resolve();
  const work0 = await readWorkCounters(pid);
  const workT0 = performance.now();
  const cpu = await cpuOver(pid, WINDOW);
  const work = workBetween(work0, await readWorkCounters(pid), (performance.now() - workT0) / 1000)?.mInstructionsPerSec;
  stop = true;
  await driver;
  const secs = (performance.now() - t0) / 1000;
  const mine = (await presents()).slice(before).filter((r) => r[3] === 0);
  const sent = mine.filter((r) => r[2] > 0);
  const sizes = sent.map((r) => r[2]);
  const ms = mine.map((r) => r[1]);
  const maxFrame = sizes.reduce((a, b) => Math.max(a, b), 0);
  const avg = sizes.length === 0 ? 0 : Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length);
  const caps = [...new Set(sent.map((r) => r[6]))].sort((a, b) => a - b);
  const overCap = sent.filter((r) => r[6] > 0 && r[2] > r[6]);
  const uncapped = sent.filter((r) => r[6] === 0);
  const row = { mInstructionsPerSec: work ?? null, cpuPct: cpu === undefined ? null : +cpu.toFixed(2), presentsPerSec: +(mine.length / secs).toFixed(1), framesPerSec: +(sent.length / secs).toFixed(1), avgFrameBytes: avg, p95FrameBytes: sizes.length === 0 ? 0 : pct(sizes, 0.95), maxFrameBytes: maxFrame, presentMedianMs: +pct(ms, 0.5).toFixed(3), presentP95Ms: +pct(ms, 0.95).toFixed(3), presentMaxMs: +pct(ms, 1).toFixed(3), frameCaps: caps, framesOverCap: overCap.length, framesWithoutCap: uncapped.length };
  result.phases[name] = row;
  const fail = (m: string): void => { failures.push(`${name}: ${m}`); };
  if (kind === 'preview') {
    if (sent.length === 0) fail('the preview sent no frame');
    if (avg > PREVIEW_AVG) fail(`average frame ${avg} B over ${PREVIEW_AVG} B`);
    if (maxFrame > PREVIEW_PEAK) fail(`largest frame ${maxFrame} B over the ${PREVIEW_PEAK} B peak allowance`);
    if (work !== undefined && work > PREVIEW_M_INSTRUCTIONS) fail(`${work} M instructions a second, over ${PREVIEW_M_INSTRUCTIONS} M`);
    if (work === undefined && cpu !== undefined && cpu > PREVIEW_CPU_PCT) fail(`CPU ${cpu.toFixed(1)} % over ${PREVIEW_CPU_PCT} %`);
  } else {
    if (sent.length === 0) fail('the game in play sent no frame');
    if (uncapped.length > 0) fail(`${uncapped.length} frames sent with no frame cap in force`);
    if (overCap.length > 0) fail(`${overCap.length} frames over the cap in force`);
    if (caps.some((c) => c > PLAY_BYTES)) fail(`not measured at the ${PLAY_BYTES} B target (ladder left the 30 fps rung: ${caps.join(', ')}); run again on a calm machine`);
    else if (maxFrame > PLAY_BYTES) fail(`largest frame ${maxFrame} B over the ${PLAY_BYTES} B target`);
    if (maxFrame > PLAY_HARD) fail(`largest frame ${maxFrame} B over the ${PLAY_HARD} B hard cap`);
  }
  log(name, JSON.stringify(row));
}

for (const g of GAMES) {
  await boot();
  try {
    await waitForHome(app, 20_000);
    await openGamePage(app, g.title);
    await sleep(2500);
    await phase(`${g.id}-preview`, 'preview');
    await app.key('enter');
    await app.waitFor((s) => inGame(s) && START.test(s.text()), { timeoutMs: 15_000, what: `${g.title} running` });
    await g.start(app);
    await sleep(2500);
    let i = 0;
    const act = async (): Promise<void> => { await g.act(app, i++); };
    const until = Date.now() + 3000;
    while (Date.now() < until) await act();
    await phase(`${g.id}-play`, 'play', act);
    await app.key('ctrl+c');
    await sleep(300);
    await app.key('ctrl+c');
    const exit = await app.waitForExit({ timeoutMs: 10_000 });
    result[`${g.id}-exit`] = { code: exit.code, restore: restoreCheck(app).ok };
  } catch (e) {
    result[`${g.id}-error`] = String(e).slice(0, 400);
    failures.push(`${g.id}: ${String(e).slice(0, 200)}`);
  } finally {
    await app.close();
    cleanup(h);
  }
}
result.failures = failures;
for (const f of failures) log('FAIL', f);
writeResult(`party-games-budget-${profile}-${cols}x${rows}.json`, result);
if (failures.length > 0) process.exitCode = 1;
