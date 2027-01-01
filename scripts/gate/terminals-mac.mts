// The built hub under every macOS terminal profile of the harness, at 160x48 and 80x24: `sudocade doctor`
// names the terminal, then the hub opens, every section is shown, one engine game is started, played
// and left, and the hub quits. Checks per run: nothing the terminal would print as text (violations,
// escape fragments on any screen), colours and keyboard mode as the terminal has them, no frame over
// the profile's hard cap or rate, the terminal restored, exit code 0. It tells how Sudocade talks to each
// terminal, not how that terminal draws: the replies come from scripts/harness/ptyrun.py.
//
//   npx tsx scripts/gate/terminals-mac.mts [profiles] [sizes]
//     defaults: every macOS profile, 160x48,80x24    TM_JOBS=4 (runs at a time, 4 at most)
//     -> $SUDOCADE_GATE_OUT/terminals-mac.json, tm-<profile>-<WxH>-{hub,game}.txt, and a PNG of each at the
//        first size (TM_PNG=all: at every size). Exits 1 and lists the broken checks when a run fails.
import { cleanup, SUDOCADE, dump, echoCheck, log, makeHome, outputAfterAltScreen, restoreCheck, sleep, spawnPty, violations, writeResult, type PtySession } from './lib.mts';
import { findFrames, recordingFromEvents } from '../../src/engine/testing/recording.ts';
import type { TerminalProfileName } from '../../src/engine/testing/pty.ts';

interface Expected {
  /** The engine's profile id. */
  readonly id: string;
  /** What `sudocade doctor` calls it. */
  readonly name: string;
  readonly tier: 'A' | 'B';
  readonly color: 'truecolor' | '256';
  /** Key releases (the kitty keyboard protocol). */
  readonly releases: boolean;
}
const A = { tier: 'A', color: 'truecolor', releases: true } as const;
const B = { tier: 'B', color: 'truecolor', releases: false } as const;
const TERMINALS: Readonly<Partial<Record<TerminalProfileName, Expected>>> = {
  ghostty: { id: 'ghostty', name: 'Ghostty', ...A },
  kitty: { id: 'kitty', name: 'kitty', ...A },
  iterm2: { id: 'iterm2', name: 'iTerm2', ...A },
  alacritty: { id: 'alacritty', name: 'Alacritty', ...A },
  wezterm: { id: 'wezterm', name: 'WezTerm', ...B },
  warp: { id: 'warp', name: 'Warp', ...A },
  rio: { id: 'rio', name: 'Rio', ...A },
  'terminal-app': { id: 'apple-terminal', name: 'Terminal', ...B, color: '256' },
  'terminal-app-26': { id: 'apple-terminal', name: 'Terminal', ...B },
  tabby: { id: 'tabby', name: 'Tabby', ...B },
  hyper: { id: 'hyper', name: 'Hyper', ...B },
  vscode: { id: 'vscode', name: 'VS Code', ...A },
  cursor: { id: 'vscode', name: 'Cursor', ...B },
  windsurf: { id: 'vscode', name: 'Windsurf', ...B },
  zed: { id: 'zed', name: 'Zed', ...B },
  jetbrains: { id: 'jetbrains', name: 'IntelliJ IDEA', ...B },
};

// What this script knows about the hub's screens; the rest does not depend on how they look.
const HUB = {
  /** Home: its name in the bar and the key that opens the search. */
  ready: /Next tab[\s\S]*Search/,
  sections: ['2', '3', '4', '5', '6', '1'],
  /** Finds the game by name: Enter in the search plays it. */
  game: 'snake',
  playing: (text: string): boolean => /SCORE|READY\?/i.test(text) && !HUB.ready.test(text),
  paused: /PAUSED/,
} as const;

