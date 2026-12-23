/**
 * The world without block art: for ASCII-only terminals (glyph tier G0: the Linux console, ambiguous-
 * wide setups) and for monochrome. Every tile, pickup, bug and the robot has a printable ASCII form,
 * coloured from the level's art palette when the terminal has colour, and set apart by attributes
 * (bold, inverse) when it has none, so the whole game stays readable and playable.
 *
 *   #  circuit board    %  server rack    =  girder    < >  conveyors    -  data platform
 *   ^  spikes           |  firewall (on; : warming up)  ~  spring        o  bit    *  golden chip
 *   !  checkpoint (F once raised)   () crawling bug   }{ flying bug   [==] lift   @ portal ring
 */

import type { Color, Rect, Style, Surface } from '../../engine/contracts/index.js';
import { Attr } from '../../engine/contracts/index.js';
import { HERO_W, firewallState, tileAt, type Game } from './logic.js';
import type { Particle } from './module-fx.js';
import { ART, HERO, type LevelArt } from './palette.js';
import type { Camera } from './surface-layout.js';
import { plainParticleGlyph, toneColor, type Pose } from './surface-render-world.js';

const S: { fg?: Color; bg?: Color; attrs: number } = { attrs: 0 };

function put(v: Surface, x: number, y: number, ch: string, mono: boolean, fg: Color, bg: Color, attrs = 0): void {
  if (mono) {
    delete S.fg;
    delete S.bg;
  } else {
    S.fg = fg;
    S.bg = bg;
  }
  S.attrs = attrs;
  v.set(x, y, ch, S as Style);
}

/** One tile's ASCII glyph, colour and attributes. */
function plainTile(g: Game, art: LevelArt, wx: number, wy: number): readonly [string, Color, number] | undefined {
  const t = tileAt(g.world, wx, wy);
  switch (t) {
    case '#':
      return ['#', art.groundTop, 0];
    case 'S':
      return ['%', art.rackTop, 0];
    case '=':
      return ['=', art.girderTop, 0];
    case '<':
    case '>':
      return [t, art.accent2, Attr.Bold];
    case '-':
      return ['-', art.platform, Attr.Bold];
    case '^':
      return ['^', ART.spike, Attr.Bold];
    case '|': {
      const st = firewallState(g.t, wx);
      return st === 'on' ? ['|', ART.fire, Attr.Bold] : st === 'warn' ? [':', ART.fireWarn, 0] : [' ', ART.fire, 0];
    }
    case 's':
      return ['~', ART.chip, Attr.Bold];
    default:
      return undefined;
  }
}

