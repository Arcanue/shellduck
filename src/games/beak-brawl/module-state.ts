/**
 * The game around the fight: the mode menu, the fighter and stage select, the match itself, pause,
 * help and the result screen, as one state and one pure step.
 *
 * Everything a step reads comes from its inputs (module-keymap.ts): buttons, one command, and the
 * facts each seat announces about itself (the size of its view, whether its terminal reports key
 * releases). Nothing reads a clock, the window or the terminal, so a replay, a rollback and a peer
 * all reach the same state, menus included.
 */

import type { GameOpts, OptionValue, SeatInput } from '../../engine/contracts/index.js';
import { seedRng, sfc32Next } from '../../engine/contracts/index.js';
import { botButtons } from './bot.js';
import { FIGHT_BYTES, loadFight, saveFight } from './codec.js';
import { MATCH_END_FRAMES, Phase, STAGES } from './data.js';
import { demoButtons, demoPair, DEMO_LEVEL } from './demo-script.js';
import { FIGHTERS, fighterIndex } from './fighters.js';
import { FIGHTER_COUNT, Hot, LEVEL_NAMES, PAUSE_ITEMS, RESULT_ITEMS, helpLayout, menuLayout, pauseLayout, resultLayout, selectLayout, spotAt, type Spot } from './layout.js';
import { MODES, MODE_SCREEN, modeIndex, type BrawlMode, type MatchSetup, type ModeExt, type ModeKit } from './modes.js';
import { Cmd, argOfInput, buttons2OfInput, buttonsOfInput, cmdOfInput, type BrawlInput } from './module-keymap.js';
import { fightOver, stepFight } from './sim.js';
import { newFight, type Fight } from './state.js';
import { MOVES_PAGES, moveListCommand, moveListSpots } from './training/move-list.js';

/** MODE: a screen the mode in force draws and runs itself (modes.ts `MODE_SCREEN`). */
export const Screen = Object.freeze({ MENU: 0, SELECT: 1, FIGHT: 2, RESULT: 3, MODE: MODE_SCREEN } as const);

/** The steps of the select screen, one choice each: Enter goes to the next, and from the last into the fight. */
export const Row = Object.freeze({ FIGHTER: 0, FOE: 1, STAGE: 2, LEVEL: 3 } as const);

/** Events of the game around the fight, kept with the fight's own (state.ts `Ev`) until drained. */
export const Note = Object.freeze({ MOVE: 64, PICK: 65, BACK: 66, PAUSE: 67, RESUME: 68, RESULT: 69, DENIED: 70 } as const);

/** Events kept at most between two drains. */
const PENDING_MAX = 32;

export interface BrawlState {
  /** The match seed, and steps taken. */
  seed: number;
  frame: number;
  /** 1 in a picker preview: no menus, bots in both seats, a scripted opening. */
  attract: number;
  screen: number;
  /** The chosen mode (an index into MODES) and the menu's highlight (MODES.length: Controls). */
  mode: number;
  menuAt: number;
  /** Seat 0's fighter; the opponent (0 random, else fighter + 1); stage; the computer's level. */
  pick: number;
  foe: number;
  stage: number;
  level: number;
  /** The select screen's row, and the highlights of the result and pause cards. */
  row: number;
  resultAt: number;
  pauseAt: number;
  paused: number;
  help: number;
  /** Matches started, so each has its own seed. */
  matches: number;
  /** The result of the match on screen has been reported. */
  reported: number;
  /** What each seat said about itself: key releases reported, a mouse, the size of its view. */
  release: [number, number];
  mouse: [number, number];
  viewW: [number, number];
  viewH: [number, number];
  /** The spot under each seat's pointer. */
  hover: [number, number];
  /** Events since the last drain: state.ts `Ev` and `Note` codes. */
  pending: number[];
  /** The match. Before the first one it is a fight nobody sees. */
  fight: Fight;
  /** The move list over the pause card: 0 closed, else a page (training/move-list.ts), and its scroll. */
  moves: number;
  movesAt: number;
  /** The state of the mode in force, when it keeps one (the Arcade run, the training room). */
  ext: ModeExt | null;
}

/** The mode in force. */
export function modeOf(s: BrawlState): BrawlMode {
  return MODES[s.mode]!;
}

