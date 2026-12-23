/**
 * The idle attract reel (synthesis §4.4, DEC-19).
 *
 * - **When.** After `preview.attractAfterMs` (default 90 s; 0 = never) without input on the Games
 *   section: no overlay open, the window focused, reduce motion off, no game in the slot and the
 *   window big enough for the hub (`attractEligible`).
 * - **What.** One demo after the other, about every ATTRACT_CYCLE_MS: the game's name, its demo as
 *   large as the window allows and `Press Enter to play`. The player's favourite engine games, else
 *   every engine game in a shuffled order. It reuses the preview (the host's PreviewHost draws the
 *   demo into the SLOT_PREVIEW rect), so it pauses with the preview (focus loss, a game) and stays
 *   within the preview's frame budget.
 * - **Keys.** Enter plays the game on screen, `f` goes to its page, ←/→ show the next or previous
 *   demo, and anything else exits without acting (the exit key is swallowed; Ctrl+C still asks to
 *   quit). A click on the line plays; any other click or a pointer move exits.
 *
 * The state machine is pure (`attractStep`, `attractKey`, …); the shell runs its timers.
 */

import type { ReactElement } from 'react';

import type { KeyEvent, Size } from '../../engine/contracts/index.js';
import { LOCK_MODS, Mod } from '../../engine/contracts/index.js';
import type { GameSlot, HubGameEntry, SectionId } from '../contracts/index.js';
import { Box, Column, GLYPH_CONTRAST, Text, h, themedAccent, useFrame, useReducedMotion, useTheme } from '../../tui/index.js';
import type { ShellView } from './state.js';
import { useHubUi } from './ui/context.js';
import { BigText, DemoStage, PondBackdrop } from './ui/kit.js';
import { useSequence } from './ui/motion.js';
import { isRoomy } from './ui/sizes.js';

/** How long one demo stays on screen before the reel moves on. */
export const ATTRACT_CYCLE_MS = 20_000;

/** The reel while it shows. */
export interface AttractState {
  /** Game ids in reel order (never empty). */
  readonly games: readonly string[];
  readonly index: number;
  /** When the current demo came on (ms, the shell's clock). */
  readonly shownAt: number;
}

/**
 * What the reel may show: engine games with a live demo that can run here. The player's favourites
 * when there are at least two (a reel of one is no reel), else the favourite first and the rest in
 * a shuffled order.
 */
export function attractGames(input: {
  readonly entries: readonly HubGameEntry[];
  readonly favorites: ReadonlySet<string>;
  readonly unavailable: (id: string) => string | undefined;
  readonly random: () => number;
}): string[] {
  const playable = input.entries.filter((e) => e.runtime.kind === 'engine' && e.preview === 'live' && input.unavailable(e.info.id) === undefined).map((e) => e.info.id);
  const favourites = playable.filter((id) => input.favorites.has(id));
  if (favourites.length >= 2) return favourites;
  // Fisher-Yates with the injected random, so tests (and the demo) are deterministic.
  const out = playable.filter((id) => !input.favorites.has(id));
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(input.random() * (i + 1)));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return [...favourites, ...out];
}

/** What decides whether the reel may run now. */
export interface AttractConditions {
  readonly section: SectionId;
  readonly view: ShellView;
  readonly overlays: number;
  readonly focused: boolean;
  readonly reducedMotion: boolean;
  readonly slot: GameSlot;
  /** The window is under the hub's minimum size (the "make it bigger" card shows). */
  readonly tooSmall: boolean;
  /** `preview.attractAfterMs` (0 = never). */
  readonly afterMs: number;
}

/** True when the reel may start (or keep running). */
export function attractEligible(c: AttractConditions): boolean {
  return c.afterMs > 0 && c.section === 'games' && c.view === 'hub' && c.overlays === 0 && c.focused && !c.reducedMotion && c.slot.status === 'idle' && !c.tooSmall;
}

/** Starts the reel on its first game. */
export function attractStart(games: readonly string[], now: number): AttractState | undefined {
  return games.length === 0 ? undefined : { games, index: 0, shownAt: now };
}

/** The game on screen. */
export function attractCurrent(state: AttractState): string {
  return state.games[state.index % state.games.length]!;
}

