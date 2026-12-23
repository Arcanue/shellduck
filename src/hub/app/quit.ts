/**
 * The question before the hub closes: a small card with two buttons. Pressing Ctrl+C again
 * (`app.quit`, CSI 99;5u under the kitty protocol) confirms, so "Ctrl+C twice" always gets you out.
 */

import type { ReactElement } from 'react';

import type { Overlay } from '../contracts/index.js';
import { Box, Spacer, Text, h, usePictures, useUiSize } from '../../tui/index.js';
import { Dialog, DIALOG_PAD } from './ui/card.js';
import { MenuButton } from './ui/kit.js';

export interface QuitConfirmProps {
  readonly overlay: Extract<Overlay, { kind: 'confirm' }>;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

/** Columns of the card. */
const WIDTH = 50;
/** Rows over and under its content. */
const PAD_Y = 2;

/** A yes/no dialog where Ctrl+C means yes. */
export function QuitConfirm(props: QuitConfirmProps): ReactElement {
  const o = props.overlay;
  const size = useUiSize();
  const width = Math.min(WIDTH, size.width - 2);
  const button = Math.floor((width - 2 * DIALOG_PAD - 2) / 2);
  const danger = o.danger === true;
  return h(
    Dialog,
    {
      width,
      // Two lines, a free row and the buttons.
      height: 3 + (usePictures() ? 3 : 1) + 2 * PAD_Y,
      padY: PAD_Y,
      edge: danger ? 'status.danger' : 'accent.primary',
      onClose: props.onCancel,
      onAction: (action) => {
        if (action !== 'app.quit') return false;
        props.onConfirm();
        return true;
      },
    },
    h(Box, { height: 1, justifyContent: 'center', flexShrink: 0 }, h(Text, { bold: true, fg: 'text.primary', wrap: 'truncate' }, o.title.trim())),
    h(Box, { height: 1, justifyContent: 'center', flexShrink: 0 }, h(Text, { fg: 'text.secondary', wrap: 'truncate' }, o.body)),
    h(Spacer, null),
    h(
      Box,
      { justifyContent: 'center', columnGap: 2, flexShrink: 0 },
      h(MenuButton, { label: o.cancelLabel, focusId: 'confirm.no', width: button, onPress: props.onCancel, autoFocus: danger }),
      h(MenuButton, { label: o.confirmLabel, focusId: 'confirm.yes', width: button, onPress: props.onConfirm, autoFocus: !danger }),
    ),
  );
}
