import { Box, Text } from 'ink';
import React, { useReducer, useRef } from 'react';
import { getRecord, recordScore } from '../../core/scores.js';
import { GameFrame, ResultPanel, type Hint } from '../../ui/components.js';
import { Grid } from '../../ui/Grid.js';
import { useGameArea, useGameInput, useGameLoop } from '../../ui/hooks.js';
import { colors } from '../../ui/theme.js';
import type { GameDef, GameProps } from '../types.js';
import { SKY_NAMES, autopilotWantsFlap, medalFor, nextMedal, skyPhase } from './logic.js';
import { PixelGrid } from './PixelGrid.js';
import { buildFrame, medalArt } from './render.js';
import { doFlap, layoutFor, newScene, tickScene, type Scene } from './scene.js';

const FPS = 30;
/**
 * Screenshot/demo aid: CLOUD_HOPPER_AUTOPILOT=<n> makes Cinder fly itself until it scores n points,
 * then lets it fall. Unset in normal play.
 */
const AUTOPILOT = Number(process.env.CLOUD_HOPPER_AUTOPILOT ?? 0);
const ACCENT = '#FF9A4D';

function CloudHopper({ onExit }: GameProps) {
  const area = useGameArea();
  const cols = area.columns - 4;
  const rows = area.rows - 3;
  const lay = layoutFor(cols, rows);
  const ref = useRef<Scene | null>(null);
  if (!ref.current) ref.current = newScene(getRecord(game.id).best ?? 0, lay);
  const sc = ref.current;
  const [, force] = useReducer((x: number) => x + 1, 0);
  const tooSmall = cols < 40 || rows < 12;

  const restart = () => {
    const cur = ref.current!;
    ref.current = newScene(Math.max(cur.best, cur.s.score), lay);
    force();
  };

  useGameLoop(
    (dt) => {
      // React runs in development mode here and records a performance.measure (with props) for
      // every component render; Node buffers those forever. Drop them so long runs stay small.
      if (++sc.frames % 30 === 0) {
        performance.clearMeasures();
        performance.clearMarks();
      }
      if (AUTOPILOT > 0 && sc.s.score < AUTOPILOT && autopilotWantsFlap(sc.s)) doFlap(sc);
      const events = tickScene(sc, dt, lay, Math.random);
      for (const e of events) {
        if (e.type === 'crash') {
          const score = sc.s.score;
          const isBest = recordScore(game.id, score);
          sc.newBest = isBest && score > 0;
        }
      }
      force();
    },
    FPS,
    !sc.paused && !tooSmall,
  );

  useGameInput((input, key) => {
    const lower = input.toLowerCase();
    if (key.escape || lower === 'q') return onExit();
    // Keys can arrive faster than React re-renders: after a restart earlier in the same burst
    // (r↑, or ⏎⏎ on the result card), this render's `sc` is the old scene, so use the live one.
    const sc = ref.current!;
    const s = sc.s;
    const flapKey = key.upArrow || key.return || lower.includes(' ') || lower === 'w' || lower === 'k';
    if (sc.over) {
      if ((lower === 'r' || flapKey) && sc.overT > 0.4) restart();
      return;
    }
    if (lower === 'r' && s.phase !== 'ready') return restart();
    if (lower === 'p' && s.phase === 'play') {
      sc.paused = !sc.paused;
      return force();
    }
    if (sc.paused) return;
    if (flapKey && s.phase !== 'dead') {
      doFlap(sc);
      force();
    }
  });

  if (tooSmall) {
    return (
      <GameFrame title={game.title} icon={game.icon} accent={ACCENT} hints={[{ key: 'q', label: 'menu' }]}>
        <Text color={colors.warning}>Cloud Hopper needs a slightly bigger terminal.</Text>
        <Text color={colors.soft}>
          Enlarge it to at least 44×16 (now {area.columns}×{area.rows + 2}).
        </Text>
      </GameFrame>
    );
  }

  const s = sc.s;
  const cells = buildFrame(sc, lay);
  const hints: Hint[] = sc.over
    ? [
        { key: 'r/space', label: 'fly again' },
        { key: 'q', label: 'menu' },
      ]
    : s.phase === 'ready'
      ? [
          { key: 'space/↑', label: 'flap & start' },
          { key: 'q', label: 'menu' },
        ]
      : sc.paused
        ? [
            { key: 'p', label: 'resume' },
            { key: 'r', label: 'restart' },
            { key: 'q', label: 'menu' },
          ]
        : [
            { key: 'space/↑', label: 'flap' },
            { key: 'p', label: 'pause' },
            { key: 'r', label: 'restart' },
            { key: 'q', label: 'menu' },
          ];
  const title = s.phase === 'ready' || lay.panelW > 0 ? game.title : `${game.title} · ${SKY_NAMES[skyPhase(s.score)]}`;

  return (
    <GameFrame title={title} icon={game.icon} accent={ACCENT} hints={hints}>
      <Box width={cols} height={rows} flexDirection="column">
        <PixelGrid cells={cells} />
        {sc.over && (
          <Box position="absolute" width={cols} height={rows} alignItems="center" justifyContent="center">
            <Box backgroundColor={colors.bg}>
              <ResultCard sc={sc} rows={rows} />
            </Box>
          </Box>
        )}
      </Box>
    </GameFrame>
  );
}

