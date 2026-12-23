/**
 * Buttons, toggles and sliders. All are focusable (Tab order = tree order), work with Enter/Space
 * (`nav.confirm`) and the mouse, and show focus by shape as well as colour (`[Label]` brackets,
 * a bold thumb) so it reads at every colour depth.
 */

import type { ReactElement } from 'react';

import type { ActionId } from '../../engine/contracts/index.js';
import { pickGlyph } from '../../engine/contracts/index.js';
import type { ColorRef, Dimension, StyleProps, UiPointerEvent } from '../../hub/contracts/index.js';
import { Box, Text, h } from '../components/primitives.js';
import { useGlyphTier, useIsFocused } from '../host/context.js';
import { GLYPHS } from './glyphs.js';
import { useFocusId } from './ids.js';

/** Button looks. */
export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';

export interface ButtonProps {
  readonly label: string;
  /** Called on click, Enter or Space. */
  readonly onPress?: () => void;
  /** Without `onPress`: an action fired through the focus chain (like its key). */
  readonly action?: ActionId;
  readonly variant?: ButtonVariant;
  readonly focusId?: string;
  readonly autoFocus?: boolean;
  readonly disabled?: boolean;
  readonly width?: Dimension;
}

const BUTTON_COLORS: Readonly<Record<ButtonVariant, { readonly fg: ColorRef; readonly bg?: ColorRef }>> = {
  primary: { fg: 'text.onAccent', bg: 'accent.primary' },
  secondary: { fg: 'text.primary', bg: 'surface.raised' },
  danger: { fg: 'text.onAccent', bg: 'status.danger' },
  ghost: { fg: 'text.secondary' },
};

const BUTTON_FOCUS: Readonly<Record<ButtonVariant, StyleProps>> = {
  primary: { bold: true },
  secondary: { fg: 'focus.selectionFg', bg: 'focus.selectionBg', bold: true },
  danger: { bold: true },
  ghost: { fg: 'focus.selectionFg', bg: 'focus.selectionBg', bold: true },
};

/** A push button: ` Label ` normally, `[Label]` while focused. */
export function Button(props: ButtonProps): ReactElement {
  const id = useFocusId(props.focusId);
  const focused = useIsFocused(id);
  const variant = props.variant ?? 'secondary';
  const colors = BUTTON_COLORS[variant];
  const disabled = props.disabled === true;
  const label = focused && !disabled ? `[${props.label}]` : ` ${props.label} `;
  return h(
    Box,
    {
      focusable: !disabled,
      focusId: id,
      ...(props.autoFocus === true ? { autoFocus: true } : {}),
      ...(disabled ? { disabled: true } : {}),
      ...(props.width !== undefined ? { width: props.width } : {}),
      flexShrink: 0,
      alignSelf: 'flex-start',
      justifyContent: 'center',
      fg: disabled ? 'text.disabled' : colors.fg,
      ...(colors.bg !== undefined ? { bg: disabled ? 'surface.sunken' : colors.bg } : {}),
      ...(disabled ? {} : { hoverStyle: { underline: true }, focusStyle: BUTTON_FOCUS[variant] }),
      ...(props.onPress !== undefined ? { onClick: () => props.onPress?.() } : props.action !== undefined ? { action: props.action } : {}),
    },
    h(Text, { wrap: 'truncate' }, label),
  );
}

export interface ToggleProps {
  readonly label: string;
  readonly value: boolean;
  readonly onChange: (value: boolean) => void;
  readonly focusId?: string;
  readonly autoFocus?: boolean;
  readonly disabled?: boolean;
  /** Words shown after the box (default none). */
  readonly onText?: string;
  readonly offText?: string;
}

