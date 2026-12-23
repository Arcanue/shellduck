import { Box, Text } from 'ink';
import React, { useReducer, useRef, useState } from 'react';
import { getRecord, recordScore } from '../../core/scores.js';
import { GameFrame, Pill, ResultPanel } from '../../ui/components.js';
import { Grid, drawText, makeBuffer, type Cell } from '../../ui/Grid.js';
import { useGameArea, useGameInput, useGameLoop } from '../../ui/hooks.js';
import { blockLines, miniLines } from '../../ui/BlockFont.js';
import { PARTY, colors, mix, onColor, pulse, shade, tint } from '../../ui/theme.js';
import type { GameDef, GameProps } from '../types.js';
import {
  H, KINDS, NEXT_COUNT, W, cellsOf, finishClear, ghostY, gravityMs, hardDrop, holdPiece, move, newGame, rotate, shape, softDrop, update,
  LOCK_DELAY_MS, type BDState, type Kind, type Pt,
} from './logic.js';

const PIECE_COLOR: Record<Kind, string> = {
  I: '#4FD8EA',
  O: '#F5D85A',
  T: '#C08AF5',
  S: '#5FDB8A',
  Z: '#F5606A',
  J: '#5B8DF5',
  L: '#F5A04A',
};
const WELL_A = '#0E111A';
const WELL_B = '#121624';
const DOT = '#262C3E';
const PANEL_BG = '#17151F';
const PANEL_EDGE = '#6A5A8E';
const CALL_BG = '#090B12';
const GHOST_FG = '#8A90A8';
const CLEAR_MS = 400;
const POPUP_MS = 1500;
const FLASH_MS = 130;
const OVER_ROW_MS = 45;
const LEVEL_MS = 1400;
const TRAIL_MS = 220;
const READY_MS = 900;
const GO_MS = 550;

type Phase = 'title' | 'ready' | 'play';
/** One logical well cell: a block color, a ghost, or empty. */
type P = { c: string; ghost?: boolean; hot?: number } | null;

// ─── low-level drawing ──────────────────────────────────────────────────────
function put(buf: Cell[][], x: number, y: number, c: Cell) {
  const row = buf[y];
  if (row && x >= 0 && x < row.length) row[x] = c;
}
function fillRect(buf: Cell[][], x: number, y: number, w: number, h: number, bg: string) {
  for (let r = 0; r < h; r++) for (let k = 0; k < w; k++) put(buf, x + k, y + r, { ch: ' ', bg });
}
/** Write text, keeping the background already under it unless the style sets one. */
function over(buf: Cell[][], x: number, y: number, text: string, style: Omit<Cell, 'ch'>) {
  [...text].forEach((ch, i) => {
    const under = buf[y]?.[x + i];
    if (under) put(buf, x + i, y, { ...style, ch, bg: style.bg ?? under.bg });
  });
}
function darken(buf: Cell[][], x: number, y: number, w: number, h: number, k: number) {
  for (let r = y; r < y + h; r++)
    for (let c = x; c < x + w; c++) {
      const cell = buf[r]?.[c];
      if (cell) buf[r]![c] = { ...cell, fg: cell.fg ? shade(cell.fg, k) : cell.fg, bg: cell.bg ? shade(cell.bg, k) : cell.bg };
    }
}
function mini(buf: Cell[][], x: number, y: number, text: string, from: string | string[], to: string, bg?: string) {
  const lines = miniLines(text);
  const w = lines[0]!.length;
  lines.forEach((line, r) =>
    [...line].forEach((ch, k) => {
      const col = Array.isArray(from) ? from[Math.floor((k / Math.max(1, w)) * from.length) % from.length]! : mix(from, to, w > 1 ? k / (w - 1) : 0);
      const under = buf[y + r]?.[x + k];
      if (ch !== ' ') put(buf, x + k, y + r, { ch, fg: col, bg: bg ?? under?.bg, bold: true });
      else if (bg) put(buf, x + k, y + r, { ch: ' ', bg });
    }),
  );
}
const miniW = (t: string) => miniLines(t)[0]!.length;
/** Three-row chunky pill with centered text. */
function pill(buf: Cell[][], cx: number, y: number, text: string, bg: string, fg: string, maxW: number) {
  const w = Math.min(maxW, text.length + 6);
  const x0 = cx - Math.floor(w / 2);
  for (let k = 0; k < w; k++) {
    put(buf, x0 + k, y, { ch: '▄', fg: bg, bg: buf[y]?.[x0 + k]?.bg });
    put(buf, x0 + k, y + 1, { ch: ' ', bg });
    put(buf, x0 + k, y + 2, { ch: '▀', fg: shade(bg, 0.25), bg: buf[y + 2]?.[x0 + k]?.bg });
  }
  drawText(buf, x0 + Math.floor((w - text.length) / 2), y + 1, text, { fg, bg, bold: true });
}
/** A beveled 2-column block: lit top-left, dark right edge. */
function block(buf: Cell[][], x: number, y: number, c: string) {
  put(buf, x, y, { ch: '▀', fg: tint(c, 0.3), bg: c });
  put(buf, x + 1, y, { ch: '▌', fg: c, bg: shade(c, 0.42) });
}
function meter(buf: Cell[][], x: number, y: number, w: number, frac: number, from: string, to: string, bg: string) {
  const filled = Math.round(Math.max(0, Math.min(1, frac)) * w);
  for (let i = 0; i < w; i++) {
    if (i < filled) put(buf, x + i, y, { ch: '█', fg: mix(from, to, w > 1 ? i / (w - 1) : 0), bg });
    else put(buf, x + i, y, { ch: '▁', fg: '#3A3450', bg });
  }
}

