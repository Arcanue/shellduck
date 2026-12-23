/**
 * Chess on the engine: the match state and the pure `step`.
 *
 * A match is any number of games with a running tally. Each game starts on a short setup screen
 * (side, bot strength, clock) that seat 0 drives, is played to its end under the full rules
 * (logic.ts: the classic game's own rules, reused as they are), and ends with one result event from
 * the step's neutral point of view: outcome 'win' with the winning seat, or 'draw'.
 *
 * Every input names its seat and the step checks it: a seat can only move on its own turn, and only
 * a move from the position's legal list, so replays and LAN relays cannot sneak a move in.
 *
 * The state is plain data. The position is held as the start FEN plus the moves played; the board,
 * the legal moves and their SAN are kept beside it (derived, refreshed after every move) so that
 * drawing and input checks never run the move generator. A `Position` object for the rules lives in
 * a cache keyed by the state and is rebuilt from those two fields whenever it is missing or stale.
 *
 * Time is counted in steps (30 a second): think pauses, animations and the optional clocks. The
 * host stops stepping while the game is paused, so a paused clock does not run.
 */

import type { BotLevel, GameEvent, GameOpts, GameResultEvent, OptionValue, SeatInput } from '../../engine/contracts/index.js';
import { hash32 } from '../../engine/contracts/index.js';
import {
  BISHOP,
  BLACK,
  FLAG_CASTLE,
  KING,
  KNIGHT,
  PAWN,
  Position,
  QUEEN,
  ROOK,
  START_FEN,
  WHITE,
  gameStatus,
  insufficientMaterial,
  isCapture,
  legalMoves,
  moveFlags,
  moveFrom,
  movePromo,
  moveTo,
  parseSq,
  sanMoves,
  type Move,
  type Side,
} from './logic.js';
import { CHESS_ID } from './meta.js';

/** Steps per second (meta.simHz). */
export const SIM_HZ = 30;
/** Steps a moved piece takes to slide to its square. */
export const MOVE_ANIM = 6;
/** Steps after a game ends before "next" is accepted (lets the last move land and the result show). */
export const NEXT_DELAY = 20;
/** Steps a refused move or entry flashes for. */
export const BUMP_FRAMES = 12;
/** Steps a first "resign" stays armed, waiting for the second. */
export const RESIGN_WINDOW = 90;
/** Longest typed move ("exd8=Q+" is seven). */
export const TYPED_MAX = 8;

/** Cues (namespaced `chess/<name>`). */
export const CUE = Object.freeze({
  move: `${CHESS_ID}/move`,
  capture: `${CHESS_ID}/capture`,
  castle: `${CHESS_ID}/castle`,
  promote: `${CHESS_ID}/promote`,
  check: `${CHESS_ID}/check`,
  mate: `${CHESS_ID}/mate`,
  draw: `${CHESS_ID}/draw`,
  flag: `${CHESS_ID}/flag`,
  start: `${CHESS_ID}/start`,
  undo: `${CHESS_ID}/undo`,
  bump: `${CHESS_ID}/bump`,
  tick: `${CHESS_ID}/tick`,
} as const);

export const CUES = Object.freeze(Object.values(CUE));

/** Kit stand-ins until the game has its own sounds. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.move]: 'sfx.step',
  [CUE.capture]: 'sfx.hit',
  [CUE.castle]: 'sfx.land',
  [CUE.promote]: 'sfx.powerup',
  [CUE.check]: 'ui.toggle',
  [CUE.mate]: 'sfx.win',
  [CUE.draw]: 'sfx.land',
  [CUE.flag]: 'sfx.lose',
  [CUE.start]: 'ui.confirm',
  [CUE.undo]: 'ui.back',
  [CUE.bump]: 'ui.error',
  [CUE.tick]: 'sfx.countdown',
} as const);

/** Achievement ids (both are about the game, not a seat: the step never knows who is local). */
export const ACHIEVEMENT = Object.freeze({ stalemate: 'stalemate', marathon: 'marathon' } as const);
/** Plies a game must last for the marathon achievement (60 moves each). */
export const MARATHON_PLIES = 120;

// ─── Setup choices ───────────────────────────────────────────────────────────────────────────────

/** Side choices on the setup screen, in display order. */
export const SIDES = Object.freeze(['white', 'black', 'random'] as const);
export type SideChoice = (typeof SIDES)[number];
/** Bot strengths, in display order. */
export const LEVELS: readonly BotLevel[] = Object.freeze(['easy', 'normal', 'hard']);

/** A time control: minutes each, plus seconds added after every move. */
export interface ClockChoice {
  readonly id: string;
  readonly label: string;
  /** Steps each side starts with (0 = no clock). */
  readonly base: number;
  /** Steps added to a side's clock after its move. */
  readonly inc: number;
}

const clock = (id: string, label: string, minutes: number, incSeconds: number): ClockChoice => Object.freeze({ id, label, base: minutes * 60 * SIM_HZ, inc: incSeconds * SIM_HZ });

/** Time controls, in display order; the first (no clock) is the default. */
export const CLOCKS: readonly ClockChoice[] = Object.freeze([clock('off', 'Off', 0, 0), clock('3', '3 min', 3, 0), clock('5+3', '5 min +3 s', 5, 3), clock('10', '10 min', 10, 0), clock('15+10', '15 min +10 s', 15, 10)]);

/** Rows of the setup screen. */
export const SETUP_ROWS = Object.freeze(['side', 'level', 'clock', 'start'] as const);
export type SetupField = 'side' | 'level' | 'clock';
/** Values per setup field. */
export const SETUP_COUNTS: Readonly<Record<SetupField, number>> = Object.freeze({ side: SIDES.length, level: LEVELS.length, clock: CLOCKS.length });

// ─── Inputs ──────────────────────────────────────────────────────────────────────────────────────

export type Dir = 'up' | 'down' | 'left' | 'right';

/** What a pointer event did. */
export type Press = 'down' | 'up' | 'drag';

/** Buttons beside the board, by index. */
export const BUTTONS = Object.freeze(['undo', 'flip', 'resign'] as const);
export type ButtonId = (typeof BUTTONS)[number];

