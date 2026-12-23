/**
 * CommandPalette (F2 / Ctrl+K): a fuzzy-filtered list of commands in a dialog at the top of the
 * screen. Type to filter (matched letters highlighted), ↑/↓ to choose, Enter to run, Esc to close.
 * The list keeps up with the filter: the selection stays on the same command while it still matches.
 */

import { useMemo, useState, type ReactElement, type ReactNode } from 'react';

import type { ActionId } from '../../engine/contracts/index.js';
import { Box, Column, Input, Text, h } from '../components/primitives.js';
import { Portal } from '../components/portal.js';
import { fuzzyFilter, type FuzzyMatch } from './fuzzy.js';
import { List } from './list.js';

/** One palette command. */
export interface PaletteCommand {
  readonly id: string;
  readonly label: string;
  /** Group shown on the right ('Games', 'Sessions'). */
  readonly group?: string;
  /** Key legend shown on the right ('Ctrl+K'). */
  readonly keys?: string;
  /** Extra words that match but are not shown. */
  readonly keywords?: string;
}

export interface CommandPaletteProps {
  readonly commands: readonly PaletteCommand[];
  readonly onRun: (id: string) => void;
  readonly onClose: () => void;
  readonly placeholder?: string;
  /** Dialog width (default 60, at most the screen). */
  readonly width?: number;
  /** Visible rows (default 10). */
  readonly rows?: number;
}

/** A label with the matched characters highlighted. */
export function highlight(label: string, match: FuzzyMatch | undefined): ReactNode {
  if (match === undefined || match.positions.length === 0) return label;
  const marks = new Set(match.positions);
  const parts: ReactNode[] = [];
  let run = '';
  let runMarked = false;
  const flush = (key: number): void => {
    if (run === '') return;
    parts.push(runMarked ? h(Text, { key, fg: 'accent.primary', bold: true }, run) : run);
    run = '';
  };
  for (let i = 0; i < label.length; i++) {
    const marked = marks.has(i);
    if (marked !== runMarked) {
      flush(i);
      runMarked = marked;
    }
    run += label[i];
  }
  flush(label.length);
  return h(Text, { wrap: 'truncate' }, ...parts);
}

/** The command palette dialog. */
export function CommandPalette(props: CommandPaletteProps): ReactElement {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const matches = useMemo(() => fuzzyFilter(props.commands, query, (c) => `${c.label} ${c.keywords ?? ''}`.trim()), [props.commands, query]);
  const rows = props.rows ?? 10;
  const run = (index: number): void => {
    const m = matches[index];
    if (m !== undefined) props.onRun(m.item.id);
  };
  const onAction = (action: ActionId): boolean => {
    switch (action) {
      case 'nav.back':
      case 'text.cancel':
        props.onClose();
        return true;
      case 'text.submit':
        run(selected);
        return true;
      case 'nav.up':
        setSelected((s) => Math.max(0, s - 1));
        return true;
      case 'nav.down':
        setSelected((s) => Math.min(Math.max(0, matches.length - 1), s + 1));
        return true;
      default:
        return false;
    }
  };
  return h(
    Portal,
    null,
    h(
      Box,
      {
        layer: 'overlay',
        scrim: true,
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
        justifyContent: 'center',
        alignItems: 'flex-start',
        paddingTop: 2,
        onClick: () => props.onClose(),
        onContextMenu: () => props.onClose(),
      },
      h(
        Column,
        {
          width: props.width ?? 60,
          maxWidth: '90%',
          border: 'rounded',
          borderColor: 'focus.ring',
          bg: 'surface.overlay',
          title: 'Commands',
          focusScope: true,
          onAction,
          onClick: (ev) => ev.stopPropagation(),
        },
        h(
          Box,
          { paddingX: 1, columnGap: 1 },
          h(Text, { fg: 'accent.primary', bold: true, flexShrink: 0 }, '>'),
          h(Input, {
            value: query,
            onChange: (v: string) => {
              setQuery(v);
              setSelected(0);
            },
            placeholder: props.placeholder ?? 'Type a command',
            focusable: true,
            autoFocus: true,
            flexGrow: 1,
            bg: 'surface.overlay',
          }),
        ),
        h(
          List<(typeof matches)[number]>,
          {
            items: matches,
            selected,
            onSelect: setSelected,
            onActivate: run,
            height: Math.max(1, Math.min(rows, matches.length)),
            getKey: (m) => m.item.id,
            emptyText: 'No matching commands',
            renderItem: (m) =>
              h(
                Box,
                { flexGrow: 1, columnGap: 1, paddingRight: 1 },
                h(Box, { flexGrow: 1, flexShrink: 1, overflow: 'hidden' }, highlight(m.item.label, m.match)),
                m.item.group !== undefined ? h(Text, { fg: 'text.muted', flexShrink: 0 }, m.item.group) : null,
                m.item.keys !== undefined ? h(Text, { fg: 'chip.keyFg', bg: 'chip.keyBg', flexShrink: 0 }, ` ${m.item.keys} `) : null,
              ),
          },
        ),
      ),
    ),
  );
}
