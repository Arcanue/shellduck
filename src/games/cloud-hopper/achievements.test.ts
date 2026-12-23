// Every hub-evaluated rule of Cloud Hopper's achievements can fire from what the game really emits: its bot flies, and a duck nobody steers falls.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { cloudHopper } from './engine.js';

describe('cloud-hopper achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [playTape({ game: cloudHopper, frames: 20_000 }), playTape({ game: cloudHopper, input: (_state, frame) => (frame === 0 ? 'flap' : undefined) })];
    expect(silentRules('cloud-hopper', ACHIEVEMENTS, tapes)).toEqual([]);
  });
});
