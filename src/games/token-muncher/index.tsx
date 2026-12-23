import { Box, Text } from 'ink';
import React, { useReducer, useRef, useState } from 'react';
import { getRecord, recordScore } from '../../core/scores.js';
import { BlockText } from '../../ui/BlockFont.js';
import { GameFrame, KeyHints, Meter, Pill, ResultPanel, Rule, Stat, type Hint } from '../../ui/components.js';
import { Grid } from '../../ui/Grid.js';
import { useGameArea, useGameInput, useGameLoop } from '../../ui/hooks.js';
import { colors, mix } from '../../ui/theme.js';
import type { GameDef, GameProps } from '../types.js';
import { BONUSES, BUGS, DEBUGGER_POINTS, TOKEN_POINTS, bonusKind, newGame, setWant, tick, type Dir, type State } from './logic.js';
import { MAZES } from './mazes.js';
import { LIFE, buildFrame, fmt, frameSize } from './render.js';
import { buildTitle } from './title.js';

const ACCENT = '#F2D45C';
const SIDEBAR_W = 28;

const KEY_DIRS: Record<string, Dir> = { w: 'up', k: 'up', s: 'down', j: 'down', a: 'left', h: 'left', d: 'right', l: 'right' };

const seed = () => (Date.now() ^ (Math.random() * 0x7fffffff)) | 0;

type Mode = 'big' | 'side' | 'frame' | 'bare' | 'small';

/** Pick the roomiest layout that fits: big pixels + top HUD, side panel, plain frame, or bare. */
function pickMode(columns: number, rows: number): Mode {
  const m = { w: MAZES[0]!.rows[0]!.length, h: MAZES[0]!.rows.length };
  const s1 = frameSize(m, 1);
  const s2 = frameSize(m, 2);
  const cw = columns - 4;
  const ch = rows - 3;
  if (cw >= s2.cols && ch >= s2.rows + 4) return 'big';
  if (cw >= s1.cols + 3 + SIDEBAR_W && ch >= s1.rows) return 'side';
  if (cw >= s1.cols && ch >= s1.rows + 1) return 'frame';
  if (columns >= s1.cols + 1 && rows >= s1.rows + 2) return 'bare';
  return 'small';
}

