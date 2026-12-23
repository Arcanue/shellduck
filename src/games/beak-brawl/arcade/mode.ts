/**
 * The Arcade ladder as a mode of the one mode menu: pick a fighter, then fight the other three and a
 * mirror of yourself, in a seeded order of rising strength. Each rival plays with its own
 * personality (rivals.ts) and says its piece before and after. A run lives in the BrawlState, so the
 * Continue shelf keeps it between fights, and a loss can be tried again.
 *
 * SEAM(duck-perks): the Rewind Token (synthesis: one per Arcade run, from the duck store) would be
 * offered on the LOST screen as a third button that replays the lost fight from its last round. The
 * duck store is another stream's; until it is merged there is no token and no button for it.
 * `ARCADE_PERK_REWIND` names the perk the host would pass in `GameOpts.perks`.
 *
 * Imports nothing from modes.ts, layout.ts or module-state.ts at run time (modes.ts imports this).
 */

import type { BrawlMode, ModeKit } from '../modes.js';
import { Cmd } from '../module-keymap.js';
import type { BrawlState } from '../module-state.js';
import { FIGHTERS } from '../fighters.js';
import { Act, ArcadeHot, arcadeSpotAt, arcadeSpots, buttonsOf } from './layout.js';
import { ARCADE_KIND, Phase, RESULT_LOCK, RUNGS, loadRun, matchOf, newRun, saveRun, scoreFor, tierOf, type ArcadeRun } from './run.js';
import { tierLevel } from './rivals.js';

/** The duck perk that would give a Rewind Token per run (see the SEAM above). Not offered yet. */
export const ARCADE_PERK_REWIND = 'beak-brawl.rewind-token';

/** The run in the state, if the state holds one. */
export function runOf(s: BrawlState): ArcadeRun | undefined {
  return s.ext !== null && s.ext.kind === ARCADE_KIND ? (s.ext as ArcadeRun) : undefined;
}

type Kit = ModeKit<BrawlState>;

function seedFor(s: BrawlState): number {
  return (s.seed ^ Math.imul(s.matches + 0x51, 0x27d4eb2d) ^ s.frame) >>> 0;
}

function show(s: BrawlState, kit: Kit, run: ArcadeRun, phase: number): void {
  run.phase = phase;
  run.at = 0;
  run.shownAt = s.frame;
  kit.toModeScreen(s);
}

function fight(s: BrawlState, kit: Kit, run: ArcadeRun): void {
  const match = matchOf(run);
  s.pick = run.pick;
  // The level the result reports (XP, achievements) follows the rung's strength.
  s.level = tierLevel(tierOf(run.rung));
  kit.startMatch(s, match);
}

/** Whether the screen still ignores presses (a result just appeared). */
export function locked(s: BrawlState, run: ArcadeRun): boolean {
  return (run.phase === Phase.WON || run.phase === Phase.LOST || run.phase === Phase.CLEAR) && s.frame - run.shownAt < RESULT_LOCK;
}

function act(s: BrawlState, kit: Kit, run: ArcadeRun, what: number): void {
  switch (what) {
    case Act.START:
      run.seed = seedFor(s);
      // The order of the rivals is drawn now, for the fighter picked.
      Object.assign(run, { ...newRun(run.pick, run.seed), shownAt: s.frame });
      show(s, kit, run, Phase.LADDER);
      kit.note(s, 'pick');
      return;
    case Act.BACK:
    case Act.TO_MENU:
      kit.toMenu(s);
      kit.note(s, 'back');
      return;
    case Act.FIGHT:
    case Act.NEXT:
      if (what === Act.NEXT) {
        show(s, kit, run, Phase.LADDER);
        kit.note(s, 'pick');
        return;
      }
      fight(s, kit, run);
      kit.note(s, 'pick');
      return;
    case Act.RETRY:
      run.continues++;
      fight(s, kit, run);
      kit.note(s, 'pick');
      return;
    case Act.GIVE_UP:
      show(s, kit, run, Phase.OVER);
      kit.note(s, 'back');
      return;
    case Act.NEW_RUN:
      s.ext = newRun(run.pick, run.seed);
      show(s, kit, s.ext as ArcadeRun, Phase.SELECT);
      kit.note(s, 'pick');
      return;
    default:
      return;
  }
}

function pressButton(s: BrawlState, kit: Kit, run: ArcadeRun, index: number): void {
  const buttons = buttonsOf(run.phase);
  const b = buttons[index];
  if (b === undefined) return;
  if (locked(s, run)) return;
  act(s, kit, run, b[0]);
}

