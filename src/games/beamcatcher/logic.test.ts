// The rules of a wave: shield, catches, blast, damage, cards, and the flow of a run.
import { describe, expect, it } from 'vitest';
import { createRng } from '../../engine/contracts/index.js';
import { beamBot } from './bot.js';
import { BOSS_ENTER, bossPhase } from './bosses.js';
import { addBolt, mirrored, shieldSteps } from './logic.js';
import { drainBeam, initBeam, stepBeam } from './module-state.js';
import { BLAST_DAMAGE, CARD_GUARD, CHARGE_BOLT, CHARGE_MIN, CLEAR_STEPS, HULL_START, KINDS, MAX, OVER_DELAY, PERFECT_STEPS, SAFE_STEPS, SHIELD_WAIT, SHIP_Y, WATER_Y, WORLD_W } from './tuning.js';
import { B, Kind, Mode, Phase, type BeamInput, type BeamState, type Foe } from './types.js';
import { UPGRADES, Up, drawCards, openUpgrades } from './upgrades.js';
import { STORY_WAVES, bossOf, flockOf, isBossWave } from './waves.js';

const input = (b: number, more: Partial<BeamInput> = {}) => [{ player: 0, input: { b, m: 0 as const, x: -1, c: -1, ...more } }];
const run = (s: BeamState, steps: number, m: -1 | 0 | 1 = 0): void => {
  for (let i = 0; i < steps; i++) stepBeam(s, m === 0 ? [] : input(0, { m }));
};
const foe = (over: Partial<Foe>): Foe => ({ id: 900, k: Kind.Kite, x: 20, y: 20, hp: 1, max: 1, hx: -60, hy: 8, mode: Mode.Flock, t: 0, fx: 20, fy: 20, cd: 9999, hit: 0, ...over });

/** In play, with one ship far off to the side so that the wave goes on, and nothing about to fire. */
function arena(): BeamState {
  const s = initBeam(1, {});
  stepBeam(s, input(B.Shield));
  s.foes = [foe({ hp: 99, max: 99 })];
  s.waveSize = 1;
  s.fireT = 100_000;
  drainBeam(s);
  return s;
}

describe('the shield', () => {
  it('catches a beam: charge, a catch, no damage; early in its life the catch is perfect and counts double', () => {
    for (const [age, charge, perfects] of [[2, CHARGE_BOLT * 2, 1], [PERFECT_STEPS + 5, CHARGE_BOLT, 0]] as const) {
      const s = arena();
      stepBeam(s, input(B.Shield));
      run(s, age);
      addBolt(s, s.x, SHIP_Y - 8, 0, 0.5);
      run(s, 1);
      expect(s).toMatchObject({ catches: 1, perfects, charge, hull: HULL_START });
    }
  });

  it('does not stop a thorn', () => {
    const s = arena();
    stepBeam(s, input(B.Shield));
    addBolt(s, s.x, SHIP_Y - 6, 0, 1, true);
    run(s, 8);
    expect(s).toMatchObject({ catches: 0, hull: HULL_START - 1, combo: 0 });
  });

  it('goes down by itself, cannot go up again at once, and the gun is silent behind it', () => {
    const s = arena();
    stepBeam(s, input(B.Shield));
    s.shots.length = 0;
    run(s, shieldSteps(s) - 2);
    expect(s.shield).toBeGreaterThan(0);
    expect(s.shots).toEqual([]);
    run(s, 2);
    expect(s.shield).toBe(0);
    stepBeam(s, input(B.Shield));
    expect(s.shield).toBe(0);
    run(s, SHIELD_WAIT);
    stepBeam(s, input(B.Shield));
    expect(s.shield).toBeGreaterThan(0);
  });

  it('time slows after a perfect catch for what falls, not for the rocket', () => {
    const s = arena();
    s.slow = 10;
    addBolt(s, 100, 10, 0, 1);
    const x = s.x;
    run(s, 10, 1);
    expect(s.bolts[0]!.y).toBeCloseTo(15);
    expect(s.x).toBeGreaterThan(x + 10);
  });
});