/** Fighter indexes of a match about to start: a random opponent is drawn from the match seed. */
function fightersFor(s: BrawlState): [number, number] {
  if (s.foe > 0) return [s.pick, s.foe - 1];
  const rng = seedRng((s.seed ^ Math.imul(s.matches + 1, 0x9e3779b1)) >>> 0);
  return [s.pick, sfc32Next(rng) % FIGHTER_COUNT];
}

function matchSeed(s: BrawlState): number {
  return (s.seed + Math.imul(s.matches, 0x85ebca6b)) >>> 0;
}

function note(s: BrawlState, code: number): void {
  if (s.pending.length < PENDING_MAX) s.pending.push(code);
}

function startFight(s: BrawlState, setup?: MatchSetup): void {
  const mode = modeOf(s);
  let fighters: readonly [number, number];
  let stage = s.stage;
  let levels: readonly [number, number] = [s.level, s.level];
  if (setup !== undefined) {
    // A mode chose the match itself (the Arcade ladder, the training room).
    fighters = setup.fighters;
    stage = setup.stage;
    levels = setup.levels;
  } else if (s.attract === 1) {
    const pair = demoPair(s.seed, s.matches);
    fighters = [pair[0], pair[1]];
    stage = pair[2];
    levels = [DEMO_LEVEL, DEMO_LEVEL];
  } else {
    fighters = fightersFor(s);
  }
  s.fight = newFight({ seed: matchSeed(s), stage, fighters, levels });
  s.matches++;
  s.screen = Screen.FIGHT;
  s.paused = 0;
  s.help = 0;
  s.moves = 0;
  s.reported = 0;
  s.resultAt = 0;
  s.pauseAt = 0;
  mode.begin?.(s);
}

const SCREEN_NAMES = Object.freeze(['menu', 'select', 'fight', 'result', 'mode'] as const);

const NOTE_OF = Object.freeze({ move: Note.MOVE, pick: Note.PICK, back: Note.BACK, denied: Note.DENIED });

/** What the modes' hooks may do to the game around the fight (modes.ts `ModeKit`). */
export const KIT: ModeKit<BrawlState> = Object.freeze({
  startMatch: (s: BrawlState, setup: MatchSetup) => startFight(s, setup),
  toMenu: (s: BrawlState) => toMenu(s),
  toVersus: (s: BrawlState) => enterMode(s, 0),
  screenOf: (s: BrawlState) => SCREEN_NAMES[s.screen] ?? 'menu',
  toModeScreen: (s: BrawlState) => {
    s.screen = Screen.MODE;
    s.paused = 0;
    s.help = 0;
    s.moves = 0;
    s.movesAt = 0;
  },
  note: (s: BrawlState, what: keyof typeof NOTE_OF) => note(s, NOTE_OF[what]),
});

/** Opens the mode `at`: its own first screen, or the select screen. */
function enterMode(s: BrawlState, at: number): void {
  s.mode = at;
  s.menuAt = at;
  const mode = MODES[at]!;
  if (mode.enter !== undefined) mode.enter(s, KIT);
  else toSelect(s);
}

const LEVEL_IDS: readonly string[] = Object.freeze(['easy', 'normal', 'hard']);

function optionIndex(value: OptionValue | undefined, names: readonly string[], fallback: number): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < names.length) return value;
  if (typeof value === 'string') {
    const at = names.indexOf(value.toLowerCase());
    if (at >= 0) return at;
  }
  return fallback;
}

/**
 * `GameModule.init`. Options (all optional): `mode` (a mode id), `fighter`, `foe` ('random' or a
 * fighter id), `stage` (a stage id), `level` ('easy', 'normal', 'hard'), and `start` ('menu', the
 * default, 'select' or 'fight') to open further in.
 */
