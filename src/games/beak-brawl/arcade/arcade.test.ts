/**
 * The Arcade ladder: the rivals' personalities measured over seeded fights, the seeded ladder, a
 * whole run through the module with a bot in the player's seat (saved mid-run and continued to the
 * same end), the run's screens by keys and mouse, and their snapshots.
 */

import { describe, expect, it } from 'vitest';

import { BOT_LEVELS, botLevelOf } from '../bot.js';
import { Phase as FightPhase, Slot, St } from '../data.js';
import { deserializeBrawl, serializeBrawl } from '../module-save.js';
import { Cmd, packXY } from '../module-keymap.js';
import { Screen, brawlBot, hashBrawl, initBrawl, restoreBrawl, snapshotBrawl, type BrawlState } from '../module-state.js';
import { Ev } from '../state.js';
import { cmd, stepWith } from '../test-view.js';
import { playMatch } from '../tournament.js';
import { ArcadeHot, Act, arcadeLayout, buttonsOf } from './layout.js';
import { runOf } from './mode.js';
import { MIRROR, PERSONA_COUNT, Persona, RIVALS, RIVAL_LEVEL_BASE, RIVAL_LEVEL_COUNT, rivalLevelIndex } from './rivals.js';
import { Phase, RESULT_LOCK, RUNGS, loadRun, matchOf, newRun, saveRun, tierOf } from './run.js';

interface Habits {
  fwd: number;
  guard: number;
  jumps: number;
  shots: number;
  throws: number;
  attacks: number;
}

/** What a rival does, per 1000 fight frames, as Quill against a Normal Quill over seeded matches. */
function habits(persona: number, tier = 1, matches = 6): Habits {
  const n = { frames: 0, fwd: 0, guard: 0, jumps: 0, shots: 0, throws: 0, attacks: 0 };
  for (let m = 0; m < matches; m++) {
    playMatch({ seed: 1000 + m * 17, stage: m & 1, fighters: [0, 0], levels: [1, rivalLevelIndex(persona, tier)] }, (f) => {
      if (f.phase !== FightPhase.FIGHT) return;
      const me = f.p[1];
      n.frames++;
      if (me.st === St.STAND && me.walk === 1) n.fwd++;
      if (me.st === St.GUARD) n.guard++;
      if (me.st === St.ATTACK && me.t === 1) {
        n.attacks++;
        if (me.slot === Slot.TH) n.throws++;
      }
      for (const e of f.ev) {
        if (((e >> 8) & 255) !== 1) continue;
        if ((e & 255) === Ev.JUMP) n.jumps++;
        if ((e & 255) === Ev.SHOT) n.shots++;
      }
    });
  }
  const per = (v: number): number => (v * 1000) / n.frames;
  return { fwd: per(n.fwd), guard: per(n.guard), jumps: per(n.jumps), shots: per(n.shots), throws: per(n.throws), attacks: per(n.attacks) };
}

