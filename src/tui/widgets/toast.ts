/**
 * Toast stack: up to MAX_TOASTS notes in the bottom-right corner on the overlay layer (above the
 * game slot too: the host re-applies overlay cells after the slot paints). The shell owns the list
 * and its expiry (`pushToast`, `expireToasts`); a click opens a toast's session or dismisses it,
 * a right click dismisses it.
 */

import type { ReactElement } from 'react';

import { pickGlyph } from '../../engine/contracts/index.js';
import { MAX_TOASTS, type Toast } from '../../hub/contracts/index.js';
import { Box, Column, Text, h } from '../components/primitives.js';
import { Portal } from '../components/portal.js';
import { useGlyphTier } from '../host/context.js';
import { toastLook } from './display.js';
import { GLYPHS } from './glyphs.js';

export interface ToastStackProps {
  readonly toasts: readonly Toast[];
  readonly onDismiss?: (id: string) => void;
  /** Click on a toast with a session: jump there. */
  readonly onOpen?: (toast: Toast) => void;
  /** Toast width (default 40). */
  readonly width?: number;
  /** Rows kept free at the bottom (the hint bar; default 1). */
  readonly bottom?: number;
}

/** The toast stack (newest at the bottom). */
export function ToastStack(props: ToastStackProps): ReactElement | null {
  const tier = useGlyphTier();
  const shown = props.toasts.slice(Math.max(0, props.toasts.length - MAX_TOASTS));
  if (shown.length === 0) return null;
  return h(
    Portal,
    null,
    h(
      Column,
      { layer: 'overlay', position: 'absolute', right: 1, bottom: props.bottom ?? 1, width: props.width ?? 40, maxWidth: '100%', alignItems: 'stretch' },
      ...shown.map((t) => {
        const look = toastLook(t.level);
        return h(
          Box,
          {
            key: t.id,
            border: 'rounded',
            borderColor: look.color,
            bg: 'surface.overlay',
            paddingX: 1,
            columnGap: 1,
            onClick: () => {
              if (t.sessionKey !== undefined && props.onOpen !== undefined) props.onOpen(t);
              else props.onDismiss?.(t.id);
            },
            onContextMenu: (ev) => {
              ev.stopPropagation();
              props.onDismiss?.(t.id);
            },
            hoverStyle: { bold: true },
          },
          h(Text, { fg: look.color, bold: true, flexShrink: 0 }, pickGlyph(GLYPHS[look.glyph], tier)),
          h(Text, { fg: 'text.primary', flexShrink: 1 }, t.text),
        );
      }),
    ),
  );
}
