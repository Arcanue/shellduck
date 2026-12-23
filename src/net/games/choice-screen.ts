/**
 * Games in which everybody chooses at once (Rock Paper Scissors, Splat Standoff, Pond Push), played
 * with friends on the game's own screen: the picture (screen.ts) over game model B (commit and
 * reveal, src/net/session/commit.ts).
 *
 * ```text
 *  key ── anything but a choice ─────────▶ drawn state                (this screen only)
 *      └─ a choice ──▶ COMMIT … REVEAL ──▶ every seat's choice ──▶ confirmed state ──▶ drawn state
 * ```
 *
 * Until everybody has committed, another computer knows of a choice only that it was made: what goes
 * out is SHA-256 over the choice and 16 random bytes. A choice travels with a hash of the state it
 * was made in, so two computers that disagree about the game find out at the next reveal, and one
 * that the rules do not allow there ends the match.
 *
 * The picture never decides anything about the match. It shows this player's choice as made only once
 * the session has taken it, and the next round opens, with its clock, when the last one is resolved,
 * whether or not anybody's picture has played it out: a player who looks at something else runs out
 * of time instead of keeping the other one waiting for ever.
 */

import type { GameEvent, GameModule, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { hash32 } from '../../engine/contracts/index.js';
import { createCommitSession, type CommitOptions, type MatchLink, type RoundResult } from '../session/index.js';
import { lookAhead, MAX_FINALE_STEPS, resultWhenSeen, sameBytes, type NetScreen } from './screen.js';
import { openNetState, seatsOfLink } from './turn-seat.js';

/** What a game of simultaneous choices adds to be played with friends. */
export interface NetChoiceSpec<S, I> {
  /** Version of the rules and bytes below; part of what two computers must agree on (`netSimAbi`). */
  readonly netAbi: string;
  /** The longest choice, bytes (1..251). */
  readonly maxChoiceBytes: number;
  /** How long a choice may take, ms (default 60 s). A computer that sends none by then loses the match by time. */
  readonly chooseLimitMs?: number;
  /** Sets the match up after `module.init`, past any setup or how-to-play card. */
  start(state: S, setup: { readonly round: number; readonly seed: number; readonly seats: number }): void;
  /** Everybody still in is choosing now. */
  choosing(state: S): boolean;
  /** Once over: the winning seat or 'draw'. */
  winner(state: S): number | 'draw' | undefined;
  /** `input` as the choice `seat` locks in with it, or undefined when it does not (it only moves a cursor, or may not be chosen). */
  choice(input: I, state: S, seat: number): Uint8Array | undefined;
  /** Whether `seat` may make this choice in this state. The bytes come from another computer. */
  valid(choice: Uint8Array, state: S, seat: number): boolean;
  /** Puts the choices of all seats in place, checked: the next step plays them out. This player's own may be locked in already. */
  play(state: S, choices: readonly Uint8Array[]): void;
  /** Shows that `seat` has chosen (the picture only: what, nobody here knows yet). */
  chosen?(state: S, seat: number): void;
  /**
   * What an input means while nobody is choosing (a reveal, a card between two rounds). When it is
   * another input than the one made, that one is tried again if a new round is open right after.
   * Default: itself.
   */
  between?(input: I, state: S): I | undefined;
  /** Called every step on both states: an input the game waits for that nobody has to press (the next set). */
  onward?(state: S): I | undefined;
  /** Runs before every step, for what must not happen without the choices (a planning clock running out). */
  before?(state: S): void;
  /** Called on the picture every step while `seat` still has to choose: the input the game makes by itself now (its clock ran out). */
  auto?(state: S, seat: number): I | undefined;
  /** The picture has shown all of a finished match: it stops there, before the game offers the next one. Default: once `idle`. */
  shown?(state: S): boolean;
  /** The rules' state while everybody chooses or when it is over, as canonical bytes: no drafts, no counters that are only drawn. */
  snapshot(state: S): Uint8Array;
}

export interface ChoiceScreenOptions extends Pick<CommitOptions, 'random' | 'revealLimitMs'> {
  readonly chooseLimitMs?: number;
}

/** Steps a round may take to play out: two minutes at 30 Hz. */
const MAX_ROUND_STEPS = 3600;
/** On top of the time a round takes to play out, before the clock of the next one counts, ms. */
const NEXT_ROUND_MS = 1000;
const HASH_BYTES = 4;
const NOTHING: readonly GameEvent[] = Object.freeze([]);

/** Plays `module` on `link` and draws it for this computer's player. */
export function createChoiceScreen<S, I>(module: GameModule<S, I>, spec: NetChoiceSpec<S, I>, link: MatchLink, options: ChoiceScreenOptions): NetScreen<S, I> {
  const me = link.localSeat;
  const setup = { seed: link.seed, seats: link.names.length, round: link.round, options: link.options };
  /** The confirmed match: moves only when a round's choices are all in. */
  const rules = openNetState(module, spec, setup);
  let rulesFrame = 0;
  module.events?.drain(rules);
  let drawn = openNetState(module, spec, setup);
  let frame = 0;
  const limitMs = options.chooseLimitMs ?? spec.chooseLimitMs ?? 60_000;
  const session = createCommitSession(link, {
    random: options.random,
    maxChoiceBytes: Math.min(255, spec.maxChoiceBytes + HASH_BYTES),
    commitLimitMs: limitMs,
    ...(options.revealLimitMs !== undefined ? { revealLimitMs: options.revealLimitMs } : {}),
  });

  /** A round's choices the picture has not played yet. */
  let reveal: readonly Uint8Array[] | undefined;
  let local: I[] = [];
  let early: I | undefined;
  /** Seats the picture shows as having chosen. */
  let lamps = new Set<number>();
  let unchecked = false;
  let finale = 0;
  let wasIdle = false;
  let played = 0;
  let corrected = 0;
  let disposed = false;
  const changes = new Set<() => void>();
  const result = resultWhenSeen(link);

  const stateHash = (): number => hash32(spec.snapshot(rules));
  const quiet = (): boolean => reveal === undefined && (spec.choosing(drawn) || spec.winner(drawn) !== undefined);
  const othersChoosing = (): boolean => session.committed.some((done, seat) => !done && seat !== me);
  const isOver = (): boolean => spec.winner(drawn) !== undefined && quiet() && (wasIdle || finale >= MAX_FINALE_STEPS);
  const changed = (): void => {
    wasIdle = false;
    for (const l of [...changes]) l();
  };

  /** One step of the rules on either state. */
  const step = (state: S, inputs: readonly SeatInput<I>[], at: number): readonly GameEvent[] => {
    spec.before?.(state);
    const onward = spec.onward?.(state);
    module.step(state, onward === undefined ? inputs : [...inputs, { player: 0, input: onward }], at);
    return module.events?.drain(state) ?? NOTHING;
  };

  const choose = (input: I): boolean => {
    const choice = spec.choice(input, lookAhead(module, drawn, local, me, frame, spec.before), me);
    if (choice === undefined) return false;
    const payload = new Uint8Array(HASH_BYTES + choice.length);
    new DataView(payload.buffer).setUint32(0, stateHash(), true);
    payload.set(choice, HASH_BYTES);
    const wait = othersChoosing();
    // With everybody else done the reveal is one message away: the picture goes straight there.
    if (session.choose(payload) === 'committed' && wait) {
      local.push(input);
      lamps.add(me);
    }
    return true;
  };

  const resolved = (round: RoundResult): void => {
    if (disposed || link.ended !== undefined) return;
    if (round.forfeits.length > 0) {
      if (link.isHost) link.timeout(round.forfeits[0]!);
      return;
    }
    const hash = stateHash();
    const choices: Uint8Array[] = [];
    for (const [seat, payload] of round.choices.entries()) {
      const choice = payload!.subarray(HASH_BYTES);
      const blame = link.isHost ? seat : 0;
      if (choice.length < 1) return link.abort('misbehaved', blame);
      if (new DataView(payload!.buffer, payload!.byteOffset).getUint32(0, true) !== hash) return link.abort('desync');
      if (!spec.valid(choice, rules, seat)) return link.abort('misbehaved', blame);
      choices.push(choice);
    }
    spec.play(rules, choices);
    const events: GameEvent[] = [];
    let steps = 0;
    for (; steps < MAX_ROUND_STEPS && (steps === 0 || !(spec.choosing(rules) || spec.winner(rules) !== undefined)); steps++) events.push(...step(rules, [], rulesFrame++));
    reveal = choices;
    const winner = spec.winner(rules);
    if (winner === undefined) session.begin((steps * 1000) / module.meta.simHz + NEXT_ROUND_MS);
    else {
      const won = events.find((e): e is GameResultEvent => e.type === 'result');
      if (won !== undefined) result.hold(won);
      // The host's word ends the match for everybody; both ends played the same rounds.
      link.finish(winner);
    }
    changed();
  };

  const stops = [
    session.onRound(resolved),
    session.onChange(changed),
    link.onHeld(changed),
    link.onEnd(changed),
  ];
  link.witness({ winner: () => spec.winner(rules), leftMs: () => session.myLeftMs() });
  session.begin();

  return {
    module,
    link,
    seats: seatsOfLink(link),
    get state() {
      return drawn;
    },
    input(input) {
      if (link.held || link.ended !== undefined || spec.winner(drawn) !== undefined) return;
      wasIdle = false;
      if (!spec.choosing(drawn)) {
        const now = spec.between === undefined ? input : spec.between(input, drawn);
        // One a step: the first may open the next round, and the game would take a second one there
        // for this player's choice, which the session never heard of.
        if (now !== undefined && local.length === 0) local.push(now);
        if (now !== input) early = input;
      } else if (reveal !== undefined) return; // the round is decided, and the picture plays it out next
      else if (session.phase === 'choosing' ? !choose(input) : lamps.has(me)) local.push(input);
    },
    step() {
      const winner = spec.winner(drawn);
      if (!unchecked && quiet() && (link.held || (winner !== undefined && spec.shown?.(drawn) === true))) {
        wasIdle = true;
        if (isOver()) result.seen();
        return NOTHING;
      }
      if (reveal === undefined && spec.choosing(drawn) && session.committed.includes(false)) {
        session.committed.forEach((done, seat) => {
          if (!done || seat === me || lamps.has(seat)) return;
          lamps.add(seat);
          spec.chosen?.(drawn, seat);
        });
      }
      const inputs = local.map((input) => ({ player: me, input }));
      local = [];
      if (reveal !== undefined && spec.choosing(drawn)) {
        // Whatever the cursor was still doing came too late.
        inputs.length = 0;
        spec.play(drawn, reveal);
        reveal = undefined;
        lamps = new Set();
        played++;
        unchecked = true;
      }
      const events = step(drawn, inputs, frame++);
      if (quiet()) {
        if (unchecked) {
          unchecked = false;
          if (!sameBytes(spec.snapshot(drawn), spec.snapshot(rules))) {
            corrected++;
            drawn = structuredClone(rules);
          }
        }
        if (spec.winner(drawn) !== undefined) finale++;
        else if (link.ended === undefined) {
          const input = early ?? spec.auto?.(drawn, me);
          if (input !== undefined && session.phase === 'choosing') choose(input);
        }
      }
      early = undefined;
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
    get waitingFor() {
      if (link.ended !== undefined || spec.winner(drawn) !== undefined || !quiet()) return [];
      return session.committed.flatMap((done, seat) => (done ? [] : [seat]));
    },
    // The game's own clock shows the time where it has one.
    timeLeftMs() {
      const left = spec.auto !== undefined || link.held || !quiet() ? undefined : session.leftMs();
      return left === undefined ? undefined : Math.min(limitMs, left);
    },
    get stats() {
      return { played, corrected };
    },
    onResult: (listener) => result.listen(listener),
    onChange(listener) {
      changes.add(listener);
      return () => changes.delete(listener);
    },
    dispose() {
      disposed = true;
      result.dispose();
      for (const stop of stops) stop();
      session.dispose();
      changes.clear();
    },
  };
}
