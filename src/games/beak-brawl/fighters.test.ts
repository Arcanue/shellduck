/**
 * The frame data, move by move: what the table says is what the simulation does. Every move of every
 * fighter is run on the bench and its startup, length, damage and advantage are read off the fight
 * and compared with its row. Then the four fighters are compared with each other: each has numbers
 * and a special nobody else has.
 */

import { describe, expect, it } from 'vitest';
import { buttonsOf, grabReachOf, reachOf } from './bot.js';
import {
  B_BRACE,
  B_HEAVY,
  B_LEFT,
  B_LIGHT,
  B_RIGHT,
  B_SPECIAL,
  B_UP,
  COST_EX,
  COST_SUPER,
  F_AIR,
  F_BURST,
  F_FREE_CANCEL,
  F_KNOCKDOWN,
  F_LAUNCH,
  F_NO_HIT,
  F_PARRY,
  F_THROW,
  GETUP_FRAMES,
  KNOCKDOWN_FRAMES,
  MAX_HEALTH,
  METER_MAX,
  SLOT_COUNT,
  SLOT_NAMES,
  SUB,
  Slot,
  St,
  THROW_HOLD,
  moveTotal,
  onGuard,
  onHit,
  type MoveDef,
} from './data.js';
import { FIGHTERS, frameDataRows } from './fighters.js';
import { stepFight } from './sim.js';
import type { Fight } from './state.js';
import { defNamed, gapOf, hold, lab, lift, place, unfrozen, until } from './test-lab.js';

const isStrike = (m: MoveDef): boolean => m.box !== undefined && (m.flags & (F_NO_HIT | F_THROW | F_PARRY | F_BURST)) === 0;
const damageTo = (m: MoveDef, guts: number): number => Math.max(1, Math.trunc((m.damage * guts) / 100));

/** Every fighter and slot except the burst (it only exists while being hit; sim.test.ts covers it). */
const ALL_MOVES = FIGHTERS.flatMap((def, fi) => def.moves.map((m, slot) => ({ def, fi, m, slot })).filter((row) => row.slot !== Slot.BURST));
const label = (row: { def: { name: string }; m: MoveDef; slot: number }): string => `${row.def.name} ${SLOT_NAMES[row.slot]} (${row.m.name})`;

/** A bench with the attacker (seat 0, full meter) about to use `slot` on a standing Quill `gap` pixels away. */
function bench(fi: number, slot: number, gap: number): Fight {
  const f = lab(fi, 'quill', { gap, meter: true });
  if (slot === Slot.AL || slot === Slot.AH) lift(f.p[0], 12);
  return f;
}

/** The distance at which the move connects on its first active frame. */
function connectGap(fi: number, slot: number): number {
  const def = FIGHTERS[fi]!;
  const m = def.moves[slot]!;
  const half = defNamed('quill').halfWidth;
  if ((m.flags & F_THROW) !== 0) return grabReachOf(def, m, half) - 1;
  if (slot === Slot.AL || slot === Slot.AH) return 8;
  if (isStrike(m)) return Math.max(def.halfWidth + half, reachOf(m, half, false) - 2);
  return 24;
}

/** Presses the move's buttons for one frame (seat 0 faces right, so forward is Right). */
function start(f: Fight, slot: number): void {
  stepFight(f, buttonsOf(slot), 0);
}

