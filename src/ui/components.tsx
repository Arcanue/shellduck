import { Box, Text } from 'ink';
import React, { useEffect, useRef, useState, type ReactNode } from 'react';
import { isClaudeCliAvailable, opponentGlyph, opponentName, realOpponentOffered, type Opponent, type ClaudeModel } from '../ai/claude.js';
import { loadConfig } from '../core/config.js';
import { recentAward, type Award } from '../core/profile.js';
import { getRecord } from '../core/scores.js';
import { BlockText, blockWidth } from './BlockFont.js';
import { useFrame, useGameArea, useGameInput, useInterval } from './hooks.js';
import { colors, mix, onColor, PARTY, shade, spinnerFrames } from './theme.js';

export interface Hint {
  key: string;
  label: string;
}

const len = (s: string) => [...s].length;

/** A key drawn as a little keycap: ` enter ` on a raised background. */
export function Keycap({ k, color = colors.cream, bg = colors.surfaceHi }: { k: string; color?: string; bg?: string }) {
  return (
    <Text backgroundColor={bg} color={color} bold>
      {` ${k} `}
    </Text>
  );
}

/** Columns a hint row takes, so callers can fit it. */
export const hintsWidth = (hints: Hint[]): number =>
  hints.reduce((w, h, i) => w + len(h.key) + 2 + 1 + len(h.label) + (i > 0 ? 2 : 0), 0);

/** Drop hints from the end (keeping the last one, usually "q menu") until the row fits. */
export function fitHints(hints: Hint[], width: number): Hint[] {
  const out = [...hints];
  while (out.length > 1 && hintsWidth(out) > width) out.splice(out.length - 2, 1);
  return out;
}

/** "←→ move  space drop  q quit" as keycaps, for footers. */
export function KeyHints({ hints, bg }: { hints: Hint[]; bg?: string }) {
  return (
    <Text wrap="truncate">
      {hints.map((h, i) => (
        <Text key={h.key + h.label}>
          {i > 0 && <Text backgroundColor={bg}>{'  '}</Text>}
          <Keycap k={h.key} />
          <Text color={colors.soft} backgroundColor={bg}>
            {' '}
            {h.label}
          </Text>
        </Text>
      ))}
    </Text>
  );
}

export function Spinner({ color = colors.claude }: { color?: string }) {
  const f = useFrame(110);
  return <Text color={color}>{spinnerFrames[f % spinnerFrames.length]}</Text>;
}

/** A colored label chip: ` SOLO `, ` ✻ VS CLAUDE `. */
export function Pill({ children, bg, color, bold = true }: { children: ReactNode; bg: string; color?: string; bold?: boolean }) {
  return (
    <Text backgroundColor={bg} color={color ?? onColor(bg)} bold={bold}>
      {' '}
      {children}{' '}
    </Text>
  );
}

/** Horizontal gradient rule, e.g. under a heading. */
export function Rule({ width, from = colors.claude, to = colors.bg, ch = '─' }: { width: number; from?: string; to?: string; ch?: string }) {
  return <GradientText text={ch.repeat(Math.max(0, width))} from={from} to={to} bold={false} />;
}

/** A progress meter: ██████░░░░ with a gradient fill. */
export function Meter({
  value,
  max,
  width,
  from = colors.claude,
  to = colors.gold,
  empty = colors.surfaceHi,
}: {
  value: number;
  max: number;
  width: number;
  from?: string;
  to?: string;
  empty?: string;
}) {
  const filled = Math.round((Math.max(0, Math.min(max, value)) / Math.max(1, max)) * width);
  return (
    <Text>
      {Array.from({ length: width }, (_, i) =>
        i < filled ? (
          <Text key={i} color={mix(from, to, width > 1 ? i / (width - 1) : 0)}>
            █
          </Text>
        ) : (
          <Text key={i} color={empty}>
            ░
          </Text>
        ),
      )}
    </Text>
  );
}

/**
 * Standard game screen. The title sits in the top border, the key hints in the bottom border,
 * and the stats line (`right`) runs along the top inside. Fills the whole game area.
 */
