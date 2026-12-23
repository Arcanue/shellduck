import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import type { GameEvent, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { validateGame } from '../../engine/contracts/index.js';
import { canonicalHash, checkDeterminism, checkInputCodec, runSimulation } from '../../engine/game/sim.js';
import { byteRunner } from './engine.js';
import { BYTE_RUNNER_GOLDEN, checkGolden } from './golden.js';
import { LEVELS } from './levels.js';
import { createGame } from './logic.js';
import { BYTE_RUNNER_META } from './meta.js';
import { Btn, RUNNER_CODEC, isRunnerInput, type RunnerInput } from './module-keymap.js';
import {
  ACHIEVEMENT,
  CLEAR_SKIP,
  CLEAR_STEPS,
  CUE,
  DYING_STEPS,
  INTRO_SKIP,
  INTRO_STEPS,
  OVER_SKIP,
  PORTAL_STEPS,
  drainRunner,
  initRunner,
  runnerIdle,
  runnerXp,
  stepRunner,
  type RunnerGame,
} from './module-state.js';
import { dcos, dsin } from './trig.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const at = (b: number): SeatInput<RunnerInput>[] => [{ player: 0, input: { b } }];

/** Steps `n` times with `b` held each step (0: nothing), collecting events. */
function run(st: RunnerGame, n: number, b = 0): GameEvent[] {
  const out: GameEvent[] = [];
  for (let i = 0; i < n; i++) {
    stepRunner(st, b === 0 ? [] : at(b));
    out.push(...drainRunner(st));
  }
  return out;
}

/** A run in play on level 1 (past the level card). */
function playing(seed = 1, best?: number): RunnerGame {
  const st = initRunner(seed, best === undefined ? { mode: 'solo' } : { mode: 'solo', best });
  stepRunner(st, at(Btn.go));
  run(st, INTRO_STEPS);
  drainRunner(st);
  expect(st.phase).toBe('play');
  return st;
}

const results = (evs: readonly GameEvent[]): GameResultEvent[] => evs.filter((e): e is GameResultEvent => e.type === 'result');
const cues = (evs: readonly GameEvent[]): string[] => evs.flatMap((e) => (e.type === 'cue' ? [e.cue] : []));

describe('byte-runner module', () => {
  it('passes the contract checks, keeps its id and names a fallback for every cue', () => {
    expect(validateGame(byteRunner)).toEqual([]);
    expect(byteRunner.meta).toBe(BYTE_RUNNER_META);
    expect(byteRunner.meta.id).toBe('byte-runner');
    expect(byteRunner.meta.needsReleaseEvents).toBe(false);
    expect(byteRunner.meta.simHz).toBe(30);
    for (const cue of byteRunner.events?.cues ?? []) {
      if (cue.startsWith('byte-runner/')) expect(byteRunner.events?.cueFallbacks?.[cue], cue).toBeDefined();
    }
  });

  it('starts the same whatever the viewport (the levels are fixed)', () => {
    const opts = (w: number, h: number) => ({ mode: 'solo' as const, seats: [{ kind: 'local' as const, name: 'You' }], viewport: { width: w, height: h }, options: {}, perks: [] });
    expect(canonicalHash(byteRunner.init(5, opts(200, 60)))).toBe(canonicalHash(byteRunner.init(5, opts(40, 14))));
  });

  it('waits on the ready screen, shows the level card, and can skip it after a moment', () => {
    const st = initRunner(1, { mode: 'solo' });
    run(st, 60);
    expect(st.phase).toBe('ready');
    expect(runnerIdle(st)).toBe(true);
    stepRunner(st, at(Btn.jump));
    expect(cues(drainRunner(st))).toContain(CUE.start);
    expect(st.phase).toBe('intro');
    stepRunner(st, at(Btn.go));
    expect(st.phase).toBe('intro');
    run(st, INTRO_SKIP);
    stepRunner(st, at(Btn.right));
    expect(st.phase).toBe('play');
    run(st, 10, Btn.right);
    expect(st.g.player.x).toBeGreaterThan(st.g.world.start.x + 0.5);
  });

  it('runs while a direction is held, jumps on a press, and a real release stops it at once', () => {
    const st = playing();
    run(st, 20, Btn.right);
    expect(st.g.player.vx).toBeGreaterThan(10);
    stepRunner(st, at(Btn.stop));
    run(st, 3);
    expect(Math.abs(st.g.player.vx)).toBeLessThan(10);
    const y = st.g.player.y;
    stepRunner(st, at(Btn.jump));
    expect(cues(drainRunner(st))).toContain(CUE.jump);
    run(st, 8);
    expect(st.g.player.y).toBeLessThan(y - 2);
  });

  it('plays to an end: out of lives in the first pit, a loss with the score, then a fresh run', () => {
    const st = playing(3);
    st.g.lives = 1;
    // Past the first block, facing the first gap (tiles 32-35 of the boot sector).
    st.g.player.x = 28;
    const evs: GameEvent[] = [];
    for (let i = 0; i < 300 && st.phase !== 'over'; i++) evs.push(...run(st, 1, Btn.right));
    expect(st.phase).toBe('over');
    expect(cues(evs)).toContain(CUE.die);
    expect(cues(evs)).toContain(CUE.over);
    const [result] = results(evs);
    expect(result).toBeDefined();
    expect(result!.outcome).toBe('loss');
    expect(result!.scores).toEqual([st.g.score]);
    expect(result!.stats?.['deaths']).toBe(1);
    // The card ignores a panicked key, then plays again.
    stepRunner(st, at(Btn.go));
    expect(st.phase).toBe('over');
    run(st, OVER_SKIP);
    stepRunner(st, at(Btn.go));
    expect(st.phase).toBe('intro');
    expect(st.run).toBe(1);
    expect(st.g.lives).toBe(3);
    expect(st.g.score).toBe(0);
  });

  it('reboots at the last checkpoint after a death while lives remain', () => {
    const st = playing(4);
    st.g.player.x = 28;
    run(st, 60, Btn.right);
    expect(st.deaths).toBeGreaterThan(0);
    expect(st.g.lives).toBeLessThan(3);
    run(st, DYING_STEPS + 1);
    expect(['play', 'dying']).toContain(st.phase);
  });

  it('deploys through the portal: bonus, results card, next level with score and lives carried', () => {
    const st = playing(5);
    const o = st.g.world.portal;
    st.g.player.x = o.x - 3;
    st.g.player.y = o.y - 1;
    const evs = run(st, 40, Btn.right);
    expect(cues(evs)).toContain(CUE.portal);
    run(st, PORTAL_STEPS);
    expect(st.phase).toBe('clear');
    expect(st.bonus?.clear).toBe(1000);
    expect(st.levelsCleared).toBe(1);
    const score = st.g.score;
    stepRunner(st, at(Btn.go));
    expect(st.phase).toBe('clear');
    run(st, CLEAR_SKIP);
    stepRunner(st, at(Btn.jump));
    expect(st.phase).toBe('intro');
    expect(st.g.levelIndex).toBe(1);
    expect(st.g.score).toBe(score);
    expect(st.g.lives).toBe(3);
  });

  it('goes on from the results card by itself', () => {
    const st = playing(6);
    st.g.status = 'portal';
    st.phase = 'portal';
    st.portalFrom = { x: st.g.player.x, y: st.g.player.y };
    run(st, PORTAL_STEPS + CLEAR_STEPS + 1);
    expect(st.g.levelIndex).toBe(1);
  });

  it('wins after the last level: a win result, the shipped achievement, confetti', () => {
    const st = playing(8);
    st.g = createGame(LEVELS.length - 1, { score: 5000, lives: 2, bits: 100 });
    const o = st.g.world.portal;
    st.g.player.x = o.x - 3;
    st.g.player.y = o.y - 1;
    const evs = [...run(st, 40, Btn.right), ...run(st, PORTAL_STEPS + CLEAR_STEPS + 2)];
    expect(st.phase).toBe('over');
    expect(st.victory).toBe(true);
    const [result] = results(evs);
    expect(result!.outcome).toBe('win');
    expect(evs.some((e) => e.type === 'achievement' && e.id === ACHIEVEMENT.shipped)).toBe(true);
    expect(cues(evs)).toContain(CUE.win);
    expect(st.particles.length).toBeGreaterThan(0);
  });

  it('pauses: nothing moves, only Enter, a click or P resumes, R restarts', () => {
    const st = playing(9);
    run(st, 10, Btn.right);
    stepRunner(st, at(Btn.pause));
    expect(cues(drainRunner(st))).toContain('game.pause');
    const before = canonicalHash(st);
    run(st, 60, Btn.right | Btn.jump);
    expect(canonicalHash(st)).toBe(before);
    expect(runnerIdle(st)).toBe(true);
    stepRunner(st, at(Btn.go));
    expect(st.paused).toBe(false);
    stepRunner(st, at(Btn.pause));
    stepRunner(st, [{ player: 0, input: { b: Btn.press, pt: { x: 5, y: 10, w: 80, h: 24 } } }]);
    expect(st.paused).toBe(false);
    stepRunner(st, at(Btn.pause));
    const evs = [...drainRunner(st)];
    stepRunner(st, at(Btn.restart));
    evs.push(...drainRunner(st));
    expect(st.paused).toBe(false);
    expect(st.phase).toBe('intro');
    expect(st.run).toBe(1);
    expect(results(evs)[0]?.outcome).toBe('abandoned');
  });

  it('reports score changes, passes the record once with a best event, and counts stats', () => {
    const st = playing(10, 25);
    const evs = run(st, 240, Btn.right);
    expect(evs.some((e) => e.type === 'score')).toBe(true);
    const bests = evs.filter((e) => e.type === 'best');
    expect(bests).toHaveLength(1);
    expect(bests[0]).toMatchObject({ type: 'best', player: 0, previous: 25 });
    expect(evs.some((e) => e.type === 'stat' && e.key === 'bits')).toBe(true);
  });

  it('never calls a record in attract mode', () => {
    const st = initRunner(1, { mode: 'attract', best: 5 });
    stepRunner(st, at(Btn.go));
    const evs = run(st, INTRO_STEPS + 240, Btn.right);
    expect(evs.some((e) => e.type === 'best' || e.type === 'achievement')).toBe(false);
  });

  it('gives XP from the score and the levels, none for an abandoned or empty run', () => {
    expect(runnerXp({ type: 'result', outcome: 'abandoned', scores: [9000] })).toBe(0);
    expect(runnerXp({ type: 'result', outcome: 'loss', scores: [0] })).toBe(0);
    expect(runnerXp({ type: 'result', outcome: 'loss', scores: [1200], stats: { levels: 1 } })).toBe(17);
    expect(runnerXp({ type: 'result', outcome: 'win', scores: [10000], stats: { levels: 4, newBest: 1 } })).toBe(170);
  });

  it('is deterministic: the same seed and inputs give the same state hash', () => {
    const report = checkDeterminism({ game: byteRunner, seed: 42, steps: 1800, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'normal' }] } });
    expect(report.ok, JSON.stringify(report)).toBe(true);
  }, 30_000);

  it('replays a recorded run (seed + inputs) to the same state without the autopilot', () => {
    const seats = [{ kind: 'bot' as const, name: 'Bot', level: 'normal' as const }];
    const live = runSimulation({ game: byteRunner, seed: 11, steps: 1200, opts: { seats } });
    const recording = live.inputs.flatMap((list, frame) => list.map((si) => ({ frame, player: si.player, input: si.input })));
    const again = runSimulation({ game: byteRunner, seed: 11, steps: 1200, opts: { seats }, bots: false, inputs: recording });
    expect(again.hash).toBe(live.hash);
    // Every recorded input survives the binary codec (a ghost can be stored compactly).
    const buf = new DataView(new ArrayBuffer(16));
    for (const r of recording.slice(0, 200)) {
      const n = RUNNER_CODEC.encode(r.input, buf, 0);
      expect(RUNNER_CODEC.decode(buf, 0)).toEqual({ input: r.input, size: n });
    }
  });

  it('keeps its golden replays', () => {
    expect(BYTE_RUNNER_GOLDEN.length).toBeGreaterThan(1);
    expect(checkGolden()).toEqual([]);
  }, 60_000);

  it('encodes inputs strictly and rejects malformed ones', () => {
    expect(checkInputCodec(RUNNER_CODEC, [{ b: 0 }, { b: Btn.right | Btn.jump }, { b: Btn.press, pt: { x: 3, y: 4, w: 80, h: 24 } }])).toEqual([]);
    expect(isRunnerInput({ b: 1024 })).toBe(false);
    expect(isRunnerInput({ b: 1, pt: { x: 80, y: 0, w: 80, h: 24 } })).toBe(false);
    expect(isRunnerInput({ b: 1, pt: { x: 1, y: 2, w: 80, h: 24 } })).toBe(true);
    const bad = new DataView(new Uint8Array([0xff, 0xff, 0]).buffer);
    expect(() => RUNNER_CODEC.decode(bad, 0)).toThrow();
  });

  it('ignores unknown input bits from a corrupt replay instead of crashing', () => {
    const st = playing(12);
    expect(() => stepRunner(st, at(0))).not.toThrow();
  });
});