/** Panel card: filled, rounded border fading downward, with a colored title chip. */
function card(buf: Cell[][], x: number, y: number, w: number, h: number, title: string, accent: string) {
  fillRect(buf, x, y, w, h, PANEL_BG);
  const lo = shade(accent, 0.55);
  for (let r = 1; r < h - 1; r++) {
    const c = mix(accent, lo, r / h);
    put(buf, x, y + r, { ch: '│', fg: c, bg: PANEL_BG });
    put(buf, x + w - 1, y + r, { ch: '│', fg: c, bg: PANEL_BG });
  }
  const chip = ` ${title} `;
  drawText(buf, x, y, '╭─', { fg: accent, bg: PANEL_BG });
  drawText(buf, x + 2, y, chip, { fg: onColor(accent), bg: accent, bold: true });
  drawText(buf, x + 2 + chip.length, y, '─'.repeat(Math.max(0, w - 3 - chip.length)) + '╮', { fg: accent, bg: PANEL_BG });
  drawText(buf, x, y + h - 1, '╰' + '─'.repeat(w - 2) + '╯', { fg: lo, bg: PANEL_BG });
}

function previewPts(kind: Kind) {
  const pts = shape(kind, 0);
  const minX = Math.min(...pts.map((p) => p.x));
  const minY = Math.min(...pts.map((p) => p.y));
  const w = Math.max(...pts.map((p) => p.x)) - minX + 1;
  const h = Math.max(...pts.map((p) => p.y)) - minY + 1;
  return { pts: pts.map((p) => ({ x: p.x - minX, y: p.y - minY })), w, h };
}
/** Draw a piece preview centered in [x, x+w); full = beveled blocks, else half-height. */
function preview(buf: Cell[][], x: number, w: number, y: number, kind: Kind, color: string, full: boolean) {
  const { pts, w: pw, h: ph } = previewPts(kind);
  const x0 = x + Math.floor((w - pw * 2) / 2);
  if (full) {
    for (const p of pts) block(buf, x0 + p.x * 2, y + p.y, color);
    return;
  }
  // Half height: pack two rows into one with ▀/▄.
  for (let r = 0; r < Math.ceil(ph / 2); r++)
    for (let c = 0; c < pw; c++) {
      const a = pts.some((p) => p.x === c && p.y === r * 2);
      const b = pts.some((p) => p.x === c && p.y === r * 2 + 1);
      if (!a && !b) continue;
      const bg = buf[y + r]?.[x0 + c * 2]?.bg;
      for (let k = 0; k < 2; k++) {
        const col = k === 0 ? tint(color, 0.15) : color;
        put(buf, x0 + c * 2 + k, y + r, a && b ? { ch: '█', fg: col } : a ? { ch: '▀', fg: col, bg } : { ch: '▄', fg: col, bg });
      }
    }
}

interface Clock {
  clearT: number;
  overT: number;
  popT: number;
  flashT: number;
  levelT: number;
  time: number;
  scoreT: number;
  shakeT: number;
  trailT: number;
  readyT: number;
}
interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  t: number;
  life: number;
  color: string;
  ch: string;
}
interface Fx {
  flash: Pt[];
  sparks: Spark[];
  trail: { cells: Pt[]; dist: number; color: string } | null;
  quads: number;
  counts: Partial<Record<Kind, number>>;
}
const freshClock = (): Clock => ({ clearT: 0, overT: 0, popT: POPUP_MS, flashT: 0, levelT: 0, time: 0, scoreT: 9999, shakeT: 0, trailT: TRAIL_MS, readyT: 0 });
const freshFx = (): Fx => ({ flash: [], sparks: [], trail: null, quads: 0, counts: {} });

/** Panel width for the terminal width. */
const panelW = (columns: number) => (columns - 4 >= 110 ? 30 : columns - 4 >= 78 ? 26 : columns - 4 >= 66 ? 20 : 15);

export interface DrawOpts {
  half: boolean;
  clock: Clock;
  fx: Fx;
  paused: boolean;
  columns?: number;
  phase?: Phase;
  best?: number;
  prevBest?: number;
}

