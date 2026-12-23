import { Box, Text } from 'ink';
import React, { useEffect, useRef, useState } from 'react';
import { banter } from '../../engine/util/talk-lines.js';
import { claudeChooseMove, opponentLabel, opponentName, type Opponent } from '../../ai/claude.js';
import { recentAward, type Award } from '../../core/profile.js';
import { recordResult } from '../../core/scores.js';
import { BlockText, blockWidth } from '../../ui/BlockFont.js';
import { OpponentBubble, GameFrame, KeyHints, Meter, Pill, Sparkles } from '../../ui/components.js';
import { Grid } from '../../ui/Grid.js';
import { useFrame, useGameArea, useGameInput } from '../../ui/hooks.js';
import { colors, mix, onColor, pulse, shade, spinnerFrames, tint } from '../../ui/theme.js';
import type { GameDef, GameProps } from '../types.js';
import { aiMove, boardToText, emptyBoard, freeCells, isFull, rankMoves, winner, type Board, type Mark } from './logic.js';
import { MARK_COLOR, boardCols, boardRows, renderBoard } from './render.js';
import { VsSelect } from '../../ui/VsSelect.js';

const HUMAN: Mark = 'X';
const CLAUDE: Mark = 'O';
const GLYPH: Record<Mark, string> = { X: '✕', O: '◯' };
const FRAME_MS = 110;

type Phase = 'select' | 'play' | 'over';
type Outcome = 'human' | 'claude' | 'draw';

const LINE_NAME = (line: readonly number[]): string => {
  const [a, , c] = line as [number, number, number];
  if (Math.floor(a / 3) === Math.floor(c / 3)) return ['top row', 'middle row', 'bottom row'][Math.floor(a / 3)]!;
  if (a % 3 === c % 3) return ['left column', 'middle column', 'right column'][a % 3]!;
  return 'diagonal';
};

/** Attract-mode board for the opponent picker: a short scripted game that X wins, on a loop. */
const DEMO: [number, Mark][] = [
  [4, 'X'],
  [1, 'O'],
  [0, 'X'],
  [2, 'O'],
  [8, 'X'],
];
function demoHero(room: { width: number; height: number }, f: number) {
  let T = 0;
  for (let t = 15; t >= 6; t--)
    if (boardRows(t) + 2 <= room.height && boardCols(t) <= room.width) {
      T = t;
      break;
    }
  if (!T) return null;
  const STEP = 7;
  const k = f % (DEMO.length * STEP + 34);
  const n = Math.min(DEMO.length, Math.floor(k / STEP) + 1);
  const b = emptyBoard();
  DEMO.slice(0, n).forEach(([i, m]) => (b[i] = m));
  const w = winner(b);
  const winAge = k - (DEMO.length - 1) * STEP - 4;
  const cells = renderBoard({
    board: b,
    T,
    cursor: null,
    ghost: null,
    last: DEMO[n - 1]![0],
    age: k - (n - 1) * STEP,
    win: w && winAge >= 0 ? { line: w.line, mark: w.mark, age: winAge } : null,
    draw: false,
    scan: null,
    numbers: false,
    frame: f,
  });
  return {
    width: boardCols(T),
    node: (
      <Box flexDirection="column" alignItems="center">
        <Grid cells={cells} />
        <Text>
          <Text color={MARK_COLOR.X} bold>
            {GLYPH.X} you
          </Text>
          <Text color={colors.dim}>{'   three in a row   '}</Text>
          <Text color={MARK_COLOR.O} bold>
            {GLYPH.O} rival
          </Text>
        </Text>
      </Box>
    ),
  };
}

/** Biggest tile size that fits, and whether a side panel fits next to the board. */
function pickLayout(cols: number, rows: number): { T: number; side: boolean } {
  for (let T = 24; T >= 6; T--)
    if (boardRows(T) <= rows && boardCols(T) + 3 + 26 <= cols) return { T, side: true };
  for (let T = 24; T >= 5; T--) if (boardRows(T) <= rows - 2 && boardCols(T) <= cols) return { T, side: false };
  return { T: 5, side: false };
}

