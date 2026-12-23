/**
 * Token Muncher's start screen, drawn into a Cell buffer: a neon block-letter title with a glow
 * halo, an animated chase along a little corridor, the bug roster, a points legend and a pulsing
 * prompt. Pure drawing; the component only supplies the size and a clock.
 */
import { blockLines, miniLines } from '../../ui/BlockFont.js';
import type { Cell } from '../../ui/Grid.js';
import { mix } from '../../ui/theme.js';
import { BONUSES, BUGS, DEBUGGER_POINTS, TOKEN_POINTS } from './logic.js';
import { BG, card, fmt, light, put, SPARK, SPARK_HOT, SPARK_SPRITES, text } from './render.js';

type Buf = Cell[][];

const GOLD = '#F2D45C';
const CREAM = '#FAF6EE';
const SOFT = '#C9C0B4';
const DIM = '#A39A8F';
const TOKEN = '#C9B79C';
const DEBUGGER = '#5EE0F0';
const FRIGHT = '#3E63E8';
const PUPIL = '#1B1838';
const CARD_BG = '#1A1622';
const WALL_A = '#6A7BF2';
const WALL_B = '#B07CE8';

const hash = (x: number, y: number) => {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
};

const center = (buf: Buf, y: number, s: string, fg: string, bold = false, bg?: string) =>
  text(buf, Math.floor((buf[0]!.length - [...s].length) / 2), y, s, fg, bold, bg);

/** Neon block letters: gold→orange across, lit from the top, a sweeping shine, glow and shadow. */
function neonTitle(buf: Buf, y: number, lines: string[], t: number): void {
  const W = buf[0]!.length;
  const w = lines[0]!.length;
  const x0 = Math.floor((W - w) / 2);
  const on = (r: number, c: number) => (lines[r]?.[c] ?? ' ') !== ' ';
  // Neon glow: a soft outline of light hugging the letters.
  for (let r = -1; r <= lines.length; r++)
    for (let c = -1; c <= w; c++) {
      // Only outside the letter block, so the gaps inside letters stay dark and crisp.
      if (on(r, c) || (r >= 0 && r < lines.length && c >= 0 && c < w)) continue;
      const n = (on(r - 1, c) ? 1 : 0) + (on(r + 1, c) ? 1 : 0) + (on(r, c - 1) ? 1 : 0) + (on(r, c + 1) ? 1 : 0);
      if (!n) continue;
      const row = buf[y + r];
      const cell = row?.[x0 + c];
      if (row && cell) row[x0 + c] = { ...cell, bg: mix(cell.bg ?? BG, mix(GOLD, SPARK, c / Math.max(1, w - 1)), n >= 2 ? 0.16 : 0.09) };
    }
  // A dim reflection under the letters, as if the sign sat on a glossy floor.
  const last = lines[lines.length - 1]!;
  [...last].forEach((ch, c) => {
    if (ch !== ' ') put(buf, x0 + c, y + lines.length, '▀', mix(mix(GOLD, SPARK, w > 1 ? c / (w - 1) : 0), BG, 0.72));
  });
  const shine = Math.floor(t / 30) % (w + 60) - 20;
  lines.forEach((line, r) =>
    [...line].forEach((ch, c) => {
      if (ch === ' ') return;
      let col = mix(GOLD, SPARK, w > 1 ? c / (w - 1) : 0);
      col = mix(col, '#FFFFFF', r === 0 ? 0.3 : 0);
      if (r === lines.length - 1) col = mix(col, '#8A3A10', 0.35);
      const d = Math.abs(c - r * 2 - shine);
      if (d < 4) col = mix(col, '#FFFFFF', (4 - d) / 5);
      put(buf, x0 + c, y + r, ch, col, true);
    }),
  );
}

/** A bug, 4×2 (big) or 2×1 (small). */
function bug(buf: Buf, col: number, row: number, color: string, look: -1 | 0 | 1, wig: number, big: boolean, scared = false): void {
  if (!big) {
    const eyes = scared ? ['•', '•'] : look < 0 ? ['•', '·'] : look > 0 ? ['·', '•'] : ['•', '•'];
    put(buf, col, row, eyes[0]!, scared ? '#C9D6FF' : '#FFFFFF', true, color);
    put(buf, col + 1, row, eyes[1]!, scared ? '#C9D6FF' : '#FFFFFF', true, color);
    return;
  }
  put(buf, col, row, '▟', color, true);
  put(buf, col + 3, row, '▙', color, true);
  if (scared) {
    put(buf, col + 1, row, '•', '#C9D6FF', true, color);
    put(buf, col + 2, row, '•', '#C9D6FF', true, color);
    (wig ? ['▚', '▞', '▚', '▞'] : ['▞', '▚', '▞', '▚']).forEach((ch, i) => put(buf, col + i, row + 1, ch, '#C9D6FF', true, color));
    return;
  }
  const pupil = look < 0 ? '▌' : look > 0 ? '▐' : '▄';
  put(buf, col + 1, row, pupil, PUPIL, true, '#FFFFFF');
  put(buf, col + 2, row, pupil, PUPIL, true, '#FFFFFF');
  const feet = wig ? ['█', '▛', '▜', '█'] : ['▛', '█', '█', '▜'];
  feet.forEach((ch, i) => put(buf, col + i, row + 1, ch, i === 0 || i === 3 ? mix(color, '#000000', 0.18) : color, true));
}

