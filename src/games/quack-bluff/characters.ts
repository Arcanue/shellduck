/**
 * The ducks at the pond table: six original characters, each with a name, a look (plumage colour and
 * a hat) and a playing style, plus their table talk. Every seat gets one (seat order shuffled per
 * match from the seed); the local player's seat is drawn as "You" and a provider's seat by its own
 * name, but the duck's colours stay, so the table always looks the same during a match.
 *
 * Styles change how a bot plays (bot.ts), never the rules:
 * - cautious: calls early, bids only what it can almost see, hardly ever bluffs.
 * - reckless: big jumps, frequent bluffs, calls late.
 * - steady: plays the odds straight down the middle.
 * - sly: bluffs on faces it does not hold to steer the table, and slow-plays a strong hand.
 * - copycat: trusts the table and follows the face the last bidder named.
 * - stubborn: trusts nobody and calls Bluff! early and often.
 *
 * Talk lines are short, original and friendly. Only a bot chooses them (an index in its input), so
 * nothing is ever put in a person's mouth; the step checks the index.
 */

import type { Color } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';

export type Style = 'cautious' | 'reckless' | 'steady' | 'sly' | 'copycat' | 'stubborn';

export const STYLES: readonly Style[] = Object.freeze(['cautious', 'reckless', 'steady', 'sly', 'copycat', 'stubborn']);

/** How a style plays (bot.ts reads these; all chances are 0..1). */
export interface StyleParams {
  /** Calls Bluff! when the current bid's chance is below this. */
  readonly callBelow: number;
  /** Raises honestly only with a bid at least this likely. */
  readonly bidAbove: number;
  /** Chance per turn of a deliberate bluff (a bid it cannot back). */
  readonly bluffRate: number;
  /** Chance of raising by more than the minimum. */
  readonly jump: number;
  /** Preference for the face the last bidder named (copycat). */
  readonly follow: number;
  /** Starting belief that a bidder holds the face they bid (0 none, 1 always). */
  readonly trust: number;
  /** Makes an exact call when its chance is at least this. */
  readonly exactAbove: number;
}

export const STYLE_PARAMS: Readonly<Record<Style, StyleParams>> = Object.freeze({
  cautious: Object.freeze({ callBelow: 0.46, bidAbove: 0.62, bluffRate: 0.04, jump: 0.05, follow: 0.1, trust: 0.45, exactAbove: 0.5 }),
  reckless: Object.freeze({ callBelow: 0.22, bidAbove: 0.3, bluffRate: 0.3, jump: 0.45, follow: 0.1, trust: 0.5, exactAbove: 0.3 }),
  steady: Object.freeze({ callBelow: 0.4, bidAbove: 0.5, bluffRate: 0.1, jump: 0.12, follow: 0.15, trust: 0.5, exactAbove: 0.4 }),
  sly: Object.freeze({ callBelow: 0.36, bidAbove: 0.45, bluffRate: 0.26, jump: 0.15, follow: 0.05, trust: 0.4, exactAbove: 0.36 }),
  copycat: Object.freeze({ callBelow: 0.34, bidAbove: 0.45, bluffRate: 0.1, jump: 0.1, follow: 0.5, trust: 0.75, exactAbove: 0.42 }),
  stubborn: Object.freeze({ callBelow: 0.5, bidAbove: 0.52, bluffRate: 0.08, jump: 0.08, follow: 0.1, trust: 0.25, exactAbove: 0.45 }),
});

/** A duck at the table. */
export interface Character {
  readonly name: string;
  readonly style: Style;
  /** Plumage: the cup and the duck's head. */
  readonly colour: Color;
  /** The hat on its head: three columns (G1) and its ASCII form. */
  readonly hat: string;
  readonly hatAscii: string;
  /** A word for the style shown under the name on wide tables. */
  readonly tag: string;
}

