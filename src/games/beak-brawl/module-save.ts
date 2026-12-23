/**
 * Continue-shelf saves: the snapshot of a match in progress, as text. A save exists while a fight
 * is on, or when the mode in force keeps its screen (an Arcade run between fights); menus and plain
 * results have nothing worth coming back to. A fight comes back paused, so nobody is hit while
 * finding their keys again.
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { Phase } from './data.js';
import { KIT, Screen, modeOf, restoreBrawl, snapshotBrawl, type BrawlState } from './module-state.js';

/** Bumped with `meta.saveVersion`. */
export const SAVE_VERSION = 1;

const HEX = '0123456789abcdef';

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += HEX[b >> 4]! + HEX[b & 15]!;
  return out;
}

function fromHex(text: string): Uint8Array {
  if (text.length % 2 !== 0 || text.length > 1 << 17 || !/^[0-9a-f]*$/.test(text)) throw new RangeError('beak-brawl save: not hex');
  const out = new Uint8Array(text.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Whether the mode in force keeps this state although no fight is on (an Arcade run between fights). */
function kept(s: BrawlState): boolean {
  return modeOf(s).keep?.(s, KIT) === true;
}

/** `GameModule.serialize`: null unless a match is being played (or a mode keeps a run going). */
export function serializeBrawl(s: BrawlState): JsonValue | null {
  if (s.attract === 1) return null;
  if (!kept(s) && (s.screen !== Screen.FIGHT || s.fight.phase === Phase.MATCH_END)) return null;
  return { v: SAVE_VERSION, snap: toHex(snapshotBrawl(s)) };
}

/** `GameModule.deserialize`: the saved match, paused, with nothing left to report from before. */
export function deserializeBrawl(data: JsonValue): BrawlState {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new RangeError('beak-brawl save: not an object');
  const save = data as { readonly v?: JsonValue; readonly snap?: JsonValue };
  if (save.v !== SAVE_VERSION || typeof save.snap !== 'string') throw new RangeError('beak-brawl save: wrong version');
  const s = restoreBrawl(fromHex(save.snap));
  if (s.attract === 1 || (s.screen !== Screen.FIGHT && !kept(s))) throw new RangeError('beak-brawl save: not a match');
  if (s.screen === Screen.FIGHT) s.paused = 1;
  s.help = 0;
  s.moves = 0;
  s.movesAt = 0;
  s.pauseAt = 0;
  s.pending.length = 0;
  return s;
}
