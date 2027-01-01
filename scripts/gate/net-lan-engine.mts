/**
 * Gate of playing a friend on the game's own screen: two whole hubs in the pty harness, each with
 * its own temporary HOME and SUDOCADE_HOME, on 127.0.0.1 only and without multicast. Ada hosts, Bo
 * joins; for every game in GAMES: start (both screens show the game, no setup screen, the friend's
 * name), a few moves on both sides, the end on both screens, back to the table.
 * Chess also has both ducks and the quick chat: in the middle of the match, while Bo has paused, and
 * "Good game!" from both under the end cards.
 * Tic-Tac-Toe also goes through a rematch, a pause, a look at another part of the hub and giving up;
 * SUDOCADE_GATE_ONLY=rps through a pause, running out of time and a friend who quits (100 s);
 * SUDOCADE_GATE_ONLY=four-in-a-row through a friend's computer that falls silent, comes back, and stays away.
 *
 * Run (from the repo root):  SUDOCADE_GATE_SOURCE=1 npx tsx scripts/gate/net-lan-engine.mts
 * Options: SUDOCADE_GATE_SIZE=160x48 (default) or any size; SUDOCADE_GATE_ONLY=<game id>,... plays only those.
 * Writes $SUDOCADE_GATE_OUT/net-lan-engine-<size>.json and screenshots; exits 1 when a check fails.
 * Never touches the real home, never opens a window, never plays sound; leaves no process behind.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { SETTINGS_VERSION } from '../../src/hub/contracts/index.ts';
import { DUCK_FILE_VERSION } from '../../src/hub/duck/model.ts';
import { xpAtLevel } from '../../src/hub/duck/rules.ts';
import { SUDOCADE, alive, cleanup, dump, hubPid, log, makeHome, sleep, spawnPty, writeResult, type Home, type PtySession, type ScreenSnapshot } from './lib.mts';
import { befriended, clickOn, LAN_ENV, openCodeField, openFriends, says, showCode, words } from './net-friends.mts';

const [COLS, ROWS] = (process.env['SUDOCADE_GATE_SIZE'] ?? '160x48').split('x').map(Number) as [number, number];
const SIZE = `${COLS}x${ROWS}`;
const ONLY = (process.env['SUDOCADE_GATE_ONLY'] ?? '').split(',').filter((x) => x !== '');
const WAIT = 30_000;

const checks: { readonly name: string; readonly ok: boolean; readonly detail: string }[] = [];
function check(name: string, ok: boolean, detail = ''): void {
  checks.push({ name, ok, detail });
  log(ok ? 'PASS' : 'FAIL', name, detail);
}

interface Two {
  readonly a: PtySession;
  readonly b: PtySession;
}
interface GameScript {
  readonly id: string;
  readonly title: string;
  /** The narrowest window the game has a picture for (default 60). */
  readonly minCols?: number;
  /** Plays from the first picture to the end of the match (`shot` keeps a picture of both screens). */
  play(t: Two, shot: (what: string) => Promise<void>): Promise<void>;
}

const both = ({ a, b }: Two, done: (s: ScreenSnapshot) => boolean, what: string, timeoutMs = WAIT): Promise<unknown> =>
  Promise.all([a.waitFor(done, { timeoutMs, what: `${what} (Ada)` }), b.waitFor(done, { timeoutMs, what: `${what} (Bo)` })]);
const END = says('Back to the table');
/** The hub's pages are gone, and their tabs with them (a game that needs every row leaves none for the hub's own keys). */
const inGame = (s: ScreenSnapshot): boolean => !s.lines.some((l) => /Sessions .*Friends/.test(l));

/** Presses `key` on `app` and gives the other computer the time to see it. */
async function press(app: PtySession, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    await app.key(key);
    await sleep(160);
  }
}
async function turns(first: PtySession, second: PtySession, moves: readonly (readonly string[])[], pause = 700): Promise<void> {
  let app = first;
  for (const keys of moves) {
    await press(app, ...keys);
    await sleep(pause);
    app = app === first ? second : first;
  }
}

/** Says phrase `digit` of the quick chat, `text`, and waits for it on the other screen (which may show its own player saying the same). */
async function sayTo(app: PtySession, other: PtySession, digit: string, text: string): Promise<void> {
  const times = (s: ScreenSnapshot): number => s.text().split(text).length - 1;
  await app.key('/');
  await app.waitFor(says('Let me think'), { timeoutMs: WAIT, what: 'the quick chat' });
  const before = times(await other.snapshot());
  await app.key(digit);
  await other.waitFor((s) => times(s) > before, { timeoutMs: WAIT, what: `"${text}" on the other screen` });
}

