/**
 * The moods of the procedural music (units/music.ts plays them): four that loop (hub, arcade, puzzle,
 * versus lobby) and three jingles (victory, defeat, level-up), and which mood each music track of the
 * contract plays.
 *
 * Everything here is original and written as data: a tempo, a scale, a chord per bar and patterns.
 * The sequencer writes the melody from the seed. A mood's samples are pinned by the golden tests, so
 * a change here changes those hashes (and is a new tune: listen to it with scripts/music/audition.mts).
 */

import type { MoodSpec, MusicSection } from './units/music.js';

const MAJOR = [0, 2, 4, 5, 7, 9, 11] as const;
const MINOR = [0, 2, 3, 5, 7, 8, 10] as const;
const DORIAN = [0, 2, 3, 5, 7, 9, 10] as const;
const MIXOLYDIAN = [0, 2, 4, 5, 7, 9, 10] as const;

/** `count` bars of section `letter` over the chord degrees `degrees`, repeated as needed. */
const bars = (letter: string, degrees: readonly number[], count = degrees.length): string[] => Array.from({ length: count }, (_, i) => `${letter}${degrees[i % degrees.length]!}`);

// ---- hub: a friendly, unhurried tune in C major -------------------------------------------------

const HUB_A: MusicSection = {
  rhythms: ['x---x---x-x-x---', 'x-x-x---x---x-x-', 'x---x-x---x-x---', 'x-----x-x---x---', 'x-x---x-x-x---..'],
  ends: ['x---x---x-------', 'x-x-x---x-----..', 'x-----x-x-------'],
  arps: ['0.2.4.2.0.2.4.2.', '0.4.2.4.0.4.2.4.', '0.2.4.7.4.2.4.2.'],
  bass: '0-----0-4-----4-',
  kick: 'x.......x.x.....',
  snare: '....x.......x...',
  hat: 'x.x.x.x.x.x.x.x.',
  fill: '....x.......x.xx',
};
const HUB_B: MusicSection = {
  rhythms: ['x-x-x-x-x---x---', 'x---x-x-x-x-x---', 'x-x---x-x---x-x-', '..x-x-x-x---x---'],
  ends: ['x---x---x-------', 'x-x-x-x-x-------'],
  octave: 0,
  arps: ['0247420.0247420.', '0.2.4.7.9.7.4.2.'],
  bass: '0---0-4-0---4-7-',
  kick: 'x.....x.x.......',
  snare: '....x.......x..o',
  hat: 'x.xxx.x.x.xxx.x.',
  fill: '....x...x.x.xxxx',
};

const HUB: MoodSpec = {
  id: 'hub',
  bpm: 100,
  root: 60,
  scale: MAJOR,
  bars: [...bars('A', [0, 5, 3, 4, 0, 5, 1, 4]), ...bars('A', [0, 5, 3, 4, 0, 5, 1, 4]), ...bars('B', [3, 4, 2, 5, 3, 4, 0, 0]), ...bars('A', [0, 5, 3, 4, 0, 5, 1, 4])],
  sections: { A: HUB_A, B: HUB_B },
  seed: 0xd0c4,
  vary: 0.25,
  swing: 0.12,
  lead: { wave: 'pulse', duty: 0.25, v: 0.13, pan: 0.15, a: 4, c: 0.9, r: 60, vib: [5.5, 0.18, 260] },
  arp: { wave: 'pulse', duty: 0.125, v: 0.05, pan: -0.3, a: 2, c: 2.2, r: 30, gate: 0.7 },
  bass: { wave: 'tri', v: 0.2, a: 4, c: 0.5, r: 50, gate: 0.9 },
  echo: { steps: 3, level: 0.3 },
  drums: 0.8,
  loop: true,
};

// ---- arcade: fast and bright, A minor ------------------------------------------------------------

const ARCADE_A: MusicSection = {
  rhythms: ['x-x-x-xxx-x-x---', 'x-xxx-x-x-x-x-x-', 'xxx-x-x-x---x-x-', 'x-x-xxx-x-x-x---', 'x---x-xxx-x-x-x-'],
  ends: ['x-x-x-x-x-------', 'xxx-x-x-x-----x-', 'x-x-x---x-x-----'],
  arps: ['0247024702470247', '0427042704270427', '0204070402040704'],
  bass: '0-0-7-0-0-0-7-0-',
  kick: 'x...x...x...x...',
  snare: '....x.......x...',
  hat: '..x...x...x...x.',
  fill: '....x.....x.xxxx',
};
const ARCADE_B: MusicSection = {
  rhythms: ['x---x---x-x-x-x-', 'x-x-x---x---x---', 'x---x-x-x-x-x---'],
  ends: ['x---x---x-------', 'x-x-x-x-x-x-x---'],
  arps: ['0.4.7.4.0.4.7.4.', '0247974202479742'],
  bass: '0---0-0-4---4-4-',
  kick: 'x.....x.x.....x.',
  snare: '....x.......x...',
  hat: 'x.x.x.x.x.x.x.x.',
  fill: 'x.x.x.x.xxxxxxxx',
};
const ARCADE_C: MusicSection = { ...ARCADE_A, octave: 0, rhythms: ['xxx-xxx-x-x-x---', 'x-xxx-xxx-x-x-x-', 'x-x-x-x-xxx-x---'], hat: 'x.xxx.xxx.xxx.xx' };

