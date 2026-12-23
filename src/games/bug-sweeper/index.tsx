import { Box, Text } from 'ink';
import React, { useMemo, useRef, useState } from 'react';
import { getRecord, recordScore } from '../../core/scores.js';
import { BlockText, miniLines } from '../../ui/BlockFont.js';
import { GameFrame, GradientText, Headline, KeyHints, Meter, Pill, ResultPanel, Stat } from '../../ui/components.js';
import { Grid, makeBuffer, type Cell } from '../../ui/Grid.js';
import { useFrame, useGameArea, useGameInput, useGameLoop, useInterval } from '../../ui/hooks.js';
import { colors, mix, onColor, pulse, shade, spinnerFrames, tint } from '../../ui/theme.js';
import type { GameDef, GameProps } from '../types.js';
import {
  COVERED,
  DIFFICULTIES,
  FLAGGED,
  REVEALED,
  activate,
  flagCount,
  hasWrongFlag,
  lossOrder,
  neighbors,
  newBoard,
  reveal,
  toggleFlag,
  type Board,
  type DifficultyInfo,
} from './logic.js';

const ACCENT = '#E5707A';
const NUM_COLORS = ['', '#6FB3FF', '#5FD97A', '#FF6B6B', '#C792EA', '#FF9F43', '#5EE0D6', '#FFE066', '#FF8FC8'];
const COVER = ['#4B6F92', '#436789'];
const OPEN_BG = ['#1B1816', '#221E1B'];
const RAINBOW = ['#E5707A', '#F08A3E', '#F2D45C', '#59C46A', '#5FC4C4', '#6FB3E8', '#C48DE0', '#F28FB4'];
const CASCADE_STEP = 45; // ms of delay per tile of distance
const CASCADE_FLASH = 220;

interface Cascade {
  at: number;
  cells: Map<number, number>; // index -> distance rank from the click
}

