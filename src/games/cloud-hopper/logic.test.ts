import { describe, expect, it } from 'vitest';
import {
  DT,
  FLAP_V,
  GRAVITY,
  H,
  MARGIN_BOTTOM,
  MARGIN_TOP,
  MAX_FALL,
  MAX_GAP_SHIFT,
  MEDALS,
  PILLAR_W,
  PIP_R,
  TIP_H,
  autopilotWantsFlap,
  SPACING,
  flap,
  gapFor,
  hitsPillar,
  medalFor,
  milestoneCallout,
  newState,
  nextMedal,
  skyPhase,
  spawnPillar,
  speedFor,
  step,
  targetTilt,
  type HopEvent,
  type Pillar,
  type State,
} from './logic.js';

/** Small deterministic PRNG (mulberry32). */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mid = () => 0.5;

function pillar(over: Partial<Pillar> = {}): Pillar {
  return { id: 1, x: 40, gapY: 50, gap: 34, passed: false, hue: 0, born: 0, rise: false, passedAt: -1, ...over };
}

function playing(over: Partial<State> = {}): State {
  const s = newState(200);
  flap(s);
  s.vy = 0;
  return Object.assign(s, over);
}

describe('cloud hopper: physics', () => {
  it('hovers on the Get Ready screen without falling', () => {
    const s = newState(200);
    for (let i = 0; i < 300; i++) step(s, mid);
    expect(s.phase).toBe('ready');
    expect(Math.abs(s.y - H * 0.44)).toBeLessThan(3);
    expect(s.pillars).toHaveLength(0);
    expect(s.scroll).toBeGreaterThan(0);
  });

  it('the first flap starts the run and launches Cinder upward', () => {
    const s = newState(200);
    const ev = flap(s);
    expect(s.phase).toBe('play');
    expect(ev.map((e) => e.type)).toEqual(['start', 'flap']);
    expect(s.vy).toBe(FLAP_V);
    const y0 = s.y;
    step(s, mid);
    expect(s.y).toBeLessThan(y0);
  });

  it('gravity pulls down at a fixed rate and caps the fall speed', () => {
    const s = playing({ y: 10 });
    step(s, mid);
    expect(s.vy).toBeCloseTo(GRAVITY * DT, 5);
    for (let i = 0; i < 120 && s.phase === 'play'; i++) step(s, mid);
    expect(s.vy).toBeLessThanOrEqual(MAX_FALL);
  });

  it('a flap rises about a tenth of the sky, then falls back', () => {
    const s = playing({ y: 60 });
    flap(s);
    let top = s.y;
    for (let i = 0; i < 40; i++) {
      step(s, mid);
      top = Math.min(top, s.y);
    }
    expect(60 - top).toBeGreaterThan(8);
    expect(60 - top).toBeLessThan(12);
    expect(s.y).toBeGreaterThan(top);
  });

  it('the top of the sky is a soft ceiling, not a crash', () => {
    const s = playing({ y: PIP_R + 0.5 });
    flap(s);
    step(s, mid);
    expect(s.phase).toBe('play');
    expect(s.y).toBeGreaterThanOrEqual(PIP_R);
    expect(s.vy).toBeGreaterThanOrEqual(0);
  });

  it('hitting the ground ends the run', () => {
    const s = playing({ y: H - PIP_R - 0.1, vy: 50 });
    const ev = step(s, mid);
    expect(s.phase).toBe('dead');
    expect(ev).toContainEqual({ type: 'crash', cause: 'ground' });
    expect(s.grounded).toBe(true);
  });

  it('after a spire hit Cinder tumbles down and lands', () => {
    const s = playing();
    s.pillars = [pillar({ x: s.pipX - 2, gapY: s.y + 30 })];
    const ev = step(s, mid);
    expect(ev).toContainEqual({ type: 'crash', cause: 'pillar' });
    expect(flap(s)).toEqual([]);
    const events: HopEvent[] = [];
    for (let i = 0; i < 400 && !s.grounded; i++) events.push(...step(s, mid));
    expect(s.grounded).toBe(true);
    expect(events).toContainEqual({ type: 'landed' });
    expect(s.y).toBeLessThan(H);
  });

  it('tilts nose-up after a flap and dives when falling', () => {
    expect(targetTilt(FLAP_V)).toBeLessThan(0);
    expect(targetTilt(MAX_FALL)).toBeGreaterThan(1);
    expect(targetTilt(0)).toBeLessThan(targetTilt(MAX_FALL / 2));
  });
});

