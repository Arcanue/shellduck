/**
 * The sky in plain characters: for windows too small for the picture, and for terminals with 16
 * colours, none, or no half blocks. Every thing has a shape of its own, so it plays without colour.
 */

import type { Color, Style } from '../../engine/contracts/index.js';
import { Attr } from '../../engine/contracts/index.js';
import { TEXT_CONTRAST, themedAccent } from '../../engine/util/contrast.js';
import { blastColumns, mirrored, shieldRadius, sweepAt, wingmates } from './logic.js';
import { bannerOf, chipLine, type Scene } from './surface-render-hud.js';
import { KINDS, SHIP_Y, SWEEP_WARN, WATER_Y, WORLD_H, WORLD_W, isBoss } from './tuning.js';
import { Kind, Phase, type Foe } from './types.js';

/** By kind, for the ships of a flock. */
const MARK: readonly string[] = Object.freeze(['v', '(O)', '\\V/', '[=]', '{+}', '\\UUU/']);

export function drawPlain(sc: Scene): void {
  const { view, state, mono } = sc;
  const t = sc.ctx.theme;
  const W = view.width;
  const H = view.height;
  const style = (c: Color, attrs = 0): Style => (mono ? { attrs } : { fg: themedAccent(c, t, TEXT_CONTRAST), bg: t.surface.base, attrs });
  const beam = style(t.brand.pondTeal, Attr.Bold);
  const thorn = style(t.status.danger, Attr.Bold);
  const ship = style(t.text.primary);
  const shot = style(t.status.warning);
  const water = style(t.status.info);
  const lead = style(t.text.primary, Attr.Bold);

  view.fill({ x: 0, y: 0, width: W, height: H }, mono ? {} : { fg: t.text.primary, bg: t.surface.base });
  const col = (x: number): number => Math.floor((x / WORLD_W) * W);
  const row = (y: number): number => 1 + Math.floor((y / WORLD_H) * (H - 2));
  const put = (x: number, y: number, s: string, as: Style): void => {
    if (y >= 1 && y < H - 1) view.text(x, y, s, as);
  };
  const middle = (x: number, y: number, s: string, as: Style): void => put(col(x) - (s.length >> 1), y, s, as);
  const shore = Math.min(H - 2, row(WATER_Y) + (row(WATER_Y) <= row(SHIP_Y) ? 1 : 0));
  const deck = shore - 1;

  put(0, shore, '~'.repeat(W), water);
  for (const s of state.sweeps) {
    const lit = s.t >= SWEEP_WARN;
    for (let y = Math.max(1, row(s.oy) + 1); y < (s.held ? deck - 1 : shore); y++) put(col(sweepAt(s, ((y - 0.5) / (H - 2)) * WORLD_H)), y, lit ? '#' : ':', lit ? beam : shot);
  }
  for (const f of state.foes) if (isBoss(f.k)) flagship(f);
  for (const f of state.foes) if (!isBoss(f.k)) middle(f.x, row(f.y), MARK[f.k]!, f.hit > 0 ? { ...ship, attrs: Attr.Bold } : ship);
  for (const s of state.shots) put(col(s.x), Math.min(deck - 1, row(s.y)), "'", shot);
  if (state.blast > 0) {
    for (const c of blastColumns(state)) {
      const half = Math.max(0, Math.round((c.hw / WORLD_W) * W));
      for (let y = 1; y < deck; y++) put(col(c.x) - half, y, half === 0 ? '|' : `|${'='.repeat(half * 2 - 1)}|`, beam);
    }
  }
  for (const b of state.bolts) put(col(b.x), Math.min(b.y >= SHIP_Y - 3 ? deck : deck - 1, row(b.y)), b.thorn ? '*' : '|', b.thorn ? thorn : beam);
  if (state.phase !== Phase.Over) {
    for (const dx of wingmates(state)) middle(state.x + dx, deck, '^', ship);
    if (state.safe === 0 || ((state.safe >> 3) & 1) === 0) middle(state.x, deck, '/A\\', lead);
    if (state.shield > 0) {
      const half = Math.max(2, Math.round((shieldRadius(state) / WORLD_W) * W));
      put(col(state.x) - half, deck - 1, `.${'-'.repeat(half * 2 - 1)}.`, beam);
      put(col(state.x) - half, deck, '(', beam);
      put(col(state.x) + half, deck, ')', beam);
    }
  }
  const p = state.popups[state.popups.length - 1];
  if (p !== undefined) middle(p.x, Math.max(1, row(p.y) - 1), p.text, lead);
  const banner = bannerOf(state);
  if (banner !== undefined && sc.ctx.menuOpen !== true && !state.paused) chipLine(sc, banner.small === '' ? banner.big : `${banner.big} - ${banner.small}`, H >> 1);

  function flagship(f: Foe): void {
    const half = Math.max(4, Math.round((KINDS[f.k]!.hw / WORLD_W) * W));
    const y = row(f.y);
    const as = f.hit > 0 ? { ...ship, attrs: Attr.Bold } : ship;
    const fill = f.k === Kind.Lamplighter ? 'o' : f.k === Kind.MirrorCount ? (mirrored(f) ? '=' : ' ') : 'W';
    const inside = Array.from({ length: half * 2 - 1 }, (_, i) => (fill === 'o' ? ((i & 1) === 0 ? 'o' : ' ') : fill)).join('');
    put(col(f.x) - half, y - 1, `/${(f.k === Kind.CrownNest ? '^' : '-').repeat(half * 2 - 1)}\\`, as);
    put(col(f.x) - half, y, `[${inside}]`, as);
    put(col(f.x) - half, y + 1, `\\${'_'.repeat(half * 2 - 1)}/`, as);
  }
}