/**
 * What a step can be told (every input belongs to a seat):
 * - `play`: make the move from one square to another (`promo` names the piece when a pawn reaches
 *   the last rank: 2 knight, 3 bishop, 4 rook, 5 queen). Bots and agent seats play this way.
 * - `move`, `confirm`, `cancel`: the keyboard: the cursor (or the setup rows, or the promotion
 *   choice); confirm picks up or puts down at the cursor, plays a typed move, starts the game or the
 *   next one; cancel lets go of a piece, a promotion or a typed move.
 * - `type`, `erase`: characters of a move in algebraic notation ("Nf3", "exd5", "O-O", "e8=Q").
 * - `pointer`: a mouse button went down, moved or came up. It carries what the layout says is under
 *   it: a board cell as drawn (`cell`, row × 8 + column from the top left, whatever way the board is
 *   turned), a setup option (`opt`, field × 8 + value, or `OPT_START`) and a button (`btn`); -1 for
 *   none. The step decides which of them counts in the current phase.
 * - `promo`: choose the promotion piece. `set`: pick a setup value. `start`: begin the game.
 * - `undo`, `flip`, `resign`, `next`: take back, turn the board, resign (twice), go on after a game.
 */
export type ChessInput =
  | { readonly kind: 'play'; readonly from: number; readonly to: number; readonly promo: number }
  | { readonly kind: 'move'; readonly dir: Dir }
  | { readonly kind: 'confirm' }
  | { readonly kind: 'cancel' }
  | { readonly kind: 'type'; readonly text: string }
  | { readonly kind: 'erase' }
  | { readonly kind: 'pointer'; readonly press: Press; readonly cell: number; readonly opt: number; readonly btn: number }
  | { readonly kind: 'promo'; readonly piece: number }
  | { readonly kind: 'set'; readonly field: SetupField; readonly value: number }
  | { readonly kind: 'start' }
  | { readonly kind: 'undo' }
  | { readonly kind: 'flip' }
  | { readonly kind: 'resign' }
  | { readonly kind: 'next' };

/** `opt` code of the setup screen's Start button. */
export const OPT_START = 63;
/** The `opt` code of a setup value; `OPT_PREV` and `OPT_NEXT` as the value step to its neighbours. */
export const optCode = (field: SetupField, value: number): number => SETUP_ROWS.indexOf(field) * 8 + value;
export const OPT_PREV = 6;
export const OPT_NEXT = 7;

/** Promotion pieces in the order the picker shows them. */
export const PROMO_PIECES: readonly number[] = Object.freeze([QUEEN, ROOK, BISHOP, KNIGHT]);

// ─── State ───────────────────────────────────────────────────────────────────────────────────────

export type Phase = 'setup' | 'play' | 'over';

/** How a game ended. */
export type EndReason = 'checkmate' | 'stalemate' | 'fifty' | 'repetition' | 'insufficient' | 'resign' | 'time';
/** Reasons as numbers, for result stats (`stats.reason`). */
export const REASON_CODE: Readonly<Record<EndReason, number>> = Object.freeze({ checkmate: 1, stalemate: 2, fifty: 3, repetition: 4, insufficient: 5, resign: 6, time: 7 });

/** The whole match. Plain data: hashed, saved and replayed by the host. */
export interface ChessGame {
  readonly seed: number;
  /** An attract-mode match (picker preview): no setup screen, nobody to wait for. */
  readonly attract: boolean;
  /** Takebacks are on offer (against a bot only; never with a clock running). */
  readonly takeback: boolean;
  /** The setup screen is skipped (the host's options named a side). */
  readonly quick: boolean;
  phase: Phase;
  /** Games started before this one (game number = game + 1 once play begins). */
  game: number;
  /** The setup screen: chosen values (indexes into SIDES, LEVELS, CLOCKS) and the focused row. */
  setup: { side: number; level: number; clock: number; row: number };
  /** True once the player changed the bot strength here; until then the host's seat level stands. */
  levelChosen: boolean;
  /** Seat playing White in the current game. */
  whiteSeat: number;

  /** The position: where the game started and every move since (packed as in logic.ts). */
  startFen: string;
  moves: number[];
  /** The moves in algebraic notation, as played. */
  sans: string[];
  // Derived from the two fields above after every move:
  /** The current position as FEN. */
  fen: string;
  /** 64 squares, a8 first: 0 empty, positive White, negative Black (1 pawn … 6 king). */
  board: number[];
  /** Side to move: 1 White, -1 Black. */
  side: Side;
  /** Legal moves for the side to move, and their notation. */
  legal: number[];
  legalSan: string[];
  /** The side to move is in check. */
  check: boolean;
  /** Pieces captured so far (signed codes, in order). */
  captured: number[];

  // Per seat (index = seat):
  /** Keyboard cursor (a square). */
  cursor: [number, number];
  /** The square of the piece picked up, or -1. */
  selected: [number, number];
  /** While a mouse button holds a piece: the square it came from and the square it is over; -1. */
  dragFrom: [number, number];
  dragOver: [number, number];
  /** The pointer press that picked the piece up has not come up yet (so that release keeps it). */
  fresh: [boolean, boolean];
  /** A pawn waiting for its promotion piece: from, to (-1 for none) and the highlighted choice. */
  promoFrom: [number, number];
  promoTo: [number, number];
  promoPick: [number, number];
  /** The move being typed. */
  typed: [string, string];
  /** The board is turned for this seat (its own pieces at the top). */
  flip: [boolean, boolean];
  /** Steps left in which a second "resign" counts. */
  resignArmed: [number, number];
  /** Steps left of the "that does not work" flash. */
  bump: [number, number];

  /** How the game ended, and for whom: winning seat, -1 for a draw, -2 while playing. */
  reason: EndReason | null;
  winner: number;
  /** Games won by seat 0, by seat 1, and drawn. */
  tally: [number, number, number];

  /** The clock: steps each side started with (0 = none), the increment, and what each seat has left. */
  clockBase: number;
  clockInc: number;
  remaining: [number, number];

