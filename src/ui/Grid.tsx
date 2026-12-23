import { Box, Text } from 'ink';
import React, { memo } from 'react';

/** One terminal cell. `ch` should be exactly one column wide (use cellWidth 2 for square-ish pixels). */
export interface Cell {
  ch: string;
  fg?: string;
  bg?: string;
  bold?: boolean;
}

export const EMPTY: Cell = { ch: ' ' };

/** Make a 2D cell buffer filled with `fill`. */
export function makeBuffer(width: number, height: number, fill: Cell = EMPTY): Cell[][] {
  return Array.from({ length: height }, () => Array.from({ length: width }, () => fill));
}

/** Write a string into a buffer row starting at x. */
export function drawText(buf: Cell[][], x: number, y: number, text: string, style: Omit<Cell, 'ch'> = {}): void {
  const row = buf[y];
  if (!row) return;
  [...text].forEach((ch, i) => {
    if (x + i >= 0 && x + i < row.length) row[x + i] = { ...style, ch };
  });
}

const same = (a: Cell, b: Cell) => a.fg === b.fg && a.bg === b.bg && !!a.bold === !!b.bold;

const Row = memo(function Row({ cells }: { cells: Cell[] }) {
  // Merge consecutive cells with identical style into one <Text> to keep renders cheap.
  const runs: { style: Cell; text: string }[] = [];
  for (const c of cells) {
    const last = runs[runs.length - 1];
    if (last && same(last.style, c)) last.text += c.ch;
    else runs.push({ style: c, text: c.ch });
  }
  return (
    <Text wrap="truncate">
      {runs.map((r, i) => (
        <Text key={i} color={r.style.fg} backgroundColor={r.style.bg} bold={r.style.bold}>
          {r.text}
        </Text>
      ))}
    </Text>
  );
}, (a, b) => {
  if (a.cells.length !== b.cells.length) return false;
  for (let i = 0; i < a.cells.length; i++) {
    const x = a.cells[i]!;
    const y = b.cells[i]!;
    if (x.ch !== y.ch || !same(x, y)) return false;
  }
  return true;
});

/** Renders a 2D cell buffer efficiently. Ideal for arcade games: build a buffer each frame, render it. */
export function Grid({ cells }: { cells: Cell[][] }) {
  return (
    <Box flexDirection="column">
      {cells.map((row, y) => (
        <Row key={y} cells={row} />
      ))}
    </Box>
  );
}