const ARCADE: MoodSpec = {
  id: 'arcade',
  bpm: 138,
  root: 57,
  scale: MINOR,
  bars: [...bars('A', [0, 5, 2, 6, 0, 5, 3, 4]), ...bars('A', [0, 5, 2, 6, 0, 5, 3, 4]), ...bars('B', [5, 6, 0, 0, 5, 6, 4, 4]), ...bars('A', [0, 5, 2, 6, 0, 5, 3, 4]), ...bars('C', [0, 2, 5, 6, 0, 2, 3, 4])],
  sections: { A: ARCADE_A, B: ARCADE_B, C: ARCADE_C },
  seed: 0xa4cade,
  vary: 0.25,
  lead: { wave: 'pulse', duty: 0.5, v: 0.12, pan: 0.1, a: 2, c: 1.2, r: 40, vib: [6.5, 0.2, 200] },
  arp: { wave: 'pulse', duty: 0.25, v: 0.045, pan: -0.35, a: 1, c: 2.5, r: 20, gate: 0.6 },
  bass: { wave: 'pulse', duty: 0.5, v: 0.1, a: 2, c: 1.5, r: 30, gate: 0.8 },
  echo: { steps: 3, level: 0.28 },
  loop: true,
};

// ---- puzzle: calm, D dorian, few notes -----------------------------------------------------------

const PUZZLE_A: MusicSection = {
  rhythms: ['x-------x---x---', 'x---x-------x---', '....x---x-------', 'x-----x-----x---', 'x-----------x---'],
  ends: ['x-------x-------', 'x---x-----------', 'x---------------'],
  arps: ['0...4...2...4...', '0...2...4...7...', '4...2...0...2...'],
  bass: '0---------------',
  kick: 'o.......o.......',
  hat: '....x.......x...',
};
const PUZZLE_B: MusicSection = {
  rhythms: ['x---x---x---x---', 'x-----x-x-------', '..x---x---x-----'],
  ends: ['x-------x-------', 'x---x---x-------'],
  arps: ['0.4.7.4.0.4.7.4.', '0.2.4.2.0.2.4.2.'],
  bass: '0-------4-------',
  kick: 'o.......o.....o.',
  snare: '........o.......',
  hat: '..x...x...x...x.',
};

const PUZZLE: MoodSpec = {
  id: 'puzzle',
  bpm: 84,
  root: 62,
  scale: DORIAN,
  bars: [...bars('A', [0, 3, 0, 4, 0, 3, 6, 0]), ...bars('B', [3, 0, 3, 4, 5, 3, 6, 0]), ...bars('A', [0, 3, 0, 4, 0, 3, 6, 0])],
  sections: { A: PUZZLE_A, B: PUZZLE_B },
  seed: 0x9a221e,
  vary: 0.25,
  lead: { wave: 'tri', v: 0.2, pan: 0.1, a: 8, c: 1.4, r: 140, gate: 0.9, vib: [4.5, 0.12, 500] },
  arp: { wave: 'pulse', duty: 0.5, v: 0.035, pan: -0.3, a: 4, c: 2.8, r: 60, gate: 0.9 },
  bass: { wave: 'tri', v: 0.19, a: 10, c: 0.8, r: 120, gate: 0.95 },
  echo: { steps: 6, level: 0.35 },
  drums: 0.6,
  loop: true,
};

// ---- versus lobby: a swung, expectant groove in E mixolydian ---------------------------------------

