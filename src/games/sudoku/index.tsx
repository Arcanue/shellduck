import { Box, Text } from 'ink';
import React, { useMemo, useRef, useState } from 'react';
import { getRecord, recordScore } from '../../core/scores.js';
import { BlockText, miniLines } from '../../ui/BlockFont.js';
import { GameFrame, GradientText, Headline, Meter, Pill, ResultPanel, Stat } from '../../ui/components.js';
import { Grid, makeBuffer, type Cell } from '../../ui/Grid.js';
import { useFrame, useGameArea, useGameInput, useGameLoop } from '../../ui/hooks.js';
import { PARTY, colors, mix, onColor, pulse, shade, tint } from '../../ui/theme.js';
import type { GameDef, GameProps } from '../types.js';
import {
  DIFFICULTIES,
  PEERS,
  box,
  col,
  conflicts,
  generatePuzzle,
  isComplete,
  remaining,
  row,
  type Difficulty,
  type Grid as SudokuGrid,
} from './logic.js';

const ACCENT = '#5FC4C4';
const GIVEN_FG = '#FAF6EE';
const PLAYER_FG = '#6FC3FF';
const HINT_FG = '#7FD88F';
const NOTE_FG = '#B5AB9E';
const BAD_FG = '#FF7A85';
const BOX_TINT = ['#1D1815', '#2A231F'];
const THICK = '#5FC4C4';
const THIN = '#4A423C';
const RAINBOW = ['#E5707A', '#F08A3E', '#F2D45C', '#59C46A', '#5FC4C4', '#6FB3E8', '#C48DE0', '#F28FB4'];

interface Game {
  difficulty: Difficulty;
  values: SudokuGrid;
  notes: number[]; // bitmask per cell, bit d = digit d
  locked: boolean[]; // givens and hinted cells
  given: boolean[];
  solution: SudokuGrid;
  mistakes: number;
  hints: number;
  history: { values: SudokuGrid; notes: number[] }[];
}

type Phase = 'menu' | 'play' | 'won';

function newGame(difficulty: Difficulty): Game {
  const { puzzle, solution } = generatePuzzle(difficulty);
  const given = puzzle.map((v) => v > 0);
  return {
    difficulty,
    values: puzzle.slice(),
    notes: new Array<number>(81).fill(0),
    locked: given.slice(),
    given,
    solution,
    mistakes: 0,
    hints: 0,
    history: [],
  };
}

