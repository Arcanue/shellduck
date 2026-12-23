/**
 * A match with a friend as a game the hub's game host can run: the game's own module, drawn from the
 * match's screen (src/net/games/screen.ts) and fed this player's keys, with a card over the picture
 * when somebody holds the match and when it is over.
 */

import type { AnyGameModule, GameEvent, GameModule, InputEvent, RenderCtx, SeatInfo, TalkView } from '../engine/contracts/index.js';
import { LOCK_MODS } from '../engine/contracts/index.js';
import { PixelPainter } from '../tui/pixel/index.js';
import { cardCloses, cardMoves, drawMatchCard, drawTimeLeft, talkUnderCard } from './app/index.js';
import type { LanMatchCard } from './contracts/index.js';
import type { LanMatch, LanMatchFriend } from './net/match.js';

/** Seconds that are left before they show. */
const TIME_SHOWS_S = 20;
/** Steps a hold lasts before its card comes up, and an end the picture shows before its own. */
const HELD_STEPS = 9;
const END_STEPS = 9;
const FINISHED_STEPS = 30;
/** Steps after the end before the card comes up whatever the picture does. */
const LATEST_END_STEPS = 600;
/** Inputs kept from a hold that is too short for its card. */
const KEPT_INPUTS = 32;

/** A match for the game host's slot. */
export interface MatchGame {
  readonly gameId: string;
  readonly module: AnyGameModule;
  readonly seats: readonly SeatInfo[];
  /** The friend across the table: their duck, and the quick chat both ways. Left out: their Shellduck is too old for it. */
  readonly friend?: LanMatchFriend;
  /** The match is over (its last picture and the card may still be on screen). */
  readonly over: boolean;
  giveUp(): void;
  /** Esc or the game's quit key: true when the match is over and the end card took it (or is about to come up). */
  menuKey(): boolean;
  onChange(listener: () => void): () => void;
}

export interface MatchGameActions {
  /** The local player gives the match up. */
  readonly giveUp: () => void;
  /** The end card was read: on to the table. */
  readonly leave: () => void;
  /** What the match earned ("+12 XP"), once it has a result. */
  readonly note?: () => string | undefined;
}

interface Shown {
  readonly card: LanMatchCard;
  /** `ctx.timeMs` of its first frame. */
  since: number | undefined;
  /** How long it had been up at its last frame, ms. */
  age: number;
}

