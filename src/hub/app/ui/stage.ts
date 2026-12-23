/**
 * A screen with something in the middle of the water: a title over it, what to do under it. The
 * onboarding and the duck's own pages are stages.
 */

import type { ReactElement, ReactNode } from 'react';

import { Box, Column, Text, h, useTheme, type DrawPicture } from '../../../tui/index.js';
import { drawDuck, duckHeight, idlePose, lookKey, type DuckLook, type DuckPose } from '../scene/ducks.js';
import { drawRipple } from '../scene/pond.js';
import { useHubUi } from './context.js';
import { BigText, HintRow, PondBackdrop, usePondPalette, type Hint } from './kit.js';
import { useSequence } from './motion.js';

export interface StageFrameProps {
  readonly title: string;
  readonly line?: string;
  readonly backdrop: ReactNode;
  readonly hints: readonly Hint[];
  /** The duck on it: the words leave room for its hat. */
  readonly look?: DuckLook;
  /** Between the controls and the keys: the position dots. */
  readonly foot?: ReactNode;
  /** What can be done, under the picture (at most 5 rows). */
  readonly children?: ReactNode;
}

/** Rows below the picture: the controls (5), the foot (2), the keys. */
const FOOT = 8;

export function StageFrame(props: StageFrameProps): ReactElement {
  const { size } = useHubUi();
  const { big, top, rows } = stageTitle(size.width, size.height, props.look);
  return h(
    Column,
    { flexGrow: 1, overflow: 'hidden' },
    props.backdrop,
    h(Box, { height: Math.max(0, top), flexShrink: 0 }),
    h(
      Column,
      { alignItems: 'center', flexShrink: 0 },
      // Wider letters would run into the sun; a long title is drawn one size smaller.
      h(BigText, { text: props.title, width: Math.floor(size.width * (big ? 0.7 : 0.78)), rows, maxScale: big ? 2 : 1 }),
      props.line !== undefined ? h(Text, { fg: 'text.secondary', align: 'center', wrap: 'truncate' }, props.line) : null,
    ),
    h(Box, { flexGrow: 1 }),
    h(Column, { height: 5, flexShrink: 0, alignItems: 'center', justifyContent: 'flex-end', rowGap: 1 }, props.children),
    h(Box, { height: 2, flexShrink: 0, justifyContent: 'center', alignItems: 'center' }, props.foot),
    h(HintRow, { hints: props.hints }),
  );
}

/** The tallest duck (a legend), in pixels at scale 1. */
const TALLEST = 20;

/** The title: `rows` of letters from row `top`, the line of text right under them; `words`: the rows it all takes from the top of the window. */
export interface StageTitle {
  readonly big: boolean;
  readonly top: number;
  readonly rows: number;
  readonly words: number;
}

/** The picture: its middle, the row things rest on (pixels), and how large the duck is. */
export interface StagePoint {
  readonly x: number;
  readonly floor: number;
  readonly scale: number;
}

/**
 * Where a stage has its title and its picture. The duck is drawn twice as large where the tallest one
 * still fits under the title. For a hat it moves down as far as the controls allow; only where that is
 * not enough is the title one line of text, and only then is the duck smaller.
 */
function stageLayout(width: number, height: number, look?: DuckLook): StageTitle & StagePoint {
  const big = height >= 43 && width >= 120;
  const top = big ? 3 : 1;
  // In a short window the duck reaches up to where the letters would be: the title is one line of text.
  const rows = big ? 8 : height >= 24 ? 4 : 1;
  const above = height >= 43 ? 3 : height >= 25 ? 1 : height >= 22 ? 0 : -1;
  const rest = (height - FOOT - above) * 2;
  // Controls of one row leave two rows free above them.
  const lowest = Math.max(rest, (height - FOOT + (height >= 26 && width >= 92 ? 0 : 2)) * 2);
  const full = rest - (top + rows + 1) * 2 >= TALLEST * 2 && width >= 100 ? 2 : 1;
  const need = look === undefined ? 0 : duckHeight(look);
  const x = Math.round(width / 2);
  for (const scale of full === 2 ? [2, 1] : [1]) {
    for (const r of rows > 1 ? [rows, 1] : [1]) {
      const words = top + r + 1;
      const floor = Math.max(rest, words * 2 + need * scale);
      if (floor <= lowest) return { big: big && r > 1, top, rows: r, words, x, floor, scale };
    }
  }
  return { big: false, top, rows: 1, words: top + 2, x, floor: lowest, scale: 1 };
}

/** Where the title stands on a stage with this duck. */
export function stageTitle(width: number, height: number, look?: DuckLook): StageTitle {
  const { big, top, rows, words } = stageLayout(width, height, look);
  return { big, top, rows, words };
}

/** Where the picture stands on a stage with this duck. */
export function stagePoint(width: number, height: number, look?: DuckLook): StagePoint {
  const { x, floor, scale } = stageLayout(width, height, look);
  return { x, floor, scale };
}

export interface DuckBackdropProps {
  readonly look: DuckLook;
  readonly pose?: DuckPose;
  /** Changes when `extra` draws something else. */
  readonly rev?: string | number;
  readonly fps?: number;
  /** Drawn over the duck. */
  readonly extra?: DrawPicture;
}

/** The duck on the water in the middle of the screen; it hops when it changes. */
export function DuckBackdrop(props: DuckBackdropProps): ReactElement {
  const ui = useHubUi();
  const theme = useTheme();
  const pond = usePondPalette();
  const { look } = props;
  const key = lookKey(look);
  const hop = useSequence(key, 360);
  const { width, height } = ui.size;
  const s = stagePoint(width, height, look);
  const over: DrawPicture = (p, ctx) => {
    const jump = hop < 360 ? Math.sin((hop / 360) * Math.PI) * 4 : 0;
    drawRipple(p, pond, s.x, s.floor - 1, (ctx.t % 2800) / 2800, 26 * s.scale);
    drawDuck(p, theme, { ...look, x: s.x, y: s.floor - Math.round(jump) + (jump === 0 && Math.sin(ctx.t / 900) > 0.6 ? 1 : 0), scale: s.scale, swim: jump === 0, pose: props.pose ?? (ctx.reducedMotion ? 'idle' : idlePose(ctx.t)) });
    props.extra?.(p, ctx);
  };
  return h(PondBackdrop, { horizon: 0.5, over, fps: props.fps ?? 8, rev: `${key}/${hop}/${props.pose ?? ''}/${props.rev ?? ''}` });
}