export const CHARACTERS: readonly Character[] = Object.freeze([
  Object.freeze({ name: 'Dotty', style: 'cautious' as const, colour: hex('#5FB7C9'), hat: '╭─╮', hatAscii: '.-.', tag: 'careful' }),
  Object.freeze({ name: 'Flapjack', style: 'reckless' as const, colour: hex('#F08A4B'), hat: '≈≈≈', hatAscii: '~~~', tag: 'reckless' }),
  Object.freeze({ name: 'Reed', style: 'steady' as const, colour: hex('#7CC47F'), hat: '▁▃▁', hatAscii: '_^_', tag: 'steady' }),
  Object.freeze({ name: 'Marbles', style: 'sly' as const, colour: hex('#B48EDB'), hat: '▐█▌', hatAscii: '|#|', tag: 'sly' }),
  Object.freeze({ name: 'Bramble', style: 'copycat' as const, colour: hex('#C9A46B'), hat: '◠◠◠', hatAscii: 'nnn', tag: 'copycat' }),
  Object.freeze({ name: 'Nettle', style: 'stubborn' as const, colour: hex('#E07A9A'), hat: '▀▀▀', hatAscii: '===', tag: 'stubborn' }),
]);

/** What a line is said about. */
export type TalkMoment = 'open' | 'raise' | 'bluff' | 'call' | 'exact' | 'won-call' | 'lost-die' | 'gained' | 'out' | 'match';

/** One line of table talk. */
export interface TalkLine {
  readonly moment: TalkMoment;
  /** The style that says it, or 'any'. */
  readonly style: Style | 'any';
  readonly text: string;
}

/** Every line, indexed by position (inputs carry the index; append only, so recordings stay valid). */
export const TALK: readonly TalkLine[] = Object.freeze(
  (
    [
      ['open', 'any', 'Let us begin.'],
      ['open', 'cautious', 'Nice and easy.'],
      ['open', 'reckless', 'Go big or go home!'],
      ['open', 'sly', 'I have a good feeling...'],
      ['raise', 'any', 'Up we go.'],
      ['raise', 'reckless', 'Higher! Higher!'],
      ['raise', 'steady', 'The numbers say yes.'],
      ['raise', 'copycat', 'Same here, a bit more.'],
      ['raise', 'sly', 'Oh, I believe it.'],
      ['raise', 'cautious', 'Just a nudge.'],
      ['bluff', 'any', 'Trust me.'],
      ['bluff', 'sly', 'Would I lie? Quack.'],
      ['bluff', 'reckless', 'Read it and weep!'],
      ['call', 'any', 'Lift those cups!'],
      ['call', 'stubborn', 'Not a chance.'],
      ['call', 'cautious', 'That is too many.'],
      ['call', 'steady', 'The odds say no.'],
      ['exact', 'any', 'Right on the nose.'],
      ['exact', 'reckless', 'Exactly that many!'],
      ['won-call', 'any', 'Called it!'],
      ['won-call', 'stubborn', 'Told you so.'],
      ['won-call', 'sly', 'Hee hee.'],
      ['lost-die', 'any', 'Oof, my feathers.'],
      ['lost-die', 'reckless', 'Worth it!'],
      ['lost-die', 'cautious', 'I knew it...'],
      ['lost-die', 'copycat', 'I only followed you!'],
      ['gained', 'any', 'Back in business.'],
      ['out', 'any', 'I will just watch.'],
      ['out', 'reckless', 'Glorious while it lasted.'],
      ['match', 'any', 'Good game, everyone!'],
      ['match', 'steady', 'As expected.'],
    ] as const
  ).map(([moment, style, text]) => Object.freeze({ moment, style, text })),
);

/** Indexes of the lines a `style` may say at `moment` (its own first, then the shared ones). */
export function linesFor(style: Style, moment: TalkMoment): number[] {
  const own: number[] = [];
  const any: number[] = [];
  TALK.forEach((l, i) => {
    if (l.moment !== moment) return;
    if (l.style === style) own.push(i);
    else if (l.style === 'any') any.push(i);
  });
  return [...own, ...any];
}
