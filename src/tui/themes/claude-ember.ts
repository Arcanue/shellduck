/** Claude Ember: clay orange and warm cream on charcoal. */

import type { Color, Theme, ThemeTokens } from '../../engine/contracts/index.js';
import { Ansi, hex } from '../../engine/contracts/index.js';
import { ansi16Tokens } from './ansi16.js';

const c = (spec: string): Color => hex(spec);
const CLAY = c('#D97757');

const TOKENS: ThemeTokens = Object.freeze<ThemeTokens>({
  surface: { base: c('#1F1E1D'), raised: c('#2A2826'), sunken: c('#171615'), overlay: c('#33302C'), sidebar: c('#242220'), scrim: c('#0B0A09') },
  text: { primary: c('#F0EEE6'), secondary: c('#CBC5B9'), muted: c('#9A9387'), disabled: c('#5E5850'), onAccent: c('#1A1310'), link: c('#EBA586') },
  accent: { primary: CLAY, secondary: c('#C6A47E') },
  brand: { duckYellow: c('#F2C14E'), pondTeal: c('#3AA99F'), beak: c('#E8833A') },
  status: { success: c('#7DBF7A'), danger: c('#E8705E'), warning: c('#E9A23B'), info: c('#7AAEDF') },
  session: { needsYou: c('#E8833A'), working: c('#7AAEDF'), done: c('#7DBF7A'), idle: c('#9A9387'), error: c('#E8705E') },
  focus: { ring: CLAY, selectionBg: c('#55392B'), selectionFg: c('#FFF8F0'), hoverBg: c('#302C29') },
  border: { subtle: c('#36322E'), normal: c('#4F4842'), strong: c('#7E7569') },
  chip: { keyBg: c('#E8E2D6'), keyFg: c('#1F1E1D'), label: c('#B8B1A5') },
  players: [c('#F2C14E'), c('#3AA99F'), CLAY, c('#9CC86A')],
});

/** Claude Ember. */
export const CLAUDE_EMBER_THEME: Theme = Object.freeze<Theme>({
  id: 'claude-ember',
  name: 'Claude Ember',
  dark: true,
  tokens: TOKENS,
  tokens16: ansi16Tokens({ primary: Ansi.BrightRed, secondary: Ansi.Yellow, players: [Ansi.BrightYellow, Ansi.Cyan, Ansi.BrightRed, Ansi.Green] }),
});