/** A question takes no answer in its first moment, so that a Q pressed twice does not give up. */
const ANSWER_MS = 600;

async function giveUp(app: PtySession): Promise<void> {
  await app.key('escape');
  await app.waitFor(says('Give up'), { timeoutMs: WAIT, what: 'the pause menu' });
  await app.key('q');
  await app.waitFor(says('Give up this match?'), { timeoutMs: WAIT, what: 'the question' });
  await sleep(ANSWER_MS);
  await app.key('q');
}

/** One of `keys` by each player until a match of simultaneous choices is over. */
async function choose({ a, b }: Two, ada: readonly string[], bo: readonly string[], shot: (what: string) => Promise<void>, rounds: number, pause: number): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    if (END(await a.snapshot())) return;
    await press(a, ...ada);
    if (i === 0) {
      await sleep(400);
      await shot('ada-chose');
    }
    await press(b, ...bo);
    if (i === 0) {
      await sleep(500);
      await shot('both-chose');
      await sleep(1100);
      await shot('reveal');
    }
    await sleep(pause);
  }
}

/** The two players, the one to move first (who starts goes round with every match of a table). */
async function inOrder({ a, b }: Two): Promise<readonly [PtySession, PtySession]> {
  return says('Your move')(await a.snapshot()) || says('Your turn')(await a.snapshot()) ? [a, b] : [b, a];
}

const GAMES: readonly GameScript[] = [
  {
    id: 'tic-tac-toe',
    title: 'Tic-Tac-Toe',
    async play({ a, b }, shot) {
      await turns(a, b, [['1'], ['4']]);
      await shot('ada-turn');
      await turns(a, b, [['2']]);
      await shot('bo-turn');
      await turns(b, a, [['5'], ['3']], 200);
      await shot('line');
    },
  },
  {
    id: 'four-in-a-row',
    title: 'Four in a Row',
    async play(t, shot) {
      const [x, y] = await inOrder(t);
      await turns(x, y, [['4'], ['3'], ['4']], 1200);
      await shot('middle');
      await turns(y, x, [['3'], ['4'], ['3'], ['4']], 1200);
    },
  },
  {
    id: 'chess',
    title: 'Chess',
    async play(t, shot) {
      const [x, y] = await inOrder(t);
      const typed = (move: string): string[] => [...move, 'enter'];
      await turns(x, y, [typed('f3'), typed('e5')]);
      await press(x, 'g', '4');
      await shot('typing');
      await press(x, 'enter');
      await sleep(700);
      await shot('middle');
      await sayTo(x, y, '1', 'Good luck!');
      await sayTo(y, x, '2', 'Nice move!');
      await sleep(400);
      await shot('chat');
      // Bo's computer holds the match: the other one still talks, and reads it once the menu is gone.
      await t.b.key('escape');
      await t.b.waitFor(says('Give up'), { timeoutMs: WAIT, what: 'the pause menu' });
      await sleep(1200);
      await t.a.key('/');
      await t.a.waitFor(says('Let me think'), { timeoutMs: WAIT, what: 'the quick chat in a pause' });
      await shot('chat-paused');
      await t.a.key('6');
      await sleep(300);
      await t.b.key('escape');
      await t.b.waitFor(says('Your turn!'), { timeoutMs: WAIT, what: 'what was said in the pause' });
      await sleep(1000);
      await press(y, 'Q', 'h', '4', 'enter');
      await both(t, END, 'the end cards', 60_000);
      await sayTo(t.a, t.b, '3', 'Good game!');
      await sayTo(t.b, t.a, '3', 'Good game!');
      await sleep(500);
      await shot('good-game');
      check('Chess: both ducks talk in the match, in a pause and under the end cards', true);
    },
  },
  {
    id: 'bread-lobbers',
    title: 'Bread Lobbers',
    minCols: 64,
    async play(t, shot) {
      const [x, y] = await inOrder(t);
      await press(x, 'd', 'up', 'up');
      await shot('aiming');
      await press(x, 'space');
      await sleep(900);
      await shot('flight');
      await sleep(5000);
      await press(y, 'a', 'space');
      await sleep(5000);
      await shot('after');
      await giveUp(x);
    },
  },
  {
    id: 'rps',
    title: 'Rock Paper Scissors',
    play: (t, shot) => choose(t, ['r'], ['s'], shot, 3, 3200),
  },
  {
    id: 'splat-standoff',
    title: 'Splat Standoff',
    async play(t, shot) {
      await choose(t, ['enter'], ['enter'], shot, 1, 1500);
      await choose(t, ['f', '3', 'enter'], ['r', 'enter'], (what) => shot(`round-${what}`), 1, 6000);
      await giveUp(t.b);
    },
  },
  {
    id: 'pond-push',
    title: 'Pond Push',
    async play(t, shot) {
      await choose(t, ['up', 'up', 'up', 'tab', 'up', 'up', 'enter'], ['up', 'up', 'enter'], shot, 1, 4000);
      await shot('after');
      await giveUp(t.b);
    },
  },
  {
    id: 'quack-bluff',
    title: 'Quack Bluff',
    async play(t, shot) {
      for (let round = 1; round <= 2; round++) {
        await both(t, (s) => /Your turn|is opening/.test(s.text()), 'the dice');
        const [x, y] = await inOrder(t);
        await press(x, 'up', 'enter');
        await sleep(600);
        await shot(`round-${round}-bid`);
        await press(y, 'b');
        await sleep(1700);
        await shot(`round-${round}-cups`);
        await sleep(6000);
      }
      await shot('after');
      await giveUp(t.b);
    },
  },
  {
    id: 'hangman',
    title: 'Hangman',
    async play(t, shot) {
      const [setter, guesser] = says('Pick a word')(await t.a.snapshot()) ? [t.a, t.b] : [t.b, t.a];
      await press(setter, 'down', '3');
      await sleep(600);
      await shot('first');
      await press(guesser, 'e', 'z', '?');
      await sleep(500);
      await shot('middle');
      for (const letter of 'taoinsrhldcumfpgwybvkxjq') {
        if (END(await guesser.snapshot())) break;
        await press(guesser, letter);
      }
    },
  },
];

