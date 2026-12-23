/**
 * Modal and Confirm: dialogs on the overlay layer, rendered through a Portal so they center on the
 * screen wherever they are declared. The backdrop dims everything (scrim), focus stays inside the
 * dialog (focus scope) and returns where it was on close, Esc, Backspace, right click or a click on
 * the backdrop close it.
 */

import type { ReactElement, ReactNode } from 'react';

import type { ActionId } from '../../engine/contracts/index.js';
import type { Dimension } from '../../hub/contracts/index.js';
import { Box, Text, h } from '../components/primitives.js';
import { Portal } from '../components/portal.js';
import { Button } from './controls.js';

export interface ModalProps {
  readonly title?: string;
  readonly children?: ReactNode;
  /** Esc, Backspace, right click or a click on the backdrop. */
  readonly onClose?: () => void;
  readonly width?: Dimension;
  readonly height?: Dimension;
  /** Dim the screen behind (default true). */
  readonly scrim?: boolean;
  /** Extra actions for the dialog (return true when handled). */
  readonly onAction?: (action: ActionId) => boolean | void;
}

/** A centred dialog over a dimmed screen. */
export function Modal(props: ModalProps): ReactElement {
  const close = (): boolean => {
    if (props.onClose === undefined) return false;
    props.onClose();
    return true;
  };
  return h(
    Portal,
    null,
    h(
      Box,
      {
        layer: 'overlay',
        scrim: props.scrim !== false,
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
        justifyContent: 'center',
        alignItems: 'center',
        onClick: () => void close(),
        onContextMenu: () => void close(),
      },
      h(
        Box,
        {
          flexDirection: 'column',
          border: 'rounded',
          borderColor: 'border.strong',
          bg: 'surface.overlay',
          fg: 'text.primary',
          paddingX: 2,
          paddingY: 1,
          gap: 1,
          focusScope: true,
          maxWidth: '90%',
          maxHeight: '90%',
          ...(props.title !== undefined ? { title: props.title } : {}),
          ...(props.width !== undefined ? { width: props.width } : {}),
          ...(props.height !== undefined ? { height: props.height } : {}),
          // Clicks inside the dialog must not reach the backdrop.
          onClick: (ev) => ev.stopPropagation(),
          onContextMenu: (ev) => {
            ev.stopPropagation();
            close();
          },
          onAction: (action: ActionId) => {
            if (props.onAction?.(action) === true) return true;
            if (action === 'nav.back') return close();
            return false;
          },
        },
        props.children,
      ),
    ),
  );
}

export interface ConfirmProps {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  /** A destructive action: red confirm button, focus starts on Cancel. */
  readonly danger?: boolean;
  readonly width?: Dimension;
}

/** A yes/no dialog. Enter presses the focused button; ←/→ move between them; Esc cancels. */
export function Confirm(props: ConfirmProps): ReactElement {
  const danger = props.danger === true;
  return h(
    Modal,
    { title: props.title, onClose: props.onCancel, width: props.width ?? 48 },
    h(Text, { fg: 'text.primary' }, props.message),
    h(
      Box,
      { justifyContent: 'flex-end', columnGap: 2 },
      h(Button, { label: props.cancelLabel ?? 'Cancel', onPress: props.onCancel, variant: 'secondary', autoFocus: danger }),
      h(Button, { label: props.confirmLabel ?? 'OK', onPress: props.onConfirm, variant: danger ? 'danger' : 'primary', autoFocus: !danger }),
    ),
  );
}

