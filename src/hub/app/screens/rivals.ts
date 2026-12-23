/**
 * Rivals: who you play against. The first screen is a deck of characters (the built-in bot, Claude,
 * Codex, a plugin's), ←→ moves through it and Enter opens one. A rival's page makes it the default,
 * sets its strength or model, takes it out of the games or asks again whether it can play.
 *
 * Nothing here makes a model request: opening the screen and "Check again" run each CLI's own
 * version and sign-in commands.
 */

import { useEffect, type ReactElement } from 'react';

import type { ActionId, BotLevel, Color, Keymap, Size, ThemeTokens } from '../../../engine/contracts/index.js';
import { defineKeymap } from '../../../engine/input/index.js';
import { LOCAL_OPPONENT_ID, type SettingsPatch } from '../../contracts/index.js';
import { Box, Column, TEXT_CONTRAST, Text, h, themedAccent, usePictures, useTheme, type DrawPicture } from '../../../tui/index.js';
import { blend, clamp01 } from '../../../tui/pixel/index.js';
import { useServices, useSettings } from '../hooks.js';
import { costLine, LEVELS, LEVEL_LABEL, patchDefaultOpponent, patchProviderModel, patchProviderOff, shortModel, statusLine, usageText, useProviders, type ProvidersService, type ProviderView } from '../rivals.js';
import { drawRival, RIVAL_SIZE, rivalColor } from '../scene/rivals.js';
import { useAutoFocus, useHubUi, useRemembered } from '../ui/context.js';
import { BigText, MenuButton, Picker, PondBackdrop, Screen, useArrows, wheelStep } from '../ui/kit.js';
import { useGlide, useSequence } from '../ui/motion.js';
import { rivalSideWidth, rivalTitleWidth, useRivalPicture } from '../ui/rival-stage.js';
import { isRoomy, titleRowsFor } from '../ui/sizes.js';
import { Words } from '../ui/words.js';

/** The deck: ←→ choose, Enter opens. */
export const RIVALS_KEYMAP: Keymap = defineKeymap({
  context: 'shell.rivals',
  parent: 'shell',
  actions: [
    { id: 'nav.right', label: 'Choose', description: 'Next rival', group: 'nav', priority: 5, repeat: true, chip: { ascii: 'Lt/Rt', unicode: '←→' }, keys: ['right', 'l'] },
    { id: 'nav.left', label: 'Choose', description: 'Previous rival', group: 'nav', priority: 6, repeat: true, hint: false, keys: ['left', 'h'] },
    { id: 'nav.confirm', label: 'Open', description: 'Open the rival', group: 'primary', priority: 1, keys: ['enter', 'space'] },
  ],
});

export interface RivalsScreenProps {
  /** A rival's id: its page. */
  readonly page: string;
  readonly providers?: ProvidersService;
}

export function RivalsScreen(props: RivalsScreenProps): ReactElement {
  const { providers } = props;
  // Coming here asks the CLIs how they are (their own version and sign-in commands; no model).
  useEffect(() => providers?.check(), [providers]);
  if (providers === undefined) return h(Empty, null);
  return h(Loaded, { page: props.page, providers });
}

function Loaded(props: { readonly page: string; readonly providers: ProvidersService }): ReactElement {
  const views = useProviders(props.providers);
  const view = views.find((v) => v.id === props.page);
  if (view !== undefined) return h(RivalPage, { key: view.id, view, providers: props.providers });
  return views.length === 0 ? h(Empty, null) : h(RivalDeck, { views });
}

function Empty(): ReactElement {
  return h(Screen, { hints: [{ chip: 'Esc', label: 'Back', action: 'nav.back' }] }, h(Column, { flexGrow: 1, alignItems: 'center', justifyContent: 'center' }, h(Text, null, 'No rivals here.')));
}

/** A rival's colour for its name, strong enough where the name is plain text on the sky. */
const titleColor = (theme: ThemeTokens, id: string): Color => themedAccent(rivalColor(theme, id), theme, TEXT_CONTRAST);

/** A rival's name in large letters. The bot goes by its short name, as in the games: the long one would run into the sun. */
const titleOf = (view: ProviderView): string => (view.id === LOCAL_OPPONENT_ID ? 'Bot' : view.name);

/** A rival that cannot be played against now sleeps. */
const asleep = (view: ProviderView): boolean => view.state !== 'ready' && view.state !== 'checking';