describe('rivals: each plays with a personality of its own', () => {
  const all = Array.from({ length: PERSONA_COUNT }, (_, p) => habits(p));
  const top = (key: keyof Habits): number => all.reduce((best, h, i) => (h[key] > all[best]![key] ? i : best), 0);

  it('the Rush walks in the most, the Wall Braces the most, the Zoner shoots the most, the Echo jumps the most', () => {
    expect(top('fwd')).toBe(Persona.RUSH);
    expect(top('guard')).toBe(Persona.WALL);
    expect(top('shots')).toBe(Persona.ZONER);
    expect(top('jumps')).toBe(Persona.ECHO);
    // By a clear margin, not by a hair.
    const second = (key: keyof Habits, winner: number): number => Math.max(...all.filter((_, i) => i !== winner).map((h) => h[key]));
    expect(all[Persona.RUSH]!.fwd).toBeGreaterThan(1.5 * second('fwd', Persona.RUSH));
    expect(all[Persona.WALL]!.guard).toBeGreaterThan(1.15 * second('guard', Persona.WALL));
    expect(all[Persona.ZONER]!.shots).toBeGreaterThan(1.5 * second('shots', Persona.ZONER));
    expect(all[Persona.ECHO]!.jumps).toBeGreaterThan(1.15 * second('jumps', Persona.ECHO));
  });

  it('every two personalities differ by at least a quarter in some habit', () => {
    const keys: (keyof Habits)[] = ['fwd', 'guard', 'jumps', 'shots', 'throws', 'attacks'];
    for (let a = 0; a < PERSONA_COUNT; a++) {
      for (let b = a + 1; b < PERSONA_COUNT; b++) {
        const apart = keys.some((k) => {
          const x = all[a]![k];
          const y = all[b]![k];
          return Math.max(x, y) > 0 && Math.abs(x - y) / Math.max(x, y) >= 0.25;
        });
        expect(apart, `personas ${a} and ${b}`).toBe(true);
      }
    }
  });

  it('a personality is a plain level changed: the bot looks it up by the seat\'s level byte', () => {
    for (let i = 0; i < 3; i++) expect(botLevelOf(i)).toBe(BOT_LEVELS[i]);
    for (let i = RIVAL_LEVEL_BASE; i < RIVAL_LEVEL_BASE + RIVAL_LEVEL_COUNT; i++) expect(botLevelOf(i).bias).toBeDefined();
    // The tiers keep the reaction times of Easy, Normal, between, Hard.
    const reacts = [0, 1, 2, 3].map((t) => botLevelOf(rivalLevelIndex(Persona.RUSH, t)).react);
    expect(reacts[0]).toBe(BOT_LEVELS[0]!.react);
    expect(reacts[3]).toBe(BOT_LEVELS[2]!.react);
    expect(reacts[1]!).toBeGreaterThan(reacts[2]!);
    expect(reacts[2]!).toBeGreaterThan(reacts[3]!);
    // Anything past the table plays as Normal.
    expect(botLevelOf(RIVAL_LEVEL_BASE + RIVAL_LEVEL_COUNT)).toBe(BOT_LEVELS[1]);
  });

  it('the ladder gets harder: the same rival at the top tier beats itself at the bottom one', () => {
    let wins = 0;
    for (let m = 0; m < 6; m++) {
      const swap = (m & 1) === 1;
      const hi = rivalLevelIndex(Persona.READER, 3);
      const lo = rivalLevelIndex(Persona.READER, 0);
      const f = playMatch({ seed: 77 + m, stage: m & 1, fighters: [3, 3], levels: swap ? [lo, hi] : [hi, lo] });
      if (f.winner === (swap ? 1 : 0)) wins++;
    }
    expect(wins).toBeGreaterThanOrEqual(5);
  });

  it('every rival has its own lines, and only the mirror plays the player\'s fighter', () => {
    const lines = RIVALS.flatMap((r) => [r.intro, r.gloat, r.concede]);
    expect(new Set(lines).size).toBe(lines.length);
    expect(RIVALS.filter((r) => r.fighter < 0).map((_, i) => i)).toHaveLength(1);
    expect(RIVALS[MIRROR]!.fighter).toBe(-1);
  });
});