function ResultCard({ sc, rows }: { sc: Scene; rows: number }) {
  const score = sc.s.score;
  const best = Math.max(sc.best, score);
  const medal = medalFor(score);
  const next = nextMedal(score);
  const f = Math.floor(sc.overT * 8);
  const roomy = rows >= 24;
  const stats = (
    <Box flexDirection="column">
      <Text>
        <Text color={colors.dim}>SCORE </Text>
        <Text color={colors.cream} bold>
          {score}
        </Text>
        <Text color={colors.dim}>{'   BEST '}</Text>
        <Text color={sc.newBest ? colors.gold : colors.text} bold>
          {best}
        </Text>
      </Text>
      {medal ? (
        <Text color={medal.color} bold>
          {medal.name} medal
        </Text>
      ) : (
        <Text color={colors.soft}>no medal yet</Text>
      )}
      {next && <Text color={colors.soft}>{next.at - score} more for {next.name}</Text>}
    </Box>
  );
  const lines = [
    roomy ? (
      <Box key="m" flexDirection="row" alignItems="center">
        <Grid cells={medalArt(medal, f, colors.bg)} />
        <Box marginLeft={3}>{stats}</Box>
      </Box>
    ) : (
      <Box key="m">{stats}</Box>
    ),
    <Text key="b">
      <Text color={colors.soft}>{sc.s.cause === 'ground' ? 'Cinder dipped too low.' : 'Cinder clipped a crystal spire.'}</Text>
      {sc.newBest && sc.best > 0 && (
        <Text color={colors.gold} bold>
          {`  ✦ beat ${sc.best} by ${score - sc.best}`}
        </Text>
      )}
    </Text>,
  ];
  return (
    <ResultPanel
      title={sc.newBest ? 'NEW BEST!' : 'GAME OVER'}
      color={sc.newBest ? colors.gold : colors.danger}
      lines={lines}
      hints={[
        { key: 'r', label: 'fly again' },
        { key: 'space', label: 'retry' },
        { key: 'q', label: 'menu' },
      ]}
    />
  );
}

export const game: GameDef = {
  id: 'cloud-hopper',
  title: 'Cloud Hopper',
  icon: '✦',
  color: ACCENT,
  category: 'arcade',
  tagline: 'One button. Endless sky. Flap!',
  description:
    'Guide Cinder, a tiny ember spark-bird, through gaps between floating crystal spires. The sky turns from day to sunset to starry night as your score climbs, with medals to win along the way.',
  controls: 'space / ↑ / W / enter flap · p pause · r restart · q menu',
  vsClaude: false,
  component: CloudHopper,
};
