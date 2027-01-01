// The whole hub (`sudocade hub` from source) in the harness pty: Home on five terminal profiles at
// 80×24, 120×40 and 160×48, every screen by its key and by the mouse, a demo running on a shelf, and
// a clean quit (terminal restored, no echoed replies). Then the shell's own journeys: help over a
// running game (closing it leaves the pause menu), alerts held during a classic game, the compact
// alert row over a game at 80×24, the idle attract reel, and Home → shelf → page → play → pause →
// Settings → quit with the mouse alone. Windows are faked (SUDOCADE_NO_WINDOWS): nothing outside the
// pty is touched. Skipped when there is no pty (no python3).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { MULTI_CLICK_MS } from '../engine/contracts/index.js';
import { ptySupported } from '../engine/testing/paths.js';
import type { PtyOptions, PtySession } from '../engine/testing/pty.js';
import { eventsOf, findFrames, recordingFromEvents } from '../engine/testing/recording.js';
import type { ScreenSnapshot } from '../engine/testing/screen.js';
import { HUB_GAMES } from '../games/catalog.js';
import { SETTINGS_VERSION, TOAST_TTL_MS } from './contracts/index.js';
import { atHome, cellOf, clickText, codexHookEvent, expectCleanExit, makeHubHome, playGame, quitHub, settled, shot, showInShelf, startSudocade, taglineOf, until, waitForHome, lineWords, type HubHome } from './testing/hub-harness.js';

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

/** The screens in the order of their number keys. */
const TABS = ['Games', 'Sessions', 'Friends', 'My Duck', 'Trophies', 'Rivals', 'Settings'] as const;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Whole frames (DEC 2026) the hub wrote after the mark `from`. */
function framesSince(app: PtySession, from: string): number {
  const rec = recordingFromEvents(app.events);
  const at = eventsOf(rec, 'mark').find((m) => m.label === from)?.t;
  expect(at, `mark ${from}`).toBeDefined();
  return findFrames(rec).frames.filter((f) => f.t > at!).length;
}

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)]!;
}

