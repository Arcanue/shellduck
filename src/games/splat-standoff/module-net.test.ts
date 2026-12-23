import { describe, expect, it } from 'vitest';

import { choiceMatch } from '../../net/games/testkit.js';
import splatStandoff from './engine.js';
import { SPLAT_NET } from './module-net.js';
import { planCode } from './rules.js';

const open = (options = {}) => choiceMatch(splatStandoff, SPLAT_NET, options);

describe('Splat Standoff with a friend', () => {
  it('no card before the first round; the friend shows as ready, never where', () => {
    const t = open();
    const [a, b] = [t.screens[0]!, t.screens[1]!];
    expect(a.state).toMatchObject({ phase: 'place', howto: -1 });
    a.input({ kind: 'cursor', dir: 1 });
    a.input({ kind: 'lock' });
    t.run(20);
    expect(b.state.sealed).toEqual([true, false]);
    expect(b.state.commits).toEqual([null, null]);
    expect(b.state.ducks[0]!.pos).toBe(-1);
    b.input({ kind: 'lock' });
    expect(t.runUntil(() => t.screens.every((s) => s.state.phase === 'plan'), 600)).toBe(true);
    expect(a.state.ducks.map((d) => d.pos)).toEqual(b.state.ducks.map((d) => d.pos));
  });

  it('a plan the rules do not allow there is refused, wherever it comes from', () => {
    const t = open();
    const s = t.screens[0]!.state;
    const code = (spot: number, action: 'place' | 'shoot', target: number): number => planCode({ spot, action, target });
    expect(SPLAT_NET.valid(Uint8Array.of(code(2, 'place', -1), 0), s, 0)).toBe(true);
    expect(SPLAT_NET.valid(Uint8Array.of(code(2, 'shoot', 1), 0), s, 0)).toBe(false);
    for (const bytes of [[], [255, 0], [code(2, 'place', -1)], [code(2, 'place', -1), 2], [code(2, 'place', -1), 0, 0]]) expect(SPLAT_NET.valid(Uint8Array.from(bytes), s, 0), String(bytes)).toBe(false);
  });

  it('counts a plan the clock made as late, on both computers', () => {
    const t = open();
    t.screens[0]!.input({ kind: 'lock' });
    expect(t.runUntil(() => t.screens.every((s) => s.stats.played === 1 && s.state.phase === 'plan'), 30 * 30)).toBe(true);
    for (const s of t.screens) expect(s.state.stats.map((x) => [x.acted, x.late])).toEqual([[1, 0], [0, 1]]);
  });
});
