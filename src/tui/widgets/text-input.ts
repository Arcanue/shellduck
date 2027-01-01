/**
 * TextInput: a labelled one-line field. Typing, cursor keys (←/→, Home/End, Ctrl+A/E/W/U), word
 * jumps and bracketed paste are handled by the host's 'sudocade-input' (pastes are cleaned: no control
 * characters, line breaks become spaces); Enter submits, Esc cancels (Back).
 */

import type { ReactElement } from 'react';

import type { Dimension } from '../../hub/contracts/index.js';
import { Box, Input, Text, h } from '../components/primitives.js';
import { useIsFocused } from '../host/context.js';
import { useFocusId } from './ids.js';

export interface TextInputProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit?: (value: string) => void;
  readonly label?: string;
  readonly placeholder?: string;
  readonly maxLength?: number;
  readonly secret?: boolean;
  readonly width?: Dimension;
  readonly focusId?: string;
  readonly autoFocus?: boolean;
  readonly disabled?: boolean;
}

/** A labelled text field: `Label  [value___________]`. */
export function TextInput(props: TextInputProps): ReactElement {
  const id = useFocusId(props.focusId);
  const focused = useIsFocused(id);
  return h(
    Box,
    { columnGap: 1, ...(props.width !== undefined ? { width: props.width } : {}) },
    props.label !== undefined ? h(Text, { fg: focused ? 'accent.primary' : 'text.secondary', bold: focused, wrap: 'truncate', flexShrink: 0 }, props.label) : null,
    h(Input, {
      value: props.value,
      onChange: props.onChange,
      ...(props.onSubmit !== undefined ? { onSubmit: props.onSubmit } : {}),
      ...(props.placeholder !== undefined ? { placeholder: props.placeholder } : {}),
      ...(props.maxLength !== undefined ? { maxLength: props.maxLength } : {}),
      ...(props.secret === true ? { secret: true } : {}),
      ...(props.autoFocus === true ? { autoFocus: true } : {}),
      ...(props.disabled === true ? { disabled: true } : {}),
      focusable: props.disabled !== true,
      focusId: id,
      flexGrow: 1,
      bg: focused ? 'surface.overlay' : 'surface.sunken',
      fg: props.disabled === true ? 'text.disabled' : 'text.primary',
      underline: focused,
    }),
  );
}
