/**
 * Wake Riders is deterministic: the same seed and inputs give the same match on every run, through
 * any number of rollbacks, and on every JavaScript engine (golden hashes). The source scan keeps it
 * that way: no clock and no Math.random anywhere in the game, no approximated float function outside the
 * files that only paint, and no
 * float literal in the simulation outside the constants turned into fixed point once.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { checkDeterminism, checkInputCodec, rollbackSyncTest } from '../../engine/game/sim.js';
import { syncTestGame } from '../../engine/rollback/game.js';
import { wakeRiders } from './engine.js';
import { CHECKPOINT_STEPS, WAKE_GOLDEN, checkGolden, masherKeys, replayGolden } from './golden.js';
import { WAKE_SIM_ABI } from './meta.js';
import { IN_GO } from './module-input.js';
import { seatsOf, wakeOpts } from './testing.js';

describe('golden replays', () => {
  it('replay to their pinned hashes under this runtime', () => {
    expect(WAKE_GOLDEN.length).toBeGreaterThanOrEqual(3);
    for (const run of WAKE_GOLDEN) {
      expect(run.hashes.length, run.name).toBe(run.steps / CHECKPOINT_STEPS);
      expect(run.simAbi, run.name).toBe(WAKE_SIM_ABI);
      // A match that moves: no two checkpoints alike.
      expect(new Set(run.hashes).size, run.name).toBe(run.hashes.length);
    }
    expect(checkGolden()).toEqual([]);
  }, 30_000);

  it('a pin that does not hold is reported with the second it broke at', () => {
    const run = WAKE_GOLDEN[1]!;
    const broken = { ...run, steps: 1800, hashes: [run.hashes[0]!, 1, run.hashes[2]!] };
    expect(checkGolden([broken])).toEqual([{ name: run.name, atSeconds: 20, expected: 1, actual: run.hashes[1] }]);
    expect(checkGolden([{ ...run, simAbi: 'wake-riders/0' }])).toEqual([{ name: run.name, atSeconds: -1, expected: 'wake-riders/0', actual: WAKE_SIM_ABI }]);
    expect(replayGolden({ ...run, steps: 600 })).toEqual([run.hashes[0]]);
  });
});

describe('determinism', () => {
  it('two runs of the same match agree after every step', () => {
    expect(checkDeterminism({ game: wakeRiders, seed: 31, steps: 3000, opts: { mode: 'vs-ai', seats: seatsOf(0, 2, 'hard'), options: { setup: false, riders: 4 } } })).toEqual({ ok: true });
    const mash = masherKeys(5);
    expect(
      checkDeterminism({ game: wakeRiders, seed: 32, steps: 3000, opts: { mode: 'vs-ai', seats: seatsOf(1, 1) }, inputs: (frame) => [{ player: 0, input: mash(frame) }] }),
    ).toEqual({ ok: true });
    // About 0.7 s alone; four 3,000-step runs take several seconds on a loaded machine (finish CR-05).
  }, 30_000);

  it('a different seed is a different match', () => {
    const a = replayGolden({ ...WAKE_GOLDEN[0]!, steps: 600 });
    const b = replayGolden({ ...WAKE_GOLDEN[0]!, steps: 600, seed: WAKE_GOLDEN[0]!.seed + 1 });
    expect(a).not.toEqual(b);
  });

  it('the sync test passes for 10,000 frames: every frame rolled back and re-simulated', () => {
    // Four riders, two of them seat bots and two simulated by the state itself; whole matches.
    const problems = syncTestGame({
      game: wakeRiders,
      seed: 0x5eed,
      frames: 10_000,
      opts: wakeOpts(seatsOf(0, 2, 'hard'), { setup: false, riders: 4, rounds: 2 }),
    });
    expect(problems).toEqual([]);
  }, 120_000);

  it('the sync test passes with a person at the keys, through cards, pauses and rematches', () => {
    const mash = masherKeys(11);
    const problems = syncTestGame({
      game: wakeRiders,
      seed: 9,
      frames: 10_000,
      opts: wakeOpts(seatsOf(1, 1, 'normal')),
      input: (player, frame) => (player === 0 ? mash(frame) : 0),
      distance: 7,
    });
    expect(problems).toEqual([]);
  }, 120_000);

  it('the sync test passes for a four-seat LAN match', () => {
    const keys = [masherKeys(1), masherKeys(2), masherKeys(3), masherKeys(4)];
    const problems = syncTestGame({
      game: wakeRiders,
      seed: 44,
      frames: 4000,
      opts: wakeOpts(seatsOf(4), { pond: 'stones' }, 'lan'),
      // Keys from frame 40 on (before that the masher walks a card a LAN match does not have).
      input: (player, frame) => keys[player]!(frame + 40) | (frame % 97 === 0 ? IN_GO : 0),
      distance: 5,
    });
    expect(problems).toEqual([]);
  }, 120_000);

  it("the host's own rollback check agrees (snapshot size, canonical bytes, restore)", () => {
    const mash = masherKeys(21);
    expect(
      rollbackSyncTest({
        game: wakeRiders,
        seed: 3,
        steps: 2500,
        opts: { mode: 'vs-ai', seats: seatsOf(1, 1) },
        inputs: (frame) => [{ player: 0, input: mash(frame) }],
        distance: 6,
        every: 3,
      }),
    ).toEqual([]);
  }, 60_000);

  it('the input codec carries every input a masher makes', () => {
    const mash = masherKeys(8);
    const samples = new Set<number>();
    for (let frame = 0; frame < 6000; frame++) samples.add(mash(frame));
    expect(samples.size).toBeGreaterThan(8);
    expect(checkInputCodec(wakeRiders.codec!, [...samples])).toEqual([]);
  });
});

// ─── Source scan ─────────────────────────────────────────────────────────────────────────────────

const DIR = import.meta.dirname;

/** The simulation: everything `step`, `bot`, `snapshot` and `hash` run. */
/** Files that only paint (easing, circles): nothing they compute reaches a state. */
const PICTURE_FILES = ['sprites.ts', 'surface-render-pixels.ts', 'surface-render.ts'];
const SIM_FILES = ['arena.ts', 'bot.ts', 'meta.ts', 'module-input.ts', 'module-save.ts', 'module-state.ts', 'module-step.ts'];