/** Pieces of queries, replies and reports that only show when a sequence was printed instead of read. */
const LEAK = /\x1b|\^\[|\[\?\d|\[>\d|\d\$[yp]|rgb:[0-9a-f]{2}|\[<\d+;|\[\d+;\d+[RHmut]|P>\||P\+q|Gi=\d|\]1[01];/;

const profiles = (process.argv[2] ?? Object.keys(TERMINALS).join(',')).split(',') as TerminalProfileName[];
const sizes = (process.argv[3] ?? '160x48,80x24').split(',').map((x) => x.split('x').map(Number) as [number, number]);
const jobs = Math.min(4, Math.max(1, Number(process.env.TM_JOBS ?? 4) || 4));

interface Result {
  readonly profile: string;
  readonly size: string;
  readonly problems: string[];
  [key: string]: unknown;
}

/** `sudocade doctor terminal --json` in the terminal: what it was taken for, and its frame budget. */
async function doctor(profile: TerminalProfileName, env: Record<string, string>, want: Expected, r: Result): Promise<{ hardCapBytes: number; maxFps: number; sync: boolean }> {
  const app = await spawnPty([...SUDOCADE, 'doctor', 'terminal', '--json'], { cols: 100, rows: 30, profile, env, timeoutMs: 30_000 });
  try {
    const exit = await app.waitForExit({ timeoutMs: 20_000 });
    const text = Buffer.from(app.output()).toString('utf8');
    const report = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    r.doctor = { ...report.summary, tier: report.tier, id: report.terminal.name };
    const got = { id: report.terminal.name, name: report.summary?.name, tier: report.tier, color: report.colorDepth, releases: report.keyboard.releaseEvents };
    for (const [key, value] of Object.entries(want)) if (got[key as keyof Expected] !== value) r.problems.push(`doctor: ${key} is ${String(got[key as keyof Expected])}, expected ${String(value)}`);
    if (exit.code !== 0) r.problems.push(`doctor: exit ${exit.code}`);
    const bad = violations(app);
    if (bad.length > 0) r.problems.push(`doctor: ${bad.length} violations, first ${JSON.stringify(bad[0])}`);
    return { ...report.budget, sync: report.output.syncOutput !== 'no' };
  } finally {
    await app.close();
  }
}

/**
 * Frame sizes and the busiest second of the recording, key presses aside. Without synchronized output no bracket marks a
 * frame (the only pair is the probe's), so there the recording's output bursts are the frames.
 */
function frameLoad(app: PtySession, sync: boolean, presses: readonly number[]): { frames: number; method: string; maxBytes: number; avgBytes: number; busiestSecond: number } {
  const unmarked = (e: (typeof app.events)[number]): (typeof app.events)[number] => (e.type === 'out' ? { ...e, bytes: Buffer.from(Buffer.from(e.bytes).toString('latin1').replaceAll('\x1b[?2026l', '        '), 'latin1') } : e);
  const { method, frames } = findFrames(sync ? app.recording : recordingFromEvents(app.events.map(unmarked)));
  const sizesOf = frames.map((f) => f.end - f.start);
  // A key press is on screen at once, between two frames of whatever moves: it has a frame of its own.
  let busiest = 0;
  for (let i = 0, j = 0; i < frames.length; i++) {
    while (frames[i]!.t - frames[j]!.t >= 1000) j++;
    const keys = presses.filter((t) => t >= frames[j]!.t - 50 && t <= frames[i]!.t).length;
    busiest = Math.max(busiest, i - j + 1 - keys);
  }
  return { frames: frames.length, method, maxBytes: Math.max(0, ...sizesOf), avgBytes: Math.round(sizesOf.reduce((a, b) => a + b, 0) / Math.max(1, frames.length)), busiestSecond: busiest };
}

async function run(profile: TerminalProfileName, [cols, rows]: [number, number], png: boolean): Promise<Result> {
  const want = TERMINALS[profile]!;
  const r: Result = { profile, size: `${cols}x${rows}`, problems: [] };
  const tag = `tm-${profile}-${cols}x${rows}`;
  const h = makeHome(`tm-${profile}`);
  const t0 = Date.now();
  let app: PtySession | undefined;
  try {
    const budget = await doctor(profile, h.env, want, r);
    app = await spawnPty([...SUDOCADE, 'hub'], { cols, rows, profile, env: h.env, timeoutMs: 60_000 });
    const hub = app;
    const look = async (where: string): Promise<string> => {
      const text = (await hub.snapshot()).text();
      const m = LEAK.exec(text);
      if (m !== null) r.problems.push(`${where}: escape text on screen: ${JSON.stringify(text.slice(Math.max(0, m.index - 20), m.index + 40))}`);
      return text;
    };
    await hub.waitForText(HUB.ready, { timeoutMs: 20_000 });
    r.bootMs = Date.now() - t0;
    await hub.waitForIdle(120, { timeoutMs: 1000 }).catch(() => undefined);
    // The first preview loads after the first paint.
    await sleep(400);
    let last = await look('start');
    await dump(hub, `${tag}-hub`, png);
    const still: string[] = [];
    for (const key of HUB.sections) {
      await hub.key(key);
      const before = last;
      const moved = await hub.waitFor((s) => s.text() !== before, { timeoutMs: 3000 }).then(() => true, () => false);
      if (!moved) still.push(key);
      await sleep(150);
      last = await look(`section ${key}`);
    }
    if (still.length > 0) r.problems.push(`no change after ${still.join(', ')}`);

    await hub.key('/');
    await sleep(250);
    for (const c of HUB.game) await hub.key(c);
    await sleep(400);
    await hub.key('enter');
    let playing = await hub.waitFor((s) => HUB.playing(s.text()), { timeoutMs: 1000 }).then(() => true, () => false);
    if (!playing) {
      await hub.key('enter');
      playing = await hub.waitFor((s) => HUB.playing(s.text()), { timeoutMs: 6000 }).then(() => true, () => false);
    }
    if (!playing) r.problems.push('the game did not start');
    else {
      const first = await look('game');
      for (const k of ['down', 'right', 'up']) {
        await hub.key(k);
        await sleep(250);
      }
      if ((await look('playing')) === first) r.problems.push('the game does not move');
      await dump(hub, `${tag}-game`, png);
      await hub.key('escape');
      await hub.waitForText(HUB.paused, { timeoutMs: 4000 });
      await hub.key('s');
      await hub.waitForText(HUB.ready, { timeoutMs: 5000 });
      await look('back');
    }
    await hub.key('q');
    const exit = await hub.waitForExit({ timeoutMs: 10_000 });
    if (exit.code !== 0) r.problems.push(`exit ${exit.code}`);
    const restore = restoreCheck(hub);
    if (!restore.ok) r.problems.push(`not restored: ${restore.problems.join('; ')}`);
    const echo = echoCheck(hub);
    if (echo !== undefined) r.problems.push(`a reply reached the shell: ${echo}`);
    const tail = outputAfterAltScreen(hub).replace(/\x1b\[[\x20-\x3f]*[\x40-\x7e]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[78=>]/g, '');
    if (LEAK.test(tail)) r.problems.push(`escape text after the exit: ${JSON.stringify(tail.slice(0, 80))}`);
    const bad = violations(hub);
    if (bad.length > 0) r.problems.push(`${bad.length} violations, first ${JSON.stringify(bad[0])}`);

    const out = Buffer.from(hub.output()).toString('latin1');
    const rgb = /\x1b\[[\d;:]*[34]8[;:]2[;:]/.test(out);
    if (rgb !== (want.color === 'truecolor')) r.problems.push(rgb ? '24-bit colours sent to a 256-colour terminal' : 'no 24-bit colours sent');
    const kitty = /\x1b\[>\d+u/.test(out);
    if (kitty !== want.releases) r.problems.push(kitty ? 'kitty keyboard pushed on a terminal without it' : 'kitty keyboard never pushed');
    const load = frameLoad(hub, budget.sync, hub.events.flatMap((e) => (e.type === 'in' && e.what?.startsWith('release') !== true ? [e.t] : [])));
    r.frames = load;
    r.cpuPct = hub.stats().cpu?.pctOfCore;
    if (load.frames < 20) r.problems.push(`only ${load.frames} frames seen`);
    if (load.maxBytes > budget.hardCapBytes) r.problems.push(`a frame of ${load.maxBytes} bytes, cap ${budget.hardCapBytes}`);
    // Two frames of slack: a second may hold the tail of one burst and the start of the next.
    if (load.busiestSecond > budget.maxFps + 2) r.problems.push(`${load.busiestSecond} frames in one second, cap ${budget.maxFps}`);
  } catch (e) {
    r.problems.push(String(e).slice(0, 800));
    if (app !== undefined) await dump(app, `${tag}-error`, false).catch(() => undefined);
  } finally {
    await app?.close();
    cleanup(h);
  }
  r.ms = Date.now() - t0;
  log(`${r.problems.length === 0 ? 'ok  ' : 'FAIL'} ${tag.slice(3)}`, r.frames ?? '', `${String(r.ms)} ms`, ...r.problems);
  return r;
}

const unknown = profiles.filter((p) => TERMINALS[p] === undefined);
if (unknown.length > 0) {
  console.error(`terminals-mac: no macOS profile ${unknown.join(', ')}. Profiles: ${Object.keys(TERMINALS).join(', ')}`);
  process.exit(2);
}
const t0 = Date.now();
const queue = profiles.flatMap((p) => sizes.map((s, i) => [p, s, i === 0 || process.env.TM_PNG === 'all'] as const));
const results: Result[] = [];
await Promise.all(
  Array.from({ length: jobs }, async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) results.push(await run(...next));
  }),
);
writeResult('terminals-mac.json', results);
const failed = results.filter((r) => r.problems.length > 0);
log(`${results.length - failed.length} of ${results.length} runs ok in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
process.exit(failed.length > 0 ? 1 : 0);
