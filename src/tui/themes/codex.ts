/** Codex: near-black monochrome with a single green accent. */

import type { Color, Theme, ThemeTokens } from '../../engine/contracts/index.js';
import { Ansi, hex } from '../../engine/contracts/index.js';
import { ansi16Tokens } from './ansi16.js';

const c = (spec: string): Color => hex(spec);
const GREEN = c('#10A37F');

const TOKENS: ThemeTokens = Object.freeze<ThemeTokens>({
  surface: { base: c('#0D0D0D'), raised: c('#171717'), sunken: c('#080808'), overlay: c('#212121'), sidebar: c('#121212'), scrim: c('#000000') },
  text: { primary: c('#ECECEC'), secondary: c('#B4B4B4'), muted: c('#8A8A8A'), disabled: c('#555555'), onAccent: c('#04140F'), link: c('#7AB7FF') },
  accent: { primary: GREEN, secondary: c('#A0A0B4') },
  brand: { duckYellow: c('#F6C744'), pondTeal: c('#2BB3A6'), beak: c('#F28C28') },
  status: { success: c('#19C37D'), danger: c('#EF4444'), warning: c('#F5A524'), info: c('#5AA9FF') },
  session: { needsYou: c('#F5A524'), working: c('#5AA9FF'), done: c('#19C37D'), idle: c('#8A8A8A'), error: c('#EF4444') },
  focus: { ring: c('#19C37D'), selectionBg: c('#1F3D34'), selectionFg: c('#FFFFFF'), hoverBg: c('#1C1C1C') },
  border: { subtle: c('#262626'), normal: c('#3A3A3A'), strong: c('#6B6B6B') },
  chip: { keyBg: c('#E5E5E5'), keyFg: c('#0D0D0D'), label: c('#A3A3A3') },
  players: [c('#F6C744'), c('#2BB3A6'), c('#E0679A'), c('#19C37D')],
});

/** Codex. */
export const CODEX_THEME: Theme = Object.freeze<Theme>({
  id: 'codex',
  name: 'Codex',
  dark: true,
  tokens: TOKENS,
  tokens16: ansi16Tokens({ primary: Ansi.Green, secondary: Ansi.White }),
});