/** The attract strip: a neon corridor where the spark munches tokens with the bugs on its tail. */
function chase(buf: Buf, y: number, x0: number, w: number, t: number, big: boolean): number {
  const lane = big ? 2 : 1;
  const h = lane + 2;
  for (let i = 0; i < w; i++) {
    const c = mix(WALL_A, WALL_B, i / Math.max(1, w - 1));
    const hi = mix(c, '#FFFFFF', 0.2);
    put(buf, x0 + i, y, i === 0 ? '╭' : i === w - 1 ? '╮' : '─', hi, true, mix(BG, c, 0.1));
    put(buf, x0 + i, y + h - 1, i === 0 ? '╰' : i === w - 1 ? '╯' : '─', c, true, mix(BG, c, 0.1));
    for (let j = 1; j <= lane; j++) put(buf, x0 + i, y + j, i === 0 || i === w - 1 ? '│' : ' ', c, true, mix(BG, c, 0.04));
  }
  const sw = big ? 4 : 2;
  const loop = w + 46;
  const pos = Math.floor(t / (big ? 45 : 60)) % loop;
  const px = x0 + 1 + pos - 4;
  const mid = y + 1;
  // Debugger at the far end; when the spark reaches it, the bugs turn and the chase reverses.
  const dx = x0 + w - 6;
  const scared = px + sw >= dx;
  for (let i = 2; i < w - 2; i += big ? 4 : 2) {
    const cx = x0 + i;
    if (cx < px + sw || cx >= dx - 1) continue;
    const wave = (((i - Math.floor(t / 40)) % 40) + 40) % 40;
    const tc = wave < 3 ? mix(TOKEN, '#FFFFFF', 0.6) : TOKEN;
    if (big) {
      put(buf, cx, mid, '▗', tc);
      put(buf, cx + 1, mid, '▖', mix(tc, '#000000', 0.2));
    } else put(buf, cx, mid, '•', tc);
  }
  if (!scared) {
    const on = Math.floor(t / 260) % 3 !== 0;
    light(buf, dx + 1, mid + (lane - 1) / 2, DEBUGGER, 4, lane, on ? 0.18 : 0.06, y + h - 1, y);
    if (big) {
      put(buf, dx, mid, '▄', DEBUGGER, true);
      put(buf, dx + 1, mid, '▄', DEBUGGER, true);
      put(buf, dx, mid + 1, '▀', DEBUGGER, true);
      put(buf, dx + 1, mid + 1, '▀', DEBUGGER, true);
    } else put(buf, dx, mid, '●', on ? DEBUGGER : mix(DEBUGGER, BG, 0.4), true);
  }
  // Spark light, then the bugs, then the spark itself.
  light(buf, px + sw / 2, mid + (lane - 1) / 2, SPARK, big ? 11 : 7, lane + 0.6, 0.22, y + h - 1, y);
  BUGS.forEach((b, i) => {
    // Once the spark has the Debugger the bugs turn blue and flee back down the corridor.
    const posS = dx - x0 + 3 - sw;
    const bx = scared ? x0 + 1 + posS - 4 - 9 - i * (sw + 3) - Math.floor((pos - posS) * 0.7) : px - 9 - i * (sw + 3);
    if (bx <= x0 || bx + sw >= x0 + w - 1) return;
    const wig = Math.floor(t / 150 + i) % 2;
    const flick = scared && Math.floor(t / 180) % 2 === 0 && pos > w - 4;
    bug(buf, bx, mid, scared ? (flick ? '#F4F6FF' : FRIGHT) : b.color, scared ? -1 : 1, wig, big, scared);
  });
  if (px > x0 && px + sw < x0 + w - 1) {
    if (big) {
      const spr = SPARK_SPRITES[Math.floor(t / 80) % SPARK_SPRITES.length]!;
      spr.forEach((line, r) => line.forEach((ch, c) => ch !== ' ' && put(buf, px + c, mid + r, ch, c === 1 || c === 2 ? SPARK_HOT : SPARK, true)));
    } else {
      put(buf, px, mid, '✻', SPARK_HOT, true);
      put(buf, px + 1, mid, ' ', SPARK, false);
    }
  }
  return h;
}

