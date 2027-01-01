// Party-games gate G1 (match side): every game played to the end of a match against a bot of each
// level, by keys and by mouse, at 80x24, 120x40 and 200x60, straight from the game's own dev-play
// (the same module and host that `sudocade play <id>` and the hub run), each in its own harness pty with a
// throwaway HOME. Also measures bytes per frame while playing (G5) and checks the terminal is restored.
//
//   npx tsx scripts/gate/party-games-play.mts [WxH,...] [easy,normal,hard] [game,...] [keys,mouse]
//     -> $SUDOCADE_GATE_OUT/party-games-play.json     (PARTY_JOBS=3 sets how many matches run at once)
//
// Per size, one profile: 80x24 is Terminal.app (no colour tricks, no key-release events), 120x40 and
// 200x60 are Ghostty. PARTY_SHOTS=1 also writes a PNG of each match's last screen.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { REPO, OUT, dump, log, restoreCheck, violations, writeResult, spawnPty, type PtySession } from './lib.mts';

const sizes = (process.argv[2] ?? '80x24,120x40,200x60').split(',').map((s) => s.split('x').map(Number) as [number, number]);
const levels = (process.argv[3] ?? 'easy,normal,hard').split(',');
const ONLY = (process.argv[4] ?? 'bread-lobbers,quack-bluff,pond-push,splash-arena').split(',');
const inputs = (process.argv[5] ?? 'keys,mouse').split(',') as ('keys' | 'mouse')[];
const JOBS = Number(process.env.PARTY_JOBS ?? 3);

type Driver = (app: PtySession, how: 'keys' | 'mouse') => Promise<string>;

/** Waits until the screen no longer shows `words`: a press has been taken. */
const gone = (app: PtySession, words: RegExp, timeoutMs = 15_000): Promise<unknown> => app.waitFor((x) => !words.test(x.text()), { timeoutMs, what: `${words.source} to go` });
/** Presses the button that says `label`: by its key, or by a click on its words. */
async function press(app: PtySession, how: 'keys' | 'mouse', key: string, label: string): Promise<void> {
  if (how === 'keys') return void (await app.key(key));
  const at = (await app.snapshot()).find(label);
  if (at === undefined) throw new Error(`no ${label} button on screen`);
  await app.click(at.x + 1, at.y);
}

const MY_TURN = /Your turn: (open the bidding|raise, or call Bluff!)/;
/** After a verdict, when you are out of dice, and at the end of the match one button says how to go on. */
const QB_GO = /\bNEXT\b|SEE WHO WINS|PLAY AGAIN/;
const quack: Driver = async (app, how) => {
  let out = '';
  for (let t = 0; t < 200; t++) {
    const s = await app.waitFor((x) => MY_TURN.test(x.text()) || QB_GO.test(x.text()), { timeoutMs: 40_000, what: 'my turn or a button to go on' });
    const go = QB_GO.exec(s.text())?.[0];
    if (go === 'PLAY AGAIN') return `match over after ${t} steps${out}`;
    if (go !== undefined) {
      if (go === 'SEE WHO WINS') out = ', out of dice and skipped to the end';
      await press(app, how, 'enter', go);
      await gone(app, new RegExp(go));
      continue;
    }
    const opening = s.contains('open the bidding');
    if (opening && how === 'keys') await app.key('up');
    await press(app, how, opening ? 'enter' : 'b', opening ? 'BID' : 'BLUFF');
    await gone(app, MY_TURN);
  }
  throw new Error('no end in 200 steps');
};

const PLANNING = /LOCK IN/;
const POND_OVER = /Next match/;
const pond: Driver = async (app, how) => {
  for (let round = 0; round < 16; round++) {
    const s = await app.waitFor((x) => PLANNING.test(x.text()) || POND_OVER.test(x.text()), { timeoutMs: 25_000, what: 'planning or the result' });
    if (POND_OVER.test(s.text())) return `match over after ${round} rounds`;
    if (how === 'keys') {
      for (let k = 0; k < 4; k++) { await app.key('up', 'up', 'up'); if (round % 2 === 1) await app.key('left'); await app.key('tab'); }
    } else {
      // Each duck by the number beside it on the ice (the rows between the seats and the controls),
      // towards the middle.
      const mid = { x: s.cols >> 1, y: s.rows >> 1 };
      const push = Math.round(s.cols / 5);
      for (const k of ['1', '2', '3', '4']) {
        const now = await app.snapshot();
        const y = now.lines.findIndex((l, r) => r >= 3 && r < s.rows - 7 && new RegExp(`(^|[^0-9])${k}([^0-9]|$)`).test(l));
        if (y < 0) continue;
        const x = now.lines[y]!.indexOf(k);
        const len = Math.hypot(mid.x - x, 2 * (mid.y - y)) || 1;
        await app.run(`drag ${x} ${y} ${Math.round(x + ((mid.x - x) * push) / len)} ${Math.round(y + ((mid.y - y) * push) / len)}`);
      }
      if (round === 0) await app.waitForText(/▮▮/, { timeoutMs: 3000 });
    }
    if (PLANNING.test((await app.snapshot()).text())) await press(app, how, 'enter', 'LOCK IN');
    await app.waitFor((x) => !PLANNING.test(x.text()), { timeoutMs: 12_000, what: 'planning to end' });
  }
  throw new Error('no end in 16 rounds');
};