function TokenMuncher({ onExit }: GameProps) {
  const area = useGameArea();
  const [, render] = useReducer((n: number) => n + 1, 0);
  const g = useRef<State>(newGame(seed()));
  const best = useRef(getRecord(game.id).best ?? 0);
  const newBest = useRef(false);
  const [paused, setPausedState] = useState(false);
  // Keys can arrive faster than React re-renders (key repeat, several keys in one burst): the input
  // handler reads and writes the live pause flag in this ref, not the one its render saw.
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const setPaused = (p: boolean) => {
    pausedRef.current = p;
    setPausedState(p);
  };
  // The start screen shows until the first key; the game clock only runs once it is dismissed.
  const [started, setStartedState] = useState(false);
  const startedRef = useRef(started);
  startedRef.current = started;
  const setStarted = (v: boolean) => {
    startedRef.current = v;
    setStartedState(v);
  };
  const titleT = useRef(0);

  const mode = pickMode(area.columns, area.rows);
  const fits = mode !== 'small';

  useGameLoop(
    (dt) => {
      if (!started) {
        titleT.current += dt;
        render();
        return;
      }
      const s = g.current;
      tick(s, dt);
      if (s.events.includes('gameover')) {
        newBest.current = recordScore(game.id, s.score) && s.score > 0;
        best.current = Math.max(best.current, s.score);
      }
      render();
    },
    30,
    (!paused || !started) && fits,
  );

  function restart() {
    g.current = newGame(seed());
    newBest.current = false;
    best.current = getRecord(game.id).best ?? 0;
    setPaused(false);
    render();
  }

  useGameInput((input, key) => {
    const s = g.current;
    if (input === 'q' || key.escape) return onExit();
    const dirKey: Dir | undefined = key.upArrow ? 'up' : key.downArrow ? 'down' : key.leftArrow ? 'left' : key.rightArrow ? 'right' : KEY_DIRS[input];
    if (!startedRef.current) {
      if (input === ' ' || key.return || dirKey) {
        if (dirKey) setWant(s, dirKey);
        setStarted(true);
      }
      return;
    }
    if (s.phase === 'over') {
      if ((input === 'r' || key.return || input === ' ') && s.phaseT > 400) restart();
      return;
    }
    if (input === 'p' || input === ' ') {
      setPaused(!pausedRef.current);
      return;
    }
    if (pausedRef.current) return;
    let d: Dir | undefined = KEY_DIRS[input];
    if (key.upArrow) d = 'up';
    if (key.downArrow) d = 'down';
    if (key.leftArrow) d = 'left';
    if (key.rightArrow) d = 'right';
    if (d) setWant(s, d);
  });

  const s = g.current;
  const s1 = frameSize({ w: MAZES[0]!.rows[0]!.length, h: MAZES[0]!.rows.length }, 1);

  if (!fits) {
    return (
      <Box width={area.columns} height={area.rows} alignItems="center" justifyContent="center" flexDirection="column">
        <Text color={ACCENT} bold>
          {game.icon} {game.title}
        </Text>
        <Text color={colors.soft}>
          Enlarge your terminal to at least {s1.cols + 1}×{s1.rows + 4} to play.
        </Text>
        <Text color={colors.dim}>q to go back</Text>
      </Box>
    );
  }

  const shownBest = Math.max(best.current, s.score);
  const hints: Hint[] = [
    { key: '←↑↓→', label: 'move' },
    { key: 'p', label: paused ? 'resume' : 'pause' },
    { key: 'q', label: 'menu' },
  ];

  if (!started) {
    return (
      <GameFrame
        title={game.title}
        icon={game.icon}
        accent={ACCENT}
        hints={[
          { key: 'space', label: 'start' },
          { key: '←↑↓→', label: 'move' },
          { key: 'q', label: 'menu' },
        ]}
      >
        <Grid cells={buildTitle(area.columns - 4, area.rows - 3, titleT.current, best.current)} />
      </GameFrame>
    );
  }

  if (s.phase === 'over') {
    return (
      <GameFrame title={game.title} icon={game.icon} accent={ACCENT}>
        <ResultPanel
          title="GAME OVER"
          color={newBest.current ? colors.gold : colors.claude}
          lines={[
            <Text key="sub" color={colors.soft}>
              Reached level {s.level} · {s.maze.def.name}
            </Text>,
            <Text key="score">
              <Text color={colors.dim}>SCORE </Text>
              <Text color={ACCENT} bold>
                {fmt(s.score)}
              </Text>
              <Text color={colors.dim}>{'   BEST '}</Text>
              <Text color={newBest.current ? colors.gold : colors.text} bold>
                {fmt(shownBest)}
              </Text>
            </Text>,
            ...(s.collected.length
              ? [
                  <Text key="bonus">
                    <Text color={colors.dim}>BONUSES </Text>
                    <Collected s={s} />
                  </Text>,
                ]
              : []),
            ...(newBest.current
              ? [
                  <Text key="nb" color={colors.gold} bold>
                    ✦ NEW BEST! ✦
                  </Text>,
                ]
              : []),
          ]}
        />
      </GameFrame>
    );
  }

  const scale = mode === 'big' ? 2 : 1;
  const cells = buildFrame(s, { paused, best: best.current, newBest: newBest.current, scale, compact: mode === 'frame' || mode === 'bare' });

  if (mode === 'bare') {
    // Tiny terminals: no frame, just a header line, the maze and the key hints.
    return (
      <Box flexDirection="column" width={area.columns} height={area.rows} alignItems="center">
        <Text wrap="truncate">
          <Pill bg={ACCENT}>
            {game.icon} {game.title}
          </Pill>
          <Text>{'  '}</Text>
          <Stat label="Score" value={fmt(s.score)} color={ACCENT} />
          <Stat label="Best" value={fmt(shownBest)} />
          <Stat label="Lv" value={s.level} color={colors.claudeLight} />
        </Text>
        <Grid cells={cells} />
        <KeyHints hints={hints} />
      </Box>
    );
  }

  return (
    <GameFrame
      title={game.title}
      icon={game.icon}
      accent={ACCENT}
      right={
        mode === 'frame' ? (
          <Text>
            <Stat label="Score" value={fmt(s.score)} color={ACCENT} />
            <Stat label="Best" value={fmt(shownBest)} color={colors.cream} />
            <Stat label="Level" value={s.level} color={colors.claudeLight} />
          </Text>
        ) : undefined
      }
      hints={hints}
    >
      {mode === 'big' ? (
        <Box flexDirection="column" alignItems="center">
          <TopBar s={s} best={shownBest} width={cells[0]!.length} />
          <Box marginTop={1}>
            <Grid cells={cells} />
          </Box>
        </Box>
      ) : (
        <Box flexDirection="row" alignItems="center">
          <Grid cells={cells} />
          {mode === 'side' && <Sidebar s={s} best={shownBest} tall={area.rows - 3 >= 28} />}
        </Box>
      )}
    </GameFrame>
  );
}

