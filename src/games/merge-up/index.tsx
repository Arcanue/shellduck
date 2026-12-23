import { Box, Text } from 'ink';
import React, { useRef, useState } from 'react';
import { getRecord, recordScore } from '../../core/scores.js';
import { BlockText } from '../../ui/BlockFont.js';
import { GameFrame, Meter, Pill, ResultPanel, Stat } from '../../ui/components.js';
import { useFrame, useGameArea, useGameInput } from '../../ui/hooks.js';
import { colors } from '../../ui/theme.js';
import type { GameDef, GameProps } from '../types.js';
import { SIZE, WIN_TILE, emptyBoard, hasMoves, isWon, maxTile, move, spawn, type Board, type Dir } from './logic.js';
import { PixelGrid } from './PixelGrid.js';
import { SLIDE_MS, drawBoard, geometry, hex, thumbnail, tileHex, tileStyle, tracksFor, type Anim } from './render.js';

type Phase = 'play' | 'won' | 'over';

interface Callout {
  text: string;
  color: string;
  at: number;
}

interface G {
  board: Board;
  score: number;
  best: number;
  phase: Phase;
  undo: { board: Board; score: number; moves: number } | null;
  moves: number;
  continued: boolean;
  anim: Anim;
  pop: { value: number; at: number; combo: number } | null;
  recorded: boolean;
  newBest: boolean;
  /** Title card over the board until the first slide. */
  intro: boolean;
  merges: number;
  bestCombo: number;
  callout: Callout | null;
}

const POPUP_MS = 1100;
const CALLOUT_MS = 1800;
const PANEL_W = 28;
const LADDER = [2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048];

const noAnim = (): Anim => ({ at: 0, tracks: [], merged: [], spawns: [], big: -1 });

function startingState(best: number): G {
  let board = emptyBoard();
  const spawns: number[] = [];
  for (let i = 0; i < 2; i++) {
    const s = spawn(board)!;
    board = s.board;
    spawns.push(s.cell[0] * SIZE + s.cell[1]);
  }
  return {
    board,
    score: 0,
    best,
    phase: 'play',
    undo: null,
    moves: 0,
    continued: false,
    anim: { ...noAnim(), at: Date.now(), spawns },
    pop: null,
    recorded: false,
    newBest: false,
    intro: true,
    merges: 0,
    bestCombo: 0,
    callout: null,
  };
}

/** Where a board with this state should be: won (not yet continued), out of moves, or playing. */
const phaseFor = (b: Board, continued: boolean): Phase => (isWon(b) && !continued ? 'won' : hasMoves(b) ? 'play' : 'over');

const COMBO_WORDS = ['', '', 'DOUBLE MERGE', 'TRIPLE MERGE', 'QUAD MERGE'];

