// Gate G3: Featherstorm (and Splat Standoff, for the frame bytes) inside the budgets in the hub at
// 120x40 and 200x60, and Featherstorm's quality ladder adapting under load.
//
// What is measured (the hub process, through perf-preload.mjs, as in c7-budget.mts):
//   previews   FRAME_BUDGETS.hubIdle on average (4 KB) and a slot repaint at most; the preview must move.
//   play       no frame over the frame cap in force, none sent uncapped, none over the 200 KiB hard cap;
//              the calm run must stay on the 30 fps rung so the 64 KiB target is what was tested.
//   CPU        the hub's CPU share of one core during play must stay under CPU_LIMIT_PCT. That is the
//              engine's per-frame budget (sim 1 + raster 1 + encode 0.5 ms, engine.md section 8) at the
//              30 fps rung, 7.5 %, doubled for the hub, the sidebar and the pty. (The unit test
//              src/games/featherstorm/budget.test.ts holds the per-frame ms at 160x48.)
//   ladder     a second hub is started on a slow link (the harness delays every terminal reply by
//              LINK_DELAY_MS, as SSH would): the quality ladder must step down (a lower fps rung or a
//              different frame cap than the calm run) and still keep every frame under the cap in force.
//   detail     a third hub, from source with new-games-fs-debug.mjs, plays Featherstorm while its own
//              thread is starved (45 ms busy of every 50, only while a flag file exists) and reads the
//              detail level the game draws at off the debug HUD (`dN`): calm, starved, calm again.
//              Featherstorm's detail ladder must step down while starved, climb back after, and the
//              duck must keep moving (input is not lost) (CR-07).
//
//   npx tsx scripts/gate/new-games-budget.mts [profile] [WxH,WxH]   (default ghostty 120x40,200x60)
//     NG_SKIP_DETAIL=1 leaves out the detail run; NG_ONLY_DETAIL=1 runs only it
//     -> $SUDOCADE_GATE_OUT/new-games-budget-<profile>.json   (needs a build: present() is timed in dist)
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { FRAME_BUDGETS } from '../../src/engine/contracts/index.ts';
import { demoSlot } from '../../src/hub/app/ui/sizes.ts';
import { previewByteBudget } from '../../src/hub/preview.ts';
import { GATE_DIR, GATE_ENV, SUDOCADE, REPO, USE_SOURCE, leaveGame, openGamePage, playGame, waitForHome, cleanup, dump, cpuOver, hubPid, log, makeHome, restoreCheck, sleep, spawnPty, writeResult, type Home, type PtySession } from './lib.mts';

const WINDOW = Number(process.env.NG_WINDOW_MS ?? 12_000);
const profile = (process.argv[2] ?? 'ghostty') as 'ghostty';
const sizes = (process.argv[3] ?? '120x40,200x60').split(',').map((s) => s.split('x').map(Number) as [number, number]);
// sim 1 + raster 1 + encode 0.5 ms a frame (engine.md section 8) at the 30 fps rung is 7.5 % of a
// core; doubled for the hub, the sidebar and the pty: 15 %.
const CPU_LIMIT_PCT = 2 * ((1 + 1 + 0.5) * 30) / 10;
const LINK_DELAY_MS = 120;
const PLAY_BYTES = FRAME_BUDGETS.gpu.bytesPerFrame;
const HARD = FRAME_BUDGETS.gpu.hardCapBytes;

type PresentRow = [number, number, number, number, number, number, number, number];
const pct = (a: readonly number[], p: number): number => {
  const s = [...a].sort((x, y) => x - y);
  return s.length === 0 ? NaN : s[Math.min(s.length - 1, Math.floor(s.length * p))]!;
};

