// Party-games gate G1 (hub side) and G2 (pause, save, continue): each of the four games from its
// page in the hub, with the live demo there, then played in the hub by keys and by mouse, paused,
// saved, and continued from Home. One hub per (size, game); throwaway HOME and SUDOCADE_HOME.
//
//   npx tsx scripts/gate/party-games-hub.mts [profile] [WxH,WxH,...] [game,game,...]
//     -> $SUDOCADE_GATE_OUT/party-games-hub-<profile>.json (+ a PNG of preview and play at 120x40)
//
// A game is launched by Enter on Play (keys) for one size and by a click on Play (mouse) for the other, alternating, so both paths run at every size across the four games.
import { cellOf, demoText, inGame, leaveGame, openGamePage, settled, showContinue, waitForHome, spawnPty, makeHome, SUDOCADE, dump, sleep, log, cleanup, restoreCheck, echoCheck, violations, writeResult, type PtySession, type ScreenSnapshot } from './lib.mts';

const profile = (process.argv[2] ?? 'ghostty') as 'ghostty';
const sizes = (process.argv[3] ?? '80x24,120x40,200x60').split(',').map((s) => s.split('x').map(Number) as [number, number]);
const ONLY = (process.argv[4] ?? 'bread-lobbers,quack-bluff,pond-push,splash-arena').split(',');

interface Spec {
  readonly id: string;
  readonly title: string;
  /** Text that says the game is on screen and ready for a first key. */
  readonly ready: RegExp;
  /** What only the game's first card shows. */
  readonly fresh: RegExp;
  /** Plays a little by keys (must change the screen), then returns. */
  readonly keys: (app: PtySession) => Promise<void>;
  /** Plays a little by mouse. */
  readonly mouse: (app: PtySession) => Promise<void>;
}

