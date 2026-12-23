/** My Duck: the duck on its water, and a page each for its shop (shop.ts), its name, its breed and its numbers. */

import { useState, type ReactElement } from 'react';

import type { ActionId, Color } from '../../../engine/contracts/index.js';
import { Box, Canvas, Column, Text, h, usePictures, useTheme, type DrawPicture } from '../../../tui/index.js';
import { blend, drawSprite, easeOut, type Sprite } from '../../../tui/pixel/index.js';
import { coinsText, lookOf, useDuck, type DuckView } from '../duck.js';
import { useServices } from '../hooks.js';
import { SETTINGS_KEYMAP } from '../keymaps.js';
import { drawEgg, drawNest } from '../scene/egg.js';
import { useHubUi, useRemembered } from '../ui/context.js';
import { BigText, MenuButton, Panel, Picker, PondBackdrop, Screen, useArrows } from '../ui/kit.js';
import { useGlide, useSequence } from '../ui/motion.js';
import { isRoomy, titleRowsFor } from '../ui/sizes.js';
import { DuckBackdrop, StageFrame, stagePoint, stageTitle } from '../ui/stage.js';
import { TextPage } from '../ui/text-page.js';
import { Words } from '../ui/words.js';
import { NAME_MAX } from './onboarding.js';
import { Purse, ShopPage } from './shop.js';
import { useTotals } from './trophies.js';

export interface DuckScreenProps {
  /** The sub-page (`route.path[0]`; '' for the duck itself): 'shop', 'name', 'breed', 'numbers'. */
  readonly page: string;
}

export function DuckScreen(props: DuckScreenProps): ReactElement {
  const ui = useHubUi();
  const duck = useDuck(ui.duck);
  if (!duck.hatched) return h(EggPage, null);
  switch (props.page) {
    case 'shop':
      return h(ShopPage, { duck });
    case 'name':
      return h(TextPage, {
        title: 'My name',
        value: duck.name,
        maxLength: NAME_MAX,
        onSave: (name) => (ui.duck.rename(name) ? undefined : 'A name needs a letter.'),
        look: lookOf(duck),
      });
    case 'breed':
      return h(BreedPage, { duck });
    case 'numbers':
      return h(NumbersPage, { duck });
    default:
      return h(DuckPage, { duck });
  }
}

// ─── The egg ─────────────────────────────────────────────────────────────────────────────────────

function EggPage(): ReactElement {
  const ui = useHubUi();
  const theme = useTheme();
  const arrows = useArrows();
  const { width, height } = ui.size;
  const s = stagePoint(width, height);
  const r = Math.max(6, Math.min(16, Math.round((s.floor - stageTitle(width, height).words * 2 - 2) / 2.9)));
  const over: DrawPicture = (p, ctx) => {
    drawNest(p, theme, s.x, s.floor - 1, r * 1.35, false);
    drawEgg(p, theme, { x: s.x, y: s.floor - r, r, tilt: !ctx.reducedMotion && ctx.t % 2600 < 260 ? Math.sin(ctx.t / 24) * 0.07 : 0 });
    drawNest(p, theme, s.x, s.floor - 1, r * 1.35, true);
  };
  return h(
    StageFrame,
    { title: 'An egg', line: 'Something is tapping from the inside.', backdrop: h(PondBackdrop, { horizon: 0.55, over, fps: 8 }), hints: [{ chip: arrows.enter, label: 'Hatch it' }, { chip: 'Esc', label: 'Back', action: 'nav.back' }] },
    h(MenuButton, { label: 'Hatch it', primary: true, autoFocus: true, focusId: 'duck.hatch', width: 24, onPress: () => ui.hatch() }),
  );
}

// ─── The duck ────────────────────────────────────────────────────────────────────────────────────

const LOVE: Sprite = ['.R.R.', 'RRRRR', 'RRRRR', '.RRR.', '..R..'];
/** How long a petted duck is happy. */
const PET_MS = 1_300;

