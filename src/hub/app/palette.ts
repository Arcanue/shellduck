/**
 * The command palette (`/`, Ctrl+K): type a few letters of a game, a session, a screen or a theme
 * and press Enter. Each result is its icon, its name and what kind of thing it is. Ids are
 * `kind:arg` strings the shell runs (`parsePaletteId`).
 */

import { useMemo, useState, type ReactElement } from 'react';

import type { ActionId, Color, Size, Theme, TieredGlyph } from '../../engine/contracts/index.js';
import { pickGlyph } from '../../engine/contracts/index.js';
import type { ColorRef, GameSlot, HubGameEntry, SessionView, TabId } from '../contracts/index.js';
import { HUB_TABS, needsYou, SESSION_STATE_GLYPHS, SESSION_STATE_LABELS } from '../contracts/index.js';
import { Box, fuzzyMatch, GLYPH_CONTRAST, highlight, Spacer, Text, h, themedAccent, useGlyphTier, usePictures, useTheme, useUiSize, type FuzzyMatch } from '../../tui/index.js';
import { agentLabel, sessionProject, stateToken } from './format.js';
import { Dialog, DIALOG_PAD, dialogPadY, PillList, pillRows, type PillRow } from './ui/card.js';
import { useHubUi } from './ui/context.js';
import { Field } from './ui/kit.js';
import { isRoomy } from './ui/sizes.js';

/** One thing the palette can do. */
export interface PaletteEntry {
  readonly id: string;
  readonly label: string;
  /** What it is, on the right: 'Game', 'Session', 'Screen', 'Theme', 'Hub'. */
  readonly kind: string;
  readonly icon: TieredGlyph;
  /** A theme colour, or a game's own (made readable on the theme). */
  readonly color: ColorRef;
  readonly accent?: Color;
  /** Words that find it too, but are not shown. */
  readonly keywords: string;
}

export interface PaletteInput {
  readonly games: readonly HubGameEntry[];
  readonly sessions: readonly SessionView[];
  readonly themes: readonly Theme[];
  readonly slot: GameSlot;
  readonly gameTitle?: string;
  /** The sound state when this hub has sound at all: the palette then offers Mute or Unmute. Absent: no such command. */
  readonly sound?: 'on' | 'muted';
}

/** More words that find a tab. */
const SCREEN_WORDS: Readonly<Partial<Record<TabId, string>>> = { games: 'home play', friends: 'multiplayer wifi lan', duck: 'profile level pet', trophies: 'achievements medals', rivals: 'providers claude codex opponents', settings: 'options sound look' };

const SCREEN_ICON: TieredGlyph = { g0: '#', g1: '■' };
const HUB_ICON: TieredGlyph = { g0: '-', g1: '•' };