export function GameFrame({
  title,
  icon,
  right,
  left,
  hints,
  children,
  accent = colors.claude,
}: {
  title: string;
  icon?: string;
  /** Stats on the right of the top row (usually <Stat/>s). */
  right?: ReactNode;
  /** Optional status on the left of the top row. */
  left?: ReactNode;
  hints?: Hint[];
  children: ReactNode;
  accent?: string;
}) {
  const area = useGameArea();
  const W = area.columns;
  const edge = shade(accent, 0.45);
  // ── top border: ╭─ ✻ Title ─────────────╮  (text set into the line, not a filled pill, so it
  // never fuses with a status pill on the row right below it)
  const label = `${icon ? `${icon} ` : ''}${title}`;
  const topFill = Math.max(0, W - 4 - len(label) - 2);
  // ── bottom border: ╰──── keycaps ────╯
  const shown = hints && hints.length ? fitHints(hints, W - 8) : [];
  const hw = shown.length ? hintsWidth(shown) + 2 : 0;
  const bl = Math.max(1, Math.floor((W - 2 - hw) / 2));
  const br = Math.max(1, W - 2 - hw - bl);
  return (
    <Box flexDirection="column" width={W} height={area.rows}>
      <Text wrap="truncate">
        <Text color={accent}>╭─ </Text>
        {icon && (
          <Text color={accent} bold>
            {`${icon} `}
          </Text>
        )}
        <Text color={colors.cream} bold>
          {title}
        </Text>
        <Text> </Text>
        <GradientText text={'─'.repeat(topFill)} from={accent} to={edge} bold={false} />
        <Text color={edge}>─╮</Text>
      </Text>
      <Box
        flexDirection="column"
        flexGrow={1}
        borderStyle="round"
        borderTop={false}
        borderBottom={false}
        borderLeftColor={accent}
        borderRightColor={edge}
        paddingX={1}
      >
        {(left || right) && (
          <Box justifyContent="space-between">
            <Box>{typeof left === 'string' ? <Text color={colors.soft}>{left}</Text> : left}</Box>
            <Box>{typeof right === 'string' ? <Text color={colors.text}>{right}</Text> : right}</Box>
          </Box>
        )}
        <Box flexGrow={1} flexDirection="column" alignItems="center" justifyContent="center">
          {children}
        </Box>
      </Box>
      <Text wrap="truncate">
        <Text color={accent}>╰</Text>
        <GradientText text={'─'.repeat(bl)} from={accent} to={mix(accent, edge, 0.5)} bold={false} />
        {shown.length > 0 && (
          <Text>
            <Text> </Text>
            <KeyHints hints={shown} />
            <Text> </Text>
          </Text>
        )}
        <GradientText text={'─'.repeat(br)} from={mix(accent, edge, 0.5)} to={edge} bold={false} />
        <Text color={edge}>╯</Text>
      </Text>
    </Box>
  );
}

/** Label + value for stat rows, e.g. <Stat label="Score" value={120} />. */
export function Stat({ label, value, color = colors.cream }: { label: string; value: ReactNode; color?: string }) {
  return (
    <Text>
      <Text color={colors.dim}>{label.toUpperCase()} </Text>
      <Text color={color} bold>
        {value}
      </Text>
      <Text>{'   '}</Text>
    </Text>
  );
}

/** Text that types itself out, one burst of characters per tick, whenever `text` changes. */
function useTypewriter(text: string, cps = 90): string {
  const [n, setN] = useState(0);
  useEffect(() => setN(0), [text]);
  const done = n >= text.length;
  useInterval(() => setN((x) => Math.min(text.length, x + 2)), done ? null : Math.round(2000 / cps));
  return text.slice(0, n);
}

/** The local engine, for a bubble that is not told who speaks. */
const LOCAL_BOT: Opponent = { kind: 'local', level: 'normal' };

/**
 * The opponent's avatar with a speech bubble: "◆ Bot" for the local engine, "✻ Claude" for a real
 * Claude model (opponentName). Text types in; shows a spinner while thinking.
 */
export function OpponentBubble({ text, thinking = false, width = 40, opponent = LOCAL_BOT }: { text?: string; thinking?: boolean; width?: number; opponent?: Opponent }) {
  const f = useFrame(140);
  const shown = useTypewriter(text ?? '');
  const glyph = thinking ? spinnerFrames[f % spinnerFrames.length] : opponentGlyph(opponent);
  return (
    <Box flexDirection="column" width={width}>
      <Text>
        <Text backgroundColor={colors.claude} color={onColor(colors.claude)} bold>
          {` ${glyph} ${opponentName(opponent)} `}
        </Text>
        {thinking ? (
          <Text color={colors.claudeLight}>
            {'  '}thinking{'.'.repeat((f % 3) + 1)}
          </Text>
        ) : (
          <Text color={colors.faint}>{'  ─'}</Text>
        )}
      </Text>
      <Box borderStyle="round" borderColor={thinking ? mix(colors.claudeDark, colors.claude, (f % 6) / 6) : colors.claudeDark} paddingX={1} width={width}>
        <Text color={colors.cream} wrap="wrap">
          {shown || ' '}
          {shown.length < (text ?? '').length && <Text color={colors.claude}>▌</Text>}
        </Text>
      </Box>
    </Box>
  );
}


