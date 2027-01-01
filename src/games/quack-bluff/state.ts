/**
 * Quack Bluff's match state, its inputs, `init`, and the one function that decides what a seat may
 * know (`seatView`). The step lives in step.ts; the rules in rules.ts.
 *
 * Hidden information. `dice` and `diceRng` are the only hidden fields: a player's own dice and the
 * stream they are rolled from. Everything else in the state is public (counts, bids, the reveal of the
 * last call, the trust record built from reveals). Nothing that leaves the state for a player (the
 * bots' input, the agent seat's candidates and prompt, the renderer's view of other seats) reads
 * another seat's `dice`: they all go through `seatView`, whose type has no field for them.
 *
 * Dice streams. Every seat rolls from its **own** RNG stream, seeded from (match seed, seat) alone
 * (`diceSeed`). No other seat's play, the table size or the bots' choices touch it, so a seat's dice
 * depend only on that seat's stream. That is the LAN seam of the design (class A, report 04 §5.5):
 * each peer can roll its own dice from a private seed, commit a hash of them at the start of the
 * round and reveal them on a call, without changing anything here but where `diceSeed` comes from.
 *
 * Reveal before settle (the contract for the net layer). Bids, turns and the wheel read only the
 * public counts, so a peer's copy of the state may hold anything in another seat's `dice` while the
 * cups are down (its own stream cannot roll them). Settling a call reads every seat's dice, so before
 * a peer applies a `call` or `exact` input, the net layer checks each revealed hand against that
 * seat's commitment and puts it in with `fillRevealed`; both peers then settle the same hands.
 * party-games.integration.test.ts plays a round that way.
 *
 * Table size. Hosts seat `opts.seats` (today `sudocade play` and the hub seat `meta.players.min`, two).
 * When the table should be bigger than the seats the host filled (`options.table`, or the default of
 * four for a match against bots), the extra seats are **house ducks**: bots the step plays itself
 * with the same bot code, from per-seat RNG streams kept in the state, so replays and both LAN peers
 * agree. Once the hub's Options offer a seat count, the host seats real bot seats and no house duck
 * is needed.
 */

import type { BotLevel, GameEvent, GameOpts, OptionValue } from '../../engine/contracts/index.js';
import { hash32, seedRng } from '../../engine/contracts/index.js';
import { CHARACTERS } from './characters.js';
import type { Bid, Rules } from './rules.js';
import { DEFAULT_RULES, MAX_DICE, MAX_PLAYERS, MIN_PLAYERS } from './rules.js';
import type { QbSetup } from './setup.js';

// ─── Timing (steps at SIM_HZ) ────────────────────────────────────────────────────────────────────

export const SIM_HZ = 30;
/** Cups rattle for this long at the start of a round. */
export const ROLL_FRAMES = 27;
/** Steps the cups take to lift on a call, before the count starts. */
export const LIFT_FRAMES = 12;
/** Steps after the count before the verdict lands. */
export const VERDICT_PAUSE = 10;
/** Steps after the verdict before the next round starts on its own. */
export const AUTO_NEXT = 84;
/** The same once the person is out of dice and only watches the bots finish. */
export const SPECTATE_NEXT = 36;
/** Steps after the match ends before "play again" is accepted. */
export const NEXT_DELAY = 24;
/** Steps the winner hops for once a match is over; then the picture rests. */
export const CHEER_FRAMES = 90;
/** Longest a bot thinks (bot.ts stays under it); the host idles once a person's turn outlasts it. */
export const MAX_THINK = 46;
/** Steps a speech bubble pops in for. */
export const POP_FRAMES = 6;
/** Default table for a match against bots when the host seats only two. */
export const DEFAULT_TABLE = 4;
/** What the start card offers a person first: a match that fits a break. The rows of the card make it longer. */
export const FIRST_TABLE = 3;
export const FIRST_DICE = 3;
/** Longest quip a provider seat may show, in code points. */
export const MAX_QUIP = 48;
/** Most entries the public log keeps. */
export const LOG_KEEP = 12;

