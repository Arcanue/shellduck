/**
 * The Friends pages as the two LAN gates (net-play.mts, net-lan-ttt.mts) drive them: from Home to a
 * pairing, a table and the start of a match. Not a gate by itself.
 *
 * Words over the pond have the picture between them, and large windows draw titles in pixels. So the
 * gates read the screen with `says` and `words`, in windows small enough to have their titles as text.
 */

import { readTtt, type TttScreen } from '../../src/hub/net/testing/ttt-screen.ts';
import { sleep, type PtySession, type ScreenSnapshot } from './lib.mts';

/** Loopback only, no multicast, and Home at once (no splash, no egg). */
export const LAN_ENV: Readonly<Record<string, string>> = { SUDOCADE_LAN_BIND: '127.0.0.1', SUDOCADE_LAN_DISCOVERY: 'off', SUDOCADE_INTRO: '0' };

/** Longer than the ripple between two pages (`TRANSITION_MS`), on a busy machine too. */
const RIPPLE_MS = 1000;

/** The words on screen as one line, without the pictures. */
export function words(s: ScreenSnapshot): string {
  return s.lines
    .map((l) => l.replace(/[\u2580-\u259f]/gu, ' '))
    .join(' ')
    .replace(/\s+/g, ' ');
}
export const says =
  (...texts: string[]) =>
  (s: ScreenSnapshot): boolean => {
    const all = words(s);
    return texts.every((t) => all.includes(t));
  };

/** Clicks the first `text` on a row that also shows every one of `beside`, once it is there. */
export async function clickOn(app: PtySession, text: string, ...beside: string[]): Promise<void> {
  const row = (s: ScreenSnapshot): number => s.lines.findIndex((l) => l.includes(text) && beside.every((b) => l.includes(b)));
  const snap = await app.waitFor((s) => row(s) >= 0, { timeoutMs: 10_000, what: `"${text}"` });
  const line = snap.lines[row(snap)]!;
  await app.click([...line.slice(0, line.indexOf(text))].length + 1, row(snap));
}

/** From Home to Friends (turned on, nobody added yet); returns this hub's address, from the page about `name`. */
export async function openFriends(app: PtySession, name: string, timeoutMs = 15_000): Promise<string> {
  await app.key('3');
  await app.waitFor(says('You pair once'), { timeoutMs, what: 'Friends on' });
  await clickOn(app, 'You ', name);
  const at = /reach you at (127\.0\.0\.1:\d+)/;
  await app.waitFor((s) => at.test(words(s)), { timeoutMs, what: 'the address' });
  // The page comes in as a ripple: until it has passed, a line can end in the middle of the port.
  await sleep(RIPPLE_MS);
  const you = await app.waitFor((s) => at.test(words(s)), { timeoutMs, what: 'the whole address' });
  await app.key('escape');
  await app.waitFor(says('You pair once'), { timeoutMs, what: 'Friends again' });
  return at.exec(words(you))![1]!;
}

const CODE = /Your friend types ([0-9A-Z]{3}-[0-9A-Z]{3})/;
/** From the first page: Add a friend, Show my code. Returns the code. */
export async function showCode(app: PtySession): Promise<string> {
  await clickOn(app, 'Add a friend');
  await clickOn(app, 'Show my code');
  return codeOn(app);
}
/** The code on the page that shows it; asks for a new one when the last was used up. */
export async function codeOn(app: PtySession): Promise<string> {
  const s = await app.waitFor((x) => CODE.test(words(x)) || x.contains('New code'), { timeoutMs: 10_000, what: 'the code' });
  if (!CODE.test(words(s))) await app.key('enter');
  return CODE.exec(words(await app.waitFor((x) => CODE.test(words(x)), { timeoutMs: 10_000, what: 'the code' })))![1]!;
}

/** From the first page: Add a friend, Type their code, the address. Ends on the field for the code. */
export async function openCodeField(app: PtySession, address: string): Promise<void> {
  await clickOn(app, 'Add a friend');
  await clickOn(app, 'Type their code');
  await clickOn(app, 'Type an address');
  await app.waitFor(says('The address is on their screen'), { timeoutMs: 10_000, what: 'the field for the address' });
  await app.type(address);
  await app.key('enter');
  await app.waitFor(says('Their screen shows it'), { timeoutMs: 10_000, what: 'the field for the code' });
}

