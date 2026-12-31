// The module as the host sees it: replays, golden pins, saves, idle, XP.
import { describe, expect, it } from 'vitest';
import type { JsonValue } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { canonicalHash, checkDeterminism } from '../../engine/game/sim.js';
import { beamBot } from './bot.js';
import { beamcatcher } from './engine.js';
import { checkGolden } from './golden.js';
import { deserializeBeam, serializeBeam } from './module-save.js';
import { beamXp, drainBeam, initBeam, stepBeam } from './module-state.js';
import { B, Phase, type BeamState } from './types.js';

const RNG = createRng(0);
function fly(s: BeamState, steps: number): void {
  for (let i = 0; i < steps; i++) {
    const move = beamBot(s, 0, 'hard', RNG);
    stepBeam(s, move === null ? [] : [{ player: 0, input: move }]);
    drainBeam(s);
  }
}

describe('beamcatcher as an engine game', () => {
  it('the same seed and inputs give the same run', () => {
    expect(checkDeterminism({ game: beamcatcher, seed: 9, steps: 90 * 60, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'normal' }] } })).toEqual({ ok: true });
  });

  it('the golden replays hold', () => {
    expect(checkGolden()).toEqual([]);
  });

  it('a bot never changes the state it looks at', () => {
    const s = initBeam(4, {});
    fly(s, 900);
    const before = canonicalHash(s);
    for (const level of ['easy', 'normal', 'hard'] as const) beamBot(s, 0, level, RNG);
    expect(canonicalHash(s)).toBe(before);
  });

  it('P pauses: nothing moves and the host may sleep; P goes on', () => {
    const s = initBeam(4, {});
    fly(s, 400);
    stepBeam(s, [{ player: 0, input: { b: B.Pause, m: 0, x: -1, c: -1 } }]);
    expect(beamcatcher.idle!(s)).toBe(true);
    drainBeam(s);
    const before = canonicalHash(s);
    stepBeam(s, [{ player: 0, input: { b: B.Shield, m: 1, x: -1, c: -1 } }]);
    expect(canonicalHash(s)).toBe(before);
    stepBeam(s, [{ player: 0, input: { b: B.Pause, m: 0, x: -1, c: -1 } }]);
    expect(beamcatcher.idle!(s)).toBe(false);
  });

  it('XP: nothing for a run thrown away or without a ship, more for more', () => {
    const result = (outcome: 'complete' | 'abandoned', stats: Record<string, number>) => ({ type: 'result' as const, outcome, scores: [1], stats });
    expect(beamXp(result('abandoned', { ships: 90, waves: 6 }))).toBe(0);
    expect(beamXp(result('complete', { ships: 0, waves: 0 }))).toBe(0);
    expect(beamXp(result('complete', { ships: 80, waves: 6, bosses: 1 }))).toBeGreaterThan(beamXp(result('complete', { ships: 20, waves: 2 })));
  });
});

describe('saves', () => {
  it('nothing to save on the first card and the last', () => {
    const s = initBeam(1, {});
    expect(serializeBeam(s)).toBeNull();
    s.phase = Phase.Over;
    expect(serializeBeam(s)).toBeNull();
  });

  it('a run saved at any moment, through JSON, plays on exactly as it would have', () => {
    let saved = 0;
    for (const at of [200, 900, 2400, 4000, 6500, 9000]) {
      const a = initBeam(11, { best: 50 });
      fly(a, at);
      const data = serializeBeam(a);
      if (data === null) continue;
      saved++;
      const b = deserializeBeam(JSON.parse(JSON.stringify(data)) as JsonValue);
      fly(a, 1200);
      fly(b, 1200);
      // The juice is not saved, and it never touches the rules.
      const rules = ({ parts: _p, rings: _r, popups: _o, shake: _s, fxRng: _f, musicOn: _m, events: _e, ...rest }: BeamState) => rest;
      expect(rules(b), `saved at step ${at}`).toEqual(rules(a));
    }
    expect(saved).toBeGreaterThanOrEqual(4);
  });

  it('a damaged save is refused, field by field', () => {
    const s = initBeam(11, {});
    fly(s, 900);
    const good = JSON.parse(JSON.stringify(serializeBeam(s))) as Record<string, JsonValue>;
    expect(() => deserializeBeam(good)).not.toThrow();
    for (const key of Object.keys(good)) {
      for (const bad of [null, 'x', -1e12, { a: 1 }, 1.5e300]) expect(() => deserializeBeam({ ...good, [key]: bad }), `${key} = ${JSON.stringify(bad)}`).toThrow();
      const { [key]: _gone, ...rest } = good;
      expect(() => deserializeBeam(rest), `${key} missing`).toThrow();
    }
    expect(() => deserializeBeam({ ...good, foes: [{ id: 1 }] })).toThrow();
    expect(() => deserializeBeam({ ...good, rng: [0, 0, 0, 0] })).toThrow();
    for (const bad of [null, 3, 'save', []]) expect(() => deserializeBeam(bad)).toThrow();
  });
});
