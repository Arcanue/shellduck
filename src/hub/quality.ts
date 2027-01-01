/**
 * The quality ladder of the game in the play screen, applied to the hub's screen (engine.md §8).
 *
 * The game session owns the ladder and applies its frame rate. The other two things a rung names,
 * the pixel mode and the colours (5-bit RGB, then the 256-colour cube), belong to the screen: the
 * root surface's pixel mode and the presenter's quantizer. Standalone `sudocade play` applies both
 * (engine/app/play.ts); in the hub this link does, so the ladder's last rungs really save bytes:
 *
 * - `ladder(meta)` builds the ladder for a new session from the terminal's caps and the pixel modes
 *   the game really draws with (a mode the game ignores would be a rung that saves nothing), and
 *   applies its first rung, so the game's first frame is drawn at it.
 * - `onQuality(rung)` applies a rung the ladder moved to.
 * - `sync()` (after a UI paint and on every slot change) drops back to the terminal's best as soon as
 *   no engine game draws on screen (the game ended, or it waits paused behind a hub section), and
 *   puts the game's rung back when it returns. The hub's own screens, the picker preview and the next
 *   game therefore never inherit a rung another game stepped down to.
 */

import type { GameMeta, QualityLadder, QualityStep, TerminalCaps } from '../engine/contracts/index.js';
import { createQualityLadder, defaultLadderRungs } from '../engine/loop/index.js';
import type { GameSlot } from './contracts/index.js';

/** What the link reads and drives. */
export interface QualityLinkDeps {
  readonly caps: () => TerminalCaps;
  /** Applies a rung's pixel mode and colours to the screen; undefined means the terminal's best. */
  readonly apply: (rung: QualityStep | undefined) => void;
  readonly slot: () => GameSlot;
  /** The game draws in its slot now (GameHost.visible). */
  readonly visible: () => boolean;
  /** The live session's current rung (GameSession.quality). */
  readonly current: () => QualityStep | undefined;
}

/** The link between the game host's ladder hooks and the display. */
export interface QualityLink {
  /** For `GameHostDeps.ladder`. */
  ladder(meta: Pick<GameMeta, 'pixelModes'>): QualityLadder;
  /** For `GameHostDeps.onQuality`. */
  onQuality(rung: QualityStep): void;
  /** Re-applies what should be in force now: the visible game's rung, else the terminal's best. */
  sync(): void;
}

/** The rung in force for a slot: the live engine game's while it draws on screen, else none. */
export function rungInForce(slot: GameSlot, visible: boolean, current: QualityStep | undefined): QualityStep | undefined {
  return slot.status !== 'idle' && slot.runtime === 'engine' && visible ? current : undefined;
}

/** Creates the link. */
export function createQualityLink(deps: QualityLinkDeps): QualityLink {
  return {
    ladder(meta) {
      const caps = deps.caps();
      const ladder = createQualityLadder(
        caps.budget,
        defaultLadderRungs({ budget: caps.budget, pixelModes: caps.pixelModes, colorDepth: caps.colorDepth, ...(meta.pixelModes !== undefined ? { gamePixelModes: meta.pixelModes } : {}) }),
      );
      // The session that asked is about to draw its first frame.
      deps.apply(ladder.current);
      return ladder;
    },
    onQuality(rung) {
      deps.apply(rung);
    },
    sync() {
      deps.apply(rungInForce(deps.slot(), deps.visible(), deps.current()));
    },
  };
}
