// Determinism: pinned golden replays, the same run twice, the rollback sync test (save, restore,
// resimulate, same hash) over 10,000 ticks, and a scan of the simulation's source for anything that
// could make two machines disagree (floats, the wall clock, unseeded randomness).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import type { SeatInfo, SeatInput } from '../../engine/contracts/index.js';
import { checkDeterminism, rollbackSyncTest, runSimulation } from '../../engine/game/sim.js';
import { splashArena } from './engine.js';
import { CHECKPOINT_STEPS, GOLDEN_ABI, SPLASH_GOLDEN, replayGolden, scriptedByte } from './golden.js';
import { SPLASH_SIM_ABI } from './meta.js';
import { CMD_AUTOPILOT, Phase, type SplashInput } from './rules.js';
import { hashSplash, restoreSplash, snapshotSplash } from './snapshot.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '..', '..');

/** The files the simulation is made of: everything `step`, `snapshot`, `hash` and the bots run. */
const SIM_FILES = ['rules.ts', 'arena.ts', 'sim.ts', 'snapshot.ts', 'danger.ts', 'bot.ts'] as const;

function bots(levels: readonly ('easy' | 'normal' | 'hard')[]): SeatInfo[] {
  return levels.map((level, i) => ({ kind: 'bot' as const, name: `Bot ${i + 1}`, level }));
}

describe('splash arena: golden replays', () => {
  it('the pins belong to the current sim ABI', () => {
    expect(GOLDEN_ABI).toBe(SPLASH_SIM_ABI);
    for (const run of SPLASH_GOLDEN) expect(run.simAbi, run.name).toBe(SPLASH_SIM_ABI);
    expect(SPLASH_GOLDEN.length).toBeGreaterThanOrEqual(4);
  });

  for (const run of SPLASH_GOLDEN) {
    it(`${run.name}: every checkpoint hash is the pinned one`, () => {
      const got = replayGolden(run);
      expect(got.hashes).toHaveLength(run.steps / CHECKPOINT_STEPS);
      expect(got.hashes, 'a rules or bot change altered a recorded match: bump SPLASH_SIM_ABI and re-pin (golden.ts)').toEqual(run.hashes);
      // The pins cover real play: rounds were played out, with sound.
      expect(got.rounds).toBeGreaterThanOrEqual(3);
      expect(got.cues).toBeGreaterThan(300);
    });
  }

  it('between them the runs reach a finished match, a second match, Party mode and both control schemes', () => {
    const first = replayGolden(SPLASH_GOLDEN[0]!);
    expect(first.results).toBeGreaterThanOrEqual(1);
    expect(first.state.matchNo).toBeGreaterThanOrEqual(2);
    const scripted = replayGolden(SPLASH_GOLDEN[3]!);
    expect(scripted.results).toBeGreaterThanOrEqual(1);
    // The script sends bytes of both kinds: held directions and taps.
    let taps = 0;
    let holds = 0;
    for (let f = 0; f < 3600; f++) {
      const b = scriptedByte(f);
      if (b >= 0x80) continue;
      if ((b & 0x40) !== 0) taps++;
      else holds++;
    }
    expect(taps).toBeGreaterThan(1000);
    expect(holds).toBeGreaterThan(1000);
  });
});

describe('splash arena: the same inputs give the same match', () => {
  it('two runs of one seed agree after every step (four bots, 2,400 ticks)', () => {
    const report = checkDeterminism({ game: splashArena, seed: 0xfeed, steps: 2400, opts: { mode: 'vs-ai', seats: bots(['hard', 'normal', 'easy', 'hard']), options: { quickStart: true, roundSeconds: 30 } } });
    expect(report).toEqual({ ok: true });
  });

  it('different seeds give different matches', () => {
    const run = (seed: number): number => runSimulation({ game: splashArena, seed, steps: 400, opts: { mode: 'vs-ai', seats: bots(['hard', 'hard']), options: { quickStart: true } } }).hash;
    expect(new Set([run(1), run(2), run(3), run(4)]).size).toBe(4);
  });

  it('a duck with no byte in a tick is played by its bot, exactly as if the seat had sent the autopilot byte', () => {
    const seats = bots(['normal', 'hard', 'easy']);
    const opts = { mode: 'vs-ai' as const, seats, viewport: { width: 80, height: 24 }, perks: [], options: { quickStart: true, roundSeconds: 30 } };
    const told = splashArena.init(77, opts);
    const silent = splashArena.init(77, opts);
    const bytes = seats.map((_s, player) => ({ player, input: CMD_AUTOPILOT }));
    for (let frame = 0; frame < 900; frame++) {
      splashArena.step(told, bytes, frame);
      // Seat 1 says nothing at all in odd ticks, and nobody does in every fifth.
      splashArena.step(silent, frame % 5 === 0 ? [] : frame % 2 === 1 ? [bytes[0]!, bytes[2]!] : bytes, frame);
      splashArena.events!.drain(told);
      splashArena.events!.drain(silent);
    }
    expect(hashSplash(silent)).toBe(hashSplash(told));
    expect(told.round).toBeGreaterThanOrEqual(1);
  });
});

