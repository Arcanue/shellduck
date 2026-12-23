/**
 * Byte Runner's chrome: the HUD band and the cards (ready, level intro, results, pause, game over),
 * in the active theme's colours (palette.ts `chromePalette`), on every glyph tier and without colour.
 *
 * The HUD is one row: the level, lives and bits on the left, score and clock on the right (green while
 * under par), the track to the portal between them; on tall views the track has the row under it.
 */

import type { Color, Rect, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, borderFor } from '../../engine/contracts/index.js';
import { bigLines, bigWidth } from './font.js';
import { LEVELS } from './levels.js';
import { CLEAR_SKIP, INTRO_STEPS, OVER_SKIP, type RunnerGame } from './module-state.js';
import type { ChromePalette } from './palette.js';
import type { RunnerLayout } from './surface-layout.js';

/** `1,234` (the legacy game's en-US grouping, without Intl). */
export function fmt(n: number): string {
  const s = String(Math.max(0, Math.floor(n)));
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 === 0) out += ',';
    out += s[i];
  }
  return n < 0 ? `-${out}` : out;
}

/** `m:ss`. */
export function clock(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Glyphs that depend on the glyph tier. */
export interface Marks {
  readonly dot: string;
  readonly life: string;
  readonly bit: string;
  readonly done: string;
  readonly todo: string;
  readonly cp: string;
  readonly you: string;
  readonly goal: string;
  readonly arrows: string;
  readonly down: string;
}

export function marksFor(tier: number): Marks {
  return tier >= 1
    ? { dot: '·', life: '▲', bit: '◆', done: '━', todo: '─', cp: '╋', you: '◆', goal: '◎', arrows: '←→', down: '↓' }
    : { dot: '|', life: '^', bit: 'o', done: '=', todo: '-', cp: '+', you: '>', goal: '@', arrows: 'Arrows', down: 'Down' };
}

type Put = (x: number, y: number, text: string, fg: Color, bg: Color, bold?: boolean) => number;

function writer(v: Surface, mono: boolean): Put {
  return (x, y, text, fg, bg, bold = false) => {
    const style: Style = mono ? (bold ? { attrs: Attr.Bold } : {}) : { fg, bg, ...(bold ? { attrs: Attr.Bold } : {}) };
    return v.text(x, y, text, style);
  };
}

/** The progress track to the portal: done and to-go segments, checkpoint ticks, the robot and the ring. */
function drawTrack(put: Put, x: number, y: number, w: number, st: RunnerGame, pal: ChromePalette, mk: Marks): void {
  if (w < 4) return;
  const g = st.g;
  const start = g.world.start.x;
  const end = g.world.portal.x;
  const prog = (px: number): number => (end > start ? Math.max(0, Math.min(1, (px - start) / (end - start))) : 0);
  const n = w - 2;
  const pos = Math.round(prog(g.player.x) * (n - 1));
  for (let i = 0; i < n; i++) put(x + i, y, i <= pos ? mk.done : mk.todo, i <= pos ? pal.trackDone : pal.trackTodo, pal.hudBg);
  for (const cp of g.world.checkpoints) put(x + Math.round(prog(cp.x) * (n - 1)), y, mk.cp, cp.active ? pal.hudAccent : pal.trackTodo, pal.hudBg, cp.active);
  put(x + pos, y, mk.you, pal.hudText, pal.hudBg, true);
  put(x + n + 1, y, mk.goal, pal.hudAccent, pal.hudBg, true);
}

/** Frames a fresh bit lights its counter. */
const BIT_GLOW = 6;

/** The HUD band. */
export function drawHud(v: Surface, lay: RunnerLayout, st: RunnerGame, pal: ChromePalette, mono: boolean): void {
  const hud = lay.hud;
  if (hud.height <= 0) return;
  const put = writer(v, mono);
  const mk = marksFor(v.caps.glyphTier);
  v.fill(hud, mono ? {} : { bg: pal.hudBg });
  const g = st.g;
  const W = hud.width;
  const y = hud.y;
  const lives = Math.max(0, g.lives);
  const lvBits = g.bits - st.levelBits0;
  const total = g.world.totalBits;
  const chip = ` ${g.levelIndex + 1}/${LEVELS.length} `;
  const roomy = hud.height > 1;
  let x = 1;
  x += (mono ? v.text(x, y, chip, { attrs: Attr.Inverse | Attr.Bold }) : put(x, y, chip, pal.accentFg, pal.accentBg, true)) + 1;
  if (W >= 96) x += put(x, y, g.world.def.name, pal.hudText, pal.hudBg, true) + 2;
  x += put(x, y, lives > 5 ? `${mk.life}x${lives}` : lives === 0 ? 'none' : mk.life.repeat(lives), lives === 0 || st.phase === 'dying' ? pal.hudDanger : pal.lifeOn, pal.hudBg, true) + (roomy ? 2 : 1);
  x += put(x, y, `${mk.bit}`, pal.hudBit, pal.hudBg, true);
  const fresh = st.phase === 'play' && st.bitStreak > 0 && st.bitAge < BIT_GLOW;
  x += put(x, y, `${lvBits}/${total}`, lvBits === total ? pal.hudGold : fresh ? pal.hudBit : pal.hudText, pal.hudBg, true) + 1;
  const score = fmt(g.score);
  const clk = clock(g.t);
  const label = W >= 60 ? 'SCORE ' : '';
  const gap = roomy ? 2 : 1;
  const rx = W - 1 - label.length - score.length - gap - clk.length;
  if (rx > x) {
    put(rx, y, label, pal.hudMuted, pal.hudBg);
    put(rx + label.length, y, score, pal.hudText, pal.hudBg, true);
    put(W - 1 - clk.length, y, clk, g.t <= g.world.def.par ? pal.hudGood : pal.hudMuted, pal.hudBg, true);
    if (!roomy) drawTrack(put, x, y, rx - x - 1, st, pal, mk);
  }
  if (roomy) drawTrack(put, 1, y + 1, W - 2, st, pal, mk);
}

// ─── Cards ───────────────────────────────────────────────────────────────────────────────────────

export type LineKind = 'title' | 'body' | 'good' | 'gold' | 'danger' | 'prompt' | 'dim';
export interface CardLine {
  readonly text: string;
  readonly kind: LineKind;
}

/** Rows of a block-letter headline, with a blank one on either side. */
const BIG_ROWS = 7;

/** The lines a card shows, and whether its headline is in block letters; where those do not fit it is the first line. */
function cardLines(wr: Rect, lines: readonly CardLine[], big?: CardLine): { readonly shown: readonly CardLine[]; readonly useBig: boolean } {
  const shown = lines.filter((l) => l.text !== '');
  if (big === undefined) return { shown, useBig: false };
  const useBig = bigWidth(big.text) + 4 <= wr.width && shown.length + 2 + BIG_ROWS <= wr.height;
  return { shown: useBig ? shown : [big, ...shown], useBig };
}

/** Where a card of `lines` (plus an optional headline) goes in the world window. */
export function cardRect(v: Pick<Surface, 'measure'>, wr: Rect, lines: readonly CardLine[], big?: CardLine): Rect | undefined {
  const { shown, useBig } = cardLines(wr, lines, big);
  const boxW = Math.max(useBig ? bigWidth(big!.text) : 0, ...shown.map((l) => v.measure.width(l.text))) + 4;
  const boxH = shown.length + 2 + (useBig ? BIG_ROWS : 0);
  if (boxW > wr.width || boxH > wr.height || boxW < 6) return undefined;
  return { x: wr.x + Math.floor((wr.width - boxW) / 2), y: wr.y + Math.floor((wr.height - boxH) / 2), width: boxW, height: boxH };
}

/** Draws a card centred in the world window (just the lines when no box fits). Until `open` reaches 1 it is a band growing from its middle. */
export function drawCard(v: Surface, wr: Rect, pal: ChromePalette, mono: boolean, lines: readonly CardLine[], big: CardLine | undefined, bigColor: Color, open: number): void {
  const { shown, useBig } = cardLines(wr, lines, big);
  const style = (kind: LineKind): Style => {
    if (mono) return kind === 'title' || kind === 'good' || kind === 'gold' ? { attrs: Attr.Bold } : kind === 'prompt' ? { attrs: Attr.Inverse } : {};
    const fg =
      kind === 'title' ? pal.cardTitle : kind === 'good' ? pal.cardGood : kind === 'gold' ? pal.cardGold : kind === 'danger' ? pal.cardDanger : kind === 'dim' ? pal.cardMuted : pal.cardText;
    return { fg, bg: pal.overlay, ...(kind === 'title' || kind === 'good' || kind === 'gold' || kind === 'danger' ? { attrs: Attr.Bold } : {}) };
  };
  const rect = cardRect(v, wr, lines, big);
  if (rect !== undefined && open < 1) {
    const h = Math.max(1, Math.round(rect.height * open));
    v.fill({ ...rect, y: rect.y + Math.floor((rect.height - h) / 2), height: h }, mono ? {} : { bg: pal.overlay });
    return;
  }
  if (rect !== undefined) {
    v.box(rect, { border: borderFor('rounded', v.caps.glyphTier), style: mono ? {} : { fg: pal.border, bg: pal.overlay }, fill: mono ? {} : { bg: pal.overlay } });
    let y = rect.y + 1;
    if (useBig) {
      const rows = bigLines(big!.text);
      const bw = bigWidth(big!.text);
      const bx = rect.x + Math.floor((rect.width - bw) / 2);
      const glyph = v.caps.glyphTier >= 1 ? undefined : '#';
      rows.forEach((row, j) => {
        for (let i = 0; i < row.length; i++) {
          if (row[i] === ' ') continue;
          v.set(bx + i, y + 1 + j, glyph ?? row[i]!, mono ? { attrs: Attr.Bold } : { fg: bigColor, bg: pal.overlay, attrs: Attr.Bold });
        }
      });
      y += BIG_ROWS;
    }
    for (const l of shown) {
      const w = v.measure.width(l.text);
      v.text(rect.x + Math.floor((rect.width - w) / 2), y, l.text, style(l.kind), rect.width - 2);
      y++;
    }
    return;
  }
  // Too small for a box: as many lines as fit, centred.
  const fit = shown.slice(0, Math.max(1, wr.height));
  const y0 = wr.y + Math.max(0, Math.floor((wr.height - fit.length) / 2));
  fit.forEach((l, i) => {
    const text = l.text.length > wr.width ? l.text.slice(0, Math.max(0, wr.width)) : l.text;
    const w = v.measure.width(text);
    const x = wr.x + Math.max(0, Math.floor((wr.width - w) / 2));
    if (!mono) v.fill({ x, y: y0 + i, width: w, height: 1 }, { bg: pal.overlay });
    v.text(x, y0 + i, text, style(l.kind), wr.width);
  });
}

/** A card: its lines, and a headline in block letters where there is room. */
export interface RunnerCard {
  readonly lines: readonly CardLine[];
  readonly big?: CardLine;
}

/** The card the state shows now, or undefined for none. `still`: no counting (reduced motion). */
export function cardFor(st: RunnerGame, wide: boolean, mk: Marks, attract: boolean, still: boolean): RunnerCard | undefined {
  const g = st.g;
  const d = mk.dot;
  if (st.paused) return { lines: [{ text: 'PAUSED', kind: 'title' }, { text: `P resume ${d} R restart`, kind: 'prompt' }] };
  /** `to` as it counts up from `from` over the card's first `steps` frames. */
  const count = (from: number, to: number, steps: number): string => {
    const t = still ? 1 : Math.min(1, st.phaseFrames / steps);
    return fmt(Math.round(from + (to - from) * (1 - (1 - t) * (1 - t))));
  };
  switch (st.phase) {
    case 'ready': {
      if (attract) return undefined;
      const lines: CardLine[] = [
        { text: wide ? `${mk.arrows} run ${d} Space jump, twice for higher ${d} ${mk.down} drop` : 'Arrows run, Space jumps', kind: 'body' },
        { text: 'Enter to start', kind: 'prompt' },
      ];
      if (st.best > 0) lines.push({ text: `best ${fmt(st.best)}`, kind: 'gold' });
      return { lines, big: { text: 'BYTE RUNNER', kind: 'title' } };
    }
    case 'intro':
      if (st.phaseFrames >= INTRO_STEPS - 2) return undefined;
      return {
        lines: [
          { text: g.world.def.name, kind: 'title' },
          { text: g.world.def.tip, kind: 'body' },
        ],
        big: { text: `LEVEL ${g.levelIndex + 1}`, kind: 'title' },
      };
    case 'clear': {
      const b = st.bonus;
      if (b === null) return undefined;
      const lvBits = g.bits - st.levelBits0;
      const all = lvBits >= g.world.totalBits;
      const last = g.levelIndex + 1 >= LEVELS.length;
      const won = b.clear + b.time;
      return {
        lines: [
          { text: `bits ${lvBits}/${g.world.totalBits}`, kind: all ? 'gold' : 'body' },
          { text: `time ${clock(b.secs)} ${d} par ${clock(g.world.def.par)}`, kind: b.time > 0 ? 'good' : 'body' },
          { text: `score ${count(g.score - won, g.score, CLEAR_SKIP)} ${d} +${fmt(won)}`, kind: 'title' },
          { text: attract ? '' : st.phaseFrames >= CLEAR_SKIP ? (last ? 'Space: ship it' : 'Space: next level') : ' ', kind: 'prompt' },
        ],
        big: { text: 'DEPLOYED', kind: 'good' },
      };
    }
    case 'over': {
      const win = st.victory;
      const best = Math.max(st.best, g.score);
      const score = `score ${count(0, g.score, OVER_SKIP)}`;
      return {
        lines: [
          { text: win ? `All ${LEVELS.length} levels deployed` : `Level ${g.levelIndex + 1} ${d} ${g.world.def.name}`, kind: 'body' },
          attract ? { text: score, kind: 'body' } : st.newBest ? { text: `${score} ${d} NEW BEST!`, kind: 'gold' } : { text: `${score} ${d} best ${fmt(best)}`, kind: 'body' },
          { text: attract ? '' : st.phaseFrames >= OVER_SKIP ? 'Enter: play again' : ' ', kind: 'prompt' },
        ],
        big: win ? { text: 'SHIPPED!', kind: 'good' } : { text: 'GAME OVER', kind: 'danger' },
      };
    }
    default:
      return undefined;
  }
}
