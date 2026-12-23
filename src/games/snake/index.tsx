import { Box, Text } from 'ink';
import React, { useReducer, useRef, useState } from 'react';
import { getRecord, recordScore } from '../../core/scores.js';
import { GameFrame, Pill, ResultPanel, Stat } from '../../ui/components.js';
import { Grid, drawText, makeBuffer, type Cell } from '../../ui/Grid.js';
import { useGameArea, useGameInput, useGameLoop } from '../../ui/hooks.js';
import { blockLines, miniLines } from '../../ui/BlockFont.js';
import { colors, mix, onColor, pulse, shade, tint } from '../../ui/theme.js';
import type { GameDef, GameProps } from '../types.js';
import {
  APPLES_PER_LEVEL, enqueueTurn, newGame, step, stepInterval,
  type Dir, type Pt, type SnakeEvent, type SnakeState,
} from './logic.js';

// ─── palette ────────────────────────────────────────────────────────────────
const BG_A = '#10201A';
const BG_B = '#152820';
const VIGNETTE = '#030604';
const LAMP = '#3E7A48';
const HEDGE_HI = '#8EE08A';
const HEDGE = '#3F9150';
const HEDGE_LO = '#1E4A2A';
const HEAD = '#DDFF8E';
const BODY_FROM = '#8FEF8C';
const BODY_TO = '#1C8458';
const APPLE = '#FF4D5E';
const GOLD = '#FFD34D';
const STONE = '#6E7480';
const CARD = '#0A140E';
const PANEL_BG = '#141B17';
const PANEL_W = 24;

const COUNT_STEP_MS = 620;
const LEVEL_MS = 1200;
const GO_MS = 650;
const DEATH_FLASH = 600;

type Phase = 'title' | 'count' | 'play' | 'dying' | 'over';
type DeathReason = 'wall' | 'self' | 'block' | 'full';

interface Clock {
  acc: number;
  count: number;
  death: number;
  time: number;
  levelT: number;
  levelN: number;
  goT: number;
  eatT: number;
  scoreT: number;
  shakeT: number;
}
interface Popup {
  x: number;
  y: number;
  text: string;
  color: string;
  t: number;
}
/** A spark in terminal-character coordinates relative to the board's top-left corner. */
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
interface Ripple {
  x: number;
  y: number;
  t: number;
  life: number;
  speed: number;
  color: string;
}
interface Fx {
  popups: Popup[];
  sparks: Spark[];
  ripples: Ripple[];
}

const freshClock = (): Clock => ({ acc: 0, count: 0, death: 0, time: 0, levelT: 0, levelN: 1, goT: GO_MS, eatT: 9999, scoreT: 9999, shakeT: 0 });
const freshFx = (): Fx => ({ popups: [], sparks: [], ripples: [] });

const hasPanel = (cols: number, rows: number) => cols >= 96 && rows >= 22;

function sizeFor(cols: number, rows: number) {
  const side = hasPanel(cols, rows) ? PANEL_W + 2 : 0;
  return {
    w: Math.max(10, Math.min(40, Math.floor((cols - 4 - 2 - side) / 2))),
    h: Math.max(8, Math.min(28, rows - 5)),
  };
}

const DEATH_TEXT: Record<DeathReason, string> = {
  wall: 'Crashed into the hedge',
  self: 'Bit your own tail',
  block: 'Smashed into a stone',
  full: 'Filled the whole garden!',
};

function burst(fx: Fx, p: Pt, n: number, palette: string[], power = 1) {
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + Math.random() * 0.6;
    const v = (8 + Math.random() * 14) * power;
    fx.sparks.push({
      x: p.x * 2 + 2,
      y: p.y + 1.5,
      vx: Math.cos(a) * v * 1.6,
      vy: Math.sin(a) * v * 0.55 - 3,
      t: 0,
      life: 380 + Math.random() * 320,
      color: palette[i % palette.length]!,
      ch: ['•', '·', '✦', '•', '▪'][i % 5]!,
    });
  }
}

