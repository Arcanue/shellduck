/**
 * The network seat for turn-based engine games (game model A, `src/net/session/turn.ts`).
 *
 * A LAN match of an engine game runs the game's OWN rules on both computers: `GameModule.init`
 * starts it, `GameModule.step` plays every move, `GameModule.candidates` says which moves are legal,
 * and `GameModule.events` reports cues and the result exactly as in a local match. What a game adds
 * for LAN is a small `NetTurnSpec` (its `module-net.ts`): how a move looks as bytes, whose turn it
 * is, who won, and a canonical snapshot of the rules' state (no animation counters) that both ends
 * hash after every turn and that the host sends when a guest falls out of step.
 *
 * The seat is peer-relative like `SeatInfo.kind`: this computer's seat is 'local', the others are
 * 'remote'. Nothing here knows about bots or AI providers: a remote seat's moves come only from the
 * other computer, through the host's checks, and nothing a peer sends can reach a model.
 *
 * ```text
 *  local input ── spec.move ──▶ TurnSession.play ──▶ host checks (seat, turn, candidates) ──▶ ACCEPT
 *  ACCEPT ──▶ rules.apply = module.step(state, [{ player: seat, input }]) ──▶ hash check ──▶ events
 * ```
 *
 * Events a move produced are held until the move is confirmed at this end (a guest whose hash
 * disagrees drops them and takes the host's state instead), so a cue or a result is never reported
 * for a move that did not stand.
 */

import type { GameEvent, GameModule, GameOpts, SeatInfo, SeatInput } from '../../engine/contracts/index.js';
import { hash32 } from '../../engine/contracts/index.js';
import { sameBytes } from './screen.js';
import { createTurnSession, type MatchLink, type PlayResult, type TurnGame, type TurnOptions, type TurnSession, type TurnStats } from '../session/index.js';

/** What a turn-based game adds to be played over LAN with a network seat. */
export interface NetTurnSpec<S, I> {
  /**
   * Version of the LAN rules and of the bytes below. Goes into the lobby's sim-ABI token together
   * with `meta.simAbi` (`netSimAbi`): two computers start a match only when both agree.
   */
  readonly netAbi: string;
  /** The longest move, bytes (1..1024). */
  readonly maxMoveBytes: number;
  /**
   * How long a player has for a move, ms (the host's clock; it stops while the match is held). A
   * player who neither moves nor pauses loses the match by time instead of holding the table forever.
   * Default: no limit.
   */
  readonly turnLimitMs?: number;
  /** Sets the match up after `module.init`: e.g. who starts in this `round` (0 for the first match, then 1, 2, … for rematches). */
  start(state: S, setup: { readonly round: number; readonly seed: number; readonly seats: number }): void;
  /** The seat to move, or undefined once the game is over. */
  toMove(state: S): number | undefined;
  /** Once over: the winning seat or 'draw'. */
  winner(state: S): number | 'draw' | undefined;
  /**
   * `input` by `seat` as a move on the wire, or undefined when it is not a move. `state` is what the
   * player sees (it has the cursor), so "place at the cursor" becomes the plain move here.
   */
  move(input: I, state: S, seat: number): Uint8Array | undefined;
  /** The input a move stands for. The bytes come from the other computer: undefined for anything malformed. */
  input(move: Uint8Array): I | undefined;
  /**
   * Whether `seat`, whose turn it is, may play `input` now. Default: it is one of the game's
   * `candidates()`. For games whose candidates cost a search.
   */
  legal?(input: I, state: S, seat: number): boolean;
  /** An input that only changes this screen (a cursor, a flipped board): played on the picture, never sent. */
  cosmetic?(input: I, state: S, seat: number): boolean;
  /** Why a finished game ended, in a few words, when the board does not say it ("Checkmate."). */
  ending?(state: S): string | undefined;
  /** An input that gives the match up (Chess's resign). */
  givesUp?(input: I, state: S, seat: number): boolean;
  /**
   * False while a move is still playing out (a loaf in the air): the rules run on without input until
   * it is true again, and the picture takes no other move before that. Default: always true.
   */
  settled?(state: S): boolean;
  /**
   * Runs before every step of the rules, confirmed and drawn; `move` is the move the step plays, if any.
   * For what must not happen without a message (a turn clock running out) and for what this player's
   * hand must not hold while a move plays (a drag).
   */
  before?(state: S, move: I | undefined): void;
  /** Called on the picture once when the match is held: what the hand was doing is let go (a drag). */
  held?(state: S): void;
  /** Called on the picture every step, for `seat`: the input the game plays by itself now (its own turn clock ran out), if any. */
  auto?(state: S, seat: number): I | undefined;
  /** The picture has shown all of a finished game: it stops there, before the game offers its own next round. Default: once `idle`. */
  shown?(state: S): boolean;
  /**
   * The rules' state as canonical bytes (equal states, equal bytes, on every machine; no animation
   * counters, at most 64 KiB). Hashed after every turn and sent to a guest that fell out of step.
   */
  snapshot(state: S): Uint8Array;
  /** A state from `snapshot` bytes. They come from the other computer: throws on anything that is not a reachable state. */
  restore(bytes: Uint8Array): S;
}

