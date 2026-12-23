// Splat Standoff's rules, one table per rule: hits, cover damage, ammo, the Lob, the Brace, the
// Dive, what each duck learns about the other, and how a set ends.
import { describe, expect, it } from 'vitest';
import {
  ACTIONS,
  COVER_HP,
  FEATHERS,
  FULL_ARENA,
  LAST_ARENA,
  PELLETS,
  ROUND_LIMIT,
  SPOTS,
  arenaMask,
  defaultPlan,
  diveSpread,
  exchange,
  freshDuck,
  isLegalPlan,
  judgeSet,
  legalPlans,
  planCode,
  planFromCode,
  resolveRound,
  spotsOf,
  stepSpread,
  type ActionKind,
  type Duck,
  type Plan,
} from './rules.js';

const plan = (spot: number, action: ActionKind, target = -1): Plan => ({ spot, action, target });
const duck = (pos: number, over: Partial<Duck> = {}): Duck => ({ ...freshDuck(FULL_ARENA), pos, ...over });
const FULL = arenaMask(FULL_ARENA);

/** Two ducks on `a` and `b` play `pa` and `pb`; returns everything a test may ask about. */
function round(a: Duck, b: Duck, pa: Plan, pb: Plan, masks: [number, number] = [FULL, FULL], arena = FULL_ARENA) {
  const ducks: [Duck, Duck] = [a, b];
  const sides = resolveRound(ducks, masks, [pa, pb], arena);
  return { ducks, masks, sides };
}

describe('splat-standoff rules: the numbers', () => {
  it('are five spots, three feathers, three pellets, cover of two, one Charge, eight rounds', () => {
    expect([SPOTS, FEATHERS, PELLETS, COVER_HP, ROUND_LIMIT]).toEqual([5, 3, 3, 2, 8]);
    expect(freshDuck(FULL_ARENA)).toEqual({ feathers: 3, pellets: 3, charge: 0, pos: -1, cover: [2, 2, 2, 2, 2] });
    expect(freshDuck(LAST_ARENA)).toEqual({ feathers: 1, pellets: 3, charge: 0, pos: -1, cover: [0, 0, 0, 0, 0] });
  });
});

describe('splat-standoff rules: Shoot', () => {
  const table: [string, Plan, Plan, { result: string; hurt: boolean; chipped: boolean }][] = [
    ['hits a duck that stays in the open (reloading)', plan(0, 'shoot', 2), plan(2, 'reload'), { result: 'hit', hurt: true, chipped: false }],
    ['hits a duck that shoots back from the target', plan(0, 'shoot', 2), plan(2, 'shoot', 4), { result: 'hit', hurt: true, chipped: false }],
    ['hits a duck that steps onto the target', plan(0, 'shoot', 3), plan(3, 'reload'), { result: 'hit', hurt: true, chipped: false }],
    ['hits a duck that dives onto the target', plan(0, 'shoot', 4), plan(4, 'dive'), { result: 'hit', hurt: true, chipped: false }],
    ['misses a duck that stepped off the target', plan(0, 'shoot', 2), plan(3, 'reload'), { result: 'miss', hurt: false, chipped: false }],
    ['is blocked by a Brace behind standing cover', plan(0, 'shoot', 2), plan(2, 'brace'), { result: 'blocked', hurt: false, chipped: true }],
    ['misses a Brace on another spot (the cover there is not touched)', plan(0, 'shoot', 1), plan(2, 'brace'), { result: 'miss', hurt: false, chipped: false }],
  ];
  for (const [name, pa, pb, want] of table) {
    it(name, () => {
      const start = pb.action === 'dive' ? 1 : pb.spot === 3 && pb.action === 'reload' ? 2 : pb.spot;
      const r = round(duck(0), duck(start, { pellets: 2 }), pa, pb);
      expect(r.sides[0].result).toBe(want.result);
      expect(r.sides[1].hurt).toBe(want.hurt);
      expect(r.sides[1].chipped).toBe(want.chipped);
      expect(r.ducks[1].feathers).toBe(want.hurt ? FEATHERS - 1 : FEATHERS);
      expect(r.ducks[0].pellets).toBe(PELLETS - 1);
    });
  }

  it('both ducks can hit each other in the same round', () => {
    const r = round(duck(1), duck(3), plan(1, 'shoot', 3), plan(3, 'shoot', 1));
    expect(r.sides.map((s) => s.result)).toEqual(['hit', 'hit']);
    expect(r.ducks.map((d) => d.feathers)).toEqual([2, 2]);
  });
});

