import { Box, Text } from 'ink';
import React, { useMemo, useRef, useState } from 'react';
import { loadConfig, saveConfig, type Config } from '../core/config.js';
import { KNOWN_TERMINALS } from '../core/desktop.js';
import { hasCommand } from '../core/shell.js';
import { KeyHints } from '../ui/components.js';
import { useFrame, useGameArea, useKeys } from '../ui/hooks.js';
import { colors, mix, onColor, pulse, shade } from '../ui/theme.js';

type Value = Config[keyof Config];

interface Choice {
  value: Value;
  label: string;
}

export interface SettingRow {
  key: keyof Config;
  group: string;
  label: string;
  help: string;
  choices: Choice[];
}

const onOff = (on = 'on', off = 'off'): Choice[] => [
  { value: true, label: on },
  { value: false, label: off },
];

/** Terminals the games can open in, as choices: off, what's configured, then what's installed. */
function terminalChoices(current: string): Choice[] {
  const out: Choice[] = [{ value: '', label: 'detect' }];
  const add = (value: string, label = value) => {
    if (value && !out.some((c) => c.value === value)) out.push({ value, label });
  };
  add(current);
  if (process.platform === 'linux' && hasCommand('xdg-terminal-exec')) add('xdg-terminal-exec', 'your default terminal');
  for (const [name, prefix] of KNOWN_TERMINALS) if (hasCommand(name)) add(prefix, name);
  return out;
}

export function settingRows(cfg: Config): SettingRow[] {
  const sizes = [0, 11, 12, 13, 14, 15, 16, 18, 20];
  if (!sizes.includes(cfg.fontSize)) sizes.push(cfg.fontSize);
  const num = (ns: number[], fmt: (n: number) => string) => ns.sort((a, b) => a - b).map((n) => ({ value: n, label: fmt(n) }));
  return [
    {
      key: 'bell',
      group: 'WHEN CLAUDE IS DONE',
      label: 'Ring the terminal bell',
      help: 'A beep when Claude finishes or needs you.',
      choices: onOff(),
    },
    {
      key: 'desktopNotify',
      group: 'WHEN CLAUDE IS DONE',
      label: 'Desktop notification',
      help: 'A system notification, once per event even with several games open.',
      choices: onOff(),
    },
    {
      key: 'realClaudeModel',
      group: 'GAMES',
      label: 'Real Claude opponent model',
      help: 'The model the "Real Claude" opponent uses in board and quick games. Haiku is fastest.',
      choices: [
        { value: 'haiku', label: 'Haiku · fast' },
        { value: 'sonnet', label: 'Sonnet · smart' },
        { value: 'opus', label: 'Opus · deep' },
      ],
    },
    {
      key: 'terminalCommand',
      group: 'WINDOWS',
      label: 'Terminal for new windows',
      help: 'The terminal the classic games open new windows in. Detect: the first one found on this machine.',
      choices: terminalChoices(cfg.terminalCommand),
    },
    {
      key: 'fontSize',
      group: 'WINDOWS',
      label: 'Font size of opened windows',
      help: 'For windows the classic games open themselves (foot, kitty, alacritty, ghostty, wezterm). 0 keeps your terminal’s size.',
      choices: num(sizes, (n) => (n ? `${n} pt` : 'terminal default')),
    },
  ];
}

/** Index of the current value in a row's choices (first when unknown). */
export const choiceIndex = (row: SettingRow, cfg: Config): number => Math.max(0, row.choices.findIndex((c) => c.value === cfg[row.key]));

