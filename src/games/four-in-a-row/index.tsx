import { Box, Text } from 'ink';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { banter } from '../../engine/util/talk-lines.js';
import { claudeChooseMove, opponentGlyph, opponentLabel, opponentName, type Opponent } from '../../ai/claude.js';
import { recentAward, type Award } from '../../core/profile.js';
import { recordResult } from '../../core/scores.js';
import { BlockText, blockWidth } from '../../ui/BlockFont.js';
import { OpponentBubble, GameFrame, Meter, Pill, Sparkles } from '../../ui/components.js';
import { VsSelect } from '../../ui/VsSelect.js';
import { Grid } from '../../ui/Grid.js';
import { useFrame, useGameArea, useGameInput, useInterval } from '../../ui/hooks.js';
import { colors, mix, onColor, shade, spinnerFrames } from '../../ui/theme.js';
import type { GameDef, GameProps } from '../types.js';
import { COLS, ROWS, aiMove, boardToText, drop, dropRow, emptyBoard, evaluate, findWin, isFull, legalCols, type Board } from './logic.js';
import { BOARD as BOARD_BLUE, DISC, SIZES, boardCols, boardLines, renderBoard, type CellSize } from './render.js';

const HUMAN = 1;
const CLAUDE = 2;

type Phase = 'select' | 'play' | 'over';
type Outcome = 'human' | 'claude' | 'draw';
interface Falling {
  col: number;
  /** Row as a float; -1 = hovering above the board. */
  row: number;
  /** Speed in rows per second. */
  v: number;
  target: number;
  player: 1 | 2;
}

const PANEL_MIN = 26;

/** Attract-mode board for the opponent picker: discs drop in a short scripted game you win. */
const DEMO: [number, 1 | 2][] = [
  [3, 1],
  [3, 2],
  [2, 1],
  [2, 2],
  [4, 1],
  [6, 2],
  [1, 1],
];
const DEMO_STEP = 800;
const DEMO_FALL = 420;
function demoHero(room: { width: number; height: number }, f: number) {
  const size = SIZES.find((s) => boardLines(s) + 1 <= room.height && boardCols(s) + 2 <= room.width && s.ph >= 6) ?? SIZES.find((s) => boardLines(s) + 1 <= room.height && boardCols(s) + 2 <= room.width);
  if (!size) return null;
  const t = Date.now() % (DEMO.length * DEMO_STEP + 2800);
  const step = Math.min(DEMO.length - 1, Math.floor(t / DEMO_STEP));
  const into = t - step * DEMO_STEP;
  let b = emptyBoard();
  for (let k = 0; k < step; k++) b = drop(b, DEMO[k]![0], DEMO[k]![1]);
  const [col, player] = DEMO[step]!;
  const target = dropRow(b, col);
  let falling: { col: number; row: number; player: 1 | 2 } | null = null;
  let landed: { i: number; ms: number } | null = null;
  if (into < DEMO_FALL && target >= 0) falling = { col, row: -1 + (target + 1) * (into / DEMO_FALL) ** 2, player };
  else {
    b = drop(b, col, player);
    landed = { i: target * COLS + col, ms: into - DEMO_FALL };
  }
  const w = findWin(b);
  const cells = renderBoard({
    board: b,
    size,
    hover: null,
    ghost: null,
    falling,
    win: new Set(w?.line ?? []),
    last: landed?.i ?? null,
    cursorCol: null,
    frame: f,
    landed,
    winMs: w && landed ? landed.ms : undefined,
    clock: Date.now(),
  });
  return {
    width: cells[0]!.length,
    node: (
      <Box flexDirection="column" alignItems="center">
        <Grid cells={cells} />
        <Text>
          <Text color={DISC[HUMAN]} bold>
            ● you
          </Text>
          <Text color={colors.dim}>{'   line up four   '}</Text>
          <Text color={DISC[CLAUDE]} bold>
            ● rival
          </Text>
        </Text>
      </Box>
    ),
  };
}

