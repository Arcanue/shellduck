/**
 * The training room and the how-to-play lesson as modes of the one mode menu.
 *
 * The room is a fight that never ends: a dummy with settings (stand, guard, jump, strike, record and
 * play back), hitboxes, a frame-data readout for your last move, an input display, and health and
 * Bread that come back. Its pause card is the training card. The lesson is the same room running the
 * five steps of lesson.ts.
 *
 * Imports nothing from modes.ts, layout.ts or module-state.ts at run time (modes.ts imports this).
 */

import { FIGHTERS } from '../fighters.js';
import { Phase } from '../data.js';
import type { BrawlMode, ModeKit } from '../modes.js';
import { Cmd, CONFIRM_KEY } from '../module-keymap.js';
import type { BrawlState } from '../module-state.js';
import { startRecording, stepRoom, stopRecording } from './dummy.js';
import { Item, PanelAct, cardItems, clickDir, panelActs, panelLayout, roomCardLayout } from './layout.js';
import { LESSON_DONE, Step, beginStep } from './lesson.js';
import { DUMMY_COUNT, Dummy, REFILL_NAMES, Show, TRAINING_KIND, loadRoom, newRoom, saveRoom, type TrainingRoom } from './room.js';

type Kit = ModeKit<BrawlState>;

/** The room in the state, if the state holds one. */
export function roomOf(s: BrawlState): TrainingRoom | undefined {
  return s.ext !== null && s.ext.kind === TRAINING_KIND ? (s.ext as TrainingRoom) : undefined;
}

/** The dummy settings the card cycles through (Record has its own line; Playback needs a recording). */
function nextDummy(r: TrainingRoom, step: number): number {
  let d = r.dummy === Dummy.RECORD ? Dummy.STAND : r.dummy;
  for (let i = 0; i < DUMMY_COUNT; i++) {
    d = (d + step + DUMMY_COUNT) % DUMMY_COUNT;
    if (d === Dummy.RECORD) continue;
    if (d === Dummy.PLAYBACK && r.recLen === 0) continue;
    return d;
  }
  return Dummy.STAND;
}

/** (Re)starts the room's fight with its fighters and stage; the settings stay. */
function openRoom(s: BrawlState, kit: Kit, r: TrainingRoom): void {
  s.pick = r.me;
  kit.startMatch(s, { fighters: [r.me, r.foe], levels: [1, 1], stage: r.stage });
}

function enter(lesson: boolean) {
  return (s: BrawlState, kit: Kit): void => {
    const me = s.pick;
    // The dummy: the chosen opponent if there is one, else Bruna (the biggest target), or Quill for a Bruna.
    const foe = s.foe > 0 ? s.foe - 1 : me === 1 ? 0 : 1;
    const r = newRoom(me, foe, s.stage, lesson);
    if (lesson) beginStep(r, Step.MOVE);
    s.ext = r;
    openRoom(s, kit, r);
  };
}

/** A fight of the room starts: straight in, no round intro. */
function begin(s: BrawlState): void {
  const r = roomOf(s);
  if (r === undefined) return;
  s.fight.phase = Phase.FIGHT;
  s.fight.phaseT = 0;
  r.mvState = 0;
  r.mvSlot = -1;
  r.histN = 0;
  r.prevSt[0] = 0;
  r.prevSt[1] = 0;
  r.prevT[0] = 0;
  r.prevT[1] = 0;
  r.quiet[0] = 0;
  r.quiet[1] = 0;
  if (r.recording === 1) stopRecording(r);
}

function step(s: BrawlState, buttons: readonly [number, number]): boolean {
  const r = roomOf(s);
  if (r === undefined) return false;
  stepRoom(r, s.fight, buttons[0]);
  return true;
}

