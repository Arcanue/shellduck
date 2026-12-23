// Pond Push's slide physics, as a table of situations: head-on, glancing and three-body bumps, the
// friction stop, the edge fall, simultaneous contacts resolved in the fixed order, and the property
// that the total kinetic energy never grows.
import { describe, expect, it } from 'vitest';
import { FIXED_ONE, createRng, fixedFromInt, fromFixed, toFixed } from '../../engine/contracts/index.js';
import { DAMPING, FALL_FRAMES, POWER_SPEED, STOP_SPEED, launchVelocity, resolvePair, settled, soloSlide, stepSlide, totalEnergy, type Duck, type Floe } from './physics.js';

const BIG: Floe = { cx: 0, cy: 0, r: fixedFromInt(100) };

function duck(owner: number, x: number, y: number, vx = 0, vy = 0): Duck {
  return { owner, x: toFixed(x), y: toFixed(y), vx: toFixed(vx), vy: toFixed(vy), alive: true, fall: -1, lastHit: -1 };
}

function run(ducks: Duck[], floe: Floe = BIG, max = 600): number {
  let steps = 0;
  while (!settled(ducks) && steps < max) {
    stepSlide(ducks, floe);
    steps++;
  }
  return steps;
}

const f = fromFixed;

describe('pond push physics: bumps', () => {
  it('head-on: equal ducks swap their speeds (less the restitution loss), mirrored', () => {
    const ducks = [duck(0, -1.2, 0, 0.4, 0), duck(1, 1.2, 0, -0.4, 0)];
    stepSlide(ducks, BIG);
    // Both bounce back along x at about 0.9 × 0.4 (after one step of friction), never along y.
    expect(f(ducks[0]!.vx)).toBeLessThan(-0.3);
    expect(f(ducks[1]!.vx)).toBeGreaterThan(0.3);
    expect(Math.abs(ducks[0]!.vx + ducks[1]!.vx)).toBeLessThanOrEqual(4);
    expect(ducks[0]!.vy).toBe(0);
    expect(ducks[1]!.vy).toBe(0);
    // Pushed apart to touching distance, symmetric about 0.
    expect(f(ducks[1]!.x - ducks[0]!.x)).toBeGreaterThanOrEqual(1.999);
    expect(Math.abs(ducks[0]!.x + ducks[1]!.x)).toBeLessThanOrEqual(2);
    expect(ducks[0]!.lastHit).toBe(1);
    expect(ducks[1]!.lastHit).toBe(0);
  });

  it('a moving duck hitting a still one head-on stops and hands its speed on', () => {
    const ducks = [duck(0, -2.3, 0, 0.5, 0), duck(1, 0, 0)];
    stepSlide(ducks, BIG);
    expect(Math.abs(f(ducks[0]!.vx))).toBeLessThan(0.05);
    expect(f(ducks[1]!.vx)).toBeGreaterThan(0.4);
  });

  it('glancing: the struck duck leaves along the line of centres, the striker veers off', () => {
    const ducks = [duck(0, -2.2, -1.2, 0.5, 0), duck(1, 0, 0)];
    let steps = 0;
    while (ducks[1]!.vx === 0 && steps < 10) {
      stepSlide(ducks, BIG);
      steps++;
    }
    const [a, b] = ducks as [Duck, Duck];
    // The line of centres runs down and right, so b goes right and down, a deflects up.
    expect(b.vx).toBeGreaterThan(0);
    expect(b.vy).toBeGreaterThan(0);
    expect(a.vy).toBeLessThan(0);
    expect(a.vx).toBeGreaterThan(0);
    // Their momenta still add up to (about) the striker's, less friction.
    expect(f(a.vx + b.vx)).toBeCloseTo(0.5 * f(DAMPING) ** steps, 2);
    expect(f(a.vy + b.vy)).toBeCloseTo(0, 2);
  });

  it('three bodies in a row: the push runs down the line to the far duck', () => {
    const ducks = [duck(0, -2.4, 0, 0.5, 0), duck(1, 0, 0), duck(1, 2, 0)];
    run(ducks);
    // The far duck travels furthest; the striker ends up behind the middle one.
    expect(ducks[2]!.x).toBeGreaterThan(ducks[1]!.x);
    expect(ducks[1]!.x).toBeGreaterThan(ducks[0]!.x);
    expect(f(ducks[2]!.x)).toBeGreaterThan(5);
    for (const d of ducks) expect(d.vx === 0 && d.vy === 0).toBe(true);
  });

  it('two ducks on the very same spot separate along +x without a division by zero', () => {
    const ducks = [duck(0, 1, 1), duck(1, 1, 1)];
    expect(resolvePair(ducks, 0, 1)).toBe(0);
    expect(ducks[0]!.x).toBeLessThan(ducks[1]!.x);
    expect(ducks[0]!.y).toBe(ducks[1]!.y);
  });

  it('ducks that do not touch are left alone', () => {
    const ducks = [duck(0, 0, 0, 0.1, 0), duck(1, 2.01, 0)];
    expect(resolvePair(ducks, 0, 1)).toBe(-1);
    expect(ducks[0]!.vx).toBe(toFixed(0.1));
  });
});

