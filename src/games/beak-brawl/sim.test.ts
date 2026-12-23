/**
 * The rules, one table per rule: what a hit does, what a guard does, the Perfect Brace window,
 * throws, the counter triangle, every use of the Bread Meter, the clock, how rounds and the match
 * end, the input buffer and the chord window, and how fighters move. (The frame data of each move
 * is in fighters.test.ts; determinism in determinism.test.ts.)
 */

import { describe, expect, it } from 'vitest';
import {
  BRACE_FRAMES,
  BRACE_RECOVERY,
  B_BRACE,
  B_DOWN,
  B_HEAVY,
  B_LEFT,
  B_LIGHT,
  B_RIGHT,
  B_SPECIAL,
  B_UP,
  CEILING,
  CHORD_FRAMES,
  COST_BURST,
  COST_EX,
  COUNTER_STUN,
  HITSTOP_HEAVY,
  HITSTOP_LIGHT,
  INPUT_BUFFER,
  INTRO_FRAMES,
  KO_FRAMES,
  LAND_FRAMES,
  MAX_HEALTH,
  MAX_JUGGLE,
  MAX_SEPARATION,
  METER_MAX,
  PARRIED_FRAMES,
  PERFECT_FRAMES,
  PERFECT_METER,
  PREJUMP_FRAMES,
  Phase,
  ROUND_FRAMES,
  STAGES,
  STAGE_EDGE,
  SUB,
  SUPER_FREEZE,
  Slot,
  St,
  THROW_PROTECT,
} from './data.js';
import { fightOver, stepFight } from './sim.js';
import { Banner, Ev, START_GAP, newFight, type Fight } from './state.js';
import { defNamed, gapOf, hold, lab, lift, place, unfrozen, until } from './test-lab.js';

const quill = defNamed('quill');
const CHORD_THROW = B_LIGHT | B_HEAVY;

/** Events of the last step with this code. */
const events = (f: Fight, code: number): number[] => f.ev.filter((e) => (e & 255) === code);

/** Seat 0 Pecks (startup 4): steps until the hit lands, the Peck pressed on the first. */
const PECK_HITS_ON = quill.moves[Slot.L]!.startup + 1;
const SWAT_HITS_ON = quill.moves[Slot.H]!.startup + 1;

describe('a hit', () => {
  it('takes the damage, stuns for the hitstun, pushes back and freezes both for the hitstop', () => {
    const f = lab('quill', 'quill', { gap: 12 });
    stepFight(f, B_LIGHT, 0);
    hold(f, 0, 0, PECK_HITS_ON - 2);
    expect(f.p[1].hp).toBe(MAX_HEALTH);
    stepFight(f, 0, 0);
    expect(f.p[1].hp).toBe(MAX_HEALTH - 40);
    expect(f.p[1].st).toBe(St.HITSTUN);
    expect(f.p[1].stun).toBe(14);
    expect(f.p[1].combo).toBe(1);
    expect(f.hitstop).toBe(HITSTOP_LIGHT);
    expect(events(f, Ev.HIT)).toHaveLength(1);
    // Frozen: nobody moves or counts for the hitstop.
    const x = f.p[1].x;
    const t = f.p[0].t;
    hold(f, 0, 0, HITSTOP_LIGHT);
    expect(f.p[1].x).toBe(x);
    expect(f.p[0].t).toBe(t);
    expect(f.p[1].stun).toBe(14);
    // Then the victim slides back and is stunned for exactly 14 frames.
    hold(f, 0, 0, 14);
    expect(f.p[1].st).toBe(St.HITSTUN);
    expect(f.p[1].x).toBeGreaterThan(x + 2 * SUB);
    stepFight(f, 0, 0);
    expect(f.p[1].st).toBe(St.STAND);
    expect(f.p[0].hitsLanded).toBe(1);
    expect(f.p[0].damageDealt).toBe(40);
  });

  it('scales down along a combo: 100, 90, 80 percent', () => {
    const f = lab('quill', 'quill', { gap: 12 });
    // Peck, cancelled into Wing Swat, cancelled into Paddle Rush.
    stepFight(f, B_LIGHT, 0);
    until(f, (g) => g.p[1].combo === 1);
    stepFight(f, B_HEAVY, 0);
    until(f, (g) => g.p[1].combo === 2);
    expect(f.p[1].hp).toBe(MAX_HEALTH - 40 - 81);
    stepFight(f, B_SPECIAL | B_RIGHT, 0);
    until(f, (g) => g.p[1].combo === 3);
    expect(f.p[1].hp).toBe(MAX_HEALTH - 40 - 81 - 68);
    expect(f.p[0].maxCombo).toBe(3);
    // Once the victim is free the count starts again.
    until(f, (g) => g.p[1].st === St.STAND);
    stepFight(f, 0, 0);
    expect(f.p[1].combo).toBe(0);
  });

  it('is a counter hit against a move in its startup or active frames: 125 % and 4 more frames of stun', () => {
    const f = lab('quill', 'quill', { gap: 12 });
    // Seat 1 starts a slow Wing Swat; seat 0 Pecks it out of the startup.
    stepFight(f, B_LIGHT, B_HEAVY);
    until(f, (g) => g.p[1].hp < MAX_HEALTH);
    expect(MAX_HEALTH - f.p[1].hp).toBe(50);
    expect(f.p[1].stun).toBe(14 + COUNTER_STUN);
    expect(f.banner).toBe(Banner.COUNTER);
    expect(f.bannerP).toBe(0);
    expect(f.hitstop).toBe(HITSTOP_HEAVY);
    expect(f.p[0].counters).toBe(1);
    expect(f.p[0].hp).toBe(MAX_HEALTH);
    // Against a move already recovering it is a plain hit.
    const g = lab('quill', 'quill', { gap: 12 });
    place(g, 40);
    stepFight(g, 0, B_LIGHT);
    hold(g, 0, 0, 7);
    place(g, 12);
    stepFight(g, B_LIGHT, 0);
    until(g, (h) => h.p[1].hp < MAX_HEALTH);
    expect(MAX_HEALTH - g.p[1].hp).toBe(40);
    expect(g.banner).toBe(Banner.NONE);
  });

  it('trades when both land on the same frame, whichever seat is which', () => {
    const f = lab('quill', 'quill', { gap: 12 });
    stepFight(f, B_LIGHT, B_LIGHT);
    until(f, (g) => g.p[1].hp < MAX_HEALTH);
    expect(f.p[0].hp).toBe(MAX_HEALTH - 50);
    expect(f.p[1].hp).toBe(MAX_HEALTH - 50);
    expect(f.p[0].st).toBe(St.HITSTUN);
    expect(f.p[1].st).toBe(St.HITSTUN);
  });

  it('a launched fighter can be juggled a limited number of times, then falls untouched', () => {
    for (const [juggle, hits] of [
      [0, true],
      [MAX_JUGGLE - 1, true],
      [MAX_JUGGLE, false],
    ] as const) {
      const f = lab('quill', 'quill', { gap: 10 });
      f.p[1].st = St.AIRHIT;
      f.p[1].y = 8 * SUB;
      f.p[1].vy = 0;
      f.p[1].juggle = juggle;
      stepFight(f, B_LIGHT, 0);
      hold(f, 0, 0, PECK_HITS_ON - 1);
      expect(f.p[1].hp < MAX_HEALTH, `juggle ${juggle}`).toBe(hits);
      if (hits) expect(f.p[1].juggle).toBe(juggle + 1);
      until(f, (g) => g.p[1].st === St.KNOCKDOWN, 200);
    }
  });

  it('a sweep knocks down; nothing touches a fighter on the floor or getting up', () => {
    const f = lab('quill', 'quill', { gap: 14 });
    stepFight(f, B_HEAVY | B_DOWN, 0);
    until(f, (g) => g.p[1].hp < MAX_HEALTH);
    expect(f.p[1].st).toBe(St.AIRHIT);
    until(f, (g) => g.p[1].st === St.KNOCKDOWN);
    expect(events(f, Ev.DOWN)).toHaveLength(1);
    const hp = f.p[1].hp;
    for (let i = 0; i < 44; i++) stepFight(f, i % 15 === 0 ? B_LIGHT : 0, 0);
    expect(f.p[1].hp).toBe(hp);
  });
});

