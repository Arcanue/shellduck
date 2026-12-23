/**
 * The picker preview: bots in both seats, opening on a scripted exchange (demo-script.ts). The
 * module's own step plays the script, so the preview is the game itself and nothing else.
 */

import type { DemoSpec } from '../../engine/contracts/index.js';
import { DEMO_PAIRS } from './demo-script.js';
import type { BrawlInput } from './module-keymap.js';

/** Seeds whose first match is each pairing in turn; the first opens on the scripted Quill and Bruna. */
export const DEMO_SEEDS: readonly number[] = Object.freeze(DEMO_PAIRS.map((_, i) => 0xb0a0 + i));

export const BEAK_BRAWL_DEMO: DemoSpec<BrawlInput> = Object.freeze({
  kind: 'bot' as const,
  level: 'normal' as const,
  seeds: DEMO_SEEDS,
  fps: 12,
  loopMs: 24_000,
});
