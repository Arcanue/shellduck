// AI opponents in the real hub (`sudocade hub` from source in the harness pty, windows faked): whole
// Tic-Tac-Toe rounds against the FAKE claude and the FAKE codex (tests/providers), every way a move
// can fail ending in a visible toast with the match going on, the Rivals pages showing what
// the CLIs really say at 80x24, 120x40 and 200x60, the choices and the usage kept across a restart,
// and no opponent process left behind or listed as a session. PATH holds the fakes and the system
// directories only: no real CLI runs and no token is spent. Skipped without a pty.
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import type { PtySession } from '../../engine/testing/pty.js';
import type { ScreenSnapshot } from '../../engine/testing/screen.js';
import { installFakeAi, type FakeAi, type FakeLogEntry, type FakeScript } from '../../../tests/providers/fakes.js';
import { codexHookEvent, expectCleanExit, makeHubHome, quitHub, says, settled, shot, startSudocade, words, type HubHome } from '../testing/hub-harness.js';

const HOOK_WRITER = join(REPO_ROOT, 'plugin-codex', 'bin', 'sudocade-report');
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

let homes: HubHome[] = [];
let fakes: FakeAi[] = [];
afterEach(() => {
  // Nothing a test started may outlive it, even when the test failed half way.
  for (const f of fakes)
    for (const pid of f.alive()) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Gone already.
      }
    }
  for (const h of homes) h.cleanup();
  homes = [];
  fakes = [];
});
function setup(scripts: { readonly claude?: FakeScript; readonly codex?: FakeScript } = {}, which: { readonly claude?: boolean; readonly codex?: boolean } = {}): { readonly h: HubHome; readonly fake: FakeAi } {
  const h = makeHubHome();
  homes.push(h);
  const fake = installFakeAi(h.dir, which);
  fakes.push(fake);
  fake.script(scripts);
  return { h, fake };
}
const hub = (h: HubHome, fake: FakeAi, cols = 120, rows = 40, env: Readonly<Record<string, string>> = {}): Promise<PtySession> => startSudocade(h, ['hub'], { cols, rows, env: { ...fake.env, SUDOCADE_INTRO: '0', ...env } });

/** The words in the column where the toasts are (the right 48 columns; over a game they have no frame), wrapped lines joined. */
function boxes(s: ScreenSnapshot): string[] {
  const column = s.region({ x: Math.max(0, s.cols - 48), y: 0, width: Math.min(48, s.cols), height: s.rows });
  return [column.join(' ').replace(/[\u2580-\u259f]/gu, ' ').replace(/\s+/g, ' ').trim()];
}
const boxed = (s: ScreenSnapshot, text: string): boolean => boxes(s).some((b) => b.includes(text));

/** What the Opponent page says before a match against `who` can be started. */
const costs = (who: 'Claude' | 'Codex'): string => `This match spends tokens. Every move ${who} makes is one small model request through your ${who === 'Claude' ? 'Claude Code' : 'Codex'} sign-in.`;
/** Waits until the Opponent page offers `who` and says what the match costs. */
const offers = (app: PtySession, who: 'Claude' | 'Codex'): Promise<ScreenSnapshot> => app.waitFor((s) => /(Play|Continue) against/.test(s.text()) && s.contains(`against ${who}`) && says(costs(who))(s), { timeoutMs: 8000, what: `the match against ${who} and what it costs` });

/** Clicks `text`, once it is there (a page may still be coming in). */
async function clickText(app: PtySession, text: string, dx = 1): Promise<void> {
  const at = (await app.waitFor((s) => s.contains(text), { timeoutMs: 5000, what: `"${text}"` })).find(text);
  await app.click(at!.x + dx, at!.y);
}

/** From Home: looks through the shelves for the game and opens its page. */
async function openGame(app: PtySession, title: string): Promise<void> {
  await app.waitForText('Next tab', { timeoutMs: 30_000 });
  for (let i = 0; i < 12; i++) {
    await app.key('enter');
    await app.waitFor(says('‹Games', 'Favorite'), { timeoutMs: 5000, what: 'a shelf' });
    await sleep(250);
    if ((await app.snapshot()).contains(title)) {
      await clickText(app, title);
      await sleep(250);
      // The first click chooses a game, a click on the chosen one opens it.
      if (!says('How to play')(await app.snapshot())) await app.key('enter');
      await app.waitFor(says('How to play', 'Opponent'), { timeoutMs: 5000, what: `the page of ${title}` });
      return;
    }
    await app.key('escape');
    await app.waitForText('Next tab', { timeoutMs: 5000 });
    await app.key('left');
    await sleep(350);
  }
  expect.fail(`${title} is on no shelf`);
}