describe('splash arena: save, restore, resimulate', () => {
  it('rolling back 7 ticks at every one of 10,000 ticks gives the same hash and the same bytes (four ducks)', () => {
    const problems = rollbackSyncTest({
      game: splashArena,
      seed: 0x5eed,
      steps: 10_000,
      distance: 7,
      opts: { mode: 'vs-ai', seats: bots(['hard', 'normal', 'easy', 'hard']), options: { quickStart: true, roundSeconds: 30, bestOf: 3 } },
    });
    expect(problems).toEqual([]);
  }, 120_000);

  it('the same with a scripted pad on seat 0 (commands, cards, both schemes) and Party mode, 10,000 ticks', () => {
    const seats: SeatInfo[] = [{ kind: 'local', name: 'You' }, ...bots(['hard', 'normal'])];
    const problems = rollbackSyncTest({
      game: splashArena,
      seed: 0xc0ffee,
      steps: 10_000,
      distance: 5,
      opts: { mode: 'vs-ai', seats, options: { rivals: 2, mode: 'party', roundSeconds: 30 } },
      inputs: (frame): SeatInput<SplashInput>[] => [{ player: 0, input: scriptedByte(frame) }],
    });
    expect(problems).toEqual([]);
  }, 120_000);

  it('a long rollback too: restore from 600 ticks back, resimulate, same hash, for 10,000 ticks', () => {
    const seats = bots(['hard', 'hard', 'normal', 'easy']);
    const opts = { mode: 'vs-ai' as const, seats, viewport: { width: 80, height: 24 }, perks: [], options: { quickStart: true, roundSeconds: 30 } };
    const inputs = seats.map((_s, player) => ({ player, input: CMD_AUTOPILOT }));
    const state = splashArena.init(0xabcde, opts);
    let saved = snapshotSplash(state);
    let checked = 0;
    const phases = new Set<number>();
    for (let frame = 0; frame < 10_000; frame++) {
      splashArena.step(state, inputs, frame);
      splashArena.events!.drain(state);
      phases.add(state.phase);
      if ((frame + 1) % 600 !== 0) continue;
      const replay = restoreSplash(saved);
      for (let f = frame - 599; f <= frame; f++) {
        splashArena.step(replay, inputs, f);
        splashArena.events!.drain(replay);
      }
      expect(hashSplash(replay), `resimulating from tick ${frame - 599}`).toBe(hashSplash(state));
      expect(snapshotSplash(replay)).toEqual(snapshotSplash(state));
      saved = snapshotSplash(state);
      checked++;
    }
    expect(checked).toBe(16);
    // The stretch covered whole matches, not one long round.
    for (const phase of [Phase.Countdown, Phase.Play, Phase.RoundOver, Phase.MatchOver]) expect(phases.has(phase), `phase ${phase}`).toBe(true);
  }, 120_000);
});

