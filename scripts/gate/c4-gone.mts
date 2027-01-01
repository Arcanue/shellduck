// Gate criterion 4 (ageing): a dead agent (a `sleep` this script starts and kills, standing in for the
// agent pid) turns gone; an old 'gone' record is dropped and its file deleted; a 'done' older than
// 15 min shows as idle. DEC-1: a gone row stays listed, dimmed and last, for 10 min; this script
// reports what the screen shows (`goneAfterMs`: until the live row loses its live glyph or leaves).
//
//   npx tsx scripts/gate/c4-gone.mts     -> $SUDOCADE_GATE_OUT/c4-gone.json
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitForHome, spawnPty, makeHome, SUDOCADE, sleep, log, cleanup, hubLog, dump, writeResult, type ScreenSnapshot } from './lib.mts';
const h = makeHome('c4g');
const dir = join(h.sudocade, 'sessions'); mkdirSync(dir, { recursive: true, mode: 0o700 });
const now = Date.now();
const seed = (id: string, state: string, cwd: string, sinceAgo: number, extra: object = {}) => writeFileSync(join(dir, `claude-${id}.json`), JSON.stringify({ v: 1, agent: 'claude', id, seq: now - sinceAgo, state, since: now - sinceAgo, cwd, env: {}, source: 'mod', ...extra }));
const results: any[] = [];
for (let run = 0; run < 3; run++) {
  const sleeper = spawn('sleep', ['300'], { stdio: 'ignore' });
  const lstart = await new Promise<string>((r) => execFile('ps', ['-o', 'lstart=', '-p', String(sleeper.pid)], { env: { ...process.env, TZ: 'UTC' } }, (_e, out) => r(out.trim())));
  seed(`live${run}`, 'working', `/work/live-${run}`, 0, { agentPid: sleeper.pid, agentStart: lstart });
  if (run === 0) { seed('goneold', 'gone', '/work/gone-old', 11 * 60_000); seed('donestale', 'done', '/work/done-stale', 16 * 60_000); seed('donefresh', 'done', '/work/done-fresh', 60_000); }
  const app = await spawnPty([...SUDOCADE, 'hub'], { cols: 120, rows: 40, env: h.env, timeoutMs: 120_000 });
  try {
    await waitForHome(app, 20_000);
    await app.key('2');
    await app.waitForText(`live-${run}`, { timeoutMs: 6000 });
    await sleep(500 + run * 700);
    const t0 = Date.now();
    sleeper.kill('SIGKILL');
    // Gone: the row either left (before DEC-1) or now reads 'ended' (DEC-1: listed, dimmed, last).
    const isGone = (s: ScreenSnapshot): boolean => {
      const row = s.lines.find((l) => l.includes(`live-${run}`));
      return row === undefined || /\bended\b/i.test(row);
    };
    const shown = await app.waitFor(isGone, { timeoutMs: 15_000, what: 'row gone' });
    const r: any = { run, goneAfterMs: Date.now() - t0, goneRow: shown.lines.find((l) => l.includes(`live-${run}`))?.trim().slice(0, 80) ?? null };
    if (run === 0) {
      const s = await app.snapshot();
      const yS = s.lines.findIndex((l) => l.includes('done-stale'));
      const yF = s.lines.findIndex((l) => l.includes('done-fresh'));
      r.doneStaleRow = yS >= 0 ? s.lines[yS]!.trim().slice(0, 60) : null;
      r.doneFreshRow = yF >= 0 ? s.lines[yF]!.trim().slice(0, 60) : null;
      r.goneOldShown = s.contains('gone-old');
      r.goneOldFileExists = existsSync(join(dir, 'claude-goneold.json'));
      await dump(app, 'c4g-screen', true);
    }
    r.log = hubLog(h).split('\n').filter((l) => l.includes(`live${run}`)).map((l) => l.slice(24, 110));
    results.push(r);
    log(JSON.stringify(r));
    await app.key('q');
    await app.waitForExit({ timeoutMs: 8000 });
  } finally { sleeper.kill('SIGKILL'); await app.close(); }
}
cleanup(h);
writeResult('c4-gone.json', results);
