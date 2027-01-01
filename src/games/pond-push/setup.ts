/**
 * The match-setup card of a local match against bots (what the hub and `sudocade play` start, through
 * `GameModule.init`): before the first plan the player picks how many players share the floe (the
 * host's seats plus house players the step plays itself), how well the bots play, and the planning
 * time. Keys: ↑/↓ (or Tab) pick a row, ←/→ change it, Enter starts; the mouse clicks a choice, one of
 * the drawn arrows or START, and nothing else on the screen answers it.
 *
 * Every change lays out exactly the match `initPond` makes for `setupOptions` behind the card, so a
 * match set up here replays and saves like one the host started with those options. The card never
 * opens for previews, LAN matches, bot-only runs, or when the host passed `players` or `planSeconds`
 * (dev-play, tests, later the hub's Options screen): those opts are the setup.
 */

import type { BotLevel, GameOpts, OptionValue, Rect } from '../../engine/contracts/index.js';
import { rectContains } from '../../engine/contracts/index.js';

export const SETUP_PLAYERS = 0;
export const SETUP_LEVEL = 1;
export const SETUP_PLAN = 2;
export const SETUP_ROWS = 3;
/** The START chip's item id (not a row the keys move to). */
export const SETUP_START = 7;
/** The arrows: ← and → at the ends of the chosen row (`value`: that row), and ↑ ↓ beside START (`value` 0 and 1). */
export const SETUP_LESS = 8;
export const SETUP_MORE = 9;
export const SETUP_MOVE = 10;

export const LEVELS: readonly BotLevel[] = Object.freeze(['easy', 'normal', 'hard']);
/** Planning times the card offers, in seconds (inside PLAN_SECONDS_MIN..MAX). */
export const PLAN_CHOICES: readonly number[] = Object.freeze([5, 10, 15, 20, 30]);

/** Option keys `initPond` reads (all optional). */
export const OPTION = Object.freeze({
  /** number 2–4: players on the floe (seats beyond the host's are house players). */
  players: 'players',
  /** 'easy' | 'normal' | 'hard': the house players' level (default: the first bot seat's, else normal). */
  level: 'level',
  /** number 5–30: planning seconds. */
  planSeconds: 'planSeconds',
} as const);

/** The card's choices (plain data: part of the state, hashed and replayed). */
export interface PondSetup {
  /** The row the keys change. */
  row: number;
  players: number;
  level: BotLevel;
  planSeconds: number;
  /** Seats the host filled: the floe never gets fewer players than this. */
  readonly seated: number;
}

/** Whether `GameModule.init` opens on the card for these opts (see the file comment). */
export function opensSetup(opts: Partial<Pick<GameOpts, 'mode' | 'seats' | 'options'>>): boolean {
  const o = opts.options ?? {};
  return opts.mode === 'vs-ai' && o[OPTION.players] === undefined && o[OPTION.planSeconds] === undefined && (opts.seats ?? []).some((s) => s.kind === 'local');
}

/** The values row `item` offers, in chip order, and how each reads. */
export function setupChoices(item: number): readonly { readonly value: number; readonly label: string }[] {
  switch (item) {
    case SETUP_PLAYERS:
      return [2, 3, 4].map((n) => ({ value: n, label: String(n) }));
    case SETUP_LEVEL:
      return LEVELS.map((l, i) => ({ value: i, label: l[0]!.toUpperCase() + l.slice(1) }));
    case SETUP_PLAN:
      return PLAN_CHOICES.map((s) => ({ value: s, label: `${s}s` }));
    default:
      return [];
  }
}

export const SETUP_LABELS: readonly string[] = Object.freeze(['Players', 'Bots', 'Plan time']);

/** The value row `item` holds now. */
export function setupValue(s: PondSetup, item: number): number {
  if (item === SETUP_PLAYERS) return s.players;
  if (item === SETUP_LEVEL) return Math.max(0, LEVELS.indexOf(s.level));
  if (item === SETUP_PLAN) return s.planSeconds;
  return 0;
}

