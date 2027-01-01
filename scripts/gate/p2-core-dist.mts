// Gate tool of stream p2-core: the BUILT hub (dist/, the bundle the owner would run) end to end in the
// harness pty, with a throwaway home, the recording audio sink (SUDOCADE_FAKE_AUDIO) and the fake
// `claude` and `codex` of tests/providers on PATH. Nothing real is started, heard or paid for.
//
//   npm run build && npx tsx scripts/gate/p2-core-dist.mts [profile] [WxH]    -> $SUDOCADE_GATE_OUT/p2-core-dist-<profile>-<WxH>.json
//
// What it proves on the bundle (the vitest harness suites prove the same from source, and cannot see a
// worker or a file that the bundle lost):
//   G1  the egg on My Duck hatches, the duck has its name and level, and is still there after a restart
//   G2  Tic-Tac-Toe is saved and returned from, and Continue offers it after a restart
//   G3  a whole round against the fake Claude, chosen from the game's page; no provider process left
//   G4  the sound worker runs in the bundle: the recording sink got the hello, the hub music, cues for
//       moves; none for a demo; m mutes and the menu says so; settings persist
//   G5  `sudocade doctor audio|providers --json` against the fakes
// Exits 1 and lists `failures` when a check fails.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { installFakeAi } from '../../tests/providers/fakes.ts';
import { SUDOCADE, REPO, clickText, hatchDuck, leaveGame, lineWords, openGamePage, pauseGame, playAgainstClaude, quitHub, settled, showContinue, waitForHome, cleanup, dump, echoCheck, log, makeHome, restoreCheck, sleep, spawnPty, violations, writeResult, type PtySession, type ScreenSnapshot } from './lib.mts';

const profile = (process.argv[2] ?? 'ghostty') as 'ghostty';
const [cols, rows] = (process.argv[3] ?? '120x40').split('x').map(Number) as [number, number];

const failures: string[] = [];
const checks: Record<string, unknown> = {};
const check = (name: string, ok: boolean, detail?: unknown): void => {
  checks[name] = ok ? 'pass' : { fail: detail ?? true };
  if (!ok) failures.push(`${name}${detail !== undefined ? `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
  log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : detail ?? '');
};

const h = makeHome('p2core');
const audioLog = join(h.dir, 'audio.ndjson');
const fake = installFakeAi(h.dir);
fake.script({ claude: { version: '2.1.353' }, codex: { signedIn: false } });
mkdirSync(h.sudocade, { recursive: true });
// Built-in music so the run does not depend on an installed pack.
writeFileSync(join(h.sudocade, 'config.json'), JSON.stringify({ v: 1, audio: { musicSource: 'procedural' } }));
// SUDOCADE_MUSIC_DIR=none: no music pack, whatever this machine has built (a clean checkout or CI has none).
const env = { ...h.env, ...fake.env, SUDOCADE_FAKE_AUDIO: audioLog, SUDOCADE_MUSIC_DIR: 'none' };

interface AudioLine {
  readonly t: string;
  readonly clip?: string | null;
  readonly volume?: number;
}
const audioLines = (): AudioLine[] =>
  existsSync(audioLog)
    ? readFileSync(audioLog, 'utf8')
        .split('\n')
        .filter((l) => l.trim() !== '')
        .map((l) => JSON.parse(l) as AudioLine)
    : [];
const plays = (from = 0): string[] => audioLines().slice(from).filter((l) => l.t === 'play').map((l) => String(l.clip));
async function until<T>(f: () => T | undefined | false, what: string, ms = 10_000): Promise<T | undefined> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = f();
    if (v !== undefined && v !== false) return v;
    await sleep(40);
  }
  log('timed out waiting for', what);
  return undefined;
}

const myTurn = (s: ScreenSnapshot): boolean => s.contains('Your move');
const roundOver = (s: ScreenSnapshot): boolean => /Enter: next round|You win!|Claude( \(O\))? wins|\bDraw\b(?!s)/.test(s.text());

