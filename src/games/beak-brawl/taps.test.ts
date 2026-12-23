/**
 * A terminal with no key releases (Terminal.app, the taps scheme) can win. A plain player is
 * scripted through the taps scheme exactly as the keyboard drives it: one key at a time at a human
 * pace (a tap every 200 ms), seeing only where the foe stands, never bracing. Walk toward the foe,
 * then strike, strike, heavy, throw, strike, special. Against Easy that wins nearly every match with
 * every fighter; Hard still beats it most of the time, so the levels mean something without releases.
 */

import { describe, expect, it } from 'vitest';
import { botButtons } from './bot.js';
import { PAD_BITS, TAPS_SCHEME, newPadMemo, type PadKey, type PadRead } from './controls.js';
import { SUB } from './data.js';
import { FIGHTERS } from './fighters.js';
import { fightOver, stepFight } from './sim.js';
import { newFight, type Fight } from './state.js';
import { MATCH_FRAME_LIMIT } from './tournament.js';

/** Frames between two taps: 12 frames at 60 Hz is 200 ms, slower than a player mashes. */
const TAP_GAP = 12;
const STRIKES: readonly PadKey[] = Object.freeze(['light', 'light', 'heavy', 'throw', 'light', 'special']);

function tapper(): (f: Fight) => number {
  const memo = newPadMemo();
  let taps = 0;
  return (f) => {
    let key: PadKey | undefined;
    if (f.frame % TAP_GAP === 0) {
      const me = f.p[0];
      const foe = f.p[1];
      const toward: PadKey = foe.x > me.x ? 'right' : 'left';
      taps++;
      if (Math.abs(foe.x - me.x) > 16 * SUB) key = memo.walk === PAD_BITS[toward] ? undefined : toward;
      else key = STRIKES[taps % STRIKES.length];
    }
    // No key is ever held: the terminal only reports presses.
    const read: PadRead = { held: () => false, pressed: (k) => k === key };
    return TAPS_SCHEME.sample(read, memo);
  };
}

function season(level: number): { won: number; lost: number; rounds: number; winsBy: number[] } {
  let won = 0;
  let lost = 0;
  let rounds = 0;
  const winsBy = FIGHTERS.map(() => 0);
  for (let a = 0; a < FIGHTERS.length; a++) {
    for (let b = 0; b < FIGHTERS.length; b++) {
      for (let r = 0; r < 2; r++) {
        const f = newFight({ seed: 5000 + a * 100 + b * 10 + r, stage: r & 1, fighters: [a, b], levels: [level, level] });
        const play = tapper();
        while (!fightOver(f) && f.frame < MATCH_FRAME_LIMIT) stepFight(f, play(f), botButtons(f, 1));
        rounds += f.p[0].wins;
        if (f.winner === 0) {
          won++;
          winsBy[a]!++;
        } else if (f.winner === 1) lost++;
      }
    }
  }
  return { won, lost, rounds, winsBy };
}

describe('winning without key releases (taps scheme)', () => {
  it('a plain tapper beats Easy with every fighter, and Hard is clearly harder', () => {
    const easy = season(0);
    const hard = season(2);
    // 32 matches each: every fighter against every foe, both stages.
    expect(easy.won, JSON.stringify(easy)).toBeGreaterThanOrEqual(28);
    for (const w of easy.winsBy) expect(w, JSON.stringify(easy)).toBeGreaterThanOrEqual(6);
    expect(hard.won, JSON.stringify(hard)).toBeLessThan(easy.won - 10);
    // Not hopeless at Hard either: it takes rounds.
    expect(hard.rounds, JSON.stringify(hard)).toBeGreaterThan(0);
  });
});
