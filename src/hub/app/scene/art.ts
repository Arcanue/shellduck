/** Pictures for the sections: one icon and one colour each. */

import type { Color, ThemeTokens } from '../../../engine/contracts/index.js';
import { blend, drawSprite, spriteWidth, type PixelPainter, type Sprite } from '../../../tui/pixel/index.js';

const JOYSTICK: Sprite = ['.....RRRR.......', '....RRwRRR......', '....RwRRRR......', '....RRRRRR......', '.....RRRR.......', '......dd........', '......dd........', '..WWWWWWWWWWWW..', '.WWWWWWWWWWWWWW.', '.WWWWWWWWYYWWWW.', '.WWWWWWWWYYWTTW.', '.gWWWWWWWWWWTTg.', '..gggggggggggg..'];
const SWORD: Sprite = ['.............WWW', '............WWgW', '...........WWgW.', '..........WWgW..', '.........WWgW...', '........WWgW....', '..Y....WWgW.....', '..YY..WWgW......', '...YYWWgW.......', '....YYgW........', '...RRYYY........', '..RR..YYY.......', '.YR.............'];
const JIGSAW: Sprite = ['......WWW.......', '.....WWWWW......', '.....WWWWW......', '..WWWWWWWWWWW...', '..WWWWWWWWWWW...', '..WWWWWWWWWWWWW.', '..WWWWWWWWWWWWWW', '..WWWWWWWWWWWWW.', '..WWWWWWWWWWW...', '..WWWWgggWWWW...', '..WWWg...gWWW...', '..gggg...gggg...'];
const PAWN: Sprite = ['......WWWW......', '.....WWWWWg.....', '.....WWWWWg.....', '......WWWg......', '....WWWWWWWg....', '......WWWg......', '......WWWg......', '.....WWWWWg.....', '....WWWWWWWg....', '...WWWWWWWWWg...', '................', '..WWWWWWWWWWWg..', '..ggggggggggggg.'];
const DICE: Sprite = ['.Y.....WWWWWWW..', '.......WdWWWdW..', '..R....WWWWWWW.T', '.......WWWdWWW..', '.......WWWWWWW..', '.WWWWWWWdWWWdW..', '.WdWWWWWWWWWWW..', '.WWWWWWWgggggg..', '.WWWdWWWg...R...', '.WWWWWWWg.......', '.WdWWWdWg.T...Y.', '.WWWWWWWg.......', '..ggggggg.......'];
const PLAY: Sprite = ['.....WWWWWW.....', '...WWWWWWWWWW...', '..WWWdWWWWWWWW..', '..WWWdddWWWWWW..', '.WWWWdddddWWWWW.', '.WWWWdddddddWWW.', '.WWWWdddddWWWWW.', '..WWWdddWWWWWW..', '..WWWdWWWWWWWg..', '...WWWWWWWWgg...', '.....gggggg.....'];
const HEART: Sprite = ['..RRRR...RRRR...', '.RRwwRR.RRRRRR..', 'RRwwRRRRRRRRRRR.', 'RRwRRRRRRRRRRRR.', 'RRRRRRRRRRRRRRR.', '.RRRRRRRRRRRRR..', '..RRRRRRRRRRR...', '...RRRRRRRRR....', '....RRRRRRR.....', '.....RRRRR......', '......RRR.......', '.......R........'];

/** A section of the game library, as Home shows it. */
export type SectionArt = 'continue' | 'favorites' | 'arcade' | 'action' | 'puzzle' | 'board' | 'party';

const ICONS: Readonly<Record<SectionArt, Sprite>> = { continue: PLAY, favorites: HEART, arcade: JOYSTICK, action: SWORD, puzzle: JIGSAW, board: PAWN, party: DICE };

/** A section's colour in a theme. */
export function sectionColor(t: ThemeTokens, id: SectionArt): Color {
  switch (id) {
    case 'continue':
      return t.brand.duckYellow;
    case 'favorites':
      return t.status.danger;
    case 'arcade':
      return t.players[2] ?? t.status.danger;
    case 'action':
      return t.brand.beak;
    case 'puzzle':
      return t.status.success;
    case 'board':
      return t.status.info;
    case 'party':
      return t.brand.pondTeal;
  }
}

/** Draws a section's icon around (`cx`, `cy`). */
export function drawIcon(p: PixelPainter, t: ThemeTokens, id: SectionArt, cx: number, cy: number, scale: number, alpha = 1): void {
  const s = ICONS[id];
  const white = blend(t.text.primary, sectionColor(t, id), 0.08);
  const pal = {
    W: white,
    w: t.text.primary,
    g: blend(white, sectionColor(t, id), 0.45),
    d: blend(t.surface.sunken, sectionColor(t, id), 0.2),
    R: blend(t.status.danger, t.text.primary, 0.1),
    Y: t.brand.duckYellow,
    T: t.brand.pondTeal,
  };
  const x = cx - (spriteWidth(s) * scale) / 2;
  const y = cy - (s.length * scale) / 2;
  drawSprite(p, s, pal, x + scale, y + scale, { scale, solid: t.surface.scrim, alpha: 0.3 * alpha });
  drawSprite(p, s, pal, x, y, { scale, alpha });
}

/** A section's card: a rounded tile in its colour with the icon. `lit` 0..1 is how chosen it is. */
export function drawCard(p: PixelPainter, t: ThemeTokens, id: SectionArt, x: number, y: number, w: number, h: number, lit: number, fit: (c: Color) => Color = (c) => c): void {
  const color = sectionColor(t, id);
  const body = fit(blend(t.surface.base, color, 0.3 + 0.32 * lit));
  const r = Math.max(2, Math.round(Math.min(w, h) / 7));
  p.roundRect(x + 1, y + 2, w, h, r, t.surface.scrim, 0.35);
  if (lit > 0.02) p.roundRect(x - 2, y - 2, w + 4, h + 4, r + 2, t.focus.ring, lit);
  p.roundRect(x, y, w, h, r, body);
  // Light from above, and a band of the section's colour like a cartridge label.
  p.roundRect(x, y, w, Math.round(h * 0.45), r, fit(blend(body, t.text.primary, 0.08)));
  p.rect(x + 1, y + h - Math.max(2, Math.round(h * 0.12)) - 1, w - 2, Math.max(2, Math.round(h * 0.12)), fit(blend(body, t.surface.sunken, 0.35)));
  const scale = w >= 36 && h >= 28 ? 2 : 1;
  drawIcon(p, t, id, x + w / 2, y + h * 0.46, scale, 0.55 + 0.45 * lit);
}
