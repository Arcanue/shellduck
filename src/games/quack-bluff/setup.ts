/**
 * The match-setup card of a local match against bots (what the hub and `sudocade play` start): before
 * the first roll the player picks how many ducks sit at the table (the host's seats plus house
 * ducks), how well the bots play, wild ones, the exact call and the dice each. Keys: ↑/↓ pick a row,
 * ←/→ change it, Enter starts; the mouse clicks a choice, one of the drawn arrows or START, and
 * nothing else on the screen answers it.
 *
 * Starting replaces the match with exactly the one `init` makes for those options (`setupOptions`),
 * so a match set up here replays and saves like one the host started with them. The card never
 * opens for previews, LAN matches or when the host already passed a table size (dev-play, tests,
 * later the hub's Options screen): those opts are the setup.
 */

import type { BotLevel, OptionValue, Rect } from '../../engine/contracts/index.js';
import { rectContains } from '../../engine/contracts/index.js';
import { MAX_DICE, MAX_PLAYERS } from './rules.js';

export const SETUP_TABLE = 0;
export const SETUP_LEVEL = 1;
export const SETUP_WILD = 2;
export const SETUP_EXACT = 3;
export const SETUP_DICE = 4;
/** The START chip's item id (not a row the keys move to). */
export const SETUP_START = 5;
/** The arrows: ← and → at the ends of the chosen row (`value`: that row), ↑ and ↓ beside START. */
export const SETUP_LESS = 6;
export const SETUP_MORE = 7;
export const SETUP_UP = 8;
export const SETUP_DOWN = 9;
export const SETUP_ROWS = 5;
/** Steps the game's name takes to drop into place when the card comes up. */
export const SETUP_COME = 9;

export const LEVELS: readonly BotLevel[] = Object.freeze(['easy', 'normal', 'hard']);

/** The card's choices (plain data: part of the state, hashed and replayed). */
export interface QbSetup {
  /** Steps the card has been up, up to SETUP_COME. */
  shown: number;
  /** The row the keys change. */
  row: number;
  table: number;
  level: BotLevel;
  wild: boolean;
  exact: boolean;
  dice: number;
  /** Seats the host filled: the table never gets smaller than this. */
  readonly seated: number;
}

/** The values row `item` offers, in chip order, and how each reads. */
export function setupChoices(item: number): readonly { readonly value: number; readonly label: string }[] {
  switch (item) {
    case SETUP_TABLE: {
      const out: { value: number; label: string }[] = [];
      for (let n = 2; n <= MAX_PLAYERS; n++) out.push({ value: n, label: String(n) });
      return out;
    }
    case SETUP_LEVEL:
      return LEVELS.map((l, i) => ({ value: i, label: l[0]!.toUpperCase() + l.slice(1) }));
    case SETUP_WILD:
    case SETUP_EXACT:
      return [
        { value: 1, label: 'On' },
        { value: 0, label: 'Off' },
      ];
    case SETUP_DICE: {
      const out: { value: number; label: string }[] = [];
      for (let n = 3; n <= MAX_DICE; n++) out.push({ value: n, label: String(n) });
      return out;
    }
    default:
      return [];
  }
}

export const SETUP_LABELS: readonly string[] = Object.freeze(['Ducks', 'Bots', 'Wild 1s', 'Spot on', 'Dice each']);

/** The value row `item` holds now. */
export function setupValue(s: QbSetup, item: number): number {
  switch (item) {
    case SETUP_TABLE:
      return s.table;
    case SETUP_LEVEL:
      return Math.max(0, LEVELS.indexOf(s.level));
    case SETUP_WILD:
      return s.wild ? 1 : 0;
    case SETUP_EXACT:
      return s.exact ? 1 : 0;
    case SETUP_DICE:
      return s.dice;
    default:
      return 0;
  }
}

/** Whether `value` may be chosen on row `item` (fewer ducks than the host seated may not). */
export function setupAllowed(s: Pick<QbSetup, 'seated'>, item: number, value: number): boolean {
  if (!Number.isInteger(value) || !setupChoices(item).some((c) => c.value === value)) return false;
  return item !== SETUP_TABLE || value >= s.seated;
}

/** The choices of row `item` that may be chosen. */
function allowedChoices(s: QbSetup, item: number): readonly { readonly value: number; readonly label: string }[] {
  return setupChoices(item).filter((c) => setupAllowed(s, item, c.value));
}

/** Whether row `item` has more than one choice. */
export function setupEditable(s: QbSetup, item: number): boolean {
  return allowedChoices(s, item).length > 1;
}

/** Sets row `item` to `value` when that is one of its choices; returns whether anything changed. */
export function setSetup(s: QbSetup, item: number, value: number): boolean {
  if (!setupAllowed(s, item, value)) return false;
  if (setupValue(s, item) === value) {
    s.row = item;
    return false;
  }
  if (item === SETUP_TABLE) s.table = value;
  else if (item === SETUP_LEVEL) s.level = LEVELS[value]!;
  else if (item === SETUP_WILD) s.wild = value === 1;
  else if (item === SETUP_EXACT) s.exact = value === 1;
  else if (item === SETUP_DICE) s.dice = value;
  s.row = item;
  return true;
}

