// Pause, save and restore: a paused match comes back as the identical state, through JSON, at any
// moment of a turn; what follows a restore is what would have followed without it; and a file from
// disk that is not a Bread Lobbers save is refused before it can become a state.
import { describe, expect, it } from 'vitest';
import type { BotLevel, JsonValue, SeatInput } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { lobBot } from './bot.js';
import { breadLobbers } from './engine.js';
import { arena, settle, testSeats } from './fixtures.js';
import { turnDigest } from './module-net.js';
import { SAVE_FORMAT, deserializeLob, packCells, serializeLob, unpackCells } from './module-save.js';
import { drainLob, initLob, stepLob } from './module-state.js';
import { CLAY, MAP_H, MAP_W, SAND, WET } from './rules.js';
import { CARD_HELP, CARD_NONE, CARD_PAUSED, cloneLob, type LobGame, type LobInput } from './types.js';

/** What a save goes through on its way to disk and back. */
const roundTrip = (st: LobGame): LobGame => deserializeLob(JSON.parse(JSON.stringify(serializeLob(st))) as JsonValue);

/** A vs-ai match with a person in seat 0 (played by a bot's hand here), `steps` steps in. */
function playing(seed: number, ducks: number, steps: number): LobGame {
  const levels: BotLevel[] = ['hard', 'normal', 'easy', 'hard'];
  const st = initLob(seed, { mode: 'vs-ai', seats: testSeats(ducks) });
  stepLob(st, [{ player: 0, input: { kind: 'next' } }]);
  const rngs = levels.map((_, i) => createRng(seedRng(hash32(`save/${seed}/${i}`))));
  for (let i = 0; i < steps && st.phase !== 'over'; i++) {
    const inputs: SeatInput<LobInput>[] = [];
    for (let p = 0; p < ducks; p++) {
      const input = lobBot(st, p, levels[p]!, rngs[p]!);
      if (input !== null) inputs.push({ player: p, input });
    }
    stepLob(st, inputs);
  }
  drainLob(st);
  return st;
}

/** Steps `st` with no input until `phase`. */
function until(st: LobGame, phase: LobGame['phase'], most = 4000): LobGame {
  for (let i = 0; i < most && st.phase !== phase; i++) stepLob(st, []);
  drainLob(st);
  expect(st.phase).toBe(phase);
  return st;
}

/** Everything in a state, with the two things a restore is allowed to reset taken out. */
const same = (a: LobGame, b: LobGame): void => {
  expect({ ...b, cells: 0, events: 0 }).toEqual({ ...a, cells: 0, events: 0 });
  expect(Buffer.from(b.cells).equals(Buffer.from(a.cells))).toBe(true);
  expect(canonicalHash(b)).toBe(canonicalHash(a));
};