async function withHub(cols: number, rows: number, replyDelayMs: number | undefined, body: (ctx: Ctx) => Promise<void>): Promise<{ phases: Record<string, any>; failures: string[]; exit: unknown }> {
  const h = makeHome('ng-budget');
  const perfOut = join(h.dir, 'perf.json');
  const env = { ...GATE_ENV, ...h.env, NODE_OPTIONS: `--import ${pathToFileURL(join(GATE_DIR, 'perf-preload.mjs')).href}`, GATE_PERF_OUT: perfOut };
  const app = await spawnPty([...SUDOCADE, 'hub'], { cols, rows, profile, env, timeoutMs: 600_000, ...(replyDelayMs !== undefined ? { replyDelayMs } : {}) });
  const phases: Record<string, any> = {};
  const failures: string[] = [];
  const slot = demoSlot({ width: cols, height: rows });
  const { avgBytes: PREV_AVG, peakBytes: PREV_PEAK } = previewByteBudget(slot ?? { width: 0, height: 0 });
  const presents = async (): Promise<PresentRow[]> => {
    const pid = hubPid(h);
    if (pid === undefined) return [];
    process.kill(pid, 'SIGUSR2');
    await sleep(300);
    return existsSync(perfOut) ? (JSON.parse(readFileSync(perfOut, 'utf8')) as PresentRow[]) : [];
  };
  const ctx: Ctx = {
    app,
    async phase(name, kind, during) {
      const before = (await presents()).length;
      const t0 = performance.now();
      let stop = false;
      const driver = during ? (async () => { while (!stop) await during(); })() : Promise.resolve();
      const cpu = await cpuOver(hubPid(h)!, WINDOW);
      stop = true;
      await driver;
      const secs = (performance.now() - t0) / 1000;
      const mine = (await presents()).slice(before).filter((r) => r[3] === 0);
      const sent = mine.filter((r) => r[2] > 0);
      const sizesB = sent.map((r) => r[2]);
      const caps = [...new Set(sent.map((r) => r[6]))].sort((a, b) => a - b);
      const overCap = sent.filter((r) => r[6] > 0 && r[2] > r[6]);
      const uncapped = sent.filter((r) => r[6] === 0);
      const row = {
        cpuPct: cpu === undefined ? null : +cpu.toFixed(1),
        presentsPerSec: +(mine.length / secs).toFixed(1),
        framesWithBytesPerSec: +(sent.length / secs).toFixed(1),
        avgFrameBytes: sizesB.length === 0 ? 0 : Math.round(sizesB.reduce((a, b) => a + b, 0) / sizesB.length),
        p95FrameBytes: sizesB.length === 0 ? 0 : pct(sizesB, 0.95),
        maxFrameBytes: sizesB.reduce((a, b) => Math.max(a, b), 0),
        frameCapsBytes: caps,
        framesOverCap: overCap.length,
        framesWithoutCap: uncapped.length,
        framesHeldToCap: sent.filter((r) => r[7] > 0).length,
        presentP95Ms: +pct(mine.map((r) => r[1]), 0.95).toFixed(3),
      };
      phases[name] = row;
      const fail = (what: string): void => void failures.push(`${name}: ${what}`);
      if (kind === 'preview') {
        if (sent.length / secs < 4) fail(`a preview that should move sent ${(sent.length / secs).toFixed(1)} frames a second`);
        if (row.avgFrameBytes > PREV_AVG) fail(`average frame ${row.avgFrameBytes} B over ${PREV_AVG} B`);
        if (row.maxFrameBytes > PREV_PEAK) fail(`largest frame ${row.maxFrameBytes} B over the ${PREV_PEAK} B peak allowance`);
      } else {
        if (sent.length === 0) fail('a game in play sent no frame');
        if (uncapped.length > 0) fail(`${uncapped.length} frames sent with no frame cap in force`);
        if (overCap.length > 0) fail(`${overCap.length} frames over the cap in force`);
        if (row.maxFrameBytes > HARD) fail(`largest frame ${row.maxFrameBytes} B over the ${HARD} B hard cap`);
        if (kind === 'play-calm') {
          if (caps.some((c) => c > PLAY_BYTES)) fail(`not measured at the ${PLAY_BYTES} B target: the ladder left the 30 fps rung (caps ${caps.join(', ')}); run again on a calm machine`);
          else if (row.maxFrameBytes > PLAY_BYTES) fail(`largest frame ${row.maxFrameBytes} B over the ${PLAY_BYTES} B target`);
          if (row.cpuPct !== null && row.cpuPct > CPU_LIMIT_PCT) fail(`CPU ${row.cpuPct}% of a core over the ${CPU_LIMIT_PCT}% limit`);
        }
      }
      log(name, JSON.stringify(row));
    },
    async select(title) {
      await app.key('1');
      await openGamePage(app, title);
      await sleep(1500);
    },
  };
  let exit: unknown;
  try {
    await waitForHome(app, 20_000);
    await sleep(2000);
    await body(ctx);
    await app.key('ctrl+c');
    await app.waitForText('Quit Sudocade?', { timeoutMs: 3000 });
    await app.key('ctrl+c');
    const e = await app.waitForExit({ timeoutMs: 10_000 });
    exit = { code: e.code, restore: restoreCheck(app).ok };
  } catch (e) {
    failures.push(`run: ${String(e).slice(0, 300)}`);
  } finally {
    await app.close();
    cleanup(h);
  }
  return { phases, failures, exit };
}