function MergeUp({ onExit }: GameProps) {
  const area = useGameArea();
  const [g, setG] = useState<G>(() => startingState(getRecord(game.id).best ?? 0));
  const now = Date.now();
  const animAge = now - g.anim.at;
  const busy = g.intro || animAge < SLIDE_MS + 600 || (g.pop !== null && now - g.pop.at < POPUP_MS);
  useFrame(busy ? 33 : 90); // fast while tiles move, slower for the ambient shimmer
  // React in development mode records a performance.measure per render and Node keeps them all;
  // the board redraws continuously, so drop them now and then to keep long sessions small.
  const renders = useRef(0);
  if (++renders.current % 60 === 0) {
    performance.clearMeasures();
    performance.clearMarks();
  }
  // Keys can arrive faster than React re-renders, so the handler reads the latest state from here.
  const gRef = useRef(g);
  const commit = (next: G) => {
    gRef.current = next;
    setG(next);
  };

  /** Record the score of a finished run once (only if it scored). */
  function endRun(cur: G): G {
    if (cur.recorded || cur.score === 0) return cur;
    const prev = getRecord(game.id).best ?? 0;
    recordScore(game.id, cur.score);
    return { ...cur, recorded: true, newBest: cur.score > prev, best: Math.max(cur.best, cur.score) };
  }

  function doMove(dir: Dir) {
    const cur = gRef.current;
    if (cur.phase !== 'play') return;
    const res = move(cur.board, dir);
    if (!res.changed) return;
    const sp = spawn(res.board);
    const nb = sp ? sp.board : res.board;
    const t = Date.now();
    const combo = res.merged.length;
    const oldTop = maxTile(cur.board);
    const newTop = maxTile(res.board);
    const bigNew = newTop > oldTop && newTop >= 64;
    let callout = cur.callout;
    if (bigNew) callout = { text: `NEW TILE ${newTop}`, color: hex(tileStyle(newTop).base), at: t };
    else if (combo >= 2) callout = { text: COMBO_WORDS[Math.min(4, combo)]!, color: colors.ember, at: t };
    else if (!cur.newBest && cur.best > 0 && cur.score <= cur.best && cur.score + res.gained > cur.best)
      callout = { text: 'NEW RECORD PACE', color: colors.gold, at: t };
    let next: G = {
      ...cur,
      board: nb,
      score: cur.score + res.gained,
      undo: { board: cur.board, score: cur.score, moves: cur.moves },
      moves: cur.moves + 1,
      anim: {
        at: t,
        tracks: tracksFor(cur.board, dir),
        merged: res.merged.map(([r, c]) => r * SIZE + c),
        spawns: sp ? [sp.cell[0] * SIZE + sp.cell[1]] : [],
        big: bigNew ? tileStyle(newTop).base : -1,
      },
      pop: res.gained ? { value: res.gained, at: t, combo } : cur.pop,
      phase: phaseFor(nb, cur.continued),
      intro: false,
      merges: cur.merges + combo,
      bestCombo: Math.max(cur.bestCombo, combo),
      callout,
    };
    if (next.phase === 'over') next = endRun(next);
    commit(next);
  }

  function undoMove() {
    const cur = gRef.current;
    if (!cur.undo || cur.phase === 'over') return;
    commit({
      ...cur,
      board: cur.undo.board,
      score: cur.undo.score,
      moves: cur.undo.moves,
      undo: null,
      phase: phaseFor(cur.undo.board, cur.continued),
      anim: noAnim(),
      pop: null,
      callout: { text: 'UNDONE', color: colors.info, at: Date.now() },
    });
  }

  function keepGoing() {
    const cur = gRef.current;
    if (cur.phase !== 'won') return;
    let next: G = { ...cur, continued: true, phase: phaseFor(cur.board, true) };
    if (next.phase === 'over') next = endRun(next);
    commit(next);
  }

  function restart() {
    const cur = endRun(gRef.current);
    commit(startingState(cur.best));
  }

  useGameInput((input, key) => {
    if (input === 'q' || key.escape) {
      commit(endRun(gRef.current));
      return onExit();
    }
    if (input === 'r') return restart();
    if (input === 'u') return undoMove();
    if (gRef.current.phase === 'won' && (input === 'c' || key.return || input === ' ')) return keepGoing();
    const dir = keyDir(input, key);
    if (dir) doMove(dir);
  });

  const { phase, board, score, best, anim, pop, newBest } = g;
  const title = game.title;
  const f = Math.floor(now / 100);

  if (area.columns < 44 || area.rows < 14) {
    return (
      <GameFrame title={title} icon={game.icon} accent={game.color} hints={[{ key: 'q', label: 'menu' }]}>
        <Text color={colors.warning}>Merge Up needs a slightly bigger terminal.</Text>
        <Text color={colors.soft}>Enlarge it to at least 44×16.</Text>
      </GameFrame>
    );
  }

  // ── sizing: tiles grow with the terminal, roughly square on screen ──
  const CW = area.columns - 4;
  const CR = area.rows - 4;
  const tileRows = Math.max(2, Math.min(8, Math.floor((CR - 5) / 4)));
  let tw = tileRows * 2 + 3;
  const fits = (w: number, side: boolean) => geometry(w, tileRows).w + (side ? PANEL_W + 3 : 0) <= CW;
  let showPanel = false;
  for (let w = tw; w >= Math.max(6, tileRows * 2 + 1); w--)
    if (fits(w, true)) {
      tw = w;
      showPanel = true;
      break;
    }
  if (!showPanel) while (tw > 5 && !fits(tw, false)) tw--;
  const geo = geometry(tw, tileRows);
  if (phase !== 'play') showPanel = false;

  const top = maxTile(board);
  const popAge = pop ? now - pop.at : Infinity;
  const popFresh = pop && popAge < POPUP_MS ? pop : null;
  const popStep = Math.min(4, Math.floor((popAge / POPUP_MS) * 5));
  const popColor = ['#FFF3B0', '#FFE066', '#FFC857', '#FF9F43', '#B05A36'][popStep]!;
  const calloutLive = g.callout && now - g.callout.at < CALLOUT_MS ? g.callout : null;
  const scoreShown = Math.max(best, score);
  const beating = best > 0 && score > best;
  const empties = board.flat().filter((v) => v === 0).length;

  let body: React.ReactNode;
  if (phase === 'over' || phase === 'won') {
    const thumb = area.rows >= 26 ? <Thumb key="t" board={board} /> : null;
    const [tbg, tfg] = tileHex(top);
    const statLine = (
      <Text key="s">
        <Text color={colors.dim}>SCORE </Text>
        <Text color={colors.cream} bold>
          {score}
        </Text>
        <Text color={colors.dim}>{'   TOP '}</Text>
        <Text backgroundColor={tbg} color={tfg} bold>{` ${top} `}</Text>
        <Text color={colors.dim}>{'   MOVES '}</Text>
        <Text color={colors.text} bold>
          {g.moves}
        </Text>
      </Text>
    );
    body =
      phase === 'over' ? (
        <ResultPanel
          title={newBest ? 'NEW BEST!' : 'GAME OVER'}
          color={newBest ? colors.gold : colors.danger}
          lines={[
            ...(thumb ? [thumb] : []),
            statLine,
            <Text key="b" color={newBest ? colors.gold : colors.soft} bold={newBest}>
              {newBest ? '✻ New personal best! ✻' : `Best ${best}  ·  no moves left`}
            </Text>,
          ]}
          hints={[
            { key: 'r', label: 'new game' },
            { key: 'q', label: 'menu' },
          ]}
        />
      ) : (
        <ResultPanel
          title="Top tile!"
          color={colors.warning}
          lines={[
            ...(thumb ? [thumb] : []),
            statLine,
            <Text key="w" color={colors.cream}>
              You made it. Keep going for a higher score?
            </Text>,
          ]}
          hints={[
            { key: 'c', label: 'keep going' },
            { key: 'r', label: 'new game' },
            { key: 'q', label: 'menu' },
          ]}
        />
      );
  } else {
    body = <PixelGrid cells={drawBoard({ board, geo, anim, now, intro: g.intro })} />;
  }

  const compact = CR < 24;
  const panel = showPanel ? (
    <Box flexDirection="column" width={PANEL_W} marginLeft={3}>
      <Card title="SCORE" compact={compact} color={colors.gold} aside={popFresh ? <Text color={popColor} bold>{`+${popFresh.value}`}</Text> : undefined}>
        <BlockText text={String(score)} from={colors.gold} to={colors.ember} mini />
        {!compact && (
          <Text>
            {popFresh && popFresh.combo >= 2 ? (
              <Text color={popStep < 3 ? colors.ember : colors.dim} bold>{`COMBO ×${popFresh.combo}`}</Text>
            ) : (
              <Text color={colors.dim}>{`${g.merges} merges · ${g.moves} moves`}</Text>
            )}
          </Text>
        )}
      </Card>
      <Card
        title="BEST"
        compact={compact}
        color={beating ? colors.pink : colors.soft}
        aside={beating ? <Pill bg={f % 6 < 3 ? colors.gold : colors.pink}>NEW!</Pill> : undefined}
      >
        <BlockText text={String(scoreShown)} from={beating ? colors.pink : colors.soft} to={beating ? colors.gold : colors.cream} mini />
      </Card>
      <Card title="GOAL" compact={compact} color={colors.claudeLight} aside={<Text color={colors.text} bold>{`${top} → ${WIN_TILE}`}</Text>}>
        <Text>
          <Meter value={Math.log2(Math.max(2, top))} max={Math.log2(WIN_TILE)} width={PANEL_W - 9} from={colors.claude} to={colors.gold} />
          <Text color={colors.text} bold>{` ${String(Math.round((Math.log2(Math.max(2, top)) / Math.log2(WIN_TILE)) * 100)).padStart(3)}%`}</Text>
        </Text>
        <Ladder top={top} f={f} />
      </Card>
      {compact && (
        <Text color={colors.soft}>
          {g.moves} moves · {g.merges} merges
        </Text>
      )}
    </Box>
  ) : null;

  const status =
    phase !== 'play' ? undefined : calloutLive ? (
      <Text>
        <Pill bg={calloutLive.color}>{`✦ ${calloutLive.text}`}</Pill>
        {area.columns >= 80 && <Text color={colors.soft}>{'  '}{empties <= 2 ? `${empties} free ${empties === 1 ? 'space' : 'spaces'}!` : ''}</Text>}
      </Text>
    ) : g.intro ? (
      <Text color={colors.soft}>
        Slide with <Text color={colors.cream} bold>←↑↓→</Text> or <Text color={colors.cream} bold>wasd</Text> · equal tiles merge
      </Text>
    ) : empties <= 2 ? (
      <Text color={f % 8 < 5 ? colors.danger : colors.warning} bold>
        {`◆ ${empties} free ${empties === 1 ? 'space' : 'spaces'} · careful!`}
      </Text>
    ) : top >= 1024 ? (
      <Text color={colors.gold} bold>
        {`${f % 4 < 2 ? '✦' : '•'} So close to ${WIN_TILE}!`}
      </Text>
    ) : area.columns >= 70 ? (
      <Text color={colors.soft}>
        Merge equal tiles · climb toward <Text color={colors.gold} bold>{WIN_TILE}</Text>
      </Text>
    ) : undefined;

  return (
    <GameFrame
      title={title}
      icon={game.icon}
      accent={game.color}
      left={status ?? <Text> </Text>}
      right={
        showPanel || phase !== 'play' ? undefined : (
          <Text>
            {popFresh && <Text color={popColor} bold>{`+${popFresh.value}  `}</Text>}
            <Stat label="Score" value={score} color={colors.gold} />
            <Stat label="Best" value={scoreShown} color={beating ? colors.pink : colors.cream} />
          </Text>
        )
      }
      hints={
        phase === 'play'
          ? [
              { key: '←↑↓→ wasd', label: 'slide' },
              { key: 'u', label: 'undo' },
              { key: 'r', label: 'restart' },
              { key: 'q', label: 'menu' },
            ]
          : [
              { key: 'r', label: 'new game' },
              { key: 'q', label: 'menu' },
            ]
      }
    >
      <Box flexDirection="row" alignItems="center">
        {body}
        {panel}
      </Box>
    </GameFrame>
  );
}