describe('the ladder', () => {
  it('is the three other fighters in a seeded order, then the mirror; strength rises rung by rung', () => {
    for (let pick = 0; pick < 4; pick++) {
      const run = newRun(pick, 1234);
      expect(run.order[RUNGS - 1]).toBe(MIRROR);
      const fighters = run.order.slice(0, 3).map((i) => RIVALS[i]!.fighter);
      expect(new Set(fighters).size).toBe(3);
      expect(fighters).not.toContain(pick);
      expect(newRun(pick, 1234).order).toEqual(run.order);
      for (let rung = 0; rung < RUNGS; rung++) {
        run.rung = rung;
        const match = matchOf(run);
        expect(match.levels[1]).toBe(rivalLevelIndex(RIVALS[run.order[rung]!]!.persona, tierOf(rung)));
        expect(match.fighters[0]).toBe(pick);
      }
      run.rung = RUNGS - 1;
      expect(matchOf(run).fighters[1]).toBe(pick);
    }
    const orders = new Set(Array.from({ length: 12 }, (_, seed) => newRun(0, seed).order.join()));
    expect(orders.size).toBeGreaterThan(2);
  });

  it('saves and loads to the same run, and refuses what it did not write', () => {
    const run = newRun(2, 99);
    run.phase = Phase.LOST;
    run.rung = 2;
    run.score = 4321;
    run.continues = 3;
    run.shownAt = 777;
    const bytes = saveRun(run);
    expect(loadRun(bytes)).toEqual(run);
    const bad = bytes.slice();
    bad[1] = 99;
    expect(() => loadRun(bad)).toThrow(RangeError);
    expect(() => loadRun(bytes.subarray(1))).toThrow(RangeError);
  });
});

// ─── Through the module ──────────────────────────────────────────────────────────────────────────

/** A game opened on the Arcade, seat 0 at 100 × 30 with key releases and a mouse. */
function arcade(seed = 21): BrawlState {
  const s = initBrawl(seed, { options: { start: 'arcade' } });
  stepWith(s, cmd(Cmd.CAPS, 3));
  stepWith(s, cmd(Cmd.VIEW, 100 | (30 << 12)));
  return s;
}

/** Steps through the result lock with nothing pressed. */
function waitLock(s: BrawlState): void {
  for (let i = 0; i < RESULT_LOCK + 1; i++) stepWith(s);
}

/** Plays the fight on screen to its end with a Hard bot's hands in the player's seat. */
function fightItOut(s: BrawlState): void {
  (s.fight.level as unknown as number[])[0] = 2;
  for (let i = 0; i < 40_000 && s.screen === Screen.FIGHT; i++) stepWith(s, brawlBot(s, 0), brawlBot(s, 1));
  expect(s.screen).toBe(Screen.MODE);
}

/** From the ladder to the end of the run: fight, and after a loss try again. Returns the fights fought. */
function climb(s: BrawlState, stopAtRung = RUNGS): number {
  let fights = 0;
  for (let guard = 0; guard < 40; guard++) {
    const run = runOf(s)!;
    if (run.phase === Phase.CLEAR || run.rung >= stopAtRung) return fights;
    expect(run.phase === Phase.LADDER || run.phase === Phase.WON || run.phase === Phase.LOST).toBe(true);
    if (run.phase === Phase.WON) {
      stepWith(s, cmd(Cmd.CONFIRM));
      expect(runOf(s)!.phase).toBe(Phase.LADDER);
    }
    // Fight! (on the ladder) or Try again (after a loss) is the first button.
    stepWith(s, cmd(Cmd.CONFIRM));
    expect(s.screen).toBe(Screen.FIGHT);
    fights++;
    fightItOut(s);
    waitLock(s);
  }
  throw new Error('the run never ended');
}

