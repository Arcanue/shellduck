// Two whole hubs (`sudocade hub` from source), each in its own harness pty with its own temporary HOME
// and SUDOCADE_HOME, meeting over loopback: Friends turned on from its own page, a pairing
// code read off one screen and typed into the other, friends who see each other online, then a
// table hosted, joined and a game of Tic-Tac-Toe played to its end with the mouse and the keys.
// No real multicast: SUDOCADE_LAN_BIND=127.0.0.1 keeps every packet on this computer and
// SUDOCADE_LAN_DISCOVERY=off leaves multicast DNS out. Skipped when there is no pty (no python3).
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ptySupported } from '../../engine/testing/paths.js';
import type { PtySession } from '../../engine/testing/pty.js';
import { SETTINGS_VERSION } from '../contracts/index.js';
import { expectCleanExit, makeHubHome, quitHub, says, shot, startSudocade, words, type HubHome } from '../testing/hub-harness.js';
import { readTtt, type TttScreen } from './testing/ttt-screen.js';

let homes: HubHome[] = [];
let apps: PtySession[] = [];
afterEach(async () => {
  for (const app of apps) await app.close().catch(() => undefined);
  apps = [];
  for (const h of homes) h.cleanup();
  homes = [];
});

const LAN_ENV = { SUDOCADE_LAN_BIND: '127.0.0.1', SUDOCADE_LAN_DISCOVERY: 'off', SUDOCADE_INTRO: '0' } as const;

/** A fresh home whose player has a name. Friends stays off (the default) until the page turns it on. */
function home(name: string): HubHome {
  const h = makeHubHome();
  // Port 0: the system picks a free one, so two hubs on one computer never collide.
  writeFileSync(join(h.sudocade, 'config.json'), JSON.stringify({ v: SETTINGS_VERSION, lan: { name, port: 0 } }));
  homes.push(h);
  return h;
}

async function start(h: HubHome, cols: number, rows: number): Promise<PtySession> {
  const app = await startSudocade(h, ['hub'], { cols, rows, env: LAN_ENV });
  apps.push(app);
  return app;
}

/** The free cells of a board: all a large window says as text about the marks. */
const free = (g: { readonly board: string }): string => g.board.replace(/[^.]/g, '#');

/** Where `text` is on screen (zero-based cell), on a row that also shows every one of `beside`; waits for a page that is still coming in. */
async function cellOf(app: PtySession, text: string, ...beside: string[]): Promise<{ readonly x: number; readonly y: number }> {
  const row = (lines: readonly string[]): number => lines.findIndex((l) => l.includes(text) && beside.every((b) => l.includes(b)));
  const snap = await app.waitFor((s) => row(s.lines) >= 0, { timeoutMs: 5000, what: `"${text}"` });
  const y = row(snap.lines);
  return { x: [...snap.lines[y]!.slice(0, snap.lines[y]!.indexOf(text))].length, y };
}

async function clickOn(app: PtySession, text: string, ...beside: string[]): Promise<void> {
  const at = await cellOf(app, text, ...beside);
  await app.click(at.x + 1, at.y);
}

/** Opens Friends, reads what others will see, turns it on; returns the hub's address (from the page about you). */
async function turnOn(app: PtySession, name: string, shotName: string): Promise<string> {
  await app.waitFor((s) => s.contains('Next tab'), { timeoutMs: 30_000, what: 'the hub' });
  await app.key('3');
  await app.waitFor(says('Play with a friend on the same Wi-Fi.'), { timeoutMs: 5000, what: 'Play with a friend on the same Wi-Fi.' });
  await shot(app, `${shotName}-off`);
  await app.key('enter');
  await app.waitFor((s) => says('Never your user name')(s), { timeoutMs: 5000, what: 'what others see' });
  await shot(app, `${shotName}-hello`);
  await app.key('enter');
  await app.waitFor(says('You pair once'), { timeoutMs: 8000, what: 'You pair once' });
  await clickOn(app, 'You ', name);
  await app.waitFor((s) => /reach you at 127\.0\.0\.1:\d+/.test(words(s)), { timeoutMs: 5000, what: 'the address' });
  // The page comes in as a ripple: until it has passed, a line can end in the middle of the port.
  await new Promise((r) => setTimeout(r, 1000));
  const you = await app.snapshot();
  await app.key('escape');
  await app.waitFor(says('You pair once'), { timeoutMs: 5000, what: 'You pair once' });
  return /at (127\.0\.0\.1:\d+)/.exec(words(you))![1]!;
}

