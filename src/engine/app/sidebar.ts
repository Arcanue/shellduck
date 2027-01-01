/**
 * The sessions sidebar of a standalone `sudocade play <game>` (no hub).
 *
 * Live sessions are the hub's job: the hub's play screen has the real sidebar with every Claude and
 * Codex session (src/hub/app/sessions/sidebar.ts, decision O4). A standalone game has no session
 * registry, so its sidebar only says where the sessions are (DEC-17): its frame, the "Sessions"
 * heading, the pointer to the hub, and the F2 chip.
 *
 * Drawing rules: it paints every cell of its view each frame (the presenter's diff keeps the cost at
 * zero bytes when nothing changed), and it uses only G0/G1 glyphs (box drawing for the edge, ASCII
 * for everything else), so it is identical in every terminal that can play.
 */

import type { GlyphTier, Surface, ThemeTokens } from '../contracts/index.js';
import { Attr, borderFor } from '../contracts/index.js';
import type { SidebarMode } from './layout.js';

/** The sidebar heading. */
export const SIDEBAR_TITLE = 'Sessions';

/** What the panel says: a standalone game does not track sessions; the hub does. ASCII only (G0). */
export const SIDEBAR_EMPTY_TEXT = 'Sessions show in the hub: run `sudocade`';

/** The key that toggles the sidebar, as its chip shows it. */
export const SIDEBAR_TOGGLE_CHIP = 'F2';

/** Draws the sidebar in `mode` into `view` (which covers exactly the sidebar's rect). */
export function drawSidebar(view: Surface, mode: SidebarMode, theme: ThemeTokens, tier: GlyphTier): void {
  if (mode === 'hidden' || view.width <= 0 || view.height <= 0) return;
  const bg = theme.surface.sidebar;
  view.fill({ x: 0, y: 0, width: view.width, height: view.height }, { fg: theme.text.primary, bg });
  // The left edge separates the sidebar from the game, whatever the game drew next to it.
  const edge = borderFor('single', tier).left;
  for (let y = 0; y < view.height; y++) view.set(0, y, edge, { fg: theme.border.normal, bg });
  if (mode === 'strip') drawStrip(view, theme);
  else drawPanel(view, theme);
}

/** The thin strip: an "S" for sessions at the top and the toggle key at the bottom. */
function drawStrip(view: Surface, theme: ThemeTokens): void {
  const bg = theme.surface.sidebar;
  view.set(1, 0, 'S', { fg: theme.accent.primary, bg, attrs: Attr.Bold });
  if (view.height >= 3 && view.width >= 3) view.text(1, view.height - 1, SIDEBAR_TOGGLE_CHIP, { fg: theme.text.muted, bg }, view.width - 1);
}

/** The full panel: heading, rule, the pointer to the hub and the F2 chip on the last row. */
function drawPanel(view: Surface, theme: ThemeTokens): void {
  const bg = theme.surface.sidebar;
  const inner = view.width - 3;
  if (inner <= 0) return;
  view.text(2, 0, SIDEBAR_TITLE, { fg: theme.text.primary, bg, attrs: Attr.Bold }, inner);
  if (view.height >= 2) view.text(2, 1, '-'.repeat(Math.min(inner, SIDEBAR_TITLE.length)), { fg: theme.border.normal, bg }, inner);
  const lines = wrapWords(SIDEBAR_EMPTY_TEXT, inner);
  const last = view.height - 2; // keep the bottom row for the chip and one blank row above it
  for (let i = 0; i < lines.length && 3 + i < last; i++) view.text(2, 3 + i, lines[i]!, { fg: theme.text.muted, bg }, inner);
  if (view.height >= 4) drawChip(view, 2, view.height - 1, SIDEBAR_TOGGLE_CHIP, 'Hide', theme, inner);
}

/** A hint chip: `[key]` inverse, then its label in the chip label colour (report 03 §4.5). */
function drawChip(view: Surface, x: number, y: number, key: string, label: string, theme: ThemeTokens, maxWidth: number): void {
  const bg = theme.surface.sidebar;
  const used = view.text(x, y, ` ${key} `, { fg: theme.chip.keyFg, bg: theme.chip.keyBg, attrs: Attr.Bold }, maxWidth);
  if (used < maxWidth) view.text(x + used + 1, y, label, { fg: theme.chip.label, bg }, maxWidth - used - 1);
}

/** Greedy word wrap for plain ASCII placeholder text (words longer than `width` are cut). */
export function wrapWords(text: string, width: number): string[] {
  if (width <= 0) return [];
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter((w) => w !== '')) {
    const piece = word.length > width ? word.slice(0, width) : word;
    if (line === '') line = piece;
    else if (line.length + 1 + piece.length <= width) line += ` ${piece}`;
    else {
      lines.push(line);
      line = piece;
    }
  }
  if (line !== '') lines.push(line);
  return lines;
}
