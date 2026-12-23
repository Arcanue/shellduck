/**
 * The picture of a turn-based match (screen.ts) over its network seat (turn-seat.ts).
 *
 * ```text
 *  key ── cosmetic ──▶ drawn state                         (this screen only)
 *      └─ a move ────▶ TurnSeat.propose ──▶ host checks ──▶ confirmed ──▶ queue ──▶ drawn state
 * ```
 */

import type { GameEvent, GameModule, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import type { MatchLink } from '../session/index.js';
import { lookAhead, MAX_FINALE_STEPS, resultWhenSeen, sameBytes, type NetScreen } from './screen.js';
import { createTurnSeat, openNetState, type NetTurnSpec, type TurnSeat, type TurnSeatOptions } from './turn-seat.js';

export interface TurnScreen<S, I> extends NetScreen<S, I> {
  /** The confirmed match behind the picture. */
  readonly seat: TurnSeat<S, I>;
}

const NOTHING: readonly GameEvent[] = Object.freeze([]);

/** Plays `module` on `link` and draws it for this computer's player. */
export function createTurnScreen<S, I>(module: GameModule<S, I>, spec: NetTurnSpec<S, I>, link: MatchLink, options: TurnSeatOptions = {}): TurnScreen<S, I> {
  const seat = createTurnSeat(module, spec, link, options);
  const me = link.localSeat;
  let drawn = openNetState(module, spec, { seed: link.seed, seats: link.names.length, round: link.round, options: link.options });
  let frame = 0;
  /** Confirmed moves the picture has not played yet. */
  let moves: SeatInput<I>[] = [];
  /** Cosmetic inputs for the next step. */
  let local: I[] = [];
  /** A move played since the picture was last compared with the confirmed state. */
  let unchecked = false;
  /** A move made while this player's own last one was on its way or playing out (Space while waddling): it goes next. */
  let early: I | undefined;
  let finale = 0;
  let wasIdle = false;
  /** The picture knows that the match is held. */
  let holding = false;
  let played = 0;
  let corrected = 0;

  const settled = (): boolean => spec.settled?.(drawn) !== false;
  const quiet = (): boolean => moves.length === 0 && settled();
  const isOver = (): boolean => spec.toMove(drawn) === undefined && quiet() && (wasIdle || finale >= MAX_FINALE_STEPS);

  const replace = (): void => {
    drawn = spec.restore(spec.snapshot(seat.state));
    frame = 0;
    moves = [];
    local = [];
    early = undefined;
    unchecked = false;
    wasIdle = false;
  };
  const result = resultWhenSeen(link);
  const stopResult = seat.onEvent((event) => event.type === 'result' && result.hold(event as GameResultEvent));
  const stop = seat.onMove((move) => {
    if (move === undefined) replace();
    else {
      moves.push(move);
      wasIdle = false;
    }
  });

  return {
    module,
    link,
    seat,
    seats: seat.seats,
    get state() {
      return drawn;
    },
    input(input) {
      if (link.held || link.ended !== undefined || spec.toMove(drawn) === undefined) return;
      wasIdle = false;
      const now = lookAhead(module, drawn, local, me, frame, spec.before);
      if (spec.givesUp?.(input, now, me) === true) link.forfeit();
      else if (spec.cosmetic?.(input, now, me) === true) local.push(input);
      else if (spec.toMove(drawn) !== me) return;
      else if (seat.myTurn && quiet()) seat.propose(input, now);
      else early = input;
    },
    step() {
      // A held match stands still, and a finished one has shown enough.
      if (!unchecked && quiet() && (link.held || (spec.toMove(drawn) === undefined && spec.shown?.(drawn) === true))) {
        if (link.held && !holding) {
          holding = true;
          local = [];
          spec.held?.(drawn);
        }
        wasIdle = true;
        if (isOver()) result.seen();
        return NOTHING;
      }
      holding = false;
      const inputs: SeatInput<I>[] = local.map((input) => ({ player: me, input }));
      local = [];
      const next = settled() ? moves.shift() : undefined;
      if (next !== undefined) {
        inputs.push(next);
        played++;
        unchecked = true;
      }
      spec.before?.(drawn, next?.input);
      module.step(drawn, inputs, frame++);
      const events: readonly GameEvent[] = module.events?.drain(drawn) ?? [];
      if (quiet()) {
        if (unchecked) {
          unchecked = false;
          if (!sameBytes(spec.snapshot(drawn), spec.snapshot(seat.state))) {
            corrected++;
            replace();
          }
        }
        if (spec.toMove(drawn) === undefined) finale++;
        else if (spec.toMove(drawn) !== me) early = undefined;
        else if (seat.myTurn) {
          const input = early ?? spec.auto?.(drawn, me);
          early = undefined;
          if (input !== undefined) seat.propose(input, drawn);
        }
      }
      wasIdle = module.idle?.(drawn) ?? true;
      if (isOver()) result.seen();
      return events;
    },
    get idle() {
      return wasIdle && quiet() && local.length === 0;
    },
    get over() {
      return isOver();
    },
    ending: () => spec.ending?.(seat.state),
    get waitingFor() {
      const next = quiet() ? spec.toMove(drawn) : undefined;
      return next === undefined || link.ended !== undefined ? [] : [next];
    },
    timeLeftMs: () => seat.turnLeftMs(),
    get stats() {
      return { played, corrected };
    },
    onResult: (listener) => result.listen(listener),
    onChange: (listener) => seat.onChange(listener),
    dispose() {
      result.dispose();
      stopResult();
      stop();
      seat.dispose();
    },
  };
}
