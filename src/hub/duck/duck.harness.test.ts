// The duck in the whole hub (`sudocade hub` from source) in the harness pty, with a temporary HOME and
// Sudocade home: the egg on My Duck hatches, a real game of Snake earns XP, enough of it levels the duck
// up with the banner and another duck at a stage boundary, and all of it is there after the hub
// restarts. A run of Snake played by keys alone, from its ready card to its game over. Then Continue
// (save, switch, restart, an outdated save), Prompt Return and the 0.2 home coming along. The very
// first start (splash and egg) is scripts/gate/first-run.mts. Windows are faked: nothing outside the
// pty is touched. Skipped when there is no pty (no python3).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ptySupported } from '../../engine/testing/paths.js';
import type { PtySession } from '../../engine/testing/pty.js';
import type { ScreenSnapshot } from '../../engine/testing/screen.js';
import { SNAKE_META } from '../../games/snake/meta.js';
import { MEDAL_XP } from '../achievements/index.js';
import { sudocadePaths, SETTINGS_VERSION } from '../contracts/index.js';
import { createAtomicWriter, ensureHome } from '../home/index.js';
import { openDuckStore } from '../store/index.js';
import { clickText, expectCleanExit, hatchDuck, makeHubHome, openGamePage, playGame, quitHub, seedClaudeSession, settled, shot, showContinue, startSudocade, topHit, until, waitForHome, lineWords, type HubHome } from '../testing/hub-harness.js';
import { hatch, type DuckFile } from './model.js';
import { COIN_AWARDS, xpAtLevel } from './rules.js';
import { shopItem } from './shop.js';
import { pilotSnake } from './testing/snake-pilot.js';

