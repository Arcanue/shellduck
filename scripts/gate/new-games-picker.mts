// Gate G1/G2 (hub part) for the new-games stream: Splat Standoff and Featherstorm from the hub. For
// each game and size: a shelf has it, the demo on its page animates (distinct frames while only the
// demo moves), Enter plays it over the key row, its first card shows, Esc opens the pause menu, `s`
// saves and returns, Continue on Home names it and Enter there resumes it, q leaves and the terminal
// is restored. Also: a terminal too small for a game says why instead of launching it.
//
//   npx tsx scripts/gate/new-games-picker.mts [profile] [WxH,WxH,...]   -> $SUDOCADE_GATE_OUT/new-games-picker-<profile>.json
import { demoText, inGame, leaveGame, openGamePage, pauseGame, quitHub, showContinue, waitForHome, spawnPty, makeHome, SUDOCADE, dump, sleep, log, cleanup, restoreCheck, echoCheck, violations, writeResult, type PtySession } from './lib.mts';

const profile = (process.argv[2] ?? 'ghostty') as any;
const sizes = (process.argv[3] ?? '80x24,120x40,200x60').split(',').map((s) => s.split('x').map(Number) as [number, number]);

const GAMES = [
  { title: 'Splat Standoff', ready: /Skip it/, minCols: 40, minRows: 14 },
  { title: 'Featherstorm', ready: /F E A T H E R S T O R M|to start/, minCols: 40, minRows: 14 },
];

const results: any[] = [];
for (const [cols, rows] of sizes) {
  for (const g of GAMES) {
    const h = makeHome('ng-picker');
    const r: any = { game: g.title, size: `${cols}x${rows}`, profile };
    const app = await spawnPty([...SUDOCADE, 'hub'], { cols, rows, profile, env: h.env, timeoutMs: 120_000 });
    const tag = `ng-picker-${profile}-${cols}x${rows}-${g.title.replace(/\W/g, '')}`;
    try {
      await waitForHome(app, 20_000);
      r.listed = await openGamePage(app, g.title).then(() => true, () => false);
      if (!r.listed) throw new Error('on no shelf');
      await sleep(1500);
      const seen = new Set<string>();
      for (let i = 0; i < 8; i++) { seen.add(demoText(await app.snapshot())); await sleep(450); }
      r.previewDistinct = seen.size;
      await dump(app, `${tag}-preview`, true);
      await app.key('enter');
      const up = await app.waitFor((s) => inGame(s) && g.ready.test(s.text()), { timeoutMs: 10_000, what: `${g.title} first card` }).then(() => true).catch(() => false);
      r.launched = up;
      await sleep(600);
      const launched = await dump(app, `${tag}-launched`, true);
      r.keyRow = launched.lines.at(-1)!.includes(g.title);
      // A little play, so there is something to save (a fresh match or run saves nothing).
      if (g.title === 'Splat Standoff') {
        await app.key('x');
        await app.waitForText('Pick a start spot', { timeoutMs: 8000 });
        await app.key('3', 'enter');
        await app.waitForText(/round 1 of 8/, { timeoutMs: 8000 });
        await app.key('f', '2', 'enter');
        await sleep(800);
      } else {
        await app.key('w');
        await sleep(1500);
        await app.key('x');
        await sleep(300);
      }
      r.pauseMenu = await pauseGame(app, g.title).then(() => true, () => false);
      await dump(app, `${tag}-pause`, true);
      await leaveGame(app, g.title, 'save');
      r.back = await app.waitForText('How to play', { timeoutMs: 6000 }).then(() => true, () => false);
      await dump(app, `${tag}-back`, true);
      // Continue: Enter on Home's card resumes the saved match or run, not a fresh one.
      await app.key('1');
      r.continue = await showContinue(app, g.title);
      await app.key('enter');
      await sleep(2500);
      // Featherstorm's first card is hidden under the pause menu: close that first.
      if (g.title === 'Featherstorm') {
        await app.key('escape');
        await app.waitFor((s) => !s.contains('PAUSED'), { timeoutMs: 4000, what: 'the resumed run' });
        await sleep(500);
      }
      const resumed = (await app.snapshot()).text();
      await dump(app, `${tag}-resumed`, true);
      r.resumed = g.title === 'Splat Standoff' ? /R1\/8|round 1 of 8/.test(resumed) && /shot at \d/.test(resumed) && !resumed.includes('Pick a start spot') : !/to start/.test(resumed) && /\bUse\b/.test(resumed);
      await leaveGame(app, g.title, 'quit');
      await waitForHome(app, 5000);
      await quitHub(app, 'q');
      r.exitCode = app.exit?.code;
      r.restore = restoreCheck(app).ok;
      r.echo = echoCheck(app) ?? null;
      r.violations = violations(app).length;
    } catch (e) {
      r.error = String(e);
      await dump(app, `${tag}-error`, true).catch(() => undefined);
    } finally {
      await app.close();
      cleanup(h);
    }
    r.pass = r.listed && r.launched && r.pauseMenu && r.back && r.continue && r.resumed && r.restore === true && r.violations === 0 && r.exitCode === 0 && r.keyRow && r.previewDistinct >= 3;
    results.push(r);
    log(JSON.stringify(r));
  }
}

// A terminal that offers less than a game needs says why instead of failing. The hub itself needs
// 60x20 and tier C or better, so the games' own minimums (40x14, Featherstorm tier C) show only under
// `sudocade play <id>`: too small a window gets "Make the window bigger / Needs 40x14", and a plain
// terminal gets "needs tier C" (Featherstorm) while Splat Standoff (tier D) runs there.
const CASES: { id: string; title: string; profile: string; cols: number; rows: number; expect: RegExp | null }[] = [
  { id: 'featherstorm', title: 'Featherstorm', profile: 'ghostty', cols: 36, rows: 12, expect: /Needs 40x14, now 36x12/ },
  { id: 'splat-standoff', title: 'Splat Standoff', profile: 'ghostty', cols: 36, rows: 12, expect: /Needs 40x14, now 36x12/ },
  { id: 'featherstorm', title: 'Featherstorm', profile: 'dumb', cols: 100, rows: 30, expect: /needs tier C; this terminal .* is tier D/ },
  { id: 'splat-standoff', title: 'Splat Standoff', profile: 'dumb', cols: 100, rows: 30, expect: null },
];
for (const c of CASES) {
  const h = makeHome('ng-refuse');
  const app = await spawnPty([...SUDOCADE, 'play', c.id], { cols: c.cols, rows: c.rows, profile: c.profile as any, env: h.env, timeoutMs: 60_000 });
  const r: any = { game: c.title, size: `${c.cols}x${c.rows}`, profile: c.profile, tierCheck: true };
  try {
    await sleep(3000);
    const text = (await app.snapshot()).text();
    r.says = c.expect !== null ? (c.expect.exec(text)?.[0] ?? null) : null;
    r.running = /Skip it|Pick a start spot|to start/.test(text);
    await dump(app, `ng-refuse-${c.id}-${c.profile}-${c.cols}x${c.rows}`, true);
    r.pass = c.expect !== null ? r.says !== null && !r.running : r.running === true;
    if (app.exit === undefined) await app.key('q').catch(() => undefined);
    await app.waitForExit({ timeoutMs: 6000 }).catch(() => undefined);
  } catch (e) {
    r.error = String(e);
    r.pass = false;
  } finally {
    await app.close();
    cleanup(h);
  }
  results.push(r);
  log(JSON.stringify(r));
}

writeResult(`new-games-picker-${profile}.json`, results);
process.exit(results.every((r) => r.pass) ? 0 : 1);
