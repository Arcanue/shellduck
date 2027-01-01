// Gate criterion 2: every screen of the hub by its number key and by a click on Home, per profile and
// size, and back by Esc and by a click on the bar.
//
//   npx tsx scripts/gate/c2-sections.mts [profiles] [sizes]
//     defaults: ghostty,kitty,wezterm,terminal-app  80x24,120x40,160x48
//     -> $SUDOCADE_GATE_OUT/c2-all.json (C2TAG=<tag> renames it) and c2-<profile>-<WxH>-<screen>.png
//     (every profile with ALLPNG=1, else ghostty); exits 1 when a screen does not open or the hub does not leave clean
import { atHome, clickText, settled, waitForHome, spawnPty, makeHome, SUDOCADE, dump, log, cleanup, echoCheck, restoreCheck, violations, writeResult, type ScreenSnapshot } from './lib.mts';

interface Section {
  readonly name: string;
  /** Its word on Home. */
  readonly button: string;
  /** Its number key. */
  readonly key?: string;
  /** What only this screen shows, as text. */
  readonly shows?: RegExp;
}
const SECTIONS: readonly Section[] = [
  { name: 'sessions', button: 'Sessions', key: '2', shows: /Nobody is working/ },
  // Friends and Rivals: that a screen of the hub opens. What is on it is for net-play.mts and the providers' tests.
  { name: 'friends', button: 'Friends', key: '3' },
  { name: 'duck', button: 'Duck', key: '4', shows: /Hatch it/ },
  { name: 'trophies', button: 'Trophies', key: '5', shows: /\d+ of \d+/ },
  { name: 'rivals', button: 'Rivals', key: '6' },
  { name: 'settings', button: 'Settings', key: '7', shows: /Look[\s\S]*Sound[\s\S]*About/ },
];
const profiles = (process.argv[2] ?? 'ghostty,kitty,wezterm,terminal-app').split(',');
const sizes = (process.argv[3] ?? '80x24,120x40,160x48').split(',').map((x) => x.split('x').map(Number) as [number, number]);
const allPng = process.env.ALLPNG === '1';

const results: any[] = [];
for (const profile of profiles) {
  for (const [cols, rows] of sizes) {
    const h = makeHome(`c2-${profile}`);
    const tag = `${profile}-${cols}x${rows}`;
    const r: any = { profile, cols, rows, keys: {}, clicks: {}, keyMs: {}, clickMs: {} };
    const app = await spawnPty([...SUDOCADE, 'hub'], { cols, rows, profile: profile as any, env: h.env, timeoutMs: 120_000 });
    const on = (section: Section) => (s: ScreenSnapshot): boolean => s.lines[0]!.includes('Settings') && !atHome(s) && (section.shows?.test(s.text()) ?? true);
    const visit = async (section: Section, by: 'keys' | 'clicks', open: () => Promise<void>): Promise<string | undefined> => {
      const t0 = Date.now();
      await open();
      const s = await app.waitFor(on(section), { timeoutMs: 4000, what: `${section.name} by ${by}` }).catch(() => undefined);
      r[by][section.name] = s !== undefined;
      if (s !== undefined) r[by === 'keys' ? 'keyMs' : 'clickMs'][section.name] = Date.now() - t0;
      if (s === undefined) return undefined;
      return (await settled(app, on(section), { timeoutMs: 4000 })).text();
    };
    try {
      const t0 = Date.now();
      await waitForHome(app, 20_000);
      r.bootMs = Date.now() - t0;
      const looks = new Set<string | undefined>();
      for (const section of SECTIONS) {
        if (section.key === undefined) continue;
        looks.add(await visit(section, 'keys', () => app.key(section.key!)));
        if (allPng || profile === 'ghostty') await dump(app, `c2-${tag}-${section.name}`, true);
      }
      // Six keys, six different screens.
      r.different = looks.size === SECTIONS.filter((s) => s.key !== undefined).length && !looks.has(undefined);
      await app.key('1');
      await waitForHome(app, 4000);
      r.backs = 0;
      for (const [i, section] of [...SECTIONS].reverse().entries()) {
        await visit(section, 'clicks', () => clickText(app, section.button));
        if (section.name === 'trophies' && (allPng || profile === 'ghostty')) await dump(app, `c2-${tag}-${section.name}`, true);
        // Back by Esc and by a click on the Games tab, in turn.
        if (i % 2 === 0) await app.key('escape');
        else await app.click(4, 0);
        if (await settled(app, atHome, { timeoutMs: 4000 }).then(() => true, () => false)) r.backs++;
        else await app.key('1');
      }
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 10_000 });
      r.exit = exit.code;
      r.restore = restoreCheck(app);
      r.echo = echoCheck(app) ?? null;
      r.violations = violations(app).length;
      r.cpuPct = app.stats().cpu?.pctOfCore;
    } catch (e) {
      r.error = String(e).slice(0, 600);
      await dump(app, `c2-${tag}-error`, true).catch(() => undefined);
    } finally {
      await app.close();
      cleanup(h);
    }
    const count = (o: Record<string, boolean>): number => Object.values(o).filter(Boolean).length;
    r.ok = r.error === undefined && count(r.keys) === SECTIONS.filter((s) => s.key !== undefined).length && r.different === true && count(r.clicks) === 6 && r.backs === 6 && r.exit === 0 && r.restore?.ok === true && r.echo === null && r.violations === 0;
    log(r.ok ? 'ok  ' : 'FAIL', tag, JSON.stringify({ keys: count(r.keys), different: r.different, clicks: count(r.clicks), backs: r.backs, exit: r.exit, restore: r.restore?.ok, echo: r.echo, viol: r.violations, err: r.error }));
    results.push(r);
  }
}
writeResult(`c2-${process.env.C2TAG ?? 'all'}.json`, results);
process.exit(results.every((r) => r.ok) ? 0 : 1);