describe('splat-standoff rules: cover', () => {
  it('loses one hit point per blocked shot, only at the braced spot', () => {
    const b = duck(2);
    round(duck(0), b, plan(0, 'shoot', 2), plan(2, 'brace'));
    expect(b.cover).toEqual([2, 2, 1, 2, 2]);
    round(duck(0), b, plan(0, 'shoot', 2), plan(2, 'brace'));
    expect(b.cover).toEqual([2, 2, 0, 2, 2]);
    expect(b.feathers).toBe(FEATHERS);
  });

  it('at zero hit points protects nothing: a Brace there is hit', () => {
    const b = duck(2, { cover: [2, 2, 0, 2, 2] });
    const r = round(duck(0), b, plan(0, 'shoot', 2), plan(2, 'brace'));
    expect(r.sides[0].result).toBe('hit');
    expect(b.feathers).toBe(FEATHERS - 1);
    expect(b.cover[2]).toBe(0);
    // The Brace still earns its Charge.
    expect(b.charge).toBe(1);
  });

  it('is not damaged by a hit, a miss or a Lob', () => {
    const b = duck(2);
    round(duck(0), b, plan(0, 'shoot', 2), plan(2, 'reload'));
    round(duck(0), b, plan(0, 'shoot', 4), plan(2, 'brace'));
    round(duck(0, { charge: 1 }), b, plan(0, 'lob', 2), plan(2, 'brace'));
    expect(b.cover).toEqual([2, 2, 2, 2, 2]);
  });
});

describe('splat-standoff rules: ammo and the Charge', () => {
  it('a Shoot costs one pellet, hit or miss, and needs one', () => {
    const a = duck(0);
    round(a, duck(4), plan(0, 'shoot', 1), plan(4, 'brace'));
    round(a, duck(4), plan(0, 'shoot', 4), plan(4, 'brace'));
    round(a, duck(4), plan(0, 'shoot', 4), plan(4, 'reload'));
    expect(a.pellets).toBe(0);
    expect(isLegalPlan(a, FULL_ARENA, plan(0, 'shoot', 4))).toBe(false);
    expect(legalPlans(a, FULL_ARENA).some((p) => p.action === 'shoot')).toBe(false);
  });

  it('a Reload refills to three and needs an empty slot', () => {
    expect(isLegalPlan(duck(0), FULL_ARENA, plan(0, 'reload'))).toBe(false);
    for (const pellets of [0, 1, 2]) {
      const a = duck(0, { pellets });
      expect(isLegalPlan(a, FULL_ARENA, plan(0, 'reload'))).toBe(true);
      round(a, duck(4), plan(0, 'reload'), plan(4, 'brace'));
      expect(a.pellets).toBe(PELLETS);
    }
  });

  const earns: [ActionKind, number][] = [
    ['brace', 1],
    ['reload', 1],
    ['shoot', 0],
    ['dive', 0],
  ];
  for (const [action, charge] of earns) {
    it(`${action} leaves a duck with ${charge} Charge`, () => {
      const a = duck(2, { pellets: 2 });
      round(a, duck(4), action === 'dive' ? plan(0, 'dive') : plan(2, action, action === 'shoot' ? 0 : -1), plan(4, 'brace'));
      expect(a.charge).toBe(charge);
    });
  }

  it('holds one Charge at most', () => {
    const a = duck(2, { charge: 1 });
    round(a, duck(4), plan(2, 'brace'), plan(4, 'brace'));
    expect(a.charge).toBe(1);
  });
});

