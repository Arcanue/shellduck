/**
 * A list of settings: a row says what it is on the left and how it is set on the right. ←→ change
 * the lit row, Enter flips it, steps it or opens its page. One line under the list says more about
 * the lit row when its name is not enough.
 */

import type { ReactElement, ReactNode } from 'react';

import type { ActionId, Color } from '../../../engine/contracts/index.js';
import type { UiPointerEvent } from '../../contracts/index.js';
import { Box, Canvas, Column, Spacer, Text, h, useGlyphTier, usePictures, useTheme, type DrawPicture } from '../../../tui/index.js';
import { blend } from '../../../tui/pixel/index.js';
import { SETTINGS_KEYMAP } from '../keymaps.js';
import { useHubUi, useRemembered } from './context.js';
import { CardList, type CardRow } from './kit.js';
import { useGlide } from './motion.js';

interface RowBase {
  readonly id: string;
  readonly label: string;
  /** One line about it, shown while the row is lit. */
  readonly help?: string;
}

export type SettingRow =
  | (RowBase & { readonly kind: 'switch'; readonly value: boolean; readonly set: (on: boolean) => void })
  | (RowBase & { readonly kind: 'choice'; readonly value: string; readonly options: readonly { readonly id: string; readonly label: string }[]; readonly set: (id: string) => void })
  /** 0..1 in steps of 5 %. */
  | (RowBase & { readonly kind: 'level'; readonly value: number; readonly set: (value: number) => void })
  /** A page of its own; `note` is what is set there now. */
  | (RowBase & { readonly kind: 'page'; readonly note?: string; readonly tone?: 'status.warning'; readonly open: () => void })
  | (RowBase & { readonly kind: 'info'; readonly note: string });

const STEP = 0.05;
const BAR = 16;

/** What ←, → and Enter do to a row. False: nothing. */
function change(row: SettingRow, by: -1 | 1, enter: boolean): boolean {
  switch (row.kind) {
    case 'switch': {
      const next = enter ? !row.value : by > 0;
      if (next !== row.value) row.set(next);
      return true;
    }
    case 'choice': {
      const n = row.options.length;
      const i = row.options.findIndex((o) => o.id === row.value);
      const next = row.options[(((i + by) % n) + n) % n];
      if (next !== undefined && next.id !== row.value) row.set(next.id);
      return true;
    }
    case 'level': {
      if (enter) return true;
      const next = Math.min(1, Math.max(0, Math.round((row.value + by * STEP) / STEP) * STEP));
      if (next !== row.value) row.set(Number(next.toFixed(2)));
      return true;
    }
    case 'page':
      if (!enter && by < 0) return false;
      row.open();
      return true;
    case 'info':
      return true;
  }
}

/** The colours a control is drawn in: dark on the lit card, the accent elsewhere. */
function useInk(row: CardRow): { readonly on: Color; readonly off: Color; readonly track: Color } {
  const theme = useTheme();
  if (row.fg === 'text.onAccent') return { on: theme.text.onAccent, off: blend(theme.accent.primary, theme.text.onAccent, 0.45), track: blend(theme.accent.primary, theme.surface.scrim, 0.3) };
  return { on: theme.accent.primary, off: theme.text.muted, track: blend(theme.surface.sunken, theme.text.muted, 0.35) };
}

function Switch(props: { readonly on: boolean; readonly row: CardRow }): ReactElement {
  const pictures = usePictures();
  const ink = useInk(props.row);
  const at = useGlide(props.on ? 1 : 0, 140);
  const draw: DrawPicture = (p) => {
    p.rect(0, 0, p.width, 2, ink.track);
    p.rect(at * (p.width - 3), 0, 3, 2, blend(ink.off, ink.on, at));
  };
  return h(Box, { flexShrink: 0, columnGap: 1 }, h(Text, { fg: props.row.fg, wrap: 'clip' }, props.on ? 'On' : 'Off'), pictures && props.row.height > 1 ? h(Canvas, { width: 6, height: 1, draw, rev: `${at}/${ink.on}` }) : null);
}

