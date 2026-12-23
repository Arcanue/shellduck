/**
 * Every sound the hub and the games can ask for, as synth patches (units/dsp.ts `Patch`): the hub's
 * cues, the shared game kit, and the engine games' own cues. No audio file ships: a cue is a few
 * numbers, rendered once when the engine starts.
 *
 * The two typed records below are exhaustive over the contract's `HubCueId` and `KitCueId`, so a cue
 * id added to the contract does not compile until it has a sound here.
 *
 * Loudness: UI ticks stay near −14 dBFS, game effects peak at or under −6 dBFS, alerts are the
 * loudest (`cues.test.ts` holds every patch to its band). Each cue also carries its rate limit
 * (`gapMs`: a second request sooner is dropped, which is also the de-duplication), the bus it plays
 * on, its priority when all sixteen voices are busy, and whether music ducks under it.
 */

import type { CueId, HubCueId, KitCueId } from '../engine/contracts/index.js';
import type { Patch, Tone } from './units/dsp.js';

/** One cue: its sound and how it may be played. */
export interface CueSpec {
  readonly patch: Patch;
  /** The mixer bus (alerts stay audible in the 'alerts' mode and have their own volume). */
  readonly bus: 'effects' | 'alerts';
  /** Least time between two plays, in ms. */
  readonly gapMs: number;
  /** 0 (a navigation tick) to 3 (an alert): who keeps a voice when all are busy. */
  readonly priority: 0 | 1 | 2 | 3;
  /** Music ducks while it sounds. */
  readonly duck?: boolean;
}

// Equal-tempered pitches of octave 4 (A4 = 440 Hz) as literals; other octaves are exact powers of two
// away, so the table is the same doubles on every machine.
const OCTAVE_4: Readonly<Record<string, number>> = {
  C: 261.6255653005986,
  'C#': 277.1826309768721,
  D: 293.6647679174076,
  'D#': 311.1269837220809,
  E: 329.6275569128699,
  F: 349.2282314330039,
  'F#': 369.9944227116344,
  G: 391.9954359817493,
  'G#': 415.3046975799451,
  A: 440,
  'A#': 466.1637615180899,
  B: 493.8833012561241,
};

