/**
 * Opponent picker for the board games (Tic-Tac-Toe, Four in a Row, Chess).
 *
 * Same choices and keys as the shared OpponentSelect (the local bot easy/normal/hard, or, in the
 * direct legacy CLI only, a real Claude model: never in a classic game the hub runs, DEC-5), but laid
 * out as a poster: the game's own animated "hero" art on the left, the headline and the option
 * cards on the right. Falls back to a stacked layout when narrow.
 */
import { Box, Text } from 'ink';
import React, { useRef, useState, type ReactNode } from 'react';
import { isClaudeCliAvailable, opponentLabel, realOpponentOffered, type ClaudeModel, type Opponent } from '../ai/claude.js';
import { loadConfig } from '../core/config.js';
import { getRecord } from '../core/scores.js';
import { GameFrame, GradientText, Headline, LOCAL_OPPONENT_OPTIONS } from './components.js';
import { useFrame, useGameArea, useGameInput } from './hooks.js';
import { colors, mix, onColor, shade } from './theme.js';

interface Option {
  label: string;
  detail: string;
  value: Opponent;
  level: number;
  color: string;
  disabled?: boolean;
}

export interface VsSelectProps {
  gameId: string;
  title: string;
  icon?: string;
  description?: string;
  accent: string;
  onSelect: (o: Opponent) => void;
  onBack: () => void;
  /**
   * Game art for the left side. Gets the most room it may use and returns its node and the width it
   * actually takes, or null if nothing fits.
   */
  hero?: (room: { width: number; height: number }, frame: number) => { width: number; node: ReactNode } | null;
}