// ─── The deck ────────────────────────────────────────────────────────────────────────────────────

interface Card {
  readonly w: number;
  readonly h: number;
}

/** Where the deck goes (cells; the cards in pixels). */
export function deckLayout(size: Size): { readonly titleRows: number; readonly top: number; readonly scale: 1 | 2; readonly big: Card; readonly small: Card; readonly floor: number } {
  const { width, height } = size;
  const tall = height >= 44 && width >= 100;
  const titleRows = tall ? 8 : 4;
  const top = tall ? 3 : height >= 30 ? 2 : 1;
  // The title, the line under it, the keys; a row of air on both sides of the cards.
  const room = (height - 1 - top - titleRows - 1 - 2) * 2;
  const scale = room >= RIVAL_SIZE.height * 2 + 2 && width >= 100 ? 2 : 1;
  const big = { w: 34 * scale, h: Math.min(26 * scale, room - (scale === 2 ? 10 : 4)) };
  const small = scale === 2 ? { w: 36, h: 28 } : { w: 28, h: Math.max(14, big.h - 6) };
  const free = room - big.h - (scale === 2 ? 10 : 4);
  const floor = (top + titleRows + 2) * 2 + room - Math.max(1, Math.round(free / 2)) - 1;
  return { titleRows, top, scale, big, small, floor };
}

/** How far apart the middles of two neighbours are (pixels). */
const deckStep = (l: ReturnType<typeof deckLayout>): number => Math.round(l.big.w / 2 + l.small.w / 2 + (l.scale === 2 ? 6 : 4));