export function initBrawl(seed: number, opts: Partial<Pick<GameOpts, 'mode' | 'seats' | 'options'>> = {}): BrawlState {
  const options = opts.options ?? {};
  const seatLevel = opts.seats?.find((seat) => seat.kind === 'bot')?.level;
  const s: BrawlState = {
    seed: seed >>> 0,
    frame: 0,
    attract: opts.mode === 'attract' ? 1 : 0,
    screen: Screen.MENU,
    mode: Math.max(0, typeof options['mode'] === 'string' ? modeIndex(options['mode']) : 0),
    menuAt: 0,
    pick: optionIndex(options['fighter'], FIGHTERS.map((f) => f.id), 0),
    foe: optionIndex(options['foe'], ['random', ...FIGHTERS.map((f) => f.id)], 0),
    stage: optionIndex(options['stage'], STAGES.map((st) => st.id), 0),
    level: optionIndex(options['level'] ?? seatLevel, LEVEL_IDS, 1),
    row: Row.FIGHTER,
    resultAt: 0,
    pauseAt: 0,
    paused: 0,
    help: 0,
    matches: 0,
    reported: 0,
    // Until a seat says otherwise: no key releases (the taps scheme works everywhere) and 80 × 24.
    release: [0, 0],
    mouse: [0, 0],
    viewW: [80, 80],
    viewH: [24, 24],
    hover: [Hot.NONE, Hot.NONE],
    pending: [],
    fight: newFight({ seed: seed >>> 0, stage: 0, fighters: [0, 1] }),
    moves: 0,
    movesAt: 0,
    ext: null,
  };
  s.menuAt = s.mode;
  const start = options['start'];
  if (s.attract === 1) startFight(s);
  else if (start === 'fight') startFight(s);
  else if (start === 'select') s.screen = Screen.SELECT;
  // A mode id opens that mode ('arcade', 'training', 'lesson'). The hub's game host passes
  // `firstLaunch: true` (game-host.ts FIRST_LAUNCH_OPTION) the first time Beak Brawl is played,
  // which opens the how-to-play lesson.
  else if (typeof start === 'string' && modeIndex(start) >= 0) enterMode(s, modeIndex(start));
  else if (options['firstLaunch'] === true && modeIndex('lesson') >= 0) enterMode(s, modeIndex('lesson'));
  return s;
}

// ─── Menus ───────────────────────────────────────────────────────────────────────────────────────

function wrap(value: number, count: number): number {
  return ((value % count) + count) % count;
}

/** The spots of whatever is on top for `seat`, top-most last. */
export function spotsFor(s: BrawlState, seat: number): readonly Spot[] {
  const w = s.viewW[seat]!;
  const h = s.viewH[seat]!;
  if (s.help === 1) return helpLayout(w, h).items;
  if (s.moves > 0) return moveListSpots(w, h);
  const own = modeOf(s).spots?.(s, KIT, seat);
  if (own !== undefined) return own;
  if (s.screen === Screen.FIGHT) return s.paused === 1 ? pauseLayout(w, h).items : [];
  if (s.screen === Screen.MENU) {
    const lay = menuLayout(w, h);
    return [...lay.items, lay.controls];
  }
  if (s.screen === Screen.SELECT) {
    const lay = selectLayout(w, h, s.row);
    return [...lay.tiles, ...lay.steps.slice(0, s.row), lay.start, lay.back];
  }
  return resultLayout(w, h).items;
}

function toMenu(s: BrawlState): void {
  s.screen = Screen.MENU;
  // After the lesson a fight is next, not the lesson again.
  s.menuAt = MODES[s.mode]!.id === 'lesson' ? modeIndex('versus') : s.mode;
  s.paused = 0;
  s.help = 0;
  s.moves = 0;
}

function toSelect(s: BrawlState): void {
  s.screen = Screen.SELECT;
  s.row = Row.FIGHTER;
  s.paused = 0;
  s.help = 0;
}

/** Frames the result card ignores presses after it appears, so a mash at the knockout cannot skip it. */
export const RESULT_LOCK_FRAMES = 36;

/** Whether the result card still ignores presses: nothing on it is lit until it answers. */
export function resultLocked(s: BrawlState): boolean {
  return s.screen === Screen.RESULT && s.attract === 0 && s.fight.phaseT < MATCH_END_FRAMES + RESULT_LOCK_FRAMES;
}

/** The spot id of the tile chosen in the select screen's step. */
export function chosenTile(s: BrawlState): number {
  if (s.row === Row.FIGHTER) return Hot.FIGHTER + s.pick;
  if (s.row === Row.FOE) return Hot.FOE + s.foe;
  return s.row === Row.STAGE ? Hot.STAGE + s.stage : Hot.LEVEL + s.level;
}

/** Takes what is chosen in this step: on to the next one, and from the last one into the fight. */
function nextStep(s: BrawlState): void {
  if (s.row < Row.LEVEL) s.row++;
  else startFight(s);
  note(s, Note.PICK);
}