describe('splash arena: nothing in the simulation can differ between machines', () => {
  /** Source with comments and string contents removed, so the scan reads code only. */
  function code(file: string): string {
    return readFileSync(join(HERE, file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
      .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
      .replace(/`(?:[^`\\]|\\.)*`/g, '``');
  }

  const FORBIDDEN: readonly (readonly [RegExp, string])[] = [
    [/\bMath\s*\./, 'Math.* (floats, or Math.random)'],
    [/\bDate\b/, 'the wall clock (Date)'],
    [/\bperformance\b/, 'the wall clock (performance)'],
    [/\b(?:setTimeout|setInterval|setImmediate|queueMicrotask)\b/, 'timers'],
    [/\bprocess\s*\./, 'the process (env, hrtime)'],
    [/\b(?:parseFloat|Number\.parseFloat|toFixed|toPrecision)\b/, 'float parsing or formatting'],
    [/\b\d+\.\d+\b/, 'a float literal'],
    [/\b\d+e[+-]?\d+\b/i, 'an exponent literal'],
    [/[^/*]\/(?![/*])/, 'division (use shifts, or multiply and compare)'],
    [/\*\*/, 'exponentiation'],
    [/\b(?:Float32Array|Float64Array|BigInt)\b/, 'a float or bigint type'],
    [/\b(?:crypto|randomUUID|getRandomValues)\b/, 'unseeded randomness'],
    [/\bfor\s*\(\s*(?:const|let|var)\s+\w+\s+in\b/, 'for…in (property order)'],
    [/\.sort\s*\(\s*\)/, 'a sort without a comparator'],
    [/\b(?:Map|Set|WeakMap|WeakSet)\b/, 'a keyed collection (iteration order is easy to get wrong)'],
    [/\basync\b|\bawait\b|\bPromise\b/, 'anything asynchronous'],
  ];

  for (const file of SIM_FILES) {
    it(`${file}: integers only, no clock, no randomness of its own`, () => {
      const lines = code(file).split('\n');
      const found: string[] = [];
      lines.forEach((line, i) => {
        for (const [pattern, what] of FORBIDDEN) if (pattern.test(line)) found.push(`${file}:${i + 1}: ${what}: ${line.trim()}`);
      });
      expect(found).toEqual([]);
    });
  }

  it('the scan sees what it is meant to see', () => {
    const bad = ['const a = Math.floor(x);', 'const t = Date.now();', 'const h = w / 2;', 'const f = 0.5;', 'x = performance.now();', 'for (const k in o) {}', 'list.sort();'];
    for (const line of bad) expect(FORBIDDEN.some(([pattern]) => pattern.test(line)), line).toBe(true);
    const fine = ['const h = w >> 1;', 'const c = (a * 3) % 7;', 'list.sort((a, b) => a - b);', 'i++;'];
    for (const line of fine) expect(FORBIDDEN.some(([pattern]) => pattern.test(line)), line).toBe(false);
  });

  it('randomness comes from the state only: the engine rng, stepped by the simulation', () => {
    const uses = SIM_FILES.filter((file) => /\bsfc32Next\b/.test(code(file)));
    expect(uses).toEqual(['arena.ts', 'sim.ts', 'bot.ts']);
    // No module-level variable that a step could leave something in.
    for (const file of SIM_FILES) {
      const mutable = code(file)
        .split('\n')
        .filter((line) => /^(?:export\s+)?let\s/.test(line));
      expect(mutable, file).toEqual([]);
    }
  });

  it('the simulation reaches only the engine contracts and its own files', () => {
    const problems: string[] = [];
    const seen = new Set<string>();
    const queue = [join(HERE, 'engine.ts'), join(HERE, 'meta.ts')];
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const text = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      for (const m of text.matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+)'/g)) {
        const target = resolve(dirname(file), m[1]!).replace(/\.js$/, '.ts');
        const rel = relative(join(SRC, 'engine'), target);
        if (rel.startsWith('contracts') || rel.startsWith('util')) continue;
        if (!relative(HERE, target).startsWith('..')) {
          if (!existsSync(target)) problems.push(`${relative(SRC, file)} → ${relative(SRC, target)} (missing)`);
          else if (/\.test\.ts$|testing\.ts$|golden\.ts$|dev-play\.ts$/.test(target)) problems.push(`${relative(SRC, file)} → ${relative(SRC, target)} (test code in the module)`);
          else queue.push(target);
          continue;
        }
        problems.push(`${relative(SRC, file)} → ${relative(SRC, target)}`);
      }
    }
    expect(problems).toEqual([]);
    expect(seen.size).toBeGreaterThan(15);
  });
});