/** The sim-ABI token the lobby compares: the game's simulation version and its LAN rules version. */
export function netSimAbi(module: Pick<GameModule<unknown, unknown>, 'meta'>, spec: Pick<NetTurnSpec<unknown, unknown>, 'netAbi'>): string {
  const token = `${module.meta.simAbi}+${spec.netAbi}`;
  // The lobby's wire takes at most 64 characters of [A-Za-z0-9._+:/@-]: a longer token would never match.
  if (!/^[A-Za-z0-9._+:/@-]{1,64}$/.test(token)) throw new RangeError(`${module.meta.id}: the LAN sim-ABI token "${token}" is not 1-64 characters of [A-Za-z0-9._+:/@-]`);
  return token;
}

/**
 * The seats of a LAN match as this computer sees them: its own seat 'local', every other 'remote'
 * (contracts/game.ts SeatInfo: peer-relative, so `init` and `step` never read them).
 */
export function seatsOfLink(link: Pick<MatchLink, 'names' | 'localSeat'>): readonly SeatInfo[] {
  return Object.freeze(link.names.map((name, seat): SeatInfo => Object.freeze({ kind: seat === link.localSeat ? 'local' : 'remote', name })));
}

/** Steps a move may take to play out (`NetTurnSpec.settled`): two minutes at 30 Hz. */
const MAX_SETTLE_STEPS = 3600;

/** A match at its start: the same on both computers, and the same for the rules and the picture. */
export function openNetState<S, I>(
  module: GameModule<S, I>,
  spec: { start(state: S, setup: { readonly round: number; readonly seed: number; readonly seats: number }): void },
  setup: { readonly seed: number; readonly seats: number; readonly round: number; readonly options: Readonly<Record<string, string>> },
): S {
  const opts: GameOpts = { mode: 'lan', seats: neutralSeats(setup.seats), viewport: { width: module.meta.minCols, height: module.meta.minRows }, options: setup.options, perks: [] };
  const state = module.init(setup.seed >>> 0, opts);
  spec.start(state, { round: setup.round, seed: setup.seed >>> 0, seats: setup.seats });
  return state;
}

/** The seats `init` sees: the same on both computers (nothing peer-relative, no names). */
function neutralSeats(count: number): readonly SeatInfo[] {
  return Array.from({ length: count }, (_, seat): SeatInfo => ({ kind: 'remote', name: `Seat ${seat + 1}` }));
}

/**
 * The game's own rules as a model A `TurnGame`. `sink` hears the events of every move played
 * (`module.events.drain` after each step), tagged with the seat that moved.
 */
