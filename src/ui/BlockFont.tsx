import { Box, Text } from 'ink';
import React from 'react';
import { mix } from './theme.js';

// 5-row block font for headlines. Every row of one glyph has the same width.
const FONT: Record<string, string[]> = {
  A: [' ██ ', '█  █', '████', '█  █', '█  █'],
  B: ['███ ', '█  █', '███ ', '█  █', '███ '],
  C: [' ███', '█   ', '█   ', '█   ', ' ███'],
  D: ['███ ', '█  █', '█  █', '█  █', '███ '],
  E: ['████', '█   ', '███ ', '█   ', '████'],
  F: ['████', '█   ', '███ ', '█   ', '█   '],
  G: [' ███', '█   ', '█ ██', '█  █', ' ███'],
  H: ['█  █', '█  █', '████', '█  █', '█  █'],
  I: ['███', ' █ ', ' █ ', ' █ ', '███'],
  J: ['  ██', '   █', '   █', '█  █', ' ██ '],
  K: ['█  █', '█ █ ', '██  ', '█ █ ', '█  █'],
  L: ['█   ', '█   ', '█   ', '█   ', '████'],
  M: ['█   █', '██ ██', '█ █ █', '█   █', '█   █'],
  N: ['█   █', '██  █', '█ █ █', '█  ██', '█   █'],
  O: [' ██ ', '█  █', '█  █', '█  █', ' ██ '],
  P: ['███ ', '█  █', '███ ', '█   ', '█   '],
  Q: [' ██ ', '█  █', '█  █', '█ ██', ' ███'],
  R: ['███ ', '█  █', '███ ', '█ █ ', '█  █'],
  S: [' ███', '█   ', ' ██ ', '   █', '███ '],
  T: ['███', ' █ ', ' █ ', ' █ ', ' █ '],
  U: ['█  █', '█  █', '█  █', '█  █', ' ██ '],
  V: ['█   █', '█   █', '█   █', ' █ █ ', '  █  '],
  W: ['█   █', '█   █', '█ █ █', '██ ██', '█   █'],
  X: ['█   █', ' █ █ ', '  █  ', ' █ █ ', '█   █'],
  Y: ['█ █', '█ █', ' █ ', ' █ ', ' █ '],
  Z: ['████', '   █', ' ██ ', '█   ', '████'],
  '0': [' ██ ', '█  █', '█  █', '█  █', ' ██ '],
  '1': [' █ ', '██ ', ' █ ', ' █ ', '███'],
  '2': ['███ ', '   █', ' ██ ', '█   ', '████'],
  '3': ['███ ', '   █', ' ██ ', '   █', '███ '],
  '4': ['█  █', '█  █', '████', '   █', '   █'],
  '5': ['████', '█   ', '███ ', '   █', '███ '],
  '6': [' ██ ', '█   ', '███ ', '█  █', ' ██ '],
  '7': ['████', '   █', '  █ ', ' █  ', ' █  '],
  '8': [' ██ ', '█  █', ' ██ ', '█  █', ' ██ '],
  '9': [' ██ ', '█  █', ' ███', '   █', ' ██ '],
  '!': ['█', '█', '█', ' ', '█'],
  '?': ['███ ', '   █', ' ██ ', '    ', ' █  '],
  '.': [' ', ' ', ' ', ' ', '█'],
  ':': [' ', '█', ' ', '█', ' '],
  '-': ['   ', '   ', '███', '   ', '   '],
  '+': ['   ', ' █ ', '███', ' █ ', '   '],
  "'": ['█', '█', ' ', ' ', ' '],
  ' ': ['  ', '  ', '  ', '  ', '  '],
};