/** The frequency of a note name such as `C5`, `F#4` or `A3`. */
export function hz(note: string): number {
  const m = /^([A-G]#?)(\d)$/.exec(note);
  const base = m !== null ? OCTAVE_4[m[1]!] : undefined;
  if (m === null || base === undefined) throw new Error(`not a note: ${note}`);
  let f = base;
  for (let o = Number(m[2]); o > 4; o--) f *= 2;
  for (let o = Number(m[2]); o < 4; o++) f /= 2;
  return f;
}

type ToneOptions = Partial<Omit<Tone, 'w' | 'f' | 'd'>>;

/** Notes one after another, `step` ms apart, each `d` ms long (an arpeggio, a fanfare). */
function run(w: Tone['w'], notes: readonly string[], step: number, d: number, options: ToneOptions = {}, at = 0): Tone[] {
  return notes.map((n, i) => ({ w, f: hz(n), d, t: at + i * step, ...options }));
}

const ui = (tones: readonly Tone[], gapMs = 50, gain = 1): CueSpec => ({ patch: { tones, gain }, bus: 'effects', gapMs, priority: 1 });
const tick = (tones: readonly Tone[], gapMs: number): CueSpec => ({ patch: { tones }, bus: 'effects', gapMs, priority: 0 });
const fx = (tones: readonly Tone[], gapMs: number, priority: 1 | 2 = 2, duck = false, gain = 1): CueSpec => ({ patch: { tones, gain }, bus: 'effects', gapMs, priority, ...(duck ? { duck: true } : {}) });
const alert = (tones: readonly Tone[], gapMs = 2000, gain = 1): CueSpec => ({ patch: { tones, gain }, bus: 'alerts', gapMs, priority: 3, duck: true });

/** The duck: a narrow pulse through two formants, falling in pitch. `lift` raises it (a happier duck). */
const quack = (at = 0, v = 0.5, lift = 0, d = 150): Tone => ({ w: 'quack', f: 430 + lift, f2: 300 + lift * 0.7, d, t: at, a: 6, r: 45, c: 1.4, v, vib: [28, 0.25] });

/** Hub and UI cues (contract `HubCueId`). */
export const HUB_CUES: Readonly<Record<HubCueId, CueSpec>> = Object.freeze({
  'nav.move': tick([{ w: 'tri', f: hz('G6'), f2: hz('E6'), d: 13, a: 1, r: 10, c: 1.5, v: 0.26 }], 40),
  'nav.page': tick([{ w: 'tri', f: hz('D6'), d: 14, a: 1, r: 10, c: 1.5, v: 0.24 }, { w: 'tri', f: hz('A5'), d: 16, t: 42, a: 1, r: 12, c: 1.5, v: 0.24 }], 70),
  'nav.category': tick([{ w: 'sine', f: hz('E6'), f2: hz('A6'), d: 24, a: 1, r: 14, c: 1, v: 0.26 }], 60),
  'nav.section': ui([{ w: 'sine', f: hz('C6'), d: 28, a: 1, r: 14, c: 1.5, v: 0.26 }, { w: 'sine', f: hz('G6'), d: 44, t: 38, a: 1, r: 30, c: 2, v: 0.26 }], 80),
  'ui.confirm': ui([
    { w: 'pulse', f: hz('E5'), d: 44, duty: 0.25, a: 1, r: 12, c: 1, v: 0.2, lp: 4200 },
    { w: 'pulse', f: hz('B5'), d: 72, t: 50, duty: 0.25, a: 1, r: 40, c: 2, v: 0.2, lp: 4200 },
    { w: 'sine', f: hz('B5'), d: 72, t: 50, a: 1, r: 40, c: 2, v: 0.14 },
  ]),
  'ui.back': ui([
    { w: 'pulse', f: hz('B5'), d: 40, duty: 0.25, a: 1, r: 12, c: 1, v: 0.17, lp: 3600 },
    { w: 'pulse', f: hz('E5'), d: 70, t: 46, duty: 0.25, a: 1, r: 40, c: 2, v: 0.17, lp: 3600 },
    { w: 'sine', f: hz('E5'), d: 70, t: 46, a: 1, r: 40, c: 2, v: 0.14 },
  ]),
  'ui.error': ui([
    { w: 'pulse', f: hz('F#3'), d: 70, a: 2, r: 14, v: 0.28, lp: 1700 },
    { w: 'pulse', f: hz('E3'), d: 90, t: 105, a: 2, r: 30, c: 1, v: 0.28, lp: 1700 },
  ], 120),
  'ui.favorite': ui([...run('sine', ['C6', 'E6', 'G6', 'C7'], 44, 60, { a: 1, r: 40, c: 2.5, v: 0.22 }), { w: 'tri', f: hz('C7'), d: 120, t: 132, a: 2, r: 80, c: 3, v: 0.08, vib: [9, 0.2] }], 120),
  'ui.unfavorite': ui(run('sine', ['G6', 'E6', 'C6'], 42, 56, { a: 1, r: 36, c: 2.5, v: 0.2 }), 120),
  'ui.toggle': ui([{ w: 'sine', f: 900, f2: 1500, d: 24, a: 1, r: 14, c: 1, v: 0.26 }, { w: 'noise', f: 48_000, d: 4, a: 0, r: 4, hp: 4000, v: 0.07 }]),
  'game.launch': fx(
    [quack(0, 0.46), ...run('pulse', ['C5', 'E5', 'G5', 'C6'], 46, 56, { duty: 0.25, a: 1, r: 30, c: 1.5, v: 0.2, lp: 5000 }, 170), { w: 'noise', f: 48_000, d: 260, t: 150, a: 60, r: 60, lp: 500, lp2: 6000, v: 0.09 }],
    400,
    2,
  ),
  'game.pause': ui([{ w: 'tri', f: hz('G5'), d: 60, a: 2, r: 20, c: 1, v: 0.3, lp: 2200 }, { w: 'tri', f: hz('C5'), d: 90, t: 70, a: 2, r: 50, c: 1.5, v: 0.3, lp: 2200 }], 150),
  'game.resume': ui([{ w: 'tri', f: hz('C5'), d: 56, a: 2, r: 20, c: 1, v: 0.3, lp: 3200 }, { w: 'tri', f: hz('G5'), d: 90, t: 64, a: 2, r: 50, c: 1.5, v: 0.3, lp: 3200 }], 150),
  'game.random': ui(
    [
      ...['E6', 'A5', 'D6', 'G5', 'C6'].map((n, i): Tone => ({ w: 'tri', f: hz(n), d: 20, t: i * 34, a: 1, r: 12, c: 1.5, v: 0.24 })),
      { w: 'tri', f: hz('A6'), d: 70, t: 186, a: 1, r: 60, c: 2.5, v: 0.26 },
    ],
    200,
  ),
  'alert.toast': alert([{ w: 'sine', f: hz('A5'), d: 180, a: 2, r: 90, c: 4, v: 0.34 }, { w: 'sine', f: hz('A6'), d: 120, a: 2, r: 60, c: 6, v: 0.1 }], 300),
  'alert.done': alert([
    ...run('sine', ['C6', 'E6', 'G6'], 105, 170, { a: 2, r: 120, c: 3.2, v: 0.36 }),
    ...run('tri', ['C7', 'E7', 'G7'], 105, 90, { a: 2, r: 60, c: 5, v: 0.07 }),
  ]),
  'alert.attention': alert([
    { w: 'pulse', f: hz('A5'), d: 115, duty: 0.5, a: 3, r: 24, v: 0.3, lp: 5000, vib: [14, 0.12] },
    { w: 'sine', f: hz('A5'), d: 115, a: 3, r: 24, v: 0.22 },
    { w: 'pulse', f: hz('D6'), d: 150, t: 180, duty: 0.5, a: 3, r: 60, c: 1, v: 0.3, lp: 5000, vib: [14, 0.12] },
    { w: 'sine', f: hz('D6'), d: 150, t: 180, a: 3, r: 60, c: 1, v: 0.22 },
  ]),
  'alert.error': alert([
    { w: 'saw', f: hz('E5'), d: 120, a: 3, r: 20, v: 0.34, lp: 2600 },
    { w: 'saw', f: hz('D#5'), f2: hz('A4'), d: 210, t: 140, a: 3, r: 70, c: 1.2, v: 0.34, lp: 2600 },
    { w: 'sine', f: hz('E4'), d: 330, a: 3, r: 60, c: 1, v: 0.16 },
  ]),
  'progress.unlock': fx(
    [
      ...run('pulse', ['C5', 'E5', 'G5', 'C6', 'E6'], 54, 62, { duty: 0.25, a: 1, r: 30, c: 1.5, v: 0.2, lp: 6000 }),
      { w: 'sine', f: hz('C6'), d: 260, t: 270, a: 3, r: 160, c: 2.5, v: 0.2 },
      { w: 'sine', f: hz('E6'), d: 260, t: 270, a: 3, r: 160, c: 2.5, v: 0.16 },
      { w: 'noise', f: 48_000, d: 200, t: 270, a: 10, r: 120, c: 4, hp: 6000, v: 0.05 },
    ],
    500,
    2,
    true,
  ),
  'progress.levelup': fx(
    [
      ...run('pulse', ['G4', 'C5', 'E5', 'G5'], 82, 84, { duty: 0.25, a: 2, r: 30, c: 1, v: 0.2, lp: 5500 }),
      ...run('tri', ['G3', 'C4', 'E4', 'G4'], 82, 84, { a: 2, r: 30, v: 0.16 }),
      { w: 'pulse', f: hz('C6'), d: 340, t: 328, duty: 0.25, duty2: 0.5, a: 3, r: 200, c: 1.6, v: 0.2, lp: 6000, vib: [6.5, 0.22] },
      { w: 'sine', f: hz('E6'), d: 340, t: 328, a: 3, r: 200, c: 2, v: 0.14 },
      { w: 'tri', f: hz('C4'), d: 340, t: 328, a: 3, r: 160, c: 1.5, v: 0.2 },
      quack(700, 0.3, 90, 110),
    ],
    800,
    2,
    true,
  ),
  'mp.invite': alert([
    { w: 'sine', f: hz('E6'), d: 280, a: 2, r: 160, c: 4, v: 0.36 },
    { w: 'sine', f: hz('E6') * 2.76, d: 120, a: 1, r: 60, c: 7, v: 0.05 },
    { w: 'sine', f: hz('C6'), d: 420, t: 250, a: 2, r: 260, c: 3.4, v: 0.36 },
    { w: 'sine', f: hz('C6') * 2.76, d: 140, t: 250, a: 1, r: 60, c: 7, v: 0.05 },
  ]),
  'duck.quack': fx([quack(0, 0.5)], 150, 1),
});

/** The shared game kit (contract `KitCueId`). */
export const KIT_CUES: Readonly<Record<KitCueId, CueSpec>> = Object.freeze({
  'sfx.jump': fx([{ w: 'pulse', f: 300, f2: 640, d: 130, duty: 0.25, a: 2, r: 30, c: 1.2, v: 0.3, lp: 5000 }], 60),
  'sfx.land': fx([{ w: 'sine', f: 140, f2: 55, d: 90, a: 1, r: 30, c: 3, v: 0.5 }, { w: 'noise', f: 48_000, d: 18, a: 0, r: 14, lp: 1200, v: 0.16 }], 60),
  'sfx.coin': fx([{ w: 'pulse', f: hz('B5'), d: 200, duty: 0.5, a: 1, r: 60, c: 3.5, jump: [58, 5], v: 0.26, lp: 7000 }], 30),
  'sfx.powerup': fx(run('pulse', ['C5', 'E5', 'G5', 'C6', 'E6', 'G6'], 46, 62, { duty: 0.125, duty2: 0.5, a: 1, r: 30, c: 1, v: 0.26, lp: 6500, vib: [8, 0.15] }), 150),
  'sfx.hit': fx([{ w: 'noise', f: 48_000, d: 90, a: 0, r: 30, c: 4, lp: 3200, lp2: 500, v: 0.45 }, { w: 'pulse', f: 220, f2: 90, d: 100, duty: 0.5, a: 1, r: 30, c: 2.5, v: 0.26, lp: 2400 }], 50),
  'sfx.hurt': fx([{ w: 'saw', f: 520, f2: 180, d: 250, a: 2, r: 50, c: 1.5, v: 0.34, lp: 2600, vib: [18, 0.6] }], 120),
  'sfx.explode': fx(
    [
      { w: 'noise', f: 48_000, f2: 6000, d: 560, a: 1, r: 120, c: 4, lp: 5200, lp2: 180, v: 0.6 },
      { w: 'sine', f: 95, f2: 34, d: 400, a: 1, r: 100, c: 3, v: 0.5 },
      { w: 'noise', f: 2400, d: 220, n: 1, a: 1, r: 80, c: 5, lp: 1800, v: 0.2 },
    ],
    100,
    2,
    false,
    0.6,
  ),
  'sfx.shoot': fx([{ w: 'pulse', f: 920, f2: 170, d: 105, duty: 0.3, a: 1, r: 24, c: 2, v: 0.3, lp: 6000 }, { w: 'noise', f: 48_000, d: 28, a: 0, r: 14, hp: 3000, v: 0.16 }], 40),
  'sfx.laser': fx([{ w: 'saw', f: 1850, f2: 240, d: 165, a: 1, r: 30, c: 1.5, v: 0.3, lp: 6800, lp2: 1500 }, { w: 'sine', f: 2600, f2: 500, d: 90, a: 1, r: 20, c: 3, v: 0.1 }], 40),
  'sfx.step': fx([{ w: 'sine', f: 185, f2: 105, d: 30, a: 1, r: 16, c: 3, v: 0.3 }, { w: 'noise', f: 48_000, d: 7, a: 0, r: 6, lp: 2500, v: 0.08 }], 60, 1),
  'sfx.win': fx(
    [
      ...run('pulse', ['C5', 'E5', 'G5'], 92, 90, { duty: 0.25, a: 2, r: 26, c: 1, v: 0.22, lp: 6000 }),
      { w: 'pulse', f: hz('C6'), d: 330, t: 276, duty: 0.25, a: 2, r: 200, c: 1.6, v: 0.22, lp: 6000, vib: [6.5, 0.2] },
      ...run('tri', ['C4', 'G3', 'C4'], 92, 90, { a: 2, r: 26, v: 0.2 }),
      { w: 'tri', f: hz('C4'), d: 330, t: 276, a: 2, r: 160, c: 1.2, v: 0.2 },
      { w: 'sine', f: hz('E6'), d: 300, t: 276, a: 4, r: 200, c: 2.5, v: 0.1 },
    ],
    1000,
    2,
    true,
  ),
  'sfx.lose': fx(
    [
      { w: 'pulse', f: hz('G4'), d: 150, duty: 0.5, a: 3, r: 30, v: 0.24, lp: 2300 },
      { w: 'pulse', f: hz('E4'), d: 150, t: 165, duty: 0.5, a: 3, r: 30, v: 0.24, lp: 2300 },
      { w: 'pulse', f: hz('C4'), f2: hz('A3'), d: 360, t: 330, duty: 0.5, a: 3, r: 140, c: 1.2, v: 0.24, lp: 2300, vib: [5.5, 0.5] },
      { w: 'tri', f: hz('C3'), d: 360, t: 330, a: 3, r: 140, c: 1, v: 0.22 },
    ],
    1000,
    2,
    true,
  ),
  'sfx.highscore': fx(
    [
      ...run('pulse', ['E5', 'G5', 'C6', 'E6', 'G6', 'C7'], 50, 60, { duty: 0.25, a: 1, r: 30, c: 1.5, v: 0.2, lp: 7000 }),
      { w: 'sine', f: hz('C7'), d: 320, t: 300, a: 2, r: 200, c: 3, v: 0.16, vib: [7, 0.15] },
      { w: 'sine', f: hz('G6'), d: 320, t: 300, a: 2, r: 200, c: 3, v: 0.14 },
      { w: 'tri', f: hz('C5'), d: 320, t: 300, a: 2, r: 160, c: 2, v: 0.2 },
      { w: 'noise', f: 48_000, d: 240, t: 300, a: 10, r: 140, c: 4, hp: 7000, v: 0.045 },
    ],
    1000,
    2,
    true,
  ),
  'sfx.countdown': fx([{ w: 'pulse', f: hz('A5'), d: 96, duty: 0.5, a: 2, r: 22, v: 0.24, lp: 5200 }, { w: 'sine', f: hz('A5'), d: 96, a: 2, r: 22, v: 0.16 }], 150),
});

const chime = (note: string, v = 0.28, d = 150): Tone[] => [
  { w: 'sine', f: hz(note), d, a: 1, r: 90, c: 4, v },
  { w: 'sine', f: hz(note) * 2, d: d * 0.6, a: 1, r: 50, c: 6, v: v * 0.3 },
];
const thud = (v = 0.45): Tone[] => [{ w: 'sine', f: 150, f2: 48, d: 110, a: 1, r: 40, c: 3, v }, { w: 'noise', f: 48_000, d: 60, a: 0, r: 30, c: 5, lp: 1800, lp2: 300, v: v * 0.7 }];

/**
 * The engine games' own cues (`<game id>/<cue>`). A game cue without an entry here plays its kit
 * fallback (`GameEvents.cueFallbacks`); these have their own sound because the kit one says the
 * wrong thing (Tic-Tac-Toe's completed line is not always the player's win) or the game deserves
 * its own voice.
 */
export const GAME_CUES: Readonly<Record<string, CueSpec>> = Object.freeze({
  // Cloud Hopper
  'cloud-hopper/hop': fx([{ w: 'noise', f: 48_000, d: 55, a: 4, r: 30, c: 2, lp: 950, lp2: 320, v: 0.34 }, { w: 'sine', f: 360, f2: 540, d: 64, a: 3, r: 24, c: 1.5, v: 0.2 }], 60),
  'cloud-hopper/score': fx(chime('C6', 0.28, 150), 30),
  'cloud-hopper/medal': fx([...run('sine', ['E6', 'G6', 'C7'], 60, 110, { a: 1, r: 80, c: 3, v: 0.22 }), { w: 'noise', f: 48_000, d: 200, t: 120, a: 10, r: 120, c: 4, hp: 7000, v: 0.04 }], 300, 2, true),
  'cloud-hopper/best': fx([...run('pulse', ['G5', 'C6', 'E6', 'G6'], 56, 64, { duty: 0.25, a: 1, r: 30, c: 1.5, v: 0.2, lp: 7000 }), { w: 'sine', f: hz('C7'), d: 260, t: 224, a: 2, r: 180, c: 3, v: 0.18, vib: [7, 0.15] }], 800, 2, true),
  'cloud-hopper/crash': fx([...thud(0.48), { w: 'sine', f: 320, f2: 80, d: 240, t: 30, a: 2, r: 60, c: 2, v: 0.24, vib: [16, 0.8] }], 200),
  'cloud-hopper/land': fx(thud(0.34), 100, 1),
  'cloud-hopper/over': fx([{ w: 'tri', f: hz('E5'), d: 130, a: 3, r: 30, v: 0.28 }, { w: 'tri', f: hz('C5'), f2: hz('A4'), d: 300, t: 145, a: 3, r: 140, c: 1.4, v: 0.28, vib: [5.5, 0.4] }], 800, 2, true),
  // Snake
  'snake/start': fx([{ w: 'pulse', f: hz('A4'), d: 70, duty: 0.5, a: 2, r: 20, v: 0.2, lp: 4500 }, { w: 'pulse', f: hz('E5'), d: 110, t: 90, duty: 0.5, a: 2, r: 50, c: 1.2, v: 0.2, lp: 4500 }], 300),
  'snake/eat': fx([{ w: 'pulse', f: 620, d: 86, duty: 0.125, a: 1, r: 26, c: 3, jump: [28, 7], v: 0.26, lp: 6000 }, { w: 'noise', f: 9000, d: 14, n: 1, a: 0, r: 10, hp: 2500, v: 0.08 }], 30),
  'snake/golden': fx([...run('sine', ['A5', 'C#6', 'E6', 'A6'], 46, 80, { a: 1, r: 60, c: 3, v: 0.22 }), { w: 'noise', f: 48_000, d: 180, t: 140, a: 10, r: 100, c: 4, hp: 7000, v: 0.04 }], 200, 2),
  'snake/wilt': fx([{ w: 'sine', f: 520, f2: 300, d: 120, a: 4, r: 40, c: 1.5, v: 0.2 }], 150, 1),
  'snake/level': fx(run('pulse', ['D5', 'F#5', 'A5', 'D6'], 60, 84, { duty: 0.25, a: 1, r: 36, c: 1.5, v: 0.22, lp: 6000 }), 400, 2, true),
  'snake/best': fx([...run('pulse', ['G5', 'C6', 'E6', 'G6'], 56, 64, { duty: 0.25, a: 1, r: 30, c: 1.5, v: 0.2, lp: 7000 }), { w: 'sine', f: hz('C7'), d: 260, t: 224, a: 2, r: 180, c: 3, v: 0.18, vib: [7, 0.15] }], 800, 2, true),
  'snake/crash': fx([{ w: 'noise', f: 6000, f2: 900, d: 150, n: 1, a: 0, r: 50, c: 3.5, lp: 3000, lp2: 400, v: 0.4 }, { w: 'pulse', f: 190, f2: 70, d: 170, duty: 0.5, a: 1, r: 50, c: 2.5, v: 0.26, lp: 2000 }], 200),
  'snake/over': fx([{ w: 'tri', f: hz('D5'), d: 130, a: 3, r: 30, v: 0.28 }, { w: 'tri', f: hz('A4'), f2: hz('F#4'), d: 300, t: 145, a: 3, r: 140, c: 1.4, v: 0.28, vib: [5.5, 0.4] }], 800, 2, true),
  'snake/win': fx([...run('pulse', ['D5', 'F#5', 'A5'], 92, 90, { duty: 0.25, a: 2, r: 26, c: 1, v: 0.22, lp: 6000 }), { w: 'pulse', f: hz('D6'), d: 330, t: 276, duty: 0.25, a: 2, r: 200, c: 1.6, v: 0.22, lp: 6000, vib: [6.5, 0.2] }, { w: 'tri', f: hz('D4'), d: 330, t: 276, a: 2, r: 160, c: 1.2, v: 0.2 }], 1000, 2, true),
  // Tic-Tac-Toe
  'tic-tac-toe/place': fx([{ w: 'sine', f: 520, f2: 370, d: 36, a: 1, r: 20, c: 3, v: 0.34 }, { w: 'noise', f: 48_000, d: 6, a: 0, r: 5, lp: 2200, v: 0.1 }], 60, 1),
  'tic-tac-toe/line': fx([...run('tri', ['G5', 'B5', 'D6'], 62, 70, { a: 1, r: 30, c: 1.5, v: 0.28 }), { w: 'sine', f: hz('G6'), d: 200, t: 186, a: 2, r: 140, c: 3, v: 0.22 }], 500, 2),
  'tic-tac-toe/draw': fx([{ w: 'tri', f: hz('E5'), d: 100, a: 3, r: 30, v: 0.28 }, { w: 'tri', f: hz('E5'), d: 180, t: 125, a: 3, r: 100, c: 1.4, v: 0.28 }], 500, 2),
  'tic-tac-toe/round': fx([{ w: 'sine', f: hz('C5'), d: 50, a: 1, r: 24, c: 1.5, v: 0.26 }, { w: 'sine', f: hz('E5'), d: 80, t: 70, a: 1, r: 50, c: 2, v: 0.26 }], 200, 1),
  'tic-tac-toe/bump': fx([{ w: 'sine', f: 165, f2: 118, d: 60, a: 2, r: 30, c: 2, v: 0.4 }], 150, 1),
});

/** Every cue with a patch, by id. */
export const CUES: Readonly<Record<string, CueSpec>> = Object.freeze({ ...HUB_CUES, ...KIT_CUES, ...GAME_CUES });

/** The ids of the hub's own cues and of the kit, for lists (Settings, the audition script). */
export const HUB_CUE_IDS = Object.freeze(Object.keys(HUB_CUES)) as readonly HubCueId[];
export const KIT_CUE_IDS = Object.freeze(Object.keys(KIT_CUES)) as readonly KitCueId[];

/** The cue that plays for `id`: its own patch, else the caller's fallback, else nothing. */
export function resolveCue(id: CueId, fallback?: string): string | undefined {
  if (Object.hasOwn(CUES, id)) return id;
  if (fallback !== undefined && Object.hasOwn(CUES, fallback)) return fallback;
  return undefined;
}

/** The session-alert kinds and the cue each one plays. */
export const ALERT_CUES = Object.freeze({ done: 'alert.done', attention: 'alert.attention', error: 'alert.error' } as const);
