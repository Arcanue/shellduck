/** Sizes the screens share, so tests and gate scripts measure what the hub shows. */

import type { Size } from '../../../engine/contracts/index.js';

/** Room for the large type and the three-row buttons. */
export function isRoomy(size: Size): boolean {
  return size.height >= 36 && size.width >= 100;
}

/** Rows of a screen's big title. */
export const titleRowsFor = (size: Size): number => (isRoomy(size) ? 8 : 4);

/** The largest bezel: games are drawn for a window of about this size, and a larger demo only costs more. */
const STAGE_MAX: Size = Object.freeze({ width: 116, height: 45 });

const capped = (width: number, height: number): Size => ({ width: Math.min(STAGE_MAX.width, width), height: Math.min(STAGE_MAX.height, height) });

/** The demo's bezel on a section screen (cells); its picture is 4 columns and 3 rows smaller. */
export function shelfStage(size: Size): Size {
  return capped(size.width - shelfListWidth(size) - 10, size.height - 2 - titleRowsFor(size) - (isRoomy(size) ? 3 : 1) - 1);
}

/** Columns of the game list on a section screen. */
export function shelfListWidth(size: Size): number {
  return Math.min(38, Math.floor(size.width * 0.42));
}

/** Columns left of the demo on a game's page. */
export function gameSideWidth(size: Size): number {
  return Math.min(52, Math.floor(size.width * 0.42));
}

/** The demo's bezel on a game's page (cells). */
export function gameStage(size: Size): Size {
  return capped(size.width - gameSideWidth(size) - 8, size.height - (isRoomy(size) ? 7 : 4));
}

/** What is left of a bezel for the picture. */
export function stagePicture(stage: Size): Size {
  return { width: Math.max(1, stage.width - 4), height: Math.max(1, stage.height - 3) };
}

/** The largest demo picture the hub shows in a window of `size`: the one on a game's page. */
export function demoSlot(size: Size): Size {
  return stagePicture(gameStage(size));
}