/** From Home: a game's Opponent page, once the providers answered their check. */
async function openOpponent(app: PtySession, title: string): Promise<ScreenSnapshot> {
  await openGame(app, title);
  await clickText(app, 'Opponent');
  // The page takes no Play for its first half second (a doubled Enter must not run through it).
  await sleep(600);
  return settled(app, (s) => says('‹Games', 'Built-in bot · Easy', 'Codex')(s) && /(Play|Resume) against/.test(s.text()) && !s.contains('checking'), { timeoutMs: 10_000, what: 'the Opponent page with the answers of the providers' });
}

/** Esc until Home is back. */
async function goHome(app: PtySession): Promise<void> {
  for (let i = 0; i < 6 && !(await app.snapshot()).contains('Next tab'); i++) {
    await app.key('escape');
    await sleep(350);
  }
  await app.waitForText('Next tab', { timeoutMs: 4000 });
}

/** The rivals in the order of the deck. */
const DECK = ['bot', 'claude', 'codex'] as const;
/** Opens Rivals, moves the deck to `rival` and opens its page. The names are drawn in pixels: the page is told by its text. */
async function openRival(app: PtySession, rival: (typeof DECK)[number], ready: (s: ScreenSnapshot) => boolean = () => true): Promise<ScreenSnapshot> {
  await app.key('6');
  await app.waitFor((s) => says('Open')(s) && !s.contains('Next tab') && !s.contains('Favorite'), { timeoutMs: 5000, what: 'the deck of rivals' });
  for (const _ of DECK) await app.key('left');
  for (let i = 0; i < DECK.indexOf(rival); i++) await app.key('right');
  await app.key('enter');
  // The tab says it before the page has rippled in.
  return settled(app, (s) => says('‹Rivals')(s) && !s.contains('Checking') && ready(s), { timeoutMs: 10_000, what: `the page of ${rival}` });
}

const roundOver = (s: ScreenSnapshot): boolean => /Enter: next round|You win!|\bDraw\b(?!s)/.test(s.text());
const myTurn = (s: ScreenSnapshot): boolean => s.contains('Your move');
const DIGITS = ['5', '1', '9', '3', '7', '2', '8', '4', '6'];

/**
 * Plays Tic-Tac-Toe as X: whenever it is X's move, the next digit (a taken cell changes nothing and
 * the next digit follows). Returns at the end of a round, or when `until` says so. `seen` collects
 * every boxed text shown on the way (the toasts).
 */
async function playRound(app: PtySession, options: { readonly seen?: Set<string>; readonly until?: () => boolean; readonly turnTimeoutMs?: number } = {}): Promise<ScreenSnapshot> {
  let last: ScreenSnapshot | undefined;
  for (let i = 0; i < 40; i++) {
    const s = await app.waitFor((x) => myTurn(x) || roundOver(x), { timeoutMs: options.turnTimeoutMs ?? 12_000, what: 'my move or the end of the round' });
    last = s;
    for (const b of boxes(s)) options.seen?.add(b);
    if (roundOver(s) || options.until?.() === true) return s;
    await app.key(DIGITS[i % DIGITS.length]!);
    await sleep(350);
    for (const b of boxes(await app.snapshot())) options.seen?.add(b);
  }
  expect.fail(`the round never ended:\n${last?.text() ?? ''}`);
}

/**
 * Starts the next round of a finished one, and returns once it is on screen. Tic-Tac-Toe ignores
 * Enter for half a second after a round ends (the winning line is being drawn) although its status
 * line already offers it, so one Enter is not enough: Enter is pressed again until the finished
 * round has left the screen. An Enter too many lands in the new round, where it places X at the
 * cursor or does nothing, like any other move these tests make.
 */
async function nextRound(app: PtySession): Promise<ScreenSnapshot> {
  expect(roundOver(await app.snapshot()), 'a round is over').toBe(true);
  for (let i = 0; i < 12; i++) {
    await app.key('enter');
    const s = await app.waitFor((x) => !roundOver(x), { timeoutMs: 1500, what: 'the next round' }).catch(() => undefined);
    if (s !== undefined) return s;
  }
  expect.fail(`the next round never started:\n${(await app.snapshot()).text()}`);
}

const of = (log: readonly FakeLogEntry[], cli: 'claude' | 'codex', event: string): FakeLogEntry[] => log.filter((e) => e.cli === cli && e.event === event);
/** The choice in a fake's answer (Claude's structured output, or the JSON text Codex wrote). */
function choiceOf(answer: FakeLogEntry): string | undefined {
  if (answer.choiceId !== undefined) return answer.choiceId;
  try {
    return (JSON.parse(answer.text ?? '') as { choiceId?: string }).choiceId;
  } catch {
    return undefined;
  }
}

