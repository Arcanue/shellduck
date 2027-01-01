// Realtime gate G1: Wake Riders from its page in the hub. A live demo, a match against bots, the
// pause menu (which says how the player rides), save to Continue, and Continue again, at three sizes.
//
//   npx tsx scripts/gate/realtime-g1.mts [profile] [WxH,WxH,...]   -> $SUDOCADE_GATE_OUT/realtime-g1-<profile>.json
//
// Everything runs in a harness pty with a throwaway home (lib.mts); nothing is drawn on your terminal.
import { demoText, inGame, leaveGame, openGamePage, pauseGame, quitHub, showContinue, waitForHome, spawnPty, makeHome, SUDOCADE, dump, sleep, log, cleanup, restoreCheck, echoCheck, violations, writeResult } from './lib.mts';

const profile = (process.argv[2] ?? 'ghostty') as Parameters<typeof spawnPty>[1] extends infer O ? (O extends { profile?: infer P } ? P : never) : never;
const sizes = (process.argv[3] ?? '80x24,120x40,200x60').split(',').map((s) => s.split('x').map(Number) as [number, number]);

interface Run {
  size: string;
  preview?: { distinct: number; bytesPerFrame: number };
  launched?: boolean;
  raced?: boolean;
  menuHelp?: boolean;
  matchEnded?: boolean;
  saved?: boolean;
  continued?: boolean;
  restore?: { ok: boolean; problems: readonly string[] };
  echo?: string | undefined;
  violations?: number;
  error?: string;
}
const results: Run[] = [];

for (const [cols, rows] of sizes) {
  const r: Run = { size: `${cols}x${rows}` };
  const h = makeHome('rtg1');
  const tag = `rtg1-${profile}-${cols}x${rows}`;
  let app = await spawnPty([...SUDOCADE, 'hub'], { cols, rows, profile, env: h.env, timeoutMs: 240_000 });
  try {
    await waitForHome(app, 20_000);
    // 1. A live demo: the picture on the game's page changes over a few seconds.
    await openGamePage(app, 'Wake Riders');
    await sleep(1500);
    const seen = new Set<string>();
    const startBytes = app.events.filter((e: any) => e.type === 'out').reduce((n: number, e: any) => n + e.bytes.length, 0);
    for (let i = 0; i < 8; i++) {
      seen.add(demoText(await app.snapshot()));
      await sleep(400);
    }
    const bytes = app.events.filter((e: any) => e.type === 'out').reduce((n: number, e: any) => n + e.bytes.length, 0) - startBytes;
    r.preview = { distinct: seen.size, bytesPerFrame: Math.round(bytes / 8) };
    await dump(app, `${tag}-preview`, true);

    // 2. Play: the setup card, one rival and a short match, steering by taps.
    await app.key('enter');
    await app.waitForText('First to', { timeoutMs: 8000 });
    await app.key('up', 'up', 'up', 'up', 'left', 'down', 'down', 'down', 'left', 'enter');
    await app.waitForText('Round 1:', { timeoutMs: 6000 });
    r.launched = true;
    await app.waitFor((s) => !s.contains('Round 1:'), { timeoutMs: 8000, what: 'the race' });
    const before = (await app.snapshot()).text();
    for (const k of ['up', 'right', 'down', 'right']) {
      await app.key(k);
      await sleep(300);
    }
    r.raced = (await app.snapshot()).text() !== before;
    await dump(app, `${tag}-race`, true);

    // 3. The pause menu says how the player rides.
    await app.key('escape');
    // The menu box ('PAUSED') and its help, not the footer: on terminals that send a bare Esc the
    // footer flips to 'Esc Back' about 100 ms before the menu frame is drawn (finish CR-04).
    const menu = await app.waitFor((s) => s.contains('PAUSED') && s.contains('to turn that way. Space boosts.'), { timeoutMs: 4000, what: 'the pause menu with the controls help' }).catch(() => undefined);
    r.menuHelp = menu !== undefined;
    await dump(app, `${tag}-menu`, true);
    await app.key('escape');
    await app.waitFor((s) => !s.contains('Resume') && !s.contains('PAUSED'), { timeoutMs: 4000, what: 'the menu to close' });

    // 4. The match plays out against the bot (nobody steers: the rival takes the rounds).
    for (let i = 0; i < 6; i++) {
      const s = await app.snapshot();
      if (s.contains('Play again')) break;
      if (s.contains('Next round')) await app.key('space');
      await sleep(4000);
    }
    r.matchEnded = (await app.snapshot()).contains('Play again');
    await dump(app, `${tag}-end`, true);
    await app.key('enter'); // Play again
    await app.waitForText('Round 1:', { timeoutMs: 6000 });
    await app.waitFor((s) => !s.contains('Round 1:'), { timeoutMs: 8000, what: 'the second race' });

    // 5. Save and return: Esc, then s.
    await pauseGame(app, 'Wake Riders');
    await leaveGame(app, 'Wake Riders', 'save');
    await app.key('1');
    r.saved = await showContinue(app, 'Wake Riders');
    await dump(app, `${tag}-continue`, true);
    await quitHub(app, 'q');
    r.restore = restoreCheck(app);
    r.echo = echoCheck(app);
    r.violations = violations(app).length;
    await app.close();

    // 6. A new hub on the same home: Continue brings the saved match back.
    app = await spawnPty([...SUDOCADE, 'hub'], { cols, rows, profile, env: h.env, timeoutMs: 120_000 });
    if (!await showContinue(app, 'Wake Riders')) throw new Error('Continue does not name Wake Riders');
    await app.key('enter');
    const back = await app.waitFor((s) => s.contains('PAUSED · Wake Riders') || inGame(s), { timeoutMs: 8000, what: 'the continued match' });
    r.continued = !back.contains('First to');
    await dump(app, `${tag}-continued`, true);
    await quitHub(app);
  } catch (e) {
    r.error = e instanceof Error ? e.message : String(e);
    await dump(app, `${tag}-error`, true).catch(() => undefined);
  } finally {
    await app.close();
    cleanup(h);
  }
  log(JSON.stringify(r));
  results.push(r);
}
writeResult(`realtime-g1-${profile}.json`, results);
const ok = results.every((r) => r.error === undefined && r.launched && r.raced && r.menuHelp && r.matchEnded && r.saved && r.continued && (r.preview?.distinct ?? 0) >= 2 && r.restore?.ok && r.echo === undefined && r.violations === 0);
process.exit(ok ? 0 : 1);