/** Does what a line of the training card does; `dir` is -1 or 1 for Left and Right, 0 for Enter. */
function useItem(s: BrawlState, kit: Kit, r: TrainingRoom, item: number, dir: number): void {
  const flip = (bit: number): void => {
    r.show ^= bit;
  };
  switch (item) {
    case Item.RESUME:
      if (dir !== 0) return;
      s.paused = 0;
      break;
    case Item.DUMMY:
      if (r.recording === 1) stopRecording(r);
      r.dummy = nextDummy(r, dir < 0 ? -1 : 1);
      r.atkT = 0;
      break;
    case Item.RECORD:
      if (dir !== 0) return;
      if (r.recording === 1) stopRecording(r);
      else {
        startRecording(r);
        s.paused = 0;
      }
      break;
    case Item.HITBOXES:
      flip(Show.HITBOXES);
      break;
    case Item.FRAMES:
      flip(Show.FRAMES);
      break;
    case Item.INPUTS:
      flip(Show.INPUTS);
      break;
    case Item.REFILL:
      r.refill = (r.refill + (dir < 0 ? 2 : 1)) % REFILL_NAMES.length;
      break;
    case Item.FIGHTER:
    case Item.FOE: {
      const n = FIGHTERS.length;
      if (item === Item.FIGHTER) r.me = (r.me + (dir < 0 ? n - 1 : 1)) % n;
      else r.foe = (r.foe + (dir < 0 ? n - 1 : 1)) % n;
      // A new pairing is a new fight: the room opens again, paused on the card.
      const at = r.card;
      openRoom(s, kit, r);
      s.paused = 1;
      r.card = at;
      break;
    }
    case Item.MOVES:
      if (dir !== 0) return;
      s.moves = 1;
      s.movesAt = 0;
      break;
    case Item.CONTROLS:
      if (dir !== 0) return;
      s.help = 1;
      break;
    case Item.LEAVE:
      if (dir !== 0) return;
      kit.toMenu(s);
      kit.note(s, 'back');
      return;
    case Item.SKIP:
      if (dir !== 0) return;
      beginStep(r, Math.min(LESSON_DONE, r.lesson + 1));
      s.paused = 0;
      break;
    case Item.RESTART:
      if (dir !== 0) return;
      beginStep(r, Step.MOVE);
      s.paused = 0;
      break;
    default:
      return;
  }
  kit.note(s, dir === 0 ? 'pick' : 'move');
}

function usePanel(s: BrawlState, kit: Kit, r: TrainingRoom, act: number): void {
  if (act === PanelAct.SKIP) beginStep(r, Math.min(LESSON_DONE, r.lesson + 1));
  else if (act === PanelAct.FIGHT) {
    kit.toVersus(s);
  } else if (act === PanelAct.LEAVE) {
    kit.toMenu(s);
    kit.note(s, 'back');
    return;
  } else if (act === PanelAct.MENU) {
    s.paused = 1;
    s.pauseAt = 0;
  }
  kit.note(s, 'pick');
}

function command(s: BrawlState, kit: Kit, seat: number, cmd: number, arg: number): boolean {
  const r = roomOf(s);
  if (r === undefined || kit.screenOf(s) !== 'fight' || seat !== 0 || s.moves > 0) return false;
  const w = s.viewW[seat]!;
  const h = s.viewH[seat]!;
  if (s.paused === 0) {
    const acts = panelActs(r);
    // The keys on the lesson's buttons: Enter and Backspace, which no fighter uses. Not Space and not
    // the right button, which a hand looking for the jump or the attack may press.
    const key = r.lesson === 0 ? -1 : cmd === Cmd.CONFIRM && arg === CONFIRM_KEY ? 0 : cmd === Cmd.BACK && arg === 0 ? 1 : -1;
    if (key >= 0) {
      usePanel(s, kit, r, acts[key]![0]);
      return true;
    }
    // In play only the panel's buttons are clickable; the other keys are the fight's.
    if (cmd !== Cmd.CLICK) return false;
    const x = arg & 0xfff;
    const y = (arg >>> 12) & 0xfff;
    const lay = panelLayout(w, h, r);
    for (let i = 0; i < lay.buttons.length; i++) {
      const b = lay.buttons[i]!;
      if (x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) {
        usePanel(s, kit, r, acts[i]![0]);
        return true;
      }
    }
    return false;
  }
  const items = cardItems(r);
  if (r.card >= items.length) r.card = 0;
  switch (cmd) {
    case Cmd.NAV: {
      const dir = arg & 3;
      if (dir < 2) {
        r.card = (r.card + (dir === 0 ? items.length - 1 : 1)) % items.length;
        kit.note(s, 'move');
      } else useItem(s, kit, r, items[r.card]!, dir === 2 ? -1 : 1);
      return true;
    }
    case Cmd.CONFIRM:
      useItem(s, kit, r, items[r.card]!, 0);
      return true;
    case Cmd.CLICK: {
      const x = arg & 0xfff;
      const y = (arg >>> 12) & 0xfff;
      const lay = roomCardLayout(w, h, items.length);
      const box = lay.box;
      if (x < box.x || x >= box.x + box.w || y < box.y || y >= box.y + box.h) {
        // A click beside the card resumes, as Back does.
        s.paused = 0;
        kit.note(s, 'back');
        return true;
      }
      for (let i = 0; i < lay.items.length; i++) {
        const it = lay.items[i]!;
        if (y === it.y && x >= it.x && x < it.x + it.w) {
          r.card = i;
          useItem(s, kit, r, items[i]!, clickDir(it, items[i]!, itemLabel(r, items[i]!)[1], x));
          return true;
        }
      }
      return true;
    }
    default:
      return false;
  }
}

