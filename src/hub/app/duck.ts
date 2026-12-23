/**
 * What the shell knows about the player's duck: its progress and its colours. The pictures are in
 * `scene/ducks.ts`.
 *
 * The shell may not import the progression service (src/hub/duck); `DuckPort` and `DuckView` are what
 * it needs of it, and the service matches them structurally (the host passes it to `HubShell`).
 * `memoryDuckPort` is the port of a shell that was given none (stories).
 */

import { useMemo, useSyncExternalStore } from 'react';

import type { DuckStageId, DuckWear, WearSlot } from '../../engine/contracts/index.js';
import type { DuckLook } from '../../engine/util/index.js';

export { duckPalette } from '../../engine/util/index.js';
export type { DuckStageId, DuckWear, WearSlot } from '../../engine/contracts/index.js';

/** One game's results, as the Profile lists them. */
export interface DuckGameStats {
  readonly wins: number;
  readonly losses: number;
  readonly draws: number;
  readonly finishes: number;
  readonly bests: number;
  readonly xp: number;
  /** Earning plays today. */
  readonly playsToday: number;
  /** Today's soft cap is reached: this game earns half until tomorrow. */
  readonly halved: boolean;
}

/** A thing the shop sells (src/hub/duck/shop.ts). */
export interface ShopThing {
  readonly id: string;
  readonly slot: WearSlot;
  readonly label: string;
  /** Coins. */
  readonly price: number;
  /** One short line about it. */
  readonly line: string;
}

/** What the shell shows of the duck (the progression service's view; see src/hub/duck/progress.ts). */
export interface DuckView {
  readonly hatched: boolean;
  /** The duck's name ('Egg' before the hatch). */
  readonly name: string;
  readonly breed: string;
  readonly breedLabel: string;
  readonly level: number;
  /** The stage's name. */
  readonly stage: string;
  readonly stageId: DuckStageId;
  /** XP inside the level, and what the level costs. */
  readonly xp: number;
  readonly xpToNext: number;
  readonly totalXp: number;
  /** Zen mode: no XP, no level-ups, no nudges. */
  readonly zen: boolean;
  /** Coins to spend in the shop. */
  readonly coins: number;
  /** What it has on, and the ids of everything it owns. */
  readonly wear: DuckWear;
  readonly owned: readonly string[];
  /** Everything the shop sells, by place and price. */
  readonly shop: readonly ShopThing[];
  /** What comes next: the next level, the XP left to it and the stage after this one. */
  readonly next: { readonly level: number; readonly xpLeft: number; readonly stage?: { readonly id: DuckStageId; readonly label: string; readonly from: number } };
  /** A level-up whose banner is owed. */
  readonly levelUp?: { readonly from: number; readonly level: number; readonly stage?: string; readonly stageId?: DuckStageId };
  /** How the duck reacts to a session right now. */
  readonly reaction?: { readonly kind: 'needs-you' | 'done' | 'error'; readonly key: string; readonly project: string; readonly line: string };
  /** Why progress is not saved, when it is not. */
  readonly notice?: string;
  /** Progress that came along from the 0.2 games. */
  readonly imported?: { readonly level: number; readonly games: number };
  readonly tally: { readonly games: number; readonly returns: number; readonly promptReturns: number; readonly imported: number };
  readonly games: Readonly<Record<string, DuckGameStats>>;
  /** The breeds on offer. */
  readonly breeds: readonly { readonly id: string; readonly label: string; readonly note: string }[];
  /** The name the hatch suggests. */
  readonly suggestedName: string;
  /** How XP is earned, in numbers (absent: the port counts none). */
  readonly xpRules?: {
    readonly win: number;
    readonly best: number;
    readonly draw: number;
    readonly finish: number;
    readonly loss: number;
    readonly promptReturn: number;
    readonly promptReturnSeconds: number;
    readonly fullPlaysPerDay: number;
  };
}

/** What the shell needs of the duck's progression. */
export interface DuckPort {
  /** The current view: the same object until something changes. */
  view(): DuckView;
  /** Calls `listener` after every change of the view; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /** Hatches the egg. False when the name is empty or the duck already hatched. */
  hatch(name: string, breed: string): boolean;
  /** Renames the duck. False when the name is empty. */
  rename(name: string): boolean;
  setBreed(breed: string): void;
  setZen(on: boolean): void;
  /** Buys a thing and puts it on. False when it is not for sale, owned already or too dear. */
  buy(id: string): boolean;
  /** Puts an owned thing on its place, or (undefined) takes off what is there. False when nothing changed. */
  wear(slot: WearSlot, id: string | undefined): boolean;
  /** The level-up banner came on screen (the host plays its cue). */
  levelUpShown(): void;
  /** The banner was seen. */
  ackLevelUp(): void;
}

/** The player's duck as it is drawn. */
export function lookOf(view: Pick<DuckView, 'stageId' | 'breed' | 'wear'>): DuckLook {
  return { stage: view.stageId, breed: view.breed, wear: view.wear };
}

/** The same on the water of any screen: before it hatches, the duckling it will be. */
export function swimmer(view: Pick<DuckView, 'hatched' | 'stageId' | 'breed' | 'wear'>): DuckLook {
  return view.hatched ? lookOf(view) : { ...lookOf(view), stage: 'duckling' };
}

/** "1 coin", "40 coins". */
export function coinsText(n: number): string {
  return `${n} ${n === 1 ? 'coin' : 'coins'}`;
}

/**
 * The duck's name and progress in one object, for screens that only show it.
 */