interface Ctx {
  readonly app: PtySession;
  phase(name: string, kind: 'preview' | 'play-calm' | 'play-slow', during?: () => Promise<void>): Promise<void>;
  /** Opens the game's page, where its demo plays and Enter starts it. */
  select(title: string): Promise<void>;
}

/** Featherstorm played like a person: walk, turn, fire. */
const featherDriver = (app: PtySession, cols: number, rows: number) => {
  let i = 0;
  return async (): Promise<void> => {
    const k = i++ % 4;
    if (k === 0) await app.hold('w', 450);
    else if (k === 1) await app.hold(i % 8 < 4 ? 'left' : 'right', 380);
    else if (k === 2) await app.click(Math.floor(cols / 2) - 10, Math.floor(rows / 3));
    else await app.hold('s', 250);
  };
};

/** Splat Standoff played like a person: lock a plan, watch the reveal, go on. */
const splatDriver = (app: PtySession) => {
  let i = 0;
  return async (): Promise<void> => {
    const t = (await app.snapshot()).text();
    if (t.includes('Pick a start spot')) await app.key(String((i++ % 5) + 1), 'enter');
    else if (/NEXT ROUND|NEXT SET|PLAY AGAIN|\bSKIP\b/.test(t)) await app.key('enter');
    else if (t.includes('Skip it')) await app.key('x');
    else if (t.includes('LOCK IN')) await app.key('f', String((i++ % 5) + 1), 'enter');
    await sleep(120);
  };
};

const report: Record<string, any> = { profile, cpuLimitPct: CPU_LIMIT_PCT, linkDelayMs: LINK_DELAY_MS, sizes: {} };
let failed = false;
// NG_ONLY_DETAIL=1 runs only the detail-under-load part (no build needed: it runs from source).
for (const [cols, rows] of process.env.NG_ONLY_DETAIL === '1' ? [] : sizes) {
  const tag = `${cols}x${rows}`;
  if (USE_SOURCE) log('note: SUDOCADE_GATE_SOURCE=1: present() is not timed');
  const calm = await withHub(cols, rows, undefined, async (c) => {
    await c.select('Splat Standoff');
    await c.phase('preview-splat-standoff', 'preview');
    await c.select('Featherstorm');
    await c.phase('preview-featherstorm', 'preview');
    await c.app.key('enter');
    await c.app.waitForText(/to start/, { timeoutMs: 10_000 });
    await c.app.click(Math.floor(cols / 2) - 10, Math.floor(rows / 3));
    await sleep(800);
    await c.phase('featherstorm-play', 'play-calm', featherDriver(c.app, cols, rows));
    await leaveGame(c.app, 'Featherstorm', 'quit');
    await c.select('Splat Standoff');
    await c.app.key('enter');
    await c.app.waitForText('Skip it', { timeoutMs: 10_000 });
    await c.phase('splat-standoff-play', 'play-calm', splatDriver(c.app));
    await leaveGame(c.app, 'Splat Standoff', 'quit');
  });
  const slow = await withHub(cols, rows, LINK_DELAY_MS, async (c) => {
    await c.select('Featherstorm');
    await c.app.key('enter');
    await c.app.waitForText(/to start/, { timeoutMs: 15_000 });
    await c.app.click(Math.floor(cols / 2) - 10, Math.floor(rows / 3));
    await sleep(800);
    // Settle: the ladder steps down one rung at most a second, so give it time before measuring.
    const d = featherDriver(c.app, cols, rows);
    const until = Date.now() + 10_000;
    while (Date.now() < until) await d();
    await c.phase('featherstorm-play-slow-link', 'play-slow', d);
    await leaveGame(c.app, 'Featherstorm', 'quit');
  });
  const calmPlay = calm.phases['featherstorm-play'];
  const slowPlay = slow.phases['featherstorm-play-slow-link'];
  const adapted = calmPlay !== undefined && slowPlay !== undefined && (JSON.stringify(slowPlay.frameCapsBytes) !== JSON.stringify(calmPlay.frameCapsBytes) || slowPlay.presentsPerSec < calmPlay.presentsPerSec * 0.8);
  if (!adapted) slow.failures.push('featherstorm-play-slow-link: the ladder did not step down on a slow link (same caps and frame rate as the calm run)');
  report.sizes[tag] = { calm, slow, ladderAdapted: adapted };
  for (const f of [...calm.failures, ...slow.failures]) {
    log('FAIL', tag, f);
    failed = true;
  }
}
/**
 * Featherstorm's own detail ladder under a starved hub (see the header). Reads `@x,y aN dK` off the
 * debug HUD while a person-like driver plays.
 */
