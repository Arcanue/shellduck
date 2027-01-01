// The first run of the built hub, as a new player meets it: a fresh home, and the only gate without
// SUDOCADE_INTRO=0. The splash stands alone and goes by itself; an egg follows, opens after three taps, the
// duckling gets its name, and the last question leads to Home. A second start shows the splash and goes
// straight to Home; on a third, a key skips the splash and does nothing else. The same at 60x20 (the
// smallest window), and with animations off: there the splash does not wait and the egg holds still.
//
//   npx tsx scripts/gate/first-run.mts [profile] [WxH,WxH]    (default ghostty 120x40,60x20)
//     -> $SUDOCADE_GATE_OUT/first-run-<profile>.json and first-run-*.txt/.png. Exits 1 when a check fails.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { SETTINGS_VERSION } from '../../src/hub/contracts/index.ts';
import { SUDOCADE, cleanup, dump, echoCheck, hatchDuck, lineWords, log, makeHome, quitHub, restoreCheck, settled, sleep, spawnPty, until, violations, waitForHome, writeResult, type Home, type PtySession, type ScreenSnapshot } from './lib.mts';

const profile = (process.argv[2] ?? 'ghostty') as 'ghostty';
const sizes = (process.argv[3] ?? '120x40,60x20').split(',').map((s) => s.split('x').map(Number) as [number, number]);
const EGG = 'Something is tapping from the inside.';
const NAME = 'Gatey';

const results: Record<string, unknown>[] = [];
const failures: string[] = [];

/** The splash: a drawn screen (the name of the game is a picture) without a word on it. */
const isSplash = (s: ScreenSnapshot): boolean => /[▀▄█]/u.test(s.text()) && !/\p{L}/u.test(lineWords(s).replace(/sudocade/i, ''));
/** Frames written since `from`. */
const framesSince = (app: PtySession, from: number): number => app.events.slice(from).filter((e) => e.type === 'out' && Buffer.from(e.bytes).includes('\x1b[?2026l')).length;
const duckOf = (h: Home): { duck?: { name?: string; breed?: string } } => {
  const file = join(h.sudocade, 'store', 'duck.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { duck?: { name?: string; breed?: string } }) : {};
};

async function scenario([cols, rows]: [number, number], motion: boolean): Promise<void> {
  const tag = `${cols}x${rows}${motion ? '' : '-still'}`;
  const r: Record<string, unknown> = { tag };
  const must = (ok: boolean, what: string): void => {
    r[what] = ok;
    if (!ok) failures.push(`${tag}: ${what}`);
  };
  const h = makeHome('first');
  delete h.env.SUDOCADE_INTRO;
  if (!motion) writeFileSync(join(h.sudocade, 'config.json'), JSON.stringify({ v: SETTINGS_VERSION, reduceMotion: true }));
  const start = (): Promise<PtySession> => spawnPty([...SUDOCADE, 'hub'], { cols, rows, profile, env: h.env, timeoutMs: 60_000 });
  const leave = async (app: PtySession, run: string): Promise<void> => {
    await quitHub(app, 'q');
    must(app.exit?.code === 0 && restoreCheck(app).ok && echoCheck(app) === undefined && violations(app).length === 0, `${run}: a clean exit`);
  };
  let app = await start();
  try {
    // 1. The splash, alone, then the egg, with no key pressed.
    const t0 = Date.now();
    const first = await app.waitFor((s) => /\S/.test(s.text()), { timeoutMs: 15_000, what: 'the first frame' });
    must(isSplash(first), 'the splash comes first');
    // The name takes 0.9 s to rise.
    if (motion) await sleep(1000);
    await dump(app, `first-run-${tag}-splash`, true);
    await settled(app, (s) => s.contains(EGG), { timeoutMs: 6000, what: 'the egg after the splash' });
    // It stays 1.7 s (splash.ts); a settled screen is known about half a second after it stands.
    r.eggMs = Date.now() - t0;
    must(motion ? (r.eggMs as number) > 1700 : (r.eggMs as number) < 1700, motion ? 'the splash stays its time' : 'the splash does not wait');
    await dump(app, `first-run-${tag}-egg`, true);
    const from = app.events.length;
    await sleep(1500);
    const frames = framesSince(app, from);
    r.eggFrames = frames;
    must(motion ? frames > 0 : frames === 0, motion ? 'the egg moves' : 'nothing moves with animations off');

    // 2. Three taps, the name, the other questions, Home.
    await hatchDuck(app, NAME);
    await settled(app, (s) => s.contains('Next tab') && s.contains('Search'), { timeoutMs: 5000, what: 'Home after the questions' });
    must(true, 'the questions lead to Home');
    await dump(app, `first-run-${tag}-home`, true);
    await until(() => duckOf(h).duck?.name === NAME, 'the duck on disk');
    must(duckOf(h).duck?.breed === 'mallard', 'the duck is on disk with its name and breed');
    await leave(app, 'first run');
    await app.close();

    // 3. The second start: the splash, then Home by itself.
    app = await start();
    const again = await app.waitFor((s) => /\S/.test(s.text()), { timeoutMs: 15_000, what: 'the first frame of the second start' });
    must(isSplash(again), 'the second start opens on the splash');
    let egg = false;
    await app.waitFor((s) => { egg ||= s.contains(EGG); return s.contains('Next tab') && s.contains('Search'); }, { timeoutMs: 6000, what: 'Home on the second start' });
    must(!egg, 'the second start goes straight to Home');
    // (On My Duck a tall window draws the name; the breed and the stage are always words.)
    await app.key('4');
    must(await app.waitForText('Mallard · Duckling', { timeoutMs: 15_000 }).then((s) => !s.contains('Hatch it'), () => false), 'the duck is still there');
    await leave(app, 'second start');
    // With animations off the splash is gone at once: there is nothing to skip.
    if (!motion) return;
    await app.close();

    // 4. A key skips the splash and does nothing else: this one would quit the hub.
    app = await start();
    await app.waitFor(isSplash, { timeoutMs: 15_000, what: 'the splash of the third start' });
    const t1 = Date.now();
    await app.key('q');
    await waitForHome(app, 5000);
    r.skipMs = Date.now() - t1;
    must((r.skipMs as number) < 1400, 'a key skips the splash');
    await sleep(500);
    must(app.exit === undefined, 'the key that skips the splash does nothing else');
    await leave(app, 'third start');
  } catch (e) {
    r.error = String(e).slice(0, 2000);
    failures.push(`${tag}: ${String(e).split('\n')[0]!}`);
    await dump(app, `first-run-${tag}-error`, true).catch(() => undefined);
  } finally {
    await app.close();
    cleanup(h);
    log(r);
    results.push(r);
  }
}

for (const size of sizes) for (const motion of [true, false]) await scenario(size, motion);
for (const f of failures) log('FAIL', f);
writeResult(`first-run-${profile}.json`, { results, failures });
process.exit(failures.length === 0 ? 0 : 1);