/** Everything it can do, in the order an empty field shows it: what waits first, then the games. */
export function paletteCommands(input: PaletteInput): PaletteEntry[] {
  const out: PaletteEntry[] = [];
  const hub = (id: string, label: string, keywords: string): void => void out.push({ id, label, kind: 'Hub', icon: HUB_ICON, color: 'text.muted', keywords });
  if (input.slot.status !== 'idle') {
    const t = input.gameTitle ?? input.slot.gameId;
    const game = (id: string, label: string, keywords: string): void => void out.push({ id, label, kind: 'Game', icon: { g0: '>', g1: '▶' }, color: 'accent.primary', keywords });
    game('game:resume', `Resume ${t}`, 'back continue game');
    if (input.slot.match === true) game('game:quit', `Give up ${t}`, 'quit end stop');
    else {
      game('game:save-quit', `Exit ${t}`, 'save leave quit return hub');
      game('game:quit', `Exit ${t} without saving`, 'quit end stop');
    }
  }
  const session = (v: SessionView): void =>
    void out.push({ id: `session:${v.key}`, label: sessionProject(v), kind: 'Session', icon: SESSION_STATE_GLYPHS[v.shown], color: stateToken(v.shown), keywords: ['jump to', agentLabel(v.record.agent), SESSION_STATE_LABELS[v.shown], v.record.title ?? ''].join(' ') });
  const waits = (v: SessionView): boolean => needsYou(v.shown);
  input.sessions.filter(waits).forEach(session);
  for (const e of input.games) out.push({ id: `play:${e.info.id}`, label: e.info.title, kind: 'Game', icon: e.info.icon, color: 'accent.primary', accent: e.info.accent, keywords: `play ${e.info.shelf} ${e.info.tagline}` });
  input.sessions.filter((v) => !waits(v)).forEach(session);
  const screen = (id: string, label: string, keywords: string): void => void out.push({ id: `section:${id}`, label, kind: 'Screen', icon: SCREEN_ICON, color: 'status.info', keywords });
  for (const t of HUB_TABS) screen(t.id, t.label, `go to ${SCREEN_WORDS[t.id] ?? ''} tab`);
  out.push({ id: 'page:shop', label: 'Duck shop', kind: 'Screen', icon: SCREEN_ICON, color: 'status.info', keywords: 'go to buy coins hats scarves clothes wardrobe wear dress customize' });
  for (const t of input.themes) out.push({ id: `theme:${t.id}`, label: t.name, kind: 'Theme', icon: SCREEN_ICON, color: 'accent.primary', accent: t.tokens.accent.primary, keywords: 'theme colors look' });
  if (input.sessions.length > 0) hub('session:urgent', 'Jump to who needs you most', 'session urgent F3');
  if (input.sound !== undefined) hub('shell:mute', input.sound === 'muted' ? 'Unmute sound' : 'Mute sound', 'audio music');
  hub('shell:sidebar', 'Sessions beside a game: strip, panel, hidden', 'sidebar F2');
  hub('shell:help', 'Keys of this screen', 'help');
  hub('shell:quit', 'Quit Ducky Games', 'exit close');
  return out;
}

/** A found command, with the letters of its name that matched. */
export interface PaletteHit {
  readonly item: PaletteEntry;
  readonly match: FuzzyMatch;
}

/**
 * What `query` finds, best first: names whose letters match, then things one of whose hidden words
 * starts with what was typed. A hidden word may stand beside the name ("play snake").
 */
export function searchPalette(entries: readonly PaletteEntry[], query: string): PaletteHit[] {
  const typed = query.trim().toLowerCase();
  if (typed === '') return entries.map((item) => ({ item, match: { score: 0, positions: [] } }));
  const tokens = typed.split(/\s+/);
  const hits: { hit: PaletteHit; score: number; index: number }[] = [];
  entries.forEach((item, index) => {
    const name = fuzzyMatch(typed, item.label);
    if (name !== null) {
      hits.push({ hit: { item, match: name }, score: name.score + 20, index });
      return;
    }
    const words = item.keywords.toLowerCase().split(/\s+/);
    const rest = tokens.filter((t) => !words.some((w) => w.startsWith(t)));
    if (rest.length === tokens.length) return;
    const match = rest.length === 0 ? { score: 0, positions: [] } : fuzzyMatch(rest.join(' '), item.label);
    if (match !== null) hits.push({ hit: { item, match }, score: match.score, index });
  });
  return hits.sort((a, b) => b.score - a.score || a.index - b.index).map((x) => x.hit);
}

/** The palette's size in a window for `hits` results. Its top stays where the longest one has it. */
export function paletteLayout(size: Size, pictures: boolean, hits: number): { readonly width: number; readonly top: number; readonly height: number; readonly pitch: 1 | 2; readonly rows: number } {
  const pitch = isRoomy(size) && pictures ? 2 : 1;
  const field = pictures ? 3 : 1;
  const frame = field + 1 + 2 * dialogPadY(size);
  const most = Math.min(pillRows(pitch === 2 ? 8 : 10, pitch), Math.max(1, size.height - 4 - frame));
  const rows = Math.min(most, pillRows(Math.max(1, hits), pitch));
  return { width: Math.min(62, size.width - 4), top: Math.floor((size.height - frame - most) / 2), height: frame + rows, pitch, rows };
}

export interface CommandPaletteProps {
  readonly commands: readonly PaletteEntry[];
  readonly onRun: (id: string) => void;
  readonly onClose: () => void;
}

