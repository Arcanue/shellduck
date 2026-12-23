import { describe, expect, it } from 'vitest';
import { hash32, type InputCodec } from '../contracts/index.js';
import { canonicalHash, checkDeterminism, checkInputCodec, rollbackSyncTest, runSimulation, simulationOpts, stateHash } from './sim.js';
import { duel, leakyDuel, turnGame, walker, type DuelState } from './testing/toy-games.js';

describe('canonicalHash()', () => {
  it('hashes equal plain data equally, whatever the key order', () => {
    expect(canonicalHash({ a: 1, b: [1, 2, { c: 'x' }] })).toBe(canonicalHash({ b: [1, 2, { c: 'x' }], a: 1 }));
    expect(canonicalHash(new Uint8Array([1, 2, 3]))).toBe(canonicalHash(new Uint8Array([1, 2, 3])));
  });

  it('tells apart values that a step could tell apart', () => {
    const distinct = [
      undefined,
      null,
      false,
      true,
      0,
      -0,
      1,
      Number.NaN,
      '1',
      1n,
      [],
      {},
      [1, 2],
      [2, 1],
      new Uint8Array([1]),
      new Int8Array([1]),
      new Map([[1, 2]]),
      new Map([
        [1, 2],
        [3, 4],
      ]),
      new Map([
        [3, 4],
        [1, 2],
      ]),
      new Set([1]),
      { a: 1 },
      { a: '1' },
      { a: [1] },
    ];
    const hashes = distinct.map(canonicalHash);
    expect(new Set(hashes).size).toBe(distinct.length);
  });

  it('folds NaN payloads and pins the encoding', () => {
    const otherNaN = new Float64Array(new Uint32Array([1, 0x7ff80000]).buffer)[0]!;
    expect(canonicalHash(otherNaN)).toBe(canonicalHash(Number.NaN));
    expect(canonicalHash({ x: [1, 'a', true, null] })).toMatchInlineSnapshot(`1215848305`);
  });

  it('rejects state that is not plain data', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    expect(() => canonicalHash(cyclic)).toThrow(/cycle/);
    expect(() => canonicalHash({ f: () => 1 })).toThrow(/plain data/);
    expect(() => canonicalHash([Symbol('s')])).toThrow(/plain data/);
    // A shared (non-cyclic) reference is fine.
    const shared = [1];
    expect(() => canonicalHash({ a: shared, b: shared })).not.toThrow();
  });
});

describe('stateHash()', () => {
  it('prefers the game’s hash, then its snapshot, then canonical data', () => {
    const state = duel.init(1, simulationOpts(duel));
    expect(stateHash(duel, state)).toBe(hash32(duel.snapshot!(state)));
    expect(stateHash({ ...duel, hash: () => -1 }, state)).toBe(0xffffffff);
    const w = walker.init(1, simulationOpts(walker));
    expect(stateHash(walker, w)).toBe(canonicalHash(w));
  });
});

describe('runSimulation()', () => {
  it('runs N steps with scripted inputs and hashes along the way', () => {
    const result = runSimulation({
      game: walker,
      seed: 3,
      steps: 90,
      opts: { options: { endAt: 60 } },
      inputs: [
        { frame: 0, player: 0, input: 'jump' },
        { frame: 10, player: 0, input: 'right' },
        { frame: 10, player: 0, input: 'right' },
      ],
      hashEvery: 30,
    });
    expect(result.frames).toBe(90);
    expect(result.state.x).toBe(2);
    expect(result.state.jumps).toBe(1);
    expect(result.hashes.map((h) => h.frame)).toEqual([29, 59, 89]);
    expect(result.hashes.at(-1)!.hash).toBe(result.hash);
    expect(result.events.filter((e) => e.event.type === 'result')).toEqual([{ frame: 59, event: { type: 'result', outcome: 'complete', scores: [10] } }]);
    expect(result.inputs[10]).toEqual([
      { player: 0, input: 'right' },
      { player: 0, input: 'right' },
    ]);
    // Same seed and script: same hash. Different seed: different hash.
    expect(runSimulation({ game: walker, seed: 3, steps: 90, opts: { options: { endAt: 60 } }, inputs: [{ frame: 0, player: 0, input: 'jump' }, { frame: 10, player: 0, input: 'right' }, { frame: 10, player: 0, input: 'right' }] }).hash).toBe(result.hash);
    expect(runSimulation({ game: walker, seed: 4, steps: 90 }).hash).not.toBe(result.hash);
  });

  it('accepts a script function and drives bots', () => {
    const seen: number[] = [];
    const result = runSimulation({
      game: walker,
      seed: 1,
      steps: 10,
      opts: { seats: [{ kind: 'local', name: 'me' }, { kind: 'bot', name: 'bot', level: 'easy' }] },
      inputs: (frame) => (frame % 2 === 0 ? [{ player: 0, input: 'jump' }] : undefined),
      onStep: (_s, frame) => seen.push(frame),
    });
    expect(seen).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(result.state.jumps).toBe(5);
    expect(result.state.log.filter((l) => l.includes(':1:'))).toHaveLength(10);
  });

  it('replaying the recorded inputs without bots reproduces the run', () => {
    const live = runSimulation({ game: duel, seed: 11, steps: 300, opts: { seats: [{ kind: 'bot', name: 'a' }, { kind: 'bot', name: 'b' }] } });
    const recording = live.inputs.flatMap((step, frame) => step.map((si) => ({ frame, player: si.player, input: si.input })));
    const replay = runSimulation({ game: duel, seed: 11, steps: 300, opts: { seats: [{ kind: 'remote', name: 'a' }, { kind: 'remote', name: 'b' }] }, inputs: recording, bots: false });
    expect(replay.hash).toBe(live.hash);
  });

  it('defaults to solo for one seat and vs-ai with bots for more', () => {
    expect(simulationOpts(walker).mode).toBe('solo');
    const two = simulationOpts(duel);
    expect(two.mode).toBe('vs-ai');
    expect(two.seats.map((s) => s.kind)).toEqual(['local', 'bot']);
    expect(simulationOpts(turnGame, { best: 5 }).best).toBe(5);
    expect(() => runSimulation({ game: walker, seed: 1, steps: -1 })).toThrow(RangeError);
  });
});