function SnakeGame({ onExit }: GameProps) {
  const area = useGameArea();
  const dims = useRef(sizeFor(area.columns, area.rows));
  const [, render] = useReducer((n: number) => n + 1, 0);
  const g = useRef<SnakeState>(newGame(dims.current.w, dims.current.h));
  const phase = useRef<Phase>('title');
  const clock = useRef<Clock>(freshClock());
  const fx = useRef<Fx>(freshFx());
  const reason = useRef<DeathReason>('wall');
  const [paused, setPausedState] = useState(false);
  // Keys can arrive faster than React re-renders (key repeat, several keys in one burst): the input
  // handler reads and writes the live pause flag in this ref, not the one its render saw.
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const setPaused = (p: boolean) => {
    pausedRef.current = p;
    setPausedState(p);
  };
  const [best, setBest] = useState(() => getRecord(game.id).best ?? 0);
  const startBest = useRef(best);
  const [result, setResult] = useState<{ score: number; newBest: boolean } | null>(null);

  function restart(toTitle = false) {
    dims.current = sizeFor(area.columns, area.rows);
    g.current = newGame(dims.current.w, dims.current.h);
    phase.current = toTitle ? 'title' : 'count';
    clock.current = freshClock();
    fx.current = freshFx();
    startBest.current = best;
    setResult(null);
    setPaused(false);
    render();
  }

  function handle(events: SnakeEvent[], prevGolden: Pt | null) {
    const c = clock.current;
    const f = fx.current;
    for (const e of events) {
      if (e.type === 'apple') {
        f.popups.push({ x: e.pos.x, y: e.pos.y, text: `+${e.points}`, color: '#FFFFFF', t: 0 });
        burst(f, e.pos, 9, [APPLE, '#FF8A94', '#FFD0D4', colors.yellow]);
        c.eatT = 0;
        c.scoreT = 0;
      }
      if (e.type === 'golden') {
        f.popups.push({ x: e.pos.x, y: e.pos.y, text: `+${e.points}!`, color: GOLD, t: 0 });
        burst(f, e.pos, 18, [GOLD, '#FFF3B0', colors.orange, '#FFFFFF'], 1.4);
        f.ripples.push({ x: e.pos.x, y: e.pos.y, t: 0, life: 900, speed: 32, color: GOLD });
        c.eatT = 0;
        c.scoreT = 0;
        c.shakeT = 160;
      }
      if (e.type === 'goldenGone' && prevGolden) burst(f, prevGolden, 8, ['#8A7A50', '#5E5650', '#B8A060'], 0.6);
      if (e.type === 'level') {
        const head = g.current.snake[0]!;
        c.levelT = LEVEL_MS;
        c.levelN = e.level;
        f.ripples.push({ x: head.x, y: head.y, t: 0, life: 1100, speed: 34, color: colors.cyan });
      }
      if (e.type === 'dead') {
        phase.current = 'dying';
        reason.current = e.reason;
        c.death = 0;
        c.shakeT = e.reason === 'full' ? 0 : 380;
        const head = g.current.snake[0]!;
        burst(f, head, 16, e.reason === 'full' ? [GOLD, colors.green, '#FFFFFF'] : ['#FF5C57', '#FFFFFF', '#FF9F43', '#FFB0A0'], 1.3);
        const score = g.current.score;
        const newBest = recordScore(game.id, score) && score > 0;
        if (newBest) setBest(score);
        setResult({ score, newBest });
      }
    }
  }

  useGameLoop(
    (dt) => {
      const c = clock.current;
      const f = fx.current;
      c.time += dt;
      c.levelT = Math.max(0, c.levelT - dt);
      c.shakeT = Math.max(0, c.shakeT - dt);
      c.goT += dt;
      c.eatT += dt;
      c.scoreT += dt;
      f.popups = f.popups.filter((p) => (p.t += dt) < 1000);
      f.ripples = f.ripples.filter((r) => (r.t += dt) < r.life);
      f.sparks = f.sparks.filter((p) => {
        p.t += dt;
        p.x += (p.vx * dt) / 1000;
        p.y += (p.vy * dt) / 1000;
        p.vy += (16 * dt) / 1000;
        return p.t < p.life;
      });
      if (phase.current === 'count') {
        c.count += dt;
        if (c.count >= COUNT_STEP_MS * 3) {
          phase.current = 'play';
          c.acc = 0;
          c.goT = 0;
        }
      } else if (phase.current === 'play') {
        c.acc += dt;
        let guard = 0;
        while (phase.current === 'play' && c.acc >= stepInterval(g.current) && guard++ < 4) {
          c.acc -= stepInterval(g.current);
          const prevGolden = g.current.golden?.pos ?? null;
          const r = step(g.current);
          g.current = r.state;
          handle(r.events, prevGolden);
        }
      } else if (phase.current === 'dying') {
        c.death += dt;
        if (c.death > deathDuration(g.current.snake.length)) phase.current = 'over';
      }
      render();
    },
    30,
    !paused,
  );

  useGameInput((input, key) => {
    if (input === 'q' || key.escape) return onExit();
    if (input === 'r') return restart();
    if (phase.current === 'over') {
      if (key.return || input === ' ') restart();
      return;
    }
    let d: Dir | null = null;
    if (key.upArrow || input === 'w' || input === 'k') d = 'up';
    else if (key.downArrow || input === 's' || input === 'j') d = 'down';
    else if (key.leftArrow || input === 'a' || input === 'h') d = 'left';
    else if (key.rightArrow || input === 'd' || input === 'l') d = 'right';
    if (phase.current === 'title') {
      if (d || key.return || input === ' ') {
        phase.current = 'count';
        clock.current.count = 0;
        if (d) g.current = enqueueTurn(g.current, d);
        render();
      }
      return;
    }
    if (input === 'p') return setPaused(!pausedRef.current);
    if (pausedRef.current) return setPaused(false);
    if (d && (phase.current === 'play' || phase.current === 'count')) g.current = enqueueTurn(g.current, d);
  });

  const s = g.current;
  const ph = phase.current;
  const hints =
    ph === 'over'
      ? [
          { key: 'r', label: 'play again' },
          { key: 'q', label: 'menu' },
        ]
      : ph === 'title'
        ? [
            { key: '↑ ↓ ← →', label: 'start' },
            { key: 'enter', label: 'start' },
            { key: 'q', label: 'menu' },
          ]
        : [
            { key: '↑ ↓ ← →', label: 'steer' },
            { key: 'p', label: 'pause' },
            { key: 'r', label: 'restart' },
            { key: 'q', label: 'menu' },
          ];

  const tooSmall = area.columns < 40 || area.rows < 14;
  const panel = hasPanel(area.columns, area.rows);
  const shownBest = Math.max(best, s.score);

  return (
    <GameFrame
      title={game.title}
      icon={game.icon}
      accent={game.color}
      right={
        panel || tooSmall ? undefined : (
          <Text>
            <Stat label="Score" value={s.score} color={colors.yellow} />
            <Stat label="Length" value={s.snake.length} color={BODY_FROM} />
            <Stat label="Lv" value={s.level} color={colors.cyan} />
            <Stat label="Best" value={shownBest} color={colors.pink} />
          </Text>
        )
      }
      hints={hints}
    >
      {tooSmall ? (
        <Text color={colors.warning}>Please enlarge your terminal to play Snake.</Text>
      ) : ph === 'over' && result ? (
        <ResultPanel
          title={s.won ? 'YOU WIN!' : 'GAME OVER'}
          color={s.won ? colors.success : colors.danger}
          lines={[
            <Text key="why">
              <Pill bg={s.won ? colors.success : shade(colors.danger, 0.15)}>{DEATH_TEXT[reason.current]}</Pill>
            </Text>,
            <Text key="s">
              <Text color={colors.dim}>SCORE </Text>
              <Text color={colors.yellow} bold>
                {result.score}
              </Text>
              <Text color={colors.faint}>{'  ·  '}</Text>
              <Text color={colors.dim}>LENGTH </Text>
              <Text color={BODY_FROM} bold>
                {s.snake.length}
              </Text>
              <Text color={colors.faint}>{'  ·  '}</Text>
              <Text color={colors.dim}>APPLES </Text>
              <Text color={APPLE} bold>
                {s.applesEaten}
              </Text>
              <Text color={colors.faint}>{'  ·  '}</Text>
              <Text color={colors.dim}>LEVEL </Text>
              <Text color={colors.cyan} bold>
                {s.level}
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
                  {best}
                </Text>
              </Text>
            ),
          ]}
        />
      ) : (
        <Box>
          <Grid
            cells={draw({
              s,
              ph,
              clock: clock.current,
              fx: fx.current,
              paused,
              panel,
              best: shownBest,
              prevBest: startBest.current,
            })}
          />
        </Box>
      )}
    </GameFrame>
  );
}