/** Whether `value` may be chosen on row `item` (fewer players than the host seated may not). */
export function setupAllowed(s: Pick<PondSetup, 'seated'>, item: number, value: number): boolean {
  if (!Number.isInteger(value) || !setupChoices(item).some((c) => c.value === value)) return false;
  return item !== SETUP_PLAYERS || value >= s.seated;
}

function allowedChoices(s: PondSetup, item: number): readonly { readonly value: number; readonly label: string }[] {
  return setupChoices(item).filter((c) => setupAllowed(s, item, c.value));
}

/** Sets row `item` to `value` when allowed; returns whether anything changed (the row is focused either way). */
export function setSetup(s: PondSetup, item: number, value: number): boolean {
  if (!setupAllowed(s, item, value)) return false;
  s.row = item;
  if (setupValue(s, item) === value) return false;
  if (item === SETUP_PLAYERS) s.players = value;
  else if (item === SETUP_LEVEL) s.level = LEVELS[value]!;
  else if (item === SETUP_PLAN) s.planSeconds = value;
  return true;
}

/** Keys: `dr` moves between rows (−1 up, wrapping past the ends), `dv` steps the row's value. */
export function setupKey(s: PondSetup, dr: number, dv: number): boolean {
  if (dr !== 0) {
    const dir = dr > 0 ? 1 : -1;
    for (let k = 1; k <= SETUP_ROWS; k++) {
      const r = (((s.row + dir * k) % SETUP_ROWS) + SETUP_ROWS) % SETUP_ROWS;
      if (allowedChoices(s, r).length > 1) {
        s.row = r;
        return true;
      }
    }
    return false;
  }
  if (dv === 0) return false;
  const choices = allowedChoices(s, s.row);
  const at = choices.findIndex((c) => c.value === setupValue(s, s.row));
  const next = choices[Math.max(0, Math.min(choices.length - 1, (at < 0 ? 0 : at) + (dv > 0 ? 1 : -1)))];
  return next !== undefined && setSetup(s, s.row, next.value);
}

/** A click on a chip or an arrow; returns whether anything changed. The arrows at the ends of a row are only there while it is chosen. */
export function setupClick(s: PondSetup, item: number, value: number): boolean {
  if (item === SETUP_MOVE) return setupKey(s, value === 0 ? -1 : 1, 0);
  if (item === SETUP_LESS || item === SETUP_MORE) return value === s.row && setupKey(s, 0, item === SETUP_MORE ? 1 : -1);
  return setSetup(s, item, value);
}

/** The options a match with these choices is started with (`initPond` reads them back). */
export function setupOptions(s: PondSetup): Record<string, OptionValue> {
  return { [OPTION.players]: s.players, [OPTION.level]: s.level, [OPTION.planSeconds]: s.planSeconds };
}

/** A chip's `pick` code on a drag start (item·8 + index of the value among the row's chips). */
export function pickCode(item: number, index: number): number {
  return item * 8 + index;
}

/** The (item, value) a pick code stands for, or undefined. */
export function fromPick(pick: number): { readonly item: number; readonly value: number } | undefined {
  if (!Number.isInteger(pick) || pick < 0) return undefined;
  const item = pick >> 3;
  if (item === SETUP_START) return { item, value: 0 };
  if (item === SETUP_LESS || item === SETUP_MORE) return (pick & 7) < SETUP_ROWS ? { item, value: pick & 7 } : undefined;
  if (item === SETUP_MOVE) return (pick & 7) < 2 ? { item, value: pick & 7 } : undefined;
  const c = setupChoices(item)[pick & 7];
  return c === undefined ? undefined : { item, value: c.value };
}

// ─── The screen's layout ─────────────────────────────────────────────────────────────────────────

export interface SetupChip {
  readonly item: number;
  readonly value: number;
  readonly pick: number;
  readonly label: string;
  readonly rect: Rect;
}

