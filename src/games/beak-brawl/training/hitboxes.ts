/**
 * The boxes the simulation tests, in world pixels, for the training room's overlay: each fighter's
 * hurtbox, the hitbox of a strike in its active frames, a throw's reach while it can grab, and shots.
 * They are the same rectangles sim.ts hit-tests (`strikes`, `resolve`, `reaches`), read from the
 * same tables, so what is drawn is what hits.
 */

import { F_BURST, F_NO_HIT, F_PARRY, F_THROW, SUB, St } from '../data.js';
import { defOf, type Fight } from '../state.js';

export const BoxKind = Object.freeze({ HURT: 0, HIT: 1, GRAB: 2, SHOT: 3 } as const);

/** A rectangle in world pixels: x to the right, y up from the floor; `x0 <= x1`, `y0 <= y1`. */
export interface WorldBox {
  readonly kind: number;
  /** The fighter it belongs to. */
  readonly p: number;
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
}

const px = (sub: number): number => Math.floor(sub / SUB);

/** Every box of this frame: hurtboxes first, then what can hit. */
export function boxesOf(f: Fight): WorldBox[] {
  const out: WorldBox[] = [];
  for (let p = 0; p < 2; p++) {
    const me = f.p[p]!;
    const def = defOf(f, p);
    // sim.ts `strikes`: the body is halfWidth + 1 to each side of the feet, `height` tall.
    const hw = (def.halfWidth + 1) * SUB;
    out.push({ kind: BoxKind.HURT, p, x0: px(me.x - hw), x1: px(me.x + hw), y0: px(me.y), y1: px(me.y + def.height * SUB) });
  }
  for (let p = 0; p < 2; p++) {
    const me = f.p[p]!;
    const def = defOf(f, p);
    if (me.st === St.ATTACK && me.slot >= 0) {
      const m = def.moves[me.slot]!;
      const active = me.t > m.startup && me.t <= m.startup + m.active;
      if (active && me.touched !== 3) {
        // Drawn for all its active frames, the one it lands on included.
        if (m.box !== undefined && (m.flags & (F_NO_HIT | F_THROW | F_PARRY | F_BURST)) === 0) {
          const a = me.x + me.face * m.box[0] * SUB;
          const b = me.x + me.face * m.box[1] * SUB;
          out.push({ kind: BoxKind.HIT, p, x0: px(Math.min(a, b)), x1: px(Math.max(a, b)), y0: px(me.y + m.box[2] * SUB), y1: px(me.y + m.box[3] * SUB) });
        } else if ((m.flags & F_THROW) !== 0 && me.touched === 0) {
          // sim.ts `reaches`: both bodies' half widths and the throw's range, from the thrower's feet.
          const reach = (def.halfWidth + defOf(f, 1 - p).halfWidth + m.range) * SUB;
          const a = me.x;
          const b = me.x + me.face * reach;
          out.push({ kind: BoxKind.GRAB, p, x0: px(Math.min(a, b)), x1: px(Math.max(a, b)), y0: px(me.y), y1: px(me.y + def.height * SUB) });
        }
      }
    }
    const s = f.shot[p]!;
    if (s.live !== 0) {
      const shot = def.moves[s.slot]?.shot;
      if (shot !== undefined) {
        const hw = shot.size[0] * SUB;
        const hh = shot.size[1] * SUB;
        out.push({ kind: BoxKind.SHOT, p, x0: px(s.x - hw), x1: px(s.x + hw), y0: px(s.y - hh), y1: px(s.y + hh) });
      }
    }
  }
  return out;
}

/** Whether two boxes share a pixel (edges included, as in sim.ts). */
export function overlaps(a: WorldBox, b: WorldBox): boolean {
  return a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;
}