export function turnRulesOf<S, I>(module: GameModule<S, I>, spec: NetTurnSpec<S, I>, sink?: (events: readonly GameEvent[], seat: number, input: I) => void): TurnGame<S> {
  if (spec.legal === undefined && module.candidates === undefined) throw new Error(`${module.meta.id}: a network seat needs legal() or candidates() to check moves`);
  /** Steps run on each state object (contracts: `frame` counts steps). Rules must not depend on it: a restored state starts again at 0. */
  const frames = new WeakMap<object, number>();
  const step = (state: S, inputs: readonly SeatInput<I>[]): void => {
    const frame = frames.get(state as object) ?? 0;
    spec.before?.(state, inputs[0]?.input);
    module.step(state, inputs, frame);
    frames.set(state as object, frame + 1);
  };
  const drain = (state: S): readonly GameEvent[] => module.events?.drain(state) ?? [];
  return {
    init(setup) {
      const state = openNetState(module, spec, setup);
      // Whatever init queued (music) is not a move's.
      drain(state);
      return state;
    },
    turn: (state) => spec.toMove(state),
    legal(state, seat, move) {
      try {
        if (move.length < 1 || move.length > spec.maxMoveBytes) return false;
        if (spec.toMove(state) !== seat) return false;
        const input = spec.input(move);
        if (input === undefined) return false;
        if (spec.legal !== undefined) return spec.legal(input, state, seat);
        // Legal means: one of the moves the game itself offers this seat now.
        return module.candidates!(state, seat).some((c) => sameBytes(spec.move(c.input, state, seat), move));
      } catch {
        return false;
      }
    },
    apply(state, seat, move) {
      const input = spec.input(move);
      if (input === undefined) return;
      step(state, [{ player: seat, input }]);
      const events = [...drain(state)];
      for (let i = 0; spec.settled?.(state) === false && i < MAX_SETTLE_STEPS; i++) {
        step(state, []);
        events.push(...drain(state));
      }
      sink?.(events, seat, input);
    },
    hash: (state) => hash32(spec.snapshot(state)),
    snapshot: (state) => spec.snapshot(state),
    restore: (bytes) => spec.restore(bytes),
    winner: (state) => spec.winner(state),
  };
}

/** What the peer is doing, as this end sees it. */
export type PeerActivity =
  /** It is the local player's move. */
  | 'your-turn'
  /** The other player is choosing a move. */
  | 'peer-thinking'
  /** The local move is on its way to the host. */
  | 'sending'
  /** The match is held: a pause, a jump to an agent session, or a computer that went quiet (the table says which). */
  | 'held'
  /** This end disagreed with the host and waits for the host's state. */
  | 'catching-up'
  /** The game reached its end. */
  | 'over'
  /** The match ended without the game's end (a player left, gave up, timed out, or the two fell out of step). */
  | 'ended';

/** The network seat of one computer in a running LAN match. */
export interface TurnSeat<S, I> {
  readonly module: GameModule<S, I>;
  readonly spec: NetTurnSpec<S, I>;
  /** The match. */
  readonly link: MatchLink;
  /** The game now. Read it, never change it. */
  readonly state: S;
  readonly localSeat: number;
  /** Peer-relative seats ('local' for this computer). */
  readonly seats: readonly SeatInfo[];
  /** Moves played so far. */
  readonly turn: number;
  readonly myTurn: boolean;
  readonly activity: PeerActivity;
  /** The host refused this player's last move (cleared by the next move). */
  readonly refused: boolean;
  /** With a turn limit, while somebody is to move: the time left for that move, ms. */
  turnLeftMs(): number | undefined;
  /** Counters of the turn model: moves, hashes compared, mismatches, resyncs, refused moves. */
  readonly stats: TurnStats;
  /**
   * The local player's input. A move goes to the host ('sent'), or is refused here without being
   * sent ('illegal', 'not-your-turn', …); anything that is not a move is dropped ('ignored').
   * `view` is the state the player sees, when that is not `state` (turn-screen.ts).
   */
  propose(input: I, view?: S): PlayResult | 'ignored';
  /**
   * Every event of a confirmed move, in order (cues, scores, stats, the result), with the seat that
   * moved. Results are the game's own, neutral ones ('win' + `winner`): read them with `localSeat`,
   * exactly like a local versus result.
   */
  onEvent(listener: (event: GameEvent, seat: number) => void): () => void;
  /** Every confirmed move, in order. Undefined: the state was replaced by the host's instead. */
  onMove(listener: (move: SeatInput<I> | undefined) => void): () => void;
  /** Anything changed (a move, a refusal, a hold, the end). */
  onChange(listener: () => void): () => void;
  dispose(): void;
}