/** Wraps `match` for the game host. */
export function matchGame(match: LanMatch, actions: MatchGameActions): MatchGame {
  const { screen } = match;
  const { link } = screen;
  const inner = screen.module as AnyGameModule as GameModule<unknown, unknown>;
  const painter = new PixelPainter();
  let events: readonly GameEvent[] = [];
  let shown: Shown | undefined;
  let heldSteps = 0;
  let endSteps = 0;
  let overSteps = 0;
  let moving = false;
  /** What the player did in a hold before its card came up: played when it ends without one, or gone with it. */
  let kept: unknown[] = [];

  /** The card that is due after this step. */
  const due = (): LanMatchCard | undefined => {
    const end = link.ended;
    heldSteps = end === undefined && link.held ? heldSteps + 1 : 0;
    if (end !== undefined) endSteps++;
    if (screen.over) overSteps++;
    if (end === undefined) return heldSteps > HELD_STEPS ? match.card() : undefined;
    const seen = end.reason === 'finished' ? overSteps > FINISHED_STEPS || endSteps > LATEST_END_STEPS : endSteps > END_STEPS;
    if (!seen) return undefined;
    const card = match.card();
    const line = [card?.line, actions.note?.()].filter((x) => x !== undefined && x !== '').join('  ');
    return card === undefined || line === '' ? card : { ...card, line };
  };
  const ended = (): boolean => shown?.card.kind === 'end';
  /** The end card has been up long enough to have been seen. */
  const closable = (): boolean => shown !== undefined && cardCloses(shown.card, shown.age);

  const module: GameModule<unknown, unknown> = {
    meta: inner.meta,
    ...(inner.keymap !== undefined ? { keymap: inner.keymap } : {}),
    ...(inner.controls !== undefined ? { controls: inner.controls } : {}),
    demo: inner.demo,
    init: () => screen,
    step(_state, inputs) {
      const held = link.held && link.ended === undefined;
      if (!held && kept.length > 0) for (const input of kept.splice(0)) screen.input(input);
      for (const { input } of inputs) {
        if (!held) screen.input(input);
        else if (kept.length < KEPT_INPUTS) kept.push(input);
      }
      // Results, scores and achievements are the service's to report, once, from the confirmed game.
      events = screen.step().filter((e) => e.type === 'cue' || e.type === 'music');
      const card = due();
      if (card !== undefined) kept = [];
      if (card === undefined) shown = undefined;
      else if (shown === undefined || shown.card.kind !== card.kind || shown.card.title !== card.title) shown = { card, since: undefined, age: 0 };
      else shown = { ...shown, card };
    },
    // Asked for the friend's seat, of the picture and not of what the two computers know: no mood comes
    // before the move it is about has played, and none tells what this player may not see.
    talk(_state, seat) {
      const end = link.ended;
      if (end === undefined || end.reason === 'finished') return inner.talk?.(screen.state, seat);
      // Given up, or out of time: the game knows nothing of it, the two at the table do.
      return end.winner === undefined ? undefined : { id: 'match:end', mood: end.winner === 'draw' ? 'draw' : end.winner === seat ? 'win' : 'loss', lines: [] };
    },
    events: { ...(inner.events ?? {}), drain: () => events } as NonNullable<GameModule<unknown, unknown>['events']>,
    render(_state, view, ctx) {
      // The match's own cards say how it ended: as under a menu, the game leaves out its banners.
      // The words of the two stand with the card then, where it has room for them (talkUnderCard).
      const talk = shown !== undefined && ctx.menuOpen !== true && talkUnderCard(view, ctx, shown.card, false);
      inner.render(screen.state, view, shown !== undefined || screen.over || link.ended !== undefined ? { ...(talk ? withoutWords(ctx) : ctx), menuOpen: true } : ctx);
      moving = false;
      if (ctx.menuOpen === true) return;
      if (shown !== undefined) {
        shown.since ??= ctx.timeMs;
        const age = ctx.timeMs - shown.since;
        shown.age = age;
        // An end card is drawn again until its button is there.
        moving = cardMoves(shown.card, age, ctx.reducedMotion) || (ended() && !closable());
        drawMatchCard(view, ctx, shown.card, age, painter, talk);
        if (talk) talkUnderCard(view, ctx, shown.card);
        return;
      }
      const left = screen.waitingFor.length > 0 ? screen.timeLeftMs() : undefined;
      if (left !== undefined && left <= TIME_SHOWS_S * 1000) drawTimeLeft(view, ctx, Math.ceil(left / 1000), screen.waitingFor.includes(link.localSeat));
    },
    input(event, ctx) {
      if (ended()) {
        if (closable() && closes(event)) actions.leave();
        return null;
      }
      return shown === undefined ? inner.input(event, ctx) : null;
    },
    ...(inner.sample !== undefined ? { sample: (ctx) => (shown === undefined ? inner.sample!(ctx) : null) } : {}),
    // A card that is due counts steps to it.
    idle: () => screen.idle && !moving && (shown !== undefined || (!link.held && link.ended === undefined)),
  };

  return {
    gameId: match.gameId,
    module: module as AnyGameModule,
    seats: screen.seats,
    ...(match.friend !== undefined ? { friend: match.friend } : {}),
    get over() {
      return link.ended !== undefined;
    },
    giveUp: actions.giveUp,
    menuKey() {
      if (link.ended === undefined) return false;
      if (closable()) actions.leave();
      return true;
    },
    onChange: (listener) => screen.onChange(listener),
  };
}

/** The same picture with both ducks at the table and neither of them saying anything. */
function withoutWords(ctx: RenderCtx): RenderCtx {
  const silent = ({ seat, name, who, mood, ageMs, duck }: TalkView): TalkView => ({ seat, name, who, mood, ageMs, text: '', shown: 0, thinking: false, ...(duck !== undefined ? { duck } : {}) });
  return { ...ctx, ...(ctx.talk !== undefined ? { talk: silent(ctx.talk) } : {}), ...(ctx.me !== undefined ? { me: silent(ctx.me) } : {}) };
}

/** Enter, Space or a click: the end card has been read. */
function closes(event: InputEvent): boolean {
  if (event.type === 'mouse') return event.action === 'click' && event.button === 'left';
  return event.type === 'key' && event.action === 'press' && (event.mods & ~LOCK_MODS) === 0 && (event.key === 'enter' || event.key === 'kpenter' || event.key === 'space');
}