function deathDuration(len: number) {
  return DEATH_FLASH + len * dissolveStep(len) + 300;
}
function dissolveStep(len: number) {
  return Math.min(40, 1400 / Math.max(1, len));
}

// ─── drawing helpers ────────────────────────────────────────────────────────
function put(buf: Cell[][], x: number, y: number, c: Cell) {
  const row = buf[y];
  if (row && x >= 0 && x < row.length) row[x] = c;
}
function fillRect(buf: Cell[][], x: number, y: number, w: number, h: number, bg: string) {
  for (let r = 0; r < h; r++) for (let k = 0; k < w; k++) put(buf, x + k, y + r, { ch: ' ', bg });
}
/** Darken a rectangle of the buffer in place (dims overlays, shadows). */
function darken(buf: Cell[][], x: number, y: number, w: number, h: number, k: number) {
  for (let r = y; r < y + h; r++)
    for (let c = x; c < x + w; c++) {
      const cell = buf[r]?.[c];
      if (!cell) continue;
      buf[r]![c] = { ...cell, fg: cell.fg ? shade(cell.fg, k) : cell.fg, bg: cell.bg ? shade(cell.bg, k) : cell.bg };
    }
}
/** 3-row mini block font with a horizontal gradient. */
function mini(buf: Cell[][], x: number, y: number, text: string, from: string, to: string, bg?: string) {
  const lines = miniLines(text);
  const w = lines[0]!.length;
  lines.forEach((line, r) =>
    [...line].forEach((ch, k) => {
      if (ch !== ' ') put(buf, x + k, y + r, { ch, fg: mix(from, to, w > 1 ? k / (w - 1) : 0), bg, bold: true });
      else if (bg) put(buf, x + k, y + r, { ch: ' ', bg });
    }),
  );
}
const miniW = (t: string) => miniLines(t)[0]!.length;
/** Big 5-row block letters, pixel-doubled when `dbl`, with a drop shadow, vertical gradient and a moving shine. */
function bigText(buf: Cell[][], cx: number, y: number, text: string, top: string, bottom: string, shadow: string, dbl: boolean, shine?: number) {
  const lines = blockLines(text);
  const sx = dbl ? 2 : 1;
  const w = lines[0]!.length * sx;
  const x0 = cx - Math.floor(w / 2);
  const each = (fn: (x: number, r: number) => void) =>
    lines.forEach((line, r) => [...line].forEach((ch, k) => ch !== ' ' && [...Array(sx).keys()].forEach((j) => fn(x0 + k * sx + j, r))));
  each((x, r) => {
    const under = buf[y + r + 1]?.[x + 1];
    put(buf, x + 1, y + r + 1, { ch: ' ', bg: shadow, fg: under?.fg });
  });
  each((x, r) => {
    let c = mix(top, bottom, r / 4);
    if (shine !== undefined && Math.abs(x - x0 - r * 2 - shine) < 3) c = tint(c, 0.65);
    put(buf, x, y + r, { ch: r === 0 ? '▀' : '█', fg: r === 0 ? tint(c, 0.35) : c, bg: c, bold: true });
  });
  return w;
}
/** Write text, keeping whatever background is already under it unless the style sets one. */
function over(buf: Cell[][], x: number, y: number, text: string, style: Omit<Cell, 'ch'>) {
  [...text].forEach((ch, i) => {
    const under = buf[y]?.[x + i];
    if (under) put(buf, x + i, y, { ...style, ch, bg: style.bg ?? under.bg });
  });
}
/** Draw styled runs centered at cx. */
function runs(buf: Cell[][], cx: number, y: number, parts: [string, Omit<Cell, 'ch'>][]) {
  const w = parts.reduce((n, [t]) => n + [...t].length, 0);
  let x = cx - Math.floor(w / 2);
  for (const [t, st] of parts) {
    over(buf, x, y, t, st);
    x += [...t].length;
  }
}
function bar(buf: Cell[][], x: number, y: number, w: number, frac: number, from: string, to: string, bg: string) {
  const filled = Math.round(Math.max(0, Math.min(1, frac)) * w);
  for (let i = 0; i < w; i++) {
    if (i < filled) put(buf, x + i, y, { ch: '█', fg: mix(from, to, w > 1 ? i / (w - 1) : 0), bg });
    else put(buf, x + i, y, { ch: '▁', fg: '#2E3A33', bg });
  }
}
const hash = (x: number, y: number) => {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
};
const EYES: Record<Dir, [string, string]> = { up: ['•', '•'], down: ['•', '•'], left: ['•', ' '], right: [' ', '•'] };
const keycap = (k: string): [string, Omit<Cell, 'ch'>] => [` ${k} `, { fg: colors.cream, bg: colors.surfaceHi, bold: true }];

