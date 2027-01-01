// Gate criterion 3: all ten classic games from the hub (found by the search, Enter), quit each, back
// on Home with the mouse still working; then a clean quit. Also every classic game run alone
// (`sudocade classic <id>` with SUDOCADE_CLASSIC=1) with its own restore check.
//
//   npx tsx scripts/gate/c3-classic.mts [profile]     -> $SUDOCADE_GATE_OUT/c3-classic-<profile>.json
import { atHome, clickText, waitForHome, playGame, settled, spawnPty, makeHome, SUDOCADE, dump, sleep, log, cleanup, restoreCheck, echoCheck, violations, writeResult } from './lib.mts';

const CLASSIC: [string, string][] = [
  ['token-muncher', 'Token Muncher'], ['byte-runner', 'Byte Runner'], ['block-drop', 'Block Drop'], ['chess', 'Chess'], ['four-in-a-row', 'Four in a Row'],
  ['sudoku', 'Sudoku'], ['merge-up', 'Merge Up'], ['bug-sweeper', 'Bug Sweeper'], ['rps', 'Rock Paper Scissors'], ['hangman', 'Hangman'],
];
// Every one of them runs on the engine now: SUDOCADE_CLASSIC_IDS lists them as classic entries again
// (their old Ink versions), so this gate keeps testing the hub's classic hand-over.
const CLASSIC_ENV = { SUDOCADE_CLASSIC_IDS: CLASSIC.map(([id]) => id).join(',') };
const profile = (process.argv[2] ?? 'ghostty') as any;
const results: any = { profile, hub: [], alone: [] };

// 1. From the hub.
{
  const h = makeHome('c3');
  const app = await spawnPty([...SUDOCADE, 'hub'], { cols: 100, rows: 34, profile, env: { ...h.env, ...CLASSIC_ENV }, timeoutMs: 400_000 });
  try {
    await waitForHome(app, 20_000);
    const home = (ms: number): Promise<boolean> => waitForHome(app, ms).then(() => true, () => false);
    for (const [id, title] of CLASSIC) {
      const r: any = { id };
      const t0 = Date.now();
      try {
        await playGame(app, title);
        // Its own screen: nothing of the hub is left on it.
        await app.waitFor((s) => !s.contains('Search') && !s.contains('Find a game') && s.text().trim().length > 20, { timeoutMs: 20_000, what: `${id} on screen` });
        r.launchMs = Date.now() - t0;
        await sleep(1200);
        await dump(app, `c3-${profile}-${id}`, id === 'block-drop' || id === 'chess' || id === 'hangman' || id === 'token-muncher');
        r.launched = !atHome(await app.snapshot());
      } catch (e) {
        r.launched = false;
        r.error = String(e).slice(0, 300);
        await dump(app, `c3-${profile}-${id}-nolaunch`, true);
      }
      const q0 = Date.now();
      await app.key('q');
      let back = await home(4000);
      r.quitKey = 'q';
      for (let i = 0; i < 2 && !back; i++) {
        await app.key('escape');
        back = await home(4000);
        r.quitKey += ',esc';
      }
      r.back = back;
      r.backMs = Date.now() - q0;
      if (back) {
        // Home is drawn whole again, and the mouse works: a click opens Sessions, one on the bar comes back.
        const whole = await settled(app, atHome, { timeoutMs: 3000, what: 'Home' });
        r.fullRepaint = ['Sessions', 'Friends', 'Trophies', 'Rivals', 'Settings'].every((t) => whole.contains(t));
        if (!r.fullRepaint) {
          r.screen = whole.text().split('\n').slice(0, 6);
          await dump(app, `c3-${profile}-${id}-partial`, true);
        }
        await clickText(app, 'Sessions');
        r.mouse = await settled(app, (s) => s.contains('Nobody is working'), { timeoutMs: 4000 }).then(() => true, () => false);
        await app.click(4, 0);
        r.mouse = r.mouse && (await home(4000));
      } else await dump(app, `c3-${profile}-${id}-noback`, true);
      r.ok = r.launched && back && r.fullRepaint && r.mouse;
      results.hub.push(r);
      log(id, JSON.stringify(r));
      if (!back) break;
    }
    await dump(app, `c3-${profile}-after-all`, true);
    await app.key('q');
    const exit = await app.waitForExit({ timeoutMs: 10_000 });
    results.hubExit = { code: exit.code, restore: restoreCheck(app), echo: echoCheck(app) ?? null, violations: violations(app).length };
    log('hub exit', JSON.stringify(results.hubExit));
  } finally {
    await app.close();
    cleanup(h);
  }
}

// 2. Each classic game alone (`sudocade classic <id>`): restore after q.
for (const [id] of CLASSIC) {
  const h = makeHome('c3a');
  const app = await spawnPty([...SUDOCADE, 'classic', id], { cols: 100, rows: 34, profile, env: { ...h.env, SUDOCADE_CLASSIC: '1' }, timeoutMs: 60_000 });
  const r: any = { id };
  try {
    await app.waitFor((s) => s.text().trim().length > 20, { timeoutMs: 20_000, what: 'drawn' });
    await sleep(800);
    await app.key('q');
    let exit = await app.waitForExit({ timeoutMs: 3000 }).catch(() => undefined);
    if (!exit) { await app.key('escape'); exit = await app.waitForExit({ timeoutMs: 3000 }).catch(() => undefined); }
    if (!exit) { await app.key('escape'); exit = await app.waitForExit({ timeoutMs: 3000 }).catch(() => undefined); }
    r.exit = exit?.code ?? 'no-exit';
    r.restore = restoreCheck(app);
    r.echo = echoCheck(app) ?? null;
    r.violations = violations(app).length;
  } catch (e) {
    r.error = String(e).slice(0, 300);
  } finally {
    await app.close();
    cleanup(h);
  }
  results.alone.push(r);
  log('alone', JSON.stringify(r));
}
writeResult(`c3-classic-${profile}.json`, results);
const clean = (x: any): boolean => x.restore?.ok === true && x.echo === null && x.violations === 0;
const good = results.hub.length === CLASSIC.length && results.hub.every((r: any) => r.ok) && results.hubExit?.code === 0 && clean(results.hubExit) && results.alone.every((r: any) => r.exit === 0 && clean(r));
log(`c3-classic: ${results.hub.filter((r: any) => r.ok).length} of ${CLASSIC.length} from the hub, ${results.alone.filter((r: any) => r.exit === 0 && clean(r)).length} of ${CLASSIC.length} alone`);
process.exit(good ? 0 : 1);