describe('splat-standoff rules: Lob', () => {
  it('needs the Charge, spends it and no pellet', () => {
    expect(isLegalPlan(duck(0), FULL_ARENA, plan(0, 'lob', 2))).toBe(false);
    const a = duck(0, { charge: 1 });
    round(a, duck(4), plan(0, 'lob', 2), plan(4, 'brace'));
    expect([a.charge, a.pellets]).toEqual([0, PELLETS]);
  });

  const table: [string, number, ActionKind, string, boolean, number][] = [
    ['hits the target through a Brace', 2, 'brace', 'hit', true, 2],
    ['hits a duck in the open on the target', 2, 'reload', 'hit', true, 2],
    ['spatters a duck one spot left of the target: shown, not hurt', 1, 'brace', 'near', false, 1],
    ['spatters a duck one spot right of the target: shown, not hurt', 3, 'brace', 'near', false, 3],
    ['misses a duck two spots away, which stays hidden', 4, 'brace', 'miss', false, -1],
  ];
  for (const [name, rivalSpot, rivalAction, result, hurt, seenAt] of table) {
    it(name, () => {
      const b = duck(rivalSpot, { pellets: 1 });
      const r = round(duck(0, { charge: 1 }), b, plan(0, 'lob', 2), plan(rivalSpot, rivalAction));
      expect(r.sides[0].result).toBe(result);
      expect(b.feathers).toBe(hurt ? FEATHERS - 1 : FEATHERS);
      expect(r.sides[1].at).toBe(seenAt);
      expect(b.cover).toEqual([2, 2, 2, 2, 2]);
    });
  }
});

describe('splat-standoff rules: moving and the Dive', () => {
  it('a duck may stay or step one spot with an action; two or more away is a Dive with none', () => {
    const a = duck(2);
    for (const spot of [1, 2, 3]) expect(isLegalPlan(a, FULL_ARENA, plan(spot, 'brace'))).toBe(true);
    for (const spot of [0, 4]) {
      expect(isLegalPlan(a, FULL_ARENA, plan(spot, 'brace'))).toBe(false);
      expect(isLegalPlan(a, FULL_ARENA, plan(spot, 'shoot', 2))).toBe(false);
      expect(isLegalPlan(a, FULL_ARENA, plan(spot, 'dive'))).toBe(true);
    }
    expect(isLegalPlan(a, FULL_ARENA, plan(3, 'dive'))).toBe(false);
    expect(isLegalPlan(a, FULL_ARENA, plan(5, 'brace'))).toBe(false);
  });

  it('a Dive moves the duck, costs nothing, and shows only its direction', () => {
    const a = duck(0);
    const r = round(a, duck(4), plan(3, 'dive'), plan(4, 'brace'));
    expect(a.pos).toBe(3);
    expect([a.pellets, a.charge, a.feathers]).toEqual([PELLETS, 0, FEATHERS]);
    expect(r.sides[0]).toMatchObject({ action: 'dive', dive: 1, at: -1, result: 'none' });
  });

  it('lists exactly the legal plans', () => {
    const a = duck(2, { pellets: 2, charge: 1 });
    const all = legalPlans(a, FULL_ARENA);
    // Per reachable spot (1, 2, 3): Brace, Reload, 5 Shoots, 5 Lobs; plus a Dive to 0 and to 4.
    expect(all).toHaveLength(3 * 12 + 2);
    for (const p of all) expect(isLegalPlan(a, FULL_ARENA, p), JSON.stringify(p)).toBe(true);
    expect(legalPlans(duck(-1), FULL_ARENA).map((p) => p.action)).toEqual(['place', 'place', 'place', 'place', 'place']);
  });

  it('packs every plan into one byte and back', () => {
    const seen = new Set<number>();
    for (const d of [duck(-1), duck(0, { pellets: 1, charge: 1 }), duck(2, { pellets: 1, charge: 1 }), duck(4, { pellets: 1, charge: 1 })]) {
      for (const p of legalPlans(d, FULL_ARENA)) {
        const code = planCode(p);
        expect(code).toBeGreaterThanOrEqual(0);
        expect(code).toBeLessThan(256);
        expect(planFromCode(code)).toEqual(p);
        seen.add(code);
      }
    }
    expect(seen.size).toBeGreaterThan(60);
    for (const bad of [-1, 180, 999, 1.5, Number.NaN]) expect(planFromCode(bad)).toBeUndefined();
    // A Shoot without a target and a Brace with one are not plans.
    expect(planFromCode(0 * 36 + ACTIONS.indexOf('shoot') * 6 + 0)).toBeUndefined();
    expect(planFromCode(0 * 36 + ACTIONS.indexOf('brace') * 6 + 3)).toBeUndefined();
  });
});