interface View {
  s: SnakeState;
  ph: Phase;
  clock: Clock;
  fx: Fx;
  paused: boolean;
  panel: boolean;
  best: number;
  prevBest: number;
}

export function draw({ s, ph, clock, fx, paused, panel, best, prevBest }: View): Cell[][] {
  const W = s.w * 2 + 2;
  const H = s.h + 2;
  const TW = panel ? W + 2 + PANEL_W : W;
  const buf = makeBuffer(TW, H);
  const T = clock.time;
  const blink = Math.floor(T / 150) % 2 === 0;
  const beat = pulse(T / 33, 30);
  const title = ph === 'title';
  const head = s.snake[0]!;
  const lit = ph === 'play' || ph === 'count';

  // ── Lawn: checker, vignette, a soft lamp that follows the head, and expanding ripples.
  const lawn: string[][] = [];
  for (let y = 0; y < s.h; y++) {
    const row: string[] = [];
    for (let x = 0; x < s.w; x++) {
      let bg = (x + y) % 2 === 0 ? BG_A : BG_B;
      const dx = (x - (s.w - 1) / 2) / (s.w / 2);
      const dy = (y - (s.h - 1) / 2) / (s.h / 2);
      bg = mix(bg, VIGNETTE, Math.min(1, (dx * dx + dy * dy) / 2) * 0.7);
      if (lit) {
        const d = Math.hypot(x - head.x, y - head.y);
        if (d < 6) bg = mix(bg, LAMP, (1 - d / 6) ** 2 * 0.32);
      }
      for (const r of fx.ripples) {
        const rad = (r.t / 1000) * r.speed;
        const off = Math.abs(Math.hypot(x - r.x, y - r.y) - rad);
        if (off < 1.6) bg = mix(bg, r.color, (1 - off / 1.6) * 0.45 * (1 - r.t / r.life));
      }
      row.push(bg);
    }
    lawn.push(row);
  }
  const lawnAt = (x: number, y: number) => lawn[y]?.[x] ?? BG_A;
  const setCell = (x: number, y: number, a: string, b: string, fg: string | undefined, bg: string, bold = false, fg2?: string) => {
    put(buf, x * 2 + 1, y + 1, { ch: a, fg, bg, bold });
    put(buf, x * 2 + 2, y + 1, { ch: b, fg: fg2 ?? fg, bg, bold });
  };
  for (let y = 0; y < s.h; y++)
    for (let x = 0; x < s.w; x++) {
      const r = hash(x, y);
      const bg = lawn[y]![x]!;
      if (r > 0.985) setCell(x, y, '•', ' ', mix(bg, r > 0.993 ? '#E58FC0' : '#E8D86A', 0.45), bg);
      else if (r > 0.9) setCell(x, y, r > 0.95 ? '"' : ',', ' ', mix(bg, '#4C9A5A', 0.5), bg);
      else setCell(x, y, ' ', ' ', undefined, bg);
    }

  // ── Hedge: a thick, lit rim (bright top, dark bottom). Flashes on level-up, glows red on death.
  const lv = clock.levelT > 0 && Math.floor(clock.levelT / 110) % 2 === 0;
  const dead = ph === 'dying' || ph === 'over';
  const rim = (c: string) => (lv ? colors.cyan : dead && clock.death < DEATH_FLASH ? mix(c, colors.red, 0.6) : c);
  for (let x = 1; x < W - 1; x++) {
    const k = x / W;
    put(buf, x, 0, { ch: '▄', fg: rim(mix(HEDGE_HI, HEDGE, k * 0.6)) });
    put(buf, x, H - 1, { ch: '▀', fg: rim(mix(HEDGE, HEDGE_LO, 0.5 + k * 0.5)) });
  }
  for (let y = 1; y < H - 1; y++) {
    const k = y / H;
    put(buf, 0, y, { ch: '▐', fg: rim(mix(HEDGE_HI, HEDGE_LO, k)) });
    put(buf, W - 1, y, { ch: '▌', fg: rim(mix(HEDGE, HEDGE_LO, k)) });
  }
  put(buf, 0, 0, { ch: '▗', fg: rim(HEDGE_HI) });
  put(buf, W - 1, 0, { ch: '▖', fg: rim(HEDGE) });
  put(buf, 0, H - 1, { ch: '▝', fg: rim(HEDGE_LO) });
  put(buf, W - 1, H - 1, { ch: '▘', fg: rim(HEDGE_LO) });

  // ── Drop shadows (down-right) for everything that stands on the lawn.
  const shadow = (p: Pt) => {
    for (const cx of [p.x * 2 + 2, p.x * 2 + 3]) {
      const cell = buf[p.y + 2]?.[cx];
      if (cell && p.y + 1 < s.h && cx < W - 1) buf[p.y + 2]![cx] = { ...cell, fg: cell.fg ? shade(cell.fg, 0.4) : undefined, bg: shade(cell.bg ?? BG_A, 0.4) };
    }
  };
  const showSnake = !title;
  s.obstacles.forEach(shadow);
  if (showSnake) s.snake.forEach(shadow);
  if (s.apple && !title) shadow(s.apple);
  if (s.golden && !title) shadow(s.golden.pos);

  // ── Soft glow around a point (radius 2).
  const glow = (p: Pt, color: string, k: number) => {
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++) {
        const d = Math.hypot(dx, dy);
        const nx = p.x + dx;
        const ny = p.y + dy;
        if (d === 0 || d > 2.3 || nx < 0 || ny < 0 || nx >= s.w || ny >= s.h) continue;
        const a = k * (1 - d / 2.6);
        for (const cx of [nx * 2 + 1, nx * 2 + 2]) {
          const cell = buf[ny + 1]![cx]!;
          buf[ny + 1]![cx] = { ...cell, bg: mix(cell.bg ?? BG_A, color, a) };
        }
      }
  };

  // ── Stones: beveled boulders.
  for (const o of s.obstacles) {
    setCell(o.x, o.y, '▀', '▀', tint(STONE, 0.35), shade(STONE, 0.2), false, mix(STONE, '#FFFFFF', 0.15));
  }

  // ── Apple with highlight and a little leaf; golden apple with orbiting sparkles.
  if (s.apple && !title) {
    const a = s.apple;
    glow(a, APPLE, 0.07 + beat * 0.11);
    const bg = buf[a.y + 1]![a.x * 2 + 1]!.bg!;
    setCell(a.x, a.y, '▐', '▌', tint(APPLE, 0.25), bg, true, shade(APPLE, 0.1));
    if (a.y > 0) put(buf, a.x * 2 + 1, a.y, { ch: '▗', fg: '#7BE08A', bg: buf[a.y]![a.x * 2 + 1]!.bg, bold: true });
  }
  if (s.golden && !title) {
    const gd = s.golden;
    const urgent = gd.ttl < gd.max * 0.3;
    const on = urgent ? Math.floor(T / 90) % 2 === 0 : blink;
    glow(gd.pos, GOLD, 0.2 + beat * 0.25);
    const bg = buf[gd.pos.y + 1]![gd.pos.x * 2 + 1]!.bg!;
    setCell(gd.pos.x, gd.pos.y, '▐', '▌', on ? '#FFF6C0' : GOLD, bg, true, on ? GOLD : '#E0A93A');
    if (gd.pos.y > 0) put(buf, gd.pos.x * 2 + 1, gd.pos.y, { ch: '▗', fg: '#9BE88A', bg: buf[gd.pos.y]![gd.pos.x * 2 + 1]!.bg, bold: true });
    // Four sparkles orbiting the golden apple.
    const orbit = [
      [-1, -1],
      [2, -1],
      [2, 1],
      [-1, 1],
    ] as const;
    const k = Math.floor(T / 140);
    orbit.forEach(([dx, dy], i) => {
      if ((k + i) % 4 >= 2) return;
      const nx = gd.pos.x * 2 + 1 + dx;
      const ny = gd.pos.y + 1 + dy;
      const old = buf[ny]?.[nx];
      if (old && ny > 0 && ny < H - 1 && nx > 0 && nx < W - 1 && old.ch === ' ')
        put(buf, nx, ny, { ch: (k + i) % 2 ? '✦' : '·', fg: on ? '#FFFFFF' : GOLD, bg: old.bg, bold: true });
    });
    // Countdown fuse in the top hedge.
    const barLen = Math.min(18, Math.max(6, W - 22));
    const fill = Math.ceil((gd.ttl / gd.max) * barLen);
    const secs = Math.ceil((gd.ttl * stepInterval(s)) / 1000);
    const lab = ` ◆ GOLDEN ${secs}s `;
    const x0 = Math.floor((W - lab.length - barLen - 1) / 2);
    if (x0 > 1) {
      const chip = urgent && !on ? colors.red : GOLD;
      drawText(buf, x0, 0, lab, { fg: onColor(chip), bg: chip, bold: true });
      for (let i = 0; i < barLen; i++)
        put(buf, x0 + lab.length + i, 0, { ch: i < fill ? '█' : '░', fg: i < fill ? mix(GOLD, colors.orange, i / barLen) : '#4A3A10', bg: '#1E1806' });
      put(buf, x0 + lab.length + barLen, 0, { ch: ' ', bg: '#1E1806' });
    }
  }

  // ── Snake: gradient body with lit tops and dark bands, a tapered tail, eyes and a flicking tongue.
  const len = s.snake.length;
  const dstep = dissolveStep(len);
  const wave = clock.eatT / 30;
  if (showSnake)
    for (let i = len - 1; i >= 0; i--) {
      const p = s.snake[i]!;
      const t = len > 1 ? i / (len - 1) : 0;
      let base = mix(BODY_FROM, BODY_TO, t);
      if (i % 4 === 2) base = shade(base, 0.14);
      const wd = Math.abs(i - wave);
      if (wd < 2) base = mix(base, '#FFF59A', (1 - wd / 2) * 0.7);
      const lawnBg = buf[p.y + 1]![p.x * 2 + 1]!.bg ?? BG_A;
      let ch: [string, string] = ['▀', '▀'];
      let fg: string | undefined = tint(base, 0.32);
      let fg2: string | undefined = tint(base, 0.18);
      let bg = shade(base, 0.06);
      if (i === len - 1 && len > 2) {
        // Tapered tail tip pointing away from the body.
        const prev = s.snake[i - 1]!;
        fg = fg2 = base;
        bg = lawnBg;
        if (prev.x > p.x) ch = ['▐', '█'];
        else if (prev.x < p.x) ch = ['█', '▌'];
        else if (prev.y > p.y) ch = ['▄', '▄'];
        else ch = ['▀', '▀'];
      }
      if (i === 0) {
        bg = HEAD;
        const e = EYES[s.dir];
        ch = [e[0], e[1]];
        fg = fg2 = '#0E2A16';
      }
      if (ph === 'dying' || ph === 'over') {
        const d = clock.death;
        if (d < DEATH_FLASH) {
          const on = Math.floor(d / 100) % 2 === 0;
          bg = on ? '#FFFFFF' : '#E5534B';
          fg = fg2 = undefined;
          ch = [' ', ' '];
        } else {
          const fromTail = len - 1 - i;
          const age = d - DEATH_FLASH - fromTail * dstep;
          if (age > 260) continue;
          if (age > 0) {
            const k = age / 260;
            bg = mix('#E5534B', lawnBg, Math.min(1, k * 1.2));
            fg = fg2 = mix('#FFB0A0', lawnBg, k);
            ch = k < 0.5 ? ['░', '░'] : ['·', ' '];
          } else {
            bg = '#E5534B';
            fg = fg2 = undefined;
            ch = [' ', ' '];
          }
        }
      }
      setCell(p.x, p.y, ch[0], ch[1], fg, bg, i === 0, fg2);
    }
  // Tongue flick every ~1.1s while moving.
  if (ph === 'play' && T % 1100 < 170) {
    const nx = head.x + (s.dir === 'right' ? 1 : s.dir === 'left' ? -1 : 0);
    const ny = head.y + (s.dir === 'down' ? 1 : s.dir === 'up' ? -1 : 0);
    const cell = buf[ny + 1]?.[nx * 2 + 1];
    if (nx >= 0 && ny >= 0 && nx < s.w && ny < s.h && cell && cell.ch !== '▐' && cell.ch !== '▀') {
      const tongue = { fg: '#FF5A7A', bg: cell.bg, bold: true };
      if (s.dir === 'right') put(buf, nx * 2 + 1, ny + 1, { ch: '─', ...tongue });
      else if (s.dir === 'left') put(buf, nx * 2 + 2, ny + 1, { ch: '─', ...tongue });
      else put(buf, nx * 2 + 1, ny + 1, { ch: '▕', ...tongue });
    }
  }

  // ── Sparks.
  for (const p of fx.sparks) {
    const x = Math.round(p.x);
    const y = Math.round(p.y);
    if (x < 1 || x >= W - 1 || y < 1 || y >= H - 1) continue;
    const cell = buf[y]![x]!;
    const k = p.t / p.life;
    put(buf, x, y, { ch: k > 0.7 ? '·' : p.ch, fg: mix(p.color, cell.bg ?? BG_A, k * 0.8), bg: cell.bg, bold: true });
  }

  // ── Floating score pop-ups.
  for (const p of fx.popups) {
    const rise = Math.floor(p.t / 170);
    const y = Math.max(0, p.y - rise);
    const cx = Math.max(1, Math.min(W - 1 - p.text.length, p.x * 2 + 2 - Math.floor(p.text.length / 2)));
    const fade = p.t / 1000;
    for (let i = 0; i < p.text.length; i++) {
      const cell = buf[y + 1]?.[cx + i];
      if (cell) buf[y + 1]![cx + i] = { ch: p.text[i]!, fg: mix(p.color, '#7E8A80', Math.max(0, fade - 0.5) * 2), bg: shade(cell.bg ?? BG_A, 0.45), bold: true };
    }
  }

  const center = (t: string, y: number, style: Omit<Cell, 'ch'>) => over(buf, Math.floor((W - [...t].length) / 2), y, t, style);
  const band = (y: number, h: number, k = 0.6) => darken(buf, 1, y, W - 2, h, k);

  // ── Level-up banner.
  if (clock.levelT > 0 && ph === 'play') {
    const txt = `LEVEL ${clock.levelN}`;
    const w = miniW(txt);
    const x0 = Math.floor((W - w) / 2);
    const y0 = Math.max(2, Math.floor(H / 2) - 5);
    const k = clock.levelT / LEVEL_MS;
    band(y0 - 1, 6, 0.7);
    mini(buf, x0, y0, txt, tint(colors.cyan, 0.6 * k), mix(colors.cyan, colors.green, 0.7));
    center('▲ FASTER! ▲', y0 + 3, { fg: Math.floor(clock.levelT / 120) % 2 ? colors.yellow : colors.orange, bold: true });
    if (s.level % 4 === 0 || s.obstacles.length) center('watch the stones', y0 + 4, { fg: colors.soft });
  }

  // ── GO! after the countdown.
  if (ph === 'play' && clock.goT < GO_MS) {
    const k = clock.goT / GO_MS;
    const dbl = W - 4 >= 26;
    bigText(buf, Math.floor(W / 2), Math.floor(H / 2) - 3, 'GO!', mix('#FFFFFF', colors.yellow, k), mix(colors.green, colors.yellow, k), '#06100A', dbl);
  }

  // ── Countdown: dimmed board, chunky shadowed digits, ring of the next tick.
  if (ph === 'count' && !paused) {
    band(1, H - 2, 0.45);
    const n = Math.max(1, Math.min(3, 3 - Math.floor(clock.count / COUNT_STEP_MS)));
    const within = (clock.count % COUNT_STEP_MS) / COUNT_STEP_MS;
    const col = n === 1 ? colors.green : n === 2 ? colors.yellow : colors.orange;
    const top = within < 0.18 ? '#FFFFFF' : tint(col, 0.35);
    const dbl = W - 4 >= 20;
    const y0 = Math.max(2, Math.floor(H / 2) - 4);
    if (H >= 16) center('G E T   R E A D Y', y0 - 2, { fg: colors.cream, bold: true });
    bigText(buf, Math.floor(W / 2), y0, String(n), top, shade(col, 0.15), '#050A07', dbl);
    const dots = [3, 2, 1].map((i) => (i >= n ? '●' : '○')).join(' ');
    center(dots, y0 + 7, { fg: col, bold: true });
    if (H >= 18) center('turn now: your first move is queued', y0 + 9, { fg: colors.soft });
  }

  // ── Title screen: a demo snake loops the garden around a big shadowed title.
  if (title) {
    const path: Pt[] = [];
    const ix = 1;
    const iy = 1;
    const rw = s.w - 3;
    const rh = s.h - 3;
    for (let x = 0; x < rw; x++) path.push({ x: ix + x, y: iy });
    for (let y = 0; y < rh; y++) path.push({ x: ix + rw, y: iy + y });
    for (let x = rw; x > 0; x--) path.push({ x: ix + x, y: iy + rh });
    for (let y = rh; y > 0; y--) path.push({ x: ix, y: iy + y });
    const headI = Math.floor(T / 85) % path.length;
    const demoLen = Math.min(14, Math.floor(path.length / 3));
    // An apple sits ahead of the demo snake.
    const ap = path[(headI + 9) % path.length]!;
    setCell(ap.x, ap.y, '▐', '▌', tint(APPLE, 0.25), lawnAt(ap.x, ap.y), true, shade(APPLE, 0.1));
    for (let i = demoLen - 1; i >= 0; i--) {
      const p = path[(headI - i + path.length) % path.length]!;
      const base = mix(BODY_FROM, BODY_TO, i / demoLen);
      if (i === 0) setCell(p.x, p.y, '•', '•', '#0E2A16', HEAD, true);
      else setCell(p.x, p.y, '▀', '▀', tint(base, 0.3), shade(base, i % 4 === 2 ? 0.2 : 0.06));
    }
    const inner = W - 6;
    const dbl = inner >= 52 && H >= 22;
    const big = inner >= 26 && H >= 16;
    const needH = (big ? 6 : 3) + 7;
    const y0 = Math.max(3, Math.floor((H - needH) / 2));
    band(y0 - 1, needH + 1, 0.55);
    const cx = Math.floor(W / 2);
    let y = y0;
    if (big) {
      bigText(buf, cx, y, 'SNAKE', '#F0FFB0', '#2FAF5A', '#06140A', dbl, ((T / 30) % (dbl ? 90 : 60)) - 15);
      y += 7;
    } else {
      mini(buf, cx - Math.floor(miniW('SNAKE') / 2), y, 'SNAKE', '#F0FFB0', '#2FAF5A');
      y += 4;
    }
    runs(buf, cx, y++, [["Eat, grow, and don't bite yourself.", { fg: colors.text, bold: true }]]);
    y++;
    runs(buf, cx, y++, [
      ['▐▌', { fg: APPLE, bold: true }],
      [' apple ', { fg: colors.soft }],
      [`+${10 * s.level}`, { fg: colors.cream, bold: true }],
      ['   ', {}],
      ['▐▌', { fg: GOLD, bold: true }],
      [' golden ', { fg: colors.soft }],
      ['big bonus', { fg: GOLD, bold: true }],
      ['   ', {}],
      ['▀▀', { fg: tint(STONE, 0.35), bg: shade(STONE, 0.2) }],
      [' stone', { fg: colors.soft }],
    ]);
    runs(buf, cx, y++, [keycap('↑ ↓ ← →'), [' or ', { fg: colors.dim }], keycap('W A S D'), [' steer   ', { fg: colors.soft }], keycap('P'), [' pause', { fg: colors.soft }]]);
    y++;
    const glowK = pulse(T / 33, 24);
    runs(buf, cx, y++, [['▶ PRESS AN ARROW KEY TO START ◀', { fg: mix(colors.yellow, '#FFFFFF', glowK * 0.7), bold: true }]]);
    if (best > 0 && y < H - 2) runs(buf, cx, y, [['BEST ', { fg: colors.dim, bold: true }], [String(best), { fg: colors.pink, bold: true }]]);
  }

  // ── Pause: dim everything and show a clear card.
  if (paused) {
    band(1, H - 2, 0.6);
    const w = Math.min(W - 4, 32);
    const h = 9;
    const x0 = Math.floor((W - w) / 2);
    const y0 = Math.max(1, Math.floor((H - h) / 2));
    fillRect(buf, x0, y0, w, h, CARD);
    drawText(buf, x0, y0, '╭' + '─'.repeat(w - 2) + '╮', { fg: colors.cream, bg: CARD });
    drawText(buf, x0, y0 + h - 1, '╰' + '─'.repeat(w - 2) + '╯', { fg: colors.cream, bg: CARD });
    for (let r = 1; r < h - 1; r++) {
      put(buf, x0, y0 + r, { ch: '│', fg: colors.cream, bg: CARD });
      put(buf, x0 + w - 1, y0 + r, { ch: '│', fg: colors.cream, bg: CARD });
    }
    mini(buf, Math.floor((W - miniW('PAUSED')) / 2), y0 + 1, 'PAUSED', colors.cream, colors.claudeLight, CARD);
    center(`Score ${s.score}  ·  Length ${len}  ·  Lv ${s.level}`, y0 + 5, { fg: colors.text, bg: CARD });
    center('press any key to resume', y0 + 7, { fg: colors.yellow, bg: CARD, bold: true });
  }

  // ── Screen shake (board only).
  if (clock.shakeT > 0) {
    const dx = Math.floor(clock.shakeT / 40) % 2 ? 1 : -1;
    for (let y = 0; y < H; y++) {
      const row = buf[y]!;
      const seg = row.slice(0, W);
      for (let x = 0; x < W; x++) row[x] = seg[x - dx] ?? { ch: ' ' };
    }
  }

  // ── Side HUD.
  if (panel) drawPanel(buf, W + 2, H, s, ph, clock, best, prevBest, blink);
  return buf;
}