/** Keys: `dr` moves between rows (−1 up), `dv` steps the row's value along its chips. */
export function setupKey(s: QbSetup, dr: number, dv: number): boolean {
  if (dr !== 0) {
    const dir = dr > 0 ? 1 : -1;
    for (let r = s.row + dir; r >= 0 && r < SETUP_ROWS; r += dir) {
      if (setupEditable(s, r)) {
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

/** The options a match with these choices is started with (`init` reads them back). */
export function setupOptions(s: QbSetup): Record<string, OptionValue> {
  return { table: s.table, level: s.level, wildOnes: s.wild, exactCall: s.exact, dice: s.dice };
}

// ─── The card's layout ───────────────────────────────────────────────────────────────────────────

export interface SetupChip {
  readonly item: number;
  readonly value: number;
  readonly label: string;
  readonly rect: Rect;
}

export interface SetupCard {
  readonly rect: Rect;
  /** Screen row of each setup row (by item). */
  readonly rowY: readonly number[];
  readonly labelX: number;
  readonly chips: readonly SetupChip[];
  readonly start: SetupChip;
  /** ← and → of every row; only those of the chosen row are drawn, and answer. */
  readonly less: readonly SetupChip[];
  readonly more: readonly SetupChip[];
  /** ↑ and ↓ beside START, when there is room. */
  readonly moves: readonly SetupChip[];
  /** Row of the game's name above the card, in pixel letters: how large, and whether they fit at all. */
  readonly titleY: number;
  readonly titleRows: number;
}

const LABEL_W = 11;
const CARD_W = 44;
/** Cells the START button takes: its key in a chip, and the word. */
const START_W = 18;

/**
 * Where the card goes in a `cols × rows` view: in a large view on the felt, which starts at row
 * `from`; in a small one over the ducks behind it. Always above `limit` (the bid wheel's top row, so
 * a click on a choice never lands on the wheel) when that leaves room.
 */
export function qbSetupCard(cols: number, rows: number, limit = rows, from = 0): SetupCard {
  const big = cols >= 100 && limit - from >= 19;
  const step = big && limit - from >= 23 ? 2 : 1;
  const startH = big ? 3 : 1;
  const w = Math.min(CARD_W, Math.max(20, cols - 2));
  // Air, five rows, a gap, START, air.
  const h = 1 + (SETUP_ROWS - 1) * step + 1 + 1 + startH + 1;
  const wanted = big ? 8 : 4;
  const titleRows = limit >= h + wanted ? wanted : 0;
  const top = big ? from : 0;
  const x = Math.max(0, Math.floor((cols - w) / 2));
  const titleY = Math.max(0, Math.min(top + Math.floor((limit - top - titleRows - h) / 2), limit - h - titleRows));
  const y = titleY + titleRows;
  const labelX = x + 2;
  const rowY: number[] = [];
  const chips: SetupChip[] = [];
  const less: SetupChip[] = [];
  const more: SetupChip[] = [];
  const inner = x + w - 1;
  for (let item = 0; item < SETUP_ROWS; item++) {
    const cy = y + 1 + item * step;
    rowY.push(cy);
    let cx = labelX + LABEL_W;
    for (const c of setupChoices(item)) {
      const text = ` ${c.label} `;
      if (cx + text.length > inner) break;
      chips.push({ item, value: c.value, label: c.label, rect: { x: cx, y: cy, width: text.length, height: 1 } });
      cx += text.length + 1;
    }
    // The keys that change a row stand at its ends.
    less.push({ item: SETUP_LESS, value: item, label: '←', rect: { x: labelX + LABEL_W - 1, y: cy, width: 1, height: 1 } });
    more.push({ item: SETUP_MORE, value: item, label: '→', rect: { x: cx - 1, y: cy, width: 1, height: 1 } });
  }
  const start: SetupChip = { item: SETUP_START, value: 0, label: 'START', rect: { x: x + Math.floor((w - START_W) / 2), y: y + h - 1 - startH, width: Math.min(START_W, w), height: startH } };
  const s = start.rect;
  const ax = s.x + s.width + 2;
  const ay = s.y + (s.height >> 1);
  const moves: SetupChip[] =
    ax + 5 > inner
      ? []
      : [
          { item: SETUP_UP, value: 0, label: ' ↑ ', rect: { x: ax, y: ay, width: 3, height: 1 } },
          { item: SETUP_DOWN, value: 0, label: '↓ ', rect: { x: ax + 3, y: ay, width: 2, height: 1 } },
        ];
  return { rect: { x, y, width: w, height: h }, rowY, labelX, chips, start, less, more, moves, titleY, titleRows };
}

/** The chip, arrow or START under view cell (x, y). */
export function setupChipAt(card: SetupCard, x: number, y: number): SetupChip | undefined {
  return [card.start, ...card.chips, ...card.less, ...card.more, ...card.moves].find((c) => rectContains(c.rect, x, y));
}

/** A click on a chip or an arrow; returns whether anything changed. The arrows of a row that is not chosen are not there. */
export function setupClick(s: QbSetup, item: number, value: number): boolean {
  if (item === SETUP_UP) return setupKey(s, -1, 0);
  if (item === SETUP_DOWN) return setupKey(s, 1, 0);
  if (item === SETUP_LESS || item === SETUP_MORE) return value === s.row && setupKey(s, 0, item === SETUP_MORE ? 1 : -1);
  return setSetup(s, item, value);
}