describe('a guard (Brace)', () => {
  it('a tap guards for 12 frames, then leaves 6 open frames; a hold guards for as long as it is held', () => {
    const f = lab('quill', 'quill', { gap: 30 });
    stepFight(f, B_BRACE, 0);
    for (let i = 1; i < BRACE_FRAMES; i++) {
      expect(f.p[0].st, `frame ${i}`).toBe(St.GUARD);
      stepFight(f, 0, 0);
    }
    expect(f.p[0].st).toBe(St.GUARD);
    for (let i = 0; i < BRACE_RECOVERY; i++) {
      stepFight(f, 0, 0);
      expect(f.p[0].st, `recovery ${i}`).toBe(St.GUARDREC);
    }
    stepFight(f, 0, 0);
    expect(f.p[0].st).toBe(St.STAND);

    const g = lab('quill', 'quill', { gap: 30 });
    hold(g, B_BRACE, 0, 90);
    expect(g.p[0].st).toBe(St.GUARD);
    stepFight(g, 0, 0);
    expect(g.p[0].st).toBe(St.GUARDREC);
  });

  it('stops a normal with no damage, stuns for the guard stun and pushes back; a special chips 12 %', () => {
    const f = lab('quill', 'quill', { gap: 12 });
    hold(f, 0, B_BRACE, 6);
    stepFight(f, B_HEAVY, B_BRACE);
    until(f, (g) => g.p[1].st === St.GUARDSTUN, 60, 0, B_BRACE);
    expect(f.p[1].hp).toBe(MAX_HEALTH);
    expect(f.p[1].stun).toBe(14);
    expect(f.p[0].touched).toBe(1);
    expect(events(f, Ev.GUARD)).toHaveLength(1);
    const x = f.p[1].x;
    until(f, (g) => g.p[1].st !== St.GUARDSTUN, 60, 0, B_BRACE);
    expect(f.p[1].x).toBeGreaterThan(x + 3 * SUB);
    // Still holding: guarding again without a gap.
    expect(f.p[1].st).toBe(St.GUARD);

    const g = lab('quill', 'quill', { gap: 12 });
    hold(g, 0, B_BRACE, 6);
    stepFight(g, B_SPECIAL | B_RIGHT, B_BRACE);
    until(g, (h) => h.p[1].st === St.GUARDSTUN, 60, 0, B_BRACE);
    expect(MAX_HEALTH - g.p[1].hp).toBe(10);
  });

  it('guards from both sides and in guard stun', () => {
    const f = lab('quill', 'quill', { gap: 12 });
    hold(f, 0, B_BRACE, 6);
    // The guard faces away: still a guard.
    f.p[1].face = 1;
    f.p[1].st = St.GUARD;
    f.p[1].t = 8;
    stepFight(f, B_LIGHT, B_BRACE);
    until(f, (g) => g.p[1].st === St.GUARDSTUN, 30, 0, B_BRACE);
    // A second Peck lands while the first one's stun is still on, with Brace let go: guarded too.
    stepFight(f, B_LIGHT, 0);
    until(f, (g) => g.p[0].st === St.ATTACK && g.p[0].touched === 1 && g.p[0].t > 3, 30);
    expect(f.p[1].hp).toBe(MAX_HEALTH);
  });
});

