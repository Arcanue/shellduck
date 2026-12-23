/**
 * The pond in glyph cells: for ASCII terminals, terminals without colour, and views too small for
 * pixel art. Every thing in the pond has its own mark, so nothing depends on colour:
 *
 * | Thing                 | Three columns | Two  |
 * |-----------------------|---------------|------|
 * | stone, reeds, deep    | `###` `|||` `~~~` | same, shorter |
 * | duck 1 facing right, left, up, down | `=1>` `<1=` `^1^` `v1v` | `1>` `<1` `1^` `1v` |
 * | duck 1 with a shield  | `[1]`         | `1]` |
 * | seed, seconds left    | `(3)` `(2)` `(1)`, `(!)` about to burst | `o3` |
 * | burst, by age         | `***` `:::` `...` | same |
 * | next under the tide   | `___`         | `__` |
 * | longer splash         | `<+>`         | `++` |
 * | one more seed         | `(+)`         | `o+` |
 * | Flippers              | `>>>`         | `>>` |
 * | Kick                  | `->|`         | `->` |
 * | Rubber-Duck Shield    | `[O]`         | `[]` |
 *
 * With colour each mark also sits on its own background (water, stone, a seat colour, a pale pad).
 * Without colour the local player's duck is in reverse video.
 */

import type { Style, Surface } from '../../engine/contracts/index.js';
import { Attr, borderFor } from '../../engine/contracts/index.js';
import { TIDE_ORDER } from './arena.js';
import type { SplashPalette } from './palette.js';
import { BLAST_TICKS, CHAIN_TICKS, COUNT_STEP_TICKS, GRID_W, Item, Phase, TICK_HZ, Tile, centreX, centreY, type SplashState } from './rules.js';
import { TIDE_AHEAD } from './surface-render-pond.js';
import { POND_H, POND_W, type SplashLayout } from './surface-layout.js';

/** Power-up marks by Item, three columns and two. */
export const ITEM_MARK3: readonly string[] = Object.freeze(['   ', '<+>', '(+)', '>>>', '->|', '[O]']);
export const ITEM_MARK2: readonly string[] = Object.freeze(['  ', '++', 'o+', '>>', '->', '[]']);
const ITEM_MARK1: readonly string[] = Object.freeze([' ', '+', 'o', '>', '-', 'O']);

/** The mark of power-up `item` for a cell `cw` columns wide. */
export function itemMark(item: number, cw: number): string {
  return (cw >= 3 ? ITEM_MARK3 : cw === 2 ? ITEM_MARK2 : ITEM_MARK1)[item] ?? '';
}

/** A duck's mark: its number, the way it faces, and brackets when it has a shield. */
export function duckMark(n: number, face: number, shield: boolean, cw: number): string {
  const d = String(n);
  if (cw >= 3) {
    if (shield) return `[${d}]`;
    return face === 2 ? `=${d}>` : face === 4 ? `<${d}=` : face === 1 ? `^${d}^` : `v${d}v`;
  }
  if (cw === 2) {
    if (shield) return `${d}]`;
    return face === 2 ? `${d}>` : face === 4 ? `<${d}` : face === 1 ? `${d}^` : `${d}v`;
  }
  return d;
}

/** A seed's mark: the seconds it has left, or `!` in its last half second. */
export function seedMark(fuse: number, cw: number): string {
  const left = fuse <= BLAST_TICKS ? '!' : String(Math.min(9, Math.ceil(fuse / TICK_HZ)));
  return cw >= 3 ? `(${left})` : cw === 2 ? `o${left}` : left;
}