function command(s: BrawlState, kit: Kit, seat: number, cmd: number, arg: number): boolean {
  const run = runOf(s);
  if (run === undefined || kit.screenOf(s) !== 'mode' || seat !== 0) return false;
  const buttons = buttonsOf(run.phase);
  switch (cmd) {
    case Cmd.NAV: {
      // A walk key still held when the fight ends must not move a choice that is not shown yet (to Give up).
      if (locked(s, run)) return true;
      const dir = arg & 3;
      if (run.phase === Phase.SELECT && dir >= 2) {
        run.pick = (run.pick + (dir === 2 ? FIGHTERS.length - 1 : 1)) % FIGHTERS.length;
      } else {
        const step = dir === 0 || dir === 2 ? -1 : 1;
        run.at = (run.at + step + buttons.length) % buttons.length;
      }
      kit.note(s, 'move');
      return true;
    }
    case Cmd.CONFIRM:
      pressButton(s, kit, run, run.at);
      return true;
    case Cmd.BACK:
      if (run.phase === Phase.SELECT || run.phase === Phase.LADDER || run.phase === Phase.CLEAR || run.phase === Phase.OVER) {
        kit.toMenu(s);
        kit.note(s, 'back');
      }
      return true;
    case Cmd.CLICK: {
      const id = arcadeSpotAt(s.viewW[seat]!, s.viewH[seat]!, run.phase, arg & 0xfff, (arg >>> 12) & 0xfff);
      s.hover[seat] = id;
      if (id >= ArcadeHot.CARD && id < ArcadeHot.CARD + FIGHTERS.length) {
        run.pick = id - ArcadeHot.CARD;
        kit.note(s, 'move');
      } else if (id >= ArcadeHot.BUTTON && id < ArcadeHot.BUTTON + buttons.length) {
        if (locked(s, run)) return true;
        run.at = id - ArcadeHot.BUTTON;
        pressButton(s, kit, run, run.at);
      }
      return true;
    }
    default:
      return false;
  }
}

/** The fight is over: score it and show the run's own result screen. */
function over(s: BrawlState, kit: Kit): boolean {
  const run = runOf(s);
  if (run === undefined) return false;
  const f = s.fight;
  const me = f.p[0];
  run.perfects += me.perfects;
  if (f.winner === 0) {
    run.gained = scoreFor(run.rung, me.hp, me.perfects, f.p[1].wins);
    run.score += run.gained;
    run.rung++;
    show(s, kit, run, run.rung >= RUNGS ? Phase.CLEAR : Phase.WON);
  } else {
    run.gained = 0;
    show(s, kit, run, Phase.LOST);
  }
  return true;
}

export const ARCADE: BrawlMode<BrawlState> = Object.freeze({
  id: 'arcade',
  title: 'Arcade',
  blurb: 'Four rivals, Easy to Hard. Saved between fights.',
  cpu: Object.freeze([false, true] as const),
  unavailable: () => undefined,
  enter(s: BrawlState, kit: Kit): void {
    const run = runOf(s);
    // A run still going is picked up where it was; otherwise a new one starts at the select screen.
    if (run !== undefined && (run.phase === Phase.LADDER || run.phase === Phase.WON || run.phase === Phase.LOST)) {
      run.at = 0;
      kit.toModeScreen(s);
      return;
    }
    s.ext = newRun(s.pick, seedFor(s));
    show(s, kit, s.ext as ArcadeRun, Phase.SELECT);
  },
  command,
  spots(s: BrawlState, kit: Kit, seat: number) {
    const run = runOf(s);
    if (run === undefined || kit.screenOf(s) !== 'mode') return undefined;
    return arcadeSpots(s.viewW[seat]!, s.viewH[seat]!, run.phase);
  },
  over,
  leave(s: BrawlState, kit: Kit): boolean {
    const run = runOf(s);
    if (run === undefined) return false;
    // Leaving a fight goes back to the ladder: the rung is not lost, the fight is simply not fought.
    show(s, kit, run, Phase.LADDER);
    return true;
  },
  keep(s: BrawlState, kit: Kit): boolean {
    const run = runOf(s);
    if (run === undefined) return false;
    const screen = kit.screenOf(s);
    if (screen === 'fight') return s.fight.winner < 0;
    return screen === 'mode' && (run.phase === Phase.LADDER || run.phase === Phase.WON || run.phase === Phase.LOST);
  },
  saveExt(s: BrawlState): Uint8Array | undefined {
    const run = runOf(s);
    return run === undefined ? undefined : saveRun(run);
  },
  loadExt(s: BrawlState, bytes: Uint8Array): void {
    s.ext = loadRun(bytes);
  },
});
