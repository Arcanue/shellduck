/**
 * Determinism: the simulation is a pure function of its state and two bytes of buttons.
 *
 * - The sync self-test: for 10,000 frames every frame is saved, restored into a second fight and
 *   simulated there too, and the two hashes are compared; every eighth frame an eight-frame-old save
 *   is restored and re-simulated with the recorded buttons, the way a rollback does it.
 * - Saves: a fixed length, equal bytes for equal states, and nothing but a real save loads.
 * - No float and no clock: every number in the state is an integer after a long fight, and the
 *   source of the simulation holds no float arithmetic, no random source and no clock.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { botButtons } from './bot.js';
import { FIGHT_BYTES, cloneFight, hashFight, loadFight, saveFight } from './codec.js';
import { BOT_LEVEL_SLOTS, Phase, St } from './data.js';
import { FIGHTERS } from './fighters.js';
import { fightOver, stepFight } from './sim.js';
import { newFight, type Fight } from './state.js';
import { lab } from './test-lab.js';

/** A small seeded generator for the tests' button mashing (not the game's). */
function masher(seed: number): () => number {
  let s = seed >>> 0;
  let held = 0;
  let left = 0;
  return () => {
    if (left-- <= 0) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      // Mostly a direction or nothing, sometimes buttons, held for 1 to 8 frames.
      const kind = (s >>> 8) & 7;
      held = kind < 3 ? (s >>> 16) & 0x0f : kind < 6 ? (s >>> 16) & 0xff : 0;
      left = (s >>> 28) & 7;
    }
    return held;
  };
}

describe('sync self-test', () => {
  it('10,000 frames: each one saved, restored and simulated again gives the same hash', () => {
    const mash0 = masher(7);
    const mash1 = masher(1234567);
    let frames = 0;
    let fights = 0;
    let hits = 0;
    const DISTANCE = 8;
    while (frames < 10_000) {
      // A new fight whenever one ends: every pairing and both stages get their turn.
      const f = newFight({ seed: 100 + fights, stage: fights & 1, fighters: [fights % 4, (fights * 3 + 1) % 4], levels: [fights % 3, 2] });
      fights++;
      const ring: Uint8Array[] = [];
      const buttons: [number, number][] = [];
      while (!fightOver(f) && frames < 10_000) {
        // Seat 0 mashes; seat 1 is mashed on even fights and played by its bot on odd ones.
        const b0 = mash0();
        const b1 = (fights & 1) === 0 ? botButtons(f, 1) : mash1();
        const saved = saveFight(f);
        expect(saved).toHaveLength(FIGHT_BYTES);
        const twin = loadFight(saved);
        stepFight(f, b0, b1);
        stepFight(twin, b0, b1);
        const hash = hashFight(f);
        if (hashFight(twin) !== hash) throw new Error(`frame ${frames}: the restored fight diverged`);
        expect(twin.ev).toEqual(f.ev);
        hits += f.p[0].hitsLanded + f.p[1].hitsLanded > 0 ? 1 : 0;
        // The rollback: an old save, the recorded buttons, the same present.
        ring.push(saved);
        buttons.push([b0, b1]);
        if (ring.length > DISTANCE) ring.shift();
        if (buttons.length > DISTANCE) buttons.shift();
        if (frames % DISTANCE === 0 && ring.length === DISTANCE) {
          const past = loadFight(ring[0]!);
          for (const [p0, p1] of buttons) stepFight(past, p0, p1);
          if (hashFight(past) !== hash) throw new Error(`frame ${frames}: the rollback diverged`);
        }
        frames++;
      }
    }
    expect(frames).toBe(10_000);
    // It was a fight, not two fighters standing: several matches, with hits in them.
    expect(fights).toBeGreaterThan(1);
    expect(hits).toBeGreaterThan(1000);
  });

  it('two runs of the same fight are the same fight, and another seed is another', () => {
    const run = (seed: number): number[] => {
      const f = newFight({ seed, stage: 0, fighters: [0, 1], levels: [2, 1] });
      const hashes: number[] = [];
      for (let i = 0; i < 3000 && !fightOver(f); i++) {
        stepFight(f, botButtons(f, 0), botButtons(f, 1));
        if (i % 100 === 0) hashes.push(hashFight(f));
      }
      return hashes;
    };
    expect(run(5)).toEqual(run(5));
    expect(run(5)).not.toEqual(run(6));
  });
});

