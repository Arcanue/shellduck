import { Box, Text } from 'ink';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { levelFor, liveStreak, loadProfile } from '../core/profile.js';
import { getRecord, getSummary, type GameRecord } from '../core/scores.js';
import { claudeActivity } from '../core/status.js';
import { CATEGORY_LABELS, type Category, type GameDef } from '../games/types.js';
import { BlockText, blockWidth } from '../ui/BlockFont.js';
import { GradientText, KeyHints, Meter, Pill } from '../ui/components.js';
import { useFrame, useGameArea, useKeys } from '../ui/hooks.js';
import { colors, formatDuration, mix, onColor, pulse, shade } from '../ui/theme.js';
import { GAME_ART } from './art.js';
import { useSessions } from './context.js';

type Row = { kind: 'header'; category: Category } | { kind: 'game'; game: GameDef; index: number } | { kind: 'gap'; key: string };

const CATEGORY_COLORS: Record<Category, string> = {
  arcade: colors.green,
  board: colors.claude,
  puzzle: colors.info,
  quick: colors.purple,
};

/** Games whose personal best is a time in seconds (lower is better). */
const TIMED = new Set(['sudoku', 'bug-sweeper']);

const SELECTED_BG = colors.surfaceHi;

/** Roulette timings: a fast spin that slows down (ease-out), then lands. */
export function rouletteDelays(steps: number): number[] {
  return Array.from({ length: steps }, (_, i) => Math.round(35 + 260 * Math.pow(i / Math.max(1, steps - 1), 2.6)));
}