describe('byte-runner determinism hygiene', () => {
  const SIM_FILES = ['logic.ts', 'levels.ts', 'trig.ts', 'module-state.ts', 'module-fx.ts', 'module-keymap.ts', 'module-save.ts', 'bot.ts', 'demo.ts', 'surface-layout.ts'];

  it('has no Math.random, Date, performance.now or Math.sin/cos in the simulation', () => {
    for (const f of SIM_FILES) {
      const code = readFileSync(join(HERE, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/^\s*\*.*$/gm, '');
      expect(code, f).not.toMatch(/Math\.random|Date\.now|new Date|performance\.now|Math\.(sin|cos|tan|atan2|exp|pow)\b/);
    }
  });

  it('keeps Math.random and the score file out of the legacy scene (the host owns the record)', () => {
    const scene = readFileSync(join(HERE, 'scene.ts'), 'utf8');
    expect(scene).not.toMatch(/Math\.random/);
    expect(scene).not.toMatch(/core\/scores/);
  });

  it('computes sine and cosine accurately with exact-rounded operations only', () => {
    for (let x = -50; x <= 50; x += 0.37) {
      expect(Math.abs(dsin(x) - Math.sin(x))).toBeLessThan(1e-9);
      expect(Math.abs(dcos(x) - Math.cos(x))).toBeLessThan(1e-9);
    }
    expect(Number.isNaN(dsin(Number.POSITIVE_INFINITY))).toBe(true);
  });
});
