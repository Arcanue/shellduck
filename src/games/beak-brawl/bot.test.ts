/**
 * The Versus bot: what it may know, how fast it answers, what it does with the frame data and its
 * habit counters, and the two tournaments (the three levels differ; no fighter is dominated).
 */

import { describe, expect, it } from 'vitest';
import { BOT_LEVELS, botButtons } from './bot.js';
import { cloneFight } from './codec.js';
import { B_BRACE, B_DOWN, B_HEAVY, B_LEFT, B_LIGHT, B_RIGHT, B_SPECIAL, B_UP, Phase, Slot, St } from './data.js';
import { FIGHTERS } from './fighters.js';
import { fightOver, stepFight } from './sim.js';
import { AntiAir, Ev, Wake, newFight, type Fight } from './state.js';
import { lab, settle } from './test-lab.js';
import { formatWinTable, levelDuel, playMatch, roundRobin } from './tournament.js';

/** Everything about seat 1's own fighter and shot: what its bot may look at in real time. */
function own(f: Fight): string {
  return JSON.stringify([f.p[1], f.shot[1]]);
}

/** Buttons a person could press on one frame, for the "what if the opponent did this" branches. */
const BRANCHES = [B_UP, B_UP | B_RIGHT, B_LEFT, B_RIGHT, B_LIGHT, B_HEAVY, B_HEAVY | B_DOWN, B_LIGHT | B_HEAVY, B_SPECIAL, B_SPECIAL | B_RIGHT, B_SPECIAL | B_DOWN, B_BRACE, B_SPECIAL | B_BRACE, B_SPECIAL | B_HEAVY];

/**
 * From a moment in a match, lets seat 0 press `buttons` for one frame instead of nothing and
 * returns how many frames later seat 1's bot first presses anything different, or 0 when it never
 * does before the difference reaches its own fighter (a hit, a push, a freeze).
 */
function answerAfter(at: Fight, buttons: number, frames: number): number {
  const calm = cloneFight(at);
  const stirred = cloneFight(at);
  for (let j = 1; j <= frames; j++) {
    const b1 = botButtons(calm, 1);
    // Up to here both bots pressed the same, or the loop would have ended.
    stepFight(calm, 0, b1);
    stepFight(stirred, j === 1 ? buttons : 0, b1);
    if (own(calm) !== own(stirred)) return 0;
    if (botButtons(calm, 1) !== botButtons(stirred, 1)) return j;
  }
  return 0;
}

describe('the bot sees nothing before it has happened, and then only after its reaction time', () => {
  it.each([
    [0, 24],
    [1, 15],
    [2, 9],
  ] as const)('level %i answers no sooner than %i frames after the opponent acts, and exactly then at its quickest', (level, react) => {
    expect(BOT_LEVELS[level]!.react).toBe(react);
    let quickest = 999;
    let answers = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const f = newFight({ seed: seed * 31, stage: seed & 1, fighters: [seed % 4, (seed + 1) % 4], levels: [2, level] });
      // Moments all through a bot match, with meter for both so every branch is possible.
      for (let i = 0; i < 2400 && !fightOver(f); i++) {
        stepFight(f, botButtons(f, 0), botButtons(f, 1));
        if (i % 37 !== 0 || f.phase !== Phase.FIGHT) continue;
        const at = cloneFight(f);
        at.p[0].meter = 3000;
        for (const buttons of BRANCHES) {
          const after = answerAfter(at, buttons, react + 12);
          if (after === 0) continue;
          answers++;
          // The press takes effect on frame 1; a different answer is pressed on frame `after` + 1.
          if (after < react) throw new Error(`seed ${seed} frame ${f.frame}: answered buttons ${buttons} after ${after} frames, quicker than ${react}`);
          quickest = Math.min(quickest, after);
        }
      }
    }
    expect(answers).toBeGreaterThan(50);
    expect(quickest).toBe(react);
  });

  it('its buttons are one byte a person could press', () => {
    for (let seed = 1; seed <= 4; seed++) {
      playMatch({ seed, stage: seed & 1, fighters: [seed % 4, (seed + 2) % 4], levels: [seed % 3, 2] }, (f) => {
        for (let p = 0; p < 2; p++) {
          const b = botButtons(f, p);
          expect(Number.isInteger(b) && b >= 0 && b <= 255).toBe(true);
          expect((b & (B_LEFT | B_RIGHT)) === (B_LEFT | B_RIGHT)).toBe(false);
        }
      });
    }
  });

  it('is its own seeded stream: a match is the same every time and different for another seed', () => {
    const sum = (seed: number): number[] => {
      const f = playMatch({ seed, stage: 0, fighters: [0, 2], levels: [2, 2] });
      return [f.frame, f.winner, f.p[0].damageDealt, f.p[1].damageDealt, f.p[0].hitsLanded, f.p[1].hitsLanded];
    };
    expect(sum(11)).toEqual(sum(11));
    expect(sum(11)).not.toEqual(sum(12));
  });
});

