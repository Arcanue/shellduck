/**
 * The agent seat of Tactics: what Claude or Codex (through the provider layer) sees and may do, the
 * way src/games/tic-tac-toe/module-agent.ts does it. `tacticsCandidates` lists the legal picks with
 * an engine score each, `tacticsPublicState` describes the beat in plain text, and the model answers
 * with ONE candidate id; the candidate's `input` is the pick as an ordinary input (module-keymap.ts
 * `Cmd.TACTIC`), so a model's seat plays exactly like a player's or a bot's.
 *
 * Neither ever holds the opponent's pick for the beat being planned: only what has been revealed.
 * The score is the expected value of the pick against the opponent's revealed habits at this range
 * (the Hard bot's read), scaled to -1..1.
 *
 * SEAM(providers): engine/contracts/game.ts lets only turn-based games offer `candidates`, and Beak
 * Brawl is a real-time game with this one turn-based mode. Until the contract allows it per mode
 * (or the provider layer asks a mode), the provider layer reaches these through
 * `BEAK_TACTICS_AGENT` (engine.ts exports it).
 */

import type { Candidate } from '../../../engine/contracts/index.js';
import { Cmd, packInput, type BrawlInput } from '../module-keymap.js';
import type { BrawlState } from '../module-state.js';
import { expected, payoffTable, readHabits } from './bot.js';
import { viewOf } from './match.js';
import { FIGHTERS } from '../fighters.js';
import { BAND_NAMES, OPTION_BLURBS, OPTION_COUNT, OPTION_IDS, OPTION_NAMES, REASONS, actOf, specialLevel } from './rules.js';
import { Last, Lock, PLAN_FRAMES, ROUND_BEATS, TACTICS_KIND, TP, habitAt, type TacticsState } from './state.js';

/** The Tactics state of a Beak Brawl state, when a Tactics match is on. */
export function tacticsOf(s: BrawlState): TacticsState | undefined {
  const ext = s.ext;
  return ext !== null && ext.kind === TACTICS_KIND ? (ext as TacticsState) : undefined;
}

/** The input that locks in `opt` for a seat. */
export function tacticInput(opt: number): BrawlInput {
  return packInput(0, 0, Cmd.TACTIC, opt);
}

/** Whether `player` has a pick to make now. */
export function awaitingPick(s: BrawlState, player: number): boolean {
  const ts = tacticsOf(s);
  return ts !== undefined && s.paused === 0 && ts.phase === TP.PLAN && (player === 0 || player === 1) && ts.choice[player]! < 0 && ts.locked[player] !== Lock.HIDDEN;
}

/** What a pick is called and does for `player`'s fighter at the current range. */
export function pickLabel(s: BrawlState, player: number, opt: number): string {
  const ts = tacticsOf(s)!;
  const f = s.fight;
  const act = actOf(opt, f.who[player]!, ts.band, f.p[player]!.meter);
  const named = act.name !== OPTION_NAMES[opt] ? ` (${act.name})` : '';
  return `${OPTION_NAMES[opt]!}${named}`;
}

/** `candidates` for the Tactics agent seat: every pick, best engine score first; empty when none is due. */
export function tacticsCandidates(s: BrawlState, player: number): readonly Candidate<BrawlInput>[] {
  if (!awaitingPick(s, player)) return [];
  const ts = tacticsOf(s)!;
  const view = viewOf(ts, s.fight, player);
  const ev = expected(payoffTable(view), readHabits(view));
  const scale = Math.max(1, ...ev.map((v) => Math.abs(v)));
  const out: Candidate<BrawlInput>[] = [];
  for (let opt = 0; opt < OPTION_COUNT; opt++) {
    out.push({ id: OPTION_IDS[opt]!, label: pickLabel(s, player, opt), score: Math.round((ev[opt]! / scale) * 1000) / 1000, input: tacticInput(opt) });
  }
  return out.sort((a, b) => b.score - a.score || OPTION_IDS.indexOf(a.id) - OPTION_IDS.indexOf(b.id));
}

