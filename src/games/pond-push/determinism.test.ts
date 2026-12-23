// Pond Push's determinism: the same plans resolve to the same state, bit for bit, over 10,000 random
// plan sets (and to a pinned hash, so another machine or runtime that computes differently fails
// here); the golden replays still hold; whole matches replay from their seed; and the simulation's
// source has no floats, no float maths and no clocks (a source scan).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createRng, hash32 } from '../../engine/contracts/index.js';
import { canonicalHash, checkDeterminism, runSimulation } from '../../engine/game/sim.js';
import { simulatePlans } from './bot.js';
import { pondPush } from './engine.js';
import { checkGolden, POND_GOLDEN } from './golden.js';
import { POND_PUSH_SIM_ABI } from './meta.js';
import { initPond, type Move, type Plan } from './module-state.js';
import { decodePlan, encodePlan } from './plan-codec.js';

const SEATS = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: 'bot' as const, name: `B${i}`, level: 'normal' as const }));

/** Resolves one random plan set from a fresh floe of `players` seats; returns the final ducks' hash. */
function resolveRandom(rng: ReturnType<typeof createRng>): { hash: number; plans: Plan[]; players: number } {
  const players = 2 + rng.int(3);
  const st = initPond(rng.u32(), { mode: 'vs-ai', seats: SEATS(players) });
  const plans: Plan[] = [];
  for (let p = 0; p < players; p++) plans.push(Array.from({ length: st.ducksPer }, (): Move => ({ dir: rng.int(16), power: rng.int(6) })));
  const after = simulatePlans(st, plans, 400);
  return { hash: canonicalHash(after.map((d) => [d.x, d.y, d.vx, d.vy, d.alive, d.fall])), plans, players };
}

describe('pond push determinism', () => {
  it('resolves 10,000 random plan sets identically twice, to a pinned combined hash', () => {
    const a = createRng(0xd00d);
    const b = createRng(0xd00d);
    let combined = 0;
    for (let i = 0; i < 10_000; i++) {
      const ra = resolveRandom(a);
      const rb = resolveRandom(b);
      if (ra.hash !== rb.hash) throw new Error(`plan set ${i} resolved differently`);
      combined = hash32(`${combined}/${ra.hash}`);
    }
    // Pinned: a change here means the physics changed (bump POND_PUSH_SIM_ABI and re-pin) or this
    // runtime computes differently from the one that pinned it.
    expect(combined).toMatchInlineSnapshot(`981728783`);
  }, 60_000);

  it('plans survive their LAN bytes unchanged (commit-reveal seam), and bad bytes are refused', () => {
    const rng = createRng(7);
    for (let i = 0; i < 200; i++) {
      const plan = Array.from({ length: 4 }, (): Move => ({ dir: rng.int(16), power: rng.int(6) }));
      expect(decodePlan(encodePlan(plan), 4)).toEqual(plan);
    }
    expect(() => decodePlan(new Uint8Array([0x60]), 1)).toThrow(/power/);
    expect(() => decodePlan(new Uint8Array([0, 0]), 1)).toThrow(/expected/);
  });

  it('replays whole bot matches identically from the seed (2 and 4 seats)', () => {
    for (const n of [2, 4]) {
      const report = checkDeterminism({ game: pondPush, seed: 99 + n, steps: 1500, opts: { seats: SEATS(n), mode: 'attract' } });
      expect(report.ok, JSON.stringify(report)).toBe(true);
    }
  });

  it('reproduces a bot match from its recorded inputs alone', () => {
    const seats = SEATS(3);
    const live = runSimulation({ game: pondPush, seed: 5, steps: 1200, opts: { seats, mode: 'attract' } });
    const recording = live.inputs.flatMap((list, frame) => list.map((si) => ({ frame, player: si.player, input: si.input })));
    const replay = runSimulation({ game: pondPush, seed: 5, steps: 1200, opts: { seats, mode: 'attract' }, inputs: recording, bots: false });
    expect(replay.hash).toBe(live.hash);
  });

  it('every pinned golden run still replays to its hashes', () => {
    expect(POND_GOLDEN.every((r) => r.simAbi === POND_PUSH_SIM_ABI)).toBe(true);
    expect(checkGolden()).toEqual([]);
  });

  it('keeps floats, float maths and clocks out of the simulation source', () => {
    const dir = join(import.meta.dirname, '.');
    for (const file of ['physics.ts', 'module-state.ts', 'module-sync.ts', 'bot.ts', 'setup.ts', 'house.ts']) {
      // Comments may talk about numbers; only code counts.
      const code = readFileSync(join(dir, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '')
        .replace(/'[^'\n]*'|`[^`\n]*`/g, "''");
      const banned: [RegExp, string][] = [
        [/\b\d+\.\d+/, 'a float literal'],
        [/\b\d+e-?\d+/i, 'an exponent literal'],
        [/Math\.(random|sin|cos|tan|asin|acos|atan|atan2|pow|exp|log|log2|log10|sqrt|cbrt|hypot|fround)\b/, 'float maths'],
        [/\bDate\b|performance\.|process\.hrtime|setTimeout|setInterval/, 'a clock'],
        [/\b(toFixed|fromFixed)\(/, 'a float conversion'],
        [/\*\*/, 'exponentiation'],
      ];
      for (const [re, what] of banned) expect(re.test(code), `${file} uses ${what}: ${code.match(re)?.[0]}`).toBe(false);
    }
  });
});