/** Both hubs read that they are friends; Done brings each back to the first page, where the other is online. */
export async function befriended(a: PtySession, b: PtySession, timeoutMs = 60_000): Promise<void> {
  await b.waitFor(says('You and Ada are now friends.'), { timeoutMs, what: 'Bo paired' });
  await a.waitFor(says('You and Bo are now friends.'), { timeoutMs, what: 'Ada paired' });
  await a.key('enter');
  await b.key('enter');
  await a.waitFor((s) => s.lines.some((l) => /Bo +online/.test(l)), { timeoutMs, what: 'Bo online' });
  await b.waitFor((s) => s.lines.some((l) => /Ada +online/.test(l)), { timeoutMs, what: 'Ada online' });
}

/** Ada hosts Tic-Tac-Toe (the first game), Bo joins and is ready, Ada starts. */
export async function startTicTacToe(a: PtySession, b: PtySession, timeoutMs = 60_000): Promise<void> {
  await clickOn(a, 'Host a game');
  await a.waitFor(says('Tic-Tac-Toe', 'Free seat'), { timeoutMs, what: 'the table' });
  await b.waitFor((s) => /Ada +hosting/.test(s.text()), { timeoutMs, what: "Ada's table on Bo's screen" });
  await clickOn(b, 'Join a friend');
  await b.waitFor((s) => /Ada +Tic-Tac-Toe · 1 of 2/.test(s.text()), { timeoutMs, what: 'the table to join' });
  await b.key('enter');
  await b.waitFor(says("Ada's table", "I'm ready"), { timeoutMs, what: 'Bo seated' });
  await b.key('enter');
  await b.waitFor(says('Not ready'), { timeoutMs, what: 'Bo ready' });
  await a.waitFor(says('Everybody is ready.'), { timeoutMs, what: 'Start possible' });
  await sleep(300);
  await clickOn(a, 'Start');
}

/** Waits until the match on `app` is as `want` says, and returns it. */
export async function tttUntil(app: PtySession, want: (g: TttScreen) => boolean, what: string, timeoutMs = 60_000): Promise<TttScreen> {
  const ok = (s: ScreenSnapshot): boolean => {
    const g = readTtt(s);
    return g !== undefined && want(g);
  };
  return readTtt(await app.waitFor(ok, { timeoutMs, what }))!;
}

/**
 * Plays `cells` (0-8) in order, `first` moving first with `mark` and the two taking turns: with the
 * digit key for the odd cells, with a click for the others. After every move the player who waits
 * next must see exactly the board these moves make. Returns the board after the last one.
 */
export async function playTtt(first: PtySession, second: PtySession, mark: 'X' | 'O', cells: readonly number[], label: string, from = '.........'): Promise<string> {
  let board = from;
  let [mover, other] = [first, second];
  let mine = mark;
  for (const [i, cell] of cells.entries()) {
    const n = `${label}, move ${i + 1}`;
    // The other screen is in the same game with the same board, waiting (a rematch may reach it later).
    await tttUntil(other, (g) => !g.yourMove && g.board === board, `${n}: ${board} on the screen that waits`);
    const at = (await tttUntil(mover, (g) => g.yourMove, `${n}: the turn`)).middles[cell]!;
    if (cell % 2 === 1) await mover.key(String(cell + 1));
    else await mover.click(at.x, at.y);
    board = board.slice(0, cell) + mine + board.slice(cell + 1);
    await tttUntil(mover, (g) => !g.yourMove && g.board === board, `${n}: ${board} on the screen that moved`);
    [mover, other] = [other, mover];
    mine = mine === 'X' ? 'O' : 'X';
  }
  return board;
}

/** The card at the end of a match, and from it back to the table on both screens. */
export const ENDED = says('Back to the table');
export async function backToTable(a: PtySession, b: PtySession, timeoutMs = 60_000): Promise<void> {
  for (const app of [a, b]) await app.waitFor(ENDED, { timeoutMs, what: 'the end card' });
  await sleep(300);
  for (const app of [a, b]) await app.key('enter');
  for (const app of [a, b]) await app.waitFor(says('Rematch'), { timeoutMs, what: 'the table after the match' });
  await sleep(RIPPLE_MS);
}

/** Both ask for a rematch at the table. */
export async function rematch(a: PtySession, b: PtySession, timeoutMs = 60_000): Promise<void> {
  await a.key('enter');
  await b.waitFor(says('wants a rematch'), { timeoutMs, what: 'the wish for a rematch' });
  await b.key('enter');
}

/** Ctrl+C twice, or once and the button when a match would be given up. */
export async function quitHub(app: PtySession, timeoutMs = 30_000): Promise<void> {
  await app.key('ctrl+c');
  await app.waitForText('Quit Sudocade?', { timeoutMs: 10_000 });
  await app.key('ctrl+c');
  await app.waitForExit({ timeoutMs });
}