function fmtTime(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
const fmtSecs = (s?: number) => (s === undefined ? '--:--' : fmtTime(s * 1000));

function snapshot(g: Game): Game['history'][number] {
  return { values: g.values.slice(), notes: g.notes.slice() };
}

// Completed rows / columns / boxes / digits, used for the solved-region flash.
const UNITS: { name: string; cells: number[] }[] = [];
for (let k = 0; k < 9; k++) {
  UNITS.push({ name: `Row ${k + 1}`, cells: Array.from({ length: 9 }, (_, c) => k * 9 + c) });
  UNITS.push({ name: `Column ${k + 1}`, cells: Array.from({ length: 9 }, (_, r) => r * 9 + k) });
  UNITS.push({ name: `Box ${k + 1}`, cells: Array.from({ length: 9 }, (_, j) => (Math.floor(k / 3) * 3 + Math.floor(j / 3)) * 9 + (k % 3) * 3 + (j % 3)) });
}
const unitDone = (v: SudokuGrid, sol: SudokuGrid, cells: number[]) => cells.every((i) => v[i] === sol[i]);

interface Flash {
  cells: number[];
  at: number;
  origin: number;
  color: string;
}
const FLASH_MS = 800;
type FlashMap = Map<number, { k: number; c: string }>;

function flashMap(list: Flash[], now: number): FlashMap {
  const m: FlashMap = new Map();
  for (const f of list) {
    const ox = col(f.origin);
    const oy = row(f.origin);
    for (const i of f.cells) {
      const age = now - f.at - Math.hypot(col(i) - ox, row(i) - oy) * 45;
      if (age < 0 || age > FLASH_MS) continue;
      const k = 1 - age / FLASH_MS;
      if (k > (m.get(i)?.k ?? 0)) m.set(i, { k, c: f.color });
    }
  }
  return m;
}

// ---------------------------------------------------------------- rendering

interface Layout {
  big: boolean; // gapped boxes, 3-row block digits and 3x3 pencil marks
  cw: number;
  ch: number;
  thin: boolean; // thin vertical separators between cells (small layout)
  hLines: boolean; // horizontal box borders (small layout)
  panel: boolean;
}

const PANEL_W = 26;

function pickLayout(columns: number, rows: number, reserve = PANEL_W): Layout {
  const inner = rows - 3;
  const w = columns - 4;
  for (const cw of [9, 7]) {
    if (inner >= 29 && w >= cw * 9 + 2 + 3 + reserve) return { big: true, cw, ch: 3, thin: false, hLines: false, panel: true };
  }
  // Small: 3x1 cells with box lines.
  const small = 9 * 4 + 1;
  const panel = w >= small + 3 + reserve;
  return { big: false, cw: 3, ch: 1, thin: true, hLines: true, panel };
}

function renderSmall(
  L: Layout,
  g: Game,
  cursor: number,
  bad: boolean[],
  celebrate: number | null,
  fl: FlashMap,
): Cell[][] {
  // Column and row positions.
  const xs: number[] = [];
  const vsep: { x: number; thick: boolean }[] = [];
  let x = 0;
  for (let c = 0; c < 9; c++) {
    if (c % 3 === 0) vsep.push({ x: x++, thick: true });
    else if (L.thin) vsep.push({ x: x++, thick: false });
    xs[c] = x;
    x += L.cw;
  }
  vsep.push({ x: x++, thick: true });
  const W = x;
  const ys: number[] = [];
  const hsep: number[] = [];
  let y = 0;
  for (let r = 0; r < 9; r++) {
    if (r % 3 === 0 && L.hLines) hsep.push(y++);
    ys[r] = y;
    y += L.ch;
  }
  if (L.hLines) hsep.push(y++);
  const H = y;
  const buf = makeBuffer(W, H);

  const curV = g.values[cursor]!;
  const cr = row(cursor);
  const cc = col(cursor);
  const cb = box(cursor);

  for (let i = 0; i < 81; i++) {
    const r = row(i);
    const c = col(i);
    const v = g.values[i]!;
    const base = BOX_TINT[(Math.floor(r / 3) + Math.floor(c / 3)) % 2]!;
    let bg = base;
    const isCursor = i === cursor;
    if (r === cr || c === cc || box(i) === cb) bg = mix(base, '#6FB3E8', 0.1);
    if (curV && v === curV) bg = mix(base, '#E8C26B', 0.27);
    if (bad[i]) bg = mix(bg, '#E5534B', 0.3);
    if (isCursor) bg = bad[i] ? mix('#5A4636', '#E5534B', 0.3) : '#5E4A38';
    let fg = g.given[i] ? GIVEN_FG : g.locked[i] ? HINT_FG : PLAYER_FG;
    if (bad[i]) fg = BAD_FG;
    let bold = !!v;
    const fx = fl.get(i);
    if (fx) {
      bg = mix(bg, fx.c, fx.k * 0.8);
      if (fx.k > 0.3) fg = '#FFFFFF';
      bold = true;
    }
    if (celebrate !== null) {
      const boost = Math.max(0, 1 - Math.abs((celebrate * 0.8) % 24 - (r + c)) / 3.2);
      if (boost > 0) {
        bg = mix(base, RAINBOW[(r + c) % RAINBOW.length]!, boost * 0.75);
        if (boost > 0.35) fg = '#FFFFFF';
      }
      bold = true;
    }
    const x0 = xs[c]!;
    const y0 = ys[r]!;
    for (let dy = 0; dy < L.ch; dy++) for (let dx = 0; dx < L.cw; dx++) buf[y0 + dy]![x0 + dx] = { ch: ' ', bg };

    const put = (dx: number, dy: number, ch: string, style: Partial<Cell>) => {
      buf[y0 + dy]![x0 + dx] = { ch, bg, ...style };
    };
    if (v) {
      put(Math.floor(L.cw / 2), Math.floor(L.ch / 2), String(v), { fg, bold });
    } else if (g.notes[i]) {
      if (L.big) {
        for (let d = 1; d <= 9; d++) {
          if (!(g.notes[i]! & (1 << d))) continue;
          const nr = Math.floor((d - 1) / 3);
          const nc = (d - 1) % 3;
          const hl = curV === d;
          put(1 + nc * 2, nr, String(d), { fg: hl ? '#E8C26B' : NOTE_FG, bold: hl });
        }
      } else {
        const hl = curV > 0 && !!(g.notes[i]! & (1 << curV));
        put(1, 0, '·', { fg: hl ? '#E8C26B' : NOTE_FG });
      }
    } else if (isCursor) {
      put(Math.floor(L.cw / 2), Math.floor(L.ch / 2), '·', { fg: '#C9B8A6' });
    }
  }

  // Borders.
  const thickAt = (xx: number) => vsep.find((s) => s.x === xx);
  for (const s of vsep) {
    for (let yy = 0; yy < H; yy++) buf[yy]![s.x] = { ch: s.thick ? '┃' : '│', fg: s.thick ? THICK : THIN };
  }
  hsep.forEach((yy, k) => {
    const kind = k === 0 ? 0 : k === hsep.length - 1 ? 2 : 1; // top, mid, bottom
    for (let xx = 0; xx < W; xx++) {
      const s = thickAt(xx);
      let ch = '━';
      if (s?.thick) ch = ['┏┳┓', '┣╋┫', '┗┻┛'][kind]![xx === 0 ? 0 : xx === W - 1 ? 2 : 1]!;
      else if (s) ch = ['┯', '┿', '┷'][kind]!;
      buf[yy]![xx] = { ch, fg: THICK };
    }
  });
  return buf;
}

function renderBig(L: Layout, g: Game, cursor: number, bad: boolean[], celebrate: number | null, f: number, fl: FlashMap): Cell[][] {
  const { cw } = L;
  const ch = 3;
  const W = cw * 9 + 2;
  const H = ch * 9 + 2;
  const buf = makeBuffer(W, H, { ch: ' ', bg: shade(ACCENT, 0.62) });
  const curV = g.values[cursor]!;
  const cr = row(cursor);
  const cc = col(cursor);
  const cb = box(cursor);
  const glow = pulse(f, 14);
  for (let i = 0; i < 81; i++) {
    const r = row(i);
    const c = col(i);
    const v = g.values[i]!;
    const base = BOX_TINT[(Math.floor(r / 3) + Math.floor(c / 3)) % 2]!;
    let bg = (r + c) % 2 ? tint(base, 0.035) : base;
    const isCursor = i === cursor;
    if (r === cr || c === cc || box(i) === cb) bg = mix(bg, '#6FB3E8', 0.13);
    if (curV && v === curV) bg = mix(bg, '#FFC857', 0.3);
    if (bad[i]) bg = mix(bg, '#E5534B', 0.38);
    if (isCursor) bg = bad[i] ? mix('#7A3B34', '#E5534B', 0.3) : mix('#8A5A3A', '#C98A58', glow);
    let fg = g.given[i] ? GIVEN_FG : g.locked[i] ? HINT_FG : PLAYER_FG;
    if (bad[i]) fg = BAD_FG;
    if (isCursor && !bad[i]) fg = '#FFFFFF';
    const fx = fl.get(i);
    if (fx) {
      bg = mix(bg, fx.c, fx.k * 0.8);
      if (fx.k > 0.3) fg = '#FFFFFF';
    }
    if (celebrate !== null) {
      const boost = Math.max(0, 1 - Math.abs((celebrate * 0.8) % 24 - (r + c)) / 3.2);
      if (boost > 0) {
        bg = mix(base, RAINBOW[(r + c) % RAINBOW.length]!, boost * 0.75);
        if (boost > 0.35) fg = '#FFFFFF';
      }
    }
    const x0 = c * cw + Math.floor(c / 3);
    const y0 = r * ch + Math.floor(r / 3);
    for (let dy = 0; dy < ch; dy++)
      for (let dx = 0; dx < cw; dx++) buf[y0 + dy]![x0 + dx] = { ch: ' ', bg: isCursor ? bg : dx === 0 ? shade(bg, 0.3) : dy === ch - 1 ? shade(bg, 0.18) : dy === 0 ? tint(bg, 0.04) : bg };
    if (isCursor) {
      for (let dy = 0; dy < ch; dy++) {
        buf[y0 + dy]![x0] = { ch: '▐', fg: '#FFD9A0', bg };
        buf[y0 + dy]![x0 + cw - 1] = { ch: '▌', fg: '#FFD9A0', bg };
      }
    }
    if (v) {
      const lines = miniLines(String(v));
      const lx = x0 + Math.floor((cw - 3) / 2);
      // Givens are heavy block digits; your own entries use the same font in blue.
      lines.forEach((ln, dy) =>
        [...ln].forEach((chr, dx) => {
          if (chr !== ' ') buf[y0 + dy]![lx + dx] = { ch: chr, fg, bg, bold: true };
        }),
      );
    } else if (g.notes[i]) {
      const nx0 = x0 + Math.floor((cw - 5) / 2);
      for (let d = 1; d <= 9; d++) {
        if (!(g.notes[i]! & (1 << d))) continue;
        const nr = Math.floor((d - 1) / 3);
        const nc = (d - 1) % 3;
        const hl = curV === d;
        buf[y0 + nr]![nx0 + nc * 2] = { ch: String(d), fg: hl ? '#FFC857' : NOTE_FG, bg, bold: true };
      }
    } else if (isCursor) {
      buf[y0 + 1]![x0 + Math.floor(cw / 2)] = { ch: '·', fg: '#FFD9A0', bg };
    }
  }
  return buf;
}

// ---------------------------------------------------------------- menu

function Menu({ onPick, onExit }: { onPick: (d: Difficulty) => void; onExit: () => void }) {
  const area = useGameArea();
  const f = useFrame(120);
  const [idx, setIdxState] = useState(1);
  // Keys can arrive faster than React re-renders (↓↓⏎ in one burst): read the live choice from a ref.
  const idxRef = useRef(idx);
  const setIdx = (i: number) => {
    idxRef.current = i;
    setIdxState(i);
  };
  const picked = useRef(false);
  const pick = (d: Difficulty) => {
    picked.current = true;
    onPick(d);
  };
  const bests = useMemo(() => DIFFICULTIES.map((d) => getRecord(`sudoku-${d.id}`)), []);
  const overall = useMemo(() => getRecord('sudoku'), []);
  useGameInput((input, key) => {
    // The rest of a burst after a pick belongs to the board, which takes over on the next render.
    if (picked.current) return;
    if (key.escape || input === 'q') return onExit();
    if (key.upArrow || input === 'k' || input === 'w') setIdx((idxRef.current + 3) % 4);
    if (key.downArrow || input === 's' || input === 'j') setIdx((idxRef.current + 1) % 4);
    const n = Number(input);
    if (n >= 1 && n <= 4) return pick(DIFFICULTIES[n - 1]!.id);
    if (key.return || input === ' ') pick(DIFFICULTIES[idxRef.current]!.id);
  });
  const stars = ['#7FD88F', '#FFCB6B', '#FF9F43', '#FF6B7A'];
  const inner = area.rows - 3;
  const roomy = inner >= 24;
  const cardW = Math.min(60, area.columns - 8);
  return (
    <GameFrame
      title="Sudoku"
      icon="#"
      accent={ACCENT}
      right={overall.plays ? <Stat label="Solved" value={overall.plays} color={ACCENT} /> : undefined}
      hints={[
        { key: '↑↓', label: 'choose' },
        { key: 'enter', label: 'start' },
        { key: 'q', label: 'back' },
      ]}
    >
      <Box flexDirection="column" alignItems="center">
        {roomy ? (
          <Headline text="SUDOKU" color={ACCENT} to="#6FB3E8" maxWidth={area.columns - 8} shine={(f * 2) % 50 - 10} />
        ) : (
          <GradientText text="S U D O K U" from={ACCENT} to="#6FB3E8" />
        )}
        <Box marginTop={roomy ? 1 : 0}>
          <Text color={colors.soft}>Every puzzle has exactly one solution.</Text>
        </Box>
        <Box flexDirection="column" marginTop={1} width={cardW}>
          {DIFFICULTIES.map((d, i) => {
            const sel = i === idx;
            const best = bests[i]!.best;
            const line1 = (
              <Text wrap="truncate" backgroundColor={!roomy && sel ? colors.surfaceHi : undefined}>
                <Text color={sel ? stars[i] : colors.faint} bold>{sel ? (f % 6 < 3 ? '▶ ' : '▷ ') : '  '}</Text>
                <Text color={colors.dim}>{i + 1} </Text>
                <Text color={sel ? stars[i] : colors.text} bold>
                  {d.label.padEnd(8)}
                </Text>
                <Text color={stars[i]}>{'●'.repeat(i + 1)}</Text>
                <Text color={colors.faint}>{'●'.repeat(3 - i)}</Text>
                <Text color={colors.soft}>{`  ${String(d.clues).padStart(2)} clues `}</Text>
                <Meter value={d.clues} max={81} width={10} from={sel ? stars[i]! : colors.cyan} to={sel ? tint(stars[i]!, 0.35) : colors.info} />
                <Text color={best === undefined ? colors.dim : colors.gold} bold={best !== undefined}>{`  best ${fmtSecs(best)}`}</Text>
              </Text>
            );
            const dc = stars[i]!;
            return roomy ? (
              <Box
                key={d.id}
                flexDirection="column"
                borderStyle={sel ? 'bold' : 'round'}
                borderColor={sel ? dc : colors.faint}
                paddingX={1}
              >
                {line1}
                <Text color={sel ? dc : colors.dim}>{`    ${d.blurb}`}</Text>
              </Box>
            ) : (
              <Box key={d.id}>{line1}</Box>
            );
          })}
        </Box>
        {!roomy && <Text color={colors.soft}>{DIFFICULTIES[idx]!.blurb}</Text>}
      </Box>
    </GameFrame>
  );
}

// ---------------------------------------------------------------- game

function Sudoku({ onExit }: GameProps) {
  const area = useGameArea();
  const frame = useFrame(120);
  const [phase, setPhase] = useState<Phase>('menu');
  const [g, setG] = useState<Game>(() => newGame('easy'));
  const [cursor, setCursor] = useState(40);
  const [notesMode, setNotesMode] = useState(false);
  const [ms, setMs] = useState(0);
  const [anim, setAnim] = useState(0);
  const [msg, setMsg] = useState('');
  const [flashes, setFlashes] = useState<Flash[]>([]);
  const [result, setResult] = useState<{ time: number; best: boolean; prev?: number } | null>(null);

  // Keys can arrive faster than React re-renders (key repeat, →→5 in one burst). Everything the
  // input handler reads comes from this live copy, which each update below keeps in step.
  const live = useRef({ phase, g, cursor, notesMode, ms });
  live.current = { phase, g, cursor, notesMode, ms };
  const setGame = (ng: Game) => {
    live.current.g = ng;
    setG(ng);
  };
  const moveCursor = (i: number) => {
    live.current.cursor = i;
    setCursor(i);
  };
  const goPhase = (p: Phase) => {
    live.current.phase = p;
    setPhase(p);
  };

  useGameLoop(
    (dt) => {
      if (phase === 'play') setMs((m) => m + dt);
      else setAnim((a) => a + 1);
    },
    phase === 'play' ? 4 : 15,
    phase !== 'menu',
  );

  function start(d: Difficulty) {
    const ng = newGame(d);
    setGame(ng);
    // Start on the first empty cell near the centre.
    moveCursor(ng.values[40] ? ng.values.findIndex((v) => !v) : 40);
    live.current.notesMode = false;
    setNotesMode(false);
    live.current.ms = 0;
    setMs(0);
    setAnim(0);
    setMsg('');
    setResult(null);
    setFlashes([]);
    goPhase('play');
  }

  function commit(ng: Game) {
    const { g, cursor, ms } = live.current;
    setGame(ng);
    const now = Date.now();
    const fresh: Flash[] = [];
    const names: string[] = [];
    UNITS.forEach((u, k) => {
      if (unitDone(ng.values, ng.solution, u.cells) && !unitDone(g.values, g.solution, u.cells)) {
        fresh.push({ cells: u.cells, at: now, origin: cursor, color: u.name.startsWith('Box') ? colors.cyan : colors.gold });
        names.push(u.name);
      }
    });
    for (let d = 1; d <= 9; d++) {
      const cells = ng.solution.flatMap((v, i) => (v === d ? [i] : []));
      if (unitDone(ng.values, ng.solution, cells) && !unitDone(g.values, g.solution, cells)) {
        fresh.push({ cells, at: now, origin: cursor, color: colors.pink });
        names.push(`All ${d}s`);
      }
    }
    if (fresh.length) setFlashes((flashes) => [...flashes.filter((f) => now - f.at < FLASH_MS + 600), ...fresh]);
    if (isComplete(ng.values)) {
      const secs = Math.max(1, Math.round(ms / 1000));
      const prev = getRecord(`sudoku-${ng.difficulty}`).best;
      recordScore('sudoku', secs, true);
      const best = recordScore(`sudoku-${ng.difficulty}`, secs, true);
      setResult({ time: secs, best, prev });
      setAnim(0);
      goPhase('won');
    } else if (!ng.values.includes(0)) setMsg('Every cell is filled, but something is off.');
    else setMsg(names.length ? `${names.slice(0, 2).join(' + ')} done!` : '');
  }

  function fill(d: number) {
    const { g, cursor, notesMode } = live.current;
    const i = cursor;
    if (g.locked[i]) return setMsg('That cell is locked.');
    if (notesMode) {
      if (g.values[i]) return;
      const ng = { ...g, history: [...g.history.slice(-199), snapshot(g)], notes: g.notes.slice() };
      ng.notes[i] = ng.notes[i]! ^ (1 << d);
      return setGame(ng);
    }
    const values = g.values.slice();
    const notes = g.notes.slice();
    let mistakes = g.mistakes;
    if (values[i] === d) values[i] = 0;
    else {
      values[i] = d;
      notes[i] = 0;
      for (const p of PEERS[i]!) notes[p] = notes[p]! & ~(1 << d);
      if (d !== g.solution[i]) mistakes++;
    }
    commit({ ...g, values, notes, mistakes, history: [...g.history.slice(-199), snapshot(g)] });
  }

  function clear() {
    const { g, cursor } = live.current;
    const i = cursor;
    if (g.locked[i]) return;
    if (!g.values[i] && !g.notes[i]) return;
    const values = g.values.slice();
    const notes = g.notes.slice();
    values[i] = 0;
    notes[i] = 0;
    setGame({ ...g, values, notes, history: [...g.history.slice(-199), snapshot(g)] });
    setMsg('');
  }

  function hint() {
    const { g, cursor } = live.current;
    let i = cursor;
    if (g.locked[i] || g.values[i] === g.solution[i]) {
      const open = g.values.map((v, k) => (v !== g.solution[k] ? k : -1)).filter((k) => k >= 0);
      if (!open.length) return;
      i = open[Math.floor(Math.random() * open.length)]!;
    }
    const d = g.solution[i]!;
    const values = g.values.slice();
    const notes = g.notes.slice();
    const locked = g.locked.slice();
    values[i] = d;
    notes[i] = 0;
    locked[i] = true;
    for (const p of PEERS[i]!) notes[p] = notes[p]! & ~(1 << d);
    moveCursor(i);
    commit({ ...g, values, notes, locked, hints: g.hints + 1, history: [...g.history.slice(-199), snapshot(g)] });
  }

  function undo() {
    const { g } = live.current;
    const h = g.history[g.history.length - 1];
    if (!h) return setMsg('Nothing to undo.');
    setGame({ ...g, values: h.values, notes: h.notes, history: g.history.slice(0, -1) });
    setMsg('');
  }

  useGameInput((input, key) => {
    const { phase, g, cursor } = live.current;
    if (phase === 'menu') return; // left for the menu: it takes the keys from its next render on
    if (phase === 'won') {
      if (input === 'r' || key.return || input === ' ') start(g.difficulty);
      if (input === 'q' || key.escape) goPhase('menu');
      return;
    }
    if (input === 'q' || key.escape) return goPhase('menu');
    const r = row(cursor);
    const c = col(cursor);
    if (key.upArrow || input === 'w' || input === 'k') moveCursor(((r + 8) % 9) * 9 + c);
    else if (key.downArrow || input === 's' || input === 'j') moveCursor(((r + 1) % 9) * 9 + c);
    else if (key.leftArrow || input === 'a') moveCursor(r * 9 + ((c + 8) % 9));
    else if (key.rightArrow || input === 'd' || input === 'l') moveCursor(r * 9 + ((c + 1) % 9));
    // One character only: digits typed faster than a read can arrive together ("12"), and '12' sorts
    // between '1' and '9'.
    else if (input.length === 1 && input >= '1' && input <= '9') fill(Number(input));
    else if (input === 'n') {
      live.current.notesMode = !live.current.notesMode;
      setNotesMode(live.current.notesMode);
    }
    else if (input === 'x' || input === '0' || key.backspace || key.delete) clear();
    else if (input === 'h') hint();
    else if (input === 'u') undo();
  }, phase !== 'menu');

  const bad = useMemo(() => conflicts(g.values), [g.values]);

  if (phase === 'menu') return <Menu onPick={start} onExit={onExit} />;

  const L = pickLayout(area.columns, area.rows, phase === 'won' ? 40 : PANEL_W);
  const wonAlone = phase === 'won' && !L.panel;
  const celebrate = phase === 'won' ? anim : null;
  const fl = flashMap(flashes, Date.now());
  const buf = L.big ? renderBig(L, g, cursor, bad, celebrate, frame, fl) : renderSmall(L, g, cursor, bad, celebrate, fl);
  const info = DIFFICULTIES.find((d) => d.id === g.difficulty)!;
  const left = remaining(g.values);
  const bestPrev = getRecord(`sudoku-${g.difficulty}`).best;
  const curNotes = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((d) => g.notes[cursor]! & (1 << d));
  const curV = g.values[cursor]!;
  const filled = g.values.filter((v) => v > 0).length;
  const diffColor = { easy: '#7FD88F', medium: '#FFCB6B', hard: '#FF9F43', expert: '#FF6B7A' }[g.difficulty];
  const roomyPanel = area.rows >= 30;

  const chip = (d: number) => {
    const n = left[d]!;
    const done = n === 0;
    const over = n < 0;
    const hot = curV === d || curNotes.includes(d);
    const bg = done ? colors.surface : over ? '#5A2A2E' : hot ? '#6B5230' : colors.surface2;
    return (
      <Text key={d} backgroundColor={bg}>
        <Text color={done ? colors.faint : over ? colors.danger : hot ? colors.gold : colors.cream} bold>{` ${d} `}</Text>
        <Text color={done ? colors.success : over ? colors.danger : colors.soft}>{done ? '✓ ' : over ? '! ' : `×${n}`.padEnd(2) }</Text>
        <Text> </Text>
      </Text>
    );
  };

  const panel =
    phase === 'won' && result ? (
      <ResultPanel
        maxWidth={wonAlone ? undefined : area.columns - 4 - (L.big ? L.cw * 9 + 2 : 37) - 3 - 2}
        title={result.best ? 'NEW BEST!' : 'SOLVED!'}
        color={result.best ? colors.warning : colors.success}
        lines={[
          <Text key="t" color={colors.cream} bold>
            {`${info.label} in ${fmtTime(result.time * 1000)}`}
          </Text>,
          <Text key="b" color={colors.soft}>
            {`Best ${fmtSecs(bestPrev)}`}
          </Text>,
          <Text key="m" color={colors.soft}>
            {`${g.mistakes} mistake${g.mistakes === 1 ? '' : 's'} · ${g.hints} hint${g.hints === 1 ? '' : 's'}`}
          </Text>,
        ]}
        hints={[
          { key: 'r', label: 'new' },
          { key: 'q', label: 'menu' },
        ]}
      />
    ) : L.panel ? (
      <Box flexDirection="column" width={PANEL_W}>
        <Text>
          <Pill bg={diffColor!}>{info.label.toUpperCase()}</Pill>
          <Text color={colors.soft}>{`  ${info.clues} clues`}</Text>
        </Text>
        <Box marginTop={roomyPanel ? 1 : 0} flexDirection="column">
          {roomyPanel && <Text color={colors.dim} bold>TIME</Text>}
          <BlockText text={fmtTime(ms)} from={colors.cream} to={ACCENT} mini />
          <Text color={colors.dim}>{`best ${fmtSecs(bestPrev)}`}</Text>
        </Box>
        <Box marginTop={roomyPanel ? 1 : 0} flexDirection="column">
          <Text>
            <Text color={colors.dim} bold>FILLED </Text>
            <Text color={colors.cream} bold>{`${filled}/81`}</Text>
          </Text>
          <Meter value={filled} max={81} width={PANEL_W - 2} from={ACCENT} to={colors.info} />
        </Box>
        <Box marginTop={roomyPanel ? 1 : 0}>
          <Text>
            <Text color={colors.dim} bold>MISTAKES </Text>
            <Text color={g.mistakes ? colors.danger : colors.success} bold>{g.mistakes}</Text>
            <Text color={colors.dim} bold>{'   HINTS '}</Text>
            <Text color={colors.info} bold>{g.hints}</Text>
          </Text>
        </Box>
        <Box marginTop={roomyPanel ? 1 : 0}>
          {notesMode ? <Pill bg={colors.gold}>✎ NOTES</Pill> : <Pill bg={colors.surfaceHi} color={colors.cream}>✓ FILL</Pill>}
          <Text color={colors.dim}>{'  n to toggle'}</Text>
        </Box>
        <Box marginTop={roomyPanel ? 1 : 0} flexDirection="column">
          {roomyPanel && <Text color={colors.dim} bold>PAD · LEFT TO PLACE</Text>}
          {[0, 1, 2].map((r) => (
            <Text key={r}>{[1, 2, 3].map((c) => chip(r * 3 + c))}</Text>
          ))}
        </Box>
        <Box marginTop={roomyPanel ? 1 : 0}>
          <Text color={msg.endsWith('done!') ? PARTY[Math.floor(frame / 2) % PARTY.length] : colors.warning} bold={msg.endsWith('done!')} wrap="wrap">
            {msg || (notesMode ? '✎ Pick candidates' : curNotes.length ? `Notes: ${curNotes.join(' ')}` : ' ')}
          </Text>
        </Box>
      </Box>
    ) : null;

  return (
    <GameFrame
      title="Sudoku"
      icon="#"
      accent={ACCENT}
      right={
        L.panel ? undefined : (
          <Text>
            <Stat label="Time" value={fmtTime(ms)} color={ACCENT} />
            <Stat label="Mistakes" value={g.mistakes} color={g.mistakes ? colors.danger : colors.success} />
            {notesMode ? <Pill bg={colors.gold}>✎</Pill> : null}
          </Text>
        )
      }
      hints={[
        { key: '←↑↓→', label: 'move' },
        { key: '1-9', label: 'fill' },
        { key: 'n', label: 'notes' },
        { key: 'x', label: 'clear' },
        { key: 'h', label: 'hint' },
        { key: 'u', label: 'undo' },
        { key: 'q', label: 'menu' },
      ]}
    >
      <Box flexDirection="row" alignItems="center">
        {!wonAlone && <Grid cells={buf} />}
        {panel && <Box marginLeft={wonAlone ? 0 : 3}>{panel}</Box>}
      </Box>
    </GameFrame>
  );
}

export const game: GameDef = {
  id: 'sudoku',
  title: 'Sudoku',
  icon: '#',
  color: '#5FC4C4',
  category: 'puzzle',
  tagline: 'Fill the grid, 1 to 9.',
  description:
    'Freshly generated puzzles with a unique solution, in four difficulties. Notes, conflict highlighting and hints.',
  controls: '←↑↓→ move · 1-9 fill · n notes · x clear · h hint · u undo',
  vsClaude: false,
  component: Sudoku,
};