describe('the Perfect Brace window', () => {
  // Seat 0's Wing Swat lands on step SWAT_HITS_ON. Seat 1 taps Brace `early` frames before that.
  const rows: (readonly [early: number, result: 'perfect' | 'guard' | 'hit'])[] = [];
  for (let early = 0; early <= BRACE_FRAMES + 2; early++) rows.push([early, early < PERFECT_FRAMES ? 'perfect' : early < BRACE_FRAMES ? 'guard' : 'hit']);

  it.each(rows)('a Brace tapped %i frames before the hit lands: %s', (early, result) => {
    const f = lab('quill', 'quill', { gap: 14 });
    // The Swat is pressed `lead` steps in so the Brace can come first.
    const lead = Math.max(0, early - (SWAT_HITS_ON - 1));
    for (let step = 1; step <= lead + SWAT_HITS_ON; step++) {
      const braceNow = step === lead + SWAT_HITS_ON - early;
      stepFight(f, step === lead + 1 ? B_HEAVY : 0, braceNow ? B_BRACE : 0);
    }
    if (result === 'perfect') {
      expect(f.p[1].hp).toBe(MAX_HEALTH);
      expect(f.p[1].st).toBe(St.STAND);
      expect(f.p[1].meter).toBe(PERFECT_METER);
      expect(f.p[1].perfects).toBe(1);
      expect(f.p[0].st).toBe(St.PARRIED);
      expect(f.p[0].stun).toBe(PARRIED_FRAMES);
      expect(f.banner).toBe(Banner.PERFECT);
      expect(f.bannerP).toBe(1);
      expect(events(f, Ev.PERFECT)).toHaveLength(1);
    } else if (result === 'guard') {
      expect(f.p[1].hp).toBe(MAX_HEALTH);
      expect(f.p[1].st).toBe(St.GUARDSTUN);
      expect(f.p[1].meter).toBeLessThan(PERFECT_METER);
      expect(f.p[0].st).toBe(St.ATTACK);
    } else {
      expect(f.p[1].hp).toBe(MAX_HEALTH - 90);
    }
  });

  it('leaves the attacker reeling long enough to be punished with a heavy', () => {
    const f = lab('quill', 'quill', { gap: 14 });
    stepFight(f, B_HEAVY, 0);
    hold(f, 0, 0, SWAT_HITS_ON - 3);
    stepFight(f, 0, B_BRACE);
    stepFight(f, 0, 0);
    expect(f.p[0].st).toBe(St.PARRIED);
    // The defender is free at once: Wing Swat (9 frames) lands inside the 22.
    unfrozen(f, 1, 0, B_HEAVY);
    until(f, (g) => g.p[0].hp < MAX_HEALTH, 30);
    expect(f.p[0].hp).toBe(MAX_HEALTH - 90);
  });

  it('a held Brace is perfect only at its start, and a shot can be Perfect Braced too', () => {
    const f = lab('quill', 'quill', { gap: 14 });
    hold(f, 0, B_BRACE, 20);
    stepFight(f, B_HEAVY, B_BRACE);
    until(f, (g) => g.p[1].st === St.GUARDSTUN, 30, 0, B_BRACE);
    expect(f.p[1].perfects).toBe(0);

    const g = lab('quill', 'quill', { gap: 40 });
    stepFight(g, B_SPECIAL, 0);
    until(g, (h) => h.shot[0].live === 1 && Math.abs(h.shot[0].x - h.p[1].x) < 12 * SUB, 80);
    hold(g, 0, B_BRACE, 6);
    expect(g.p[1].perfects).toBe(1);
    expect(g.p[1].hp).toBe(MAX_HEALTH);
    expect(g.shot[0].live).toBe(0);
    // The thrower is far away and not affected.
    expect(g.p[0].st).not.toBe(St.PARRIED);
  });
});

