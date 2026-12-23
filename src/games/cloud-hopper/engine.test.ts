import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GameEvent, GameResultEvent, SeatInfo, SeatInput } from '../../engine/contracts/index.js';
import { MAX_SNAPSHOT_BYTES, validateGame } from '../../engine/contracts/index.js';
import { canonicalHash, checkDeterminism, runSimulation, stateHash } from '../../engine/game/sim.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { DT, H, MEDALS, START_Y } from './logic.js';
import { cloudHopper } from './engine.js';
import { tableSin } from './module-fx.js';
import { ACTION_FLAP, ACTION_PAUSE, ACTION_QUIT, ACTION_RESTART, CLOUD_HOPPER_KEYMAP, isHopInput, keyLegends, type HopInput } from './module-keymap.js';
import { CLOUD_HOPPER_META } from './meta.js';
import { CLOUD_HOPPER_GOLDEN, checkGolden } from './golden.js';
import { deserializeHopper, serializeHopper } from './module-save.js';
import {
  CARD_DELAY_S,
  CUE,
  CUE_KIT_FALLBACK,
  CUES,
  MEDAL_ACHIEVEMENTS,
  PIP_X,
  RETRY_DELAY_S,
  SCORE_SCALE,
  WORLD_W,
  drainHopper,
  hopperXp,
  initHopper,
  runSeed,
  stepHopper,
  type HopperState,
} from './module-state.js';

const HARD: readonly SeatInfo[] = [{ kind: 'bot', name: 'Bot', level: 'hard' }];
const NORMAL: readonly SeatInfo[] = [{ kind: 'bot', name: 'Bot', level: 'normal' }];
const STEPS_PER_S = 60;

/** Steps one input (or none) and returns the drained events. */
function tick(state: HopperState, input?: HopInput): readonly GameEvent[] {
  stepHopper(state, input === undefined ? [] : [{ player: 0, input }]);
  return drainHopper(state);
}

/** Steps `n` times without input, collecting events. */
function idleSteps(state: HopperState, n: number): GameEvent[] {
  const out: GameEvent[] = [];
  for (let i = 0; i < n; i++) out.push(...tick(state));
  return out;
}

/** Flaps on the autopilot's schedule until `until` returns true or `limit` steps pass. */
function flyUntil(state: HopperState, until: (s: HopperState) => boolean, limit = 60 * STEPS_PER_S): GameEvent[] {
  const out: GameEvent[] = [];
  for (let i = 0; i < limit && !until(state); i++) {
    const s = state.sim;
    const next = s.pillars.find((p) => p.x + 12 + 3.2 > s.pipX);
    const target = next ? next.gapY + next.gap * 0.18 : H / 2;
    const want = s.phase === 'ready' || (s.phase === 'play' && s.y > target && s.vy > 0);
    out.push(...tick(state, want ? 'flap' : undefined));
  }
  return out;
}

/** Plays a fresh match into a crash: one flap, then free fall into the ground. */
function crashed(best = 0): HopperState {
  const st = initHopper(42, { best });
  tick(st, 'flap');
  idleSteps(st, 3 * STEPS_PER_S);
  return st;
}

const cues = (events: readonly GameEvent[]): string[] => events.flatMap((e) => (e.type === 'cue' ? [e.cue] : []));
const results = (events: readonly GameEvent[]): GameResultEvent[] => events.filter((e): e is GameResultEvent => e.type === 'result');

afterEach(() => {
  vi.restoreAllMocks();
});

describe('module definition', () => {
  it('passes the contract validation', () => {
    expect(validateGame(cloudHopper)).toEqual([]);
  });

  it('declares a 60 Hz solo arcade game that fits a 32×11 view', () => {
    expect(CLOUD_HOPPER_META).toMatchObject({ id: 'cloud-hopper', simHz: 60, minCols: 32, minRows: 11, modes: ['solo'], net: 'local', pacing: 'realtime' });
    expect(cloudHopper.meta).toBe(CLOUD_HOPPER_META);
  });

  it('lists every cue it emits, each with a kit fallback', () => {
    for (const cue of Object.values(CUE)) {
      expect(CUES).toContain(cue);
      expect(CUE_KIT_FALLBACK[cue]).toMatch(/^sfx\./);
    }
    expect(cloudHopper.events?.cues).toEqual(CUES);
  });

  it('offers one achievement per medal', () => {
    expect(cloudHopper.events?.achievements?.map((a) => a.id)).toEqual(expect.arrayContaining(['copper-feather', 'silver-wing', 'golden-crest', 'starfire']));
    expect(MEDAL_ACHIEVEMENTS).toHaveLength(MEDALS.length);
  });
});

