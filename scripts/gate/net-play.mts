/**
 * Gate of stream net, through whole hubs in the pty harness (no real network: SUDOCADE_LAN_BIND keeps
 * every packet on loopback, SUDOCADE_LAN_DISCOVERY=off leaves multicast out; every hub has its own
 * temporary HOME and SUDOCADE_HOME):
 *
 *   G1  two hubs pair with a code, become friends and see each other online;
 *   G2  they play Tic-Tac-Toe to the end with the mouse and the keys, and rematch (a second game);
 *   G5  with LAN off no UDP socket is open and no identity or friends file is made; with LAN on, a
 *       socket is open and every exit path (q, Ctrl+C twice, SIGTERM, SIGHUP, an injected crash)
 *       leaves the terminal restored and the process gone, the other hub told in words.
 *
 * Run after `npm run build` (or with SUDOCADE_GATE_SOURCE=1):  npx tsx scripts/gate/net-play.mts
 * Writes $SUDOCADE_GATE_OUT/net-play.json and screenshots net-*.png; exits 1 when a check fails.
 * Needs `lsof` for the socket checks (reported as skipped when it is missing).
 */

import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { SETTINGS_VERSION } from '../../src/hub/contracts/index.ts';
import { GATE_DIR, SUDOCADE, alive, cleanup, dump, echoCheck, hubLog, hubPid, log, makeHome, restoreCheck, sleep, spawnPty, violations, writeResult, type Home, type PtySession } from './lib.mts';
import { backToTable, befriended, codeOn, ENDED, LAN_ENV, openCodeField, openFriends, playTtt, quitHub, rematch, says, showCode, startTicTacToe, tttUntil, words } from './net-friends.mts';

interface Check {
  readonly gate: string;
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}
const checks: Check[] = [];
function check(gate: string, name: string, ok: boolean, detail = ''): void {
  checks.push({ gate, name, ok, detail });
  log(ok ? 'PASS' : 'FAIL', gate, name, detail);
}

const PRELOAD = pathToFileURL(join(GATE_DIR, 'crash-preload.mjs')).href;
/** Writes config.json for a home: a name, a free port and LAN on or off. */
function configure(h: Home, name: string, on: boolean): void {
  writeFileSync(join(h.sudocade, 'config.json'), JSON.stringify({ v: SETTINGS_VERSION, lan: { enabled: on, explained: on, name, port: 0 } }));
}

function lsof(pid: number): Promise<string[] | undefined> {
  return new Promise((resolveLsof) => {
    execFile('lsof', ['-nP', '-a', '-p', String(pid), '-i', 'UDP'], (error, stdout) => {
      if (error && (error as { code?: unknown }).code === 'ENOENT') return resolveLsof(undefined);
      resolveLsof(stdout.split('\n').filter((l) => l.includes('UDP')));
    });
  });
}

async function startHub(h: Home, name: string, extraEnv: Record<string, string> = {}, size: [number, number] = [100, 30]): Promise<PtySession> {
  const app = await spawnPty([...SUDOCADE, 'hub'], { cols: size[0], rows: size[1], profile: 'ghostty', env: { ...h.env, ...LAN_ENV, ...extraEnv }, timeoutMs: 180_000 });
  await app.waitFor((s) => s.contains('Next tab'), { timeoutMs: 30_000, what: `the hub of ${name}` });
  return app;
}

