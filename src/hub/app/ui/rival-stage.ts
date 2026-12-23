/** A rival large on the water beside a page's words, and where it goes. */

import type { BotLevel, Size } from '../../../engine/contracts/index.js';
import { useTheme, type DrawPicture } from '../../../tui/index.js';
import { easeOutBack } from '../../../tui/pixel/index.js';
import { drawRival, RIVAL_SIZE } from '../scene/rivals.js';
import { drawRipple } from '../scene/pond.js';
import { usePondPalette } from './kit.js';
import { useSequence } from './motion.js';
import { isRoomy, titleRowsFor } from './sizes.js';

/** Columns of the words beside the picture; the whole window when there is no room for one. */
export function rivalSideWidth(size: Size): number {
  return size.width < 76 ? size.width - 6 : Math.max(42, Math.min(72, Math.floor(size.width * 0.5) - 2));
}

/** Columns of the title: the whole window where it ends above the rival's head. */
export function rivalTitleWidth(size: Size): number {
  const spot = rivalSpot(size);
  const end = 3 + titleRowsFor(size);
  return spot === undefined || spot.floor / 2 - (RIVAL_SIZE.height * spot.scale) / 2 >= end ? size.width - 6 : rivalSideWidth(size);
}

/** The middle and the waterline of the picture (pixels) and how large it is; undefined: no room. */
export function rivalSpot(size: Size): { readonly x: number; readonly floor: number; readonly scale: number } | undefined {
  const left = rivalSideWidth(size) + 3;
  const width = size.width - left - 1;
  if (width < RIVAL_SIZE.width) return undefined;
  const floor = Math.round((size.height * (isRoomy(size) ? 0.78 : 0.76))) * 2;
  const scale = Math.max(1, Math.min(3, Math.floor(width / RIVAL_SIZE.width), Math.floor(floor / (RIVAL_SIZE.height + 4))));
  return { x: Math.round(left + width / 2), floor, scale };
}

/** Draws the rival at `spot`; a new one swims in from the side. */
export function useRivalPicture(size: Size, o: { readonly id: string; readonly asleep: boolean; readonly level?: BotLevel }): { readonly over: DrawPicture; readonly rev: string } {
  const theme = useTheme();
  const pond = usePondPalette();
  const spot = rivalSpot(size);
  const enter = useSequence(o.id, 340) / 340;
  const over: DrawPicture = (p, ctx) => {
    if (spot === undefined) return;
    const x = spot.x + Math.round((1 - easeOutBack(enter)) * 18 * spot.scale);
    const bob = enter >= 1 && !ctx.reducedMotion && Math.sin(ctx.t / 900) > 0.6 ? 1 : 0;
    if (!ctx.reducedMotion && !o.asleep) drawRipple(p, pond, x, spot.floor - 1, (ctx.t % 2800) / 2800, 22 * spot.scale);
    drawRival(p, theme, { id: o.id, x, y: spot.floor + bob, scale: spot.scale, flip: true, swim: true, asleep: o.asleep, t: ctx.reducedMotion ? 0 : ctx.t, alpha: Math.min(1, enter * 1.6), ...(o.level !== undefined ? { level: o.level } : {}) });
  };
  return { over, rev: `${o.id}/${o.asleep}/${o.level ?? ''}/${enter}` };
}