/** Does what clicking or choosing the spot `id` does. */
function activate(s: BrawlState, seat: number, id: number): void {
  if (id === Hot.NONE) return;
  if (id >= Hot.REMATCH && id <= Hot.TO_MENU && resultLocked(s)) return;
  if (id === Hot.CLOSE) {
    s.help = 0;
    note(s, Note.BACK);
  } else if (id >= Hot.MODE && id < Hot.MODE + MODES.length) {
    const at = id - Hot.MODE;
    s.menuAt = at;
    if (MODES[at]!.unavailable(s, seat) !== undefined) {
      note(s, Note.DENIED);
      return;
    }
    enterMode(s, at);
    note(s, Note.PICK);
  } else if (id === Hot.CONTROLS || id === Hot.PAUSE_CONTROLS) {
    s.help = 1;
    note(s, Note.PICK);
  } else if (id >= Hot.FIGHTER && id < Hot.LEVEL + LEVEL_NAMES.length) {
    // A tile: the first click chooses it, a click on the chosen one goes on, like Enter.
    if (chosenTile(s) === id) nextStep(s);
    else {
      if (s.row === Row.FIGHTER) s.pick = id - Hot.FIGHTER;
      else if (s.row === Row.FOE) s.foe = id - Hot.FOE;
      else if (s.row === Row.STAGE) s.stage = id - Hot.STAGE;
      else s.level = id - Hot.LEVEL;
      note(s, Note.MOVE);
    }
  } else if (id >= Hot.STEP && id < Hot.STEP + s.row) {
    s.row = id - Hot.STEP;
    note(s, Note.BACK);
  } else if (id === Hot.START) {
    nextStep(s);
  } else if (id === Hot.REMATCH) {
    // The same two again: a Random rival stays who it turned out to be until "Change fighters".
    startFight(s, { fighters: [s.pick, s.fight.who[1]], stage: s.stage, levels: [s.level, s.level] });
    note(s, Note.PICK);
  } else if (id === Hot.BACK) {
    back(s);
  } else if (id === Hot.TO_MENU) {
    toMenu(s);
    note(s, Note.BACK);
  } else if (id === Hot.CHANGE) {
    toSelect(s);
    note(s, Note.PICK);
  } else if (id === Hot.RESUME) {
    s.paused = 0;
    note(s, Note.RESUME);
  } else if (id === Hot.MOVES) {
    // The list opens on the fighter of the seat that asked.
    s.moves = seat === 1 ? 2 : 1;
    s.movesAt = 0;
    note(s, Note.PICK);
  } else if (id === Hot.LEAVE) {
    if (modeOf(s).leave?.(s, KIT) !== true) toMenu(s);
    note(s, Note.BACK);
  }
}

function nav(s: BrawlState, dir: number): void {
  const vertical = dir < 2;
  const step = dir === 0 || dir === 2 ? -1 : 1;
  if (s.help === 1 || s.screen === Screen.MODE) return;
  if (s.screen === Screen.FIGHT) {
    if (s.paused === 1 && vertical) {
      s.pauseAt = wrap(s.pauseAt + step, PAUSE_ITEMS.length);
      note(s, Note.MOVE);
    }
    return;
  }
  if (s.screen === Screen.MENU) {
    if (vertical) {
      s.menuAt = wrap(s.menuAt + step, MODES.length + 1);
      note(s, Note.MOVE);
    }
    return;
  }
  if (s.screen === Screen.RESULT) {
    // A walk key still going from the fight must not move a choice that is not shown yet.
    if (resultLocked(s)) return;
    s.resultAt = wrap(s.resultAt + step, RESULT_ITEMS.length);
    note(s, Note.MOVE);
    return;
  }
  if (vertical) {
    // Up and Down walk through the steps without leaving the screen.
    const to = Math.max(Row.FIGHTER, Math.min(Row.LEVEL, s.row + step));
    if (to !== s.row) note(s, Note.MOVE);
    s.row = to;
    return;
  }
  if (s.row === Row.FIGHTER) s.pick = wrap(s.pick + step, FIGHTER_COUNT);
  else if (s.row === Row.FOE) s.foe = wrap(s.foe + step, FIGHTER_COUNT + 1);
  else if (s.row === Row.STAGE) s.stage = wrap(s.stage + step, STAGES.length);
  else s.level = wrap(s.level + step, LEVEL_NAMES.length);
  note(s, Note.MOVE);
}

