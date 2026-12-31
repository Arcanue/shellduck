/**
 * Beamcatcher's renderer. In a window of 56×18 and up on a terminal with half blocks and at least 256
 * colours it paints a picture (surface-render-world.ts); below that, plain characters
 * (surface-render-plain.ts). The strips and cards are shared (surface-render-hud.ts).
 *
 * Rendering reads the state and never changes it, and everything moves on the state's own clock: the
 * same state always draws the same frame.
 */

import type { DrawCtx, Surface } from '../../engine/contracts/index.js';
import { FONT_5, FONT_7, fitScale } from '../../engine/util/pixkit.js';
import { INK, popupStyle } from './palette.js';
import { beamLayout, PICTURE_COLS, PICTURE_ROWS } from './surface-layout.js';
import { bannerOf, chipLine, drawCards, drawOver, drawPaused, drawReady, drawStrips, type BeamRenderCtx, type Scene } from './surface-render-hud.js';
import { drawPlain } from './surface-render-plain.js';
import { headline, paintWorld, popupX, popupY } from './surface-render-world.js';
import { initBeam } from './module-state.js';
import { Phase, type BeamState } from './types.js';

/** `GameModule.render`. */
export function renderBeam(state: BeamState, view: Surface, ctx: BeamRenderCtx): void {
  if (view.width <= 0 || view.height <= 0) return;
  const attract = ctx.mode === 'attract';
  const depth = view.caps.colorDepth;
  const canPaint = view.caps.pixelModes.includes('half') && view.pixelMode !== 'cell' && (depth === 'truecolor' || depth === '256');
  const picture = canPaint && (attract || (view.width >= PICTURE_COLS && view.height >= PICTURE_ROWS));
  const sc: Scene = { view, state, ctx, picture, mono: depth === 'mono', marks: view.caps.glyphTier >= 1 };
  // A preview too small for words shows the sky alone.
  const strips = view.width >= 36 && view.height >= 10;
  const words = ctx.menuOpen !== true && !state.paused;
  let below: number | undefined;
  if (picture) {
    const lay = beamLayout(view.width, view.height, strips);
    const pix = paintWorld(state, lay, { calm: attract, still: ctx.reducedMotion, few: depth === '256' });
    const later: (() => void)[] = [];
    if (words) {
      for (const p of state.popups) {
        // A bot's record is nobody's.
        if (attract && p.text === 'New best') continue;
        const x = lay.sx * popupX(p);
        const y = lay.top + lay.sy * popupY(p);
        if (lay.big) {
          const half = Math.ceil(p.text.length * 2.2);
          pix.letters(p.text, Math.max(half, Math.min(pix.width - half, x)), y, { font: FONT_5, color: popupStyle(p.text), shadow: INK.strip, align: 'center' });
        } else later.push(() => chipLine(sc, p.text, Math.round(y / 2), x));
      }
      if (state.phase === Phase.Ready) {
        const tall = view.height >= 24;
        if (tall && headline(pix, 'Beamcatcher', lay.top + 3, INK.beamCore, INK.beam)) below = 2 + ((fitScale('Beamcatcher', pix.width - 4, 3, FONT_7) * 7 + 5) >> 1) + 1;
      }
      const banner = bannerOf(state);
      if (banner !== undefined && strips) {
        const y = Math.round(pix.height * 0.52);
        if (!headline(pix, banner.big, y, INK.featherLight, INK.gold, lay.big && banner.small !== '' ? 2 : 1)) later.push(() => chipLine(sc, banner.big, y >> 1));
        else if (banner.small !== '') later.push(() => chipLine(sc, banner.small, (y >> 1) - 2));
      }
    }
    pix.put(view);
    for (const draw of later) draw();
  } else drawPlain(sc);
  if (strips) drawStrips(sc);
  if (ctx.menuOpen === true || !strips) return;
  if (state.paused) drawPaused(sc);
  else if (state.phase === Phase.Ready) {
    if (!attract) drawReady(sc, below);
  } else if (state.phase === Phase.Cards) drawCards(sc);
  else if (state.phase === Phase.Over) drawOver(sc);
}

/** `GameModule.titleCard`: the night, and the name over it. */
export function drawBeamTitleCard(view: Surface, ctx: DrawCtx): void {
  renderBeam(initBeam(1, {}), view, { ...ctx, mode: 'attract' });
  const canPaint = view.caps.pixelModes.includes('half') && view.caps.colorDepth !== 'mono' && view.caps.colorDepth !== '16';
  if (!canPaint || view.height < 24) chipLine({ view, state: initBeam(1, {}), ctx: { ...ctx, mode: 'attract' }, picture: canPaint, mono: view.caps.colorDepth === 'mono', marks: view.caps.glyphTier >= 1 }, 'Beamcatcher', Math.max(1, view.height >> 2));
}
