/**
 * Table talk: what the opponent says to you while you play (docs/architecture/engine.md, "Table talk").
 *
 * The game says what happened (`GameModule.talk`), the host picks the words and times them
 * (engine/app/talk.ts), and the game draws them where its layout has room (`RenderCtx.talk`,
 * engine/util/talk-bubble.ts). It is decoration: it is worked out from the state, changes nothing in
 * it, and no move ever waits for it.
 */

import type { Rect } from './geometry.js';

/** A duck's life stages (docs/research/04 §6.3). */
export type DuckStageId = 'egg' | 'duckling' | 'fledgling' | 'grown' | 'seasoned' | 'legend';

/** Where a duck wears something. */
export type WearSlot = 'head' | 'eyes' | 'neck' | 'body';

/** What a duck wears: an item id of the shop for each place. An id this build does not know is not drawn. */
export type DuckWear = Readonly<Partial<Record<WearSlot, string>>>;

/** The duck a person plays as: their picture at the table. */
export interface DuckFace {
  readonly stage: DuckStageId;
  readonly breed?: string;
  readonly wear?: DuckWear;
}

/** Something said with a picture (engine/util/emotes.ts). */
export type EmoteId = 'heart' | 'laugh' | 'wow' | 'cry' | 'angry' | 'sleep';

/** What a line is about, from the side of the opponent who says it. */
export type TalkMood =
  /** The match begins. */
  | 'greet'
  /** Nothing much happened. */
  | 'calm'
  /** It took something of yours. */
  | 'took'
  /** You took something of its own. */
  | 'lost'
  /** It threatens you (check, three in a row). */
  | 'threat'
  /** You threaten it. */
  | 'threatened'
  /** You played something strong. */
  | 'strong'
  /** You gave something away. */
  | 'blunder'
  /** It won. */
  | 'win'
  /** It lost. */
  | 'loss'
  | 'draw';

/** The opponent is deciding: lines that take turns, with a number that climbs. */
export interface TalkThinking {
  /** `{n}` in a line is the number. */
  readonly lines: readonly string[];
  /** Where the number starts, and how much the first second adds (it speeds up from there). */
  readonly from: number;
  readonly pace: number;
}

/** What there is to say now. */
export interface TalkCue {
  /**
   * Names the moment ("game 2, move 14"). A new id is a new thing to say; while it stays the same,
   * nothing new is said. Ids are not used twice in a match, so an id that comes back means that the
   * match went back to it (a move taken back).
   */
  readonly id: string;
  readonly mood: TalkMood;
  /** Lines to choose from. Every one must be true of the game on screen. Empty: nothing to say. */
  readonly lines: readonly string[];
  /** Fills `{piece}` and the like in the lines. */
  readonly words?: Readonly<Record<string, string>>;
  /** A big moment: always said. Everything else is let pass now and then. */
  readonly big?: boolean;
  /** Said instead when the match came back to this id. */
  readonly again?: readonly string[];
  /** Set while the opponent decides. */
  readonly thinking?: TalkThinking;
}

/** What the opponent says in this frame (`RenderCtx.talk`). There is one while somebody may talk, silent or not. */
export interface TalkView {
  /** Who talks: its seat, its name on screen, and the provider's id ('local' for the built-in bot), for its picture. */
  readonly seat: number;
  readonly name: string;
  readonly who: string;
  readonly mood: TalkMood;
  /** The whole line, so the bubble can take its size at once. Empty: it says nothing. */
  readonly text: string;
  /** How many characters of it are out. */
  readonly shown: number;
  /** The line is about its own thinking. */
  readonly thinking: boolean;
  /** How long this line has been there, in ms: what the picture moves by. */
  readonly ageMs: number;
  /** Said with a picture: `text` is its words, for a place with no room or no colours for it. */
  readonly emote?: EmoteId;
  /** Set for a person: the picture is their duck, not a provider's character. */
  readonly duck?: DuckFace;
}

/** The player's own side of the table (`RenderCtx.me`): their duck, and what they last said. */
export interface OwnTalkView extends TalkView {
  /** The key that opens the quick chat, shown beside the picture while nothing is said. */
  readonly key?: string;
  /**
   * Told where the picture was drawn (cells of the view): a click there opens the quick chat. It opens
   * over the picture where there is room, or first `down` from it.
   */
  readonly placed?: (rect: Rect, opens?: 'up' | 'down') => void;
}
