// Gate criterion 3: the three engine games from their shelf. For each: its demo animates (the demo's
// part of the screen changes; frames per second and bytes while only the demo moves), Enter opens its
// page and Enter there plays it over the key row, inputs change the game, Esc opens the pause menu,
// `s` saves and returns, and Continue on Home has it.
//
//   npx tsx scripts/gate/c3-engine.mts [profile] [WxH]   -> $SUDOCADE_GATE_OUT/c3-engine-<profile>-<WxH>.json
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { demoText, inGame, leaveGame, openGamePage, pauseGame, showContinue, waitForHome, settled, spawnPty, makeHome, SUDOCADE, dump, sleep, log, cleanup, restoreCheck, echoCheck, violations, writeResult, type PtySession } from './lib.mts';

const profile = (process.argv[2] ?? 'ghostty') as any;
const [cols, rows] = (process.argv[3] ?? '120x40').split('x').map(Number) as [number, number];

function framesBetween(app: PtySession, a: string, b: string): { frames: number; ms: number; bytes: number } {
  const ev = app.events as any[];
  const ta = ev.find((e) => e.type === 'mark' && e.label === a)?.t;
  const tb = ev.find((e) => e.type === 'mark' && e.label === b)?.t;
  let frames = 0;
  let bytes = 0;
  for (const e of ev) {
    if (e.type !== 'out' || e.t < ta || e.t > tb) continue;
    const s = Buffer.from(e.bytes).toString('latin1');
    bytes += s.length;
    frames += s.split('\x1b[?2026l').length - 1;
  }
  return { frames, ms: tb - ta, bytes };
}

const GAMES = [
  { title: 'Cloud Hopper', saves: 'cloud-hopper', ready: 'GET READY', play: async (app: PtySession) => { for (let i = 0; i < 6; i++) { await app.key('space'); await sleep(250); } } },
  { title: 'Snake', saves: 'snake', ready: 'READY?', play: async (app: PtySession) => { for (const k of ['down', 'right', 'up', 'right']) { await app.key(k); await sleep(350); } } },
  { title: 'Tic-Tac-Toe', saves: 'tic-tac-toe', ready: 'Tic-Tac-Toe', play: async (app: PtySession) => { for (const k of ['5', '1', '3', '7', '9', '2', '4', '6', '8']) { await app.key(k); await sleep(700); } } },
];

const h = makeHome('c3e');
const results: any[] = [];
let clean = false;
const app = await spawnPty([...SUDOCADE, 'hub'], { cols, rows, profile, env: h.env, timeoutMs: 300_000 });
try {
  await waitForHome(app, 20_000);
  for (const [n, g] of GAMES.entries()) {
    const r: any = { game: g.title };
    await openGamePage(app, g.title);
    await sleep(1500);
    await app.mark(`${g.title}-p0`);
    const samples = new Set<string>();
    for (let i = 0; i < 6; i++) { samples.add(demoText(await app.snapshot())); await sleep(500); }
    await app.mark(`${g.title}-p1`);
    r.previewDistinct = samples.size;
    r.previewFrames = framesBetween(app, `${g.title}-p0`, `${g.title}-p1`);
    r.previewFps = +(r.previewFrames.frames / (r.previewFrames.ms / 1000)).toFixed(1);
    await dump(app, `c3e-${profile}-${cols}x${rows}-preview-${g.title.replace(/\W/g, '')}`, true);
    await app.key('enter');
    await app.waitFor((s) => inGame(s) && s.contains(g.ready), { timeoutMs: 8000, what: `${g.title} running` });
    // The key row under the game names its keys and the game.
    r.keyRow = await app.waitFor((s) => ['Esc', 'F2', 'F1', g.title].every((t) => s.lines.at(-1)!.includes(t)), { timeoutMs: 2000 }).then(() => true, () => false);
    const before = (await app.snapshot()).text();
    await app.mark(`${g.title}-g0`);
    await g.play(app);
    await app.mark(`${g.title}-g1`);
    const after = await app.snapshot();
    r.changed = after.text() !== before;
    r.playFrames = framesBetween(app, `${g.title}-g0`, `${g.title}-g1`);
    r.playFps = +(r.playFrames.frames / (r.playFrames.ms / 1000)).toFixed(1);
    r.endText = /(win|won|lose|lost|draw|tie|game over|crash)/i.exec(after.text())?.[0] ?? null;
    // The picture is of this moment; rendering it takes a second or two, in which a run nobody plays
    // would end (and an ended run has nothing to save), so the game is paused meanwhile.
    const picture = dump(app, `c3e-${profile}-${cols}x${rows}-play-${g.title.replace(/\W/g, '')}`, true);
    r.pauseMenu = await pauseGame(app, g.title).then(() => true, () => false);
    await picture;
    if (!r.pauseMenu) await dump(app, `c3e-${profile}-nomenu-${g.title.replace(/\W/g, '')}`, true);
    // Back on the game's page, where it was started; then Continue on Home.
    await leaveGame(app, g.title, 'save');
    r.back = await settled(app, (s) => s.contains('How to play'), { timeoutMs: 5000 }).then(() => true, () => false);
    await app.key('1');
    r.saved = existsSync(join(h.sudocade, 'saves', `${g.saves}.json`));
    r.continue = await showContinue(app, n === 0 ? g.title : `${n + 1} saved games`);
    r.ok = r.previewDistinct >= 3 && r.previewFps >= 4 && r.keyRow && r.changed && r.pauseMenu && r.back && r.saved && r.continue;
    results.push(r);
    log(JSON.stringify(r));
  }
  await dump(app, `c3e-${profile}-${cols}x${rows}-continue`, true);
  await app.key('q');
  const exit = await app.waitForExit({ timeoutMs: 10_000 });
  log('exit', exit.code, JSON.stringify(restoreCheck(app)), echoCheck(app) ?? 'no echo', 'viol', violations(app).length);
  clean = exit.code === 0 && restoreCheck(app).ok && echoCheck(app) === undefined && violations(app).length === 0;
} finally {
  await app.close();
  cleanup(h);
}
writeResult(`c3-engine-${profile}-${cols}x${rows}.json`, results);
process.exit(clean && results.length === GAMES.length && results.every((r) => r.ok) ? 0 : 1);
