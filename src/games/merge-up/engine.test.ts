import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GameEvent, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { validateGame } from '../../engine/contracts/index.js';
import { canonicalHash, checkDeterminism, runSimulation } from '../../engine/game/sim.js';
import { mergeUp } from './engine.js';
import { MERGE_UP_GOLDEN, checkGolden } from './golden.js';
import { move, type Board, type Dir } from './logic.js';
import { MERGE_UP_META } from './meta.js';
import type { MergeInput } from './module-keymap.js';
import {
  ACHIEVEMENT,
  ANIM_STEPS,
  CARD_DELAY,
  CONFIRM_STEPS,
  CUE,
  SLIDE_STEPS,
  drainMerge,
  initMerge,
  mergeIdle,
  mergeXp,
  runSeed,
  stepMerge,
  tracksFor,
  type MergeGame,
} from './module-state.js';

const at = (input: MergeInput): SeatInput<MergeInput>[] => [{ player: 0, input }];
const slide = (dir: Dir): MergeInput => ({ kind: 'slide', dir });

/** Applies one input and returns the events of that step. */
function send(st: MergeGame, input: MergeInput): readonly GameEvent[] {
  stepMerge(st, at(input));
  return drainMerge(st);
}

function settle(st: MergeGame, steps = ANIM_STEPS + 60): GameEvent[] {
  const out: GameEvent[] = [];
  for (let i = 0; i < steps; i++) {
    stepMerge(st, []);
    out.push(...drainMerge(st));
  }
  return out;
}

function withBoard(board: Board, seed = 1, best?: number): MergeGame {
  const st = initMerge(seed, best === undefined ? {} : { best });
  st.board = board.map((r) => [...r]);
  drainMerge(st);
  return st;
}

const count = (b: Board): number => b.flat().filter((v) => v !== 0).length;

/** A board with no move left (a checkerboard of 2s and 4s). */
const STUCK_BUT_ONE: Board = [
  [2, 4, 2, 4],
  [4, 2, 4, 2],
  [2, 4, 2, 4],
  [4, 2, 4, 0],
];

