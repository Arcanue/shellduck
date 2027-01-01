// Gate criterion 4: sessions. Latency from a Claude mod record / a Codex hook event (the real sh
// writer, plugin-codex/bin/sudocade-report, into the temp home) to the Sessions screen and to the column
// beside a running game; priority order on both; a dead agent pid (a `sleep` this script starts)
// turning gone; old gone records hidden; a click in the column pausing the game and running the (fake) jump chain
// with the session's tty; `sudocade open` returning to the same paused game.
//
//   npx tsx scripts/gate/c4-sessions.mts [profile]     -> $SUDOCADE_GATE_OUT/c4-<profile>.json; exits 1 when a check fails
import { execFile, spawn } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitForHome, playGame, inGame, spawnPty, makeHome, SUDOCADE, REPO, dump, sleep, log, cleanup, restoreCheck, echoCheck, violations, fakeRuns, hubLog, sudocadeOpen, writeResult, type Home, type PtySession, type ScreenSnapshot } from './lib.mts';

const profile = (process.argv[2] ?? 'ghostty') as any;
const result: any = { profile };

function seed(h: Home, id: string, f: { state: string; cwd: string; title?: string; waitingFor?: string; sinceAgoMs?: number; tty?: string; agentPid?: number; agentStart?: string; env?: Record<string, string> }): void {
  const now = Date.now();
  const dir = join(h.sudocade, 'sessions');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const rec = {
    v: 1, agent: 'claude', id, seq: now, state: f.state, since: now - (f.sinceAgoMs ?? 0), cwd: f.cwd,
    ...(f.title ? { title: f.title } : {}), ...(f.waitingFor ? { waitingFor: f.waitingFor } : {}),
    ...(f.tty ? { tty: f.tty } : {}), ...(f.agentPid ? { agentPid: f.agentPid } : {}), ...(f.agentStart ? { agentStart: f.agentStart } : {}),
    env: f.env ?? { TERM_PROGRAM: 'ghostty', TERM_PROGRAM_VERSION: '1.4.0' }, source: 'mod',
  };
  const tmp = join(dir, `.claude-${id}.json.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(rec) + '\n', { mode: 0o600 });
  // atomic rename, as the mod does
  renameSync(tmp, join(dir, `claude-${id}.json`));
}

function hook(h: Home, event: string, payload: Record<string, unknown>, shell = 'sh'): Promise<number> {
  const t0 = performance.now();
  return new Promise((resolve, reject) => {
    const c = execFile(shell, [join(REPO, 'plugin-codex', 'bin', 'sudocade-report'), 'codex', event], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: h.dir, SUDOCADE_HOME: h.sudocade }, timeout: 5000 }, (e) => (e ? reject(e) : resolve(performance.now() - t0)));
    c.stdin?.end(JSON.stringify(payload));
  });
}

async function waitMs(app: PtySession, pred: (s: ScreenSnapshot) => boolean, t0: number, what: string): Promise<number | null> {
  try {
    await app.waitFor(pred, { timeoutMs: 6000, what });
    return Date.now() - t0;
  } catch {
    return null;
  }
}

function rowsOf(s: Pick<ScreenSnapshot, 'lines'>, names: string[], x0 = 0, x1 = 9999): Record<string, number> {
  const out: Record<string, number> = {};
  for (const n of names) {
    for (let y = 0; y < s.lines.length; y++) if (s.lines[y]!.slice(x0, x1).includes(n)) { out[n] = y; break; }
  }
  return out;
}

// ── A + B: latency on the Sessions screen and in the sidebar while playing ──
{
  const h = makeHome('c4a');
  // Tall enough for every row of the list.
  const app = await spawnPty([...SUDOCADE, 'hub'], { cols: 120, rows: 60, profile, env: h.env, timeoutMs: 300_000 });
  const lat: any = { screenClaude: [], screenCodex: [], screenCodexPerm: [], sideClaude: [], sideCodex: [], sideState: [], hookMs: [] };
  try {
    await waitForHome(app, 20_000);
    await app.key('2');
    await app.waitForText('Nobody is working', { timeoutMs: 4000 });
    for (let i = 1; i <= 5; i++) {
      await sleep(700 + i * 137); // land at different phases of the 2 s rescan
      let t0 = Date.now();
      seed(h, `scr-${i}`, { state: 'working', cwd: `/work/clsc${i}`, title: `Task ${i}` });
      lat.screenClaude.push(await waitMs(app, (s) => s.contains(`clsc${i}`), t0, `claude ${i}`));
      await sleep(311 * i % 900);
      t0 = Date.now();
      lat.hookMs.push(await hook(h, 'start', { session_id: `cx-scr-${i}`, cwd: `/work/cxsc${i}` }));
      lat.screenCodex.push(await waitMs(app, (s) => s.contains(`cxsc${i}`), t0, `codex ${i}`));
      await sleep(233 * i % 700);
      t0 = Date.now();
      lat.hookMs.push(await hook(h, 'permission', { session_id: `cx-scr-${i}`, cwd: `/work/cxsc${i}`, tool_name: `Tool${i}` }));
      lat.screenCodexPerm.push(await waitMs(app, (s) => s.lines.some((l) => l.includes(`cxsc${i}`) && l.includes('needs you')), t0, `codex perm ${i}`));
    }
    await dump(app, `c4-${profile}-sessions-screen`, true);
    // B: while playing Cloud Hopper (the column of names is the default while somebody works).
    await app.key('1');
    await playGame(app, 'Cloud Hopper');
    await app.waitForText('GET READY', { timeoutMs: 8000 });
    await app.key('space');
    for (let i = 1; i <= 5; i++) {
      await sleep(600 + i * 173);
      await app.key('space');
      let t0 = Date.now();
      seed(h, `side-${i}`, { state: 'needs-input', cwd: `/work/clsd${i}`, waitingFor: 'Which branch?' });
      lat.sideClaude.push(await waitMs(app, (s) => s.contains(`clsd${i}`), t0, `side claude ${i}`));
      await app.key('space');
      await sleep(197 * i % 800);
      t0 = Date.now();
      await hook(h, 'start', { session_id: `cx-side-${i}`, cwd: `/work/cxsd${i}` });
      lat.sideCodex.push(await waitMs(app, (s) => s.contains(`cxsd${i}`), t0, `side codex ${i}`));
      await app.key('space');
      await sleep(150);
      // A state change of an existing session: done → visible as ◆ in its row.
      t0 = Date.now();
      seed(h, `side-${i}`, { state: 'done', cwd: `/work/clsd${i}` });
      lat.sideState.push(await waitMs(app, (s) => { const y = s.lines.findIndex((l) => l.includes(`clsd${i}`)); return y >= 0 && /◆/.test(s.lines[y]!); }, t0, `side state ${i}`));
    }
    const s = await app.snapshot();
    result.playingWhileSessions = inGame(s) && !s.contains('PAUSED');
    await dump(app, `c4-${profile}-column-playing`, true);
    await app.key('escape');
    await app.waitForText('PAUSED', { timeoutMs: 3000 });
    await app.key('ctrl+c');
    await app.waitForText('Quit Sudocade?', { timeoutMs: 3000 }).catch(() => undefined);
    await app.key('ctrl+c');
    const exit = await app.waitForExit({ timeoutMs: 10_000 });
    result.a = { exit: exit.code, restore: restoreCheck(app).ok, echo: echoCheck(app) ?? null };
  } finally {
    await app.close();
    cleanup(h);
  }
  result.latency = lat;
  log('latency', JSON.stringify(lat));
}

// ── C + D + E: priority order, gone ageing, liveness, jump target, `sudocade open` back ──
{
  const h = makeHome('c4c');
  // A live process to stand in for an agent, then killed (liveness → gone).
  const sleeper = spawn('sleep', ['300'], { stdio: 'ignore' });
  const lstart = await new Promise<string>((r) => execFile('ps', ['-o', 'lstart=', '-p', String(sleeper.pid)], { env: { ...process.env, TZ: 'UTC' } }, (_e, out) => r(out.trim())));
  const M = 60_000;
  seed(h, 'p-idle', { state: 'idle', cwd: '/work/p7-idle', sinceAgoMs: 1 * M });
  seed(h, 'p-work-old', { state: 'working', cwd: '/work/p6-work-old', sinceAgoMs: 9 * M });
  seed(h, 'p-work-new', { state: 'working', cwd: '/work/p5-work-new', sinceAgoMs: 1 * M });
  seed(h, 'p-done', { state: 'done', cwd: '/work/p4-done', sinceAgoMs: 2 * M });
  seed(h, 'p-error', { state: 'error', cwd: '/work/p3-error', sinceAgoMs: 3 * M });
  seed(h, 'p-input', { state: 'needs-input', cwd: '/work/p2-input', sinceAgoMs: 4 * M, waitingFor: 'Which file?' });
  seed(h, 'p-perm-new', { state: 'needs-permission', cwd: '/work/p1b-perm-new', sinceAgoMs: 1 * M, waitingFor: 'Bash: ls' });
  seed(h, 'p-perm-old', { state: 'needs-permission', cwd: '/work/p1a-perm-old', sinceAgoMs: 8 * M, waitingFor: 'Bash: rm', tty: '/dev/ttys042', env: { TERM_PROGRAM: 'ghostty', TERM_PROGRAM_VERSION: '1.4.0' } });
  seed(h, 'p-gone-old', { state: 'gone', cwd: '/work/p9-gone-old', sinceAgoMs: 11 * M });
  seed(h, 'p-gone-new', { state: 'gone', cwd: '/work/p8-gone-new', sinceAgoMs: 1 * M });
  seed(h, 'p-live', { state: 'working', cwd: '/work/pl-live', sinceAgoMs: 0, agentPid: sleeper.pid!, agentStart: lstart });
  const names = ['p1a-perm-old', 'p1b-perm-new', 'p2-input', 'p3-error', 'p4-done', 'pl-live', 'p5-work-new', 'p6-work-old', 'p7-idle', 'p8-gone-new', 'p9-gone-old'];
  const app = await spawnPty([...SUDOCADE, 'hub'], { cols: 160, rows: 60, profile, env: h.env, timeoutMs: 300_000 });
  try {
    await waitForHome(app, 20_000);
    await app.key('2');
    await app.waitFor((s) => s.contains('p1a-perm-old') && s.contains('pl-live'), { timeoutMs: 6000, what: 'seeded on screen' });
    await sleep(800);
    let s = await app.snapshot();
    result.screenOrder = rowsOf(s, names);
    await dump(app, `c4-${profile}-priority-screen`, true);
    // D: kill the stand-in agent; its row should turn gone.
    const t0 = Date.now();
    sleeper.kill('SIGKILL');
    result.goneMs = await waitMs(app, (x) => { const y = x.lines.findIndex((l) => l.includes('pl-live')); return y >= 0 && !/●/.test(x.lines[y]!); }, t0, 'live → gone');
    s = await app.snapshot();
    const yLive = s.lines.findIndex((l) => l.includes('pl-live'));
    result.goneRow = yLive >= 0 ? s.lines[yLive]!.trim() : null;
    result.goneLog = hubLog(h).split('\n').filter((l) => /gone|liveness/i.test(l)).slice(-3);
    await dump(app, `c4-${profile}-after-gone`, true);
    // While playing: the order in the column.
    await app.key('1');
    await playGame(app, 'Cloud Hopper');
    await app.waitForText('GET READY', { timeoutMs: 8000 });
    await app.key('space');
    await sleep(600);
    s = await app.snapshot();
    // The column starts at the sign before the first name. (The last row is the key row: not a session.)
    const first = s.lines.find((l) => l.includes('p1a-perm-old')) ?? '';
    const sideX = first.indexOf('p1a-perm-old');
    result.columnOrder = rowsOf({ lines: s.lines.slice(0, -1) }, names, Math.max(0, sideX - 2));
    await dump(app, `c4-${profile}-priority-column`, true);
    // E: click the oldest permission request (it has a tty) in the column.
    const before = fakeRuns(h).length;
    const row = s.find('p1a-perm-old');
    const frameBefore = s.lines.slice(0, 40).map((l) => l.slice(0, Math.max(0, sideX - 2))).join('\n');
    await app.click(row!.x, row!.y);
    await app.waitForText('PAUSED · Cloud Hopper', { timeoutMs: 4000 });
    for (let i = 0; i < 80 && !hubLog(h).includes('windows: claude-p-perm-old'); i++) await sleep(100);
    const runs = fakeRuns(h).slice(before).filter((r) => r.argv[0] !== 'ps');
    result.jumpRuns = runs.map((r) => ({ kind: r.kind, argv: r.argv.map((a: string) => (a.length > 60 ? a.slice(0, 60) + '…' : a)) }));
    result.jumpUsesTty = runs.some((r) => r.argv.includes('/dev/ttys042'));
    result.jumpLog = hubLog(h).split('\n').filter((l) => l.includes('windows: claude-p-perm-old')).slice(-2);
    await sleep(500);
    const paused = await app.snapshot();
    result.pausedMenu = paused.contains('Resume');
    await dump(app, `c4-${profile}-jump-paused`, true);
    // Back from the agent's window: Esc closes the menu? No: stay paused; go to the hub (2), then `sudocade open`.
    await app.key('2');
    await app.waitFor((x) => x.lines[0]!.includes('Cloud Hopper paused'), { timeoutMs: 3000, what: 'the hub over the paused game' });
    const op = await sudocadeOpen(h, ['--json', '--from', 'claude', '--session', 'p-perm-new']);
    result.reopen = { code: op.code, ms: op.ms, out: op.out.trim() };
    const again = await app.waitForText('PAUSED · Cloud Hopper', { timeoutMs: 5000 });
    result.reopenPaused = again.contains('Resume');
    const frameAfter = again.lines.slice(0, 40).map((l) => l.slice(0, Math.max(0, sideX - 2))).join('\n');
    result.sameGame = frameAfter.includes('Cloud Hopper');
    await dump(app, `c4-${profile}-reopen-paused`, true);
    result.focusSelfRuns = fakeRuns(h).slice(before + runs.length).filter((r) => r.argv[0] !== 'ps').map((r) => r.argv.slice(0, 3));
    await app.key('ctrl+c');
    await app.waitForText('Quit Sudocade?', { timeoutMs: 3000 }).catch(() => undefined);
    await app.key('ctrl+c');
    const exit = await app.waitForExit({ timeoutMs: 10_000 });
    result.c = { exit: exit.code, restore: restoreCheck(app).ok, echo: echoCheck(app) ?? null, viol: violations(app).length };
  } finally {
    sleeper.kill('SIGKILL');
    await app.close();
    cleanup(h);
  }
}
log(JSON.stringify(result, null, 1));
// What must hold: every change is on screen (none timed out), in order of urgency, and the way back works.
const problems: string[] = [];
const must = (ok: boolean, what: string): void => { if (!ok) problems.push(what); };
for (const [name, ms] of Object.entries(result.latency as Record<string, (number | null)[]>)) must(ms.length > 0 && ms.every((v) => v !== null), `${name}: a change never showed`);
const inOrder = (order: Record<string, number> | undefined, all: readonly string[]): boolean => order !== undefined && all.every((n, i) => order[n] !== undefined && (i === 0 || order[n]! > order[all[i - 1]!]!));
const RANKED = ['p1a-perm-old', 'p1b-perm-new', 'p2-input', 'p3-error', 'p4-done', 'p5-work-new', 'p6-work-old', 'p7-idle', 'p8-gone-new'];
// The screen lists a session that ended only when it was alive during the visit; the column lists it for ten minutes.
must(inOrder(result.screenOrder, RANKED.slice(0, -1)), 'the Sessions screen is not in order of urgency');
must(inOrder(result.columnOrder, RANKED), 'the column is not in order of urgency');
must(result.screenOrder?.['p9-gone-old'] === undefined && result.columnOrder?.['p9-gone-old'] === undefined, 'an old gone session still shows');
must(result.goneMs !== null && /\bended\b/.test(String(result.goneRow)), 'the killed agent does not show as ended');
// (With no terminal to answer, the chain ends at its last step. That the argv of a real one carries the tty is c4-jump.mts.)
must(result.jumpLog.length > 0 && result.jumpRuns.length > 0, 'the click did not start the jump');
for (const flag of ['playingWhileSessions', 'pausedMenu', 'reopenPaused', 'sameGame']) must(result[flag] === true, flag);
for (const run of ['a', 'c']) must(result[run]?.exit === 0 && result[run].restore === true && result[run].echo === null, `${run}: not a clean exit`);
result.problems = problems;
for (const p of problems) log('FAIL', p);
writeResult(`c4-${profile}.json`, result);
process.exit(problems.length === 0 ? 0 : 1);
