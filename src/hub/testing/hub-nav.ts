/**
 * The way through the hub for everything that drives the real program: the whole-hub scenarios
 * (src/hub/*.harness.test.ts, through hub-harness.ts) and the gates (scripts/gate/*.mts). Open the
 * hub, find a game, play it, leave it, quit. Only what a player sees is used: when a screen changes,
 * this is the file to change. No vitest in here: the gates are plain scripts.
 */

import type { PtySession } from '../../engine/testing/pty.js';
import type { ScreenSnapshot } from '../../engine/testing/screen.js';
import { HUB_GAMES } from '../../games/catalog.js';
import { TRANSITION_MS } from '../../tui/host/transition.js';

/** Between two presses on the questions of the first run: slower than a held key repeats. */
const PRESS_GAP_MS = 200;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The text of a frame, row by row, without its picture cells: words that stand beside each other on a drawn ground read as a row of words. */
export function lineWords(s: ScreenSnapshot): string {
  return s.text().replace(/[▀▄█▌▐░▒▓]/gu, ' ');
}

/**
 * Waits for `pred` on a screen that stands still: a new screen ripples in over the old one
 * (TRANSITION_MS), and until the ripple is over a frame shows parts of both.
 */
export async function settled(app: PtySession, pred: (s: ScreenSnapshot) => boolean, opts: { readonly timeoutMs?: number; readonly what?: string } = {}): Promise<ScreenSnapshot> {
  await app.waitFor(pred, opts);
  await sleep(TRANSITION_MS + 100);
  return app.waitFor(pred, opts);
}

/** Where `text` is on screen, on the first row that also shows every one of `beside` (a menu row, the key row). Waits for it. */
export async function cellOf(app: PtySession, text: string, ...beside: string[]): Promise<{ readonly x: number; readonly y: number }> {
  const on = (s: ScreenSnapshot): number => s.lines.findIndex((l) => l.includes(text) && beside.every((b) => l.includes(b)));
  const s = await app.waitFor((x) => on(x) >= 0, { timeoutMs: 5000, what: `"${text}"${beside.length > 0 ? ` beside ${beside.map((b) => `"${b}"`).join(', ')}` : ''}` });
  const y = on(s);
  // Cells, not UTF-16 units: the rows hold no wide glyph left of the words the tests click.
  return { x: [...s.lines[y]!.slice(0, s.lines[y]!.indexOf(text))].length, y };
}

/** Clicks `text` (see `cellOf`). */
export async function clickText(app: PtySession, text: string, ...beside: string[]): Promise<void> {
  const at = await cellOf(app, text, ...beside);
  await app.click(at.x, at.y);
}

/** What only Home shows, on its key row. */
export const HOME_MARK = 'Next tab';

/** Home is on screen: the tabs on top, and its own keys. */
export function atHome(s: ScreenSnapshot): boolean {
  return s.lines[0]!.includes('Games') && s.contains(HOME_MARK);
}

/** Waits for Home. */
export function waitForHome(app: PtySession, timeoutMs = 30_000): Promise<ScreenSnapshot> {
  return app.waitFor(atHome, { timeoutMs, what: 'Home' });
}

/** What the search shows first: the name and what kind of thing it is. */
export function topHit(s: ScreenSnapshot): { readonly label: string; readonly kind: string } | undefined {
  const width = Math.min(62, s.cols - 4);
  for (const line of s.region({ x: Math.floor((s.cols - width) / 2), y: 0, width, height: s.rows })) {
    // Two spaces before the kind: a name cut short or a sentence behind the search has one.
    const m = /^[^\p{L}\p{N}]*(.+?)\s{2,}(Game|Session|Screen|Theme|Hub)\W*$/u.exec(line);
    // An icon that is a letter (Hangman's Ω) is still in front of the name.
    if (m !== null) return { label: m[1]!.split(/\s{2,}/).at(-1)!, kind: m[2]! };
  }
  return undefined;
}

/**
 * Finds `name` with the search (`/`): the same on every screen and at every size, however Home lays
 * its games out. Resolves once it is the first hit, so that Enter opens it.
 */
export async function find(app: PtySession, name: string, kind: 'Game' | 'Session' | 'Screen' | 'Theme' | 'Hub' = 'Game', timeoutMs = 30_000): Promise<void> {
  await app.key('/');
  await app.waitForText('Find a game, a session, a screen', { timeoutMs });
  await app.type(name);
  await app.waitFor((s) => topHit(s)?.label === name && topHit(s)?.kind === kind, { timeoutMs, what: `${name} found by the search` });
}