  /** Steps since the setup screen opened, since the turn began, since the last move, since the end. */
  setupFrames: number;
  turnFrames: number;
  moveFrames: number;
  overFrames: number;
  /** The last move's squares (-1 when none), for the highlight and the slide. */
  lastFrom: number;
  lastTo: number;

  /** Seat 0's best tally to beat this match (GameOpts.best outside LAN), and whether it was beaten. */
  readonly best: number;
  bestBeaten: boolean;
  musicOn: boolean;
  events: GameEvent[];
}

// ─── The position cache ──────────────────────────────────────────────────────────────────────────

interface Cached {
  readonly pos: Position;
  count: number;
  fen: string;
}

/** Rules objects by state: a cache of a pure function of (startFen, moves), never a second truth. */
const POSITIONS = new WeakMap<ChessGame, Cached>();

/** Replays `moves` from `startFen`. Throws when a move is not legal where it is played. */
export function replayPosition(startFen: string, moves: readonly number[]): Position {
  const pos = Position.fromFen(startFen);
  for (const m of moves) {
    if (!legalMoves(pos).includes(m)) throw new Error(`chess: move ${m} is not legal after ${pos.fen()}`);
    pos.make(m);
  }
  return pos;
}

/** The rules position of `state` (do not change it; make moves through `step`). */
export function positionOf(state: ChessGame): Position {
  const hit = POSITIONS.get(state);
  if (hit !== undefined && hit.count === state.moves.length && hit.fen === state.fen) return hit.pos;
  const pos = replayPosition(state.startFen, state.moves);
  POSITIONS.set(state, { pos, count: state.moves.length, fen: pos.fen() });
  return pos;
}

/**
 * Sets the game's position from a start FEN and the moves played since (saves). Throws when a move
 * is not legal where it is played.
 */
export function loadPosition(state: ChessGame, startFen: string, moves: readonly number[]): void {
  const pos = Position.fromFen(startFen);
  const sans: string[] = [];
  for (const m of moves) {
    const hit = sanMoves(pos).find((x) => x.move === m);
    if (hit === undefined) throw new Error(`chess: move ${m} is not legal after ${pos.fen()}`);
    sans.push(hit.san);
    pos.make(m);
  }
  state.startFen = startFen;
  state.moves = [...moves];
  state.sans = sans;
  sync(state, pos);
  const last = moves[moves.length - 1];
  state.lastFrom = last === undefined ? -1 : moveFrom(last);
  state.lastTo = last === undefined ? -1 : moveTo(last);
}

/** Refreshes everything derived from the position. */
function sync(state: ChessGame, pos: Position): void {
  const withSan = sanMoves(pos);
  state.fen = pos.fen();
  state.board = Array.from(pos.b);
  state.side = pos.turn;
  state.legal = withSan.map((x) => x.move);
  state.legalSan = withSan.map((x) => x.san);
  state.check = pos.inCheck();
  state.captured = pos.capturedPieces();
  POSITIONS.set(state, { pos, count: state.moves.length, fen: state.fen });
}

// ─── Reading the state ───────────────────────────────────────────────────────────────────────────

/** The seat playing `side`. */
export function seatOf(state: Pick<ChessGame, 'whiteSeat'>, side: Side): number {
  return side === WHITE ? state.whiteSeat : 1 - state.whiteSeat;
}

/** The side `seat` plays. */
export function sideOf(state: Pick<ChessGame, 'whiteSeat'>, seat: number): Side {
  return seat === state.whiteSeat ? WHITE : BLACK;
}

/** The seat to move. */
export function turnSeat(state: Pick<ChessGame, 'whiteSeat' | 'side'>): number {
  return seatOf(state, state.side);
}

/** True when `seat` sees the board with White at the bottom. */
export function whiteAtBottom(state: Pick<ChessGame, 'whiteSeat' | 'flip'>, seat: number): boolean {
  if (seat !== 0 && seat !== 1) return true;
  return (seat === state.whiteSeat) !== state.flip[seat]!;
}

/** The square drawn at board cell `cell` (row × 8 + column from the top left) for `seat`, and back. */
export function squareAtCell(state: Pick<ChessGame, 'whiteSeat' | 'flip'>, seat: number, cell: number): number {
  return whiteAtBottom(state, seat) ? cell : 63 - cell;
}
export const cellOfSquare = squareAtCell;

/** The clock in use, or undefined. */
export function clockOn(state: Pick<ChessGame, 'clockBase'>): boolean {
  return state.clockBase > 0;
}