/** The palette: one field, and what it finds. */
export function CommandPalette(props: CommandPaletteProps): ReactElement {
  const ui = useHubUi();
  const theme = useTheme();
  const tier = useGlyphTier();
  const size = useUiSize();
  const pictures = usePictures();
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState(0);
  const hits = useMemo(() => searchPalette(props.commands, query), [props.commands, query]);
  const at = Math.max(0, Math.min(chosen, hits.length - 1));
  const l = paletteLayout(size, pictures, hits.length);
  const inner = l.width - 2 * DIALOG_PAD;
  const run = (i: number): void => {
    const hit = hits[i];
    if (hit !== undefined) props.onRun(hit.item.id);
  };
  const move = (to: number): void => {
    const next = Math.max(0, Math.min(hits.length - 1, to));
    if (next === at) return;
    ui.cue('nav.move');
    setChosen(next);
  };
  const onAction = (a: ActionId): boolean => {
    if (a === 'text.submit') run(at);
    else if (a === 'nav.up') move(at - 1);
    else if (a === 'nav.down') move(at + 1);
    else if (a === 'nav.pageUp') move(at - 5);
    else if (a === 'nav.pageDown') move(at + 5);
    else return false;
    return true;
  };
  const row = ({ item, match }: PaletteHit, r: PillRow): ReactElement =>
    h(
      Box,
      { flexGrow: 1, columnGap: 1, overflow: 'hidden' },
      // Some icons are two columns wide.
      h(Text, { width: 2, fg: r.lit ? r.fg : item.accent !== undefined && pictures ? themedAccent(item.accent, theme, GLYPH_CONTRAST) : item.color, bold: true, flexShrink: 0, wrap: 'clip' }, pickGlyph(item.icon, tier)),
      h(Text, { fg: r.fg, bold: r.lit, wrap: 'truncate', flexShrink: 1 }, r.lit ? item.label : highlight(item.label, match)),
      h(Spacer, null),
      h(Text, { fg: r.muted, flexShrink: 0, wrap: 'clip' }, item.kind),
    );
  return h(
    Dialog,
    { width: l.width, height: l.height, top: l.top, onClose: props.onClose, onAction },
    h(Field, {
      value: query,
      onChange: (v: string) => {
        setQuery(v);
        setChosen(0);
      },
      onSubmit: () => run(at),
      placeholder: 'Find a game, a session, a screen',
      width: inner,
      focusId: 'palette.field',
      autoFocus: true,
    }),
    h(Box, { height: 1, flexShrink: 0 }),
    hits.length === 0
      ? h(Box, { height: l.rows, paddingX: 1, alignItems: 'center' }, h(Text, { fg: 'text.muted' }, 'Nothing here is called that'))
      : h(PillList<PaletteHit>, { items: hits, selected: at, getKey: (m: PaletteHit) => m.item.id, onSelect: move, onActivate: run, render: row, width: inner, rows: l.rows, pitch: l.pitch }),
  );
}

/** A parsed palette id. */
export type PaletteAction =
  | { readonly kind: 'play'; readonly gameId: string }
  | { readonly kind: 'section'; readonly tab: TabId }
  | { readonly kind: 'shop' }
  | { readonly kind: 'session'; readonly key: string }
  | { readonly kind: 'urgent' }
  | { readonly kind: 'theme'; readonly id: string }
  | { readonly kind: 'game'; readonly what: 'resume' | 'save-quit' | 'quit' }
  | { readonly kind: 'shell'; readonly what: 'sidebar' | 'help' | 'mute' | 'quit' };

/** Parses a palette command id (undefined for unknown ids). */
export function parsePaletteId(id: string): PaletteAction | undefined {
  const at = id.indexOf(':');
  if (at < 0) return undefined;
  const kind = id.slice(0, at);
  const arg = id.slice(at + 1);
  switch (kind) {
    case 'play':
      return { kind, gameId: arg };
    case 'section':
      return HUB_TABS.some((t) => t.id === arg) ? { kind, tab: arg as TabId } : undefined;
    case 'page':
      return arg === 'shop' ? { kind: 'shop' } : undefined;
    case 'session':
      return arg === 'urgent' ? { kind: 'urgent' } : { kind, key: arg };
    case 'theme':
      return { kind, id: arg };
    case 'game':
      return arg === 'resume' || arg === 'save-quit' || arg === 'quit' ? { kind, what: arg } : undefined;
    case 'shell':
      return arg === 'sidebar' || arg === 'help' || arg === 'mute' || arg === 'quit' ? { kind, what: arg } : undefined;
    default:
      return undefined;
  }
}
