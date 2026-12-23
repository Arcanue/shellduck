/**
 * Token Muncher's title screen, as the original drew it (title.ts): a neon block-letter title with a
 * glow halo and a sweeping shine, an animated chase along a little neon corridor (the spark munches
 * tokens with the bugs on its tail until it reaches the Debugger, then the bugs turn blue and flee),
 * the bug roster, a points legend, a pulsing prompt and the best score, over a faint field of
 * twinkling tokens.
 *
 * It is both the screen a run waits on before the first key and the picker's title card.
 */

import type { Color } from '../../engine/contracts/index.js';
import { mix } from '../../engine/contracts/index.js';
import { BONUSES, BUGS, DEBUGGER_POINTS, TOKEN_POINTS } from './logic.js';
import { card } from './surface-hud.js';
import {
  BG,
  BLACK,
  CARD_BG,
  CHIP_INK,
  DEBUGGER_A,
  FRIGHT,
  FRIGHT_END,
  FRIGHT_FACE,
  INVERSE,
  POPUP_INK,
  PUPIL,
  SPARK,
  SPARK_HOT,
  SPARK_SPRITES,
  TOKEN,
  UI,
  WHITE,
  blockLines,
  col,
  fmt,
  fontWidth,
  miniLines,
  type Canvas,
  type Ink,
} from './surface-art.js';

const GOLD = col('#F2D45C');
const WALL_A = col('#6A7BF2');
const WALL_B = col('#B07CE8');
const SHADOW = col('#8A3A10');

const hash = (x: number, y: number): number => {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
};

const len = (s: string): number => [...s].length;

function center(cv: Canvas, y: number, s: string, fg: Color, bold = false, bg?: Color): void {
  cv.text(Math.floor((cv.w - len(s)) / 2), y, s, fg, bold, bg);
}

/** Neon block letters: gold to orange across, lit from the top, a sweeping shine, glow and shadow. */
function neonTitle(cv: Canvas, y: number, lines: readonly string[], t: number, calm: boolean): void {
  const W = cv.w;
  const w = fontWidth(lines);
  const x0 = Math.floor((W - w) / 2);
  const on = (r: number, c: number): boolean => ([...(lines[r] ?? '')][c] ?? ' ') !== ' ';
  // Neon glow: a soft outline of light hugging the letters (outside the letter block only, so the
  // gaps inside letters stay dark and crisp).
  for (let r = -1; r <= lines.length; r++)
    for (let c = -1; c <= w; c++) {
      if (on(r, c) || (r >= 0 && r < lines.length && c >= 0 && c < w)) continue;
      const n = (on(r - 1, c) ? 1 : 0) + (on(r + 1, c) ? 1 : 0) + (on(r, c - 1) ? 1 : 0) + (on(r, c + 1) ? 1 : 0);
      if (n) cv.tint(x0 + c, y + r, mix(GOLD, SPARK, c / Math.max(1, w - 1)), n >= 2 ? 0.16 : 0.09);
    }
  // A dim reflection under the letters, as if the sign sat on a glossy floor.
  [...lines[lines.length - 1]!].forEach((ch, c) => {
    if (ch !== ' ') cv.put(x0 + c, y + lines.length, '▀', mix(mix(GOLD, SPARK, w > 1 ? c / (w - 1) : 0), BG, 0.72));
  });
  const shine = calm ? -99 : (Math.floor(t / 30) % (w + 60)) - 20;
  lines.forEach((line, r) =>
    [...line].forEach((ch, c) => {
      if (ch === ' ') return;
      let color = mix(GOLD, SPARK, w > 1 ? c / (w - 1) : 0);
      color = mix(color, WHITE, r === 0 ? 0.3 : 0);
      if (r === lines.length - 1) color = mix(color, SHADOW, 0.35);
      const d = Math.abs(c - r * 2 - shine);
      if (d < 4) color = mix(color, WHITE, (4 - d) / 5);
      cv.put(x0 + c, y + r, ch, color, true);
    }),
  );
}

