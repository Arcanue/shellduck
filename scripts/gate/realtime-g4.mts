// Realtime gate G4: Wake Riders without key-release events, and a control scheme that follows the
// terminal and the setting. In the hub, through the pty harness, in a throwaway home:
//   1. Terminal.app (no key releases): a match is steered by taps alone, and the pause menu says how,
//      in the same words as on Ghostty (key releases): nothing about the terminal or the scheme's name.
//   2. The Settings > Playing > Controls choice writes controls.scheme to config.json, and a game
//      started after it uses that scheme.
//   3. C in the pause menu switches the scheme and the choice is remembered for the game
//      (controls.games["wake-riders"] in config.json); so is C pressed during the race.
//
//   npx tsx scripts/gate/realtime-g4.mts      -> $SUDOCADE_GATE_OUT/realtime-g4.json   (exit 1 when a check fails)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clickText, leaveGame, playGame, quitHub, waitForHome, spawnPty, makeHome, SUDOCADE, dump, sleep, log, cleanup, restoreCheck, violations, writeResult, type PtySession } from './lib.mts';

type Profile = Parameters<typeof spawnPty>[1] extends infer O ? (O extends { profile?: infer P } ? P : never) : never;
const checks: { name: string; ok: boolean; detail?: unknown }[] = [];
const check = (name: string, ok: boolean, detail?: unknown): void => {
  checks.push({ name, ok, detail });
  log(ok ? 'PASS' : 'FAIL', name, detail === undefined ? '' : JSON.stringify(detail));
};
const config = (dir: string): any => (existsSync(join(dir, 'config.json')) ? JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) : {});

async function startWake(app: PtySession, options: { quickCard: boolean }): Promise<void> {
  await waitForHome(app);
  await playGame(app, 'Wake Riders');
  await app.waitForText('First to', { timeoutMs: 8000 });
  if (options.quickCard) await app.key('up', 'up', 'up', 'up', 'left', 'down', 'down', 'down', 'left');
  await app.key('enter');
  await app.waitForText('Round 1:', { timeoutMs: 6000 });
  await app.waitFor((s) => !s.contains('Round 1:'), { timeoutMs: 8000, what: 'the race' });
}

/** Leaves the game by the pause menu (the run is not kept), then the hub. */
async function leave(app: PtySession): Promise<void> {
  await leaveGame(app, 'Wake Riders', 'quit');
  await quitHub(app);
}

/** What the pause menu says of each scheme. */
const LATCH = 'to turn that way. Space boosts.';
const CRUISE = 'turn the rider left and right.';

async function menuText(app: PtySession): Promise<string> {
  await app.key('escape');
  return (await app.waitFor((s) => s.contains('Resume') && s.contains('changes the controls.'), { timeoutMs: 4000, what: 'the pause menu with controls help' })).text();
}

// 1. Terminal.app: no key releases.
for (const [profile, releases] of [['terminal-app', false], ['ghostty', true]] as const) {
  const h = makeHome('rtg4');
  const app = await spawnPty([...SUDOCADE, 'hub'], { cols: 100, rows: 34, profile: profile as Profile, env: h.env, timeoutMs: 120_000 });
  try {
    await startWake(app, { quickCard: true });
    const before = (await app.snapshot()).text();
    for (const k of ['up', 'right', 'down', 'right']) {
      await app.key(k);
      await sleep(350);
    }
    const moved = (await app.snapshot()).text() !== before;
    const text = await menuText(app);
    await dump(app, `rtg4-${profile}-menu`, true);
    check(`${profile}${releases ? '' : ' (no key releases)'}: steered by taps, the menu says how`, moved && text.includes(LATCH), { moved });
    check(`${profile}: the menu names no scheme and says nothing of key releases`, !/Controls:|Latch|Cruise|key releases/.test(text));
    await leave(app);
    check(`${profile}: the terminal is restored`, restoreCheck(app).ok && violations(app).length === 0, restoreCheck(app).problems);
  } catch (e) {
    check(`${profile}: ran`, false, e instanceof Error ? e.message : String(e));
    await dump(app, `rtg4-${profile}-error`, true).catch(() => undefined);
  } finally {
    await app.close();
    cleanup(h);
  }
}

// 2 and 3. The setting, then C in the menu, on Terminal.app.
{
  const h = makeHome('rtg4s');
  let app = await spawnPty([...SUDOCADE, 'hub'], { cols: 120, rows: 40, profile: 'terminal-app' as Profile, env: h.env, timeoutMs: 180_000 });
  try {
    await waitForHome(app);
    // Settings (7) > Playing > Controls: Cruise.
    await app.key('7');
    await app.waitForText('Playing', { timeoutMs: 5000 });
    // A click lights the row, Enter opens its page.
    await clickText(app, 'Playing');
    await app.key('enter');
    // → on the lit row goes to the next scheme.
    await clickText(app, 'Controls', '‹');
    for (let i = 0; i < 6 && !(await app.snapshot()).lines.some((l) => l.includes('Controls') && l.includes('Cruise')); i++) {
      await app.key('right');
      await sleep(250);
    }
    await dump(app, 'rtg4-settings', true);
    await sleep(1500);
    check('Settings > Playing > Controls is saved to config.json', config(h.sudocade).controls?.scheme === 'cruise', config(h.sudocade).controls);
    await app.key('1');
    await startWake(app, { quickCard: false });
    const text = await menuText(app);
    check('a game started after the setting uses it (Cruise, not the terminal default)', text.includes(CRUISE) && !text.includes(LATCH));
    // C in the menu: back to Latch, remembered for the game.
    await app.key('c');
    await app.waitForText(LATCH, { timeoutMs: 3000 });
    await sleep(1500);
    check('C in the pause menu switches and the choice is remembered for the game', config(h.sudocade).controls?.games?.['wake-riders'] === 'latch', config(h.sudocade).controls);
    await leave(app);
    await app.close();

    // A new hub: the per-game choice wins over the global one.
    app = await spawnPty([...SUDOCADE, 'hub'], { cols: 120, rows: 40, profile: 'terminal-app' as Profile, env: h.env, timeoutMs: 120_000 });
    await startWake(app, { quickCard: false });
    const again = await menuText(app);
    check('a later hub starts the game on the remembered scheme (Latch over the global Cruise)', again.includes(LATCH));
    // C pressed during the race (not in the menu) is remembered too (finish CR-01).
    await app.key('escape');
    await app.waitFor((s) => !s.contains('PAUSED'), { timeoutMs: 4000, what: 'the race again' });
    await sleep(300);
    await app.key('c');
    await sleep(1500);
    const inRace = await menuText(app);
    check('C during the race switches and the choice is remembered for the game', inRace.includes(CRUISE) && config(h.sudocade).controls?.games?.['wake-riders'] === 'cruise', config(h.sudocade).controls);
    await leave(app);
  } catch (e) {
    check('settings run', false, e instanceof Error ? e.message : String(e));
    await dump(app, 'rtg4-settings-error', true).catch(() => undefined);
  } finally {
    await app.close();
    cleanup(h);
  }
}

writeResult('realtime-g4.json', checks);
process.exit(checks.every((c) => c.ok) ? 0 : 1);