function spots(s: BrawlState, kit: Kit, seat: number) {
  const r = roomOf(s);
  if (r === undefined || kit.screenOf(s) !== 'fight') return undefined;
  const w = s.viewW[seat]!;
  const h = s.viewH[seat]!;
  if (s.paused === 1) {
    const lay = roomCardLayout(w, h, cardItems(r).length);
    return [lay.box, ...lay.items];
  }
  return panelLayout(w, h, r).buttons;
}

const common = {
  cpu: Object.freeze([false, true] as const),
  unavailable: () => undefined,
  begin,
  step,
  command,
  spots,
  saveExt(s: BrawlState): Uint8Array | undefined {
    const r = roomOf(s);
    return r === undefined ? undefined : saveRoom(r);
  },
  loadExt(s: BrawlState, bytes: Uint8Array): void {
    s.ext = loadRoom(bytes);
  },
};

export const TRAINING: BrawlMode<BrawlState> = Object.freeze({
  ...common,
  id: 'training',
  title: 'Training',
  blurb: 'A dummy, hitboxes, frame data, record and replay.',
  enter: enter(false),
});

export const LESSON: BrawlMode<BrawlState> = Object.freeze({
  ...common,
  id: 'lesson',
  title: 'How to play',
  blurb: 'Five short steps: move, strike, Brace, throw, special.',
  enter: enter(true),
});

/** Labels of the training card's lines for the room as it is. */
export function itemLabel(r: TrainingRoom, item: number): readonly [label: string, value: string] {
  const onOff = (bit: number): string => ((r.show & bit) !== 0 ? 'On' : 'Off');
  switch (item) {
    case Item.RESUME:
      return ['Resume', ''];
    case Item.DUMMY:
      return ['Dummy', ['Stand', 'Guard', 'Jump', 'Strike', 'Record', 'Playback'][r.dummy] ?? ''];
    case Item.RECORD:
      return [r.recording === 1 ? 'Stop recording' : r.recLen > 0 ? 'Record again' : 'Record the dummy', ''];
    case Item.HITBOXES:
      return ['Hitboxes', onOff(Show.HITBOXES)];
    case Item.FRAMES:
      return ['Frame data', onOff(Show.FRAMES)];
    case Item.INPUTS:
      return ['Input display', onOff(Show.INPUTS)];
    case Item.REFILL:
      return ['Refill', REFILL_NAMES[r.refill] ?? ''];
    case Item.FIGHTER:
      return ['Your fighter', FIGHTERS[r.me]!.name];
    case Item.FOE:
      return ['Dummy fighter', FIGHTERS[r.foe]!.name];
    case Item.MOVES:
      return ['Move list', ''];
    case Item.CONTROLS:
      return ['Controls', ''];
    case Item.LEAVE:
      return [r.lesson > 0 && r.lesson < LESSON_DONE ? 'Leave the lesson' : 'Leave training', ''];
    case Item.SKIP:
      return ['Skip this step', ''];
    case Item.RESTART:
      return ['Start the lesson again', ''];
    default:
      return ['', ''];
  }
}