describe('merge-up module', () => {
  it('passes the contract checks', () => {
    expect(validateGame(mergeUp)).toEqual([]);
    expect(mergeUp.meta).toBe(MERGE_UP_META);
    expect(mergeUp.meta.id).toBe('merge-up');
    expect(mergeUp.meta.pacing).toBe('turn-based');
    expect(mergeUp.meta.needsReleaseEvents).toBe(false);
    for (const cue of mergeUp.events?.cues ?? []) {
      if (cue.startsWith('merge-up/')) expect(mergeUp.events?.cueFallbacks?.[cue], cue).toBeDefined();
    }
  });

  it('deals two opening tiles from the seed, whatever the viewport', () => {
    const opts = (width: number, height: number) => ({ mode: 'solo' as const, seats: [{ kind: 'local' as const, name: 'You' }], viewport: { width, height }, options: {}, perks: [] });
    const a = mergeUp.init(5, opts(200, 60));
    const b = mergeUp.init(5, opts(30, 13));
    expect(canonicalHash(a)).toBe(canonicalHash(b));
    expect(count(a.board)).toBe(2);
    const boards = new Set([1, 2, 3, 4, 5, 6, 7, 8].map((s) => JSON.stringify(initMerge(s, {}).board)));
    expect(boards.size).toBeGreaterThan(4);
    expect(runSeed(5, 0)).not.toBe(runSeed(5, 1));
    expect(drainMerge(initMerge(1, {}))).toContainEqual({ type: 'cue', cue: CUE.start });
  });

  it('applies a move in the step that receives it, with a spawn and the animation paths', () => {
    const st = withBoard([
      [2, 2, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 4],
      [0, 0, 0, 0],
    ]);
    const ev = send(st, slide('left'));
    expect(st.board[0]![0]).toBe(4);
    expect(st.board[2]![0]).toBe(4);
    expect(st.score).toBe(4);
    expect(st.moves).toBe(1);
    expect(count(st.board)).toBe(3);
    expect(st.anim.merged).toEqual([0]);
    expect(st.anim.spawned).toHaveLength(1);
    expect(st.anim.tracks).toEqual(tracksFor([[2, 2, 0, 0], [0, 0, 0, 0], [0, 0, 0, 4], [0, 0, 0, 0]], 'left'));
    expect(ev).toContainEqual({ type: 'score', player: 0, score: 4 });
    expect(ev).toContainEqual({ type: 'stat', key: 'merges', delta: 1 });
    expect(ev.find((e) => e.type === 'cue' && e.cue === CUE.merge)).toMatchObject({ pitch: 0 });
  });

  it('never lets the animation block input: a key mid-slide moves at once', () => {
    const st = withBoard([
      [2, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 2],
    ]);
    send(st, slide('right'));
    expect(st.anim.age).toBeLessThan(SLIDE_STEPS);
    const before = st.board.map((r) => [...r]);
    send(st, slide('down'));
    expect(st.moves).toBe(2);
    expect(st.board).not.toEqual(before);
    expect(st.anim.age).toBe(1);
  });

  it('draws spawns from the seed and the moves only: timing never changes them', () => {
    const moves: Dir[] = ['left', 'down', 'right', 'down', 'left', 'up', 'left', 'down', 'right', 'down'];
    const play = (gap: (i: number) => number): MergeGame => {
      const st = initMerge(42, {});
      moves.forEach((d, i) => {
        for (let k = 0; k < gap(i); k++) stepMerge(st, []);
        stepMerge(st, at(slide(d)));
      });
      drainMerge(st);
      return st;
    };
    const fast = play(() => 0);
    const slow = play((i) => (i * 7) % 23);
    const both = [fast, slow].map((s) => ({ board: s.board, score: s.score, rng: [...s.rng] }));
    expect(both[0]).toEqual(both[1]);
    // Two moves in one step apply in order, like two steps.
    const batched = initMerge(42, {});
    stepMerge(batched, [
      { player: 0, input: slide('left') },
      { player: 0, input: slide('down') },
    ]);
    const single = initMerge(42, {});
    stepMerge(single, at(slide('left')));
    stepMerge(single, at(slide('down')));
    expect(batched.board).toEqual(single.board);
  });

  it('refuses a move that changes nothing: no spawn, no move counted, a nudge and a soft cue', () => {
    const st = withBoard([
      [2, 4, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    const rng = [...st.rng];
    const ev = send(st, slide('left'));
    expect(st.moves).toBe(0);
    expect(count(st.board)).toBe(2);
    expect([...st.rng]).toEqual(rng);
    expect(st.bump?.dir).toBe('left');
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.bump, volume: 0.4 });
  });

  it('undoes one move, putting the spawn stream back so the same move deals the same tile', () => {
    const st = initMerge(9, {});
    send(st, slide('left'));
    settle(st);
    const before = { board: st.board.map((r) => [...r]), score: st.score };
    send(st, slide('down'));
    const after = st.board.map((r) => [...r]);
    const ev = send(st, { kind: 'undo' });
    expect(st.board).toEqual(before.board);
    expect(st.score).toBe(before.score);
    expect(st.undos).toBe(1);
    expect(st.undo).toBeNull();
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.undo });
    // Only one step back.
    send(st, { kind: 'undo' });
    expect(st.board).toEqual(before.board);
    send(st, slide('down'));
    expect(st.board).toEqual(after);
  });

  it('asks before throwing a run away: R twice within the window starts a new game', () => {
    const st = initMerge(3, {});
    send(st, { kind: 'restart' });
    expect(st.run).toBe(0); // nothing played yet: R does nothing
    send(st, slide('left'));
    send(st, slide('up'));
    const ask = send(st, { kind: 'restart' });
    expect(st.run).toBe(0);
    expect(st.confirm).toBeGreaterThan(0);
    expect(ask).toContainEqual({ type: 'cue', cue: CUE.ask, volume: 0.6 });
    settle(st, CONFIRM_STEPS);
    expect(st.confirm).toBe(0);
    send(st, { kind: 'restart' });
    expect(st.run).toBe(0);
    const ev = send(st, { kind: 'restart' });
    expect(st.run).toBe(1);
    expect(st.moves).toBe(0);
    expect(count(st.board)).toBe(2);
    expect(ev.find((e) => e.type === 'result')).toMatchObject({ outcome: 'abandoned' });
    expect(ev).toContainEqual({ type: 'stat', key: 'runs', delta: 1 });
  });

  it('ends when no move is left: one result, the card, then Enter deals a new game', () => {
    const st = withBoard(STUCK_BUT_ONE, 1, 500);
    // Sliding right fills the hole; whatever lands there, the checkerboard (or a lone pair) decides.
    let ev: GameEvent[] = [...send(st, slide('down'))];
    let guard = 0;
    while (st.phase === 'play' && guard++ < 20) {
      for (const d of ['left', 'right', 'up', 'down'] as const) {
        if (st.phase === 'play' && move(st.board, d).changed) ev.push(...send(st, slide(d)));
      }
    }
    expect(st.phase).toBe('over');
    const results = ev.filter((e): e is GameResultEvent => e.type === 'result');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ outcome: 'complete', scores: [st.score], stats: { top: expect.any(Number), moves: st.moves } });
    ev = [...send(st, { kind: 'go' })];
    expect(st.phase).toBe('over'); // the card is not up yet
    ev.push(...settle(st, CARD_DELAY));
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.over });
    settle(st);
    expect(mergeIdle(st)).toBe(true);
    send(st, { kind: 'undo' });
    expect(st.phase).toBe('over'); // no undo after the end
    send(st, { kind: 'go' });
    expect(st.phase).toBe('play');
    expect(st.run).toBe(1);
    expect(st.best).toBe(500);
  });

  it('reaches 2048: the goal card, achievements, keep going, and a win result at the end', () => {
    const st = withBoard([
      [1024, 1024, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    const ev = send(st, slide('left'));
    expect(st.phase).toBe('won');
    expect(st.reachedGoal).toBe(true);
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.goal });
    expect(ev).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.goal });
    expect(ev).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.clean });
    expect(ev).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.halfway });
    // Slides wait for the choice.
    const board = st.board.map((r) => [...r]);
    send(st, slide('right'));
    expect(st.board).toEqual(board);
    send(st, { kind: 'go' });
    expect(st.phase).toBe('play');
    expect(st.continued).toBe(true);
    send(st, slide('right'));
    expect(st.moves).toBe(2);
    // A new game after the goal reports the run as a win.
    send(st, { kind: 'restart' });
    const res = send(st, { kind: 'restart' });
    expect(res.find((e) => e.type === 'result')).toMatchObject({ outcome: 'win' });
  });

  it('a click on the goal card presses its buttons; a click on the board slides while playing', () => {
    const st = withBoard([
      [1024, 1024, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    send(st, { kind: 'tap', dir: 'left' });
    expect(st.phase).toBe('won');
    send(st, { kind: 'tap', dir: 'left' });
    expect(st.phase).toBe('won');
    send(st, { kind: 'tap', dir: 'up', card: 'go' });
    expect(st.phase).toBe('play');
    const other = withBoard([
      [1024, 1024, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    send(other, slide('left'));
    send(other, { kind: 'tap', dir: 'up', card: 'new' });
    expect(other.run).toBe(1);
  });

  it('calls a new best once, only over a real record, and awards achievements once', () => {
    const st = withBoard(
      [
        [4, 4, 8, 8],
        [0, 0, 0, 0],
        [16, 16, 32, 32],
        [0, 0, 0, 0],
      ],
      1,
      20,
    );
    const ev = send(st, slide('left'));
    expect(st.score).toBe(8 + 16 + 32 + 64);
    expect(ev).toContainEqual({ type: 'best', player: 0, score: 120, previous: 20 });
    expect(ev).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.quad });
    // The record outranks the new-tile callout made by the same move.
    expect(st.callout?.text).toBe('NEW BEST!');
    settle(st);
    const more = [...send(st, slide('left')), ...send(st, slide('right')), ...send(st, slide('left'))];
    expect(more.some((e) => e.type === 'best')).toBe(false);
    expect(more.filter((e) => e.type === 'achievement' && e.id === ACHIEVEMENT.quad)).toHaveLength(0);
  });

  it('pauses and resumes with the hub cues; nothing moves while paused', () => {
    const st = initMerge(1, {});
    send(st, slide('left'));
    const ev = send(st, { kind: 'pause' });
    expect(ev).toContainEqual({ type: 'cue', cue: 'game.pause' });
    const hash = canonicalHash(st);
    for (const d of ['up', 'down', 'left', 'right'] as const) stepMerge(st, at(slide(d)));
    stepMerge(st, at({ kind: 'undo' }));
    stepMerge(st, at({ kind: 'restart' }));
    for (let i = 0; i < 50; i++) stepMerge(st, []);
    expect(canonicalHash(st)).toBe(hash);
    expect(mergeIdle(st)).toBe(true);
    expect(send(st, { kind: 'pause' })).toContainEqual({ type: 'cue', cue: 'game.resume' });
    expect(st.paused).toBe(false);
  });

  it('idles once a move has settled, never in attract mode', () => {
    const st = initMerge(1, {});
    settle(st);
    expect(mergeIdle(st)).toBe(true);
    send(st, slide('left'));
    expect(mergeIdle(st)).toBe(false);
    settle(st);
    expect(mergeIdle(st)).toBe(true);
    expect(mergeIdle(initMerge(1, { mode: 'attract' }))).toBe(false);
  });

  it('ignores malformed inputs from a corrupt replay', () => {
    const st = initMerge(1, {});
    const hash = canonicalHash(st);
    stepMerge(st, at({ kind: 'nonsense' } as unknown as MergeInput));
    stepMerge(st, at({ kind: 'nonsense' } as unknown as MergeInput));
    const ref = initMerge(1, {});
    stepMerge(ref, []);
    stepMerge(ref, []);
    expect(canonicalHash(st)).toBe(canonicalHash(ref));
    expect(hash).not.toBe(canonicalHash(st));
  });

  it('turns a result into base XP', () => {
    const r = (outcome: GameResultEvent['outcome'], score: number, stats: Record<string, number>): GameResultEvent => ({ type: 'result', outcome, scores: [score], stats });
    expect(mergeXp(r('abandoned', 5000, { top: 512 }))).toBe(0);
    expect(mergeXp(r('complete', 0, { top: 4 }))).toBe(0);
    expect(mergeXp(r('complete', 2000, { top: 256, newBest: 1 }))).toBe(10 + 16 + 10);
    expect(mergeXp(r('win', 20000, { top: 2048 }))).toBe(100 + 22 + 50);
  });

  it('computes slide paths that land where the rules put the tiles', () => {
    const b: Board = [
      [2, 2, 2, 2],
      [4, 0, 4, 8],
      [0, 0, 0, 2],
      [8, 8, 0, 0],
    ];
    for (const d of ['left', 'right', 'up', 'down'] as const) {
      const res = move(b, d);
      const landed = new Map<number, number>();
      for (const t of tracksFor(b, d)) landed.set(t.to, (landed.get(t.to) ?? 0) + t.value);
      for (let i = 0; i < 16; i++) expect(landed.get(i) ?? 0, `${d} ${i}`).toBe(res.board[Math.floor(i / 4)]![i % 4]);
    }
  });

  it('is deterministic over long bot runs with ends and new games', () => {
    expect(checkDeterminism({ game: mergeUp, seed: 9, steps: 4 * 60 * 30, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'easy' }] } })).toEqual({ ok: true });
    const a = runSimulation({ game: mergeUp, seed: 11, steps: 1800, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'normal' }] } });
    const b = runSimulation({ game: mergeUp, seed: 11, steps: 1800, inputs: a.inputs.flatMap((list, frame) => list.map((si) => ({ frame, player: si.player, input: si.input }))), bots: false });
    expect(b.hash).toBe(a.hash);
  });
});