describe('throws', () => {
  const reach = quill.halfWidth * 2 + quill.moves[Slot.TH]!.range;

  it('connect on a standing and on a Bracing fighter in reach, for the damage after the hold', () => {
    for (const victim of [0, B_BRACE]) {
      const f = lab('quill', 'quill', { gap: reach });
      hold(f, 0, victim, 8);
      stepFight(f, CHORD_THROW, victim);
      until(f, (g) => g.p[1].st === St.THROWN, 20, 0, victim);
      expect(events(f, Ev.GRAB)).toHaveLength(1);
      expect(f.p[0].throwsLanded).toBe(1);
      until(f, (g) => g.p[1].hp < MAX_HEALTH, 40, 0, victim);
      expect(MAX_HEALTH - f.p[1].hp).toBe(120);
      until(f, (g) => g.p[1].st === St.KNOCKDOWN, 120);
    }
  });

  it.each([
    ['out of reach', (f: Fight): void => place(f, reach + 2)],
    ['in the air', (f: Fight): void => lift(f.p[1], 10)],
    [
      'in hitstun',
      (f: Fight): void => {
        f.p[1].st = St.HITSTUN;
        f.p[1].stun = 30;
      },
    ],
    [
      'on the floor',
      (f: Fight): void => {
        f.p[1].st = St.KNOCKDOWN;
        f.p[1].stun = 30;
      },
    ],
  ] as const)('whiff on a fighter %s', (_what, arrange) => {
    const f = lab('quill', 'quill', { gap: reach });
    arrange(f);
    stepFight(f, CHORD_THROW, 0);
    hold(f, 0, 0, 12);
    expect(f.p[1].st).not.toBe(St.THROWN);
    expect(f.p[0].throwsLanded).toBe(0);
    until(f, (g) => g.p[0].st === St.STAND, 60);
    expect(f.p[1].hp).toBe(MAX_HEALTH);
  });

  it('a fighter is safe from throws for 7 frames after getting up', () => {
    // The throw's two active frames are tried against each frame after the get-up.
    // The throw's first active frame is tried against each frame from the one the fighter is up on.
    const startup = quill.moves[Slot.TH]!.startup;
    const grabbed: boolean[] = [];
    for (let late = 0; late <= THROW_PROTECT + 2; late++) {
      const f = lab('quill', 'quill', { gap: reach });
      f.p[1].st = St.GETUP;
      f.p[1].stun = 20;
      // 20 more frames getting up: it stands on step 21. The throw is active `startup` steps after its press.
      const press = 21 + late - startup;
      for (let step = 1; step <= press + startup; step++) stepFight(f, step === press ? CHORD_THROW : 0, 0);
      // This step was the throw's first active frame (a grab restarts the count).
      if (f.p[1].st !== St.THROWN) expect(f.p[0].t).toBe(startup + 1);
      grabbed.push(f.p[1].st === St.THROWN);
    }
    expect(grabbed).toEqual([false, false, false, false, false, false, false, true, true, true]);
  });

  it('two throws at once cancel out: both pushed apart, no damage', () => {
    const f = lab('quill', 'quill', { gap: reach });
    stepFight(f, CHORD_THROW, CHORD_THROW);
    until(f, (g) => g.banner === Banner.TECH, 20);
    expect(events(f, Ev.TECH)).toHaveLength(1);
    const gap = gapOf(f);
    until(f, (g) => g.p[0].st === St.STAND && g.p[1].st === St.STAND, 60);
    expect(gapOf(f)).toBeGreaterThan(gap + 4);
    expect(f.p[0].hp).toBe(MAX_HEALTH);
    expect(f.p[1].hp).toBe(MAX_HEALTH);
  });
});

describe('the counter triangle', () => {
  const reach = quill.halfWidth * 2 + quill.moves[Slot.TH]!.range;

  it('throw beats Brace', () => {
    const f = lab('quill', 'quill', { gap: reach });
    stepFight(f, CHORD_THROW, B_BRACE);
    until(f, (g) => g.p[1].st === St.THROWN, 20, 0, B_BRACE);
    until(f, (g) => g.p[1].hp < MAX_HEALTH, 40);
    expect(f.p[0].hp).toBe(MAX_HEALTH);
  });

  it('Brace beats strike', () => {
    const f = lab('quill', 'quill', { gap: reach });
    stepFight(f, B_HEAVY, 0);
    hold(f, 0, 0, 3);
    hold(f, 0, B_BRACE, 12);
    expect(f.p[1].hp).toBe(MAX_HEALTH);
    expect(f.p[0].touched).toBe(1);
  });

  it('strike beats throw: a throw struck in its startup grabs nothing and takes a counter hit', () => {
    const f = lab('quill', 'quill', { gap: reach });
    // Throw (5 frames) against Peck (4 frames), pressed together.
    stepFight(f, CHORD_THROW, B_LIGHT);
    until(f, (g) => g.p[0].hp < MAX_HEALTH, 20);
    expect(MAX_HEALTH - f.p[0].hp).toBe(50);
    expect(f.banner).toBe(Banner.COUNTER);
    hold(f, 0, 0, 30);
    expect(f.p[1].hp).toBe(MAX_HEALTH);
    expect(f.p[0].throwsLanded).toBe(0);
    // Even a strike landing on the very frame the throw would grab wins.
    const g = lab('quill', 'quill', { gap: reach });
    stepFight(g, CHORD_THROW, 0);
    stepFight(g, 0, B_LIGHT);
    until(g, (h) => h.p[0].hp < MAX_HEALTH || h.p[1].st === St.THROWN, 20);
    expect(g.p[1].st).not.toBe(St.THROWN);
    expect(MAX_HEALTH - g.p[0].hp).toBe(50);
  });
});