/** A side-panel card: a rounded box with a colored label (and something on the right of it). */
function Card({ title, color, aside, compact, children }: { title: string; color: string; aside?: React.ReactNode; compact: boolean; children: React.ReactNode }) {
  const head = (
    <Box justifyContent="space-between" width={compact ? PANEL_W : PANEL_W - 4}>
      <Text color={color} bold>
        {title}
      </Text>
      {aside ?? <Text> </Text>}
    </Box>
  );
  if (compact)
    return (
      <Box flexDirection="column" width={PANEL_W}>
        {head}
        {children}
      </Box>
    );
  return (
    <Box flexDirection="column" width={PANEL_W} borderStyle="round" borderColor={colors.surfaceHi} paddingX={1}>
      {head}
      {children}
    </Box>
  );
}

/** The tile ladder 2 … 2048: reached tiles in full color, the next goal blinking. */
function Ladder({ top, f }: { top: number; f: number }) {
  const label = (v: number) => (v >= 1024 ? `${v / 1024}k` : String(v));
  const row = (vals: number[]) => (
    <Text>
      {vals.map((v) => {
        const [bg, fg] = tileHex(v);
        const got = v <= top;
        const next = !got && v === top * 2;
        const text = label(v).padStart(3).padEnd(4);
        if (got)
          return (
            <Text key={v} backgroundColor={bg} color={fg} bold>
              {text}
            </Text>
          );
        return (
          <Text key={v} backgroundColor={next && f % 8 < 4 ? colors.surfaceHi : colors.surface} color={next ? colors.cream : colors.dim} bold={next}>
            {text}
          </Text>
        );
      })}
    </Text>
  );
  return (
    <Box flexDirection="column">
      {row(LADDER.slice(0, 6))}
      {row(LADDER.slice(6))}
    </Box>
  );
}