/** A home with a duck of its own, so that the pictures show whose is whose. */
const home = (tag: string, name: string, breed: string, xp: number): Home => {
  const h = makeHome(`lan-engine-${tag}`);
  writeFileSync(join(h.sudocade, 'config.json'), JSON.stringify({ v: SETTINGS_VERSION, lan: { enabled: true, explained: true, name, port: 0 } }));
  mkdirSync(join(h.sudocade, 'store'), { recursive: true, mode: 0o700 });
  writeFileSync(join(h.sudocade, 'store', 'duck.json'), JSON.stringify({ v: DUCK_FILE_VERSION, duck: { name, breed, hatchedAt: 1 }, xp, celebrated: 50 }));
  return h;
};
const start = async (h: Home): Promise<PtySession> => {
  const app = await spawnPty([...SUDOCADE, 'hub'], { cols: COLS, rows: ROWS, profile: 'ghostty', env: { ...h.env, ...LAN_ENV }, timeoutMs: 600_000 });
  await app.waitFor((s) => s.text().includes('Friends') || s.text().includes('Next tab'), { timeoutMs: 60_000, what: 'a hub' });
  await sleep(500);
  return app;
};

/** At the table: Ada chooses `title`, Bo is ready, Ada starts. */
async function startMatch(t: Two, title: string): Promise<void> {
  const { a, b } = t;
  await a.waitFor(says('Everybody is ready.'), { timeoutMs: 1 }).catch(() => undefined);
  const chosen = (s: ScreenSnapshot): boolean => s.lines.some((l) => l.includes(title) && /[‹<]/.test(l));
  // With the mouse: where the light stands at the table depends on what was pressed last. The game's
  // picker is the first one on the page.
  // On a busy machine the screen may still show the game before the last press: what is chosen has to stay.
  const stays = async (): Promise<boolean> => {
    if (!chosen(await a.snapshot())) return false;
    await sleep(400);
    return chosen(await a.snapshot());
  };
  for (let i = 0; i < 24 && !(await stays()); i++) {
    await clickOn(a, '›');
    await sleep(160);
  }
  await a.waitFor(chosen, { timeoutMs: WAIT, what: `${title} chosen` });
  await press(a, 'down');
  await b.waitFor(says("I'm ready"), { timeoutMs: WAIT, what: `Bo at the ${title} table` });
  await sleep(300);
  await b.key('enter');
  await a.waitFor(says('Everybody is ready.'), { timeoutMs: WAIT, what: 'Bo ready' });
  await sleep(300);
  await clickOn(a, 'Start');
  await both(t, inGame, `${title} on screen`);
  await sleep(900);
}

