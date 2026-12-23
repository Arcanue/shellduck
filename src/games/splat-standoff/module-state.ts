/**
 * Splat Standoff on the engine: the match state and the pure `step`.
 *
 * A match is best of three sets. A set starts with a placement round (both ducks secretly pick a
 * start spot), then planning rounds until a duck is drenched (rules.ts). Every round has two
 * separate steps with separate state, which is what the LAN commit-reveal protocol needs:
 *
 * 1. **Commit.** During 'place' and 'plan' each seat edits its own draft (cursor inputs) and locks
 *    it in: the plan goes to `commits[seat]` and stays there, unseen by the other seat (view.ts
 *    never shows it; `publicState` and `candidates` are built from the view). A `commit` input
 *    carries a whole plan (bots, agent seats, and a LAN peer's revealed plan); a `seal` input says a
 *    seat has committed elsewhere and its plan is still to come (a LAN peer's hash arrived).
 * 2. **Reveal.** Once both plans are in, `resolveRound` applies them and the public record of the
 *    round goes to `last` and `history`; the 'reveal' phase plays it back and then judges the set.
 *
 * The planning timer counts steps (15 s at 30 Hz by default): when it runs out, a seat that has
 * neither committed nor sealed gets the default plan ("stay and Brace"). Nothing here reads a clock.
 *
 * The first launch runs a short drill (`howto`): four lessons played with the real controls against
 * a scripted rival, then the match starts.
 */