function confirm(s: BrawlState, seat: number): void {
  if (s.help === 1) {
    activate(s, seat, Hot.CLOSE);
  } else if (s.screen === Screen.FIGHT) {
    if (s.paused === 1) activate(s, seat, Hot.RESUME + s.pauseAt);
  } else if (s.screen === Screen.MENU) {
    activate(s, seat, s.menuAt === MODES.length ? Hot.CONTROLS : Hot.MODE + s.menuAt);
  } else if (s.screen === Screen.SELECT) {
    nextStep(s);
  } else if (s.screen === Screen.RESULT) {
    activate(s, seat, Hot.REMATCH + s.resultAt);
  }
}

function back(s: BrawlState): void {
  if (s.help === 1) {
    s.help = 0;
  } else if (s.screen === Screen.FIGHT) {
    if (s.paused === 0) return;
    s.paused = 0;
    note(s, Note.RESUME);
    return;
  } else if (s.screen === Screen.SELECT && s.row > Row.FIGHTER) {
    s.row--;
  } else if (s.screen === Screen.SELECT || s.screen === Screen.RESULT) {
    toMenu(s);
  } else {
    return;
  }
  note(s, Note.BACK);
}

function pause(s: BrawlState): void {
  if (s.screen !== Screen.FIGHT || s.attract === 1 || s.fight.phase === Phase.MATCH_END) return;
  if (s.help === 1) {
    s.help = 0;
    return;
  }
  s.paused ^= 1;
  s.pauseAt = 0;
  note(s, s.paused === 1 ? Note.PAUSE : Note.RESUME);
}

function command(s: BrawlState, seat: number, cmd: number, arg: number): void {
  // The move list over the pause card, then the mode in force, see a command before the menus.
  if (s.moves > 0 && s.help === 0 && cmd !== Cmd.VIEW && cmd !== Cmd.CAPS) {
    const at = moveListCommand(s, cmd, arg, s.viewW[seat]!, s.viewH[seat]!);
    if (at === 'closed') note(s, Note.BACK);
    else if (at === 'moved') note(s, Note.MOVE);
    if (cmd === Cmd.HOVER) s.hover[seat] = spotAt(spotsFor(s, seat), arg & 0xfff, (arg >>> 12) & 0xfff);
    if (cmd !== Cmd.HELP) return;
  }
  if (cmd !== Cmd.VIEW && cmd !== Cmd.CAPS && s.help === 0 && modeOf(s).command?.(s, KIT, seat, cmd, arg) === true) return;
  switch (cmd) {
    case Cmd.VIEW:
      s.viewW[seat] = arg & 0xfff;
      s.viewH[seat] = (arg >>> 12) & 0xfff;
      s.hover[seat] = Hot.NONE;
      break;
    case Cmd.CAPS:
      s.release[seat] = arg & 1;
      s.mouse[seat] = (arg >>> 1) & 1;
      break;
    case Cmd.HOVER:
      s.hover[seat] = spotAt(spotsFor(s, seat), arg & 0xfff, (arg >>> 12) & 0xfff);
      break;
    case Cmd.CLICK: {
      const id = spotAt(spotsFor(s, seat), arg & 0xfff, (arg >>> 12) & 0xfff);
      s.hover[seat] = id;
      if (id === Hot.NONE && s.help === 1) activate(s, seat, Hot.CLOSE);
      else if (id >= Hot.RESUME && id <= Hot.LEAVE) {
        s.pauseAt = id - Hot.RESUME;
        activate(s, seat, id);
      } else if (id >= Hot.REMATCH && id <= Hot.TO_MENU) {
        if (!resultLocked(s)) s.resultAt = id - Hot.REMATCH;
        activate(s, seat, id);
      } else activate(s, seat, id);
      break;
    }
    case Cmd.PAUSE:
      pause(s);
      break;
    case Cmd.BACK:
      back(s);
      break;
    case Cmd.CONFIRM:
      confirm(s, seat);
      break;
    case Cmd.HELP:
      // Reading the controls stops the fight (never a match against another machine: none here yet).
      if (s.attract === 1) break;
      s.help ^= 1;
      if (s.help === 1 && s.screen === Screen.FIGHT && s.paused === 0 && s.fight.phase !== Phase.MATCH_END) {
        s.paused = 1;
        note(s, Note.PAUSE);
      }
      break;
    case Cmd.NAV:
      nav(s, arg & 3);
      break;
    default:
      break;
  }
}

