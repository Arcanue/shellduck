/**
 * Where everything clickable on the Arcade screens is, as a pure function of the view's size and the
 * run's screen: the step hit-tests clicks with it and the renderer draws from it.
 */

import { selectLayout, type Spot } from '../layout.js';
import { Phase } from './run.js';

/** Spot ids of the Arcade screens (above layout.ts `Hot` and the move list's). */
export const ArcadeHot = Object.freeze({ CARD: 600, BUTTON: 620 } as const);

/** What each button of a screen does. */
export const Act = Object.freeze({ START: 0, BACK: 1, FIGHT: 2, NEW_RUN: 3, TO_MENU: 4, NEXT: 5, RETRY: 6, GIVE_UP: 7 } as const);

/** The buttons of each screen, in order: what they do and their labels. */
export function buttonsOf(phase: number): readonly (readonly [act: number, label: string])[] {
  switch (phase) {
    case Phase.SELECT:
      return [
        [Act.START, 'Start run'],
        [Act.BACK, 'Back'],
      ];
    case Phase.LADDER:
      return [
        [Act.FIGHT, 'Fight!'],
        [Act.TO_MENU, 'Mode menu'],
        [Act.NEW_RUN, 'New run'],
      ];
    case Phase.WON:
      return [
        [Act.NEXT, 'Next rival'],
        [Act.TO_MENU, 'Mode menu'],
      ];
    case Phase.LOST:
      return [
        [Act.RETRY, 'Try again'],
        [Act.GIVE_UP, 'Give up'],
      ];
    default:
      return [
        [Act.NEW_RUN, 'New run'],
        [Act.TO_MENU, 'Mode menu'],
      ];
  }
}

export interface ArcadeLayout {
  /** The strip under the floor: the four fighters to choose from, or the four rungs of the ladder. */
  readonly cards: readonly Spot[];
  /** Whether a card is a picture with its name under it. */
  readonly pictures: boolean;
  /** Size of the two ducks, and the row the floor under them starts. */
  readonly scale: number;
  readonly floorRow: number;
  readonly buttons: readonly Spot[];
}

/** The Arcade stands on the select screen's floor, with its strip of tiles. */
export function arcadeLayout(w: number, h: number, phase: number): ArcadeLayout {
  const base = selectLayout(w, h, 0);
  const labels = buttonsOf(phase);
  const bw = Math.max(...labels.map(([, label]) => label.length)) + 4;
  const total = bw * labels.length + 2 * (labels.length - 1);
  const x0 = Math.max(0, (w - total) >> 1);
  const buttons = labels.map((_, i) => ({ id: ArcadeHot.BUTTON + i, x: x0 + i * (bw + 2), y: base.start.y, w: bw, h: 1 }));
  const strip = phase === Phase.SELECT || phase === Phase.LADDER;
  const cards = strip ? base.tiles.map((tile, i) => ({ ...tile, id: ArcadeHot.CARD + i })) : [];
  return { cards, pictures: base.pictures, scale: base.scale, floorRow: strip ? base.floorRow : Math.max(1, h - (h >= 30 ? 7 : 4)), buttons };
}

export function arcadeSpots(w: number, h: number, phase: number): readonly Spot[] {
  const lay = arcadeLayout(w, h, phase);
  // The rungs of the ladder are a picture, not a choice.
  return phase === Phase.SELECT ? [...lay.cards, ...lay.buttons] : lay.buttons;
}

/** The id of the spot at a cell, or -1. */
export function arcadeSpotAt(w: number, h: number, phase: number, x: number, y: number): number {
  for (const s of arcadeSpots(w, h, phase)) if (x >= s.x && x < s.x + s.w && y >= s.y && y < s.y + s.h) return s.id;
  return -1;
}
