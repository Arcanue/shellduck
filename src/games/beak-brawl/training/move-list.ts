/**
 * The move list: every move of a fighter with its input and frame data, read straight from the
 * fighter's table (fighters.ts), so the list can never disagree with the game. It opens from the
 * pause card in every mode and shows either fighter of the match.
 *
 * This file is pure and imports nothing from module-state.ts or modes.ts at run time (they import it).
 */

import {
  F_AIR,
  F_BOTH_SIDES,
  F_KNOCKDOWN,
  F_LAUNCH,
  F_NO_HIT,
  F_PARRY,
  F_THROW,
  F_UNBLOCKABLE,
  METER_BAR,
  Slot,
  onGuard,
  onHit,
  type FighterDef,
  type MoveDef,
} from '../data.js';
import { FIGHTERS } from '../fighters.js';
import type { Spot } from '../layout.js';
import { Cmd } from '../module-keymap.js';

/** Pages of the list: 1 seat 0's fighter, 2 seat 1's. */
export const MOVES_PAGES = 2;

/** Spot ids of the list (beside layout.ts `Hot`, below the modes' own). */
export const MovesHot = Object.freeze({ CLOSE: 450, TAB: 451, UP: 455, DOWN: 456 } as const);

/** One line of the list. Numbers are frames; advantage is signed, or a word when it is not a number. */
export interface MoveListRow {
  /** Which group it belongs to: Normals, Specials, EX, Super. */
  readonly group: string;
  /** The slot it comes from (data.ts `Slot`). */
  readonly slot: number;
  /** How it is done, in buttons. */
  readonly input: string;
  readonly name: string;
  readonly startup: number;
  readonly active: number;
  readonly recovery: number;
  /** Damage of all its hits (a shot's hits counted). */
  readonly damage: number;
  readonly onHit: string;
  readonly onGuard: string;
  /** Bread it costs, in bars ('' for none). */
  readonly cost: string;
  /** What else it does: armour, invincible frames, a shot, a parry, unblockable. */
  readonly note: string;
}

const INPUTS: readonly string[] = Object.freeze([
  'Light',
  'Heavy',
  'Down+Heavy',
  'Air Light',
  'Air Heavy',
  'Light+Heavy',
  'Special',
  'Fwd+Special',
  'Back+Special',
  'Down+Special',
  'Special+Brace',
  'Fwd+Sp+Brace',
  'Back+Sp+Brace',
  'Down+Sp+Brace',
  'Special+Heavy',
  'Sp+Brace, hit',
]);

function groupOf(slot: number): string {
  if (slot <= Slot.TH) return 'Normals';
  if (slot <= Slot.SD) return 'Specials';
  if (slot <= Slot.ED) return 'EX';
  return 'Super';
}

