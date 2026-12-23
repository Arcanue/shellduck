/**
 * The golden replays hold, and are what they say: whole matches, each to its result. And a recorded
 * match replays from its inputs alone, with no bot in the loop.
 */

import { describe, expect, it } from 'vitest';
import { runSimulation } from '../../engine/game/sim.js';
import { beakBrawl } from './engine.js';
import { BEAK_BRAWL_GOLDEN, CHECKPOINT_STEPS, checkGolden, printGolden, replayGolden, runGolden } from './golden.js';
import { BEAK_BRAWL_SIM_ABI } from './meta.js';
import { Screen } from './module-state.js';

describe('golden replays', () => {
  it('every pinned run still replays to its hashes', () => {
    expect(checkGolden()).toEqual([]);
    expect(BEAK_BRAWL_GOLDEN.length).toBeGreaterThanOrEqual(4);
    for (const run of BEAK_BRAWL_GOLDEN) {
      expect(run.hashes.length, run.name).toBe(run.steps / CHECKPOINT_STEPS);
      expect(run.simAbi, run.name).toBe(BEAK_BRAWL_SIM_ABI);
      expect(new Set(run.hashes).size, run.name).toBe(run.hashes.length);
    }
  });

  it('the versus runs are whole matches: each ends with one result, on the result screen; between them every fighter, stage and level', () => {
    const seen = { fighters: new Set<string>(), stages: new Set<string>(), levels: new Set<string>(), winners: new Set<number>(), rounds: new Set<number>() };
    for (const run of BEAK_BRAWL_GOLDEN.filter((r) => r.mode === 'vs-ai')) {
      const r = runGolden(run);
      const results = r.events.filter((e) => e.event.type === 'result');
      expect(results, run.name).toHaveLength(1);
      expect(r.state.screen, run.name).toBe(Screen.RESULT);
      expect(results[0]!.frame, run.name).toBeLessThan(run.steps - 150);
      const result = results[0]!.event;
      if (result.type !== 'result') throw new Error('not a result');
      seen.winners.add(result.winner ?? -1);
      seen.rounds.add((result.scores?.[0] ?? 0) + (result.scores?.[1] ?? 0));
      seen.fighters.add(run.options['fighter']!).add(run.options['foe']!);
      seen.stages.add(run.options['stage']!);
      seen.levels.add(run.level);
    }
    expect([...seen.fighters].sort()).toEqual(['bruna', 'mandy', 'quill', 'zip']);
    expect([...seen.stages].sort()).toEqual(['mill-roof', 'pond-dock']);
    expect([...seen.levels].sort()).toEqual(['easy', 'hard', 'normal']);
    // Both seats win somewhere, and both two-round and three-round matches are pinned.
    expect([...seen.winners].sort()).toEqual([0, 1]);
    expect([...seen.rounds].sort()).toEqual([2, 3]);
  });

  it('the preview run opens on its script and plays on', () => {
    const run = BEAK_BRAWL_GOLDEN.find((r) => r.mode === 'attract')!;
    const r = runGolden(run);
    expect(r.state.attract).toBe(1);
    expect(r.state.screen).toBe(Screen.FIGHT);
    expect(r.state.fight.who).toEqual([0, 1]);
    expect(r.state.fight.p[0].hitsLanded + r.state.fight.p[1].hitsLanded).toBeGreaterThan(5);
  });

  it('a recorded match replays from its inputs alone, bit for bit', () => {
    const run = BEAK_BRAWL_GOLDEN[0]!;
    const first = runGolden(run);
    const again = runSimulation({
      game: beakBrawl,
      seed: run.seed,
      steps: run.steps,
      opts: { mode: 'vs-ai', seats: [{ kind: 'remote', name: 'Replay 1' }, { kind: 'remote', name: 'Replay 2' }], options: { start: 'fight', level: run.level, ...run.options } },
      bots: false,
      inputs: (frame) => first.inputs[frame],
      hashEvery: CHECKPOINT_STEPS,
    });
    expect(again.hashes.map((h) => h.hash)).toEqual(run.hashes);
    expect(again.hash).toBe(first.hash);
    // One input per seat per step, each a number that fits the codec.
    expect(first.inputs.every((step) => step.length === 2)).toBe(true);
    expect(replayGolden(run)).toEqual(run.hashes);
    expect(printGolden([run])[0]).toBe(`${run.name}: [${run.hashes.join(', ')}]`);
  });

  it('a pin that no longer holds is reported with where it broke', () => {
    const run = BEAK_BRAWL_GOLDEN[0]!;
    const bent = { ...run, hashes: run.hashes.map((h, i) => (i === 2 ? h ^ 1 : h)) };
    expect(checkGolden([bent])).toEqual([{ name: run.name, atSeconds: 30, expected: bent.hashes[2], actual: run.hashes[2] }]);
    expect(checkGolden([{ ...run, simAbi: 'beak-brawl/0' }])).toEqual([{ name: run.name, atSeconds: -1, expected: 'beak-brawl/0', actual: BEAK_BRAWL_SIM_ABI }]);
  });
});