describe('the bot reads the frame data', () => {
  /**
   * Seat 0 sweeps the air well out of reach (11 startup, 4 active, 20 recovery) and Braces the moment
   * it has recovered. How many of 60 seeded tries the bot in seat 1 hits it before that.
   */
  function whiffPunishes(level: number): number {
    let landed = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const f = lab('quill', 'quill', { gap: 28, levels: [0, level], seed });
      // The bot is resting, so what happens next is its answer and not something it was doing anyway.
      settle(f, 60);
      for (let i = 0; i < 60; i++) stepFight(f, i === 0 ? B_HEAVY | B_DOWN : i > 35 ? B_BRACE : 0, botButtons(f, 1));
      if (f.p[1].hitsLanded > 0) landed++;
    }
    return landed;
  }

  it('a whiffed sweep is punished by Hard nearly always, by Normal about half the time, by Easy never in time', () => {
    const hard = whiffPunishes(2);
    const normal = whiffPunishes(1);
    const easy = whiffPunishes(0);
    expect(hard).toBeGreaterThanOrEqual(45);
    expect(normal).toBeGreaterThanOrEqual(20);
    expect(hard).toBeGreaterThan(normal + 8);
    expect(easy).toBeLessThan(8);
  });

  it('Hard guards a slow special on reaction far more often than Easy can', () => {
    const guarded = (level: number): number => {
      let count = 0;
      for (let seed = 1; seed <= 60; seed++) {
        // Bruna's Belly Bounce from mid range: 16 frames of startup, armour, a long way to travel.
        const f = lab('bruna', 'quill', { gap: 28, levels: [0, level], seed });
        settle(f, 60);
        stepFight(f, B_SPECIAL, botButtons(f, 1));
        for (let i = 0; i < 40; i++) {
          stepFight(f, 0, botButtons(f, 1));
          if (f.ev.some((e) => (e & 255) === Ev.GUARD || (e & 255) === Ev.PERFECT)) {
            count++;
            break;
          }
        }
      }
      return count;
    };
    const hard = guarded(2);
    const easy = guarded(0);
    expect(hard).toBeGreaterThanOrEqual(40);
    expect(easy).toBeLessThan(hard - 15);
  });

  it('it throws an opponent it sees Bracing: throw beats Brace', () => {
    let thrown = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const f = lab('quill', 'quill', { gap: 16, levels: [0, 2], seed });
      settle(f, 40);
      for (let i = 0; i < 90 && f.p[0].st !== St.THROWN; i++) stepFight(f, B_BRACE, botButtons(f, 1));
      if (f.p[0].st === St.THROWN) thrown++;
    }
    expect(thrown).toBeGreaterThanOrEqual(30);
  });
});