/** Every answer of the fake is one of the candidates it was asked to choose from. */
function expectAnswersAreCandidates(log: readonly FakeLogEntry[], cli: 'claude' | 'codex'): number {
  const asks = of(log, cli, 'ask');
  const answers = of(log, cli, 'answer');
  expect(asks.length, `${cli} was asked for moves`).toBeGreaterThanOrEqual(2);
  expect(answers.length).toBe(asks.length);
  for (const [i, ask] of asks.entries()) {
    expect(ask.ids!.length, 'a request has at least two candidates (a forced move is not asked)').toBeGreaterThanOrEqual(2);
    for (const id of ask.ids!) expect(id).toMatch(/^cell-[1-9]$/);
    expect(ask.ids).toContain(choiceOf(answers[i]!));
  }
  return asks.length;
}

function usageOf(h: HubHome): Record<string, { matches: number; moves: number; fallbacks: number; tokens: number; costUsd: number }> {
  return (JSON.parse(readFileSync(join(h.sudocade, 'store', 'providers.json'), 'utf8')) as { usage: Record<string, { matches: number; moves: number; fallbacks: number; tokens: number; costUsd: number }> }).usage;
}
const sessionFiles = (h: HubHome): string[] => ['sessions', 'inbox'].flatMap((d) => (existsSync(join(h.sudocade, d)) ? readdirSync(join(h.sudocade, d)).filter((f) => /\.(json|evt)$/.test(f)) : []));

