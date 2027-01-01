// Sound in the whole hub (`sudocade hub` from source, harness pty, windows faked), with the recording
// sink (`SUDOCADE_FAKE_AUDIO=<file>`): every cue, loop and volume the hub asks its player for lands in
// a file instead of a speaker. Cues while navigating and playing, none while a preview runs, mute
// and volume that work and persist, the bar and Settings › Sound true to the state. Skipped without
// a pty.
//
// `SUDOCADE_SHOTS=<dir>` keeps a PNG of each screen at 80×24, 120×40 and 200×60 for a person to look at.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ptySupported } from '../../engine/testing/paths.js';
import type { PtySession } from '../../engine/testing/pty.js';
import type { ScreenSnapshot } from '../../engine/testing/screen.js';
import { expectCleanExit, makeHubHome, quitHub, settled, shot, showInShelf, startSudocade, taglineOf, waitForHome, lineWords, type HubHome } from '../testing/hub-harness.js';

let homes: HubHome[] = [];
afterEach(() => {
  for (const h of homes) h.cleanup();
  homes = [];
});
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface Line {
  readonly t: string;
  readonly clip?: string | null;
  readonly volume?: number;
}

/** A home whose hub records its sound to `log` (built-in music, so the run does not depend on an installed pack). */
function soundHome(audio: Record<string, unknown> = {}): { readonly home: HubHome; readonly log: string; readonly env: Record<string, string> } {
  const home = makeHubHome();
  homes.push(home);
  const log = join(home.dir, 'audio.ndjson');
  writeFileSync(join(home.sudocade, 'config.json'), JSON.stringify({ v: 1, audio: { musicSource: 'procedural', ...audio } }));
  // SUDOCADE_MUSIC_DIR=none: the same hub on every machine, whether or not a pack was built in this checkout.
  return { home, log, env: { SUDOCADE_FAKE_AUDIO: log, SUDOCADE_MUSIC_DIR: 'none' } };
}

const lines = (log: string): Line[] =>
  existsSync(log)
    ? readFileSync(log, 'utf8')
        .split('\n')
        .filter((l) => l.trim() !== '')
        .map((l) => JSON.parse(l) as Line)
    : [];
const plays = (log: string, from = 0): string[] =>
  lines(log)
    .slice(from)
    .filter((l) => l.t === 'play')
    .map((l) => String(l.clip));

