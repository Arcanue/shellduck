// Every hub-evaluated rule of Byte Runner's achievements can fire from what the game really emits: its bot clears the four levels, and a robot bounces along four bugs.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { byteRunner } from './engine.js';

describe('byte-runner achievements', () => {
  it('every rule fires from the events of real play', () => {
    const swarm = playTape({
      game: byteRunner,
      prepare: (state) => {
        state.phase = 'play';
        const g = state.g;
        const bug = g.world.enemies[0]!;
        g.world.enemies = [0, 1, 2, 3].map(() => ({ ...bug, kind: 'walker', vx: 0, x: g.player.x, y: g.player.y }));
        g.player.y -= 9;
        g.player.onGround = false;
        g.invuln = 60;
      },
      // Four stomps, then the last life goes in a pit: the run's longest chain comes with its result.
      input: (state) => {
        if (state.maxChain >= 4 && state.phase === 'play') Object.assign(state.g, { lives: 1, player: { ...state.g.player, y: 999 } });
        return undefined;
      },
    });
    const tapes = [playTape({ game: byteRunner, level: 'normal' }), swarm];
    expect(silentRules('byte-runner', ACHIEVEMENTS, tapes)).toEqual([]);
  }, 60_000);
});
