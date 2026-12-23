/**
 * A game's Opponent page: who to play against (the bot at Easy, Normal or Hard, or a rival), and the
 * button that starts the match. Moving through the list is the choice; the page remembers it for
 * this game.
 *
 * A match that spends tokens starts from here only (`paidOpponent`): what the chosen opponent costs
 * is on screen before the key or the click that starts it, and the button names who it is against.
 *
 * A match that waits (live behind the page, or saved) keeps the opponent it began with, whatever the
 * settings say by now: the page opens on that one with Resume or Continue, and choosing another one,
 * or coming here for a new game (`fresh`), makes it a new match, which ends the one that waits.
 */

import { useEffect, useRef, useState, type ReactElement } from 'react';

import type { Keymap } from '../../../engine/contracts/index.js';
import { defineKeymap } from '../../../engine/input/index.js';
import { LOCAL_OPPONENT_ID, type HubGameEntry } from '../../contracts/index.js';
import { Box, Column, GLYPH_CONTRAST, Spacer, Text, h, themedAccent, useTheme, useUiEnv } from '../../../tui/index.js';
import { useServices, useSettings } from '../hooks.js';
import { costStatement, opponentOptions, optionKeyOf, patchGameOpponent, resolveOpponent, savedPick, seatsProviders, unavailableText, useProviders, type OpponentOption, type ProvidersService } from '../rivals.js';
import { useHubUi } from '../ui/context.js';
import { BigText, CardList, MenuButton, PondBackdrop, Screen, useArrows, type CardRow } from '../ui/kit.js';
import { rivalSideWidth, rivalTitleWidth, useRivalPicture } from '../ui/rival-stage.js';
import { isRoomy, titleRowsFor } from '../ui/sizes.js';
import { Words } from '../ui/words.js';

/** The list: ↑↓ choose, Enter plays. */
export const OPPONENT_KEYMAP: Keymap = defineKeymap({
  context: 'shell.opponent',
  parent: 'shell',
  actions: [
    { id: 'nav.down', label: 'Choose', description: 'Next opponent', group: 'nav', priority: 5, repeat: true, chip: { ascii: 'Up/Dn', unicode: '↑↓' }, keys: ['down', 'j'] },
    { id: 'nav.up', label: 'Choose', description: 'Previous opponent', group: 'nav', priority: 6, repeat: true, hint: false, keys: ['up', 'k'] },
    { id: 'nav.confirm', label: 'Play', description: 'Play against the opponent', group: 'primary', priority: 1, keys: ['enter', 'space'] },
  ],
});

/** Presses closer than this to the one that brought the player here do not end a match. */
const DOUBLE_PRESS_MS = 500;

export interface OpponentScreenProps {
  readonly entry: HubGameEntry;
  readonly providers: ProvidersService;
  /** The player asked for a new game: the match that waits is not offered. */
  readonly fresh?: boolean;
  /**
   * Plays the game: the match that waits (live or saved), else a new one. `agreed` is the provider
   * whose cost this page shows, for a match that spends tokens.
   */
  readonly onPlay: (agreed?: string) => void;
  /** Ends the match of this game that waits and starts a new one. */
  readonly onNewMatch: (agreed?: string) => void;
}