describe('frame data: every move does what its row says', () => {
  it('the table has a row for each of the 4 fighters x 16 slots, with the numbers of the move', () => {
    const rows = frameDataRows();
    expect(rows).toHaveLength(FIGHTERS.length * SLOT_COUNT);
    for (const row of rows) {
      expect(row.total).toBe(row.startup + row.active + row.recovery);
      expect(row.startup).toBeGreaterThan(0);
      expect(Number.isInteger(row.damage)).toBe(true);
    }
    // Light + Heavy is a throw for everyone, Special + Heavy the three-bar Super, and EX costs one bar.
    for (const def of FIGHTERS) {
      expect(def.moves).toHaveLength(SLOT_COUNT);
      expect(def.moves[Slot.TH]!.flags & F_THROW).toBe(F_THROW);
      expect(def.moves[Slot.SUP]!.cost).toBe(COST_SUPER);
      for (let slot = Slot.EN; slot <= Slot.ED; slot++) expect(def.moves[slot]!.cost).toBe(COST_EX);
      for (let slot = Slot.L; slot <= Slot.SD; slot++) expect(def.moves[slot]!.cost).toBe(0);
    }
  });

  it.each(ALL_MOVES.map((row) => [label(row), row] as const))('%s starts on the press and is the move in its slot', (_name, { def, fi, slot, m }) => {
    const f = bench(fi, slot, connectGap(fi, slot));
    const meter = f.p[0].meter;
    start(f, slot);
    expect(f.p[0].st).toBe(St.ATTACK);
    expect(def.moves[f.p[0].slot]).toBe(m);
    expect(f.p[0].t).toBe(1);
    expect(f.p[0].meter).toBeLessThanOrEqual(meter - m.cost + 40);
    expect(f.p[0].meter).toBeGreaterThanOrEqual(meter - m.cost);
  });

  it.each(ALL_MOVES.filter((row) => isStrike(row.m)).map((row) => [label(row), row] as const))('%s first hits on frame startup + 1 for its damage', (_name, { fi, slot, m }) => {
    const f = bench(fi, slot, connectGap(fi, slot));
    start(f, slot);
    const seen: number[] = [];
    let moveFrame = f.p[0].t;
    for (let i = 0; i < 200 && f.p[1].hp === MAX_HEALTH; i++) {
      stepFight(f, 0, 0);
      if (f.p[1].hp === MAX_HEALTH) moveFrame = f.p[0].t;
      seen.push(f.p[0].t);
    }
    // The hit lands on the step after the last frame of startup.
    expect(moveFrame).toBe(m.startup);
    expect(MAX_HEALTH - f.p[1].hp).toBe(damageTo(m, 100));
    expect(f.p[1].st).toBe((m.flags & (F_KNOCKDOWN | F_LAUNCH)) !== 0 && m.hits === 1 ? St.AIRHIT : m.hits === 1 ? St.HITSTUN : f.p[1].st);
  });

  it.each(ALL_MOVES.filter((row) => (row.m.flags & F_THROW) !== 0).map((row) => [label(row), row] as const))('%s grabs on frame startup + 1 and slams for its damage', (_name, { fi, slot, m }) => {
    const f = bench(fi, slot, connectGap(fi, slot));
    start(f, slot);
    let lastT = f.p[0].t;
    for (let i = 0; i < 200 && f.p[1].st !== St.THROWN; i++) {
      lastT = f.p[0].t;
      unfrozen(f, 1);
    }
    expect(f.p[1].st).toBe(St.THROWN);
    expect(lastT).toBe(m.startup);
    expect(f.p[1].hp).toBe(MAX_HEALTH);
    unfrozen(f, THROW_HOLD);
    expect(MAX_HEALTH - f.p[1].hp).toBe(damageTo(m, 100));
    expect(f.p[1].st).toBe(St.AIRHIT);
    // Out of reach it grabs nothing.
    const far = bench(fi, slot, grabReachOf(FIGHTERS[fi]!, m, defNamed('quill').halfWidth) + 3);
    start(far, slot);
    unfrozen(far, moveTotal(m) + 2);
    expect(far.p[1].hp).toBe(MAX_HEALTH);
    expect(far.p[0].st).toBe(St.STAND);
  });

  it.each(ALL_MOVES.filter((row) => row.m.shot !== undefined).map((row) => [label(row), row] as const))('%s lets its shot go on frame startup + 1', (_name, { fi, slot, m }) => {
    const f = bench(fi, slot, 30);
    start(f, slot);
    let lastT = f.p[0].t;
    for (let i = 0; i < 200 && f.shot[0].live === 0; i++) {
      lastT = f.p[0].t;
      unfrozen(f, 1);
    }
    expect(f.shot[0].live).toBe(1);
    expect(lastT).toBe(m.startup);
  });

  const grounded = ALL_MOVES.filter((row) => (row.m.flags & (F_AIR | F_FREE_CANCEL)) === 0 && row.m.rise === undefined);
  it.each(grounded.map((row) => [label(row), row] as const))('%s lasts startup + active + recovery frames when it touches nothing', (_name, { fi, slot, m }) => {
    const f = bench(fi, slot, 54);
    start(f, slot);
    let frames = 1;
    while (f.p[0].st === St.ATTACK && frames < 400) {
      const before = f.p[0].t;
      stepFight(f, 0, 0);
      if (f.p[0].st === St.ATTACK && f.p[0].t !== before) frames++;
    }
    expect(f.p[0].st).toBe(St.STAND);
    expect(frames).toBe(moveTotal(m));
  });

  const plain = ALL_MOVES.filter((row) => isStrike(row.m) && row.m.hits === 1 && (row.m.flags & F_AIR) === 0 && row.m.rise === undefined);
  it.each(plain.filter((row) => (row.m.flags & (F_KNOCKDOWN | F_LAUNCH)) === 0).map((row) => [label(row), row] as const))('%s leaves the frame advantage of its row on hit', (_name, { fi, slot, m }) => {
    const f = bench(fi, slot, connectGap(fi, slot));
    start(f, slot);
    until(f, (g) => g.p[1].st === St.HITSTUN);
    let attackerFree = 0;
    let victimFree = 0;
    for (let i = 1; i < 200 && (attackerFree === 0 || victimFree === 0); i++) {
      stepFight(f, 0, 0);
      if (attackerFree === 0 && f.p[0].st === St.STAND) attackerFree = i;
      if (victimFree === 0 && f.p[1].st === St.STAND) victimFree = i;
    }
    expect(victimFree - attackerFree).toBe(onHit(m));
  });

  it.each(plain.map((row) => [label(row), row] as const))('%s leaves the frame advantage of its row on guard', (_name, { fi, slot, m }) => {
    const f = bench(fi, slot, connectGap(fi, slot));
    // The dummy has been Bracing for a while, so this is a plain guard and no Perfect Brace.
    hold(f, 0, B_BRACE, 8);
    place(f, connectGap(fi, slot));
    stepFight(f, buttonsOf(slot), B_BRACE);
    until(f, (g) => g.p[1].st === St.GUARDSTUN, 200, 0, B_BRACE);
    expect(f.p[1].hp).toBeGreaterThan(MAX_HEALTH - 40);
    let attackerFree = 0;
    let victimFree = 0;
    for (let i = 1; i < 200 && (attackerFree === 0 || victimFree === 0); i++) {
      stepFight(f, 0, 0);
      if (attackerFree === 0 && f.p[0].st === St.STAND) attackerFree = i;
      if (victimFree === 0 && f.p[1].st === St.STAND) victimFree = i;
    }
    expect(victimFree - attackerFree).toBe(onGuard(m));
  });

  it('a knockdown keeps the victim down for the knockdown and get-up frames, untouchable', () => {
    const f = lab('quill', 'quill', { gap: 14 });
    stepFight(f, B_HEAVY | 2, 0);
    until(f, (g) => g.p[1].st === St.KNOCKDOWN);
    const hp = f.p[1].hp;
    // After the frame it lands on: KNOCKDOWN_FRAMES on the floor, GETUP_FRAMES getting up, then free.
    let down = 0;
    for (;;) {
      // Pecks at a fighter on the floor do nothing.
      stepFight(f, down % 12 === 6 ? B_LIGHT : 0, 0);
      if (f.p[1].st !== St.KNOCKDOWN) break;
      down++;
    }
    expect(down).toBe(KNOCKDOWN_FRAMES);
    expect(f.p[1].st).toBe(St.GETUP);
    let up = 1;
    for (;;) {
      stepFight(f, up % 5 === 2 ? B_LIGHT : 0, 0);
      if (f.p[1].st !== St.GETUP) break;
      up++;
    }
    expect(up).toBe(GETUP_FRAMES);
    expect(f.p[1].st).toBe(St.STAND);
    expect(f.p[1].hp).toBe(hp);
  });
});

