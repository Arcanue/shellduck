/**
 * Splat Standoff in words: what a round's public record says about each duck, and the other short
 * texts the status lines, the cards and an agent seat's prompt share. Built from the public record
 * and a `SeatView` only, so a sentence can never tell more than its reader may know.
 */

import type { NoteCode } from './module-state.js';
import { PELLETS, ROUND_LIMIT, type Plan, type RoundRecord, type SideRecord } from './rules.js';

/** Spots are shown 1–5. */
const n = (spot: number): number => spot + 1;

/** The one-word verdict of a round, loudest thing first. */
export function headline(rec: RoundRecord): string {
  const [a, b] = rec.sides;
  const hits = (a.result === 'hit' ? 1 : 0) + (b.result === 'hit' ? 1 : 0);
  if (hits === 2) return 'DOUBLE SPLAT!';
  if (hits === 1) return 'SPLAT!';
  if (a.result === 'blocked' || b.result === 'blocked') return 'THUNK!';
  if (a.result === 'near' || b.result === 'near') return 'SPATTER!';
  if (a.result === 'miss' || b.result === 'miss') return 'MISS';
  return 'ALL QUIET';
}

/**
 * What one side did in `rec` and how it ended, as a sentence about `who` ("You", a name). `mine`
 * says whose sentence it is, for "you"/"the rival" in the object; `spot` is that side's own spot
 * when the reader may know it (its own, or a seen one), else -1.
 */
export function tellSide(rec: RoundRecord, seat: number, who: string, mine: boolean, spot: number, short = false): string {
  const side: SideRecord = rec.sides[seat]!;
  const other: SideRecord = rec.sides[1 - seat]!;
  const victim = mine ? 'the rival' : 'you';
  const Victim = mine ? 'The rival' : 'You';
  const where = spot >= 0 ? ` from ${n(spot)}` : '';
  const late = side.late ? (short ? '(time!) ' : 'Time ran out: ') : '';
  switch (side.action) {
    case 'shoot': {
      const head = `${late}${who} shot at ${n(side.target)}${short ? '' : where}: `;
      if (side.result === 'hit') return `${head}${short ? 'SPLAT!' : `SPLAT! ${Victim} lost a feather.`}`;
      if (side.result === 'blocked') {
        if (short) return `${head}blocked (THUNK)`;
        return mine ? `${head}THUNK! The rival's Brace blocked it. Its cover -1.` : `${head}THUNK! Your Brace blocked it. Your cover -1.`;
      }
      return `${head}${short ? 'miss' : `miss, nobody on ${n(side.target)}.`}`;
    }
    case 'lob': {
      const head = `${late}${who} lobbed at ${n(side.target)}${short ? '' : where}: `;
      if (side.result === 'hit') return `${head}${short ? 'SPLAT!' : `SPLAT over the cover! ${Victim} lost a feather.`}`;
      if (side.result === 'near') return `${head}${short ? `spatter shows ${n(other.at)}` : `no hit, but the spatter shows ${victim} on ${n(other.at)}.`}`;
      return `${head}${short ? 'miss' : `miss, nobody near ${n(side.target)}.`}`;
    }
    case 'brace': {
      const blocked = other.result === 'blocked';
      if (short) return `${late}${who} braced${blocked ? ' and blocked' : ''}`;
      return `${late}${who} braced${spot >= 0 ? ` on ${n(spot)}` : ''}${blocked ? ' and blocked the shot' : spot >= 0 ? '' : ', out of sight'}. +Charge.`;
    }
    case 'reload':
      if (short) return `${late}${who} reloaded`;
      return `${late}${who} reloaded${spot >= 0 ? ` on ${n(spot)}` : ', out of sight'}: ${PELLETS} pellets. +Charge.`;
    case 'dive':
      if (short) return `${late}${who} dove ${side.dive < 0 ? 'left' : 'right'}`;
      return `${late}${who} dove ${side.dive < 0 ? 'left' : 'right'}${spot >= 0 ? ` to ${n(spot)}` : ': a splash, then nothing'}.`;
    default:
      return `${who} took a start spot.`;
  }
}


/** A plan in words: "step to 4 and Shoot at 2". */
export function tellPlan(plan: Plan, from: number): string {
  if (plan.action === 'place') return `start on ${n(plan.spot)}`;
  if (plan.action === 'dive') return `Dive to ${n(plan.spot)} (no action)`;
  const move = plan.spot === from ? `stay on ${n(plan.spot)}` : `step to ${n(plan.spot)}`;
  switch (plan.action) {
    case 'shoot':
      return `${move} and Shoot at ${n(plan.target)}`;
    case 'lob':
      return `${move} and Lob at ${n(plan.target)}`;
    case 'reload':
      return `${move} and Reload`;
    default:
      return `${move} and Brace`;
  }
}

/** Why an input was refused. */
export function tellNote(code: NoteCode): string {
  switch (code) {
    case 'no-pellets':
      return 'No pellets left: Reload (R) first.';
    case 'no-charge':
      return 'No Charge: Brace or Reload for a round to earn one.';
    case 'full':
      return 'Pellets are full already.';
    case 'no-brace':
      return 'No Brace in Last Feather: the cover is gone.';
    case 'range':
      return 'That spot is out of play.';
    case 'locked':
      return 'Locked in. Waiting for the reveal.';
    case 'lesson':
      return 'Not yet.';
    case 'late':
      return 'Time ran out: stay and Brace.';
    default:
      return '';
  }
}

/** The spots of a mask as "2, 3, 4". */
export function tellSpots(spots: readonly number[]): string {
  return spots.map(n).join(', ');
}

/** The rules on one card (also the short reminder an agent seat gets). */
export const RULES: readonly string[] = Object.freeze([
  'Both ducks plan in secret, then both plans happen at once.',
  'Move: stay, step one spot, or Dive two or more spots (a Dive is your whole round).',
  'Shoot (1 pellet): splats the rival on that spot. Brace behind cover blocks it; the cover loses a hit point.',
  'Lob (uses your Charge): goes over cover, and its spatter shows a rival next to the target.',
  'Brace or Reload earns the Charge. Reload refills your 3 pellets.',
  'Shooting and lobbing show where you are. Bracing, reloading and diving keep you hidden.',
  `A set is ${ROUND_LIMIT} rounds: drench all 3 feathers, or have more dry feathers at dusk. Level: Last Feather.`,
  'Best of three sets.',
]);

/** The same in eight short lines, for views too small for the full card. */
export const RULES_SHORT: readonly string[] = Object.freeze([
  'Plan in secret; both act at once.',
  'Stay, step 1, or Dive 2+ spots.',
  'Shoot: 1 pellet. Brace blocks it.',
  'Lob: uses Charge, beats a Brace.',
  'Brace or Reload earns the Charge.',
  'Shots show you; Brace hides you.',
  `${ROUND_LIMIT} rounds a set; 3 feathers each.`,
  'Best of three sets.',
]);

/** Greedy word wrap to `width` columns (ASCII text). */
export function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line === '') line = word;
    else if (line.length + 1 + word.length <= width) line += ` ${word}`;
    else {
      out.push(line);
      line = word;
    }
  }
  if (line !== '') out.push(line);
  return out;
}