describe('pond push physics: friction and the edge', () => {
  it('friction stops a lone duck where the solo preview says, in finite time', () => {
    for (let power = 1; power <= 5; power++) {
      const d = duck(0, 0, 0);
      const v = launchVelocity(0, power);
      d.vx = v.vx;
      d.vy = v.vy;
      const ducks = [d];
      const steps = run(ducks);
      expect(steps).toBeLessThan(200);
      const solo = soloSlide(0, 0, 0, power, BIG);
      expect(solo.off).toBe(false);
      expect(d.x).toBe(solo.x);
      expect(d.y).toBe(solo.y);
      expect(solo.steps).toBe(steps);
    }
  });

  it('slides further with more power: about 4 units at power 1, 20 at power 5', () => {
    const dist = [1, 2, 3, 4, 5].map((p) => f(soloSlide(0, 0, 0, p, BIG).x));
    for (let i = 1; i < dist.length; i++) expect(dist[i]!).toBeGreaterThan(dist[i - 1]!);
    expect(dist[0]!).toBeGreaterThan(3.3);
    expect(dist[0]!).toBeLessThan(4.2);
    expect(dist[4]!).toBeGreaterThan(18.5);
    expect(dist[4]!).toBeLessThan(20.5);
    expect(POWER_SPEED[0]).toBe(0);
  });

  it('a duck that slides past the edge falls in, stops colliding and sinks', () => {
    const floe: Floe = { cx: 0, cy: 0, r: fixedFromInt(5) };
    const d = duck(0, 3, 0, 0.5, 0);
    const other = duck(1, 9, 0);
    const ducks = [d, other];
    let fellAt = -1;
    for (let i = 0; i < 60; i++) {
      const r = stepSlide(ducks, floe);
      if (r.falls.includes(0)) fellAt = i;
    }
    expect(fellAt).toBeGreaterThanOrEqual(0);
    expect(d.alive).toBe(false);
    expect(d.fall).toBe(FALL_FRAMES);
    // The duck that was off the floe from the start fell on the first step, and nothing collided.
    expect(other.alive).toBe(false);
    expect(settled(ducks)).toBe(true);
  });

  it('a duck right on the edge stays; just past it falls', () => {
    const floe: Floe = { cx: 0, cy: 0, r: fixedFromInt(5) };
    const on = [duck(0, 5, 0)];
    stepSlide(on, floe);
    expect(on[0]!.alive).toBe(true);
    const past = [{ ...duck(0, 5, 0), x: fixedFromInt(5) + 1 }];
    stepSlide(past, floe);
    expect(past[0]!.alive).toBe(false);
  });
});

