import { Box, Transform } from 'ink';
import React from 'react';
import type { Cell } from '../../ui/Grid.js';

/*
 * A cell-buffer renderer for full-screen animation that does not leak memory.
 *
 * Ink caches text measurements (and wraps) in global, never-evicted maps keyed by the squashed
 * text of each <Text>, and nested colored <Text>s put their ANSI codes into that key. A frame
 * where every row changes every tick (as here) therefore adds ~45 new multi-kilobyte keys per
 * frame, which grows to gigabytes within a minute. Here each row is a single <Transform> whose
 * child text is a constant placeholder of the right width (so the cache sees one key per width),
 * and the transform swaps in the real ANSI-colored row at output time.
 */

const FG = new Map<string, string>();
const BG = new Map<string, string>();

function code(map: Map<string, string>, hex: string, base: number): string {
  let s = map.get(hex);
  if (s === undefined) {
    const n = parseInt(hex.slice(1), 16);
    s = `\x1b[${base};2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}m`;
    if (map.size > 50000) map.clear();
    map.set(hex, s);
  }
  return s;
}

export function ansiRow(cells: Cell[]): string {
  let out = '';
  let fg: string | undefined;
  let bg: string | undefined;
  let bold = false;
  let open = false;
  for (const c of cells) {
    if (!open || c.fg !== fg || c.bg !== bg || !!c.bold !== bold) {
      out += '\x1b[0m';
      if (c.bold) out += '\x1b[1m';
      if (c.fg) out += code(FG, c.fg, 38);
      if (c.bg) out += code(BG, c.bg, 48);
      fg = c.fg;
      bg = c.bg;
      bold = !!c.bold;
      open = true;
    }
    out += c.ch;
  }
  return out + '\x1b[0m';
}

const PLACEHOLDER = new Map<number, string>();
const placeholder = (w: number): string => {
  let s = PLACEHOLDER.get(w);
  if (s === undefined) {
    s = '.'.repeat(w);
    PLACEHOLDER.set(w, s);
  }
  return s;
};

/** Like ui/Grid, for buffers that change every frame. Every cell must be one column wide. */
export function PixelGrid({ cells }: { cells: Cell[][] }) {
  return (
    <Box flexDirection="column">
      {cells.map((row, y) => (
        <Transform key={y} transform={() => ansiRow(row)}>
          {placeholder(row.length)}
        </Transform>
      ))}
    </Box>
  );
}
