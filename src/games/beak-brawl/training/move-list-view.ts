/**
 * Draws the move list card (move-list.ts) over the pause card: a tab for each fighter of the match,
 * the frame-data table of the one shown, and Close. Every number comes from `moveListLines`, which
 * reads the fighter's table.
 */

import type { Style, Surface } from '../../../engine/contracts/index.js';
import { Attr, legibleOn, rect } from '../../../engine/contracts/index.js';
import { FIGHTERS } from '../fighters.js';
import type { BrawlState } from '../module-state.js';
import { card, type BrawlRenderCtx, type Inks } from '../surface-render.js';
import { moveListFighter, moveListLayout, moveListLines, moveListScrollMax } from './move-list.js';

export function drawMoveList(view: Surface, s: BrawlState, ctx: BrawlRenderCtx, inks: Inks): void {
  const lay = moveListLayout(view.width, view.height);
  const box = lay.box;
  const def = moveListFighter(s);
  const base = card(view, box, '', inks, ctx);
  const bg = base.bg!;
  const dim: Style = { fg: legibleOn(ctx.theme.text.muted, bg, 4.5, [base.fg!]), bg };
  const accent: Style = { fg: legibleOn(ctx.theme.accent.primary, bg, 4.5, [base.fg!]), bg, attrs: Attr.Bold };
  const hover = s.hover[ctx.player] ?? -1;
  // Tabs: the two fighters of the match, the open one highlighted (and bracketed, for no colour).
  lay.tabs.forEach((tab, i) => {
    const who = FIGHTERS[s.fight.who[i]!]!;
    const open = s.moves === i + 1;
    const label = `${i === 0 ? 'You' : 'Foe'}: ${who.name}`;
    const style: Style = open ? { fg: inks.selFg, bg: inks.selBg, attrs: Attr.Bold | (inks.mono ? Attr.Inverse : 0) } : { ...base, attrs: hover === tab.id ? Attr.Bold : 0 };
    view.fill(rect(tab.x, tab.y, tab.w, 1), style, ' ');
    view.text(tab.x, tab.y, open ? `[${label}]` : ` ${label}`, style, tab.w);
  });
  const inner = box.w - 4;
  view.text(box.x + 2, box.y + 2, `MOVE LIST: ${def.name.toUpperCase()}, ${def.archetype}`.slice(0, inner), accent, inner);
  const { header, lines } = moveListLines(def, inner);
  view.text(box.x + 2, lay.listY - 1, header.slice(0, inner), dim, inner);
  const at = Math.min(s.movesAt, moveListScrollMax(s, view.width, view.height));
  for (let i = 0; i < lay.visible; i++) {
    const line = lines[at + i];
    if (line === undefined) break;
    view.text(box.x + 2, lay.listY + i, line.slice(0, inner), base, inner);
  }
  // Scroll arrows only when the list is longer than the card.
  const more = lines.length > lay.visible;
  if (more) {
    view.text(lay.up.x, lay.up.y, at > 0 ? '[Up]' : '    ', hover === lay.up.id ? accent : dim, lay.up.w);
    view.text(lay.down.x, lay.down.y, at + lay.visible < lines.length ? '[Down]' : '      ', hover === lay.down.id ? accent : dim, lay.down.w);
  }
  const hint = more ? 'Left/Right fighter  Up/Down scroll' : 'Left/Right fighter';
  const hx = box.x + (more ? 18 : 2);
  if (hx + hint.length < lay.close.x - 1) view.text(hx, lay.close.y, hint, dim, lay.close.x - hx - 1);
  view.text(lay.close.x, lay.close.y, '[ Close ]', accent, lay.close.w);
}