describe('the Bread Meter', () => {
  it('fills from hitting, being hit, guarding and whiffing specials, up to three bars', () => {
    const f = lab('quill', 'quill', { gap: 12 });
    stepFight(f, B_LIGHT, 0);
    until(f, (g) => g.p[1].hp < MAX_HEALTH);
    // 40 damage: 120 % to the attacker, 70 % to the victim.
    expect(f.p[0].meter).toBe(48);
    expect(f.p[1].meter).toBe(28);

    const g = lab('quill', 'quill', { gap: 12 });
    hold(g, 0, B_BRACE, 6);
    stepFight(g, B_LIGHT, B_BRACE);
    until(g, (h) => h.p[1].st === St.GUARDSTUN, 30, 0, B_BRACE);
    // Guarded: 40 % to the attacker, 30 % to the guard.
    expect(g.p[0].meter).toBe(16);
    expect(g.p[1].meter).toBe(12);

    const w = lab('quill', 'quill', { gap: 50 });
    stepFight(w, B_SPECIAL | B_LEFT, 0);
    expect(w.p[0].meter).toBe(30);

    const full = lab('quill', 'quill', { gap: 12 });
    full.p[0].meter = METER_MAX - 10;
    stepFight(full, B_LIGHT, 0);
    until(full, (h) => h.p[1].hp < MAX_HEALTH);
    expect(full.p[0].meter).toBe(METER_MAX);
  });

  it.each([
    [COST_EX - 1, Slot.SN, COST_EX - 1 + 30],
    [COST_EX, Slot.EN, 0],
    [METER_MAX - 1, Slot.EN, METER_MAX - 1 - COST_EX],
  ] as const)('EX special (Special + Brace) with %i meter: slot %i, %i left', (meter, slot, left) => {
    const f = lab('quill', 'quill', { gap: 40 });
    f.p[0].meter = meter;
    stepFight(f, B_SPECIAL | B_BRACE, 0);
    expect(f.p[0].st).toBe(St.ATTACK);
    expect(f.p[0].slot).toBe(slot);
    expect(f.p[0].meter).toBe(left);
    if (slot === Slot.EN) expect(events(f, Ev.EX)).toHaveLength(1);
  });

  it.each([
    [METER_MAX - 1, Slot.SN, false],
    [METER_MAX, Slot.SUP, true],
  ] as const)('Super (Special + Heavy) with %i meter: slot %i', (meter, slot, isSuper) => {
    const f = lab('quill', 'quill', { gap: 30 });
    f.p[0].meter = meter;
    const timer = f.timer;
    stepFight(f, B_SPECIAL | B_HEAVY, 0);
    expect(f.p[0].slot).toBe(slot);
    if (!isSuper) return;
    expect(f.p[0].meter).toBe(0);
    expect(f.freeze).toBe(SUPER_FREEZE);
    expect(f.freezeBy).toBe(0);
    expect(events(f, Ev.SUPER)).toHaveLength(1);
    // The pause: nothing moves and the clock waits.
    hold(f, 0, B_RIGHT, SUPER_FREEZE);
    expect(f.p[0].t).toBe(1);
    expect(f.p[1].walk).toBe(0);
    expect(f.timer).toBe(timer - 1);
    stepFight(f, 0, 0);
    expect(f.p[0].t).toBe(2);
  });

  it('Feather Burst: Special + Brace while being hit, two bars, ends the combo and blows the attacker away', () => {
    const f = lab('quill', 'quill', { gap: 12 });
    f.p[1].meter = COST_BURST;
    stepFight(f, B_LIGHT, 0);
    until(f, (g) => g.p[1].st === St.HITSTUN);
    const hp = f.p[1].hp;
    unfrozen(f, 1, 0, B_SPECIAL | B_BRACE);
    expect(f.p[1].st).toBe(St.ATTACK);
    expect(f.p[1].slot).toBe(Slot.BURST);
    expect(f.p[1].meter).toBeLessThan(100);
    expect(events(f, Ev.BURST)).toHaveLength(1);
    until(f, (g) => g.p[0].st === St.AIRHIT, 20);
    expect(f.banner).toBe(Banner.BURST);
    // No damage either way, and the attacker's follow-up cannot touch the burster.
    expect(f.p[0].hp).toBe(MAX_HEALTH);
    expect(f.p[1].hp).toBe(hp);
    until(f, (g) => g.p[0].st === St.KNOCKDOWN, 120);
    expect(gapOf(f)).toBeGreaterThan(20);
  });

  it.each([
    ['with less than two bars', COST_BURST - 1, true],
    ['when not being hit', COST_BURST, false],
  ] as const)('no Feather Burst %s', (_what, meter, hitFirst) => {
    const f = lab('quill', 'quill', { gap: 12 });
    f.p[1].meter = meter;
    if (hitFirst) {
      stepFight(f, B_LIGHT, 0);
      until(f, (g) => g.p[1].st === St.HITSTUN);
      f.p[1].meter = meter;
    }
    unfrozen(f, 1, 0, B_SPECIAL | B_BRACE);
    expect(f.p[1].slot).not.toBe(Slot.BURST);
    if (hitFirst) expect(f.p[1].st).toBe(St.HITSTUN);
    else expect(f.p[1].slot).toBe(Slot.EN);
  });

  it('carries over to the next round while health and the clock start again', () => {
    const f = lab('quill', 'quill', { gap: 12 });
    f.p[1].hp = 30;
    f.p[0].meter = 1234;
    stepFight(f, B_LIGHT, 0);
    until(f, (g) => g.phase === Phase.KO);
    until(f, (g) => g.phase === Phase.INTRO, KO_FRAMES + 2);
    expect(f.round).toBe(2);
    // The Peck's full 40 damage counts for meter, also on the last 30 health.
    expect(f.p[0].meter).toBe(1234 + 48);
    expect(f.p[0].hp).toBe(MAX_HEALTH);
    expect(f.p[1].hp).toBe(MAX_HEALTH);
    expect(f.timer).toBe(ROUND_FRAMES);
    expect(gapOf(f)).toBe(START_GAP);
  });
});