export function drawGame(s: BDState, o: DrawOpts): Cell[][] {
  const { half, clock, fx, paused } = o;
  const phase = o.phase ?? 'play';
  const bestNow = Math.max(o.best ?? 0, s.score);
  const PW = panelW(o.columns ?? 100);
  const wellRows = half ? H / 2 : H;
  const wellX = PW + 2;
  const wellW = W * 2 + 2;
  const rightX = wellX + wellW + 2;
  const TW = rightX + PW;
  const TH = wellRows + 2;
  const buf = makeBuffer(TW, TH);
  const T = clock.time;
  const isOver = s.over;
  const bigClear = !!s.clearing && s.clearing.length >= 3;
  const quad = !!s.clearing && s.clearing.length === 4;

  // How high is the stack? (for the danger glow)
  let top = H;
  for (let y = 0; y < H && top === H; y++) if (s.board[y]!.some(Boolean)) top = y;
  const danger = !isOver && top < 6;
  const dk = danger ? (0.5 + pulse(T / 33, 18) * 0.5) * (1 - top / 6) : 0;

  // ── Logical cells.
  const px: P[][] = Array.from({ length: H }, (_, y) => Array.from({ length: W }, (_, x) => (s.board[y]![x] ? { c: PIECE_COLOR[s.board[y]![x]!] } : null)));
  const tintAt: { c: string; k: number }[][] = Array.from({ length: H }, () => Array.from({ length: W }, () => ({ c: '#000000', k: 0 })));
  const addTint = (x: number, y: number, c: string, k: number) => {
    const t = tintAt[y]?.[x];
    if (t && k > t.k) Object.assign(t, { c, k });
  };
  if (!paused) {
    const live = s.piece && !s.clearing && !isOver && phase !== 'title';
    if (live) {
      const pc = PIECE_COLOR[s.piece!.kind];
      const gy = ghostY(s.board, s.piece!);
      const cells = cellsOf(s.piece!);
      // Drop beam: a faint light column from the piece down to its landing spot.
      for (const c of cells) {
        for (let y = c.y + 1; y < c.y + (gy - s.piece!.y); y++) if (y >= 0 && y < H) addTint(c.x, y, pc, 0.045);
      }
      for (const c of cellsOf({ ...s.piece!, y: gy })) if (c.y >= 0 && c.y < H && !px[c.y]![c.x]) px[c.y]![c.x] = { c: pc, ghost: true };
      // Lock-delay glow: the grounded piece brightens as the lock timer runs.
      const hot = gy === s.piece!.y ? s.lockMs / LOCK_DELAY_MS : 0;
      for (const c of cells) if (c.y >= 0 && c.y < H) px[c.y]![c.x] = { c: tint(pc, 0.08), hot };
    }
    // Hard-drop trail.
    if (fx.trail && clock.trailT < TRAIL_MS) {
      const k = 1 - clock.trailT / TRAIL_MS;
      for (const c of fx.trail.cells)
        for (let d = 1; d <= fx.trail.dist; d++) {
          const y = c.y - d;
          if (y >= 0 && y < H && !px[y]![c.x]) addTint(c.x, y, fx.trail.color, 0.4 * k * (1 - d / (fx.trail.dist + 1)));
        }
    }
    if (clock.flashT > 0) {
      const k = clock.flashT / FLASH_MS;
      for (const c of fx.flash) {
        const cur = px[c.y]?.[c.x];
        if (cur && !cur.ghost) px[c.y]![c.x] = { c: mix(cur.c, '#FFFFFF', 0.75 * k) };
      }
    }
    if (s.clearing) {
      const t = clock.clearT / CLEAR_MS;
      for (const y of s.clearing) {
        for (let x = 0; x < W; x++) {
          const dist = Math.abs(x - 4.5) / 4.5;
          const c = px[y]![x];
          if (!c) continue;
          if (t < 0.5) px[y]![x] = { c: Math.floor(t * 10) % 2 === 0 ? '#FFFFFF' : mix(c.c, '#FFFFFF', 0.55) };
          else px[y]![x] = dist < (t - 0.5) * 2.4 ? null : { c: mix('#FFFFFF', c.c, (t - 0.5) * 1.2) };
          if (px[y]![x] === null) addTint(x, y, '#FFFFFF', 0.25 * (1 - t));
        }
      }
    }
    if (isOver) {
      const filled = Math.floor(clock.overT / OVER_ROW_MS);
      for (let y = H - 1; y >= H - filled && y >= 0; y--)
        for (let x = 0; x < W; x++) {
          const cur = px[y]![x];
          px[y]![x] = { c: mix(cur && !cur.ghost ? cur.c : '#59606E', '#3A3F4C', 0.72) };
        }
    }
  } else {
    for (const row of px) row.fill(null);
  }

  // ── Well background: column stripes, a glow rising from the floor in the level color, danger red at the top.
  let accent = mix('#7A5BA6', '#F28FB4', Math.min(1, (s.level - 1) / 12));
  const floorGlow = accent;
  const wellBg = (x: number, y: number) => {
    let bg = x % 2 ? WELL_B : WELL_A;
    bg = mix(bg, floorGlow, Math.pow(y / (H - 1), 3) * 0.16);
    if (dk > 0 && y < 6) bg = mix(bg, colors.red, dk * 0.4 * (1 - y / 6));
    const t = tintAt[y]![x]!;
    if (t.k > 0) bg = mix(bg, t.c, t.k);
    return bg;
  };
  const cellColors = (v: P, k: number, bg: string): Cell => {
    if (!v) return k === 0 && !half ? { ch: '·', fg: mix(DOT, bg, 0.2), bg } : { ch: ' ', bg };
    if (v.ghost) return { ch: k === 0 ? '▏' : '▕', fg: mix(v.c, GHOST_FG, 0.35), bg: mix(bg, v.c, 0.16), bold: true };
    const c = v.hot ? mix(v.c, '#FFFFFF', v.hot * 0.35 * (0.6 + 0.4 * pulse(T / 33, 6))) : v.c;
    return k === 0 ? { ch: '▀', fg: tint(c, 0.3), bg: c } : { ch: '▌', fg: c, bg: shade(c, 0.42) };
  };
  const ox = wellX + 1;
  if (!half) {
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const bg = wellBg(x, y);
        for (let k = 0; k < 2; k++) put(buf, ox + x * 2 + k, 1 + y, cellColors(px[y]![x]!, k, bg));
      }
  } else {
    const col = (v: P, k: number, bg: string) => (v ? (v.ghost ? mix(bg, v.c, 0.35) : k === 0 ? tint(v.c, 0.2) : v.c) : null);
    for (let r = 0; r < H / 2; r++)
      for (let x = 0; x < W; x++) {
        const bgT = wellBg(x, r * 2);
        const bgB = wellBg(x, r * 2 + 1);
        for (let k = 0; k < 2; k++) {
          const a = col(px[r * 2]![x]!, k, bgT);
          const b = col(px[r * 2 + 1]![x]!, k, bgB);
          let cell: Cell;
          if (a && b) cell = { ch: '▀', fg: a, bg: b };
          else if (a) cell = { ch: '▀', fg: a, bg: bgB };
          else if (b) cell = { ch: '▄', fg: b, bg: bgT };
          else cell = { ch: '▀', fg: bgT, bg: bgB };
          put(buf, ox + x * 2 + k, 1 + r, cell);
        }
      }
  }

  // ── Well frame: double line with a vertical gradient. Rainbow on a quad, white on big clears,
  //    cyan on level-up, red pulse when the stack is near the top.
  if (quad) accent = PARTY[Math.floor(T / 70) % PARTY.length]!;
  else if (bigClear && Math.floor(clock.clearT / 70) % 2 === 0) accent = '#FFFFFF';
  else if (clock.levelT > 0 && Math.floor(clock.levelT / 120) % 2 === 0) accent = colors.cyan;
  else if (danger) accent = mix(accent, colors.red, dk);
  const fr = (y: number) => ({ fg: mix(tint(accent, 0.15), shade(accent, 0.35), y / TH), bold: true });
  drawText(buf, wellX, 0, '╔' + '═'.repeat(wellW - 2) + '╗', fr(0));
  drawText(buf, wellX, TH - 1, '╚' + '═'.repeat(wellW - 2) + '╝', fr(TH));
  for (let y = 1; y < TH - 1; y++) {
    put(buf, wellX, y, { ch: '║', ...fr(y) });
    put(buf, wellX + wellW - 1, y, { ch: '║', ...fr(y) });
  }
  const wt = danger && Math.floor(T / 250) % 2 === 0 ? ' DANGER ' : ` LEVEL ${s.level} `;
  drawText(buf, wellX + Math.floor((wellW - wt.length) / 2), 0, wt, {
    fg: '#FFFFFF',
    bg: danger ? mix(shade(colors.red, 0.3), colors.red, dk) : shade(accent, 0.45),
    bold: true,
  });

  drawPanels(buf, s, { half, clock, fx, PW, wellX, rightX, TH, bestNow, prevBest: o.prevBest ?? 0, phase });

  // ── Sparks (line clears): fly anywhere, over the panels too.
  for (const p of fx.sparks) {
    const x = Math.round(ox + p.x);
    const y = Math.round(1 + p.y);
    const under = buf[y]?.[x];
    if (!under) continue;
    const k = p.t / p.life;
    put(buf, x, y, { ch: k > 0.75 ? '·' : p.ch, fg: mix(p.color, under.bg ?? '#000000', k * 0.7), bg: under.bg, bold: true });
  }

  // ── Callouts over the well.
  const wellMid = (t: string) => wellX + Math.floor((wellW - [...t].length) / 2);
  if (s.last && clock.popT > 0 && clock.popT < POPUP_MS && !paused) {
    const l = s.last;
    const fade = clock.popT > POPUP_MS - 300;
    const rise = Math.min(2, Math.floor(clock.popT / 300));
    const bold = l.lines >= 2 && !half;
    let y0 = Math.max(1, Math.floor(TH / 4) - rise);
    if (bold) {
      const lab = l.label;
      const w = miniW(lab);
      const cx = wellX + Math.floor(wellW / 2);
      if (w <= wellW - 2) {
        const x0 = wellX + Math.floor((wellW - w) / 2);
        darken(buf, wellX + 1, y0 - 1, wellW - 2, 6, 0.65);
        if (fade) mini(buf, x0, y0, lab, '#8F8AA0', '#8F8AA0');
        else if (l.lines === 4) mini(buf, x0, y0, lab, PARTY.map((_, i) => PARTY[(i + Math.floor(T / 90)) % PARTY.length]!), '#fff');
        else mini(buf, x0, y0, lab, '#FFE38A', '#FF9F43');
      } else {
        const bgc = fade ? '#4A4858' : l.lines === 3 ? colors.orange : colors.cyan;
        darken(buf, wellX + 1, y0 - 1, wellW - 2, 6, 0.65);
        pill(buf, cx, y0, lab.split('').join(' '), bgc, onColor(bgc), wellW - 2);
      }
      y0 += 3;
    }
    const lines = [bold ? '' : (l.b2b ? 'B2B ' : '') + l.label, `+${l.points}`, l.combo > 0 ? `COMBO x${l.combo}` : '', bold && l.b2b ? 'BACK-TO-BACK x1.5' : ''].filter(Boolean);
    lines.forEach((t, i) => {
      const col = fade ? '#8F8AA0' : t.startsWith('+') ? colors.yellow : t.startsWith('COMBO') ? colors.orange : t.startsWith('BACK') ? colors.pink : '#FFFFFF';
      over(buf, wellMid(t) - 1, y0 + i + (bold ? 1 : 0), ` ${t} `, { fg: col, bg: CALL_BG, bold: true });
    });
  }
  // Level-up banner.
  if (clock.levelT > 0 && !paused && !isOver) {
    const k = clock.levelT / LEVEL_MS;
    const yb = Math.max(2, Math.floor(TH * 0.58));
    if (!half) {
      const cx = wellX + Math.floor(wellW / 2);
      const num = String(s.level);
      darken(buf, wellX + 1, yb - 1, wellW - 2, 7, 0.7);
      pill(buf, cx, yb, 'L E V E L  U P', colors.cyan, onColor(colors.cyan), wellW - 2);
      mini(buf, cx - Math.floor(miniW(num) / 2), yb + 3, num, tint(colors.cyan, 0.6 * k), colors.green);
    } else {
      const ban = ` ▲ LEVEL ${s.level} ▲ `;
      drawText(buf, wellMid(ban), yb, ban, { fg: onColor(colors.cyan), bg: colors.cyan, bold: true });
    }
  }
  // READY / GO.
  if (phase === 'ready' && !paused) {
    const yb = Math.max(2, Math.floor(TH / 2) - 2);
    darken(buf, wellX + 1, yb - 1, wellW - 2, 5, 0.6);
    const on = Math.floor(clock.readyT / 150) % 2 === 0;
    pill(buf, wellX + Math.floor(wellW / 2), yb, 'R E A D Y', on ? colors.yellow : colors.orange, '#1A1410', wellW - 2);
  }
  if (phase === 'play' && clock.readyT < GO_MS && !paused && !isOver) {
    const yb = Math.max(2, Math.floor(TH / 2) - 2);
    const k = clock.readyT / GO_MS;
    const txt = 'GO!';
    if (!half) mini(buf, wellMid(' '.repeat(miniW(txt))), yb, txt, mix('#FFFFFF', colors.green, k), colors.cyan);
    else over(buf, wellMid(' GO! '), yb, ' GO! ', { fg: '#1A1410', bg: colors.green, bold: true });
  }
  if (paused) {
    darken(buf, 0, 0, TW, TH, 0.55);
    const cw = Math.min(TW, 32);
    const ch = half ? 7 : 9;
    const x0 = Math.floor((TW - cw) / 2);
    const y0 = Math.max(0, Math.floor((TH - ch) / 2));
    fillRect(buf, x0, y0, cw, ch, CALL_BG);
    const bc = { fg: colors.cream, bg: CALL_BG };
    drawText(buf, x0, y0, '╭' + '─'.repeat(cw - 2) + '╮', bc);
    drawText(buf, x0, y0 + ch - 1, '╰' + '─'.repeat(cw - 2) + '╯', bc);
    for (let r = 1; r < ch - 1; r++) {
      put(buf, x0, y0 + r, { ch: '│', ...bc });
      put(buf, x0 + cw - 1, y0 + r, { ch: '│', ...bc });
    }
    const mw = miniW('PAUSED');
    mini(buf, x0 + Math.floor((cw - mw) / 2), y0 + 1, 'PAUSED', colors.cream, colors.claudeLight, CALL_BG);
    const info = `Score ${s.score}  ·  Lines ${s.lines}  ·  Lv ${s.level}`;
    const res = 'press p to resume';
    if (!half) drawText(buf, x0 + Math.floor((cw - info.length) / 2), y0 + 5, info, { fg: colors.text, bg: CALL_BG });
    drawText(buf, x0 + Math.floor((cw - res.length) / 2), y0 + (half ? 5 : 7), res, { fg: colors.yellow, bg: CALL_BG, bold: true });
  }

  // ── Screen shake.
  if (clock.shakeT > 0) {
    const dx = Math.floor(clock.shakeT / 45) % 2 ? 1 : -1;
    for (const row of buf) {
      const copy = [...row];
      for (let x = 0; x < row.length; x++) row[x] = copy[x - dx] ?? { ch: ' ' };
    }
  }
  return buf;
}