function fmtTime(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
const fmtSecs = (s?: number) => (s === undefined ? '--:--' : fmtTime(s * 1000));

/** Terminal size a difficulty needs (frame + board + status line). */
function needs(d: DifficultyInfo) {
  return { columns: d.w * 2 + 4, rows: d.h + 1 + 4 + 2 };
}

function fits(d: DifficultyInfo, area: { columns: number; rows: number }) {
  return d.w * 2 + 4 <= area.columns && d.h + 1 + 4 <= area.rows;
}

/** Largest cell scale (1 = 2x1, 2 = 4x2, 3 = 6x3) that fits, preferring room for the side panel and a frame. */
function pickScale(d: DifficultyInfo, area: { columns: number; rows: number }, panelW = 28): { s: number; panel: boolean; border: boolean } {
  const availH = area.rows - 3 - 2; // status row + summary line
  for (const panel of [true, false]) {
    for (const s of [3, 2, 1]) {
      for (const border of [true, false]) {
        const e = border ? 2 : 0;
        if (d.w * 2 * s + e + (panel ? 3 + panelW : 0) <= area.columns - 4 && d.h * s + e <= availH) return { s, panel, border };
      }
    }
  }
  return { s: 1, panel: false, border: false };
}

// ---------------------------------------------------------------- rendering

function renderBoard(
  b: Board,
  cursor: number,
  anim: number,
  shownBugs: Set<number>,
  showCursor: boolean,
  s: number,
  cascade: Cascade | null,
  now: number,
): Cell[][] {
  const cw = 2 * s;
  const chh = s;
  const buf = makeBuffer(b.w * cw, b.h * chh);
  const cursorNbrs = new Set<number>();
  if (showCursor && b.state[cursor] === REVEALED && b.adj[cursor]! > 0) {
    for (const n of neighbors(b, cursor)) if (b.state[n] !== REVEALED) cursorNbrs.add(n);
  }
  const blink = anim % 6 < 3;
  const satisfied = (i: number) => {
    const n = b.adj[i]!;
    return n > 0 && neighbors(b, i).filter((q) => b.state[q] === FLAGGED).length === n;
  };
  const hx = b.hit % b.w;
  const hy = Math.floor(b.hit / b.w);

  const paint = (x0: number, y0: number, bgOf: (dy: number) => string, ch = ' ', fgOf?: (dy: number) => string | undefined) => {
    for (let dy = 0; dy < chh; dy++)
      for (let dx = 0; dx < cw; dx++) buf[y0 + dy]![x0 + dx] = { ch, bg: bgOf(dy), fg: fgOf?.(dy) };
  };
  const glyph = (x0: number, y0: number, text: string, fg: string, bg: (dy: number) => string, bold = true) => {
    if (s >= 3 && /^[1-8]$/.test(text)) {
      const lines = miniLines(text);
      lines.forEach((ln, dy) =>
        [...ln].forEach((c, dx) => {
          if (c !== ' ') buf[y0 + dy]![x0 + 1 + dx] = { ch: c, fg, bg: bg(dy), bold };
        }),
      );
      return;
    }
    const gy = Math.floor((chh - 1) / 2);
    // Symbols may be drawn two cells wide by some fonts: in a 2-column cell put them first so they never spill into the neighbour.
    const gx = cw === 2 && !/^[1-8]$/.test(text) ? 0 : Math.floor(cw / 2);
    buf[y0 + gy]![x0 + gx] = { ch: text, fg, bg: bg(gy), bold };
  };
  const raised = (base: string) => (dy: number) => (chh === 1 ? base : dy === 0 ? tint(base, 0.2) : dy === chh - 1 ? shade(base, 0.3) : base);

  for (let i = 0; i < b.w * b.h; i++) {
    const x = i % b.w;
    const y = Math.floor(i / b.w);
    const par = (x + y) % 2;
    const x0 = x * cw;
    const y0 = y * chh;
    const isCursor = showCursor && i === cursor;
    const st = b.state[i]!;
    // Cascade: freshly revealed tiles appear outward from the click.
    let casc = 0; // 0 none, 1 still covered (waiting), 2 flashing
    let flash = 0;
    const rank = cascade?.cells.get(i);
    if (cascade && rank !== undefined) {
      const age = now - cascade.at - rank * CASCADE_STEP;
      if (age < 0) casc = 1;
      else if (age < CASCADE_FLASH) {
        casc = 2;
        flash = 1 - age / CASCADE_FLASH;
      }
    }
    const coveredLook = (flagged: boolean, bug: boolean) => {
      let base = COVER[par]!;
      if (cursorNbrs.has(i)) base = mix(base, '#F2D45C', 0.3);
      if (isCursor) base = '#E8845A';
      const bgOf = raised(base);
      if (chh === 1) {
        paint(x0, y0, () => shade(base, 0.2), '▀', () => tint(base, 0.22));
        if (flagged) glyph(x0, y0, '⚑', '#FFE066', () => shade(base, 0.1));
        else if (bug) glyph(x0, y0, '✱', '#FFB3B8', () => shade(base, 0.1));
      } else {
        paint(x0, y0, bgOf);
        if (flagged) glyph(x0, y0, '⚑', isCursor ? '#FFF3B0' : '#FFE066', bgOf);
        else if (bug) glyph(x0, y0, '✱', '#FFB3B8', bgOf);
      }
    };

    if (b.status === 'lost' && i === b.hit) {
      const bg = blink ? '#FF5C57' : '#8A2A2A';
      paint(x0, y0, () => bg);
      glyph(x0, y0, '✹', '#FFFFFF', () => bg);
    } else if (b.status === 'lost' && hasWrongFlag(b, i)) {
      paint(x0, y0, () => '#4A2424');
      glyph(x0, y0, '✗', '#FF9F43', () => '#4A2424');
    } else if (b.status === 'lost' && b.bug[i] && st !== FLAGGED) {
      if (shownBugs.has(i)) {
        paint(x0, y0, () => '#3A1F22');
        glyph(x0, y0, '✱', '#FF6B7A', () => '#3A1F22');
      } else coveredLook(false, false);
    } else if (st === REVEALED && casc !== 1) {
      let bg = OPEN_BG[par]!;
      if (flash > 0) bg = mix(bg, '#8FD0FF', 0.55 * flash);
      if (b.status !== 'lost' && satisfied(i)) bg = mix(bg, '#5FD97A', 0.16);
      if (isCursor) bg = '#5E4A38';
      paint(x0, y0, () => bg);
      const n = b.adj[i]!;
      if (n) glyph(x0, y0, String(n), NUM_COLORS[n]!, () => bg);
    } else {
      coveredLook(st === FLAGGED, false);
    }
    // Explosion shockwave on a loss.
    if (b.status === 'lost' && anim < 24) {
      const d = Math.hypot(x - hx, (y - hy) * 2);
      const boost = Math.max(0, 1 - Math.abs(d - anim * 1.6) / 1.8) * (1 - anim / 24);
      if (boost > 0) {
        for (let dy = 0; dy < chh; dy++)
          for (let dx = 0; dx < cw; dx++) {
            const c = buf[y0 + dy]![x0 + dx]!;
            buf[y0 + dy]![x0 + dx] = { ...c, bg: mix(c.bg ?? '#000000', boost > 0.6 ? '#FFE9A8' : '#FF8A3D', boost * 0.85) };
          }
      }
    }
    if (isCursor && cw >= 4) {
      // Cursor brackets on the cell edges.
      for (let dy = 0; dy < chh; dy++) {
        const l = buf[y0 + dy]![x0]!;
        const r = buf[y0 + dy]![x0 + cw - 1]!;
        buf[y0 + dy]![x0] = { ...l, ch: '▌', fg: '#FFF3B0' };
        buf[y0 + dy]![x0 + cw - 1] = { ...r, ch: '▐', fg: '#FFF3B0' };
      }
    }
    if (b.status === 'won') {
      // Rainbow wave across the board.
      const boost = Math.max(0, 1 - Math.abs((anim * 0.9) % (b.w + b.h + 8) - (x + y)) / 3);
      if (boost > 0) {
        const wave = RAINBOW[(x + y) % RAINBOW.length]!;
        for (let dy = 0; dy < chh; dy++)
          for (let dx = 0; dx < cw; dx++) {
            const c = buf[y0 + dy]![x0 + dx]!;
            buf[y0 + dy]![x0 + dx] = { ...c, bg: mix(c.bg ?? '#000000', wave, boost * 0.7) };
          }
        const mid = buf[y0 + Math.floor((chh - 1) / 2)]![x0 + Math.floor(cw / 2)]!;
        if (mid.ch === ' ' && boost > 0.5) buf[y0 + Math.floor((chh - 1) / 2)]![x0 + Math.floor(cw / 2)] = { ...mid, ch: '✦', fg: '#FFFFFF' };
      }
    }
  }
  return buf;
}

// ---------------------------------------------------------------- menu

function Menu({ onPick, onExit }: { onPick: (d: DifficultyInfo) => void; onExit: () => void }) {
  const area = useGameArea();
  const f = useFrame(120);
  const [idx, setIdxState] = useState(0);
  // Keys can arrive faster than React re-renders (↓↓⏎ in one burst): read the live choice from a ref.
  const idxRef = useRef(idx);
  const setIdx = (i: number) => {
    idxRef.current = i;
    setIdxState(i);
  };
  const picked = useRef(false);
  const bests = useMemo(() => DIFFICULTIES.map((d) => getRecord(`bug-sweeper-${d.id}`)), []);
  const total = useMemo(() => getRecord('bug-sweeper'), []);
  const ok = DIFFICULTIES.map((d) => fits(d, area));
  const pick = (i: number) => {
    if (!ok[i]) return;
    picked.current = true;
    onPick(DIFFICULTIES[i]!);
  };
  useGameInput((input, key) => {
    // The rest of a burst after a pick belongs to the board, which takes over on the next render.
    if (picked.current) return;
    if (key.escape || input === 'q') return onExit();
    if (key.upArrow || input === 'k' || input === 'w') setIdx((idxRef.current + 2) % 3);
    if (key.downArrow || input === 'j' || input === 's') setIdx((idxRef.current + 1) % 3);
    const n = Number(input);
    if (n >= 1 && n <= 3) return pick(n - 1);
    if (key.return || input === ' ') pick(idxRef.current);
  });
  const inner = area.rows - 3 - 1;
  const roomy = inner >= 27;
  const cardW = Math.min(60, area.columns - 8);
  const pipColors = [colors.success, colors.warning, colors.danger];
  return (
    <GameFrame
      title="Bug Sweeper"
      icon="✱"
      accent={ACCENT}
      right={total.plays ? <Stat label="Cleared" value={total.plays} color={ACCENT} /> : undefined}
      hints={[
        { key: '↑↓', label: 'choose' },
        { key: 'enter', label: 'start' },
        { key: 'q', label: 'back' },
      ]}
    >
      <Box flexDirection="column" alignItems="center">
        {roomy ? (
          <Headline text="BUG SWEEPER" color={ACCENT} to={colors.gold} maxWidth={area.columns - 8} shine={(f * 2) % 70 - 10} />
        ) : (
          <GradientText text="✱ B U G   S W E E P E R ✱" from={ACCENT} to={colors.warning} />
        )}
        <Box marginTop={roomy ? 1 : 0}>
          <Text color={colors.soft}>Numbers count the bugs next to a tile. Don&apos;t step on one.</Text>
        </Box>
        <Box flexDirection="column" marginTop={1} width={cardW}>
          {DIFFICULTIES.map((d, i) => {
            const sel = i === idx;
            const best = bests[i]!.best;
            const need = needs(d);
            const dens = d.bugs / (d.w * d.h);
            const bw = Math.max(6, Math.min(12, cardW - 52));
            const line1 = (
              <Text wrap="truncate">
                <Text color={sel ? pipColors[i] : colors.faint} bold>{sel ? (f % 6 < 3 ? '▶ ' : '▷ ') : '  '}</Text>
                <Text color={colors.dim}>{i + 1} </Text>
                <Text color={!ok[i] ? colors.faint : sel ? pipColors[i] : colors.text} bold>
                  {d.label.padEnd(13)}
                </Text>
                <Text color={pipColors[i]}>{'●'.repeat(i + 1)}</Text>
                <Text color={colors.faint}>{'●'.repeat(2 - i)}</Text>
                <Text color={ok[i] ? colors.soft : colors.faint}>{`  ${d.w}×${d.h}  `}</Text>
                <Text color={ok[i] ? ACCENT : colors.faint} bold>{`${String(d.bugs).padStart(2)} ✱ `}</Text>
                <Meter value={dens * 100} max={25} width={bw} from={colors.warning} to={colors.danger} />
              </Text>
            );
            const detail = ok[i] ? (
              <Text wrap="truncate">
                <Text color={sel ? colors.soft : colors.dim}>{`  ${d.blurb}`.padEnd(30)}</Text>
                <Text color={best === undefined ? colors.dim : colors.gold} bold={best !== undefined}>{`best ${fmtSecs(best)}`}</Text>
              </Text>
            ) : (
              <Text color={colors.danger}>{`  needs a ${need.columns}×${need.rows} terminal`}</Text>
            );
            const pc = pipColors[i]!;
            return roomy ? (
              <Box
                key={d.id}
                flexDirection="column"
                borderStyle={sel ? 'bold' : 'round'}
                borderColor={sel ? (ok[i] ? pc : colors.danger) : colors.faint}
                paddingX={1}
              >
                {line1}
                {detail}
              </Box>
            ) : (
              <Box key={d.id} flexDirection="column">
                <Text backgroundColor={sel ? colors.surfaceHi : undefined} wrap="truncate">
                  {line1}
                </Text>
              </Box>
            );
          })}
        </Box>
        {!roomy && (
          <Text color={colors.soft}>{DIFFICULTIES[idx]!.blurb}</Text>
        )}
      </Box>
    </GameFrame>
  );
}

// ---------------------------------------------------------------- game

function BugSweeper({ onExit }: GameProps) {
  const area = useGameArea();
  const [diff, setDiff] = useState<DifficultyInfo | null>(null);
  const [board, setBoard] = useState<Board>(() => newBoard(9, 9, 10));
  const [cursor, setCursor] = useState(0);
  const [ms, setMs] = useState(0);
  const [anim, setAnim] = useState(0);
  const [result, setResult] = useState<{ time: number; best: boolean; prev?: number } | null>(null);
  const [cascade, setCascade] = useState<Cascade | null>(null);
  const [, setTick] = useState(0);
  const cascading = !!cascade && Date.now() - cascade.at < cascade.cells.size * 0 + (Math.max(0, ...cascade.cells.values()) * CASCADE_STEP + CASCADE_FLASH + 100);
  useInterval(() => setTick((t) => t + 1), cascading ? 40 : null);

  const animating = !!diff && (board.status === 'lost' || board.status === 'won');
  useGameLoop(
    (dt) => {
      if (board.status === 'playing') setMs((m) => m + dt);
      else setAnim((a) => a + 1);
    },
    board.status === 'playing' ? 4 : 20,
    !!diff && (board.status === 'playing' || animating),
  );

  // Keys can arrive faster than React re-renders (key repeat, →→⏎ in one burst). The input handler
  // works from this live copy of the state it reads, which each update below keeps in step.
  const live = useRef({ diff, board, cursor, ms });
  live.current = { diff, board, cursor, ms };
  const moveCursor = (i: number) => {
    live.current.cursor = i;
    setCursor(i);
  };
  const setDifficulty = (d: DifficultyInfo | null) => {
    live.current.diff = d;
    setDiff(d);
  };

  function start(d: DifficultyInfo) {
    const nb = newBoard(d.w, d.h, d.bugs);
    setDifficulty(d);
    live.current.board = nb;
    setBoard(nb);
    moveCursor(Math.floor(d.h / 2) * d.w + Math.floor(d.w / 2));
    live.current.ms = 0;
    setMs(0);
    setAnim(0);
    setResult(null);
    setCascade(null);
  }

  function apply(nb: Board, from: number) {
    const { board, diff, ms } = live.current;
    if (nb === board) return;
    // Newly revealed tiles, ranked by distance from where the player acted.
    if (diff && nb.opened > board.opened + 1) {
      const fx = from % nb.w;
      const fy = Math.floor(from / nb.w);
      const fresh: number[] = [];
      for (let i = 0; i < nb.state.length; i++) if (nb.state[i] === REVEALED && board.state[i] !== REVEALED) fresh.push(i);
      const dist = (i: number) => Math.max(Math.abs((i % nb.w) - fx), Math.abs(Math.floor(i / nb.w) - fy));
      setCascade({ at: Date.now(), cells: new Map(fresh.map((i) => [i, Math.min(14, dist(i))])) });
    }
    live.current.board = nb;
    setBoard(nb);
    if (nb.status === 'won' && diff) {
      const secs = Math.max(1, Math.round(ms / 1000));
      const prev = getRecord(`bug-sweeper-${diff.id}`).best;
      recordScore('bug-sweeper', secs, true);
      const best = recordScore(`bug-sweeper-${diff.id}`, secs, true);
      setResult({ time: secs, best, prev });
      setAnim(0);
    } else if (nb.status === 'lost') setAnim(0);
  }

  useGameInput((input, key) => {
    const { diff, board, cursor } = live.current;
    if (!diff) return; // back on the menu: it takes the keys from its next render on
    if (input === 'q' || key.escape) return setDifficulty(null);
    if (input === 'r') return start(diff);
    const over = board.status === 'won' || board.status === 'lost';
    if (over) {
      if (key.return) start(diff);
      return;
    }
    const x = cursor % diff.w;
    const y = Math.floor(cursor / diff.w);
    if (key.upArrow || input === 'w' || input === 'k') moveCursor(Math.max(0, y - 1) * diff.w + x);
    else if (key.downArrow || input === 's' || input === 'j') moveCursor(Math.min(diff.h - 1, y + 1) * diff.w + x);
    else if (key.leftArrow || input === 'a' || input === 'h') moveCursor(y * diff.w + Math.max(0, x - 1));
    else if (key.rightArrow || input === 'd' || input === 'l') moveCursor(y * diff.w + Math.min(diff.w - 1, x + 1));
    else if (input === ' ' || key.return) apply(activate(board, cursor), cursor);
    else if (input === 'f') apply(toggleFlag(board, cursor), cursor);
  }, !!diff);

  const order = useMemo(() => (board.status === 'lost' ? lossOrder(board) : []), [board]);

  if (!diff) return <Menu onPick={start} onExit={onExit} />;

  // Bugs revealed so far in the loss animation (about 1.6s in total).
  const perTick = Math.max(1, Math.ceil(order.length / 28));
  const shownCount = board.status === 'lost' ? Math.max(0, anim - 4) * perTick : 0;
  const shownBugs = new Set(order.slice(0, shownCount));
  const lossDone = board.status === 'lost' && shownCount >= order.length;

  const { s: scale, panel: roomForPanel, border: bordered } = pickScale(diff, area, board.status === 'won' ? 46 : 28);
  const buf = renderBoard(board, cursor, anim, shownBugs, board.status === 'ready' || board.status === 'playing', scale, cascade, Date.now());
  const left = diff.bugs - flagCount(board);
  const progress = board.opened / (board.w * board.h - board.bugCount);
  const best = getRecord(`bug-sweeper-${diff.id}`).best;
  const spin = spinnerFrames[Math.floor(ms / 250) % spinnerFrames.length]!;

  let mood: { text: string; color: string };
  if (board.status === 'won') mood = { text: '✻ All bugs squashed! Ship it.', color: colors.success };
  else if (board.status === 'lost') mood = { text: '✹ Segfault! Production is down.', color: colors.danger };
  else if (board.status === 'ready') mood = { text: '✻ Pick a tile to start debugging', color: colors.claudeLight };
  else if (progress < 0.35) mood = { text: `${spin} Reading the stack trace…`, color: colors.claude };
  else if (progress < 0.75) mood = { text: `${spin} Closing in on them…`, color: colors.warning };
  else mood = { text: `${spin} Almost clean. Careful now…`, color: colors.success };

  const over = board.status === 'won' || board.status === 'lost';
  const showResult = over && (board.status === 'won' || lossDone);
  const pf = Math.floor(Date.now() / 120);

  let summary = '';
  if (board.status === 'won' && result)
    summary = `${result.best ? 'New best! ' : ''}${fmtTime(result.time * 1000)} · r new game · q menu`;
  else if (showResult) summary = `${board.w * board.h - board.bugCount - board.opened} tiles left · r try again · q menu`;

  const tight = area.rows < 26;
  const panel = roomForPanel ? (
    showResult && board.status === 'won' ? (
      <ResultPanel
        maxWidth={44}
        title={result?.best ? 'NEW BEST!' : 'CLEAN!'}
        color={result?.best ? colors.warning : colors.success}
        lines={[
          <Text key="t" color={colors.cream} bold>{`${diff.label} cleared in ${fmtTime((result?.time ?? 0) * 1000)}`}</Text>,
          <Text key="b" color={colors.soft}>{`Best ${fmtSecs(best)}`}</Text>,
          <Text key="m" color={colors.success}>All bugs squashed. Ship it.</Text>,
        ]}
        hints={[
          { key: 'r', label: 'again' },
          { key: 'q', label: 'menu' },
        ]}
      />
    ) : showResult ? (
      <Box flexDirection="column" width={28}>
        <Text>
          <Text backgroundColor={pf % 2 ? colors.danger : '#8A2A2A'} color={colors.cream} bold>{' SEGFAULT '}</Text>
        </Text>
        <Box marginTop={1}>
          <Headline text="BUG HIT" color={pf % 4 < 2 ? colors.danger : '#FF9F7A'} to="#8A2A2A" maxWidth={28} />
        </Box>
        <Box marginTop={1} flexDirection="column">
          <Text color={colors.soft}>{`Survived ${fmtTime(ms)}`}</Text>
          <Text color={colors.soft}>{`${Math.round(progress * 100)}% of the code cleared`}</Text>
          <Meter value={progress * 24} max={24} width={26} from={colors.danger} to={colors.warning} />
          <Text color={colors.dim}>{`${board.w * board.h - board.bugCount - board.opened} tiles left`}</Text>
        </Box>
        <Box marginTop={1}>
          <KeyHints hints={[{ key: 'r', label: 'again' }, { key: 'q', label: 'menu' }]} />
        </Box>
      </Box>
    ) : (
      <Box flexDirection="column" width={28}>
        <Text>
          <Pill bg={diff.id === 'beginner' ? colors.success : diff.id === 'intermediate' ? colors.warning : colors.danger}>{diff.label.toUpperCase()}</Pill>
          <Text color={colors.soft}>{`  ${diff.w}×${diff.h}`}</Text>
        </Text>
        <Box marginTop={tight ? 0 : 1} flexDirection="column">
          <Text color={colors.dim} bold>BUGS LEFT</Text>
          <BlockText text={String(Math.max(0, left))} from={left < 0 ? colors.danger : '#FF8A93'} to={left < 0 ? colors.danger : colors.warning} mini />
        </Box>
        <Box marginTop={tight ? 0 : 1} flexDirection="column">
          <Text color={colors.dim} bold>TIME</Text>
          <BlockText text={fmtTime(ms)} from={colors.cream} to={colors.claudeLight} mini />
        </Box>
        <Box marginTop={tight ? 0 : 1} flexDirection="column">
          <Text>
            <Text color={colors.dim} bold>CLEARED </Text>
            <Text color={colors.cream} bold>{`${Math.round(progress * 100)}%`}</Text>
            <Text color={colors.dim}>{`   best ${fmtSecs(best)}`}</Text>
          </Text>
          <Meter value={progress * 24} max={24} width={26} from={colors.info} to={colors.success} />
        </Box>
        <Box marginTop={tight ? 0 : 1} flexDirection="column">
          {!tight && <Text>
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
              <Text key={n} backgroundColor={OPEN_BG[1]} color={NUM_COLORS[n]} bold>
                {` ${n}`}
              </Text>
            ))}
          </Text>}
          <Text color={colors.soft}>
            <Text color="#FFE066" bold>⚑</Text> flag  <Text color="#FF6B7A" bold>✱</Text> bug  <Text color="#FF9F43" bold>✗</Text> wrong
          </Text>
        </Box>
        {area.rows >= 30 && (
          <Box marginTop={tight ? 0 : 1}>
            <Text color={colors.dim} wrap="wrap">
              Space on a number with enough flags opens its neighbours.
            </Text>
          </Box>
        )}
      </Box>
    )
  ) : null;

  const flagPulse = left < 0 ? colors.danger : colors.cream;
  return (
    <GameFrame
      title="Bug Sweeper"
      icon="✱"
      accent={ACCENT}
      left={<Text color={mood.color} bold wrap="truncate">{mood.text}</Text>}
      right={
        roomForPanel ? undefined : (
          <Text>
            <Stat label="Bugs" value={left} color={left < 0 ? colors.danger : '#FF8A93'} />
            <Stat label="Time" value={fmtTime(ms)} color={flagPulse} />
          </Text>
        )
      }
      hints={[
        { key: '←↑↓→', label: 'move' },
        { key: 'space', label: 'reveal/chord' },
        { key: 'f', label: 'flag' },
        { key: 'r', label: 'new' },
        { key: 'q', label: 'menu' },
      ]}
    >
      <Box flexDirection="column" alignItems="center">
        <Box flexDirection="row" alignItems="center">
          {bordered ? (
            <Box borderStyle="round" borderColor={board.status === 'lost' ? (pf % 2 ? colors.danger : '#8A2A2A') : shade(ACCENT, 0.4)}>
              <Grid cells={buf} />
            </Box>
          ) : (
            <Grid cells={buf} />
          )}
          {panel && <Box marginLeft={3}>{panel}</Box>}
        </Box>
        {summary && !roomForPanel ? <Text color={colors.soft} wrap="truncate">{summary}</Text> : null}
      </Box>
    </GameFrame>
  );
}

export const game: GameDef = {
  id: 'bug-sweeper',
  title: 'Bug Sweeper',
  icon: '✱',
  color: '#E5707A',
  category: 'puzzle',
  tagline: 'Find every bug without touching one.',
  description:
    'Numbers tell you how many bugs hide next to each tile. Flag them all and clear the codebase. Your first click is always safe.',
  controls: '←↑↓→ move · space reveal/chord · f flag · r new game',
  vsClaude: false,
  component: BugSweeper,
};
