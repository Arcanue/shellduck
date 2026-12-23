/**
 * What one seat may know of a match. Everything that decides or shows something for a seat goes
 * through `viewOf`: the bots, the agent seat's `candidates` and `publicState`, and the renderer. The
 * rival's spot (unless the rules made it known), its locked plan and its draft are not in a view at
 * all, so none of those can leak them, whoever sits in the other seat.
 */

import { arenaNow, timeLeft, type Draft, type NoteCode, type Phase, type SplatGame } from './module-state.js';
import { spotsOf, type Arena, type Duck, type Plan, type RoundRecord, type SetVerdict } from './rules.js';

/** The rival as the seat sees it. */
export interface RivalView {
  readonly feathers: number;
  readonly pellets: number;
  readonly charge: number;
  readonly cover: readonly number[];
  /** Bit mask of the spots it may be on. */
  readonly mask: number;
  /** Its spot when the seat knows it (the mask has one spot, or the view is a spectator's), else -1. */
  readonly pos: number;
  /** Where it stood before the round on show, when that was known, else -1. */
  readonly from: number;
  /** It has locked a plan in (the plan itself stays out of the view). */
  readonly locked: boolean;
}

/** A match from one seat. */
export interface SeatView {
  readonly seat: number;
  /** A spectator's view (attract previews): both ducks are shown wherever they are. */
  readonly spectator: boolean;
  readonly arena: Arena;
  readonly phase: Phase;
  readonly phaseFrames: number;
  readonly match: number;
  readonly set: number;
  readonly round: number;
  readonly lastFeather: boolean;
  /** Sets won: mine, the rival's. */
  readonly sets: readonly [number, number];
  /** Splats landed this match: mine, the rival's (public: every hit is seen). */
  readonly splats: readonly [number, number];
  readonly me: Readonly<Duck>;
  /** Bit mask of the spots the rival thinks I may be on. */
  readonly myMask: number;
  readonly myFrom: number;
  readonly myPlan: Plan | null;
  readonly draft: Readonly<Draft>;
  readonly rival: RivalView;
  /** The round on show (or the last one resolved) and every round of the match before it. */
  readonly last: RoundRecord | null;
  readonly history: readonly RoundRecord[];
  readonly verdict: SetVerdict;
  readonly setWinner: number;
  readonly matchWinner: number;
  /** Steps left on the planning timer (-1: none runs) and its length. */
  readonly timeLeft: number;
  readonly planFrames: number;
  readonly note: NoteCode;
  readonly help: boolean;
  readonly howto: number;
  readonly attract: boolean;
}

/** The match as `seat` may see it. `spectator` shows both ducks (attract previews only). */
export function viewOf(state: SplatGame, seat: number, spectator = false): SeatView {
  const me = seat === 1 ? 1 : 0;
  const other = 1 - me;
  const mine = state.ducks[me]!;
  const theirs = state.ducks[other]!;
  const mask = state.masks[other]!;
  const known = spotsOf(mask);
  // Before the round on show the rival was known only if the round itself did not move it unseen;
  // the renderer needs just "where to draw it from", and a hidden duck is drawn nowhere.
  const shown = spectator ? theirs.pos : known.length === 1 && theirs.pos >= 0 ? known[0]! : -1;
  return {
    seat: me,
    spectator,
    arena: arenaNow(state),
    phase: state.phase,
    phaseFrames: state.phaseFrames,
    match: state.match,
    set: state.set,
    round: state.round,
    lastFeather: state.lastFeather,
    sets: [state.sets[me]!, state.sets[other]!],
    splats: [state.stats[me]!.hits, state.stats[other]!.hits],
    me: { feathers: mine.feathers, pellets: mine.pellets, charge: mine.charge, pos: mine.pos, cover: [...mine.cover] },
    myMask: state.masks[me]!,
    myFrom: state.from[me]!,
    myPlan: state.commits[me] ?? null,
    draft: { ...state.drafts[me]! },
    rival: {
      feathers: theirs.feathers,
      pellets: theirs.pellets,
      charge: theirs.charge,
      cover: [...theirs.cover],
      mask,
      pos: shown,
      from: spectator ? state.from[other]! : -1,
      locked: state.commits[other] !== null || state.sealed[other] === true,
    },
    last: state.last,
    history: state.history,
    verdict: state.verdict,
    setWinner: state.setWinner,
    matchWinner: state.matchWinner,
    timeLeft: timeLeft(state),
    planFrames: state.planFrames,
    note: state.note[me]!,
    help: state.help[me] === true,
    howto: state.howto,
    attract: state.attract,
  };
}
