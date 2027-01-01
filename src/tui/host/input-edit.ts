/**
 * 'sudocade-input' editing: a one-line field over a controlled `value`. The host keeps the cursor (in
 * grapheme clusters) and the horizontal scroll on the node; edits produce a new value that goes out
 * through `onChange`. Pastes and typed text are cleaned: control characters are dropped and line
 * breaks and tabs become spaces, so nothing pasted can reach the terminal as a control sequence.
 */

import type { GlyphMeasure, GlyphTier, KeyEvent } from '../../engine/contracts/index.js';
import { COMMAND_MODS, Mod, keyText, pickGlyph } from '../../engine/contracts/index.js';
import type { InputProps } from '../../hub/contracts/index.js';
import { propsOf, type UiNode } from './node.js';

/** The masking glyph for secret fields ('•' is ambiguous-width, so G0 uses '*'). */
const SECRET = Object.freeze({ g0: '*', g1: '•' });

/** What the painter draws for a field. */
export interface InputViewModel {
  readonly text: string;
  readonly placeholder: boolean;
  /** Columns scrolled off the left. */
  readonly scroll: number;
  /** The cursor's column inside `text`. */
  readonly cursorColumn: number;
}

function graphemesOf(measure: GlyphMeasure, text: string): string[] {
  return [...measure.graphemes(text)];
}

/** The cursor index (in graphemes) clamped to the value. -1 on the node means "at the end". */
export function cursorOf(node: UiNode, count: number): number {
  return node.cursor < 0 || node.cursor > count ? count : node.cursor;
}

/** Text, scroll and cursor column for painting; keeps the cursor inside the field. */
export function inputView(node: UiNode, measure: GlyphMeasure, tier: GlyphTier, focused: boolean): InputViewModel {
  const props = propsOf<InputProps>(node);
  const value = typeof props.value === 'string' ? props.value : '';
  if (value === '' && props.placeholder !== undefined && props.placeholder !== '') {
    node.inputScroll = 0;
    return { text: props.placeholder, placeholder: true, scroll: 0, cursorColumn: 0 };
  }
  const parts = graphemesOf(measure, value);
  const mask = props.secret === true ? pickGlyph(SECRET, tier) : undefined;
  const cursor = cursorOf(node, parts.length);
  let column = 0;
  let text = '';
  for (let i = 0; i < parts.length; i++) {
    const g = mask ?? parts[i]!;
    if (i < cursor) column += measure.width(g);
    text += g;
  }
  const width = Math.max(1, node.width);
  let scroll = node.inputScroll;
  if (!focused) scroll = 0;
  if (column < scroll) scroll = column;
  if (column - scroll > width - 1) scroll = column - width + 1;
  node.inputScroll = Math.max(0, scroll);
  return { text, placeholder: false, scroll: node.inputScroll, cursorColumn: column };
}

/** Drops controls; line breaks and tabs become spaces. */
export function cleanInputText(text: string): string {
  let out = '';
  for (const ch of text.replace(/\r\n/g, '\n')) {
    const c = ch.codePointAt(0)!;
    if (c === 0x0a || c === 0x0d || c === 0x09) out += ' ';
    else if (c < 0x20 || (c >= 0x7f && c < 0xa0)) continue;
    else if (c === 0x200b || c === 0x2028 || c === 0x2029 || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) continue;
    else out += ch;
  }
  return out;
}

/** The result of an edit. */
export interface EditResult {
  readonly handled: boolean;
  /** The new value, when the edit changed it. */
  readonly value?: string;
}

const NOT_HANDLED: EditResult = Object.freeze({ handled: false });
const HANDLED: EditResult = Object.freeze({ handled: true });

/** Inserts `text` at the cursor (respecting `maxLength` in graphemes). */
export function insertText(node: UiNode, measure: GlyphMeasure, text: string): EditResult {
  const props = propsOf<InputProps>(node);
  const clean = cleanInputText(text);
  if (clean === '') return HANDLED;
  const parts = graphemesOf(measure, props.value ?? '');
  const cursor = cursorOf(node, parts.length);
  let add = graphemesOf(measure, clean);
  if (props.maxLength !== undefined) add = add.slice(0, Math.max(0, props.maxLength - parts.length));
  if (add.length === 0) return HANDLED;
  parts.splice(cursor, 0, ...add);
  node.cursor = cursor + add.length;
  return { handled: true, value: parts.join('') };
}

function isWordChar(g: string): boolean {
  return /[\p{L}\p{N}_]/u.test(g);
}

/** Applies one key to the field. Unhandled keys go on to the keymap chain ('text' context). */
export function editInput(node: UiNode, measure: GlyphMeasure, ev: KeyEvent): EditResult {
  if (ev.action === 'release') return NOT_HANDLED;
  const props = propsOf<InputProps>(node);
  const value = props.value ?? '';
  const parts = graphemesOf(measure, value);
  const cursor = cursorOf(node, parts.length);
  const mods = ev.mods & (Mod.Shift | COMMAND_MODS);
  const ctrl = mods === Mod.Ctrl;
  const move = (to: number): EditResult => {
    node.cursor = Math.max(0, Math.min(parts.length, to));
    return HANDLED;
  };
  const remove = (from: number, to: number): EditResult => {
    if (from >= to) return HANDLED;
    parts.splice(from, to - from);
    node.cursor = from;
    return { handled: true, value: parts.join('') };
  };
  const wordStart = (): number => {
    let i = cursor;
    while (i > 0 && !isWordChar(parts[i - 1]!)) i--;
    while (i > 0 && isWordChar(parts[i - 1]!)) i--;
    return i;
  };
  const wordEnd = (): number => {
    let i = cursor;
    while (i < parts.length && !isWordChar(parts[i]!)) i++;
    while (i < parts.length && isWordChar(parts[i]!)) i++;
    return i;
  };
  switch (ev.key) {
    case 'left':
      return mods === 0 ? move(cursor - 1) : ctrl || mods === Mod.Alt ? move(wordStart()) : NOT_HANDLED;
    case 'right':
      return mods === 0 ? move(cursor + 1) : ctrl || mods === Mod.Alt ? move(wordEnd()) : NOT_HANDLED;
    case 'home':
      return mods === 0 ? move(0) : NOT_HANDLED;
    case 'end':
      return mods === 0 ? move(parts.length) : NOT_HANDLED;
    case 'backspace':
      if (mods === 0 || mods === Mod.Shift) return remove(cursor - 1 < 0 ? 0 : cursor - 1, cursor);
      if (ctrl || mods === Mod.Alt) return remove(wordStart(), cursor);
      return NOT_HANDLED;
    case 'delete':
      return mods === 0 ? remove(cursor, Math.min(parts.length, cursor + 1)) : NOT_HANDLED;
    default:
      break;
  }
  if (ctrl) {
    switch (ev.key) {
      case 'a':
        return move(0);
      case 'e':
        return move(parts.length);
      case 'b':
        return move(cursor - 1);
      case 'f':
        return move(cursor + 1);
      case 'u':
        return remove(0, cursor);
      case 'w':
        return remove(wordStart(), cursor);
      case 'd':
        return remove(cursor, Math.min(parts.length, cursor + 1));
      default:
        return NOT_HANDLED;
    }
  }
  const text = keyText(ev);
  if (text === undefined || text === '' || ev.key === 'enter' || ev.key === 'tab' || ev.key === 'escape') return NOT_HANDLED;
  return insertText(node, measure, text);
}
