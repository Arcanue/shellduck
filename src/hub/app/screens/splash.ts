/** The opening: the name rises over the pond while the duck swims in. A second and a half, any key skips. */

import type { ReactElement } from 'react';

import { Mod, type KeyEvent } from '../../../engine/contracts/index.js';
import { Box, Column, h, usePictures, useTheme, type DrawPicture } from '../../../tui/index.js';
import { easeOut } from '../../../tui/pixel/index.js';
import { lookOf, useDuck } from '../duck.js';
import { drawDuck } from '../scene/ducks.js';
import { drawRipple } from '../scene/pond.js';
import { useHubUi } from '../ui/context.js';
import { BigText, PondBackdrop, usePondPalette } from '../ui/kit.js';
import { useAfter, useSequence } from '../ui/motion.js';

/** How long the opening stays. */
export const SPLASH_MS = 1_700;

export function SplashScreen(props: { readonly onDone: () => void }): ReactElement {
  const { size, duck: port } = useHubUi();
  const theme = useTheme();
  const pond = usePondPalette();
  const duck = useDuck(port);
  const pictures = usePictures();
  const t = useSequence('splash', SPLASH_MS);
  useAfter(pictures ? SPLASH_MS : 0, props.onDone);
  // The key that skips it does nothing else: the screen behind must not get it too.
  const onKey = (ev: KeyEvent): boolean => {
    if (ev.action === 'press') props.onDone();
    return !((ev.mods & Mod.Ctrl) !== 0 && ev.key === 'c');
  };
  const over: DrawPicture = (p) => {
    const k = easeOut(t / (SPLASH_MS * 0.85));
    const x = -20 + (p.width / 2 + 20) * k;
    const y = Math.round(p.height * 0.78);
    drawRipple(p, pond, x - 8, y, (t % 700) / 700, 18);
    if (duck.hatched) drawDuck(p, theme, { ...lookOf(duck), x, y, swim: true, pose: t > 1150 && t < 1450 ? 'quack' : 'idle' });
  };
  const rows = size.height >= 36 ? 9 : 5;
  return h(
    Column,
    {
      flexGrow: 1,
      overflow: 'hidden',
      focusable: true,
      autoFocus: true,
      focusId: 'splash',
      focusStyle: {},
      focusScope: true,
      onKey,
      onAction: () => {
        props.onDone();
        return true;
      },
      onClick: () => props.onDone(),
    },
    h(PondBackdrop, { horizon: 0.52, over, rev: t }),
    h(Box, { position: 'absolute', left: 0, right: 0, top: Math.max(1, Math.round(size.height * 0.2)), justifyContent: 'center' }, h(BigText, { text: 'Ducky Games', width: size.width - 4, rows, color: 'accent.primary', enter: Math.min(1, t / 900), maxScale: size.width >= 150 && size.height >= 36 ? 2 : 1 })),
  );
}