/** Moves `step` demos on (wrapping), restarting the cycle clock. */
export function attractStep(state: AttractState, step: 1 | -1, now: number): AttractState {
  const n = state.games.length;
  return { ...state, index: (((state.index + step) % n) + n) % n, shownAt: now };
}

/** What a key does in the reel. */
export type AttractKey = 'play' | 'pick' | 'next' | 'prev' | 'exit' | 'quit';

/** The reel's answer to a key: Enter plays, `f` picks, ←/→ step, Ctrl+C quits, anything else exits. */
export function attractKey(ev: Pick<KeyEvent, 'key' | 'mods'>): AttractKey {
  const mods = ev.mods & ~LOCK_MODS;
  if (mods === 0 && (ev.key === 'enter' || ev.key === 'kpenter')) return 'play';
  if (mods === 0 && ev.key === 'f') return 'pick';
  if (mods === 0 && (ev.key === 'right' || ev.key === 'l')) return 'next';
  if (mods === 0 && (ev.key === 'left' || ev.key === 'h')) return 'prev';
  if (ev.key === 'c' && (mods & Mod.Ctrl) !== 0) return 'quit';
  return 'exit';
}

export interface AttractReelProps {
  readonly entry: HubGameEntry;
  readonly onPlay: () => void;
  readonly onPick: () => void;
  readonly onStep: (step: 1 | -1) => void;
  readonly onExit: () => void;
  /** Ctrl+C: leave the reel and ask to quit. */
  readonly onQuit: () => void;
}

/** How long a title takes to drop in. */
const TITLE_MS = 700;

/** Rows of the title over the demo. */
export const reelTitleRows = (size: Size): number => (isRoomy(size) ? 8 : size.height >= 28 ? 5 : 4);

/** The demo's bezel (cells): all the window leaves beside the title and the line. */
export function reelStage(size: Size): Size {
  return { width: size.width - (isRoomy(size) ? 16 : 6), height: size.height - reelTitleRows(size) - (isRoomy(size) ? 6 : 3) };
}

/** The reel: a game's name, its demo as large as the window allows, and how to play it. */
export function AttractReel(props: AttractReelProps): ReactElement {
  const { size } = useHubUi();
  const theme = useTheme();
  const reduced = useReducedMotion();
  const i = props.entry.info;
  const accent = themedAccent(i.accent, theme, GLYPH_CONTRAST);
  const enter = useSequence(i.id, TITLE_MS) / TITLE_MS;
  const bright = useFrame(700, !reduced) % 2 === 0;
  const roomy = isRoomy(size);
  const stage = reelStage(size);
  const keys: Readonly<Record<AttractKey, () => void>> = { play: props.onPlay, pick: props.onPick, next: () => props.onStep(1), prev: () => props.onStep(-1), quit: props.onQuit, exit: props.onExit };
  const exit = (ev: { stopPropagation(): void }): void => {
    ev.stopPropagation();
    props.onExit();
  };
  return h(
    Column,
    {
      flexGrow: 1,
      focusable: true,
      autoFocus: true,
      focusId: 'attract',
      focusStyle: {},
      focusScope: true,
      alignItems: 'center',
      paddingTop: roomy ? 2 : 1,
      overflow: 'hidden',
      onKey: (ev: KeyEvent) => {
        keys[attractKey(ev)]();
        return true;
      },
      // Hub-global keys the host fires as actions (F1, F2, F3, Ctrl+K) only end the reel too.
      onAction: () => {
        props.onExit();
        return true;
      },
      onClick: exit,
      onContextMenu: exit,
      onWheel: exit,
    },
    h(PondBackdrop, { dim: 0.35, horizon: 0.4 }),
    h(Box, { height: reelTitleRows(size), flexShrink: 0 }, h(BigText, { text: i.title, width: size.width - 6, rows: reelTitleRows(size), color: accent, enter, maxScale: roomy ? 2 : 1 })),
    h(DemoStage, { gameId: i.id, title: i.title, accent, ...stage, onPress: props.onExit }),
    h(
      Box,
      { height: 1, flexShrink: 0, marginTop: roomy ? 1 : 0, onClick: (ev) => (ev.stopPropagation(), props.onPlay()), hoverStyle: { underline: true } },
      h(Text, { fg: bright ? 'text.primary' : 'text.secondary', bold: true }, 'Press Enter to play'),
    ),
  );
}