// ─── HUD pieces ────────────────────────────────────────────────────────────────

/** A bug's face, as in the maze: two cells of body color with white eyes. */
function BugFace({ color }: { color: string }) {
  return (
    <Text backgroundColor={color} color="#FFFFFF" bold>
      ••
    </Text>
  );
}

function Lives({ n }: { n: number }) {
  return (
    <Text>
      <Text color={LIFE} bold>
        {'✻ '.repeat(Math.min(n, 6)).trim()}
      </Text>
      {n > 6 && <Text color={colors.cream}> +{n - 6}</Text>}
      {n <= 0 && <Text color={colors.danger}>last life</Text>}
    </Text>
  );
}

/** Debugger timer while it runs, otherwise the bonus item this level can drop. */
function PowerOrBonus({ s, width }: { s: State; width: number }) {
  if (s.frightT > 0) {
    const ending = s.frightT < 2000 && Math.floor(s.time / 180) % 2 === 0;
    return (
      <Text>
        <Text backgroundColor={ending ? colors.cream : '#5EE0F0'} color="#08262B" bold>
          {' DEBUGGER '}
        </Text>
        <Text> </Text>
        <Meter value={s.frightT} max={s.frightTotal} width={Math.max(4, width - 12)} from="#5EE0F0" to="#E9FBFF" />
      </Text>
    );
  }
  const info = BONUSES[bonusKind(s.level)]!;
  const out = s.bonus !== null;
  return (
    <Text wrap="truncate">
      <Text color={colors.dim}>BONUS </Text>
      <Text backgroundColor={out ? info.color : undefined} color={out ? '#1A1410' : info.color} bold>
        {` ${info.glyph} `}
      </Text>
      <Text color={out ? colors.cream : colors.soft} bold={out}>
        {' '}
        {info.name}
      </Text>
      <Text color={colors.dim}> {info.points}</Text>
      {out && <Text color={colors.gold}> ◂ out now!</Text>}
    </Text>
  );
}

function Collected({ s }: { s: State }) {
  const got = s.collected.slice(-8);
  if (!got.length) return <Text color={colors.dim}>no bonuses yet</Text>;
  return (
    <Text>
      {got.map((k, i) => (
        <Text key={i} color={BONUSES[k]!.color} bold>
          {BONUSES[k]!.glyph}{' '}
        </Text>
      ))}
    </Text>
  );
}

/** A section header: bold label followed by a fading rule. */
function Header({ label, color, width }: { label: string; color: string; width: number }) {
  return (
    <Text wrap="truncate">
      <Text color={color} bold>
        {label}{' '}
      </Text>
      <Rule width={Math.max(0, width - label.length - 1)} from={mix(color, SIDE_BG, 0.4)} to={SIDE_BG} />
    </Text>
  );
}

/** Tokens munched this level, as a gradient meter in the maze's own colors. */
function TokenMeter({ s, width }: { s: State; width: number }) {
  const [wa, wb] = s.maze.def.wall;
  const pct = Math.floor((s.eaten / Math.max(1, s.maze.total)) * 100);
  return (
    <Text wrap="truncate">
      <Text color={colors.dim}>{'TOKENS '}</Text>
      <Meter value={s.eaten} max={s.maze.total} width={Math.max(4, width - 12)} from={wa} to={wb} empty={mix(SIDE_BG, wa, 0.25)} />
      <Text color={colors.text} bold>
        {' '}
        {String(pct).padStart(3)}%
      </Text>
    </Text>
  );
}

const SIDE_BG = colors.surface;