/** The setup screen: the name of the game, and under it a panel with the choices. */
export interface SetupCard {
  /** The panel. */
  readonly rect: Rect;
  /** First row of the title, and the rows it may use. */
  readonly titleY: number;
  readonly titleRows: number;
  readonly rowY: readonly number[];
  readonly labelX: number;
  readonly chips: readonly SetupChip[];
  readonly start: SetupChip;
  /** ← and → at the ends of every row (only those of the chosen row are drawn, and answer), and ↑ ↓ beside START. */
  readonly less: readonly SetupChip[];
  readonly more: readonly SetupChip[];
  readonly moves: readonly SetupChip[];
}

const LABEL_W = 10;
/** Cells kept at each end of a row's choices for the arrows that change it. */
const ARROW_W = 2;
const CARD_W = 2 + LABEL_W + 2 * ARROW_W + PLAN_CHOICES.reduce((w, s) => w + String(s).length + 3, 0) - 1 + 2;
const START_W = 18;
const TALL_ROWS = 34;

/** Where the setup screen's parts go in `area` (the pond): centred in it. */
export function pondSetupCard(area: Rect): SetupCard {
  const tall = area.height >= TALL_ROWS && area.width >= 70;
  const step = tall ? 2 : 1;
  const buttonRows = tall ? 3 : 1;
  const titleRows = tall ? 10 : area.height >= 15 ? 5 : area.height >= 12 ? 4 : 0;
  const w = Math.min(CARD_W, Math.max(20, area.width));
  const h = 1 + SETUP_ROWS * step + (tall ? 0 : 1) + buttonRows + 1;
  const x = area.x + Math.max(0, Math.floor((area.width - w) / 2));
  const titleY = area.y + Math.max(0, Math.floor((area.height - h - titleRows) / 2));
  const y = titleY + titleRows;
  const labelX = x + 2;
  const rowY: number[] = [];
  const chips: SetupChip[] = [];
  const less: SetupChip[] = [];
  const more: SetupChip[] = [];
  const arrow = (item: number, value: number, label: string, ax: number, ay: number, width = 1): SetupChip => ({ item, value, pick: pickCode(item, value), label, rect: { x: ax, y: ay, width, height: 1 } });
  for (let item = 0; item < SETUP_ROWS; item++) {
    const cy = y + 1 + item * step;
    rowY.push(cy);
    let cx = labelX + LABEL_W + ARROW_W;
    setupChoices(item).forEach((c, i) => {
      const width = c.label.length + 2;
      chips.push({ item, value: c.value, pick: pickCode(item, i), label: c.label, rect: { x: cx, y: cy, width, height: 1 } });
      cx += width;
    });
    less.push(arrow(SETUP_LESS, item, '←', labelX + LABEL_W + ARROW_W - 1, cy));
    more.push(arrow(SETUP_MORE, item, '→', cx, cy));
  }
  const start: SetupChip = { item: SETUP_START, value: 0, pick: pickCode(SETUP_START, 0), label: 'START', rect: { x: x + Math.floor((w - START_W) / 2), y: y + h - 1 - buttonRows, width: START_W, height: buttonRows } };
  const mx = start.rect.x + start.rect.width + 2;
  const my = start.rect.y + (buttonRows >> 1);
  const moves = [arrow(SETUP_MOVE, 0, ' ↑ ', mx, my, 3), arrow(SETUP_MOVE, 1, '↓ ', mx + 3, my, 2)];
  return { rect: { x, y, width: w, height: h }, titleY, titleRows, rowY, labelX, chips, start, less, more, moves };
}

/** The chip, arrow or START under view cell (x, y). */
export function setupChipAt(card: SetupCard, x: number, y: number): SetupChip | undefined {
  return [card.start, ...card.chips, ...card.less, ...card.more, ...card.moves].find((c) => rectContains(c.rect, x, y));
}