describe('the blast', () => {
  it('needs charge, spends all of it, clears beams and thorns, and is the only thing that hurts a mirror barge', () => {
    const s = arena();
    const barge = foe({ id: 901, k: Kind.Mirror, x: s.x, y: 40, hx: 0, hy: 27, hp: 5, max: 5 });
    s.foes.push(barge);
    s.charge = CHARGE_MIN - 1;
    stepBeam(s, input(B.Blast));
    expect(s.blast).toBe(0);
    run(s, 60);
    expect(barge.hp).toBe(5);
    s.charge = 100;
    addBolt(s, s.x, 50, 0, 0.1);
    addBolt(s, s.x, 55, 0, 0.1, true);
    stepBeam(s, input(B.Blast));
    expect(s.charge).toBe(0);
    run(s, 3);
    expect(s.bolts.filter((b) => Math.abs(b.x - s.x) < 4 && b.y > 45)).toEqual([]);
    run(s, Math.ceil(5 / BLAST_DAMAGE));
    expect(s.foes.some((f) => f.k === Kind.Mirror)).toBe(false);
    expect(s.kills).toBe(1);
  });

  it('six ships in one blast are counted for the achievement, once', () => {
    const s = arena();
    for (let i = 0; i < 7; i++) s.foes.push(foe({ id: 910 + i, x: s.x, y: 20 + i * 5, hx: 0, hy: 8 + i * 5 }));
    s.charge = 100;
    stepBeam(s, input(B.Blast));
    run(s, 90);
    expect(drainBeam(s).filter((e) => e.type === 'stat' && e.key === 'big-throws')).toHaveLength(1);
  });
});

describe('damage', () => {
  it('a hit costs one hull and gives a moment of safety', () => {
    const s = arena();
    s.combo = 20;
    addBolt(s, s.x, SHIP_Y - 4, 0, 1);
    run(s, 4);
    expect(s).toMatchObject({ hull: HULL_START - 1, combo: 0, waveHit: true });
    addBolt(s, s.x, SHIP_Y - 4, 0, 1);
    run(s, 6);
    expect(s.hull).toBe(HULL_START - 1);
    run(s, SAFE_STEPS);
    addBolt(s, s.x, SHIP_Y - 4, 0, 1);
    run(s, 6);
    expect(s.hull).toBe(HULL_START - 2);
  });

  it('a ship that reaches the water costs one too', () => {
    const s = arena();
    s.foes.push(foe({ id: 902, x: 20, y: WATER_Y - 3, mode: Mode.Loose, hx: 0 }));
    run(s, 10);
    expect(s.hull).toBe(HULL_START - 1);
    expect(s.foes).toHaveLength(1);
  });

  it('the last hull ends the run: one result, then a card that takes no key at first', () => {
    const s = arena();
    s.hull = 1;
    addBolt(s, s.x, SHIP_Y - 4, 0, 1);
    run(s, 4);
    expect(s.phase).toBe(Phase.Over);
    const events = [];
    for (let i = 0; i < OVER_DELAY + CARD_GUARD - 6; i++) {
      stepBeam(s, input(B.Shield));
      events.push(...drainBeam(s));
    }
    expect(s.phase).toBe(Phase.Over);
    expect(events.filter((e) => e.type === 'result')).toMatchObject([{ outcome: 'complete' }]);
    run(s, 8);
    stepBeam(s, input(B.Shield));
    expect(s).toMatchObject({ phase: Phase.Play, run: 1, score: 0, wave: 0, hull: HULL_START });
    expect(drainBeam(s).some((e) => e.type === 'result')).toBe(false);
  });

  it('restarting in the middle of a run sends an abandoned result', () => {
    const s = arena();
    s.score = 700;
    stepBeam(s, input(B.Restart));
    expect(drainBeam(s).filter((e) => e.type === 'result')).toMatchObject([{ outcome: 'abandoned', scores: [700] }]);
    expect(s).toMatchObject({ run: 1, best: 700, score: 0 });
  });
});

describe('flagships', () => {
  it('cannot be hurt on the way in, have three phases, and the Mirror Count opens and shuts', () => {
    const s = arena();
    s.wave = 9;
    const boss = foe({ id: 903, k: Kind.MirrorCount, x: WORLD_W / 2, y: -14, hx: 0, hy: 9, hp: 90, max: 90, mode: Mode.Enter, cd: 0 });
    s.foes = [boss];
    s.safe = 1e9;
    s.charge = 100;
    stepBeam(s, input(B.Blast));
    run(s, 60);
    expect(boss.hp).toBe(90);
    run(s, BOSS_ENTER);
    let shut = 0;
    let open = 0;
    for (let i = 0; i < 900; i++) {
      s.shots.length = 0;
      run(s, 1);
      if (mirrored(boss)) shut++;
      else open++;
    }
    expect(shut).toBeGreaterThan(200);
    expect(open).toBeGreaterThan(200);
    expect([90, 50, 10].map((hp) => bossPhase({ hp, max: 90 }))).toEqual([0, 1, 2]);
  });

  it('end each chapter in turn', () => {
    expect([4, 9, 14, 19, 24].map((w) => [isBossWave(w), bossOf(w)])).toEqual([[true, Kind.Lamplighter], [true, Kind.MirrorCount], [true, Kind.CrownNest], [true, Kind.Lamplighter], [true, Kind.MirrorCount]]);
  });
});