describe('splat-standoff rules: what the ducks know', () => {
  const one = (spot: number): number => 1 << spot;

  it('placement tells nothing', () => {
    const ducks: [Duck, Duck] = [duck(-1), duck(-1)];
    const masks: [number, number] = [0, 0];
    const sides = resolveRound(ducks, masks, [plan(1, 'place'), plan(4, 'place')], FULL_ARENA);
    expect(ducks.map((d) => d.pos)).toEqual([1, 4]);
    expect(masks).toEqual([FULL, FULL]);
    expect(sides.map((s) => s.at)).toEqual([-1, -1]);
  });

  const table: [string, Plan, Plan, number, number][] = [
    ['a shooter is seen on its spot', plan(1, 'shoot', 0), plan(4, 'brace'), 1, -1],
    ['a lobber is seen on its spot', plan(1, 'lob', 0), plan(4, 'brace'), 1, -1],
    ['a duck that is hit is seen', plan(1, 'shoot', 4), plan(4, 'reload'), 1, 4],
    ['a duck that blocks is seen', plan(1, 'shoot', 4), plan(4, 'brace'), 1, 4],
    ['a duck that Braces unshot stays hidden', plan(1, 'brace'), plan(4, 'brace'), -1, -1],
    ['a duck that Reloads unshot stays hidden', plan(1, 'reload'), plan(4, 'brace'), -1, -1],
  ];
  for (const [name, pa, pb, atA, atB] of table) {
    it(name, () => {
      const r = round(duck(1, { pellets: 2, charge: 1 }), duck(4, { pellets: 2 }), pa, pb);
      expect(r.sides.map((s) => s.at)).toEqual([atA, atB]);
      expect(r.masks[0]).toBe(atA >= 0 ? one(atA) : FULL);
      if (atB >= 0) expect(r.masks[1]).toBe(one(atB));
    });
  }

  it('a known duck that hides may be on its spot or next to it', () => {
    const r = round(duck(2), duck(4), plan(2, 'brace'), plan(4, 'brace'), [one(2), FULL]);
    expect(spotsOf(r.masks[0])).toEqual([1, 2, 3]);
    expect(stepSpread(one(0), FULL_ARENA)).toBe(one(0) | one(1));
  });

  it('a Dive from a known spot leaves the spots two or more that way', () => {
    const r = round(duck(0), duck(4), plan(3, 'dive'), plan(4, 'brace'), [one(0), FULL]);
    expect(spotsOf(r.masks[0])).toEqual([2, 3, 4]);
    expect(spotsOf(diveSpread(one(4), -1, FULL_ARENA))).toEqual([0, 1, 2]);
    expect(spotsOf(diveSpread(one(2), 1, FULL_ARENA))).toEqual([4]);
  });

  it('a miss rules its target out, and a Lob with no spatter the spots beside it too', () => {
    const shot = round(duck(0), duck(4), plan(0, 'shoot', 2), plan(4, 'brace'));
    expect(spotsOf(shot.masks[1])).toEqual([0, 1, 3, 4]);
    const lob = round(duck(0, { charge: 1 }), duck(4), plan(0, 'lob', 1), plan(4, 'brace'));
    expect(spotsOf(lob.masks[1])).toEqual([3, 4]);
  });

  it('the mask always holds the duck', () => {
    // Every pair of legal plans from every pair of spots, from full masks.
    for (let pa = 0; pa < SPOTS; pa++) {
      for (let pb = 0; pb < SPOTS; pb++) {
        const a0 = duck(pa, { pellets: 2, charge: 1 });
        const b0 = duck(pb, { pellets: 2, charge: 1 });
        for (const x of legalPlans(a0, FULL_ARENA)) {
          for (const y of legalPlans(b0, FULL_ARENA)) {
            const r = round({ ...a0, cover: [...a0.cover] }, { ...b0, cover: [...b0.cover] }, x, y, [one(pa), FULL]);
            expect(r.masks[0] & one(r.ducks[0].pos), `${JSON.stringify(x)} ${JSON.stringify(y)}`).not.toBe(0);
            expect(r.masks[1] & one(r.ducks[1].pos)).not.toBe(0);
          }
        }
      }
    }
  });

  it('exchange alone decides hits: positions and cover in, results out', () => {
    const ex = exchange([plan(0, 'shoot', 2), plan(2, 'brace')], [[2, 2, 2, 2, 2], [2, 2, 0, 2, 2]]);
    expect(ex).toEqual({ result: ['hit', 'none'], hurt: [false, true], chipped: [false, false], seen: [true, true] });
  });
});