const LOBBY_A: MusicSection = {
  rhythms: ['x--x--x-x---x-x-', 'x-x--x--x-x-----', '..x-x--x--x-x---', 'x--x--x---x-x-x-'],
  ends: ['x--x--x---------', 'x-x-x--x--------', '..x-x-x-x-------'],
  arps: ['0..4..7.0..4..7.', '0.4.7.4.9.7.4.7.', '..4.7...4.7...4.'],
  bass: '0--0--0-4--4--7-',
  kick: 'x..x..x...x..x..',
  snare: '....x.......x...',
  hat: 'x.x.x.x.x.x.x.x.',
  fill: '....x..x..x.x.xx',
};
const LOBBY_B: MusicSection = {
  rhythms: ['x-x-x--x--x-x---', 'x--x--x-x-x-x-x-', 'x---x--x--x-----'],
  ends: ['x--x--x---------', 'x-x-x-x-x-------'],
  arps: ['0247420.0247420.', '0.4.7.9.7.4.7.4.'],
  bass: '0-0-7-0-4-4-7-4-',
  kick: 'x...x..x..x.x...',
  snare: '....x.......x.o.',
  hat: 'x.xox.x.x.xox.x.',
  fill: 'x..x..x.xxxxxxxx',
};

const LOBBY: MoodSpec = {
  id: 'lobby',
  bpm: 118,
  root: 52,
  scale: MIXOLYDIAN,
  bars: [...bars('A', [0, 0, 6, 3, 0, 0, 6, 4]), ...bars('A', [0, 0, 6, 3, 0, 0, 6, 4]), ...bars('B', [3, 3, 0, 0, 3, 4, 6, 6]), ...bars('A', [0, 0, 6, 3, 0, 0, 6, 4])],
  sections: { A: LOBBY_A, B: LOBBY_B },
  seed: 0x10bb1e,
  vary: 0.25,
  swing: 0.2,
  lead: { wave: 'pulse', duty: 0.25, v: 0.12, pan: 0.2, a: 3, c: 1, r: 50, vib: [6, 0.2, 240] },
  arp: { wave: 'saw', v: 0.035, pan: -0.3, a: 2, c: 2.6, r: 25, gate: 0.6 },
  bass: { wave: 'tri', v: 0.21, a: 3, c: 0.9, r: 35, gate: 0.75 },
  echo: { steps: 3, level: 0.25 },
  drums: 0.9,
  loop: true,
};

// ---- jingles ---------------------------------------------------------------------------------------

const JINGLE_BODY: MusicSection = { arps: ['0247024702470247'], bass: '0---0---4---0---', kick: 'x...x...x...x...', snare: '....x.......x...', hat: 'x.x.x.x.x.x.x.x.' };
const JINGLE_LAST: MusicSection = { arps: ['0247974.........'], bass: '0---------------', kick: 'x...............', snare: 'x...............', hat: 'o...............' };

const VICTORY: MoodSpec = {
  id: 'victory',
  bpm: 144,
  root: 60,
  scale: MAJOR,
  bars: ['A0', 'A3', 'A4', 'Z0'],
  sections: { A: JINGLE_BODY, Z: JINGLE_LAST },
  seed: 0x71c7,
  lead: { wave: 'pulse', duty: 0.25, v: 0.15, pan: 0.1, a: 2, c: 0.8, r: 120, vib: [6.5, 0.22, 220] },
  arp: { wave: 'pulse', duty: 0.125, v: 0.05, pan: -0.3, a: 1, c: 2.2, r: 30, gate: 0.7 },
  bass: { wave: 'tri', v: 0.21, a: 3, c: 0.6, r: 160, gate: 0.9 },
  echo: { steps: 3, level: 0.3 },
  loop: false,
  tune: [
    [[0, 0, 2], [2, 2, 2], [4, 4, 2], [6, 7, 4], [10, 4, 2], [12, 7, 4]],
    [[0, 0, 2], [2, 2, 2], [4, 4, 2], [6, 7, 6], [12, 4, 4]],
    [[0, 0, 2], [2, 2, 2], [4, 4, 2], [6, 7, 2], [8, 8, 2], [10, 7, 2], [12, 4, 4]],
    [[0, 7, 3], [3, 7, 1], [4, 7, 12]],
  ],
};

const DEFEAT: MoodSpec = {
  id: 'defeat',
  bpm: 76,
  root: 57,
  scale: MINOR,
  bars: ['A0', 'A5', 'Z0'],
  sections: {
    A: { arps: ['0...2...4...2...'], bass: '0-------0-------', kick: 'o.......o.......' },
    Z: { arps: ['0...4...........'], bass: '0---------------', kick: 'o...............' },
  },
  seed: 0xdefea7,
  lead: { wave: 'tri', v: 0.22, pan: 0.1, a: 8, c: 1, r: 200, gate: 0.95, vib: [5, 0.3, 300] },
  arp: { wave: 'pulse', duty: 0.5, v: 0.035, pan: -0.3, a: 4, c: 2.5, r: 80, gate: 0.9 },
  bass: { wave: 'tri', v: 0.2, a: 10, c: 0.8, r: 200, gate: 0.95 },
  echo: { steps: 6, level: 0.3 },
  drums: 0.6,
  loop: false,
  tune: [
    [[0, 4, 4], [4, 2, 4], [8, 1, 4], [12, 0, 4]],
    [[0, 2, 4], [4, 1, 4], [8, 0, 8]],
    [[0, 0, 12]],
  ],
};