function Sidebar({ s, best, tall }: { s: State; best: number; tall: boolean }) {
  const wall = s.maze.def.wall[0];
  const w = SIDEBAR_W - 2;
  const beating = s.score >= best && s.score > 0;
  return (
    <Box flexDirection="column" marginLeft={3} width={SIDEBAR_W} backgroundColor={SIDE_BG} paddingX={1} paddingY={tall ? 1 : 0}>
      <Header label="SCORE" color={ACCENT} width={w} />
      <BlockText text={String(s.score)} mini from={ACCENT} to={colors.cream} />
      <Text>
        <Text color={colors.dim}>BEST </Text>
        <Text color={beating ? colors.gold : colors.cream} bold>
          {fmt(best)}
        </Text>
        {beating && <Text color={colors.gold}>{'  ▲ new record'}</Text>}
      </Text>
      <Box marginTop={1}>
        <Text wrap="truncate">
          <Pill bg={wall}>LEVEL {s.level}</Pill>
          <Text color={colors.text} bold>
            {' '}
            {s.maze.def.name}
          </Text>
        </Text>
      </Box>
      <TokenMeter s={s} width={w} />
      <Text>
        <Text color={colors.dim}>{'LIVES  '}</Text>
        <Lives n={s.lives} />
      </Text>
      <PowerOrBonus s={s} width={w} />
      <Box marginTop={1} flexDirection="column">
        <Header label="THE BUGS" color={colors.soft} width={w} />
        {BUGS.map((b) => (
          <Box key={b.name} flexDirection="column">
            <Text wrap="truncate">
              <BugFace color={b.color} />
              <Text color={colors.cream} bold>
                {' '}
                {b.name}
              </Text>
            </Text>
            {tall && <Text color={colors.soft}>{'   '}{b.role}</Text>}
          </Box>
        ))}
      </Box>
      {tall && (
        <Box marginTop={1} flexDirection="column">
          <Header label="MUNCH" color={colors.soft} width={w} />
          <Text>
            <Text color="#C9B79C">{' • '}</Text>
            <Text color={colors.text}>{'token'.padEnd(14)}</Text>
            <Text color={colors.cream} bold>
              {String(TOKEN_POINTS).padStart(9)}
            </Text>
          </Text>
          <Text>
            <Text color="#5EE0F0" bold>
              {' ● '}
            </Text>
            <Text color={colors.text}>{'Debugger'.padEnd(14)}</Text>
            <Text color={colors.cream} bold>
              {String(DEBUGGER_POINTS).padStart(9)}
            </Text>
          </Text>
          <Text>
            <BugFace color="#3E63E8" />
            <Text color={colors.text}>{' scared bug'.padEnd(13)}</Text>
            <Text color={colors.cream} bold>
              {'200-1600'.padStart(9)}
            </Text>
          </Text>
          <Box marginTop={1}>
            <Collected s={s} />
          </Box>
        </Box>
      )}
    </Box>
  );
}

/** HUD strip above the big maze. */
function TopBar({ s, best, width }: { s: State; best: number; width: number }) {
  const wall = s.maze.def.wall[0];
  return (
    <Box width={width} justifyContent="space-between">
      <Box>
        <BlockText text={String(s.score)} mini from={ACCENT} to={colors.cream} />
        <Box flexDirection="column" marginLeft={2}>
          <Text color={colors.dim} bold>
            SCORE
          </Text>
          <Text> </Text>
          <Text>
            <Text color={colors.dim}>BEST </Text>
            <Text color={s.score >= best && s.score > 0 ? colors.gold : colors.cream} bold>
              {fmt(best)}
            </Text>
          </Text>
        </Box>
      </Box>
      <Box flexDirection="column" width={44}>
        <Text wrap="truncate">
          <Pill bg={wall}>LEVEL {s.level}</Pill>
          <Text color={colors.text} bold>
            {' '}
            {s.maze.def.name}
          </Text>
        </Text>
        <Lives n={s.lives} />
        <PowerOrBonus s={s} width={44} />
      </Box>
      <Box flexDirection="column">
        {[0, 2].map((i) => (
          <Text key={i}>
            {BUGS.slice(i, i + 2).map((b) => (
              <Text key={b.name}>
                <BugFace color={b.color} />
                <Text color={colors.text}> {b.name.padEnd(15)}</Text>
              </Text>
            ))}
          </Text>
        ))}
        <Collected s={s} />
      </Box>
    </Box>
  );
}

export const game: GameDef = {
  id: 'token-muncher',
  title: 'Token Muncher',
  icon: '◉',
  color: '#F2D45C',
  category: 'arcade',
  tagline: 'Gobble tokens, dodge the bugs.',
  description:
    'You are a spark racing through a maze, munching tokens while four bugs hunt you. Grab a Debugger to turn the tables and squash them.',
  controls: '←↑↓→ / WASD / hjkl move · p pause',
  vsClaude: false,
  component: TokenMuncher,
};