/** Block-font headline if it fits (and the font has every letter), else a bold pill. */
export function Headline({ text, color, maxWidth, shine, to }: { text: string; color: string; maxWidth: number; shine?: number; to?: string }) {
  const clean = text.replace(/[^A-Za-z0-9!?.:+' -]/g, '').trim();
  const ok = clean.length > 0 && clean.length >= text.replace(/\s/g, '').length - 2;
  const end = to ?? mix(color, colors.cream, 0.55);
  if (ok && blockWidth(clean) <= maxWidth) return <BlockText text={clean} from={color} to={end} shine={shine} />;
  if (ok && blockWidth(clean, true) <= maxWidth) return <BlockText text={clean} from={color} to={end} mini />;
  return <Pill bg={color}>{text}</Pill>;
}

/** XP gained, level bar and streak, for result screens. */
export function XpStrip({ award, f, width = 72 }: { award: Award; f: number; width?: number }) {
  const bar = Math.max(6, Math.min(16, width - 34));
  const lvl = award.after;
  const flash = award.leveledUp && f % 6 < 3;
  return (
    <Box flexDirection="column" alignItems="center">
      <Text>
        <Text color={colors.gold} bold>
          +{award.gained} XP
        </Text>
        <Text color={colors.faint}>{'   '}</Text>
        <Text color={colors.dim}>LV </Text>
        <Text color={colors.cream} bold>
          {lvl.level}{' '}
        </Text>
        <Meter value={lvl.into} max={lvl.need} width={bar} />
        <Text color={colors.dim}>
          {' '}
          {lvl.into}/{lvl.need}
        </Text>
        {award.streak > 1 && width >= 56 && (
          <Text>
            <Text color={colors.faint}>{'   '}</Text>
            <Text color={colors.orange} bold>
              ✹ {award.streak}-day streak
            </Text>
          </Text>
        )}
      </Text>
      {award.leveledUp && (
        <Text>
          <Pill bg={flash ? colors.gold : colors.claude}>
            ▲ LEVEL UP · {lvl.rank}
          </Pill>
        </Text>
      )}
    </Box>
  );
}

/** Confetti row: drifting sparkles in party colors. */
export function Sparkles({ width, f, glyphs = '✦·✧⋆✶·' }: { width: number; f: number; glyphs?: string }) {
  const g = [...glyphs];
  return (
    <Text>
      {Array.from({ length: width }, (_, i) => {
        const on = (i * 7 + f) % 5 === 0;
        return (
          <Text key={i} color={PARTY[(i + f) % PARTY.length]}>
            {on ? g[(i + f) % g.length] : ' '}
          </Text>
        );
      })}
    </Text>
  );
}

/** Big centered result card for game over / win / lose. Shows XP earned by the game that just ended. */
export function ResultPanel({
  title,
  color = colors.claude,
  lines = [],
  hints = [
    { key: 'r', label: 'play again' },
    { key: 'q', label: 'menu' },
  ],
  maxWidth,
}: {
  title: string;
  color?: string;
  lines?: ReactNode[];
  hints?: Hint[];
  /** Widest the card may get (e.g. inside a side column). Defaults to the whole game area. */
  maxWidth?: number;
}) {
  const area = useGameArea();
  const f = useFrame(110);
  const [award] = useState(() => recentAward());
  const roomy = area.rows >= 24;
  const maxW = Math.min((maxWidth ?? area.columns) - 12, 72);
  const celebrate = color === colors.success || color === colors.warning || color === colors.gold || /win|best|perfect|solved|made it|!/i.test(title);
  const border = mix(color, colors.cream, f % 8 < 4 ? 0 : 0.25);
  return (
    <Box flexDirection="column" alignItems="center" borderStyle="double" borderColor={border} paddingX={3}>
      {roomy && celebrate ? <Sparkles width={Math.min(maxW, 44)} f={f} /> : <Text> </Text>}
      <Headline text={title} color={color} maxWidth={roomy ? maxW : 0} shine={roomy ? (f % 50) - 10 : undefined} />
      {lines.map((l, i) => (
        <Box key={i} marginTop={i === 0 ? 1 : 0}>
          {typeof l === 'string' ? <Text color={colors.text}>{l}</Text> : l}
        </Box>
      ))}
      {award && (
        <Box marginTop={1}>
          <XpStrip award={award} f={f} width={maxW + 6} />
        </Box>
      )}
      <Box marginTop={1}>
        <KeyHints hints={hints} />
      </Box>
      {roomy && celebrate ? <Sparkles width={Math.min(maxW, 44)} f={f + 3} /> : <Text> </Text>}
    </Box>
  );
}

/** Gradient text, left-to-right. */
export function GradientText({ text, from = colors.claude, to = colors.claudeLight, bold = true }: { text: string; from?: string; to?: string; bold?: boolean }) {
  const chars = [...text];
  return (
    <Text bold={bold}>
      {chars.map((c, i) => (
        <Text key={i} color={mix(from, to, chars.length > 1 ? i / (chars.length - 1) : 0)}>
          {c}
        </Text>
      ))}
    </Text>
  );
}

export interface OpponentOption {
  label: string;
  detail: string;
  value: Opponent;
  /** 1–3 difficulty pips. */
  level: number;
  color: string;
  disabled?: boolean;
}

/** The local engine's three levels, as both opponent pickers list them. */
export const LOCAL_OPPONENT_OPTIONS: readonly Readonly<OpponentOption>[] = [
  { label: 'Easy', detail: 'Takes it easy on you', value: { kind: 'local', level: 'easy' }, level: 1, color: colors.success },
  { label: 'Normal', detail: 'A fair fight', value: { kind: 'local', level: 'normal' }, level: 2, color: colors.warning },
  { label: 'Hard', detail: 'Plays its very best', value: { kind: 'local', level: 'hard' }, level: 3, color: colors.danger },
];

/**
 * Pre-game screen for versus games: pick the local engine's difficulty or, in the direct legacy CLI
 * only, a real Claude model (realOpponentOffered: never in a classic game the hub runs, DEC-5).
 * Calls onSelect with the choice; 'q'/esc calls onBack.
 */
export function OpponentSelect({
  gameId,
  title,
  icon,
  description,
  onSelect,
  onBack,
  allowReal = true,
  accent = colors.claude,
}: {
  gameId: string;
  title: string;
  icon?: string;
  description?: string;
  onSelect: (o: Opponent) => void;
  onBack: () => void;
  allowReal?: boolean;
  accent?: string;
}) {
  const area = useGameArea();
  const f = useFrame(110);
  // Asked for and allowed here: a hub-launched classic game never offers it, whatever the caller says.
  const offerReal = allowReal && realOpponentOffered();
  const cli = offerReal && isClaudeCliAvailable();
  const defaultModel = loadConfig().realClaudeModel;
  const models: ClaudeModel[] = ['haiku', 'sonnet', 'opus'];
  const options: OpponentOption[] = LOCAL_OPPONENT_OPTIONS.map((o) => ({ ...o }));
  if (offerReal) {
    models.forEach((m, i) => {
      options.push({
        label: `${m[0]!.toUpperCase()}${m.slice(1)}`,
        detail: cli ? `${m === 'haiku' ? 'quick' : m === 'sonnet' ? 'smarter, slower' : 'smartest, slowest'}${m === defaultModel ? ' · default' : ''}` : '`claude` CLI not found',
        value: { kind: 'real', model: m },
        level: i + 1,
        color: [colors.claudeLight, colors.claude, colors.ember][i]!,
        disabled: !cli,
      });
    });
  }
  const [idx, setIdxState] = useState(1);
  // Keys in one burst (↓↓⏎) arrive before a re-render: read and write the live choice, and choose once.
  const live = useRef({ idx: 1, done: false });
  const setIdx = (i: number) => {
    live.current.idx = i;
    setIdxState(i);
  };
  const choose = (v: Opponent) => {
    if (live.current.done) return;
    live.current.done = true;
    onSelect(v);
  };
  const rec = getRecord(gameId);

  useGameInput((input, key) => {
    if (live.current.done) return;
    const idx = live.current.idx;
    if (key.escape || input === 'q') return onBack();
    const move = (d: number) => {
      let i = live.current.idx;
      do i = (i + d + options.length) % options.length;
      while (options[i]!.disabled && i !== live.current.idx);
      setIdx(i);
    };
    if (key.upArrow || input === 'k') move(-1);
    if (key.downArrow || input === 'j') move(1);
    if ((key.leftArrow || key.rightArrow || key.tab) && offerReal) {
      const target = idx < 3 ? idx + 3 : idx - 3;
      if (!options[target]?.disabled) setIdx(target);
    }
    if (key.return || input === ' ') {
      const o = options[live.current.idx]!;
      if (!o.disabled) choose(o.value);
    }
    const n = Number(input);
    if (n >= 1 && n <= options.length && !options[n - 1]!.disabled) choose(options[n - 1]!.value);
  });

  const inner = area.rows - 3;
  const big = inner >= 25;
  const side = offerReal && area.columns >= 96;
  const cardW = side ? Math.min(48, Math.floor((area.columns - 10) / 2)) : Math.min(56, area.columns - 6);
  const local = options.slice(0, 3);
  const real = options.slice(3);
  const card = (heading: string, sub: string, color: string, opts: OpponentOption[], offset: number) => (
    <Box flexDirection="column" width={cardW} borderStyle="round" borderColor={idx >= offset && idx < offset + opts.length ? color : colors.faint} paddingX={1}>
      <Text>
        <Text color={color} bold>
          {heading}
        </Text>
        <Text color={colors.dim}> · {sub}</Text>
      </Text>
      {opts.map((o, i) => (
        <OptionRow key={o.label} o={o} sel={idx === offset + i} n={offset + i + 1} width={cardW - 4} f={f} />
      ))}
    </Box>
  );

  return (
    <GameFrame
      title={title}
      icon={icon}
      accent={accent}
      right={
        rec.plays ? (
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
        )
      }
      hints={[
        { key: '↑↓', label: 'choose' },
        ...(offerReal ? [{ key: '←→', label: 'engine/real' }] : []),
        { key: 'enter', label: 'start' },
        { key: 'q', label: 'back' },
      ]}
    >
      <Box flexDirection="column" alignItems="center">
        {big ? (
          <Headline text={title} color={accent} maxWidth={area.columns - 8} shine={(f % 60) - 10} />
        ) : (
          <GradientText text={`${icon ? icon + ' ' : ''}${title}`} from={accent} to={colors.cream} />
        )}
        {description && (
          <Box marginTop={1} width={Math.min(64, area.columns - 8)} justifyContent="center">
            <Text color={colors.soft} wrap="wrap">
              {description}
            </Text>
          </Box>
        )}
        <Box marginTop={1}>
          <Text color={colors.cream} bold>
            {'◆ CHOOSE YOUR OPPONENT ◆'}
          </Text>
        </Box>
        <Box flexDirection={side ? 'row' : 'column'} marginTop={big ? 1 : 0} gap={side ? 2 : 0}>
          {card('LOCAL ENGINE', 'instant · free', colors.success, local, 0)}
          {real.length > 0 && card('✻ REAL CLAUDE', cli ? 'live · uses quota' : 'needs claude CLI', colors.claude, real, 3)}
        </Box>
      </Box>
    </GameFrame>
  );
}

function OptionRow({ o, sel, n, width, f }: { o: OpponentOption; sel: boolean; n: number; width: number; f: number }) {
  const c = o.disabled ? colors.faint : o.color;
  const bg = sel ? colors.surfaceHi : undefined;
  const pips = '●'.repeat(o.level) + '○'.repeat(3 - o.level);
  const detailW = Math.max(0, width - 2 - 2 - 9 - 4);
  const detail = o.detail.length > detailW ? o.detail.slice(0, Math.max(0, detailW - 1)) + '…' : o.detail.padEnd(detailW);
  return (
    <Text wrap="truncate" backgroundColor={bg}>
      <Text color={sel ? colors.claude : colors.faint}>{sel ? (f % 6 < 3 ? '❯ ' : '› ') : '  '}</Text>
      <Text color={colors.dim}>{n} </Text>
      <Text color={sel ? colors.cream : o.disabled ? colors.faint : colors.text} bold={sel}>
        {o.label.padEnd(9)}
      </Text>
      <Text color={c}>{pips} </Text>
      <Text color={o.disabled ? colors.faint : sel ? colors.soft : colors.dim}>{detail}</Text>
    </Text>
  );
}