const NORM = (s: string): string =>
  s
    .trim()
    .replace(/[+#!?]+$/g, '')
    .replace(/0/g, 'O')
    .replace(/=/g, '')
    .trim();

/**
 * The legal moves a typed entry could still become: those whose notation starts with it (ignoring
 * check marks and "="). Letter case decides first ("b" is the b-file, "B" a bishop); when nothing
 * matches that way, case is ignored. Also reads coordinate moves ("e2e4", "e7e8q").
 */
export function typedMatches(state: Pick<ChessGame, 'legal' | 'legalSan'>, text: string): number[] {
  const want = NORM(text);
  if (want === '') return [];
  const sans = state.legalSan.map(NORM);
  let hits = state.legal.filter((_, i) => sans[i]!.startsWith(want));
  if (hits.length === 0) {
    const lower = want.toLowerCase();
    hits = state.legal.filter((_, i) => sans[i]!.toLowerCase().startsWith(lower));
  }
  if (hits.length === 0) {
    const uci = /^([a-h][1-8])([a-h][1-8])?([qrbn])?$/i.exec(text.trim());
    if (uci !== null) {
      const from = parseSq(uci[1]!.toLowerCase());
      const to = uci[2] !== undefined ? parseSq(uci[2].toLowerCase()) : -1;
      const promo = uci[3] !== undefined ? ' pnbrqk'.indexOf(uci[3].toLowerCase()) : 0;
      hits = state.legal.filter((m) => moveFrom(m) === from && (to < 0 || moveTo(m) === to) && (promo === 0 || movePromo(m) === promo));
    }
  }
  return hits;
}

/**
 * The one legal move a typed entry stands for, or 0: its notation in full (check marks and "="
 * optional), or a coordinate move; a promotion typed without its piece is not a move yet.
 */
export function typedMove(state: Pick<ChessGame, 'legal' | 'legalSan'>, text: string): Move {
  const want = NORM(text);
  if (want === '') return 0;
  const sans = state.legalSan.map(NORM);
  const exact = state.legal.filter((_, i) => sans[i] === want);
  if (exact.length === 1) return exact[0]!;
  const uci = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i.exec(text.trim());
  if (uci !== null) {
    const from = parseSq(uci[1]!.toLowerCase());
    const to = parseSq(uci[2]!.toLowerCase());
    const promo = uci[3] !== undefined ? ' pnbrqk'.indexOf(uci[3].toLowerCase()) : 0;
    const hit = state.legal.filter((m) => moveFrom(m) === from && moveTo(m) === to && movePromo(m) === promo);
    if (hit.length === 1) return hit[0]!;
  }
  const lower = want.toLowerCase();
  const loose = state.legal.filter((_, i) => sans[i]!.toLowerCase() === lower);
  return loose.length === 1 ? loose[0]! : 0;
}

/** Characters a typed move may contain. */
export function isMoveChar(ch: string): boolean {
  return /^[a-hA-H1-8nNbBrRqQkKoO0xX=+#-]$/.test(ch);
}

// ─── Starting ────────────────────────────────────────────────────────────────────────────────────

function optionIndex(value: OptionValue | undefined, ids: readonly string[]): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < ids.length) return value;
  if (typeof value === 'string') return ids.indexOf(value.toLowerCase());
  return -1;
}

/**
 * A fresh match. Deterministic in `seed`, `opts.mode`, `opts.best`, `opts.options` (`side`: white,
 * black or random; `level`: easy, normal or hard; `clock`: one of the CLOCKS ids) and the seats'
 * `level` (never the peer-relative seat fields). Naming a side in the options skips the setup screen.
 */
export function initChess(seed: number, opts: Partial<Pick<GameOpts, 'mode' | 'best' | 'options' | 'seats'>>): ChessGame {
  const options = opts.options ?? {};
  const attract = opts.mode === 'attract';
  const side = optionIndex(options['side'], SIDES);
  const levelOpt = optionIndex(options['level'], LEVELS);
  const seatLevel = opts.seats?.[1]?.level ?? opts.seats?.[0]?.level ?? 'normal';
  const clockOpt = optionIndex(options['clock'], CLOCKS.map((c) => c.id));
  const best = opts.mode !== 'lan' && !attract && opts.best !== undefined && Number.isFinite(opts.best) ? Math.max(0, Math.floor(opts.best)) : -1;
  const state: ChessGame = {
    seed: seed >>> 0,
    attract,
    takeback: opts.mode !== 'lan' && !attract,
    quick: attract || side >= 0,
    phase: 'setup',
    game: 0,
    setup: { side: side >= 0 ? side : 0, level: levelOpt >= 0 ? levelOpt : LEVELS.indexOf(seatLevel), clock: clockOpt >= 0 ? clockOpt : 0, row: SETUP_ROWS.length - 1 },
    levelChosen: levelOpt >= 0,
    whiteSeat: 0,
    startFen: START_FEN,
    moves: [],
    sans: [],
    fen: START_FEN,
    board: [],
    side: WHITE,
    legal: [],
    legalSan: [],
    check: false,
    captured: [],
    cursor: [52, 12],
    selected: [-1, -1],
    dragFrom: [-1, -1],
    dragOver: [-1, -1],
    fresh: [false, false],
    promoFrom: [-1, -1],
    promoTo: [-1, -1],
    promoPick: [0, 0],
    typed: ['', ''],
    flip: [false, false],
    resignArmed: [0, 0],
    bump: [0, 0],
    reason: null,
    winner: -2,
    tally: [0, 0, 0],
    clockBase: 0,
    clockInc: 0,
    remaining: [0, 0],
    setupFrames: 0,
    turnFrames: 0,
    moveFrames: 255,
    overFrames: 0,
    lastFrom: -1,
    lastTo: -1,
    best,
    bestBeaten: false,
    musicOn: false,
    events: [],
  };
  sync(state, Position.fromFen(START_FEN));
  if (state.quick) begin(state);
  return state;
}

/** The seat that plays White in game `game` under a side choice (seat 0's choice). */
export function whiteSeatFor(seed: number, game: number, side: SideChoice): number {
  if (side === 'white') return 0;
  if (side === 'black') return 1;
  return hash32(`chess/side/${seed >>> 0}/${game}`) & 1;
}

/** The strength the bot of this match plays at: the setup screen's once chosen, else the host's. */
export function levelFor(state: Pick<ChessGame, 'levelChosen' | 'setup'>, hostLevel: BotLevel): BotLevel {
  return state.levelChosen ? (LEVELS[state.setup.level] ?? hostLevel) : hostLevel;
}

/** Leaves the setup screen: sets the board up and starts the clocks. */
function begin(state: ChessGame, fen: string = START_FEN): void {
  const choice = CLOCKS[state.setup.clock] ?? CLOCKS[0]!;
  state.phase = 'play';
  state.whiteSeat = whiteSeatFor(state.seed, state.game, SIDES[state.setup.side] ?? 'white');
  state.startFen = fen;
  state.moves = [];
  state.sans = [];
  sync(state, Position.fromFen(fen));
  // Each seat's cursor starts on its own king's pawn.
  const whiteCursor = parseSq('e2');
  const blackCursor = parseSq('e7');
  state.cursor = state.whiteSeat === 0 ? [whiteCursor, blackCursor] : [blackCursor, whiteCursor];
  state.selected = [-1, -1];
  state.dragFrom = [-1, -1];
  state.dragOver = [-1, -1];
  state.fresh = [false, false];
  state.promoFrom = [-1, -1];
  state.promoTo = [-1, -1];
  state.promoPick = [0, 0];
  state.typed = ['', ''];
  state.resignArmed = [0, 0];
  state.bump = [0, 0];
  state.reason = null;
  state.winner = -2;
  state.clockBase = choice.base;
  state.clockInc = choice.inc;
  state.remaining = [choice.base, choice.base];
  state.turnFrames = 0;
  state.moveFrames = 255;
  state.overFrames = 0;
  state.lastFrom = -1;
  state.lastTo = -1;
  if (!state.attract) state.events.push({ type: 'cue', cue: CUE.start });
}

/**
 * Starts the current game from `fen` instead of the usual array, keeping everything else (tests, the
 * title card and scripted previews). Not reachable from an input.
 */
export function setPosition(state: ChessGame, fen: string, whiteSeat = 0): void {
  begin(state, fen);
  state.whiteSeat = whiteSeat;
  state.cursor = whiteSeat === 0 ? [parseSq('e2'), parseSq('e7')] : [parseSq('e7'), parseSq('e2')];
  drainChess(state);
  const status = gameStatus(positionOf(state));
  if (status.over) finish(state, status.reason ?? 'stalemate', status.winner === 0 || status.winner === undefined ? -1 : seatOf(state, status.winner));
}

// ─── Step ────────────────────────────────────────────────────────────────────────────────────────

/** `GameModule.step`. */
export function stepChess(state: ChessGame, inputs: readonly SeatInput<ChessInput>[]): void {
  if (!state.musicOn) {
    state.musicOn = true;
    state.events.push({ type: 'music', track: 'bgm.calm' });
  }
  for (const si of inputs) apply(state, si.player, si.input);
  for (const seat of [0, 1] as const) {
    if (state.bump[seat] > 0) state.bump[seat]--;
    if (state.resignArmed[seat] > 0) state.resignArmed[seat]--;
  }
  if (state.phase === 'setup') {
    state.setupFrames = Math.min(state.setupFrames + 1, 0x7fff);
  } else if (state.phase === 'play') {
    state.turnFrames = Math.min(state.turnFrames + 1, 0x7fffff);
    if (state.moveFrames < 255) state.moveFrames++;
    if (clockOn(state)) tickClock(state);
  } else {
    state.overFrames = Math.min(state.overFrames + 1, 0x7fff);
    if (state.moveFrames < 255) state.moveFrames++;
  }
}

/** One step off the clock of the seat to move; its flag falls at zero. */
function tickClock(state: ChessGame): void {
  const seat = turnSeat(state);
  const left = state.remaining[seat]! - 1;
  state.remaining[seat] = Math.max(0, left);
  if (left <= 0) {
    // Time is up. It is a win for the other side unless that side could never mate (then a draw).
    const pos = positionOf(state);
    const other = 1 - seat;
    finish(state, 'time', canEverMate(pos, sideOf(state, other)) ? other : -1);
    return;
  }
  // The last ten seconds tick once a second.
  if (left <= 10 * SIM_HZ && left % SIM_HZ === 0) state.events.push({ type: 'cue', cue: CUE.tick, volume: 0.5 });
}

/** False when `side` has only its king, or its king and one minor piece: it cannot win on time. */
export function canEverMate(pos: Position, side: Side): boolean {
  let minors = 0;
  for (let sq = 0; sq < 64; sq++) {
    const p = pos.b[sq]! * side;
    if (p <= 0 || p === KING) continue;
    if (p === PAWN || p === ROOK || p === QUEEN) return true;
    minors++;
  }
  return minors >= 2;
}

/** `GameEvents.drain`. */
export function drainChess(state: ChessGame): readonly GameEvent[] {
  if (state.events.length === 0) return NO_EVENTS;
  const out = state.events;
  state.events = [];
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/**
 * Longest a bot waits on its turn before it moves: its search's node slices or its think pause
 * (bot.ts keeps both under this). Past it, it must be a person's turn.
 */
export const MAX_THINK = 190;

/**
 * `GameModule.idle`: nothing will change without input on the setup screen, once a finished game
 * has settled, or in play once the last move has landed and the turn has lasted longer than any bot
 * thinks (so it is a person's turn) with no clock running and no flash or armed resign counting
 * down. Attract matches never idle.
 */
export function chessIdle(state: ChessGame): boolean {
  if (state.attract) return false;
  if (state.bump[0] > 0 || state.bump[1] > 0 || state.resignArmed[0] > 0 || state.resignArmed[1] > 0) return false;
  if (state.phase === 'setup') return state.setupFrames > 2;
  if (state.phase === 'over') return state.overFrames > NEXT_DELAY + MOVE_ANIM;
  if (clockOn(state)) return false;
  return state.moveFrames > MOVE_ANIM && state.turnFrames > MAX_THINK + 2;
}

function apply(state: ChessGame, seat: number, input: ChessInput): void {
  if (seat !== 0 && seat !== 1) return;
  if (input === null || typeof input !== 'object') return;
  switch (state.phase) {
    case 'setup':
      // Seat 0 sets the game up (the local player against a bot; the host of a LAN match).
      if (seat === 0) applySetup(state, input);
      return;
    case 'over':
      applyOver(state, seat, input);
      return;
    default:
      applyPlay(state, seat, input);
  }
}

// ─── Setup ───────────────────────────────────────────────────────────────────────────────────────

function setValue(state: ChessGame, field: SetupField, value: number): void {
  const count = SETUP_COUNTS[field];
  if (!Number.isInteger(value) || value < 0 || value >= count) return;
  if (field === 'level' && state.setup.level !== value) state.levelChosen = true;
  state.setup[field] = value;
  state.setup.row = SETUP_ROWS.indexOf(field);
}

function applySetup(state: ChessGame, input: ChessInput): void {
  const rows = SETUP_ROWS.length;
  switch (input.kind) {
    case 'move': {
      const row = state.setup.row;
      if (input.dir === 'up') state.setup.row = (row + rows - 1) % rows;
      else if (input.dir === 'down') state.setup.row = (row + 1) % rows;
      else {
        const field = SETUP_ROWS[row];
        if (field === undefined || field === 'start') return;
        const count = SETUP_COUNTS[field];
        setValue(state, field, (state.setup[field] + (input.dir === 'left' ? count - 1 : 1)) % count);
      }
      return;
    }
    case 'set':
      if (input.field === 'side' || input.field === 'level' || input.field === 'clock') setValue(state, input.field, input.value);
      return;
    case 'pointer': {
      if (input.press !== 'down') return;
      if (input.opt === OPT_START) {
        begin(state);
        return;
      }
      const field = SETUP_ROWS[Math.floor(input.opt / 8)];
      if (!(input.opt >= 0) || field === undefined || field === 'start') return;
      const value = input.opt % 8;
      const count = SETUP_COUNTS[field];
      if (value === OPT_PREV) setValue(state, field, (state.setup[field] + count - 1) % count);
      else if (value === OPT_NEXT) setValue(state, field, (state.setup[field] + 1) % count);
      else setValue(state, field, value);
      return;
    }
    case 'confirm':
    case 'start':
      begin(state);
      return;
    default:
      return;
  }
}

// ─── After a game ────────────────────────────────────────────────────────────────────────────────

function applyOver(state: ChessGame, seat: number, input: ChessInput): void {
  switch (input.kind) {
    case 'flip':
      state.flip[seat] = !state.flip[seat];
      return;
    case 'pointer':
      if (input.press !== 'down') return;
      if (BUTTONS[input.btn] === 'flip') {
        state.flip[seat] = !state.flip[seat];
        return;
      }
      next(state);
      return;
    case 'confirm':
    case 'next':
    case 'start':
      next(state);
      return;
    default:
      return;
  }
}

/** Goes on after a finished game: back to the setup screen, or straight into the next game. */
function next(state: ChessGame): void {
  if (state.overFrames < NEXT_DELAY) return;
  state.game++;
  state.setupFrames = 0;
  state.setup.row = SETUP_ROWS.length - 1;
  if (state.quick) {
    // No setup screen: the sides swap from game to game unless the choice is "random".
    if (SIDES[state.setup.side] !== 'random') state.setup.side = SIDES[state.setup.side] === 'white' ? 1 : 0;
    begin(state);
    return;
  }
  state.phase = 'setup';
  state.reason = null;
  state.winner = -2;
  state.selected = [-1, -1];
  state.typed = ['', ''];
}

// ─── Play ────────────────────────────────────────────────────────────────────────────────────────

function applyPlay(state: ChessGame, seat: number, input: ChessInput): void {
  switch (input.kind) {
    case 'play':
      tryMove(state, seat, input.from, input.to, input.promo, false);
      return;
    case 'move':
      moveCursor(state, seat, input.dir);
      return;
    case 'confirm':
      confirm(state, seat);
      return;
    case 'cancel':
      cancel(state, seat);
      return;
    case 'type':
      typeText(state, seat, input.text);
      return;
    case 'erase':
      if (state.typed[seat] !== '') state.typed[seat] = state.typed[seat]!.slice(0, -1);
      else cancel(state, seat);
      return;
    case 'pointer':
      pointer(state, seat, input);
      return;
    case 'promo':
      choosePromotion(state, seat, input.piece);
      return;
    case 'undo':
      undo(state, seat);
      return;
    case 'flip':
      state.flip[seat] = !state.flip[seat];
      return;
    case 'resign':
      resign(state, seat);
      return;
    default:
      return;
  }
}

function bump(state: ChessGame, seat: number): void {
  state.bump[seat] = BUMP_FRAMES;
  state.events.push({ type: 'cue', cue: CUE.bump, volume: 0.6 });
}

function isSquare(sq: number): boolean {
  return Number.isInteger(sq) && sq >= 0 && sq < 64;
}

function ownPiece(state: ChessGame, seat: number, sq: number): boolean {
  return state.board[sq]! * sideOf(state, seat) > 0;
}

function clearHand(state: ChessGame, seat: number): void {
  state.selected[seat] = -1;
  state.dragFrom[seat] = -1;
  state.dragOver[seat] = -1;
  state.fresh[seat] = false;
  state.promoFrom[seat] = -1;
  state.promoTo[seat] = -1;
  state.promoPick[seat] = 0;
}

function moveCursor(state: ChessGame, seat: number, dir: Dir): void {
  if (state.promoTo[seat]! >= 0) {
    // The promotion choice: left and right walk the four pieces.
    const n = PROMO_PIECES.length;
    if (dir === 'left') state.promoPick[seat] = (state.promoPick[seat]! + n - 1) % n;
    else if (dir === 'right') state.promoPick[seat] = (state.promoPick[seat]! + 1) % n;
    return;
  }
  // The cursor moves the way it looks on this seat's board, and stops at the edges.
  const cell = cellOfSquare(state, seat, state.cursor[seat]!);
  let col = cell & 7;
  let row = cell >> 3;
  if (dir === 'left') col = Math.max(0, col - 1);
  else if (dir === 'right') col = Math.min(7, col + 1);
  else if (dir === 'up') row = Math.max(0, row - 1);
  else row = Math.min(7, row + 1);
  state.cursor[seat] = squareAtCell(state, seat, row * 8 + col);
}

function confirm(state: ChessGame, seat: number): void {
  if (state.promoTo[seat]! >= 0) {
    choosePromotion(state, seat, PROMO_PIECES[state.promoPick[seat]!] ?? QUEEN);
    return;
  }
  if (state.typed[seat] !== '') {
    submitTyped(state, seat);
    return;
  }
  const sq = state.cursor[seat]!;
  const held = state.selected[seat]!;
  if (held < 0) {
    if (ownPiece(state, seat, sq)) state.selected[seat] = sq;
    else bump(state, seat);
    return;
  }
  if (sq === held) {
    state.selected[seat] = -1;
    return;
  }
  if (ownPiece(state, seat, sq) && !isLegalTarget(state, seat, held, sq)) {
    state.selected[seat] = sq;
    return;
  }
  tryMove(state, seat, held, sq, 0, true);
}

function cancel(state: ChessGame, seat: number): void {
  if (state.typed[seat] !== '') {
    state.typed[seat] = '';
    return;
  }
  clearHand(state, seat);
}

function typeText(state: ChessGame, seat: number, text: string): void {
  if (typeof text !== 'string') return;
  for (const ch of text) {
    if (!isMoveChar(ch)) continue;
    // With the promotion choice open, a piece letter picks it.
    if (state.promoTo[seat]! >= 0) {
      const piece = ' pnbrq'.indexOf(ch.toLowerCase());
      if (piece >= KNIGHT) choosePromotion(state, seat, piece);
      continue;
    }
    if (state.typed[seat]!.length < TYPED_MAX) state.typed[seat] += ch;
  }
}

function submitTyped(state: ChessGame, seat: number): void {
  const text = state.typed[seat]!;
  if (turnSeat(state) !== seat) {
    bump(state, seat);
    return;
  }
  const m = typedMove(state, text);
  if (m === 0) {
    bump(state, seat);
    return;
  }
  state.typed[seat] = '';
  makeMove(state, seat, m);
}

function isLegalTarget(state: ChessGame, seat: number, from: number, to: number): boolean {
  if (turnSeat(state) !== seat) return false;
  return state.legal.some((m) => moveFrom(m) === from && moveTo(m) === to);
}

/**
 * Plays the move `from` → `to` for `seat` if it is legal. A pawn reaching the last rank without a
 * piece named opens the promotion choice instead. `loud` flashes and sounds a refusal.
 */
function tryMove(state: ChessGame, seat: number, from: number, to: number, promo: number, loud: boolean): boolean {
  if (state.phase !== 'play' || turnSeat(state) !== seat || !isSquare(from) || !isSquare(to)) {
    if (loud) bump(state, seat);
    return false;
  }
  const options = state.legal.filter((m) => moveFrom(m) === from && moveTo(m) === to);
  if (options.length === 0) {
    if (loud) bump(state, seat);
    return false;
  }
  if (movePromo(options[0]!) !== 0) {
    const chosen = options.find((m) => movePromo(m) === promo);
    if (chosen === undefined) {
      // Ask which piece.
      state.selected[seat] = from;
      state.promoFrom[seat] = from;
      state.promoTo[seat] = to;
      state.promoPick[seat] = 0;
      state.dragFrom[seat] = -1;
      state.dragOver[seat] = -1;
      return false;
    }
    makeMove(state, seat, chosen);
    return true;
  }
  makeMove(state, seat, options[0]!);
  return true;
}

function choosePromotion(state: ChessGame, seat: number, piece: number): void {
  const from = state.promoFrom[seat]!;
  const to = state.promoTo[seat]!;
  if (from < 0 || to < 0) return;
  if (!PROMO_PIECES.includes(piece)) return;
  const m = state.legal.find((x) => moveFrom(x) === from && moveTo(x) === to && movePromo(x) === piece);
  if (m === undefined || turnSeat(state) !== seat) {
    clearHand(state, seat);
    return;
  }
  makeMove(state, seat, m);
}

/** Plays a move already known to be legal for `seat`, and ends the game when it is over. */
function makeMove(state: ChessGame, seat: number, m: Move): void {
  const pos = positionOf(state);
  const index = state.legal.indexOf(m);
  const san = state.legalSan[index] ?? '';
  const capture = isCapture(pos, m);
  const castle = (moveFlags(m) & FLAG_CASTLE) !== 0;
  const promo = movePromo(m) !== 0;
  pos.make(m);
  state.moves.push(m);
  state.sans.push(san);
  sync(state, pos);
  state.lastFrom = moveFrom(m);
  state.lastTo = moveTo(m);
  state.moveFrames = 0;
  state.turnFrames = 0;
  state.cursor[seat] = moveTo(m);
  clearHand(state, seat);
  // The other seat keeps the piece it has picked up while waiting, unless it was just captured.
  const other = 1 - seat;
  const held = state.selected[other]!;
  if (held >= 0 && ownPiece(state, other, held)) {
    state.promoFrom[other] = -1;
    state.promoTo[other] = -1;
  } else clearHand(state, other);
  state.typed[seat] = '';
  state.resignArmed = [0, 0];
  if (clockOn(state)) state.remaining[seat] = state.remaining[seat]! + state.clockInc;
  const pan = ((moveTo(m) & 7) - 3.5) / 3.5;
  state.events.push({ type: 'cue', cue: promo ? CUE.promote : castle ? CUE.castle : capture ? CUE.capture : CUE.move, pan: pan * 0.5, pitch: seat === state.whiteSeat ? 0 : -3 });
  state.events.push({ type: 'stat', key: 'moves', delta: 1 });
  const status = gameStatus(pos);
  if (status.over) {
    finish(state, status.reason ?? 'stalemate', status.winner === 0 || status.winner === undefined ? -1 : seatOf(state, status.winner));
    return;
  }
  if (status.check) state.events.push({ type: 'cue', cue: CUE.check });
}

function finish(state: ChessGame, reason: EndReason, winner: number): void {
  state.phase = 'over';
  state.reason = reason;
  state.winner = winner;
  state.overFrames = 0;
  clearHand(state, 0);
  clearHand(state, 1);
  state.typed = ['', ''];
  state.resignArmed = [0, 0];
  const stats = { game: state.game + 1, moves: state.moves.length, reason: REASON_CODE[reason] };
  state.events.push({ type: 'stat', key: 'games', delta: 1 });
  if (winner >= 0) {
    state.tally[winner]!++;
    state.events.push({ type: 'cue', cue: reason === 'checkmate' ? CUE.mate : CUE.flag }, { type: 'score', player: winner, score: state.tally[winner]! });
    if (winner === 0 && state.best >= 0 && !state.bestBeaten && state.tally[0] > state.best) {
      state.bestBeaten = true;
      state.events.push({ type: 'best', player: 0, score: state.tally[0], previous: state.best });
    }
    if (state.moves.length >= MARATHON_PLIES) state.events.push({ type: 'achievement', id: ACHIEVEMENT.marathon });
    state.events.push({ type: 'result', outcome: 'win', winner, scores: [state.tally[0], state.tally[1]], stats });
  } else {
    state.tally[2]++;
    state.events.push({ type: 'cue', cue: CUE.draw }, { type: 'stat', key: 'draws', delta: 1 });
    if (reason === 'stalemate') state.events.push({ type: 'achievement', id: ACHIEVEMENT.stalemate });
    if (state.moves.length >= MARATHON_PLIES) state.events.push({ type: 'achievement', id: ACHIEVEMENT.marathon });
    state.events.push({ type: 'result', outcome: 'draw', scores: [state.tally[0], state.tally[1]], stats });
  }
}

/**
 * A pointer event on the board, the promotion choice or a button.
 * - Down on one of your pieces picks it up; down on a square it can go to plays the move; down
 *   anywhere else lets go.
 * - Moving with the button held carries the piece; letting go over another square plays the move
 *   there if it is legal, and puts the piece back if not.
 */
function pointer(state: ChessGame, seat: number, input: Extract<ChessInput, { kind: 'pointer' }>): void {
  if (input.press === 'down') {
    const button = BUTTONS[input.btn];
    // The take-back button is only drawn while there is a move to take back.
    if (button === 'undo') return canUndo(state, seat) ? undo(state, seat) : undefined;
    if (button === 'flip') {
      state.flip[seat] = !state.flip[seat];
      return;
    }
    if (button === 'resign') return resign(state, seat);
  }
  const cell = input.cell;
  if (!Number.isInteger(cell) || cell < 0 || cell > 63) {
    // Off the board: a press lets go of everything, a release drops the carried piece back.
    if (input.press === 'down') clearHand(state, seat);
    else if (input.press === 'up') {
      state.dragFrom[seat] = -1;
      state.dragOver[seat] = -1;
      state.fresh[seat] = false;
    } else state.dragOver[seat] = -1;
    return;
  }
  if (state.promoTo[seat]! >= 0) {
    // The four choices sit on the middle rows of the board as drawn, columns 2 to 5.
    if (input.press !== 'down') return;
    const col = cell & 7;
    const row = cell >> 3;
    if ((row === 3 || row === 4) && col >= 2 && col <= 5) choosePromotion(state, seat, PROMO_PIECES[col - 2]!);
    else clearHand(state, seat);
    return;
  }
  const sq = squareAtCell(state, seat, cell);
  const held = state.selected[seat]!;
  if (input.press === 'down') {
    state.cursor[seat] = sq;
    if (held >= 0 && sq !== held && isLegalTarget(state, seat, held, sq)) {
      tryMove(state, seat, held, sq, 0, false);
      return;
    }
    if (ownPiece(state, seat, sq)) {
      state.fresh[seat] = sq !== held;
      state.selected[seat] = sq;
      state.dragFrom[seat] = sq;
      state.dragOver[seat] = sq;
      return;
    }
    clearHand(state, seat);
    return;
  }
  const from = state.dragFrom[seat]!;
  if (from < 0) return;
  if (input.press === 'drag') {
    state.dragOver[seat] = sq;
    return;
  }
  // Up: a drop on another square plays the move; on its own square it keeps (or lets go of) the piece.
  state.dragFrom[seat] = -1;
  state.dragOver[seat] = -1;
  if (sq === from) {
    if (!state.fresh[seat]) state.selected[seat] = -1;
    state.fresh[seat] = false;
    return;
  }
  state.fresh[seat] = false;
  state.cursor[seat] = sq;
  tryMove(state, seat, from, sq, 0, false);
}

/** True when `seat` may take a move back right now. */
export function canUndo(state: ChessGame, seat: number): boolean {
  if (state.phase !== 'play' || !state.takeback || clockOn(state)) return false;
  return turnSeat(state) === seat ? state.moves.length >= 2 : state.moves.length >= 1;
}

/**
 * Takes back `seat`'s last move: on its own turn that is the reply and the move before it; while
 * the other side is still thinking, just the move it made.
 */
function undo(state: ChessGame, seat: number): void {
  if (!canUndo(state, seat)) {
    bump(state, seat);
    return;
  }
  const pos = positionOf(state);
  const plies = turnSeat(state) === seat ? 2 : 1;
  for (let i = 0; i < plies; i++) {
    pos.unmake();
    state.moves.pop();
    state.sans.pop();
  }
  sync(state, pos);
  const last = state.moves[state.moves.length - 1];
  state.lastFrom = last === undefined ? -1 : moveFrom(last);
  state.lastTo = last === undefined ? -1 : moveTo(last);
  state.moveFrames = 255;
  state.turnFrames = 0;
  clearHand(state, 0);
  clearHand(state, 1);
  state.typed = ['', ''];
  state.events.push({ type: 'cue', cue: CUE.undo }, { type: 'stat', key: 'takebacks', delta: 1 });
}

/** Resigning takes two presses within a few seconds. */
function resign(state: ChessGame, seat: number): void {
  if (state.phase !== 'play') return;
  if (state.resignArmed[seat]! > 0) {
    finish(state, 'resign', 1 - seat);
    return;
  }
  state.resignArmed[seat] = RESIGN_WINDOW;
}

// ─── Results ─────────────────────────────────────────────────────────────────────────────────────

/** Base XP of a finished game, by how it went for the local seat. */
export const CHESS_XP = Object.freeze({ win: 60, draw: 30, loss: 12 });
/** Plies a game must have lasted to earn anything, unless it ended in checkmate. */
export const XP_MIN_PLIES = 10;

/**
 * `GameEvents.xpFor`: a game won, drawn or lost by `player` (the local seat; results are neutral,
 * naming the `winner`). An abandoned game earns nothing (risk R15), and neither does one that ended
 * before it began (a resignation or a flag in the opening moves).
 */
export function chessXp(result: GameResultEvent, player = 0): number {
  if (result.outcome === 'abandoned') return 0;
  const moves = result.stats?.['moves'];
  const mate = result.stats?.['reason'] === REASON_CODE.checkmate;
  if (moves !== undefined && moves < XP_MIN_PLIES && !mate) return 0;
  if (result.outcome === 'draw') return CHESS_XP.draw;
  if (result.outcome === 'loss') return CHESS_XP.loss;
  if (result.outcome === 'win') return result.winner === undefined || result.winner === player ? CHESS_XP.win : CHESS_XP.loss;
  return 0;
}

/** True when neither side could mate even with help (the game is then already over as a draw). */
export function deadPosition(state: ChessGame): boolean {
  return insufficientMaterial(positionOf(state));
}
