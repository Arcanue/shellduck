/** What the hub says about its sound: one word, whether it plays, and whether `m` changes anything. */

import type { AudioStatus } from '../../engine/contracts/index.js';

/** What the sound chip says. */
export interface SoundChipInfo {
  /** The words after the note: `80%`, `muted`, `bell only`, `off`, `…`. */
  readonly text: string;
  /** Sound is playing (the chip is lit); otherwise it is dimmed. */
  readonly on: boolean;
  /** The chip offers `m` (there is something to mute or unmute). */
  readonly key: boolean;
}

/**
 * The sound chip for a status and the sound settings (pure). `starting`: the player is still being
 * opened, so nothing is claimed yet.
 */
export function soundChip(status: AudioStatus & { readonly starting?: boolean }, audio: { readonly muted: boolean; readonly master: number }): SoundChipInfo {
  if (audio.muted) return { text: 'muted', on: false, key: true };
  if (status.starting === true) return { text: '…', on: false, key: false };
  if (status.mode === 'off') return { text: 'off', on: false, key: false };
  if (status.mode === 'bell' || !status.available) return { text: 'bell only', on: false, key: false };
  return { text: `${Math.round(audio.master * 100)}%`, on: true, key: true };
}