export function buildTitle(cols: number, rows: number, t: number, best: number): Buf {
  const buf: Buf = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ ch: ' ', bg: BG })));
  // Backdrop: a faint grid of twinkling tokens.
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x += 4) {
      const h = hash(x, y);
      if (h % 5 !== 0) continue;
      const tw = (Math.floor(t / 90) + h) % 70;
      put(buf, x + (y % 2) * 2, y, tw < 3 ? '•' : '·', tw < 3 ? mix(TOKEN, BG, 0.2) : mix(TOKEN, BG, 0.72));
    }

  const big = rows >= 24 && cols >= 70;
  const title = blockLines('TOKEN MUNCHER');
  const useBlock = cols >= title[0]!.length + 4 && rows >= 21;
  const lines = useBlock ? title : miniLines('TOKEN MUNCHER');
  const fits = cols >= lines[0]!.length + 2;
  const content = (fits ? lines.length + (useBlock ? 2 : 1) : 1) + 2 + (big ? 4 : 3) + 1 + (big ? 7 : 2) + 2 + 2;
  let y = Math.max(0, Math.floor((rows - content) / 2) - (big ? 1 : 0));
  if (fits) {
    neonTitle(buf, y, lines, t);
    y += lines.length + (useBlock ? 2 : 1);
  } else {
    center(buf, y, 'TOKEN MUNCHER', GOLD, true);
    y += 1;
  }
  const tag = cols >= 64 ? 'munch every token · dodge the bugs · grab a Debugger to bite back' : 'munch tokens · dodge bugs · bite back';
  center(buf, y, tag, SOFT);
  y += 2;

  const sw = Math.min(cols - 4, big ? 76 : 60);
  y += chase(buf, y, Math.floor((cols - sw) / 2), sw, t, big) + 1;

  // Bug roster.
  if (big) {
    const cw = Math.min(cols - 4, 76);
    const cx = Math.floor((cols - cw) / 2);
    card(buf, cx, y, cw, 6, mix(WALL_A, '#FFFFFF', 0.2), CARD_BG);
    text(buf, cx + 2, y, ' THE BUGS ', '#14101C', true, mix(WALL_A, '#FFFFFF', 0.2));
    const half = Math.floor((cw - 4) / 2);
    BUGS.forEach((b, i) => {
      const bx = cx + 2 + (i % 2) * half;
      const by = y + 1 + Math.floor(i / 2) * 2;
      bug(buf, bx, by, b.color, (Math.floor(t / 900) + i) % 3 === 0 ? -1 : 1, Math.floor(t / 150 + i) % 2, true);
      text(buf, bx + 6, by, b.name, CREAM, true, CARD_BG);
      text(buf, bx + 6, by + 1, b.role, SOFT, false, CARD_BG);
    });
    y += 7;
  } else {
    const parts = BUGS.map((b) => b.name);
    const total = parts.reduce((a, p) => a + p.length + 5, 0) - 2;
    let x = Math.floor((cols - total) / 2);
    if (total <= cols) {
      BUGS.forEach((b, i) => {
        bug(buf, x, y, b.color, 1, Math.floor(t / 150 + i) % 2, false);
        text(buf, x + 3, y, b.name, CREAM, false);
        x += b.name.length + 5;
      });
      y += 2;
    }
  }

  // Points legend.
  const bonus = BONUSES[0]!;
  const legend: [string, string, string, string?][] = [
    ['•', TOKEN, `token ${TOKEN_POINTS}`],
    ['●', DEBUGGER, `Debugger ${DEBUGGER_POINTS}`],
    ['••', '#C9D6FF', 'scared bug 200-1600', FRIGHT],
    [bonus.glyph, bonus.color, `bonus ${bonus.points}+`],
  ];
  const lw = legend.reduce((a, [g, , l]) => a + [...g].length + 1 + l.length + 3, 0) - 3;
  if (lw <= cols) {
    let x = Math.floor((cols - lw) / 2);
    for (const [g, c, l, bg] of legend) {
      text(buf, x, y, g, c, true, bg);
      x += [...g].length + 1;
      text(buf, x, y, l, SOFT);
      x += l.length + 3;
    }
    y += 2;
  }

  // Prompt: a pulsing keycap row.
  const p = (Math.sin(t / 220) + 1) / 2;
  const prompt = ' SPACE ';
  const rest = ' or an arrow key to start';
  const pw = prompt.length + 1 + rest.length + 4;
  let x = Math.floor((cols - pw) / 2);
  text(buf, x, y, '▶ ', mix(GOLD, SPARK, p), true);
  text(buf, x + 2, y, prompt, '#1A1410', true, mix(GOLD, '#FFFFFF', p * 0.5));
  x += 2 + prompt.length;
  text(buf, x, y, rest, CREAM, true);
  text(buf, x + rest.length, y, ' ◀', mix(GOLD, SPARK, p), true);
  if (best > 0 && y + 2 < rows) {
    const b = `BEST ${fmt(best)}`;
    center(buf, y + 2, b, GOLD, true);
  }
  return buf;
}
