/** The medals of one game on a shelf, four to a row. Arrows walk along them; the lit one says what it is for. */

import type { ReactElement } from 'react';

import type { ActionId, Size } from '../../../engine/contracts/index.js';
import type { AchievementView } from '../../contracts/index.js';
import { Box, Canvas, Column, Text, h, useGlyphTier, usePictures, useTheme, useUiEnv, type DrawPicture } from '../../../tui/index.js';
import { blend } from '../../../tui/pixel/index.js';
import { SETTINGS_KEYMAP } from '../keymaps.js';
import { drawMedal, ribbonHeight } from '../scene/medals.js';
import { useAutoFocus, useHubUi, useRemembered } from './context.js';
import { wheelStep } from './kit.js';
import { useGlide } from './motion.js';
import { Words } from './words.js';

const COLS = 4;
/** Rows under the medals: a gap, what the lit one is for, how far it is. */
const DETAIL = 3;

export interface CaseLayout {
  readonly cell: Size;
  readonly gapX: number;
  readonly gapY: number;
  /** Rows of cells on screen; the rest scroll. */
  readonly rows: number;
  readonly width: number;
  readonly height: number;
  /** Radius of a medal (pixels). */
  readonly r: number;
}

/** Pixels above a medal's ribbon. */
const MEDAL_TOP = 1;

/** How big the medals can be in `width × height` cells. */
export function caseLayout(count: number, width: number, height: number): CaseLayout {
  const all = Math.max(1, Math.ceil(count / COLS));
  const room = Math.max(4, height - DETAIL);
  const gapX = width >= 100 ? 3 : 1;
  const gapY = room >= 20 ? 1 : 0;
  const rows = Math.max(1, Math.min(all, Math.floor((room + gapY) / (5 + gapY))));
  const cellH = Math.min(12, Math.floor((room - gapY * (rows - 1)) / rows));
  const cellW = Math.min(30, Math.floor((width - gapX * (COLS - 1)) / COLS));
  // The name takes the last row but one, and the medal hangs clear of it.
  let r = 7;
  while (r > 2 && MEDAL_TOP + ribbonHeight(r) + r + 1 > (cellH - 2) * 2) r--;
  return { cell: { width: cellW, height: cellH }, gapX, gapY, rows, width: cellW * COLS + gapX * (COLS - 1), height: rows * cellH + gapY * (rows - 1), r };
}

/** "Won 12 Dec", "3 of 10", or nothing. */
export function trophyNote(a: AchievementView): string {
  if (a.unlockedAt !== undefined) {
    const d = new Date(a.unlockedAt);
    return `Won ${d.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]}`;
  }
  return a.goal !== undefined && a.goal > 1 ? `${(a.have ?? 0).toLocaleString('en-US')} of ${a.goal.toLocaleString('en-US')}` : '';
}

