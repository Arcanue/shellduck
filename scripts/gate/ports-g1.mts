// Ports gate G1 + G2: every game of the hub catalog, from its page in the hub, in the pty harness.
// For each game: a shelf has it, the live demo on its page animates inside the preview budget, Enter
// plays it over the hub's key row, inputs (keys and a click) change the screen, Esc opens the pause
// menu, `s` saves and returns to the page, Continue on Home names it, and Enter there resumes it;
// saved again from the resumed game, the save holds the same state (restore identity, CR-09).
//
//   npx tsx scripts/gate/ports-g1.mts [profile] [WxH] [game,game,...]   -> $SUDOCADE_GATE_OUT/ports-g1-<profile>-<WxH>.json
// Exit code 1 when a game fails a step. PNGs of the preview and of play go to $SUDOCADE_GATE_OUT.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { demoSlot } from '../../src/hub/app/ui/sizes.ts';
import { previewByteBudget } from '../../src/hub/preview.ts';
import { inGame, leaveGame, openGamePage, pauseGame, quitHub, showContinue, waitForHome, spawnPty, makeHome, SUDOCADE, dump, sleep, log, cleanup, restoreCheck, echoCheck, violations, writeResult, type PtySession, type ScreenSnapshot } from './lib.mts';

const profile = (process.argv[2] ?? 'ghostty') as any;
const [cols, rows] = (process.argv[3] ?? '120x40').split('x').map(Number) as [number, number];
const only = process.argv[4]?.split(',');
/** The preview rule of src/hub/preview.ts: an average frame budget and a slot repaint at most, both scaled to the slot. */
const slot = demoSlot({ width: cols, height: rows });
const { avgBytes: PREVIEW_AVG, peakBytes: PREVIEW_PEAK } = previewByteBudget(slot ?? { width: 0, height: 0 });
/** Phase 1 games keep no Continue save; the ported games must. */
const PHASE1 = new Set(['cloud-hopper', 'snake', 'tic-tac-toe']);

interface GameStep {
  id: string;
  title: string;
  /** Keys sent while playing (any key may be a click written as 'click:x,y' relative to the screen). */
  keys: string[];
  /**
   * Save paths a bot seat may change in the moment between resuming and the pause menu (a turn-based
   * game resumes running): the restore identity check allows these and nothing else.
   */
  botMoves?: RegExp;
}
const GAMES: GameStep[] = [
  { id: 'cloud-hopper', title: 'Cloud Hopper', keys: ['space', 'space', 'space'] },
  { id: 'snake', title: 'Snake', keys: ['down', 'right', 'up', 'right'] },
  { id: 'tic-tac-toe', title: 'Tic-Tac-Toe', keys: ['5', '1', '3'] },
  { id: 'token-muncher', title: 'Token Muncher', keys: ['left', 'up', 'right', 'down'] },
  { id: 'byte-runner', title: 'Byte Runner', keys: ['right', 'space', 'right', 'space'] },
  { id: 'block-drop', title: 'Block Drop', keys: ['left', 'up', 'space', 'right', 'space'] },
  { id: 'chess', title: 'Chess', keys: ['enter', 'e', '2', 'e', '4', 'enter'] },
  { id: 'four-in-a-row', title: 'Four in a Row', keys: ['right', 'space', '4'] },
  { id: 'sudoku', title: 'Sudoku', keys: ['right', 'down', '5', 'down', '3'] },
  { id: 'merge-up', title: 'Merge Up', keys: ['left', 'up', 'right', 'down'] },
  { id: 'bug-sweeper', title: 'Bug Sweeper', keys: ['space', 'right', 'down', 'space'] },
  // The bot seat may lock its hidden throw in the frames before the pause menu opens.
  { id: 'rps', title: 'Rock Paper Scissors', keys: ['r', 'p', 's'], botMoves: /^\$\.(locked|lockFrames|hidden)\[1\]/ },
  { id: 'hangman', title: 'Hangman', keys: ['e', 'a', 't'] },
];

function framesBetween(app: PtySession, a: string, b: string): { frames: number; ms: number; bytes: number; maxFrame: number } {
  const ev = app.events as any[];
  const ta = ev.find((e) => e.type === 'mark' && e.label === a)?.t;
  const tb = ev.find((e) => e.type === 'mark' && e.label === b)?.t;
  let frames = 0;
  let bytes = 0;
  let maxFrame = 0;
  let cur = 0;
  for (const e of ev) {
    if (e.type !== 'out' || e.t < ta || e.t > tb) continue;
    const s = Buffer.from(e.bytes).toString('latin1');
    bytes += s.length;
    cur += s.length;
    const n = s.split('\x1b[?2026l').length - 1;
    frames += n;
    if (n > 0) { maxFrame = Math.max(maxFrame, cur); cur = 0; }
  }
  return { frames, ms: tb - ta, bytes, maxFrame };
}