// ─── The step ────────────────────────────────────────────────────────────────────────────────────

/** `GameModule.step`: one input per seat (missing seats press nothing). */
export function stepBrawl(s: BrawlState, inputs: readonly SeatInput<BrawlInput>[]): void {
  s.frame++;
  let in0 = 0;
  let in1 = 0;
  for (const si of inputs) {
    if (si.player === 0) in0 = si.input;
    else if (si.player === 1) in1 = si.input;
  }
  // Commands first, seat by seat. A preview has no player: nothing to command.
  if (s.attract === 0) {
    const c0 = cmdOfInput(in0);
    if (c0 !== Cmd.NONE) command(s, 0, c0, argOfInput(in0));
    const c1 = cmdOfInput(in1);
    if (c1 !== Cmd.NONE) command(s, 1, c1, argOfInput(in1));
  }
  // The result card counts frames on the match's own phase clock (saved with the fight).
  if (s.screen === Screen.RESULT && s.attract === 0 && s.help === 0 && resultLocked(s)) s.fight.phaseT++;
  if (s.screen !== Screen.FIGHT || s.paused === 1) return;

  const f = s.fight;
  const mode = modeOf(s);
  let b0: number;
  let b1: number;
  if (s.attract === 1) {
    // The opening of a preview is scripted; after it the bots' own buttons pass through.
    b0 = demoButtons(s.seed, s.matches, f.frame, 0, buttonsOfInput(in0));
    b1 = demoButtons(s.seed, s.matches, f.frame, 1, buttonsOfInput(in1));
  } else {
    // One player may use either side of the keyboard, or both.
    b0 = buttonsOfInput(in0) | buttons2OfInput(in0);
    b1 = buttonsOfInput(in1) | buttons2OfInput(in1);
  }
  if (mode.step?.(s, [b0, b1]) !== true) stepFight(f, b0, b1);
  for (const e of f.ev) note(s, e);
  if (fightOver(f)) {
    if (s.reported === 0) {
      s.reported = 1;
      if (s.attract === 0) note(s, Note.RESULT);
    }
    if (f.phaseT >= MATCH_END_FRAMES) {
      if (s.attract === 1) startFight(s);
      else if (mode.over?.(s, KIT) !== true) {
        s.screen = Screen.RESULT;
        s.resultAt = 0;
      }
    }
  }
}

/** `GameModule.bot`: the computer's buttons for a seat. Menus are the players' business. */
export function brawlBot(s: BrawlState, player: number): BrawlInput {
  if (s.screen !== Screen.FIGHT || s.paused === 1 || (player !== 0 && player !== 1)) return 0;
  // A mode with a computer of its own (Tactics: a pick, as an input).
  const own = modeOf(s).bot;
  if (own !== undefined) return own(s, player);
  return botButtons(s.fight, player);
}

/** `GameModule.idle`: a paused fight changes only when a key arrives. */
export function brawlIdle(s: BrawlState): boolean {
  return s.screen === Screen.FIGHT && s.paused === 1 && s.pending.length === 0;
}

// ─── Snapshots ───────────────────────────────────────────────────────────────────────────────────

const SNAP_MAGIC = 0xb7;
const SNAP_VERSION = 1;
/**
 * Version 2 adds the move list and the mode's own state (`ext`). It is written only when one of them
 * is in use, so every state version 1 could hold keeps its bytes (and its hash) exactly.
 */
const SNAP_VERSION_EXT = 2;
/** Bytes before the pending events: see `snapshotBrawl` for the order. */
const HEAD_BYTES = 44;
/** Version 2: the head, then pending count, move list page and scroll, the ext's mode and length. */
const HEAD2_BYTES = HEAD_BYTES + 7;
/** The largest ext a mode may keep. */
const EXT_MAX = 0xffff;
/** Spot ids a hover may hold (the modes' own spots included). */
const HOVER_MAX = 0x3ff;

