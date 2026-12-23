/**
 * The level-up banner: the duck beside its new level, on a card that drops in at the top of a hub
 * screen. It takes no focus and no key; a click closes it, and it leaves by itself.
 */

import { useEffect, type ReactElement } from 'react';

import { h, useGlyphTier, useTheme, useUiSize } from '../../../tui/index.js';
import { beat, drawSprite, spriteWidth, type Sprite } from '../../../tui/pixel/index.js';
import { lookOf, type DuckView } from '../duck.js';
import { bigDuckPalette, dressedDuck, type DuckLook, type DuckPose } from '../scene/ducks.js';
import { BANNER_DROP_MS, BANNER_ROWS, BannerCard } from './card.js';
import { isRoomy } from './sizes.js';

/** How long it stays without a click. */
export const LEVEL_UP_BANNER_MS = 5_000;

/** The duck flaps this long after the drop. */
const FLAP_MS = 900;

/** Columns of the whole duck, and of its head alone. */
const ART = 33;
const BUST = 19;

/** The head and neck of a duck, and as much of its hat as the banner has rows for. */
function bust(look: DuckLook, pose: DuckPose): Sprite {
  const bare = dressedDuck({ stage: look.stage });
  const { sprite, left, rise } = dressedDuck(look, pose);
  const over = Math.min(rise, 4);
  // Two columns behind the head: a brim reaches there.
  const from = left + bare.sprite[3 + bare.rise]!.search(/C/) - (look.wear?.head !== undefined ? 2 : 0);
  return sprite.slice(rise - over, rise - over + Math.min(12, 9 + over)).map((r) => r.slice(from));
}

type LevelUp = NonNullable<DuckView['levelUp']>;

/** What the banner says. */
export function levelUpText(name: string, levelUp: LevelUp): { readonly title: string; readonly line: string } {
  return { title: `${name} is level ${levelUp.level}`, line: levelUp.stage !== undefined ? `Now a ${levelUp.stage}` : 'Level up' };
}

export interface LevelUpBannerProps {
  readonly name: string;
  readonly levelUp: LevelUp;
  /** What the duck looks like. */
  readonly look: Pick<DuckView, 'stageId' | 'breed' | 'wear'>;
  /** It came on screen (the host plays the level-up cue). */
  readonly onShown: () => void;
  /** It was clicked, or its time is up. */
  readonly onDone: () => void;
}

export function LevelUpBanner(props: LevelUpBannerProps): ReactElement {
  const theme = useTheme();
  const tier = useGlyphTier();
  const { onShown, onDone, levelUp } = props;
  useEffect(() => {
    onShown();
    const timer = setTimeout(onDone, LEVEL_UP_BANNER_MS);
    return () => clearTimeout(timer);
    // One banner per level: a re-render with new callbacks neither replays the cue nor restarts the clock.
  }, [levelUp.level]);
  const stage = levelUp.stageId ?? props.look.stageId;
  const look: DuckLook = { ...lookOf(props.look), stage };
  const words = levelUpText(props.name, levelUp);
  // The whole duck where there is room; else it looks up over the card's bottom edge.
  const whole = isRoomy(useUiSize());
  const tall = dressedDuck(look).sprite.length;
  const rows = whole ? 12 + Math.max(0, Math.ceil((tall - 20) / 2)) : BANNER_ROWS;
  const feet = 2 * rows - 4;
  return h(BannerCard, {
    id: `level:${levelUp.level}`,
    title: words.title,
    line: words.line,
    edge: theme.accent.primary,
    art: whole ? ART : BUST,
    rows,
    showMs: BANNER_DROP_MS + FLAP_MS,
    draw: (p, t) => {
      const k = beat(t, BANNER_DROP_MS, FLAP_MS);
      const up = k < 1 && Math.floor(k * 6) % 2 === 0;
      const duck = whole ? dressedDuck(look, up ? 'flap' : 'idle').sprite : bust(look, up ? 'quack' : 'idle');
      drawSprite(p, duck, bigDuckPalette(theme, look), Math.round(((whole ? ART : BUST) + 1 - spriteWidth(duck)) / 2), feet - duck.length);
    },
    sign: tier >= 1 ? '★' : '*',
    signColor: 'accent.primary',
    onPress: onDone,
  });
}