function pickSize(cols: number, rows: number): { size: CellSize; side: boolean } {
  const ch = rows - 3; // GameFrame borders, no stats row (scores live in the side panel)
  const cw = cols - 4;
  for (const s of SIZES) if (boardLines(s) <= ch && boardCols(s) + 2 + 2 + (s.ph >= 6 ? PANEL_MIN : 20) <= cw) return { size: s, side: true };
  // Too narrow for a side panel: smallest board, panel stacked/hidden.
  return { size: SIZES[SIZES.length - 1]!, side: false };
}

function FourInARow({ onExit }: GameProps) {
  const area = useGameArea();
  const frame = useFrame(100);
  const [landedAt, setLandedAt] = useState(0);
  const [endAt, setEndAt] = useState(0);
  const [phase, setPhase] = useState<Phase>('select');
  const [opponent, setOpponent] = useState<Opponent>({ kind: 'local', level: 'normal' });
  const [board, setBoard] = useState<Board>(emptyBoard);
  const [turn, setTurn] = useState<1 | 2>(HUMAN);
  const [round, setRound] = useState(0);
  const [cursor, setCursor] = useState(3);
  const [falling, setFalling] = useState<Falling | null>(null);
  const [say, setSay] = useState(banter('greet'));
  const [thinking, setThinking] = useState(false);
  const [tally, setTally] = useState({ human: 0, claude: 0, draw: 0 });
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [lastCell, setLastCell] = useState<number | null>(null);
  const [award, setAward] = useState<Award | undefined>(undefined);
  const [bump, setBump] = useState<{ who: Outcome; until: number } | null>(null);
  const [history, setHistory] = useState<Outcome[]>([]);
  const [moves, setMoves] = useState<{ player: 1 | 2; col: number; row: number }[]>([]);

  const win = findWin(board);
  const evalScore = useMemo(() => evaluate(board, CLAUDE), [board]);

  // Keys can arrive faster than React re-renders (key repeat, ←←⏎ in one burst). The input handler
  // works from this live copy of the state it reads, which the updates it makes keep in step.
  const live = useRef({ phase, board, turn, cursor, falling, round });
  live.current = { phase, board, turn, cursor, falling, round };

  function startRound(r: number) {
    live.current = { ...live.current, phase: 'play', board: emptyBoard(), cursor: 3, falling: null, round: r, turn: r % 2 === 0 ? HUMAN : CLAUDE };
    setBoard(emptyBoard());
    setOutcome(null);
    setFalling(null);
    setLastCell(null);
    setMoves([]);
    setCursor(3);
    setRound(r);
    setTurn(r % 2 === 0 ? HUMAN : CLAUDE);
    setAward(undefined);
    setPhase('play');
  }

  function startFall(col: number, player: 1 | 2) {
    const target = dropRow(live.current.board, col);
    if (target < 0) return;
    const f: Falling = { col, row: -1, v: 5, target, player };
    live.current.cursor = col;
    live.current.falling = f;
    setCursor(col);
    setFalling(f);
  }

  function land(f: Falling) {
    const nb = drop(board, f.col, f.player);
    setBoard(nb);
    setFalling(null);
    setLastCell(f.target * COLS + f.col);
    setLandedAt(Date.now());
    setMoves((m) => [...m, { player: f.player, col: f.col, row: f.target }]);
    const w = findWin(nb);
    if (w || isFull(nb)) {
      const o: Outcome = w ? (w.player === HUMAN ? 'human' : 'claude') : 'draw';
      setOutcome(o);
      setEndAt(Date.now());
      setTally((t) => ({ ...t, [o]: t[o] + 1 }));
      setHistory((h) => [...h, o]);
      recordResult(game.id, o === 'human' ? 'win' : o === 'claude' ? 'loss' : 'draw');
      setAward(recentAward());
      setBump({ who: o, until: Date.now() + 1800 });
      setSay(banter(o === 'human' ? 'humanWins' : o === 'claude' ? 'claudeWins' : 'draw'));
      setPhase('over');
      return;
    }
    if (f.player === HUMAN && Math.random() < 0.3) setSay(banter(Math.random() < 0.5 ? 'goodMove' : 'badMove'));
    else if (f.player === CLAUDE && Math.random() < 0.15) setSay(banter('taunt'));
    setTurn(f.player === HUMAN ? CLAUDE : HUMAN);
  }

  // Drop animation: the disc accelerates under gravity, falling behind the board's face.
  useInterval(
    () => {
      if (!falling) return;
      const dt = 0.03;
      const v = falling.v + 55 * dt;
      const row = falling.row + v * dt;
      if (row >= falling.target) land(falling);
      else setFalling({ ...falling, row, v });
    },
    falling ? 30 : null,
  );

  // The opponent's turn.
  useEffect(() => {
    if (phase !== 'play' || turn !== CLAUDE || falling) return;
    const ctrl = new AbortController();
    let cancelled = false;
    setThinking(true);
    if (Math.random() < 0.35) setSay(banter('thinking'));
    (async () => {
      let col: number | undefined;
      const started = Date.now();
      if (opponent.kind === 'real') {
        const res = await claudeChooseMove({
          game: 'Four in a Row',
          state: `${boardToText(board)}\nColumns are numbered 1-7 (left to right). Discs fall to the lowest free row. X = human, O = you (Claude). Top row of the drawing is the top of the board. Line up four O's in a row, column or diagonal to win.`,
          legalMoves: legalCols(board).map((c) => String(c + 1)),
          model: opponent.model,
          signal: ctrl.signal,
        });
        if (res) {
          col = Number(res.move) - 1;
          if (res.say) setSay(res.say);
        }
      }
      col ??= aiMove(board, CLAUDE, opponent.kind === 'local' ? opponent.level : 'hard');
      const wait = Math.max(0, 450 + Math.random() * 400 - (Date.now() - started));
      await new Promise((r) => setTimeout(r, wait));
      if (cancelled) return;
      setThinking(false);
      startFall(col, CLAUDE);
    })();
    return () => {
      cancelled = true;
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, turn, board, falling]);

  useGameInput((input, key) => {
    const { phase, board, turn, cursor, falling, round } = live.current;
    const moveCursor = (c: number) => {
      live.current.cursor = c;
      setCursor(c);
    };
    if (input === 'q' || key.escape) return onExit();
    if (phase === 'over') {
      if (input === 'r' || key.return || input === ' ') startRound(round + 1);
      return;
    }
    if (turn !== HUMAN || falling) return;
    if (key.leftArrow || input === 'a' || input === 'h') moveCursor((cursor + COLS - 1) % COLS);
    if (key.rightArrow || input === 'd' || input === 'l') moveCursor((cursor + 1) % COLS);
    const n = Number(input);
    const target = n >= 1 && n <= COLS ? n - 1 : key.return || input === ' ' || key.downArrow || input === 's' || input === 'j' ? cursor : -1;
    if (target >= 0 && dropRow(board, target) >= 0) startFall(target, HUMAN);
  }, phase !== 'select');

  if (phase === 'select') {
    return (
      <VsSelect
        hero={demoHero}
        gameId={game.id}
        title={game.title}
        icon={game.icon}
        description={game.description}
        accent={game.color}
        onBack={onExit}
        onSelect={(o) => {
          setOpponent(o);
          setTally({ human: 0, claude: 0, draw: 0 });
          setHistory([]);
          setSay(banter('greet'));
          startRound(0);
        }}
      />
    );
  }

  // ---- board ----
  const now = Date.now();
  const { size, side } = pickSize(area.columns, area.rows);
  const humanAims = phase === 'play' && turn === HUMAN && !falling;
  const claudeAims = phase === 'play' && turn === CLAUDE && !falling;
  // While the opponent thinks, its disc drifts back and forth over the middle columns.
  const drift = Math.round(3 + 2 * Math.sin(frame / 7.5));
  const cells = renderBoard({
    board,
    size,
    hover: humanAims ? { col: cursor, player: HUMAN } : claudeAims ? { col: drift, player: CLAUDE } : null,
    ghost: humanAims && dropRow(board, cursor) >= 0 ? { col: cursor, row: dropRow(board, cursor), player: HUMAN } : null,
    falling: falling ? { col: falling.col, row: falling.row, player: falling.player } : null,
    win: new Set(win?.line ?? []),
    last: lastCell,
    cursorCol: humanAims ? cursor : falling ? falling.col : null,
    frame,
    landed: lastCell !== null ? { i: lastCell, ms: now - landedAt } : null,
    winMs: win ? now - endAt : undefined,
    draw: outcome === 'draw',
    clock: now,
  });
  const boardH = cells.length;

  // ---- side panel ----
  // The opponent's name on screen: "Bot" for the local engine, "Claude" only for a real Claude model.
  const who = opponentName(opponent);
  const THEM = who.toUpperCase();
  const inner = area.columns - 4;
  const pw = side ? Math.min(36, inner - (boardCols(size) + 2) - 2) : Math.min(inner, 40);
  const tall = boardH >= 20;
  const bumped = (seat: Outcome) => bump && bump.who === seat && bump.until > now && frame % 2 === 0;

  const scoreBlock = (seat: 'human' | 'claude') => {
    const n = String(tally[seat]);
    const color = seat === 'human' ? DISC[HUMAN] : DISC[CLAUDE];
    const label = seat === 'human' ? 'YOU' : THEM;
    const c = bumped(seat) ? colors.white : color;
    return (
      <Box flexDirection="column" alignItems="center" width={Math.floor((pw - 3) / 2)}>
        <Text color={color} bold>
          {label}
        </Text>
        {tall ? (
          <BlockText text={n} from={c} to={mix(c, colors.cream, 0.4)} mini />
        ) : (
          <Text color={c} bold>
            {n}
          </Text>
        )}
      </Box>
    );
  };

  const turnBanner = (() => {
    let bg: string;
    let text: string;
    if (phase === 'over') {
      bg = outcome === 'human' ? shade(colors.success, 0.45) : outcome === 'claude' ? shade(DISC[CLAUDE], 0.45) : shade(colors.warning, 0.5);
      text = outcome === 'human' ? '★ YOU LINED UP FOUR!' : outcome === 'claude' ? `${opponentGlyph(opponent)} ${THEM} GOT FOUR` : '◆ BOARD FULL: DRAW';
    } else if (falling) {
      bg = shade(DISC[falling.player], 0.55);
      text = falling.player === HUMAN ? '● DROPPING…' : `● ${THEM} DROPS…`;
    } else if (turn === HUMAN) {
      bg = mix(shade(DISC[HUMAN], 0.55), shade(DISC[HUMAN], 0.3), (Math.sin(frame / 3) + 1) / 2);
      text = pw >= 26 ? `● YOUR TURN · COLUMN ${cursor + 1}` : `● YOUR TURN · ${cursor + 1}`;
    } else {
      bg = shade(DISC[CLAUDE], 0.5);
      text = `${spinnerFrames[frame % spinnerFrames.length]} ${THEM} ${pw >= 26 ? 'IS THINKING' : 'THINKS'}`;
    }
    const t = text.length > pw - 2 ? text.slice(0, pw - 3) + '…' : text;
    return (
      <Text backgroundColor={bg} color={onColor(bg)} bold wrap="truncate">
        {' '}
        {t.padEnd(pw - 1)}
      </Text>
    );
  })();

  const resultCard = (() => {
    if (phase !== 'over' || !outcome) return null;
    const long = outcome === 'human' ? 'YOU WIN!' : outcome === 'claude' ? 'YOU LOSE' : 'DRAW';
    const short = outcome === 'human' ? 'WIN!' : outcome === 'claude' ? 'LOST' : 'DRAW';
    const color = outcome === 'human' ? colors.success : outcome === 'claude' ? DISC[CLAUDE] : colors.warning;
    const title = blockWidth(long, true) <= pw - 4 ? long : short;
    const fits = blockWidth(title, true) <= pw - 4;
    return (
      <Box flexDirection="column" alignItems="center" width={pw} borderStyle="double" borderColor={mix(color, colors.cream, frame % 6 < 3 ? 0 : 0.35)}>
        {outcome === 'human' && tall && <Sparkles width={pw - 4} f={frame} />}
        {fits && tall ? (
          <BlockText text={title} from={color} to={mix(color, colors.cream, 0.5)} mini />
        ) : (
          <Text color={color} bold>
            {title}
          </Text>
        )}
        {award && (
          <Text wrap="truncate">
            <Text color={colors.gold} bold>
              +{award.gained} XP{' '}
            </Text>
            <Text color={colors.dim}>LV </Text>
            <Text color={colors.cream} bold>
              {award.after.level}{' '}
            </Text>
            <Meter value={award.after.into} max={award.after.need} width={Math.max(4, pw - 18)} />
          </Text>
        )}
        {award?.leveledUp && <Pill bg={frame % 6 < 3 ? colors.gold : colors.claude}>▲ LEVEL UP · {award.after.rank}</Pill>}
        <Text>
          <Text backgroundColor={colors.surfaceHi} color={colors.cream} bold>
            {' r '}
          </Text>
          <Text color={colors.soft}>{pw >= 30 ? ' next round  ' : ' next  '}</Text>
          <Text backgroundColor={colors.surfaceHi} color={colors.cream} bold>
            {' q '}
          </Text>
          <Text color={colors.soft}> menu</Text>
        </Text>
      </Box>
    );
  })();

  const discs = board.filter((p) => p !== 0).length;
  // Position edge from the engine's static evaluation: -1 = you're way ahead, +1 = the opponent is.
  const edge = Math.tanh(evalScore / 30);
  const edgeW = Math.max(5, pw - 12 - ` ${THEM}`.length);
  const nextStarter = (round + 1) % 2 === 0 ? 'you start' : `${who} starts`;
  const sayW = pw;
  // Rows left for the move log: board height minus scoreboard, legend, banner, stats and bubble.
  // scoreboard 7, legend 2, banner 2, stats 4, log header 2, bubble up to 6.
  const logRows = boardH - 7 - 2 - 2 - 4 - 2 - 6;
  const panel = (
    <Box flexDirection="column" width={pw} height={side ? boardH : undefined}>
      {/* Scoreboard */}
      <Box width={pw} borderStyle="round" borderColor={colors.faint} flexDirection="column" alignItems="center">
        <Box>
          {scoreBlock('human')}
          <Box flexDirection="column" alignItems="center" width={1}>
            <Text> </Text>
            <Text color={colors.dim}>{tall ? ' ' : '–'}</Text>
            {tall && <Text color={colors.dim}>–</Text>}
          </Box>
          {scoreBlock('claude')}
        </Box>
        <Text color={colors.soft} wrap="truncate">
          Round <Text color={colors.cream} bold>{round + 1}</Text>
          {tally.draw ? <Text color={colors.dim}> · {tally.draw} draw{tally.draw > 1 ? 's' : ''}</Text> : ''}
          <Text color={colors.dim}> · vs </Text>
          <Text color={colors.claudeLight}>{opponent.kind === 'local' ? opponent.level : opponentLabel(opponent).replace('Real Claude · ', '')}</Text>
        </Text>
      </Box>
      {tall && (
        <Box marginTop={1} width={pw} justifyContent="center">
          <Text color={DISC[HUMAN]}>● </Text>
          <Text color={colors.text}>You</Text>
          <Text color={colors.dim}>{'    vs    '}</Text>
          <Text color={DISC[CLAUDE]}>● </Text>
          <Text color={colors.text}>{who}</Text>
        </Box>
      )}
      <Box marginTop={tall ? 1 : 0}>{turnBanner}</Box>
      {tall && !resultCard && (
        <Box flexDirection="column" marginTop={1} width={pw}>
          <Text wrap="truncate">
            <Text color={colors.dim}>DISCS  </Text>
            <Meter value={discs} max={COLS * ROWS} width={Math.max(4, pw - 14)} from={shade(BOARD_BLUE, 0.1)} to={colors.cyan} />
            <Text color={colors.text} bold>
              {' '}
              {discs}
            </Text>
            <Text color={colors.dim}>/42</Text>
          </Text>
          <Text wrap="truncate">
            <Text color={colors.dim}>EDGE   </Text>
            <Text color={DISC[HUMAN]} bold>
              {'YOU '}
            </Text>
            {Array.from({ length: edgeW }, (_, i) => {
              const mid = (edgeW - 1) / 2;
              const at = Math.round(mid + edge * mid);
              const onSide = (i >= Math.min(at, Math.round(mid)) && i <= Math.max(at, Math.round(mid)));
              const c = i === at ? colors.cream : onSide ? (edge < 0 ? DISC[HUMAN] : DISC[CLAUDE]) : colors.surfaceHi;
              return (
                <Text key={i} color={c}>
                  {i === at ? '◆' : onSide ? '█' : '░'}
                </Text>
              );
            })}
            <Text color={DISC[CLAUDE]} bold>
              {` ${THEM}`}
            </Text>
          </Text>
          <Text wrap="truncate">
            <Text color={colors.dim}>ROUNDS </Text>
            {history.length === 0 && <Text color={colors.soft}>first round</Text>}
            {history.slice(-Math.max(1, Math.floor((pw - 8) / 3))).map((h, i) => (
              <Text key={i}>
                <Text
                  backgroundColor={h === 'human' ? DISC[HUMAN] : h === 'claude' ? DISC[CLAUDE] : colors.surfaceHi}
                  color={h === 'draw' ? colors.cream : '#1A1410'}
                  bold
                >
                  {h === 'human' ? 'W' : h === 'claude' ? 'L' : 'D'}
                </Text>
                <Text> </Text>
              </Text>
            ))}
          </Text>
        </Box>
      )}
      {tall && !resultCard && logRows > 0 && (
        <Box flexDirection="column" marginTop={1} width={pw}>
          <Text wrap="truncate">
            <Text color={colors.dim} bold>
              {'MOVES '}
            </Text>
            <Text color={colors.faint}>{'─'.repeat(Math.max(0, pw - 6))}</Text>
          </Text>
          {moves.length === 0 && <Text color={colors.dim}>{turn === HUMAN ? '  your opening drop!' : `  ${who} opens`}</Text>}
          {moves.slice(-logRows).map((m, k, arr) => {
            const n = moves.length - arr.length + k + 1;
            const latest = n === moves.length;
            return (
              <Text key={n} wrap="truncate" backgroundColor={latest ? colors.surface2 : undefined}>
                <Text color={colors.dim}>{String(n).padStart(3)}. </Text>
                <Text color={DISC[m.player]}>● </Text>
                <Text color={latest ? colors.cream : colors.text} bold={latest}>
                  {(m.player === HUMAN ? 'You' : who).padEnd(7)}
                </Text>
                <Text color={colors.soft}>column </Text>
                <Text color={colors.cream} bold>
                  {m.col + 1}
                </Text>
                <Text color={colors.dim}>{(m.row === 0 ? '  (top)' : '').padEnd(Math.max(0, pw - 24))}</Text>
              </Text>
            );
          })}
        </Box>
      )}
      {resultCard ? (
        <Box marginTop={tall ? 1 : 0}>{resultCard}</Box>
      ) : null}
      <Box flexGrow={1} />
      {(!resultCard || boardH >= 26) && <OpponentBubble opponent={opponent} text={say} thinking={thinking} width={sayW} />}
      {phase === 'over' && boardH >= 26 && (
        <Text color={colors.dim} wrap="truncate">
          next round: {nextStarter}
        </Text>
      )}
    </Box>
  );

  return (
    <GameFrame
      title={game.title}
      icon={game.icon}
      accent={game.color}
      hints={
        phase === 'over'
          ? [
              { key: 'r', label: 'next round' },
              { key: 'q', label: 'menu' },
            ]
          : [
              { key: '←→', label: 'column' },
              { key: 'enter/↓', label: 'drop' },
              { key: '1-7', label: 'quick drop' },
              { key: 'q', label: 'menu' },
            ]
      }
    >
      <Box flexDirection={side ? 'row' : 'column'} alignItems={side ? 'flex-start' : 'center'}>
        <Grid cells={cells} />
        {side && <Box marginLeft={2}>{panel}</Box>}
        {!side && <Box>{turnBanner}</Box>}
      </Box>
    </GameFrame>
  );
}

export const game: GameDef = {
  id: 'four-in-a-row',
  title: 'Four in a Row',
  icon: '●',
  color: '#E5534B',
  category: 'board',
  tagline: 'Drop discs and line up four.',
  description: 'Drop discs into a 7×6 grid and line up four before the bot does. Rounds alternate who starts. Watch for diagonals!',
  controls: '←→ choose column · enter / space / ↓ drop · 1-7 quick drop',
  vsClaude: true,
  component: FourInARow,
};