/** The world in ASCII (and attributes in monochrome). */
export function drawWorldPlain(v: Surface, wr: Rect, g: Game, art: LevelArt, sky: readonly Color[], cam: Camera, anim: number, mono: boolean): void {
  const w = g.world;
  const sc = cam.sc;
  for (let y = 0; y < wr.height; y++) {
    const wy = y + cam.y;
    const bg = sky[y]!;
    for (let x = 0; x < wr.width; x++) {
      const px = x + cam.x;
      const wx = Math.floor(px / sc);
      const tile = wy >= 0 && wy < w.h && wx >= 0 && wx < w.w ? plainTile(g, art, wx, wy) : undefined;
      if (tile === undefined) put(v, wr.x + x, wr.y + y, ' ', mono, bg, bg);
      else put(v, wr.x + x, wr.y + y, tile[0], mono, tile[1], bg, tile[2]);
    }
  }
  const sx = (x: number): number => wr.x + Math.round(x * sc) - cam.x;
  const sy = (y: number): number => wr.y + y - cam.y;
  const inside = (x: number, y: number): boolean => x >= wr.x && x < wr.x + wr.width && y >= wr.y && y < wr.y + wr.height;
  const text = (x: number, y: number, s: string, fg: Color, attrs = 0): void => {
    for (let i = 0; i < s.length; i++) {
      if (!inside(x + i, y)) continue;
      const bg = sky[y - wr.y]!;
      put(v, x + i, y, s[i]!, mono, fg, bg, attrs);
    }
  };
  for (const pl of w.platforms) text(sx(pl.x), sy(Math.round(pl.y)), sc > 1 ? '[======]' : '[==]', art.accent2, Attr.Bold);
  for (const cp of w.checkpoints) {
    text(sx(cp.x), sy(cp.y), '|', cp.active ? ART.pole : ART.poleOff);
    text(sx(cp.x), sy(cp.y) - 1, cp.active ? 'F' : '!', cp.active ? art.accent2 : ART.poleOff, cp.active ? Attr.Bold : 0);
  }
  for (const k of w.pickups) {
    if (k.taken) continue;
    // One character per pickup (at 2 cells a tile too), so a pickup never blanks the tile beside it.
    text(sx(k.x) + (sc > 1 && k.kind === 'bit' ? 1 : 0), sy(k.y), k.kind === 'bit' ? 'o' : sc > 1 ? '**' : '*', k.kind === 'bit' ? ART.bit : ART.chip, Attr.Bold);
  }
  // The portal ring: 4 tiles square.
  const o = w.portal;
  const px0 = sx(o.x);
  const py0 = sy(o.y - 3);
  const n = 4 * sc;
  const ring = ['@'.repeat(n), `@${' '.repeat(n - 2)}@`, `@${' '.repeat(n - 2)}@`, '@'.repeat(n)];
  ring.forEach((row, j) => text(px0, py0 + j, row, (anim >> 2) % 2 ? art.accent : art.accent2, Attr.Bold));
  for (const e of w.enemies) {
    if (!e.alive) continue;
    const glyph = e.kind === 'walker' ? (sc > 1 ? '(oo)' : '()') : sc > 1 ? '}{}{' : '}{';
    text(sx(e.x), sy(Math.round(e.y)), glyph, e.kind === 'walker' ? ART.bug : ART.fly, Attr.Bold);
  }
}

/** The robot in ASCII: `[o` over `/\` (mirrored when it faces left), in inverse video in monochrome. */
export function drawHeroPlain(v: Surface, wr: Rect, sx: number, sy: number, pose: Pose, facing: -1 | 1, runPhase: number, sc: number, mono: boolean): void {
  if (pose === 'hidden') return;
  const attrs = mono ? Attr.Bold | Attr.Inverse : Attr.Bold;
  const cell = (x: number, y: number, ch: string, fg: Color): void => {
    if (x < wr.x || x >= wr.x + wr.width || y < wr.y || y >= wr.y + wr.height) return;
    const bg = v.cellAt(x, y)?.bg ?? HERO.visor;
    put(v, x, y, ch, mono, fg, bg, attrs);
  };
  if (pose === 'dot' || pose === 'tiny') {
    cell(sx + (sc > 1 ? 1 : 0), sy + 1, pose === 'dot' ? '.' : 'o', HERO.eye);
    return;
  }
  const w = HERO_W * sc;
  const head = sc > 1 ? (facing > 0 ? '[ o]' : '[o ]') : facing > 0 ? '[o' : 'o]';
  const legs = pose === 'squash' ? '=' .repeat(w) : pose === 'run' ? (sc > 1 ? ([' /| ', ' |\\ '] as const)[runPhase % 2]! : (['/|', '|\\'] as const)[runPhase % 2]!) : sc > 1 ? ' /\\ ' : '/\\';
  for (let i = 0; i < w; i++) {
    cell(sx + i, sy, head[i]!, HERO.head);
    cell(sx + i, sy + 1, legs[i]!, HERO.body);
  }
}

/** Particles in ASCII. */
export function drawParticlesPlain(v: Surface, wr: Rect, parts: readonly Particle[], cam: Camera, art: LevelArt, sky: readonly Color[], mono: boolean): void {
  for (const p of parts) {
    const x = wr.x + Math.round(p.x * cam.sc) - cam.x;
    const y = wr.y + Math.round(p.y) - cam.y;
    if (x < wr.x || x >= wr.x + wr.width || y < wr.y || y >= wr.y + wr.height) continue;
    put(v, x, y, plainParticleGlyph(p.tone), mono, toneColor(p.tone, p.glyph, art), sky[y - wr.y]!);
  }
}