describe.skipIf(!ptySupported())('two hubs on loopback', () => {
  it('pair with a code, become friends, see each other online, and play a table to its end', async () => {
    const [ha, hb] = [home('Ada'), home('Bo')];
    const [a, b] = await Promise.all([start(ha, 120, 40), start(hb, 80, 24)]);

    // ─── Friends on, from its page ───────────────────────────────────────────────────────────
    const addressA = await turnOn(a, 'Ada', 'lan-a-120x40');
    const addressB = await turnOn(b, 'Bo', 'lan-b-80x24');
    expect(addressA).not.toBe(addressB);
    await shot(a, 'lan-a-120x40-alone');

    // ─── a code on Ada's screen, typed on Bo's ───────────────────────────────────────────────
    await clickOn(a, 'Add a friend'); // the keys are still on the page about you
    await a.waitFor(says('Show my code'), { timeoutMs: 5000, what: 'Show my code' });
    await a.key('enter');
    const CODE = /Your friend types ([0-9A-Z]{3}-[0-9A-Z]{3})/;
    const offering = await a.waitFor((s) => CODE.test(words(s)) && says('Works once, for', addressA)(s), { timeoutMs: 5000, what: "Ada's pairing code" });
    const code = CODE.exec(words(offering))![1]!;
    await shot(a, 'lan-a-120x40-code');

    await clickOn(b, 'Add a friend');
    await b.waitFor(says('Type their code'), { timeoutMs: 5000, what: 'Type their code' });
    await b.key('right');
    await b.key('enter');
    await b.waitFor(says('Type an address'), { timeoutMs: 5000, what: 'Type an address' });
    await b.key('enter');
    await b.waitFor(says('The address is on their screen'), { timeoutMs: 5000, what: 'The address is on their screen' });
    await b.type(addressA);
    await b.key('enter');
    await b.waitFor(says('Their screen shows it'), { timeoutMs: 5000, what: 'Their screen shows it' });
    await b.type(code.toLowerCase());
    await shot(b, 'lan-b-80x24-pairing');
    await b.key('enter');

    await b.waitFor(says('You and Ada are now friends.'), { timeoutMs: 15_000, what: 'Bo paired' });
    await a.waitFor(says('You and Bo are now friends.'), { timeoutMs: 15_000, what: 'Ada paired' });
    await shot(a, 'lan-a-120x40-paired');
    await a.key('enter'); // Done: back to the first page
    await b.key('enter');
    // Friends, and online.
    await a.waitFor((s) => s.lines.some((l) => /Bo +online/.test(l)), { timeoutMs: 15_000, what: 'Bo online on Ada' });
    await b.waitFor((s) => s.lines.some((l) => /Ada +online/.test(l)), { timeoutMs: 15_000, what: 'Ada online on Bo' });
    await shot(a, 'lan-a-120x40-friends');
    await shot(b, 'lan-b-80x24-friends');
    for (const [h, other] of [
      [ha, 'Bo'],
      [hb, 'Ada'],
    ] as const) {
      const file = JSON.parse(readFileSync(join(h.sudocade, 'friends.json'), 'utf8')) as { friends: { name: string; publicKey: string }[] };
      expect(file.friends.map((f) => f.name)).toEqual([other]);
      expect(readdirSync(join(h.sudocade, 'identity')).length).toBeGreaterThan(0);
    }

    // ─── a table: host, join, ready, start ───────────────────────────────────────────────────
    await clickOn(a, 'Host a game');
    // The table starts on the first game; the keys go through the others and back.
    await a.waitFor(says('Tic-Tac-Toe', 'Free seat'), { timeoutMs: 5000, what: "Ada's table on the first game" });
    const chosen = (title: string) => (s: { readonly lines: readonly string[] }) => s.lines.some((l) => l.includes(title) && /[‹<]/.test(l));
    await a.key('up'); // from Start to the game
    await a.key('right');
    await a.waitFor((s) => !chosen('Tic-Tac-Toe')(s), { timeoutMs: 5000, what: 'another game on the table' });
    await a.key('left');
    await a.waitFor(says('Tic-Tac-Toe', 'Waiting for a friend to join.'), { timeoutMs: 5000, what: "Ada's table" });
    await b.waitFor((s) => s.contains('1 open') && /Ada +hosting/.test(s.text()), { timeoutMs: 8000, what: "Ada's table on Bo's screen" });
    await shot(b, 'lan-b-80x24-table-listed');
    await clickOn(b, 'Join a friend');
    await b.waitFor((s) => /Ada +Tic-Tac-Toe · 1 of 2/.test(s.text()), { timeoutMs: 5000, what: "Ada's table to join" });
    await shot(b, 'lan-b-80x24-join');
    await b.key('enter');
    await b.waitFor((s) => says("Ada's table", "I'm ready")(s), { timeoutMs: 8000, what: 'Bo seated' });
    await a.waitFor(says('Waiting for Bo to be ready.'), { timeoutMs: 8000, what: 'Bo at the table' });
    await shot(a, 'lan-a-120x40-lobby');
    await b.key('enter'); // "I'm ready" has the focus
    await b.waitFor(says('Waiting for Ada to start.'), { timeoutMs: 5000, what: 'Waiting for Ada to start.' });
    await a.waitFor(says('Everybody is ready.'), { timeoutMs: 8000, what: 'Everybody is ready.' });
    await shot(b, 'lan-b-80x24-ready');
    await clickOn(a, 'Start');

    // ─── the game on its own screen, to its end: the mouse for even cells, the keys for odd ──
    const until = async (app: PtySession, want: (g: TttScreen) => boolean, what: string): Promise<TttScreen> =>
      readTtt(await app.waitFor((s) => { const g = readTtt(s); return g !== undefined && want(g); }, { timeoutMs: 8000, what }))!;
    let board = '.........';
    for (const [i, cell] of [0, 3, 1, 4, 2].entries()) {
      const [mover, waits] = i % 2 === 0 ? [a, b] : [b, a];
      // Nobody is asked anything first: no setup, no opponent to choose.
      const g = await until(mover, (x) => x.yourMove, `move ${i + 1}`);
      await until(waits, (x) => !x.yourMove && free(x) === free({ board }), `${board} on the screen that waits`);
      if (i === 1) {
        await shot(a, 'lan-a-120x40-playing');
        await shot(b, 'lan-b-80x24-playing');
      }
      if (cell % 2 === 1) await mover.key(String(cell + 1));
      else await mover.click(g.middles[cell]!.x, g.middles[cell]!.y);
      board = board.slice(0, cell) + (i % 2 === 0 ? 'X' : 'O') + board.slice(cell + 1);
      await until(mover, (x) => !x.yourMove && free(x) === free({ board }), `${board} on the screen that moved`);
    }
    // Ada's row and point on Bo's screen, then the card, then the table that says who won.
    expect((await until(b, (x) => x.score?.[0] === 1 && x.board === board, "Ada's row on Bo")).board).toBe('XXXOO....');
    for (const app of [a, b]) await app.waitFor(says('Back to the table'), { timeoutMs: 8000, what: 'the end card' });
    await shot(b, 'lan-b-80x24-end');
    await new Promise((r) => setTimeout(r, 300));
    await a.key('enter');
    await b.key('enter');
    for (const app of [a, b]) await app.waitFor(says('Rematch'), { timeoutMs: 8000, what: 'the table after the match' });
    await shot(b, 'lan-b-80x24-result');

    // ─── the big window, then one of them goes ───────────────────────────────────────────────
    await a.resize(200, 60);
    await a.waitFor((s) => s.cols === 200 && s.rows === 60 && s.lines[59]!.includes('Back') && s.contains('Rematch') && s.contains('Another game'), { timeoutMs: 5000, what: 'the 200×60 layout' });
    await shot(a, 'lan-a-200x60-result');
    for (const app of [a, b]) for (const l of (await app.snapshot()).lines) expect([...l].length).toBeLessThanOrEqual((await app.snapshot()).cols);

    await quitHub(a, 'q');
    expectCleanExit(a);
    // Bo is told, in words, and Ada is no longer online.
    const alone = await b.waitFor((s) => says('Ada closed Sudocade or turned Friends off.')(s) && s.lines.some((l) => /Ada +(seen|not online)/.test(l)), { timeoutMs: 10_000, what: 'Bo sees Ada leave' });
    expect(alone.contains('Rematch')).toBe(false);
    await shot(b, 'lan-b-80x24-host-quit');
    await quitHub(b, 'q');
    expectCleanExit(b);
    // Turning it on was saved: the next start has Friends on, and does not explain it again.
    for (const h of [ha, hb]) expect(JSON.parse(readFileSync(join(h.sudocade, 'config.json'), 'utf8')).lan).toMatchObject({ enabled: true, explained: true, port: 0 });
  }, 240_000);
});
