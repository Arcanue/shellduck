import { describe, expect, it } from 'vitest';

import { choiceMatch } from '../../net/games/testkit.js';
import rps from './engine.js';
import { RPS_NET } from './module-net.js';

describe('Rock Paper Scissors with a friend', () => {
  it('counts down once both have thrown, shows both throws at once, and goes to three', () => {
    const t = choiceMatch(rps, RPS_NET);
    const [a, b] = [t.screens[0]!, t.screens[1]!];
    // Enter throws what the cursor is on; the cursor is this player's.
    a.input({ kind: 'move', dir: 1 });
    a.input({ kind: 'confirm' });
    t.run(20);
    const mine = a.state.hidden[0];
    expect(mine).toBeGreaterThanOrEqual(0);
    expect(b.state).toMatchObject({ phase: 'choose', locked: [true, false], hidden: [-1, -1] });
    b.input({ kind: 'throw', move: (mine + 1) % 3 });
    expect(t.runUntil(() => b.state.phase === 'reveal' && a.state.phase === 'reveal', 200)).toBe(true);
    expect(a.state.shown).toEqual([mine, (mine + 1) % 3]);
    expect(b.state.shown).toEqual(a.state.shown);
    expect(a.state.score).toEqual([0, 1]);
    // A throw during the reveal goes on and is thrown in the next round.
    t.run(40);
    b.input({ kind: 'throw', move: 2 });
    expect(t.runUntil(() => a.state.phase === 'choose' && a.state.locked[1], 200)).toBe(true);
  });
});
