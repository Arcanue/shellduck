/**
 * StyleProps (token paths, flags) → engine `Style` (packed colours, attribute bits), resolved at
 * paint time against the current theme so a theme switch is one repaint.
 *
 * Inheritance: a box's `fg` and text attributes flow down to the text inside it (like CSS colour
 * and font weight), carried through the paint walk. A child's explicit `false` turns an inherited
 * attribute off. Backgrounds are not inherited: text drawn without `bg` keeps the cell's background,
 * which is the painted panel under it.
 */

import type { Color, Style, ThemeTokens } from '../../engine/contracts/index.js';
import { Attr, UNDERLINE_MASK, UnderlineStyle, underline } from '../../engine/contracts/index.js';
import { resolveColorRef, type ColorRef, type StyleProps } from '../../hub/contracts/index.js';

/** What a paint walk carries down the tree. */
export interface Inherited {
  readonly fg: Color | undefined;
  readonly attrs: number;
}

/** Nothing inherited (the root). */
export const NO_INHERIT: Inherited = Object.freeze({ fg: undefined, attrs: 0 });

const UNDERLINES: Readonly<Record<string, UnderlineStyle>> = {
  single: UnderlineStyle.Single,
  double: UnderlineStyle.Double,
  curly: UnderlineStyle.Curly,
  dotted: UnderlineStyle.Dotted,
  dashed: UnderlineStyle.Dashed,
};

/** The colour a ref names, or undefined (unknown token paths are ignored, never black). */
export function colorOf(ref: ColorRef | undefined, tokens: ThemeTokens): Color | undefined {
  return ref === undefined ? undefined : resolveColorRef(ref, tokens);
}

function flag(attrs: number, bit: number, value: boolean | undefined): number {
  if (value === true) return attrs | bit;
  if (value === false) return attrs & ~bit;
  return attrs;
}

/** Attribute bits after applying `props` over `base`. */
export function attrsOf(props: StyleProps, base: number): number {
  let a = base;
  a = flag(a, Attr.Bold, props.bold);
  a = flag(a, Attr.Dim, props.dim);
  a = flag(a, Attr.Italic, props.italic);
  a = flag(a, Attr.Inverse, props.inverse);
  a = flag(a, Attr.Strike, props.strike);
  const u = props.underline;
  if (u === false) a &= ~UNDERLINE_MASK;
  else if (u === true) a = (a & ~UNDERLINE_MASK) | underline(UnderlineStyle.Single);
  else if (typeof u === 'string') a = (a & ~UNDERLINE_MASK) | underline(UNDERLINES[u] ?? UnderlineStyle.Single);
  return a;
}

/** What `props` pass on to their children. */
export function inheritFrom(props: StyleProps, parent: Inherited, tokens: ThemeTokens): Inherited {
  const fg = colorOf(props.fg, tokens) ?? parent.fg;
  const attrs = attrsOf(props, parent.attrs);
  if (fg === parent.fg && attrs === parent.attrs) return parent;
  return { fg, attrs };
}

/** Only http, https and file links reach the terminal (hub contract `StyleProps.link`). */
export function safeLink(uri: string | undefined): string | undefined {
  if (uri === undefined || uri.length === 0 || uri.length > 2048) return undefined;
  if (!/^(?:https?:\/\/|file:\/\/)/i.test(uri)) return undefined;
  for (let i = 0; i < uri.length; i++) {
    const c = uri.charCodeAt(i);
    if (c < 0x20 || (c >= 0x7f && c < 0xa0)) return undefined;
  }
  return uri;
}

/** A style patch for `restyle` from StyleProps (only the fields given). */
export function restyleOf(props: StyleProps, tokens: ThemeTokens): Style {
  const fg = colorOf(props.fg, tokens);
  const bg = colorOf(props.bg, tokens);
  const hasAttrs = props.bold !== undefined || props.dim !== undefined || props.italic !== undefined || props.inverse !== undefined || props.strike !== undefined || props.underline !== undefined;
  return {
    ...(fg !== undefined ? { fg } : {}),
    ...(bg !== undefined ? { bg } : {}),
    ...(hasAttrs ? { attrs: attrsOf(props, 0) } : {}),
  };
}
