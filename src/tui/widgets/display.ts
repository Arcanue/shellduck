/**
 * Display widgets: key chips, badges, state icons, progress bars, spinners, sparklines and cards.
 * Colours are theme token paths, resolved at paint time; glyphs follow the glyph tier.
 */

import type { ReactElement, ReactNode } from 'react';

import type { ActionId } from '../../engine/contracts/index.js';
import { pickGlyph } from '../../engine/contracts/index.js';
import type { ColorRef, Dimension } from '../../hub/contracts/index.js';
import type { ToastLevel } from '../../hub/contracts/index.js';
import { Box, Text, h } from '../components/primitives.js';
import { useFrame, useGlyphTier, useReducedMotion, useTheme } from '../host/context.js';
import { progressTrack } from '../themes/contrast.js';
import { EIGHTHS, GLYPHS, SPARK_ASCII, SPARK_BLOCKS, SPINNER_ASCII, SPINNER_BRAILLE } from './glyphs.js';
import { useFocusId } from './ids.js';

export interface KeyChipProps {
  /** The key legend ('Enter', '↑', '?'). */
  readonly legend: string;
  readonly label?: string;
  /** Clicking the chip fires this action through the focus chain. */
  readonly action?: ActionId;
}

/** `[Key] label`: the key in an inverse chip, the label in the soft chip colour. Clickable with `action`. */
export function KeyChip(props: KeyChipProps): ReactElement {
  return h(
    Box,
    { flexShrink: 0, ...(props.action !== undefined ? { action: props.action, hoverStyle: { underline: true } } : {}) },
    h(
      Text,
      { wrap: 'clip' },
      h(Text, { fg: 'chip.keyFg', bg: 'chip.keyBg', bold: true }, ` ${props.legend} `),
      props.label !== undefined && props.label !== '' ? h(Text, { fg: 'chip.label' }, ` ${props.label}`) : null,
    ),
  );
}

/** Badge colours. */
export type BadgeTone = 'accent' | 'success' | 'danger' | 'warning' | 'info' | 'muted';

const TONE: Readonly<Record<BadgeTone, ColorRef>> = {
  accent: 'accent.primary',
  success: 'status.success',
  danger: 'status.danger',
  warning: 'status.warning',
  info: 'status.info',
  muted: 'text.muted',
};

/** A small filled label: ` NEW `, ` 3 `. */
export function Badge(props: { readonly text: string; readonly tone?: BadgeTone }): ReactElement {
  return h(Text, { fg: 'text.onAccent', bg: TONE[props.tone ?? 'accent'], bold: true, wrap: 'clip' }, ` ${props.text} `);
}

/** Agent session states (synthesis §4.1). */
export type SessionState = 'needsYou' | 'working' | 'done' | 'idle' | 'error';

const STATE_GLYPH = { needsYou: GLYPHS.needsYou, working: GLYPHS.working, done: GLYPHS.done, idle: GLYPHS.idle, error: GLYPHS.error } as const;

/** One-cell state icon: shape and colour both carry the state. */
export function StateIcon(props: { readonly state: SessionState; readonly label?: string }): ReactElement {
  const tier = useGlyphTier();
  return h(
    Text,
    { wrap: 'truncate' },
    h(Text, { fg: `session.${props.state}`, bold: props.state === 'needsYou' || props.state === 'error' }, pickGlyph(STATE_GLYPH[props.state], tier)),
    props.label !== undefined ? h(Text, { fg: 'text.secondary' }, ` ${props.label}`) : null,
  );
}

/** The icon and colour for a toast level. */
export function toastLook(level: ToastLevel): { readonly glyph: keyof typeof GLYPHS; readonly color: ColorRef } {
  switch (level) {
    case 'success':
      return { glyph: 'success', color: 'status.success' };
    case 'warning':
      return { glyph: 'warning', color: 'status.warning' };
    case 'error':
      return { glyph: 'error', color: 'status.danger' };
    case 'needs-you':
      return { glyph: 'needsYou', color: 'session.needsYou' };
    case 'neutral':
      return { glyph: 'dot', color: 'text.secondary' };
    default:
      return { glyph: 'info', color: 'status.info' };
  }
}

/** The bar cells for a fraction: full cells, an optional partial cell (G2 eighths), empty cells. */
export function barCells(value: number, width: number, tier: number): { full: number; partial: string; empty: number } {
  const v = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  if (tier >= 2) {
    const eighths = Math.round(v * width * 8);
    const full = Math.floor(eighths / 8);
    const rest = eighths % 8;
    const partial = rest > 0 ? EIGHTHS[rest - 1]! : '';
    return { full, partial, empty: width - full - (partial === '' ? 0 : 1) };
  }
  const full = Math.round(v * width);
  return { full, partial: '', empty: width - full };
}

export interface ProgressBarProps {
  /** 0…1. */
  readonly value: number;
  /** Bar width in cells (default 20). */
  readonly width?: number;
  readonly color?: ColorRef;
  /** Shows ' 42%' after the bar. */
  readonly showPercent?: boolean;
}