/** Finds the game `title` with the search: Enter then plays it. */
export function selectGame(app: PtySession, title: string, timeoutMs = 30_000): Promise<void> {
  return find(app, title, 'Game', timeoutMs);
}

/** Plays the game `title` from any hub screen: `/`, its title, Enter. The caller waits for what the game draws. */
export async function playGame(app: PtySession, title: string, timeoutMs = 30_000): Promise<void> {
  await selectGame(app, title, timeoutMs);
  await app.key('enter');
}

/** The first words of the line that says what a game is: a shelf and a game's page show it as text at every size (their titles are drawn). */
export function taglineOf(title: string): string {
  const info = HUB_GAMES.find((e) => e.info.title === title)?.info;
  if (info === undefined) throw new Error(`no game is called ${title}`);
  return info.tagline.slice(0, 20);
}

/** A shelf is open. */
const onShelf = (s: ScreenSnapshot): boolean => s.lines[0]!.includes('‹Games') && (s.lines.at(-1) ?? '').includes('Favorite');

/**
 * From Home, opens the shelf that holds the game `title` and lights its row, so that its demo runs.
 * It tries the shelves one after the other, so no test has to know which one a game is on.
 */
export async function showInShelf(app: PtySession, title: string, timeoutMs = 10_000): Promise<void> {
  for (let i = 0; i < 16; i++) {
    // The Continue card with one saved game has no shelf: Enter there would resume the game.
    const home = await settled(app, atHome, { timeoutMs, what: 'Home' });
    if (!/\b\d+ (saved )?games?\b/.test(lineWords(home))) {
      await app.key('right');
      continue;
    }
    await app.key('enter');
    const shelf = await settled(app, onShelf, { timeoutMs, what: 'a shelf' });
    // Its row: the title alone, with at most a letter before it (Hangman's icon is an Ω). A toast about a
    // finished run or a banner may name the game too, on a row above.
    const y = lineWords(shelf).split('\n').findIndex((l) => l.includes(title) && l.slice(0, l.indexOf(title)).replace(/[^\p{L}\p{N}]/gu, '').length <= 1 && /^(\s{2}|\s*$)/.test(l.slice(l.indexOf(title) + title.length)));
    if (y >= 0) {
      if (!shelf.contains(taglineOf(title))) await app.click([...shelf.lines[y]!.slice(0, shelf.lines[y]!.indexOf(title))].length, y);
      await app.waitForText(taglineOf(title), { timeoutMs });
      return;
    }
    await app.key('escape');
    await waitForHome(app, timeoutMs);
    await app.key('right');
  }
  throw new Error(`${title} is on no shelf`);
}

/** From Home, opens the page of the game `title`. */
export async function openGamePage(app: PtySession, title: string, timeoutMs = 10_000): Promise<void> {
  await showInShelf(app, title, timeoutMs);
  await app.key('enter');
  await app.waitForText('How to play', { timeoutMs });
}

/**
 * From the egg (the first run, or Hatch it on My Duck) through every question: three taps, the name,
 * the next breed (Mallard), the look and the agents as they are, Look around. The hub is then where it
 * was before: on Home after a first start.
 */
export async function hatchDuck(app: PtySession, name: string): Promise<void> {
  // The questions may take presses less than 120 ms apart for a key held down, and nothing on the
  // screen says when the next one counts: the keys go out at a person's pace.
  let pressedAt = 0;
  const next = async (shows: string, ...keys: string[]): Promise<void> => {
    await app.waitForText(shows, { timeoutMs: 5000 });
    await sleep(Math.max(0, pressedAt + PRESS_GAP_MS - Date.now()));
    await app.key(...keys);
    pressedAt = Date.now();
  };
  await next('Something is tapping from the inside.', 'enter');
  await next('It heard you. Again!', 'enter');
  await next('One more', 'enter');
  await next('Say hello', 'enter');
  await next('Random', 'ctrl+u');
  await app.type(name);
  await next(name, 'enter');
  await next('Pekin', 'right');
  await next('Mallard', 'enter');
  await next('Change it any time in Settings.', 'enter');
  await next('Good duck', 'enter');
  await next('Look around', 'right', 'enter');
  await app.waitFor((s) => !s.contains('Look around'), { timeoutMs: 5000, what: 'the hub after the questions' });
}

