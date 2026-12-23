import { describe, expect, it } from 'vitest';
import { MAX_LINK_ID } from '../contracts/surface.js';
import { createGraphemePool, createLinkTable, isSafeOscText } from './surface-tables.js';

describe('createGraphemePool()', () => {
  it('hands out dense ids in first-use order and reuses them', () => {
    const pool = createGraphemePool();
    expect(pool.intern('👩‍💻')).toBe(0);
    expect(pool.intern('e\u0301')).toBe(1);
    expect(pool.intern('👩‍💻')).toBe(0);
    expect(pool.size).toBe(2);
    expect(pool.get(1)).toBe('e\u0301');
  });

  it("returns '' for unknown ids", () => {
    const pool = createGraphemePool();
    pool.intern('x\u0301');
    for (const id of [-1, 1, 0.5, Number.NaN, 2 ** 40]) expect(pool.get(id)).toBe('');
  });

  it('forgets everything on clear()', () => {
    const pool = createGraphemePool();
    pool.intern('a\u0301');
    pool.clear();
    expect(pool.size).toBe(0);
    expect(pool.get(0)).toBe('');
    expect(pool.intern('b\u0301')).toBe(0);
  });
});

describe('isSafeOscText()', () => {
  it('rejects C0, C1 and DEL', () => {
    expect(isSafeOscText('https://example.com/a?b=c#d')).toBe(true);
    expect(isSafeOscText('https://例え.jp/')).toBe(true);
    for (const bad of ['a\x07b', 'a\x1b\\', 'a\x7f', 'a\x9cb', '\n']) expect(isSafeOscText(bad)).toBe(false);
  });
});

describe('createLinkTable()', () => {
  it('hands out ids from 1 and reuses them per (uri, id) pair', () => {
    const links = createLinkTable();
    expect(links.intern('https://a.example')).toBe(1);
    expect(links.intern('https://b.example')).toBe(2);
    expect(links.intern('https://a.example')).toBe(1);
    expect(links.intern('https://a.example', 'x')).toBe(3);
    expect(links.intern('https://a.example', 'x')).toBe(3);
    expect(links.get(3)).toEqual({ uri: 'https://a.example', id: 'x' });
    expect(links.get(1)).toEqual({ uri: 'https://a.example' });
    expect(links.get(0)).toBeUndefined();
    expect(links.get(4)).toBeUndefined();
    expect(links.size).toBe(3);
  });

  it('returns 0 for targets that cannot be sent safely', () => {
    const links = createLinkTable();
    expect(links.intern('')).toBe(0);
    expect(links.intern('https://evil.example\x1b]8;;x\x07')).toBe(0);
    expect(links.intern('https://ok.example', 'a:b')).toBe(0);
    expect(links.intern('https://ok.example', 'a;b')).toBe(0);
    expect(links.intern('https://ok.example', 'a\nb')).toBe(0);
    expect(links.size).toBe(0);
  });

  it('returns 0 once full and keeps existing ids', () => {
    const links = createLinkTable();
    for (let i = 0; i < MAX_LINK_ID; i++) links.intern(`https://x.example/${i}`);
    expect(links.size).toBe(MAX_LINK_ID);
    expect(links.intern('https://x.example/new')).toBe(0);
    expect(links.intern('https://x.example/0')).toBe(1);
    links.clear();
    expect(links.intern('https://x.example/new')).toBe(1);
  });

  it('freezes the targets it returns', () => {
    const links = createLinkTable();
    const target = links.get(links.intern('https://a.example'))!;
    expect(Object.isFrozen(target)).toBe(true);
  });
});
