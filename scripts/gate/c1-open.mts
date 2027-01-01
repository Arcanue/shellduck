// Gate criterion 1: `sudocade open`. The window path with a stand-in adapter whose window is a detached
// harness pty (open-entry.mts); focus when a hub runs; five opens at once; kill -9 and the stale
// socket; the --here and no-window fallback paths in the harness pty. Every pid it signals is a hub
// it started from its own temp home (run/hub.json there).
//
//   npx tsx scripts/gate/c1-open.mts            -> $SUDOCADE_GATE_OUT/c1-open.json
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitForHome, spawnPty, makeHome, SUDOCADE, DIST, GATE_DIR, REPO, sleep, cleanup, restoreCheck, echoCheck, hubPid, sudocadeOpen, writeResult, alive, GATE_ENV, type Home } from './lib.mts';

const ENTRY = join(GATE_DIR, 'open-entry.mts');
const out: any = {};

function openViaWindow(h: Home, extra: Record<string, string> = {}): Promise<any> {
  return new Promise((resolve) => {
    execFile(process.execPath, ['--import', 'tsx', ENTRY], { cwd: REPO, env: { PATH: process.env.PATH ?? '', ...GATE_ENV, ...h.env, GATE_WINDOWS: join(h.dir, 'windows.log'), GATE_RECDIR: h.dir, ...extra }, timeout: 40_000 }, (error, stdout, stderr) => {
      try {
        resolve({ code: error ? (error as any).code : 0, ...JSON.parse(stdout.trim().split('\n').pop()!) });
      } catch {
        resolve({ code: error ? (error as any).code : 0, raw: stdout, stderr });
      }
    });
  });
}
const windows = (h: Home): string[] => (existsSync(join(h.dir, 'windows.log')) ? readFileSync(join(h.dir, 'windows.log'), 'utf8').trim().split('\n').filter(Boolean) : []);
async function waitGone(pid: number | undefined, ms = 10_000): Promise<boolean> {
  for (let t = 0; t < ms; t += 100) { if (!alive(pid)) return true; await sleep(100); }
  return false;
}
/** Signals a hub this script started (its pid comes from the temp home's run/hub.json); no-op without one. */
function signal(pid: number | undefined, sig: NodeJS.Signals): void {
  if (pid === undefined || !alive(pid)) {
    out.problems = [...(out.problems ?? []), `no live hub to send ${sig} to (did the hub start? see the window recordings in the temp home)`];
    return;
  }
  process.kill(pid, sig);
}
async function hubArgs(pid: number): Promise<string> {
  return new Promise((r) => execFile('ps', ['-o', 'args=', '-p', String(pid)], (_e, o) => r(o.trim())));
}