function TicTacToe({ onExit }: GameProps) {
  const area = useGameArea();
  const f = useFrame(FRAME_MS);
  const [last, setLast] = useState(-1);
  const [lastAt, setLastAt] = useState(0);
  const [winAt, setWinAt] = useState(0);
  const [phase, setPhase] = useState<Phase>('select');
  const [opponent, setOpponent] = useState<Opponent>({ kind: 'local', level: 'normal' });
  /** 'Bot' for the built-in engine, 'Claude' only when the player chose Real Claude (DEC-5, CL-02). */
  const who = opponentName(opponent);
  const [board, setBoard] = useState<Board>(emptyBoard);
  const [turn, setTurn] = useState<'human' | 'claude'>('human');
  const [round, setRound] = useState(0);
  const [cursor, setCursor] = useState(4);
  const [say, setSay] = useState(banter('greet'));
  const [thinking, setThinking] = useState(false);
  const [tally, setTally] = useState({ human: 0, claude: 0, draw: 0 });
  const [history, setHistory] = useState<Outcome[]>([]);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [award, setAward] = useState<Award | undefined>(undefined);

  const win = winner(board);

  // Keys can arrive faster than React re-renders (key repeat, →↓⏎ in one burst). The input handler
  // works from this live copy of the state it reads, which every update below keeps in step.
  const live = useRef({ phase, board, turn, cursor, round });
  live.current = { phase, board, turn, cursor, round };
  const moveCursor = (i: number) => {
    live.current.cursor = i;
    setCursor(i);
  };

  function startRound(r: number) {
    live.current = { ...live.current, phase: 'play', board: emptyBoard(), cursor: 4, round: r, turn: r % 2 === 0 ? 'human' : 'claude' };
    setBoard(emptyBoard());
    setOutcome(null);
    setAward(undefined);
    setLast(-1);
    setCursor(4);
    setRound(r);
    // Alternate who goes first each round.
    setTurn(r % 2 === 0 ? 'human' : 'claude');
    setPhase('play');
  }

  function finish(b: Board) {
    const w = winner(b);
    if (!w && !isFull(b)) return false;
    const o: Outcome = w ? (w.mark === HUMAN ? 'human' : 'claude') : 'draw';
    setOutcome(o);
    setWinAt(Date.now());
    setTally((t) => ({ ...t, [o]: t[o] + 1 }));
    setHistory((h) => [...h, o]);
    recordResult(game.id, o === 'human' ? 'win' : o === 'claude' ? 'loss' : 'draw');
    setAward(recentAward());
    setSay(banter(o === 'human' ? 'humanWins' : o === 'claude' ? 'claudeWins' : 'draw'));
    live.current.phase = 'over';
    setPhase('over');
    return true;
  }

  function place(cell: number, mark: Mark) {
    setLast(cell);
    setLastAt(Date.now());
    const nb = [...live.current.board];
    nb[cell] = mark;
    live.current.board = nb;
    setBoard(nb);
    if (!finish(nb)) {
      const next = mark === HUMAN ? 'claude' : 'human';
      live.current.turn = next;
      setTurn(next);
    }
  }

  // The opponent's turn: local engine after a short "thinking" pause, or a real model call.
  useEffect(() => {
    if (phase !== 'play' || turn !== 'claude') return;
    const ctrl = new AbortController();
    let cancelled = false;
    setThinking(true);
    if (Math.random() < 0.4) setSay(banter('thinking'));
    (async () => {
      let cell: number | undefined;
      const started = Date.now();
      if (opponent.kind === 'real') {
        const res = await claudeChooseMove({
          game: 'Tic-Tac-Toe',
          state: `${boardToText(board)}\nYou play O, the human plays X. Numbers are empty cells.`,
          legalMoves: freeCells(board).map((i) => String(i + 1)),
          model: opponent.model,
          signal: ctrl.signal,
        });
        if (res) {
          cell = Number(res.move) - 1;
          if (res.say) setSay(res.say);
        }
      }
      // Local engine (also the fallback if the real model failed).
      cell ??= aiMove(board, CLAUDE, opponent.kind === 'local' ? opponent.level : 'hard');
      const wait = Math.max(0, 650 + Math.random() * 400 - (Date.now() - started));
      await new Promise((r) => setTimeout(r, wait));
      if (cancelled) return;
      setThinking(false);
      place(cell, CLAUDE);
    })();
    return () => {
      cancelled = true;
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, turn, board]);

  useGameInput((input, key) => {
    const { phase, board, turn, cursor, round } = live.current;
    if (phase === 'over') {
      if (input === 'r' || key.return || input === ' ') startRound(round + 1);
      if (input === 'q' || key.escape) onExit();
      return;
    }
    if (input === 'q' || key.escape) return onExit();
    if (turn !== 'human') return;
    const r = Math.floor(cursor / 3);
    const c = cursor % 3;
    if (key.upArrow || input === 'w' || input === 'k') moveCursor(((r + 2) % 3) * 3 + c);
    if (key.downArrow || input === 's' || input === 'j') moveCursor(((r + 1) % 3) * 3 + c);
    if (key.leftArrow || input === 'a' || input === 'h') moveCursor(r * 3 + ((c + 2) % 3));
    if (key.rightArrow || input === 'd' || input === 'l') moveCursor(r * 3 + ((c + 1) % 3));
    const n = Number(input);
    const target = n >= 1 && n <= 9 ? n - 1 : key.return || input === ' ' ? cursor : -1;
    if (target >= 0 && board[target] === null) {
      moveCursor(target);
      place(target, HUMAN);
    }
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

  // ---------- layout ----------
  const now = Date.now();
  const innerCols = area.columns - 4;
  const innerRows = area.rows - 4;
  const { T, side: sideFits } = pickLayout(innerCols, innerRows);
  const myTurn = phase === 'play' && turn === 'human';
  const free = freeCells(board);
  const scan = phase === 'play' && turn === 'claude' && free.length ? free[Math.floor(f / 4) % free.length]! : null;
  const cells = renderBoard({
    board,
    T,
    cursor: myTurn ? cursor : null,
    ghost: myTurn && board[cursor] === null ? HUMAN : null,
    last,
    age: Math.floor((now - lastAt) / FRAME_MS),
    win: win ? { line: win.line, mark: win.mark, age: Math.floor((now - winAt) / FRAME_MS) } : null,
    draw: outcome === 'draw',
    scan,
    numbers: true,
    frame: f,
  });
  const boardH = cells.length;
  const sideW = Math.max(24, Math.min(40, innerCols - boardCols(T) - 3));
  const tall = boardH >= 22;

  // ---------- side panel ----------
  const scoreCol = (label: string, value: number, color: string, w: number) => (
    <Box flexDirection="column" alignItems="center" width={w}>
      <Text color={color} bold>
        {label}
      </Text>
      {tall ? (
        <BlockText text={String(value)} from={tint(color, 0.35)} to={color} mini />
      ) : (
        <Text color={colors.cream} bold>
          {value}
        </Text>
      )}
    </Box>
  );
  const colW = Math.floor((sideW - 2) / 3);
  const chips = history.slice(-Math.max(1, Math.floor((sideW - 4) / 3)));
  const scoreboard = (
    <Box flexDirection="column" alignItems="center" borderStyle="round" borderColor={shade(game.color, 0.35)} width={sideW}>
      <Box>
        {scoreCol(`${GLYPH.X} YOU`, tally.human, MARK_COLOR.X, colW)}
        {scoreCol('DRAWS', tally.draw, colors.warning, colW)}
        {scoreCol(`${GLYPH.O} ${who.toUpperCase()}`, tally.claude, MARK_COLOR.O, colW)}
      </Box>
      {tall && (
        <Text wrap="truncate">
          {chips.length === 0 ? (
            <Text color={colors.dim}>round 1 · best of forever</Text>
          ) : (
            chips.map((h, i) => {
              const bg = h === 'human' ? MARK_COLOR.X : h === 'claude' ? MARK_COLOR.O : colors.surfaceHi;
              return (
                <Text key={i}>
                  {i > 0 && ' '}
                  <Text backgroundColor={bg} color={onColor(bg)} bold>
                    {h === 'human' ? 'W' : h === 'claude' ? 'L' : 'D'}
                  </Text>
                </Text>
              );
            })
          )}
        </Text>
      )}
    </Box>
  );

  // Turn banner: a full-width colored bar.
  const bar = (bg: string, text: string) => (
    <Text backgroundColor={bg} color={onColor(bg)} bold wrap="truncate">
      {` ${text}`.padEnd(sideW)}
    </Text>
  );
  const dots = '.'.repeat((Math.floor(f / 3) % 3) + 1).padEnd(3);
  // The opponent's own name: 'BOT' for the built-in engine (CL-02), never a fixed 'CLAUDE'.
  const turnBanner = myTurn
    ? bar(mix(shade(MARK_COLOR.X, 0.35), MARK_COLOR.X, 0.25 * pulse(f, 12)), `${GLYPH.X} YOUR TURN · tile ${cursor + 1}`)
    : bar(mix(shade(colors.claude, 0.4), colors.claude, 0.2 * pulse(f, 10)), `${spinnerFrames[f % spinnerFrames.length]} ${who.toUpperCase()} IS THINKING${dots}`);

  const resultTitle = outcome === 'human' ? 'YOU WIN!' : outcome === 'claude' ? 'DEFEAT' : 'DRAW';
  const shortTitle = outcome === 'human' ? 'WIN!' : outcome === 'claude' ? 'LOST' : 'DRAW';
  const resultColor = outcome === 'human' ? colors.success : outcome === 'claude' ? MARK_COLOR.O : colors.warning;
  const titleText = blockWidth(resultTitle, true) <= sideW - 4 ? resultTitle : shortTitle;
  const blink = f % 6 < 3;
  const result = (
    <Box flexDirection="column" alignItems="center" borderStyle="double" borderColor={mix(resultColor, colors.cream, blink ? 0 : 0.35)} width={sideW}>
      {outcome === 'human' && tall ? <Sparkles width={sideW - 4} f={f} /> : null}
      {tall ? (
        <BlockText text={titleText} from={resultColor} to={mix(resultColor, colors.cream, 0.55)} mini />
      ) : (
        <Text color={resultColor} bold>
          {resultTitle}
        </Text>
      )}
      <Text color={colors.text} wrap="truncate">
        {outcome === 'draw' ? 'Nobody blinked. Board full.' : `${outcome === 'human' ? 'You' : who} took the ${LINE_NAME(win?.line ?? [0, 1, 2])}`}
      </Text>
      {award && (
        <Text wrap="truncate">
          <Text color={colors.gold} bold>
            +{award.gained} XP{' '}
          </Text>
          <Text color={colors.dim}>LV </Text>
          <Text color={colors.cream} bold>
            {award.after.level}{' '}
          </Text>
          <Meter value={award.after.into} max={award.after.need} width={Math.max(4, sideW - 18)} />
        </Text>
      )}
      {award?.leveledUp && <Pill bg={blink ? colors.gold : colors.claude}>▲ LEVEL UP · {award.after.rank}</Pill>}
      <KeyHints
        hints={[
          { key: 'r', label: 'next round' },
          { key: 'q', label: 'menu' },
        ]}
      />
      {outcome === 'human' && tall ? <Sparkles width={sideW - 4} f={f + 3} /> : null}
    </Box>
  );

  // Perfect-play outlook from the human's side: >0 you can force a win, 0 drawn, <0 the opponent can.
  let outlook = 0;
  if (phase === 'play' && free.length) {
    const mover = turn === 'human' ? HUMAN : CLAUDE;
    const best = rankMoves(board, mover)[0]!.score;
    outlook = mover === HUMAN ? best : -best;
  }
  const outlookInfo =
    outlook > 0
      ? { c: colors.success, t: 'you can force a win!' }
      : outlook < 0
        ? { c: colors.danger, t: `${who} can force a win` }
        : { c: colors.warning, t: 'balanced · best play draws' };
  const moves = 9 - free.length;
  const stats = phase === 'play' && boardH >= 18 && (
    <Box flexDirection="column" marginTop={1} width={sideW}>
      <Text wrap="truncate">
        <Text color={colors.dim}>{'MOVES   '}</Text>
        <Meter value={moves} max={9} width={Math.max(4, sideW - 14)} from={shade(MARK_COLOR.X, 0.2)} to={MARK_COLOR.O} />
        <Text color={colors.cream} bold>
          {' '}
          {moves}
        </Text>
        <Text color={colors.dim}>/9</Text>
      </Text>
      <Text wrap="truncate">
        <Text color={colors.dim}>{'OUTLOOK '}</Text>
        <Text color={outlookInfo.c} bold>
          {outlook > 0 ? '▲ ' : outlook < 0 ? '▼ ' : '◆ '}
          {outlookInfo.t}
        </Text>
      </Text>
    </Box>
  );

  const nextStarter = (round + 1) % 2 === 0 ? 'you start' : `${who} starts`;
  const showBubble = phase !== 'over' || boardH >= 26;
  const side = (
    <Box flexDirection="column" width={sideW} height={boardH}>
      {scoreboard}
      <Box marginTop={tall ? 1 : 0}>{phase === 'over' ? result : turnBanner}</Box>
      {phase !== 'over' && tall && (
        <Text color={colors.soft} wrap="truncate">
          {myTurn ? (
            <Text>
              <Text color={colors.dim}>arrows + enter, or press </Text>
              <Text color={colors.cream} bold>
                1-9
              </Text>
            </Text>
          ) : (
            <Text color={colors.dim}>{opponent.kind === 'real' ? 'asking the model…' : 'searching every future…'}</Text>
          )}
        </Text>
      )}
      {stats}
      <Box flexGrow={1} />
      {showBubble && <OpponentBubble opponent={opponent} text={say} thinking={thinking} width={sideW} />}
      {phase === 'over' && tall && (
        <Text color={colors.dim} wrap="truncate">
          next round: <Text color={colors.soft}>{nextStarter}</Text>
        </Text>
      )}
    </Box>
  );

  return (
    <GameFrame
      title={game.title}
      icon={game.icon}
      accent={game.color}
      left={
        <Text wrap="truncate">
          <Text color={colors.dim}>ROUND </Text>
          <Text color={colors.cream} bold>
            {round + 1}
          </Text>
          <Text color={colors.dim}>{'   '}</Text>
          <Text color={MARK_COLOR.X} bold>
            {GLYPH.X} You
          </Text>
          <Text color={colors.dim}>{'  vs  '}</Text>
          <Text color={MARK_COLOR.O} bold>
            {GLYPH.O} {opponentLabel(opponent)}
          </Text>
        </Text>
      }
      right={
        phase === 'over' ? (
          <Text color={resultColor} bold>
            {resultTitle}
          </Text>
        ) : (
          <Text color={myTurn ? MARK_COLOR.X : colors.claudeLight} bold>
            {myTurn ? 'Your move' : `${who} is thinking…`}
          </Text>
        )
      }
      hints={
        phase === 'over'
          ? [
              { key: 'r', label: 'next round' },
              { key: 'q', label: 'menu' },
            ]
          : [
              { key: '←↑↓→', label: 'move' },
              { key: 'enter', label: 'place' },
              { key: '1-9', label: 'quick place' },
              { key: 'q', label: 'menu' },
            ]
      }
    >
      <Box flexDirection={sideFits ? 'row' : 'column'} alignItems="center">
        <Grid cells={cells} />
        {sideFits ? (
          <Box marginLeft={3}>{side}</Box>
        ) : (
          <Box>{phase === 'over' ? <Text color={resultColor} bold>{` ${resultTitle} · r next · q menu `}</Text> : turnBanner}</Box>
        )}
      </Box>
    </GameFrame>
  );
}

export const game: GameDef = {
  id: 'tic-tac-toe',
  title: 'Tic-Tac-Toe',
  icon: '✕',
  color: '#6FB3E8',
  category: 'board',
  tagline: 'Three in a row. Quick and sharp.',
  description: 'The quickest duel there is. Rounds alternate who starts. On hard, the bot never loses: can you force a draw?',
  controls: '←↑↓→ move · enter place · 1-9 quick place',
  vsClaude: true,
  component: TicTacToe,
};