/** From the end cards back to the table, and there to choosing the next game. */
async function toLobby(t: Two): Promise<void> {
  await t.a.key('enter');
  await t.b.key('enter');
  await both(t, says('Rematch'), 'the table after the match');
}

async function main(): Promise<void> {
  const ha = home('a', 'Ada', 'mallard', xpAtLevel(18));
  const hb = home('b', 'Bo', 'cayuga', xpAtLevel(6));
  let t: Two | undefined;
  let pidB: number | undefined;
  const pictures = (game: string) => async (what: string): Promise<void> => {
    await Promise.all([dump(t!.a, `${SIZE}-${game}-${what}-ada`, true), dump(t!.b, `${SIZE}-${game}-${what}-bo`, true)]);
  };
  try {
    const [a, b] = await Promise.all([start(ha), start(hb)]);
    t = { a, b };
    const [address] = await Promise.all([openFriends(a, 'Ada'), openFriends(b, 'Bo')]);
    const code = await showCode(a);
    await openCodeField(b, address);
    await b.type(code.toLowerCase());
    await b.key('enter');
    await befriended(a, b);
    await clickOn(a, 'Host a game');
    await a.waitFor(says('Free seat'), { timeoutMs: WAIT, what: 'the table' });
    await b.waitFor((s) => /Ada +hosting/.test(s.text()), { timeoutMs: WAIT, what: "Ada's table on Bo's screen" });
    await clickOn(b, 'Join a friend');
    await b.waitFor((s) => /Ada +.* · 1 of 2/.test(s.text()), { timeoutMs: WAIT, what: 'the table to join' });
    await b.key('enter');
    await b.waitFor(says("I'm ready"), { timeoutMs: WAIT, what: 'Bo seated' });

    const played = GAMES.filter((g) => (ONLY.length === 0 || ONLY.includes(g.id)) && COLS >= (g.minCols ?? 60));
    for (const [i, game] of played.entries()) {
      const shot = pictures(game.id);
      try {
        if (i > 0) await clickOn(a, 'Another game');
        await startMatch(t, game.title);
        await shot('start');
        await game.play(t, shot);
        await both(t, END, `${game.title}: the end cards`, 60_000);
        await sleep(400);
        await shot('end');
        const text = words(await a.snapshot());
        check(`${game.title}: from the table to the end on both screens`, true, /(You won|Bo won|A draw)/.exec(text)?.[1] ?? 'pixel title');
        await toLobby(t);
        if (i === 0) await sleep(1200);
        if (i === 0) await shot('table');
        if (game.id === 'tic-tac-toe') await around(t, shot);
        if (i === played.length - 1 && game.id === 'rps') await leaving(t, shot);
        if (played.length === 1 && game.id === 'four-in-a-row') await silent(t, hubPid(hb)!, shot);
      } catch (error) {
        await shot('failed');
        check(game.title, false, error instanceof Error ? error.message.split('\n')[0]! : String(error));
        break;
      }
    }
    pidB = hubPid(hb);
  } catch (error) {
    if (t !== undefined) await pictures('setup')('failed');
    check('setup', false, error instanceof Error ? error.message : String(error));
  } finally {
    await Promise.all([t?.a, t?.b].map((app) => app?.close().catch(() => undefined)));
    check('no process is left', !alive(pidB));
    cleanup(ha);
    cleanup(hb);
  }
  writeResult(`net-lan-engine-${SIZE}.json`, checks);
  process.exit(checks.every((c) => c.ok) ? 0 : 1);
}

