import { describe, expect, it } from 'vitest';

import { turnMatch } from '../../net/games/testkit.js';
import breadLobbers from './engine.js';
import { LOB_NET } from './net-seat.js';

const open = (options = {}) => turnMatch(breadLobbers, LOB_NET, options);
const ready = (t: ReturnType<typeof open>): boolean => t.screens.every((s) => s.waitingFor.length > 0 || s.over);

describe('Bread Lobbers with a friend', () => {
  it('starts past the how-to-play card; aiming stays on this screen, the throw lands the same on both', () => {
    const t = open({ seed: 7 });
    const [a, b] = [t.screens[0]!, t.screens[1]!];
    expect(a.state.phase).toBe('aim');
    const angle = b.state.ducks[0]!.angle;
    a.input({ kind: 'aim', da: 5, dp: 5 });
    t.run(3);
    expect(a.state.ducks[0]!.angle).not.toBe(angle);
    expect(b.state.ducks[0]!.angle).toBe(angle);
    a.input({ kind: 'fire' });
    expect(t.runUntil(() => b.state.phase === 'flight', 60)).toBe(true);
    expect(t.runUntil(() => ready(t) && a.waitingFor[0] === 1 && b.waitingFor[0] === 1, 2000)).toBe(true);
    expect(LOB_NET.snapshot(a.state)).toEqual(LOB_NET.snapshot(b.state));
    expect(t.screens.map((s) => s.stats.corrected)).toEqual([0, 0]);
  });

  it('a throw pressed while the duck still waddles goes right after it', () => {
    const t = open({ seed: 7 });
    const [a, b] = [t.screens[0]!, t.screens[1]!];
    const x = a.state.ducks[0]!.x;
    a.input({ kind: 'walk', dx: 3 });
    t.run(1);
    a.input({ kind: 'fire' });
    expect(t.runUntil(() => b.state.phase === 'flight', 120)).toBe(true);
    expect(b.state.ducks[0]!.x).toBeGreaterThan(x);
  });

  it('the slingshot: the drag is this player\'s, letting go throws', () => {
    const t = open({ seed: 9 });
    const [a, b] = [t.screens[0]!, t.screens[1]!];
    const { x, y } = a.state.ducks[0]!;
    a.input({ kind: 'pull', phase: 'start', x, y: y - 3 });
    a.input({ kind: 'pull', phase: 'move', x: x - 16, y: y + 8 });
    t.run(3);
    expect(a.state.pull).not.toBeNull();
    expect(b.state.pull).toBeNull();
    a.input({ kind: 'pull', phase: 'end', x: x - 16, y: y + 8 });
    expect(t.runUntil(() => b.state.phase === 'flight', 120)).toBe(true);
  });

  it('a drag whose end was lost in a hold does not hold the duck: the next step goes out like any other', () => {
    const t = open({ seed: 9 });
    const [a, b] = [t.screens[0]!, t.screens[1]!];
    const { x, y } = a.state.ducks[0]!;
    a.input({ kind: 'pull', phase: 'start', x, y: y - 3 });
    a.input({ kind: 'pull', phase: 'move', x: x - 16, y: y + 8 });
    t.run(3);
    expect(a.state.pull).not.toBeNull();
    a.input({ kind: 'walk', dx: 2 });
    expect(t.runUntil(() => b.state.ducks[0]!.x === x + 2 && b.state.walk === 0, 120)).toBe(true);
    expect([a.state.ducks[0]!.x, a.state.pull]).toEqual([x + 2, null]);
    expect(t.screens.map((s) => s.stats.corrected)).toEqual([0, 0]);
  });

  it('the power gauge is this player\'s own, and the throw carries what it says', () => {
    const t = open({ seed: 9 });
    const [a, b] = [t.screens[0]!, t.screens[1]!];
    a.input({ kind: 'pull', phase: 'press', x: 0, y: 0, power: 20 });
    a.input({ kind: 'pull', phase: 'move', x: 0, y: 0, power: 31 });
    a.input({ kind: 'pull', phase: 'end', x: 0, y: 0, power: 31 });
    t.run(3);
    expect([a.state.ducks[0]!.power, b.state.ducks[0]!.power, a.state.phase]).toEqual([31, 55, 'aim']);
    a.input({ kind: 'throw' });
    expect(t.runUntil(() => b.state.phase === 'flight', 60)).toBe(true);
    expect(b.state.last!.power).toBe(31);
  });

  it('when the seconds of a turn are up the turn passes, on the word of the player whose turn it is', () => {
    const t = open({ seed: 11 });
    expect(t.runUntil(() => t.screens.every((s) => s.waitingFor[0] === 1), 30 * 25)).toBe(true);
    expect(t.runUntil(() => t.screens.every((s) => s.waitingFor[0] === 0), 30 * 25)).toBe(true);
    expect(t.links.every((l) => l.ended === undefined)).toBe(true);
    expect(t.screens.map((s) => s.stats)).toEqual([{ played: 2, corrected: 0 }, { played: 2, corrected: 0 }]);
  });
});