/** A progress bar: eighth blocks at G2, full blocks at G1, `#` and `-` in ASCII. */
export function ProgressBar(props: ProgressBarProps): ReactElement {
  const tier = useGlyphTier();
  const theme = useTheme();
  const width = Math.max(1, props.width ?? 20);
  const { full, partial, empty } = barCells(props.value, width, tier);
  const fill = pickGlyph(GLYPHS.barFull, tier);
  return h(
    Text,
    { wrap: 'clip' },
    h(Text, { fg: props.color ?? 'accent.primary' }, fill.repeat(full) + partial),
    h(Text, { fg: progressTrack(theme) }, pickGlyph(GLYPHS.barEmpty, tier).repeat(Math.max(0, empty))),
    props.showPercent === true ? h(Text, { fg: 'text.secondary' }, ` ${Math.round(Math.min(1, Math.max(0, props.value || 0)) * 100)}%`) : null,
  );
}

/** A spinner (braille at G2, `|/-\` below; a still dot with reduced motion). */
export function Spinner(props: { readonly label?: string; readonly intervalMs?: number; readonly color?: ColorRef }): ReactElement {
  const tier = useGlyphTier();
  const reduced = useReducedMotion();
  const frames = tier >= 2 ? SPINNER_BRAILLE : SPINNER_ASCII;
  const frame = useFrame(props.intervalMs ?? 100);
  const glyph = reduced ? pickGlyph(GLYPHS.dot, tier) : frames[frame % frames.length]!;
  return h(
    Text,
    { wrap: 'truncate' },
    h(Text, { fg: props.color ?? 'accent.primary' }, glyph),
    props.label !== undefined ? h(Text, { fg: 'text.secondary' }, ` ${props.label}`) : null,
  );
}

export interface SparklineProps {
  readonly values: readonly number[];
  /** Cells (default: one per value). The last `width` values are shown. */
  readonly width?: number;
  readonly min?: number;
  readonly max?: number;
  readonly color?: ColorRef;
}

/** The sparkline text for values (exported for tests and non-React drawing). */
export function sparkText(values: readonly number[], width: number, tier: number, min?: number, max?: number): string {
  const ramp = tier >= 2 ? SPARK_BLOCKS : SPARK_ASCII;
  const shown = values.slice(Math.max(0, values.length - width));
  const finite = shown.filter((v) => Number.isFinite(v));
  const lo = min ?? (finite.length > 0 ? Math.min(...finite) : 0);
  const hi = max ?? (finite.length > 0 ? Math.max(...finite) : 1);
  const span = hi - lo || 1;
  let out = ' '.repeat(Math.max(0, width - shown.length));
  for (const v of shown) out += Number.isFinite(v) ? ramp[Math.min(ramp.length - 1, Math.max(0, Math.round(((v - lo) / span) * (ramp.length - 1))))]! : ' ';
  return out;
}

/** A one-row sparkline (lower blocks at G2, an ASCII ramp below). */
export function Sparkline(props: SparklineProps): ReactElement {
  const tier = useGlyphTier();
  const width = props.width ?? props.values.length;
  return h(Text, { fg: props.color ?? 'accent.secondary', wrap: 'clip' }, sparkText(props.values, width, tier, props.min, props.max));
}

export interface CardProps {
  readonly title?: string;
  readonly subtitle?: string;
  readonly children?: ReactNode;
  readonly width?: Dimension;
  readonly height?: Dimension;
  readonly flexGrow?: number;
  /** Makes the card focusable and clickable (Enter or a click). */
  readonly onPress?: () => void;
  readonly onDoubleClick?: () => void;
  readonly focusId?: string;
  /** Marks the card (accent border) without moving focus. */
  readonly selected?: boolean;
}

/** A bordered, raised panel with an optional title; focusable when it can be pressed. */
export function Card(props: CardProps): ReactElement {
  const id = useFocusId(props.focusId);
  const interactive = props.onPress !== undefined || props.focusId !== undefined;
  return h(
    Box,
    {
      flexDirection: 'column',
      border: 'rounded',
      bg: 'surface.raised',
      borderColor: props.selected === true ? 'accent.primary' : 'border.normal',
      paddingX: 1,
      ...(props.title !== undefined ? { title: props.title } : {}),
      ...(props.width !== undefined ? { width: props.width } : {}),
      ...(props.height !== undefined ? { height: props.height } : {}),
      ...(props.flexGrow !== undefined ? { flexGrow: props.flexGrow } : {}),
      ...(interactive ? { focusable: true, focusId: id, hoverStyle: { bg: 'focus.hoverBg' } } : {}),
      ...(props.onPress !== undefined ? { onClick: () => props.onPress?.() } : {}),
      ...(props.onDoubleClick !== undefined ? { onDoubleClick: () => props.onDoubleClick?.() } : {}),
    },
    props.subtitle !== undefined ? h(Text, { fg: 'text.muted', wrap: 'truncate' }, props.subtitle) : null,
    props.children,
  );
}