describe('an Arcade run through the module', () => {
  it('opens on its own select screen; the first Enter starts the run on the ladder', () => {
    const s = arcade();
    expect(s.screen).toBe(Screen.MODE);
    expect(runOf(s)!.phase).toBe(Phase.SELECT);
    stepWith(s, cmd(Cmd.NAV, 3));
    expect(runOf(s)!.pick).toBe(1);
    stepWith(s, cmd(Cmd.CONFIRM));
    const run = runOf(s)!;
    expect(run.phase).toBe(Phase.LADDER);
    expect(run.pick).toBe(1);
    expect(run.order.slice(0, 3).map((i) => RIVALS[i]!.fighter)).not.toContain(1);
  });

  it('plays from the first fight to the end of the ladder; saved mid-run and continued, it ends the same', () => {
    const s = arcade();
    stepWith(s, cmd(Cmd.CONFIRM));
    const fightsBefore = climb(s, 2);
    expect(runOf(s)!.rung).toBe(2);
    // Saved on the screen between fights (the Continue shelf), and continued from the save.
    const save = serializeBrawl(s);
    expect(save).not.toBeNull();
    const back = deserializeBrawl(JSON.parse(JSON.stringify(save)));
    expect(back.screen).toBe(Screen.MODE);
    expect(runOf(back)).toEqual(runOf(s));
    const fightsAfter = climb(s);
    climb(back);
    // Events not yet drained are no part of the run (a save starts with none).
    s.pending.length = 0;
    back.pending.length = 0;
    expect(hashBrawl(back)).toBe(hashBrawl(s));
    const run = runOf(s)!;
    expect(run.phase).toBe(Phase.CLEAR);
    expect(run.rung).toBe(RUNGS);
    expect(run.score).toBeGreaterThan(RUNGS * 1000);
    expect(fightsBefore + fightsAfter).toBeGreaterThanOrEqual(RUNGS);
    // The run's matches were the ladder's: the last one was the mirror.
    expect(s.fight.who[1]).toBe(run.pick);
    // A cleared run is not kept on the Continue shelf.
    expect(serializeBrawl(s)).toBeNull();
    stepWith(s, cmd(Cmd.CONFIRM));
    expect(runOf(s)!.phase).toBe(Phase.SELECT);
  });

  it('a save in the middle of a fight comes back paused, and the run with it', () => {
    const s = arcade();
    stepWith(s, cmd(Cmd.CONFIRM));
    stepWith(s, cmd(Cmd.CONFIRM));
    for (let i = 0; i < 300; i++) stepWith(s, brawlBot(s, 0), brawlBot(s, 1));
    const back = deserializeBrawl(JSON.parse(JSON.stringify(serializeBrawl(s))));
    expect(back.screen).toBe(Screen.FIGHT);
    expect(back.paused).toBe(1);
    expect(runOf(back)).toEqual(runOf(s));
  });

  it('a result screen ignores presses at first, so a mash at the knockout cannot skip it', () => {
    const s = arcade();
    stepWith(s, cmd(Cmd.CONFIRM));
    stepWith(s, cmd(Cmd.CONFIRM));
    fightItOut(s);
    const phase = runOf(s)!.phase;
    expect(phase === Phase.WON || phase === Phase.LOST).toBe(true);
    stepWith(s, cmd(Cmd.CONFIRM));
    expect(runOf(s)!.phase).toBe(phase);
    expect(s.screen).toBe(Screen.MODE);
    waitLock(s);
    stepWith(s, cmd(Cmd.CONFIRM));
    expect(phase === Phase.WON ? runOf(s)!.phase : s.screen).toBe(phase === Phase.WON ? Phase.LADDER : Screen.FIGHT);
  });

  it('a walk key held into the end of a fight, or a stray click, does not move the choice to Give up', () => {
    const s = arcade();
    stepWith(s, cmd(Cmd.CONFIRM));
    stepWith(s, cmd(Cmd.CONFIRM));
    for (let i = 0; i < 40_000 && s.screen === Screen.FIGHT; i++) stepWith(s, 0, brawlBot(s, 1));
    const run = runOf(s)!;
    expect(run.phase).toBe(Phase.LOST);
    const giveUp = arcadeLayout(s.viewW[0]!, s.viewH[0]!, Phase.LOST).buttons[1]!;
    stepWith(s, cmd(Cmd.CLICK, packXY(giveUp.x + 1, giveUp.y)));
    expect(run.at).toBe(0);
    stepWith(s, cmd(Cmd.NAV, 3));
    expect(run.at).toBe(0);
    waitLock(s);
    stepWith(s, cmd(Cmd.CONFIRM));
    expect(s.screen).toBe(Screen.FIGHT);
  });

  it('a loss offers Try again (a continue) and Give up (the run is over)', () => {
    const s = arcade();
    stepWith(s, cmd(Cmd.CONFIRM));
    const run = runOf(s)!;
    // Force a loss: the rival's hands in both seats would be a coin toss, so let the player stand still.
    stepWith(s, cmd(Cmd.CONFIRM));
    for (let i = 0; i < 40_000 && s.screen === Screen.FIGHT; i++) stepWith(s, 0, brawlBot(s, 1));
    expect(run.phase).toBe(Phase.LOST);
    expect(buttonsOf(Phase.LOST).map(([a]) => a)).toEqual([Act.RETRY, Act.GIVE_UP]);
    waitLock(s);
    stepWith(s, cmd(Cmd.NAV, 3));
    stepWith(s, cmd(Cmd.CONFIRM));
    expect(run.phase).toBe(Phase.OVER);
    expect(serializeBrawl(s)).toBeNull();
    stepWith(s, cmd(Cmd.NAV, 3));
    stepWith(s, cmd(Cmd.CONFIRM));
    expect(s.screen).toBe(Screen.MENU);
  });

  it('everything by mouse: a fighter card, Start, Fight!, and the pause card\'s Leave goes back to the ladder', () => {
    const s = arcade();
    const sel = arcadeLayout(100, 30, Phase.SELECT);
    const mid = (spot: { x: number; y: number; w: number; h: number }): number => packXY(spot.x + (spot.w >> 1), spot.y + (spot.h >> 1));
    stepWith(s, cmd(Cmd.HOVER, mid(sel.cards[2]!)));
    expect(s.hover[0]).toBe(ArcadeHot.CARD + 2);
    stepWith(s, cmd(Cmd.CLICK, mid(sel.cards[2]!)));
    expect(runOf(s)!.pick).toBe(2);
    stepWith(s, cmd(Cmd.CLICK, mid(sel.buttons[0]!)));
    expect(runOf(s)!.phase).toBe(Phase.LADDER);
    const ladder = arcadeLayout(100, 30, Phase.LADDER);
    stepWith(s, cmd(Cmd.CLICK, mid(ladder.buttons[0]!)));
    expect(s.screen).toBe(Screen.FIGHT);
    stepWith(s, cmd(Cmd.PAUSE));
    for (let i = 0; i < 3; i++) stepWith(s, cmd(Cmd.NAV, 1));
    stepWith(s, cmd(Cmd.CONFIRM));
    expect(s.screen).toBe(Screen.MODE);
    expect(runOf(s)!.phase).toBe(Phase.LADDER);
    expect(runOf(s)!.rung).toBe(0);
    // Mode menu, and back into the Arcade: the run is picked up where it was.
    stepWith(s, cmd(Cmd.CLICK, mid(ladder.buttons[1]!)));
    expect(s.screen).toBe(Screen.MENU);
    stepWith(s, cmd(Cmd.CONFIRM));
    expect(s.screen).toBe(Screen.MODE);
    expect(runOf(s)!.phase).toBe(Phase.LADDER);
  });

  it('snapshot and restore return the identical state on every Arcade screen', () => {
    const s = arcade();
    const check = (): void => {
      const bytes = snapshotBrawl(s);
      expect(snapshotBrawl(restoreBrawl(bytes))).toEqual(bytes);
    };
    check();
    stepWith(s, cmd(Cmd.CONFIRM));
    check();
    stepWith(s, cmd(Cmd.CONFIRM));
    for (let i = 0; i < 200; i++) stepWith(s, brawlBot(s, 0), brawlBot(s, 1));
    check();
    fightItOut(s);
    check();
    // A Versus state that never touched the Arcade keeps its version-1 bytes.
    const plain = initBrawl(5, { options: { start: 'fight' } });
    expect(snapshotBrawl(plain)[1]).toBe(1);
    expect(snapshotBrawl(s)[1]).toBe(2);
  });
});
