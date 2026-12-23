/**
 * What an agent seat (a provider playing through the hub) sees and may do.
 *
 * On its turn the seat is offered exactly five throws. Each one has been played out on a copy of the
 * match with the engine's own `step` (predict.ts), so its label is not a guess: "lands at x 112,
 * y 54; Duck 2 loses 28" is what will happen if that throw is chosen, because a flight is fully
 * determined by the state, the angle, the power and the bread. The seat answers with ONE id.
 *
 * The five are picked for range as well as rank: the best plain throws, the special breads worth
 * using from here, and a Feather Warp to high ground when there is one, so the choice is a real one
 * (take the sure damage, or dig the far duck out from behind its hill?).
 *
 * `publicState` says in plain text what anyone looking at the screen can see. Nothing is hidden in
 * Bread Lobbers.
 */

import type { Candidate } from '../../engine/contracts/index.js';
import { clampInt } from './fx.js';
import { inPlay } from './module-state.js';
import { duckTarget, predictShot, scoreRecord, solveAims, type Target } from './predict.js';
import { ACORN, BURROW, CRUMB, MAP_H, MAP_W, MAX_ANGLE, MAX_POWER, MAX_WIND, MIN_ANGLE, MIN_POWER, NEXT_DELAY, SIM_HZ, SPLASH, TRIPLE, WARP, WEAPONS } from './rules.js';
import { SHAPES, surfaceY } from './terrain.js';
import { CARD_NONE, IN_PLAY, OUT_KO, OUT_SOAKED, type LobGame, type LobInput, type ShotRecord } from './types.js';

/** Throws offered to an agent seat on its turn. */
export const CANDIDATE_COUNT = 5;

/** Arcs searched, for a target to the right (mirrored for the left): steep to flat. */
const FAN: readonly number[] = Object.freeze([80, 70, 60, 50, 40, 30, 20]);
const FLAT_FAN: readonly number[] = Object.freeze([45, 30, 20, 10]);
/** Corrections by read-only flight per arc. */
const REFINE = 5;

/** One throw on offer: the input, what the engine says it will do, and how good that is. */
export interface ShotOption {
  readonly id: string;
  readonly label: string;
  /** -1 … 1, higher is better for the seat. */
  readonly score: number;
  readonly input: Extract<LobInput, { kind: 'shot' }>;
  /** The engine's own record of the throw, played out on a copy. */
  readonly record: ShotRecord;
}

const duckName = (seat: number): string => `Duck ${seat + 1}`;

/** A finished throw in words. */
export function describeRecord(rec: ShotRecord): string {
  const parts: string[] = [];
  if (rec.warped) parts.push(`you appear at x ${rec.hitX}`);
  else if (rec.hitX < 0) parts.push('flies off the map');
  else parts.push(`lands at x ${rec.hitX}, y ${rec.hitY}`);
  if (rec.bounces > 0) parts.push(rec.skipped ? `skips off the pond (${rec.bounces} bounce${rec.bounces === 1 ? '' : 's'})` : `${rec.bounces} bounce${rec.bounces === 1 ? '' : 's'}`);
  let any = false;
  for (let i = 0; i < rec.damage.length; i++) {
    const who = i === rec.seat ? 'you' : duckName(i);
    const lose = i === rec.seat ? 'lose' : 'loses';
    const are = i === rec.seat ? 'are' : 'is';
    if (rec.outs[i] === OUT_SOAKED) parts.push(`${who} ${rec.damage[i]! > 0 ? `${lose} ${rec.damage[i]} and ` : ''}${i === rec.seat ? 'end' : 'ends'} up in the pond (out)`);
    else if (rec.outs[i] === OUT_KO) parts.push(`${who} ${lose} ${rec.damage[i]} and ${are} out`);
    else if (rec.damage[i]! > 0) parts.push(`${who} ${lose} ${rec.damage[i]}`);
    else continue;
    any = true;
  }
  if (!any && !rec.warped) parts.push('nobody is hurt');
  if (rec.direct) parts.push('a direct hit');
  return parts.join('; ');
}

/** Dry, high ground away from every duck: where a Feather Warp is worth throwing. */
function highGround(st: LobGame, seat: number): Target | null {
  const me = st.ducks[seat]!;
  let best: Target | null = null;
  for (let x = 8; x < MAP_W - 8; x += 2) {
    const y = surfaceY(st.cells, x);
    if (y >= st.waterY - 6 || y >= me.y - 4) continue;
    if (st.ducks.some((d, i) => i !== seat && d.out === IN_PLAY && Math.abs(d.x - x) < 14)) continue;
    if (Math.abs(x - me.x) < 12) continue;
    if (best === null || y < best.y) best = { x, y, duck: -1 };
  }
  return best;
}

