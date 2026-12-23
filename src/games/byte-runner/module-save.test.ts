import { describe, expect, it } from 'vitest';
import type { JsonValue, Rng } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { canonicalHash, runSimulation } from '../../engine/game/sim.js';
import { runnerBot } from './bot.js';
import { byteRunner } from './engine.js';
import { LEVELS } from './levels.js';
import { createGame } from './logic.js';
import { Btn } from './module-keymap.js';
import { deserializeRunner, serializeRunner } from './module-save.js';
import { PORTAL_STEPS, drainRunner, initRunner, stepRunner, type RunnerGame } from './module-state.js';

const seats = [{ kind: 'bot' as const, name: 'Bot', level: 'normal' as const }];
const at = (steps: number, seed = 0x5b8d): RunnerGame => runSimulation({ game: byteRunner, seed, steps, opts: { seats } }).state;

/** The state without what a save drops on purpose: the juice, pending events, the pause, the music flag. */
function core(st: RunnerGame): string {
  const { particles: _p, popups: _q, flash: _f, flashMax: _m, flashTone: _t, shake: _s, events: _e, musicOn: _u, paused: _z, resultSent: _r, attract: _a, ...rest } = st;
  return String(canonicalHash(rest));
}

const roundTrip = (st: RunnerGame): RunnerGame => deserializeRunner(JSON.parse(JSON.stringify(serializeRunner(st))) as JsonValue);

/** Plays both states on with the same autopilot and checks they never drift apart. */
function playOnTogether(a: RunnerGame, b: RunnerGame, steps: number): void {
  const ra: Rng = createRng(9);
  const rb: Rng = createRng(9);
  for (let i = 0; i < steps; i++) {
    const ia = runnerBot(a, 0, 'normal', ra);
    const ib = runnerBot(b, 0, 'normal', rb);
    expect(ib).toEqual(ia);
    stepRunner(a, ia === null ? [] : [{ player: 0, input: ia }]);
    stepRunner(b, ib === null ? [] : [{ player: 0, input: ib }]);
    drainRunner(a);
    drainRunner(b);
    if (i % 50 === 0) expect(core(b), `step ${i}`).toBe(core(a));
  }
  expect(core(b)).toBe(core(a));
  // The cosmetic RNG was restored too, so the juice spawned after the restore matches.
  expect(b.particles).toEqual(a.particles);
}