export function Menu({
  games,
  selected,
  onSelect,
  onPlay,
  onSettings,
  onQuit,
  autoSpin = false,
  active = true,
}: {
  games: GameDef[];
  selected: number;
  onSelect: (i: number) => void;
  onPlay: (g: GameDef) => void;
  onSettings?: () => void;
  onQuit: () => void;
  /** Start the "surprise me" roulette as soon as the menu opens (`dist/cli.js random`). */
  autoSpin?: boolean;
  /** False while an alert or a screen change is up: drawn, but deaf to keys. */
  active?: boolean;
}) {
  const area = useGameArea();
  const f = useFrame(80);
  const activity = claudeActivity(useSessions());
  const summary = useMemo(() => getSummary(games.map((g) => g.id)), [games]);

  // ── Surprise me: spin through the list, slow down, land on a random game, launch it.
  const [spinning, setSpinning] = useState(false);
  const [landed, setLanded] = useState(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const selectedRef = useRef(selected);
  // Follow the prop when it changes from outside (the roulette), keep our own updates otherwise.
  const lastProp = useRef(selected);
  if (lastProp.current !== selected) {
    lastProp.current = selected;
    selectedRef.current = selected;
  }

  const spin = () => {
    if (spinning) return;
    const n = games.length;
    const target = Math.floor(Math.random() * n);
    const from = selectedRef.current;
    const steps = 2 * n + ((target - from + n) % n) || n;
    const delays = rouletteDelays(steps);
    setSpinning(true);
    setLanded(false);
    let t = 0;
    for (let i = 1; i <= steps; i++) {
      t += delays[i - 1]!;
      timers.current.push(setTimeout(() => onSelect((from + i) % n), t));
    }
    timers.current.push(setTimeout(() => setLanded(true), t + 50));
    timers.current.push(
      setTimeout(() => {
        setSpinning(false);
        setLanded(false);
        onPlay(games[target]!);
      }, t + 900),
    );
  };
  const cancelSpin = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    setSpinning(false);
    setLanded(false);
  };
  useEffect(() => {
    if (autoSpin) spin();
    return () => timers.current.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rows = useMemo(() => {
    const out: Row[] = [];
    let last: Category | undefined;
    games.forEach((g, index) => {
      if (g.category !== last) {
        out.push({ kind: 'header', category: g.category });
        last = g.category;
      }
      out.push({ kind: 'game', game: g, index });
    });
    return out;
  }, [games]);

  useKeys((input, key) => {
    if (spinning) {
      if (input === 'q' || key.escape) cancelSpin();
      return;
    }
    const n = games.length;
    // Keys can arrive faster than React re-renders (key repeat, ↓↓↓⏎ in one burst): work from the
    // live selection, not the one this render saw.
    const cur = selectedRef.current;
    const select = (i: number) => {
      selectedRef.current = i;
      onSelect(i);
    };
    if (key.upArrow || input === 'k') select((cur - 1 + n) % n);
    else if (key.downArrow || input === 'j') select((cur + 1) % n);
    else if (key.leftArrow || key.rightArrow || key.tab) {
      // Jump to the first game of the previous/next category.
      const cats = [...new Set(games.map((g) => g.category))];
      const ci = cats.indexOf(games[cur]!.category);
      const next = cats[(ci + (key.leftArrow ? -1 : 1) + cats.length) % cats.length];
      select(games.findIndex((g) => g.category === next));
    } else if (key.return || input === ' ') onPlay(games[cur]!);
    else if (input === 'r' || input === '?') spin();
    else if (input === 's' && onSettings) onSettings();
    else if (input === 'q' || key.escape) onQuit();
  }, { isActive: active });

  // ── Layout budget (rows): title, player strip, panels, footer. Must fit 72×22.
  const big = area.rows >= 30 && area.columns >= 64;
  const titleH = big ? 9 : 3; // margin + logo(6 with shadow) + margin + tagline, or margin + title + tagline
  const showStats = area.rows >= 19;
  const statsH = showStats ? 2 : 0;
  const panelH = Math.max(7, area.rows - titleH - statsH - 1 - 1);
  const wide = area.columns >= 76;
  const listW = wide ? Math.min(42, Math.max(34, Math.floor(area.columns * 0.4))) : Math.min(72, area.columns - 2);
  const previewW = Math.min(60, area.columns - listW - 3);
  const listInner = panelH - 2;
  const game = games[selected]!;

  // Tall list: breathe, with a blank line before each category after the first.
  const spaced = listInner >= rows.length + 3;
  const shownRows: Row[] = spaced
    ? rows.flatMap((r, i) => (r.kind === 'header' && i > 0 ? [{ kind: 'gap', key: `g-${r.category}` } as Row, r] : [r]))
    : rows;

  // Keep the selected row visible.
  const selRow = shownRows.findIndex((r) => r.kind === 'game' && r.index === selected);
  const start = Math.max(0, Math.min(selRow - Math.floor(listInner / 2), shownRows.length - listInner));
  const visible = shownRows.slice(start, start + listInner);

  const tagline =
    activity.mode === 'idle'
      ? 'free play · no Claude session needed'
      : activity.mode === 'working'
        ? `Claude is cooking ${activity.session.project} · play while you wait`
        : activity.mode === 'attention'
          ? `Claude needs you in ${activity.session.project}`
          : `Claude finished ${activity.session.project} · one more round?`;

  return (
    <Box flexDirection="column" width={area.columns} height={area.rows} alignItems="center">
      {big ? (
        <Box flexDirection="column" alignItems="center" marginTop={1}>
          <BlockText text="DUCKY GAMES" from={colors.claude} to={colors.gold} shine={(f % 110) - 15} shadow={shade(colors.claudeDark, 0.55)} />
          <Box marginTop={1}>
            <Tagline text={tagline} f={f} />
          </Box>
        </Box>
      ) : (
        <Box flexDirection="column" alignItems="center" marginTop={1}>
          <GradientText text="◆ D U C K Y   G A M E S ◆" from={colors.claude} to={colors.gold} />
          <Tagline text={tagline} f={f} />
        </Box>
      )}

      {showStats && (
        <Box marginTop={1}>
          <PlayerStrip summary={summary} total={games.length} width={area.columns - 2} f={f} />
        </Box>
      )}

      <Box marginTop={1} height={panelH}>
        <Box
          flexDirection="column"
          width={listW}
          height={panelH}
          borderStyle="round"
          borderColor={spinning ? mix(colors.claude, colors.gold, pulse(f, 6)) : colors.border}
          paddingX={1}
        >
          {visible.map((r) =>
            r.kind === 'gap' ? (
              <Text key={r.key}> </Text>
            ) : r.kind === 'header' ? (
              <CategoryHeader key={`h-${r.category}`} category={r.category} width={listW - 4} />
            ) : (
              <GameRow
                key={r.game.id}
                game={r.game}
                selected={r.index === selected}
                spinning={spinning}
                landed={landed && r.index === selected}
                f={f}
                width={listW - 4}
                showTagline={!wide}
              />
            ),
          )}
        </Box>
        {wide && previewW >= 30 && <Preview game={game} width={previewW} height={panelH} landed={landed} f={f} />}
      </Box>

      <Box>
        {spinning ? (
          <Text>
            <Text color={landed ? colors.gold : colors.claudeLight} bold>
              {landed ? '★ ' : '✻ '}
              {landed ? `${game.title}! Here we go…` : 'spinning the wheel…'}
            </Text>
            <Text>{'   '}</Text>
            <KeyHints hints={[{ key: 'q', label: 'cancel' }]} />
          </Text>
        ) : (
          <KeyHints
            hints={[
              { key: '↑↓', label: 'select' },
              { key: '←→', label: 'category' },
              { key: 'enter', label: 'play' },
              { key: 'r', label: 'surprise me' },
              { key: 's', label: 'settings' },
              { key: 'q', label: 'quit' },
            ]}
          />
        )}
      </Box>
    </Box>
  );
}

/** The line under the logo, with a twinkling spark on each side. */
function Tagline({ text, f }: { text: string; f: number }) {
  const sparks = ['✦', '✧', '·', '✧'];
  const l = sparks[Math.floor(f / 4) % sparks.length];
  const r = sparks[(Math.floor(f / 4) + 2) % sparks.length];
  return (
    <Text wrap="truncate">
      <Text color={colors.gold}>{l} </Text>
      <Text color={colors.soft}>{text}</Text>
      <Text color={colors.gold}> {r}</Text>
    </Text>
  );
}

/** Your level, XP bar, daily streak and lifetime numbers: the "one more game" strip. */
function PlayerStrip({ summary, total, width, f }: { summary: ReturnType<typeof getSummary>; total: number; width: number; f: number }) {
  const profile = useMemo(() => loadProfile(), []);
  const lvl = levelFor(profile.xp);
  const { streak, playedToday } = liveStreak(profile);
  if (summary.plays === 0 && profile.xp === 0) {
    return (
      <Text color={colors.soft} wrap="truncate">
        <Text color={colors.gold}>★ </Text>
        Welcome! Pick a game, or press{' '}
        <Text backgroundColor={colors.surfaceHi} color={colors.cream} bold>
          {' r '}
        </Text>{' '}
        and let fate decide. Every game earns <Text color={colors.gold} bold>XP</Text>.
      </Text>
    );
  }
  const vs = summary.wins + summary.losses + summary.draws;
  const parts: React.ReactNode[] = [
    <Text key="lv">
      <Pill bg={colors.gold}>LV {lvl.level}</Pill>
      <Text color={colors.cream} bold>
        {' '}
        {lvl.rank}{' '}
      </Text>
      <Meter value={lvl.into} max={lvl.need} width={width >= 96 ? 14 : 8} />
      <Text color={colors.dim}>
        {' '}
        {lvl.into}/{lvl.need}
      </Text>
    </Text>,
  ];
  if (streak > 0) {
    const warn = !playedToday && f % 10 < 5;
    parts.push(
      <Text key="st" color={warn ? colors.gold : colors.orange} bold>
        ✹ {streak}-day streak{!playedToday && width >= 90 ? ' · play today!' : ''}
      </Text>,
    );
  }
  if (vs > 0 && width >= 84) {
    parts.push(
      <Text key="v">
        <Text color={colors.claude}>✻ </Text>
        <Text color={colors.success} bold>
          {summary.wins}W
        </Text>
        <Text color={colors.faint}>·</Text>
        <Text color={colors.danger} bold>
          {summary.losses}L
        </Text>
        <Text color={colors.faint}>·</Text>
        <Text color={colors.warning} bold>
          {summary.draws}D
        </Text>
      </Text>,
    );
  }
  if (width >= 100) parts.push(<Chip key="p" glyph="▶" color={colors.green} value={summary.plays} label="played" />);
  if (width >= 112) parts.push(<Chip key="t" glyph="◆" color={colors.info} value={`${summary.gamesTried}/${total}`} label="tried" />);
  return (
    <Text wrap="truncate">
      {parts.map((c, i) => (
        <Text key={i}>
          {i > 0 && <Text color={colors.faint}>{'   ┃   '}</Text>}
          {c}
        </Text>
      ))}
    </Text>
  );
}

function Chip({ glyph, color, value, label }: { glyph: string; color: string; value: React.ReactNode; label: string }) {
  return (
    <Text>
      <Text color={color}>{glyph} </Text>
      <Text color={colors.cream} bold>
        {value}
      </Text>
      <Text color={colors.dim}> {label}</Text>
    </Text>
  );
}

function CategoryHeader({ category, width }: { category: Category; width: number }) {
  const label = CATEGORY_LABELS[category].toUpperCase();
  const c = CATEGORY_COLORS[category];
  return (
    <Text wrap="truncate">
      <Text backgroundColor={shade(c, 0.55)} color={mix(c, colors.cream, 0.35)} bold>
        {` ${label} `}
      </Text>
      <GradientText text={` ${'─'.repeat(Math.max(0, width - label.length - 3))}`} from={shade(c, 0.35)} to={shade(c, 0.85)} bold={false} />
    </Text>
  );
}

/** Short personal record for a list row: best score / time, or W-L against the bot. */
function miniRecord(game: GameDef, rec: GameRecord): { text: string; color: string } | undefined {
  if (rec.plays === 0) return { text: 'new', color: colors.cyan };
  if (game.vsClaude) return { text: `${rec.wins}-${rec.losses}`, color: rec.wins >= rec.losses ? colors.success : colors.danger };
  if (rec.best === undefined) return undefined;
  // ★ is drawn ~2 cells wide by many fonts (foot, Nerd Fonts): a space after it keeps it off the digits.
  return { text: `★ ${TIMED.has(game.id) ? formatDuration(rec.best * 1000) : compact(rec.best)}`, color: colors.gold };
}

const compact = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : String(n));

function GameRow({
  game,
  selected,
  spinning,
  landed,
  f,
  width,
  showTagline,
}: {
  game: GameDef;
  selected: boolean;
  spinning: boolean;
  landed: boolean;
  f: number;
  width: number;
  showTagline: boolean;
}) {
  const flash = landed && f % 4 < 2;
  const bg = selected ? (flash ? game.color : spinning && !landed ? mix(SELECTED_BG, game.color, 0.35) : SELECTED_BG) : undefined;
  const fit = (t: string, w: number) => (t.length > w ? t.slice(0, Math.max(0, w - 1)) + '…' : t.padEnd(w));
  const rec = miniRecord(game, getRecord(game.id));
  const recText = rec ? ` ${rec.text}` : '';
  const titleW = showTagline ? Math.min(24, width - 4) : width - 4 - recText.length;
  const tagW = showTagline ? Math.max(0, width - 4 - titleW - recText.length) : 0;
  const fg = flash ? onColor(game.color) : undefined;
  return (
    <Text wrap="truncate" backgroundColor={bg}>
      <Text color={selected ? (flash ? fg : game.color) : colors.faint}>{selected ? '▌ ' : '  '}</Text>
      <Text color={fg ?? game.color} bold>
        {game.icon}{' '}
      </Text>
      <Text color={fg ?? (selected ? colors.cream : colors.text)} bold={selected}>
        {fit(`${game.title}${game.vsClaude ? ' ◆' : ''}`, titleW)}
      </Text>
      {tagW > 0 && <Text color={fg ?? (selected ? colors.claudeLight : colors.dim)}>{fit(game.tagline, tagW)}</Text>}
      {rec && <Text color={fg ?? (selected ? rec.color : shade(rec.color, 0.25))}>{recText}</Text>}
    </Text>
  );
}

function Preview({ game, width, height, landed, f }: { game: GameDef; width: number; height: number; landed: boolean; f: number }) {
  const rec = getRecord(game.id);
  const art = GAME_ART[game.id];
  const inner = height - 2;
  // Art needs 7 rows; keep it when the card has room for the essentials below it.
  const showArt = !!art && inner >= 17;
  const showDescription = inner >= 11;
  const border = landed ? (f % 4 < 2 ? game.color : colors.cream) : game.color;
  const fmtBest = (b: number) => (TIMED.has(game.id) ? formatDuration(b * 1000) : b.toLocaleString('en-US'));
  const btn = mix(game.color, colors.cream, pulse(f, 24) * 0.35);
  const bigTitle = inner >= 24 && blockWidth(game.title, true) <= width - 6;
  const showCard = inner >= 26 && rec.plays > 0;

  return (
    <Box flexDirection="column" width={width} height={height} borderStyle="round" borderColor={border} paddingX={2} marginLeft={1}>
      {showArt && (
        <Box flexDirection="column" alignItems="center" marginTop={1}>
          {art.map((line, y) => (
            <Text key={y}>
              {[...line].map((ch, x, all) => {
                const glow = Math.abs(x - ((f * 0.6) % (all.length + 20)) + 10) < 3 ? 0.35 : 0;
                return (
                  <Text key={x} color={mix(game.color, colors.cream, 0.1 + 0.4 * (x / all.length) - 0.05 * y + glow)}>
                    {ch}
                  </Text>
                );
              })}
            </Text>
          ))}
        </Box>
      )}
      {bigTitle && (
        <Box marginTop={1}>
          <BlockText text={game.title} from={game.color} to={colors.cream} mini />
        </Box>
      )}
      <Box marginTop={1} justifyContent="space-between">
        <Text bold>
          <Text color={game.color}>{game.icon} </Text>
          <GradientText text={game.title} from={game.color} to={colors.cream} />
        </Text>
        {game.vsClaude ? <Pill bg={colors.claude}>◆ VERSUS</Pill> : <Pill bg={colors.surfaceHi} color={colors.cream}>SOLO</Pill>}
      </Box>
      <Text color={colors.claudeLight} italic wrap="truncate">
        {game.tagline}
      </Text>
      {showDescription && (
        <Box marginTop={1} flexGrow={1} overflow="hidden">
          <Text color={colors.soft} wrap="wrap">
            {game.description}
          </Text>
        </Box>
      )}
      {showCard && <RecordCard game={game} rec={rec} width={width - 6} />}
      <Box marginTop={showDescription ? 0 : 1} flexDirection="column">
        <Text wrap="wrap">
          <Text color={colors.dim} bold>
            {'KEYS   '}
          </Text>
          <Text color={colors.text}>{game.controls}</Text>
        </Text>
        <Box justifyContent="space-between">
          <Text wrap="truncate">
            {rec.plays === 0 ? (
              <Text color={colors.cyan}>✧ never played · set the first record</Text>
            ) : game.vsClaude ? (
              <>
                <Text color={colors.dim} bold>
                  {'RECORD '}
                </Text>
                <Text color={colors.success} bold>
                  {rec.wins}W{' '}
                </Text>
                <Text color={colors.danger} bold>
                  {rec.losses}L{' '}
                </Text>
                <Text color={colors.warning} bold>
                  {rec.draws}D
                </Text>
              </>
            ) : (
              <>
                <Text color={colors.dim} bold>
                  {'BEST '}
                </Text>
                <Text color={colors.gold} bold>
                  ★ {rec.best !== undefined ? fmtBest(rec.best) : '-'}
                </Text>
                <Text color={colors.dim}>
                  {' '}
                  · {rec.plays} {rec.plays === 1 ? 'play' : 'plays'}
                </Text>
              </>
            )}
          </Text>
          <Text backgroundColor={btn} color={onColor(btn)} bold>
            {' ▶ PLAY '}
          </Text>
        </Box>
      </Box>
    </Box>
  );
}

/** Tall preview cards: a small personal-stats panel for games you have played. */
function RecordCard({ game, rec, width }: { game: GameDef; rec: GameRecord; width: number }) {
  const vs = rec.wins + rec.losses + rec.draws;
  const rate = vs ? Math.round((rec.wins / vs) * 100) : 0;
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={shade(game.color, 0.5)} paddingX={1} marginBottom={1} width={width}>
      <Text color={game.color} bold>
        YOUR STATS
      </Text>
      {game.vsClaude ? (
        <>
          <Text>
            <Text color={colors.soft}>{'Matches   '}</Text>
            <Text color={colors.cream} bold>
              {vs}
            </Text>
            <Text color={colors.dim}>{'   win rate '}</Text>
            <Text color={rate >= 50 ? colors.success : colors.danger} bold>
              {rate}%
            </Text>
          </Text>
          <Text>
            <Meter value={rec.wins} max={Math.max(1, vs)} width={Math.max(8, width - 4)} from={colors.success} to={colors.gold} />
          </Text>
        </>
      ) : (
        <Text>
          <Text color={colors.soft}>{'Best   '}</Text>
          <Text color={colors.gold} bold>
            ★ {rec.best !== undefined ? (TIMED.has(game.id) ? formatDuration(rec.best * 1000) : rec.best.toLocaleString('en-US')) : '-'}
          </Text>
          <Text color={colors.soft}>{'     Runs   '}</Text>
          <Text color={colors.cream} bold>
            {rec.plays}
          </Text>
        </Text>
      )}
    </Box>
  );
}