/** Steps between two counted dice in a reveal of `count` matches (quicker when there are many). */
export function countStepFor(count: number): number {
  return Math.max(4, Math.min(9, Math.floor(90 / Math.max(1, count))));
}

// ─── Inputs ──────────────────────────────────────────────────────────────────────────────────────

/**
 * What a seat can do. `line` (optional on bids and calls, required on `say`) is an index into the
 * table talk (characters.ts `TALK`); only bots send it.
 * - `bid`: raise to `qty` dice showing `face`.
 * - `call`: Bluff! on the last bid. `exact`: the exact call (when the match allows it).
 * - `adjust`, `pick`, `confirm`: the bid wheel. `adjust` moves the seat's wheel by `dq` and `df`
 *   (faces wrap), `pick` sets either part, `confirm` bids what the wheel shows.
 * - `next`: on after a reveal, or a new match once one has ended.
 * - `say`: a canned line. `quip`: a provider's short line (cleaned again here; never changes play).
 * - `help`: shows or hides the how-to-play card for that seat.
 * - `setup`: a click on the match-setup card (setup.ts): `item` and `value` of the chip, an arrow or
 *   START. `pond` marks a click that would have hit the pond (a 'next') once the card is gone.
 * - `wide`: a click on the one wide button that stands where BID, BLUFF! and SPOT ON are, between them.
 * - `tap`: a click where play has nothing to click (it puts the rules away).
 *
 * `by` marks what the mouse did to a control of the table. An input is made without the state, so it
 * names what lies there during play; the step knows whether that is on the screen.
 */
export type QbInput =
  | { readonly kind: 'bid'; readonly qty: number; readonly face: number; readonly line?: number }
  | { readonly kind: 'call'; readonly line?: number; readonly by?: 'click' }
  | { readonly kind: 'exact'; readonly line?: number; readonly by?: 'click' }
  | { readonly kind: 'adjust'; readonly dq: number; readonly df: number; readonly by?: 'click' | 'wheel' }
  | { readonly kind: 'pick'; readonly qty?: number; readonly face?: number }
  | { readonly kind: 'confirm'; readonly by?: 'click' }
  | { readonly kind: 'next' }
  | { readonly kind: 'say'; readonly line: number }
  | { readonly kind: 'quip'; readonly text: string }
  | { readonly kind: 'help'; readonly by?: 'click' }
  | { readonly kind: 'setup'; readonly item: number; readonly value: number; readonly pond?: boolean }
  | { readonly kind: 'wide' }
  | { readonly kind: 'tap' };

// ─── State ───────────────────────────────────────────────────────────────────────────────────────

export type Phase = 'roll' | 'bid' | 'reveal' | 'over';

/** A bid on the table, with who made it. */
export interface TableBid extends Bid {
  readonly by: number;
}

/** A settled call (public: every cup is up). */
export interface CallRecord {
  readonly kind: 'bluff' | 'exact';
  /** The seat that called. */
  readonly by: number;
  /** The seat whose bid was called. */
  readonly against: number;
  readonly bid: TableBid;
  /** Matching dice on the table. */
  readonly count: number;
  readonly bidStood: boolean;
  readonly loser: number;
  readonly gainer: number;
  /** Every seat's dice as they were when the cups lifted (now public). */
  readonly hands: readonly (readonly number[])[];
  /** Steps between counted dice, and the step of the verdict (counted from the call). */
  readonly countStep: number;
  readonly verdictAt: number;
}

/** What a seat's speech bubble says. */
export interface Bubble {
  readonly kind: 'none' | 'bid' | 'call' | 'exact' | 'line' | 'quip';
  readonly qty: number;
  readonly face: number;
  /** Talk line index, or -1. */
  readonly line: number;
  readonly quip: string;
  /** Steps since it appeared (capped at 255), for the pop-in. */
  frames: number;
}

/** One entry of the public log (the side panel's history). */
export interface LogEntry {
  readonly round: number;
  readonly kind: 'bid' | 'call' | 'exact' | 'lose' | 'gain' | 'out' | 'win';
  readonly seat: number;
  readonly qty: number;
  readonly face: number;
  /** For calls: the count; for lose/gain: dice left. */
  readonly n: number;
}

