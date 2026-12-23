/**
 * The duck's progression service: the one place the hub changes `store/duck.json` (through the
 * store it is given) and the view the shell draws from. The rules are in rules.ts and the data
 * changes in model.ts; this file applies them to what happens in the hub.
 *
 * - `gameResult` books a finished run and says what it earned (the host adds it to the result toast).
 * - `buy` and `wear` are the shop (shop.ts): coins for clothes, and what the duck has on.
 * - `promptReturn` pays the 5 XP for a prompt jump (the agent link in link.ts decides when).
 * - A level-up is owed until the shell has shown its banner: `levelUpShown` emits the cue event
 *   (`progress.levelup`), `ackLevelUp` records that it was seen. The shell shows the banner only
 *   while the hub screens are up, never over a game. A file this hub cannot save (written by a
 *   newer build, or held by another writer) could never record that, so what it owes when it is
 *   opened is taken as seen; a level reached while this hub runs still gets its banner, once.
 * - `view()` is a snapshot that stays the same object until something changes, so the shell can
 *   subscribe to it like any store.
 */

import type { DuckWear, GameResultEvent, WearSlot } from '../../engine/contracts/index.js';
import { applyBonus, applyPromptReturn, applyResult, buyItem, celebrate, coinsOf, hatch, levelOf, openPurse, owedLevelUp, rename, setBreed, setZen, wearItem, wearOf, type DuckFile, type DuckFileStore } from './model.js';
import {
  BREEDS,
  DAILY_FULL_PLAYS,
  PROMPT_RETURN_WINDOW_MS,
  PROMPT_RETURN_XP,
  SUGGESTED_NAME,
  XP_AWARDS,
  awardFor,
  cleanName,
  dayKey,
  isBreed,
  levelFor,
  nextStage,
  playOutcome,
  soloScore,
  playsOn,
  promptReturn,
  stageFor,
  stageLabel,
  type Award,
  type DuckStage,
} from './rules.js';
import { SHOP, type ShopItem } from './shop.js';

/** A finished run, as the game host reports it. */
export interface GameResultInfo {
  readonly gameId: string;
  readonly result: GameResultEvent;
  /** The local seat (default 0). */
  readonly player?: number;
  /** The player's best score before this run. */
  readonly previousBest?: number;
  /** The game's own rating of the run (`GameEvents.xpFor`), when the game has one. */
  readonly rating?: number;
}

/** What a finished run earned. */
export interface ResultAward {
  readonly xp: number;
  /** Coins, with those of a level it brought. */
  readonly coins: number;
  readonly award: Award;
  /** A short note for the result toast (`+12 XP · +4 coins`), when there is something to say. */
  readonly note?: string;
}

/** How the duck reacts to a session right now. */
export interface DuckReaction {
  readonly kind: 'needs-you' | 'done' | 'error';
  /** The session it is about. */
  readonly key: string;
  readonly project: string;
  /** One line in the duck's voice. */
  readonly line: string;
}