/** Opens My Duck, with the breed and the level of the hatched duck (its name is drawn; trophy banners may lie over the words for a while). */
async function onMyDuck(app: PtySession): Promise<ScreenSnapshot> {
  await app.key('4');
  return settled(app, (s) => s.contains('Mallard · Duckling') && /Level 1\b.*\bto go/.test(lineWords(s)), { timeoutMs: 20_000, what: 'My Duck with a mallard at level 1' });
}
/** The name in the hub's duck file. */
const duckName = (): string | undefined => {
  const file = join(h.sudocade, 'store', 'duck.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { duck?: { name?: string } }).duck?.name : undefined;
};
async function start(): Promise<PtySession> {
  return spawnPty([...SUDOCADE, 'hub'], { cols, rows, profile, env, timeoutMs: 300_000 });
}
async function leave(app: PtySession, tag: string): Promise<void> {
  const t0 = Date.now();
  await quitHub(app, 'q').catch(() => undefined);
  check(`${tag}: the hub left cleanly`, app.exit?.code === 0, app.exit ?? 'no exit');
  const r = restoreCheck(app);
  check(`${tag}: terminal restored, no echo, no violation`, r.ok && echoCheck(app) === undefined && violations(app).length === 0, { restore: r.problems, echo: echoCheck(app), violations: violations(app).length });
  log('left in', Date.now() - t0, 'ms');
}

// ─── Run 1: a fresh home ──────────────────────────────────────────────────────────────────────────
let app = await start();
try {
  const boot = await waitForHome(app);
  check('G4 the bar says nothing of sound while it is on', !boot.lines[0]!.includes('muted'), boot.lines[0]);
  check('G4 the bundle\'s sound worker plays the hello', (await until(() => plays().includes('duck.quack'), 'hello')) !== undefined, plays());
  check('G4 the hub music loops', (await until(() => audioLines().find((l) => l.t === 'loop' && l.clip === 'mood:hub'), 'hub music', 15_000)) !== undefined, audioLines().slice(0, 6));
  await dump(app, `p2-core-dist-${profile}-${cols}x${rows}-home`, true);

  // Navigation cues.
  let mark = audioLines().length;
  await app.key('right');
  check('G4 a turn of the deck is heard', (await until(() => plays(mark).includes('nav.category'), 'nav.category')) !== undefined, plays(mark));
  mark = audioLines().length;
  await app.key('down');
  check('G4 a move of the light is heard', (await until(() => plays(mark).includes('nav.move'), 'nav.move')) !== undefined, plays(mark));
  mark = audioLines().length;
  await app.key('4');
  check('G4 opening a screen is heard', (await until(() => plays(mark).includes('ui.confirm'), 'ui.confirm')) !== undefined, plays(mark));

  // Hatch.
  await app.waitForText('Hatch it', { timeoutMs: 5000 });
  await dump(app, `p2-core-dist-${profile}-${cols}x${rows}-egg`, true);
  await app.key('enter');
  await hatchDuck(app, 'Gatey');
  await until(() => duckName() === 'Gatey', 'the duck on disk');
  check('G1 the duck hatched: its name on disk', duckName() === 'Gatey');
  check('G1 the duck hatched: its breed and level on My Duck', await onMyDuck(app).then(() => true, () => false), (await app.snapshot()).lines.slice(0, 12));
  await dump(app, `p2-core-dist-${profile}-${cols}x${rows}-duck`, true);

  // Settings › Sound: the rows are there.
  await app.key('7');
  await settled(app, (s) => s.contains('Look') && s.contains('About'), { timeoutMs: 5000, what: 'Settings' });
  // A click lights the row, Enter opens its page.
  await clickText(app, 'Sound');
  await app.key('enter');
  const set = await settled(app, (s) => ['Sound', 'Volume', 'Music', 'Effects', 'Music style'].every((label) => new RegExp(`(?:^|\\W)${label}\\s`, 'mu').test(lineWords(s))), { timeoutMs: 5000, what: 'Settings › Sound' }).catch(() => undefined);
  check('G4 Settings › Sound has the switch, the three volumes and the style', set !== undefined, (await app.snapshot()).lines.slice(4, 24));
  await dump(app, `p2-core-dist-${profile}-${cols}x${rows}-settings`, true);

  // Rivals opens (what its pages say is held by src/hub/providers/providers.harness.test.ts).
  await app.key('6');
  check('G3 Rivals opens', await app.waitFor((s) => s.contains(/rival|claude/i) && !s.contains('Music style'), { timeoutMs: 5000, what: 'Rivals' }).then(() => true, () => false));
  await dump(app, `p2-core-dist-${profile}-${cols}x${rows}-rivals`, true);

  // Tic-Tac-Toe against Claude.
  await app.key('1');
  await openGamePage(app, 'Tic-Tac-Toe');
  // Its demo runs: it makes no game sound.
  mark = audioLines().length;
  await sleep(1500);
  check('G4 a running demo plays no game cue', plays(mark).every((c) => /^(nav|ui|duck)\./.test(c)), plays(mark));
  await app.key('1');
  // The real probes of the fake CLIs: Claude can play, Codex is not signed in.
  const seats = await playAgainstClaude(app, 'Tic-Tac-Toe');
  const seatRow = (name: string): string => lineWords(seats).split('\n').find((l) => l.includes(name)) ?? '';
  check('G3 the opponents: Claude ready, Codex not signed in', !/not |off/.test(seatRow('Claude')) && /not signed in/.test(seatRow('Codex')), [seatRow('Claude'), seatRow('Codex')]);
  await app.waitFor((s) => myTurn(s), { timeoutMs: 15_000, what: 'my move against Claude' });
  mark = audioLines().length;
  const DIGITS = ['5', '1', '9', '3', '7', '2', '8', '4', '6'];
  let end: ScreenSnapshot | undefined;
  for (let i = 0; i < 40; i++) {
    const s = await app.waitFor((x) => myTurn(x) || roundOver(x), { timeoutMs: 15_000, what: 'my move or the end' });
    if (roundOver(s)) {
      end = s;
      break;
    }
    await app.key(DIGITS[i % DIGITS.length]!);
    await sleep(350);
  }
  check('G3 a whole round against the fake Claude to its end', end !== undefined);
  await dump(app, `p2-core-dist-${profile}-${cols}x${rows}-ttt-claude`, true);
  const asks = fake.log().filter((e) => e.cli === 'claude' && e.event === 'ask').length;
  check('G3 Claude was asked for moves (one warm process)', asks >= 2 && fake.started('claude').length === 1, { asks, started: fake.started('claude').length });
  check('G4 playing makes game cues', plays(mark).some((c) => !/^(nav|ui)\./.test(c)), plays(mark));

  // Mute with m, and the pause menu says so.
  await pauseGame(app, 'Tic-Tac-Toe');
  await app.key('m');
  check('G4 m mutes and the pause menu says so', await app.waitForText(/muted · \d+:\d\d/, { timeoutMs: 4000 }).then(() => true, () => false));
  // Save and return: Continue gets the game.
  await leaveGame(app, 'Tic-Tac-Toe', 'save');
  await app.key('1');
  check('G4 the bar says muted', await app.waitFor((s) => s.lines[0]!.includes('Games') && s.lines[0]!.includes('muted'), { timeoutMs: 5000, what: 'muted in the bar' }).then(() => true, () => false));
  check('G2 Continue offers Tic-Tac-Toe', await showContinue(app, 'Tic-Tac-Toe'));
  await sleep(600);
  check('G3 no provider process outlives the match', fake.alive().length === 0, fake.alive());
  await leave(app, 'run 1');
} catch (e) {
  check('run 1 finished', false, String(e));
  await dump(app, `p2-core-dist-${profile}-${cols}x${rows}-run1-failure`, true).catch(() => undefined);
  await app.close();
}

// ─── Run 2: the same home, restarted ──────────────────────────────────────────────────────────────
app = await start();
try {
  const boot = await waitForHome(app);
  const quiet = audioLines().length;
  check('G1 after a restart: no level-up again', !/is level \d/.test(boot.text()));
  check('G2 after a restart: Continue offers Tic-Tac-Toe', await showContinue(app, 'Tic-Tac-Toe'));
  check('G1 after a restart: the duck is on My Duck, no egg', await onMyDuck(app).then((s) => !s.contains('Hatch it'), () => false));
  const cfg = JSON.parse(readFileSync(join(h.sudocade, 'config.json'), 'utf8')) as { audio?: { muted?: boolean } };
  check('G4 the mute persisted', cfg.audio?.muted === true, cfg.audio);
  await sleep(1500);
  await dump(app, `p2-core-dist-${profile}-${cols}x${rows}-restart`, true);
  check('G4 muted: the restart plays no cue', plays(quiet).length === 0, plays(quiet));
  await leave(app, 'run 2');
} catch (e) {
  check('run 2 finished', false, String(e));
  await dump(app, `p2-core-dist-${profile}-${cols}x${rows}-run2-failure`, true).catch(() => undefined);
  await app.close();
}

// ─── Doctor ───────────────────────────────────────────────────────────────────────────────────────
function doctor(topic: string): Promise<{ code: number; out: string }> {
  return new Promise((resolveRun) => {
    const child = execFile(SUDOCADE[0]!, [...SUDOCADE.slice(1), 'doctor', topic, '--json'], { cwd: REPO, env: { PATH: fake.path, ...h.env, ...fake.env }, timeout: 30_000 }, (error, stdout) => resolveRun({ code: error === null ? 0 : 1, out: stdout }));
    child.stdin?.end();
  });
}
const da = await doctor('audio');
const daJson = (() => {
  try {
    return JSON.parse(da.out) as { audio?: { mode?: string; settings?: { muted?: boolean } } };
  } catch {
    return undefined;
  }
})();
check('G5 doctor audio --json reports the section', da.code === 0 && daJson?.audio !== undefined, da.out.slice(0, 200));
const dp = await doctor('providers');
const dpJson = (() => {
  try {
    return JSON.parse(dp.out) as { providers?: { providers: { id: string; state: string }[] } };
  } catch {
    return undefined;
  }
})();
check('G5 doctor providers --json: Claude ready, Codex not signed in', dp.code === 0 && dpJson?.providers?.providers.find((p) => p.id === 'claude')?.state === 'ready' && dpJson.providers.providers.find((p) => p.id === 'codex')?.state === 'not-signed-in', dp.out.slice(0, 300));
check('no fake provider process left at the end', fake.alive().length === 0, fake.alive());

cleanup(h);
writeResult(`p2-core-dist-${profile}-${cols}x${rows}.json`, { profile, size: `${cols}x${rows}`, checks, failures });
if (failures.length > 0) {
  console.error(`p2-core-dist: ${failures.length} failure(s):\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
log('p2-core-dist: all checks pass');
