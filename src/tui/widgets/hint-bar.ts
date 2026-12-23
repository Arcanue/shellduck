/**
 * HintBar: one row of `[Key] label` chips for what the focused element can do (report 03 §4.5).
 * It never wraps: when the row is narrow, the least important chips drop out (highest priority
 * value first), and the help chip (`[?] Help`) always stays, last. Chips are clickable: a click
 * fires the action through the focus chain, exactly like its key.
 */

import { useState, type ReactElement } from 'react';

import type { HintChip, Rect } from '../../engine/contracts/index.js';
import { chipWidth, fitHints } from '../../engine/input/index.js';
import { Box, h } from '../components/primitives.js';
import { useHints, useUiSize } from '../host/context.js';
import { KeyChip } from './display.js';

/** Cells between chips. */
export const HINT_BAR_GAP = 2;

/** The chips that fit `width`: help chips last and always kept (as far as they fit themselves). */
export function layoutHints(chips: readonly HintChip[], width: number, gap = HINT_BAR_GAP): HintChip[] {
  const help = chips.filter((c) => c.group === 'help');
  const rest = chips.filter((c) => c.group !== 'help');
  const keptHelp = fitHints(help, width, gap);
  const helpWidth = keptHelp.reduce((sum, c, i) => sum + chipWidth(c) + (i > 0 ? gap : 0), 0);
  const room = keptHelp.length > 0 ? width - helpWidth - gap : width;
  return [...fitHints(rest, Math.max(0, room), gap), ...keptHelp];
}

export interface HintBarProps {
  /** Chips to show (default: the focus chain's, from `useHints`). */
  readonly chips?: readonly HintChip[];
  readonly gap?: number;
}

/** The hint bar row. */
export function HintBar(props: HintBarProps): ReactElement {
  const fromFocus = useHints();
  const size = useUiSize();
  const [width, setWidth] = useState<number | undefined>(undefined);
  const gap = props.gap ?? HINT_BAR_GAP;
  const chips = layoutHints(props.chips ?? fromFocus, Math.max(0, (width ?? size.width) - 2), gap);
  return h(
    Box,
    {
      height: 1,
      flexGrow: 1,
      flexShrink: 0,
      alignSelf: 'stretch',
      paddingX: 1,
      columnGap: gap,
      overflow: 'hidden',
      onLayout: (rect: Rect) => setWidth(rect.width),
    },
    ...chips.map((c) => h(KeyChip, { key: c.action, legend: c.chip, label: c.label, action: c.action })),
  );
}