describe('determinism', () => {
  it('replays identically from the same seed with the bot flying', () => {
    expect(checkDeterminism({ game: cloudHopper, seed: 7, steps: 40 * STEPS_PER_S, opts: { seats: NORMAL } })).toEqual({ ok: true });
  });

  it('replays identically from the same seed and scripted inputs, restarts included', () => {
    const script = (frame: number): readonly SeatInput<HopInput>[] | undefined => {
      if (frame % 600 === 599) return [{ player: 0, input: 'restart' }];
      if (frame % 300 === 150) return [{ player: 0, input: 'pause' }];
      if (frame % 300 === 170) return [{ player: 0, input: 'pause' }];
      return frame % 19 === 0 ? [{ player: 0, input: 'flap' }] : undefined;
    };
    expect(checkDeterminism({ game: cloudHopper, seed: 99, steps: 3000, inputs: script })).toEqual({ ok: true });
  });

  it('reproduces a bot run from its recorded inputs alone (a replay)', () => {
    const live = runSimulation({ game: cloudHopper, seed: 0x5eed, steps: 30 * STEPS_PER_S, opts: { seats: NORMAL } });
    const recording = live.inputs.flatMap((list, frame) => list.map((si) => ({ frame, player: si.player, input: si.input })));
    expect(recording.length).toBeGreaterThan(20);
    const replay = runSimulation({ game: cloudHopper, seed: 0x5eed, steps: 30 * STEPS_PER_S, inputs: recording, bots: false });
    expect(replay.hash).toBe(live.hash);
    expect(replay.state.sim.score).toBe(live.state.sim.score);
  });

  it('does not depend on the viewport: the world is a fixed width', () => {
    const run = (width: number, height: number) => runSimulation({ game: cloudHopper, seed: 5, steps: 20 * STEPS_PER_S, opts: { seats: HARD, viewport: { width, height } } }).hash;
    const base = run(80, 24);
    expect(run(32, 11)).toBe(base);
    expect(run(160, 48)).toBe(base);
    expect(run(300, 90)).toBe(base);
    expect(initHopper(1, {}).sim.viewW).toBe(WORLD_W);
  });

  it('gives different seeds different spires', () => {
    const a = runSimulation({ game: cloudHopper, seed: 1, steps: 10 * STEPS_PER_S, opts: { seats: HARD } });
    const b = runSimulation({ game: cloudHopper, seed: 2, steps: 10 * STEPS_PER_S, opts: { seats: HARD } });
    expect(a.state.sim.pillars.map((p) => p.gapY)).not.toEqual(b.state.sim.pillars.map((p) => p.gapY));
  });

  it('never reads Math.random or the wall clock while stepping', () => {
    const boom = (): never => {
      throw new Error('nondeterministic call inside step()');
    };
    vi.spyOn(Math, 'random').mockImplementation(boom);
    vi.spyOn(Date, 'now').mockImplementation(boom);
    vi.spyOn(performance, 'now').mockImplementation(boom);
    const r = runSimulation({ game: cloudHopper, seed: 3, steps: 30 * STEPS_PER_S, opts: { seats: NORMAL } });
    expect(r.frames).toBe(30 * STEPS_PER_S);
  });

  it('keeps the state plain data that hashes canonically and stays small', () => {
    const r = runSimulation({ game: cloudHopper, seed: 11, steps: 25 * STEPS_PER_S, opts: { seats: NORMAL } });
    expect(() => canonicalHash(r.state)).not.toThrow();
    expect(stateHash(cloudHopper, r.state)).toBe(r.hash);
    const json = JSON.stringify(r.state, (_k, v: unknown) => (v instanceof Uint32Array ? [...v] : v));
    expect(json.length).toBeLessThan(MAX_SNAPSHOT_BYTES);
  });

  it('bobs Cinder on Get Ready with the fixed-point sine, within a hair of the legacy Math.sin', () => {
    const st = initHopper(1, {});
    for (let i = 0; i < 90; i++) {
      tick(st);
      expect(st.sim.y).toBe(START_Y + tableSin(st.sim.t * 3.2) * 2.2);
      expect(Math.abs(st.sim.y - (START_Y + Math.sin(st.sim.t * 3.2) * 2.2))).toBeLessThan(0.01);
    }
  });

  it('gives run N of a seed the same spires however the earlier runs went', () => {
    const firstGaps = (st: HopperState): number[] => {
      flyUntil(st, (s) => s.sim.pillars.length >= 3);
      return st.sim.pillars.slice(0, 3).map((p) => p.gapY);
    };
    const a = initHopper(77, {});
    tick(a, 'flap');
    idleSteps(a, 30);
    tick(a, 'restart');
    const b = initHopper(77, {});
    flyUntil(b, (s) => s.sim.score >= 4);
    tick(b, 'restart');
    expect(a.run).toBe(1);
    expect(b.run).toBe(1);
    expect(firstGaps(a)).toEqual(firstGaps(b));
    expect(runSeed(77, 0)).not.toBe(runSeed(77, 1));
  });
});