async function until<T>(check: () => T | undefined | false, what: string, timeoutMs = 8000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = check();
    if (value !== undefined && value !== false) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

/** The bar on top says `muted` (it says nothing while there is sound). */
const saysMuted = (s: ScreenSnapshot): boolean => s.lines[0]!.includes('muted');
const waitMuted = (app: PtySession, muted: boolean): Promise<ScreenSnapshot> => app.waitFor((s) => saysMuted(s) === muted, { timeoutMs: 5000, what: muted ? 'muted in the bar' : 'no more muted in the bar' });

/** Home is up, with sound or muted. */
async function booted(app: PtySession, muted = false): Promise<void> {
  await waitForHome(app);
  await waitMuted(app, muted);
}

/** Opens Settings › Sound and waits for its rows to read as given. */
async function openSound(app: PtySession, sound: 'On' | 'Off', volume: string): Promise<ScreenSnapshot> {
  await app.key('7');
  await settled(app, (s) => s.contains('Look') && s.contains('About'), { timeoutMs: 5000, what: 'Settings' });
  await app.key('down', 'enter');
  return settled(app, (s) => rowSays(s, 'Sound', sound) && rowSays(s, 'Volume', volume), { timeoutMs: 5000, what: `Settings › Sound with sound ${sound} at ${volume}` });
}

/** A row of a Settings page: its label, and its value on the same line. */
const rowSays = (s: ScreenSnapshot, label: string, value: string): boolean => lineWords(s).split('\n').some((l) => new RegExp(`(?:^|[^\\p{L}])${label}\\s.*[^\\d]${value}(?:\\s|$)`, 'u').test(l));

/** What the page says when the player itself is off. A hub that is only muted must not say it. */
const OFF_FOR_THIS_RUN = 'Sound is turned off for this run.';

const config = (home: HubHome): { audio?: Record<string, unknown> } => JSON.parse(readFileSync(join(home.sudocade, 'config.json'), 'utf8')) as { audio?: Record<string, unknown> };

describe.skipIf(!ptySupported())('sound in the hub under the harness', () => {
  it('plays cues while navigating and playing, none for a preview, and music by context', async () => {
    const { home, log, env } = soundHome();
    const app = await startSudocade(home, ['hub'], { env });
    try {
      await booted(app);
      // The duck says hello and the hub theme loops.
      await until(() => plays(log).includes('duck.quack'), 'the hello');
      await until(() => lines(log).find((l) => l.t === 'loop' && l.clip === 'mood:hub'), 'the hub music', 15_000);
      await shot(app, 'audio-120x40-home');

      // Navigating: the deck turns, the light moves, a screen opens and closes. Each is heard once.
      let mark = lines(log).length;
      for (const [key, cue] of [
        ['right', 'nav.category'],
        ['up', 'nav.move'],
        ['down', 'nav.move'],
        ['2', 'nav.section'],
        ['1', 'nav.section'],
      ] as const) {
        mark = lines(log).length;
        await app.key(key);
        await until(() => plays(log, mark).includes(cue), `${cue} for ${key}`);
        await sleep(150);
        expect(plays(log, mark), `the cues for ${key}`).toEqual([cue]);
      }

      // A preview runs (the live demo of Snake) and plays nothing: no game cue, no game music.
      await showInShelf(app, 'Snake');
      const demo = async (): Promise<string> => {
        const s = await app.snapshot();
        return s.region({ x: Math.floor(s.cols / 2), y: 3, width: Math.floor(s.cols / 2), height: s.rows - 8 }).join('\n');
      };
      await sleep(1000);
      mark = lines(log).length;
      const before = await demo();
      await sleep(2500);
      expect((await app.snapshot()).contains(taglineOf('Snake')), 'Snake is still lit').toBe(true);
      expect(await demo(), 'the demo runs').not.toBe(before);
      const during = lines(log).slice(mark);
      expect(during.filter((l) => l.t === 'play').map((l) => l.clip), 'cues while only a preview ran').toEqual([]);
      expect(during.filter((l) => l.t === 'loop'), 'music changes while only a preview ran').toEqual([]);

      // Playing: the launch, then the game's own cues and its music.
      await app.key('enter');
      await app.waitForText('How to play', { timeoutMs: 5000 });
      mark = lines(log).length;
      await app.key('enter');
      await until(() => plays(log, mark).includes('game.launch'), 'the launch cue');
      // The run starts with the first steering key.
      await sleep(1200);
      await app.key('right');
      await sleep(200);
      await app.key('down');
      await until(() => plays(log, mark).some((c) => c.startsWith('snake/')), "one of Snake's own cues", 15_000);
      await until(() => lines(log).slice(mark).find((l) => l.t === 'loop' && l.clip === 'mood:arcade'), 'the arcade music', 15_000);
      await shot(app, 'audio-120x40-playing');

      // The pause menu: its cue, and M, which it answers in the menu itself.
      await app.key('esc');
      const menu = await app.waitForText('PAUSED · Snake', { timeoutMs: 5000 });
      await until(() => plays(log, mark).includes('game.pause'), 'the pause cue');
      expect(menu.text()).not.toMatch(/muted ·/);
      await shot(app, 'audio-120x40-pause-menu');
      await app.key('m');
      await app.waitForText(/muted · \d+:\d\d/, { timeoutMs: 5000 });
      await until(() => lines(log).slice(mark).filter((l) => l.t === 'loop').at(-1)?.clip === null, 'the music to stop');
      await app.key('m');
      await app.waitFor((s) => s.contains('PAUSED · Snake') && !s.contains('muted ·'), { timeoutMs: 5000, what: 'unmuted from the pause menu' });

      // Leaving the game: the hub theme is back.
      mark = lines(log).length;
      await app.key('q');
      await app.waitFor((s) => s.contains('How to play') && !s.contains('PAUSED'), { timeoutMs: 8000, what: 'the page of Snake again' });
      await until(() => lines(log).slice(mark).find((l) => l.t === 'loop' && l.clip === 'mood:hub'), 'the hub music again', 15_000);
      await quitHub(app, 'q');
      expectCleanExit(app);
      // The player was closed with the hub.
      expect(lines(log).at(-1)).toEqual({ t: 'close' });
    } finally {
      await app.close();
    }
  }, 120_000);

  it('m mutes and unmutes, the volume slider works, and both are still set after a restart', async () => {
    const { home, log, env } = soundHome();
    let app = await startSudocade(home, ['hub'], { env });
    try {
      await booted(app);
      await until(() => plays(log).includes('duck.quack'), 'the hello');
      await until(() => lines(log).find((l) => l.t === 'loop' && l.clip === 'mood:hub'), 'the hub music', 15_000);
      // Effects at 70% and master at 80%: a cue plays at (0.7² × 0.8²).
      await app.key('up');
      const first = await until(() => lines(log).find((l) => l.t === 'play' && l.clip === 'nav.move'), 'a move cue');
      expect(first.volume).toBeCloseTo(0.49 * 0.64, 2);

      // Mute: the bar says so, the music stops, nothing more is played.
      await app.key('m');
      await waitMuted(app, true);
      await until(() => lines(log).at(-1)?.t === 'loop' && lines(log).at(-1)?.clip === null, 'the music to stop');
      let mark = lines(log).length;
      await app.key('down');
      await app.key('2');
      await app.key('1');
      await sleep(400);
      expect(plays(log, mark), 'cues while muted').toEqual([]);
      await until(() => config(home).audio?.muted === true, 'mute to be saved');

      // Unmute: the music comes back and cues play again.
      await app.key('m');
      await waitMuted(app, false);
      await until(() => lines(log).slice(mark).find((l) => l.t === 'loop' && l.clip === 'mood:hub'), 'the music to return');
      await waitForHome(app, 5000);
      await app.key('right');
      await until(() => plays(log, mark).includes('nav.category'), 'a cue after unmuting');

      // Settings › Sound: the volume down to 40%, in eight steps.
      await openSound(app, 'On', '80%');
      await shot(app, 'audio-120x40-settings-sound');
      await app.key('down');
      for (let i = 0; i < 8; i++) await app.key('left');
      await app.waitFor((s) => rowSays(s, 'Volume', '40%'), { timeoutMs: 5000, what: 'the volume at 40%' });
      await until(() => Math.abs(Number(config(home).audio?.master) - 0.4) < 1e-9, 'the volume to be saved');
      // The player was told: the music's level and the next cue are quieter.
      mark = lines(log).length;
      await app.key('1');
      const quiet = await until(() => lines(log).slice(mark).find((l) => l.t === 'play' && l.clip === 'nav.section'), 'a cue at the new volume');
      expect(quiet.volume).toBeCloseTo(0.49 * 0.16, 2);

      // Muted at exit, and still muted (with the volume) on the next start.
      await app.key('m');
      await waitMuted(app, true);
      await until(() => config(home).audio?.muted === true, 'mute to be saved');
      await quitHub(app, 'q');
      expectCleanExit(app);
      await app.close();

      const log2 = `${log}.2`;
      app = await startSudocade(home, ['hub'], { env: { SUDOCADE_FAKE_AUDIO: log2 } });
      await booted(app, true);
      expect(config(home).audio).toMatchObject({ muted: true, master: 0.4, musicSource: 'procedural' });
      await app.key('down');
      await app.key('2');
      await sleep(600);
      expect(plays(log2), 'cues in a hub that starts muted').toEqual([]);
      expect(lines(log2).some((l) => l.t === 'loop' && l.clip !== null), 'music in a hub that starts muted').toBe(false);
      await app.key('m');
      await waitMuted(app, false);
      await openSound(app, 'On', '40%');
      await quitHub(app, 'q');
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 120_000);

  for (const [cols, rows] of [
    [80, 24],
    [120, 40],
    [200, 60],
  ] as const) {
    it(`says muted in the bar and in Settings › Sound at ${cols}×${rows}`, async () => {
      const { home, env } = soundHome();
      const app = await startSudocade(home, ['hub'], { env, cols, rows });
      try {
        await booted(app);
        await app.key('m');
        // The word is whole, beside the name of the console.
        expect((await waitMuted(app, true)).lines[0]).toMatch(/Games.*\bmuted\b/);
        await shot(app, `audio-${cols}x${rows}-muted`);
        expect((await openSound(app, 'Off', '80%')).contains(OFF_FOR_THIS_RUN)).toBe(false);
        await shot(app, `audio-${cols}x${rows}-settings-sound-muted`);
        await app.key('m');
        await app.waitFor((s) => rowSays(s, 'Sound', 'On') && !saysMuted(s), { timeoutMs: 5000, what: 'Settings › Sound with sound again' });
        await shot(app, `audio-${cols}x${rows}-settings-sound`);
        await quitHub(app, 'q');
        expectCleanExit(app);
      } finally {
        await app.close();
      }
    }, 60_000);
  }

  it('a hub whose sound is turned off for the run says so in Settings › Sound', async () => {
    const home = makeHubHome();
    homes.push(home);
    // No SUDOCADE_FAKE_AUDIO: the harness home (SUDOCADE_NO_WINDOWS) is an automated run, so sound is off.
    const app = await startSudocade(home, ['hub']);
    try {
      await waitForHome(app);
      await openSound(app, 'On', '80%');
      await app.waitForText(OFF_FOR_THIS_RUN, { timeoutMs: 3000 });
      await shot(app, 'audio-120x40-sound-off');
      await quitHub(app, 'q');
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 60_000);
});
