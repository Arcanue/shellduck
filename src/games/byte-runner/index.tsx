import { Box, Text } from 'ink';
import React, { useReducer, useRef } from 'react';
import { GameFrame, ResultPanel, type Hint } from '../../ui/components.js';
import { getRecord, recordScore } from '../../core/scores.js';
import { Grid } from '../../ui/Grid.js';
import { useGameArea, useGameInput, useGameLoop } from '../../ui/hooks.js';
import { colors } from '../../ui/theme.js';
import type { GameDef, GameProps } from '../types.js';
import { LEVELS } from './levels.js';
import { pressDir, pressDown, pressJump } from './logic.js';
import { advance, buildFrame, fmt, layout, newSim, startGame, tick, type Sim } from './scene.js';

const FPS = 30;

// ---------------------------------------------------------------- component

function ByteRunner({ onExit }: GameProps) {
  const area = useGameArea();
  const sim = useRef<Sim>(null as unknown as Sim);
  if (!sim.current) sim.current = newSim({ best: getRecord('byte-runner').best ?? 0, record: (score) => recordScore('byte-runner', score), rand: Math.random });
  const [, force] = useReducer((x: number) => x + 1, 0);
  const s = sim.current;
  const cols = area.columns - 4;
  const rows = area.rows - 3;
  const tooSmall = cols < 56 || rows < 13;
  layout(s, cols, rows);

  useGameLoop((dtMs) => {
    if (s.paused || tooSmall) return;
    tick(s, Math.min(50, dtMs) / 1000);
    force();
  }, FPS);

  useGameInput((input, key) => {
    const lower = input.toLowerCase();
    if (key.escape || lower === 'q') return onExit();
    const jump = key.upArrow || lower.includes(' ') || lower.includes('w') || lower.includes('k');
    const confirm = key.return || lower.includes(' ');
    switch (s.phase) {
      case 'title':
        if (confirm || jump) startGame(s);
        break;
      case 'over':
      case 'victory':
        if ((lower === 'r' || key.return) && s.phaseT > 0.5) startGame(s);
        break;
      case 'clear':
        if ((confirm || jump) && s.phaseT > 1.2) advance(s);
        break;
      case 'intro':
      case 'play': {
        if (lower === 'p') {
          s.paused = !s.paused;
          break;
        }
        if (s.paused) break;
        if (s.phase === 'intro') {
          if (s.phaseT < 0.5) break;
          s.phase = 'play';
          s.phaseT = 0;
        }
        const g = s.g;
        for (const c of lower) {
          if (c === 'a' || c === 'h') pressDir(g, -1);
          if (c === 'd' || c === 'l') pressDir(g, 1);
          if (c === 's' || c === 'j') pressDown(g);
        }
        if (key.leftArrow) pressDir(g, -1);
        if (key.rightArrow) pressDir(g, 1);
        if (key.downArrow) pressDown(g);
        if (jump) pressJump(g);
        break;
      }
      default:
        break;
    }
    force();
  });

  if (tooSmall) {
    return (
      <GameFrame title={game.title} icon={game.icon} accent={game.color} hints={[{ key: 'q', label: 'menu' }]}>
        <Text color={colors.warning}>Byte Runner needs a bigger terminal.</Text>
        <Text color={colors.dim}>
          Enlarge it to at least 60×18 (now {area.columns}×{area.rows + 2}).
        </Text>
      </GameFrame>
    );
  }

  const g = s.g;
  const th = g.world.def.theme;
  const inGame = s.phase !== 'title';
  const accent = inGame ? th.accent : game.color;

  if (s.phase === 'over' || s.phase === 'victory') {
    const win = s.phase === 'victory';
    const lines = [
      <Text key="sub" color={colors.soft}>
        {win ? `All ${LEVELS.length} levels deployed · zero bugs in prod` : `Crashed in level ${g.levelIndex + 1} · ${g.world.def.name}`}
      </Text>,
      <Text key="score">
        <Text color={colors.dim}>SCORE </Text>
        <Text color={colors.cream} bold>
          {fmt(g.score)}
        </Text>
        <Text color={colors.dim}>{'   BITS '}</Text>
        <Text color="#7CFFB2" bold>
          {g.bits}
        </Text>
        <Text color={colors.dim}>{'   BEST '}</Text>
        <Text color={s.newBest ? colors.gold : colors.text} bold>
          {fmt(s.best)}
        </Text>
      </Text>,
      <Text key="levels">
        <Text color={colors.dim}>LEVELS </Text>
        {LEVELS.map((l, i) => {
          const done = win || i < g.levelIndex;
          const here = !win && i === g.levelIndex;
          return (
            <Text key={i} color={done ? l.theme.accent : here ? colors.danger : colors.faint} bold={done || here}>
              {done ? '■' : here ? '◆' : '□'}{' '}
            </Text>
          );
        })}
        <Text color={colors.soft}>{win ? LEVELS.length : g.levelIndex}/{LEVELS.length} deployed</Text>
      </Text>,
      ...(s.newBest
        ? [
            <Text key="best" color={colors.gold} bold>
              ✦ NEW BEST! ✦
            </Text>,
          ]
        : []),
    ];
    return (
      <GameFrame title={game.title} icon={game.icon} accent={accent}>
        <ResultPanel title={win ? 'SHIPPED!' : 'GAME OVER'} color={win ? colors.success : s.newBest ? colors.gold : colors.danger} lines={lines} />
      </GameFrame>
    );
  }

  const hints: Hint[] =
    s.phase === 'title'
      ? [
          { key: 'space', label: 'start' },
          { key: 'q', label: 'menu' },
        ]
      : [
          { key: '←→', label: 'run' },
          { key: '↑ space', label: 'jump' },
          { key: '↓', label: 'drop' },
          { key: 'p', label: s.paused ? 'resume' : 'pause' },
          { key: 'q', label: 'menu' },
        ];

  return (
    <GameFrame title={inGame ? `${game.title} · ${g.world.def.name}` : game.title} icon={game.icon} accent={accent} hints={hints}>
      <Box>
        <Grid cells={buildFrame(s)} />
      </Box>
    </GameFrame>
  );
}

export const game: GameDef = {
  id: 'byte-runner',
  title: 'Byte Runner',
  icon: '▲',
  color: '#5B8DEF',
  category: 'arcade',
  tagline: 'Jump, stomp and ship it.',
  description:
    'A side-scrolling platformer: a tiny robot hops gaps, stomps bugs, dodges firewalls and collects bits on its way to the deploy portal. Four levels, from the boot sector to the cloud.',
  controls: '←→ / AD run · ↑ / W / space jump (twice: double jump) · ↓ drop · p pause',
  vsClaude: false,
  component: ByteRunner,
};