/** Tic-Tac-Toe again: a rematch (Bo starts), a pause, a look at Sessions, and giving up. */
async function around(t: Two, shot: (what: string) => Promise<void>): Promise<void> {
  const { a, b } = t;
  await a.key('enter');
  await b.waitFor(says('wants a rematch'), { timeoutMs: WAIT, what: 'the wish for a rematch' });
  await shot('rematch');
  await b.key('enter');
  await both(t, inGame, 'the rematch on screen');
  await sleep(900);
  await press(b, '5');
  await sleep(500);
  await shot('rematch-bo-started');
  await b.key('escape');
  await b.waitFor(says('Give up'), { timeoutMs: WAIT, what: 'the pause menu' });
  await sleep(1200);
  await shot('paused');
  await b.key('escape');
  await sleep(1200);
  await press(a, '1');
  await sleep(500);
  await shot('goes-on');
  // Ada looks at Sessions: the match waits, and comes back.
  await a.key('escape');
  await a.waitFor(says('Give up'), { timeoutMs: WAIT, what: 'the pause menu' });
  await a.key('2');
  await sleep(1500);
  await shot('away');
  await a.key('3');
  await a.waitFor(says('Back to the game'), { timeoutMs: WAIT, what: 'the way back' });
  await sleep(800);
  await shot('way-back');
  await a.key('enter');
  await a.waitFor(inGame, { timeoutMs: WAIT, what: 'the game again' });
  await sleep(1000);
  await b.key('escape');
  await b.waitFor(says('Give up'), { timeoutMs: WAIT, what: 'the pause menu' });
  await sleep(400);
  await b.key('q');
  await b.waitFor(says('Give up this match?'), { timeoutMs: WAIT, what: 'the question' });
  await sleep(ANSWER_MS);
  await b.key('q');
  await both(t, END, 'the end by giving up');
  await sleep(500);
  await shot('gave-up');
  check('pause, away, back, rematch and giving up', true);
  await toLobby(t);
}

/** Four in a Row again: Bo's computer stops answering, comes back, and then stays away. */
async function silent(t: Two, pid: number, shot: (what: string) => Promise<void>): Promise<void> {
  const { a, b } = t;
  await a.key('enter');
  await b.waitFor(says('wants a rematch'), { timeoutMs: WAIT, what: 'the wish for a rematch' });
  await b.key('enter');
  await both(t, inGame, 'the rematch on screen');
  await sleep(900);
  const picture = (what: string): Promise<unknown> => dump(a, `${SIZE}-four-in-a-row-${what}-ada`, true);
  try {
    process.kill(pid, 'SIGSTOP');
    await sleep(6000);
    await picture('silent');
    process.kill(pid, 'SIGCONT');
    await sleep(4000);
    await shot('answers-again');
    await turns(b, a, [['4'], ['4']], 1200);
    await shot('goes-on');
    process.kill(pid, 'SIGSTOP');
    await a.waitFor(END, { timeoutMs: 60_000, what: 'the end by silence' });
    await sleep(500);
    await picture('gone');
  } finally {
    process.kill(pid, 'SIGCONT');
  }
  await sleep(3000);
  await shot('after-gone');
  check('a computer that falls silent, comes back, and stays away', true);
}

/** Rock Paper Scissors again: Bo pauses, then never throws; in the rematch Bo quits the hub. */
async function leaving(t: Two, shot: (what: string) => Promise<void>): Promise<void> {
  const { a, b } = t;
  const rematch = async (): Promise<void> => {
    await a.key('enter');
    await b.waitFor(says('wants a rematch'), { timeoutMs: WAIT, what: 'the wish for a rematch' });
    await b.key('enter');
    await both(t, inGame, 'the rematch on screen');
    await sleep(900);
  };
  await rematch();
  await press(a, 'p');
  await b.key('escape');
  await b.waitFor(says('Give up'), { timeoutMs: WAIT, what: 'the pause menu' });
  await sleep(1200);
  await shot('paused');
  await b.key('escape');
  await sleep(45_000);
  await shot('time');
  await both(t, END, 'the end by time', 40_000);
  await sleep(500);
  await shot('time-up');
  await toLobby(t);
  await rematch();
  await b.key('ctrl+c');
  await b.waitFor(says('You give up the match.'), { timeoutMs: WAIT, what: 'the question before quitting' });
  await sleep(300);
  await shot('quit');
  await clickOn(b, 'Quit', 'Stay');
  await a.waitFor(END, { timeoutMs: 40_000, what: 'the end by leaving' });
  await sleep(500);
  await dump(a, `${SIZE}-rps-left-ada`, true);
  await a.key('enter');
  await a.waitFor(says('Another game'), { timeoutMs: WAIT, what: 'the table without a friend' });
  await sleep(1200);
  await dump(a, `${SIZE}-rps-left-table-ada`, true);
  check('time running out and a friend who quits', true);
}

await main();