/** A checkbox-style toggle: `[x] Label` / `[ ] Label`. Enter, Space or a click flips it; ←/→ set it. */
export function Toggle(props: ToggleProps): ReactElement {
  const id = useFocusId(props.focusId);
  const disabled = props.disabled === true;
  const state = props.value ? (props.onText ?? '') : (props.offText ?? '');
  return h(
    Box,
    {
      focusable: !disabled,
      focusId: id,
      ...(props.autoFocus === true ? { autoFocus: true } : {}),
      ...(disabled ? { disabled: true } : {}),
      fg: disabled ? 'text.disabled' : 'text.primary',
      ...(disabled ? {} : { hoverStyle: { bg: 'focus.hoverBg' } }),
      onClick: () => props.onChange(!props.value),
      onAction: (action: ActionId) => {
        if (action === 'nav.left' && props.value) props.onChange(false);
        else if (action === 'nav.right' && !props.value) props.onChange(true);
        else return false;
        return true;
      },
    },
    h(Text, { fg: props.value ? 'accent.primary' : 'text.muted', bold: props.value }, props.value ? '[x]' : '[ ]'),
    h(Text, null, ` ${props.label}`),
    state !== '' ? h(Text, { fg: 'text.muted' }, ` ${state}`) : null,
  );
}

export interface SliderProps {
  readonly label?: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly onChange: (value: number) => void;
  /** Track width in cells (default 20). */
  readonly width?: number;
  readonly focusId?: string;
  readonly disabled?: boolean;
  /** Value text after the track (default the number). */
  readonly format?: (value: number) => string;
}

/** Clamps and snaps a slider value to its step. */
export function snapValue(value: number, min: number, max: number, step: number): number {
  const snapped = Math.round((value - min) / step) * step + min;
  return Math.min(max, Math.max(min, Number(snapped.toFixed(6))));
}

/** A horizontal slider: ←/→ step, PgUp/PgDn ten steps, Home/End ends, click or drag to set. */
export function Slider(props: SliderProps): ReactElement {
  const id = useFocusId(props.focusId);
  const tier = useGlyphTier();
  const focused = useIsFocused(id);
  const min = props.min ?? 0;
  const max = props.max ?? 100;
  const step = props.step ?? 1;
  const width = Math.max(3, props.width ?? 20);
  const disabled = props.disabled === true;
  const value = snapValue(props.value, min, max, step);
  const span = max - min || 1;
  const thumb = Math.round(((value - min) / span) * (width - 1));
  const set = (v: number): void => {
    const next = snapValue(v, min, max, step);
    if (next !== value) props.onChange(next);
  };
  const fromPointer = (ev: UiPointerEvent): void => {
    if (disabled) return;
    const x = Math.max(0, Math.min(width - 1, ev.localX));
    set(min + (x / (width - 1)) * span);
  };
  const full = pickGlyph(GLYPHS.trackFull, tier);
  const empty = pickGlyph(GLYPHS.trackEmpty, tier);
  return h(
    Box,
    {
      focusable: !disabled,
      focusId: id,
      ...(disabled ? { disabled: true } : {}),
      focusStyle: { bold: true },
      columnGap: 1,
      onAction: (action: ActionId) => {
        switch (action) {
          case 'nav.left':
            set(value - step);
            return true;
          case 'nav.right':
            set(value + step);
            return true;
          case 'nav.pageUp':
            set(value + step * 10);
            return true;
          case 'nav.pageDown':
            set(value - step * 10);
            return true;
          case 'nav.first':
            set(min);
            return true;
          case 'nav.last':
            set(max);
            return true;
          default:
            return false;
        }
      },
    },
    props.label !== undefined ? h(Text, { fg: disabled ? 'text.disabled' : 'text.primary', wrap: 'truncate' }, props.label) : null,
    h(
      Box,
      { width, flexShrink: 0, onPointerDown: fromPointer, onPointerMove: fromPointer },
      h(
        Text,
        { wrap: 'clip' },
        h(Text, { fg: disabled ? 'text.disabled' : 'accent.primary' }, full.repeat(thumb)),
        h(Text, { fg: disabled ? 'text.disabled' : focused ? 'focus.ring' : 'text.primary', bold: true }, pickGlyph(GLYPHS.thumb, tier)),
        h(Text, { fg: 'border.normal' }, empty.repeat(width - 1 - thumb)),
      ),
    ),
    h(Text, { fg: 'text.secondary' }, props.format !== undefined ? props.format(value) : String(value)),
  );
}