function Level(props: { readonly value: number; readonly row: CardRow; readonly onSet: (v: number) => void }): ReactElement {
  const pictures = usePictures();
  const tier = useGlyphTier();
  const ink = useInk(props.row);
  const at = useGlide(props.value, 120);
  const draw: DrawPicture = (p) => {
    p.rect(0, 0, p.width, 2, ink.track);
    p.rect(0, 0, Math.round(at * p.width), 2, ink.on);
  };
  const cells = Math.round(props.value * BAR);
  const press = (ev: UiPointerEvent): void => {
    ev.stopPropagation();
    props.onSet(Math.min(1, Math.max(0, Math.round((ev.localX / (BAR - 1)) / STEP) * STEP)));
  };
  return h(
    Box,
    { flexShrink: 0, columnGap: 1 },
    h(Text, { fg: props.row.fg, width: 4, align: 'right', wrap: 'clip' }, `${Math.round(props.value * 100)}%`),
    h(Box, { width: BAR, height: 1, onClick: press }, pictures && props.row.height > 1 ? h(Canvas, { width: BAR, height: 1, draw, rev: `${at}/${ink.on}` }) : [h(Text, { key: 'on', fg: props.row.height === 1 && props.row.fg !== 'text.onAccent' ? 'accent.primary' : props.row.fg, wrap: 'clip' }, (tier >= 1 ? '━' : '#').repeat(cells)), h(Text, { key: 'off', fg: props.row.muted, wrap: 'clip' }, (tier >= 1 ? '─' : '-').repeat(BAR - cells))]),
  );
}

export interface SettingsListProps {
  /** Names the list in the screen's memory. */
  readonly id: string;
  readonly rows: readonly SettingRow[];
  readonly width: number;
  /** Rows the list and its line may take. */
  readonly height: number;
}

export function SettingsList(props: SettingsListProps): ReactElement {
  const ui = useHubUi();
  const tier = useGlyphTier();
  const [chosen, setChosen] = useRemembered<string | undefined>(`settings.${props.id}`, props.rows[0]?.id);
  const at = Math.max(0, props.rows.findIndex((r) => r.id === chosen));
  const lit = props.rows[at];
  const apply = (row: SettingRow | undefined, by: -1 | 1, enter: boolean): boolean => {
    if (row === undefined) return false;
    const done = change(row, by, enter);
    if (done && row.kind !== 'page' && row.kind !== 'info') ui.cue('ui.toggle');
    return done;
  };
  const onAction = (a: ActionId): boolean => (a === 'nav.left' ? apply(lit, -1, false) : a === 'nav.right' ? apply(lit, 1, false) : false);
  const arrows = tier >= 1 ? { l: '‹', r: '›' } : { l: '<', r: '>' };
  const control = (row: SettingRow, r: CardRow): ReactNode => {
    const step = (by: -1 | 1) => (ev: UiPointerEvent) => {
      ev.stopPropagation();
      setChosen(row.id);
      apply(row, by, false);
    };
    switch (row.kind) {
      case 'switch':
        return h(Switch, { on: row.value, row: r });
      case 'level':
        return h(Level, { value: row.value, row: r, onSet: row.set });
      case 'choice':
        return h(
          Box,
          { flexShrink: 0, columnGap: 1 },
          h(Text, { fg: r.muted, bold: true, onClick: step(-1) }, arrows.l),
          h(Text, { fg: r.fg, wrap: 'clip' }, row.options.find((o) => o.id === row.value)?.label ?? row.value),
          h(Text, { fg: r.muted, bold: true, onClick: step(1) }, arrows.r),
        );
      case 'page':
        return h(Box, { flexShrink: 1, columnGap: 2, overflow: 'hidden' }, row.note !== undefined ? h(Text, { fg: row.tone !== undefined && r.fg !== 'text.onAccent' ? row.tone : r.muted, wrap: 'truncate' }, row.note) : null, h(Text, { fg: r.muted, bold: true, flexShrink: 0 }, arrows.r));
      case 'info':
        return h(Text, { fg: r.muted, wrap: 'truncate', flexShrink: 1 }, row.note);
    }
  };
  return h(
    Column,
    { width: props.width, flexShrink: 0 },
    h(CardList<SettingRow>, {
      items: props.rows,
      selected: at,
      getKey: (r: SettingRow) => r.id,
      onSelect: (i: number) => {
        ui.cue('nav.move');
        setChosen(props.rows[i]?.id);
      },
      onActivate: (i: number) => void apply(props.rows[i], 1, true),
      // A switch flips and a page opens; a value is changed on its own arrows and bar.
      oneClick: (row: SettingRow) => row.kind === 'switch' || row.kind === 'page',
      render: (row: SettingRow, r: CardRow) => h(Box, { flexGrow: 1, columnGap: 2, overflow: 'hidden' }, h(Text, { fg: r.fg, bold: r.selected, wrap: 'clip', flexShrink: 0 }, row.label), h(Spacer, null), control(row, r)),
      width: props.width,
      rows: props.height - 2,
      focusId: `settings.${props.id}`,
      autoFocus: true,
      keymap: SETTINGS_KEYMAP,
      onAction,
    }),
    h(Box, { height: 2, paddingX: 2, alignItems: 'flex-end' }, h(Text, { fg: 'text.secondary', wrap: 'truncate' }, lit?.help ?? '')),
  );
}