describe('bread-lobbers saves: pause, save, restore', () => {
  it.each<[string, (st: LobGame) => void]>([
    ['while aiming', (st) => void until(st, 'aim')],
    [
      'with bread in the air',
      (st) => {
        until(st, 'aim');
        stepLob(st, [{ player: st.turn, input: { kind: 'shot', angle: 60, power: 70, weapon: 1 } }]);
        for (let i = 0; i < 12; i++) stepLob(st, []);
        expect(st.phase).toBe('flight');
        expect(st.shots.filter((s) => s.live).length).toBe(3);
      },
    ],
    [
      'while the sand is still falling',
      (st) => {
        until(st, 'aim');
        stepLob(st, [{ player: st.turn, input: { kind: 'shot', angle: 60, power: 40, weapon: 0 } }]);
        until(st, 'settle');
      },
    ],
    [
      'in the middle of a waddle and a slingshot pull',
      (st) => {
        until(st, 'aim');
        stepLob(st, [{ player: st.turn, input: { kind: 'walk', dx: 4 } }]);
        stepLob(st, [{ player: st.turn, input: { kind: 'pull', phase: 'start', x: 40, y: 40 } }]);
        stepLob(st, [{ player: st.turn, input: { kind: 'pull', phase: 'move', x: 60, y: 55 } }]);
      },
    ],
  ])('paused %s: the restored match is the identical state', (_name, prepare) => {
    for (const [seed, ducks, steps] of [
      [11, 2, 150],
      [12, 3, 700],
      [13, 4, 1500],
    ] as const) {
      const st = playing(seed, ducks, steps);
      if (st.phase === 'over') continue;
      prepare(st);
      stepLob(st, [{ player: 0, input: { kind: 'pause' } }]);
      expect(st.card).toBe(CARD_PAUSED);
      drainLob(st);
      const back = roundTrip(st);
      // The one thing a restore does on its own: its first step asks for the music again.
      stepLob(back, []);
      expect(drainLob(back)).toEqual([{ type: 'music', track: 'bgm.party' }]);
      same(st, back);
      expect(turnDigest(back)).toBe(turnDigest(st));
    }
  });

  it('a paused match does not move while it waits, and after a restore it plays on exactly as it would have', () => {
    for (const seed of [21, 22, 23, 24]) {
      const original = playing(seed, 2 + (seed % 3), 400);
      if (original.phase === 'over') continue;
      stepLob(original, [{ player: 0, input: { kind: 'pause' } }]);
      const frozen = canonicalHash(original);
      for (let i = 0; i < 500; i++) stepLob(original, []);
      expect(canonicalHash(original)).toBe(frozen);
      drainLob(original);
      const restored = roundTrip(original);
      // Both go on: unpause, then the same bots with the same dice.
      const levels: BotLevel[] = ['hard', 'normal', 'easy', 'hard'];
      const play = (st: LobGame): string[] => {
        const rngs = levels.map((_, i) => createRng(seedRng(i + 5)));
        const digests: string[] = [];
        stepLob(st, [{ player: 0, input: { kind: 'pause' } }]);
        expect(st.card).toBe(CARD_NONE);
        for (let i = 0; i < 6000 && st.phase !== 'over'; i++) {
          const inputs: SeatInput<LobInput>[] = [];
          for (let p = 0; p < st.seats; p++) {
            const input = lobBot(st, p, levels[p]!, rngs[p]!);
            if (input !== null) inputs.push({ player: p, input });
          }
          const turn = st.turnCount;
          stepLob(st, inputs);
          if (st.turnCount !== turn) digests.push(String(turnDigest(st)));
        }
        drainLob(st);
        return digests;
      };
      const a = play(original);
      const b = play(restored);
      expect(b).toEqual(a);
      expect(a.length).toBeGreaterThan(1);
      same(original, restored);
    }
  });

  it('a match saved mid-turn without pausing (the window was closed) comes back paused, otherwise unchanged', () => {
    const st = until(playing(31, 2, 200), 'aim');
    expect(st.card).toBe(CARD_NONE);
    const timer = st.timer;
    const back = roundTrip(st);
    expect(back.card).toBe(CARD_PAUSED);
    for (let i = 0; i < 300; i++) stepLob(back, []);
    expect(back.timer).toBe(timer); // the turn timer waited for the player
    // Unpausing is a step of play: the restored match is now where the original is one step on.
    stepLob(back, [{ player: 0, input: { kind: 'pause' } }]);
    drainLob(back);
    const original = cloneLob(st);
    stepLob(original, []);
    drainLob(original);
    same(original, back);
  });

  it('the help card and a finished round come back as they were', () => {
    const helped = until(playing(41, 2, 100), 'aim');
    stepLob(helped, [{ player: 0, input: { kind: 'help' } }]);
    expect(helped.card).toBe(CARD_HELP);
    expect(roundTrip(helped).card).toBe(CARD_HELP);

    const over = arena({ ducks: [30, 87], mode: 'vs-ai' });
    over.ducks[1]!.hp = 5;
    stepLob(over, [{ player: 0, input: { kind: 'shot', angle: 45, power: 50, weapon: 0 } }]);
    settle(over);
    expect(over.phase).toBe('over');
    drainLob(over);
    const back = roundTrip(over);
    stepLob(back, []);
    stepLob(over, []);
    drainLob(back);
    drainLob(over);
    same(over, back);
    expect(back.winner).toBe(0);
    expect(back.wins).toEqual([1, 0]);
  });

  it('the tally and the round number survive, and the next round after a restore is the same next round', () => {
    const st = arena({ ducks: [30, 87], mode: 'vs-ai' });
    st.ducks[1]!.hp = 5;
    stepLob(st, [{ player: 0, input: { kind: 'shot', angle: 45, power: 50, weapon: 0 } }]);
    settle(st);
    for (let i = 0; i < 60; i++) stepLob(st, []);
    drainLob(st);
    const back = roundTrip(st);
    stepLob(back, []);
    stepLob(st, [{ player: 0, input: { kind: 'next' } }]);
    stepLob(back, [{ player: 0, input: { kind: 'next' } }]);
    expect(st.round).toBe(1);
    expect(back.round).toBe(1);
    expect(turnDigest(back)).toBe(turnDigest(st));
    expect(back.shape).toBe(st.shape);
  });

  it('there is nothing to save before the first turn, in a preview, or in a LAN match', () => {
    expect(serializeLob(initLob(1, { mode: 'vs-ai', seats: testSeats(2) }))).toBeNull();
    const attract = initLob(1, { mode: 'attract', seats: testSeats(2) });
    for (let i = 0; i < 100; i++) stepLob(attract, []);
    expect(serializeLob(attract)).toBeNull();
    const lan = initLob(1, { mode: 'lan', seats: testSeats(2) });
    stepLob(lan, [{ player: 0, input: { kind: 'next' } }]);
    expect(serializeLob(lan)).toBeNull();
    // One step into the first turn there is.
    const live = initLob(1, { mode: 'vs-ai', seats: testSeats(2) });
    stepLob(live, [{ player: 0, input: { kind: 'next' } }]);
    expect(serializeLob(live)).not.toBeNull();
  });

  it('the module wires the pair up, and a save is small enough for the shelf', () => {
    expect(breadLobbers.serialize).toBe(serializeLob);
    expect(breadLobbers.deserialize).toBe(deserializeLob);
    expect(breadLobbers.meta.saveVersion).toBe(SAVE_FORMAT);
    let most = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const st = playing(seed * 5, 2 + (seed % 3), 2500);
      const bytes = JSON.stringify(serializeLob(st)).length;
      most = Math.max(most, bytes);
    }
    expect(most).toBeLessThan(24 * 1024);
    expect(most).toBeGreaterThan(500);
  });
});

