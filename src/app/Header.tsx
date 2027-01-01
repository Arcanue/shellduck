import { Box, Text } from 'ink';
import React, { useMemo } from 'react';
import { levelFor, liveStreak, loadProfile } from '../core/profile.js';
import { claudeActivity } from '../core/status.js';
import { Meter } from '../ui/components.js';
import { useFrame, useTerminalSize } from '../ui/hooks.js';
import { colors, formatDuration, mix, onColor, pulse, spinnerFrames } from '../ui/theme.js';
import { useSessions } from './context.js';

/**
 * One-line top bar of the direct legacy CLI (`sudocade play`, `sudocade chess`): logo and your level on the
 * left, live Claude Code status (from the old hooks) on the right. Classic games the hub runs show no
 * header at all (App.tsx): the hub owns branding and sessions.
 */
export function Header() {
  const sessions = useSessions();
  const f = useFrame(110);
  const { columns } = useTerminalSize();
  const now = Date.now();
  const activity = claudeActivity(sessions, now);
  // Re-read the profile now and then (cheap), so XP from a finished game shows up.
  const tick = Math.floor(f / 20);
  const profile = useMemo(() => loadProfile(), [tick]);
  const lvl = levelFor(profile.xp);
  const streak = liveStreak(profile).streak;

  let status: React.ReactNode;
  let statusW = 0;
  if (activity.mode === 'attention') {
    const bg = f % 8 < 4 ? colors.warning : colors.orange;
    const text = ` ⚠ CLAUDE NEEDS YOU · ${activity.session.project} `;
    statusW = text.length;
    status = (
      <Text backgroundColor={bg} color={onColor(bg)} bold wrap="truncate">
        {text}
      </Text>
    );
  } else if (activity.mode === 'working') {
    const s = activity.session;
    const more = activity.count > 1 ? ` +${activity.count - 1}` : '';
    const time = formatDuration(now - s.startedAt);
    statusW = 22 + s.project.length + time.length + more.length;
    status = (
      <Text wrap="truncate">
        <Text color={colors.claude} bold>
          {spinnerFrames[f % spinnerFrames.length]}{' '}
        </Text>
        <Text color={colors.claudeLight} bold>
          Claude is working
        </Text>
        <Text color={colors.soft}> on {s.project} </Text>
        <Text backgroundColor={colors.surfaceHi} color={colors.cream} bold>
          {` ${time} `}
        </Text>
        <Text color={colors.dim}>{more}</Text>
      </Text>
    );
  } else if (activity.mode === 'done') {
    statusW = 20 + activity.session.project.length;
    status = (
      <Text wrap="truncate">
        <Text backgroundColor={colors.success} color={onColor(colors.success)} bold>
          {' ✓ CLAUDE IS DONE '}
        </Text>
        <Text color={colors.soft}> {activity.session.project}</Text>
      </Text>
    );
  } else {
    // Free play: no Claude session needed. A slow "breathing" badge so it feels alive, not dead.
    const t = pulse(f, 40);
    statusW = 13;
    status = (
      <Text backgroundColor={mix(colors.claudeDark, colors.claude, t)} color={colors.cream} bold>
        {' ● FREE PLAY '}
      </Text>
    );
  }

  const leftBase = [...LOGO].length;
  const showLevel = columns - statusW - leftBase >= 22;
  const showBar = columns - statusW - leftBase >= 40;
  const showStreak = streak > 0 && columns - statusW - leftBase >= 50;

  return (
    <Box width={columns} justifyContent="space-between">
      <Text wrap="truncate">
        <Logo />
        {showLevel && (
          <Text>
            <Text color={colors.dim}>{'  LV '}</Text>
            <Text color={colors.gold} bold>
              {lvl.level}
            </Text>
            {showBar && (
              <Text>
                <Text> </Text>
                <Meter value={lvl.into} max={lvl.need} width={10} />
                <Text color={colors.dim}> {lvl.rank}</Text>
              </Text>
            )}
            {showStreak && (
              <Text color={colors.orange} bold>
                {'  ✹ '}
                {streak}
              </Text>
            )}
          </Text>
        )}
      </Text>
      <Box>{status}</Box>
    </Box>
  );
}

const LOGO = ' ◆ sudocade ';

/** The wordmark: one solid badge with a soft sheen across it, so "sudocade" and "games" read as one name. */
function Logo() {
  const chars = [...LOGO];
  return (
    <Text bold>
      {chars.map((ch, i) => {
        const bg = mix(colors.claudeDark, colors.claude, 0.35 + 0.65 * Math.sin((i / (chars.length - 1)) * Math.PI));
        return (
          <Text key={i} backgroundColor={bg} color={colors.cream}>
            {ch}
          </Text>
        );
      })}
    </Text>
  );
}
