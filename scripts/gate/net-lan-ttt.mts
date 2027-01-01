/**
 * Gate of the network seat (stream net, unit lan-games): Tic-Tac-Toe between two whole hubs in the
 * pty harness, each with its own temporary HOME and SUDOCADE_HOME, on 127.0.0.1 only
 * (SUDOCADE_LAN_BIND), no multicast (SUDOCADE_LAN_DISCOVERY=off). Run twice: on a clean loopback, then
 * under NetSim (SUDOCADE_LAN_NETSIM: 150 ms latency, 20 ms jitter, 10 % loss, the 90 ms AWDL spikes) on
 * what each hub sends, so both directions of the link are bad.
 *
 *   T1  pair with a code, host a table of Tic-Tac-Toe, join, ready, start;
 *   T2  game 1 to a win (X, the host, takes the top row), both screens agree;
 *   T3  rematch: Bo (O) starts, and it ends in a draw on both screens;
 *   T4  a third game: Bo pauses (both screens say so, the moves are off), resumes; Bo's hub is
 *       stopped (SIGSTOP) so Ada waits for Bo's computer, then continued (SIGCONT) and the game goes
 *       on; then Bo quits and Ada is told in words.
 *
 * Run (from the repo root):  SUDOCADE_GATE_SOURCE=1 npx tsx scripts/gate/net-lan-ttt.mts   (or after `npm run build`)
 * Options: SUDOCADE_GATE_NETSIM=<spec> replaces the bad-weather spec; SUDOCADE_GATE_ONLY=clean|netsim runs one pass.
 * Writes $SUDOCADE_GATE_OUT/net-lan-ttt.json and screenshots ttt-*.png; exits 1 when a check fails.
 * Never touches the real home, never opens a window, never plays sound; leaves no process behind.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { SETTINGS_VERSION } from '../../src/hub/contracts/index.ts';
import { SUDOCADE, alive, cleanup, dump, hubPid, log, makeHome, restoreCheck, sleep, spawnPty, writeResult, type Home, type PtySession } from './lib.mts';
import { readTtt } from '../../src/hub/net/testing/ttt-screen.ts';
import { backToTable, befriended, ENDED, LAN_ENV, openCodeField, openFriends, playTtt, quitHub, rematch, says, showCode, startTicTacToe, tttUntil, words } from './net-friends.mts';

interface Check {
  readonly pass: string;
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}
const checks: Check[] = [];
function check(pass: string, name: string, ok: boolean, detail = ''): void {
  checks.push({ pass, name, ok, detail });
  log(ok ? 'PASS' : 'FAIL', pass, name, detail);
}

const NETSIM = process.env['SUDOCADE_GATE_NETSIM'] ?? 'awdl,latency=150,jitter=20,loss=10%';

function configure(h: Home, name: string): void {
  writeFileSync(join(h.sudocade, 'config.json'), JSON.stringify({ v: SETTINGS_VERSION, lan: { enabled: true, explained: true, name, port: 0 } }));
}

async function startHub(h: Home, name: string, env: Record<string, string>, size: readonly [number, number]): Promise<PtySession> {
  const app = await spawnPty([...SUDOCADE, 'hub'], { cols: size[0], rows: size[1], profile: 'ghostty', env: { ...h.env, ...LAN_ENV, ...env }, timeoutMs: 600_000 });
  await app.waitFor(says('Next tab'), { timeoutMs: 60_000, what: `the hub of ${name}` });
  return app;
}

async function run(pass: 'clean' | 'netsim'): Promise<void> {
  const env: Record<string, string> = pass === 'netsim' ? { SUDOCADE_LAN_NETSIM: NETSIM } : {};
  const ha = makeHome(`ttt-${pass}-a`);
  const hb = makeHome(`ttt-${pass}-b`);
  configure(ha, 'Ada');
  configure(hb, 'Bo');
  // The marks can be told apart at this size (ttt-screen.ts).
  const size: readonly [number, number] = [80, 24];
  const tag = (who: string, what: string): string => `ttt-${pass}-${who}-${what}`;
  let a: PtySession | undefined;
  let b: PtySession | undefined;
  let pidB: number | undefined;
  try {
    [a, b] = await Promise.all([startHub(ha, 'Ada', env, size), startHub(hb, 'Bo', env, size)]);
    const [addressA] = await Promise.all([openFriends(a, 'Ada'), openFriends(b, 'Bo')]);

    // ─── T1: pair, table, start ─────────────────────────────────────────────────────────────
    const code = await showCode(a);
    await openCodeField(b, addressA);
    await b.type(code.toLowerCase());
    await b.key('enter');
    await befriended(a, b);
    await startTicTacToe(a, b);
    await tttUntil(a, (g) => g.yourMove, 'game 1 on Ada');
    await tttUntil(b, (g) => !g.yourMove && g.board === '.........', 'game 1 on Bo');
    await dump(a, tag('a', 'start'), true);
    await dump(b, tag('b', 'start'), true);
    check(pass, 'T1 two hubs pair, sit at a Tic-Tac-Toe table and start it on its own screen', says('Ada is thinking')(await b.snapshot()), `80x24${pass === 'netsim' ? `, NetSim ${NETSIM}` : ''}`);

    // ─── T2: a win ──────────────────────────────────────────────────────────────────────────
    const line = await playTtt(a, b, 'X', [0, 3, 1, 4, 2], 'game 1');
    const wonB = await tttUntil(b, (g) => g.score?.[0] === 1 && g.board === line, "Ada's row and point on Bo");
    check(pass, 'T2 game 1 ends in a win for X on both screens, the same board', line === 'XXXOO....', `${line}, ${wonB.score?.join(' to ')}`);
    await Promise.all([a, b].map((app) => app!.waitFor(ENDED, { timeoutMs: 60_000, what: 'the end card' })));
    await dump(a, tag('a', 'win'), true);
    await dump(b, tag('b', 'win'), true);

    // ─── T3: rematch, Bo starts, a draw ─────────────────────────────────────────────────────
    await backToTable(a, b);
    await rematch(a, b);
    await tttUntil(b, (g) => g.yourMove, 'game 2: Bo starts');
    check(pass, 'T3 a rematch lets the other player start', !(await tttUntil(a, (g) => g.board === '.........', 'game 2 on Ada')).yourMove);
    const full = await playTtt(b, a, 'O', [0, 1, 2, 4, 3, 5, 7, 6, 8], 'game 2');
    const drawA = await tttUntil(a, (g) => g.drawn === 1, 'the draw on Ada');
    check(pass, 'T3 game 2 ends in a draw on both screens, the same board', full === 'OXOOXXXOO' && drawA.board === full && drawA.score?.join() === '0,0', full);
    await Promise.all([a, b].map((app) => app!.waitFor(ENDED, { timeoutMs: 60_000, what: 'the end card' })));
    await dump(a, tag('a', 'draw'), true);
    await dump(b, tag('b', 'draw'), true);

    // ─── T4: pause, a stalled computer, a quit ──────────────────────────────────────────────
    await backToTable(a, b);
    await rematch(a, b);
    await tttUntil(a, (g) => g.yourMove, 'game 3 on Ada');
    const one = await playTtt(a, b, 'X', [4], 'game 3');
    await tttUntil(b, (g) => g.yourMove, 'game 3: Bo to move');
    await b.key('escape');
    await b.waitFor(says('PAUSED', 'Resume', 'Give up'), { timeoutMs: 60_000, what: 'the pause menu on Bo' });
    // Ada's card draws its title; the time Bo has left is text.
    await a.waitFor(says('1:2'), { timeoutMs: 60_000, what: 'the pause on Ada' });
    await dump(a, tag('a', 'paused'), true);
    await dump(b, tag('b', 'paused'), true);
    // A cell's key while the other one pauses does nothing.
    await a.key('1');
    await b.key('escape');
    const resumed = await tttUntil(a, (g) => !g.yourMove, 'resumed on Ada');
    await tttUntil(b, (g) => g.yourMove, 'resumed on Bo');
    check(pass, 'T4 a pause by Bo holds the match on both screens, and a move then is not played', resumed.board === one, resumed.board);

    pidB = hubPid(hb);
    if (pidB === undefined) throw new Error("Bo's hub wrote no pid");
    process.kill(pidB, 'SIGSTOP');
    await a.waitFor((s) => /\b0:[0-3]\d\b/.test(words(s)) && readTtt(s) === undefined, { timeoutMs: 60_000, what: 'Ada waits for Bo' });
    await dump(a, tag('a', 'waiting'), true);
    process.kill(pidB, 'SIGCONT');
    await tttUntil(a, (g) => g.board === one, 'Bo back on Ada');
    // Bo's screen still shows the board of before the stall, and then the card about the wait may come
    // over it: what is clicked just then is gone with the card. Bo moves once the board stays.
    for (let steady = 0, i = 0; steady < 15; i++) {
      if (i > 600) throw new Error("the board does not stay on Bo's screen");
      steady = readTtt(await b.snapshot())?.yourMove === true ? steady + 1 : 0;
      await sleep(100);
    }
    const two = await playTtt(b, a, 'O', [0], 'game 3 after the reconnect', one);
    const goesOn = await tttUntil(a, (g) => g.yourMove, 'the game goes on');
    check(pass, 'T4 a stalled computer holds the match, and after it is back the game goes on', two === 'O...X....' && goesOn.board[0] === 'O', two);

    await b.key('ctrl+c');
    await b.waitFor(says('You give up the match.'), { timeoutMs: 10_000, what: 'the question before quitting' });
    await b.key('ctrl+c');
    await b.waitForExit({ timeoutMs: 30_000 });
    // Bo's goodbye is one datagram: on a lossy link it can be lost, and then Ada waits out the
    // reconnect time (30 s) and says that instead. Either way the screen says it in words.
    const told = await a.waitFor(ENDED, { timeoutMs: 90_000, what: 'Ada told that Bo left' });
    await dump(a, tag('a', 'bo-quit'), true);
    const how = /Bo [a-z][^.]*\./.exec(words(told))?.[0];
    check(pass, 'T4 a peer that quits mid-game: the other screen says so in words, and the quitter restores its terminal', restoreCheck(b).ok && how !== undefined, `"${how ?? words(told).slice(0, 200)}"; ${restoreCheck(b).problems.join(', ') || 'restored'}`);

    const last = await a.snapshot();
    check(pass, 'no line wider than the screen', last.lines.every((l) => [...l].length <= last.cols));
    await quitHub(a);
  } catch (e) {
    check(pass, 'two-hub run', false, String(e).slice(0, 2000));
    if (a !== undefined) await dump(a, tag('a', 'failure'), true).catch(() => undefined);
    if (b !== undefined) await dump(b, tag('b', 'failure'), true).catch(() => undefined);
  } finally {
    if (pidB !== undefined && alive(pidB)) {
      try {
        process.kill(pidB, 'SIGCONT');
      } catch {
        // gone already
      }
    }
    await a?.close().catch(() => undefined);
    await b?.close().catch(() => undefined);
    cleanup(ha);
    cleanup(hb);
  }
}

const only = process.env['SUDOCADE_GATE_ONLY'];
if (only !== 'netsim') await run('clean');
if (only !== 'clean') await run('netsim');
const failed = checks.filter((c) => !c.ok);
writeResult('net-lan-ttt.json', { netsim: NETSIM, checks, failed: failed.length });
log(failed.length === 0 ? `net-lan-ttt: all ${checks.length} checks pass` : `net-lan-ttt: ${failed.length} of ${checks.length} checks failed`);
process.exit(failed.length === 0 ? 0 : 1);