// ─── G1 + G2: two hubs, pairing, friends, Tic-Tac-Toe to the end, rematch ───────────────────────
async function twoHubs(): Promise<void> {
  const ha = makeHome('net-a');
  const hb = makeHome('net-b');
  configure(ha, 'Ada', true);
  configure(hb, 'Bo', true);
  let a: PtySession | undefined;
  let b: PtySession | undefined;
  try {
    [a, b] = await Promise.all([startHub(ha, 'Ada', {}, [80, 24]), startHub(hb, 'Bo', {}, [80, 24])]);
    const [addressA] = await Promise.all([openFriends(a, 'Ada'), openFriends(b, 'Bo')]);
    await showCode(a);

    // A wrong code first: refused in words, nobody is a friend.
    await openCodeField(b, addressA);
    await b.type('0ZZ-ZZZ');
    await b.key('enter');
    const refused = await b.waitFor((s) => /not (right|match)|wrong|did not|could not|isn't|invalid/i.test(words(s)) && !says('now friends')(s), { timeoutMs: 15_000, what: 'a wrong code refused' }).catch(() => undefined);
    check('G1', 'a wrong code is refused and nobody becomes a friend', refused !== undefined && !existsSync(join(hb.sudocade, 'friends.json')) || (refused !== undefined && (JSON.parse(readFileSync(join(hb.sudocade, 'friends.json'), 'utf8')) as { friends: unknown[] }).friends.length === 0), refused === undefined ? 'no refusal on screen' : 'refused');

    // The right code (the first one may be spent by the wrong try). The page keeps the address and empties nothing: the field is typed over.
    await dump(b, 'net-b-after-wrong-code', false);
    const shown = await codeOn(a);
    for (let i = 0; i < 8; i++) await b.key('backspace');
    await b.type(shown.toLowerCase());
    await b.key('enter');
    await befriended(a, b);
    const friendsOk = [ha, hb].every((h, i) => (JSON.parse(readFileSync(join(h.sudocade, 'friends.json'), 'utf8')) as { friends: { name: string }[] }).friends.map((f) => f.name).join() === (i === 0 ? 'Bo' : 'Ada'));
    check('G1', 'two hubs pair with a code, are friends and see each other online', friendsOk, 'Ada and Bo, 80x24');
    await dump(a, 'net-a-friends', true);
    await dump(b, 'net-b-friends', true);

    // A table of Tic-Tac-Toe.
    await startTicTacToe(a, b);
    await tttUntil(a, (g) => g.yourMove, 'the board on Ada');
    await tttUntil(b, (g) => g.board === '.........', 'the board on Bo');
    await dump(a, 'net-a-ttt', true);
    await dump(b, 'net-b-ttt', true);
    const first = await playTtt(a, b, 'X', [0, 3, 1, 4, 2], 'game 1');
    const wonB = await tttUntil(b, (g) => g.score?.[0] === 1 && g.board === first, "Ada's row and point on Bo");
    check('G2', 'Tic-Tac-Toe is played to its end over two real hubs, both screens agree', first === 'XXXOO....', `${first}, ${wonB.score?.join(' to ')}`);
    await Promise.all([a, b].map((app) => app!.waitFor(ENDED, { timeoutMs: 15_000, what: 'the end card' })));
    await dump(a, 'net-a-ttt-end', true);
    await dump(b, 'net-b-ttt-end', true);

    // Rematch: both ask, and the other one starts.
    await backToTable(a, b);
    await rematch(a, b);
    await tttUntil(b, (g) => g.yourMove, 'the second game on Bo');
    const second = await playTtt(b, a, 'O', [4, 0, 2, 1, 6], 'game 2');
    check('G2', 'a rematch plays a second game to its end', second === 'XXO.O.O..', second);
    await backToTable(a, b);

    for (const app of [a, b]) for (const l of (await app.snapshot()).lines) if ([...l].length > (await app.snapshot()).cols) check('G2', 'no line wider than the screen', false, l);

    // G4 on the real build: the log carries no key.
    const logs = hubLog(ha) + hubLog(hb);
    check('G4', 'the hubs\' logs hold no 64-hex key and no pairing code', !/[0-9a-f]{64}/i.test(logs) && !logs.includes(shown), `${logs.split('\n').length} log lines`);

    // The host quits: the guest is told, in words.
    await quitHub(a);
    await b.waitFor(says('Ada closed Sudocade or turned Friends off.'), { timeoutMs: 15_000, what: 'Bo told that Ada left' });
    check('G5', 'the other hub is told in words when a hub quits mid-table', true, 'Ada quit with Ctrl+C twice');
  } catch (e) {
    check('G1', 'two-hub run', false, String(e).slice(0, 1500));
    if (a !== undefined) await dump(a, 'net-a-failure', true).catch(() => undefined);
    if (b !== undefined) await dump(b, 'net-b-failure', true).catch(() => undefined);
  } finally {
    await a?.close().catch(() => undefined);
    await b?.close().catch(() => undefined);
    cleanup(ha);
    cleanup(hb);
  }
}

// ─── G5: LAN off opens nothing; on, every exit path closes everything and restores the terminal ─
async function sockets(): Promise<void> {
  // Off.
  {
    const h = makeHome('net-off');
    configure(h, 'Ada', false);
    const app = await startHub(h, 'off');
    try {
      await sleep(1500);
      await app.key('3');
      await app.waitFor(says('Play with a friend on the same Wi-Fi.'), { timeoutMs: 5000, what: 'Friends, off' });
      const pid = hubPid(h);
      const udp = pid === undefined ? undefined : await lsof(pid);
      if (udp === undefined) check('G5', 'LAN off: no UDP socket (lsof)', true, 'skipped: lsof is not installed');
      else check('G5', 'LAN off: the hub has no UDP socket open', udp.length === 0, udp.join(' | ') || `pid ${pid}`);
      const files = existsSync(h.sudocade) ? readdirSync(h.sudocade) : [];
      const identityFiles = existsSync(join(h.sudocade, 'identity')) ? readdirSync(join(h.sudocade, 'identity')) : [];
    check('G5', 'LAN off: no identity key and no friends file is made', identityFiles.length === 0 && !files.includes('friends.json'), `identity folder: ${identityFiles.length} files; ${files.join(',')}`);
      await app.key('ctrl+c');
      await app.waitForText('Quit Sudocade?', { timeoutMs: 3000 });
      await app.key('ctrl+c');
      await app.waitForExit({ timeoutMs: 15_000 });
    } catch (e) {
      check('G5', 'LAN off run', false, String(e).slice(0, 600));
    } finally {
      await app.close().catch(() => undefined);
      cleanup(h);
    }
  }
  // On, and out by every path.
  for (const how of ['q', 'ctrl+c', 'term', 'hup', 'crash'] as const) {
    const h = makeHome('net-on');
    configure(h, 'Ada', true);
    const env: Record<string, string> = {};
    if (how === 'crash') {
      env['NODE_OPTIONS'] = `--import ${PRELOAD}`;
      env['GATE_CRASH_MS'] = '6000';
    }
    const app = await startHub(h, how, env);
    let pid: number | undefined;
    try {
      await openFriends(app, 'Ada');
      pid = hubPid(h);
      const open = pid === undefined ? undefined : await lsof(pid);
      if (open !== undefined) check('G5', `LAN on (${how}): the hub has a UDP socket open`, open.length >= 1, open.join(' | '));
      const t0 = Date.now();
      if (how === 'q') await app.key('q');
      else if (how === 'ctrl+c') {
        await app.key('ctrl+c');
        await app.waitForText('Quit Sudocade?', { timeoutMs: 3000 });
        await app.key('ctrl+c');
      } else if (how === 'term') await app.signal('TERM');
      else if (how === 'hup') await app.run('hangup');
      const exit = await app.waitForExit({ timeoutMs: 20_000 });
      await sleep(300);
      const rc = restoreCheck(app);
      const gone = !alive(pid);
      const echo = echoCheck(app);
      check('G5', `exit by ${how}: terminal restored, process gone, no echo, no violation`, rc.ok && gone && echo === undefined && violations(app).length === 0, `code ${exit.code}, ${Date.now() - t0} ms${rc.ok ? '' : `, ${rc.problems.join(';')}`}${gone ? '' : ', hub still alive'}`);
      if (how !== 'crash') {
        const closedLine = /lan: closed \(\d+ goodbyes? sent, UDP port closed\)/.exec(hubLog(h))?.[0];
        check('G5', `exit by ${how}: the hub's own log says it closed the port`, closedLine !== undefined, closedLine ?? 'no "lan: closed" line in hub.log');
      }
    } catch (e) {
      check('G5', `exit by ${how}`, false, String(e).slice(0, 600));
    } finally {
      if (pid !== undefined && alive(pid)) process.kill(pid, 'SIGKILL'); // only the hub this script started
      await app.close().catch(() => undefined);
      cleanup(h);
    }
  }
}

await twoHubs();
await sockets();

const failed = checks.filter((c) => !c.ok);
writeResult('net-play.json', { checks, failed: failed.length });
log(failed.length === 0 ? `net-play: all ${checks.length} checks pass` : `net-play: ${failed.length} of ${checks.length} FAILED`);
process.exit(failed.length === 0 ? 0 : 1);