export interface TurnSeatOptions extends Omit<TurnOptions, 'maxMoveBytes'> {}

/** Plays `module` on `link` with this computer's network seat. */
export function createTurnSeat<S, I>(module: GameModule<S, I>, spec: NetTurnSpec<S, I>, link: MatchLink, options: TurnSeatOptions = {}): TurnSeat<S, I> {
  /** Events of moves not yet confirmed at this end. */
  let held: { readonly events: readonly GameEvent[]; readonly seat: number; readonly input: I }[] = [];
  const rules = turnRulesOf(module, spec, (events, seat, input) => held.push({ events, seat, input }));
  const turnLimitMs = options.turnLimitMs ?? spec.turnLimitMs;
  const session: TurnSession<S> = createTurnSession(rules, link, { ...options, ...(turnLimitMs !== undefined ? { turnLimitMs } : {}), maxMoveBytes: Math.max(1, Math.min(1024, spec.maxMoveBytes)) });
  const eventListeners = new Set<(event: GameEvent, seat: number) => void>();
  const moveListeners = new Set<(move: SeatInput<I> | undefined) => void>();
  const changeListeners = new Set<() => void>();
  const seats = seatsOfLink(link);
  let refused = false;
  let disposed = false;

  const changed = (): void => {
    if (disposed) return;
    for (const l of [...changeListeners]) l();
  };
  const release = (): void => {
    const out = held;
    held = [];
    for (const { events, seat, input } of out) {
      for (const l of [...moveListeners]) l({ player: seat, input });
      for (const event of events) for (const l of [...eventListeners]) l(event, seat);
    }
  };

  const stops = [
    session.onChange((event) => {
      if (event.kind === 'move') {
        if (event.seat === link.localSeat) refused = false;
        release();
      } else if (event.kind === 'rejected') {
        refused = true;
      } else {
        // 'out-of-step' or 'resynced': whatever the wrong move produced did not stand.
        held = [];
        if (event.kind === 'resynced') for (const l of [...moveListeners]) l(undefined);
      }
      changed();
    }),
    link.onHeld(() => changed()),
    link.onEnd(() => {
      held = [];
      changed();
    }),
  ];

  const activity = (): PeerActivity => {
    if (session.over) return 'over';
    if (link.ended !== undefined) return 'ended';
    if (link.held) return 'held';
    if (!session.inStep) return 'catching-up';
    if (session.myTurn) return 'your-turn';
    if (session.toMove === link.localSeat) return 'sending';
    return 'peer-thinking';
  };

  return {
    module,
    spec,
    link,
    get state() {
      return session.state;
    },
    localSeat: link.localSeat,
    seats,
    get turn() {
      return session.turn;
    },
    get myTurn() {
      return session.myTurn && !link.held && link.ended === undefined;
    },
    get activity() {
      return activity();
    },
    get refused() {
      return refused;
    },
    turnLeftMs() {
      if (session.over || link.held || link.ended !== undefined) return undefined;
      return session.turnLeftMs();
    },
    get stats() {
      return session.stats;
    },
    propose(input, view = session.state) {
      if (disposed) return 'over';
      const move = spec.move(input, view, link.localSeat);
      if (move === undefined) return 'ignored';
      const result = session.play(move);
      if (result === 'sent') refused = false;
      changed();
      return result;
    },
    onEvent(listener) {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
    onMove(listener) {
      moveListeners.add(listener);
      return () => moveListeners.delete(listener);
    },
    onChange(listener) {
      changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
    dispose() {
      disposed = true;
      for (const stop of stops) stop();
      session.dispose();
      eventListeners.clear();
      moveListeners.clear();
      changeListeners.clear();
      held = [];
    },
  };
}

