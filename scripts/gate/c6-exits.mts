// Gate criterion 6: terminal restore on every hub exit path, per profile, from the idle hub (a
// game's shelf with its demo running) and from a running game (Cloud Hopper mid-flight): q, Ctrl+C (twice: ask,
// then confirm), SIGTERM, SIGHUP (the window closed), an injected crash (crash-preload.mjs). Checks:
// exit code, restore, no echoed replies after the last ?1049l, no protocol violations, the live game
// saved to Continue.
//
//   npx tsx scripts/gate/c6-exits.mts [profiles] [repeats]   (default ghostty,kitty,wezterm,terminal-app 1)
//     C6PATHS=q,ctrl+c,term,hup,crash picks the paths; C6TAG names the result
//     -> $SUDOCADE_GATE_OUT/c6-exits-<tag>.json
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { waitForHome, showInShelf, playGame, spawnPty, makeHome, SUDOCADE, GATE_DIR, sleep, log, cleanup, restoreCheck, echoCheck, violations, hubLog, writeResult } from './lib.mts';

/** Throws 'gate: injected crash' in the hub's main thread after $GATE_CRASH_MS. */
const PRELOAD = pathToFileURL(join(GATE_DIR, 'crash-preload.mjs')).href;
const profiles = (process.argv[2] ?? 'ghostty,kitty,wezterm,terminal-app').split(',');
const reps = Number(process.argv[3] ?? 1);
const paths = (process.env.C6PATHS ?? 'q,ctrl+c,term,hup,crash').split(',') as ('q' | 'ctrl+c' | 'term' | 'hup' | 'crash')[];
const states = ['idle', 'game'] as const;
const rows: any[] = [];
for (const profile of profiles) {
  for (const state of states) {
    for (const how of paths) {
      if (how === 'q' && state === 'game') continue; // q in a game is the game's key; the hub quits by Ctrl+C or the menu
      for (let rep = 0; rep < reps; rep++) {
        const h = makeHome('c6');
        const env: Record<string, string> = { ...h.env };
        if (how === 'crash') {
          env.NODE_OPTIONS = `--import ${PRELOAD}`;
          env.GATE_CRASH_MS = state === 'idle' ? '2500' : '5000';
        }
        const r: any = { profile, state, how, rep };
        const app = await spawnPty([...SUDOCADE, 'hub'], { cols: 120, rows: 40, profile: profile as any, env, timeoutMs: 60_000 });
        try {
          await waitForHome(app, 20_000);
          if (state === 'idle') {
            await showInShelf(app, 'Cloud Hopper');
            await sleep(900); // the demo animates
          } else {
            await playGame(app, 'Cloud Hopper');
            await app.waitForText('GET READY', { timeoutMs: 8000 });
            await app.key('space');
            await sleep(200 + rep * 37);
            await app.key('space'); // mid-flight
            await sleep(60 + rep * 13);
          }
          const t0 = Date.now();
          if (how === 'q') await app.key('q');
          else if (how === 'ctrl+c') {
            await app.key('ctrl+c');
            await app.waitForText('Quit Sudocade?', { timeoutMs: 3000 });
            await app.key('ctrl+c');
          } else if (how === 'term') await app.signal('TERM');
          else if (how === 'hup') await app.run('hangup');
          // crash: wait for it
          const exit = await app.waitForExit({ timeoutMs: 15_000 });
          r.ms = Date.now() - t0;
          r.code = exit.code;
          r.signal = (exit as any).signal ?? null;
          const rc = restoreCheck(app);
          r.restore = rc.ok;
          if (!rc.ok) r.problems = rc.problems;
          r.echo = echoCheck(app) ?? null;
          r.viol = violations(app).length;
          r.saved = existsSync(join(h.sudocade, 'saves', 'cloud-hopper.json'));
          r.hubJsonLeft = existsSync(join(h.sudocade, 'run', 'hub.json'));
          r.sockLeft = existsSync(join(h.sudocade, 'run', 'hub.sock'));
          if (how === 'crash') r.crashLogged = /injected crash/.test(hubLog(h)) || /injected crash/.test(Buffer.from(app.output()).toString('latin1'));
        } catch (e) {
          r.error = String(e).slice(0, 300);
        } finally {
          await app.close();
          cleanup(h);
        }
        rows.push(r);
        log(JSON.stringify(r));
      }
    }
  }
}
writeResult(`c6-exits-${process.env.C6TAG ?? 'all'}.json`, rows);