/**
 * The throws on offer to `seat` right now, best first: exactly CANDIDATE_COUNT of them on its turn
 * to aim, none otherwise. Pure: the match is not changed, and no randomness is used.
 */
export function lobShotOptions(st: LobGame, seat: number): readonly ShotOption[] {
  if (st.phase !== 'aim' || st.turn !== seat || st.card !== CARD_NONE) return [];
  const me = st.ducks[seat]!;
  const foes = inPlay(st)
    .filter((i) => i !== seat)
    .sort((a, b) => Math.abs(st.ducks[a]!.x - me.x) - Math.abs(st.ducks[b]!.x - me.x) || a - b);
  const seen = new Set<string>();
  const pool: ShotOption[] = [];
  const add = (angle: number, power: number, weapon: number): void => {
    const a = clampInt(angle, MIN_ANGLE, MAX_ANGLE);
    const p = clampInt(power, MIN_POWER, MAX_POWER);
    const id = `${WEAPONS[weapon]!.id}-${a}-${p}`;
    if (seen.has(id) || me.ammo[weapon] === 0) return;
    seen.add(id);
    const record = predictShot(st, seat, a, p, weapon);
    if (record === null) return;
    pool.push({
      id,
      label: `${WEAPONS[weapon]!.name}, angle ${a}, power ${p}: ${describeRecord(record)}`,
      score: clampInt(scoreRecord(seat, record), -100, 100) / 100,
      input: { kind: 'shot', angle: a, power: p, weapon },
      record,
    });
  };
  const targets = foes.map((i) => duckTarget(st, i));
  // Plain throws: the two closest arcs at each duck.
  const perTarget = new Map<number, number>();
  for (const sol of solveAims(st, seat, targets, CRUMB, FAN, REFINE, st.wind)) {
    const n = perTarget.get(sol.target.duck) ?? 0;
    if (n >= 2) continue;
    perTarget.set(sol.target.duck, n + 1);
    add(sol.angle, sol.power, CRUMB);
  }
  // Special breads at the nearest two ducks, each along its closest arc.
  for (const weapon of [TRIPLE, ACORN, SPLASH, BURROW]) {
    if (me.ammo[weapon] === 0) continue;
    const done = new Set<number>();
    for (const sol of solveAims(st, seat, targets.slice(0, 2), weapon, weapon === BURROW ? FLAT_FAN : FAN, 3, st.wind)) {
      if (done.has(sol.target.duck)) continue;
      done.add(sol.target.duck);
      add(sol.angle, sol.power, weapon);
    }
  }
  if (me.ammo[WARP] !== 0) {
    const spot = highGround(st, seat);
    const sol = spot === null ? undefined : solveAims(st, seat, [spot], WARP, FAN, REFINE, st.wind)[0];
    if (sol !== undefined && sol.miss <= 10) add(sol.angle, sol.power, WARP);
  }
  const rank = (a: ShotOption, b: ShotOption): number => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  pool.sort(rank);
  // Range before rank: no more than two throws of one kind of bread among the five.
  const picked: ShotOption[] = [];
  const perKind = new Map<number, number>();
  for (const opt of pool) {
    if (picked.length >= CANDIDATE_COUNT) break;
    const n = perKind.get(opt.input.weapon) ?? 0;
    if (n >= 2) continue;
    perKind.set(opt.input.weapon, n + 1);
    picked.push(opt);
  }
  for (const opt of pool) if (picked.length < CANDIDATE_COUNT && !picked.includes(opt)) picked.push(opt);
  // Still short (one duck left and the cupboard bare): variations on the best throw, or on the
  // duck's own aim when nothing reaches at all.
  const base = picked[0]?.input ?? { kind: 'shot' as const, angle: me.angle, power: me.power, weapon: CRUMB };
  const tweaks: readonly (readonly [number, number])[] = [[0, 0], [0, 6], [0, -6], [4, 0], [-4, 0], [0, 12], [0, -12], [8, 0], [-8, 0], [4, 6], [-4, -6], [12, 12], [-12, -12]];
  for (const [da, dp] of tweaks) {
    if (picked.length >= CANDIDATE_COUNT) break;
    const before = pool.length;
    add(base.angle + da, base.power + dp, CRUMB);
    if (pool.length > before) picked.push(pool[pool.length - 1]!);
  }
  return picked.sort(rank);
}