export function VsSelect({ gameId, title, icon, description, accent, onSelect, onBack, hero }: VsSelectProps) {
  const area = useGameArea();
  const f = useFrame(110);
  const [offerReal] = useState(() => realOpponentOffered());
  const [cli] = useState(() => offerReal && isClaudeCliAvailable());
  const [defaultModel] = useState(() => loadConfig().realClaudeModel);
  const [rec] = useState(() => getRecord(gameId));
  const models: ClaudeModel[] = offerReal ? ['haiku', 'sonnet', 'opus'] : [];
  const options: Option[] = [
    ...LOCAL_OPPONENT_OPTIONS.map((o) => ({ ...o })),
    ...models.map((m, i) => ({
      label: `${m[0]!.toUpperCase()}${m.slice(1)}`,
      detail: cli ? `${m === 'haiku' ? 'quick' : m === 'sonnet' ? 'smarter, slower' : 'smartest, slowest'}${m === defaultModel ? ' · default' : ''}` : 'needs the claude CLI',
      value: { kind: 'real', model: m } as Opponent,
      level: i + 1,
      color: [colors.claudeLight, colors.claude, colors.ember][i]!,
      disabled: !cli,
    })),
  ];
  const [idx, setIdxState] = useState(1);
  // Keys can arrive faster than React re-renders (key repeat, ↓↓⏎ in one burst): the handler works
  // from the live selection in this ref, not the one its render saw.
  const idxRef = useRef(idx);
  const setIdx = (i: number) => {
    idxRef.current = i;
    setIdxState(i);
  };
  // Once a choice is made (or we leave), the rest of the burst belongs to the next screen.
  const done = useRef(false);
  const choose = (o: Opponent) => {
    done.current = true;
    onSelect(o);
  };

  useGameInput((input, key) => {
    if (done.current) return;
    if (key.escape || input === 'q') {
      done.current = true;
      return onBack();
    }
    const move = (d: number) => {
      const cur = idxRef.current;
      let i = cur;
      do i = (i + d + options.length) % options.length;
      while (options[i]!.disabled && i !== cur);
      setIdx(i);
    };
    if (key.upArrow || input === 'k') move(-1);
    if (key.downArrow || input === 'j') move(1);
    if ((key.leftArrow || key.rightArrow || key.tab) && offerReal) {
      const cur = idxRef.current;
      const target = cur < 3 ? cur + 3 : cur - 3;
      if (!options[target]?.disabled) setIdx(target);
    }
    if (key.return || input === ' ') {
      const o = options[idxRef.current]!;
      if (!o.disabled) return choose(o.value);
    }
    const n = Number(input);
    if (n >= 1 && n <= options.length && !options[n - 1]!.disabled) choose(options[n - 1]!.value);
  });

  const innerW = area.columns - 4;
  const innerH = area.rows - 4;
  const art = hero && innerH >= 20 ? hero({ width: innerW - 4 - 46, height: innerH - 1 }, f) : null;
  const hw = art?.width ?? 0;
  const withHero = !!art && hw > 0 && innerW - hw - 4 >= 46;
  const colW = withHero ? Math.min(60, innerW - hw - 4) : Math.min(innerW - 2, 100);
  const sideBySide = offerReal && !withHero && colW >= 92;
  const cardW = sideBySide ? Math.floor((colW - 2) / 2) : Math.min(colW, 58);
  const tall = innerH >= 25;

  const card = (heading: string, sub: string, color: string, offset: number) => {
    const active = idx >= offset && idx < offset + 3;
    const border = active ? mix(color, colors.cream, f % 10 < 5 ? 0 : 0.25) : colors.faint;
    return (
      <Box flexDirection="column" width={cardW} borderStyle={active ? 'bold' : 'round'} borderColor={border} paddingX={1}>
        <Text wrap="truncate">
          <Text color={active ? color : colors.soft} bold>
            {heading}
          </Text>
          <Text color={colors.dim}> · {sub}</Text>
        </Text>
        {options.slice(offset, offset + 3).map((o, i) => (
          <Row key={o.label} o={o} sel={idx === offset + i} n={offset + i + 1} width={cardW - 4} f={f} />
        ))}
      </Box>
    );
  };

  const recordLine = rec.plays ? (
    <Text>
      <Text color={colors.dim}>RECORD </Text>
      <Text color={colors.success} bold>
        {rec.wins}W{' '}
      </Text>
      <Text color={colors.danger} bold>
        {rec.losses}L{' '}
      </Text>
      <Text color={colors.warning} bold>
        {rec.draws}D
      </Text>
    </Text>
  ) : (
    <Text color={colors.dim}>first match · no record yet</Text>
  );

  const chosen = options[idx]!;
  const column = (
    <Box flexDirection="column" alignItems={withHero ? 'flex-start' : 'center'} width={colW}>
      {tall ? (
        <Headline text={title.toUpperCase()} color={accent} maxWidth={colW} shine={(f % 60) - 10} />
      ) : (
        <GradientText text={`${icon ? `${icon} ` : ''}${title}`} from={accent} to={colors.cream} />
      )}
      {description && innerH >= 24 && (
        <Box marginTop={1} width={colW}>
          <Text color={colors.soft} wrap="wrap">
            {description}
          </Text>
        </Box>
      )}
      <Box marginTop={1}>
        <Text>
          <Text color={accent} bold>
            {'▍'}
          </Text>
          <Text color={colors.cream} bold>
            {' CHOOSE YOUR OPPONENT'}
          </Text>
        </Text>
      </Box>
      <Box flexDirection={sideBySide ? 'row' : 'column'} gap={sideBySide ? 2 : 0}>
        {card('LOCAL ENGINE', 'instant · free', colors.success, 0)}
        {offerReal && card('✻ REAL CLAUDE', cli ? 'live · uses quota' : 'needs claude CLI', colors.claude, 3)}
      </Box>
      {tall && (
        <Box marginTop={1}>
          <Text wrap="truncate">
            <Text color={colors.dim}>{'press '}</Text>
            <Text backgroundColor={chosen.color} color={onColor(chosen.color)} bold>
              {' enter '}
            </Text>
            <Text color={colors.soft}> to face </Text>
            <Text color={chosen.color} bold>
              {opponentLabel(chosen.value)}
            </Text>
          </Text>
        </Box>
      )}
    </Box>
  );

  return (
    <GameFrame
      title={title}
      icon={icon}
      accent={accent}
      right={recordLine}
      hints={[
        { key: '↑↓', label: 'choose' },
        ...(offerReal ? [{ key: '←→', label: 'engine/real' }] : []),
        { key: 'enter', label: 'start' },
        { key: 'q', label: 'back' },
      ]}
    >
      {withHero ? (
        <Box flexDirection="row" alignItems="center">
          <Box width={hw} justifyContent="center">
            {art!.node}
          </Box>
          <Box marginLeft={4}>{column}</Box>
        </Box>
      ) : (
        column
      )}
    </GameFrame>
  );
}

function Row({ o, sel, n, width, f }: { o: Option; sel: boolean; n: number; width: number; f: number }) {
  const c = o.disabled ? colors.faint : o.color;
  const bg = sel ? shade(o.color, 0.62) : undefined;
  const pips = '●'.repeat(o.level) + '○'.repeat(3 - o.level);
  const detailW = Math.max(0, width - 2 - 2 - 8 - 4);
  const detail = o.detail.length > detailW ? o.detail.slice(0, Math.max(0, detailW - 1)) + '…' : o.detail.padEnd(detailW);
  return (
    <Text wrap="truncate" backgroundColor={bg}>
      <Text color={sel ? colors.cream : colors.faint} bold>
        {sel ? (f % 6 < 3 ? '▶ ' : '▷ ') : '  '}
      </Text>
      <Text color={sel ? colors.soft : colors.dim}>{n} </Text>
      <Text color={sel ? colors.cream : o.disabled ? colors.dim : colors.text} bold={sel}>
        {o.label.padEnd(8)}
      </Text>
      <Text color={sel ? mix(c, colors.white, 0.3) : c}>{pips} </Text>
      <Text color={o.disabled ? colors.dim : sel ? colors.cream : colors.soft}>{detail}</Text>
    </Text>
  );
}