// 3-row compact font from half blocks: about half the height, still very readable. Digits and caps.
const MINI: Record<string, string[]> = {
  '0': ['█▀█', '█ █', '▀▀▀'],
  '1': ['▀█ ', ' █ ', '▀▀▀'],
  '2': ['▀▀█', '█▀▀', '▀▀▀'],
  '3': ['▀▀█', ' ▀█', '▀▀▀'],
  '4': ['█ █', '▀▀█', '  ▀'],
  '5': ['█▀▀', '▀▀█', '▀▀▀'],
  '6': ['█▀▀', '█▀█', '▀▀▀'],
  '7': ['▀▀█', '  █', '  ▀'],
  '8': ['█▀█', '█▀█', '▀▀▀'],
  '9': ['█▀█', '▀▀█', '▀▀▀'],
  A: ['█▀█', '█▀█', '▀ ▀'],
  B: ['█▀▄', '█▀▄', '▀▀ '],
  C: ['█▀▀', '█  ', '▀▀▀'],
  D: ['█▀▄', '█ █', '▀▀ '],
  E: ['█▀▀', '█▀▀', '▀▀▀'],
  F: ['█▀▀', '█▀▀', '▀  '],
  G: ['█▀▀', '█ █', '▀▀▀'],
  H: ['█ █', '█▀█', '▀ ▀'],
  I: ['▀█▀', ' █ ', '▀▀▀'],
  J: ['  █', '  █', '▀▀▀'],
  K: ['█ █', '█▀▄', '▀ ▀'],
  L: ['█  ', '█  ', '▀▀▀'],
  M: ['█▄█', '█ █', '▀ ▀'],
  N: ['█▀█', '█ █', '▀ ▀'],
  O: ['█▀█', '█ █', '▀▀▀'],
  P: ['█▀█', '█▀▀', '▀  '],
  Q: ['█▀█', '█ █', '▀▀▄'],
  R: ['█▀█', '█▀▄', '▀ ▀'],
  S: ['█▀▀', '▀▀█', '▀▀▀'],
  T: ['▀█▀', ' █ ', ' ▀ '],
  U: ['█ █', '█ █', '▀▀▀'],
  V: ['█ █', '█ █', ' ▀ '],
  W: ['█ █', '█▄█', '▀ ▀'],
  X: ['█ █', '▄▀▄', '▀ ▀'],
  Y: ['█ █', '▀█▀', ' ▀ '],
  Z: ['▀▀█', '▄▀ ', '▀▀▀'],
  '!': ['█', '█', '▄'],
  ':': [' ', '▀', '▀'],
  '.': [' ', ' ', '▀'],
  '-': ['  ', '▀▀', '  '],
  '+': [' ▄ ', '▀█▀', '   '],
  '/': ['  █', ' █ ', '█  '],
  ' ': [' ', ' ', ' '],
};

function render(font: Record<string, string[]>, rowsN: number, text: string, gap = ' '): string[] {
  const rows = Array.from({ length: rowsN }, () => '');
  const chars = [...text.toUpperCase()];
  chars.forEach((ch, i) => {
    const g = font[ch] ?? font[' ']!;
    g.forEach((line, r) => (rows[r] += line + (i < chars.length - 1 ? gap : '')));
  });
  return rows;
}

export function blockLines(text: string): string[] {
  return render(FONT, 5, text);
}

export function miniLines(text: string): string[] {
  return render(MINI, 3, text);
}

/** Width in columns of `text` in the big (5-row) or mini (3-row) font. */
export const blockWidth = (text: string, mini = false): number => (mini ? miniLines(text) : blockLines(text))[0]!.length;

/**
 * Big block-letter text with a horizontal gradient, an optional moving shine
 * and an optional drop shadow (one row of ▀ shading under the letters).
 */
export function BlockText({
  text,
  from,
  to,
  shine,
  mini = false,
  shadow,
}: {
  text: string;
  from: string;
  to: string;
  shine?: number;
  mini?: boolean;
  /** Shadow color: draws a soft offset echo of the glyphs. */
  shadow?: string;
}) {
  const lines = mini ? miniLines(text) : blockLines(text);
  const w = lines[0]!.length;
  const colored = (line: string, y: number) =>
    [...line].map((ch, x) => {
      let c = mix(from, to, w > 1 ? x / (w - 1) : 0);
      if (shine !== undefined) {
        const d = Math.abs(x - y * 2 - shine);
        if (d < 4) c = mix(c, '#FFFFFF', (4 - d) / 5);
      }
      return { ch, c };
    });
  if (!shadow || mini) {
    return (
      <Box flexDirection="column">
        {lines.map((line, y) => (
          <Text key={y}>
            {colored(line, y).map((p, x) => (
              <Text key={x} color={p.c}>
                {p.ch}
              </Text>
            ))}
          </Text>
        ))}
      </Box>
    );
  }
  // Shadow: a copy of the glyph shifted one column right and one row down, drawn behind.
  const H = lines.length + 1;
  const W = w + 1;
  const grid: { ch: string; c?: string }[][] = Array.from({ length: H }, () => Array.from({ length: W }, () => ({ ch: ' ' })));
  lines.forEach((line, y) =>
    [...line].forEach((ch, x) => {
      if (ch !== ' ') grid[y + 1]![x + 1] = { ch: '█', c: shadow };
    }),
  );
  lines.forEach((line, y) => colored(line, y).forEach((p, x) => p.ch !== ' ' && (grid[y]![x] = { ch: p.ch, c: p.c })));
  return (
    <Box flexDirection="column">
      {grid.map((row, y) => (
        <Text key={y}>
          {row.map((p, x) => (
            <Text key={x} color={p.c}>
              {p.ch}
            </Text>
          ))}
        </Text>
      ))}
    </Box>
  );
}
