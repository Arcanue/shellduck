/**
 * The world in colour on G1+ terminals: the parallax sky, the circuit-board tiles, lifts, flags,
 * bits, chips, the deploy portal, the bugs, the robot, particles and floating labels. A port of the
 * legacy render.ts onto the Surface, with the same look and fewer per-cell colour blends (palettes
 * are precomputed in palette.ts; the background is computed per column, then per cell).
 *
 * Coordinates: world tile (wx, wy) and column `sub` of it (0..sc-1) land at view cell
 * `(wr.x + wx·sc + sub − cam.x, wr.y + wy − cam.y)`. Everything animates on `anim` (the state's step
 * counter) and the level clock `g.t`, never on wall time.
 */

import type { Color, Rect, Surface } from '../../engine/contracts/index.js';
import { Attr, mix } from '../../engine/contracts/index.js';
import { HERO_W, firewallState, isSolid, tileAt, type Game, type World } from './logic.js';
import { Tone, type Particle } from './module-fx.js';
import { ART, HERO, type LevelArt } from './palette.js';
import type { Camera } from './surface-layout.js';

/** How the robot is drawn this frame. */
export type Pose = 'stand' | 'run' | 'rise' | 'fall' | 'squash' | 'tiny' | 'dot' | 'hidden';

/** A reusable style object: the cell loops write thousands of cells without allocating. */
const S: { fg: Color; bg: Color; attrs: number } = { fg: 0, bg: 0, attrs: 0 };
const O: { fg: Color; attrs: number } = { fg: 0, attrs: 0 };

/** Writes a cell with both colours. */
export function put(v: Surface, x: number, y: number, ch: string, fg: Color, bg: Color, attrs = 0): void {
  S.fg = fg;
  S.bg = bg;
  S.attrs = attrs;
  v.set(x, y, ch, S);
}

/** Writes a glyph over what is there, keeping the cell's background. */
export function over(v: Surface, x: number, y: number, ch: string, fg: Color, attrs = 0): void {
  O.fg = fg;
  O.attrs = attrs;
  v.set(x, y, ch, O);
}