function signed(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

function noteOf(m: MoveDef): string {
  const parts: string[] = [];
  if (m.shot !== undefined) parts.push(m.shot.rain === true ? 'rain' : 'shot');
  if (m.armor !== undefined) parts.push(`armour ${m.armor[0]}-${m.armor[1]}`);
  if (m.invuln !== undefined) parts.push(`invincible ${m.invuln[0]}-${m.invuln[1]}`);
  if ((m.flags & F_PARRY) !== 0) parts.push('parry');
  if ((m.flags & F_THROW) !== 0) parts.push('beats Brace');
  if ((m.flags & F_UNBLOCKABLE) !== 0 && (m.flags & F_THROW) === 0) parts.push('unblockable');
  if ((m.flags & F_BOTH_SIDES) !== 0) parts.push('both sides');
  if ((m.flags & F_AIR) !== 0 && m.rise === undefined) parts.push('in the air');
  if (m.hits > 1) parts.push(`${m.hits} hits`);
  return parts.join(', ');
}

/**
 * The list for one fighter, built from its moves table: one row per distinct move (a direction that
 * falls back to the neutral special is not listed twice), in slot order.
 */
export function moveListRows(def: FighterDef): MoveListRow[] {
  const rows: MoveListRow[] = [];
  const seen = new Set<MoveDef>();
  def.moves.forEach((m, slot) => {
    if (seen.has(m)) return;
    seen.add(m);
    const strikes = (m.flags & (F_NO_HIT | F_THROW | F_PARRY)) === 0;
    const hits = m.shot !== undefined ? m.shot.hits : m.hits;
    rows.push({
      group: groupOf(slot),
      slot,
      input: INPUTS[slot] ?? '',
      name: m.name,
      startup: m.startup,
      active: m.active,
      recovery: m.recovery,
      damage: m.damage * hits,
      onHit: !strikes ? '-' : (m.flags & F_KNOCKDOWN) !== 0 ? 'down' : (m.flags & F_LAUNCH) !== 0 ? 'air' : signed(onHit(m)),
      onGuard: !strikes || (m.flags & F_UNBLOCKABLE) !== 0 ? '-' : signed(onGuard(m)),
      cost: m.cost === 0 ? '' : `${m.cost / METER_BAR}`,
      note: noteOf(m),
    });
  });
  return rows;
}

/** The rows of the list as text lines of `width` cells: the header first. Narrow lists drop the notes. */
export function moveListLines(def: FighterDef, width: number): { readonly header: string; readonly lines: readonly string[] } {
  const rows = moveListRows(def);
  const nameW = width >= 70 ? 20 : 16;
  const inputW = 14;
  const cols = (input: string, name: string, st: string, ac: string, rc: string, hit: string, grd: string, dmg: string, bar: string): string =>
    `${input.padEnd(inputW).slice(0, inputW)}${name.padEnd(nameW).slice(0, nameW)}${st.padStart(3)}${ac.padStart(4)}${rc.padStart(4)}${hit.padStart(6)}${grd.padStart(6)}${dmg.padStart(5)}${bar.padStart(4)}`;
  const header = cols('Input', 'Move', 'St', 'Ac', 'Rc', 'Hit', 'Guard', 'Dmg', 'Bar');
  const room = width - header.length - 2;
  const lines = rows.map((r) => {
    const line = cols(r.input, r.name, String(r.startup), String(r.active), String(r.recovery), r.onHit, r.onGuard, String(r.damage), r.cost);
    return room >= 8 && r.note !== '' ? `${line}  ${r.note.slice(0, room)}` : line;
  });
  return { header, lines };
}

// ─── The card ────────────────────────────────────────────────────────────────────────────────────

export interface MoveListLayout {
  readonly box: Spot;
  /** First row of the moves, and how many fit. */
  readonly listY: number;
  readonly visible: number;
  readonly tabs: readonly Spot[];
  readonly close: Spot;
  readonly up: Spot;
  readonly down: Spot;
}

export function moveListLayout(w: number, h: number): MoveListLayout {
  const bw = Math.min(w, 108);
  const bh = Math.min(h, 26);
  const x = (w - bw) >> 1;
  const y = (h - bh) >> 1;
  const tabW = Math.max(8, Math.min(24, (bw - 6) >> 1));
  const tabs = [0, 1].map((i) => ({ id: MovesHot.TAB + i, x: x + 2 + i * (tabW + 1), y: y + 1, w: tabW, h: 1 }));
  const listY = y + 4;
  const visible = Math.max(1, bh - 7);
  return {
    box: { id: -1, x, y, w: bw, h: bh },
    listY,
    visible,
    tabs,
    close: { id: MovesHot.CLOSE, x: x + bw - 11, y: y + bh - 2, w: 9, h: 1 },
    up: { id: MovesHot.UP, x: x + 2, y: y + bh - 2, w: 6, h: 1 },
    down: { id: MovesHot.DOWN, x: x + 9, y: y + bh - 2, w: 8, h: 1 },
  };
}

export function moveListSpots(w: number, h: number): readonly Spot[] {
  const lay = moveListLayout(w, h);
  return [lay.box, ...lay.tabs, lay.up, lay.down, lay.close];
}

/** What the list needs of the state: the open page, the scroll, and who is fighting. */
export interface MoveListHost {
  moves: number;
  movesAt: number;
  readonly fight: { readonly who: readonly [number, number] };
}

/** The fighter shown on the open page. */
export function moveListFighter(s: MoveListHost): FighterDef {
  return FIGHTERS[s.fight.who[s.moves === 2 ? 1 : 0]]!;
}

/** The furthest the list scrolls on the open page at this size. */
export function moveListScrollMax(s: MoveListHost, w: number, h: number): number {
  return Math.max(0, moveListRows(moveListFighter(s)).length - moveListLayout(w, h).visible);
}

/**
 * A command while the list is open: Left and Right change the page, Up and Down scroll, Enter, Back
 * and Pause close it; a click on a tab, an arrow or Close does the same.
 */
export function moveListCommand(s: MoveListHost, cmd: number, arg: number, w: number, h: number): 'closed' | 'moved' | 'none' {
  const scroll = (by: number): 'moved' | 'none' => {
    const to = Math.max(0, Math.min(moveListScrollMax(s, w, h), s.movesAt + by));
    if (to === s.movesAt) return 'none';
    s.movesAt = to;
    return 'moved';
  };
  const page = (to: number): 'moved' | 'none' => {
    if (to === s.moves) return 'none';
    s.moves = to;
    s.movesAt = 0;
    return 'moved';
  };
  switch (cmd) {
    case Cmd.NAV: {
      const dir = arg & 3;
      if (dir === 0) return scroll(-1);
      if (dir === 1) return scroll(1);
      return page(s.moves === 1 ? 2 : 1);
    }
    case Cmd.CONFIRM:
    case Cmd.BACK:
    case Cmd.PAUSE:
      s.moves = 0;
      s.movesAt = 0;
      return 'closed';
    case Cmd.CLICK: {
      const x = arg & 0xfff;
      const y = (arg >>> 12) & 0xfff;
      const lay = moveListLayout(w, h);
      const inside = (r: Spot): boolean => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
      if (inside(lay.close) || !inside(lay.box)) {
        s.moves = 0;
        s.movesAt = 0;
        return 'closed';
      }
      for (let i = 0; i < lay.tabs.length; i++) if (inside(lay.tabs[i]!)) return page(i + 1);
      if (inside(lay.up)) return scroll(-lay.visible);
      if (inside(lay.down)) return scroll(lay.visible);
      return 'none';
    }
    default:
      return 'none';
  }
}
