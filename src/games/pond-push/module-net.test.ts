import { describe, expect, it } from 'vitest';

import { choiceMatch } from '../../net/games/testkit.js';
import pondPush from './engine.js';
import { POND_NET } from './module-net.js';

const open = (options = {}) => choiceMatch(pondPush, POND_NET, options);

describe('Pond Push with a friend', () => {
  it("a plan is its owner's until both are in; then the same ducks slide on both screens", () => {
    const t = open();
    const [a, b] = [t.screens[0]!, t.screens[1]!];
    a.input({ kind: 'aim', duck: 0, dir: 0, power: 4 });
    a.input({ kind: 'lock' });
    t.run(20);
    expect(a.state.plans[0]![0]).toEqual({ dir: 0, power: 4 });
    expect(b.state.plans[0]!.every((m) => m.power === 0)).toBe(true);
    expect(b.state).toMatchObject({ phase: 'plan', locked: [true, false] });
    b.input({ kind: 'lock' });
    expect(t.runUntil(() => t.screens.every((s) => s.state.phase === 'plan' && s.state.round === a.state.round && s.stats.played === 1), 900)).toBe(true);
    expect(POND_NET.snapshot(a.state)).toEqual(POND_NET.snapshot(b.state));
    expect(t.screens.map((s) => s.stats.corrected)).toEqual([0, 0]);
  });

  it('the clock locks the plan in as it stands', () => {
    const t = open();
    t.screens[0]!.input({ kind: 'aim', duck: 1, dir: 2, power: 3 });
    const before = t.screens[1]!.state.ducks.map((d) => [d.x, d.y]);
    expect(t.runUntil(() => t.screens.every((s) => s.stats.played === 1 && s.state.phase === 'plan'), 30 * 30)).toBe(true);
    const moved = t.screens[1]!.state.ducks.map((d, i) => d.x !== before[i]![0] || d.y !== before[i]![1]);
    expect(moved[1]).toBe(true);
  });

  it('takes a plan for every duck and nothing else', () => {
    const s = open().screens[0]!.state;
    expect(POND_NET.valid(new Uint8Array(s.ducksPer), s)).toBe(true);
    for (const n of [0, s.ducksPer - 1, s.ducksPer + 1]) expect(POND_NET.valid(new Uint8Array(n), s)).toBe(false);
    expect(POND_NET.valid(new Uint8Array(s.ducksPer).fill(255), s)).toBe(false);
  });
});
