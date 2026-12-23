/**
 * Bread Lobbers on the wire (LAN class A, "turn lockstep, host validates": synthesis §3.10).
 *
 * A turn needs very little: the thrower's peer sends its inputs (or just one `shot`: angle, power
 * and bread), every peer applies them at the same step, and the flight that follows is the same
 * everywhere because the simulation is integer-only. Two things make that checkable:
 *
 * - `LOB_CODEC` packs any input into six bytes and refuses anything out of range on the way back in
 *   (peers are untrusted).
 * - `turnDigest` is a 32-bit digest of everything the rules read. Peers compare it when a turn ends;
 *   a host that gets a different digest from a peer knows that peer has left the shared match.
 *
 * The relay itself (who sends what when) is the net stream's; nothing here opens a socket.
 */

import type { InputCodec } from '../../engine/contracts/index.js';
import { MAP_H, MAP_W, MAX_ANGLE, MAX_POWER, MIN_ANGLE, MIN_POWER, WEAPON_COUNT } from './rules.js';
import { TAP_ALL, type LobGame, type LobInput, type PullPhase } from './types.js';

/** Bytes per input: a tag, two signed 16-bit numbers and one byte. */
export const INPUT_BYTES = 6;

const TAGS = Object.freeze(['aim', 'set', 'weapon', 'cycle', 'walk', 'fire', 'shot', 'pull-start', 'pull-move', 'pull-end', 'pull-cancel', 'pass', 'next', 'pause', 'help', 'throw', 'setup', 'pull-press'] as const);
const TAG: Readonly<Record<string, number>> = Object.freeze(Object.fromEntries(TAGS.map((t, i) => [t, i])));
/** `set` without a kind of bread. */
const NO_WEAPON = 255;
/** Largest setup choice a `pull` may carry (types.ts `setupPick`); the byte holds `pick + 1`, 0 for none, or POWER_AT and a power. */
const MAX_PICK = 79;
const POWER_AT = 128;
/** `pull.card` rides above the pointer's row, ten bits up (a row takes nine and may be negative). */
const CARD_STEP = 1 << 10;
const I16_MIN = -32768;
const I16_MAX = 32767;

const NEUTRAL: LobInput = Object.freeze({ kind: 'aim', da: 0, dp: 0 });

function within(v: number, min: number, max: number, what: string): number {
  if (!Number.isInteger(v) || v < min || v > max) throw new RangeError(`bread-lobbers input: ${what} out of range`);
  return v;
}

