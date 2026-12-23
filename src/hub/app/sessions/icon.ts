/**
 * The session state icon (▲ ● ◆ ○ ✕ ·) in its state colour, with the contract's glyphs so every place
 * that shows a session agrees.
 */

import type { ReactElement } from 'react';

import { pickGlyph } from '../../../engine/contracts/index.js';
import { SESSION_STATE_GLYPHS, needsYou, type SessionState } from '../../contracts/index.js';
import { Text, h, useGlyphTier } from '../../../tui/index.js';
import { stateToken } from '../format.js';

export interface SessionIconProps {
  readonly state: SessionState;
  /** A done session the user has not looked at yet: bold. */
  readonly unseen?: boolean;
  /** Dim (a pulse phase, or a hidden session). */
  readonly dim?: boolean;
}

/** One state glyph. */
export function SessionIcon(props: SessionIconProps): ReactElement {
  const tier = useGlyphTier();
  const glyph = pickGlyph(SESSION_STATE_GLYPHS[props.state], tier);
  const strong = needsYou(props.state) || props.state === 'error' || props.unseen === true;
  // keepFg: the state colour survives a selected row (as far as it reads on the selection).
  return h(Text, { fg: stateToken(props.state), keepFg: true, bold: strong, dim: props.dim === true, wrap: 'clip' }, glyph);
}