/** The rules in a few lines, for a provider's system prompt (provider.ts `MatchSpec.rules`). */
export const TACTICS_RULES = [
  'Beak Brawl Tactics: a turn-based duck fight. Each beat both fighters secretly pick one move; then both are revealed and resolved together.',
  'Range is close, mid or far. Strike-L and Throw reach close; Strike-H reaches close and mid; each fighter\'s Special differs by range.',
  'Strike beats Throw, Throw beats Brace, Brace beats strikes and shots. Dodge slips throws, shots and slow strikes but a fast strike catches it.',
  'Advance and Retreat change the range: a step in shoulders a jab and pushes a Brace, a Dodge or a Retreat once close; a Retreat rolls with a hit. With one bar of Bread the Special is an armoured EX, with three a Super.',
  `1000 health, best of three rounds, ${ROUND_BEATS} beats a round (then the healthier fighter wins the round).`,
].join('\n');

/** `publicState` for the Tactics agent seat: the beat from `player`'s side, nothing hidden. */
export function tacticsPublicState(s: BrawlState, player: number): string {
  const ts = tacticsOf(s);
  if (ts === undefined) return 'No Tactics match is being played.';
  const f = s.fight;
  const me = player === 1 ? 1 : 0;
  const foe = 1 - me;
  const name = (p: number): string => FIGHTERS[f.who[p]!]!.name;
  const bread = (p: number): string => {
    const m = f.p[p]!.meter;
    const level = specialLevel(m);
    return `${(m / 1000).toFixed(1)} bars${level === 2 ? ' (Special is a Super)' : level === 1 ? ' (Special is EX)' : ''}`;
  };
  const lines = [
    `Beak Brawl Tactics, round ${f.round}, beat ${ts.beat} of ${ROUND_BEATS}. Range: ${BAND_NAMES[ts.band]!}.`,
    `You: ${name(me)} (${FIGHTERS[f.who[me]!]!.archetype.toLowerCase()}), health ${f.p[me]!.hp}/1000, Bread ${bread(me)}, rounds won ${f.p[me]!.wins}.`,
    `Opponent: ${name(foe)} (${FIGHTERS[f.who[foe]!]!.archetype.toLowerCase()}), health ${f.p[foe]!.hp}/1000, Bread ${bread(foe)}, rounds won ${f.p[foe]!.wins}.`,
  ];
  if (ts.phase === TP.PLAN) {
    lines.push(ts.locked[foe] !== Lock.NONE ? 'The opponent has picked (hidden until both have).' : 'The opponent is still choosing.');
    lines.push(`Time to pick: ${Math.ceil(ts.planLeft / 60)} of ${PLAN_FRAMES / 60} seconds.`);
  }
  const L = ts.last;
  if (L[Last.VALID] === 1) {
    const mine = L[me === 0 ? Last.A : Last.B]!;
    const theirs = L[me === 0 ? Last.B : Last.A]!;
    lines.push(
      `Last beat at ${BAND_NAMES[L[Last.BAND]!]!}: you ${OPTION_NAMES[mine]!}, they ${OPTION_NAMES[theirs]!}; ${REASONS[L[Last.WHY]!]!}. You took ${L[Last.DMG0 + me]!}, they took ${L[Last.DMG0 + foe]!}.`,
    );
  }
  // What the opponent has shown at this range, which is public: every pick is revealed.
  const seen: string[] = [];
  for (let o = 0; o < OPTION_COUNT; o++) {
    const n = ts.habit[habitAt(foe, ts.band, o)]!;
    if (n > 0) seen.push(`${OPTION_NAMES[o]!} ${n}`);
  }
  if (seen.length > 0) lines.push(`The opponent's picks so far at ${BAND_NAMES[ts.band]!}: ${seen.join(', ')}.`);
  lines.push('Your picks:');
  for (let o = 0; o < OPTION_COUNT; o++) lines.push(`- ${OPTION_IDS[o]!}: ${pickLabel(s, me, o)}. ${OPTION_BLURBS[o]!}`);
  return lines.join('\n');
}

/** The agent seat for the provider layer: candidates, public state and rules. */
export const BEAK_TACTICS_AGENT = Object.freeze({
  candidates: tacticsCandidates,
  publicState: tacticsPublicState,
  rules: TACTICS_RULES,
});