/** `GameModule.candidates`: five played-out throws on `player`'s turn; "start" and "next round" on the cards. */
export function lobCandidates(st: LobGame, player: number): readonly Candidate<LobInput>[] {
  if (!Number.isInteger(player) || player < 0 || player >= st.seats || st.card !== CARD_NONE) return [];
  if (st.phase === 'ready') return player === st.turn ? [{ id: 'start', label: 'Start the match', score: 0, input: { kind: 'next' } }] : [];
  if (st.phase === 'over') return st.overFrames >= NEXT_DELAY ? [{ id: 'next', label: 'Start the next round', score: 0, input: { kind: 'next' } }] : [];
  return lobShotOptions(st, player).map(({ id, label, score, input }) => ({ id, label, score, input }));
}

/** `GameModule.publicState`: the match as text, from `player`'s side. */
export function lobPublicState(st: LobGame, player: number): string {
  const you = Number.isInteger(player) && player >= 0 && player < st.seats ? player : -1;
  const lines: string[] = [];
  lines.push(
    `Bread Lobbers, round ${st.round + 1} on ${SHAPES[st.shape] ?? 'the pond'}.${you >= 0 ? ` You are ${duckName(you)}.` : ''} ` +
      `Ducks take turns lobbing bread; a duck with no health left, or one that ends up in the pond, is out; the last duck in play wins.`,
  );
  lines.push(`The map is ${MAP_W} wide and ${MAP_H} tall; x grows to the right, y grows downwards; the pond's surface is at y ${st.waterY}.`);
  lines.push(st.wind === 0 ? 'Wind: none.' : `Wind: ${Math.abs(st.wind)} of ${MAX_WIND} to the ${st.wind > 0 ? 'right' : 'left'} (it shifts a little every turn).`);
  for (let i = 0; i < st.ducks.length; i++) {
    const d = st.ducks[i]!;
    const tag = `${duckName(i)}${i === you ? ' (you)' : ''}`;
    if (d.out === OUT_SOAKED) lines.push(`${tag}: out, in the pond.`);
    else if (d.out === OUT_KO) lines.push(`${tag}: out, no health left.`);
    else lines.push(`${tag}: at x ${d.x}, standing on y ${d.y}, health ${d.hp}.`);
  }
  // The lie of the land, every eighth column: enough to see hills and the pond between ducks.
  const profile: string[] = [];
  for (let x = 4; x < MAP_W; x += 8) {
    const y = surfaceY(st.cells, x);
    profile.push(`${x}:${y >= st.waterY ? 'pond' : y}`);
  }
  lines.push(`Ground height (x:y of the surface): ${profile.join(' ')}.`);
  if (st.phase === 'over') {
    lines.push(st.winner >= 0 ? `${duckName(st.winner)} won this round${st.winner === you ? ' (you)' : ''}.` : 'Nobody won this round.');
  } else if (st.phase === 'ready') {
    lines.push('The match has not started yet.');
  } else {
    const whose = st.turn === you ? 'It is your turn' : `It is ${duckName(st.turn)}'s turn`;
    const left = st.turnSteps > 0 && st.phase === 'aim' ? `, ${Math.ceil(st.timer / SIM_HZ)} s left` : '';
    lines.push(st.phase === 'aim' ? `${whose}${left}.` : `${duckName(st.turn)} has thrown; the bread is ${st.phase === 'flight' ? 'in the air' : 'down and the sand is settling'}.`);
    if (you >= 0 && st.ducks[you]!.out === IN_PLAY) {
      const me = st.ducks[you]!;
      const stock = WEAPONS.map((w, k) => (me.ammo[k] === 0 ? null : `${w.name}${me.ammo[k]! < 0 ? '' : ` x${me.ammo[k]}`}`)).filter((s): s is string => s !== null);
      lines.push(`Your bread: ${stock.join(', ')}.`);
      lines.push(`Aim angles: 0 is flat to the right, 90 straight up, 180 flat to the left. Power runs from ${MIN_POWER} to ${MAX_POWER}.`);
    }
  }
  lines.push(`Rounds won: ${st.wins.map((w, i) => `${duckName(i)} ${w}`).join(', ')}${st.draws > 0 ? `, nobody ${st.draws}` : ''}.`);
  return lines.join('\n');
}

/** What each kind of bread is for, as lines (the how-to-play card and provider prompts share it). */
export function breadGuide(): readonly string[] {
  return WEAPONS.map((w) => `${w.name}: ${w.use}`);
}
