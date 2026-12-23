/**
 * A bench for the render tests: views of every tier, and a gallery of states that between them show
 * every screen and every thing a fight can put on it. Tests only; nothing in the game imports it.
 */

import type { RootSurface, SurfaceCaps, ThemeTokens } from '../../engine/contracts/index.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { Phase } from './data.js';
import { Cmd, packInput, type BrawlInput } from './module-keymap.js';
import { Screen, brawlBot, initBrawl, restoreBrawl, snapshotBrawl, stepBrawl, type BrawlState } from './module-state.js';
import { Banner } from './state.js';
import type { BrawlRenderCtx } from './surface-render.js';

/** The game's view in a 76 × 22, 80 × 24, 120 × 40 and 200 × 60 window (the host keeps a strip and a row). */
export const VIEW_SIZES: readonly (readonly [number, number])[] = Object.freeze([
  [73, 21],
  [77, 23],
  [117, 39],
  [197, 59],
  [57, 19],
  [56, 18],
] as const);

/** What a terminal can show, from the best to the least. */
export const TIERS: Readonly<Record<'full' | 'c256' | 'cells' | 'mono' | 'ascii', SurfaceCaps>> = Object.freeze({
  full: { glyphTier: 2, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor' },
  c256: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: '256' },
  /** Colour, and no half blocks: a pixel is a whole cell. */
  cells: { glyphTier: 1, pixelModes: ['cell'], colorDepth: '16' },
  mono: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'mono' },
  /** No colour and no block glyphs. */
  ascii: { glyphTier: 0, pixelModes: ['cell'], colorDepth: 'mono' },
});

export function makeView(width: number, height: number, caps: SurfaceCaps = TIERS.full): RootSurface {
  return createSurface({ size: { width, height }, caps, measure: defaultMeasure });
}

export function drawCtx(over: Partial<BrawlRenderCtx> = {}, theme: ThemeTokens = TEST_THEME): BrawlRenderCtx {
  return { timeMs: 0, theme, reducedMotion: false, mode: 'vs-ai', player: 0, quitKey: 'end', ...over };
}

export const cmd = (c: number, arg = 0): BrawlInput => packInput(0, 0, c, arg);

/** One step with seat 0's input and seat 1's. */
export function stepWith(s: BrawlState, in0: BrawlInput = 0, in1: BrawlInput = 0): void {
  stepBrawl(s, [
    { player: 0, input: in0 },
    { player: 1, input: in1 },
  ]);
}

/** A copy of a state that shares nothing with it. */
export function copyOf(s: BrawlState): BrawlState {
  return restoreBrawl(snapshotBrawl(s));
}

/** A game whose seat 0 has said what its terminal can do. */
export function opened(options: Record<string, string> = {}, release = true): BrawlState {
  const s = initBrawl(11, { options });
  stepWith(s, cmd(Cmd.CAPS, (release ? 1 : 0) | 2));
  return s;
}

export interface Shown {
  readonly name: string;
  readonly state: BrawlState;
  readonly attract: boolean;
}

/**
 * A match with a Hard bot's hands in both seats, and a copy of the state at each moment `wanted`
 * names (the first step at which its test holds).
 */
function moments(options: Record<string, string>, wanted: Readonly<Record<string, (s: BrawlState) => boolean>>): Record<string, BrawlState> {
  const s = opened({ start: 'fight', level: 'hard', ...options });
  (s.fight.level as unknown as number[])[0] = 2;
  const found: Record<string, BrawlState> = {};
  const names = Object.keys(wanted);
  for (let i = 0; i < 40_000 && Object.keys(found).length < names.length; i++) {
    for (const name of names) if (found[name] === undefined && wanted[name]!(s)) found[name] = copyOf(s);
    stepWith(s, brawlBot(s, 0), brawlBot(s, 1));
  }
  for (const name of names) if (found[name] === undefined) throw new Error(`the match never showed: ${name}`);
  return found;
}

let made: readonly Shown[] | undefined;

/** Every screen, and a fight at each of its moments. Built once. */
export function gallery(): readonly Shown[] {
  if (made !== undefined) return made;
  const out: Shown[] = [];
  const add = (name: string, state: BrawlState, attract = false): void => void out.push({ name, state, attract });

  add('menu', opened());
  const noRelease = opened({}, false);
  stepWith(noRelease, cmd(Cmd.NAV, 1));
  add('menu, taps', noRelease);
  add('select', opened({ start: 'select', fighter: 'zip', foe: 'mandy', stage: 'mill-roof', level: 'hard' }));

  const a = moments(
    { fighter: 'quill', foe: 'mandy', stage: 'mill-roof' },
    {
      intro: (s) => s.fight.phase === Phase.INTRO && s.fight.phaseT === 20,
      'fight call': (s) => s.fight.phase === Phase.INTRO && s.fight.phaseT === 60,
      banner: (s) => s.fight.banner !== Banner.NONE && s.fight.bannerT === 6,
      shot: (s) => s.fight.shot[0].live === 1 || s.fight.shot[1].live === 1,
      combo: (s) => s.fight.p[0].combo >= 2 || s.fight.p[1].combo >= 2,
      'in the air': (s) => s.fight.p[0].y > 8 * 256 || s.fight.p[1].y > 8 * 256,
      ko: (s) => s.fight.phase === Phase.KO && s.fight.phaseT === 30,
      'match end': (s) => s.fight.phase === Phase.MATCH_END && s.fight.phaseT === 30,
      result: (s) => s.screen === Screen.RESULT,
    },
  );
  for (const [name, state] of Object.entries(a)) add(name, state);
  const b = moments(
    { fighter: 'bruna', foe: 'zip', stage: 'pond-dock' },
    {
      'second pair': (s) => s.fight.phase === Phase.FIGHT && s.fight.frame === 400,
      'second pair, low health': (s) => s.fight.phase === Phase.FIGHT && (s.fight.p[0].hp < 250 || s.fight.p[1].hp < 250),
    },
  );
  for (const [name, state] of Object.entries(b)) add(name, state);
  const mirror = moments({ fighter: 'mandy', foe: 'mandy' }, { mirror: (s) => s.fight.phase === Phase.FIGHT && s.fight.frame === 300 });
  add('mirror match', mirror['mirror']!);

  const paused = copyOf(a['banner']!);
  stepWith(paused, cmd(Cmd.PAUSE));
  add('paused', paused);
  const help = copyOf(a['shot']!);
  stepWith(help, cmd(Cmd.HELP));
  add('help, hold', help);
  const helpTaps = opened({ start: 'fight' }, false);
  stepWith(helpTaps, cmd(Cmd.HELP));
  add('help, taps', helpTaps);
  const menuHelp = opened({ start: 'select' });
  stepWith(menuHelp, cmd(Cmd.HELP));
  add('help over select', menuHelp);

  const attract = initBrawl(0xb0a0, { mode: 'attract' });
  for (let i = 0; i < 130; i++) stepWith(attract, brawlBot(attract, 0), brawlBot(attract, 1));
  add('attract', attract, true);

  made = Object.freeze(out);
  return made;
}

/** The gallery entry called `name`. */
export function shown(name: string): BrawlState {
  const found = gallery().find((g) => g.name === name);
  if (found === undefined) throw new Error(`no such state in the gallery: ${name}`);
  return found.state;
}
