/**
 * The crumb trade: bread goods cost less where they are made and more where they are missed. Prices
 * drift through the day, and now and then somebody knows of a district that pays double.
 */

import { createRng } from '../../engine/contracts/index.js';
import { DISTRICTS } from './city-types.js';
import { hash2 } from './math.js';
import { award, ACH } from './sim-awards.js';
import { cue, emit } from './sim-events.js';
import { CARGO_MAX } from './sim-tuning.js';
import type { CaperState } from './sim-types.js';

export const GOODS: readonly { readonly name: string; readonly base: number }[] = Object.freeze([
  { name: 'Baguettes', base: 9 },
  { name: 'Rye', base: 15 },
  { name: 'Croissants', base: 24 },
  { name: 'Blue cheese', base: 38 },
  { name: 'Plum jam', base: 58 },
  { name: 'Saffron buns', base: 92 },
]);

/** What a district pays, in hundredths of the base price: Harbor, Old Town, Downtown, Park, Mill, Suburbs. */
const TASTE: readonly (readonly number[])[] = Object.freeze([
  [120, 80, 150, 130, 55, 105],
  [85, 125, 140, 100, 60, 145],
  [140, 60, 120, 155, 90, 100],
  [55, 105, 150, 110, 130, 90],
  [150, 90, 110, 60, 125, 140],
  [60, 130, 145, 120, 105, 85],
]);

/** Minutes a price takes to move on. */
const SWING = 150;

/** Price of one unit to buy, in crumbs. */
export function priceOf(state: CaperState, good: number, district: number): number {
  const t = state.minutes / SWING;
  const i = Math.floor(t);
  const f = t - i;
  const at = (k: number): number => ((hash2(state.seed + good * 31, district * 17 + k, 91) & 255) - 128) / 128;
  const wave = 1 + (at(i) * (1 - f) + at(i + 1) * f) * 0.24;
  const tip = state.tip.good === good && state.tip.district === district && state.minutes < state.tip.until ? 2 : 1;
  return Math.max(1, Math.round((GOODS[good]!.base * TASTE[good]![district]! * wave * tip) / 100));
}

/** What a market gives for one. */
export function offerOf(state: CaperState, good: number, district: number): number {
  return Math.max(1, Math.floor(priceOf(state, good, district) * 0.93));
}

export function cargoCount(state: CaperState): number {
  return state.cargo.reduce((n, c) => n + c, 0);
}

export function earn(state: CaperState, crumbs: number): void {
  const n = Math.max(0, Math.round(crumbs));
  if (n === 0) return;
  state.crumbs += n;
  state.earned += n;
  emit(state, { type: 'score', player: 0, score: state.earned });
}

export function buy(state: CaperState, good: number, district: number): boolean {
  const price = priceOf(state, good, district);
  if (state.crumbs < price || cargoCount(state) >= CARGO_MAX) {
    cue(state, 'deny');
    return false;
  }
  state.crumbs -= price;
  state.cargo[good]!++;
  state.cargoCost[good]! += price;
  cue(state, 'buy');
  return true;
}

export function sell(state: CaperState, good: number, district: number): boolean {
  const n = state.cargo[good]!;
  if (n === 0) {
    cue(state, 'deny');
    return false;
  }
  const price = offerOf(state, good, district);
  const cost = state.cargoCost[good]! / n;
  state.cargo[good]!--;
  state.cargoCost[good] = n === 1 ? 0 : state.cargoCost[good]! - cost;
  // Only the profit is earned: buying and selling in circles is no career.
  state.crumbs += price;
  const profit = Math.round(price - cost);
  state.visit += profit;
  if (profit > 0) {
    state.earned += profit;
    emit(state, { type: 'score', player: 0, score: state.earned });
  }
  if (state.visit >= 150) award(state, ACH.MARKET);
  cue(state, 'sell');
  return true;
}

/** A new tip-off when the last one is over. */
export function stepTips(state: CaperState): boolean {
  if (state.minutes < state.tip.until + 90) return false;
  const rng = createRng(state.rng);
  state.tip = { good: rng.int(GOODS.length), district: rng.int(DISTRICTS), until: state.minutes + 330 };
  return true;
}