/** Approximated Math functions, the clock and the random source (the list of engine/fixed/scan.test.ts). */
const FORBIDDEN: ReadonlyArray<[string, RegExp]> = [
  ['an approximated Math function', /\bMath\s*\.\s*(sin|cos|tan|asin|acos|atan|atan2|sinh|cosh|tanh|asinh|acosh|atanh|pow|exp|expm1|log|log1p|log2|log10|sqrt|cbrt|hypot)\b/],
  ['Math.random', /\bMath\s*\.\s*random\b/],
  ['the ** operator', /\*\*/],
  ['a clock', /\b(Date\s*\.\s*now|new\s+Date|performance\s*\.\s*now|process\s*\.\s*hrtime|setTimeout|setInterval)\b/],
];

/** More for the simulation: floats only as constants handed to toFixed(), and no rounding of floats. */
const SIM_FORBIDDEN: ReadonlyArray<[string, RegExp]> = [
  ['a float literal', /(?<![\w.])\d+\.\d+(?![\w.])/],
  ['float rounding', /\bMath\s*\.\s*(round|fround|floor|ceil)\b/],
  ['a global read', /\b(process|globalThis|window)\s*\./],
];

/** Source text without comments and without the contents of string and template literals. */
function code(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ')
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''")
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""')
    .replace(/`(?:\\.|[^`\\])*`/g, '``');
}

function violations(text: string, sim: boolean): string[] {
  const body = code(text);
  const out = FORBIDDEN.filter(([, re]) => re.test(body)).map(([what]) => what);
  if (sim) {
    const constants = body.replace(/\btoFixed\(\s*\d+(?:\.\d+)?\s*\)/g, 'toFixed()');
    out.push(...SIM_FORBIDDEN.filter(([, re]) => re.test(constants)).map(([what]) => what));
  }
  return out;
}

describe('source scan', () => {
  it('finds the rule breakers it is meant to find (control)', () => {
    expect(violations('const s = Math.sin(x);', false)).toEqual(['an approximated Math function']);
    expect(violations('const p = 2 ** 8;', false)).toEqual(['the ** operator']);
    expect(violations('const t = Date.now();', false)).toEqual(['a clock']);
    expect(violations('const t = performance.now();', false)).toEqual(['a clock']);
    expect(violations('const u = Math.random();', false)).toEqual(['Math.random']);
    expect(violations('const v = x * 0.5;', true)).toEqual(['a float literal']);
    expect(violations('const v = Math.floor(x / 3);', true)).toEqual(['float rounding']);
    expect(violations('const v = process.env.X;', true)).toEqual(['a global read']);
    // Fixed-point constants, integer maths, and mentions in comments and strings are fine.
    expect(violations('const SPEED = toFixed(0.2); const half = toFixed( 1.5 );', true)).toEqual([]);
    expect(violations('// Math.sin, 0.5, Date.now()\nconst s = "Math.cos 1.5"; const q = (a / 5) | 0; Math.imul(a, b); Math.max(a, b); r.x = 1;', true)).toEqual([]);
  });

  it('no file of the game uses a clock or Math.random, and none but the picture an approximated function or **', () => {
    const files = readdirSync(DIR).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts') && n !== 'testing.ts' && n !== 'dev-play.ts');
    expect(files.length).toBeGreaterThanOrEqual(14);
    for (const name of SIM_FILES) expect(files).toContain(name);
    // The picture is drawn from the state and never read back (the simulation cannot import it, see below).
    for (const name of PICTURE_FILES) expect(SIM_FILES).not.toContain(name);
    const looksOnly = ['an approximated Math function', 'the ** operator'];
    const problems = files.flatMap((name) =>
      violations(readFileSync(join(DIR, name), 'utf8'), false)
        .filter((v) => !(PICTURE_FILES.includes(name) && looksOnly.includes(v)))
        .map((v) => `${name}: ${v}`),
    );
    expect(problems).toEqual([]);
  });

  it('the simulation is integers and fixed point only', () => {
    const problems = SIM_FILES.flatMap((name) => violations(readFileSync(join(DIR, name), 'utf8'), true).map((v) => `${name}: ${v}`));
    expect(problems).toEqual([]);
  });

  it('the simulation files import nothing that could bring a clock in: contracts, fixed and their own', () => {
    for (const name of SIM_FILES) {
      const text = code(readFileSync(join(DIR, name), 'utf8').replace(/from\s+'([^']+)'/g, 'from <$1>'));
      const specs = [...text.matchAll(/from <([^>]+)>/g)].map((m) => m[1]!);
      for (const spec of specs) {
        const ok = spec.startsWith('./') || spec === '../../engine/contracts/index.js' || spec === '../../engine/fixed/index.js';
        expect(ok, `${name} imports ${spec}`).toBe(true);
        // Its own files: only other simulation files (never the renderer or the keymap).
        if (spec.startsWith('./')) expect(SIM_FILES, `${name} imports ${spec}`).toContain(spec.slice(2).replace(/\.js$/, '.ts'));
      }
    }
  });
});
