import { describe, expect, it } from 'vitest';

import { checkInputCodec } from '../../engine/game/sim.js';
import {
  END_AGAIN,
  END_MAX,
  END_SETUP,
  IN_ALL,
  IN_BOOST,
  IN_CLICK,
  IN_GO,
  IN_HOLD,
  IN_LEFT,
  IN_PAUSE,
  IN_REL,
  IN_STEER_LEFT,
  IN_STEER_RIGHT,
  IN_UP,
  INPUT_BYTES,
  SETUP_MAX,
  SETUP_START,
  WAKE_CODEC,
  endCommand,
  isWakeInput,
  setupCommand,
  withEndCommand,
  withSetupCommand,
} from './module-input.js';

describe('the input and its codec', () => {
  it('survives the wire for every kind of input', () => {
    const samples = [
      IN_UP,
      IN_LEFT | IN_BOOST,
      IN_REL | IN_STEER_RIGHT | IN_HOLD,
      IN_GO,
      IN_PAUSE,
      withSetupCommand(IN_CLICK, SETUP_START),
      withSetupCommand(IN_CLICK, 9),
      withEndCommand(IN_CLICK, END_SETUP),
      withEndCommand(withSetupCommand(IN_CLICK, SETUP_MAX), END_MAX),
    ];
    expect(checkInputCodec(WAKE_CODEC, samples)).toEqual([]);
    expect(WAKE_CODEC.size).toBe(INPUT_BYTES);
    expect(WAKE_CODEC.neutral).toBe(0);
  });

  it('packs the card commands next to the keys without disturbing them', () => {
    const v = withEndCommand(withSetupCommand(IN_UP | IN_CLICK, 12), END_AGAIN);
    expect(setupCommand(v)).toBe(12);
    expect(endCommand(v)).toBe(END_AGAIN);
    expect(v & IN_UP).toBe(IN_UP);
    expect(v & IN_CLICK).toBe(IN_CLICK);
    expect(setupCommand(0)).toBe(0);
    expect(endCommand(0)).toBe(0);
    // A second command replaces the first; the keys stay.
    expect(setupCommand(withSetupCommand(v, 3))).toBe(3);
    expect(endCommand(withEndCommand(v, END_SETUP))).toBe(END_SETUP);
  });

  it('accepts only integers inside the mask that make sense', () => {
    expect(isWakeInput(0)).toBe(true);
    expect(isWakeInput(IN_UP | IN_LEFT | IN_BOOST | IN_GO | IN_PAUSE)).toBe(true);
    expect(isWakeInput(IN_ALL + 1)).toBe(false);
    expect(isWakeInput(-1)).toBe(false);
    expect(isWakeInput(1.5)).toBe(false);
    expect(isWakeInput('1')).toBe(false);
    expect(isWakeInput(undefined)).toBe(false);
    // Steering both ways at once, and commands past the last control, are not inputs.
    expect(isWakeInput(IN_REL | IN_STEER_LEFT | IN_STEER_RIGHT)).toBe(false);
    expect(isWakeInput(IN_ALL)).toBe(false);
    expect(isWakeInput((SETUP_MAX + 1) << 12)).toBe(false);
    expect(isWakeInput((END_MAX + 1) << 17)).toBe(false);
  });

  it('refuses bytes that are no input', () => {
    const bytes = new DataView(new ArrayBuffer(8));
    expect(() => WAKE_CODEC.decode(bytes, 6)).toThrow(RangeError);
    bytes.setUint8(0, 0xff);
    bytes.setUint8(1, 0xff);
    bytes.setUint8(2, 0xff);
    expect(() => WAKE_CODEC.decode(bytes, 0)).toThrow(RangeError);
    // An input that is none goes out as "nothing pressed".
    const out = new DataView(new ArrayBuffer(8));
    WAKE_CODEC.encode(IN_ALL + 1, out, 0);
    expect(WAKE_CODEC.decode(out, 0).input).toBe(0);
    expect(() => WAKE_CODEC.encode(IN_UP, out, 6)).toThrow(RangeError);
  });
});