/** The whole match. Plain data: hashed, saved and replayed by the host. */
export interface QbGame {
  readonly seed: number;
  readonly rules: Rules;
  /** Players at the table (2–6). */
  readonly n: number;
  /** Seats the step plays itself (house ducks), by seat. */
  readonly house: readonly boolean[];
  readonly houseLevel: BotLevel;
  /** Character (characters.ts index) per seat. */
  readonly cast: readonly number[];
  /** HIDDEN: each seat's dice this round. */
  dice: number[][];
  /** HIDDEN: each seat's own dice stream (sfc32 state). */
  readonly diceRng: Uint32Array[];
  /** The house ducks' decision streams (empty arrays for other seats). */
  readonly houseRng: Uint32Array[];
  /** Dice per seat (public). */
  counts: number[];
  phase: Phase;
  /** Steps since the phase began. */
  phaseFrames: number;
  /** Steps since the turn began. */
  turnFrames: number;
  /** Rounds started in this match (the round number shown is `round`). */
  round: number;
  /** Matches started (0 for the first). */
  match: number;
  turn: number;
  /** Seat that opened (or opens) this round. */
  starter: number;
  bid: TableBid | null;
  /** This round's bids, in order. */
  history: TableBid[];
  /** The call being revealed, or the last one (kept through 'over'). */
  call: CallRecord | null;
  /** Each seat's bid wheel: [qty, face]. */
  pick: [number, number][];
  bubbles: Bubble[];
  /** Seats in the order they went out. */
  out: number[];
  winner: number;
  /** Public trust record from reveals: bids seen per seat, and those the bidder held the face for. */
  told: number[];
  honest: number[];
  log: LogEntry[];
  /** Calls won per seat this match (result stats). */
  callsWon: number[];
  /** A seat already reacted to this reveal (bots say one line at most). */
  said: boolean[];
  helpOpen: boolean[];
  /** The match-setup card while it is up (setup.ts), else null. */
  setup: QbSetup | null;
  /** The level every bot plays at, chosen on the setup card (null: each seat's own level). */
  botLevel: BotLevel | null;
  /**
   * The person's seat in a local match (achievements go to it), else -1: previews and LAN matches
   * award none, since a LAN state must look the same on both peers.
   */
  readonly person: number;
  readonly attract: boolean;
  musicOn: boolean;
  events: GameEvent[];
}

// ─── Options ─────────────────────────────────────────────────────────────────────────────────────

/** Option keys read from `GameOpts.options` (the Options screen; all optional). */
export const OPTION = Object.freeze({
  /** boolean: wild ones (default true). */
  wild: 'wildOnes',
  /** boolean: the exact call (default true). */
  exact: 'exactCall',
  /** number 1–5: dice per player (default 5). */
  dice: 'dice',
  /** number 2–6: players at the table (default: the seats, or four against bots). */
  table: 'table',
  /** 'easy' | 'normal' | 'hard': house ducks' level (default: seat 1's level, else normal). */
  level: 'level',
} as const);

function boolOpt(v: OptionValue | undefined, d: boolean): boolean {
  return typeof v === 'boolean' ? v : d;
}

function intOpt(v: OptionValue | undefined, min: number, max: number): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : undefined;
}

function levelOf(v: unknown): BotLevel | undefined {
  return v === 'easy' || v === 'normal' || v === 'hard' ? v : undefined;
}

/** The rules a match plays with, from its options. */
export function rulesFrom(options: Readonly<Record<string, OptionValue>>): Rules {
  return Object.freeze({
    wild: boolOpt(options[OPTION.wild], DEFAULT_RULES.wild),
    exact: boolOpt(options[OPTION.exact], DEFAULT_RULES.exact),
    startDice: intOpt(options[OPTION.dice], 1, MAX_DICE) ?? DEFAULT_RULES.startDice,
  });
}

