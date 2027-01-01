// Gate G1 (and the play half of G6): Beak Brawl from source through the pty harness. For every size
// and terminal kind, a whole best-of-three Versus match against each bot level, played to the
// result card by a scripted player; the exit restores the terminal; frame bytes and CPU are
// measured over the fight.
//
//   SUDOCADE_GATE_SOURCE=1 npx tsx scripts/gate/fighter-g1.mts [sizes=80x24,120x40,200x60] [kinds=ghostty,terminal-app] [levels=easy,normal,hard]
//   -> $SUDOCADE_GATE_OUT/fighter-g1.json (+ a PNG of each result card for the first level of each size)
import { cleanup, dump, echoCheck, log, restoreCheck, sleep, violations, writeResult } from './lib.mts';
import { LEVELS, cpuOfProcess, frameStats, playToResult, startBrawl, type Profile } from './fighter-lib.mts';

const sizes = (process.argv[2] ?? '80x24,120x40,200x60').split(',').map((s) => s.split('x').map(Number) as [number, number]);
const kinds = (process.argv[3] ?? 'ghostty,terminal-app').split(',') as Profile[];
const levels = (process.argv[4] ?? LEVELS.join(',')).split(',');

const results: any[] = [];
let tag = 5000 + (process.pid % 1000) * 10;
for (const [cols, rows] of sizes) {
  for (const kind of kinds) {
    const release = kind === 'ghostty';
    for (const level of levels) {
      tag++;
      const r: any = { size: `${cols}x${rows}`, profile: kind, keyRelease: release, level, ok: false };
      const { app, home } = await startBrawl(kind, cols, rows, tag, ['--start', 'fight', '--level', level, '--fighter', 'quill', '--foe', 'bruna']);
      try {
        // (From 92x34 the names are pixel letters, so the wait is for the row of keys.)
        await app.waitForText('G heavy', { timeoutMs: 40_000 });
        await sleep(500);
        await app.mark('fight0');
        const cpu0 = await cpuOfProcess(`--seed ${tag}`);
        const t0 = Date.now();
        const play = await playToResult(app, release, 330_000);
        const wall = (Date.now() - t0) / 1000;
        const cpu1 = await cpuOfProcess(`--seed ${tag}`);
        await app.mark('fight1');
        Object.assign(r, play, { wallSeconds: +wall.toFixed(1), frames: frameStats(app, 'fight0', 'fight1') });
        if (cpu0 !== undefined && cpu1 !== undefined) r.cpuPercentOfOneCore = +(((cpu1 - cpu0) / wall) * 100).toFixed(1);
        if (level === levels[0]) await dump(app, `fighter-g1-${kind}-${cols}x${rows}-${level}-result`, true);
        const result = await app.snapshot();
        r.resultCard = ['Rematch', 'Rounds', 'Hits'].every((t) => result.contains(t));
        await app.key('q');
        const exit = await app.waitForExit({ timeoutMs: 10_000 });
        r.exitCode = exit.code;
        r.restored = restoreCheck(app);
        r.echo = echoCheck(app) ?? null;
        r.violations = violations(app).length;
        r.ok = play.finished && r.resultCard && exit.code === 0 && r.restored.ok && r.echo === null && r.violations === 0;
      } catch (e) {
        r.error = String(e);
        await dump(app, `fighter-g1-fail-${kind}-${cols}x${rows}-${level}`, false).catch(() => undefined);
      } finally {
        await app.close().catch(() => undefined);
        cleanup(home);
      }
      log(r.size, kind, level, r.ok ? 'ok' : 'FAIL', r.error ?? '', r.frames ? `avg ${r.frames.avgFrameBytes} B max ${r.frames.maxFrameBytes} B` : '', r.cpuPercentOfOneCore ?? '');
      results.push(r);
    }
  }
}
writeResult('fighter-g1.json', { results, allOk: results.every((r) => r.ok) });
process.exit(results.every((r) => r.ok) ? 0 : 1);