describe('pond push physics: order and energy', () => {
  it('resolves simultaneous contacts pair by pair in index order (0-1, 0-2, 1-2, twice)', () => {
    // Duck 0 sits in the middle; 1 and 2 arrive from both sides in the same step.
    const make = (): Duck[] => [duck(0, 0, 0), duck(1, -2.3, 0.1, 0.45, 0), duck(2, 2.3, -0.1, -0.45, 0)];
    const ducks = make();
    stepSlide(ducks, BIG);
    // The same by hand: move, then the pairs in order, two passes, then friction.
    const manual = make();
    for (const d of manual) {
      d.x += d.vx;
      d.y += d.vy;
    }
    for (let pass = 0; pass < 2; pass++) for (const [i, j] of [[0, 1], [0, 2], [1, 2]] as const) resolvePair(manual, i, j);
    for (const d of manual) {
      d.vx = d.vx >= 0 ? Math.floor((d.vx * DAMPING) / FIXED_ONE) : -Math.floor((-d.vx * DAMPING) / FIXED_ONE);
      d.vy = d.vy >= 0 ? Math.floor((d.vy * DAMPING) / FIXED_ONE) : -Math.floor((-d.vy * DAMPING) / FIXED_ONE);
      if (d.vx * d.vx + d.vy * d.vy < STOP_SPEED * STOP_SPEED) {
        d.vx = 0;
        d.vy = 0;
      }
    }
    expect(ducks.map((d) => [d.x, d.y, d.vx, d.vy])).toEqual(manual.map((d) => [d.x, d.y, d.vx, d.vy]));
    // And a different order really gives a different answer, so the order is load-bearing.
    const reversed = make();
    for (const d of reversed) {
      d.x += d.vx;
      d.y += d.vy;
    }
    for (let pass = 0; pass < 2; pass++) for (const [i, j] of [[1, 2], [0, 2], [0, 1]] as const) resolvePair(reversed, i, j);
    expect(reversed.map((d) => [d.x, d.y])).not.toEqual(manual.map((d) => [d.x, d.y]));
  });

  it('pins a crowded slide bit for bit', () => {
    const ducks: Duck[] = [];
    for (let i = 0; i < 8; i++) {
      const v = launchVelocity(i * 2 + 1, 1 + (i % 5));
      ducks.push({ owner: i % 2, x: fixedFromInt((i % 4) * 3 - 4), y: fixedFromInt(Math.floor(i / 4) * 3 - 1), vx: v.vx, vy: v.vy, alive: true, fall: -1, lastHit: -1 });
    }
    run(ducks, { cx: 0, cy: 0, r: fixedFromInt(9) });
    const flat = ducks.map((d) => `${d.x},${d.y},${d.alive ? 1 : 0}`).join(';');
    expect(flat).toMatchInlineSnapshot(`"-488493,-29659,1;50981,-42719,1;-94347,-580749,1;-133190,479829,1;-1055893,-197646,0;-345828,548046,0;486887,498488,0;832475,-77891,0"`);
  });

  it('never gains energy: 2000 random crowded slides, checked every step', () => {
    const rng = createRng(0xe4e7);
    for (let trial = 0; trial < 2000; trial++) {
      const n = 2 + rng.int(15);
      const ducks: Duck[] = [];
      for (let i = 0; i < n; i++) {
        const v = launchVelocity(rng.int(16), rng.int(6));
        // Packed tight so most trials have chains and simultaneous contacts.
        ducks.push({ owner: rng.int(4), x: rng.range(-6, 6) * 40000, y: rng.range(-6, 6) * 40000, vx: v.vx, vy: v.vy, alive: true, fall: -1, lastHit: -1 });
      }
      const floe: Floe = { cx: 0, cy: 0, r: fixedFromInt(6 + rng.int(10)) };
      let e = totalEnergy(ducks);
      for (let s = 0; s < 400 && !settled(ducks); s++) {
        stepSlide(ducks, floe);
        const next = totalEnergy(ducks);
        if (next > e) throw new Error(`energy grew in trial ${trial} at step ${s}: ${e} → ${next}`);
        e = next;
      }
      expect(settled(ducks)).toBe(true);
    }
  });
});