function drawPanel(buf: Cell[][], px: number, H: number, s: SnakeState, ph: Phase, clock: Clock, best: number, prevBest: number, blink: boolean) {
  const pb = PANEL_BG;
  const edge = '#3C6E48';
  fillRect(buf, px, 0, PANEL_W, H, pb);
  for (let y = 1; y < H - 1; y++) {
    put(buf, px, y, { ch: '│', fg: mix(edge, '#1E3324', y / H), bg: pb });
    put(buf, px + PANEL_W - 1, y, { ch: '│', fg: mix(edge, '#1E3324', y / H), bg: pb });
  }
  const head = ' STATS ';
  drawText(buf, px, 0, '╭─', { fg: edge, bg: pb });
  drawText(buf, px + 2, 0, head, { fg: onColor(game.color), bg: game.color, bold: true });
  drawText(buf, px + 2 + head.length, 0, '─'.repeat(PANEL_W - 3 - head.length) + '╮', { fg: edge, bg: pb });
  drawText(buf, px, H - 1, '╰' + '─'.repeat(PANEL_W - 2) + '╯', { fg: '#1E3324', bg: pb });
  const ix = px + 2;
  const iw = PANEL_W - 4;
  const room = (y: number, h: number) => y + h <= H - 1;
  const label = (y: number, t: string, x = ix) => drawText(buf, x, y, t, { fg: colors.dim, bg: pb, bold: true });
  const right = (y: number, t: string, fg: string, bold = true) => drawText(buf, ix + iw - [...t].length, y, t, { fg, bg: pb, bold });
  const rule = (y: number) => drawText(buf, ix, y, '─'.repeat(iw), { fg: '#2A3A30', bg: pb });

  let y = 1;
  // Score (mini font; flashes when it changes) + new-best badge.
  label(y, 'SCORE');
  const beating = prevBest > 0 && s.score > prevBest;
  if (beating) drawText(buf, ix + iw - 10, y, ' NEW BEST ', { fg: onColor(colors.pink), bg: blink ? colors.pink : shade(colors.pink, 0.3), bold: true });
  y++;
  const st = String(s.score);
  const hot = clock.scoreT < 220;
  if (miniW(st) <= iw) mini(buf, ix, y, st, hot ? '#FFFFFF' : colors.yellow, hot ? colors.yellow : colors.orange, pb);
  else drawText(buf, ix, y + 1, st, { fg: colors.yellow, bg: pb, bold: true });
  y += 3;
  label(y, 'BEST');
  right(y, String(best), colors.pink);
  y++;
  if (room(y, 1)) rule(y++);

  // Level with apple pips.
  if (room(y, 2)) {
    label(y, 'LEVEL');
    drawText(buf, ix + 6, y, String(s.level), { fg: colors.cyan, bg: pb, bold: true });
    const prog = s.applesEaten % APPLES_PER_LEVEL;
    const pips = Array.from({ length: APPLES_PER_LEVEL }, (_, i) => (i < prog ? '●' : '○')).join(' ');
    right(y, pips, prog ? APPLE : colors.faint);
    for (let i = 0; i < prog; i++) put(buf, ix + iw - pips.length + i * 2, y, { ch: '●', fg: APPLE, bg: pb, bold: true });
    for (let i = prog; i < APPLES_PER_LEVEL; i++) put(buf, ix + iw - pips.length + i * 2, y, { ch: '○', fg: '#4A5A50', bg: pb });
    y++;
    const left = APPLES_PER_LEVEL - prog;
    drawText(buf, ix, y, `${left} apple${left === 1 ? '' : 's'} to level ${s.level + 1}`, { fg: colors.soft, bg: pb });
    y += 2;
  }
  // Speed meter.
  if (room(y, 2)) {
    const iv = stepInterval(s);
    label(y, 'SPEED');
    right(y, `${(1000 / iv).toFixed(1)}/s`, colors.text);
    bar(buf, ix, y + 1, iw, Math.max(0.06, (145 - iv) / (145 - 62)), colors.yellow, colors.red, pb);
    y += 3;
  }
  // Length.
  if (room(y, 1)) {
    label(y, 'LENGTH');
    right(y, String(s.snake.length), BODY_FROM);
    y += 2;
  }
  // Golden apple status.
  if (room(y, 2)) {
    if (s.golden) {
      const secs = Math.ceil((s.golden.ttl * stepInterval(s)) / 1000);
      const bgc = blink ? GOLD : '#8A6A18';
      drawText(buf, ix, y, ` ◆ GOLDEN  ${secs}s`.padEnd(iw), { fg: onColor(bgc), bg: bgc, bold: true });
      bar(buf, ix, y + 1, iw, s.golden.ttl / s.golden.max, GOLD, colors.orange, pb);
    } else {
      drawText(buf, ix, y, '◆ ', { fg: GOLD, bg: pb, bold: true });
      drawText(buf, ix + 2, y, 'golden: every 4th', { fg: colors.soft, bg: pb });
    }
    y += 3;
  }
  // Legend.
  const legend: [string, Omit<Cell, 'ch'>, string][] = [
    ['▐▌', { fg: APPLE, bg: pb, bold: true }, `apple  +${10 * s.level}`],
    ['▐▌', { fg: GOLD, bg: pb, bold: true }, 'golden apple'],
    ['▀▀', { fg: tint(STONE, 0.35), bg: shade(STONE, 0.2) }, `stone  x${s.obstacles.length}`],
  ];
  if (room(y, legend.length + 1)) {
    rule(y++);
    for (const [g, st2, t] of legend) {
      drawText(buf, ix, y, g, st2);
      drawText(buf, ix + 3, y, t, { fg: colors.soft, bg: pb });
      y++;
    }
  }
  if (ph === 'title' && room(H - 3, 1)) drawText(buf, ix, H - 2, 'ready when you are', { fg: colors.dim, bg: pb });
}

export const game: GameDef = {
  id: 'snake',
  title: 'Snake',
  icon: '§',
  color: '#59C46A',
  category: 'arcade',
  tagline: "Eat, grow, don't bite yourself.",
  description:
    'Steer a glowing snake through a walled garden. Speed ramps as you grow, golden apples are worth a fortune but vanish fast, and later levels sprout stone blocks.',
  controls: '↑ ↓ ← → / WASD / hjkl steer · p pause · r restart · q menu',
  vsClaude: false,
  component: SnakeGame,
};