/** Your turn: the gauges are there and the THROW button is lit (its key shows; the last row is the host's keys). */
const lobMine = (x: { contains(t: string): boolean; readonly lines: readonly string[] }): boolean => x.contains('waddle') && x.lines.slice(0, -1).some((l) => l.includes('Space'));
/** A round over (first to three), and the match. */
const LOB_OVER = /NEXT ROUND|NEW MATCH/;
const bread: Driver = async (app, how) => {
  await app.waitForText('START', { timeoutMs: 30_000 });
  await press(app, how, 'space', 'START');
  await gone(app, /\bSTART\b/);
  let rounds = 0;
  for (let t = 0; t < 120; t++) {
    const s = await app.waitFor((x) => lobMine(x) || LOB_OVER.test(x.text()), { timeoutMs: 90_000, what: 'my turn' });
    const end = LOB_OVER.exec(s.text())?.[0];
    if (end !== undefined) {
      rounds++;
      if (end === 'NEW MATCH') return `match over after ${rounds} rounds and ${t - rounds + 1} throws`;
      await press(app, how, 'space', end);
      await gone(app, LOB_OVER);
      continue;
    }
    if (how === 'keys') {
      for (let k = 0; k < t % 5; k++) await app.key('up');
      await app.key(t % 2 === 0 ? 'left' : 'right');
    }
    // (In large windows THROW is written in pixels: its key is text there.)
    await press(app, how, 'space', 'Space');
    await app.waitFor((x) => !lobMine(x) || LOB_OVER.test(x.text()), { timeoutMs: 8000, what: 'the throw to start' });
  }
  throw new Error('no end in 120 throws');
};

const SPLASH_LIVE = /Tide in|Time left|Swim inwards!/;
const SPLASH_OVER = /\bAGAIN\b/;
const splash: Driver = async (app, how) => {
  if (how === 'mouse') {
    await app.waitForText('START', { timeoutMs: 30_000 });
    await press(app, how, 'enter', 'START');
  }
  for (let round = 1; round <= 14; round++) {
    const s = await app.waitFor((x) => SPLASH_OVER.test(x.text()) || SPLASH_LIVE.test(x.text()), { timeoutMs: 40_000, what: `round ${round} starts` });
    if (SPLASH_OVER.test(s.text())) return `match over after ${round - 1} rounds`;
    if (how === 'keys') await app.key('right', 'down');
    await app.key('space');
    await app.waitFor((x) => SPLASH_OVER.test(x.text()) || !SPLASH_LIVE.test(x.text()), { timeoutMs: 110_000, what: `round ${round} ends` });
  }
  throw new Error('no end in 14 rounds');
};

interface Game { readonly id: string; readonly args: (level: string, how: 'keys' | 'mouse') => string[]; readonly drive: Driver; readonly timeoutMs: number }
const GAMES: readonly Game[] = [
  { id: 'bread-lobbers', args: (l) => ['--seed', '7', '--level', l, '--turn-seconds', '20'], drive: bread, timeoutMs: 900_000 },
  { id: 'quack-bluff', args: (l) => ['--seed', '5', '--bots', '2', '--level', l], drive: quack, timeoutMs: 300_000 },
  { id: 'pond-push', args: (l) => ['--seed', '5', '--level', l, '--plan-seconds', '5'], drive: pond, timeoutMs: 300_000 },
  { id: 'splash-arena', args: (l, how) => ['--seed', '12', '--level', l, '--rivals', '1', '--round-seconds', '20', ...(how === 'keys' ? ['--quick'] : [])], drive: splash, timeoutMs: 420_000 },
];

