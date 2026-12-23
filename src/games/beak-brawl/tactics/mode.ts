/**
 * Tactics as a Beak Brawl mode (modes.ts `BrawlMode`): the same select screen as Versus, then a
 * turn-based match on the fight screen. Its state is BrawlState `ext` (state.ts `TacticsState`).
 *
 * Picks arrive as inputs like everything else: a player's keys and clicks (`command`), the
 * computer's pick (`bot`, the `GameModule.bot` of the seat), a model's pick (agent.ts candidates
 * carry the same input). A picker preview plays both seats inside the step.
 *
 * Mode files never import modes.ts, layout.ts or module-state.ts at run time (modes.ts lists the
 * modes, so that would be a cycle): types only.
 */

import type { BrawlMode, ModeKit } from '../modes.js';
import { CONFIRM_KEY, Cmd } from '../module-keymap.js';
import type { BrawlState } from '../module-state.js';
import { tacticInput, tacticsOf } from './agent.js';
import { TacHot, tacticsLayout, tacticsSpotAt, tacticsSpots, type TacSpot } from './layout.js';
import { botChoice, botLockAt, commitHidden, lockIn } from './match.js';
import { OPTION_COUNT, Opt } from './rules.js';
import { TACTICS_KIND, TP, loadTactics, saveTactics, type TacticsState } from './state.js';
import { beginTactics, stepTactics } from './step.js';

/** `Cmd.TACTIC` arguments: 0..7 lock that pick in; these flags do the rest. */
export const TacticArg = Object.freeze({
  /** Commit without saying what (the commit of a commit-reveal; LAN). */
  COMMIT: 0x10,
  /** Reveal pick `arg & 7` of a hidden commitment. */
  REVEAL: 0x20,
  /** Highlight pick `arg & 7` without locking it in. */
  CURSOR: 0x40,
} as const);

/** The bot level of a picker preview (both seats). */
export const TACTICS_DEMO_LEVEL = 1;

type Kit = ModeKit<BrawlState>;

function live(s: BrawlState, kit: Kit, ts: TacticsState | undefined): ts is TacticsState {
  return ts !== undefined && kit.screenOf(s) === 'fight' && s.paused === 0 && s.help === 0;
}

/** Moves a seat's highlight on the grid of options (dir: 0 up, 1 down, 2 left, 3 right). */
function moveCursor(s: BrawlState, ts: TacticsState, seat: number, dir: number): void {
  const perRow = tacticsLayout(s.viewW[seat]!, s.viewH[seat]!).perRow;
  const at = ts.cursor[seat]!;
  let next = at;
  if (dir === 2) next = (at + OPTION_COUNT - 1) % OPTION_COUNT;
  else if (dir === 3) next = (at + 1) % OPTION_COUNT;
  else if (perRow < OPTION_COUNT) next = (at + perRow) % OPTION_COUNT;
  ts.cursor[seat] = next;
}

function command(s: BrawlState, kit: Kit, seat: number, cmd: number, arg: number): boolean {
  const ts = tacticsOf(s);
  if (!live(s, kit, ts) || (seat !== 0 && seat !== 1)) return false;
  const planning = ts.phase === TP.PLAN;
  switch (cmd) {
    case Cmd.TACTIC: {
      if (!planning) return true;
      const opt = arg & 7;
      if ((arg & TacticArg.CURSOR) !== 0) ts.cursor[seat] = opt;
      else if ((arg & TacticArg.COMMIT) !== 0) {
        if (commitHidden(ts, seat)) kit.note(s, 'pick');
      } else if (lockIn(ts, seat, opt)) kit.note(s, 'pick');
      return true;
    }
    case Cmd.NAV:
      if (planning && ts.choice[seat]! < 0) {
        moveCursor(s, ts, seat, arg & 3);
        kit.note(s, 'move');
      }
      return true;
    case Cmd.CONFIRM:
      // Enter and Space lock in the highlighted move; the Light button (F, J) is its own move, Strike-L.
      if (planning && lockIn(ts, seat, arg >= CONFIRM_KEY ? ts.cursor[seat]! : Opt.SL)) kit.note(s, 'pick');
      return true;
    case Cmd.HOVER:
    case Cmd.CLICK: {
      const id = tacticsSpotAt(tacticsSpots(s.viewW[seat]!, s.viewH[seat]!), arg & 0xfff, (arg >>> 12) & 0xfff);
      s.hover[seat] = id;
      ts.hover[seat] = id >= TacHot.OPTION && id < TacHot.OPTION + OPTION_COUNT ? id - TacHot.OPTION : -1;
      if (cmd === Cmd.HOVER) return true;
      if (id === TacHot.HOW) {
        // The how-to-play card, over a paused match (as `?` does).
        s.help = 1;
        s.paused = 1;
        kit.note(s, 'pick');
      } else if (planning && (id === TacHot.LOCK || (id >= TacHot.OPTION && id < TacHot.OPTION + OPTION_COUNT))) {
        if (lockIn(ts, seat, id === TacHot.LOCK ? ts.cursor[seat]! : id - TacHot.OPTION)) kit.note(s, 'pick');
        else kit.note(s, 'denied');
      }
      return true;
    }
    default:
      return false;
  }
}

export const TACTICS: BrawlMode<BrawlState> = Object.freeze({
  id: 'tactics',
  title: 'Tactics',
  blurb: 'Turn-based: pick moves in secret, then both play out.',
  cpu: Object.freeze([false, true] as const),
  unavailable: () => undefined,
  begin(s: BrawlState): void {
    s.ext = beginTactics(s.fight, (s.seed ^ Math.imul(s.matches + 0x7ac, 0x9e3779b1)) >>> 0);
  },
  step(s: BrawlState): boolean {
    const ts = tacticsOf(s);
    if (ts === undefined) return false;
    // A picker preview has no players: the match plays both seats itself.
    stepTactics(ts, s.fight, s.attract === 1 ? [TACTICS_DEMO_LEVEL, TACTICS_DEMO_LEVEL] : [-1, -1]);
    return true;
  },
  command,
  spots(s: BrawlState, kit: Kit, seat: number): readonly TacSpot[] | undefined {
    const ts = tacticsOf(s);
    if (!live(s, kit, ts) || s.moves !== 0) return undefined;
    return tacticsSpots(s.viewW[seat]!, s.viewH[seat]!);
  },
  saveExt(s: BrawlState): Uint8Array | undefined {
    const ts = tacticsOf(s);
    return ts === undefined ? undefined : saveTactics(ts);
  },
  loadExt(s: BrawlState, bytes: Uint8Array): void {
    s.ext = loadTactics(bytes);
  },
  bot: (s: BrawlState, player: number) => tacticsBot(s, player),
});

/**
 * The computer's input for `player` in a Tactics match: its pick, once it has thought for a moment,
 * as the same input a player's key makes; nothing otherwise. It reads the public view only.
 */
export function tacticsBot(s: BrawlState, player: number): number {
  const ts = tacticsOf(s);
  if (ts === undefined || ts.phase !== TP.PLAN || s.paused === 1 || ts.choice[player]! >= 0) return 0;
  const level = Math.max(0, Math.min(2, s.level));
  if (ts.t < botLockAt(ts, player, level)) return 0;
  return tacticInput(botChoice(ts, s.fight, player, level));
}

export { TACTICS_KIND };
