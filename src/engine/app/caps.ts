/**
 * Adapters from the terminal's capability record to what each layer is given: the Surface's drawing
 * caps, the game's input caps and the measurer's Unicode findings. Kept in one place so `sudocade play`,
 * `sudocade doctor --bench` and (Phase 1) the hub derive them identically, and so a late caps upgrade
 * (`TerminalSession.onCaps`) re-derives exactly the same fields.
 */

import type { ControlsSpec, InputCaps, SurfaceCaps, TerminalCaps, UnicodeCaps } from '../contracts/index.js';

/** What the surface needs to know to draw: glyph tier, pixel modes, colour depth, cell aspect. */
export function surfaceCapsOf(caps: TerminalCaps): SurfaceCaps {
  return {
    glyphTier: caps.glyphTier,
    pixelModes: caps.pixelModes,
    colorDepth: caps.colorDepth,
    ...(caps.cellPx !== undefined ? { cellPx: caps.cellPx } : {}),
  };
}

/**
 * What a game may adapt its controls to. `mouse` follows SGR support (the session turns tracking on
 * whenever the terminal reports SGR mouse). `look`: the game turns its view with the pointer
 * (`wantsLook`), so the host asked for plain motion and for pixels; every other game gets buttons and
 * drags in cells, because hover costs bytes. `mouse` false: the player switched the mouse off.
 */
export function inputCapsOf(caps: TerminalCaps, options: { readonly look?: boolean; readonly mouse?: boolean } = {}): InputCaps {
  const mouse = caps.mouse.sgr && options.mouse !== false;
  const motion = options.look === true && mouse && caps.mouse.motion;
  const pixels = motion && caps.mouse.pixels && caps.cellPx !== undefined;
  return {
    releaseEvents: caps.keyboard.releaseEvents,
    mouse,
    mouseMotion: motion,
    mousePixels: pixels,
    baseLayoutKeys: caps.keyboard.baseLayoutKeys,
    ...(caps.cellPx !== undefined ? { cellPx: caps.cellPx } : {}),
  };
}

/** Whether the pointer turns the view in `game`: its host then tracks plain motion while it plays. */
export function wantsLook(game: { readonly controls?: Pick<ControlsSpec, 'mouse'> }): boolean {
  return game.controls?.mouse?.look !== undefined;
}

/** The Unicode findings text measurement depends on (render's `createGlyphMeasure`). */
export function measureUnicodeOf(caps: TerminalCaps): Pick<UnicodeCaps, 'ambiguousWide' | 'emojiWide' | 'vs16Wide' | 'zwjJoined'> {
  const { ambiguousWide, emojiWide, vs16Wide, zwjJoined } = caps.unicode;
  return { ambiguousWide, emojiWide, vs16Wide, zwjJoined };
}