function drawPanels(
  buf: Cell[][],
  s: BDState,
  o: { half: boolean; clock: Clock; fx: Fx; PW: number; wellX: number; rightX: number; TH: number; bestNow: number; prevBest: number; phase: Phase },
) {
  const { half, clock, PW, rightX, TH } = o;
  const T = clock.time;
  const inner = PW - 2;
  const pb = PANEL_BG;
  const lbl = (x: number, y: number, t: string) => drawText(buf, x, y, t, { fg: colors.dim, bg: pb, bold: true });
  const rightText = (x: number, y: number, t: string, fg: string, bold = true) => drawText(buf, x + inner - 1 - [...t].length, y, t, { fg, bg: pb, bold });

  // ── HOLD.
  const holdH = half ? 4 : 6;
  const holdAccent = s.canHold ? colors.purple : '#4A4458';
  card(buf, 0, 0, PW, holdH, s.canHold ? 'HOLD' : 'HOLD · used', holdAccent);
  if (s.hold) {
    preview(buf, 1, inner, half ? 1 : 2, s.hold, s.canHold ? PIECE_COLOR[s.hold] : '#4E4A5E', !half);
  } else {
    const t = 'press';
    const x = 1 + Math.floor((inner - t.length - 4) / 2);
    drawText(buf, x, Math.floor(holdH / 2), t, { fg: colors.dim, bg: pb });
    drawText(buf, x + t.length + 1, Math.floor(holdH / 2), ' C ', { fg: colors.cream, bg: colors.surfaceHi, bold: true });
  }

  // ── STATS: level, speed, lines to next level, combo / back-to-back.
  const lvlFlash = clock.levelT > 0 && Math.floor(clock.levelT / 120) % 2 === 0;
  const lvlColor = lvlFlash ? '#FFFFFF' : colors.cyan;
  const sy = holdH + 1;
  const sh = TH - sy;
  card(buf, 0, sy, PW, sh, 'STATS', colors.cyan);
  const ix = 2;
  let y = sy + 1;
  const prog = s.lines % 10;
  const speed = `${(1000 / gravityMs(s.level)).toFixed(1)} rows/s`;
  if (!half) {
    lbl(ix, y, 'LEVEL');
    if (inner >= 22) rightText(1, y, speed, colors.soft, false);
    mini(buf, ix, y + 1, String(s.level), lvlColor, mix(lvlColor, colors.green, 0.6), pb);
    y += 4;
    lbl(ix, y, 'LINES');
    rightText(1, y, String(s.lines), colors.success);
    meter(buf, ix, y + 1, inner - 2, prog / 10, colors.cyan, colors.green, pb);
    const togo = `${10 - prog} to level ${s.level + 1}`;
    if (inner - 2 >= togo.length) drawText(buf, ix, y + 2, togo, { fg: colors.soft, bg: pb });
    y += 4;
  } else {
    lbl(ix, y, 'LEVEL');
    drawText(buf, ix + 7, y, String(s.level), { fg: lvlColor, bg: pb, bold: true });
    y++;
    lbl(ix, y, 'LINES');
    drawText(buf, ix + 7, y, String(s.lines), { fg: colors.success, bg: pb, bold: true });
    y++;
    meter(buf, ix, y, inner - 2, prog / 10, colors.cyan, colors.green, pb);
    y++;
  }
  if (y < TH - 1) {
    let bx = ix;
    if (s.combo > 0) {
      const t = ` COMBO x${s.combo} `;
      const hot = s.last && clock.popT < 400;
      drawText(buf, bx, y, t, { fg: '#1A1410', bg: hot ? colors.yellow : colors.orange, bold: true });
      bx += t.length + 1;
    }
    if (s.b2b && bx + 5 <= PW - 1) drawText(buf, bx, y, ' B2B ', { fg: '#1A1410', bg: colors.pink, bold: true });
    const tip = 'chain clears for combos';
    if (s.combo <= 0 && !s.b2b && !half && tip.length <= inner - 2) drawText(buf, ix, y, tip, { fg: colors.dim, bg: pb });
  }
  // Piece histogram: how many of each kind have landed.
  const hy = sy + sh - 3;
  if (!half && inner - 2 >= 21 && hy - 1 > y) {
    const total = KINDS.reduce((n, k) => n + (o.fx.counts[k] ?? 0), 0);
    lbl(ix, hy - 1, 'PIECES');
    rightText(1, hy - 1, String(total), colors.text);
    KINDS.forEach((k, i) => {
      const x = ix + i * 3 + Math.floor((inner - 2 - 21) / 2);
      block(buf, x, hy, PIECE_COLOR[k]);
      const n = String(Math.min(99, o.fx.counts[k] ?? 0));
      drawText(buf, x + (n.length === 1 ? 1 : 0), hy + 1, n, { fg: (o.fx.counts[k] ?? 0) ? colors.soft : colors.faint, bg: pb });
    });
  }

  // ── NEXT queue: the first piece sits in a lit slot.
  const nextN = half ? Math.min(NEXT_COUNT, 3) : NEXT_COUNT;
  const step = half ? 2 : 3;
  const nextH = half ? nextN * step + 2 : 1 + 4 + 1 + (nextN - 1) * step + 1;
  card(buf, rightX, 0, PW, nextH, 'NEXT', colors.purple);
  s.queue.slice(0, nextN).forEach((k, i) => {
    const yy = half ? 1 + i * step : i === 0 ? 2 : 6 + (i - 1) * step;
    if (i === 0 && !half) {
      const slot = '#241F33';
      fillRect(buf, rightX + 2, 1, inner - 2, 4, slot);
    }
    const col = i === 0 ? PIECE_COLOR[k] : mix(PIECE_COLOR[k], pb, 0.3 * i);
    preview(buf, rightX + 1, inner, yy, k, col, !half);
  });

  // ── SCORE / BEST.
  const scY = nextH + 1;
  const scH = TH - scY;
  if (scH >= 3) {
    card(buf, rightX, scY, PW, scH, 'SCORE', colors.gold);
    const st = String(s.score);
    const hot = clock.scoreT < 250;
    let y2 = scY + 1;
    const beat = o.prevBest > 0 && s.score > o.prevBest;
    if (!half && miniW(st) <= inner - 2 && scH >= 7) {
      mini(buf, rightX + 2, y2, st, hot ? '#FFFFFF' : colors.yellow, hot ? colors.yellow : colors.orange, pb);
      y2 += 3;
    } else {
      drawText(buf, rightX + 2, y2, st, { fg: hot ? '#FFFFFF' : colors.yellow, bg: pb, bold: true });
      y2++;
    }
    if (y2 < TH - 1) {
      lbl(rightX + 2, y2, 'BEST');
      rightText(rightX + 1, y2, String(o.bestNow), colors.pink);
      y2++;
    }
    if (beat && y2 < TH - 1) {
      const on = Math.floor(T / 200) % 2 === 0;
      drawText(buf, rightX + 2, y2, ' ✦ NEW BEST ', { fg: '#1A1410', bg: on ? colors.pink : colors.gold, bold: true });
      y2++;
    }
    if (o.fx.quads > 0 && y2 + 1 < TH - 1) {
      lbl(rightX + 2, y2 + 1, 'QUADS');
      rightText(rightX + 1, y2 + 1, String(o.fx.quads), colors.purple);
    }
  }
}