let homes: HubHome[] = [];
afterEach(() => {
  for (const h of homes) h.cleanup();
  homes = [];
});
const home = (): HubHome => {
  const h = makeHubHome();
  homes.push(h);
  return h;
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** What the test reads of the duck file on disk (store/duck.json: the fields beside the version). */
type DuckOnDisk = Pick<DuckFile, 'duck' | 'xp' | 'coins' | 'cosmetics' | 'games' | 'tally' | 'celebrated' | 'zen' | 'imports'> & { readonly v: number };

/** The duck file of a home, as the hub left it on disk. */
function duckOnDisk(h: HubHome): DuckOnDisk {
  return JSON.parse(readFileSync(join(h.sudocade, 'store', 'duck.json'), 'utf8')) as DuckOnDisk;
}

/** Waits until the duck file on disk satisfies `check` (the store writes a moment after a change). */
async function untilDuck(h: HubHome, check: (file: DuckOnDisk) => boolean, what: string): Promise<DuckOnDisk> {
  let last: DuckOnDisk | undefined;
  for (let i = 0; i < 100; i++) {
    try {
      last = duckOnDisk(h);
      if (check(last)) return last;
    } catch {
      // Not written yet.
    }
    await sleep(50);
  }
  throw new Error(`duck.json never showed ${what}; last: ${JSON.stringify(last)}`);
}

/** Writes a duck file into a home with the hub's own store code (no hub is running on it). */
async function seedDuck(h: HubHome, change: (file: DuckFile) => DuckFile): Promise<void> {
  const paths = sudocadePaths({ env: h.env, platform: process.platform, homedir: h.dir });
  const uid = process.getuid?.();
  await ensureHome(paths, { platform: process.platform, ...(uid !== undefined ? { uid } : {}) });
  const store = await openDuckStore({ paths, writer: createAtomicWriter(), now: Date.now, debounceMs: 0 });
  store.update(change);
  await store.close();
}

/** How often `gameId` was played, as the hub's library has it on disk. */
function playsOf(h: HubHome, gameId: string): number | undefined {
  return (JSON.parse(readFileSync(join(h.sudocade, 'store', 'library.json'), 'utf8')) as { stats: Record<string, { plays: number }> }).stats[gameId]?.plays;
}

/** Opens My Duck (4) and waits for its level and what is left of it; `about` is the duck's breed and stage. (Trophy banners lie over that line for a few seconds each.) */
async function openDuck(app: PtySession, level: number, toGo: number, about: string): Promise<ScreenSnapshot> {
  await app.key('4');
  return settled(app, (s) => new RegExp(`Level ${level}\\b.*\\b${toGo} XP to go`).test(lineWords(s)) && s.contains(about), { timeoutMs: 20_000, what: `My Duck at level ${level} with ${toGo} to go, ${about}` });
}

/** Whether the words of `sentence` are on screen in reading order (a toast in a narrow column wraps between other columns). */
function saysInOrder(screen: string, sentence: string): boolean {
  let at = 0;
  for (const word of sentence.split(' ')) {
    const found = screen.indexOf(word, at);
    if (found < 0) return false;
    at = found + word.length;
  }
  return true;
}

const SNAKE_SAVE = (h: HubHome): string => join(h.sudocade, 'saves', 'snake.json');

/**
 * Ends one run of the real Snake with a score above 0, from Home, at any size and in colour:
 * start, Exit game, continue, eat, crash into the hedge.
 *
 * This is the short way to a result for the scenarios about what a result does to the duck: the run
 * is saved once (the hub's own Exit game), the test moves the apple of that save onto the two
 * cells ahead of the snake's head, and the hub continues the run; the real Snake module eats,
 * scores, runs on into the hedge and ends. It is one run, saved and continued once: one play.
 * The run that is played by keys alone, with no save touched, is the scenario further down
 * (testing/snake-pilot.ts steers it).
 */
async function finishSnakeRun(app: PtySession, h: HubHome): Promise<ScreenSnapshot> {
  await playGame(app, 'Snake');
  await app.waitForText('READY?', { timeoutMs: 10_000 });
  await app.key('right');
  await app.waitFor((s) => !s.contains('READY?'), { timeoutMs: 3000, what: 'snake running' });
  // A few cells of play (and the shell takes a second launch of the same game within half a second for a double click).
  await sleep(600);
  await app.key('escape');
  await app.waitForText('PAUSED · Snake', { timeoutMs: 3000 });
  await app.key('s');
  await waitForHome(app, 5000);
  await until(() => existsSync(SNAKE_SAVE(h)), 'the save');
  const save = JSON.parse(readFileSync(SNAKE_SAVE(h), 'utf8')) as { data: { rules: { snake: [number, number][]; dir: 'up' | 'down' | 'left' | 'right'; apple: [number, number] | null } } };
  const rules = save.data.rules;
  const [hx, hy] = rules.snake[0]!;
  const step = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[rules.dir] as [number, number];
  rules.apple = [hx + 2 * step[0], hy + 2 * step[1]];
  writeFileSync(SNAKE_SAVE(h), JSON.stringify(save));
  // Continue: the run comes back paused; Esc resumes it.
  await playGame(app, 'Snake');
  await app.waitForText('PAUSED · Snake', { timeoutMs: 10_000 });
  await app.key('escape');
  return app.waitForText('GAME OVER', { timeoutMs: 20_000 });
}

/** From a game that ended: back to Home, where it was started (a banner may lie over the top of it). */
async function backToHub(app: PtySession, title: string): Promise<void> {
  await app.key('escape');
  await app.waitForText(`PAUSED · ${title}`, { timeoutMs: 3000 });
  await app.key('q');
  await app.waitFor((s) => s.lines.at(-1)!.includes('Search') && !s.contains(`PAUSED · ${title}`), { timeoutMs: 5000, what: 'back on Home' });
}

describe.skipIf(!ptySupported())('the duck in the hub under the harness', () => {
  it('the egg on My Duck hatches, a real game of Snake earns XP, and it is all there after a restart', async () => {
    const h = home();
    const first = await startSudocade(h, ['hub'], { cols: 120, rows: 40 });
    try {
      await waitForHome(first);
      await first.key('4');
      await first.waitForText('Hatch it', { timeoutMs: 5000 });
      await shot(first, 'duck-egg-120x40');
      await first.key('enter');
      await hatchDuck(first, 'Waddles');
      const onDisk = await untilDuck(h, (f) => f.duck?.name === 'Waddles', 'the hatched duck');
      expect(onDisk.duck?.breed).toBe('mallard');
      // Hatching is a bronze achievement.
      expect(onDisk.xp).toBe(MEDAL_XP.bronze);
      await openDuck(first, 1, 50, 'Mallard · Duckling');
      await shot(first, 'duck-hatched-120x40');

      // A real game of Snake, played to its end with a score: XP, said in the result toast.
      await first.key('1');
      await waitForHome(first, 3000);
      const over = await finishSnakeRun(first, h);
      await shot(first, 'duck-snake-over-120x40');
      expect(over.contains('GAME OVER')).toBe(true);
      await backToHub(first, 'Snake');
      // The first score is a personal best: 40 XP.
      const earned = await untilDuck(h, (f) => f.xp === 50, '40 XP on top of the hatching');
      expect(earned.games.snake).toMatchObject({ finishes: 1, bests: 1, xp: 40 });
      // The run counts once, though it was launched twice (started, then continued from its save).
      await until(() => playsOf(h, 'snake') === 1, 'one play in the library');
      await openDuck(first, 1, 10, 'Mallard · Duckling');
      await shot(first, 'duck-after-snake-120x40');
      await clickText(first, 'Numbers');
      const numbers = await first.waitForText('game played', { timeoutMs: 5000 });
      expect(numbers.contains('games played'), 'one game, not two').toBe(false);
      await shot(first, 'duck-numbers-after-snake-120x40');
      // The page of the game has its best.
      await first.key('1');
      await openGamePage(first, 'Snake');
      // (Now and then the next apple lies in the way of the snake's last steps.)
      await first.waitForText(/Best +\d0\b/, { timeoutMs: 3000 });
      await quitHub(first, 'q');
      expectCleanExit(first);
    } finally {
      await first.close();
    }

    // The hub restarts: the same duck, the same numbers.
    const second = await startSudocade(h, ['hub', '--section', 'profile'], { cols: 80, rows: 24 });
    try {
      const same = (s: ScreenSnapshot): boolean => /Level 1\b.*\b10 XP to go/.test(lineWords(s)) && s.contains('Mallard · Duckling');
      const again = await second.waitFor(same, { timeoutMs: 30_000, what: 'the duck after a restart' });
      for (const line of again.lines) expect([...line].length).toBeLessThanOrEqual(80);
      await shot(second, 'duck-restart-80x24');
      await second.resize(200, 60);
      await settled(second, (s) => s.cols === 200 && same(s), { timeoutMs: 5000, what: 'My Duck at 200×60' });
      await shot(second, 'duck-restart-200x60');
      // Its name is drawn on this page; the field that changes it has it as text.
      await clickText(second, 'Name');
      await second.waitForText('Waddles', { timeoutMs: 5000 });
      await quitHub(second);
      expectCleanExit(second);
    } finally {
      await second.close();
    }
    // Nothing was written outside the Sudocade home (HOME holds it, the fake runner's log and nothing else).
    expect(readdirSync(h.dir).sort()).toEqual(['d', 'runs.ndjson']);
  }, 240_000);

  // Acceptance: enough play levels the duck up with the banner, and the duck is another one at a
  // stage boundary. It starts 20 XP short of level 5 (where the Fledgling stage begins); one real
  // Snake run with a score takes it over. At 120×40 nothing moves (reduceMotion), so that the
  // pictures of the duck can be held against each other.
  for (const [cols, rows, still] of [
    [80, 24, false],
    [120, 40, true],
    [200, 60, false],
  ] as const) {
    it(`a Snake run takes the duck over level 5: the banner, the Fledgling, and both after a restart (${cols}×${rows}${still ? ', animations off' : ''})`, async () => {
      const h = home();
      await seedDuck(h, (f) => hatch({ ...f, xp: xpAtLevel(5) - 20 }, 'Pip', 'mallard', Date.now()));
      if (still) writeFileSync(join(h.sudocade, 'config.json'), JSON.stringify({ v: SETTINGS_VERSION, reduceMotion: true }));
      /** The middle of the page, where the duck stands: every cell with its colours. */
      const picture = (s: ScreenSnapshot): string => JSON.stringify(s.cells.slice(7, rows - 9).map((row) => row.slice(cols / 2 - 16, cols / 2 + 16).map((c) => [c.chars, c.fg, c.bg])));
      const BANNER = 'Pip is level 5';
      // The recording sink: the level-up must be heard as well as seen (built-in music, no pack).
      const audioLog = join(h.dir, 'audio.ndjson');
      const played = (): string[] =>
        existsSync(audioLog)
          ? readFileSync(audioLog, 'utf8')
              .split('\n')
              .filter((l) => l.trim() !== '')
              .map((l) => JSON.parse(l) as { t: string; clip?: string })
              .filter((l) => l.t === 'play')
              .map((l) => String(l.clip))
          : [];
      let fledgling = '';
      const first = await startSudocade(h, ['hub'], { cols, rows, env: { SUDOCADE_FAKE_AUDIO: audioLog, SUDOCADE_MUSIC_DIR: 'none' } });
      try {
        await waitForHome(first);
        const duckling = picture(await openDuck(first, 4, 20, 'Mallard · Duckling'));
        await shot(first, `duck-level4-${cols}x${rows}`);
        await first.key('1');
        await waitForHome(first, 3000);
        await finishSnakeRun(first, h);
        // Still in the game: the banner waits for a hub screen.
        expect((await first.snapshot()).contains(BANNER)).toBe(false);
        await backToHub(first, 'Snake');
        // The banner drops in from the top: its second line comes last.
        const up = await first.waitFor((s) => s.contains(BANNER) && s.contains('Now a Fledgling'), { timeoutMs: 5000, what: 'the whole level-up banner' });
        await shot(first, `duck-level-up-${cols}x${rows}`);
        expect(up.lines.filter((l) => l.includes(BANNER))).toHaveLength(1);
        for (const line of up.lines) expect([...line].length).toBeLessThanOrEqual(cols);
        // With the banner, the level-up jingle (full sound and music on), once.
        await until(() => played().includes('jingle:levelup'), 'the level-up jingle');
        expect(played().filter((c) => c === 'jingle:levelup'), 'the level-up jingle reached the sink').toHaveLength(1);
        // The banner goes by itself, and the level it showed is recorded.
        await first.waitFor((s) => !s.contains(BANNER), { timeoutMs: 12_000, what: 'the banner gone' });
        const saved = await untilDuck(h, (f) => f.celebrated === 5, 'level 5 celebrated');
        // Level 5 is a bronze achievement of its own.
        expect(saved.xp).toBe(xpAtLevel(5) + 20 + MEDAL_XP.bronze);
        expect(saved.games.snake).toMatchObject({ bests: 1, xp: 40 });
        // What the run earned comes up once the banner has gone: here it would lie over the duck.
        await first.waitFor((s) => saysInOrder(s.text(), '+40 XP'), { timeoutMs: 5000, what: 'the earnings, after the banner' });
        await first.waitFor((s) => !saysInOrder(s.text(), '+40 XP'), { timeoutMs: 15_000, what: 'the earnings gone' });
        fledgling = picture(await openDuck(first, 5, 190, 'Mallard · Fledgling'));
        expect(fledgling, 'the duck is another picture').not.toBe(duckling);
        await quitHub(first, 'q');
        expectCleanExit(first);
      } finally {
        await first.close();
      }
      const second = await startSudocade(h, ['hub'], { cols, rows });
      try {
        await waitForHome(second);
        // The banner was seen: it does not come back.
        await sleep(800);
        expect((await second.snapshot()).contains(BANNER)).toBe(false);
        const again = picture(await openDuck(second, 5, 190, 'Mallard · Fledgling'));
        if (still) expect(again === fledgling, 'the same duck as before the restart').toBe(true);
        await shot(second, `duck-level5-${cols}x${rows}`);
        await quitHub(second, 'q');
        expectCleanExit(second);
      } finally {
        await second.close();
      }
    }, 240_000);
  }

  // A whole run of the real Snake by keys alone: from the ready card to the game-over card nothing
  // reaches the game but arrow keys, and no save is written, read or changed. The pilot reads the
  // garden off the screen as a player would and steers the snake to its apple; the snake then runs
  // on into the hedge. Without colour the garden is drawn in plain marks, which is what the pilot
  // reads (testing/snake-pilot.ts; its plan is tested against late keys in snake-pilot.test.ts).
  for (const [cols, rows] of [
    [120, 40],
    [80, 24],
  ] as const) {
    it(`a Snake run played by keys alone, from READY? to GAME OVER, books its score, its play and its XP (${cols}×${rows})`, async () => {
      const h = home();
      await seedDuck(h, (f) => hatch(f, 'Pip', 'mallard', Date.now()));
      const saves = join(h.sudocade, 'saves');
      const noSaves = (): boolean => !existsSync(saves) || readdirSync(saves).length === 0;
      const app = await startSudocade(h, ['hub'], { cols, rows, env: { NO_COLOR: '1' } });
      try {
        await waitForHome(app);
        await playGame(app, 'Snake');
        await app.waitForText('READY?', { timeoutMs: 10_000 });
        await shot(app, `snake-by-keys-ready-${cols}x${rows}`);
        const run = await pilotSnake(app);
        // The card may count up to the score.
        const over = await app.waitFor((s) => s.contains('GAME OVER') && s.contains(`Score ${run.score}`), { timeoutMs: 5000, what: `the game-over card with Score ${run.score}` });
        await shot(app, `snake-by-keys-over-${cols}x${rows}`);
        // It ate (10 points an apple on level 1) and then ran into the hedge.
        expect(run.score).toBeGreaterThanOrEqual(10);
        // It was steered there, unless the apple lay straight ahead.
        expect(run.keys > 0 || run.straight, `${run.keys} turns`).toBe(true);
        expect(over.contains('Ran into the hedge')).toBe(true);
        // Keys were all the game got: nothing was saved on the way.
        expect(noSaves()).toBe(true);
        await backToHub(app, 'Snake');
        // The hub booked it: a first score is a personal best, 40 XP. (A run that ended on the hedge
        // before its apple, when the machine stalled, is a finished run too: it earns nothing.)
        const earned = await untilDuck(h, (f) => f.xp === 40, '40 XP');
        expect(earned.games.snake).toMatchObject({ finishes: run.runs, bests: 1, xp: 40 });
        await until(() => playsOf(h, 'snake') === run.runs, `${run.runs} in the library`);
        await shot(app, `snake-by-keys-home-${cols}x${rows}`);
        await openGamePage(app, 'Snake');
        await app.waitForText(new RegExp(`Best +${run.score}\\b`), { timeoutMs: 5000 });
        await openDuck(app, 1, 20, 'Mallard · Duckling');
        await clickText(app, 'Numbers');
        await app.waitForText(run.runs === 1 ? 'game played' : 'games played', { timeoutMs: 5000 });
        await shot(app, `snake-by-keys-numbers-${cols}x${rows}`);
        expect(noSaves()).toBe(true);
        await quitHub(app, 'q');
        expectCleanExit(app);
      } finally {
        await app.close();
      }
    }, 240_000);
  }

  it('a game of Snake brings coins, the shop takes them for a hat, and the duck still wears it after a restart', async () => {
    const h = home();
    // The party hat costs 15: five coins are not enough, the game brings the rest.
    await seedDuck(h, (f) => ({ ...hatch(f, 'Pip', 'pekin', Date.now()), coins: 5 }));
    const first = await startSudocade(h, ['hub'], { cols: 120, rows: 40 });
    let left = 0;
    try {
      await waitForHome(first);
      await finishSnakeRun(first, h);
      await backToHub(first, 'Snake');
      // The first score is a personal best; the result says what it brought.
      await first.waitFor((s) => saysInOrder(s.text(), `+${COIN_AWARDS.best} coins`), { timeoutMs: 8000, what: 'the coins of the run in its result' });
      await shot(first, 'shop-coins-earned-120x40');
      const earned = await untilDuck(h, (f) => (f.coins ?? 0) >= 5 + COIN_AWARDS.best && f.games.snake !== undefined, 'the coins of the run');
      left = earned.coins! - shopItem('party-hat')!.price;
      await first.key('4');
      await first.waitForText('Numbers', { timeoutMs: 5000 });
      await clickText(first, 'Shop');
      await first.waitForText('Party hat', { timeoutMs: 5000 });
      await first.key('enter');
      await first.waitForText('Wearing it', { timeoutMs: 5000 });
      await shot(first, 'shop-bought-120x40');
      const bought = await untilDuck(h, (f) => f.cosmetics.equipped.head === 'party-hat', 'the hat');
      expect(bought.coins).toBe(left);
      expect(bought.cosmetics.owned).toEqual(['party-hat']);
      await quitHub(first);
      expectCleanExit(first);
    } finally {
      await first.close();
    }

    const second = await startSudocade(h, ['hub', '--section', 'profile'], { cols: 80, rows: 24 });
    try {
      await second.waitFor((s) => new RegExp(`\\b${left} coins?\\b`).test(lineWords(s)), { timeoutMs: 30_000, what: `My Duck with ${left} coins` });
      await clickText(second, 'Shop');
      await second.waitForText('Wearing it', { timeoutMs: 5000 });
      await shot(second, 'shop-restart-80x24');
      // Off again, and it is still owned.
      await second.key('enter');
      await second.waitForText('Yours', { timeoutMs: 5000 });
      const off = await untilDuck(h, (f) => f.cosmetics.equipped.head === undefined, 'a bare head');
      expect(off.cosmetics.owned).toEqual(['party-hat']);
      expect(off.coins).toBe(left);
      await quitHub(second);
      expectCleanExit(second);
    } finally {
      await second.close();
    }
  }, 120_000);

  // Acceptance: Continue. Save and return, switch games from the pause menu and from the search
  // (each saves the run that was on), continue each one, restart the hub, continue again;
  // a save from another version of a game is set aside with a message, and a second one of the same
  // game is set aside beside the first (neither is deleted or replaced).
  it('Continue: save and return, switch games, continue each, restart, continue again; outdated saves are set aside, each kept', async () => {
    const h = home();
    const saves = join(h.sudocade, 'saves');
    const saved = (): string[] => (existsSync(saves) ? readdirSync(saves).sort() : []);
    const untilSaved = async (want: readonly string[], what: string): Promise<void> => {
      for (let i = 0; i < 100 && JSON.stringify(saved()) !== JSON.stringify(want); i++) await sleep(50);
      expect(saved(), what).toEqual(want);
    };
    const first = await startSudocade(h, ['hub'], { cols: 120, rows: 40 });
    try {
      await waitForHome(first);
      // Snake: a few cells, then Exit game.
      await playGame(first, 'Snake');
      await first.waitForText('READY?', { timeoutMs: 10_000 });
      await first.key('right');
      await first.waitFor((s) => !s.contains('READY?'), { timeoutMs: 3000, what: 'snake running' });
      await sleep(600);
      await first.key('escape');
      await first.waitForText('PAUSED · Snake', { timeoutMs: 3000 });
      await first.key('s');
      expect(await showContinue(first, 'Snake'), 'Continue on Home').toBe(true);
      await untilSaved(['snake.json'], 'the Snake save');
      const snakeFrame = (JSON.parse(readFileSync(join(saves, 'snake.json'), 'utf8')) as { frame: number }).frame;
      expect(snakeFrame).toBeGreaterThan(0);

      // Cloud Hopper: start flying, then switch to the last game from the pause menu (Tab).
      await playGame(first, 'Cloud Hopper');
      await first.waitForText('GET READY', { timeoutMs: 10_000 });
      await first.key('space');
      await first.key('escape');
      await first.waitForText('PAUSED · Cloud Hopper', { timeoutMs: 3000 });
      // Options, the row above Exit game, has the last game.
      await first.key('up', 'up', 'enter');
      await first.waitForText('Play Snake', { timeoutMs: 3000 });
      await shot(first, 'continue-pause-menu-switch-120x40');
      await first.key('tab');
      // Snake comes back where it was (paused, as every continued run), and Cloud Hopper's run is kept.
      await first.waitForText('PAUSED · Snake', { timeoutMs: 10_000 });
      await untilSaved(['cloud-hopper.json'], 'the Cloud Hopper run saved by the switch (the Snake save is in play)');

      // From the hub, with Snake paused behind it: the search starts Tic-Tac-Toe, and Snake's run is saved.
      await first.key('2');
      await first.waitFor((s) => /Snake paused|▶ Snake/.test(s.lines[0]!), { timeoutMs: 3000, what: 'the hub over the paused game' });
      await first.key('ctrl+k');
      // The search knows a game is on: it offers to resume, save or quit it, and every other game.
      const palette = await first.waitForText('Exit Snake', { timeoutMs: 5000 });
      expect(palette.contains('Resume Snake')).toBe(true);
      await first.type('play tic');
      await first.waitFor((s) => topHit(s)?.label === 'Tic-Tac-Toe', { timeoutMs: 3000, what: 'Tic-Tac-Toe first in the search' });
      await shot(first, 'continue-search-switch-120x40');
      await first.key('enter');
      await first.waitFor((s) => s.lines.at(-1)!.includes('Tic-Tac-Toe') && s.lines.at(-1)!.includes('Pause'), { timeoutMs: 10_000, what: 'Tic-Tac-Toe on screen' });
      await untilSaved(['cloud-hopper.json', 'snake.json'], 'the Snake run saved by the switch from the search');
      // A move, then Exit game: three runs wait on Continue.
      await first.key('5');
      await sleep(300);
      await first.key('escape');
      await first.waitForText('PAUSED · Tic-Tac-Toe', { timeoutMs: 3000 });
      await first.key('s');
      await first.waitFor((s) => s.contains('Nobody is working') && !s.contains('PAUSED'), { timeoutMs: 5000, what: 'back in the hub, on Sessions' });
      await first.key('1');
      expect(await showContinue(first, '3 saved games'), 'Continue on Home').toBe(true);
      await first.key('enter');
      await first.waitFor((s) => ['Tic-Tac-Toe', 'Snake', 'Cloud Hopper'].every((t) => s.contains(t)), { timeoutMs: 5000, what: 'three runs on the Continue shelf' });
      await untilSaved(['cloud-hopper.json', 'snake.json', 'tic-tac-toe.json'], 'three saves');
      await shot(first, 'continue-shelf-three-120x40');
      await quitHub(first, 'q');
      expectCleanExit(first);
    } finally {
      await first.close();
    }

    // The hub restarts: the shelf is as it was, and each run continues.
    const second = await startSudocade(h, ['hub'], { cols: 80, rows: 24 });
    try {
      // Continue is the first card, and Home opens on it.
      await waitForHome(second);
      await second.waitForText('3 saved games', { timeoutMs: 1000 });
      await shot(second, 'continue-shelf-restart-80x24');
      for (const title of ['Snake', 'Cloud Hopper']) {
        await playGame(second, title);
        // A real-time run comes back paused; Exit game keeps it for the next time.
        await second.waitForText(`PAUSED · ${title}`, { timeoutMs: 10_000 });
        await second.key('s');
        await waitForHome(second, 5000);
      }
      await untilSaved(['cloud-hopper.json', 'snake.json', 'tic-tac-toe.json'], 'still three saves');
      // Tic-Tac-Toe comes back with the move that was made.
      await playGame(second, 'Tic-Tac-Toe');
      await second.waitFor((s) => s.lines.at(-1)!.includes('Tic-Tac-Toe') && s.lines.at(-1)!.includes('Pause'), { timeoutMs: 10_000, what: 'Tic-Tac-Toe continued' });
      await shot(second, 'continue-tic-tac-toe-80x24');
      await second.key('escape');
      await second.waitForText('PAUSED · Tic-Tac-Toe', { timeoutMs: 3000 });
      await second.key('s');
      await waitForHome(second, 5000);
      await untilSaved(['cloud-hopper.json', 'snake.json', 'tic-tac-toe.json'], 'three saves again');

      // An outdated save: the Snake run is rewritten as one from another version of the game.
      const file = join(saves, 'snake.json');
      const old = JSON.parse(readFileSync(file, 'utf8')) as { saveVersion: number };
      expect(old.saveVersion).toBe(SNAKE_META.saveVersion);
      writeFileSync(file, JSON.stringify({ ...old, saveVersion: SNAKE_META.saveVersion + 1 }));
      await playGame(second, 'Snake');
      // A fresh run, not a crash; the message waits until the player pauses (toasts are held while playing).
      await second.waitForText('READY?', { timeoutMs: 10_000 });
      await second.key('escape');
      await second.waitForText('PAUSED · Snake', { timeoutMs: 3000 });
      // The message wraps: its words are read in order.
      await second.waitFor((s) => saysInOrder(lineWords(s), 'Snake: your saved run is from an older version and was set aside'), { timeoutMs: 5000, what: 'the message about the outdated save' });
      await shot(second, 'continue-outdated-save-80x24');
      // Set aside, never deleted.
      await untilSaved(['cloud-hopper.json', 'snake.outdated.json', 'tic-tac-toe.json'], 'the outdated save set aside');

      // A second outdated save of the same game: the one set aside before stays as it is, and the
      // later one is kept beside it under a name with the time in it.
      const firstAside = readFileSync(join(saves, 'snake.outdated.json'), 'utf8');
      // The fresh run is played a few cells (a run still on its ready card has nothing to save), then saved.
      await second.key('escape');
      await second.waitFor((s) => s.contains('READY?') && !s.contains('PAUSED · Snake'), { timeoutMs: 3000, what: 'the fresh run on its ready card' });
      await second.key('right');
      await second.waitFor((s) => !s.contains('READY?'), { timeoutMs: 3000, what: 'snake running' });
      await sleep(600);
      await second.key('escape');
      await second.waitForText('PAUSED · Snake', { timeoutMs: 3000 });
      await second.key('s');
      await waitForHome(second, 5000);
      await untilSaved(['cloud-hopper.json', 'snake.json', 'snake.outdated.json', 'tic-tac-toe.json'], 'the fresh run saved beside the save set aside');
      const fresh = JSON.parse(readFileSync(file, 'utf8')) as { saveVersion: number };
      writeFileSync(file, JSON.stringify({ ...fresh, saveVersion: SNAKE_META.saveVersion + 2 }));
      await playGame(second, 'Snake');
      await second.waitForText('READY?', { timeoutMs: 10_000 });
      const STAMPED = /^snake\.outdated-\d{4}-\d{2}-\d{2}T\d{6}Z\.json$/;
      for (let i = 0; i < 100 && !saved().some((n) => STAMPED.test(n)); i++) await sleep(50);
      const later = saved().filter((n) => STAMPED.test(n));
      expect(later, `saves: ${saved().join(', ')}`).toHaveLength(1);
      expect(saved()).toEqual(['cloud-hopper.json', later[0], 'snake.outdated.json', 'tic-tac-toe.json']);
      expect(readFileSync(join(saves, 'snake.outdated.json'), 'utf8')).toBe(firstAside);
      expect((JSON.parse(firstAside) as { saveVersion: number }).saveVersion).toBe(SNAKE_META.saveVersion + 1);
      expect((JSON.parse(readFileSync(join(saves, later[0]!), 'utf8')) as { saveVersion: number }).saveVersion).toBe(SNAKE_META.saveVersion + 2);
      await quitHub(second);
      expectCleanExit(second);
    } finally {
      await second.close();
    }
  }, 300_000);

  // Acceptance: Prompt Return pays its 5 XP once per alert.
  it('a prompt jump back to a session that needs you pays 5 XP once per alert', async () => {
    const h = home();
    await seedDuck(h, (f) => hatch(f, 'Pip', 'pekin', Date.now()));
    seedClaudeSession(h, 'web-1', { state: 'working', cwd: '/work/web-app', title: 'Fix login', sinceAgoMs: 30_000 });
    const app = await startSudocade(h, ['hub'], { cols: 120, rows: 40 });
    /** The bar on top says who waits. */
    const needs = (s: ScreenSnapshot): boolean => s.lines[0]!.includes('web-app needs you');
    try {
      await app.waitFor((s) => s.lines[0]!.includes('1 working'), { timeoutMs: 30_000, what: 'the hub with a working session' });
      seedClaudeSession(h, 'web-1', { state: 'needs-input', cwd: '/work/web-app', title: 'Fix login', waitingFor: 'Which branch?' });
      await app.waitFor(needs, { timeoutMs: 10_000, what: 'the bar saying who needs you' });
      // The alert says what for.
      await app.waitForText('Which branch?', { timeoutMs: 3000 });
      await shot(app, 'duck-needs-you-120x40');
      // J jumps to it (fake windows) inside the minute: a Prompt Return.
      await app.key('J');
      const paid = await untilDuck(h, (f) => f.tally.promptReturns === 1, 'one Prompt Return');
      // The first Prompt Return is a bronze achievement.
      expect(paid.xp).toBe(5 + MEDAL_XP.bronze);
      expect(paid.tally.returns).toBe(5);
      await app.waitForText('Prompt Return', { timeoutMs: 5000 });
      await shot(app, 'duck-prompt-return-120x40');
      // A second jump to the same alert pays nothing more.
      await app.key('J');
      await sleep(1200);
      expect(duckOnDisk(h)).toMatchObject({ xp: 5 + MEDAL_XP.bronze, tally: { promptReturns: 1, returns: 5 } });
      // The session finishes: nobody waits any more.
      seedClaudeSession(h, 'web-1', { state: 'done', cwd: '/work/web-app', title: 'Fix login' });
      await app.waitFor((s) => !needs(s), { timeoutMs: 10_000, what: 'the bar quiet again' });
      // A new alert of the same session is a new chance.
      seedClaudeSession(h, 'web-1', { state: 'needs-input', cwd: '/work/web-app', title: 'Fix login', waitingFor: 'Deploy now?' });
      await app.waitFor(needs, { timeoutMs: 10_000, what: 'the second alert' });
      await app.key('J');
      const again = await untilDuck(h, (f) => f.tally.promptReturns === 2, 'a second Prompt Return for the new alert');
      expect(again.xp).toBe(10 + MEDAL_XP.bronze);
      await openDuck(app, 1, 40, 'Pekin · Duckling');
      await clickText(app, 'Numbers');
      await app.waitForText('quick returns to work', { timeoutMs: 5000 });
      await shot(app, 'duck-numbers-returns-120x40');
      await quitHub(app, 'q');
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 180_000);

  // A duck file from a newer build is used but never rewritten, so this hub could never record that
  // a level-up banner was seen: it shows none for the levels the file came with, on any start.
  it('a duck file from a newer build shows its duck with no level-up banner on any start, and is left as it was', async () => {
    const h = home();
    await seedDuck(h, (f) => f);
    const file = join(h.sudocade, 'store', 'duck.json');
    // 500 XP is level 5 (a Fledgling); the file has no record of a banner seen.
    const future = JSON.stringify({ v: 99, xp: 500, duck: { name: 'Futura', breed: 'pekin', hatchedAt: 1 }, newThing: { a: 1 } });
    writeFileSync(file, future);
    for (const start of [1, 2]) {
      const app = await startSudocade(h, ['hub'], { cols: 120, rows: 40 });
      try {
        await waitForHome(app);
        // The banner would be up within a moment of the hub screens showing; it does not come.
        const until1 = Date.now() + 1500;
        while (Date.now() < until1) {
          expect((await app.snapshot()).contains('is level'), `start ${start}`).toBe(false);
          await sleep(100);
        }
        // My Duck says that the file is not saved, and by whom it was written.
        await openDuck(app, 5, 200, 'duck.json was written by a newer');
        // (A toast about earlier trophies lies over the end of the line for a while.)
        await app.waitForText('duck.json was written by a newer Sudocade (v99): changes made here are not saved to it', { timeoutMs: 15_000 });
        await clickText(app, 'Name');
        await app.waitForText('Futura', { timeoutMs: 5000 });
        await app.key('escape');
        await app.waitForText('Numbers', { timeoutMs: 5000 });
        if (start === 1) await shot(app, 'duck-newer-file-120x40');
        await quitHub(app, 'q');
        expectCleanExit(app);
      } finally {
        await app.close();
      }
      expect(readFileSync(file, 'utf8'), `start ${start}`).toBe(future);
    }
  }, 180_000);

  // Acceptance: a seeded 0.2 home migrates once, with a backup, and the result shows on My Duck.
  it('progress from a 0.2 home comes along once, shows on My Duck, and the old home is left as it was', async () => {
    const h = home();
    const old = join(h.dir, 'cg');
    mkdirSync(old, { recursive: true });
    const files: Record<string, string> = {
      // 12 990 XP is level 25 on the 0.2 curve, half way to 26.
      'profile.json': JSON.stringify({ xp: 12_990, lastDay: '2026-12-18', streak: 4, bestStreak: 11 }, null, 2),
      'scores.json': JSON.stringify({ snake: { best: 412, plays: 31, wins: 0, losses: 0, draws: 0 }, chess: { plays: 8, wins: 3, losses: 4, draws: 1 }, 'tic-tac-toe': { plays: 5, wins: 2, losses: 2, draws: 1 } }, null, 2),
      'config.json': JSON.stringify({ terminalCommand: 'alacritty -e', bell: true }, null, 2),
    };
    for (const [name, text] of Object.entries(files)) writeFileSync(join(old, name), text);
    const first = await startSudocade(h, ['hub'], { cols: 120, rows: 40 });
    try {
      // The notice is a toast (its text wraps in the toast's box).
      const NOTICE = 'Your earlier progress came along: level 25, 3 games, 4 achievements.';
      await first.waitFor((s) => saysInOrder(lineWords(s), NOTICE), { timeoutMs: 30_000, what: 'the import notice' });
      await shot(first, 'import-notice-120x40');
      // The numbers are there before the hatch already.
      await openGamePage(first, 'Snake');
      await first.waitForText(/Best +412\b/, { timeoutMs: 3000 });
      await shot(first, 'import-snake-120x40');
      await first.key('4');
      await first.waitForText('Hatch it', { timeoutMs: 5000 });
      await first.key('enter');
      await hatchDuck(first, 'Pip');
      // The level is kept and the XP into it carried over in proportion: half way to 26.
      // (300, and the hatching's bronze.)
      const duck = await openDuck(first, 25, 290, 'Mallard · Grown');
      // Hatching with banked levels announces nothing.
      expect(duck.contains('is level')).toBe(false);
      await shot(first, 'import-duck-120x40');
      await untilDuck(h, (f) => f.duck !== undefined && Object.keys(f.imports).length === 1, 'the import recorded');
      await quitHub(first, 'q');
      expectCleanExit(first);
    } finally {
      await first.close();
    }
    // The old home is byte for byte what it was, and a copy sits in the Sudocade home.
    for (const [name, text] of Object.entries(files)) {
      expect(readFileSync(join(old, name), 'utf8'), name).toBe(text);
      expect(readFileSync(join(h.sudocade, 'store', 'claude-game-0.2', name), 'utf8'), `backup of ${name}`).toBe(text);
    }
    expect(readdirSync(old).sort()).toEqual(['config.json', 'profile.json', 'scores.json']);
    const xp = duckOnDisk(h).xp;

    // A second start imports nothing again.
    const second = await startSudocade(h, ['hub', '--section', 'profile'], { cols: 80, rows: 24 });
    try {
      await second.waitFor((s) => s.contains('Level 25') && s.contains('Mallard · Grown'), { timeoutMs: 30_000, what: 'the duck after a restart' });
      await sleep(1500);
      expect((await second.snapshot()).contains('earlier')).toBe(false);
      await shot(second, 'import-restart-80x24');
      await quitHub(second, 'q');
      expectCleanExit(second);
    } finally {
      await second.close();
    }
    expect(duckOnDisk(h).xp).toBe(xp);
    expect(Object.keys(duckOnDisk(h).imports)).toEqual(['claude-game-0.2']);
  }, 240_000);
});