describe('the habit learner', () => {
  it('counts what the opponent does on getting up and how its own jump-ins end', () => {
    // Seat 0 always Braces on the way up; seat 1 is the Hard bot.
    const f = newFight({ seed: 5, stage: 0, fighters: [0, 0], levels: [0, 2] });
    for (let i = 0; i < 9000 && !fightOver(f); i++) {
      const me = f.p[0];
      // Pressed as it gets up, held while it guards.
      stepFight(f, (me.st === St.GETUP && me.stun <= 2) || me.st === St.GUARD ? B_BRACE : 0, botButtons(f, 1));
    }
    const brain = f.brain[1];
    expect(brain.wake[Wake.BRACE]!).toBeGreaterThanOrEqual(2);
    expect(brain.wake[Wake.BRACE]!).toBeGreaterThan(brain.wake[Wake.STRIKE]! + brain.wake[Wake.JUMP]! + brain.wake[Wake.SPECIAL]!);
    // Its jump-ins landed on a fighter that never answered them.
    expect(brain.air[AntiAir.HIT_IT]!).toBe(0);
  });

  /** What the Hard bot (seat 1) does in the two seconds after it sees seat 0 knocked down beside it. */
  function okiMoves(prepare: (f: Fight) => void): { throws: number; strikes: number; braces: number } {
    const result = { throws: 0, strikes: 0, braces: 0 };
    for (let seed = 1; seed <= 80; seed++) {
      const f = lab('quill', 'quill', { gap: 14, levels: [0, 2], seed });
      settle(f);
      prepare(f);
      f.p[0].st = St.KNOCKDOWN;
      f.p[0].stun = 34;
      f.p[0].t = 0;
      let braced = false;
      for (let i = 0; i < 70; i++) {
        stepFight(f, 0, botButtons(f, 1));
        for (const e of f.ev) {
          if ((e & 255) !== Ev.SWING || ((e >> 8) & 255) !== 1) continue;
          if (e >> 16 === Slot.TH) result.throws++;
          else result.strikes++;
        }
        if (f.p[1].st === St.GUARD && !braced) {
          braced = true;
          result.braces++;
        }
      }
    }
    return result;
  }

  it('against an opponent that Braces on wake-up it throws more; against one that reversals it baits more', () => {
    const fresh = okiMoves(() => undefined);
    const bracer = okiMoves((f) => (f.brain[1].wake[Wake.BRACE] = 12));
    const reverser = okiMoves((f) => (f.brain[1].wake[Wake.SPECIAL] = 12));
    expect(bracer.throws).toBeGreaterThan(fresh.throws + 10);
    expect(reverser.braces).toBeGreaterThan(fresh.braces + 10);
    expect(reverser.throws).toBeLessThan(bracer.throws);
  });

  it('it jumps in less at an opponent that keeps hitting it out of the air', () => {
    const jumps = (hitOut: number): number => {
      let count = 0;
      for (let seed = 1; seed <= 24; seed++) {
        const f = lab('quill', 'quill', { gap: 30, levels: [2, 0], seed });
        f.brain[0].air[AntiAir.HIT_IT] = hitOut;
        for (let i = 0; i < 1200; i++) {
          // The opponent keeps out of it by walking back; only the bot's choice to jump is counted.
          stepFight(f, botButtons(f, 0), i % 40 < 12 ? B_RIGHT : 0);
          if (f.ev.some((e) => (e & 255) === Ev.JUMP && ((e >> 8) & 255) === 0)) count++;
        }
      }
      return count;
    };
    const bold = jumps(0);
    const wary = jumps(10);
    expect(bold).toBeGreaterThan(10);
    expect(wary * 2).toBeLessThan(bold);
  });
});

describe('seeded tournaments', () => {
  it('Hard beats Normal beats Easy', () => {
    const hardNormal = levelDuel(2, 1, 2, 77);
    const normalEasy = levelDuel(1, 0, 2, 77);
    const hardEasy = levelDuel(2, 0, 2, 77);
    // 32 matches each: every pairing, both seats.
    for (const duel of [hardNormal, normalEasy, hardEasy]) {
      expect(duel.high + duel.low + duel.drawn).toBe(32);
      expect(duel.high).toBeGreaterThanOrEqual(24);
    }
    expect(hardEasy.high).toBeGreaterThanOrEqual(hardNormal.high);
  });

  it.each([
    [2, 'hard'],
    [1, 'normal'],
  ] as const)('no fighter is dominated at level %i (%s)', (level, _name) => {
    // Every ordered pair meets 8 times: 16 matches a pairing, 48 a fighter.
    const table = roundRobin(level, 8, 2026);
    const text = formatWinTable(table);
    for (let a = 0; a < FIGHTERS.length; a++) {
      expect(table.share[a], text).toBeGreaterThanOrEqual(30);
      expect(table.share[a], text).toBeLessThanOrEqual(70);
      for (let b = 0; b < FIGHTERS.length; b++) {
        if (a !== b) expect(table.wins[a]![b]!, `${FIGHTERS[a]!.name} against ${FIGHTERS[b]!.name}\n${text}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('balance at Hard is measured, not loose: 100 matches a pairing, shares 40-60%, no pairing worse than 70/30', () => {
    // The band of scripts/gate/fighter-sim.mts at the level closest to good play. Fewer matches are
    // noise (40 a pairing swing by about 8 points), so this runs enough to mean something.
    const table = roundRobin(2, 50, 4244);
    const text = formatWinTable(table);
    for (let a = 0; a < FIGHTERS.length; a++) {
      expect(table.share[a], text).toBeGreaterThanOrEqual(40);
      expect(table.share[a], text).toBeLessThanOrEqual(60);
      for (let b = a + 1; b < FIGHTERS.length; b++) {
        const decided = table.wins[a]![b]! + table.wins[b]![a]!;
        expect(Math.max(table.wins[a]![b]!, table.wins[b]![a]!) / decided, `${FIGHTERS[a]!.name} against ${FIGHTERS[b]!.name}\n${text}`).toBeLessThanOrEqual(0.7);
      }
    }
    // Six hundred matches: about five seconds alone, more beside other test files.
  }, 60_000);
});