describe('cloud hopper: spires', () => {
  it('collides with the top and bottom spire but not inside the gap', () => {
    const p = pillar({ x: 40, gapY: 50, gap: 30 });
    const cx = 46;
    expect(hitsPillar(cx, 50, p)).toBe(false);
    expect(hitsPillar(cx, 35 + PIP_R + 0.2, p)).toBe(false);
    expect(hitsPillar(cx, 35 + PIP_R - 0.5, p)).toBe(true);
    expect(hitsPillar(cx, 65 - PIP_R + 0.5, p)).toBe(true);
    expect(hitsPillar(cx, -50, p)).toBe(true); // the top spire reaches above the screen
    // Just left of the spire, and grazing the tapered tip's corner, is a miss.
    expect(hitsPillar(40 - PIP_R - 0.1, 20, p)).toBe(false);
    expect(hitsPillar(40 - 2.4, 35 + 2.4, p)).toBe(false);
    expect(hitsPillar(40 - PIP_R + 0.5, 35 - 1, p)).toBe(false); // beside the narrow tip
    expect(hitsPillar(40 - PIP_R + 0.5, 35 - TIP_H - 1, p)).toBe(true); // beside the full-width body
  });

  it('spawns spires with an injectable RNG, inside the margins and within a fair shift', () => {
    const s = playing();
    const rng = seeded(7);
    let prev = s.lastGapY;
    for (let i = 0; i < 200; i++) {
      const p = spawnPillar(s, rng);
      expect(p.gapY - p.gap / 2).toBeGreaterThanOrEqual(MARGIN_TOP - 1e-9);
      expect(p.gapY + p.gap / 2).toBeLessThanOrEqual(H - MARGIN_BOTTOM + 1e-9);
      expect(Math.abs(p.gapY - prev)).toBeLessThanOrEqual(MAX_GAP_SHIFT + 1e-9);
      prev = p.gapY;
    }
    const a = playing();
    const b = playing();
    expect(spawnPillar(a, seeded(3)).gapY).toBe(spawnPillar(b, seeded(3)).gapY);
  });

  it('spawns spires at a fixed spacing as the world scrolls', () => {
    const s = playing({ y: 50 });
    for (let i = 0; i < 60 * 6; i++) {
      if (s.vy > 10) flap(s);
      // keep Cinder safely in the gap by moving the gaps instead (spacing test only)
      for (const p of s.pillars) p.gapY = s.y;
      step(s, mid);
    }
    expect(s.phase).toBe('play');
    expect(s.pillars.length).toBeGreaterThan(2);
    for (let i = 1; i < s.pillars.length; i++) expect(s.pillars[i]!.x - s.pillars[i - 1]!.x).toBeCloseTo(SPACING, 5);
  });

  it('scores exactly once per spire passed', () => {
    const s = playing({ y: 50 });
    s.pillars = [pillar({ x: s.pipX - PILLAR_W / 2 + 0.2, gapY: 50, gap: 60 })];
    const ev = step(s, mid);
    expect(ev).toContainEqual({ type: 'score', score: 1, pillar: 1 });
    expect(s.pillars[0]!.passed).toBe(true);
    const more = step(s, mid);
    expect(more.some((e) => e.type === 'score')).toBe(false);
    expect(s.score).toBe(1);
  });

  it('a simple autopilot can fly through 60 spires (every gap is passable)', () => {
    const s = newState(180);
    const rng = seeded(42);
    flap(s);
    for (let i = 0; i < 60 * 240 && s.phase === 'play' && s.score < 60; i++) {
      if (autopilotWantsFlap(s)) flap(s);
      step(s, rng);
    }
    expect(s.phase).toBe('play');
    expect(s.score).toBeGreaterThanOrEqual(60);
  });
});

describe('cloud hopper: progression', () => {
  it('ramps speed up and gaps down gently, with limits', () => {
    expect(speedFor(10)).toBeGreaterThan(speedFor(0));
    expect(speedFor(1000)).toBe(speedFor(500));
    expect(gapFor(10)).toBeLessThan(gapFor(0));
    expect(gapFor(1000)).toBeGreaterThanOrEqual(28);
    // The first spires are wide; from the fifth on the gap closes a hair at a time.
    expect(gapFor(0)).toBe(48);
    for (let n = 0; n < 4; n++) expect(gapFor(n) - gapFor(n + 1)).toBeLessThan(3.5);
    expect(gapFor(4) - gapFor(5)).toBeLessThan(0.5);
  });

  it('awards medals at thresholds', () => {
    expect(medalFor(9)).toBeUndefined();
    expect(medalFor(10)?.name).toBe(MEDALS[0]!.name);
    expect(medalFor(29)?.name).toBe('Silver Wing');
    expect(medalFor(99)?.name).toBe('Starfire');
    expect(nextMedal(0)?.at).toBe(10);
    expect(nextMedal(50)).toBeUndefined();
  });

  it('turns the sky every 10 points and calls it out', () => {
    expect([0, 9, 10, 20, 30, 40].map(skyPhase)).toEqual([0, 0, 1, 2, 3, 0]);
    expect(milestoneCallout(10)).toBe('SUNSET!');
    expect(milestoneCallout(20)).toBe('NIGHT FLIGHT!');
    expect(milestoneCallout(40)).toBe('HIGH NOON!');
    expect(milestoneCallout(11)).toBeUndefined();
    expect(milestoneCallout(0)).toBeUndefined();
  });
});