import type { GameEvent, GameOpts, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { SPLAT_ID } from './meta.js';
import {
  FULL_ARENA,
  PELLETS,
  SETS_TO_WIN,
  arenaMask,
  arenaOf,
  defaultPlan,
  freshDuck,
  inArena,
  isLegalPlan,
  judgeSet,
  resolveRound,
  type ActionKind,
  type Arena,
  type Duck,
  type Plan,
  type RoundRecord,
  type SetVerdict,
} from './rules.js';

/** Steps per second (meta.simHz). */
export const SIM_HZ = 30;
/** Planning time per round, in seconds, unless the options say otherwise (0 = no timer). */
export const PLAN_SECONDS = 15;

/** Reveal timeline, in steps: ducks move and pop up, shots leave, shots land, the verdict is up. */
export const T_FIRE = 14;
export const T_LAND = 32;
export const T_DONE = 52;
/** A round with no Shoot or Lob has nothing to wait for. */
export const T_DONE_QUIET = 26;
/** Steps a finished reveal stays up before the next round starts by itself. */
export const REVEAL_HOLD = 120;
export const REVEAL_HOLD_ATTRACT = 30;
/** Steps before a set or match card accepts "next", and before an attract match moves on by itself. */
export const NEXT_DELAY = 20;
export const ATTRACT_NEXT = 80;
/** Longest a bot thinks before it locks in (bot.ts keeps under this). */
export const MAX_THINK = 40;
/** Steps a status note ("No pellets: Reload first") stays up. */
export const NOTE_FRAMES = 75;
/** Rounds of public history kept (a match rarely has more than fifty). */
export const HISTORY_MAX = 96;

/** Cues (namespaced `splat-standoff/<name>`). */
export const CUE = Object.freeze({
  lock: `${SPLAT_ID}/lock`,
  reveal: `${SPLAT_ID}/reveal`,
  shot: `${SPLAT_ID}/shot`,
  lob: `${SPLAT_ID}/lob`,
  splat: `${SPLAT_ID}/splat`,
  thunk: `${SPLAT_ID}/thunk`,
  plop: `${SPLAT_ID}/plop`,
  reload: `${SPLAT_ID}/reload`,
  dive: `${SPLAT_ID}/dive`,
  tick: `${SPLAT_ID}/tick`,
  round: `${SPLAT_ID}/round`,
  set: `${SPLAT_ID}/set`,
  match: `${SPLAT_ID}/match`,
  bump: `${SPLAT_ID}/bump`,
} as const);

export const CUES = Object.freeze(Object.values(CUE));

/** Kit stand-ins until the game has its own sounds. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.lock]: 'ui.confirm',
  [CUE.reveal]: 'sfx.countdown',
  [CUE.shot]: 'sfx.shoot',
  [CUE.lob]: 'sfx.jump',
  [CUE.splat]: 'sfx.hit',
  [CUE.thunk]: 'sfx.land',
  [CUE.plop]: 'sfx.step',
  [CUE.reload]: 'sfx.coin',
  [CUE.dive]: 'sfx.land',
  [CUE.tick]: 'sfx.countdown',
  [CUE.round]: 'sfx.step',
  [CUE.set]: 'sfx.powerup',
  [CUE.match]: 'sfx.win',
  [CUE.bump]: 'ui.error',
} as const);

/** Achievement ids (awarded in vs-AI matches, to the player's seat). */
export const ACHIEVEMENT = Object.freeze({
  ghost: 'ghost',
  mindReader: 'mind-reader',
  thunkThunk: 'thunk-thunk',
  lastFeather: 'last-feather',
} as const);

/** The four actions a draft can hold (a Dive is a spot two or more away; a start spot has no action). */
export type DraftAction = 'shoot' | 'brace' | 'reload' | 'lob';
export const DRAFT_ACTIONS: readonly DraftAction[] = Object.freeze(['shoot', 'brace', 'reload', 'lob']);

/** Where a click landed (surface-layout.ts): a near or far cover, an action button, LOCK IN, or elsewhere. */
export type TapZone = 'near' | 'far' | 'action' | 'lock' | 'none';
/** The drill's chips: `Drill` and `Skip it` on its first card, `Skip the drill` in the header of a lesson. */
export type DrillChip = 'drill' | 'skip' | 'leave';

/**
 * What a step can be told. Draft edits (`digit` … `tap`) change only the sender's own draft and are
 * never sent to a LAN peer; `commit`, `seal` and `next` are the inputs a peer relays.
 */
export type SplatInput =
  /** 1–5 on the focused bank: my spot, or the target. */
  | { readonly kind: 'digit'; readonly spot: number }
  /** ←/→ on the focused bank. */
  | { readonly kind: 'cursor'; readonly dir: -1 | 1 }
  /** Shift+←/→: aim the move two spots over (a Dive). */
  | { readonly kind: 'dive'; readonly dir: -1 | 1 }
  /** Which bank the cursor keys work on. */
  | { readonly kind: 'focus'; readonly bank: 'near' | 'far' | 'toggle' }
  | { readonly kind: 'action'; readonly action: DraftAction }
  /** Space: Shoot while planning, "next" on every card. */
  | { readonly kind: 'primary' }
  /** Right-click: drop the target (back to Brace). */
  | { readonly kind: 'clear' }
  /** A click, already mapped to what is drawn there; `chip` counts only while the drill shows that chip. */
  | { readonly kind: 'tap'; readonly zone: TapZone; readonly index: number; readonly chip?: DrillChip }
  /** Enter: lock the draft in; "next" on every card. */
  | { readonly kind: 'lock' }
  | { readonly kind: 'next' }
  /** A whole plan at once: bots, agent seats, a LAN peer's revealed plan. */
  | { readonly kind: 'commit'; readonly plan: Plan }
  /** The seat has committed elsewhere; its plan arrives later as `commit`. */
  | { readonly kind: 'seal' }
  /** H: the rules card. X: skip the drill. */
  | { readonly kind: 'help'; readonly cmd: 'toggle' | 'skip' };

export type Phase = 'howto' | 'place' | 'plan' | 'reveal' | 'set-over' | 'match-over';

/** A seat's plan in the making. */
export interface Draft {
  spot: number;
  action: DraftAction;
  target: number;
  /** The cursor keys work on the far bank (the target) rather than the near one (my spot). */
  far: boolean;
}

/** Why an input was refused, for the status line. */
export type NoteCode = '' | 'no-pellets' | 'no-charge' | 'full' | 'no-brace' | 'range' | 'locked' | 'lesson' | 'late';

/** Per-seat counters of a match. */
export interface SeatStats {
  shots: number;
  hits: number;
  blocks: number;
  lobs: number;
  /** Rounds this seat locked a plan in itself (not the timer). */
  acted: number;
  /** Timer defaults. */
  late: number;
  /** Rounds in a row it stayed hidden, hits in a row, blocks this set (achievements). */
  hiddenRun: number;
  hitRun: number;
  setBlocks: number;
  ghost: boolean;
}

function freshStats(): SeatStats {
  return { shots: 0, hits: 0, blocks: 0, lobs: 0, acted: 0, late: 0, hiddenRun: 0, hitRun: 0, setBlocks: 0, ghost: false };
}

/** Lessons of the drill: 0 intro card, 1 start spot, 2 Shoot, 3 Brace, 4 Lob, 5 closing card. */
export const HOWTO_INTRO = 0;
export const HOWTO_PLACE = 1;
export const HOWTO_SHOOT = 2;
export const HOWTO_BRACE = 3;
export const HOWTO_LOB = 4;
export const HOWTO_OUTRO = 5;

/** The whole match. Plain data: hashed, saved and replayed by the host. */
export interface SplatGame {
  readonly seed: number;
  /** An attract-mode match (picker preview): bots in both seats, cards move on by themselves. */
  readonly attract: boolean;
  /** Planning time in steps; 0 = no timer. */
  readonly planFrames: number;
  /** The one human seat of a vs-AI match (achievements, the drill, the timer pausing under the rules card), else -1. */
  readonly soloSeat: number;
  phase: Phase;
  /** Steps since the phase began. */
  phaseFrames: number;
  /** Matches finished in this session. */
  match: number;
  /** Sets finished in this match, the round within the set (0 = placement), and whether it is Last Feather. */
  set: number;
  round: number;
  lastFeather: boolean;
  /** Last Feathers played in this set. */
  suddenDeaths: number;
  sets: [number, number];
  ducks: [Duck, Duck];
  /** `masks[seat]`: the spots that seat may be on, as its rival sees it (common knowledge). */
  masks: [number, number];
  /** Step 1, hidden: each seat's locked plan for this round. */
  commits: [Plan | null, Plan | null];
  sealed: [boolean, boolean];
  /** The timer ran out on the seat this round. */
  late: [boolean, boolean];
  drafts: [Draft, Draft];
  /** Step 2, public: the round on show (and the last one resolved), and where the ducks stood before it. */
  last: RoundRecord | null;
  from: [number, number];
  history: RoundRecord[];
  /** How the set stands after the round on show (applied when the reveal ends). */
  verdict: SetVerdict;
  setWinner: number;
  matchWinner: number;
  stats: [SeatStats, SeatStats];
  note: [NoteCode, NoteCode];
  noteAge: [number, number];
  /** The rules card is open for the seat. */
  help: [boolean, boolean];
  /** Lesson of the drill, or -1 outside it. */
  howto: number;
  musicOn: boolean;
  events: GameEvent[];
}

const CONTINUE: SetVerdict = Object.freeze({ kind: 'continue' });

export function arenaNow(state: Pick<SplatGame, 'lastFeather'>): Arena {
  return arenaOf(state.lastFeather);
}

function freshDraft(duck: Duck, arena: Arena, target: number): Draft {
  const mid = (arena.lo + arena.hi) >> 1;
  const fallback = defaultPlan(duck, arena);
  return {
    spot: duck.pos < 0 ? mid : duck.pos,
    action: fallback.action === 'reload' ? 'reload' : fallback.action === 'shoot' ? 'shoot' : 'brace',
    target: inArena(arena, target) ? target : mid,
    far: false,
  };
}

/** Options a match reads: `planSeconds` (0 or 5–60) and `howto` ('auto', 'on', 'off'). */
function planFramesOf(opts: Partial<Pick<GameOpts, 'options' | 'mode'>>): number {
  if (opts.mode === 'attract') return 0;
  const v = opts.options?.['planSeconds'];
  if (typeof v !== 'number' || !Number.isFinite(v)) return PLAN_SECONDS * SIM_HZ;
  if (v <= 0) return 0;
  return Math.round(Math.min(60, Math.max(5, v))) * SIM_HZ;
}

function wantsHowto(opts: Partial<Pick<GameOpts, 'options' | 'mode' | 'best'>>): boolean {
  if (opts.mode !== undefined && opts.mode !== 'vs-ai') return false;
  const v = opts.options?.['howto'];
  if (v === 'off' || v === false) return false;
  if (v === 'on' || v === true) return true;
  // The hub passes the player's best score once a match (or the drill) has been finished.
  return opts.best === undefined;
}

/** A fresh match. Deterministic in its arguments. */
export function initSplat(seed: number, opts: Partial<Pick<GameOpts, 'mode' | 'options' | 'best'>> = {}): SplatGame {
  const state: SplatGame = {
    seed: seed >>> 0,
    attract: opts.mode === 'attract',
    planFrames: planFramesOf(opts),
    soloSeat: opts.mode === undefined || opts.mode === 'vs-ai' ? 0 : -1,
    phase: 'place',
    phaseFrames: 0,
    match: 0,
    set: 0,
    round: 0,
    lastFeather: false,
    suddenDeaths: 0,
    sets: [0, 0],
    ducks: [freshDuck(FULL_ARENA), freshDuck(FULL_ARENA)],
    masks: [arenaMask(FULL_ARENA), arenaMask(FULL_ARENA)],
    commits: [null, null],
    sealed: [false, false],
    late: [false, false],
    drafts: [freshDraft(freshDuck(FULL_ARENA), FULL_ARENA, 2), freshDraft(freshDuck(FULL_ARENA), FULL_ARENA, 2)],
    last: null,
    from: [-1, -1],
    history: [],
    verdict: CONTINUE,
    setWinner: -1,
    matchWinner: -1,
    stats: [freshStats(), freshStats()],
    note: ['', ''],
    noteAge: [0, 0],
    help: [false, false],
    howto: -1,
    musicOn: false,
    events: [],
  };
  if (wantsHowto(opts)) {
    state.howto = HOWTO_INTRO;
    state.phase = 'howto';
  }
  return state;
}

// ─── Starting sets, rounds and matches ───────────────────────────────────────────────────────────

function startArena(state: SplatGame, lastFeather: boolean): void {
  const arena = arenaOf(lastFeather);
  state.lastFeather = lastFeather;
  state.round = 0;
  state.ducks = [freshDuck(arena), freshDuck(arena)];
  state.masks = [arenaMask(arena), arenaMask(arena)];
  state.verdict = CONTINUE;
  beginPlanning(state, 'place');
}

function beginPlanning(state: SplatGame, phase: 'place' | 'plan'): void {
  const arena = arenaNow(state);
  state.phase = phase;
  state.phaseFrames = 0;
  state.commits = [null, null];
  state.sealed = [false, false];
  state.late = [false, false];
  state.drafts = [freshDraft(state.ducks[0], arena, state.drafts[0].target), freshDraft(state.ducks[1], arena, state.drafts[1].target)];
}

function startSet(state: SplatGame): void {
  state.suddenDeaths = 0;
  state.setWinner = -1;
  state.last = null;
  for (const s of state.stats) {
    s.hiddenRun = 0;
    s.setBlocks = 0;
    s.ghost = false;
  }
  startArena(state, false);
}

function startMatch(state: SplatGame): void {
  state.set = 0;
  state.sets = [0, 0];
  state.matchWinner = -1;
  state.history = [];
  state.stats = [freshStats(), freshStats()];
  state.howto = -1;
  state.help = [false, false];
  startSet(state);
  state.events.push({ type: 'cue', cue: CUE.round });
}

/** A seat's score in the match so far: 100 a set, 10 a splat. */
export function scoreOf(state: Pick<SplatGame, 'sets' | 'stats'>, seat: number): number {
  return (state.sets[seat] ?? 0) * 100 + (state.stats[seat]?.hits ?? 0) * 10;
}

// ─── The step ────────────────────────────────────────────────────────────────────────────────────

/** `GameModule.step`. */
export function stepSplat(state: SplatGame, inputs: readonly SeatInput<SplatInput>[]): void {
  if (!state.musicOn) {
    state.musicOn = true;
    state.events.push({ type: 'music', track: 'bgm.party' });
  }
  for (const si of inputs) if (si.player === 0 || si.player === 1) apply(state, si.player, si.input);
  for (let seat = 0; seat < 2; seat++) {
    if (state.note[seat] !== '' && ++state.noteAge[seat]! > NOTE_FRAMES) state.note[seat] = '';
  }
  switch (state.phase) {
    case 'place':
    case 'plan':
      tickPlanning(state);
      break;
    case 'reveal':
      tickReveal(state);
      break;
    case 'set-over':
    case 'match-over':
      state.phaseFrames = Math.min(state.phaseFrames + 1, 0x7fff);
      if (state.attract && state.phaseFrames >= ATTRACT_NEXT) next(state);
      break;
    default:
      state.phaseFrames = Math.min(state.phaseFrames + 1, 0x7fff);
  }
}

/** `GameEvents.drain`. */
export function drainSplat(state: SplatGame): readonly GameEvent[] {
  if (state.events.length === 0) return NO_EVENTS;
  const out = state.events;
  state.events = [];
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/** True while the planning timer runs for this state. */
export function timerRuns(state: SplatGame): boolean {
  if (state.planFrames <= 0 || state.howto >= 0) return false;
  if (state.phase !== 'place' && state.phase !== 'plan') return false;
  // Against the computer the rules card stops the clock; between two people it cannot.
  return !(state.soloSeat >= 0 && state.help[state.soloSeat] === true);
}

/** Steps left on the planning timer, or -1 when none runs. */
export function timeLeft(state: SplatGame): number {
  return timerRuns(state) ? Math.max(0, state.planFrames - state.phaseFrames) : -1;
}

function tickPlanning(state: SplatGame): void {
  const running = timerRuns(state);
  const paused = state.planFrames > 0 && state.howto < 0 && !running;
  if (!paused) state.phaseFrames = Math.min(state.phaseFrames + 1, 0x7fff);
  if (running) {
    const left = state.planFrames - state.phaseFrames;
    if (left > 0 && left <= 3 * SIM_HZ && left % SIM_HZ === 0) state.events.push({ type: 'cue', cue: CUE.tick, pitch: 3 - left / SIM_HZ });
    if (left <= 0) {
      const arena = arenaNow(state);
      for (let seat = 0; seat < 2; seat++) {
        if (state.commits[seat] !== null || state.sealed[seat]) continue;
        state.commits[seat] = defaultPlan(state.ducks[seat]!, arena);
        state.late[seat] = true;
        state.stats[seat]!.late++;
        setNote(state, seat, 'late');
      }
    }
  }
  if (state.commits[0] !== null && state.commits[1] !== null) resolve(state);
}

/** Steps the reveal of `record` animates for. */
export function revealLength(record: RoundRecord | null): number {
  if (record === null) return 0;
  const fired = record.sides.some((s) => s.action === 'shoot' || s.action === 'lob');
  return fired ? T_DONE : T_DONE_QUIET;
}

function tickReveal(state: SplatGame): void {
  const before = state.phaseFrames;
  state.phaseFrames = Math.min(before + 1, 0x7fff);
  revealCues(state, before, state.phaseFrames);
  const hold = state.attract ? REVEAL_HOLD_ATTRACT : REVEAL_HOLD;
  // The drill waits for the player; a match moves on by itself.
  if (state.howto < 0 && state.phaseFrames >= revealLength(state.last) + hold) afterReveal(state);
}

/** The cues of the reveal's beats that lie in (from, to]. */
function revealCues(state: SplatGame, from: number, to: number): void {
  const rec = state.last;
  if (rec === null) return;
  const due = (t: number): boolean => from < t && t <= to;
  for (let seat = 0; seat < 2; seat++) {
    const side = rec.sides[seat]!;
    const pan = seat === 0 ? -0.3 : 0.3;
    if (due(4)) {
      if (side.action === 'reload') state.events.push({ type: 'cue', cue: CUE.reload, pan });
      if (side.action === 'dive') state.events.push({ type: 'cue', cue: CUE.dive, pan });
    }
    if (due(T_FIRE)) {
      if (side.action === 'shoot') state.events.push({ type: 'cue', cue: CUE.shot, pan });
      if (side.action === 'lob') state.events.push({ type: 'cue', cue: CUE.lob, pan });
    }
    if (due(T_LAND)) {
      if (side.result === 'hit') state.events.push({ type: 'cue', cue: CUE.splat, pan: -pan });
      else if (side.result === 'blocked') state.events.push({ type: 'cue', cue: CUE.thunk, pan: -pan });
      else if (side.result === 'miss' || side.result === 'near') state.events.push({ type: 'cue', cue: CUE.plop, pan: -pan, volume: 0.7 });
    }
  }
}

function setNote(state: SplatGame, seat: number, code: NoteCode): void {
  state.note[seat] = code;
  state.noteAge[seat] = 0;
}

function bump(state: SplatGame, seat: number, code: NoteCode): void {
  setNote(state, seat, code);
  state.events.push({ type: 'cue', cue: CUE.bump, volume: 0.6 });
}

// ─── Inputs ──────────────────────────────────────────────────────────────────────────────────────

/**
 * True when `seat` may move the reveal and the set and match cards on: the human seat of a match
 * against the computer, or either seat when no seat is the solo player (between two people).
 */
export function pacesShow(state: Pick<SplatGame, 'soloSeat'>, seat: number): boolean {
  return state.soloSeat < 0 || seat === state.soloSeat;
}

function apply(state: SplatGame, seat: number, input: SplatInput): void {
  if (input === null || typeof input !== 'object') return;
  if (input.kind === 'help') {
    applyHelp(state, seat, input.cmd);
    return;
  }
  if (state.help[seat]) {
    // Any "go on" key closes the rules card; nothing else gets through it.
    if (input.kind === 'lock' || input.kind === 'next' || input.kind === 'primary' || input.kind === 'tap') state.help[seat] = false;
    return;
  }
  const chip = input.kind === 'tap' ? input.chip : undefined;
  if (chip === 'leave' && state.howto > HOWTO_INTRO && state.howto < HOWTO_OUTRO) {
    applyHelp(state, seat, 'skip');
    return;
  }
  const goOn = input.kind === 'lock' || input.kind === 'next' || input.kind === 'primary' || input.kind === 'tap';
  // Against the computer only the player paces the show: a bot or agent seat (Claude, Codex) cannot
  // cut the reveal short, skip a set card or start a new match.
  if ((state.phase === 'reveal' || state.phase === 'set-over' || state.phase === 'match-over') && !pacesShow(state, seat)) return;
  switch (state.phase) {
    case 'howto':
      if (state.phaseFrames < NEXT_DELAY / 2 || seat !== state.soloSeat) return;
      if (state.howto !== HOWTO_INTRO) {
        if (goOn) endDrill(state, seat);
      } else if (input.kind === 'clear' || chip === 'skip') endDrill(state, seat);
      // The card asks a question: a click answers it only on one of its two chips.
      else if (input.kind === 'tap' ? chip === 'drill' : goOn) beginDrill(state);
      return;
    case 'reveal':
      if (!goOn) return;
      if (state.phaseFrames < revealLength(state.last)) {
        // First press: jump to the end of the animation (its cues still play).
        const before = state.phaseFrames;
        state.phaseFrames = revealLength(state.last);
        revealCues(state, before, state.phaseFrames);
      } else afterReveal(state);
      return;
    case 'set-over':
    case 'match-over':
      if (goOn && state.phaseFrames >= NEXT_DELAY) next(state);
      return;
    default:
      applyPlanning(state, seat, input);
  }
}

function applyHelp(state: SplatGame, seat: number, cmd: 'toggle' | 'skip'): void {
  if (cmd === 'skip') {
    if (state.howto >= 0 && seat === state.soloSeat) endDrill(state, seat);
    return;
  }
  // The drill is its own help.
  if (state.howto >= 0) return;
  state.help[seat] = !state.help[seat];
}

function applyPlanning(state: SplatGame, seat: number, input: SplatInput): void {
  if (input.kind === 'seal') {
    if (state.commits[seat] === null) state.sealed[seat] = true;
    return;
  }
  if (input.kind === 'commit') {
    commit(state, seat, input.plan, true);
    return;
  }
  if (state.commits[seat] !== null || state.sealed[seat]) {
    if (input.kind === 'lock') setNote(state, seat, 'locked');
    return;
  }
  const arena = arenaNow(state);
  const duck = state.ducks[seat]!;
  const draft = state.drafts[seat]!;
  const placing = state.phase === 'place';
  const setSpot = (spot: number): void => {
    if (!inArena(arena, spot)) return bump(state, seat, 'range');
    draft.spot = spot;
    draft.far = false;
  };
  const setAction = (action: DraftAction): void => {
    if (placing) return;
    if (action === 'shoot' && duck.pellets <= 0) return bump(state, seat, 'no-pellets');
    if (action === 'lob' && duck.charge <= 0) return bump(state, seat, 'no-charge');
    if (action === 'reload' && duck.pellets >= PELLETS) return bump(state, seat, 'full');
    if (action === 'brace' && arena.lastFeather) return bump(state, seat, 'no-brace');
    draft.action = action;
    draft.far = action === 'shoot' || action === 'lob';
  };
  const setTarget = (spot: number): void => {
    if (placing) return;
    if (!inArena(arena, spot)) return bump(state, seat, 'range');
    if (draft.action !== 'shoot' && draft.action !== 'lob') {
      if (duck.pellets > 0) draft.action = 'shoot';
      else if (duck.charge > 0) draft.action = 'lob';
      else return bump(state, seat, 'no-pellets');
    }
    draft.target = spot;
    draft.far = true;
  };
  switch (input.kind) {
    case 'digit':
      if (draft.far && !placing) setTarget(input.spot);
      else setSpot(input.spot);
      return;
    case 'cursor': {
      const dir = input.dir === -1 ? -1 : 1;
      if (draft.far && !placing) setTarget(Math.min(arena.hi, Math.max(arena.lo, draft.target + dir)));
      else setSpot(Math.min(arena.hi, Math.max(arena.lo, draft.spot + dir)));
      return;
    }
    case 'dive': {
      if (placing) return;
      const dir = input.dir === -1 ? -1 : 1;
      // From the spot the duck stands on: two over, or as far as the bank goes that way.
      const spot = draft.spot === duck.pos + 2 * dir ? duck.pos + 3 * dir : duck.pos + 2 * dir;
      setSpot(inArena(arena, spot) ? spot : duck.pos + 2 * dir);
      return;
    }
    case 'focus':
      if (placing) return;
      draft.far = input.bank === 'toggle' ? !draft.far : input.bank === 'far';
      return;
    case 'action':
      if (DRAFT_ACTIONS.includes(input.action)) setAction(input.action);
      return;
    case 'primary':
      setAction('shoot');
      return;
    case 'clear':
      if (placing) return;
      draft.far = false;
      if (draft.action === 'shoot' || draft.action === 'lob') draft.action = arena.lastFeather ? (duck.pellets < PELLETS ? 'reload' : 'shoot') : 'brace';
      return;
    case 'tap':
      if (input.zone === 'near') setSpot(input.index);
      else if (input.zone === 'far') setTarget(input.index);
      else if (input.zone === 'action') {
        const action = DRAFT_ACTIONS[input.index];
        if (action !== undefined) setAction(action);
      } else if (input.zone === 'lock') commit(state, seat, draftPlan(state, seat), false);
      return;
    case 'lock':
      commit(state, seat, draftPlan(state, seat), false);
      return;
    default:
      return;
  }
}

/** The plan a draft stands for, for a duck standing on `duck.pos`. */
export function planOfDraft(draft: Readonly<Draft>, duck: Readonly<Pick<Duck, 'pos'>>): Plan {
  if (duck.pos < 0) return { spot: draft.spot, action: 'place', target: -1 };
  if (Math.abs(draft.spot - duck.pos) >= 2) return { spot: draft.spot, action: 'dive', target: -1 };
  const aims = draft.action === 'shoot' || draft.action === 'lob';
  return { spot: draft.spot, action: draft.action, target: aims ? draft.target : -1 };
}

/** The plan a seat's draft stands for right now. */
export function draftPlan(state: Pick<SplatGame, 'drafts' | 'ducks'>, seat: number): Plan {
  return planOfDraft(state.drafts[seat]!, state.ducks[seat]!);
}

function whyIllegal(duck: Duck, arena: Arena, plan: Plan): NoteCode {
  if (plan.action === 'shoot' && duck.pellets <= 0) return 'no-pellets';
  if (plan.action === 'lob' && duck.charge <= 0) return 'no-charge';
  if (plan.action === 'reload' && duck.pellets >= PELLETS) return 'full';
  if (plan.action === 'brace' && arena.lastFeather) return 'no-brace';
  return 'range';
}

function commit(state: SplatGame, seat: number, plan: Plan, whole: boolean): void {
  if (state.commits[seat] !== null) return;
  const arena = arenaNow(state);
  const duck = state.ducks[seat]!;
  if (!isLegalPlan(duck, arena, plan)) {
    // A whole plan from outside (a peer, a provider) that is not legal is dropped: the timer decides.
    if (!whole) bump(state, seat, whyIllegal(duck, arena, plan));
    return;
  }
  if (state.howto >= 0) {
    if (seat !== state.soloSeat || !lessonAccepts(state.howto, plan)) return bump(state, seat, 'lesson');
    state.commits[seat] = { spot: plan.spot, action: plan.action, target: plan.target };
    state.commits[1 - seat] = lessonRival(state, seat, plan);
  } else {
    state.commits[seat] = { spot: plan.spot, action: plan.action, target: plan.target };
  }
  state.sealed[seat] = false;
  state.stats[seat]!.acted++;
  state.note[seat] = '';
  state.events.push({ type: 'cue', cue: CUE.lock, pitch: seat === 0 ? 0 : 4 });
}

// ─── Reveal ──────────────────────────────────────────────────────────────────────────────────────

function resolve(state: SplatGame): void {
  const arena = arenaNow(state);
  const plans: [Plan, Plan] = [state.commits[0]!, state.commits[1]!];
  state.from = [state.ducks[0].pos, state.ducks[1].pos];
  const sides = resolveRound(state.ducks, state.masks, plans, arena, state.late);
  if (state.phase === 'place') {
    state.round = 1;
    if (state.howto === HOWTO_PLACE) state.howto = HOWTO_SHOOT;
    beginPlanning(state, 'plan');
    state.events.push({ type: 'cue', cue: CUE.round });
    return;
  }
  const record: RoundRecord = { set: state.set, round: state.round, lastFeather: state.lastFeather, sides };
  state.last = record;
  if (state.howto < 0) {
    state.history.push(record);
    if (state.history.length > HISTORY_MAX) state.history.splice(0, state.history.length - HISTORY_MAX);
    tally(state, record);
    state.verdict = judgeSet(state.ducks, state.round, arena);
  }
  state.commits = [null, null];
  state.sealed = [false, false];
  state.phase = 'reveal';
  state.phaseFrames = 0;
  state.events.push({ type: 'cue', cue: CUE.reveal });
}

function tally(state: SplatGame, record: RoundRecord): void {
  for (let seat = 0; seat < 2; seat++) {
    const side = record.sides[seat]!;
    const rival = record.sides[1 - seat]!;
    const st = state.stats[seat]!;
    if (side.action === 'shoot') st.shots++;
    if (side.action === 'lob') st.lobs++;
    if (side.result === 'hit') {
      st.hits++;
      st.hitRun++;
    } else st.hitRun = 0;
    if (rival.result === 'blocked') {
      st.blocks++;
      st.setBlocks++;
    }
    st.hiddenRun = side.at < 0 ? st.hiddenRun + 1 : 0;
    if (st.hiddenRun >= 3) st.ghost = true;
    if (seat !== state.soloSeat) continue;
    if (side.result === 'hit') state.events.push({ type: 'stat', key: 'splats', delta: 1 });
    if (st.hitRun === 3) state.events.push({ type: 'achievement', id: ACHIEVEMENT.mindReader });
    if (st.setBlocks === 2 && rival.result === 'blocked') state.events.push({ type: 'achievement', id: ACHIEVEMENT.thunkThunk });
  }
}

function afterReveal(state: SplatGame): void {
  if (state.howto >= 0) {
    state.howto++;
    if (state.howto >= HOWTO_OUTRO) {
      state.phase = 'howto';
      state.phaseFrames = 0;
    } else {
      state.round++;
      beginPlanning(state, 'plan');
    }
    return;
  }
  const verdict = state.verdict;
  state.verdict = CONTINUE;
  if (verdict.kind === 'continue') {
    state.round++;
    beginPlanning(state, 'plan');
    state.events.push({ type: 'cue', cue: CUE.round });
    return;
  }
  if (verdict.kind === 'last-feather') {
    state.suddenDeaths++;
    startArena(state, true);
    state.events.push({ type: 'cue', cue: CUE.set, pitch: -4 });
    return;
  }
  const winner = verdict.winner;
  state.setWinner = winner;
  state.sets[winner]!++;
  state.phaseFrames = 0;
  const solo = state.soloSeat;
  if (winner === solo) {
    if (state.stats[winner]!.ghost) state.events.push({ type: 'achievement', id: ACHIEVEMENT.ghost });
    if (state.lastFeather) state.events.push({ type: 'achievement', id: ACHIEVEMENT.lastFeather });
  }
  state.events.push({ type: 'score', player: 0, score: scoreOf(state, 0) }, { type: 'score', player: 1, score: scoreOf(state, 1) }, { type: 'stat', key: 'sets', delta: 1 });
  if (state.sets[winner]! >= SETS_TO_WIN) {
    state.phase = 'match-over';
    state.matchWinner = winner;
    const s0 = state.stats[0];
    const s1 = state.stats[1];
    state.events.push(
      { type: 'cue', cue: CUE.match },
      {
        type: 'result',
        outcome: 'win',
        winner,
        scores: [scoreOf(state, 0), scoreOf(state, 1)],
        stats: { rounds: state.history.length, sets0: state.sets[0], sets1: state.sets[1], splats0: s0.hits, splats1: s1.hits, blocks0: s0.blocks, blocks1: s1.blocks, acted0: s0.acted, acted1: s1.acted },
      },
    );
  } else {
    state.phase = 'set-over';
    state.events.push({ type: 'cue', cue: CUE.set });
  }
}

/** "Next" on a set or match card: the next set, or a new match. */
function next(state: SplatGame): void {
  if (state.phase === 'set-over') {
    state.set++;
    startSet(state);
    state.events.push({ type: 'cue', cue: CUE.round });
  } else if (state.phase === 'match-over') {
    state.match++;
    startMatch(state);
  }
}

// ─── The drill ───────────────────────────────────────────────────────────────────────────────────

function beginDrill(state: SplatGame): void {
  state.howto = HOWTO_PLACE;
  state.set = 0;
  state.last = null;
  startArena(state, false);
  state.events.push({ type: 'cue', cue: CUE.round });
}

function endDrill(state: SplatGame, seat: number): void {
  // A score of 0 for the player: the hub then has a best for this game and does not run the drill again.
  state.events.push({ type: 'score', player: seat, score: 0 });
  // A plan the last lesson refused has nothing to do with the match.
  state.note = ['', ''];
  startMatch(state);
}

/** What each lesson wants locked in. */
export function lessonAccepts(lesson: number, plan: Pick<Plan, 'action'>): boolean {
  const want: Readonly<Record<number, ActionKind>> = { [HOWTO_PLACE]: 'place', [HOWTO_SHOOT]: 'shoot', [HOWTO_BRACE]: 'brace', [HOWTO_LOB]: 'lob' };
  return want[lesson] === plan.action;
}

/**
 * The scripted rival of the drill. It is placed where the lesson needs it (the drill is a staged
 * exercise, not a match): Braced on the spot the player shoots, shooting at the spot the player
 * Braces on, and Braced again on the spot the player lobs at.
 */
function lessonRival(state: SplatGame, seat: number, plan: Plan): Plan {
  const rival = state.ducks[1 - seat]!;
  switch (state.howto) {
    case HOWTO_PLACE:
      return { spot: 4 - plan.spot, action: 'place', target: -1 };
    case HOWTO_SHOOT:
    case HOWTO_LOB:
      rival.pos = plan.target;
      if (rival.cover[rival.pos]! <= 0) rival.cover[rival.pos] = 1;
      return { spot: plan.target, action: 'brace', target: -1 };
    default:
      if (rival.pellets <= 0) rival.pellets = PELLETS;
      return { spot: rival.pos, action: 'shoot', target: plan.spot };
  }
}

// ─── Idle, XP ────────────────────────────────────────────────────────────────────────────────────

/**
 * `GameModule.idle`: nothing will change without input on a settled card, and while planning with
 * no timer once every bot has locked in. Attract matches never idle.
 */
export function splatIdle(state: SplatGame): boolean {
  if (state.attract) return false;
  if (state.note[0] !== '' || state.note[1] !== '') return false;
  switch (state.phase) {
    case 'howto':
    case 'set-over':
    case 'match-over':
      return state.phaseFrames > NEXT_DELAY + 2;
    case 'place':
    case 'plan':
      return !timerRuns(state) && state.phaseFrames > MAX_THINK + 2;
    case 'reveal':
      return state.howto >= 0 && state.phaseFrames > revealLength(state.last) + 2;
    default:
      return false;
  }
}

/** Base XP of a finished match, by how it went for the local seat (catalog §2.7). */
export const SPLAT_XP = Object.freeze({ win: 30, loss: 8 });

/**
 * `GameEvents.xpFor`: a match won or lost by `player` (results are neutral and name the `winner`).
 * A seat that never locked a plan in itself earns nothing (risk R15).
 */
export function splatXp(result: GameResultEvent, player = 0): number {
  if (result.outcome === 'abandoned') return 0;
  const acted = result.stats?.[`acted${player}`];
  if (acted !== undefined && !(acted > 0)) return 0;
  if (result.outcome === 'loss') return SPLAT_XP.loss;
  if (result.outcome === 'win') return result.winner === undefined || result.winner === player ? SPLAT_XP.win : SPLAT_XP.loss;
  return 0;
}