export function TrophyCase(props: { readonly id: string; readonly items: readonly AchievementView[]; readonly width: number; readonly height: number }): ReactElement {
  const ui = useHubUi();
  const auto = useAutoFocus('trophies.case', true);
  const theme = useTheme();
  const env = useUiEnv();
  const pictures = usePictures();
  const tier = useGlyphTier();
  const { items } = props;
  const n = items.length;
  const l = caseLayout(n, props.width, props.height);
  const [chosen, setChosen] = useRemembered<number>(`trophies.${props.id}`, 0);
  const at = Math.min(chosen, Math.max(0, n - 1));
  const row = Math.floor(at / COLS);
  const allRows = Math.max(1, Math.ceil(n / COLS));
  const first = Math.max(0, Math.min(allRows - l.rows, row - l.rows + 1));
  const gx = useGlide(at % COLS, 160);
  const gy = useGlide(row, 160);
  const top = useGlide(first, 160);
  const stepX = l.cell.width + l.gapX;
  const stepY = l.cell.height + l.gapY;
  const lit = items[at];
  const go = (to: number): boolean => {
    if (to < 0 || to >= n) return false;
    ui.cue('nav.move');
    setChosen(to);
    return true;
  };
  const onAction = (a: ActionId): boolean => {
    if (a === 'nav.left') return at % COLS === 0 ? true : go(at - 1) || true;
    if (a === 'nav.right') return at % COLS === COLS - 1 ? true : go(at + 1) || true;
    if (a === 'nav.up') return go(at - COLS);
    if (a === 'nav.down') return go(at + COLS) || (row < allRows - 1 && go(n - 1));
    if (a === 'nav.first' || a === 'nav.last') return go(a === 'nav.first' ? 0 : n - 1);
    return a === 'nav.confirm';
  };
  const draw: DrawPicture = (p, ctx) => {
    const cw = l.cell.width;
    const ch = l.cell.height * 2 - 1;
    const rx = gx * stepX;
    const ry = (gy - top) * stepY * 2;
    items.forEach((a, i) => {
      const x = (i % COLS) * stepX;
      const y = Math.round((Math.floor(i / COLS) - top) * stepY * 2);
      if (y + ch < 0 || y > p.height) return;
      p.roundRect(x, y, cw, ch, 2, a.unlockedAt !== undefined ? theme.surface.overlay : theme.surface.sunken, a.unlockedAt !== undefined ? 0.9 : 0.78);
    });
    p.roundRect(rx, ry, cw, ch, 2, theme.focus.ring);
    p.roundRect(rx + 1, ry + 1, cw - 2, ch - 2, 2, blend(theme.surface.overlay, theme.focus.ring, 0.22));
    items.forEach((a, i) => {
      const x = (i % COLS) * stepX + Math.floor(cw / 2);
      const y = Math.round((Math.floor(i / COLS) - top) * stepY * 2) + MEDAL_TOP + ribbonHeight(l.r);
      if (y - ribbonHeight(l.r) > p.height || y + l.r < 0) return;
      const won = a.unlockedAt !== undefined;
      const glint = won && !ctx.reducedMotion ? ((ctx.t + i * 420) % 4200) / 700 : undefined;
      drawMedal(p, theme, x, y, { medal: a.medal, won, r: l.r, ...(glint !== undefined && glint < 1 ? { glint } : {}) });
    });
  };
  const mark = (a: AchievementView): string => (tier >= 1 ? (a.unlockedAt !== undefined ? '●' : '○') : a.unlockedAt !== undefined ? '*' : '.');
  const anyWon = items.some((a) => a.unlockedAt !== undefined);
  const note = lit !== undefined ? trophyNote(lit) : '';
  return h(
    Column,
    { width: l.width, flexShrink: 0, alignItems: 'center' },
    h(
      Box,
      { width: l.width, height: l.height, flexShrink: 0, overflow: 'hidden', focusable: true, ...auto, focusId: 'trophies.case', focusStyle: {}, keymap: SETTINGS_KEYMAP, onAction, onWheel: (ev) => wheelStep(ev, 'column', (by) => void go(Math.min(n - 1, Math.max(0, Math.min(allRows - 1, row + by)) * COLS + (at % COLS)))) },
      h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, draw, rev: `${gx}/${gy}/${top}/${n}/${items.map((a) => (a.unlockedAt !== undefined ? 1 : 0)).join('')}`, ...(anyWon && ui.live ? { fps: 8 } : {}) }),
      ...items.map((a, i) => {
        const r = Math.floor(i / COLS) - first;
        if (r < 0 || r >= l.rows) return null;
        const selected = i === at;
        const won = a.unlockedAt !== undefined;
        return h(
          Box,
          { key: a.key, position: 'absolute', left: (i % COLS) * stepX, top: r * stepY, width: l.cell.width, height: l.cell.height, onClick: () => (env.focus('trophies.case'), void go(i)) },
          pictures ? null : h(Box, { position: 'absolute', left: 0, right: 0, top: Math.max(0, l.cell.height - 3), height: 1, justifyContent: 'center' }, h(Text, { fg: won ? 'accent.primary' : 'text.muted' }, mark(a))),
          h(Box, { position: 'absolute', left: 0, right: 0, top: l.cell.height - 2, height: 1, justifyContent: 'center' }, h(Text, { fg: won || selected ? 'text.primary' : 'text.secondary', bold: selected, inverse: selected && !pictures, wrap: 'truncate' }, a.title)),
        );
      }),
    ),
    h(Box, { height: 1, flexShrink: 0 }),
    h(
      Words,
      { align: 'center', maxWidth: l.width },
      h(Text, { fg: 'text.primary', wrap: 'truncate', align: 'center' }, lit === undefined ? 'Nothing here yet.' : lit.title.length > l.cell.width ? `${lit.title}: ${lit.description}` : lit.description),
      note !== '' ? h(Text, { fg: lit?.unlockedAt !== undefined ? 'accent.primary' : 'text.muted', wrap: 'truncate', align: 'center' }, note) : null,
    ),
    note === '' ? h(Box, { height: 1, flexShrink: 0 }) : null,
  );
}