const LEVEL_UP: MoodSpec = {
  id: 'levelup',
  bpm: 150,
  root: 60,
  scale: MAJOR,
  bars: ['A0', 'Z0'],
  sections: {
    A: { octave: -1, bass: '0---0---4---4---', kick: 'x...x...x...x.x.', hat: 'x.x.x.x.x.x.x.x.' },
    Z: { octave: -1, arps: ['0247974.........'], bass: '0---------------', kick: 'x...............', snare: 'x...............', hat: 'o...............' },
  },
  seed: 0x1e7e1,
  lead: { wave: 'pulse', duty: 0.25, v: 0.15, pan: 0.1, a: 2, c: 0.8, r: 140, vib: [7, 0.22, 200] },
  arp: { wave: 'pulse', duty: 0.125, v: 0.05, pan: -0.3, a: 1, c: 2.2, r: 30, gate: 0.7 },
  bass: { wave: 'tri', v: 0.21, a: 3, c: 0.6, r: 160, gate: 0.9 },
  echo: { steps: 2, level: 0.3 },
  loop: false,
  tune: [
    [[0, 0, 1], [1, 2, 1], [2, 4, 1], [3, 7, 1], [4, 2, 1], [5, 4, 1], [6, 7, 1], [7, 9, 1], [8, 4, 1], [9, 7, 1], [10, 9, 1], [11, 11, 1], [12, 14, 4]],
    [[0, 14, 2], [2, 11, 2], [4, 14, 12]],
  ],
};

/** The ids of the moods. */
export type MoodId = 'hub' | 'arcade' | 'puzzle' | 'lobby' | 'action' | 'party' | 'pause' | 'victory' | 'defeat' | 'levelup';

/** Every mood. `action`, `party` and `pause` are the arcade, lobby and puzzle songs retold: another seed and tempo. */
export const MOODS: Readonly<Record<MoodId, MoodSpec>> = Object.freeze({
  hub: HUB,
  arcade: ARCADE,
  puzzle: PUZZLE,
  lobby: LOBBY,
  action: { ...ARCADE, id: 'action', bpm: 150, seed: 0xac7104, root: 55 },
  party: { ...LOBBY, id: 'party', bpm: 126, seed: 0x9a47e, root: 55, scale: MAJOR },
  pause: { ...PUZZLE, id: 'pause', bpm: 72, seed: 0x9a05e, gain: 0.8 },
  victory: VICTORY,
  defeat: DEFEAT,
  levelup: LEVEL_UP,
});

/** The moods the task names: four loops and three jingles. */
export const CORE_MOODS = ['hub', 'arcade', 'puzzle', 'lobby', 'victory', 'defeat', 'levelup'] as const satisfies readonly MoodId[];

/**
 * The jingles as music track ids. The contract's `MusicTrackId` has no victory, defeat or level-up,
 * so they are namespaced ids (which the type allows); they play once, over the music.
 */
export const JINGLES = Object.freeze({ victory: 'jingle/victory', defeat: 'jingle/defeat', levelup: 'jingle/levelup' } as const);

/** Music track id to mood id. */
export const TRACK_MOODS: Readonly<Record<string, MoodId>> = Object.freeze({
  'bgm.hub': 'hub',
  'bgm.arcade': 'arcade',
  'bgm.calm': 'puzzle',
  'bgm.action': 'action',
  'bgm.party': 'party',
  'bgm.lobby': 'lobby',
  'bgm.pause': 'pause',
  'jingle/victory': 'victory',
  'jingle/defeat': 'defeat',
  'jingle/levelup': 'levelup',
  // A game's own theme: the recorded track when the music pack is installed (pack.ts), else this mood.
  'puddleton-caper/theme': 'arcade',
});

/** The mood a music track plays, or undefined for a track nobody knows (it stays silent). */
export function moodOfTrack(track: string): MoodId | undefined {
  return Object.hasOwn(TRACK_MOODS, track) ? TRACK_MOODS[track] : undefined;
}

/** The music tracks with a mood. */
export const MUSIC_TRACKS = Object.freeze(Object.keys(TRACK_MOODS));