function DuckPage(props: { readonly duck: DuckView }): ReactElement {
  const { duck } = props;
  const ui = useHubUi();
  const theme = useTheme();
  const arrows = useArrows();
  const pictures = usePictures();
  const { width, height } = ui.size;
  const [pets, setPets] = useState(0);
  const [last, setLast] = useRemembered<string>('duck.button', 'pet');
  const love = useSequence(pets, PET_MS);
  const happy = pets > 0 && love < PET_MS;
  const look = lookOf(duck);
  const s = stagePoint(width, height, look);
  // The hearts are gone before they reach the title.
  const head = s.floor - 20 * s.scale;
  const rise = Math.max(4, Math.min(16, head - stageTitle(width, height, look).words * 2));
  const extra: DrawPicture = (p) => {
    if (!happy) return;
    for (let i = 0; i < 5; i++) {
      const t = love / PET_MS - i * 0.09;
      if (t <= 0 || t >= 0.7) continue;
      const k = t / 0.7;
      const x = s.x + (i - 2) * 7 * s.scale + Math.sin(k * 5 + i) * 2;
      drawSprite(p, LOVE, { R: blend(theme.status.danger, theme.text.primary, 0.15) }, Math.round(x - 2), Math.round(head - easeOut(k) * rise), { alpha: 1 - k * k });
    }
  };
  const pet = (): void => {
    ui.cue('duck.quack');
    setPets(pets + 1);
  };
  const wide = width >= 92;
  const rows = pictures && wide && height >= 26 ? 3 : 1;
  const page = (id: string) => (): void => ui.go({ section: 'profile', path: [id] });
  const buttons: readonly { readonly id: string; readonly label: string; readonly line?: string; readonly press: () => void }[] = [
    { id: 'pet', label: 'Pet', press: pet },
    { id: 'shop', label: 'Shop', press: page('shop') },
    { id: 'name', label: 'Name', press: page('name') },
    { id: 'breed', label: 'Breed', press: page('breed') },
    { id: 'numbers', label: 'Numbers', press: page('numbers') },
    { id: 'zen', label: duck.zen ? 'Zen: on' : 'Zen: off', line: duck.zen ? 'Zen: no levels, no nudges. Just play.' : 'Zen turns levels and nudges off.', press: () => (ui.cue('ui.toggle'), ui.duck.setZen(!duck.zen)) },
  ];
  // What a session just did comes first: the duck says it for a few seconds.
  const about = duck.reaction?.line ?? (duck.notice !== undefined ? noticeLine(duck.notice, width) : undefined) ?? buttons.find((b) => b.id === last)?.line ?? (duck.zen ? duck.breedLabel : `${duck.breedLabel} · ${duck.stage}`);
  return h(
    StageFrame,
    {
      title: duck.name,
      line: about,
      look,
      backdrop: h(DuckBackdrop, { look, ...(happy ? { pose: Math.floor(love / 130) % 2 === 0 ? ('flap' as const) : ('quack' as const) } : ui.cheering ? { pose: 'flap' as const } : {}), extra, rev: happy ? love : 0 }),
      hints: [{ chip: arrows.side, label: 'Choose' }, { chip: arrows.enter, label: 'Select' }, { chip: 'Esc', label: 'Back', action: 'nav.back' }],
    },
    h(Words, { align: 'center' }, duck.zen ? h(Purse, { coins: duck.coins }) : h(LevelBar, { duck, width: Math.min(64, width - 6) })),
    h(
      Box,
      { height: rows, columnGap: wide ? 2 : 1, justifyContent: 'center' },
      ...buttons.map((b) => h(MenuButton, { key: b.id, label: b.label, focusId: `duck.${b.id}`, primary: b.id === 'pet', width: wide ? 13 : b.label.length + 2, rows, autoFocus: b.id === last, onFocus: () => setLast(b.id), onPress: b.press })),
    ),
  );
}

/** Why the duck is not saved, in the one line there is: the reason in full where it fits. */
function noticeLine(notice: string, width: number): string {
  if (notice.length <= width - 4) return notice;
  return /newer Ducky Games/.test(notice) ? 'From a newer Ducky Games: changes are not saved.' : 'Changes to your duck are not saved.';
}

/** `Level 7 ▆▆▆▆▁▁▁ 220 XP to go  ● 45 coins`. */
function LevelBar(props: { readonly duck: DuckView; readonly width: number }): ReactElement {
  const { duck } = props;
  const theme = useTheme();
  const pictures = usePictures();
  const at = useGlide(duck.xpToNext > 0 ? Math.min(1, duck.xp / duck.xpToNext) : 0, 500);
  const left = `Level ${duck.level}`;
  const right = `${duck.next.xpLeft.toLocaleString('en-US')} XP to go`;
  const bar = Math.max(6, props.width - left.length - right.length - coinsText(duck.coins).length - 8);
  const draw: DrawPicture = (p) => {
    p.rect(0, 0, p.width, 2, blend(theme.surface.sunken, theme.text.primary, 0.18));
    p.rect(0, 0, Math.max(at > 0 ? 1 : 0, Math.round(at * p.width)), 2, theme.accent.primary);
    p.rect(0, 0, Math.round(at * p.width), 1, theme.text.primary, 0.25);
  };
  const cells = Math.round(at * bar);
  return h(
    Box,
    { height: 1, columnGap: 2, flexShrink: 0 },
    h(Text, { bold: true, fg: 'text.primary', wrap: 'clip' }, left),
    pictures ? h(Canvas, { width: bar, height: 1, draw, rev: `${at}/${theme.accent.primary}` }) : h(Text, { fg: 'accent.primary', wrap: 'clip' }, '#'.repeat(cells).padEnd(bar, '-')),
    h(Text, { fg: 'text.secondary', wrap: 'clip' }, right),
    h(Purse, { coins: duck.coins }),
  );
}