// ── A–E: the window path ──
{
  const h = makeHome('c1');
  writeFileSync(join(h.dir, 'windows.log'), '');
  try {
    // A: no hub → launched in a new (pty) window.
    const a = await openViaWindow(h);
    out.launch = { outcome: a.outcome, steps: a.steps, ms: a.ms, exit: a.exitCode };
    const pid1 = hubPid(h);
    out.launchHub = { pid: pid1, alive: alive(pid1), args: pid1 ? await hubArgs(pid1) : null, windows: windows(h).length };
    // B: hub running → focus (the real CLI, as /play and !sudocade run it).
    out.focus = [];
    for (let i = 0; i < 5; i++) {
      const f = await sudocadeOpen(h, ['--json']);
      const j = JSON.parse(f.out.trim());
      out.focus.push({ code: f.code, outcome: j.outcome, precision: j.precision, ms: f.ms });
    }
    // Also --from codex (fixed wording, no directions in JSON).
    const fc = await sudocadeOpen(h, ['--json', '--from', 'codex']);
    out.focusCodex = fc.out.trim();
    const fplain = await sudocadeOpen(h, ['--from', 'claude']);
    out.focusPlain = { code: fplain.code, out: fplain.out.trim(), err: fplain.err.trim() };
    // C: quit it (SIGTERM, as a closed window would be HUP).
    signal(pid1, 'SIGTERM');
    out.quitGone = await waitGone(pid1);
    out.afterQuit = { hubJson: existsSync(join(h.sudocade, 'run', 'hub.json')), sock: existsSync(join(h.sudocade, 'run', 'hub.sock')) };
    // D: five `sudocade open` at once with no hub.
    writeFileSync(join(h.dir, 'windows.log'), '');
    const five = await Promise.all(Array.from({ length: 5 }, () => openViaWindow(h)));
    out.five = { outcomes: five.map((r) => r.outcome), ms: five.map((r) => r.ms), codes: five.map((r) => r.code), windows: windows(h).length };
    const pid2 = hubPid(h);
    out.fiveHub = { pid: pid2, alive: alive(pid2) };
    // E: kill -9 → stale socket and hub.json left → the next open launches a new hub.
    signal(pid2, 'SIGKILL');
    await waitGone(pid2);
    await sleep(300);
    const sockPath = join(h.sudocade, 'run', 'hub.sock');
    out.stale = { sockLeft: existsSync(sockPath) && lstatSync(sockPath).isSocket(), hubJsonLeft: existsSync(join(h.sudocade, 'run', 'hub.json')) };
    const st = await new Promise<string>((r) => execFile(process.execPath, [join(DIST, 'main.js'), 'status', '--json'], { env: { PATH: process.env.PATH ?? '', ...h.env }, timeout: 10_000 }, (_e, o) => r(o.trim())));
    out.stale.status = st.slice(0, 200);
    writeFileSync(join(h.dir, 'windows.log'), '');
    const e = await openViaWindow(h);
    const pid3 = hubPid(h);
    out.recover = { outcome: e.outcome, ms: e.ms, steps: e.steps, windows: windows(h).length, newPid: pid3, alive: alive(pid3), differs: pid3 !== pid2 };
    // And five at once on a stale socket.
    signal(pid3, 'SIGKILL');
    await waitGone(pid3);
    writeFileSync(join(h.dir, 'windows.log'), '');
    const five2 = await Promise.all(Array.from({ length: 5 }, () => openViaWindow(h)));
    out.fiveStale = { outcomes: five2.map((r) => r.outcome), windows: windows(h).length, hubAlive: alive(hubPid(h)) };
    const pid4 = hubPid(h);
    signal(pid4, 'SIGTERM');
    out.finalGone = await waitGone(pid4);
    // Non-interactive with no window possible (the agent path when every adapter fails): one fixed line, exit 1.
    const na = await sudocadeOpen(h, ['--from', 'codex']);
    out.noWindowAgent = { code: na.code, out: na.out.trim(), err: na.err.trim(), ms: na.ms };
  } finally {
    const left = hubPid(h);
    if (left !== undefined && alive(left)) process.kill(left, 'SIGKILL');
    await sleep(500);
    cleanup(h);
  }
}

// ── F: --here and the inline fallback in the harness pty; kill -9 of an inline hub; recovery ──
{
  const h = makeHome('c1f');
  try {
    const here = await spawnPty([...SUDOCADE, 'open', '--here'], { cols: 100, rows: 30, env: h.env, timeoutMs: 60_000 });
    try {
      await waitForHome(here, 20_000);
      const pid = hubPid(h);
      out.here = { hubPid: pid, args: pid ? await hubArgs(pid) : null };
      const f = await sudocadeOpen(h, ['--json']);
      out.here.secondOpen = JSON.parse(f.out.trim()).outcome;
      await here.key('q');
      const ex = await here.waitForExit({ timeoutMs: 10_000 });
      out.here.exit = ex.code;
      out.here.restore = restoreCheck(here).ok;
      out.here.echo = echoCheck(here) ?? null;
    } finally {
      await here.close();
    }
    // `sudocade open` in a terminal when no window can open (SUDOCADE_NO_WINDOWS): runs the hub here.
    const fb = await spawnPty([...SUDOCADE, 'open'], { cols: 100, rows: 30, env: h.env, timeoutMs: 60_000 });
    try {
      await waitForHome(fb, 20_000);
      const pid = hubPid(h);
      out.fallback = { hubPid: pid, args: pid ? await hubArgs(pid) : null };
      // kill -9 the hub alone (the launcher stays and restores the terminal).
      signal(pid, 'SIGKILL');
      const ex = await fb.waitForExit({ timeoutMs: 10_000 });
      out.fallback.exitAfterKill9 = ex.code;
      out.fallback.restoredByLauncher = restoreCheck(fb).ok;
      out.fallback.restoreProblems = (restoreCheck(fb) as any).problems;
      out.fallback.sockLeft = existsSync(join(h.sudocade, 'run', 'hub.sock'));
    } finally {
      await fb.close();
    }
    // Recovery in a fresh terminal: `sudocade open` again.
    const again = await spawnPty([...SUDOCADE, 'open'], { cols: 100, rows: 30, env: h.env, timeoutMs: 60_000 });
    try {
      const t0 = Date.now();
      await waitForHome(again, 20_000);
      out.fallback.recoverMs = Date.now() - t0;
      await again.key('q');
      const ex = await again.waitForExit({ timeoutMs: 10_000 });
      out.fallback.recoverExit = ex.code;
      out.fallback.recoverRestore = restoreCheck(again).ok;
    } finally {
      await again.close();
    }
  } finally {
    cleanup(h);
  }
}
console.log(JSON.stringify(out, null, 1));
writeResult('c1-open.json', out);