describe('inputs', () => {
  it('starts the run on the first flap', () => {
    const st = initHopper(1, {});
    const ev = tick(st, 'flap');
    expect(st.sim.phase).toBe('play');
    expect(cues(ev)).toContain(CUE.hop);
    expect(ev).toContainEqual({ type: 'stat', key: 'runs', delta: 1 });
    expect(ev).toContainEqual({ type: 'music', track: 'bgm.arcade' });
  });

  it('pauses and resumes only in play, freezing everything while paused', () => {
    const st = initHopper(1, {});
    tick(st, 'pause');
    expect(st.paused).toBe(false);
    tick(st, 'flap');
    expect(cues(tick(st, 'pause'))).toEqual(['game.pause']);
    expect(st.paused).toBe(true);
    expect(cloudHopper.idle?.(st)).toBe(true);
    const frozen = canonicalHash(st);
    idleSteps(st, 30);
    tick(st, 'flap');
    expect(canonicalHash(st)).toBe(frozen);
    expect(cues(tick(st, 'pause'))).toEqual(['game.resume']);
    expect(st.paused).toBe(false);
    expect(cloudHopper.idle?.(st)).toBe(false);
  });

  it('restarts from the pause card', () => {
    const st = initHopper(1, {});
    tick(st, 'flap');
    tick(st, 'pause');
    tick(st, 'restart');
    expect(st.run).toBe(1);
    expect(st.paused).toBe(false);
    expect(st.sim.phase).toBe('ready');
  });

  it('ignores restart on Get Ready and reports a restarted run as abandoned', () => {
    const st = initHopper(1, {});
    tick(st, 'restart');
    expect(st.run).toBe(0);
    tick(st, 'flap');
    idleSteps(st, 10);
    const ev = tick(st, 'restart');
    expect(results(ev)).toEqual([expect.objectContaining({ outcome: 'abandoned', scores: [0] })]);
    expect(st.run).toBe(1);
    expect(st.sim.phase).toBe('ready');
  });

  it('holds the game-over card for a moment before a flap flies again', () => {
    const st = crashed();
    expect(st.over).toBe(true);
    expect(st.overT).toBeGreaterThan(RETRY_DELAY_S);
    const early = initHopper(42, {});
    tick(early, 'flap');
    flyUntilOver(early);
    tick(early, 'flap');
    expect(early.over).toBe(true);
    idleSteps(early, Math.ceil(RETRY_DELAY_S * STEPS_PER_S));
    tick(early, 'flap');
    expect(early.over).toBe(false);
    expect(early.run).toBe(1);
    expect(early.sim.phase).toBe('ready');
  });

  it('maps resolved actions to inputs, whatever key fired them', () => {
    const tracker = fakeTracker([CLOUD_HOPPER_KEYMAP]);
    const inputFor = (ev: Parameters<typeof tracker.feed>[0]): HopInput | null => cloudHopper.input(ev, { actions: tracker.feed(ev) } as never);
    for (const name of ['space', 'up', 'w', 'k', 'enter', 'kpenter'] as const) expect(inputFor(key(name))).toBe('flap');
    expect(inputFor(mouse('down', 3, 3))).toBe('flap');
    expect(inputFor(key('p'))).toBe('pause');
    expect(inputFor(key('r'))).toBe('restart');
    expect(inputFor(key('q'))).toBeNull();
    expect(inputFor(key('x'))).toBeNull();
    expect(inputFor(key('space', { action: 'repeat' }))).toBeNull();
  });

  it('names its keys for hint chips, in ASCII at glyph tier 0', () => {
    expect(keyLegends(ACTION_FLAP, 1).slice(0, 2)).toEqual(['Space', '↑']);
    expect(keyLegends(ACTION_FLAP, 0).slice(0, 2)).toEqual(['Space', 'Up']);
    expect(keyLegends(ACTION_PAUSE, 1)).toEqual(['P']);
    expect(keyLegends(ACTION_RESTART, 1)).toEqual(['R']);
    expect(keyLegends(ACTION_QUIT, 1)).toEqual(['Q']);
    expect(CLOUD_HOPPER_KEYMAP.actions.every((a) => a.repeat !== true)).toBe(true);
  });

  it('rejects anything that is not an input', () => {
    expect(isHopInput('flap')).toBe(true);
    expect(isHopInput('jump')).toBe(false);
    const st = initHopper(1, {});
    stepHopper(st, [{ player: 0, input: 'jump' as HopInput }]);
    expect(st.sim.phase).toBe('ready');
  });
});

