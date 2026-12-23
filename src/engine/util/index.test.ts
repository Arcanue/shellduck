import { describe, expect, it } from 'vitest';
import { NotImplementedError, assertNever, createRegistry, notImplemented } from './index.js';

describe('notImplemented()', () => {
  it('throws a NotImplementedError naming the feature', () => {
    expect(() => notImplemented('render.createSurface')).toThrow(NotImplementedError);
    try {
      notImplemented('loop.systemClock');
    } catch (e) {
      expect(e).toBeInstanceOf(NotImplementedError);
      expect((e as NotImplementedError).feature).toBe('loop.systemClock');
      expect((e as Error).message).toBe('loop.systemClock is not implemented yet');
      expect((e as Error).name).toBe('NotImplementedError');
    }
  });
});

describe('assertNever()', () => {
  it('throws on values that slipped past the type system', () => {
    expect(() => assertNever('surprise' as never, 'route')).toThrow('unexpected route: "surprise"');
  });
});

describe('createRegistry()', () => {
  interface Item {
    readonly id: string;
    readonly n: number;
  }
  const make = () => createRegistry<Item>('widget', (item) => item.id);

  it('registers, looks up and lists in registration order', () => {
    const r = make();
    r.register({ id: 'b', n: 1 });
    r.register({ id: 'a', n: 2 });
    expect(r.kind).toBe('widget');
    expect(r.get('a')?.n).toBe(2);
    expect(r.has('c')).toBe(false);
    expect(r.list().map((i) => i.id)).toEqual(['b', 'a']);
  });

  it('refuses duplicate ids unless replacing, and keeps the position on replace', () => {
    const r = make();
    r.register({ id: 'a', n: 1 });
    r.register({ id: 'b', n: 1 });
    expect(() => r.register({ id: 'a', n: 2 })).toThrow('widget "a" is already registered');
    r.register({ id: 'a', n: 3 }, { replace: true });
    expect(r.list().map((i) => `${i.id}${i.n}`)).toEqual(['a3', 'b1']);
  });

  it('rejects empty ids', () => {
    expect(() => make().register({ id: '', n: 0 })).toThrow('widget id is empty');
  });

  it('unregisters only its own registration', () => {
    const r = make();
    const first = r.register({ id: 'a', n: 1 });
    const second = r.register({ id: 'a', n: 2 }, { replace: true });
    first();
    expect(r.get('a')?.n).toBe(2);
    second();
    expect(r.has('a')).toBe(false);
  });

  it('caches list() between changes and notifies listeners', () => {
    const r = make();
    let calls = 0;
    const off = r.onChange(() => calls++);
    r.register({ id: 'a', n: 1 });
    const list = r.list();
    expect(r.list()).toBe(list);
    expect(Object.isFrozen(list)).toBe(true);
    r.register({ id: 'b', n: 1 });
    expect(r.list()).not.toBe(list);
    expect(calls).toBe(2);
    off();
    r.register({ id: 'c', n: 1 });
    expect(calls).toBe(2);
  });
});