/** A stable per-position hash (the legacy art's noise). */
export function hash(x: number, y: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

// ─── Background ──────────────────────────────────────────────────────────────────────────────────

/**
 * Parallax sky behind the tiles: stars, a far skyline of towers with antenna lights, nearer server
 * racks with blinking LEDs and slow binary rain (or two layers of soft clouds in the cloud layer),
 * and embers rising in the firewall.
 */
export function drawBackground(v: Surface, wr: Rect, art: LevelArt, sky: readonly Color[], camX: number, camY: number, anim: number, sc: number, step = 1): void {
  const h = wr.height;
  const w = wr.width;
  const starX = Math.floor(camX * 0.06);
  const starY = Math.floor(camY * 0.12);
  // The far layers move in `step`-cell jumps (previews use 4: fewer changed cells a frame).
  const cityX = Math.floor((camX * 0.16) / step) * step;
  const rackX = Math.floor((camX * 0.36) / step) * step;
  const cityW = 5 * sc;
  const rackW = 4 + 3 * sc;
  const cityMax = Math.max(4, Math.floor(h * 0.62));
  const rackMax = Math.max(3, Math.floor(h * 0.42));
  const blinkA = (anim >> 3) % 4;
  for (let x = 0; x < w; x++) {
    const vx = wr.x + x;
    // Per column: the skyline tower, the rack and the rain under this column.
    const cx = x + cityX;
    const b = Math.floor(cx / cityW);
    const col = ((cx % cityW) + cityW) % cityW;
    const tall = hash(b, 31) % 3 === 0;
    const cityTop = h - (4 + (hash(b, 77) % cityMax) + (tall ? 3 : 0));
    const towerW = cityW - 1 - (hash(b, 5) % 2);
    const inTower = !art.clouds && col < towerW;
    const sx = x + rackX;
    const rb = Math.floor(sx / rackW);
    const rc = ((sx % rackW) + rackW) % rackW;
    const rackTop = h - (3 + (hash(rb, 99) % rackMax));
    const inRack = !art.clouds && rc !== rackW - 1 && rc !== rackW - 2 + (sc === 1 ? 1 : 0);
    const rx = art.clouds ? x + Math.floor(camX * 0.25) : cx;
    const rain = hash(rx, 5) % (art.clouds ? 17 : 23) === 0;
    const rainLen = h + (art.clouds ? 8 : 10);
    const rainHead = rain ? Math.floor(anim * (art.clouds ? 0.35 : 0.3) + (hash(rx, 9) % rainLen)) % rainLen : -99;
    const ex = x + Math.floor(camX * 0.5);
    const ember = art.embers && hash(ex, 17) % 29 === 0;
    const emberY = ember ? rainLen - 5 - ((Math.floor(anim * 0.4) + (hash(ex, 3) % (h + 6))) % (h + 6)) : -99;
    for (let y = 0; y < h; y++) {
      const vy = wr.y + y;
      const bg = sky[y]!;
      let ch = ' ';
      let fg = bg;
      let cbg = bg;
      const hs = hash(x + starX, y + starY);
      if (hs % 61 === 0) {
        ch = '·';
        fg = art.star;
      } else if (hs % 211 === 1) {
        ch = (anim + hs) % 90 < 70 ? '•' : '·';
        fg = art.starBright;
      } else if (hs % 509 === 2) {
        ch = blinkA === hs % 4 ? '✦' : '+';
        fg = art.starSpark;
      }
      if (!art.clouds) {
        if (inTower && y >= cityTop) {
          if (y === cityTop) {
            ch = '▄';
            fg = art.cityTop;
          } else if ((y - cityTop) % 3 === 1 && col % 2 === 1 && hash(cx, y) % 4 === 0) {
            ch = '▪';
            fg = art.cityLit[hash(cx, y) % art.cityLit.length]!;
            cbg = art.cityCol;
          } else {
            ch = ' ';
            cbg = art.cityCol;
          }
        } else if (tall && col === 1 && y === cityTop - 1) {
          ch = '╻';
          fg = (anim >> 3) % 4 !== 0 ? art.antennaOn : art.cityTop;
        }
        if (inRack && y >= rackTop) {
          if (y === rackTop) {
            ch = '▄';
            fg = art.rackRim;
            cbg = bg;
          } else if (rc === 0) {
            ch = '▏';
            fg = art.rackSide;
            cbg = art.rackFace;
          } else if ((y - rackTop) % 2 === 0) {
            const lh = hash(sx, y);
            cbg = art.rackFace;
            if (lh % 3 === 0) {
              const i = lh % art.rackLit.length;
              ch = '▪';
              fg = (Math.floor(anim / 6) + lh) % 13 !== 0 ? art.rackLit[i]! : art.rackLitOff[i]!;
            } else {
              ch = '─';
              fg = art.rackLine;
            }
          } else {
            ch = ' ';
            cbg = art.rackFace;
          }
        }
      } else {
        // Two layers of soft clouds.
        for (let layer = 1; layer <= 2; layer++) {
          const p = layer === 1 ? 0.18 : 0.4;
          const lx = (x + Math.floor(camX * p)) / sc;
          const SPAN = 26;
          const ci = Math.floor(lx / SPAN);
          for (let k = ci - 1; k <= ci + 1; k++) {
            const ccx = k * SPAN + (hash(k, layer) % 10);
            const ccy = 2 + (hash(k, layer + 7) % Math.max(1, Math.floor(h * 0.65)));
            const rw = 5 + (hash(k, layer + 3) % 7);
            const rh = 1.1 + (hash(k, layer + 5) % 3) * 0.5;
            const dx = (lx - ccx) / rw;
            const dy = (y - ccy) / rh;
            const d = dx * dx + dy * dy;
            const top = Math.floor(ccy - rh);
            if (d < 1) {
              ch = ' ';
              cbg = layer === 1 ? (y <= top + 1 ? art.cloudATop : art.cloudA) : y <= top + 1 ? art.cloudBTop : art.cloudB;
            } else if (d < 1.6 && y === top) {
              ch = '▄';
              fg = layer === 1 ? art.cloudATop : art.cloudBTop;
            }
          }
        }
      }
      if (rain && ch === ' ') {
        const d = rainHead - y;
        if (d >= 0 && d < (art.clouds ? 4 : 5)) {
          ch = art.clouds ? (d === 0 ? '╎' : '│') : hash(rx, y + (anim >> 4)) % 2 ? '1' : '0';
          fg = art.rain[d]!;
        }
      }
      if (ember && ch === ' ' && y === emberY) {
        ch = (anim + ex) % 8 < 4 ? '•' : '·';
        fg = art.ember;
      }
      put(v, vx, vy, ch, fg, cbg);
    }
  }
}

// ─── Tiles ───────────────────────────────────────────────────────────────────────────────────────

function depthBelowSurface(w: World, x: number, y: number): number {
  let d = 0;
  while (d < 6 && isSolid(tileAt(w, x, y - d - 1))) d++;
  return d;
}

const openAt = (w: World, x: number, y: number): boolean => !isSolid(tileAt(w, x, y));

/** Draws tile (wx, wy), column `sub`, at view cell (x, y); false when the tile is open air. */
function tileCell(v: Surface, x: number, y: number, g: Game, art: LevelArt, wx: number, wy: number, sub: number, sc: number, anim: number, bg: Color): boolean {
  const w = g.world;
  const t = tileAt(w, wx, wy);
  const wide = sc > 1;
  const edgeL = sub === 0;
  const edgeR = sub === sc - 1;
  switch (t) {
    case '#': {
      const d = depthBelowSurface(w, wx, wy);
      const base = art.groundBg[d]!;
      if (d === 0) {
        const lip = edgeL && openAt(w, wx - 1, wy) ? art.groundLipL : edgeR && openAt(w, wx + 1, wy) ? art.groundLipR : art.groundTop;
        put(v, x, y, '▀', lip, wide ? art.groundTopWide : base);
        return true;
      }
      if (wide && edgeL && openAt(w, wx - 1, wy)) {
        put(v, x, y, '▌', art.groundBevelL, base);
        return true;
      }
      if (wide && edgeR && openAt(w, wx + 1, wy)) {
        put(v, x, y, '▐', art.groundBevelR, base);
        return true;
      }
      const hs = hash(wx, wy);
      if (hs % 31 === 0 && (!wide || sub === 0)) {
        put(v, x, y, wide ? '◉' : '•', art.via, base);
        return true;
      }
      const trace = art.groundTrace[d]!;
      if (wide && hs % 31 === 0) {
        put(v, x, y, '─', trace, base);
        return true;
      }
      const horiz = wy % 3 === 1 && hs % 7 !== 0;
      const vert = (wx + Math.floor(wy / 3) * 5) % 9 === 0 && (!wide || sub === 0);
      const ch = horiz && vert ? '┼' : horiz ? '─' : vert ? '│' : wide && hs % 97 === 5 && sub === 1 ? '▪' : ' ';
      put(v, x, y, ch, ch === '▪' ? art.viaDim : trace, base);
      return true;
    }
    case 'S': {
      if (!isSolid(tileAt(w, wx, wy - 1))) put(v, x, y, '▀', art.rackTop, wide ? art.rackTopWide : art.rackBg);
      else if (wide && edgeL && openAt(w, wx - 1, wy)) put(v, x, y, '▌', art.rackBevel, art.rackBg);
      else if (wy % 2 === 0) put(v, x, y, '━', art.rackFg, art.rackBg);
      else {
        const hs = hash(wx * 2 + sub, wy);
        if (hs % 3 === 0) put(v, x, y, '•', (Math.floor(anim / 4) + hs) % 9 > 1 ? art.rackLed[hs % art.rackLed.length]! : art.rackLedOff, art.rackBg);
        else put(v, x, y, wide ? '░' : '·', art.rackDim, art.rackBg);
      }
      return true;
    }
    case '=': {
      if (!isSolid(tileAt(w, wx, wy - 1))) put(v, x, y, '▀', art.girderTop, wide ? art.girderTopWide : art.girderBg);
      else put(v, x, y, (wx * sc + sub + wy) % 2 === 0 ? '╲' : '╱', art.girderFg, art.girderBg);
      return true;
    }
    case '<':
    case '>': {
      const dir = t === '>' ? 1 : -1;
      const ph = Math.floor(g.t * 6 * sc);
      const m = (((wx * sc + sub - dir * ph) % (3 * sc)) + 3 * sc) % (3 * sc);
      if (m === 0) put(v, x, y, dir > 0 ? '▸' : '◂', art.beltArrow, art.beltArrowBg, Attr.Bold);
      else put(v, x, y, '▀', art.beltTop, art.girderBg);
      return true;
    }
    case '-': {
      const pulse = (((wx * sc + sub + Math.floor(g.t * 14 * sc)) % (16 * sc)) + 16 * sc) % (16 * sc) < sc;
      const end = (edgeL && tileAt(w, wx - 1, wy) !== '-') || (edgeR && tileAt(w, wx + 1, wy) !== '-');
      put(v, x, y, '▀', pulse ? ART.white : end ? art.platformEnd : art.platform, bg);
      return true;
    }
    case '^': {
      const hs = hash(wx * 7 + sub + Math.floor(anim / 2), wy);
      const glitch = hs % 23 === 0;
      const k = ((wx + Math.floor(g.t * 2)) & 3) / 6;
      put(v, x, y, glitch ? '◆▴◢◣'[hs % 4]! : '▲', glitch ? ART.glitch : mix(ART.spike, ART.spikeHi, k), mix(bg, ART.spikeGlow, 0.16));
      return true;
    }
    case '|': {
      const st = firewallState(g.t, wx);
      if (st === 'on') {
        const hs = hash(wx + anim * 13, wy + sub);
        const fg = mix(ART.fire, ART.fireHot, (hs % 100) / 100);
        if (wide) put(v, x, y, edgeL ? '▐' : '▌', fg, mix(bg, ART.fireGlow, 0.35));
        else put(v, x, y, '█▓▒'[hs % 3]!, fg, mix(bg, ART.fireGlow, 0.3));
      } else if (st === 'warn') {
        put(v, x, y, wide ? (edgeL ? '▕' : '▏') : '┊', anim % 4 < 2 ? ART.fireWarn : mix(bg, ART.fire, 0.3), wide ? mix(bg, ART.fire, 0.08) : bg);
      } else put(v, x, y, wide ? (edgeL ? '▕' : '▏') : '┊', mix(bg, ART.fire, 0.25), bg);
      return true;
    }
    case 's': {
      const last = w.springs.get(wy * w.w + wx);
      const squashed = last !== undefined && g.t - last < 0.18;
      put(v, x, y, squashed ? '▂' : '═', ART.chip, mix(bg, ART.chip, 0.12), Attr.Bold);
      return true;
    }
    default:
      return false;
  }
}

/** The background, the tiles and every entity but the robot. */
export function drawWorld(v: Surface, wr: Rect, g: Game, art: LevelArt, sky: readonly Color[], cam: Camera, anim: number, step = 1): void {
  const w = g.world;
  const sc = cam.sc;
  drawBackground(v, wr, art, sky, cam.x, cam.y, anim, sc, step);
  for (let y = 0; y < wr.height; y++) {
    const wy = y + cam.y;
    if (wy < 0 || wy >= w.h) continue;
    const row = w.tiles[wy]!;
    const bg = sky[y]!;
    for (let x = 0; x < wr.width; x++) {
      const px = x + cam.x;
      const wx = Math.floor(px / sc);
      if (wx < 0 || wx >= w.w) continue;
      const t = row[wx]!;
      if (t === ' ') continue;
      tileCell(v, wr.x + x, wr.y + y, g, art, wx, wy, px - wx * sc, sc, anim, bg);
    }
  }
  const sx = (x: number): number => wr.x + Math.round(x * sc) - cam.x;
  const sy = (y: number): number => wr.y + y - cam.y;
  const inside = (x: number, y: number): boolean => x >= wr.x && x < wr.x + wr.width && y >= wr.y && y < wr.y + wr.height;
  const putIn = (x: number, y: number, ch: string, fg: Color, bg: Color, attrs = 0): void => {
    if (inside(x, y)) put(v, x, y, ch, fg, bg, attrs);
  };
  const overIn = (x: number, y: number, ch: string, fg: Color, attrs = 0): void => {
    if (inside(x, y)) over(v, x, y, ch, fg, attrs);
  };

  // Lifts: a glowing slab with bright end caps (and rails under the vertical ones).
  for (const pl of w.platforms) {
    const x0 = sx(pl.x);
    const y0 = sy(Math.round(pl.y));
    const n = 4 * sc;
    for (let i = 0; i < n; i++) {
      const shine = (Math.floor(g.t * 10) + i) % (n + 6) === 0;
      putIn(x0 + i, y0, '▀', shine ? ART.white : i === 0 || i === n - 1 ? art.accent : art.accent2, art.liftBg, Attr.Bold);
    }
    if (pl.kind === 'v') for (let i = 1; i < n - 1; i += 2 * sc) overIn(x0 + i, y0 + 1, '╵', art.liftRail);
  }

  // Checkpoints: a flag pole; the flag is raised and waves once passed.
  for (const cp of w.checkpoints) {
    const x0 = sx(cp.x);
    const y0 = sy(cp.y);
    const pulse = (Math.floor(g.t * 6) & 1) * 0.3;
    const flagC = cp.active ? mix(art.accent2, ART.white, pulse) : ART.flagOff;
    overIn(x0, y0, '┃', cp.active ? ART.pole : ART.poleOff);
    overIn(x0, y0 - 1, '┃', cp.active ? ART.pole : ART.poleOff);
    overIn(x0, y0 - 2, '•', cp.active ? mix(art.accent, ART.white, pulse) : ART.poleOff, Attr.Bold);
    if (sc > 1) {
      const fy = cp.active ? y0 - 1 : y0;
      overIn(x0 + 1, fy, '▀', flagC, Attr.Bold);
      overIn(x0 + 2, fy, cp.active ? (Math.floor(g.t * 6) % 2 ? '▀' : '▔') : '▘', flagC, Attr.Bold);
    } else overIn(x0 + 1, y0 - 1, cp.active ? '▶' : '▸', flagC, cp.active ? Attr.Bold : 0);
  }

  // Bits and golden chips.
  for (const k of w.pickups) {
    if (k.taken) continue;
    const x0 = sx(k.x);
    const y0 = sy(k.y);
    if (x0 < wr.x - 2 || x0 >= wr.x + wr.width + 1 || y0 < wr.y || y0 >= wr.y + wr.height) continue;
    if (k.kind === 'bit') {
      const ph = (Math.floor(anim / 5) + k.x * 2 + k.y) % 8;
      const shine = (anim - k.x * 2 + 4000) % 48 < 3;
      const face = shine ? ART.bitShine : ART.bit;
      if (sc > 1) {
        const edge = ph === 3;
        const half = ph === 2 || ph === 4;
        overIn(x0, y0, edge ? '▕' : '▐', face, Attr.Bold);
        overIn(x0 + 1, y0, edge || half ? '▏' : '▌', ART.bitEdge, Attr.Bold);
      } else putIn(x0, y0, ph < 4 ? '1' : '0', ART.bitInk, face, Attr.Bold);
    } else {
      const on = anim % 10 < 5;
      if (sc > 1) {
        putIn(x0, y0, '+', ART.chipInk, on ? ART.chip : ART.chipHi, Attr.Bold);
        putIn(x0 + 1, y0, '1', ART.chipInk, on ? ART.chip : ART.chipHi, Attr.Bold);
      } else overIn(x0, y0, '▣', on ? ART.chip : ART.chipSpark, Attr.Bold);
      const tw = (anim >> 2) % 8;
      if (tw === 0) overIn(x0 + sc, y0 - 1, '✦', ART.chipSpark);
      if (tw === 4) overIn(x0 - 1, y0 + 1, '·', ART.chipSpark);
    }
  }

  drawPortal(v, wr, g, art, cam, anim, inside);

  // Bugs.
  for (const e of w.enemies) {
    const x0 = sx(e.x);
    const y0 = sy(Math.round(e.y));
    if (x0 < wr.x - 4 || x0 >= wr.x + wr.width + 1) continue;
    if (!e.alive) {
      if (e.deadT < 0.35) for (let i = 0; i < 2 * sc; i++) overIn(x0 + i, y0, '▁', e.kind === 'walker' ? ART.bugAntenna : ART.flyWing);
      continue;
    }
    const left = e.vx < 0;
    if (e.kind === 'walker') {
      const f = Math.floor(g.t * 8 + e.phase) % 2;
      if (sc > 1) {
        const legA = f ? '▖' : '▗';
        const legB = f ? '▗' : '▖';
        const cells: readonly [string, Color, Color | undefined][] = left
          ? [['•', ART.white, ART.bugDark], [legA, ART.bugDark, ART.bug], [legB, ART.bugDark, ART.bug], ['▌', ART.bugShade, undefined]]
          : [['▐', ART.bugShade, undefined], [legB, ART.bugDark, ART.bug], [legA, ART.bugDark, ART.bug], ['•', ART.white, ART.bugDark]];
        cells.forEach(([ch, fg, bg], i) => {
          if (bg === undefined) overIn(x0 + i, y0, ch, fg);
          else putIn(x0 + i, y0, ch, fg, bg, ch === '•' ? Attr.Bold : 0);
        });
        overIn(left ? x0 : x0 + 3, y0 - 1, left ? '╲' : '╱', ART.bugAntenna);
      } else {
        // One cell per half: the eye is dark on the orange shell (white would not read on it).
        putIn(x0, y0, left ? '•' : f ? '▖' : '▗', ART.bugDark, ART.bug, left ? Attr.Bold : 0);
        putIn(x0 + 1, y0, left ? (f ? '▗' : '▖') : '•', ART.bugDark, ART.bug, left ? 0 : Attr.Bold);
      }
    } else {
      const f = Math.floor(g.t * 10 + e.phase) % 2;
      if (sc > 1) {
        overIn(x0, y0, f ? '◥' : '◢', ART.flyWing, Attr.Bold);
        if (left) {
          putIn(x0 + 1, y0, '•', ART.white, ART.flyDark, Attr.Bold);
          putIn(x0 + 2, y0, '▌', ART.fly, ART.flyDark);
        } else {
          putIn(x0 + 1, y0, '▐', ART.fly, ART.flyDark);
          putIn(x0 + 2, y0, '•', ART.white, ART.flyDark, Attr.Bold);
        }
        overIn(x0 + 3, y0, f ? '◤' : '◣', ART.flyWing, Attr.Bold);
      } else {
        overIn(x0, y0, f ? '◥' : '◢', ART.fly, Attr.Bold);
        overIn(x0 + 1, y0, f ? '◤' : '◣', ART.fly, Attr.Bold);
      }
    }
  }
}

/** The deploy portal: a 4×4 ring in shifting colours with a churning core and orbiting sparkles. */
function drawPortal(v: Surface, wr: Rect, g: Game, art: LevelArt, cam: Camera, anim: number, inside: (x: number, y: number) => boolean): void {
  const o = g.world.portal;
  const sc = cam.sc;
  const x0 = wr.x + Math.round(o.x * sc) - cam.x;
  const y0 = wr.y + o.y - 3 - cam.y;
  const n = 4 * sc;
  if (x0 + n + 2 < wr.x || x0 - 2 >= wr.x + wr.width) return;
  const hue = [art.accent, ART.violet, ART.teal, art.accent2];
  const at = (i: number): Color => hue[(Math.floor(anim / 3) + i) % hue.length]!;
  const pulse = (Math.floor(g.t * 4) & 3) / 6;
  const core = mix(ART.portalCore, art.accent, 0.12 * pulse);
  for (let i = 1; i < n - 1; i++) {
    if (inside(x0 + i, y0)) over(v, x0 + i, y0, '▄', at(i), Attr.Bold);
    if (inside(x0 + i, y0 + 3)) over(v, x0 + i, y0 + 3, '▀', at(n - i), Attr.Bold);
  }
  for (let j = 1; j <= 2; j++) {
    if (inside(x0, y0 + j)) over(v, x0, y0 + j, '▐', at(j), Attr.Bold);
    if (inside(x0 + n - 1, y0 + j)) over(v, x0 + n - 1, y0 + j, '▌', at(j + 2), Attr.Bold);
    for (let i = 1; i < n - 1; i++) {
      if (!inside(x0 + i, y0 + j)) continue;
      const k = (Math.floor(anim / 2) + i + j * 2) % 6;
      const mid = Math.abs(i - (n - 1) / 2) < sc * 0.6;
      put(v, x0 + i, y0 + j, mid ? '▓' : '░▒▓█▓▒'[k]!, mid ? mix(ART.white, at(i), 0.3 + pulse) : hue[(k + i) % hue.length]!, core);
    }
  }
  if (sc > 1) {
    const label = 'DEPLOY';
    const lx = x0 + Math.floor((n - label.length) / 2);
    for (let i = 0; i < label.length; i++) {
      if (inside(lx + i, y0 - 2)) over(v, lx + i, y0 - 2, label[i]!, (Math.floor(g.t * 8) - i) % 8 === 0 ? ART.white : art.accentText, Attr.Bold);
    }
  }
  // Sparkles orbiting the ring (a fixed table of eight positions, turning with the level clock).
  for (let k = 0; k < (sc > 1 ? 2 : 1); k++) {
    const [ox, oy] = ORBIT[(Math.floor(g.t * 4) + k * 4) % ORBIT.length]!;
    const px = Math.round(x0 + (n - 1) / 2 + ox * (n / 2 + 1.5));
    const py = Math.round(y0 + 1.5 + oy * 2.4);
    if (inside(px, py)) over(v, px, py, anim % 6 < 3 ? '✦' : '·', ART.white);
  }
}

const ORBIT: readonly (readonly [number, number])[] = Object.freeze([
  [1, 0],
  [0.7071, 0.7071],
  [0, 1],
  [-0.7071, 0.7071],
  [-1, 0],
  [-0.7071, -0.7071],
  [0, -1],
  [0.7071, -0.7071],
]);

// ─── The robot ───────────────────────────────────────────────────────────────────────────────────

/** Leg quadrants under the body row of the four-column robot (upper half = body). */
const LEGS: Readonly<Record<'stand' | 'rise' | 'fall', readonly string[]>> = Object.freeze({
  stand: ['▀', '▛', '▜', '▀'],
  rise: ['▀', '▜', '▛', '▀'],
  fall: ['▛', '▀', '▀', '▜'],
});
const RUN: readonly (readonly string[])[] = Object.freeze([
  ['▜', '▀', '▀', '▛'],
  ['▀', '▛', '▀', '▛'],
  ['▀', '▜', '▛', '▀'],
  ['▜', '▀', '▜', '▀'],
]);
const RUN1: readonly (readonly [string, string])[] = Object.freeze([
  ['▛', '▜'],
  ['▀', '▜'],
  ['▜', '▛'],
  ['▛', '▀'],
]);

/** The robot at view cell (sx, sy) (its top-left): 2×2 cells at scale 1, 4×2 with an antenna at scale 2. */
export function drawHero(v: Surface, sx: number, sy: number, pose: Pose, facing: -1 | 1, runPhase: number, sc: number, anim: number): void {
  if (pose === 'hidden') return;
  const { head, eye, body, bodyDark, bodyLight, visor } = HERO;
  if (sc === 1) {
    if (pose === 'dot') return over(v, sx, sy + 1, '·', head);
    if (pose === 'tiny') return over(v, sx, sy + 1, '▪', eye);
    if (pose === 'squash') {
      over(v, sx, sy, '▄', facing > 0 ? head : eye);
      over(v, sx + 1, sy, '▄', facing > 0 ? eye : head);
      over(v, sx, sy + 1, '█', body);
      over(v, sx + 1, sy + 1, '█', body);
      return;
    }
    if (facing > 0) {
      over(v, sx, sy, '█', head);
      put(v, sx + 1, sy, '▀', head, eye);
    } else {
      put(v, sx, sy, '▀', head, eye);
      over(v, sx + 1, sy, '█', head);
    }
    const legs: readonly [string, string] = pose === 'rise' ? ['▜', '▛'] : pose === 'run' ? RUN1[runPhase % 4]! : ['▛', '▜'];
    over(v, sx, sy + 1, legs[0], body);
    over(v, sx + 1, sy + 1, legs[1], body);
    return;
  }
  if (pose === 'dot') return over(v, sx + 1, sy + 1, '•', head, Attr.Bold);
  if (pose === 'tiny') {
    over(v, sx + 1, sy + 1, '▄', head);
    over(v, sx + 2, sy + 1, '▄', eye);
    return;
  }
  const r = facing > 0;
  const blink = anim % 90 < 3;
  const eyeCell = (x: number, y: number): void => (blink ? put(v, x, y, '▄', visor, head) : put(v, x, y, '•', visor, eye, Attr.Bold));
  const shade = r ? [bodyDark, body, body, bodyLight] : [bodyLight, body, body, bodyDark];
  if (pose === 'squash') {
    over(v, sx, sy, '▗', head);
    over(v, sx + 1, sy, '▄', r ? head : eye);
    over(v, sx + 2, sy, '▄', r ? eye : head);
    over(v, sx + 3, sy, '▖', head);
    for (let i = 0; i < 4; i++) over(v, sx + i, sy + 1, '█', shade[i]!);
    return;
  }
  over(v, r ? sx + 1 : sx + 2, sy - 1, '╻', anim % 24 < 12 ? HERO.antennaOn : HERO.antennaOff, Attr.Bold);
  over(v, sx, sy, '▐', head);
  if (r) {
    put(v, sx + 1, sy, ' ', head, head);
    eyeCell(sx + 2, sy);
  } else {
    eyeCell(sx + 1, sy);
    put(v, sx + 2, sy, ' ', head, head);
  }
  over(v, sx + 3, sy, '▌', head);
  let legs: readonly string[] = pose === 'rise' ? LEGS.rise : pose === 'fall' ? LEGS.fall : pose === 'run' ? RUN[runPhase % 4]! : LEGS.stand;
  if (!r) legs = [...legs].reverse().map((c) => (c === '▛' ? '▜' : c === '▜' ? '▛' : c));
  for (let i = 0; i < 4; i++) over(v, sx + i, sy + 1, legs[i]!, shade[i]!);
}

/** Width of the robot in cells at scale `sc` (HERO_W tiles). */
export function heroCols(sc: number): number {
  return HERO_W * sc;
}

// ─── Particles ───────────────────────────────────────────────────────────────────────────────────

const GLYPHS: Readonly<Record<Tone, string>> = Object.freeze({
  [Tone.dust]: '·.·.·.·.',
  [Tone.spark]: '·•·•·•·•',
  [Tone.bit]: '+·✦+·✦+·',
  [Tone.gold]: '·*✦*·*✦+',
  [Tone.stomp]: '✦*·•▪✦*·',
  [Tone.die]: '█▓▒░▪·▓▒',
  [Tone.accent]: '✦·+✦·+✦·',
  [Tone.confetti]: '▪▘▝·*▪▘▝',
  [Tone.portal]: '········',
});

/** The colour of a particle of `tone` (number `glyph` of its burst). */
export function toneColor(tone: Tone, glyph: number, art: LevelArt): Color {
  switch (tone) {
    case Tone.dust:
      return glyph & 1 ? ART.dust : ART.dustDark;
    case Tone.spark:
      return glyph & 1 ? HERO.eye : ART.white;
    case Tone.bit:
      return glyph % 3 === 0 ? ART.bit : glyph % 3 === 1 ? ART.bitShine : ART.white;
    case Tone.gold:
      return glyph & 1 ? ART.chip : ART.chipSpark;
    case Tone.stomp:
      return [ART.stompHot, ART.stompPale, ART.white, ART.die][glyph & 3]!;
    case Tone.die:
      return [HERO.head, HERO.body, HERO.eye, ART.die][glyph & 3]!;
    case Tone.accent:
      return [art.accent, art.accent2, ART.white][glyph % 3]!;
    case Tone.confetti:
    case Tone.portal:
      return ART.rainbow[glyph % ART.rainbow.length]!;
  }
  return ART.white;
}

/** Particles over the world, fading into whatever they cross. */
export function drawParticles(v: Surface, wr: Rect, parts: readonly Particle[], cam: Camera, art: LevelArt): void {
  for (const p of parts) {
    const x = wr.x + Math.round(p.x * cam.sc) - cam.x;
    const y = wr.y + Math.round(p.y) - cam.y;
    if (x < wr.x || x >= wr.x + wr.width || y < wr.y || y >= wr.y + wr.height) continue;
    const bg = v.cellAt(x, y)?.bg ?? art.skyTop;
    const k = 1 - Math.min(1, (p.life / p.max) * 1.6);
    put(v, x, y, GLYPHS[p.tone][p.glyph & 7]!, mix(toneColor(p.tone, p.glyph, art), bg, k), bg);
  }
}

/** The ASCII form of a particle (plain renderer). */
export function plainParticleGlyph(tone: Tone): string {
  return tone === Tone.die ? '#' : tone === Tone.confetti ? '*' : tone === Tone.bit ? '+' : '.';
}