export function OpponentScreen(props: OpponentScreenProps): ReactElement {
  const ui = useHubUi();
  const env = useUiEnv();
  const services = useServices();
  const settings = useSettings(services);
  const theme = useTheme();
  const arrows = useArrows();
  const { entry, providers } = props;
  const { info } = entry;
  const views = useProviders(providers);
  // Coming here asks the CLIs how they are (their own version and sign-in commands; no model).
  useEffect(() => providers.check(), [providers]);

  const options = opponentOptions(views);
  // The match that waits: the live one in the slot, else the one that was saved (an older save names
  // nobody and follows the settings).
  const slot = services.gameSlot();
  const live = providers.playing();
  const liveHere = slot.status !== 'idle' && slot.gameId === info.id && live?.gameId === info.id ? live.pick : undefined;
  const set = resolveOpponent(settings.opponents, info.id, views);
  const savedWith = services.library.savedOpponent?.(info.id);
  const savedHere = liveHere === undefined && services.library.shelfContext().continue.includes(info.id) ? (savedWith === undefined ? set : savedPick(settings.opponents, info.id, savedWith, views)) : undefined;
  const waiting = liveHere ?? savedHere;
  // The page opens on the opponent of the match that waits; from the first choice on, on the choice.
  const [chose, setChose] = useState(false);
  const pick = waiting !== undefined && props.fresh !== true && !chose ? waiting : set;
  const chosenKey = optionKeyOf(pick);
  // The lit row when it cannot be chosen: the choice stays where it was, and the page says why.
  const [lookedAt, setLookedAt] = useState<string | undefined>(undefined);
  const litKey = lookedAt !== undefined && options.some((o) => o.key === lookedAt && !o.available) ? lookedAt : chosenKey;
  const lit = Math.max(0, options.findIndex((o) => o.key === litKey));
  const looked = litKey === chosenKey ? undefined : options[lit];
  const look = (i: number): void => {
    const option = options[i];
    if (option === undefined) return;
    ui.cue('nav.move');
    setLookedAt(option.available ? undefined : option.key);
    if (option.available) setChose(true);
    if (option.available && option.key !== optionKeyOf(set)) services.bus.command({ type: 'settings.update', patch: patchGameOpponent(settings.opponents, info.id, option) });
  };

  // The match that waits keeps the opponent it started with: the button says which of the two it means.
  const ends = looked === undefined && waiting !== undefined && (props.fresh === true || optionKeyOf(waiting) !== chosenKey);
  const label = `${waiting === undefined ? 'Play' : ends ? 'New match' : liveHere !== undefined ? 'Resume' : 'Continue'} against ${looked?.label ?? pick.label}`;
  const agreed = pick.free ? undefined : pick.provider;
  const armedAt = useRef(Number.NEGATIVE_INFINITY);
  const press = (): void => {
    if (looked !== undefined) return;
    if (!ends) {
      props.onPlay(agreed);
      return;
    }
    // A held Enter must not run through the button that ends a match.
    const now = services.now();
    const held = now - armedAt.current < DOUBLE_PRESS_MS;
    armedAt.current = now;
    if (!held) props.onNewMatch(agreed);
  };
  const enter = (): void => {
    if (looked !== undefined) ui.cue('ui.error');
    else if (ends && props.fresh !== true) {
      // Ending a match that waits takes a second Enter, on the button that says so.
      armedAt.current = services.now();
      env.focus('opponent.play');
    } else press();
  };

  const lookedView = looked !== undefined ? views.find((v) => v.id === looked.provider) : undefined;
  const chosenView = views.find((v) => v.id === pick.provider);
  const cost = looked === undefined && chosenView !== undefined ? costStatement(chosenView) : undefined;
  const refusal = lookedView === undefined ? undefined : lookedView.state === 'checking' ? 'Checking…' : (lookedView.fix ?? `${unavailableText(lookedView)}.`);

  const { size } = ui;
  const roomy = isRoomy(size);
  const side = rivalSideWidth(size);
  const width = Math.min(48, side - 2);
  const titleRows = titleRowsFor(size);
  const top = roomy ? 2 : 1;
  const buttonRows = roomy ? 3 : 1;
  // What the bar, the title, the words about the cost (5), the button and the keys leave.
  const listRows = Math.max(3, size.height - 1 - top - titleRows - (roomy ? 1 : 0) - 1 - 5 - 1 - buttonRows - 1);
  const shownId = options[lit]?.provider ?? LOCAL_OPPONENT_ID;
  const level = options[lit]?.level;
  const picture = useRivalPicture(size, { id: shownId, asleep: looked !== undefined && lookedView?.state !== 'checking', ...(level !== undefined ? { level } : {}) });
  return h(
    Screen,
    {
      backdrop: h(PondBackdrop, { dim: 0.35, horizon: 0.52, pan: 12, over: picture.over, rev: picture.rev, fps: 8 }),
      hints: [{ chip: arrows.updown, label: 'Choose' }, { chip: arrows.enter, label: 'Play' }, { chip: 'Esc', label: 'Back', action: 'nav.back' }],
    },
    h(
      Column,
      { flexGrow: 1, marginTop: top, paddingLeft: 3, overflow: 'hidden' },
      h(BigText, { text: 'Opponent', width: rivalTitleWidth(size), rows: titleRows, align: 'left', maxScale: roomy ? 2 : 1, color: themedAccent(info.accent, theme, GLYPH_CONTRAST) }),
      roomy ? h(Box, { height: 1, flexShrink: 0 }) : null,
      h(CardList<OpponentOption>, {
        items: options,
        selected: lit,
        getKey: (o: OpponentOption) => o.key,
        onSelect: look,
        onActivate: enter,
        width,
        rows: listRows,
        focusId: 'opponent.list',
        autoFocus: true,
        keymap: OPPONENT_KEYMAP,
        render: (o: OpponentOption, row: CardRow) => [
          h(Text, { key: 'l', fg: o.available ? row.fg : row.muted, bold: row.selected, wrap: 'truncate', flexShrink: 1 }, o.label),
          h(Spacer, { key: 's' }),
          h(Text, { key: 'n', fg: row.muted, wrap: 'clip', flexShrink: 0 }, o.note),
        ],
      }),
      h(Box, { height: 1, flexShrink: 0 }),
      h(MenuButton, { key: 'play', label, primary: true, focusId: 'opponent.play', width, rows: buttonRows, disabled: looked !== undefined, onPress: press }),
      // Under the button, so it stays in its place while the words change with the choice.
      !ends && refusal === undefined && pick.instead === undefined && cost === undefined
        ? null
        : h(
            Words,
            { marginTop: size.height >= 24 ? 1 : 0, maxWidth: Math.max(width, Math.min(58, side)), flexShrink: 1 },
            ends && waiting !== undefined ? h(Text, { fg: 'status.warning', wrap: 'wrap', flexShrink: 0 }, `This ends your match against ${waiting.label}.`) : null,
            refusal !== undefined ? h(Text, { fg: 'status.warning', wrap: 'wrap', flexShrink: 0 }, refusal) : null,
            refusal === undefined && pick.instead !== undefined ? h(Text, { fg: 'status.warning', wrap: 'wrap', flexShrink: 0 }, `${pick.instead}, so the bot plays.`) : null,
            cost !== undefined ? h(Text, { fg: 'accent.primary', bold: true, wrap: 'truncate', flexShrink: 0 }, cost.headline) : null,
            cost !== undefined ? h(Text, { fg: 'text.primary', wrap: 'wrap', flexShrink: 0 }, size.height >= 24 ? cost.detail : cost.note) : null,
          ),
    ),
  );
}

/** Whether a game has an Opponent page (the others are played as they are). */
export const hasOpponentPage = (entry: HubGameEntry | undefined, providers: ProvidersService | undefined): boolean => entry !== undefined && providers !== undefined && seatsProviders(entry);