describe('the clock', () => {
  it('counts 60 seconds of simulation frames; the fighter with more health wins the round', () => {
    const f = lab('quill', 'quill', { gap: 12 });
    expect(f.timer).toBe(ROUND_FRAMES);
    hold(f, 0, 0, 100);
    expect(f.timer).toBe(ROUND_FRAMES - 100);
    stepFight(f, B_LIGHT, 0);
    until(f, (g) => g.p[1].hp < MAX_HEALTH);
    // Hitstop does not run the clock.
    const timer = f.timer;
    hold(f, 0, 0, HITSTOP_LIGHT);
    expect(f.timer).toBe(timer);
    until(f, (g) => g.phase === Phase.KO, ROUND_FRAMES);
    expect(f.timer).toBe(0);
    expect(f.timeUp).toBe(1);
    expect(f.roundWinner).toBe(0);
    expect(f.p[0].wins).toBe(1);
    expect(f.p[1].wins).toBe(0);
    expect(events(f, Ev.TIME_UP)).toHaveLength(1);
  });

  it('equal health at time-up is a drawn round for both; two of them a drawn match', () => {
    const f = newFight({ seed: 3, stage: 1, fighters: [1, 2] });
    until(f, (g) => g.phase === Phase.KO, INTRO_FRAMES + ROUND_FRAMES + 2);
    expect(f.roundWinner).toBe(2);
    expect(f.p[0].wins).toBe(1);
    expect(f.p[1].wins).toBe(1);
    expect(fightOver(f)).toBe(false);
    until(f, (g) => g.phase === Phase.MATCH_END, KO_FRAMES + INTRO_FRAMES + ROUND_FRAMES + KO_FRAMES + 4);
    expect(f.winner).toBe(2);
    expect(fightOver(f)).toBe(true);
    expect(f.round).toBe(2);
  });
});

describe('rounds and the match', () => {
  it('opens with an intro in which nobody can act', () => {
    const f = newFight({ seed: 1, stage: 0, fighters: [0, 3] });
    expect(f.phase).toBe(Phase.INTRO);
    stepFight(f, B_LIGHT, B_RIGHT);
    expect(events(f, Ev.ROUND)).toHaveLength(1);
    hold(f, B_LIGHT | B_RIGHT, B_UP, INTRO_FRAMES - 2);
    expect(f.phase).toBe(Phase.INTRO);
    expect(f.p[0].st).toBe(St.STAND);
    expect(gapOf(f)).toBe(START_GAP);
    stepFight(f, B_LIGHT | B_RIGHT, B_UP);
    expect(f.phase).toBe(Phase.FIGHT);
    // Buttons held through the intro are no presses: nothing starts until they are pressed again.
    hold(f, B_LIGHT, B_UP, 3);
    expect(f.p[0].st).toBe(St.STAND);
    expect(f.p[1].st).toBe(St.STAND);
    expect(f.timer).toBe(ROUND_FRAMES - 3);
  });

  it('a knockout ends the round, two rounds win the match', () => {
    const f = lab('quill', 'quill', { gap: 12 });
    f.p[1].hp = 40;
    stepFight(f, B_LIGHT, 0);
    until(f, (g) => g.p[1].hp === 0);
    expect(f.phase).toBe(Phase.KO);
    expect(f.roundWinner).toBe(0);
    expect(f.timeUp).toBe(0);
    expect(f.p[0].wins).toBe(1);
    expect(events(f, Ev.KO)).toHaveLength(1);
    // The loser falls and stays down, the winner celebrates, buttons do nothing.
    hold(f, B_HEAVY, B_LIGHT, 100);
    expect(f.p[1].st).toBe(St.KO);
    expect(f.p[0].st).toBe(St.WIN);
    expect(f.p[0].hp).toBe(MAX_HEALTH);
    until(f, (g) => g.phase === Phase.INTRO, KO_FRAMES);
    expect(f.round).toBe(2);
    expect(f.winner).toBe(-1);
    until(f, (g) => g.phase === Phase.FIGHT, INTRO_FRAMES + 1);
    place(f, 12);
    f.p[1].hp = 40;
    stepFight(f, B_LIGHT, 0);
    until(f, (g) => g.phase === Phase.KO);
    until(f, (g) => g.phase === Phase.MATCH_END, KO_FRAMES + 1);
    expect(events(f, Ev.MATCH)).toHaveLength(1);
    expect(f.winner).toBe(0);
    expect(f.p[0].wins).toBe(2);
    expect(fightOver(f)).toBe(true);
    // It stays over.
    hold(f, B_LIGHT, B_HEAVY, 300);
    expect(f.phase).toBe(Phase.MATCH_END);
    expect(f.winner).toBe(0);
    expect(f.round).toBe(2);
  });

  it('a double knockout gives the round to both', () => {
    const f = lab('quill', 'quill', { gap: 12 });
    f.p[0].hp = 20;
    f.p[1].hp = 20;
    stepFight(f, B_LIGHT, B_LIGHT);
    until(f, (g) => g.phase === Phase.KO);
    expect(f.roundWinner).toBe(2);
    expect(f.p[0].wins).toBe(1);
    expect(f.p[1].wins).toBe(1);
    expect(f.p[0].hp).toBe(0);
    expect(f.p[1].hp).toBe(0);
  });

  it('the loser of round one can still win the match in three', () => {
    const f = lab('quill', 'quill', { gap: 12 });
    const knockOut = (loser: 0 | 1): void => {
      until(f, (g) => g.phase === Phase.FIGHT, KO_FRAMES + INTRO_FRAMES + 2);
      place(f, 12);
      f.p[loser].hp = 1;
      stepFight(f, loser === 1 ? B_LIGHT : 0, loser === 0 ? B_LIGHT : 0);
      until(f, (g) => g.phase !== Phase.FIGHT);
    };
    knockOut(0);
    knockOut(1);
    expect(fightOver(f)).toBe(false);
    knockOut(1);
    until(f, (g) => fightOver(g), KO_FRAMES + 2);
    expect(f.winner).toBe(0);
    expect(f.round).toBe(3);
    expect([f.p[0].wins, f.p[1].wins]).toEqual([2, 1]);
  });
});