export interface DuckInfo {
  readonly name: string;
  readonly level: number;
  readonly stage: string;
  readonly xp: number;
  readonly xpToNext: number;
  /** False while the duck is still an egg (default true). */
  readonly hatched?: boolean;
}

/** The placeholder duck until the profile store lands (D7: the name is the player's choice). */
export const PLACEHOLDER_DUCK: DuckInfo = Object.freeze({ name: 'Pip', level: 1, stage: 'Duckling', xp: 0, xpToNext: 60 });

/** The port's view, re-read after every change. */
export function useDuck(port: DuckPort): DuckView {
  const subscribe = useMemo(() => (cb: () => void) => port.subscribe(cb), [port]);
  const get = useMemo(() => () => port.view(), [port]);
  return useSyncExternalStore(subscribe, get, get);
}

/** The breeds a memory port offers (the real list is the progression service's). */
const MEMORY_BREEDS = Object.freeze([Object.freeze({ id: 'call', label: 'Call duck', note: 'Small, round and loud' }), Object.freeze({ id: 'pekin', label: 'Pekin', note: 'Cream white, orange bill' })]);

/** A small shop for a memory port (the real one is the progression service's): two things in every place. */
const MEMORY_SHOP: readonly ShopThing[] = Object.freeze([
  { id: 'party-hat', slot: 'head', label: 'Party hat', price: 15, line: 'It is always somebody’s birthday.' },
  { id: 'crown', slot: 'head', label: 'Crown', price: 600, line: 'The pond has a new ruler.' },
  { id: '3d-glasses', slot: 'eyes', label: '3D glasses', price: 20, line: 'The pond in 3D. Very real.' },
  { id: 'shades', slot: 'eyes', label: 'Shades', price: 90, line: 'Too cool for the shallow end.' },
  { id: 'red-scarf', slot: 'neck', label: 'Red scarf', price: 20, line: 'Warm neck, brave heart.' },
  { id: 'bow-tie', slot: 'neck', label: 'Bow tie', price: 80, line: 'For very important puddles.' },
  { id: 'sailor-shirt', slot: 'body', label: 'Sailor shirt', price: 40, line: 'Never been to sea. Do not ask.' },
  { id: 'cape', slot: 'body', label: 'Cape', price: 260, line: 'By day, an ordinary duck.' },
]);

const STAGE_IDS: readonly DuckStageId[] = ['egg', 'duckling', 'fledgling', 'grown', 'seasoned', 'legend'];

/**
 * A port that keeps the duck in memory: what a shell without a progression service shows (stories,
 * unit tests). Names and breeds change for real, in memory; nothing is counted or saved.
 */
export function memoryDuckPort(seed: Partial<DuckView> & { readonly name: string; readonly level: number; readonly stage: string; readonly xp: number; readonly xpToNext: number }): DuckPort {
  const stageId = seed.stageId ?? STAGE_IDS.find((id) => id === seed.stage.toLowerCase()) ?? 'grown';
  let view: DuckView = {
    hatched: true,
    breed: MEMORY_BREEDS[0]!.id,
    breedLabel: MEMORY_BREEDS[0]!.label,
    stageId,
    totalXp: seed.xp,
    zen: false,
    coins: 0,
    wear: {},
    owned: [],
    shop: MEMORY_SHOP,
    next: { level: seed.level + 1, xpLeft: Math.max(0, seed.xpToNext - seed.xp) },
    tally: { games: 0, returns: 0, promptReturns: 0, imported: 0 },
    games: {},
    breeds: MEMORY_BREEDS,
    suggestedName: 'Pip',
    ...seed,
  };
  const listeners = new Set<() => void>();
  const set = (next: DuckView): void => {
    view = next;
    for (const l of [...listeners]) l();
  };
  const clean = (name: string): string => [...name.replace(/\s+/g, ' ').trim()].slice(0, 16).join('');
  return {
    view: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    hatch(name, breed) {
      const n = clean(name);
      if (n === '' || view.hatched) return false;
      const b = view.breeds.find((x) => x.id === breed) ?? view.breeds[0]!;
      set({ ...view, hatched: true, name: n, breed: b.id, breedLabel: b.label, stageId: view.stageId === 'egg' ? 'duckling' : view.stageId, stage: view.stageId === 'egg' ? 'Duckling' : view.stage });
      return true;
    },
    rename(name) {
      const n = clean(name);
      if (n === '' || !view.hatched) return false;
      set({ ...view, name: n });
      return true;
    },
    setBreed(breed) {
      const b = view.breeds.find((x) => x.id === breed);
      if (b !== undefined && b.id !== view.breed) set({ ...view, breed: b.id, breedLabel: b.label });
    },
    setZen(on) {
      if (on !== view.zen) set({ ...view, zen: on });
    },
    buy(id) {
      const thing = view.shop.find((x) => x.id === id);
      if (thing === undefined || view.owned.includes(id) || view.coins < thing.price) return false;
      set({ ...view, coins: view.coins - thing.price, owned: [...view.owned, id], wear: { ...view.wear, [thing.slot]: id } });
      return true;
    },
    wear(slot, id) {
      if (view.wear[slot] === id || (id !== undefined && !view.owned.includes(id))) return false;
      const { [slot]: _off, ...rest } = view.wear;
      set({ ...view, wear: id === undefined ? rest : { ...rest, [slot]: id } });
      return true;
    },
    levelUpShown() {},
    ackLevelUp() {
      if (view.levelUp === undefined) return;
      const next: { -readonly [K in keyof DuckView]: DuckView[K] } = { ...view };
      delete next.levelUp;
      set(next);
    },
  };
}