// ─── title screen ───────────────────────────────────────────────────────────
const hash = (a: number) => {
  let h = (a * 374761393) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
};

export function drawTitle(cols: number, rows: number, T: number, best: number): Cell[][] {
  const buf = makeBuffer(cols, rows);
  // Falling-block rain in the background.
  for (let c = 0; c < Math.floor(cols / 2); c++) {
    const r = hash(c + 7);
    if (r < 0.55) continue;
    const kind = KINDS[Math.floor(hash(c + 99) * KINDS.length)]!;
    const len = 2 + Math.floor(hash(c + 31) * 3);
    const speed = 4 + hash(c + 5) * 7;
    const span = rows + len + 6;
    const head = Math.floor(((T / 1000) * speed + hash(c + 13) * span) % span) - len;
    for (let i = 0; i < len + 4; i++) {
      const y = head - i;
      if (y < 0 || y >= rows) continue;
      const base = PIECE_COLOR[kind];
      if (i < len) {
        const col = shade(base, 0.62 + i * 0.04);
        put(buf, c * 2, y, { ch: '▀', fg: tint(col, 0.2), bg: col });
        put(buf, c * 2 + 1, y, { ch: '▄', fg: shade(col, 0.3), bg: col });
      } else {
        const col = shade(base, 0.85 + (i - len) * 0.03);
        put(buf, c * 2, y, { ch: '·', fg: col });
      }
    }
  }
  const cx = Math.floor(cols / 2);
  // Title letters made of beveled blocks, each in a piece color, dropping in one by one.
  const letterColors = [PIECE_COLOR.Z, PIECE_COLOR.L, PIECE_COLOR.O, PIECE_COLOR.S, PIECE_COLOR.I, PIECE_COLOR.J, PIECE_COLOR.T, PIECE_COLOR.Z, PIECE_COLOR.L];
  const two = cols >= 56 && rows >= 26;
  const words = two ? ['BLOCK', 'DROP'] : ['BLOCK DROP'];
  const sx = two || cols >= 100 ? 2 : 1;
  const wordW = (w: string) => [...w].reduce((n, ch) => n + blockLines(ch)[0]!.length * sx + sx, -sx);
  const fits = words.every((w) => wordW(w) <= cols - 4);
  const titleH = fits ? words.length * 6 - 1 : 3;
  const bodyH = 8;
  let y = Math.max(1, Math.floor((rows - titleH - bodyH) / 2));
  const bandTop = y - 1;
  darken(buf, 0, bandTop, cols, titleH + bodyH + 2, 0.75);
  let li = 0;
  if (fits) {
    for (const word of words) {
      let x = cx - Math.floor(wordW(word) / 2);
      for (const ch of word) {
        const g = blockLines(ch);
        const gw = g[0]!.length;
        if (ch !== ' ') {
          const color = letterColors[li % letterColors.length]!;
          const land = 140 * li;
          const drop = Math.max(0, Math.ceil((land + 350 - T) / 35));
          const bob = T > land + 350 ? Math.round(Math.sin(T / 420 + li * 0.8) * 0.45) : 0;
          g.forEach((line, r) =>
            [...line].forEach((px, k) => {
              if (px === ' ') return;
              const yy = y + r - drop + bob;
              if (yy < 0) return;
              // Shadow, then the block.
              if (sx === 2) {
                const sh = buf[yy + 1]?.[x + k * 2 + 1];
                if (sh && line[k + 1] !== '█') put(buf, x + k * 2 + 2, yy + 1, { ...sh, bg: '#05060A' });
                block(buf, x + k * 2, yy, color);
              } else put(buf, x + k, yy, { ch: '█', fg: color });
            }),
          );
          li++;
        }
        x += gw * sx + sx;
      }
      y += 6;
    }
  } else {
    mini(buf, cx - Math.floor(miniW('BLOCK DROP') / 2), y, 'BLOCK DROP', PARTY, '#fff');
    y += 4;
  }
  const runs = (yy: number, parts: [string, Omit<Cell, 'ch'>][]) => {
    const w = parts.reduce((n, [t]) => n + [...t].length, 0);
    let x = cx - Math.floor(w / 2);
    for (const [t, st] of parts) {
      over(buf, x, yy, t, st);
      x += [...t].length;
    }
  };
  const key = (k: string): [string, Omit<Cell, 'ch'>] => [` ${k} `, { fg: colors.cream, bg: colors.surfaceHi, bold: true }];
  const lab = (t: string): [string, Omit<Cell, 'ch'>] => [t, { fg: colors.soft }];
  runs(y++, [['Stack falling blocks. Clear lines. Chase the ', { fg: colors.text, bold: true }], ['QUAD', { fg: colors.yellow, bold: true }], ['.', { fg: colors.text, bold: true }]]);
  y++;
  runs(y++, [key('← →'), lab(' move   '), key('↑'), lab(' or '), key('X'), lab(' turn   '), key('Z'), lab(' turn back')]);
  runs(y++, [key('↓'), lab(' soft drop   '), key('SPACE'), lab(' hard drop   '), key('C'), lab(' hold   '), key('P'), lab(' pause')]);
  y++;
  const k = pulse(T / 33, 24);
  runs(y++, [['▶ PRESS SPACE TO START ◀', { fg: mix(colors.yellow, '#FFFFFF', k * 0.7), bold: true }]]);
  if (best > 0) runs(y + 1, [['BEST ', { fg: colors.dim, bold: true }], [String(best), { fg: colors.pink, bold: true }]]);
  return buf;
}