describe('no wall clock, no Math.random', () => {
  afterEach(() => vi.restoreAllMocks());

  it('plays whole runs (bots, undo, restarts, saves) without touching Math.random, Date or performance.now', () => {
    const boom = (): never => {
      throw new Error('wall clock or Math.random used inside the simulation');
    };
    vi.spyOn(Math, 'random').mockImplementation(boom);
    vi.spyOn(Date, 'now').mockImplementation(boom);
    vi.spyOn(performance, 'now').mockImplementation(boom);
    for (const level of ['easy', 'normal', 'hard'] as const) {
      const r = runSimulation({ game: mergeUp, seed: 31, steps: 2400, opts: { seats: [{ kind: 'bot', name: 'Bot', level }] } });
      expect(r.state.moves + r.state.run).toBeGreaterThan(0);
    }
    const st = initMerge(5, {});
    for (const input of [slide('left'), { kind: 'undo' } as const, slide('left'), { kind: 'restart' } as const, { kind: 'restart' } as const, { kind: 'pause' } as const, { kind: 'pause' } as const]) send(st, input);
    expect(mergeUp.deserialize!(mergeUp.serialize!(st)!).board).toEqual(st.board);
  });
});

describe('golden replays', () => {
  it('replay to their pinned hashes under this runtime', () => {
    expect(MERGE_UP_GOLDEN.length).toBeGreaterThanOrEqual(3);
    for (const run of MERGE_UP_GOLDEN) expect(run.hashes.length, run.name).toBe(run.steps / 600);
    expect(checkGolden()).toEqual([]);
  });

  it('the easy bot plays whole runs: it runs out of moves, reports, and starts again', () => {
    const r = runSimulation({ game: mergeUp, seed: 0xe5, steps: 3600, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'easy' }] } });
    expect(r.events.filter((e) => e.event.type === 'result').length).toBeGreaterThanOrEqual(1);
    expect(r.state.run).toBeGreaterThanOrEqual(1);
  });
});
