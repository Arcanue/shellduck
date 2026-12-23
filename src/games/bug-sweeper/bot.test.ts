import { describe, expect, it } from 'vitest';
import type { BotLevel } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { planFor, sureMoves, sweepBot } from './bot.js';
import { bugSweeper } from './engine.js';
import { COVERED } from './logic.js';
import { drainSweep, initSweep, stepSweep, type SweepGame } from './module-state.js';

function opened(diff: string, seed: number): SweepGame {
  const st = initSweep(seed, { mode: 'solo', options: { difficulty: diff } });
  stepSweep(st, [{ player: 0, input: { kind: 'reveal' } }]);
  drainSweep(st);
  return st;
}

describe('bug-sweeper autopilot', () => {
  it('only proves true things: every sure flag is a bug, every sure reveal or chord is safe', () => {
    for (let seed = 1; seed <= 40; seed++) {
      for (const diff of ['beginner', 'intermediate', 'expert']) {
        const st = opened(diff, seed);
        // Apply sure moves until none are left, checking each.
        for (let round = 0; round < 400; round++) {
          const plans = sureMoves(st.board, true);
          if (plans.length === 0 || st.board.status !== 'playing') break;
          for (const p of plans) {
            if (p.op === 'flag') expect(st.board.bug[p.cell], `seed ${seed} ${diff}`).toBe(true);
            if (p.op === 'reveal') expect(st.board.bug[p.cell], `seed ${seed} ${diff}`).toBe(false);
          }
          const p = plans[0]!;
          stepSweep(st, [{ player: 0, input: { kind: 'cell', op: p.op, cell: p.cell } }]);
          drainSweep(st);
          expect(st.board.status).not.toBe('lost');
        }
      }
    }
  });

  it('starts at the cursor, walks to its target a tile at a time, and paces itself', () => {
    const st = initSweep(3, { mode: 'solo', options: { difficulty: 'expert' } });
    expect(planFor(st.board, 'hard', st.cursor)).toEqual({ cell: st.cursor, op: 'reveal', guess: false });
    for (let i = 0; i < 10; i++) stepSweep(st, []);
    expect(sweepBot(st, 0, 'hard')).toEqual({ kind: 'reveal' });
    stepSweep(st, [{ player: 0, input: { kind: 'reveal' } }]);
    // Right after an action the bot waits.
    expect(sweepBot(st, 0, 'easy')).toBeNull();
    for (let i = 0; i < 20; i++) stepSweep(st, []);
    const next = sweepBot(st, 0, 'hard');
    expect(next).not.toBeNull();
    expect(['move', 'reveal', 'flag', 'chord']).toContain(next!.kind);
    // Never for another seat, never while paused.
    expect(sweepBot(st, 1, 'hard')).toBeNull();
    st.paused = true;
    expect(sweepBot(st, 0, 'hard')).toBeNull();
  });

  it('does not change the state it looks at', () => {
    const st = opened('intermediate', 9);
    for (let i = 0; i < 30; i++) stepSweep(st, []);
    const before = JSON.stringify(st);
    for (const level of ['easy', 'normal', 'hard'] as const) sweepBot(st, 0, level);
    expect(JSON.stringify(st)).toBe(before);
  });

  it('clears boards, and plays better the higher its level', () => {
    const wins = (level: BotLevel, diff: string): number => {
      const r = runSimulation({ game: bugSweeper, seed: 77, steps: 30 * 600, opts: { mode: 'attract', seats: [{ kind: 'bot', name: 'Bot', level }], options: { difficulty: diff } } });
      return r.events.filter((e) => e.event.type === 'result' && e.event.outcome === 'win').length;
    };
    const hard = wins('hard', 'beginner');
    const easy = wins('easy', 'beginner');
    expect(hard).toBeGreaterThan(10);
    expect(hard).toBeGreaterThan(easy);
    expect(wins('normal', 'intermediate')).toBeGreaterThan(0);
  });

  it('leaves a finished board to people outside attract mode', () => {
    const st = opened('beginner', 2);
    for (let i = 0; i < 81; i++) if (!st.board.bug[i] && st.board.state[i] === COVERED) stepSweep(st, [{ player: 0, input: { kind: 'cell', op: 'reveal', cell: i } }]);
    for (let i = 0; i < 200; i++) stepSweep(st, []);
    expect(st.phase).toBe('over');
    expect(sweepBot(st, 0, 'hard')).toBeNull();
  });
});