describe('the input buffer and chords', () => {
  const total = quill.moves[Slot.L]!.startup + quill.moves[Slot.L]!.active + quill.moves[Slot.L]!.recovery;
  const rows: (readonly [early: number, comesOut: boolean])[] = [];
  for (let early = 0; early <= INPUT_BUFFER + 2; early++) rows.push([early, early <= INPUT_BUFFER]);

  it.each(rows)('a Heavy pressed %i frames before the Peck ends comes out on the first free frame: %s', (early, comesOut) => {
    const f = lab('quill', 'quill', { gap: 50 });
    // The Peck is pressed on step 1 and over after `total` steps: the first free step is total + 1.
    for (let step = 1; step <= total; step++) stepFight(f, step === 1 ? B_LIGHT : step === total + 1 - early ? B_HEAVY : 0, 0);
    expect(f.p[0].slot).toBe(Slot.L);
    stepFight(f, early === 0 ? B_HEAVY : 0, 0);
    expect(f.p[0].st).toBe(comesOut ? St.ATTACK : St.STAND);
    if (comesOut) {
      expect(f.p[0].slot).toBe(Slot.H);
      expect(f.p[0].t).toBe(1);
    }
  });

  it.each([0, 1, 2, 3, 4])('Light then Heavy %i frames later: a throw only inside the chord window', (later) => {
    const f = lab('quill', 'quill', { gap: 50 });
    stepFight(f, later === 0 ? CHORD_THROW : B_LIGHT, 0);
    for (let i = 1; i <= later; i++) stepFight(f, i === later ? B_LIGHT | B_HEAVY : B_LIGHT, 0);
    expect(f.p[0].slot).toBe(later < CHORD_FRAMES ? Slot.TH : Slot.L);
  });

  it('Special then Brace a frame later is the EX special; Special then Heavy the Super', () => {
    const f = lab('quill', 'quill', { gap: 40, meter: true });
    stepFight(f, B_SPECIAL | B_DOWN, 0);
    expect(f.p[0].slot).toBe(Slot.SD);
    stepFight(f, B_SPECIAL | B_DOWN | B_BRACE, 0);
    // The direction of the special already under way is kept.
    expect(f.p[0].slot).toBe(Slot.ED);
    expect(f.p[0].t).toBe(1);

    const g = lab('quill', 'quill', { gap: 40, meter: true });
    stepFight(g, B_SPECIAL, 0);
    stepFight(g, B_SPECIAL | B_HEAVY, 0);
    expect(g.p[0].slot).toBe(Slot.SUP);
  });

  it('presses made during hitstop are kept', () => {
    const f = lab('quill', 'quill', { gap: 12 });
    stepFight(f, B_LIGHT, 0);
    until(f, (g) => g.hitstop > 0);
    stepFight(f, B_HEAVY, 0);
    hold(f, 0, 0, HITSTOP_LIGHT - 1);
    expect(f.p[0].slot).toBe(Slot.L);
    stepFight(f, 0, 0);
    // The cancel happens on the first frame that moves again.
    expect(f.p[0].slot).toBe(Slot.H);
  });

  it('the direction held picks the special', () => {
    for (const [buttons, slot, face] of [
      [B_SPECIAL, Slot.SN, 1],
      [B_SPECIAL | B_RIGHT, Slot.SF, 1],
      [B_SPECIAL | B_LEFT, Slot.SB, 1],
      [B_SPECIAL | B_DOWN, Slot.SD, 1],
      [B_SPECIAL | B_LEFT, Slot.SF, -1],
      [B_SPECIAL | B_RIGHT, Slot.SB, -1],
      [B_SPECIAL | B_DOWN | B_RIGHT, Slot.SD, 1],
    ] as const) {
      const f = lab('quill', 'quill', { gap: 40 });
      if (face === -1) {
        const x = f.p[0].x;
        f.p[0].x = f.p[1].x;
        f.p[1].x = x;
        stepFight(f, 0, 0);
      }
      expect(f.p[0].face).toBe(face);
      stepFight(f, buttons, 0);
      expect(f.p[0].slot).toBe(slot);
    }
  });
});

