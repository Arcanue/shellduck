/**
 * Splat Standoff with a friend: the game's network seat spec (`NetChoiceSpec`,
 * src/net/games/choice-screen.ts).
 *
 * A choice is the plan of a round (`planCode`) and whether the clock made it. The other computer
 * learns only that a plan is locked in until both are; then both play the round out. The planning
 * clock runs on each player's own screen and locks the game's default plan in when it is up.
 */

import { NEXT_DELAY, draftPlan, type SeatStats, type SplatGame, type SplatInput } from './module-state.js';
import { arenaOf, defaultPlan, isLegalPlan, planCode, planFromCode, type Plan } from './rules.js';

/** Steps the card between two sets stays up when nobody presses Enter. */
const SET_CARD_STEPS = 150;

const choosing = (s: SplatGame): boolean => s.phase === 'place' || s.phase === 'plan';
const timedOut = (s: SplatGame): boolean => choosing(s) && s.planFrames > 0 && s.phaseFrames >= s.planFrames - 1;
const legal = (s: SplatGame, seat: number, plan: Plan | undefined): plan is Plan => plan !== undefined && isLegalPlan(s.ducks[seat]!, arenaOf(s.lastFeather), plan);
const COUNTS = ['shots', 'hits', 'blocks', 'lobs', 'acted', 'late', 'hiddenRun', 'hitRun', 'setBlocks'] as const satisfies readonly (keyof SeatStats)[];

export const SPLAT_NET = Object.freeze({
  netAbi: 'splat-net-1',
  maxChoiceBytes: 2,
  start(state: SplatGame, setup: { readonly round: number }): void {
    state.match = setup.round;
  },
  choosing,
  winner: (s: SplatGame) => (s.phase === 'match-over' ? s.matchWinner : undefined),
  choice(input: SplatInput, state: SplatGame, seat: number): Uint8Array | undefined {
    // Only the clock names a whole plan here (`auto`).
    if (input.kind === 'commit') return Uint8Array.of(planCode(input.plan), 1);
    if (state.help[seat] || !(input.kind === 'lock' || (input.kind === 'tap' && input.zone === 'lock'))) return undefined;
    const plan = draftPlan(state, seat);
    return legal(state, seat, plan) ? Uint8Array.of(planCode(plan), 0) : undefined;
  },
  valid: (b: Uint8Array, state: SplatGame, seat: number): boolean => b.length === 2 && b[1]! <= 1 && legal(state, seat, planFromCode(b[0]!)),
  play(state: SplatGame, choices: readonly Uint8Array[]): void {
    choices.forEach((b, seat) => {
      const stats = state.stats[seat]!;
      // This player's own plan was counted when the picture locked it in.
      if (state.commits[seat] !== null) stats.acted--;
      state.commits[seat] = planFromCode(b[0]!)!;
      state.sealed[seat] = false;
      state.late[seat] = b[1] === 1;
      if (state.late[seat]) stats.late++;
      else stats.acted++;
    });
  },
  chosen(state: SplatGame, seat: number): void {
    state.sealed[seat] = true;
  },
  onward: (s: SplatGame): SplatInput | undefined => (s.phase === 'set-over' && s.phaseFrames >= SET_CARD_STEPS ? { kind: 'next' } : undefined),
  before(s: SplatGame): void {
    if (timedOut(s)) s.phaseFrames = s.planFrames - 2;
  },
  auto: (s: SplatGame, seat: number): SplatInput | undefined => (timedOut(s) ? { kind: 'commit', plan: defaultPlan(s.ducks[seat]!, arenaOf(s.lastFeather)) } : undefined),
  shown: (s: SplatGame) => s.phaseFrames >= NEXT_DELAY - 1,
  snapshot(s: SplatGame): Uint8Array {
    const words = [s.seed, s.phase === 'match-over' ? 2 : s.phase === 'plan' ? 1 : 0, s.set, s.round, s.lastFeather ? 1 : 0, s.suddenDeaths, ...s.sets, ...s.masks, s.matchWinner];
    s.ducks.forEach((d, seat) => {
      const stats = s.stats[seat]!;
      words.push(d.feathers, d.pellets, d.charge, d.pos, ...d.cover, ...COUNTS.map((k) => stats[k]), stats.ghost ? 1 : 0);
    });
    return new Uint8Array(Int32Array.from(words).buffer);
  },
});