/** Players at the table for these opts (see the file comment). */
export function tableSize(opts: Pick<GameOpts, 'mode' | 'seats' | 'options'>): number {
  const seated = Math.max(1, Math.min(MAX_PLAYERS, opts.seats.length));
  const asked = intOpt(opts.options[OPTION.table], MIN_PLAYERS, MAX_PLAYERS);
  if (asked !== undefined) return Math.max(asked, Math.max(MIN_PLAYERS, seated));
  if (seated >= 3) return seated;
  return opts.mode === 'vs-ai' || opts.mode === 'attract' ? DEFAULT_TABLE : MIN_PLAYERS;
}

/** The seed of `seat`'s dice stream (the LAN seam: a peer would use a private seed here). */
export function diceSeed(matchSeed: number, seat: number): number {
  return hash32(`quack-bluff/dice/${matchSeed >>> 0}/${seat}`);
}

/**
 * Puts `seat`'s revealed dice into the state (the LAN reveal, see the file comment). Throws when the
 * hand does not fit the public count or holds a face outside 1–6: a peer's reveal is untrusted.
 */
export function fillRevealed(st: QbGame, seat: number, dice: readonly number[]): void {
  if (!Number.isInteger(seat) || seat < 0 || seat >= st.n) throw new Error(`fillRevealed: no seat ${seat}`);
  if (dice.length !== st.counts[seat]) throw new Error(`fillRevealed: seat ${seat} has ${st.counts[seat]} dice, not ${dice.length}`);
  if (dice.some((d) => !Number.isInteger(d) || d < 1 || d > 6)) throw new Error('fillRevealed: a face outside 1-6');
  st.dice[seat] = [...dice].sort((a, b) => a - b);
}

// ─── Init ────────────────────────────────────────────────────────────────────────────────────────

const NO_BUBBLE = (): Bubble => ({ kind: 'none', qty: 0, face: 0, line: -1, quip: '', frames: 255 });

/**
 * Whether a match opens on the setup card: a local match against bots (a person is seated) whose
 * host did not choose the table already. Previews, LAN and bot-only runs start at once.
 */
export function opensSetup(opts: Pick<GameOpts, 'mode' | 'seats' | 'options'>): boolean {
  return opts.mode === 'vs-ai' && opts.options[OPTION.table] === undefined && opts.seats.some((s) => s.kind === 'local');
}

/**
 * A fresh match. Deterministic in `(seed, opts)`; reads only `level` of the seats, and whether a
 * person sits at a vs-ai table (`opensSetup`); never a name.
 */
export function initQb(seed: number, opts: Pick<GameOpts, 'mode' | 'seats' | 'options'>): QbGame {
  const s = seed >>> 0;
  const short = opensSetup(opts);
  const asked = rulesFrom(opts.options);
  const rules: Rules = short && opts.options[OPTION.dice] === undefined ? Object.freeze({ ...asked, startDice: FIRST_DICE }) : asked;
  const n = short ? Math.max(FIRST_TABLE, Math.min(MAX_PLAYERS, opts.seats.length)) : tableSize(opts);
  const seated = Math.min(n, opts.seats.length);
  const house = Array.from({ length: n }, (_, p) => p >= seated);
  const houseLevel = levelOf(opts.options[OPTION.level]) ?? levelOf(opts.seats[1]?.level) ?? 'normal';
  // Characters: a seeded shuffle of the six, one per seat.
  const order = CHARACTERS.map((_, i) => i);
  let h = hash32(`quack-bluff/cast/${s}`);
  for (let i = order.length - 1; i > 0; i--) {
    h = hash32(`${h}/${i}`);
    const j = h % (i + 1);
    const t = order[i]!;
    order[i] = order[j]!;
    order[j] = t;
  }
  const st: QbGame = {
    seed: s,
    rules,
    n,
    house,
    houseLevel,
    cast: order.slice(0, n),
    dice: Array.from({ length: n }, () => []),
    diceRng: Array.from({ length: n }, (_, p) => seedRng(diceSeed(s, p))),
    houseRng: Array.from({ length: n }, (_, p) => (house[p] ? seedRng(hash32(`quack-bluff/house/${s}/${p}`)) : new Uint32Array(4))),
    counts: Array.from({ length: n }, () => rules.startDice),
    phase: 'roll',
    phaseFrames: 0,
    turnFrames: 0,
    round: 0,
    match: 0,
    turn: 0,
    starter: 0,
    bid: null,
    history: [],
    call: null,
    pick: Array.from({ length: n }, () => [1, 2] as [number, number]),
    bubbles: Array.from({ length: n }, NO_BUBBLE),
    out: [],
    winner: -1,
    told: Array.from({ length: n }, () => 0),
    honest: Array.from({ length: n }, () => 0),
    log: [],
    callsWon: Array.from({ length: n }, () => 0),
    said: Array.from({ length: n }, () => false),
    helpOpen: Array.from({ length: n }, () => false),
    setup: short ? { shown: 0, row: 0, table: n, level: houseLevel, wild: rules.wild, exact: rules.exact, dice: rules.startDice, seated: Math.max(MIN_PLAYERS, seated) } : null,
    botLevel: null,
    person: opts.mode === 'lan' || opts.mode === 'attract' ? -1 : opts.seats.findIndex((x) => x.kind === 'local'),
    attract: opts.mode === 'attract',
    musicOn: false,
    events: [],
  };
  return st;
}