describe('bread-lobbers saves: the map', () => {
  it('packs to runs and back, cell for cell', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const st = playing(seed * 3, 2 + (seed % 3), seed * 40);
      const runs = packCells(st.cells);
      expect(Buffer.from(unpackCells(runs)).equals(Buffer.from(st.cells)), `seed ${seed * 3}`).toBe(true);
      expect(runs.length).toBeLessThan(MAP_W * 16);
    }
    const all = new Uint8Array(MAP_W * MAP_H).fill(CLAY);
    expect(packCells(all)).toEqual([CLAY, MAP_W * MAP_H]);
    const striped = new Uint8Array(MAP_W * MAP_H).map((_, i) => [SAND, WET][i % 2]!);
    expect(Buffer.from(unpackCells(packCells(striped))).equals(Buffer.from(striped))).toBe(true);
  });

  it.each<[string, number[]]>([
    ['too short', [CLAY, 10]],
    ['too long', [CLAY, MAP_W * MAP_H + 1]],
    ['an odd count', [CLAY, MAP_W * MAP_H, SAND]],
    ['an unknown kind of ground', [9, MAP_W * MAP_H]],
    ['an empty run', [CLAY, 0, SAND, MAP_W * MAP_H]],
    ['a negative run', [CLAY, -5, SAND, MAP_W * MAP_H + 5]],
  ])('refuses runs that are not one map: %s', (_name, runs) => {
    expect(() => unpackCells(runs)).toThrow('save: bad map');
  });
});

