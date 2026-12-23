/**
 * Continue-shelf saves for Splash Arena (contracts/game.ts `serialize`/`deserialize`,
 * `meta.saveVersion`).
 *
 * A save is the binary snapshot (snapshot.ts) as a hex string, wrapped with a version: the snapshot
 * already holds everything a match is, and `restoreSplash` already range-checks every field, which a
 * save from disk needs just as much as bytes from a LAN peer. The setup card and the match card
 * start over for free, so there is nothing to save there, and a picker preview is never saved.
 *
 * A resumed match comes back unpaused and with its cards closed: the host holds a real-time game
 * continued from a save behind its own pause menu.
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { Phase, type SplashState } from './rules.js';
import { restoreSplash, snapshotSplash } from './snapshot.js';

/** Version of the save wrapper (meta.saveVersion). */
export const SAVE_VERSION = 1;
/** A snapshot is under 3 KB; anything much longer is not one of ours. */
const MAX_HEX = 16 * 1024;

const HEX = '0123456789abcdef';

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += HEX[b >> 4]! + HEX[b & 15]!;
  return out;
}

function fromHex(text: string): Uint8Array {
  if (text.length % 2 !== 0 || text.length > MAX_HEX) throw new Error('save: bad length');
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) {
    const hi = HEX.indexOf(text[2 * i]!);
    const lo = HEX.indexOf(text[2 * i + 1]!);
    if (hi < 0 || lo < 0) throw new Error('save: not hex');
    out[i] = (hi << 4) | lo;
  }
  return out;
}

/** `GameModule.serialize`: a save of a match under way, or null when there is nothing worth resuming. */
export function serializeSplash(state: SplashState): JsonValue | null {
  if (state.attract !== 0 || state.phase === Phase.Setup || state.phase === Phase.MatchOver) return null;
  return { v: SAVE_VERSION, snap: toHex(snapshotSplash(state)) };
}

/** `GameModule.deserialize`: the saved match (unpaused; the host pauses it). Throws on a malformed save. */
export function deserializeSplash(data: JsonValue): SplashState {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('save: not an object');
  const o = data as { readonly [key: string]: JsonValue };
  if (o['v'] !== SAVE_VERSION) throw new Error('save: unknown version');
  const snap = o['snap'];
  if (typeof snap !== 'string') throw new Error('save: no snapshot');
  const state = restoreSplash(fromHex(snap));
  if (state.attract !== 0 || state.phase === Phase.Setup || state.phase === Phase.MatchOver) throw new Error('save: not a match under way');
  state.paused = 0;
  state.help = 0;
  // What the last step before the save produced has been heard; the music starts again.
  state.ev = [];
  state.musicOn = 0;
  return state;
}