describe('splat-standoff rules: the end of a set', () => {
  const at = (a: number, b: number): [Duck, Duck] => [duck(0, { feathers: a }), duck(4, { feathers: b })];
  const table: [string, number, number, number, boolean, object][] = [
    ['goes on while both have feathers', 2, 1, 3, false, { kind: 'continue' }],
    ['is won when the rival is drenched', 1, 0, 3, false, { kind: 'won', winner: 0, reason: 'drenched' }],
    ['is lost when you are drenched', 0, 2, 5, false, { kind: 'won', winner: 1, reason: 'drenched' }],
    ['goes to Last Feather when both are drenched at once', 0, 0, 4, false, { kind: 'last-feather', reason: 'both-drenched' }],
    ['goes on before dusk', 3, 2, ROUND_LIMIT - 1, false, { kind: 'continue' }],
    ['at dusk goes to the duck with more feathers', 3, 2, ROUND_LIMIT, false, { kind: 'won', winner: 0, reason: 'dusk' }],
    ['at dusk goes to the other duck when it has more', 1, 2, ROUND_LIMIT, false, { kind: 'won', winner: 1, reason: 'dusk' }],
    ['at dusk with level feathers goes to Last Feather', 2, 2, ROUND_LIMIT, false, { kind: 'last-feather', reason: 'dusk-level' }],
    ['Last Feather has no dusk', 1, 1, 40, true, { kind: 'continue' }],
    ['Last Feather is won on the first splat', 1, 0, 2, true, { kind: 'won', winner: 0, reason: 'drenched' }],
    ['Last Feather starts over when both are splatted at once', 0, 0, 1, true, { kind: 'last-feather', reason: 'both-drenched' }],
  ];
  for (const [name, a, b, r, last, want] of table) {
    it(name, () => expect(judgeSet(at(a, b), r, last ? LAST_ARENA : FULL_ARENA)).toEqual(want));
  }

  it('Last Feather is the middle three spots with no Brace', () => {
    expect(spotsOf(arenaMask(LAST_ARENA))).toEqual([1, 2, 3]);
    const a: Duck = { ...freshDuck(LAST_ARENA), pos: 2 };
    expect(legalPlans(a, LAST_ARENA).some((p) => p.action === 'brace')).toBe(false);
    expect(legalPlans(a, LAST_ARENA).every((p) => p.spot >= 1 && p.spot <= 3 && (p.target === -1 || (p.target >= 1 && p.target <= 3)))).toBe(true);
    expect(isLegalPlan(a, LAST_ARENA, plan(2, 'shoot', 0))).toBe(false);
  });
});

describe('splat-standoff rules: when the timer runs out', () => {
  it('a duck stays and Braces', () => {
    expect(defaultPlan(duck(3, { pellets: 0 }), FULL_ARENA)).toEqual(plan(3, 'brace'));
  });
  it('an unplaced duck starts on the middle spot', () => {
    expect(defaultPlan(duck(-1), FULL_ARENA)).toEqual(plan(2, 'place'));
    expect(defaultPlan({ ...freshDuck(LAST_ARENA) }, LAST_ARENA)).toEqual(plan(2, 'place'));
  });
  it('in Last Feather (no Brace) it Reloads, or fires at the middle with full pellets', () => {
    expect(defaultPlan({ ...freshDuck(LAST_ARENA), pos: 1, pellets: 1 }, LAST_ARENA)).toEqual(plan(1, 'reload'));
    expect(defaultPlan({ ...freshDuck(LAST_ARENA), pos: 1 }, LAST_ARENA)).toEqual(plan(1, 'shoot', 2));
  });
  it('is always a legal plan', () => {
    for (const arena of [FULL_ARENA, LAST_ARENA]) {
      for (let pos = arena.lo - 1; pos <= arena.hi; pos++) {
        for (const pellets of [0, 1, 3]) {
          const d: Duck = { ...freshDuck(arena), pos: pos < arena.lo ? -1 : pos, pellets };
          expect(isLegalPlan(d, arena, defaultPlan(d, arena))).toBe(true);
        }
      }
    }
  });
});
