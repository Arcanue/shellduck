import { Box, Text } from 'ink';
import React from 'react';
import type { Alert } from './alerts.js';
import { BlockText } from '../ui/BlockFont.js';
import { KeyHints, Pill, Sparkles } from '../ui/components.js';
import { useFrame, useGameArea, useKeys } from '../ui/hooks.js';
import { colors, formatDuration, mix, shade } from '../ui/theme.js';

export type { Alert };

/** Full-screen "Claude is done!" alert. The game stays mounted (and paused) underneath. */
export function DoneAlert({
  alert,
  others = [],
  canFocusClaude,
  onBackToClaude,
  onKeepPlaying,
  onQuit,
}: {
  alert: Alert;
  /** Earlier alerts from other Claude terminals, still unanswered. */
  others?: Alert[];
  canFocusClaude: boolean;
  onBackToClaude: () => void;
  onKeepPlaying: () => void;
  onQuit: () => void;
}) {
  const area = useGameArea();
  const f = useFrame(90);
  const isDone = alert.kind === 'done';
  const accent = isDone ? colors.success : colors.warning;
  const blink = f % 10 < 5;

  useKeys((input, key) => {
    if (key.return) onBackToClaude();
    else if (input === 'c' || input === ' ') onKeepPlaying();
    else if (input === 'q' || key.escape) onQuit();
  });

  const s = alert.session;
  const took = s.finishedAt ? formatDuration(s.finishedAt - s.startedAt) : undefined;
  const big = isDone ? 'DONE!' : 'HEY!';
  const fits = area.columns >= 34 && area.rows >= 16;

  return (
    <Box
      width={area.columns}
      height={area.rows}
      borderStyle="double"
      borderColor={blink ? accent : colors.claude}
      flexDirection="column"
      alignItems="center"
      justifyContent="center"
    >
      <Sparkles width={Math.min(64, area.columns - 6)} f={f} glyphs="✻✶✳✢·✦" />
      <Box marginY={1}>
        {fits ? (
          <BlockText
            text={big}
            from={isDone ? colors.claude : colors.warning}
            to={isDone ? colors.success : colors.claudeLight}
            shine={(f % 30) - 5}
            shadow={shade(accent, 0.8)}
          />
        ) : (
          <Text bold color={accent}>
            {big}
          </Text>
        )}
      </Box>
      <Text bold color={colors.cream}>
        {isDone ? 'Claude finished working on ' : 'Claude needs your input in '}
        <Text color={colors.claude}>{s.project}</Text>
      </Text>
      {isDone && took && (
        <Box marginTop={1}>
          <Pill bg={mix(accent, colors.bg, 0.6)} color={colors.cream}>
            ◷ took {took}
          </Pill>
        </Box>
      )}
      {!isDone && s.message && (
        <Box width={Math.min(60, area.columns - 4)} justifyContent="center">
          <Text color={colors.text} wrap="wrap">
            “{s.message}”
          </Text>
        </Box>
      )}
      {others.length > 0 && (
        <Box marginTop={1}>
          <Text color={colors.soft} wrap="truncate">
            {'also '}
            {others.map((o, i) => (
              <Text key={o.session.sessionId}>
                {i > 0 && <Text color={colors.faint}>{' · '}</Text>}
                <Text color={o.kind === 'done' ? colors.success : colors.warning} bold>
                  {o.kind === 'done' ? '● ' : '▲ '}
                </Text>
                <Text color={colors.text}>{o.session.project}</Text>
                <Text color={colors.dim}>{o.kind === 'done' ? ' done' : ' needs you'}</Text>
              </Text>
            ))}
          </Text>
        </Box>
      )}
      <Box marginTop={1}>
        <Sparkles width={Math.min(64, area.columns - 6)} f={f + 4} glyphs="✻✶✳✢·✦" />
      </Box>
      <Box marginTop={1}>
        <KeyHints
          hints={[
            { key: 'enter', label: canFocusClaude ? 'back to Claude' : 'quit & go back' },
            { key: 'c', label: 'keep playing' },
            { key: 'q', label: 'quit' },
          ]}
        />
      </Box>
    </Box>
  );
}
