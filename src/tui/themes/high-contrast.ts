/** High contrast: white on black, saturated accents, every state visible without hue alone. */

import type { Color, Theme, ThemeTokens } from '../../engine/contracts/index.js';
import { Ansi, ansi, hex } from '../../engine/contracts/index.js';
import { ansi16Tokens } from './ansi16.js';

const c = (spec: string): Color => hex(spec);
const BLACK = c('#000000');
const WHITE = c('#FFFFFF');
const YELLOW = c('#FFE500');

const TOKENS: ThemeTokens = Object.freeze<ThemeTokens>({
  surface: { base: BLACK, raised: BLACK, sunken: BLACK, overlay: c('#0A0A0A'), sidebar: BLACK, scrim: BLACK },
  text: { primary: WHITE, secondary: WHITE, muted: c('#D0D0D0'), disabled: c('#9A9A9A'), onAccent: BLACK, link: c('#66CCFF') },
  accent: { primary: YELLOW, secondary: c('#00E5FF') },
  brand: { duckYellow: YELLOW, pondTeal: c('#00E5FF'), beak: c('#FF9F1A') },
  status: { success: c('#3DFF6E'), danger: c('#FF6B6B'), warning: YELLOW, info: c('#66CCFF') },
  session: { needsYou: c('#FF9F1A'), working: c('#66CCFF'), done: c('#3DFF6E'), idle: c('#D0D0D0'), error: c('#FF6B6B') },
  focus: { ring: YELLOW, selectionBg: WHITE, selectionFg: BLACK, hoverBg: c('#262626') },
  border: { subtle: c('#8C8C8C'), normal: c('#C8C8C8'), strong: WHITE },
  chip: { keyBg: WHITE, keyFg: BLACK, label: WHITE },
  players: [YELLOW, c('#00E5FF'), c('#FF66CC'), c('#3DFF6E')],
});

const base16 = ansi16Tokens({ primary: Ansi.BrightYellow, secondary: Ansi.BrightCyan });

/** High contrast (its 16-colour variant pins black and bright white instead of the terminal defaults). */
export const HIGH_CONTRAST_THEME: Theme = Object.freeze<Theme>({
  id: 'high-contrast',
  name: 'High Contrast',
  dark: true,
  tokens: TOKENS,
  tokens16: Object.freeze<ThemeTokens>({
    ...base16,
    surface: { base: ansi(Ansi.Black), raised: ansi(Ansi.Black), sunken: ansi(Ansi.Black), overlay: ansi(Ansi.Black), sidebar: ansi(Ansi.Black), scrim: ansi(Ansi.Black) },
    text: { ...base16.text, primary: ansi(Ansi.BrightWhite), secondary: ansi(Ansi.BrightWhite), muted: ansi(Ansi.White), onAccent: ansi(Ansi.Black) },
    focus: { ring: ansi(Ansi.BrightYellow), selectionBg: ansi(Ansi.BrightWhite), selectionFg: ansi(Ansi.Black), hoverBg: ansi(Ansi.BrightBlack) },
    border: { subtle: ansi(Ansi.White), normal: ansi(Ansi.White), strong: ansi(Ansi.BrightWhite) },
    chip: { keyBg: ansi(Ansi.BrightWhite), keyFg: ansi(Ansi.Black), label: ansi(Ansi.BrightWhite) },
  }),
});