describe('save, load, hash', () => {
  it('a save has a fixed length, loads back to the same bytes and hash, and the copy is separate', () => {
    const f = lab('zip', 'mandy', { gap: 14, meter: true });
    for (let i = 0; i < 200; i++) stepFight(f, botButtons(f, 0), botButtons(f, 1));
    const bytes = saveFight(f);
    expect(bytes).toHaveLength(FIGHT_BYTES);
    expect(FIGHT_BYTES).toBeLessThan(4096);
    const g = loadFight(bytes);
    expect(saveFight(g)).toEqual(bytes);
    expect(hashFight(g)).toBe(hashFight(f));
    expect(g.who).toEqual(f.who);
    expect(g.stage).toBe(f.stage);
    expect(g.level).toEqual(f.level);
    stepFight(g, 16, 0);
    expect(hashFight(g)).not.toBe(hashFight(f));
    expect(saveFight(f)).toEqual(bytes);
    expect(hashFight(cloneFight(f))).toBe(hashFight(f));
  });

  it('refuses what is not a save: wrong length, wrong header, a field out of range', () => {
    const f = lab('quill', 'bruna');
    const bytes = saveFight(f);
    expect(() => loadFight(bytes.subarray(0, bytes.length - 1))).toThrow(RangeError);
    expect(() => loadFight(new Uint8Array(0))).toThrow(RangeError);
    expect(() => loadFight(new Uint8Array(FIGHT_BYTES))).toThrow(RangeError);
    const edit = (at: number, value: number): Uint8Array => {
      const copy = bytes.slice();
      copy[at] = value;
      return copy;
    };
    expect(() => loadFight(edit(0, 0))).toThrow(RangeError);
    expect(() => loadFight(edit(1, 99))).toThrow(RangeError);
    // Setup bytes: stage, fighters, levels.
    expect(() => loadFight(edit(2, 2))).toThrow(RangeError);
    expect(() => loadFight(edit(3, FIGHTERS.length))).toThrow(RangeError);
    expect(() => loadFight(edit(6, BOT_LEVEL_SLOTS))).toThrow(RangeError);
    // The phase is the second synced field (4 bytes each): 9 is no phase.
    expect(() => loadFight(edit(7 + 4, 9))).toThrow(RangeError);
    // An attack with no move, a shot from a move that has none.
    const g = cloneFight(f);
    g.p[0].st = St.ATTACK;
    g.p[0].slot = -1;
    expect(() => loadFight(saveFight(g))).toThrow(RangeError);
    const h = cloneFight(f);
    h.shot[1].live = 1;
    h.shot[1].slot = 0;
    expect(() => loadFight(saveFight(h))).toThrow(RangeError);
  });

  it('any corrupted save either is refused or still steps without failing', () => {
    const f = lab('quill', 'zip', { gap: 12, meter: true });
    for (let i = 0; i < 90; i++) stepFight(f, botButtons(f, 0), botButtons(f, 1));
    const bytes = saveFight(f);
    let s = 99;
    const next = (): number => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) >>> 8;
    let loaded = 0;
    let refused = 0;
    for (let round = 0; round < 1500; round++) {
      const copy = bytes.slice();
      const edits = 1 + (next() % 3);
      for (let i = 0; i < edits; i++) copy[next() % copy.length] = next() & 255;
      let g: Fight;
      try {
        g = loadFight(copy);
      } catch (error) {
        expect(error).toBeInstanceOf(RangeError);
        refused++;
        continue;
      }
      loaded++;
      for (let i = 0; i < 40; i++) stepFight(g, next() & 255, botButtons(g, 1));
      expect(loadFight(saveFight(g)).frame).toBe(g.frame);
    }
    expect(loaded).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(100);
  });
});

describe('integers only, no clock', () => {
  it('every number in the state is an integer after a long fight', () => {
    const f = newFight({ seed: 77, stage: 1, fighters: [3, 1], levels: [2, 2] });
    const mash = masher(42);
    const check = (value: unknown, path: string): void => {
      if (typeof value === 'number') {
        if (!Number.isInteger(value) || Object.is(value, -0)) throw new Error(`${path} is ${Object.is(value, -0) ? '-0' : value}`);
      } else if (ArrayBuffer.isView(value) || Array.isArray(value)) {
        Array.from(value as unknown as ArrayLike<unknown>).forEach((v, i) => check(v, `${path}[${i}]`));
      } else if (value !== null && typeof value === 'object') {
        for (const [key, v] of Object.entries(value)) check(v, `${path}.${key}`);
      }
    };
    for (let i = 0; i < 6000; i++) {
      stepFight(f, i < 3000 ? mash() : botButtons(f, 0), botButtons(f, 1));
      check(f, 'fight');
      if (f.phase === Phase.MATCH_END && i > 5000) break;
    }
  });

  it('the simulation source has no float arithmetic, no random source and no clock', () => {
    // The fight, and everything else a step runs: the screens around it, the menus' layout, the preview's script.
    const files = ['data.ts', 'fighters.ts', 'state.ts', 'sim.ts', 'codec.ts', 'bot.ts', 'module-state.ts', 'modes.ts', 'layout.ts', 'demo-script.ts'];
    const banned: (readonly [RegExp, string])[] = [
      [/Math\.random/, 'Math.random'],
      [/\bDate\b/, 'Date'],
      [/\bperformance\b/, 'performance'],
      [/\bsetTimeout\b|\bsetInterval\b|\bprocess\b|\bhrtime\b/, 'a timer or the process'],
      [/Math\.(floor|ceil|round|sqrt|cbrt|sin|cos|tan|asin|acos|atan|atan2|pow|exp|log|log2|log10|hypot|fround|PI|E|SQRT2)\b/, 'float maths'],
      [/\bparseFloat\b|\btoFixed\b|\bNumber\(|\bFloat(32|64)Array\b/, 'a float conversion'],
      [/\d\.\d/, 'a float literal'],
      [/\*\*/, 'a power'],
    ];
    for (const name of files) {
      const source = readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');
      // Comments and strings say what they like.
      const code = source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '')
        .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
        .replace(/`(?:[^`\\]|\\.)*`/g, '``');
      code.split('\n').forEach((line, i) => {
        for (const [pattern, what] of banned) {
          if (pattern.test(line)) throw new Error(`${name}:${i + 1} uses ${what}: ${line.trim()}`);
        }
        // A division is only ever an integer division: inside Math.trunc.
        if (line.includes('/') && !line.includes('Math.trunc(')) throw new Error(`${name}:${i + 1} divides outside Math.trunc: ${line.trim()}`);
      });
    }
  });
});
