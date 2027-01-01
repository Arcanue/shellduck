// Gate criterion 6 (classic hand-over): a classic game running under the hub, then the hub is ended
// by SIGTERM or SIGHUP to the whole job (`term`, `hup`: the window closed), by SIGTERM or SIGHUP to
// the hub's pid alone (`term-hub`, `hup-hub`: `kill <pid>`, a service manager), or by Ctrl+C (which
// the classic game gets as a key). Checks: exit code, restore, no echo, no classic child left running.
//
// The signal cases race the child's own drawing (Block Drop repaints ~20 KB frames), so one pass
// proves little: each case runs `reps` times and the summary counts the runs that did not restore.
//
//   npx tsx scripts/gate/c6-classic.mts [profiles] [reps] [games] [hows]
//     profiles  default ghostty,terminal-app
//     reps      default 5 (Ctrl+C runs once per profile and game: it is not a race)
//     games     default block-drop,hangman
//     hows      default term,hup,term-hub,hup-hub,ctrl+c
//     -> $SUDOCADE_GATE_OUT/c6-classic.json   { rows, summary }; exit 1 when any run was not restored
import { execFileSync } from 'node:child_process';
import { atHome, waitForHome, playGame, spawnPty, makeHome, SUDOCADE, sleep, log, cleanup, restoreCheck, echoCheck, violations, hubPid, writeResult, alive } from './lib.mts';

const profiles = (process.argv[2] ?? 'ghostty,terminal-app').split(',');
const reps = Math.max(1, Number(process.argv[3] ?? 5) || 5);
const TITLES: Readonly<Record<string, string>> = { 'block-drop': 'Block Drop', hangman: 'Hangman' };
const games = (process.argv[4] ?? 'block-drop,hangman').split(',').filter((g) => TITLES[g] !== undefined);
const HOWS = ['term', 'hup', 'term-hub', 'hup-hub', 'ctrl+c'] as const;
type How = (typeof HOWS)[number];
const hows = (process.argv[5] ?? HOWS.join(',')).split(',').filter((x): x is How => (HOWS as readonly string[]).includes(x));
const rows: any[] = [];
const children = (pid: number): number[] => {
  try {
    return execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number);
  } catch {
    return [];
  }
};
for (const profile of profiles) {
  for (const id of games) {
    const title = TITLES[id]!;
    for (const how of hows) {
     for (let rep = 0; rep < (how === 'ctrl+c' ? 1 : reps); rep++) {
      const h = makeHome('c6c');
      const r: any = { profile, id, how, rep };
      // Both games run on the engine now: SUDOCADE_CLASSIC_IDS lists their old Ink versions as classic entries.
      const app = await spawnPty([...SUDOCADE, 'hub'], { cols: 100, rows: 34, profile: profile as any, env: { ...h.env, SUDOCADE_CLASSIC_IDS: games.join(',') }, timeoutMs: 60_000 });
      try {
        await waitForHome(app, 20_000);
        await playGame(app, title);
        await app.waitFor((s) => !s.contains('Search') && !s.contains('Find a game') && s.text().trim().length > 20, { timeoutMs: 20_000, what: 'classic on screen' });
        // A different moment of the child's frame each time.
        await sleep(1000 + rep * 37);
        const hub = hubPid(h);
        const kids = hub !== undefined ? children(hub).filter((p) => {
          try {
            return /classic/.test(execFileSync('ps', ['-o', 'args=', '-p', String(p)], { encoding: 'utf8' }));
          } catch {
            return false;
          }
        }) : [];
        r.classicPids = kids.length;
        const t0 = Date.now();
        if (how === 'term') await app.signal('TERM');
        else if (how === 'hup') await app.run('hangup');
        else if (how === 'term-hub' || how === 'hup-hub') {
          if (hub === undefined) throw new Error('no hub pid (run/hub.json)');
          // The hub alone: the child hears of it only from the hub.
          process.kill(hub, how === 'term-hub' ? 'SIGTERM' : 'SIGHUP');
        } else {
          await app.key('ctrl+c');
          await sleep(800);
          const s = await app.snapshot();
          r.afterCtrlC = atHome(s) ? 'hub' : 'still classic';
          if (!atHome(s)) await app.key('q');
          await waitForHome(app, 5000).catch(() => undefined);
          await app.key('q');
        }
        const exit = await app.waitForExit({ timeoutMs: 15_000 });
        r.ms = Date.now() - t0;
        r.code = exit.code;
        const rc = restoreCheck(app);
        r.restore = rc.ok;
        if (!rc.ok) r.problems = rc.problems;
        r.echo = echoCheck(app) ?? null;
        r.viol = violations(app).length;
        await sleep(500);
        r.childLeft = kids.filter(alive).length;
      } catch (e) {
        r.error = String(e).slice(0, 300);
      } finally {
        await app.close();
        cleanup(h);
      }
      rows.push(r);
      log(JSON.stringify(r));
     }
    }
  }
}
const bad = rows.filter((r) => r.restore !== true || r.error !== undefined || (r.childLeft ?? 0) > 0 || r.echo !== null);
const summary: Record<string, { runs: number; notRestored: number }> = {};
for (const r of rows) {
  const k = `${r.profile}/${r.id}/${r.how}`;
  const e = (summary[k] ??= { runs: 0, notRestored: 0 });
  e.runs++;
  if (bad.includes(r)) e.notRestored++;
}
writeResult('c6-classic.json', { rows, summary, runs: rows.length, notRestored: bad.length });
log(`c6-classic: ${rows.length - bad.length} of ${rows.length} runs restored`);
process.exit(bad.length === 0 ? 0 : 1);