interface Row { game: string; size: string; level: string; input: string; ok: boolean; ms: number; result?: string; problems: string[]; bytesPerSec?: number; maxFrameBytes?: number; firstPaintBytes?: number; frames?: number }

async function run(g: Game, [cols, rows]: [number, number], level: string, how: 'keys' | 'mouse'): Promise<Row> {
  // Splash Arena is played by keys whatever the row: its mouse row drives the cards (setup, pause,
  // result) by mouse and the ducks by keys (research 04 section 5.1), and says so.
  const input = g.id === 'splash-arena' && how === 'mouse' ? 'mouse (menus) + keys (play)' : how;
  const row: Row = { game: g.id, size: `${cols}x${rows}`, level, input, ok: false, ms: 0, problems: [] };
  const home = mkdtempSync(join(tmpdir(), 'sudocade-pg-play-'));
  const t0 = Date.now();
  const profile = cols <= 80 ? 'terminal-app' : 'ghostty';
  const app = await spawnPty([process.execPath, '--import', 'tsx', join(REPO, 'src', 'games', g.id, 'dev-play.ts'), ...g.args(level, how)], { cols, rows, profile, cwd: REPO, env: { SUDOCADE_HOME: home, HOME: home }, timeoutMs: g.timeoutMs });
  try {
    row.result = await g.drive(app, how).catch(async (e) => { await dump(app, `party-play-${g.id}-${cols}x${rows}-${level}-${how}-stuck`, true); throw e; });
    if (process.env.PARTY_SHOTS === '1') await dump(app, `party-play-${g.id}-${cols}x${rows}-${level}-${how}`, true);
    // Frame sizes while it played: a frame ends at the synchronized-update close. Frames in the first
    // 1.5 s are the screen painted for the first time (a full repaint, which engine.md section 7 does
    // not hold to the byte target and the presenter never cuts); every frame after is held to it.
    const frames: { n: number; t: number }[] = [];
    let cur = 0;
    for (const e of app.events) {
      if (e.type !== 'out') continue;
      const s = Buffer.from(e.bytes).toString('latin1');
      cur += s.length;
      if (s.includes('\x1b[?2026l')) { frames.push({ n: cur, t: e.t }); cur = 0; }
    }
    const t1 = frames.length > 0 ? frames[frames.length - 1]!.t : 1;
    const later = frames.filter((f) => f.t >= 1500);
    row.frames = frames.length;
    row.firstPaintBytes = frames.filter((f) => f.t < 1500).reduce((a, f) => Math.max(a, f.n), 0);
    row.maxFrameBytes = later.reduce((a, f) => Math.max(a, f.n), 0);
    row.bytesPerSec = Math.round(frames.reduce((a, f) => a + f.n, 0) / (t1 / 1000));
    await app.key('q');
    const exit = await app.waitForExit({ timeoutMs: 10_000 });
    if (exit.code !== 0) row.problems.push(`exit code ${exit.code}`);
    if (!restoreCheck(app).ok) row.problems.push(`terminal not restored: ${restoreCheck(app).problems.join('; ')}`);
    if (violations(app).length > 0) row.problems.push(`${violations(app).length} protocol violations`);
  } catch (e) {
    row.problems.push(String(e).slice(0, 2600));
  } finally {
    await app.close();
    rmSync(home, { recursive: true, force: true });
  }
  row.ms = Date.now() - t0;
  row.ok = row.problems.length === 0;
  log(row.ok ? 'ok  ' : 'FAIL', JSON.stringify(row));
  return row;
}

const queue: (() => Promise<Row>)[] = [];
for (const size of sizes) for (const g of GAMES) {
  if (!ONLY.includes(g.id)) continue;
  for (const level of levels) for (const how of inputs) queue.push(() => run(g, size, level, how));
}
const rowsOut: Row[] = [];
await Promise.all(Array.from({ length: JOBS }, async () => { for (let job = queue.shift(); job !== undefined; job = queue.shift()) rowsOut.push(await job()); }));
writeResult('party-games-play.json', rowsOut);
const failed = rowsOut.filter((r) => !r.ok);
log(`${rowsOut.length - failed.length}/${rowsOut.length} matches passed; frames over 64 KiB: ${rowsOut.filter((r) => (r.maxFrameBytes ?? 0) > 65536).length}; output in ${OUT}`);
if (failed.length > 0) process.exitCode = 1;
