// Gate G1 (launch half) and part of G6: Beak Brawl from the hub. It is on a shelf, its page shows a
// live demo that moves, Play on a first launch opens the how-to-play and its
// Leave the one mode menu (every mode listed, none dead, no couch mode), Versus starts a fight over
// the hub's key row, Esc pauses, and the hub is restored on exit; bytes per frame of
// the preview are counted.
//
//   SUDOCADE_GATE_SOURCE=1 npx tsx scripts/gate/fighter-hub.mts [profile=ghostty] [WxH=120x40]
//   -> $SUDOCADE_GATE_OUT/fighter-hub-<profile>-<WxH>.json
import { SUDOCADE, clickText, demoText, inGame, leaveGame, openGamePage, pauseGame, quitHub, waitForHome, cleanup, dump, echoCheck, log, makeHome, restoreCheck, sleep, spawnPty, violations, writeResult } from './lib.mts';
import { frameStats } from './fighter-lib.mts';

const profile = (process.argv[2] ?? 'ghostty') as any;
const [cols, rows] = (process.argv[3] ?? '120x40').split('x').map(Number) as [number, number];
const r: any = { profile, size: `${cols}x${rows}` };
const h = makeHome('fighter-hub');
const app = await spawnPty([...SUDOCADE, 'hub'], { cols, rows, profile, env: h.env, timeoutMs: 200_000 });
try {
  await waitForHome(app);
  r.listed = await openGamePage(app, 'Beak Brawl').then(() => true, () => false);
  if (!r.listed) throw new Error('Beak Brawl is on no shelf');
  await sleep(1500);
  await app.mark('p0');
  const seen = new Set<string>();
  for (let i = 0; i < 8; i++) {
    seen.add(demoText(await app.snapshot()));
    await sleep(500);
  }
  await app.mark('p1');
  r.previewDistinct = seen.size;
  r.previewFrames = frameStats(app, 'p0', 'p1');
  r.previewFps = +(r.previewFrames.frames / (r.previewFrames.ms / 1000)).toFixed(1);
  await dump(app, `fighter-hub-${profile}-${cols}x${rows}-preview`, true);

  await app.key('enter');
  // The first launch in a fresh home opens the how-to-play (the host passes options.firstLaunch);
  // its Leave button goes on to the mode menu.
  await app.waitForText('[ ] Walk forward', { timeoutMs: 15_000 });
  r.firstLaunchLesson = true;
  await dump(app, `fighter-hub-${profile}-${cols}x${rows}-first-launch`, true);
  await clickText(app, 'Leave Bksp');
  const menu = await app.waitFor((s) => s.contains('Versus CPU') && s.contains('Arcade') && s.contains('Tactics') && s.contains('Training'), { timeoutMs: 15_000, what: 'mode menu' });
  r.modeMenu = ['Versus CPU', 'Arcade', 'Training', 'Tactics'].filter((t) => menu.contains(t));
  r.noCouchMode = !menu.contains('two players');
  r.keyRow = inGame(menu) && menu.lines.at(-1)!.includes('Beak Brawl');
  await dump(app, `fighter-hub-${profile}-${cols}x${rows}-modes`, true);
  // The menu's cursor rests on the mode last played (How to play, after the first launch): click Versus.
  const versus = menu.find('Versus CPU');
  if (versus === undefined) throw new Error('no Versus CPU row');
  await app.click(versus.x + 2, versus.y);
  await app.waitForText('>Next Enter', { timeoutMs: 5000 });
  // Enter goes from page to page (your duck, the rival, the stage, the match) to the last one's
  // FIGHT!. Without key releases (Terminal.app) two presses of one key closer than a human taps read
  // as one held key, so each Enter waits a human beat.
  r.pages = 1;
  while (!(await app.snapshot()).contains('>FIGHT!')) {
    if (r.pages > 6) throw new Error('no FIGHT! after six pages');
    r.pages++;
    await sleep(500);
    await app.key('enter');
    await sleep(400);
  }
  await dump(app, `fighter-hub-${profile}-${cols}x${rows}-match`, true);
  await sleep(500);
  await app.key('enter');
  // The buttons of the pad stand under the first round, at every size.
  await app.waitFor((s) => s.contains('G heavy') && !s.contains('FIGHT!'), { timeoutMs: 8000, what: 'fight' });
  r.fight = true;
  await sleep(1500);
  await dump(app, `fighter-hub-${profile}-${cols}x${rows}-fight`, true);
  r.paused = await pauseGame(app, 'Beak Brawl').then(() => true, () => false);
  await leaveGame(app, 'Beak Brawl', 'quit');
  await quitHub(app, 'q');
  r.exitCode = app.exit?.code;
  r.restored = restoreCheck(app);
  r.echo = echoCheck(app) ?? null;
  r.violations = violations(app).length;
  r.ok = r.listed && r.keyRow && r.firstLaunchLesson === true && r.previewDistinct >= 3 && r.modeMenu.length === 4 && r.noCouchMode && r.fight && r.paused && r.exitCode === 0 && r.restored.ok && r.echo === null && r.violations === 0;
} catch (e) {
  r.error = String(e);
  r.ok = false;
  await dump(app, `fighter-hub-fail-${profile}-${cols}x${rows}`, true).catch(() => undefined);
} finally {
  await app.close().catch(() => undefined);
  cleanup(h);
}
log(JSON.stringify(r));
writeResult(`fighter-hub-${profile}-${cols}x${rows}.json`, r);
process.exit(r.ok ? 0 : 1);
