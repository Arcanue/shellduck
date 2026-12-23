import { describe, expect, it } from 'vitest';
import type { JsonValue } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { mergeUp } from './engine.js';
import { MERGE_UP_META } from './meta.js';
import { SAVE_FORMAT, deserializeMerge, serializeMerge } from './module-save.js';
import { drainMerge, initMerge, stepMerge, type MergeGame } from './module-state.js';
import type { Dir } from './logic.js';

function midRun(): MergeGame {
  const r = runSimulation({ game: mergeUp, seed: 12, steps: 1200, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'hard' }], best: 900 } });
  expect(r.state.phase).toBe('play');
  return r.state;
}

const roundTrip = (v: JsonValue | null): JsonValue => JSON.parse(JSON.stringify(v)) as JsonValue;

/** Everything a run is made of, without the juice and the event queue (which saves drop). */
const rulesOf = (s: MergeGame) => ({
  seed: s.seed,
  run: s.run,
  board: s.board,
  rng: [...s.rng],
  phase: s.phase,
  score: s.score,
  moves: s.moves,
  merges: s.merges,
  bestCombo: s.bestCombo,
  undos: s.undos,
  undo: s.undo === null ? null : { ...s.undo, rng: [...s.undo.rng] },
  reachedGoal: s.reachedGoal,
  continued: s.continued,
  best: s.best,
  newBest: s.newBest,
  bestCalled: s.bestCalled,
  awarded: s.awarded,
});

describe('merge-up saves', () => {
  it('saves under the meta save version, and has nothing to save after the end', () => {
    expect(SAVE_FORMAT).toBe(MERGE_UP_META.saveVersion);
    const st = initMerge(1, {});
    expect(serializeMerge(st)).not.toBeNull();
    st.board = [
      [2, 4, 8, 16],
      [32, 64, 128, 256],
      [512, 1024, 2, 4],
      [8, 16, 32, 0],
    ];
    stepMerge(st, [{ player: 0, input: { kind: 'slide', dir: 'right' } }]);
    expect(st.phase).toBe('over');
    expect(serializeMerge(st)).toBeNull();
  });

  it('round-trips a run through JSON to the identical run, which plays on exactly like the original', () => {
    const st = midRun();
    const back = deserializeMerge(roundTrip(serializeMerge(st)));
    expect(rulesOf(back)).toEqual(rulesOf(st));
    expect(back.paused).toBe(false);
    // Same moves from here, same spawns, same undo, same everything.
    const dirs: Dir[] = ['left', 'down', 'down', 'right', 'left', 'up', 'down', 'left'];
    for (const s of [st, back]) {
      drainMerge(s);
      for (const d of dirs) stepMerge(s, [{ player: 0, input: { kind: 'slide', dir: d } }]);
      stepMerge(s, [{ player: 0, input: { kind: 'undo' } }]);
      stepMerge(s, [{ player: 0, input: { kind: 'slide', dir: 'right' } }]);
    }
    expect(rulesOf(back)).toEqual(rulesOf(st));
    // A save of the restored run is the save of the original.
    expect(serializeMerge(back)).toEqual(serializeMerge(st));
  });

  it('keeps the goal card and the undo point across a save', () => {
    const st = initMerge(3, {});
    st.board = [
      [1024, 1024, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ];
    stepMerge(st, [{ player: 0, input: { kind: 'slide', dir: 'left' } }]);
    expect(st.phase).toBe('won');
    const back = deserializeMerge(roundTrip(serializeMerge(st)));
    expect(back.phase).toBe('won');
    stepMerge(back, [{ player: 0, input: { kind: 'undo' } }]);
    expect(back.board[0]).toEqual([1024, 1024, 0, 0]);
    expect(back.phase).toBe('play');
  });

  it('rejects malformed saves instead of building a broken state', () => {
    const good = serializeMerge(midRun()) as { [k: string]: JsonValue };
    const bad: JsonValue[] = [
      null,
      42,
      [],
      { ...good, format: 2 },
      { ...good, seed: -1 },
      { ...good, rng: [1, 2, 3] },
      { ...good, rng: [1, 2, 3, 2 ** 32] },
      { ...good, awarded: ['made-up'] },
      { ...good, phase: 'over' },
      { ...good, phase: 'won', reachedGoal: false },
      { ...good, board: [[2, 0, 0, 0]] },
      { ...good, board: [[3, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] },
      { ...good, board: [[2 ** 18, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] },
      { ...good, board: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] },
      { ...good, score: 1.5 },
      { ...good, undo: { board: good['board']!, score: 0, moves: 0, merges: 0, rng: 'x' } },
      { ...good, continued: 'yes' },
    ];
    for (const b of bad) expect(() => deserializeMerge(b), JSON.stringify(b).slice(0, 80)).toThrow(/save/);
  });
});