/** The final board as a grid of colored chips, for the result card. */
function Thumb({ board }: { board: Board }) {
  return (
    <Box flexDirection="column" alignItems="center">
      {thumbnail(board, 6).map((row, r) => (
        <Text key={r}>
          {row.map((c, i) => (
            <Text key={i} backgroundColor={c.bg} color={c.fg} bold>
              {c.text}
            </Text>
          ))}
        </Text>
      ))}
    </Box>
  );
}

const DIR_KEYS: Record<string, Dir> = { w: 'up', k: 'up', s: 'down', j: 'down', a: 'left', h: 'left', d: 'right', l: 'right' };

function keyDir(input: string, key: { upArrow: boolean; downArrow: boolean; leftArrow: boolean; rightArrow: boolean }): Dir | null {
  if (key.upArrow) return 'up';
  if (key.downArrow) return 'down';
  if (key.leftArrow) return 'left';
  if (key.rightArrow) return 'right';
  return DIR_KEYS[input] ?? null;
}

export const game: GameDef = {
  id: 'merge-up',
  title: 'Merge Up',
  icon: '◆',
  color: '#EBA787',
  category: 'puzzle',
  tagline: 'Slide, merge, and climb the tile ladder.',
  description:
    'Slide every tile at once. Equal neighbours merge into their sum, and each move drops a fresh 2 or 4. Reach the top of the tile ladder, then keep going for a higher score. You get one undo per move.',
  controls: '←↑↓→ / wasd slide · u undo · r restart',
  vsClaude: false,
  component: MergeUp,
};