/**
 * Starts a match of `title` against Claude from Home: the game's page, Opponent, Claude, once the hub
 * has asked the CLIs how they are. Resolves with the screen that listed the opponents. Only for runs with the fake `claude` of tests/providers on PATH.
 */
export async function playAgainstClaude(app: PtySession, title: string): Promise<ScreenSnapshot> {
  await openGamePage(app, title);
  await clickText(app, 'Opponent');
  const opponents = await settled(app, (s) => s.contains('Codex') && !s.contains('checking'), { timeoutMs: 15_000, what: 'the opponents, checked' });
  await clickText(app, 'Claude');
  await settled(app, (s) => s.contains('Play against Claude') && s.contains('spends tokens'), { timeoutMs: 5000, what: 'what a match against Claude costs' });
  await clickText(app, 'Play against Claude');
  return opponents;
}

/** Waits until `check` holds: for what a run leaves in files, which no frame shows. */
export async function until(check: () => boolean, what: string, timeoutMs = 8000): Promise<void> {
  for (const end = Date.now() + timeoutMs; !check(); await sleep(50)) if (Date.now() > end) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
}

/** A game has the screen: its key row says that Esc pauses. */
export const inGame = (s: ScreenSnapshot): boolean => (s.lines.at(-1) ?? '').includes('Pause') && !atHome(s);

/** Pauses the running game `title`: Esc, and its pause menu is open. */
export async function pauseGame(app: PtySession, title: string, timeoutMs = 5000): Promise<ScreenSnapshot> {
  await app.key('escape');
  return app.waitForText(`PAUSED · ${title}`, { timeoutMs });
}

/**
 * Leaves the running game `title` by its pause menu (which may be open already) for the screen it was
 * started from: `save` is Exit game, which keeps the place; `quit` ends it without a save (a command of
 * the palette).
 */
export async function leaveGame(app: PtySession, title: string, how: 'save' | 'quit' = 'save', timeoutMs = 8000): Promise<void> {
  const menu = `PAUSED · ${title}`;
  if (!(await app.snapshot()).contains(menu)) await pauseGame(app, title, timeoutMs);
  if (how === 'save') await app.key('q');
  else {
    await app.key('ctrl+k');
    await app.waitForText('Find a game, a session, a screen', { timeoutMs });
    await app.raw(`${title} without saving`);
    await app.waitForText(`Exit ${title} without saving`, { timeoutMs });
    await app.key('enter');
  }
  await app.waitFor((s) => !s.contains(menu) && !inGame(s), { timeoutMs, what: `the hub after ${title}` });
}

/**
 * On Home, turns the deck to the Continue card. Its line says `note`: the title of the one saved game,
 * or "3 saved games". False when no card says it.
 */
export async function showContinue(app: PtySession, note: string): Promise<boolean> {
  // Home first has to stand still: the page it came from names the game too, until the ripple is over.
  // The note of a match that has just ended names it as well ("Pond Push: you lost"), and so does the
  // banner of a medal it earned ("Bronze · Pond Push"); neither is the card.
  const says = (x: ScreenSnapshot): boolean => x.lines.some((l) => l.includes(note) && !l.includes(`${note}:`) && !l.includes(`· ${note}`));
  let s = await settled(app, atHome, { timeoutMs: 8000, what: 'Home' });
  for (let i = 0; i < 10 && !says(s); i++) {
    await app.key('left');
    s = await settled(app, atHome, { timeoutMs: 5000, what: 'Home' });
  }
  return says(s);
}

/** The right half of a shelf or a game's page, where the demo plays: two of these differ when it moves. */
export function demoText(s: ScreenSnapshot): string {
  const x = Math.floor(s.cols / 2);
  return JSON.stringify(s.cells.slice(2, s.rows - 5).map((row) => row.slice(x).map((c) => [c.chars, c.fg, c.bg])));
}

/**
 * Quits the hub and waits for it to exit. `q` quits an idle hub at once; from anywhere else (a live
 * game, the pause menu) Ctrl+C asks "Quit Ducky Games?" and a second Ctrl+C confirms.
 */
export async function quitHub(app: PtySession, via: 'q' | 'ctrl+c' = 'ctrl+c'): Promise<void> {
  await app.key(via);
  const s = await app.waitFor((x) => x.contains('Quit Ducky Games?') || app.exit !== undefined, { timeoutMs: 3000 }).catch(() => undefined);
  if (app.exit === undefined && s?.contains('Quit Ducky Games?') === true) await app.key('ctrl+c');
  await app.waitForExit({ timeoutMs: 10_000 });
}