/** Bread Lobbers, your turn: the gauges are there and the THROW button is lit (its key shows). */
const lobMine = (x: { contains(t: string): boolean }): boolean => x.contains('waddle') && x.contains('Space');
/** A finished round or match: the words are pixel letters, the button says how to go on. */
const LOB_OVER = /NEXT ROUND|NEW MATCH/;
/** Quack Bluff, your turn (a match that went on by itself may already be at a verdict). */
const QUACK_MINE = /Your turn: (open the bidding|raise, or call Bluff!)/;
/** Pond Push: planning (LOCK IN is there to press), and the result. */
const POND_PLAN = /LOCK IN/;
const POND_OVER = /Next match/;
/** Splash Arena, a round running: the clock counts down to the tide. */
const SPLASH_ROUND = /Tide in/;
/** Every one of the four opens on a card of options with one gold button. */
const START = /\bSTART\b/;
/** The hub's own pause menu. */
const HUB_MENU = /PAUSED · /;
/** Clicks the first `label` on screen (a setup card's choice or START). */
const clickText = async (app: PtySession, label: string): Promise<void> => {
  const at = (await app.snapshot()).find(label);
  if (at === undefined) throw new Error(`no ${label} on screen`);
  await app.click(at.x + 1, at.y);
  await sleep(500);
};
const text = async (app: PtySession): Promise<string> => (await app.snapshot()).text();
/** Clicks START on the setup card, if it is up. */
const clickStart = async (app: PtySession): Promise<void> => {
  if (START.test(await text(app))) await clickText(app, 'START');
};
const SPECS: readonly Spec[] = [
  {
    id: 'bread-lobbers',
    title: 'Bread Lobbers',
    ready: START,
    fresh: START,
    keys: async (app) => {
      if (START.test(await text(app))) await app.key('space');
      const turn = await app.waitFor((x) => lobMine(x) || LOB_OVER.test(x.text()), { timeoutMs: 40_000, what: 'my turn or the end of the round' });
      if (LOB_OVER.test(turn.text())) return;
      await app.key('left', 'up', 'up');
      await app.key('space');
      await sleep(1500);
    },
    mouse: async (app) => {
      await clickStart(app);
      const s = await app.waitFor((x) => lobMine(x) || LOB_OVER.test(x.text()), { timeoutMs: 40_000, what: 'my turn or the end of the round' });
      if (LOB_OVER.test(s.text())) return;
      // The THROW button: in large windows its word is pixel letters, its key is text.
      const at = s.find('Space')!;
      await app.click(at.x + 1, at.y);
      await app.waitFor((x) => !lobMine(x), { timeoutMs: 4000, what: 'the throw' });
      await sleep(1000);
    },
  },
  {
    id: 'quack-bluff',
    title: 'Quack Bluff',
    ready: START,
    fresh: START,
    keys: async (app) => {
      // The setup card: one more duck, Hard bots, deal.
      if (START.test(await text(app))) { await app.key('right', 'down', 'right'); await sleep(300); await app.key('enter'); }
      await app.waitForText(QUACK_MINE, { timeoutMs: 15_000 });
      await app.key('up', 'enter');
      await sleep(1500);
    },
    mouse: async (app) => {
      // The setup card by the mouse: Easy bots, START.
      if (START.test(await text(app))) { await clickText(app, 'Easy'); await clickText(app, 'START'); }
      const s = await app.waitForText(QUACK_MINE, { timeoutMs: 30_000 });
      const t = s.contains('open the bidding') ? s.find('BID') : s.find('BLUFF');
      if (t === undefined) throw new Error('no BID or BLUFF button on screen');
      await app.click(t.x + 1, t.y);
      await sleep(1000);
    },
  },
  {
    id: 'pond-push',
    title: 'Pond Push',
    ready: START,
    fresh: START,
    keys: async (app) => {
      // The setup card: three players (a house player joins), start.
      if (START.test(await text(app))) { await app.key('right'); await sleep(300); await app.key('enter'); }
      const plan = await app.waitFor((x) => POND_PLAN.test(x.text()) || POND_OVER.test(x.text()), { timeoutMs: 20_000, what: 'planning or the result' });
      if (POND_OVER.test(plan.text())) return;
      for (let i = 0; i < 4; i++) { await app.key('up', 'up', 'up'); await app.key('tab'); }
      await app.key('enter');
      await sleep(2000);
    },
    mouse: async (app) => {
      // The setup card by the mouse: Hard bots, START.
      if (START.test(await text(app))) { await clickText(app, 'Hard'); await clickText(app, 'START'); }
      const s = await app.waitFor((x) => POND_PLAN.test(x.text()) || POND_OVER.test(x.text()), { timeoutMs: 20_000, what: 'planning or the result' });
      if (POND_OVER.test(s.text())) return;
      const t = s.find('LOCK IN')!;
      await app.click(t.x + 2, t.y);
      await sleep(1500);
    },
  },
  {
    id: 'splash-arena',
    title: 'Splash Arena',
    ready: START,
    fresh: START,
    keys: async (app) => {
      if (!START.test(await text(app))) { await app.key('right'); await sleep(800); return; }
      // The card's cursor starts on START.
      await app.key('enter');
      await app.waitForText(SPLASH_ROUND, { timeoutMs: 8000 });
      await app.key('right', 'right');
      await sleep(1500);
    },
    mouse: async (app) => {
      const s = await app.snapshot();
      if (START.test(s.text())) {
        await clickText(app, 'START');
        await app.waitForText(SPLASH_ROUND, { timeoutMs: 8000 });
      } else await app.click(Math.floor(s.cols / 3), Math.floor(s.rows / 2));
      await sleep(1500);
    },
  },
];

/** Where the Play button of a game's page is: the first row that says only that (left of the demo). */
const playButton = (app: PtySession): Promise<{ readonly x: number; readonly y: number }> => cellOf(app, 'Play');

interface Row { game: string; size: string; launch: 'keys' | 'mouse'; ok: boolean; problems: string[]; [k: string]: unknown }
const rows: Row[] = [];