function RivalDeck(props: { readonly views: readonly ProviderView[] }): ReactElement {
  const ui = useHubUi();
  const services = useServices();
  const settings = useSettings(services);
  const theme = useTheme();
  const pictures = usePictures();
  const arrows = useArrows();
  const { views } = props;
  const n = views.length;
  const [chosen, setChosen] = useRemembered<string>('rivals.chosen', settings.opponents.default);
  const index = Math.max(0, views.findIndex((v) => v.id === chosen));
  const view = views[index]!;
  const pos = useGlide(index, 260);
  const enter = useSequence(view.id, 420) / 420;
  const { size } = ui;
  const l = deckLayout(size);
  const auto = useAutoFocus('rivals.deck', true);
  const step = deckStep(l);
  const mid = Math.round(size.width / 2);

  const show = (i: number): void => {
    const next = Math.min(n - 1, Math.max(0, i));
    if (next === index) return;
    ui.cue('nav.category');
    setChosen(views[next]!.id);
  };
  const open = (i = index): void => ui.go({ section: 'providers', path: [views[i]!.id] });
  const onAction = (a: ActionId): boolean => {
    if (a === 'nav.left' || a === 'nav.right') show(index + (a === 'nav.left' ? -1 : 1));
    else if (a === 'nav.confirm') open();
    else return false;
    return true;
  };

  const over: DrawPicture = (p, ctx) => {
    const order = views.map((v, i) => ({ v, d: i - pos })).sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
    for (const { v, d } of order) {
      const lit = clamp01(1 - Math.abs(d));
      const w = Math.round(l.small.w + (l.big.w - l.small.w) * lit);
      const high = Math.round(l.small.h + (l.big.h - l.small.h) * lit);
      const x = Math.round(mid + d * step);
      if (x + w < 0 || x - w > p.width) continue;
      const y = l.floor - high - Math.round((1 - lit) * (l.big.h - l.small.h) * 0.3);
      const left = x - (w >> 1);
      const color = rivalColor(theme, v.id);
      // Dark enough that the character stands out in its own colour.
      const body = blend(theme.surface.base, color, asleep(v) ? 0.08 + 0.08 * lit : 0.24 + 0.14 * lit);
      const r = Math.max(3, Math.round(w / 10));
      p.roundRect(left + 1, y + 2, w, high, r, theme.surface.scrim, 0.35);
      if (lit > 0.02) p.roundRect(left - 2, y - 2, w + 4, high + 4, r + 2, theme.focus.ring, lit);
      p.roundRect(left, y, w, high, r, body);
      p.roundRect(left, y, w, Math.round(high * 0.45), r, blend(body, theme.text.primary, 0.16), 0.5);
      // The ground the character stands on.
      const ground = Math.max(4, Math.round(high * 0.2));
      p.rect(left + 1, y + high - ground, w - 2, ground - 1, blend(body, theme.surface.sunken, 0.4));
      const big = l.scale === 2 && lit > 0.5;
      const t = ctx.reducedMotion || lit < 0.5 ? 0 : ctx.t;
      const hop = lit > 0.98 && enter < 1 ? Math.round(Math.sin(clamp01(enter * 1.6) * Math.PI) * 3 * l.scale) : 0;
      drawRival(p, theme, { id: v.id, x: x + (big ? 1 : 0), y: y + high - Math.round(ground * 0.45) - hop, scale: big ? 2 : 1, asleep: asleep(v), swim: size.height < 22, t, alpha: 0.55 + 0.45 * lit });
    }
  };
  const status = statusLine(view, settings.opponents.default === view.id);
  const cards = views.map((v, i) => {
    const d = i - index;
    const w = d === 0 ? l.big.w : l.small.w;
    const high = d === 0 ? l.big.h : l.small.h;
    const left = Math.round(mid + d * step - w / 2);
    if (left + w <= 0 || left >= size.width) return null;
    const x = Math.max(0, left);
    return h(
      Box,
      {
        key: v.id,
        position: 'absolute',
        left: x,
        top: Math.floor((l.floor - high) / 2) - 1,
        width: Math.min(size.width, left + w) - x,
        height: Math.floor(high / 2),
        overflow: 'hidden',
        onClick: () => (d === 0 ? open() : show(i)),
        ...(pictures ? {} : { border: 'rounded' as const, borderColor: d === 0 ? ('accent.primary' as const) : ('border.subtle' as const), justifyContent: 'center' as const, alignItems: 'center' as const }),
      },
      pictures ? null : h(Text, { bold: d === 0, fg: d === 0 ? 'text.primary' : 'text.muted', wrap: 'truncate' }, v.name),
    );
  });
  return h(
    Screen,
    {
      backdrop: h(PondBackdrop, { horizon: Math.min(0.72, (l.floor - l.big.h * 0.42) / (size.height * 2)), pan: pos * 14, over, fps: 8, rev: `${pos}/${enter}/${views.map((v) => v.state).join()}` }),
      hints: [{ chip: arrows.side, label: 'Choose' }, { chip: arrows.enter, label: 'Open', action: 'nav.confirm' }, { chip: 'Esc', label: 'Back', action: 'nav.back' }],
    },
    h(
      Box,
      { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, focusable: true, ...auto, focusId: 'rivals.deck', focusStyle: {}, keymap: RIVALS_KEYMAP, onAction, onWheel: (ev) => wheelStep(ev, 'row', (by) => show(index + by)) },
      h(Column, { position: 'absolute', left: 0, right: 0, top: l.top - 1, alignItems: 'center' }, h(BigText, { text: titleOf(view), width: size.width - 6, rows: l.titleRows, color: pictures ? titleColor(theme, view.id) : 'accent.primary', enter, maxScale: l.titleRows >= 8 ? 2 : 1 })),
      h(Box, { position: 'absolute', left: 0, right: 0, top: l.top - 1 + l.titleRows, height: 1, justifyContent: 'center' }, status !== undefined ? h(Words, null, h(Text, { fg: asleep(view) && view.state !== 'off' ? 'status.warning' : 'text.secondary', wrap: 'truncate' }, status)) : null),
      ...cards,
    ),
  );
}

// ─── One rival ───────────────────────────────────────────────────────────────────────────────────

const around = <T>(list: readonly T[], i: number, by: number): T => list[(((i + by) % list.length) + list.length) % list.length]!;