// ─── The breed ───────────────────────────────────────────────────────────────────────────────────

function BreedPage(props: { readonly duck: DuckView }): ReactElement {
  const { duck } = props;
  const ui = useHubUi();
  const arrows = useArrows();
  const i = Math.max(0, duck.breeds.findIndex((b) => b.id === duck.breed));
  const step = (by: 1 | -1): void => {
    const n = duck.breeds.length;
    ui.cue('nav.category');
    ui.duck.setBreed(duck.breeds[(((i + by) % n) + n) % n]!.id);
  };
  return h(
    StageFrame,
    { title: 'Breed', line: duck.breeds[i]?.note ?? '', look: lookOf(duck), backdrop: h(DuckBackdrop, { look: lookOf(duck) }), hints: [{ chip: arrows.side, label: 'Change' }, { chip: arrows.enter, label: 'Done', onPress: () => ui.back() }, { chip: 'Esc', label: 'Back', action: 'nav.back' }] },
    h(Picker, { label: duck.breeds[i]?.label ?? '', autoFocus: true, focusId: 'duck.breed.pick', onStep: step, onConfirm: () => ui.back() }),
  );
}

// ─── The numbers ─────────────────────────────────────────────────────────────────────────────────

interface Tile {
  readonly label: string;
  readonly value: number;
  readonly color: Color;
}

function NumbersPage(props: { readonly duck: DuckView }): ReactElement {
  const { duck } = props;
  const ui = useHubUi();
  const services = useServices();
  const theme = useTheme();
  const totals = useTotals(services.achievements);
  const { size } = ui;
  const roomy = isRoomy(size);
  const titleRows = titleRowsFor(size);
  // The numbers count up once, when the page opens.
  const count = easeOut(useSequence('numbers', 900) / 900);
  const games = Object.values(duck.games);
  const wins = games.reduce((n, g) => n + g.wins, 0);
  // Runs played to their end. (`duck.tally.games` is the XP they earned, not how many there were.)
  const played = games.reduce((n, g) => n + g.wins + g.losses + g.draws + g.finishes, 0);
  const all: readonly Tile[] = [
    { label: 'level', value: duck.level, color: theme.accent.primary },
    { label: played === 1 ? 'game played' : 'games played', value: played, color: theme.brand.pondTeal },
    { label: wins === 1 ? 'win' : 'wins', value: wins, color: theme.status.success },
    { label: totals.unlocked === 1 ? 'trophy' : 'trophies', value: totals.unlocked, color: theme.brand.duckYellow },
    { label: 'quick returns to work', value: duck.tally.promptReturns, color: theme.status.info },
    { label: 'XP', value: duck.totalXp, color: theme.brand.beak },
  ];
  // Only what there is: a new duck has one number, not five zeros.
  const tiles = all.filter((t) => t.value > 0);
  const gap = roomy ? 3 : 1;
  const cell = Math.min(38, Math.floor((size.width - 4 - gap * 2) / 3));
  const cellH = roomy ? 9 : 6;
  const tile = (t: Tile): ReactElement =>
    h(
      Panel,
      { key: t.label, width: cell, height: cellH, paddingX: 1, paddingTop: roomy ? 2 : 1 },
      h(BigText, { text: Math.round(t.value * count).toLocaleString('en-US'), width: cell - 2, rows: 4, color: t.color, maxScale: 1 }),
      h(Box, { justifyContent: 'center' }, h(Text, { fg: 'text.secondary', wrap: 'truncate' }, t.label)),
    );
  return h(
    Screen,
    { backdrop: h(PondBackdrop, { dim: 0.35, horizon: 0.36, pan: 4 }), hints: [{ chip: 'Esc', label: 'Back', action: 'nav.back' }] },
    h(Column, { height: titleRows, flexShrink: 0, marginTop: roomy ? 1 : 0, alignItems: 'center' }, h(BigText, { text: 'So far', width: size.width - 6, rows: titleRows, maxScale: roomy ? 2 : 1 })),
    h(
      Column,
      { flexGrow: 1, marginBottom: roomy ? titleRows - 2 : 0, alignItems: 'center', justifyContent: 'center', rowGap: roomy ? 1 : 0, overflow: 'hidden', focusable: true, autoFocus: true, focusId: 'duck.numbers', focusStyle: {}, keymap: SETTINGS_KEYMAP, onAction: (a: ActionId) => (a === 'nav.confirm' ? (ui.back(), true) : false) },
      h(Box, { columnGap: gap }, ...tiles.slice(0, 3).map(tile)),
      h(Box, { columnGap: gap }, ...tiles.slice(3).map(tile)),
    ),
  );
}