for (const [sizeIdx, [cols, rowsN]] of sizes.entries()) {
  for (const [gi, spec] of SPECS.entries()) {
    if (!ONLY.includes(spec.id)) continue;
    const size = `${cols}x${rowsN}`;
    const launch: 'keys' | 'mouse' = (gi + sizeIdx) % 2 === 0 ? 'keys' : 'mouse';
    const row: Row = { game: spec.id, size, launch, ok: false, problems: [] };
    const bad = (m: string): void => { row.problems.push(m); log('PROBLEM', spec.id, size, m); };
    const h = makeHome('pgh');
    const app = await spawnPty([...SUDOCADE, 'hub'], { cols, rows: rowsN, profile, env: h.env, timeoutMs: 240_000 });
    const tag = `pg-hub-${profile}-${size}-${spec.id}`;
    try {
      await waitForHome(app, 20_000);
      await openGamePage(app, spec.title);
      await sleep(1500);
      // G1: the demo is live (it changes over three seconds).
      const seen = new Set<string>();
      for (let i = 0; i < 8; i++) { seen.add(demoText(await app.snapshot())); await sleep(400); }
      row.previewDistinct = seen.size;
      if (seen.size < 2) bad(`the demo did not animate (${seen.size} distinct frames in 3 s)`);
      if (cols >= 120) await dump(app, `${tag}-preview`, true);
      // Launch.
      if (launch === 'keys') await app.key('enter');
      else {
        const at = await playButton(app);
        await app.click(at.x + 1, at.y);
      }
      // (The screen ripples in from the left: only a settled one has its whole key row and card.)
      const ready = await settled(app, (s) => inGame(s) && spec.ready.test(s.text()), { timeoutMs: 15_000, what: `${spec.title} running` }).catch((e) => { bad(String(e).slice(0, 160)); return undefined; });
      if (ready === undefined) { await dump(app, `${tag}-nolaunch`, true); row.ok = false; rows.push(row); continue; }
      row.keyRow = ready.lines.at(-1)!.includes(spec.title);
      if (!row.keyRow) bad('the key row does not name the game');
      const before = await text(app);
      await (launch === 'keys' ? spec.keys(app) : spec.mouse(app)).catch((e) => bad(`play: ${String(e).slice(0, 160)}`));
      const after = await text(app);
      row.changed = after !== before;
      if (!row.changed) bad('the screen did not change after play input');
      if (cols >= 120) await dump(app, `${tag}-play`, true);
      // The other input path too.
      await (launch === 'keys' ? spec.mouse(app) : spec.keys(app)).catch((e) => bad(`second input path: ${String(e).slice(0, 2500)}`));
      // G2: pause, save, continue.
      await app.key('escape');
      const paused = await app.waitForText(HUB_MENU, { timeoutMs: 4000 }).catch(() => undefined);
      row.pauseMenu = paused !== undefined;
      if (paused === undefined) { bad('Esc did not open the pause menu'); await dump(app, `${tag}-nopause`, true); }
      else {
        if (cols >= 120) await dump(app, `${tag}-paused`, true);
        const back = await leaveGame(app, spec.title, 'save').then(() => app.waitForText('How to play', { timeoutMs: 6000 })).then(() => true, () => false);
        row.savedAndBack = back;
        if (!back) bad('Exit game did not return to the game\'s page');
        else {
          // Continue it: Home's first card names the one saved game, and Enter there resumes it.
          await app.key('1');
          row.continueListed = await showContinue(app, spec.title);
          if (!row.continueListed) bad('Continue does not name the saved game');
          if (cols >= 120) await dump(app, `${tag}-continue`, true);
          await app.key('enter');
          const resumed = await settled(app, (s) => inGame(s) || HUB_MENU.test(s.text()), { timeoutMs: 15_000, what: 'resumed' }).catch(() => undefined);
          row.resumed = resumed !== undefined;
          if (resumed === undefined) { bad('the saved game did not open again'); await dump(app, `${tag}-noresume`, true); }
          else {
            await sleep(1200);
            if (cols >= 120) await dump(app, `${tag}-resumed`, true);
            // A game saved mid-play comes back where it was: not on its title or setup card again.
            const again = await text(app);
            if (spec.fresh.test(again) && !HUB_MENU.test(again)) bad('the resumed game shows its start card again');
            // The hub may hand the game back with its pause menu up: close it, then open it again and quit.
            if (HUB_MENU.test(again)) { await app.key('escape'); await sleep(600); if (HUB_MENU.test(await text(app))) bad('Esc did not close the pause menu of the resumed game'); }
            await leaveGame(app, spec.title, 'quit').catch(() => bad('pause menu after resume'));
          }
        }
      }
      // Leave the hub.
      await app.key('ctrl+c').catch(() => undefined);
      await sleep(300);
      await app.key('ctrl+c').catch(() => undefined);
      const exit = await app.waitForExit({ timeoutMs: 10_000 }).catch(() => undefined);
      row.exit = exit?.code ?? null;
      row.restore = restoreCheck(app).ok;
      row.echo = echoCheck(app) ?? null;
      row.violations = violations(app).length;
      if (!row.restore) bad('terminal not restored');
      if (row.echo !== null) bad(`echoed terminal reply: ${row.echo}`);
      if (row.violations !== 0) bad(`${row.violations} protocol violations`);
      row.ok = row.problems.length === 0;
    } catch (e) {
      bad(String(e).slice(0, 300));
      await dump(app, `${tag}-error`, true).catch(() => undefined);
    } finally {
      await app.close();
      cleanup(h);
    }
    log(JSON.stringify(row));
    rows.push(row);
  }
}
writeResult(`party-games-hub-${profile}.json`, rows);
const failed = rows.filter((r) => !r.ok);
log(`${rows.length - failed.length}/${rows.length} passed`);
if (failed.length > 0) process.exitCode = 1;
