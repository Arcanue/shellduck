import { describe, expect, it } from 'vitest';
import type { Key } from 'ink';
import { keysOf, splitKeys } from './hooks.js';

const key = (k: Partial<Key> = {}) => ({ ctrl: false, meta: false, ...k }) as Key;

describe('splitKeys', () => {
  it('passes single keys through untouched', () => {
    const k = key({ upArrow: true });
    expect(splitKeys('', k)).toEqual([['', k]]);
    expect(splitKeys('a', key())).toEqual([['a', key()]]);
  });

  it('splits a burst of printable keys into one key each', () => {
    expect(splitKeys('jjj', key()).map(([i]) => i)).toEqual(['j', 'j', 'j']);
    expect(splitKeys('12', key()).map(([i]) => i)).toEqual(['1', '2']);
  });

  it('turns Enter, Tab and Backspace inside a burst into their keys', () => {
    const got = splitKeys('a\r\t\x7f', key());
    expect(got[0]![0]).toBe('a');
    expect(got[1]![1].return).toBe(true);
    expect(got[2]![1].tab).toBe(true);
    expect(got[3]![1].backspace).toBe(true);
  });

  it('keeps ctrl/meta combos whole, and marks capitals as shifted', () => {
    expect(splitKeys('ab', key({ ctrl: true }))).toHaveLength(1);
    expect(splitKeys('aB', key())[1]![1].shift).toBe(true);
  });
});

describe('keysOf', () => {
  // A kitty Enter release that leaks into a classic game at the hand-over (the hub runs with event
  // types on) must not act as a second Enter. Ink parses CSI 13;1:3u as `return` with this type.
  it('drops a key release, keeps presses and repeats', () => {
    expect(keysOf('\r', key({ return: true, eventType: 'release' }))).toEqual([]);
    expect(keysOf('x', key({ eventType: 'release' }))).toEqual([]);
    expect(keysOf('\r', key({ return: true, eventType: 'press' }))).toHaveLength(1);
    expect(keysOf('j', key({ eventType: 'repeat' }))).toEqual([['j', key({ eventType: 'repeat' })]]);
    expect(keysOf('12', key()).map(([i]) => i)).toEqual(['1', '2']);
  });
});