describe('the four fighters differ', () => {
  const quill = defNamed('quill');
  const bruna = defNamed('bruna');
  const zip = defNamed('zip');
  const mandy = defNamed('mandy');
  const half = quill.halfWidth;

  /** Pixels walked forward in 60 frames. */
  function walked(id: string): number {
    const f = lab(id, 'quill', { gap: 50 });
    const x = f.p[0].x;
    hold(f, B_RIGHT, 0, 30);
    return (f.p[0].x - x) / SUB;
  }

  /** Frames a jump lasts, and its height in pixels. */
  function jump(id: string, buttons = B_UP): { frames: number; height: number } {
    const f = lab(id, 'quill', { gap: 50 });
    let top = 0;
    stepFight(f, B_UP, 0);
    until(f, (g) => g.p[0].st === St.AIR, 20, buttons);
    const frames = until(
      f,
      (g) => {
        top = Math.max(top, g.p[0].y);
        return g.p[0].st !== St.AIR;
      },
      200,
      buttons,
    );
    return { frames, height: top / SUB };
  }

  it('archetype numbers: Zip is the fastest and lightest, Bruna the slowest and heaviest', () => {
    expect(walked('zip')).toBeGreaterThan(walked('quill'));
    expect(walked('quill')).toBeGreaterThan(walked('mandy'));
    expect(walked('mandy')).toBeGreaterThan(walked('bruna'));
    // Speed in the table is what is measured: sub-units per frame over 30 frames.
    expect(walked('zip')).toBe((zip.walkForward * 30) / SUB);
    expect(walked('bruna')).toBe((bruna.walkForward * 30) / SUB);
    // The same Peck hurts Zip more and Bruna less.
    const hurt = (victim: string): number => {
      const f = lab('quill', victim, { gap: 12 });
      stepFight(f, B_LIGHT, 0);
      until(f, (g) => g.p[1].hp < MAX_HEALTH);
      return MAX_HEALTH - f.p[1].hp;
    };
    expect(hurt('bruna')).toBe(38);
    expect(hurt('quill')).toBe(40);
    expect(hurt('mandy')).toBe(40);
    expect(hurt('zip')).toBe(41);
    // Buttons: Zip's come out first and do least, Bruna's last and most.
    for (const slot of [Slot.L, Slot.H]) {
      expect(zip.moves[slot]!.startup).toBeLessThan(quill.moves[slot]!.startup);
      expect(quill.moves[slot]!.startup).toBeLessThan(bruna.moves[slot]!.startup);
      expect(zip.moves[slot]!.damage).toBeLessThan(quill.moves[slot]!.damage);
      expect(quill.moves[slot]!.damage).toBeLessThan(bruna.moves[slot]!.damage);
    }
    // Reach: Mandy's normals out-range everyone's.
    for (const slot of [Slot.L, Slot.H, Slot.DH]) {
      for (const other of [quill, bruna, zip]) expect(mandy.moves[slot]!.box![1]).toBeGreaterThan(other.moves[slot]!.box![1]);
    }
    // Throws: Bruna's reaches furthest and hurts most.
    for (const other of [quill, zip, mandy]) {
      expect(bruna.moves[Slot.TH]!.range).toBeGreaterThan(other.moves[Slot.TH]!.range);
      expect(bruna.moves[Slot.TH]!.damage).toBeGreaterThan(other.moves[Slot.TH]!.damage);
    }
  });

  it('Quill: Crumb Toss crosses the stage, Updraft cannot be hit on the way up and launches', () => {
    const f = lab('quill', 'quill', { gap: 40 });
    stepFight(f, B_SPECIAL, 0);
    const frames = until(f, (g) => g.p[1].hp < MAX_HEALTH);
    expect(MAX_HEALTH - f.p[1].hp).toBe(60);
    // 13 frames of startup, then about 2.2 pixels a frame over the 23 pixels between hand and body.
    expect(frames).toBeGreaterThan(13 + 8);
    expect(frames).toBeLessThan(13 + 16);
    expect(f.shot[0].live).toBe(0);

    // Updraft through a Peck: the Peck's active frames fall inside frames 1-7.
    const g = lab('quill', 'quill', { gap: 12 });
    stepFight(g, 0, B_LIGHT);
    stepFight(g, B_SPECIAL | 2, 0);
    until(g, (h) => h.p[1].hp < MAX_HEALTH);
    expect(g.p[0].hp).toBe(MAX_HEALTH);
    expect(g.p[1].st).toBe(St.AIRHIT);
    expect(g.p[1].vy).toBeGreaterThan(0);
    // It beat a move in its active frames: a counter hit, 125 %.
    expect(MAX_HEALTH - g.p[1].hp).toBe(150);
    until(g, (h) => h.p[1].st === St.KNOCKDOWN);

    // Feint Flap goes backwards.
    const b = lab('quill', 'quill', { gap: 20 });
    const x = b.p[0].x;
    stepFight(b, B_SPECIAL | B_LEFT, 0);
    until(b, (h) => h.p[0].st === St.STAND);
    expect((x - b.p[0].x) / SUB).toBeGreaterThan(20);
  });

  it('Bruna: armour walks through one hit, the Pond Slam grabs from further than any throw, the Lariat hits behind her', () => {
    // Belly Bounce through a Crumb Toss: half damage, no stun, and the Bounce still lands.
    const f = lab('bruna', 'quill', { gap: 26 });
    stepFight(f, 0, B_SPECIAL);
    hold(f, 0, 0, 8);
    stepFight(f, B_SPECIAL, 0);
    until(f, (g) => g.p[0].hp < MAX_HEALTH);
    expect(f.p[0].st).toBe(St.ATTACK);
    // 60 damage, 96 % for her build, halved by the armour.
    expect(MAX_HEALTH - f.p[0].hp).toBe(28);
    until(f, (g) => g.p[1].hp < MAX_HEALTH, 120);
    expect(f.p[0].st).toBe(St.ATTACK);
    expect(MAX_HEALTH - f.p[1].hp).toBe(85);

    // Pond Slam reaches where her own throw and everyone else's whiff.
    const slam = bruna.moves[Slot.SF]!;
    const reach = grabReachOf(bruna, slam, half);
    for (const def of FIGHTERS) expect(reach).toBeGreaterThan(grabReachOf(def, def.moves[Slot.TH]!, half) + 1);
    const g = lab('bruna', 'quill', { gap: reach - 1 });
    stepFight(g, B_SPECIAL | B_RIGHT, 0);
    until(g, (h) => h.p[1].st === St.THROWN, 30);
    until(g, (h) => h.p[1].hp < MAX_HEALTH, 60);
    expect(MAX_HEALTH - g.p[1].hp).toBe(slam.damage);

    // Wing Lariat: an opponent standing behind her is hit as well.
    const h = lab('bruna', 'quill', { gap: 12 });
    h.p[0].face = -1;
    h.p[0].st = St.ATTACK;
    h.p[0].slot = Slot.SD;
    h.p[0].t = 0;
    h.p[0].hitsDone = 0;
    until(h, (k) => k.p[1].hp < MAX_HEALTH, 40);
    expect(h.p[0].face).toBe(-1);
  });

  it('Zip: a second jump, a Nip that chains into itself, a dash that cancels into a button', () => {
    const f = lab('zip', 'quill', { gap: 50 });
    stepFight(f, B_UP, 0);
    until(f, (g) => g.p[0].st === St.AIR && g.p[0].vy < 0, 60);
    const y = f.p[0].y;
    stepFight(f, B_UP, 0);
    hold(f, 0, 0, 2);
    expect(f.p[0].vy).toBeGreaterThan(0);
    expect(f.p[0].y).toBeGreaterThan(y);
    expect(f.p[0].airJumps).toBe(0);
    // Nobody else can.
    const g = lab('quill', 'quill', { gap: 50 });
    stepFight(g, B_UP, 0);
    until(g, (h) => h.p[0].st === St.AIR && h.p[0].vy < 0, 60);
    stepFight(g, B_UP, 0);
    hold(g, 0, 0, 2);
    expect(g.p[0].vy).toBeLessThan(0);

    // Nip, Nip: the second starts the frame the first hit is over, long before the first would end.
    const c = lab('zip', 'quill', { gap: 9 });
    stepFight(c, B_LIGHT, 0);
    until(c, (h) => h.p[1].hp < MAX_HEALTH);
    stepFight(c, 0, 0);
    stepFight(c, B_LIGHT, 0);
    until(c, (h) => h.p[1].combo === 2, 30);
    expect(MAX_HEALTH - c.p[1].hp).toBe(34 + 30);
    // Quill's Peck does not chain into itself.
    const d = lab('quill', 'quill', { gap: 12 });
    stepFight(d, B_LIGHT, 0);
    until(d, (h) => h.p[1].hp < MAX_HEALTH);
    stepFight(d, 0, 0);
    stepFight(d, B_LIGHT, 0);
    unfrozen(d, 4);
    expect(d.p[0].slot).toBe(Slot.L);
    expect(d.p[0].t).toBeGreaterThan(5);

    // Zig Dash: 12 frames on its own, but a button comes out from frame 6.
    const e = lab('zip', 'quill', { gap: 50 });
    const x = e.p[0].x;
    stepFight(e, B_SPECIAL | B_RIGHT, 0);
    hold(e, 0, 0, 3);
    // Pressed on frame 5, one frame early: the buffer holds it and it comes out on frame 6.
    stepFight(e, B_LIGHT, 0);
    expect(e.p[0].slot).toBe(Slot.SF);
    stepFight(e, 0, 0);
    expect(e.p[0].slot).toBe(Slot.L);
    expect((e.p[0].x - x) / SUB).toBeGreaterThan(10);
    // Peck Flurry hits four times.
    const p = lab('zip', 'quill', { gap: 9 });
    stepFight(p, B_SPECIAL, 0);
    until(p, (h) => h.p[0].st === St.STAND, 200);
    expect(p.p[0].hitsLanded).toBe(4);
  });

  it('Mandy: the parry turns a strike around, and holding Up slows her fall', () => {
    const f = lab('mandy', 'quill', { gap: 14 });
    stepFight(f, B_SPECIAL | 2, 0);
    hold(f, 0, 0, 3);
    stepFight(f, 0, B_HEAVY);
    until(f, (g) => g.p[1].hp < MAX_HEALTH, 40);
    expect(f.p[0].hp).toBe(MAX_HEALTH);
    expect(MAX_HEALTH - f.p[1].hp).toBe(130);
    expect(f.p[1].st).toBe(St.AIRHIT);
    // A throw goes straight through the stance.
    const g = lab('mandy', 'quill', { gap: 11 });
    stepFight(g, B_SPECIAL | 2, 0);
    hold(g, 0, 0, 3);
    stepFight(g, 0, B_LIGHT | B_HEAVY);
    until(g, (h) => h.p[0].st === St.THROWN, 30);

    const plainJump = jump('mandy');
    const floaty = jump('mandy', B_UP);
    const pipJump = jump('quill');
    expect(pipJump.frames).toBe(Math.trunc((2 * quill.jumpSpeed) / quill.gravity) + 1);
    expect(floaty.frames).toBeGreaterThan(plainJump.frames - 1);
    // Let go of Up and she falls like anyone; hold it and she hangs for up to 40 frames more.
    const drop = lab('mandy', 'quill', { gap: 50 });
    stepFight(drop, B_UP, 0);
    until(drop, (h) => h.p[0].st === St.AIR, 20);
    const falling = until(drop, (h) => h.p[0].st !== St.AIR, 200, 0);
    const hang = lab('mandy', 'quill', { gap: 50 });
    stepFight(hang, B_UP, 0);
    until(hang, (h) => h.p[0].st === St.AIR, 20);
    const hanging = until(hang, (h) => h.p[0].st !== St.AIR, 200, B_UP);
    expect(hanging).toBeGreaterThan(falling + 15);
    // Quill holding Up falls no slower.
    const pipHang = lab('quill', 'quill', { gap: 50 });
    stepFight(pipHang, B_UP, 0);
    until(pipHang, (h) => h.p[0].st === St.AIR, 20);
    expect(until(pipHang, (h) => h.p[0].st !== St.AIR, 200, B_UP)).toBe(pipJump.frames);
  });

  it('every Super is its own: a rain, a grab, a rush and a wall of thrusts, each for three bars', () => {
    const total = (id: string, gap: number): number => {
      const f = lab(id, 'quill', { gap, meter: true });
      stepFight(f, B_SPECIAL | B_HEAVY, 0);
      expect(f.p[0].slot).toBe(Slot.SUP);
      expect(f.p[0].meter).toBe(METER_MAX - COST_SUPER);
      until(f, (g) => g.p[0].st === St.STAND && g.shot[0].live === 0, 400);
      return MAX_HEALTH - f.p[1].hp;
    };
    const rain = total('quill', 30);
    const grab = total('bruna', 20);
    const rush = total('zip', 20);
    const wall = total('mandy', 30);
    expect(grab).toBe(360);
    for (const damage of [rain, rush, wall]) {
      expect(damage).toBeGreaterThan(180);
      expect(damage).toBeLessThan(grab);
    }
    expect(gapOf(lab())).toBe(20);
  });
});

describe('names (DECISIONS D7)', () => {
  // The duck's default suggested name (src/hub/app/header.ts PLACEHOLDER_DUCK). D7: the Beak Brawl
  // fighter gets a different name, so no fighter, rival title, foe label or Tactics row may use it.
  const DUCK_DEFAULT = /\bpip\b/i;
  it('no fighter is named after the duck default, and every name is its own', async () => {
    const { RIVALS } = await import('./arcade/rivals.js');
    const { FOE_NAMES } = await import('./layout.js');
    const texts = [
      ...FIGHTERS.flatMap((f) => [f.id, f.name, f.blurb]),
      ...RIVALS.flatMap((r) => Object.values(r).filter((v): v is string => typeof v === 'string')),
      ...FOE_NAMES,
    ];
    for (const text of texts) expect(text, text).not.toMatch(DUCK_DEFAULT);
    expect(new Set(FIGHTERS.map((f) => f.name.toLowerCase())).size).toBe(FIGHTERS.length);
    expect(FIGHTERS[0]!.name).toBe('Quill');
  });
});