/** The mode that owns the ext and its bytes, or undefined when there is none. */
function extOf(s: BrawlState): { readonly owner: number; readonly bytes: Uint8Array } | undefined {
  if (s.ext === null) return undefined;
  for (let i = 0; i < MODES.length; i++) {
    const bytes = MODES[i]!.saveExt?.(s);
    if (bytes !== undefined) {
      if (bytes.length > EXT_MAX) throw new RangeError('beak-brawl snapshot: mode state too large');
      return { owner: i, bytes };
    }
  }
  return undefined;
}

/** `GameModule.snapshot`: every field in a fixed order, little-endian, then the events, then the fight. */
export function snapshotBrawl(s: BrawlState): Uint8Array {
  const n = Math.min(s.pending.length, PENDING_MAX);
  const ext = extOf(s);
  if (ext !== undefined || s.moves !== 0 || s.movesAt !== 0) return snapshotV2(s, n, ext);
  const out = new Uint8Array(HEAD_BYTES + n * 4 + FIGHT_BYTES);
  writeHead(s, out);
  // Byte 44 onwards: the count is implied by the length.
  const dv = new DataView(out.buffer);
  for (let i = 0; i < n; i++) dv.setUint32(HEAD_BYTES + i * 4, s.pending[i]! >>> 0, true);
  out.set(saveFight(s.fight), HEAD_BYTES + n * 4);
  return out;
}

function snapshotV2(s: BrawlState, n: number, ext: { readonly owner: number; readonly bytes: Uint8Array } | undefined): Uint8Array {
  const extLen = ext?.bytes.length ?? 0;
  const out = new Uint8Array(HEAD2_BYTES + extLen + n * 4 + FIGHT_BYTES);
  const dv = new DataView(out.buffer);
  writeHead(s, out);
  out[1] = SNAP_VERSION_EXT;
  out[HEAD_BYTES] = n;
  out[HEAD_BYTES + 1] = s.moves;
  dv.setUint16(HEAD_BYTES + 2, s.movesAt, true);
  out[HEAD_BYTES + 4] = ext === undefined ? 0xff : ext.owner;
  dv.setUint16(HEAD_BYTES + 5, extLen, true);
  if (ext !== undefined) out.set(ext.bytes, HEAD2_BYTES);
  const at = HEAD2_BYTES + extLen;
  for (let i = 0; i < n; i++) dv.setUint32(at + i * 4, s.pending[i]! >>> 0, true);
  out.set(saveFight(s.fight), at + n * 4);
  return out;
}

/** The first HEAD_BYTES of either version. */
function writeHead(s: BrawlState, out: Uint8Array): void {
  const dv = new DataView(out.buffer);
  out[0] = SNAP_MAGIC;
  out[1] = SNAP_VERSION;
  dv.setUint32(2, s.seed, true);
  dv.setUint32(6, s.frame, true);
  dv.setUint32(10, s.matches, true);
  out[14] = s.attract;
  out[15] = s.screen;
  out[16] = s.mode;
  out[17] = s.menuAt;
  out[18] = s.pick;
  out[19] = s.foe;
  out[20] = s.stage;
  out[21] = s.level;
  out[22] = s.row;
  out[23] = s.resultAt;
  out[24] = s.pauseAt;
  out[25] = s.paused;
  out[26] = s.help;
  out[27] = s.reported;
  for (let p = 0; p < 2; p++) {
    out[28 + p] = s.release[p]!;
    out[30 + p] = s.mouse[p]!;
    dv.setUint16(32 + p * 2, s.viewW[p]!, true);
    dv.setUint16(36 + p * 2, s.viewH[p]!, true);
    dv.setInt16(40 + p * 2, s.hover[p]!, true);
  }
}

function bad(what: string): never {
  throw new RangeError(`beak-brawl snapshot: bad ${what}`);
}