export function emptyBubble(): Bubble {
  return NO_BUBBLE();
}

/** Dice on the table. */
export function totalDice(state: Pick<QbGame, 'counts'>): number {
  let t = 0;
  for (const c of state.counts) t += c;
  return t;
}

/** "Next round" (after a verdict) or "play again" (after a match) is taken now. */
export function canNext(st: Pick<QbGame, 'phase' | 'phaseFrames' | 'call'>): boolean {
  if (st.phase === 'reveal') return st.call !== null && st.phaseFrames > st.call.verdictAt;
  return st.phase === 'over' && st.phaseFrames >= NEXT_DELAY;
}

/**
 * The person at `seat` is out of dice while the others play on, and may go straight to the end. Not
 * in the first moment after the die is lost, when an Enter still means "next round".
 */
export function canSkip(st: Pick<QbGame, 'phase' | 'phaseFrames' | 'call' | 'counts' | 'person' | 'setup'>, seat: number): boolean {
  if (st.setup !== null || seat !== st.person || st.counts[seat] !== 0 || st.phase === 'over') return false;
  return st.phase !== 'reveal' || st.call === null || st.call.loser !== seat || st.phaseFrames >= st.call.verdictAt + NEXT_DELAY;
}

// ─── What a seat may know ────────────────────────────────────────────────────────────────────────

/**
 * Everything `seat` may know: its own dice, everybody's die counts, the bids, the public record of
 * past reveals. There is no field for another seat's dice while they are hidden; `reveal` holds the
 * last call's hands only once the cups are up (phase 'reveal' or 'over'), when everyone sees them.
 */
export interface SeatView {
  readonly seat: number;
  readonly n: number;
  readonly rules: Rules;
  readonly phase: Phase;
  readonly round: number;
  readonly turn: number;
  readonly starter: number;
  /** This seat's own dice (empty once out). */
  readonly own: readonly number[];
  readonly counts: readonly number[];
  readonly total: number;
  readonly bid: TableBid | null;
  readonly history: readonly TableBid[];
  readonly told: readonly number[];
  readonly honest: readonly number[];
  /** The last call, while its reveal is on the table (public), else null. */
  readonly reveal: CallRecord | null;
  readonly winner: number;
}

/** `seat`'s view of the match (the only way bots, agents and the renderer read the table). */
export function seatView(state: QbGame, seat: number): SeatView {
  const own = seat >= 0 && seat < state.n ? state.dice[seat]! : [];
  return {
    seat,
    n: state.n,
    rules: state.rules,
    phase: state.phase,
    round: state.round,
    turn: state.turn,
    starter: state.starter,
    own: [...own],
    counts: [...state.counts],
    total: totalDice(state),
    bid: state.bid,
    history: [...state.history],
    told: [...state.told],
    honest: [...state.honest],
    reveal: state.phase === 'reveal' || state.phase === 'over' ? state.call : null,
    winner: state.winner,
  };
}