/** A bug, 4×2 (big) or 2×1 (small). */
function bug(cv: Canvas, c0: number, row: number, color: Color, look: -1 | 0 | 1, wig: number, big: boolean, ink: Ink, letter: string, scared = false): void {
  const face = scared ? FRIGHT_FACE : WHITE;
  if (!big || ink.ascii) {
    const dot = ink.ascii ? 'o' : '•';
    const small = ink.ascii ? '.' : '·';
    const eyes = ink.mono ? [scared ? '~' : letter, dot] : scared ? [dot, dot] : look < 0 ? [dot, small] : look > 0 ? [small, dot] : [dot, dot];
    cv.put(c0, row, eyes[0]!, face, true, color, ink.mono && !scared ? INVERSE : 0);
    cv.put(c0 + 1, row, eyes[1]!, face, true, color, ink.mono && !scared ? INVERSE : 0);
    return;
  }
  cv.put(c0, row, '▟', color, true);
  cv.put(c0 + 3, row, '▙', color, true);
  if (scared) {
    cv.put(c0 + 1, row, '•', face, true, color);
    cv.put(c0 + 2, row, '•', face, true, color);
    (wig ? ['▚', '▞', '▚', '▞'] : ['▞', '▚', '▞', '▚']).forEach((ch, i) => cv.put(c0 + i, row + 1, ch, face, true, color));
    return;
  }
  const pupil = look < 0 ? '▌' : look > 0 ? '▐' : '▄';
  cv.put(c0 + 1, row, ink.mono ? letter : pupil, PUPIL, true, WHITE);
  cv.put(c0 + 2, row, ink.mono ? letter : pupil, PUPIL, true, WHITE);
  const feet = wig ? ['█', '▛', '▜', '█'] : ['▛', '█', '█', '▜'];
  feet.forEach((ch, i) => cv.put(c0 + i, row + 1, ch, i === 0 || i === 3 ? mix(color, BLACK, 0.18) : color, true));
}

const LETTERS = ['S', 'R', '1', 'H'];

/** The attract strip: a neon corridor where the spark munches tokens with the bugs on its tail. */
function chase(cv: Canvas, y: number, x0: number, w: number, t: number, big: boolean, ink: Ink): number {
  const lane = big ? 2 : 1;
  const h = lane + 2;
  const a = ink.ascii;
  for (let i = 0; i < w; i++) {
    const c = mix(WALL_A, WALL_B, i / Math.max(1, w - 1));
    const hi = mix(c, WHITE, 0.2);
    const edge = i === 0 || i === w - 1;
    cv.put(x0 + i, y, a ? (edge ? '+' : '-') : i === 0 ? '╭' : i === w - 1 ? '╮' : '─', hi, true, cv.flat ? BG : mix(BG, c, 0.1));
    cv.put(x0 + i, y + h - 1, a ? (edge ? '+' : '-') : i === 0 ? '╰' : i === w - 1 ? '╯' : '─', c, true, cv.flat ? BG : mix(BG, c, 0.1));
    for (let j = 1; j <= lane; j++) cv.put(x0 + i, y + j, edge ? (a ? '|' : '│') : ' ', c, true, cv.flat ? BG : mix(BG, c, 0.04));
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
    const tc = wave < 3 ? mix(TOKEN, WHITE, 0.6) : TOKEN;
    if (big && !a) {
      cv.put(cx, mid, '▗', tc);
      cv.put(cx + 1, mid, '▖', mix(tc, BLACK, 0.2));
    } else cv.put(cx, mid, a ? '.' : '•', tc);
  }
  if (!scared) {
    const on = Math.floor(t / 260) % 3 !== 0;
    cv.light(dx + 1, mid + (lane - 1) / 2, DEBUGGER_A, 4, lane, on ? 0.18 : 0.06, y + h - 1, y);
    if (big && !a) {
      cv.put(dx, mid, '▄', DEBUGGER_A, true);
      cv.put(dx + 1, mid, '▄', DEBUGGER_A, true);
      cv.put(dx, mid + 1, '▀', DEBUGGER_A, true);
      cv.put(dx + 1, mid + 1, '▀', DEBUGGER_A, true);
    } else cv.put(dx, mid, a ? 'O' : '●', on ? DEBUGGER_A : mix(DEBUGGER_A, BG, 0.4), true);
  }
  // Spark light, then the bugs, then the spark itself.
  cv.light(px + sw / 2, mid + (lane - 1) / 2, SPARK, big ? 11 : 7, lane + 0.6, 0.22, y + h - 1, y);
  BUGS.forEach((b, i) => {
    // Once the spark has the Debugger the bugs turn blue and flee back down the corridor.
    const posS = dx - x0 + 3 - sw;
    const bx = scared ? x0 + 1 + posS - 4 - 9 - i * (sw + 3) - Math.floor((pos - posS) * 0.7) : px - 9 - i * (sw + 3);
    if (bx <= x0 || bx + sw >= x0 + w - 1) return;
    const wig = Math.floor(t / 150 + i) % 2;
    const flick = scared && Math.floor(t / 180) % 2 === 0 && pos > w - 4;
    bug(cv, bx, mid, scared ? (flick ? FRIGHT_END : FRIGHT) : col(b.color), scared ? -1 : 1, wig, big, ink, LETTERS[i]!, scared);
  });
  if (px > x0 && px + sw < x0 + w - 1) {
    if (big && !a) {
      const spr = SPARK_SPRITES[Math.floor(t / 80) % SPARK_SPRITES.length]!;
      spr.forEach((line, r) => line.forEach((ch, c) => ch !== ' ' && cv.put(px + c, mid + r, ch, c === 1 || c === 2 ? SPARK_HOT : SPARK, true)));
    } else {
      cv.put(px, mid, a ? '*' : '✻', SPARK_HOT, true);
      cv.put(px + 1, mid, ' ', SPARK, false);
    }
  }
  return h;
}