describe.skipIf(!ptySupported())('the hub under the harness', () => {
  // 'windows-terminal' is Windows Terminal as a Linux program sees it under WSL (CR-16); the native
  // Windows console path has no pty here and rests on unit tests with fakes.
  for (const profile of ['ghostty', 'kitty', 'wezterm', 'terminal-app', 'windows-terminal'] as const satisfies readonly NonNullable<PtyOptions['profile']>[]) {
    it(`boots on ${profile} at 80×24, grows to 120×40 and 160×48, and quits clean`, async () => {
      const h = home();
      const app = await startSudocade(h, ['hub'], { profile, cols: 80, rows: 24 });
      try {
        const small = await waitForHome(app);
        expect(small.buffer).toBe('alternate');
        expect(small.text()).toMatch(/\d+ games/);
        // Every tab is on the first row, whole, at the smallest usual size.
        expect(small.lines[0]).toMatch(/Games +Sessions +Friends +My Duck +Trophies +Rivals +Settings/);
        await shot(app, `boot-${profile}-80x24`);
        await app.resize(120, 40);
        // Each wait looks for the new layout (the keys on the last row), not just the new size.
        await app.waitFor((s) => s.cols === 120 && atHome(s) && s.lines[39]!.includes('Search'), { timeoutMs: 5000, what: 'the 120×40 layout' });
        await shot(app, `boot-${profile}-120x40`);
        await app.resize(160, 48);
        await app.waitFor((s) => s.cols === 160 && atHome(s) && s.lines[47]!.includes('Search'), { timeoutMs: 5000, what: 'the 160×48 layout' });
        await shot(app, `boot-${profile}-160x48`);
        await quitHub(app, 'q');
        expectCleanExit(app);
      } finally {
        await app.close();
      }
    }, 90_000);
  }

  it('visits every tab by its number key, by a click and by Tab, and a click on Games goes home', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub']);
    try {
      await waitForHome(app);
      for (const [i, name] of TABS.entries()) {
        await app.key(String(i + 1));
        await app.waitFor((s) => sectionShown(s, name), { timeoutMs: 5000, what: `${name} by its key` });
        await shot(app, `section-${i + 1}-${name.toLowerCase().replace(' ', '-')}`);
      }
      await app.key('1');
      for (const name of TABS.slice(1)) {
        await waitForHome(app, 5000);
        await clickText(app, name);
        await app.waitFor((s) => sectionShown(s, name), { timeoutMs: 5000, what: `${name} by a click` });
        await clickText(app, 'Games', 'Sessions');
      }
      await waitForHome(app, 5000);
      for (const name of [...TABS.slice(1), 'Games'] as const) {
        await app.key('tab');
        await app.waitFor((s) => sectionShown(s, name), { timeoutMs: 5000, what: `${name} by Tab` });
      }
      await quitHub(app, 'q');
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 90_000);

  it('keeps a theme picked in Settings across restarts', async () => {
    const h = home();
    const first = await startSudocade(h, ['hub']);
    try {
      await waitForHome(first);
      await openLook(first);
      // ←→ change the theme at once.
      await first.key('right');
      await first.waitForText('Claude Ember', { timeoutMs: 3000 });
      await until(() => existsSync(join(h.sudocade, 'config.json')) && readFileSync(join(h.sudocade, 'config.json'), 'utf8').includes('claude-ember'), 'the theme saved');
      await quitHub(first, 'q');
      expectCleanExit(first);
    } finally {
      await first.close();
    }
    const saved = JSON.parse(readFileSync(join(h.sudocade, 'config.json'), 'utf8')) as { theme?: string };
    expect(saved.theme).toBe('claude-ember');
    const second = await startSudocade(h, ['hub']);
    try {
      await waitForHome(second);
      const s = await openLook(second);
      await shot(second, 'settings-theme-persisted');
      expect(s.contains('Claude Ember')).toBe(true);
      await quitHub(second, 'q');
      expectCleanExit(second);
    } finally {
      await second.close();
    }
  }, 90_000);

  it('animates the demo of the chosen game on its shelf and stops it when the hub loses focus', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub']);
    try {
      await waitForHome(app);
      await showInShelf(app, 'Cloud Hopper');
      // The demo's screen, inside its bezel, right of the list.
      const box = { x: 54, y: 12, width: 60, height: 22 };
      await settled(app, (s) => s.contains(taglineOf('Cloud Hopper')), { what: 'the shelf' });
      const first = (await app.snapshot()).region(box).join('\n');
      await app.waitFor((s) => s.region(box).join('\n') !== first, { timeoutMs: 3000, what: 'the demo moving' });
      await shot(app, 'preview-demo');
      // Unfocused: the demo stops; nothing is drawn while the window is in the background.
      await app.focus(false);
      await sleep(400);
      const frozen = await app.snapshot();
      await app.mark('unfocused');
      await sleep(1200);
      expect((await app.snapshot()).text()).toBe(frozen.text());
      expect(framesSince(app, 'unfocused'), 'frames written without focus').toBe(0);
      await app.focus(true);
      await app.waitFor((s) => s.region(box).join('\n') !== frozen.region(box).join('\n'), { timeoutMs: 3000, what: 'the demo again with the focus back' });
      await quitHub(app, 'q');
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 90_000);

  // SH-02: closing the help sheet over a running game resumed it at once (31 frames in the next
  // second; the bird crashed). It now leaves the game paused under the pause menu.
  it('F1 over a running Cloud Hopper shows its keys; Esc leaves the pause menu, and nothing moves for a second', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub']);
    try {
      await waitForHome(app);
      await playGame(app, 'Cloud Hopper');
      await app.waitForText('GET READY', { timeoutMs: 8000 });
      await app.key('space');
      await sleep(250);
      await app.key('f1');
      const sheet = await app.waitForText('Everywhere', { timeoutMs: 3000 });
      // SH-13: the game's own keys (in the case they are typed) and the hub keys that work while playing.
      expect(sheet.contains('Cloud Hopper')).toBe(true);
      expect(sheet.text()).toMatch(/Space .*Flap/);
      expect(sheet.contains('F3')).toBe(true);
      expect(sheet.contains('Switch the screen')).toBe(false);
      // SH-12: the hint bar has the sheet's keys, not the game's.
      expect(sheet.lines.at(-1)).toMatch(/Esc +Close/);
      await shot(app, 'play-help-over-game');
      await app.key('escape');
      const menu = await app.waitFor((s) => s.contains('PAUSED · Cloud Hopper') && !s.contains('Everywhere'), { timeoutMs: 3000, what: 'the pause menu after the sheet closed' });
      expect(menu.contains('Resume')).toBe(true);
      await shot(app, 'play-help-closed-paused');
      await app.waitForIdle(500, { timeoutMs: 5000 });
      await app.mark('paused');
      const before = (await app.snapshot()).text();
      await sleep(1000);
      expect((await app.snapshot()).text()).toBe(before);
      expect(framesSince(app, 'paused'), 'frames written while paused').toBe(0);
      // Resume is the player's choice.
      await app.key('escape');
      await app.waitFor((s) => !s.contains('PAUSED · Cloud Hopper'), { timeoutMs: 3000, what: 'resumed' });
      await quitHub(app);
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 90_000);

  // SH-03: an alert raised while a classic game owned the terminal expired unseen (4 s) under it.
  it('shows a needs-you alert that arrived during a classic game within a second of coming back', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub'], { cols: 100, rows: 34 });
    try {
      // Block Drop is a classic game: it takes the whole window.
      await waitForHome(app);
      await playGame(app, 'Block Drop');
      await app.waitFor((s) => !atHome(s) && s.contains('PRESS SPACE TO START'), { timeoutMs: 30_000, what: 'the classic Block Drop' });
      await codexHookEvent(h, 'start', { session_id: 'codex-thread-7', cwd: '/work/infra' });
      await codexHookEvent(h, 'permission', { session_id: 'codex-thread-7', cwd: '/work/infra', tool_name: 'Bash', tool_input: { command: 'terraform apply' } });
      // Longer than a toast lives: one raised under the classic game would be gone by now.
      await sleep(TOAST_TTL_MS + 500);
      expect((await app.snapshot()).contains('infra needs you')).toBe(false);
      await app.key('q');
      await waitForHome(app, 15_000);
      // The bar says who waits all along: the alert is the one that says what for.
      await app.waitFor((s) => s.contains('infra needs you: '), { timeoutMs: 1000, what: 'the held alert within 1 s of coming back' });
      // SH-09: the sentence is whole, and the key that jumps is on the card (once it has slid in).
      await app.waitFor((s) => /infra needs you: permission to +J\b.*\n.* use Bash\b/.test(lineWords(s)), { timeoutMs: 1000, what: 'the whole card with its key' });
      await shot(app, 'classic-back-held-alert');
      await quitHub(app, 'q');
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 120_000);

  // SH-04: three needs-you boxes covered half of an 80×24 board.
  it('folds three alerts over a running Snake at 80×24 into one row off the board; a right click dismisses, a click jumps', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub'], { cols: 80, rows: 24 });
    try {
      await waitForHome(app);
      await playGame(app, 'Snake');
      await app.waitForText('READY?', { timeoutMs: 8000 });
      await app.key('right');
      await app.waitFor((s) => !s.contains('READY?'), { timeoutMs: 3000, what: 'snake running' });
      for (const [i, name] of ['infra', 'web-app', 'api-server'].entries()) {
        await codexHookEvent(h, 'start', { session_id: `codex-t-${i}`, cwd: `/work/${name}` });
        await codexHookEvent(h, 'permission', { session_id: `codex-t-${i}`, cwd: `/work/${name}`, tool_name: 'Bash', tool_input: { command: 'make deploy' } });
      }
      const three = await settled(app, (s) => s.contains(/3 (sessions )?need you/), { timeoutMs: 8000, what: 'one row for three alerts' });
      await shot(app, 'play-compact-alert-80x24');
      // One alert row, not three boxes (each would say what its session needs).
      expect(three.lines.filter((l) => /need you/.test(l))).toHaveLength(1);
      expect(three.contains('needs you:')).toBe(false);
      const row = three.lines.findIndex((l) => l.includes('need you'));
      const at = { x: [...three.lines[row]!.slice(0, three.lines[row]!.indexOf('need you'))].length, y: row };
      offTheBoard(three, at);
      expect(three.lines[row]).not.toContain('…');
      // The hint row offers the jump key while someone waits (DEC-2).
      expect(three.lines.at(-1)).toMatch(/F3 +Jump/);
      await app.click(at.x, at.y, { button: 'right' });
      await app.waitFor((s) => !s.contains('need you'), { timeoutMs: 3000, what: 'the alert row dismissed by a right click' });
      expect((await app.snapshot()).contains('PAUSED')).toBe(false);
      // A new alert comes back as a row; a click on it pauses the game and jumps (fake windows).
      await codexHookEvent(h, 'start', { session_id: 'codex-t-9', cwd: '/work/docs' });
      await codexHookEvent(h, 'permission', { session_id: 'codex-t-9', cwd: '/work/docs', tool_name: 'Bash', tool_input: { command: 'ls' } });
      const again = await app.waitFor((s) => s.contains('docs needs you'), { timeoutMs: 8000, what: 'the next alert' });
      const docs = again.find('docs needs you')!;
      offTheBoard(again, docs);
      await app.click(docs.x, docs.y);
      await app.waitForText('PAUSED · Snake', { timeoutMs: 5000 });
      const log = join(h.sudocade, 'log', 'hub.log');
      for (let i = 0; i < 80 && !readFileSync(log, 'utf8').includes('windows: codex-codex-t-9 →'); i++) await sleep(100);
      expect(readFileSync(log, 'utf8')).toContain('windows: codex-codex-t-9 →');
      await shot(app, 'play-compact-alert-jumped');
      await quitHub(app);
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 120_000);

  // SH-05 (DEC-19): the idle attract reel, with the idle time set low in the temporary home's config.
  it('starts the attract reel after preview.attractAfterMs without input, over the whole window, and Enter plays the demo on screen', async () => {
    const h = home();
    writeFileSync(join(h.sudocade, 'config.json'), JSON.stringify({ v: SETTINGS_VERSION, preview: { attractAfterMs: 1500 } }));
    const app = await startSudocade(h, ['hub']);
    try {
      await waitForHome(app);
      const reel = await app.waitFor(onReel, { timeoutMs: 10_000, what: 'the reel after 1.5 s without input' });
      // The whole window: no tabs, no keys but the one that plays.
      expect(atHome(reel)).toBe(false);
      expect(reel.contains('Settings')).toBe(false);
      // The demo itself runs in the window.
      const stage = { x: 10, y: 11, width: 100, height: 24 };
      await app.waitFor((s) => onReel(s) && s.region(stage).join('\n') !== reel.region(stage).join('\n'), { timeoutMs: 8000, what: 'the demo drawing' });
      await shot(app, 'attract-reel');
      await app.key('enter');
      const playing = await app.waitFor((s) => !onReel(s) && !atHome(s) && /Esc +Pause/.test(s.lines.at(-1) ?? ''), { timeoutMs: 8000, what: 'the game of the reel' });
      // The key row names a game of the hub.
      expect(HUB_GAMES.map((e) => e.info.title)).toContain(playing.lines.at(-1)!.trim().split(/ {2,}/).at(-1));
      // Past the launch wipe (at most 300 ms): the game itself is on screen.
      await sleep(500);
      await shot(app, 'attract-enter-plays');
      await quitHub(app);
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 120_000);

  // Without colours the reel's title is text, so this one can tell which game is on.
  it('steps the reel with ←/→, f opens the page of the game on screen, and any other key only ends it', async () => {
    const h = home();
    writeFileSync(join(h.sudocade, 'config.json'), JSON.stringify({ v: SETTINGS_VERSION, preview: { attractAfterMs: 1500 } }));
    const app = await startSudocade(h, ['hub'], { env: { NO_COLOR: '1' } });
    const next = (not: string | undefined, what: string): Promise<ScreenSnapshot> => app.waitFor((s) => onReel(s) && reelTitle(s) !== undefined && reelTitle(s) !== not, { timeoutMs: 10_000, what });
    try {
      await waitForHome(app);
      const first = reelTitle(await next(undefined, 'the reel after 1.5 s without input'))!;
      await app.key('right');
      const second = reelTitle(await next(first, 'the next demo'))!;
      await app.key('left');
      await app.waitFor((s) => onReel(s) && reelTitle(s) === first, { timeoutMs: 3000, what: 'the previous demo' });
      await app.key('right');
      await app.waitFor((s) => onReel(s) && reelTitle(s) === second, { timeoutMs: 3000, what: 'the next demo again' });
      await app.key('f');
      const page = await settled(app, (s) => !onReel(s) && s.contains('How to play'), { timeoutMs: 1200, what: 'the page of the reel’s game' });
      expect(page.contains(second)).toBe(true);
      expect(page.contains(taglineOf(second))).toBe(true);
      // Idle again: the reel returns. Any other key only ends it (2 would open Sessions).
      await app.waitFor(onReel, { timeoutMs: 10_000, what: 'the reel again' });
      await app.key('2');
      const back = await settled(app, (s) => !onReel(s) && s.contains('How to play'), { timeoutMs: 1200, what: 'the page after another key' });
      expect(back.contains(second)).toBe(true);
      await quitHub(app, 'q');
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 120_000);

  // SH-16: at 80×24 there was no quit target for the mouse, and the pause menu's rows could not be
  // clicked (the game only got presses and releases, never the click a row picks on).
  it('goes Home → shelf → page → play → pause → resume → Settings → quit at 80×24 with clicks and the wheel only', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub'], { cols: 80, rows: 24 });
    /** Clicks the lit card in the middle of the deck and reads the shelf it opens. */
    const openCard = async (): Promise<ScreenSnapshot> => {
      await waitForHome(app, 5000);
      await app.click(40, 12);
      return settled(app, (s) => s.lines[0]!.includes('‹Games') && s.contains('Favorite'), { timeoutMs: 5000, what: 'the shelf of the lit card' });
    };
    const list = (s: ScreenSnapshot): string => s.region({ x: 0, y: 5, width: 40, height: 17 }).join('\n').replace(/[▀▄█]/g, ' ');
    try {
      await waitForHome(app);
      // The wheel turns the deck, a click on the card in the middle opens it, a click on the bar goes back.
      const first = await openCard();
      expect(first.contains('Cloud Hopper')).toBe(true);
      await app.click(3, 0);
      await waitForHome(app, 5000);
      await app.run('scroll down 40 12 1');
      await sleep(400);
      expect(list(await openCard())).not.toBe(list(first));
      await app.click(3, 0);
      await waitForHome(app, 5000);
      await app.run('scroll up 40 12 1');
      await sleep(400);
      expect(list(await openCard())).toBe(list(first));
      // A click lights a game, a second click (not a double click) opens its page.
      await clickText(app, 'Cloud Hopper');
      await app.waitForText(taglineOf('Cloud Hopper'), { timeoutMs: 3000 });
      await sleep(MULTI_CLICK_MS + 100);
      await clickText(app, 'Cloud Hopper');
      await app.waitForText('How to play', { timeoutMs: 3000 });
      await clickText(app, 'Play');
      await app.waitForText('GET READY', { timeoutMs: 8000 });
      // Pause from the key row, resume from the menu's own row.
      await clickText(app, 'Pause', 'Esc');
      await app.waitForText('PAUSED · Cloud Hopper', { timeoutMs: 3000 });
      const resume = await cellOf(app, 'Resume');
      expect(resume.y, 'the row of the menu, not the key row').toBeLessThan(23);
      await app.click(resume.x, resume.y);
      await app.waitFor((s) => !s.contains('PAUSED · Cloud Hopper'), { timeoutMs: 3000, what: 'resumed by a click on the menu row' });
      await shot(app, 'mouse-journey-playing');
      // Pause again and leave through the menu.
      await clickText(app, 'Pause', 'Esc');
      await app.waitForText('PAUSED · Cloud Hopper', { timeoutMs: 3000 });
      await clickText(app, 'Exit game');
      // Back on the page the game was started from, then up to Home by the bar.
      await app.waitForText('How to play', { timeoutMs: 5000 });
      await app.click(3, 0);
      await app.waitFor((s) => s.lines[0]!.includes('‹Games') && s.contains('Favorite') && !s.contains('How to play'), { timeoutMs: 3000, what: 'the shelf' });
      await app.click(3, 0);
      await waitForHome(app, 3000);
      await clickText(app, 'Settings');
      await app.waitFor((s) => sectionShown(s, 'Settings'), { timeoutMs: 5000, what: 'Settings' });
      await shot(app, 'mouse-journey-settings');
      await app.click(3, 0);
      await waitForHome(app, 3000);
      // SH-16: a way to quit for the mouse, at the smallest usual size: the last line of the search.
      await clickText(app, 'Search');
      await app.waitForText('Find a game, a session, a screen', { timeoutMs: 3000 });
      await app.run('scroll down 40 14 60');
      await app.waitForText('Quit Sudocade', { timeoutMs: 3000 });
      await shot(app, 'mouse-journey-quit');
      await clickText(app, 'Quit Sudocade');
      await app.waitForExit({ timeoutMs: 10_000 });
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 120_000);

  // SH-21: section switches at 160×48 took up to 19 ms from key to paint (target 16 ms) and nothing
  // measured it. A wall-clock check, so it runs only with SUDOCADE_PERF=1 on a quiet machine, like
  // src/tui/testing/perf.test.ts. React runs its production build, as in the shipped bundle
  // (tsdown defines NODE_ENV there).
  it.runIf(process.env.SUDOCADE_PERF === '1')('switches sections 1 ↔ 6 at 160×48 with an input-to-paint p95 of 16 ms or less (SUDOCADE_PERF=1)', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub'], { cols: 160, rows: 48, env: { NODE_ENV: 'production' } });
    try {
      await waitForHome(app);
      await sleep(1000);
      const latency: Record<'1' | '7', number[]> = { '1': [], '7': [] };
      const ROUNDS = 44;
      const WARM_UP = 4;
      for (let round = 0; round < ROUNDS; round++) {
        for (const key of ['7', '1'] as const) {
          const from = app.events.length;
          await app.key(key);
          await app.waitFor((s) => sectionShown(s, key === '7' ? 'Settings' : 'Games'), { timeoutMs: 3000, what: `section ${key}` });
          const since = app.events.slice(from);
          const sent = since.find((e) => e.type === 'in');
          const painted = since.find((e) => e.type === 'out' && sent !== undefined && e.t >= sent.t);
          expect(sent, 'the key was sent').toBeDefined();
          expect(painted, 'the hub painted').toBeDefined();
          if (round >= WARM_UP) latency[key].push(painted!.t - sent!.t);
          // Let the preview and the frame pacing settle, so each sample starts from an idle hub.
          await sleep(120);
        }
      }
      for (const key of ['1', '7'] as const) {
        const ms = latency[key];
        const summary = `key ${key}: p50 ${percentile(ms, 0.5).toFixed(1)} ms, p95 ${percentile(ms, 0.95).toFixed(1)} ms, max ${Math.max(...ms).toFixed(1)} ms over ${ms.length} switches`;
        console.log(`input-to-paint at 160×48, ${summary}`);
        expect(percentile(ms, 0.95), summary).toBeLessThanOrEqual(16);
      }
      await quitHub(app, 'q');
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 180_000);
});

/** Checks that the alert at `at` lies beside or above Snake's board, whose frame is whole. */
function offTheBoard(s: ScreenSnapshot, at: { readonly x: number; readonly y: number }): void {
  const rows = s.lines.map((l) => [...l]);
  const top = s.lines.findIndex((l) => /╭─+ (SNAKE|Level \d)/.test(l));
  expect(top, `the board's top:\n${s.text()}`).toBeGreaterThanOrEqual(0);
  const left = rows[top]!.indexOf('╭');
  const right = rows[top]!.lastIndexOf('╮');
  const bottom = rows.findIndex((l, y) => y > top && l[left] === '╰');
  expect(bottom, `the board's bottom:\n${s.text()}`).toBeGreaterThan(top);
  for (let y = top + 1; y < bottom; y++) expect(`${rows[y]![left]}${rows[y]![right]}`, `the board's sides on row ${y}`).toBe('││');
  expect(at.x > right || at.y < top, `the alert at ${at.x},${at.y} is off the board (rows ${top}–${bottom}, columns ${left}–${right})`).toBe(true);
}

/** The reel is on. */
const onReel = (s: ScreenSnapshot): boolean => s.contains('Press Enter to play');

/** The title over the reel's demo, on a terminal without colours (elsewhere it is drawn). */
function reelTitle(s: ScreenSnapshot): string | undefined {
  const titles = HUB_GAMES.map((e) => e.info.title);
  return s.lines.slice(0, 10).map((l) => l.trim()).find((l) => titles.includes(l));
}

/** Opens Settings → Look. */
async function openLook(app: PtySession): Promise<ScreenSnapshot> {
  await app.key('7');
  await app.waitFor((s) => sectionShown(s, 'Settings'), { timeoutMs: 5000, what: 'Settings' });
  // Look is the first topic.
  await app.key('enter');
  return app.waitForText('Theme', { timeoutMs: 5000 });
}

/** Whether the screen `section` is up. Friends and Rivals are told by what they are about, not by their layout. */
function sectionShown(s: ScreenSnapshot, section: (typeof TABS)[number]): boolean {
  if (section === 'Games') return atHome(s);
  if (atHome(s)) return false;
  const nobody = s.contains('Nobody is working');
  switch (section) {
    case 'Sessions':
      return nobody;
    case 'Friends':
      return s.contains(/friend/i) && !s.contains('About');
    case 'My Duck':
      return s.contains('Hatch it');
    case 'Trophies':
      return s.contains(/\d+ of \d+/);
    case 'Rivals':
      return !nobody && s.contains(/rival|claude|codex/i);
    case 'Settings':
      return s.contains('Look') && s.contains('About');
  }
}
