/**
 * The pond without half blocks or without colour: the same scene in characters. `#` is the rim of the
 * floe, `~` the water, digits your ducks (their numbers), letters the rivals' (B, C, D by seat), `*` a
 * planned slide with `o` where it stops or `x` where it leaves the ice; the duck being aimed is inverse.
 */

import type { Style, Surface } from '../../engine/contracts/index.js';
import { Attr, MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, fromFixed, hex, legibleOn } from '../../engine/contracts/index.js';
import { CRACK_AT, type PondState } from './module-state.js';
import type { Look } from './palette.js';
import { FALL_FRAMES, soloSlide, type Floe } from './physics.js';
import { toPixel, type PondLayout } from './surface-layout.js';
import { arrowsOf, selectedDuck, sunk } from './view-state.js';

const WHITE = hex('#FFFFFF');
const WATER = hex('#0F4E61');
const ICE = hex('#DDF2F8');
const EYE = hex('#14202A');
const SPLASH = hex('#CFF4FB');
/** Waves on the water and the rim on the ice (3:1 or better on their grounds). */
const WAVE = hex('#6FC3D6');
const RIM_INK = hex('#2F6F82');
/** Behind the selected duck's number. */
const SELECT_BG = hex('#10202A');

const disc = (f: Floe): { readonly x: number; readonly y: number; readonly r: number } => ({ x: fromFixed(f.cx), y: fromFixed(f.cy), r: fromFixed(f.r) });

/** The pond in characters. */
export function drawPondCells(view: Surface, lay: PondLayout, look: Look, state: PondState, local: number): void {
  const pond = lay.pond;
  const floe = disc(state.floe);
  const next = disc(state.nextFloe);
  const crackLine = state.phase === 'shrink' && state.phaseFrames < CRACK_AT;
  for (let y = pond.y; y < pond.y + pond.height; y++) {
    for (let x = pond.x; x < pond.x + pond.width; x++) {
      const wx = (x + 0.5 - lay.cx) / lay.scale;
      const wy = (y * 2 + 1 - lay.cy) / lay.scaleY;
      const d = Math.hypot(wx - floe.x, wy - floe.y);
      // The rim is one cell thick, whichever way it runs.
      const lean = d > 0 ? Math.abs(wy - floe.y) / d : 0;
      const band = (1.05 / lay.scale) * (1 - lean) + (2.1 / lay.scaleY) * lean;
      let ch = ' ';
      let style: Style = look.mono ? {} : { bg: WATER, fg: WAVE };
      if (d <= floe.r) {
        style = look.mono ? {} : { bg: ICE, fg: RIM_INK };
        if (d > floe.r - band) ch = '#';
        else if (crackLine && Math.abs(Math.hypot(wx - next.x, wy - next.y) - next.r) < band) ch = ':';
      } else if ((Math.floor(wx * 0.9) + Math.floor(wy * 1.7)) % 5 === 0 && d - floe.r > 1.2) {
        ch = '~';
      }
      view.set(x, y, ch, style);
    }
  }
  // Arrows: '*' along the path, 'o' where it stops, 'x' where it leaves the ice.
  for (const a of arrowsOf(state, local)) {
    const d = state.ducks[a.duck]!;
    if (a.move.power === 0) continue;
    const end = soloSlide(d.x, d.y, a.move.dir, a.move.power, state.floe);
    const p0 = toPixel(lay, fromFixed(d.x), fromFixed(d.y));
    const p1 = toPixel(lay, fromFixed(end.x), fromFixed(end.y));
    const steps = Math.ceil(Math.max(Math.abs(p1.px - p0.px), Math.abs(p1.py - p0.py) / 2));
    const own = d.owner === local;
    const style: Style = look.mono ? (own ? { attrs: Attr.Bold } : {}) : { fg: legibleOn(look.seat[d.owner]!, ICE, MIN_TEXT_CONTRAST, [hex('#1D3B45')]), bg: ICE, attrs: Attr.Bold };
    for (let k = 1; k < steps; k++) {
      const x = Math.floor(p0.px + ((p1.px - p0.px) * k) / steps);
      const y = Math.floor((p0.py + ((p1.py - p0.py) * k) / steps) / 2);
      if (y < pond.y || y >= pond.y + pond.height) continue;
      const bg = view.cellAt(x, y)?.bg ?? ICE;
      view.set(x, y, '*', look.mono ? style : { ...style, fg: legibleOn(style.fg!, bg, MIN_GLYPH_CONTRAST, [WHITE, hex('#1D3B45')]), bg });
    }
    const ex = Math.floor(p1.px);
    const ey = Math.floor(p1.py / 2);
    if (ey >= pond.y && ey < pond.y + pond.height) view.set(ex, ey, end.off ? 'x' : 'o', look.mono ? { attrs: Attr.Bold } : { fg: legibleOn(end.off ? look.art.danger : style.fg!, view.cellAt(ex, ey)?.bg ?? WATER, MIN_TEXT_CONTRAST, [WHITE, hex('#1D3B45')]), bg: view.cellAt(ex, ey)?.bg ?? ICE, attrs: Attr.Bold });
  }
  const chosen = selectedDuck(state, local);
  // Ducks: your numbers, rivals' seat letters; sinking ducks as a splash.
  state.ducks.forEach((d, i) => {
    const p = toPixel(lay, fromFixed(d.x), fromFixed(d.y));
    const x = Math.floor(p.px);
    const y = Math.floor(p.py / 2);
    if (y < pond.y || y >= pond.y + pond.height) return;
    if (!d.alive) {
      if (d.fall >= 0 && sunk(state, d) < FALL_FRAMES) view.set(x, y, sunk(state, d) < FALL_FRAMES / 2 ? 'O' : 'o', look.mono ? { attrs: Attr.Dim } : { fg: SPLASH, bg: WATER });
      return;
    }
    const k = i - d.owner * state.ducksPer;
    const label = d.owner === local ? String(k + 1) : String.fromCharCode(65 + d.owner);
    const selected = i === chosen;
    const bg = look.seat[d.owner]!;
    view.set(x, y, label, look.mono ? { attrs: Attr.Bold | (selected ? Attr.Inverse : 0) } : selected ? { fg: legibleOn(bg, SELECT_BG, MIN_TEXT_CONTRAST, [WHITE]), bg: SELECT_BG, attrs: Attr.Bold } : { fg: legibleOn(EYE, bg, MIN_TEXT_CONTRAST, [WHITE, hex('#000000')]), bg, attrs: Attr.Bold });
  });
}
