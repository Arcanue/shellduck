/**
 * The shared interning tables a surface's cells point into: the grapheme pool (multi-code-point
 * clusters in one GLYPH word) and the hyperlink table (OSC 8 targets in 16 META bits).
 *
 * Both hand out dense ids in first-use order and never reuse an id until `clear()`, so the
 * presenter can compare GLYPH and META words with `===` and look strings up only when it encodes.
 */

import { MAX_LINK_ID, type GraphemePool, type LinkTable, type LinkTarget } from '../contracts/surface.js';

/** Largest grapheme id (the 31 bits below GRAPHEME_FLAG). */
const MAX_GRAPHEME_ID = 0x7fffffff;

/** An empty grapheme pool. */
export function createGraphemePool(): GraphemePool {
  let ids = new Map<string, number>();
  let strings: string[] = [];
  let generation = 0;
  return {
    intern(grapheme: string): number {
      let id = ids.get(grapheme);
      if (id === undefined) {
        id = strings.length;
        if (id > MAX_GRAPHEME_ID) throw new RangeError('grapheme pool exhausted; the host must clear it');
        strings.push(grapheme);
        ids.set(grapheme, id);
      }
      return id;
    },
    get(id: number): string {
      return Number.isInteger(id) && id >= 0 && id < strings.length ? strings[id]! : '';
    },
    get size(): number {
      return strings.length;
    },
    get generation(): number {
      return generation;
    },
    clear(): void {
      ids = new Map();
      strings = [];
      generation++;
    },
  };
}

/**
 * True when a string may appear inside an OSC 8 sequence: no C0/C1 controls or DEL (they would end
 * the sequence early or inject another one).
 */
export function isSafeOscText(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || (c >= 0x7f && c < 0xa0)) return false;
  }
  return true;
}

/**
 * An empty hyperlink table. `intern` returns 0 when full and for a target that could not be sent
 * safely (contracts/surface.ts LinkTable): the text still renders, just without the link.
 */
export function createLinkTable(): LinkTable {
  let ids = new Map<string, number>();
  let targets: LinkTarget[] = [];
  let generation = 0;
  return {
    intern(uri: string, id?: string): number {
      if (uri === '' || !isSafeOscText(uri)) return 0;
      if (id !== undefined && (!isSafeOscText(id) || id.includes(':') || id.includes(';'))) return 0;
      const key = id === undefined ? uri : `${uri}\u0000${id}`;
      let n = ids.get(key);
      if (n === undefined) {
        if (targets.length >= MAX_LINK_ID) return 0;
        targets.push(Object.freeze(id === undefined ? { uri } : { uri, id }));
        n = targets.length;
        ids.set(key, n);
      }
      return n;
    },
    get(id: number): LinkTarget | undefined {
      return Number.isInteger(id) && id >= 1 && id <= targets.length ? targets[id - 1] : undefined;
    },
    get size(): number {
      return targets.length;
    },
    get generation(): number {
      return generation;
    },
    clear(): void {
      ids = new Map();
      targets = [];
      generation++;
    },
  };
}