describe('checkDeterminism()', () => {
  it('passes a deterministic game', () => {
    expect(checkDeterminism({ game: duel, seed: 5, steps: 400 })).toEqual({ ok: true });
    expect(checkDeterminism({ game: walker, seed: 5, steps: 100, opts: { seats: [{ kind: 'local', name: 'me' }, { kind: 'bot', name: 'b' }] } })).toEqual({ ok: true });
  });

  it('finds the first frame where module-level state leaks into step', () => {
    const report = checkDeterminism({ game: leakyDuel(), seed: 5, steps: 400 });
    expect(report.ok).toBe(false);
    expect(report.frame).toBeGreaterThanOrEqual(0);
    expect(report.hashes![0]).not.toBe(report.hashes![1]);
  });
});

describe('rollbackSyncTest()', () => {
  it('passes a rollback-safe game', () => {
    expect(rollbackSyncTest({ game: duel, seed: 21, steps: 300, distance: 7 })).toEqual([]);
    expect(rollbackSyncTest({ game: duel, seed: 22, steps: 120, distance: 1, every: 5 })).toEqual([]);
  });

  it('catches state that lives outside the snapshot', () => {
    const problems = rollbackSyncTest({ game: leakyDuel(), seed: 21, steps: 300 });
    expect(problems.some((p) => p.kind === 'desync')).toBe(true);
  });

  it('catches non-canonical and oversized snapshots and restores that throw', () => {
    // A snapshot carrying something that is not state (a call counter): equal states, unequal bytes.
    let calls = 0;
    const sloppy = { ...duel, snapshot: (s: DuelState) => Uint8Array.from([...duel.snapshot!(s), calls++ & 0xff]), restore: (b: Uint8Array) => duel.restore!(b.subarray(0, b.length - 1)) };
    expect(rollbackSyncTest({ game: sloppy, seed: 1, steps: 3 }).map((p) => p.kind)).toContain('snapshot-not-canonical');
    const huge = { ...duel, snapshot: () => new Uint8Array(70_000), restore: () => duel.init(1, simulationOpts(duel)) };
    expect(rollbackSyncTest({ game: huge, seed: 1, steps: 1 }).map((p) => p.kind)).toContain('snapshot-size');
    const throws = { ...duel, restore: () => { throw new RangeError('nope'); } };
    expect(rollbackSyncTest({ game: throws, seed: 1, steps: 5 })).toEqual([{ frame: 0, kind: 'restore-threw', detail: 'RangeError: nope' }]);
    expect(() => rollbackSyncTest({ game: walker, seed: 1, steps: 1 })).toThrow(/cannot roll back/);
    expect(() => rollbackSyncTest({ game: duel, seed: 1, steps: 1, distance: 0 })).toThrow(RangeError);
  });

  it('range-checks untrusted snapshot bytes in the toy duel', () => {
    expect(() => duel.restore!(new Uint8Array(3))).toThrow(RangeError);
    const snap = duel.snapshot!(duel.init(1, simulationOpts(duel)));
    snap[8] = 200;
    expect(() => duel.restore!(snap)).toThrow(RangeError);
  });
});

describe('checkInputCodec()', () => {
  it('accepts a correct codec', () => {
    expect(checkInputCodec(duel.codec!, [0, 1, 2, 3, 4, 5, 6, 7])).toEqual([]);
  });

  it('reports lossy codecs, wrong sizes and throwing decoders', () => {
    const lossy: InputCodec<number> = { ...duel.codec!, encode: (i, out, o) => (out.setUint8(o, i & 3), 1) };
    expect(checkInputCodec(lossy, [5])).toEqual(['5 decoded as 1']);
    const wrongSize: InputCodec<number> = { ...duel.codec!, size: 2 };
    expect(checkInputCodec(wrongSize, [])).toEqual(['encode(0) wrote 1 bytes, codec.size is 2']);
    const strict: InputCodec<number> = { ...duel.codec!, encode: (i, out, o) => (out.setUint8(o, i), 1) };
    expect(checkInputCodec(strict, [9])[0]).toMatch(/decode\(9\) threw/);
    const throwing: InputCodec<number> = { ...duel.codec!, encode: () => { throw new Error('x'); } };
    expect(checkInputCodec(throwing, [])[0]).toMatch(/encode\(0\) threw/);
  });
});