export const LOB_CODEC: InputCodec<LobInput> = Object.freeze({
  size: INPUT_BYTES,
  neutral: NEUTRAL,
  encode(input: LobInput, out: DataView, offset: number): number {
    let tag: number;
    let a = 0;
    let b = 0;
    let c = 0;
    switch (input.kind) {
      case 'aim':
        tag = TAG['aim']!;
        a = within(input.da, I16_MIN, I16_MAX, 'da');
        b = within(input.dp, I16_MIN, I16_MAX, 'dp');
        break;
      case 'set':
        tag = TAG['set']!;
        a = within(input.angle, MIN_ANGLE, MAX_ANGLE, 'angle');
        b = within(input.power, MIN_POWER, MAX_POWER, 'power');
        c = input.weapon === undefined ? NO_WEAPON : within(input.weapon, 0, WEAPON_COUNT - 1, 'weapon');
        break;
      case 'weapon':
        tag = TAG['weapon']!;
        c = within(input.weapon, 0, WEAPON_COUNT - 1, 'weapon');
        break;
      case 'cycle':
        tag = TAG['cycle']!;
        a = within(input.dir, -1, 1, 'dir');
        break;
      case 'walk':
        tag = TAG['walk']!;
        a = within(input.dx, -MAP_W, MAP_W, 'dx');
        break;
      case 'shot':
        tag = TAG['shot']!;
        a = within(input.angle, MIN_ANGLE, MAX_ANGLE, 'angle');
        b = within(input.power, MIN_POWER, MAX_POWER, 'power');
        c = within(input.weapon, 0, WEAPON_COUNT - 1, 'weapon');
        break;
      case 'pull':
        tag = TAG[`pull-${input.phase}`]!;
        a = within(input.x, -MAP_W, 2 * MAP_W, 'x');
        b = within(input.y, -MAP_H, 2 * MAP_H, 'y') + CARD_STEP * within(input.card ?? 0, 0, TAP_ALL, 'card');
        if (input.pick !== undefined && input.power !== undefined) throw new RangeError('bread-lobbers input: a pick and a power');
        if (input.pick !== undefined) c = within(input.pick, 0, MAX_PICK, 'pick') + 1;
        else if (input.power !== undefined) c = POWER_AT + within(input.power, MIN_POWER, MAX_POWER, 'power');
        break;
      default:
        tag = TAG[input.kind]!;
        break;
    }
    out.setUint8(offset, tag);
    out.setInt16(offset + 1, a, true);
    out.setInt16(offset + 3, b, true);
    out.setUint8(offset + 5, c);
    return INPUT_BYTES;
  },
  decode(src: DataView, offset: number): { readonly input: LobInput; readonly size: number } {
    const name = TAGS[src.getUint8(offset)];
    const a = src.getInt16(offset + 1, true);
    const b = src.getInt16(offset + 3, true);
    const c = src.getUint8(offset + 5);
    let input: LobInput;
    switch (name) {
      case 'aim':
        input = { kind: 'aim', da: a, dp: b };
        break;
      case 'set':
        input =
          c === NO_WEAPON
            ? { kind: 'set', angle: within(a, MIN_ANGLE, MAX_ANGLE, 'angle'), power: within(b, MIN_POWER, MAX_POWER, 'power') }
            : { kind: 'set', angle: within(a, MIN_ANGLE, MAX_ANGLE, 'angle'), power: within(b, MIN_POWER, MAX_POWER, 'power'), weapon: within(c, 0, WEAPON_COUNT - 1, 'weapon') };
        break;
      case 'weapon':
        input = { kind: 'weapon', weapon: within(c, 0, WEAPON_COUNT - 1, 'weapon') };
        break;
      case 'cycle':
        if (a !== 1 && a !== -1) throw new RangeError('bread-lobbers input: dir out of range');
        input = { kind: 'cycle', dir: a };
        break;
      case 'walk':
        input = { kind: 'walk', dx: within(a, -MAP_W, MAP_W, 'dx') };
        break;
      case 'shot':
        input = { kind: 'shot', angle: within(a, MIN_ANGLE, MAX_ANGLE, 'angle'), power: within(b, MIN_POWER, MAX_POWER, 'power'), weapon: within(c, 0, WEAPON_COUNT - 1, 'weapon') };
        break;
      case 'pull-start':
      case 'pull-press':
      case 'pull-move':
      case 'pull-end':
      case 'pull-cancel': {
        const card = within((b + (CARD_STEP >> 1)) >> 10, 0, TAP_ALL, 'card');
        input = {
          kind: 'pull',
          phase: name.slice(5) as PullPhase,
          x: within(a, -MAP_W, 2 * MAP_W, 'x'),
          y: within(b - card * CARD_STEP, -MAP_H, 2 * MAP_H, 'y'),
          ...(c === 0 ? {} : c > POWER_AT ? { power: within(c - POWER_AT, MIN_POWER, MAX_POWER, 'power') } : { pick: within(c - 1, 0, MAX_PICK, 'pick') }),
          ...(card === 0 ? {} : { card }),
        };
        break;
      }
      case 'fire':
      case 'throw':
      case 'setup':
      case 'pass':
      case 'next':
      case 'pause':
      case 'help':
        input = { kind: name };
        break;
      default:
        throw new RangeError('bread-lobbers input: unknown tag');
    }
    return { input, size: INPUT_BYTES };
  },
});

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/**
 * A 32-bit digest of everything the rules read: the banks, the pond, every duck, the wind, the turn,
 * bread in the air, the RNGs, who plays each duck and the turn limit. Counters that are only drawn
 * (puffs, banners, tumbles) are left out, so two peers that drew different frames of the same match
 * still agree.
 */
export function turnDigest(st: LobGame): number {
  let h = FNV_OFFSET;
  const mixIn = (v: number): void => {
    h = Math.imul(h ^ (v & 0xff), FNV_PRIME);
    h = Math.imul(h ^ ((v >>> 8) & 0xff), FNV_PRIME);
    h = Math.imul(h ^ ((v >>> 16) & 0xff), FNV_PRIME);
    h = Math.imul(h ^ ((v >>> 24) & 0xff), FNV_PRIME);
  };
  for (let i = 0; i < 4; i++) mixIn(st.rng[i]!);
  // Who plays each duck and the house ducks' dice decide throws still to come.
  for (let i = 0; i < 4; i++) mixIn(st.houseRng[i]!);
  for (let i = 0; i < st.seats; i++) mixIn((st.ctrl[i]! << 8) | st.levels[i]!);
  mixIn(st.turnSteps);
  mixIn(st.seats);
  mixIn(st.round);
  mixIn(st.waterY);
  mixIn(st.turn);
  mixIn(st.turnCount);
  mixIn(st.wind);
  mixIn(st.timer);
  mixIn(st.winner);
  mixIn(['ready', 'aim', 'flight', 'settle', 'over'].indexOf(st.phase));
  for (const d of st.ducks) {
    mixIn(d.x);
    mixIn(d.y);
    mixIn(d.hp);
    mixIn(d.out);
    mixIn(d.angle);
    mixIn(d.power);
    mixIn(d.weapon);
    mixIn(d.fuel);
    mixIn(d.soggy ? 1 : 0);
    mixIn(d.shove);
    mixIn(d.fall);
    for (const n of d.ammo) mixIn(n);
  }
  for (const s of st.shots) {
    mixIn(s.live ? 1 : 0);
    mixIn(s.kind);
    mixIn(s.x);
    mixIn(s.y);
    mixIn(s.vx);
    mixIn(s.vy);
    mixIn(s.bounces);
    mixIn(s.dig);
  }
  const cells = st.cells;
  for (let i = 0; i < cells.length; i++) h = Math.imul(h ^ cells[i]!, FNV_PRIME);
  return h >>> 0;
}