describe('movement', () => {
  it('walking: forward faster than back, never off the stage, never through each other, never out of view', () => {
    const f = lab('quill', 'bruna', { gap: 30 });
    const x = f.p[0].x;
    hold(f, B_RIGHT, 0, 10);
    expect(f.p[0].x - x).toBe(10 * quill.walkForward);
    expect(f.p[0].walk).toBe(1);
    hold(f, B_LEFT, 0, 10);
    expect(f.p[0].x - x).toBe(10 * quill.walkForward - 10 * quill.walkBack);
    expect(f.p[0].walk).toBe(-1);
    // Into each other: the bodies stop at their widths.
    hold(f, B_RIGHT, B_LEFT, 200);
    expect(f.p[1].x - f.p[0].x).toBe((quill.halfWidth + defNamed('bruna').halfWidth) * SUB);
    // Apart: no further than the smallest view shows.
    hold(f, B_LEFT, B_RIGHT, 600);
    expect(f.p[1].x - f.p[0].x).toBe(MAX_SEPARATION);
    // One walks the other to the wall: both stay on the stage and apart.
    hold(f, B_RIGHT, B_RIGHT, 900);
    const width = STAGES[0]!.width * SUB;
    expect(f.p[1].x).toBe(width - STAGE_EDGE);
    hold(f, B_RIGHT, 0, 300);
    expect(f.p[1].x).toBe(width - STAGE_EDGE);
    expect(f.p[1].x - f.p[0].x).toBe((quill.halfWidth + defNamed('bruna').halfWidth) * SUB);
    hold(f, B_LEFT, B_LEFT, 2000);
    expect(f.p[0].x).toBe(STAGE_EDGE);
  });

  it('a jump: 3 frames on the ground, an arc under the ceiling, 3 frames landing; over the opponent they turn round', () => {
    const f = lab('quill', 'quill', { gap: 12 });
    stepFight(f, B_UP | B_RIGHT, 0);
    for (let i = 1; i < PREJUMP_FRAMES; i++) {
      expect(f.p[0].st).toBe(St.PREJUMP);
      stepFight(f, B_UP | B_RIGHT, 0);
    }
    expect(f.p[0].st).toBe(St.PREJUMP);
    stepFight(f, B_UP | B_RIGHT, 0);
    expect(f.p[0].st).toBe(St.AIR);
    expect(events(f, Ev.JUMP)).toHaveLength(1);
    let top = 0;
    const air = until(f, (g) => ((top = Math.max(top, g.p[0].y)), g.p[0].st !== St.AIR), 100);
    expect(air).toBe(Math.trunc((2 * quill.jumpSpeed) / quill.gravity) + 1);
    expect(top).toBeLessThanOrEqual(CEILING);
    expect(top).toBeGreaterThan(12 * SUB);
    expect(f.p[0].st).toBe(St.LAND);
    expect(events(f, Ev.LAND)).toHaveLength(1);
    hold(f, 0, 0, LAND_FRAMES);
    expect(f.p[0].st).toBe(St.LAND);
    stepFight(f, 0, 0);
    expect(f.p[0].st).toBe(St.STAND);
    // It jumped over: now it is on the right, and both face each other.
    expect(f.p[0].x).toBeGreaterThan(f.p[1].x);
    stepFight(f, 0, 0);
    expect(f.p[0].face).toBe(-1);
    expect(f.p[1].face).toBe(1);
  });

  it('nothing is ever outside the stage or above the ceiling, whatever is pressed', () => {
    // A long mash by both seats on the narrow stage.
    const f = newFight({ seed: 9, stage: 1, fighters: [2, 1] });
    let s = 12345;
    const next = (): number => {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      return (s >>> 16) & 255;
    };
    const width = STAGES[1]!.width * SUB;
    let b0 = 0;
    let b1 = 0;
    for (let i = 0; i < 6000 && !fightOver(f); i++) {
      if (i % 5 === 0) {
        b0 = next();
        b1 = next();
      }
      stepFight(f, b0, b1);
      for (const me of f.p) {
        expect(me.x).toBeGreaterThanOrEqual(STAGE_EDGE);
        expect(me.x).toBeLessThanOrEqual(width - STAGE_EDGE);
        expect(me.y).toBeGreaterThanOrEqual(0);
        expect(me.y).toBeLessThanOrEqual(CEILING);
        expect(me.hp).toBeGreaterThanOrEqual(0);
      }
      expect(Math.abs(f.p[1].x - f.p[0].x)).toBeLessThanOrEqual(MAX_SEPARATION);
    }
  });
});

describe('the Damage stat', () => {
  it('never counts the overkill of a finishing hit: damage dealt is at most the health that was there', async () => {
    const { playMatch } = await import('./tournament.js');
    const { MAX_HEALTH } = await import('./data.js');
    for (let i = 0; i < 24; i++) {
      let lost = 0;
      let round = 1;
      let hp: [number, number] = [MAX_HEALTH, MAX_HEALTH];
      const f = playMatch({ seed: 900 + i, stage: i & 1, fighters: [i % 4, (i >> 2) % 4], levels: [2, i % 3] }, (g) => {
        if (g.round !== round) {
          lost += 2 * MAX_HEALTH - hp[0] - hp[1];
          round = g.round;
        }
        hp = [g.p[0].hp, g.p[1].hp];
      });
      lost += 2 * MAX_HEALTH - f.p[0].hp - f.p[1].hp;
      expect(f.p[0].damageDealt + f.p[1].damageDealt, `match ${i}`).toBeLessThanOrEqual(lost);
    }
  });
});
