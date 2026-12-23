/** R36S Dark: the handheld's charcoal shell with its red, blue, green and yellow face buttons. */

import type { Color, Theme, ThemeTokens } from '../../engine/contracts/index.js';
import { Ansi, hex } from '../../engine/contracts/index.js';
import { ansi16Tokens } from './ansi16.js';

const c = (spec: string): Color => hex(spec);
const RED = c('#E5484D');
const BLUE = c('#4C8DFF');
const GREEN = c('#46C46E');
const YELLOW = c('#F0B429');

const TOKENS: ThemeTokens = Object.freeze<ThemeTokens>({
  surface: { base: c('#121214'), raised: c('#1C1C20'), sunken: c('#0C0C0E'), overlay: c('#26262B'), sidebar: c('#17171A'), scrim: c('#050506') },
  text: { primary: c('#E8E8EC'), secondary: c('#B3B3BC'), muted: c('#85858F'), disabled: c('#4D4D55'), onAccent: c('#121214'), link: c('#8DB8FF') },
  accent: { primary: RED, secondary: BLUE },
  brand: { duckYellow: c('#F6C744'), pondTeal: c('#2BB3A6'), beak: c('#F28C28') },
  status: { success: GREEN, danger: RED, warning: YELLOW, info: BLUE },
  session: { needsYou: c('#F28C28'), working: BLUE, done: GREEN, idle: c('#85858F'), error: RED },
  focus: { ring: YELLOW, selectionBg: c('#2E3550'), selectionFg: c('#FFFFFF'), hoverBg: c('#222228') },
  border: { subtle: c('#26262B'), normal: c('#3A3A42'), strong: c('#63636E') },
  chip: { keyBg: c('#DADAE0'), keyFg: c('#121214'), label: c('#A0A0AA') },
  players: [RED, BLUE, GREEN, YELLOW],
});

/** R36S Dark. */
export const R36S_DARK_THEME: Theme = Object.freeze<Theme>({
  id: 'r36s-dark',
  name: 'R36S Dark',
  dark: true,
  tokens: TOKENS,
  tokens16: ansi16Tokens({ primary: Ansi.BrightRed, secondary: Ansi.BrightBlue, players: [Ansi.BrightRed, Ansi.BrightBlue, Ansi.Green, Ansi.BrightYellow] }),
});