async function detailUnderLoad(cols: number, rows: number): Promise<{ phases: Record<string, any>; failures: string[]; exit: unknown }> {
  const h = makeHome('ng-detail');
  const flag = join(h.dir, 'starve');
  const env = { ...h.env, GATE_STARVE_FILE: flag };
  const argv = [process.execPath, '--import', 'tsx', '--import', join(GATE_DIR, 'new-games-fs-debug.mjs'), join(REPO, 'src', 'main.ts'), 'hub'];
  const app = await spawnPty(argv, { cols, rows, profile, cwd: REPO, env, timeoutMs: 600_000 });
  const phases: Record<string, any> = {};
  const failures: string[] = [];
  const read = async (): Promise<{ level: number; pose: string } | null> => {
    const m = / (@\d+\.\d,\d+\.\d) a\d+ d(\d)\b/u.exec((await app.snapshot()).text());
    return m === null ? null : { level: Number(m[2]), pose: m[1]! };
  };
  const watch = async (name: string, ms: number): Promise<void> => {
    const drive = featherDriver(app, cols, rows);
    const levels: number[] = [];
    const poses = new Set<string>();
    // When (seconds into the phase) the level changed, and to what.
    const changes: [number, number][] = [];
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      await drive();
      const seen = await read();
      if (seen !== null) {
        if (levels.at(-1) !== seen.level) changes.push([+((performance.now() - t0) / 1000).toFixed(1), seen.level]);
        levels.push(seen.level);
        poses.add(seen.pose);
      }
    }
    phases[name] = { samples: levels.length, levels: [...new Set(levels)].sort(), max: Math.max(...levels), last: levels.at(-1) ?? null, lastFew: levels.slice(-4), changes, distinctPoses: poses.size };
    log('detail', name, JSON.stringify(phases[name]));
  };
  let exit: unknown;
  try {
    await waitForHome(app);
    await playGame(app, 'Featherstorm');
    await app.waitForText(/to start/, { timeoutMs: 20_000 });
    await app.click(Math.floor(cols / 2) - 10, Math.floor(rows / 3));
    await sleep(800);
    await watch('calm', 6000);
    writeFileSync(flag, '');
    await watch('starved', 10_000);
    await dump(app, `ng-detail-${cols}x${rows}-starved`, true);
    rmSync(flag, { force: true });
    // The engine climbs one fps rung after 5 s of headroom (15 -> 20 -> 30 fps), and the game one
    // detail level after 3 s of on-time frames at 30 fps: back to full takes about 20 s.
    await watch('recovered', Number(process.env.NG_RECOVER_MS ?? 40_000));
    await dump(app, `ng-detail-${cols}x${rows}-recovered`, true);
    const { calm, starved, recovered } = phases as Record<string, { samples: number; max: number; last: number | null; lastFew: number[]; distinctPoses: number }>;
    if (calm!.samples === 0 || starved!.samples === 0 || recovered!.samples === 0) failures.push('detail: the debug HUD was not read in every phase');
    if (!(starved!.max > Math.min(...(phases.calm.levels as number[])))) failures.push(`detail: the ladder did not step down while starved (calm ${phases.calm.levels}, starved ${phases.starved.levels})`);
    if (!(Math.max(...recovered!.lastFew) < starved!.max)) failures.push(`detail: the ladder did not climb back after the load (starved max ${starved!.max}, recovered last ${recovered!.lastFew})`);
    if (starved!.distinctPoses < 3) failures.push(`detail: the duck hardly moved while starved (${starved!.distinctPoses} poses): input lost?`);
    await leaveGame(app, 'Featherstorm', 'quit');
    await app.key('ctrl+c');
    await app.waitForText('Quit Sudocade?', { timeoutMs: 3000 });
    await app.key('ctrl+c');
    const e = await app.waitForExit({ timeoutMs: 10_000 });
    exit = { code: e.code, restore: restoreCheck(app).ok };
    if ((exit as { restore: boolean }).restore !== true) failures.push('detail: the terminal was not restored');
  } catch (e) {
    failures.push(`detail run: ${String(e).slice(0, 300)}`);
  } finally {
    rmSync(flag, { force: true });
    await app.close();
    cleanup(h);
  }
  return { phases, failures, exit };
}

if (process.env.NG_SKIP_DETAIL !== '1') {
  const [cols, rows] = sizes[0]!;
  const detail = await detailUnderLoad(cols, rows);
  report.detailUnderLoad = { size: `${cols}x${rows}`, ...detail };
  for (const f of detail.failures) {
    log('FAIL', f);
    failed = true;
  }
}
report.pass = !failed;
writeResult(`new-games-budget-${profile}.json`, report);
process.exit(failed ? 1 : 0);