function RivalPage(props: { readonly view: ProviderView; readonly providers: ProvidersService }): ReactElement {
  const ui = useHubUi();
  const services = useServices();
  const settings = useSettings(services);
  const theme = useTheme();
  const arrows = useArrows();
  const { view: v, providers } = props;
  const o = settings.opponents;
  const bot = v.id === LOCAL_OPPONENT_ID;
  const isDefault = o.default === v.id;
  const usable = v.state === 'ready';
  const { size } = ui;
  const roomy = isRoomy(size);
  const rows = roomy ? 3 : 1;
  const side = rivalSideWidth(size);
  const width = Math.min(34, side - 2);
  const update = (patch: SettingsPatch): void => services.bus.command({ type: 'settings.update', patch });
  const toggle = (patch: SettingsPatch): void => {
    ui.cue('ui.toggle');
    update(patch);
  };
  const stepLevel = (by: 1 | -1): void => toggle({ opponents: { level: around<BotLevel>(LEVELS, LEVELS.indexOf(o.level), by) } });
  const modelAt = Math.max(0, v.models.findIndex((m) => m.id === v.model));
  const model = v.models[modelAt];
  const stepModel = (by: 1 | -1): void => toggle(patchProviderModel(o, v.id, around(v.models, modelAt, by).id));
  const picture = useRivalPicture(size, { id: v.id, asleep: asleep(v), ...(bot ? { level: o.level } : {}) });
  const status = statusLine(v, isDefault);
  const problem = asleep(v) && v.state !== 'off';
  const usage = usageText(v.usage);
  // A problem says what to do about it; `reason` only when there is nothing to do.
  const fix = problem ? (v.fix ?? v.reason) : undefined;
  return h(
    Screen,
    {
      backdrop: h(PondBackdrop, { dim: 0.35, horizon: 0.52, pan: 12, over: picture.over, rev: picture.rev, fps: 8 }),
      hints: [{ chip: arrows.updown, label: 'Choose' }, { chip: arrows.enter, label: 'Select' }, { chip: 'Esc', label: 'Back', action: 'nav.back' }],
    },
    h(
      Column,
      { flexGrow: 1, marginTop: roomy ? 2 : 1, paddingLeft: 3, overflow: 'hidden' },
      h(BigText, { text: titleOf(v), width: rivalTitleWidth(size), rows: titleRowsFor(size), align: 'left', maxScale: roomy ? 2 : 1, maxLines: 2, color: titleColor(theme, v.id) }),
      status === undefined && fix === undefined
        ? null
        : h(
            Words,
            { maxWidth: side, marginTop: roomy ? 1 : 0 },
            status !== undefined ? h(Text, { fg: problem ? 'status.warning' : 'text.secondary', wrap: 'truncate' }, status) : null,
            fix !== undefined ? h(Text, { fg: 'text.primary', wrap: 'wrap' }, fix) : null,
          ),
      h(
        Column,
        { marginTop: 1, flexShrink: 0 },
        !isDefault && usable ? h(MenuButton, { label: 'Make default', primary: true, autoFocus: true, focusId: 'rival.default', width, rows, onPress: () => toggle(patchDefaultOpponent(v.id)) }) : null,
        // The default can always be given back to the bot, also when this rival cannot play.
        isDefault && !bot ? h(MenuButton, { label: 'Use the bot by default', autoFocus: usable, focusId: 'rival.default', width, rows, onPress: () => toggle(patchDefaultOpponent(LOCAL_OPPONENT_ID)) }) : null,
        bot ? h(Picker, { label: `Strength · ${LEVEL_LABEL[o.level]}`, focusId: 'rival.level', autoFocus: isDefault, width, rows, onStep: stepLevel, onConfirm: () => stepLevel(1) }) : null,
        !bot && model !== undefined && v.models.length > 1 && v.state !== 'off' ? h(Picker, { label: `Model · ${shortModel(model.label)}`, focusId: 'rival.model', width, rows, onStep: stepModel, onConfirm: () => stepModel(1) }) : null,
        bot ? null : h(MenuButton, { label: 'Offered in games', note: v.state === 'off' ? 'Off' : 'On', autoFocus: v.state === 'off', focusId: 'rival.offered', width, rows, onPress: () => toggle(patchProviderOff(o, v.id, v.state !== 'off')) }),
        bot || v.state === 'off' ? null : h(MenuButton, { label: 'Check again', note: 'free', primary: problem, autoFocus: problem || v.state === 'checking', focusId: 'rival.check', width, rows, onPress: () => providers.check(true) }),
      ),
      v.free && (bot || usage === undefined)
        ? null
        : h(
            Words,
            { maxWidth: side, marginTop: 1 },
            v.free ? null : h(Text, { fg: 'text.secondary', wrap: 'wrap' }, costLine(providers.limits)),
            !bot && usage !== undefined ? h(Text, { fg: 'text.muted', wrap: 'wrap' }, `So far ${usage}`) : null,
          ),
    ),
  );
}
