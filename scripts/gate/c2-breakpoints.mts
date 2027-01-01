// Gate criterion 2: one hub resized through the sizes where its layout changes (60x20 is the smallest
// window, 100x36 the first with large type; docs/architecture/ui.md), on Home and on a game's page. At
// every size: the screen is whole (its bar, every button, the key row, no row wider than the window),
// the demo on the page moves, and a window that is too small says so and comes back. A PNG per size.
//
//   npx tsx scripts/gate/c2-breakpoints.mts [profile]     -> $SUDOCADE_GATE_OUT/bp-<profile>.json + PNGs; exits 1 when a size fails
import { atHome, demoText, openGamePage, settled, waitForHome, lineWords, spawnPty, makeHome, SUDOCADE, dump, sleep, log, cleanup, restoreCheck, echoCheck, violations, writeResult, type ScreenSnapshot } from './lib.mts';

const SIZES: readonly (readonly [number, number])[] = [
  [59, 19], [60, 20], [70, 22], [80, 24], [99, 36], [100, 35], [100, 36], [100, 44], [120, 35], [120, 40], [160, 44], [200, 60], [59, 40], [120, 40],
];
const profile = (process.argv[2] ?? 'ghostty') as any;

/** What each screen must show at every size it fits in. */
const SCREENS = {
  home: { up: atHome, words: ['Games', 'Sessions', 'Friends', 'Duck', 'Trophies', 'Rivals', 'Settings', 'Search', 'Keys'] },
  page: { up: (s: ScreenSnapshot) => s.contains('How to play'), words: ['‹Games', 'Play', 'Trophies', 'How to play', 'Favorite'] },
} as const;

const h = makeHome('c2bp');
const out: any[] = [];
let clean = false;
const app = await spawnPty([...SUDOCADE, 'hub'], { cols: 120, rows: 40, profile, env: h.env, timeoutMs: 180_000 });
try {
  await waitForHome(app, 20_000);
  for (const screen of ['home', 'page'] as const) {
    const { up, words } = SCREENS[screen];
    if (screen === 'page') await openGamePage(app, 'Cloud Hopper');
    for (const [c, r] of SIZES) {
      const rec: any = { screen, size: `${c}x${r}` };
      await app.resize(c, r);
      if (c < 60 || r < 20) {
        rec.tooSmall = await settled(app, (s) => s.cols === c && /bigger/i.test(s.text()), { timeoutMs: 4000 }).then(() => true, () => false);
        rec.ok = rec.tooSmall;
      } else {
        const s = await settled(app, (x) => x.cols === c && x.rows === r && up(x), { timeoutMs: 5000, what: `${screen} at ${c}x${r}` }).catch(() => app.snapshot());
        const text = lineWords(s);
        rec.missing = words.filter((w) => !text.includes(w));
        rec.keyRow = s.lines.at(-1)!.trim();
        rec.fits = s.lines.length === r && s.lines.every((l) => [...l].length <= c);
        if (screen === 'page') {
          const seen = new Set<string>();
          for (let i = 0; i < 5; i++) {
            seen.add(demoText(await app.snapshot()));
            await sleep(300);
          }
          rec.demoFrames = seen.size;
        }
        rec.ok = rec.missing.length === 0 && rec.keyRow !== '' && rec.fits && (rec.demoFrames ?? 2) >= 2;
      }
      out.push(rec);
      log(JSON.stringify(rec));
      await dump(app, `bp-${profile}-${screen}-${c}x${r}`, true);
    }
  }
  await app.key('1');
  await waitForHome(app, 5000);
  await app.key('q');
  const exit = await app.waitForExit({ timeoutMs: 10_000 });
  clean = exit.code === 0 && restoreCheck(app).ok && echoCheck(app) === undefined && violations(app).length === 0;
  log('exit', exit.code, 'restore', restoreCheck(app).ok, 'echo', echoCheck(app) ?? 'none');
} finally {
  await app.close();
  cleanup(h);
}
writeResult(`bp-${profile}.json`, out);
process.exit(clean && out.every((r) => r.ok) ? 0 : 1);