/** What the title screen shows besides the art. */
export interface TitleOpts {
  readonly best: number;
  /** The start prompt (off in attract mode, the picker and under the host's menu). */
  readonly prompt: boolean;
  readonly ink: Ink;
  readonly reducedMotion: boolean;
}

/** Draws the title screen into `cv` (the whole view) at animation time `t` (ms). */
export function drawTitle(cv: Canvas, t0: number, o: TitleOpts): void {
  const { ink } = o;
  const t = o.reducedMotion ? 0 : t0;
  const cols = cv.w;
  const rows = cv.h;
  // Backdrop: a faint field of twinkling tokens.
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x += 4) {
      const h = hash(x, y);
      if (h % 5 !== 0) continue;
      const tw = (Math.floor(t / 90) + h) % 70;
      const lit = tw < 3 && !o.reducedMotion;
      cv.put(x + (y % 2) * 2, y, lit ? (ink.ascii ? 'o' : '•') : ink.ascii ? '.' : '·', lit ? mix(TOKEN, BG, 0.2) : mix(TOKEN, BG, 0.72));
    }

  const big = rows >= 24 && cols >= 70;
  const title = blockLines('TOKEN MUNCHER');
  const useBlock = cols >= fontWidth(title) + 4 && rows >= 21;
  const lines = useBlock ? title : miniLines('TOKEN MUNCHER');
  const fits = !ink.ascii && cols >= fontWidth(lines) + 2;
  const content = (fits ? lines.length + (useBlock ? 2 : 1) : 1) + 2 + (big ? 4 : 3) + 1 + (big ? 7 : 2) + 2 + 2;
  let y = Math.max(0, Math.floor((rows - content) / 2) - (big ? 1 : 0));
  if (fits) {
    neonTitle(cv, y, lines, t, o.reducedMotion);
    y += lines.length + (useBlock ? 2 : 1);
  } else {
    center(cv, y, cols >= 27 ? 'T O K E N   M U N C H E R' : 'TOKEN MUNCHER', GOLD, true);
    y += 2;
  }
  const sep = ink.ascii ? '-' : '·';
  const tag = cols >= 64 ? `munch every token ${sep} dodge the bugs ${sep} grab a Debugger to bite back` : cols >= 38 ? `munch tokens ${sep} dodge bugs ${sep} bite back` : 'munch tokens, dodge bugs';
  if (y < rows) center(cv, y, tag, UI.soft);
  y += 2;

  if (y + 4 <= rows) {
    const sw = Math.min(cols - 4, big ? 76 : 60);
    if (sw >= 24) y += chase(cv, y, Math.floor((cols - sw) / 2), sw, t, big, ink) + 1;
  }

  // Bug roster.
  if (big && y + 7 <= rows) {
    const cw = Math.min(cols - 4, 76);
    const cx = Math.floor((cols - cw) / 2);
    const edge = mix(WALL_A, WHITE, 0.2);
    card(cv, cx, y, cw, 6, edge, CARD_BG, ink.ascii);
    cv.text(cx + 2, y, ' THE BUGS ', POPUP_INK, true, edge);
    if (ink.mono) for (let i = 0; i < 10; i++) cv.at[y * cv.w + cx + 2 + i] = cv.at[y * cv.w + cx + 2 + i]! | INVERSE;
    const half = Math.floor((cw - 4) / 2);
    BUGS.forEach((b, i) => {
      const bx = cx + 2 + (i % 2) * half;
      const by = y + 1 + Math.floor(i / 2) * 2;
      bug(cv, bx, by, col(b.color), (Math.floor(t / 900) + i) % 3 === 0 ? -1 : 1, Math.floor(t / 150 + i) % 2, true, ink, LETTERS[i]!);
      cv.text(bx + 6, by, b.name, UI.cream, true, CARD_BG);
      cv.text(bx + 6, by + 1, b.role, UI.soft, false, CARD_BG);
    });
    y += 7;
  } else if (y + 2 <= rows) {
    const total = BUGS.reduce((a, b) => a + b.name.length + 5, 0) - 2;
    let x = Math.floor((cols - total) / 2);
    if (total <= cols) {
      BUGS.forEach((b, i) => {
        bug(cv, x, y, col(b.color), 1, Math.floor(t / 150 + i) % 2, false, ink, LETTERS[i]!);
        cv.text(x + 3, y, b.name, UI.cream, false);
        x += b.name.length + 5;
      });
      y += 2;
    }
  }

  // Points legend.
  const bonus = BONUSES[0]!;
  const legend: [string, Color, string, Color?][] = [
    [ink.ascii ? '.' : '•', TOKEN, `token ${TOKEN_POINTS}`],
    [ink.ascii ? 'O' : '●', DEBUGGER_A, `Debugger ${DEBUGGER_POINTS}`],
    [ink.ascii ? 'oo' : '••', FRIGHT_FACE, 'scared bug 200-1600', FRIGHT],
    [ink.ascii ? '$' : bonus.glyph, col(bonus.color), `bonus ${bonus.points}+`],
  ];
  const lw = legend.reduce((a, [g, , l]) => a + len(g) + 1 + l.length + 3, 0) - 3;
  if (lw <= cols && y + 2 <= rows) {
    let x = Math.floor((cols - lw) / 2);
    for (const [g, c, l, bg] of legend) {
      cv.text(x, y, g, c, true, bg);
      x += len(g) + 1;
      cv.text(x, y, l, UI.soft);
      x += l.length + 3;
    }
    y += 2;
  }

  // Prompt: a pulsing keycap row.
  if (o.prompt && y < rows) {
    const p = o.reducedMotion ? 0.5 : (Math.sin(t / 220) + 1) / 2;
    const prompt = ' SPACE ';
    const rest = cols >= 46 ? ' or an arrow key to start' : ' to start';
    const arrows = cols >= 46 + 4;
    const pw = prompt.length + rest.length + (arrows ? 4 : 0);
    let x = Math.floor((cols - pw) / 2);
    if (arrows) {
      cv.text(x, y, ink.ascii ? '> ' : '▶ ', mix(GOLD, SPARK, p), true);
      x += 2;
    }
    cv.text(x, y, prompt, CHIP_INK, true, mix(GOLD, WHITE, p * 0.5));
    if (ink.mono) for (let i = 0; i < prompt.length; i++) if (cv.inside(x + i, y)) cv.at[y * cv.w + x + i] = cv.at[y * cv.w + x + i]! | INVERSE;
    x += prompt.length;
    cv.text(x, y, rest, UI.cream, true);
    if (arrows) cv.text(x + rest.length, y, ink.ascii ? ' <' : ' ◀', mix(GOLD, SPARK, p), true);
  }
  if (o.best > 0 && y + 2 < rows) center(cv, y + 2, `BEST ${fmt(o.best)}`, GOLD, true);
}