/** Flaps once, then falls until the card is up. */
function flyUntilOver(st: HopperState): void {
  for (let i = 0; i < 10 * STEPS_PER_S && !st.over; i++) tick(st);
}

describe('events', () => {
  it('reports spires, medals, the new best and one result per run', () => {
    const st = initHopper(0x5eed, { best: 3 });
    const ev = flyUntil(st, (s) => s.sim.score >= 10);
    const scores = ev.flatMap((e) => (e.type === 'score' ? [e.score] : []));
    expect(scores).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(ev.filter((e) => e.type === 'stat' && e.key === 'spires')).toHaveLength(10);
    expect(ev.flatMap((e) => (e.type === 'cue' && e.cue === CUE.score ? [e.pitch] : []))).toEqual([...SCORE_SCALE]);
    expect(cues(ev).filter((c) => c === CUE.best)).toHaveLength(1);
    expect(ev).toContainEqual({ type: 'stat', key: 'new-best', delta: 1 });
    expect(ev).toContainEqual({ type: 'achievement', id: 'copper-feather' });
    expect(cues(ev)).toContain(CUE.medal);
    expect(st.newBest).toBe(true);
    expect(results(ev)).toEqual([]);

    const end = idleSteps(st, 5 * STEPS_PER_S);
    expect(cues(end)).toEqual(expect.arrayContaining([CUE.crash, CUE.land, CUE.over]));
    expect(results(end)).toEqual([{ type: 'result', outcome: 'complete', scores: [10], stats: expect.objectContaining({ spires: 10, newBest: 1, medal: 1 }) }]);
    expect(results(idleSteps(st, 60))).toEqual([]);
    // Restarting from the card does not report the run twice.
    expect(results(tick(st, 'restart'))).toEqual([]);
    expect(st.best).toBe(10);
  });

  it('raises the game-over card a moment after the crash, once Cinder is down', () => {
    const st = initHopper(42, {});
    tick(st, 'flap');
    let crashedAt = -1;
    for (let i = 0; i < 5 * STEPS_PER_S && !st.over; i++) {
      if (cues(tick(st)).includes(CUE.crash)) crashedAt = i;
      if (st.over) {
        expect(st.sim.grounded).toBe(true);
        expect((i - crashedAt) * DT).toBeGreaterThanOrEqual(CARD_DELAY_S - 1e-9);
      }
    }
    expect(crashedAt).toBeGreaterThanOrEqual(0);
    expect(st.over).toBe(true);
  });

  it('plays the music cue once per match', () => {
    const r = runSimulation({ game: cloudHopper, seed: 1, steps: 40 * STEPS_PER_S, opts: { seats: NORMAL } });
    expect(r.events.filter((e) => e.event.type === 'music')).toHaveLength(1);
  });

  it('drains events exactly once', () => {
    const st = initHopper(1, {});
    stepHopper(st, [{ player: 0, input: 'flap' }]);
    expect(drainHopper(st).length).toBeGreaterThan(0);
    expect(drainHopper(st)).toEqual([]);
  });
});

