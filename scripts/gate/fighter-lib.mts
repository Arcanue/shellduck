// Shared helpers of the Beak Brawl gate tools (fighter-*.mts): a match played through a pty by a
// scripted player, and the byte and CPU measures of a window of play.
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { REPO, makeHome, sleep, spawnPty, type Home, type PtySession } from './lib.mts';

export const DEV_PLAY = join(REPO, 'src', 'games', 'beak-brawl', 'dev-play.ts');

export type Profile = 'ghostty' | 'terminal-app';
export const LEVELS = ['easy', 'normal', 'hard'] as const;

/** Starts dev-play (source) as `profile` at cols x rows with a throwaway home; `tag` makes the argv unique for the CPU probe. */
export async function startBrawl(profile: Profile, cols: number, rows: number, tag: number, args: readonly string[], extraEnv: Record<string, string> = {}): Promise<{ app: PtySession; home: Home }> {
  const home = makeHome(`fighter-${tag}`);
  const app = await spawnPty([process.execPath, '--import', 'tsx', DEV_PLAY, '--seed', String(tag), ...args], {
    cols,
    rows,
    profile,
    cwd: REPO,
    env: { ...home.env, ...extraEnv },
    timeoutMs: 400_000,
  });
  return { app, home };
}

/** CPU seconds of the process whose command line holds `needle` (a process this run started), or undefined. */
export function cpuOfProcess(needle: string): Promise<number | undefined> {
  return new Promise((resolve) => {
    execFile('ps', ['-axo', 'time=,command='], (error, stdout) => {
      if (error) return resolve(undefined);
      let total = 0;
      let found = false;
      for (const line of stdout.split('\n')) {
        if (!line.includes(needle) || line.includes('ps -axo')) continue;
        const m = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\s/.exec(line);
        if (!m) continue;
        found = true;
        total += Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
      }
      resolve(found ? total : undefined);
    });
  });
}

/** Frames (synchronized updates) and bytes of the output between two marks. */
export function frameStats(app: PtySession, a: string, b: string): { frames: number; bytes: number; maxFrameBytes: number; avgFrameBytes: number; ms: number } {
  const ev = app.events as any[];
  const ta = ev.find((e) => e.type === 'mark' && e.label === a)?.t ?? 0;
  const tb = ev.find((e) => e.type === 'mark' && e.label === b)?.t ?? Infinity;
  let frames = 0;
  let bytes = 0;
  let cur = 0;
  let max = 0;
  for (const e of ev) {
    if (e.type !== 'out' || e.t < ta || e.t > tb) continue;
    const s = Buffer.from(e.bytes).toString('latin1');
    bytes += s.length;
    cur += s.length;
    const ends = s.split('\x1b[?2026l').length - 1;
    if (ends > 0) {
      frames += ends;
      max = Math.max(max, cur);
      cur = 0;
    }
  }
  return { frames, bytes, maxFrameBytes: max, avgFrameBytes: frames > 0 ? Math.round(bytes / frames) : 0, ms: tb - ta };
}

/**
 * Plays the fight on screen until the result card shows 'Rematch' (or `limitMs` passes): holds toward
 * the foe and mashes Light, Heavy and Brace when the terminal reports releases; taps one key at a
 * time at a human pace when it does not (and wins rounds against Easy that way). Returns the rounds the player won and the frame stats.
 */
export async function playToResult(app: PtySession, release: boolean, limitMs: number): Promise<{ finished: boolean; roundsWon: number; steps: number }> {
  const t0 = Date.now();
  let roundsWon = 0;
  let steps = 0;
  while (Date.now() - t0 < limitMs) {
    const screen = await app.snapshot();
    if (screen.contains('Rematch')) return { finished: true, roundsWon, steps };
    const won = ((screen.lines[0] ?? '').slice(0, 40).match(/●/g) ?? []).length;
    roundsWon = Math.max(roundsWon, won);
    steps++;
    if (release) {
      await app.hold('d', 260);
      await app.key('f');
      await app.key('g');
      if (steps % 4 === 0) await app.key('t');
      if (steps % 7 === 0) await app.hold('a', 180);
    } else {
      // Taps: a direction tap starts a walk and the same tap stops it, so the script tracks its own
      // walk: start walking right, then strike, strike, heavy, throw, strike, special while it walks
      // in; every twelfth tap Down stops the walk to start clean (the src/games/beak-brawl/taps.test.ts player).
      const seq = steps % 12;
      const key = seq === 0 ? 's' : seq === 1 ? 'd' : (['f', 'f', 'g', 'r', 'f', 'h'] as const)[seq % 6]!;
      await app.key(key);
      await sleep(190);
    }
  }
  return { finished: (await app.snapshot()).contains('Rematch'), roundsWon, steps };
}