/** `GameModule.restore`: refuses anything `snapshotBrawl` could not have written. */
export function restoreBrawl(bytes: Uint8Array): BrawlState {
  if (bytes.length < HEAD_BYTES || bytes[0] !== SNAP_MAGIC || (bytes[1] !== SNAP_VERSION && bytes[1] !== SNAP_VERSION_EXT)) bad('header');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Where the pending events start, how many there are, and what version 2 adds.
  let eventsAt = HEAD_BYTES;
  let extra = bytes.length - HEAD_BYTES - FIGHT_BYTES;
  let moves = 0;
  let movesAt = 0;
  let owner = 0xff;
  let extBytes: Uint8Array | undefined;
  if (bytes[1] === SNAP_VERSION_EXT) {
    if (bytes.length < HEAD2_BYTES + FIGHT_BYTES) bad('length');
    const n2 = bytes[HEAD_BYTES]!;
    moves = bytes[HEAD_BYTES + 1]!;
    movesAt = dv.getUint16(HEAD_BYTES + 2, true);
    owner = bytes[HEAD_BYTES + 4]!;
    const extLen = dv.getUint16(HEAD_BYTES + 5, true);
    if (moves > MOVES_PAGES || movesAt > 0xff) bad('move list');
    if (owner !== 0xff && (owner >= MODES.length || MODES[owner]!.loadExt === undefined)) bad('mode state owner');
    if (owner === 0xff && extLen !== 0) bad('mode state');
    eventsAt = HEAD2_BYTES + extLen;
    extra = bytes.length - eventsAt - FIGHT_BYTES;
    if (extra !== n2 * 4) bad('length');
    if (owner !== 0xff) extBytes = bytes.subarray(HEAD2_BYTES, eventsAt);
  }
  if (extra < 0 || extra % 4 !== 0 || extra > PENDING_MAX * 4) bad('length');
  const byte = (at: number, max: number, what: string): number => {
    const v = bytes[at]!;
    if (v > max) bad(what);
    return v;
  };
  const pair = (at: number, max: number, what: string): [number, number] => [byte(at, max, what), byte(at + 1, max, what)];
  const word = (at: number, what: string): [number, number] => {
    const a = dv.getUint16(at, true);
    const b = dv.getUint16(at + 2, true);
    if (a > 0xfff || b > 0xfff) bad(what);
    return [a, b];
  };
  const hover = (at: number): number => {
    const v = dv.getInt16(at, true);
    if (v < Hot.NONE || v > HOVER_MAX) bad('hover');
    return v;
  };
  const n = extra >> 2;
  const pending: number[] = [];
  for (let i = 0; i < n; i++) pending.push(dv.getUint32(eventsAt + i * 4, true));
  const s: BrawlState = {
    seed: dv.getUint32(2, true),
    frame: dv.getUint32(6, true),
    matches: dv.getUint32(10, true),
    attract: byte(14, 1, 'attract'),
    screen: byte(15, Screen.MODE, 'screen'),
    mode: byte(16, MODES.length - 1, 'mode'),
    menuAt: byte(17, MODES.length, 'menu'),
    pick: byte(18, FIGHTER_COUNT - 1, 'pick'),
    foe: byte(19, FIGHTER_COUNT, 'foe'),
    stage: byte(20, STAGES.length - 1, 'stage'),
    level: byte(21, LEVEL_NAMES.length - 1, 'level'),
    // A fifth row, the start button, ended the list until beak-brawl/3: a save from then holds it.
    row: Math.min(Row.LEVEL, byte(22, 4, 'row')),
    resultAt: byte(23, RESULT_ITEMS.length - 1, 'result'),
    pauseAt: byte(24, PAUSE_ITEMS.length - 1, 'pause'),
    paused: byte(25, 1, 'paused'),
    help: byte(26, 1, 'help'),
    reported: byte(27, 1, 'reported'),
    release: pair(28, 1, 'release'),
    mouse: pair(30, 1, 'mouse'),
    viewW: word(32, 'view'),
    viewH: word(36, 'view'),
    hover: [hover(40), hover(42)],
    pending,
    fight: loadFight(bytes.subarray(eventsAt + extra)),
    moves,
    movesAt,
    ext: null,
  };
  if (extBytes !== undefined) {
    MODES[owner]!.loadExt!(s, extBytes);
    if (s.ext === null) bad('mode state');
  }
  // A mode's own screen needs its state.
  if (s.screen === Screen.MODE && s.ext === null) bad('screen');
  return s;
}

/** `GameModule.hash`: FNV-1a over the snapshot. */
export function hashBrawl(s: BrawlState): number {
  const bytes = snapshotBrawl(s);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i]!, 0x01000193);
  return h >>> 0;
}

/** Fighter ids, for options and tests. */
export function fighterId(index: number): string {
  return FIGHTERS[index]!.id;
}
export { fighterIndex };
