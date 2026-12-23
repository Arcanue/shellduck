import { Box, Text } from 'ink';
import React, { useEffect, useRef, useState } from 'react';
import { colors, mix, shade, tint } from '../ui/theme.js';

/** Total length of a screen change, ms: the sweep covers the old screen, then uncovers the new one. */
export const TRANSITION_MS = 300;

/** Ease in-out (smoothstep), 0..1 → 0..1. */
export const ease = (t: number): number => {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
};

/**
 * Columns covered on row `y` at progress `p` (0..1): first half grows from the left edge, second
 * half shrinks toward the right edge; the edge leans so the sweep runs diagonally. [from, to).
 */
export function coveredSpan(p: number, y: number, rows: number, cols: number): [number, number] {
  const lean = Math.min(16, Math.round(cols / 6));
  const skew = rows > 1 ? Math.round((lean * (rows - 1 - y)) / (rows - 1)) : 0;
  const span = cols + lean;
  if (p < 0.5) {
    const edge = Math.round(ease(p * 2) * span) - skew;
    return [0, Math.max(0, Math.min(cols, edge))];
  }
  const edge = Math.round(ease((p - 0.5) * 2) * span) - skew;
  return [Math.max(0, Math.min(cols, edge)), cols];
}

/**
 * A short diagonal wipe in the destination's color, drawn over the screen. Calls `onSwitch` at the
 * midpoint (the screen is fully covered, so the change is never seen) and `onDone` at the end.
 */
export function Transition({
  color,
  width,
  height,
  onSwitch,
  onDone,
}: {
  color: string;
  width: number;
  height: number;
  onSwitch: () => void;
  onDone: () => void;
}) {
  const t0 = useRef(Date.now());
  const switched = useRef(false);
  const [p, setP] = useState(0);
  const cbs = useRef({ onSwitch, onDone });
  cbs.current = { onSwitch, onDone };

  useEffect(() => {
    const id = setInterval(() => {
      const next = Math.min(1, (Date.now() - t0.current) / TRANSITION_MS);
      if (next >= 0.5 && !switched.current) {
        switched.current = true;
        cbs.current.onSwitch();
      }
      setP(next);
      if (next >= 1) {
        clearInterval(id);
        cbs.current.onDone();
      }
    }, 16);
    return () => clearInterval(id);
  }, []);

  const deep = shade(color, 0.55);
  const edgeColor = tint(color, 0.35);
  return (
    <Box position="absolute" flexDirection="column" width={width} height={height}>
      {Array.from({ length: height }, (_, y) => {
        const [from, to] = coveredSpan(p, y, height, width);
        const n = to - from;
        if (n <= 0) return <Box key={y} height={1} />; // draws nothing: the screen shows through
        // A bright leading edge, then the body fading from the accent into a deep shade.
        const leading = p < 0.5;
        const body = Math.max(0, n - 2);
        return (
          <Box key={y} marginLeft={from} width={n}>
            <Text wrap="truncate">
              {!leading && <Text color={edgeColor}>{'▐█'.slice(0, Math.min(2, n))}</Text>}
              <Text color={mix(deep, color, 0.35 + 0.3 * Math.sin((y / Math.max(1, height)) * Math.PI))}>{'█'.repeat(body)}</Text>
              {leading && <Text color={edgeColor}>{'█▌'.slice(0, Math.min(2, n))}</Text>}
            </Text>
          </Box>
        );
      })}
    </Box>
  );
}

export const TRANSITION_DEFAULT_COLOR = colors.claude;