describe('waves and cards', () => {
  it('every flock fits the sky, and the Long Night makes up its own', () => {
    const rng = createRng(5);
    for (let w = 0; w < 60; w++) {
      if (isBossWave(w)) continue;
      const flock = flockOf(w, rng);
      expect(flock.length, `wave ${w}`).toBeGreaterThan(5);
      expect(flock.length, `wave ${w}`).toBeLessThan(MAX.foes - 8);
      for (const p of flock) {
        expect(KINDS[p.k]).toBeDefined();
        expect(Math.abs(p.col) * 15 + 11 + 7, `wave ${w}`).toBeLessThanOrEqual(WORLD_W / 2);
      }
    }
    expect(flockOf(STORY_WAVES, createRng(1))).toBeDefined();
  });

  it('a cleared wave offers three different cards; a card is kept, and none is taken by a key still going down', () => {
    const s = arena();
    s.foes = [];
    run(s, 1);
    expect(s.phase).toBe(Phase.Clear);
    run(s, CLEAR_STEPS + 1);
    expect(s.phase).toBe(Phase.Cards);
    expect(new Set(s.offer).size).toBe(3);
    stepBeam(s, input(B.Shield));
    expect(s.phase).toBe(Phase.Cards);
    run(s, CARD_GUARD);
    stepBeam(s, input(B.Left));
    expect(s.pick).toBe(0);
    const up = s.offer[0]!;
    const before = s.ups[up]!;
    stepBeam(s, input(B.Shield));
    expect(s).toMatchObject({ phase: Phase.Play, wave: 1 });
    if (up !== Up.Patch) expect(s.ups[up]).toBe(before + 1);
  });

  it('offers nothing that is full, and goes straight on when everything is', () => {
    const s = arena();
    s.hull = 4;
    s.ups = UPGRADES.map((u) => (Number.isFinite(u.most) ? u.most : 0));
    expect(openUpgrades(s)).toEqual([]);
    expect(drawCards(s, createRng(1))).toEqual([]);
    s.foes = [];
    run(s, CLEAR_STEPS + 2);
    expect(s).toMatchObject({ phase: Phase.Play, wave: 1 });
  });

  it('every card fits its place', () => {
    for (const u of UPGRADES) {
      expect(u.name.length, u.name).toBeLessThanOrEqual(16);
      expect(u.does.length, u.does).toBeLessThanOrEqual(22);
    }
  });
});

describe('balance: the bots over many seeds', () => {
  /** Waves cleared by a run of `level` on `seed`; the lists stay inside their caps all the way. */
  function fly(seed: number, level: 'easy' | 'normal' | 'hard'): number {
    const rng = createRng(0);
    const s = initBeam(seed, {});
    for (let i = 0; i < 60 * 60 * 12 && s.phase !== Phase.Over; i++) {
      const move = beamBot(s, 0, level, rng);
      stepBeam(s, move === null ? [] : [{ player: 0, input: move }]);
      drainBeam(s);
      if ((i & 63) === 0) {
        expect(s.foes.length).toBeLessThanOrEqual(MAX.foes);
        expect(s.bolts.length).toBeLessThanOrEqual(MAX.bolts);
        expect(s.parts.length).toBeLessThanOrEqual(MAX.parts);
      }
    }
    expect(s.phase, `${level} ${seed} ends`).toBe(Phase.Over);
    return s.wave;
  }
  const waves = (level: 'easy' | 'normal' | 'hard'): number[] => Array.from({ length: 24 }, (_, i) => fly(500 + i, level)).sort((a, b) => a - b);

  // Seventy-two whole runs: two seconds alone, more on a machine that is busy with the other tests.
  it('a weak player gets past the first waves, a good one further, and the story can be finished', { timeout: 30_000 }, () => {
    const [easy, normal, hard] = [waves('easy'), waves('normal'), waves('hard')];
    expect(easy[0]).toBeGreaterThanOrEqual(2);
    expect(easy.filter((w) => w >= 5).length).toBeGreaterThanOrEqual(8);
    expect(normal[12]!).toBeGreaterThan(easy[12]!);
    expect(hard[12]!).toBeGreaterThanOrEqual(normal[12]!);
    expect(hard[23]).toBeGreaterThanOrEqual(STORY_WAVES);
  });
});