/** Paints the pond into `view` at `lay.pond`, frame included. */
export function paintPondGlyphs(view: Surface, lay: SplashLayout, state: SplashState, pal: SplashPalette, mono: boolean, you: number, countdown: boolean): void {
  const tier = view.caps.glyphTier;
  const cw = lay.cw;
  const ch = lay.ch;
  const f = lay.frame;
  if (f === 1) view.box(lay.pond, { border: borderFor('rounded', tier), style: mono ? {} : { fg: pal.frame, bg: pal.base } });
  const x0 = lay.pond.x + f;
  const y0 = lay.pond.y + f;
  const mid = (ch - 1) >> 1;
  const stone = tier >= 1 ? '▓' : '#';

  let warnFrom = -1;
  let warnTo = -1;
  if (state.sudden !== 0) {
    warnFrom = state.tideN;
    warnTo = Math.min(TIDE_ORDER.length, state.tideN + TIDE_AHEAD);
  }

  const put = (gx: number, gy: number, mark: string, style: Style): void => {
    const x = x0 + (gx - 1) * cw + ((cw - mark.length) >> 1);
    const y = y0 + (gy - 1) * ch + mid;
    if (x < lay.pond.x || y < lay.pond.y || x + mark.length > lay.pond.x + lay.pond.width || y >= lay.pond.y + lay.pond.height) return;
    view.text(x, y, mark, style);
  };

  for (let gy = 1; gy <= POND_H; gy++) {
    for (let gx = 1; gx <= POND_W; gx++) {
      const c = gy * GRID_W + gx;
      const cell = { x: x0 + (gx - 1) * cw, y: y0 + (gy - 1) * ch, width: cw, height: ch };
      if (cell.x + cw > lay.pond.x + lay.pond.width || cell.y + ch > lay.pond.y + lay.pond.height) continue;
      const tile = state.tiles[c]!;
      const water = ((gx + gy) & 1) === 0 ? pal.waterA : pal.waterB;
      if (tile === Tile.Stone) {
        view.fill(cell, mono ? {} : tier >= 1 ? { fg: pal.stoneHi, bg: pal.stoneLo } : { fg: pal.onStone, bg: pal.stone }, stone);
        continue;
      }
      if (tile === Tile.Reed) {
        view.fill(cell, mono ? {} : { fg: pal.onReed, bg: pal.reedLo }, '|');
        continue;
      }
      if (tile === Tile.Deep) {
        view.fill(cell, mono ? {} : { fg: pal.onDeep, bg: pal.deep }, '~');
        continue;
      }
      const wet = state.wet[c]!;
      if (wet > 0) {
        const k = Math.max(0, Math.min(BLAST_TICKS - 1, BLAST_TICKS - wet));
        // `+` is left to the power-ups: a burst thins out as * then : then .
        view.fill(cell, mono ? { attrs: Attr.Bold } : { fg: pal.onSplash[k]!, bg: pal.splash[k]!, attrs: Attr.Bold }, k < 2 ? '*' : k < 4 ? ':' : '.');
        continue;
      }
      let warned = false;
      for (let k = warnFrom; k >= 0 && k < warnTo; k++) if (TIDE_ORDER[k] === c) warned = true;
      if (warned) {
        // The water line at the foot of the cell: this one goes under next.
        view.fill(cell, mono ? {} : { fg: pal.onWarn, bg: pal.tideWarn }, '_');
        continue;
      }
      view.fill(cell, mono ? {} : { bg: water }, ' ');
      const item = state.items[c]!;
      if (item !== Item.None) put(gx, gy, itemMark(item, cw), mono ? {} : { fg: pal.onPad[item]!, bg: pal.pad, attrs: Attr.Bold });
    }
  }

  for (const sd of state.seeds) {
    const hot = sd.fuse <= CHAIN_TICKS || (sd.fuse <= BLAST_TICKS && (sd.fuse & 1) === 1);
    put(sd.x, sd.y, seedMark(sd.fuse, cw), mono ? { attrs: hot ? Attr.Bold | Attr.Inverse : Attr.Bold } : hot ? { fg: pal.onSeedHot, bg: pal.seedHot, attrs: Attr.Bold } : { fg: pal.onSeed, bg: pal.seed, attrs: Attr.Bold });
  }

  for (let i = 0; i < state.ducksN; i++) {
    const d = state.ducks[i]!;
    if (d.on === 0) continue;
    if (d.alive === 0) {
      if (d.soakT > 0 && d.soakT <= 8) put(d.x, d.y, cw >= 3 ? `x${i + 1}x` : cw === 2 ? `x${i + 1}` : 'x', mono ? {} : { fg: pal.onSplash[4]!, bg: pal.splash[4]! });
      continue;
    }
    // Whole cells only: the duck is drawn in the cell its middle is in (the one a burst would soak it in).
    const mark = duckMark(i + 1, d.face, d.shield === 1, cw);
    const blink = d.inv > 0 && ((state.tick >> 1) & 1) === 1;
    const style: Style = mono ? { attrs: i === you ? Attr.Bold | Attr.Inverse : Attr.Bold } : blink ? { fg: pal.onDuckHi[i]!, bg: pal.duckHi[i]!, attrs: Attr.Bold } : { fg: pal.onDuck[i]!, bg: pal.duck[i]!, attrs: Attr.Bold };
    put(centreX(d), centreY(d), mark, style);
  }

  if (countdown && state.phase === Phase.Countdown) {
    const n = Math.max(1, 3 - Math.floor(state.phaseT / COUNT_STEP_TICKS));
    const label = `  ${n}  `;
    const x = lay.pond.x + ((lay.pond.width - label.length) >> 1);
    const y = lay.pond.y + (lay.pond.height >> 1);
    view.text(x, y, label, mono ? { attrs: Attr.Bold | Attr.Inverse } : { fg: pal.cardTitle, bg: pal.overlay, attrs: Attr.Bold });
  }
}