// ─── component ──────────────────────────────────────────────────────────────
let bestRef = 0;

function BlockDrop({ onExit }: GameProps) {
  const area = useGameArea();
  const [, render] = useReducer((n: number) => n + 1, 0);
  const g = useRef<BDState>(newGame());
  const clock = useRef<Clock>(freshClock());
  const fx = useRef<Fx>(freshFx());
  const phase = useRef<Phase>('title');
  const seenPop = useRef(0);
  const recorded = useRef(false);
  const [paused, setPausedState] = useState(false);
  // Keys can arrive faster than React re-renders (key repeat, several keys in one burst): the input
  // handler reads and writes the live pause flag in this ref, not the one its render saw.
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const setPaused = (p: boolean) => {
    pausedRef.current = p;
    setPausedState(p);
  };
  const [result, setResultState] = useState<{ score: number; newBest: boolean } | null>(null);
  const resultRef = useRef(result);
  resultRef.current = result;
  const setResult = (r: { score: number; newBest: boolean } | null) => {
    resultRef.current = r;
    setResultState(r);
  };
  bestRef = Math.max(bestRef, getRecord(game.id).best ?? 0);
  const prevBest = useRef(bestRef);
  const contentRows = area.rows - 3;
  const half = contentRows < H + 2;
  const halfRef = useRef(half);
  halfRef.current = half;

  function restart(toTitle = false) {
    g.current = newGame();
    clock.current = freshClock();
    fx.current = freshFx();
    phase.current = toTitle ? 'title' : 'ready';
    seenPop.current = 0;
    recorded.current = false;
    prevBest.current = bestRef;
    setResult(null);
    setPaused(false);
    render();
  }

  function sparksFor(rows: number[], quad: boolean) {
    const s = g.current;
    const hf = halfRef.current ? 0.5 : 1;
    for (const y of rows)
      for (let x = 0; x < W; x++) {
        const kind = s.board[y]?.[x];
        const n = quad ? 2 : 1;
        for (let i = 0; i < n; i++) {
          const dir = x < W / 2 ? -1 : 1;
          fx.current.sparks.push({
            x: x * 2 + 1,
            y: y * hf,
            vx: dir * (8 + Math.random() * 26) * (quad ? 1.4 : 1),
            vy: -(3 + Math.random() * 9) * hf,
            t: 0,
            life: 550 + Math.random() * 450,
            color: quad ? PARTY[(x + i) % PARTY.length]! : Math.random() < 0.35 ? '#FFFFFF' : kind ? PIECE_COLOR[kind] : '#FFFFFF',
            ch: ['▀', '•', '✦', '▄', '·'][(x + i + y) % 5]!,
          });
        }
      }
  }

  /** Apply a state transition, noting locks (flash), clears (sparks, pop-ups, shake) and level-ups. */
  function commit(prev: BDState, next: BDState, lockedAt?: Pt[]) {
    const c = clock.current;
    if (next.board !== prev.board && lockedAt) {
      fx.current.flash = lockedAt;
      c.flashT = FLASH_MS;
      if (prev.piece) fx.current.counts[prev.piece.kind] = (fx.current.counts[prev.piece.kind] ?? 0) + 1;
    }
    if (next.last && next.last.id !== seenPop.current) {
      seenPop.current = next.last.id;
      c.popT = 0;
      if (next.last.lines === 4) fx.current.quads++;
    }
    if (next.score !== prev.score && next.score - prev.score > 2) c.scoreT = 0;
    if (next.level > prev.level) c.levelT = LEVEL_MS;
    if (next.clearing && !prev.clearing) {
      c.clearT = 0;
      sparksFor(next.clearing, next.clearing.length === 4);
      if (next.clearing.length >= 3) c.shakeT = next.clearing.length === 4 ? 420 : 240;
    }
    if (next.over && !prev.over) {
      c.overT = 0;
      c.shakeT = 300;
    }
    g.current = next;
  }

  useGameLoop(
    (dt) => {
      const c = clock.current;
      c.time += dt;
      c.popT += dt;
      c.scoreT += dt;
      c.trailT += dt;
      c.readyT += dt;
      c.flashT = Math.max(0, c.flashT - dt);
      c.levelT = Math.max(0, c.levelT - dt);
      c.shakeT = Math.max(0, c.shakeT - dt);
      fx.current.sparks = fx.current.sparks.filter((p) => {
        p.t += dt;
        p.x += (p.vx * dt) / 1000;
        p.y += (p.vy * dt) / 1000;
        p.vy += (26 * dt) / 1000;
        p.vx *= 0.985;
        return p.t < p.life;
      });
      const s = g.current;
      if (phase.current === 'title') {
        // idle: animate only
      } else if (phase.current === 'ready') {
        if (c.readyT >= READY_MS) {
          phase.current = 'play';
          c.readyT = 0;
        }
      } else if (s.over) {
        c.overT += dt;
        if (!recorded.current && c.overT > H * OVER_ROW_MS + 500) {
          recorded.current = true;
          const newBest = recordScore(game.id, s.score) && s.score > 0;
          bestRef = Math.max(bestRef, s.score);
          setResult({ score: s.score, newBest });
        }
      } else if (s.clearing) {
        c.clearT += dt;
        if (c.clearT >= CLEAR_MS) commit(s, finishClear(s));
      } else {
        const lockedAt = s.piece ? cellsOf(s.piece) : undefined;
        commit(s, update(s, dt), lockedAt);
      }
      render();
    },
    30,
    !paused,
  );

  useGameInput((input, key) => {
    if (input === 'q' || key.escape) return onExit();
    if (phase.current === 'title') {
      if (input === ' ' || key.return) {
        phase.current = 'ready';
        clock.current.readyT = 0;
        render();
      }
      return;
    }
    if (input === 'r') return restart();
    const s = g.current;
    if (s.over) {
      if (key.return && resultRef.current) restart();
      return;
    }
    if (input === 'p') return setPaused(!pausedRef.current);
    if (pausedRef.current || phase.current !== 'play') return;
    if (key.leftArrow || input === 'a') commit(s, move(s, -1));
    else if (key.rightArrow || input === 'd') commit(s, move(s, 1));
    else if (key.upArrow || input === 'x' || input === 'w') commit(s, rotate(s, 1));
    else if (input === 'z') commit(s, rotate(s, -1));
    else if (key.downArrow || input === 's') commit(s, softDrop(s));
    else if (input === 'c') commit(s, holdPiece(s));
    else if (input === ' ') {
      if (!s.piece || s.clearing) return;
      const landed = { ...s.piece, y: ghostY(s.board, s.piece) };
      const cells = cellsOf(landed);
      fx.current.trail = { cells, dist: landed.y - s.piece.y, color: PIECE_COLOR[s.piece.kind] };
      clock.current.trailT = 0;
      commit(s, hardDrop(s), cells);
    }
    render();
  });

  const s = g.current;
  const tooSmall = area.columns < 60 || contentRows < H / 2 + 2;
  const ph = phase.current;

  return (
    <GameFrame
      title={game.title}
      icon={game.icon}
      accent={game.color}
      hints={
        s.over
          ? [
              { key: 'r', label: 'play again' },
              { key: 'q', label: 'menu' },
            ]
          : ph === 'title'
            ? [
                { key: 'space', label: 'start' },
                { key: 'q', label: 'menu' },
              ]
            : [
                { key: '← →', label: 'move' },
                { key: '↑ x', label: 'turn' },
                { key: '↓', label: 'soft' },
                { key: 'space', label: 'drop' },
                { key: 'c', label: 'hold' },
                { key: 'p', label: 'pause' },
                { key: 'q', label: 'menu' },
              ]
      }
    >
      {tooSmall ? (
        <Text color={colors.warning}>Please enlarge your terminal to play Block Drop.</Text>
      ) : s.over && result ? (
        <ResultPanel
          title="GAME OVER"
          color={colors.danger}
          lines={[
            <Text key="s">
              <Text color={colors.dim}>SCORE </Text>
              <Text color={colors.yellow} bold>
                {result.score}
              </Text>
              <Text color={colors.faint}>{'  ·  '}</Text>
              <Text color={colors.dim}>LINES </Text>
              <Text color={colors.success} bold>
                {s.lines}
              </Text>
              <Text color={colors.faint}>{'  ·  '}</Text>
              <Text color={colors.dim}>LEVEL </Text>
              <Text color={colors.cyan} bold>
                {s.level}
              </Text>
              <Text color={colors.faint}>{'  ·  '}</Text>
              <Text color={colors.dim}>QUADS </Text>
              <Text color={colors.purple} bold>
                {fx.current.quads}
              </Text>
            </Text>,
            result.newBest ? (
              <Text key="b">
                <Pill bg={colors.pink}>✦ NEW BEST ✦</Pill>
              </Text>
            ) : (
              <Text key="b">
                <Text color={colors.dim}>BEST </Text>
                <Text color={colors.pink} bold>
                  {Math.max(bestRef, s.score)}
                </Text>
              </Text>
            ),
          ]}
        />
      ) : ph === 'title' ? (
        <Box>
          <Grid cells={drawTitle(area.columns - 4, contentRows, clock.current.time, bestRef)} />
        </Box>
      ) : (
        <Box>
          <Grid
            cells={drawGame(s, {
              half,
              clock: clock.current,
              fx: fx.current,
              paused,
              columns: area.columns,
              phase: ph,
              best: bestRef,
              prevBest: prevBest.current,
            })}
          />
        </Box>
      )}
    </GameFrame>
  );
}

export const game: GameDef = {
  id: 'block-drop',
  title: 'Block Drop',
  icon: '▦',
  color: '#C48DE0',
  category: 'arcade',
  tagline: 'Stack falling blocks, clear lines.',
  description:
    'Falling-blocks puzzle with ghost piece, hold slot, next queue and a gravity curve that keeps climbing. Clear four lines at once for a back-to-back bonus.',
  controls: '← → move · ↑ / x rotate · z rotate back · ↓ soft drop · space hard drop · c hold · p pause',
  vsClaude: false,
  component: BlockDrop,
};