/**
 * Where two saves of one game differ, beyond what time alone changes: numbers that moved by at most
 * `frames` (step counters, clocks, animation timers) are allowed; any other difference (a board, a
 * score, a move list, a word) is listed by its path.
 */
function stateDiffs(a: unknown, b: unknown, frames: number, path = '$', out: string[] = []): string[] {
  if (out.length >= 8) return out;
  if (typeof a === 'number' && typeof b === 'number') {
    if (a !== b && !(Math.abs(b - a) <= frames && Number.isInteger(a) && Number.isInteger(b))) out.push(`${path}: ${a} -> ${b}`);
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push(`${path}: length ${a.length} -> ${b.length}`);
    else a.forEach((x, i) => stateDiffs(x, b[i], frames, `${path}[${i}]`, out));
    return out;
  }
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) stateDiffs((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], frames, `${path}.${k}`, out);
    return out;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${path}: ${JSON.stringify(a)?.slice(0, 40)} -> ${JSON.stringify(b)?.slice(0, 40)}`);
  return out;
}

const results: any[] = [];
const tag = `${profile}-${cols}x${rows}`;
// One hub (and one throwaway home) per game: a stuck game cannot desync the next one.
for (const g of GAMES) {
  if (only && !only.includes(g.id)) continue;
  const h = makeHome('portsg1');
  const app = await spawnPty([...SUDOCADE, 'hub'], { cols, rows, profile, env: h.env, timeoutMs: 120_000 });
  try {
    await waitForHome(app, 20_000);
    const r: any = { id: g.id, steps: {} };
    const ok = (k: string, v: boolean, extra?: unknown): void => { r.steps[k] = v; if (!v) { r.failed ??= []; r.failed.push(extra === undefined ? k : `${k}: ${JSON.stringify(extra)}`); } };
    try {
      ok('picked', await openGamePage(app, g.title).then(() => true).catch(() => false));
      await sleep(1500);
      await app.mark(`${g.id}-p0`);
      const samples = new Set<string>();
      for (let i = 0; i < 8; i++) { samples.add((await app.snapshot()).text()); await sleep(400); }
      await app.mark(`${g.id}-p1`);
      r.previewDistinct = samples.size;
      r.preview = framesBetween(app, `${g.id}-p0`, `${g.id}-p1`);
      r.previewFps = +(r.preview.frames / (r.preview.ms / 1000)).toFixed(1);
      r.previewBytesPerFrame = r.preview.frames > 0 ? Math.round(r.preview.bytes / r.preview.frames) : 0;
      ok('previewMoves', samples.size >= 2, { distinct: samples.size });
      // c7: a preview that should move sends at least 4 frames a second (title cards included).
      ok('previewFps', r.previewFps >= 4, { fps: r.previewFps });
      // Preview rule (c7, src/hub/preview.ts): about 4 KB a frame on average, a slot repaint at most.
      // The Phase 1 games are held to this by c7-budget.mts (which measures present() rows, not stdout bytes, and passes);
      // here they are only reported.
      if (PHASE1.has(g.id)) r.phase1PreviewBytes = { avg: r.previewBytesPerFrame, max: r.preview.maxFrame, avgBudget: PREVIEW_AVG };
      else ok('previewBudget', r.previewBytesPerFrame <= PREVIEW_AVG && r.preview.maxFrame <= PREVIEW_PEAK, { avg: r.previewBytesPerFrame, max: r.preview.maxFrame, avgBudget: PREVIEW_AVG, peakBudget: PREVIEW_PEAK });
      await dump(app, `ports-g1-${tag}-preview-${g.id}`, true);
      await app.key('enter');
      const playing = await app.waitFor((s) => inGame(s) && s.lines.at(-1)!.includes(g.title), { timeoutMs: 8000, what: `${g.id} running` }).then(() => true).catch(() => false);
      ok('plays', playing);
      if (playing) {
        await sleep(1200);
        // The picture, text and colours: discs and tiles can differ by colour alone (a space on a coloured background).
        const looks = (sn: ScreenSnapshot): string => JSON.stringify(sn.cells);
        // Idle baseline (CR-09): does the screen change with no input at all over the same time? Then
        // "the screen changed after the keys" proves little, and the result says so (inputProof).
        const idle0 = looks(await app.snapshot());
        await sleep(300 * g.keys.length + 800);
        r.idleChanges = looks(await app.snapshot()) !== idle0;
        const beforeSnap = await app.snapshot();
        const before = beforeSnap.text();
        const beforeLook = looks(beforeSnap);
        r.beforeText = before.split('\n').map((l: string) => l.trimEnd()).filter((l: string) => l !== '').slice(0, 30).join('\n');
        await app.mark(`${g.id}-g0`);
        for (const k of g.keys) { await app.key(k); await sleep(300); }
        await sleep(800);
        const mid = await app.snapshot();
        await app.mark(`${g.id}-g1`);
        r.play = framesBetween(app, `${g.id}-g0`, `${g.id}-g1`);
        r.playBytesPerFrame = r.play.frames > 0 ? Math.round(r.play.bytes / r.play.frames) : 0;
        ok('playBudget', r.play.maxFrame <= 64 * 1024, { max: r.play.maxFrame });
        ok('inputChanges', looks(mid) !== beforeLook);
        r.inputProof = r.idleChanges ? 'weak: the game animates without input (the save identity check below covers its state)' : 'strong: the screen is still without input';
        if (looks(mid) === beforeLook) r.midText = mid.text().split('\n').map((l: string) => l.trimEnd()).filter((l: string) => l !== '').slice(0, 30).join('\n');
        await dump(app, `ports-g1-${tag}-play-${g.id}`, true);
        // A click inside the game area changes nothing fatal and the game keeps running.
        await app.click(Math.floor(cols * 0.35), Math.floor(rows / 2));
        await sleep(400);
        ok('pauseMenu', await pauseGame(app, g.title).then(() => true).catch(() => false));
        ok('savedAndBack', await leaveGame(app, g.title, 'save').then(() => app.waitForText('How to play', { timeoutMs: 6000 })).then(() => true).catch(() => false));
        const saveFile = join(h.sudocade, 'saves', `${g.id}.json`);
        const firstSave = existsSync(saveFile) ? (JSON.parse(readFileSync(saveFile, 'utf8')) as { seed: number; frame: number; data: unknown }) : undefined;
        if (!PHASE1.has(g.id)) ok('saveWritten', firstSave !== undefined);
        // Resume: Continue on Home names the one saved game, and Enter there goes on with it.
        if (firstSave !== undefined) {
          await app.key('1');
          ok('continueCard', await showContinue(app, g.title));
        }
        await app.key('enter');
        const resumed = await app.waitFor((s) => inGame(s) || s.contains(`PAUSED · ${g.title}`), { timeoutMs: 8000, what: `${g.id} resumed` }).then(() => true).catch(() => false);
        ok('resumes', resumed);
        if (resumed) {
          // A resumed real-time game comes back inside its pause menu ("right where you left it"); a
          // turn-based one may not: pause it at once, so a bot seat has no time to move before the
          // restore identity check below.
          const pausedAtOnce = await app.waitFor((s) => s.contains('PAUSED'), { timeoutMs: 400, what: 'resumed paused' }).then(() => true).catch(() => false);
          if (!pausedAtOnce) await app.key('escape');
          await sleep(800);
          await dump(app, `ports-g1-${tag}-resumed-${g.id}`, true);
          ok('resumesPaused', (await app.snapshot()).contains('PAUSED') || (await (async () => { await app.key('escape'); return app.waitFor((s) => s.contains('PAUSED'), { timeoutMs: 3000, what: 'pause menu 2' }).then(() => true).catch(() => false); })()));
          await leaveGame(app, g.title, 'save').catch(() => undefined);
          // Restore identity (CR-09): the resumed game, saved again with no input in between, is the
          // state that was saved: same seed and game data, except counters and clocks that a turn-based
          // game ticked before its pause menu opened (stateDiffs).
          if (firstSave !== undefined) {
            await sleep(300);
            const second = existsSync(saveFile) ? (JSON.parse(readFileSync(saveFile, 'utf8')) as { seed: number; frame: number; data: unknown }) : undefined;
            const frames = second === undefined ? 0 : second.frame - firstSave.frame;
            const diffs = second === undefined ? ['no second save'] : stateDiffs(firstSave.data, second.data, frames).filter((d) => !(g.botMoves?.test(d) ?? false));
            r.resumeFrames = second === undefined ? null : frames;
            ok('resumesSavedState', second !== undefined && second.seed === firstSave.seed && frames >= 0 && diffs.length === 0, { seed: [firstSave.seed, second?.seed], frames, diffs });
          }
        }
      }
    } catch (e) {
      ok('error', false, String(e).slice(0, 200));
      await dump(app, `ports-g1-${tag}-error-${g.id}`, true).catch(() => undefined);
    }
    r.pass = r.failed === undefined;
    await quitHub(app).catch(() => undefined);
    const exit = app.exit;
    const rc = restoreCheck(app);
    r.exit = { code: exit?.code, restored: rc.ok, echo: echoCheck(app) ?? null, violations: violations(app).length };
    r.pass = r.pass && exit?.code === 0 && rc.ok;
    if (!rc.ok) r.failed = [...(r.failed ?? []), `terminal not restored: ${rc.problems.slice(0, 3).join('; ')}`];
    results.push(r);
    log(JSON.stringify({ id: r.id, pass: r.pass, failed: r.failed, fps: r.previewFps, bpf: r.previewBytesPerFrame }));
  } finally {
    await app.close();
    cleanup(h);
  }
}
writeResult(`ports-g1-${tag}.json`, results);
process.exitCode = results.every((r) => r.pass) ? 0 : 1;