describe('xp', () => {
  const result = (outcome: GameResultEvent['outcome'], score: number, newBest = 0): GameResultEvent => ({ type: 'result', outcome, scores: [score], stats: { newBest } });

  it('pays nothing for abandoned or empty runs', () => {
    expect(hopperXp(result('abandoned', 30))).toBe(0);
    expect(hopperXp(result('complete', 0))).toBe(0);
    expect(hopperXp({ type: 'result', outcome: 'complete' })).toBe(0);
  });

  it('pays a point a spire plus medal and new-best bonuses', () => {
    expect(hopperXp(result('complete', 7))).toBe(7);
    expect(hopperXp(result('complete', 12))).toBe(12 + 5);
    expect(hopperXp(result('complete', 25, 1))).toBe(25 + 10 + 10);
    expect(hopperXp(result('complete', 60))).toBe(60 + 25);
    expect(cloudHopper.events?.xpFor?.(result('complete', 12))).toBe(17);
  });
});

describe('Continue-shelf saves', () => {
  it('saves only a run in flight', () => {
    expect(serializeHopper(initHopper(1, {}))).toBeNull();
    expect(serializeHopper(crashed())).toBeNull();
  });

  it('resumes a saved run (unpaused: the host holds it), and it then plays out exactly as the original', () => {
    const st = initHopper(0x5eed, { best: 2 });
    flyUntil(st, (s) => s.sim.score >= 3);
    const save = serializeHopper(st);
    expect(save).not.toBeNull();
    const back = deserializeHopper(JSON.parse(JSON.stringify(save)));
    // Not the game's own pause card: the hub opens its pause menu over a continued run (GM-06).
    expect(back.paused).toBe(false);
    expect(back.sim).toEqual(st.sim);
    expect([...back.world]).toEqual([...st.world]);
    expect(back.best).toBe(2);
    for (let i = 0; i < 300; i++) {
      const flapNow = i % 23 === 0;
      tick(st, flapNow ? 'flap' : undefined);
      tick(back, flapNow ? 'flap' : undefined);
    }
    expect(back.sim).toEqual(st.sim);
  });

  it('throws on malformed saves', () => {
    const st = initHopper(3, {});
    tick(st, 'flap');
    const good = serializeHopper(st) as Record<string, unknown>;
    const bad = (patch: (o: Record<string, unknown>) => void): unknown => {
      const copy = JSON.parse(JSON.stringify(good)) as Record<string, unknown>;
      patch(copy);
      return copy;
    };
    expect(() => deserializeHopper(null)).toThrow();
    expect(() => deserializeHopper([] as never)).toThrow();
    expect(() => deserializeHopper(bad((o) => (o['world'] = [0, 0, 0, 0])) as never)).toThrow();
    expect(() => deserializeHopper(bad((o) => (o['fx'] = [1, 2, 3])) as never)).toThrow();
    expect(() => deserializeHopper(bad((o) => (o['seed'] = -1)) as never)).toThrow();
    expect(() => deserializeHopper(bad((o) => ((o['sim'] as Record<string, unknown>)['y'] = 'high')) as never)).toThrow();
    expect(() => deserializeHopper(bad((o) => ((o['sim'] as Record<string, unknown>)['phase'] = 'dead')) as never)).toThrow();
    expect(() => deserializeHopper(bad((o) => ((o['sim'] as Record<string, unknown>)['pillars'] = Array.from({ length: 100 }, () => ({})))) as never)).toThrow();
    expect(() => deserializeHopper(bad((o) => ((o['sim'] as Record<string, unknown>)['pillars'] = [{ id: 1 }])) as never)).toThrow();
    expect(deserializeHopper(good as never).sim.pipX).toBe(PIP_X);
  });
});

describe('golden replays (pinned hashes, also checked under Bun in CI)', () => {
  it('every pinned run still replays to its hashes', () => {
    expect(checkGolden()).toEqual([]);
  });

  it('pins the current sim ABI, and reports where a run leaves its pins', () => {
    expect(CLOUD_HOPPER_GOLDEN.every((r) => r.simAbi === CLOUD_HOPPER_META.simAbi)).toBe(true);
    const run = CLOUD_HOPPER_GOLDEN[1]!;
    const tampered = { ...run, hashes: run.hashes.map((h, i) => (i === 1 ? h ^ 1 : h)) };
    expect(checkGolden([tampered])).toEqual([{ name: run.name, atSeconds: 20, expected: run.hashes[1]! ^ 1, actual: run.hashes[1] }]);
    expect(checkGolden([{ ...run, simAbi: 'cloud-hopper/0' }])).toMatchObject([{ atSeconds: -1, expected: 'cloud-hopper/0' }]);
  });
});
