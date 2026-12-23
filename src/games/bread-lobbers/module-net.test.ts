// The wire format for LAN turn lockstep: every input survives the codec, bytes from an untrusted
// peer are range-checked, and the turn digest tells two matches apart exactly when the rules would.
import { describe, expect, it } from 'vitest';
import { checkInputCodec } from '../../engine/game/sim.js';
import { arena, lob } from './fixtures.js';
import { isLobInput } from './module-keymap.js';
import { INPUT_BYTES, LOB_CODEC, turnDigest } from './module-net.js';
import { applyLobInput } from './module-state.js';
import { cloneLob, type LobInput } from './types.js';

const SAMPLES: readonly LobInput[] = [
  { kind: 'aim', da: 1, dp: 0 },
  { kind: 'aim', da: -5, dp: 5 },
  { kind: 'aim', da: 0, dp: -16 },
  { kind: 'set', angle: 0, power: 1 },
  { kind: 'set', angle: 180, power: 100, weapon: 5 },
  { kind: 'set', angle: 77, power: 33, weapon: 0 },
  { kind: 'weapon', weapon: 0 },
  { kind: 'weapon', weapon: 5 },
  { kind: 'cycle', dir: 1 },
  { kind: 'cycle', dir: -1 },
  { kind: 'walk', dx: 1 },
  { kind: 'walk', dx: -4 },
  { kind: 'fire' },
  { kind: 'shot', angle: 45, power: 50, weapon: 0 },
  { kind: 'shot', angle: 180, power: 100, weapon: 5 },
  { kind: 'shot', angle: 0, power: 1, weapon: 3 },
  { kind: 'pull', phase: 'start', x: 50, y: 50 },
  { kind: 'pull', phase: 'move', x: -160, y: -80 },
  { kind: 'pull', phase: 'end', x: 320, y: 160 },
  { kind: 'pull', phase: 'cancel', x: 0, y: 0 },
  { kind: 'pull', phase: 'start', x: 320, y: 160, pick: 79, card: 31 },
  { kind: 'pull', phase: 'start', x: -160, y: -80, pick: 0, card: 1 },
  { kind: 'pull', phase: 'press', x: 90, y: 85, power: 100 },
  { kind: 'pull', phase: 'move', x: -12, y: -80, power: 1 },
  { kind: 'throw' },
  { kind: 'setup' },
  { kind: 'pass' },
  { kind: 'next' },
  { kind: 'pause' },
  { kind: 'help' },
];

describe('bread-lobbers wire format', () => {
  it(`every input goes through the codec unchanged, in ${INPUT_BYTES} bytes`, () => {
    expect(LOB_CODEC.size).toBe(INPUT_BYTES);
    expect(checkInputCodec(LOB_CODEC, SAMPLES)).toEqual([]);
    expect(SAMPLES.every((s) => isLobInput(s))).toBe(true);
  });

  it('the neutral input is "nothing pressed": applying it changes nothing', () => {
    const st = arena({ ducks: [30, 120] });
    const before = turnDigest(st);
    const frozen = JSON.stringify({ ...st, cells: 0, rng: 0 });
    applyLobInput(st, 0, LOB_CODEC.neutral);
    applyLobInput(st, 1, LOB_CODEC.neutral);
    expect(turnDigest(st)).toBe(before);
    expect(JSON.stringify({ ...st, cells: 0, rng: 0 })).toBe(frozen);
  });

  it.each<[string, number[]]>([
    ['an unknown tag', [99, 0, 0, 0, 0, 0]],
    ['an angle of 181', [6, 181, 0, 50, 0, 0]],
    ['a shot with no power', [6, 45, 0, 0, 0, 0]],
    ['a shot with power 101', [6, 45, 0, 101, 0, 0]],
    ['a seventh bread', [6, 45, 0, 50, 0, 6]],
    ['a set with a bad bread', [1, 45, 0, 50, 0, 9]],
    ['a pick of bread 200', [2, 0, 0, 0, 0, 200]],
    ['a step of two breads', [3, 2, 0, 0, 0, 0]],
    ['a waddle of 300 pixels', [4, 44, 1, 0, 0, 0]],
    ['a pull from far off the map', [7, 0x10, 0x27, 0, 0, 0]],
    ['a pull with a power of 101', [7, 0, 0, 0, 0, 229]],
    ['a press on a card that is not there', [7, 0, 0, 0, 0x80, 0]],
  ])('bytes from a peer are checked: %s is refused', (_name, bytes) => {
    const view = new DataView(Uint8Array.from(bytes).buffer);
    expect(() => LOB_CODEC.decode(view, 0)).toThrow(RangeError);
  });

  it('refuses to encode what the rules would refuse', () => {
    const view = new DataView(new ArrayBuffer(16));
    expect(() => LOB_CODEC.encode({ kind: 'shot', angle: 500, power: 50, weapon: 0 }, view, 0)).toThrow(RangeError);
    expect(() => LOB_CODEC.encode({ kind: 'shot', angle: 45.5, power: 50, weapon: 0 }, view, 0)).toThrow(RangeError);
  });

  it('reads and writes at any offset without touching its neighbours', () => {
    const bytes = new Uint8Array(20).fill(0xee);
    const view = new DataView(bytes.buffer);
    expect(LOB_CODEC.encode({ kind: 'shot', angle: 123, power: 45, weapon: 4 }, view, 7)).toBe(INPUT_BYTES);
    expect([...bytes.slice(0, 7), ...bytes.slice(13)].every((b) => b === 0xee)).toBe(true);
    expect(LOB_CODEC.decode(view, 7)).toEqual({ input: { kind: 'shot', angle: 123, power: 45, weapon: 4 }, size: INPUT_BYTES });
  });

  it('the turn digest is equal for equal matches and moves when anything the rules read moves', () => {
    const a = arena({ ducks: [30, 120], wind: 3 });
    const b = cloneLob(a);
    expect(turnDigest(b)).toBe(turnDigest(a));
    lob(a, 45, 50, 0);
    lob(b, 45, 50, 0);
    expect(turnDigest(b)).toBe(turnDigest(a));
    const base = turnDigest(a);
    const changed = (edit: (st: typeof a) => void): boolean => {
      const c = cloneLob(a);
      edit(c);
      return turnDigest(c) !== base;
    };
    expect(changed((c) => (c.ducks[1]!.hp -= 1))).toBe(true);
    expect(changed((c) => (c.ducks[0]!.x += 1))).toBe(true);
    expect(changed((c) => (c.wind += 1))).toBe(true);
    expect(changed((c) => (c.cells[0] = 2))).toBe(true);
    expect(changed((c) => (c.waterY -= 2))).toBe(true);
    expect(changed((c) => (c.turn = 0))).toBe(true);
    expect(changed((c) => (c.rng[0]! += 1))).toBe(true);
    expect(changed((c) => (c.ducks[0]!.ammo[1] = 0))).toBe(true);
    // What is only drawn does not count: two peers may be showing different frames.
    expect(changed((c) => (c.frames += 100))).toBe(false);
    expect(changed((c) => (c.banner = null))).toBe(false);
    expect(changed((c) => (c.blasts = []))).toBe(false);
    expect(changed((c) => (c.ducks[0]!.tumble = 9))).toBe(false);
  });
});