/** One game's record in the view. */
export interface DuckGameView {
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

/** What the shell shows of the duck. */
export interface DuckProgressView {
  readonly hatched: boolean;
  /** The duck's name ('Egg' before the hatch). */
  readonly name: string;
  readonly breed: string;
  readonly breedLabel: string;
  readonly level: number;
  /** The stage's name. */
  readonly stage: string;
  readonly stageId: DuckStage;
  /** XP inside the level, and what the level costs. */
  readonly xp: number;
  readonly xpToNext: number;
  readonly totalXp: number;
  readonly zen: boolean;
  /** Coins to spend in the shop. */
  readonly coins: number;
  /** What it has on, and the ids of everything it owns. */
  readonly wear: DuckWear;
  readonly owned: readonly string[];
  /** Everything the shop sells. */
  readonly shop: readonly ShopItem[];
  /** What comes next: the next level, the XP left to it and the stage after this one. */
  readonly next: { readonly level: number; readonly xpLeft: number; readonly stage?: { readonly id: DuckStage; readonly label: string; readonly from: number } };
  /** A level-up whose banner is owed. */
  readonly levelUp?: { readonly from: number; readonly level: number; readonly stage?: string; readonly stageId?: DuckStage };
  readonly reaction?: DuckReaction;
  /** Why progress is not saved, when it is not. */
  readonly notice?: string;
  /** The 0.2 import, when one ran. */
  readonly imported?: { readonly level: number; readonly games: number };
  readonly tally: { readonly games: number; readonly returns: number; readonly promptReturns: number; readonly imported: number };
  readonly games: Readonly<Record<string, DuckGameView>>;
  /** The breeds on offer. */
  readonly breeds: readonly { readonly id: string; readonly label: string; readonly note: string }[];
  /** The name the hatch suggests. */
  readonly suggestedName: string;
  /** How XP is earned, for the Profile to say (rules.ts). */
  readonly xpRules: XpRules;
}

/** The XP rules in numbers. */
export interface XpRules {
  readonly win: number;
  readonly best: number;
  readonly draw: number;
  readonly finish: number;
  readonly loss: number;
  readonly promptReturn: number;
  /** Seconds a jump may take after the alert to count as a Prompt Return. */
  readonly promptReturnSeconds: number;
  /** Plays of one game in a day that earn in full; later ones earn half. */
  readonly fullPlaysPerDay: number;
}

const XP_RULES: XpRules = Object.freeze({
  win: XP_AWARDS.win,
  best: XP_AWARDS.best,
  draw: XP_AWARDS.draw,
  finish: XP_AWARDS.finish,
  loss: XP_AWARDS.loss,
  promptReturn: PROMPT_RETURN_XP,
  promptReturnSeconds: PROMPT_RETURN_WINDOW_MS / 1000,
  fullPlaysPerDay: DAILY_FULL_PLAYS,
});

/** What the service tells the hub. */
export type DuckEvent =
  /** Play a sound (the level-up banner came up). */
  | { readonly type: 'cue'; readonly cue: 'progress.levelup' }
  /** Say something in a toast. */
  | { readonly type: 'toast'; readonly id: string; readonly level: 'success' | 'info'; readonly text: string };

/** The duck's progression. */
export interface DuckProgress {
  view(): DuckProgressView;
  /** Calls `listener` after every change of the view; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /** Hatches the egg. False when the name is empty or the duck already hatched. */
  hatch(name: string, breed: string): boolean;
  /** Renames the duck. False when the name is empty. */
  rename(name: string): boolean;
  setBreed(breed: string): void;
  setZen(on: boolean): void;
  /** Books a finished run. Never throws. */
  gameResult(info: GameResultInfo): ResultAward;
  /** Pays a prompt jump (`alertAt`: when the session's needs-you alert was raised). Returns the XP paid. */
  promptReturn(alertAt: number | undefined, jumpAt: number, project?: string): number;
  /** Pays what is not a run's (an achievement's medal); in Zen mode only the coins. Returns the XP paid. */
  bonus(xp: number, coins?: number): number;
  /** Buys a thing from the shop and puts it on. False when it is not for sale, owned already or too dear. */
  buy(id: string): boolean;
  /** Puts an owned thing on its place, or (undefined) takes off what is there. False when nothing changed. */
  wear(slot: WearSlot, id: string | undefined): boolean;
  /** The welcome purse this start brought: coins for the levels from before there were any (0 on every other start). */
  readonly welcomePurse: number;
  /** The duck's reaction to a session (undefined clears it). */
  setReaction(reaction: DuckReaction | undefined): void;
  /** The level-up banner came on screen: emits the cue, once per banner. */
  levelUpShown(): void;
  /** The banner was seen. */
  ackLevelUp(): void;
  /** Calls `listener` for cues and toasts; returns the unsubscribe function. */
  onEvent(listener: (event: DuckEvent) => void): () => void;
  /** Stops listening to the store. */
  dispose(): void;
}

/** What the service needs. */
export interface DuckProgressDeps {
  readonly store: DuckFileStore;
  /** Epoch ms. */
  readonly now: () => number;
  /** The local day (YYYY-MM-DD) of an epoch time (default: this machine's time zone). */
  readonly day?: (epochMs: number) => string;
  readonly log?: (message: string) => void;
}

/** The local day of `epochMs` in this machine's time zone. */
export function localDay(epochMs: number): string {
  return dayKey(epochMs, -new Date(epochMs).getTimezoneOffset());
}

const BREED_VIEWS = Object.freeze(BREEDS.map((b) => Object.freeze({ id: b.id as string, label: b.label as string, note: b.note as string })));

/** The view of a duck file. */
export function viewOf(file: DuckFile, day: string, reaction?: DuckReaction, notice?: string): DuckProgressView {
  const hatched = file.duck !== undefined;
  const p = levelFor(file.xp);
  const stageId = stageFor(p.level, hatched);
  const owed = owedLevelUp(file);
  const after = nextStage(p.level, hatched);
  const breed = file.duck?.breed ?? BREEDS[0].id;
  const games: Record<string, DuckGameView> = {};
  for (const id of new Set([...Object.keys(file.games), ...(file.today.day === day ? Object.keys(file.today.plays) : [])])) {
    const g = file.games[id];
    const playsToday = playsOn(file.today, day, id);
    games[id] = { wins: g?.wins ?? 0, losses: g?.losses ?? 0, draws: g?.draws ?? 0, finishes: g?.finishes ?? 0, bests: g?.bests ?? 0, xp: g?.xp ?? 0, playsToday, halved: playsToday >= DAILY_FULL_PLAYS };
  }
  const imported = file.imports['claude-game-0.2'];
  let levelUp: DuckProgressView['levelUp'];
  if (owed !== undefined) {
    const grew = stageFor(owed.level) !== stageFor(owed.from);
    levelUp = { from: owed.from, level: owed.level, ...(grew ? { stage: stageLabel(stageFor(owed.level)), stageId: stageFor(owed.level) } : {}) };
  }
  return {
    hatched,
    name: file.duck?.name ?? 'Egg',
    breed,
    breedLabel: BREEDS.find((b) => b.id === breed)?.label ?? breed,
    level: p.level,
    stage: stageLabel(stageId),
    stageId,
    xp: p.into,
    xpToNext: p.need,
    totalXp: file.xp,
    zen: file.zen,
    coins: coinsOf(file),
    wear: wearOf(file),
    owned: file.cosmetics.owned,
    shop: SHOP,
    next: { level: p.level + 1, xpLeft: Math.max(0, p.need - p.into), ...(after !== undefined ? { stage: { id: after.id, label: after.label, from: after.from } } : {}) },
    ...(levelUp !== undefined ? { levelUp } : {}),
    ...(reaction !== undefined ? { reaction } : {}),
    ...(notice !== undefined ? { notice } : {}),
    ...(imported !== undefined ? { imported: { level: imported.level, games: imported.games } } : {}),
    tally: file.tally,
    games,
    breeds: BREED_VIEWS,
    suggestedName: SUGGESTED_NAME,
    xpRules: XP_RULES,
  };
}

/**
 * The note a result toast gets for an award (`coins`: with those of a level it brought). A run that
 * earned nothing says why; one that was given up needs no word, and Zen mode is quiet about all of it.
 */
export function awardNote(award: Award, coins: number = award.coins): string | undefined {
  if (award.why === 'zero-score') return 'no points, no XP';
  if (award.why === 'not-played') return 'too short for XP';
  if (award.xp <= 0) return undefined;
  const best = award.kind === 'best' ? 'new best · ' : '';
  const purse = coins > 0 ? ` · +${coins} ${coins === 1 ? 'coin' : 'coins'}` : '';
  return `${best}+${award.xp} XP${purse}${award.halved ? ` (half: over ${DAILY_FULL_PLAYS} plays today)` : ''}`;
}

/** Creates the progression service over a duck store. */
export function createDuckProgress(deps: DuckProgressDeps): DuckProgress {
  const store = deps.store;
  const day = deps.day ?? localDay;
  const listeners = new Set<() => void>();
  const eventListeners = new Set<(event: DuckEvent) => void>();
  let reaction: DuckReaction | undefined;
  let viewDay = day(deps.now());
  // Nothing done here reaches a file that cannot be saved, so "seen" would be forgotten and the same
  // banner (and its cue) would come back on every start: what such a file owes now is taken as seen.
  if (store.readOnly !== undefined && owedLevelUp(store.get()) !== undefined) store.update((f) => celebrate(f));
  const before = store.get();
  const opened = store.update(openPurse);
  const welcomePurse = store.readOnly === undefined && opened !== before ? coinsOf(opened) : 0;
  let current = viewOf(store.get(), viewDay, reaction, store.readOnly);
  /** The level whose banner already played its cue. */
  let cued = 0;

  const log = (message: string): void => {
    try {
      deps.log?.(`duck: ${message}`);
    } catch {
      // Logging is best effort.
    }
  };
  const refresh = (): void => {
    viewDay = day(deps.now());
    current = viewOf(store.get(), viewDay, reaction, store.readOnly);
    for (const l of [...listeners]) {
      try {
        l();
      } catch (error) {
        log(`a listener threw (${error instanceof Error ? error.message : String(error)})`);
      }
    }
  };
  const emit = (event: DuckEvent): void => {
    for (const l of [...eventListeners]) {
      try {
        l(event);
      } catch (error) {
        log(`an event listener threw (${error instanceof Error ? error.message : String(error)})`);
      }
    }
  };
  const unsubscribe = store.subscribe(() => refresh());

  return {
    view() {
      // A new day resets today's counts in the view even when nothing else changed.
      if (day(deps.now()) !== viewDay) {
        viewDay = day(deps.now());
        current = viewOf(store.get(), viewDay, reaction, store.readOnly);
      }
      return current;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    hatch(name, breed) {
      if (cleanName(name) === undefined || store.get().duck !== undefined) return false;
      const before = store.get();
      const after = store.update((f) => hatch(f, name, isBreed(breed) ? breed : undefined, deps.now()));
      return after !== before && after.duck !== undefined;
    },
    rename(name) {
      if (cleanName(name) === undefined || store.get().duck === undefined) return false;
      store.update((f) => rename(f, name));
      return true;
    },
    setBreed(breed) {
      store.update((f) => setBreed(f, breed));
    },
    setZen(on) {
      store.update((f) => setZen(f, on));
    },
    gameResult(info) {
      const none: Award = { xp: 0, base: 0, coins: 0, kind: 'none', halved: false, counts: false };
      try {
        const player = info.player ?? 0;
        const outcome = playOutcome(info.result, player);
        const score = soloScore(info.result, player);
        // A job inside a run that goes on reports the run's total so far, which only grows: no record.
        const personalBest = info.result.continues !== true && score !== undefined && score > 0 && (info.previousBest === undefined || score > info.previousBest);
        const today = day(deps.now());
        const file = store.get();
        const award = awardFor({
          outcome,
          ...(score !== undefined ? { score } : {}),
          personalBest,
          playsToday: playsOn(file.today, today, info.gameId),
          zen: file.zen,
          ...(info.rating !== undefined ? { gameRating: info.rating } : {}),
        });
        const after = store.update((f) => applyResult(f, { gameId: info.gameId, outcome, award, day: today }));
        // The banner waits for the hub screens; the toast over the game already says the level.
        const level = file.duck !== undefined && levelOf(after) > levelOf(file) ? `level ${levelOf(after)}!` : undefined;
        const coins = coinsOf(after) - coinsOf(file);
        const note = [file.zen ? undefined : awardNote(award, coins), level].filter((x): x is string => x !== undefined).join(' · ');
        return { xp: award.xp, coins, award, ...(note !== '' ? { note } : {}) };
      } catch (error) {
        // Progress is a bonus: a result that cannot be booked never breaks the game.
        log(`could not book a result of ${info.gameId} (${error instanceof Error ? error.message : String(error)})`);
        return { xp: 0, coins: 0, award: none };
      }
    },
    promptReturn(alertAt, jumpAt, project) {
      const xp = promptReturn({ alertAt, jumpAt, zen: store.get().zen });
      if (xp <= 0) return 0;
      store.update((f) => applyPromptReturn(f, xp));
      emit({ type: 'toast', id: 'duck:prompt-return', level: 'success', text: `Prompt Return${project !== undefined ? ` to ${project}` : ''} · +${xp} XP` });
      return xp;
    },
    bonus(xp, coins = 0) {
      const paid = store.get().zen || !(xp > 0) ? 0 : xp;
      store.update((f) => applyBonus(f, paid, coins));
      return paid;
    },
    buy(id) {
      const had = store.get();
      return store.update((f) => buyItem(f, id)) !== had;
    },
    wear(slot, id) {
      const had = store.get();
      return store.update((f) => wearItem(f, slot, id)) !== had;
    },
    welcomePurse,
    setReaction(next) {
      if (reaction === next || (reaction !== undefined && next !== undefined && reaction.kind === next.kind && reaction.key === next.key && reaction.line === next.line)) return;
      reaction = next;
      refresh();
    },
    levelUpShown() {
      const owed = owedLevelUp(store.get());
      if (owed === undefined || cued === owed.level) return;
      cued = owed.level;
      emit({ type: 'cue', cue: 'progress.levelup' });
    },
    ackLevelUp() {
      store.update((f) => celebrate(f));
    },
    onEvent(listener) {
      eventListeners.add(listener);
      return () => void eventListeners.delete(listener);
    },
    dispose() {
      unsubscribe();
      listeners.clear();
      eventListeners.clear();
    },
  };
}