export function Settings({ onBack, active = true }: { onBack: () => void; active?: boolean }) {
  const area = useGameArea();
  const f = useFrame(90);
  const [cfg, setCfg] = useState<Config>(() => loadConfig());
  const rows = useMemo(() => settingRows(cfg), [cfg]);
  const [sel, setSelState] = useState(0);
  // Keys can arrive faster than React re-renders (↓ then → in one burst): read the live selection.
  const selRef = useRef(0);
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;
  const setSel = (fn: (s: number) => number) => {
    selRef.current = fn(selRef.current);
    setSelState(selRef.current);
  };
  const [flash, setFlash] = useState<{ row: number; at: number } | null>(null);

  const change = (dir: 1 | -1) => {
    const cur = cfgRef.current;
    const row = settingRows(cur)[selRef.current]!;
    const i = choiceIndex(row, cur);
    const next = row.choices[(i + dir + row.choices.length) % row.choices.length]!;
    try {
      const saved = saveConfig({ [row.key]: next.value } as Partial<Config>);
      cfgRef.current = saved;
      setCfg(saved);
      setFlash({ row: selRef.current, at: f });
    } catch {
      /* a read-only home: keep showing the old value */
    }
  };

  useKeys((input, key) => {
    if (key.upArrow || input === 'k') setSel((s) => (s - 1 + rows.length) % rows.length);
    else if (key.downArrow || input === 'j' || key.tab) setSel((s) => (s + 1) % rows.length);
    else if (key.rightArrow || input === 'l' || key.return || input === ' ') change(1);
    else if (key.leftArrow || input === 'h') change(-1);
    else if (input === 'q' || key.escape || input === 's') onBack();
  }, { isActive: active });

  const width = Math.min(84, area.columns - 2);
  const inner = width - 4;
  const valueW = Math.min(30, Math.max(16, Math.floor(inner * 0.4)));
  // Row: '▌ ' (2) + label + ' ◀ ' (3) + value pill (valueW - 2) + ' ▶' (2) = inner.
  const labelW = inner - valueW - 5;
  const roomy = area.rows >= rows.length + 15;
  const help = rows[sel]!.help;
  const accent = colors.claude;

  let lastGroup = '';
  return (
    <Box flexDirection="column" width={area.columns} height={area.rows} alignItems="center">
      <Box marginTop={roomy ? 1 : 0} flexDirection="column" alignItems="center">
        <Text bold>
          <Text color={accent}>{'✻ '}</Text>
          <Text color={colors.cream}>SETTINGS</Text>
        </Text>
        {roomy && <Text color={colors.dim}>saved as you change them · shared by every game and Claude terminal</Text>}
      </Box>
      <Box flexDirection="column" width={width} borderStyle="round" borderColor={colors.border} paddingX={1} marginTop={1}>
        {rows.map((row, i) => {
          const header = row.group !== lastGroup;
          lastGroup = row.group;
          const active = i === sel;
          const choice = row.choices[choiceIndex(row, cfg)]!;
          const justSet = flash && flash.row === i && f - flash.at < 6;
          const pillBg = active ? mix(accent, colors.cream, justSet ? 0.45 : 0.1 * pulse(f, 20)) : colors.surfaceHi;
          const label = row.label.length > labelW ? `${row.label.slice(0, labelW - 1)}…` : row.label.padEnd(labelW);
          const value = choice.label;
          const v = value.length > valueW - 4 ? `${value.slice(0, valueW - 5)}…` : value;
          return (
            <Box key={row.key} flexDirection="column">
              {header && (
                <Box marginTop={i === 0 || !roomy ? 0 : 1}>
                  <Text color={shade(accent, 0.1)} bold>
                    {row.group}
                  </Text>
                </Box>
              )}
              <Text wrap="truncate" backgroundColor={active ? colors.surface2 : undefined}>
                <Text color={active ? accent : colors.faint}>{active ? '▌ ' : '  '}</Text>
                <Text color={active ? colors.cream : colors.text} bold={active}>
                  {label}
                </Text>
                <Text color={active ? colors.claudeLight : colors.faint}>{active ? ' ◀ ' : '   '}</Text>
                <Text backgroundColor={pillBg} color={active ? onColor(pillBg) : colors.soft} bold={active}>
                  {` ${v} `.padEnd(valueW - 2)}
                </Text>
                <Text color={active ? colors.claudeLight : colors.faint}>{active ? ' ▶' : '  '}</Text>
              </Text>
            </Box>
          );
        })}
      </Box>
      <Box width={width} paddingX={2} marginTop={1} height={roomy ? 2 : 1} overflow="hidden">
        <Text color={colors.soft} wrap="wrap">
          {help}
        </Text>
      </Box>
      <Box marginTop={roomy ? 1 : 0}>
        <KeyHints
          hints={[
            { key: '↑ ↓', label: 'choose' },
            { key: '← →', label: 'change' },
            { key: 'esc', label: 'back' },
          ]}
        />
      </Box>
    </Box>
  );
}
