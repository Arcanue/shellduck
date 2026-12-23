/** Words that stand on the pond itself, not on a button or a card. */

import type { ReactElement, ReactNode } from 'react';

import type { Dimension } from '../../contracts/index.js';
import { Canvas, Column, h, useTheme, type DrawPicture } from '../../../tui/index.js';

export interface WordsProps {
  readonly width?: Dimension;
  readonly maxWidth?: Dimension;
  readonly marginTop?: number;
  readonly flexShrink?: number;
  readonly align?: 'left' | 'center';
  readonly key?: string | number;
  readonly children?: ReactNode;
}

/**
 * Lays its lines on a strip of calm water, one column wider than them on both sides. The sun, a
 * cloud or a flower can be anywhere under a page, and none of them may cost a word.
 */
export function Words(props: WordsProps): ReactElement {
  const theme = useTheme();
  const draw: DrawPicture = (p) => p.roundRect(0, 0, p.width, p.height, 1, theme.surface.sunken, 0.86);
  return h(
    Column,
    {
      flexShrink: props.flexShrink ?? 0,
      paddingX: 1,
      overflow: 'hidden',
      alignItems: props.align === 'center' ? 'center' : 'flex-start',
      ...(props.align === 'center' ? {} : { alignSelf: 'flex-start' as const }),
      ...(props.width !== undefined ? { width: props.width } : {}),
      ...(props.maxWidth !== undefined ? { maxWidth: props.maxWidth } : {}),
      ...(props.marginTop !== undefined ? { marginTop: props.marginTop } : {}),
    },
    h(Canvas, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, draw, rev: theme.surface.sunken }),
    props.children,
  );
}