describe.skipIf(!ptySupported())('AI opponents in the hub (fake claude and codex on PATH)', () => {
  it('plays a whole Tic-Tac-Toe round against Claude chosen on the Opponent page: one warm process, never a session, usage kept', async () => {
    const { h, fake } = setup({ claude: { version: '2.1.353', hookWriter: HOOK_WRITER }, codex: { signedIn: false } });
    // The hub's own environment holds the player's settings for the CLI (here: Claude Code on
    // Bedrock, a key for Codex) and, as when it is started from inside an agent session, variables
    // of that session.
    const PLAYER = { CLAUDE_CODE_USE_BEDROCK: '1', CODEX_API_KEY: 'the-players-own-codex-key' };
    const OUTER = { CLAUDE_CODE_MESSAGING_TOKEN: 'outer-messaging-token', CLAUDE_CODE_CHILD_SESSION: '1', CODEX_SANDBOX: 'seatbelt' };
    let app = await hub(h, fake, 120, 40, { ...PLAYER, ...OUTER });
    let moves = 0;
    try {
      const options = await openOpponent(app, 'Tic-Tac-Toe');
      expect(words(options)).toMatch(/Built-in bot · Normal +free/);
      expect(words(options)).toMatch(/Claude +Haiku · uses tokens/);
      expect(words(options)).toMatch(/Codex +not signed in/);
      expect(options.contains('Play against Built-in bot · Easy')).toBe(true);
      expect(says('spends tokens')(options)).toBe(false);
      await shot(app, 'opponent-ttt-bot-120x40');
      // Nothing was started to show this: the checks are the CLIs' own version and sign-in commands.
      expect(fake.started()).toEqual([]);
      expect(of(fake.log(), 'claude', 'ask')).toEqual([]);

      await clickText(app, 'Claude');
      await offers(app, 'Claude');
      await shot(app, 'opponent-ttt-claude-120x40');
      expect(fake.started()).toEqual([]);

      await clickText(app, 'Play against Claude');
      // The whole sentence: the game comes in with a ripple, so for a moment only part of it is there.
      await app.waitFor((s) => myTurn(s) && boxed(s, 'Tic-Tac-Toe against Claude (Haiku): every move it makes spends tokens.'), { timeoutMs: 15_000, what: 'the match with its cost toast' });
      // The cost was on screen before the first request.
      expect(of(fake.log(), 'claude', 'ask')).toEqual([]);
      await shot(app, 'play-ttt-claude-start-toast-120x40');

      const end = await playRound(app);
      expect(roundOver(end)).toBe(true);
      expect(end.contains('Claude')).toBe(true);
      await shot(app, 'play-ttt-claude-round-over-120x40');

      const log = fake.log();
      moves = expectAnswersAreCandidates(log, 'claude');
      // One warm process for the match, started with the marker, in the hub's own empty directory.
      const starts = of(log, 'claude', 'start');
      expect(starts.length).toBe(1);
      expect(starts[0]!.env).toMatchObject({ SUDOCADE_INTERNAL: '1', CLAUDE_GAME_INTERNAL: '1' });
      // It has the player's own CLI settings (a secret is reported as "(set)" only), and nothing of
      // an agent session: not what this test put into the hub's environment, and not what the hub
      // inherited when this test itself runs inside one.
      expect(starts[0]!.env).toMatchObject({ CLAUDE_CODE_USE_BEDROCK: '1', CODEX_API_KEY: '(set)' });
      for (const name of [...Object.keys(OUTER), 'CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_PROJECT_DIR', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_PLUGIN_ROOT', 'SUDOCADE_CLAUDE_MOD', 'CODEX_THREAD_ID']) expect(starts[0]!.env![name], name).toBeUndefined();
      expect(realpathSync(starts[0]!.cwd!)).toBe(realpathSync(join(h.sudocade, 'ai')));
      expect(starts[0]!.argv).toEqual(expect.arrayContaining(['-p', '--model', 'haiku', '--json-schema', '--no-session-persistence']));
      expect(fake.alive('claude')).toEqual(starts.map((e) => e.pid));
      // The prompt is the public state and the candidates, nothing else.
      for (const ask of of(log, 'claude', 'ask')) {
        expect(ask.prompt).toContain('You play O.');
        expect(ask.prompt).not.toContain(h.dir);
      }
      // The opponent process ran the player's status hook like any Claude session would, and the
      // hook wrote nothing: an opponent is never a session.
      expect(of(log, 'claude', 'hook').map((e) => e.status)).toEqual([0]);
      expect(sessionFiles(h)).toEqual([]);
      // Beside a game this wide the sessions are a strip of lights at the edge, one for each.
      const lights = (s: ScreenSnapshot): number => s.region({ x: s.cols - 4, y: 0, width: 4, height: s.rows - 1 }).filter((l) => /[○●▲◆✕]/.test(l)).length;
      expect(lights(await app.snapshot())).toBe(0);
      // The same hook does record a real session (no marker): the list is alive, and still shows no opponent.
      await codexHookEvent(h, 'start', { session_id: 'real-session-1', cwd: join(h.dir, 'my-project'), hook_event_name: 'SessionStart' });
      const listed = await app.waitFor((s) => lights(s) > 0, { timeoutMs: 8000, what: 'the light of the real session' });
      // One light: the real session. The opponent process is not a second one.
      expect(lights(listed)).toBe(1);

      // A second round in the same match keeps the same process. It was really played: Claude,
      // who starts it, was asked for more moves.
      await nextRound(app);
      const second = await playRound(app);
      expect(roundOver(second)).toBe(true);
      expect(of(fake.log(), 'claude', 'start').length).toBe(1);
      expect(of(fake.log(), 'claude', 'ask').length, 'moves asked for in the second round').toBeGreaterThan(moves);
      moves = expectAnswersAreCandidates(fake.log(), 'claude');

      await quitHub(app);
      expectCleanExit(app);
    } finally {
      await app.close();
    }
    // The match's process ended with the hub, and what it used is on disk.
    await sleep(300);
    expect(fake.alive()).toEqual([]);
    expect(usageOf(h).claude).toMatchObject({ matches: 1, moves, fallbacks: 0, tokens: moves * 321 });
    expect(usageOf(h).claude!.costUsd).toBeCloseTo(moves * 0.0012, 6);

    // A new hub: the game still plays against Claude, and Claude's page shows what it used.
    app = await hub(h, fake);
    try {
      // Home starts on Continue. That match spends tokens too: Enter leads to the page that says so, not into the game.
      await app.waitFor((s) => s.contains('Next tab') && s.contains('Tic-Tac-Toe'), { timeoutMs: 30_000, what: 'Continue on Home' });
      await app.key('enter', 'enter');
      await offers(app, 'Claude');
      await sleep(900);
      expect((await app.snapshot()).contains('Continue against Claude'), 'still asking').toBe(true);
      expect(fake.started('claude').length).toBe(1);
      await goHome(app);
      const page = await openRival(app, 'claude', says('So far'));
      expect(words(page)).toContain(`So far ${(moves * 321).toLocaleString('en-US').replace(/,/g, ' ')} tokens in 1 match`);
      await shot(app, 'rivals-claude-usage-120x40');
      await quitHub(app, 'q');
      expectCleanExit(app);
    } finally {
      await app.close();
    }
    expect(fake.started('claude').length).toBe(1);
  }, 150_000);

  it('plays against Codex as the default opponent with the model picked on its page; both survive a restart', async () => {
    const { h, fake } = setup({ codex: { version: '0.179.0', hookWriter: HOOK_WRITER } });
    let app = await hub(h, fake);
    // The fake catalog lists Astra, Luna (small: the recommended one) and Old Luna.
    const model = { label: 'GPT Old Luna', id: 'gpt-old-luna' };
    try {
      await app.waitForText('Next tab', { timeoutMs: 30_000 });
      const page = await openRival(app, 'codex', (s) => s.contains('Make default') && s.contains('Model ·'));
      expect(words(page)).toMatch(/Every move spends tokens\. After [\d ]+ in a match, the bot takes over\./);
      expect(page.contains('Model · GPT Fake Luna'), 'the small model is in use').toBe(true);
      await clickText(app, 'Make default');
      await app.waitFor(says('Your default rival'), { timeoutMs: 4000, what: 'Codex is the default' });
      // The models, one key each: every one the catalog lists, and round again.
      await app.key('down');
      const offered: string[] = [];
      let last = 'GPT Fake Luna';
      for (let i = 0; i < 3; i++) {
        await app.key('right');
        const s = await app.waitFor((x) => x.contains('Model ·') && !x.contains(`Model · ${last}`), { timeoutMs: 4000, what: 'the next model' });
        last = /Model · (.+?) *(›|\u2580|$)/m.exec(s.text())![1]!.trim();
        offered.push(last);
      }
      expect([...offered].sort(), 'a model the catalog hides is not offered').toEqual(['GPT Fake Astra', 'GPT Fake Luna', model.label]);
      for (let i = 0; i < 3 && last !== model.label; i++) {
        await app.key('right');
        last = offered[(offered.indexOf(last) + 1) % 3]!;
        await app.waitForText(`Model · ${last}`, { timeoutMs: 4000 });
      }
      await shot(app, 'rivals-codex-default-120x40');
      expect(fake.started()).toEqual([]);

      // Play on the game's page: the default opponent spends tokens, so Enter does not start the
      // match. It opens the game's Opponent page, which says what the match costs; a doubled Enter
      // does not run through it.
      await goHome(app);
      await openGame(app, 'Tic-Tac-Toe');
      await app.key('enter', 'enter');
      const asked = await offers(app, 'Codex');
      expect(words(asked)).toMatch(new RegExp(`Codex +${model.label} · uses tokens`));
      await shot(app, 'opponent-ttt-codex-default-120x40');
      await sleep(900);
      const waiting = await app.snapshot();
      expect(waiting.contains('Play against Codex'), `the page is still open:\n${waiting.text()}`).toBe(true);
      expect(myTurn(waiting)).toBe(false);
      expect(fake.started()).toEqual([]);
      // The Enter on the page, deliberately: the match starts, and says again what it means.
      await app.key('enter');
      // The whole sentence: the game comes in with a ripple, so for a moment only part of it is there.
      await app.waitFor((s) => myTurn(s) && boxed(s, `Tic-Tac-Toe against Codex (${model.label}): every move it makes spends tokens.`), { timeoutMs: 15_000, what: 'the match with its cost toast' });
      const end = await playRound(app);
      expect(end.contains('Codex')).toBe(true);
      await shot(app, 'play-ttt-codex-round-over-120x40');

      const log = fake.log();
      expectAnswersAreCandidates(log, 'codex');
      const starts = of(log, 'codex', 'start');
      expect(starts.length).toBe(1);
      expect(starts[0]!.argv).toEqual(['app-server']);
      expect(starts[0]!.env).toMatchObject({ SUDOCADE_INTERNAL: '1' });
      expect(realpathSync(starts[0]!.cwd!)).toBe(realpathSync(join(h.sudocade, 'ai')));
      // One thread for the match, on the picked model, read-only and never asking for approval.
      const threads = of(log, 'codex', 'thread');
      expect(threads.length).toBe(1);
      expect(threads[0]!.params).toMatchObject({ model: model.id, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true });
      for (const ask of of(log, 'codex', 'ask')) expect(ask).toMatchObject({ schema: true, effort: 'low' });
      // Its status hook ran and wrote nothing.
      expect(of(log, 'codex', 'hook').map((e) => e.status)).toEqual([0]);
      expect(sessionFiles(h)).toEqual([]);
      expect(fake.alive('codex').length).toBe(1);

      // Back to the hub: the match is paused, not over, and its process stays (warm) until it ends.
      await quitHub(app);
      expectCleanExit(app);
    } finally {
      await app.close();
    }
    await sleep(300);
    expect(fake.alive()).toEqual([]);
    expect(usageOf(h).codex).toMatchObject({ matches: 1, fallbacks: 0 });

    app = await hub(h, fake);
    try {
      await app.waitForText('Next tab', { timeoutMs: 30_000 });
      const page = await openRival(app, 'codex', says('Your default rival', 'Model ·'));
      expect(page.contains(`Model · ${model.label}`), `the model ${model.label} is still picked`).toBe(true);
      expect(page.contains('Make default')).toBe(false);
      await quitHub(app, 'q');
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 150_000);

  it('says so, and lets the built-in bot move, when Claude answers illegally, with garbage, crashes or takes too long; the match goes on', async () => {
    // Every second move goes wrong, each in its own way; the slow one runs into the 15 s limit.
    const { h, fake } = setup({ claude: { modes: ['illegal', 'good', 'garbage', 'good', 'crash', 'good', 'slow', 'good'], mode: 'good' } });
    const app = await hub(h, fake);
    const seen = new Set<string>();
    const EXPECTED = [
      'Claude picked a move that is not legal. The built-in bot (Normal) moved instead.',
      "Claude's answer could not be read. The built-in bot (Normal) moved instead.",
      'Claude stopped unexpectedly. The built-in bot (Normal) moved instead.',
      'Claude took longer than 15 s. The built-in bot (Normal) moved instead.',
    ];
    const shown = (text: string): boolean => [...seen].some((b) => b.includes(text));
    try {
      await openOpponent(app, 'Tic-Tac-Toe');
      await clickText(app, 'Claude');
      await offers(app, 'Claude');
      await app.key('enter');
      await app.waitFor((s) => myTurn(s), { timeoutMs: 15_000, what: 'the match' });
      // Rounds until every failure was met and a good move followed the last one. Every pass of
      // the loop is a round that was really played: the next one starts only once it is on screen.
      const asked = (): number => of(fake.log(), 'claude', 'ask').length;
      let rounds = 0;
      for (; rounds < 8 && asked() < 9; rounds++) {
        const before = asked();
        const s = await playRound(app, { seen, until: () => asked() >= 9, turnTimeoutMs: 25_000 });
        for (const [i, text] of EXPECTED.entries()) if (boxed(s, text)) await shot(app, `play-ttt-fallback-${['illegal', 'garbage', 'crash', 'timeout'][i]}-120x40`);
        expect(asked(), `round ${rounds + 1} asked Claude for moves`).toBeGreaterThan(before);
        if (roundOver(s) && asked() < 9) await nextRound(app);
      }
      expect(asked(), `nine moves were asked for in ${rounds} rounds`).toBeGreaterThanOrEqual(9);
      for (const text of EXPECTED) expect(shown(text), `a toast said: ${text}\nseen: ${[...seen].join(' | ')}`).toBe(true);
      // After the last failure Claude was asked again and its answer was the move: the match went on.
      const log = fake.log();
      const asks = of(log, 'claude', 'ask');
      expect(asks.slice(0, 8).map((a) => a.mode)).toEqual(['illegal', 'good', 'garbage', 'good', 'crash', 'good', 'slow', 'good']);
      expect(asks.at(-1)!.mode).toBe('good');
      const good = of(log, 'claude', 'answer').filter((a) => /^cell-[1-9]$/.test(choiceOf(a) ?? ''));
      expect(good.length).toBeGreaterThanOrEqual(4);
      // The process that crashed and the one that was too slow were replaced; one runs now.
      expect(fake.started('claude').length).toBe(3);
      expect(fake.alive('claude').length).toBe(1);
      await quitHub(app);
      expectCleanExit(app);
    } finally {
      await app.close();
    }
    await sleep(300);
    expect(fake.alive()).toEqual([]);
    const usage = usageOf(h).claude!;
    expect(usage).toMatchObject({ matches: 1, fallbacks: 4 });
    expect(usage.moves).toBeGreaterThanOrEqual(4);
  }, 180_000);

  // The page changes while it is open (the checks answer, the choice moves) over a picture that never
  // stands still: every row, the cost and the button must stay readable all the time.
  it.each([
    [80, 24],
    [120, 40],
  ] as const)('keeps the Opponent page whole while the choice moves at %ix%i, and a match started from it says what it costs', async (cols, rows) => {
    const { h, fake } = setup({ claude: { version: '2.1.353' }, codex: { signedIn: false } });
    const app = await hub(h, fake, cols, rows);
    const whole = (s: ScreenSnapshot, picked: string): void => {
      for (const row of [/Built-in bot · Easy +free/, /Built-in bot · Normal +free/, /Built-in bot · Hard +free/, /Claude +Haiku · uses tokens/, /Codex +not signed in/]) expect(words(s)).toMatch(row);
      expect(s.contains(`Play against ${picked}`), `${picked} on the button:\n${s.text()}`).toBe(true);
      expect(says('‹Games')(s)).toBe(true);
      expect(words(s)).toMatch(/Enter +Play +Esc +Back/);
    };
    try {
      whole(await openOpponent(app, 'Tic-Tac-Toe'), 'Built-in bot · Easy');
      await sleep(900);
      whole(await app.snapshot(), 'Built-in bot · Easy');
      for (let i = 0; i < 3; i++) await app.key('down');
      whole(await offers(app, 'Claude'), 'Claude');
      await sleep(600);
      whole(await app.snapshot(), 'Claude');
      await shot(app, `opponent-ttt-claude-${cols}x${rows}`);
      expect(fake.started()).toEqual([]);

      // A rival that cannot play: the page says why and does not start anything.
      await app.key('down');
      const codex = await app.waitForText('Play against Codex', { timeoutMs: 4000 });
      expect(words(codex)).toMatch(/Codex not signed in .*Run `codex login` in a terminal/);
      await app.key('enter');
      await sleep(400);
      expect((await app.snapshot()).contains('Play against Codex')).toBe(true);
      await app.key('up');
      await app.waitForText('Play against Claude', { timeoutMs: 4000 });

      // Left, and opened again: the choice was kept.
      await app.key('escape');
      await app.waitFor(says('How to play', 'Opponent'), { timeoutMs: 4000, what: 'the page of the game back' });
      await clickText(app, 'Opponent');
      await sleep(600);
      whole(await offers(app, 'Claude'), 'Claude');

      // Enter plays: the cost is on screen before the first request, at this size too.
      await app.key('enter');
      // The whole sentence: the game comes in with a ripple, so for a moment only part of it is there.
      await app.waitFor((s) => myTurn(s) && boxed(s, 'Tic-Tac-Toe against Claude (Haiku): every move it makes spends tokens.'), { timeoutMs: 15_000, what: 'the match with its cost toast' });
      expect(of(fake.log(), 'claude', 'ask')).toEqual([]);
      await shot(app, `play-ttt-claude-start-toast-${cols}x${rows}`);
      const end = await playRound(app);
      expect(roundOver(end)).toBe(true);
      await shot(app, `play-ttt-claude-round-over-${cols}x${rows}`);
      expectAnswersAreCandidates(fake.log(), 'claude');
      expect(fake.started('claude').length).toBe(1);
      await quitHub(app, 'ctrl+c');
      expectCleanExit(app);
    } finally {
      await app.close();
    }
    await sleep(300);
    expect(fake.alive()).toEqual([]);
  }, 120_000);

  it('needs no colour: with NO_COLOR the states, the choices and the cost of a match are all said in text, at 80x24', async () => {
    const { h, fake } = setup({ claude: { version: '2.1.353' }, codex: { signedIn: false } });
    const app = await hub(h, fake, 80, 24, { NO_COLOR: '1' });
    /** Cells drawn in a colour of their own. */
    const coloured = (s: ScreenSnapshot): number => s.cells.flat().filter((c) => c.fg.mode !== 'default' || c.bg.mode !== 'default').length;
    /** What marks a row besides its text: the sign in front of it and the attributes of its cells. */
    const marks = (s: ScreenSnapshot, test: RegExp): string => {
      const y = s.lines.findIndex((l, i) => i > 0 && test.test(l));
      expect(y, `${String(test)} on screen:\n${s.text()}`).toBeGreaterThanOrEqual(0);
      const row = s.cells[y]!;
      return `${/^\s*›/.test(s.lines[y]!) ? 'sign ' : ''}${row.some((c) => c.inverse) ? 'inverse ' : ''}${row.some((c) => c.bold) ? 'bold ' : ''}${row.some((c) => c.underline) ? 'underline' : ''}`.trim();
    };
    try {
      await app.waitForText('Next tab', { timeoutMs: 30_000 });
      // The deck: names and states in words.
      await app.key('6');
      const deck = await app.waitFor((s) => says('Bot', 'Your default rival')(s), { timeoutMs: 10_000, what: 'the deck' });
      expect(coloured(deck), 'no cell has a colour').toBe(0);
      await app.key('right');
      await app.key('right');
      await app.waitFor(says('Not signed in'), { timeoutMs: 10_000, what: 'Codex on the deck' });
      await shot(app, 'rivals-deck-nocolour-80x24');
      await app.key('escape');
      await app.waitForText('Next tab', { timeoutMs: 4000 });
      const page = await openRival(app, 'claude', (s) => s.contains('Make default') && s.contains('Model · Haiku'));
      expect(coloured(page), 'no cell has a colour').toBe(0);
      expect(page.contains('Claude')).toBe(true);
      expect(words(page)).toMatch(/Offered in games +On/);
      expect(words(page)).toMatch(/Every move spends tokens\. After [\d ]+ in a match, the bot takes over\./);
      await shot(app, 'rivals-claude-nocolour-80x24');

      // The Opponent page: who is picked, what it costs and what Play does are text too.
      await goHome(app);
      await openOpponent(app, 'Tic-Tac-Toe');
      for (let i = 0; i < 3; i++) await app.key('down');
      const chooser = await offers(app, 'Claude');
      expect(coloured(chooser), 'no cell has a colour').toBe(0);
      expect(words(chooser)).toMatch(/Claude +Haiku · uses tokens/);
      expect(words(chooser)).toMatch(/Built-in bot · Normal +free/);
      expect(words(chooser)).toMatch(/Codex +not signed in/);
      expect(marks(chooser, /Claude +Haiku/), 'the picked opponent is marked').not.toBe(marks(chooser, /Codex +not/));
      await shot(app, 'opponent-ttt-claude-nocolour-80x24');
      expect(fake.started()).toEqual([]);
      await goHome(app);
      await quitHub(app, 'q');
      expectCleanExit(app);
    } finally {
      await app.close();
    }
    expect(fake.started()).toEqual([]);
  }, 90_000);

  it('shows what the CLIs really say at 80x24, 120x40 and 200x60, and follows them on Check again', async () => {
    // Claude Code is installed but signed out; Codex is not installed at all.
    const { h, fake } = setup({ claude: { version: '2.1.353', signedIn: false } }, { codex: false });
    const app = await hub(h, fake, 80, 24);
    try {
      await app.waitForText('Next tab', { timeoutMs: 30_000 });
      for (const [cols, rows] of [
        [80, 24],
        [120, 40],
        [200, 60],
      ] as const) {
        await app.resize(cols, rows);
        await sleep(300);
        const bot = await openRival(app, 'bot');
        expect(says('Your default rival')(bot)).toBe(true);
        expect(bot.contains('Strength · Easy')).toBe(true);
        expect(bot.contains('tokens')).toBe(false);
        await shot(app, `rivals-bot-${cols}x${rows}`);
        await goHome(app);
        // A rival that cannot play says why and what to do, and cannot become the default.
        const claude = await openRival(app, 'claude', says('Not signed in'));
        expect(words(claude)).toContain('Run `claude` in a terminal and sign in (/login).');
        expect(claude.contains('Check again')).toBe(true);
        expect(claude.contains('Make default')).toBe(false);
        await shot(app, `rivals-claude-signed-out-${cols}x${rows}`);
        await goHome(app);
        const codex = await openRival(app, 'codex', says('Not installed'));
        expect(words(codex)).toContain('Install the Codex CLI, then check again.');
        expect(codex.contains('Check again')).toBe(true);
        expect(codex.contains('Make default')).toBe(false);
        await shot(app, `rivals-codex-not-installed-${cols}x${rows}`);
        await goHome(app);
      }
      // The player signs in (the fake now says so); Check again asks the CLI and the page follows.
      fake.script({ claude: { version: '2.1.353', signedIn: true } });
      await openRival(app, 'claude', says('Not signed in'));
      await clickText(app, 'Check again');
      const ready = await app.waitFor((s) => s.contains('Make default') && s.contains('Model · Haiku'), { timeoutMs: 10_000, what: 'Claude ready after Check again' });
      expect(says('Not signed in')(ready)).toBe(false);
      await shot(app, 'rivals-claude-ready-200x60');
      // None of this started an opponent or asked a model anything.
      const log = fake.log();
      expect(fake.started()).toEqual([]);
      expect(log.filter((e) => e.event === 'ask')).toEqual([]);
      expect(log.filter((e) => e.cli === 'claude').map((e) => e.event)).toEqual(expect.arrayContaining(['version', 'auth-status']));
      // On a game's Opponent page the same truth: Codex cannot be picked.
      await goHome(app);
      const options = await openOpponent(app, 'Tic-Tac-Toe');
      expect(words(options)).toMatch(/Codex +not installed/);
      expect(words(options)).toMatch(/Claude +Haiku · uses tokens/);
      await shot(app, 'opponent-ttt-codex-not-installed-200x60');
      await goHome(app);
      await quitHub(app, 'q');
      expectCleanExit(app);
    } finally {
      await app.close();
    }
    expect(fake.started()).toEqual([]);
  }, 150_000);

  // Every other harness test of the hub runs on a machine that may have the real CLIs. A hub in a
  // test run (windows faked) must not start them: only a run that brought its own, and says so with
  // SUDOCADE_FAKE_AI_DIR (`fake.env`), has opponents that are CLIs.
  it('in a test run that brought no CLIs of its own, starts none of those on PATH and says so', async () => {
    const { h, fake } = setup({ claude: { version: '2.1.353', signedIn: true }, codex: { version: '0.150.0', signedIn: true } });
    // The fakes stand in for a machine's real CLIs: on PATH, but the run does not say they are its own.
    // (Without the variable they log to $HOME/fake-ai, which is `fake.dir`.)
    expect(fake.dir).toBe(join(h.dir, 'fake-ai'));
    const app = await startSudocade(h, ['hub'], { cols: 120, rows: 40, env: { PATH: fake.path, SUDOCADE_INTRO: '0' } });
    try {
      await app.waitForText('Next tab', { timeoutMs: 30_000 });
      // Both have a problem, in words.
      const claude = await openRival(app, 'claude', says('Claude Code is not started in a test run.'));
      expect(says('Has a problem')(claude)).toBe(true);
      expect(claude.contains('Make default')).toBe(false);
      await shot(app, 'rivals-claude-test-run-120x40');
      await goHome(app);
      const codex = await openRival(app, 'codex', says('Codex is not started in a test run.'));
      expect(says('Has a problem')(codex)).toBe(true);
      // Check again asks nothing either.
      await clickText(app, 'Check again');
      await sleep(600);
      // The Opponent page offers neither, and a match is against the built-in bot.
      await goHome(app);
      const options = await openOpponent(app, 'Tic-Tac-Toe');
      expect(words(options)).not.toMatch(/uses tokens/);
      expect(options.contains('Play against Built-in bot · Easy')).toBe(true);
      await goHome(app);
      await quitHub(app, 'q');
      expectCleanExit(app);
    } finally {
      await app.close();
    }
    // Not a version, not a sign-in check, not a match process: nothing on PATH was started.
    expect(fake.log()).toEqual([]);
    expect(existsSync(join(fake.dir, 'log.ndjson'))).toBe(false);
  }, 90_000);
});