describe('byte-runner saves', () => {
  it('declares save version 1', () => {
    expect(byteRunner.meta.saveVersion).toBe(1);
  });

  it('restores a run mid-level to the identical simulation, and it plays on identically', () => {
    for (const steps of [120, 400, 1000, 1700]) {
      const st = at(steps);
      if (st.phase !== 'play' && st.phase !== 'intro' && st.phase !== 'dying') continue;
      const back = roundTrip(st);
      expect(core(back), `after ${steps} steps`).toBe(core(st));
      expect(back.paused).toBe(false);
      playOnTogether(st, back, 450);
    }
  }, 30_000);

  it('restores mid-death (the robot breaking apart) and on the level card', () => {
    const dying = initRunner(3, { mode: 'solo' });
    stepRunner(dying, [{ player: 0, input: { b: Btn.go } }]);
    for (let i = 0; i < 100; i++) stepRunner(dying, []);
    dying.g.player.x = 28;
    for (let i = 0; i < 200 && dying.phase !== 'dying'; i++) stepRunner(dying, [{ player: 0, input: { b: Btn.right } }]);
    stepRunner(dying, []);
    expect(dying.phase).toBe('dying');
    const back = roundTrip(dying);
    expect(core(back)).toBe(core(dying));
    playOnTogether(dying, back, 200);

    const intro = initRunner(4, { mode: 'solo' });
    stepRunner(intro, [{ player: 0, input: { b: Btn.go } }]);
    for (let i = 0; i < 10; i++) stepRunner(intro, []);
    expect(core(roundTrip(intro))).toBe(core(intro));
  });

  it('saves the next level from the results card, and nothing on the ready screen, after the last level or at game over', () => {
    const st = initRunner(5, { mode: 'solo' });
    expect(serializeRunner(st)).toBeNull();
    stepRunner(st, [{ player: 0, input: { b: Btn.go } }]);
    for (let i = 0; i < 90; i++) stepRunner(st, []);
    st.g.player.x = st.g.world.portal.x - 3;
    st.g.player.y = st.g.world.portal.y - 1;
    for (let i = 0; i < 40 && st.phase !== 'portal'; i++) stepRunner(st, [{ player: 0, input: { b: Btn.right } }]);
    expect(st.phase).toBe('portal');
    // Saved on the way in (nothing was kept here once, and the whole run was lost): continuing enters again.
    for (let i = 0; i < 12; i++) stepRunner(st, []);
    const entering = roundTrip(st);
    expect(entering.phase).toBe('play');
    expect(entering.g.lives).toBe(st.g.lives);
    for (let i = 0; i < 3 && entering.phase !== 'portal'; i++) stepRunner(entering, []);
    expect(entering.phase).toBe('portal');
    for (let i = 0; i < PORTAL_STEPS + 1; i++) stepRunner(entering, []);
    expect(entering.phase).toBe('clear');
    expect(entering.levelsCleared).toBe(1);
    for (let i = 0; i < PORTAL_STEPS + 1; i++) stepRunner(st, []);
    expect(st.phase).toBe('clear');
    const next = roundTrip(st);
    expect(next.phase).toBe('intro');
    expect(next.g.levelIndex).toBe(1);
    expect(next.g.score).toBe(st.g.score);
    expect(next.g.lives).toBe(st.g.lives);
    expect(next.levelsCleared).toBe(1);

    const last = initRunner(6, { mode: 'solo' });
    last.g = createGame(LEVELS.length - 1);
    last.phase = 'clear';
    expect(serializeRunner(last)).toBeNull();
    last.phase = 'over';
    expect(serializeRunner(last)).toBeNull();
  });

  it('is stable: saving a restored run gives the same save', () => {
    const save = serializeRunner(at(800));
    const again = serializeRunner(deserializeRunner(JSON.parse(JSON.stringify(save)) as JsonValue));
    expect(again).toEqual(save);
  });

  it('rejects malformed saves (from disk) with an error, never a broken state', () => {
    const good = JSON.parse(JSON.stringify(serializeRunner(at(600)))) as Record<string, JsonValue>;
    const bad: JsonValue[] = [
      null,
      42,
      'save',
      [],
      { ...good, seed: -1 },
      { ...good, level: 9 },
      { ...good, level: 1.5 },
      { ...good, phase: 'over' },
      { ...good, awarded: ['made-up'] },
      { ...good, fx: [1, 2, 3] },
      { ...good, cause: 'lava' },
      { ...good, look: Number.MAX_VALUE },
      { ...good, rules: null },
      { ...good, rules: { ...(good['rules'] as object), lives: -1 } },
      { ...good, rules: { ...(good['rules'] as object), platforms: [] } },
      { ...good, rules: { ...(good['rules'] as object), taken: [2] } },
      { ...good, rules: { ...(good['rules'] as object), springs: [[0, 1]] } },
      { ...good, rules: { ...(good['rules'] as object), player: { ...((good['rules'] as Record<string, JsonValue>)['player'] as object), x: 99999 } } },
      { ...good, rules: { ...(good['rules'] as object), player: { ...((good['rules'] as Record<string, JsonValue>)['player'] as object), facing: 0 } } },
      { ...good, rules: { ...(good['rules'] as object), dead: true } },
      { ...good, carry: { score: 1, lives: 0, bits: 0 } },
    ];
    for (const b of bad) expect(() => deserializeRunner(b), JSON.stringify(b).slice(0, 80)).toThrow(/save/);
    for (const k of Object.keys(good)) {
      const { [k]: _gone, ...rest } = good;
      expect(() => deserializeRunner(rest), `without ${k}`).toThrow();
    }
  });

  it('survives random corruption: every corrupted save either throws or plays on', () => {
    const good = JSON.stringify(serializeRunner(at(900)));
    const rng = createRng(77);
    for (let i = 0; i < 300; i++) {
      const chars = good.split('');
      const n = 1 + rng.int(3);
      for (let k = 0; k < n; k++) chars[rng.int(chars.length)] = '0123456789-.,'[rng.int(13)]!;
      let data: JsonValue;
      try {
        data = JSON.parse(chars.join('')) as JsonValue;
      } catch {
        continue;
      }
      let st: RunnerGame;
      try {
        st = deserializeRunner(data);
      } catch {
        continue;
      }
      expect(() => {
        for (let s = 0; s < 120; s++) stepRunner(st, [{ player: 0, input: { b: Btn.right | (s % 20 === 0 ? Btn.jump : 0) } }]);
      }).not.toThrow();
    }
  }, 30_000);
});