describe('bread-lobbers saves: files from disk are checked', () => {
  const good = (): Record<string, JsonValue> => {
    const st = until(playing(51, 3, 300), 'aim');
    return JSON.parse(JSON.stringify(serializeLob(st))) as Record<string, JsonValue>;
  };

  it('a good save loads', () => {
    expect(() => deserializeLob(good())).not.toThrow();
  });

  it.each<[string, (o: Record<string, JsonValue>) => void]>([
    ['another format', (o) => (o['format'] = 2)],
    ['five ducks', (o) => (o['seats'] = 5)],
    ['one duck', (o) => (o['seats'] = 1)],
    ['a duck list that does not match the seats', (o) => (o['ducks'] = (o['ducks'] as JsonValue[]).slice(0, 2))],
    ['a duck off the map', (o) => ((o['ducks'] as Record<string, JsonValue>[])[0]!['x'] = 4000)],
    ['a duck with 500 health', (o) => ((o['ducks'] as Record<string, JsonValue>[])[1]!['hp'] = 500)],
    ['a duck with five kinds of bread', (o) => ((o['ducks'] as Record<string, JsonValue>[])[1]!['ammo'] = [1, 1, 1, 1, 1])],
    ['a fractional angle', (o) => ((o['ducks'] as Record<string, JsonValue>[])[0]!['angle'] = 45.5)],
    ['a seventh bread in hand', (o) => ((o['ducks'] as Record<string, JsonValue>[])[0]!['weapon'] = 6)],
    ['an unknown phase', (o) => (o['phase'] = 'lunch')],
    ['a turn for a seat that is not there', (o) => (o['turn'] = 3)],
    ['a winner while still playing', (o) => (o['winner'] = 1)],
    ['wind past the scale', (o) => (o['wind'] = 11)],
    ['a timer of a year', (o) => (o['timer'] = 946080000)],
    ['a map that is not a map', (o) => (o['cells'] = [1, 2, 3])],
    ['a map of text', (o) => (o['cells'] = 'sand')],
    ['a short rng', (o) => (o['rng'] = [1, 2, 3])],
    ['an rng of floats', (o) => (o['rng'] = [0.5, 1, 2, 3])],
    ['a flight with no bread', (o) => (o['phase'] = 'flight')],
    ['a thousand shots', (o) => (o['shots'] = new Array(1000).fill(null))],
    ['a shot from nobody', (o) => (o['shots'] = [{ kind: 0, seat: 9 }])],
    ['a trail of a million points', (o) => (o['trail'] = new Array(100000).fill(0))],
    ['an unknown card', (o) => (o['card'] = 7)],
    ['a banner that never ends', (o) => (o['banner'] = { kind: 1, seat: 0, frames: 99999 })],
    ['a missing tally', (o) => delete o['wins']],
    ['a tally for the wrong number of ducks', (o) => (o['wins'] = [1])],
    ['a pull that is not one', (o) => (o['pull'] = 7)],
    ['a missing dirty range', (o) => (o['dirty'] = null)],
    ['a last throw of the wrong shape', (o) => (o['last'] = { seat: 0 })],
    ['a bank shape that does not exist', (o) => (o['shape'] = 99)],
  ])('refuses %s', (_name, spoil) => {
    const o = good();
    spoil(o);
    expect(() => deserializeLob(o)).toThrow(/^save: /);
  });

  it.each<[string, JsonValue]>([
    ['null', null],
    ['a number', 7],
    ['text', 'bread'],
    ['a list', [1, 2, 3]],
    ['an empty object', {}],
  ])('refuses %s', (_name, data) => {
    expect(() => deserializeLob(data)).toThrow(/^save: /);
  });

  it('a save cannot smuggle in a preview or a LAN match: what loads is always a pausable local match', () => {
    const o = good();
    o['attract'] = true;
    o['pausable'] = false;
    const st = deserializeLob(o);
    expect(st.attract).toBe(false);
    expect(st.pausable).toBe(true);
    expect(st.events).toEqual([]);
  });

  it('whatever loads, steps: every phase of a real match survives a restore and a hundred steps', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const st = playing(seed * 7, 2 + (seed % 3), seed * 173);
      if (serializeLob(st) === null) continue;
      const back = roundTrip(st);
      if (back.card !== CARD_NONE) stepLob(back, [{ player: 0, input: { kind: 'pause' } }]);
      expect(() => {
        for (let i = 0; i < 100; i++) stepLob(back, []);
      }).not.toThrow();
    }
  });
});
