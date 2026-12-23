/**
 * The achievements service: the one place the hub changes `store/achievements.json` (through the
 * store it is given), and the views the shell draws from. Definitions come in as data, so nothing
 * here loads a game.
 *
 * - `start` gives the game host a recorder for one real session. It takes the events the game emits
 *   anyway and unlocks at the moment a rule is met or the game says so. It never throws.
 * - An unlock is saved, pays its medal's XP and coins to the duck (in Zen mode only the coins) and is announced once.
 * - Opening credits what earlier numbers already prove, silently and without XP; `credited` says how
 *   many, for one summary line.
 * - A file this hub cannot save (written by a newer build, held by another writer) is shown as it
 *   is and nothing unlocks: the same unlock would otherwise pay and be announced at every start.
 * - Views are the same objects until something changes. Subscribers hear of unlocks at once and of
 *   mere progress when a run ends, so a busy game does not redraw the shell at every point.
 */

import type { AchievementSpec, BotLevel, GameEvent, GameResultEvent } from '../../engine/contracts/index.js';
import { HUB_ACHIEVEMENTS_ID, type AchievementTotals, type AchievementView, type AchievementsService, type Medal } from '../contracts/index.js';
import { localDay, playOutcome, type DuckProgress } from '../duck/index.js';
import { HUB_ACHIEVEMENTS, type HubSignals } from './hub-set.js';
import {
  beginRun,
  bookEnd,
  bookLan,
  bookProviderWin,
  bookScore,
  bookShare,
  bookStat,
  creditPast,
  isMet,
  isUnlocked,
  keyOf,
  localId,
  measure,
  progressOf,
  unlock,
  type AchievementsFile,
  type AchievementsFileStore,
  type RunEnd,
} from './model.js';

/** XP a medal pays, once. */
export const MEDAL_XP: Readonly<Record<Medal, number>> = Object.freeze({ bronze: 10, silver: 25, gold: 60 });

/** Coins it pays, by the same third as a game's (hub/duck/rules.ts). */
export const MEDAL_COINS: Readonly<Record<Medal, number>> = Object.freeze({ bronze: 3, silver: 8, gold: 20 });

/** The name an unlock of a hub-wide achievement is announced under. */
export const HUB_TITLE = 'Ducky Games';

const LOCKED_TITLE = '???';
const DEFAULT_TEASE = 'A secret. Keep playing.';

/** The AI provider in the other seat, as the provider service sees it. */
export interface ProviderRival {
  readonly id: string;
  /** Moves it made itself since its seat was set up. */
  readonly moves: number;
  /** The built-in bot has taken its seat for the rest of the match. */
  readonly benched: boolean;
}

/** A real session that begins (never a preview or the attract reel). */
export interface RunStart {
  readonly gameId: string;
  readonly seed: number;
  /** Continued from a save: its counters go on. */
  readonly continued: boolean;
  /** The built-in bot's level, when one holds the other seat. */
  readonly level?: BotLevel;
  readonly rival?: () => ProviderRival;
  /** The module's own set, for a game the hub has no definitions of (a plugin's). */
  readonly specs?: readonly AchievementSpec[];
}

/** Takes what one session emits. Nothing here throws. */
export interface RunRecorder {
  event(event: GameEvent): void;
  /** The hub restarted the match. */
  restart(seed: number): void;
}

/** The service with the hub's side of it. */
export interface HubAchievements extends AchievementsService {
  /** Unlocked at opening from what was already on record. */
  readonly credited: number;
  start(run: RunStart): RunRecorder;
  /** A finished LAN match: its outcome counts, its numbers and level do not. */
  lanResult(match: { readonly gameId: string; readonly result: GameResultEvent; readonly localSeat: number }): void;
  dispose(): void;
}

export interface AchievementsDeps {
  readonly store: AchievementsFileStore;
  /** The catalog, in order. */
  readonly games: () => readonly { readonly id: string; readonly title: string }[];
  readonly sets: Readonly<Record<string, readonly AchievementSpec[]>>;
  readonly duck: Pick<DuckProgress, 'view' | 'subscribe' | 'bonus'>;
  readonly library: { stats(gameId: string): { readonly best?: number; readonly plays: number } | undefined; subscribe(listener: () => void): () => void };
  /** An unlock, at the moment it happens. */
  readonly onUnlock: (achievement: AchievementView, gameTitle: string) => void;
  /** Epoch ms. */
  readonly now: () => number;
  /** The local day of an epoch time (default: this machine's time zone). */
  readonly day?: (epochMs: number) => string;
  readonly log?: (message: string) => void;
}

const NO_VIEWS: readonly AchievementView[] = Object.freeze([]);

/** Same keys, same values (flat objects). */
function sameFields<T extends object>(a: T, b: T): boolean {
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => x[k] === y[k]);
}
const sameList = <T>(a: readonly T[], b: readonly T[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
const same = <T>(a: T, b: T): boolean => a === b;

/** The seat-0 result as the rules read it; `outcomeOnly` for a LAN match, whose numbers may be the other seat's. */
export function runEnd(result: GameResultEvent, day: string, player = 0, level?: BotLevel, outcomeOnly = false): RunEnd {
  const score = result.scores?.[player];
  const others = (result.scores ?? []).filter((_, i) => i !== player);
  return {
    outcome: playOutcome(result, player),
    day,
    ...(level !== undefined ? { level } : {}),
    ...(result.stats !== undefined ? { stats: result.stats } : {}),
    ...(score !== undefined ? { score } : {}),
    ...(others.length > 0 ? { against: Math.max(...others) } : {}),
    ...(outcomeOnly ? { outcomeOnly: true } : {}),
  };
}

/** Creates the service over an achievements store. */
export function createAchievements(deps: AchievementsDeps): HubAchievements {
  const { store, duck, library } = deps;
  const day = deps.day ?? localDay;
  const frozen = store.readOnly !== undefined;
  const adopted = new Map<string, readonly AchievementSpec[]>();
  const listeners = new Set<() => void>();
  const log = (message: string): void => {
    try {
      deps.log?.(`achievements: ${message}`);
    } catch {
      // Logging is best effort.
    }
  };
  const guard = (what: string, run: () => void): void => {
    try {
      run();
    } catch (error) {
      log(`${what} failed (${error instanceof Error ? error.message : String(error)})`);
    }
  };
  if (frozen) log(`${store.readOnly}; nothing unlocks while this hub runs`);

  const specsOf = (gameId: string): readonly AchievementSpec[] => (Object.prototype.hasOwnProperty.call(deps.sets, gameId) ? deps.sets[gameId]! : (adopted.get(gameId) ?? []));
  const titleOf = (gameId: string): string => (gameId === HUB_ACHIEVEMENTS_ID ? HUB_TITLE : (deps.games().find((g) => g.id === gameId)?.title ?? gameId));

  // ─── Views: recomputed after a change, the old object kept when nothing in it moved ─────────────

  let version = 0;
  const memo = new Map<string, { version: number; value: unknown }>();
  function stable<T>(key: string, compute: () => T, equal: (a: T, b: T) => boolean): T {
    const hit = memo.get(key) as { version: number; value: T } | undefined;
    if (hit !== undefined && hit.version === version) return hit.value;
    const next = compute();
    const value = hit !== undefined && equal(hit.value, next) ? hit.value : next;
    memo.set(key, { version, value });
    return value;
  }

  function signals(file: AchievementsFile): HubSignals {
    const view = duck.view();
    const games = deps.games();
    const done = (id: string): boolean => {
      const specs = specsOf(id);
      return specs.length > 0 && specs.every((s) => isUnlocked(file, keyOf(id, s.id)));
    };
    const gameKeys = games.flatMap((g) => specsOf(g.id).map((s) => keyOf(g.id, s.id)));
    const hubKeys = HUB_ACHIEVEMENTS.map((s) => keyOf(HUB_ACHIEVEMENTS_ID, s.id));
    return {
      hatched: view.hatched,
      level: view.level,
      promptReturns: view.tally.promptReturns,
      gamesPlayed: games.filter((g) => (library.stats(g.id)?.plays ?? 0) > 0).length,
      gamesInCatalog: games.length,
      days: file.hub.days,
      claudeWins: file.hub.beaten['claude'] ?? 0,
      codexWins: file.hub.beaten['codex'] ?? 0,
      lanMatches: file.hub.lan,
      unlocked: [...gameKeys, ...hubKeys].filter((k) => isUnlocked(file, k)).length,
      fullSets: games.filter((g) => done(g.id)).length,
    };
  }

  function view(gameId: string, spec: { readonly id: string; readonly title: string; readonly description: string; readonly medal?: Medal; readonly hidden?: boolean; readonly tease?: string }, m: { readonly have: number; readonly goal: number } | undefined): AchievementView {
    const file = store.get();
    const key = keyOf(gameId, spec.id);
    const unlockedAt = isUnlocked(file, key) ? file.unlocked[key]! : undefined;
    const secret = spec.hidden === true && unlockedAt === undefined;
    // Counted ones only: a goal of one has nothing to count, and a secret does not say what it counts.
    const counted = m !== undefined && m.goal > 1 && !secret;
    return stable(
      `view:${key}`,
      () => ({
        key,
        gameId,
        id: localId(gameId, spec.id),
        title: secret ? LOCKED_TITLE : spec.title,
        description: secret ? (spec.tease ?? DEFAULT_TEASE) : spec.description,
        medal: spec.medal ?? 'bronze',
        hidden: spec.hidden === true,
        ...(unlockedAt !== undefined ? { unlockedAt } : {}),
        ...(counted ? { have: unlockedAt !== undefined ? m.goal : Math.max(0, Math.min(m.goal, Math.floor(m.have))), goal: m.goal } : {}),
      }),
      sameFields,
    );
  }

  function list(gameId: string): readonly AchievementView[] {
    return stable(
      `list:${gameId}`,
      () => {
        if (gameId === HUB_ACHIEVEMENTS_ID) {
          const s = signals(store.get());
          return HUB_ACHIEVEMENTS.map((spec) => view(gameId, spec, spec.measure(s)));
        }
        const specs = specsOf(gameId);
        if (specs.length === 0) return NO_VIEWS;
        const p = progressOf(store.get(), gameId);
        return [...specs.filter((s) => s.hidden !== true), ...specs.filter((s) => s.hidden === true)].map((spec) => view(gameId, spec, measure(spec, gameId, p)));
      },
      sameList,
    );
  }

  const everything = (): readonly AchievementView[] => stable('all', () => [...deps.games().flatMap((g) => list(g.id)), ...list(HUB_ACHIEVEMENTS_ID)], sameList);
  const viewsOf = (gameId: string | undefined): readonly AchievementView[] => (gameId === undefined ? everything() : list(gameId));

  // ─── Unlocking ─────────────────────────────────────────────────────────────────────────────────

  /** The hub-wide views listeners were last told of. */
  let told: readonly AchievementView[] = NO_VIEWS;
  const notify = (): void => {
    told = list(HUB_ACHIEVEMENTS_ID);
    for (const l of [...listeners]) guard('a listener', l);
  };

  /** Keys whose rule is met and that are still locked, of `gameIds` and (`hub`) of the hub-wide set. */
  function due(gameIds: readonly string[], hub = true): string[] {
    const file = store.get();
    const keys: string[] = [];
    for (const id of gameIds) {
      const p = progressOf(file, id);
      for (const spec of specsOf(id)) if (!isUnlocked(file, keyOf(id, spec.id)) && isMet(spec, id, p)) keys.push(keyOf(id, spec.id));
    }
    if (!hub) return keys;
    const s = signals(file);
    for (const spec of HUB_ACHIEVEMENTS) {
      const key = keyOf(HUB_ACHIEVEMENTS_ID, spec.id);
      const m = spec.measure(s);
      if (!isUnlocked(file, key) && m.have >= m.goal) keys.push(key);
    }
    return keys;
  }

  function announce(keys: readonly string[]): void {
    for (const key of keys) {
      const gameId = key.slice(0, key.indexOf('/'));
      const unlocked = list(gameId).find((v) => v.key === key);
      if (unlocked === undefined) continue;
      guard('paying a medal', () => void duck.bonus(MEDAL_XP[unlocked.medal], MEDAL_COINS[unlocked.medal]));
      guard('announcing an unlock', () => deps.onUnlock(unlocked, titleOf(gameId)));
    }
  }

  let settling = false;
  /**
   * Unlocks everything due. One unlock can bring another (its XP a level, its medal a shelf), so until
   * none is left. Mid-run (`hub` false) the hub-wide set is looked at only once a game's own unlocks.
   */
  function settle(gameIds: readonly string[], first: readonly string[] = [], hub = true): void {
    if (frozen || settling) return;
    settling = true;
    try {
      let keys = [...new Set([...first.filter((k) => !isUnlocked(store.get(), k)), ...due(gameIds, hub)])];
      while (keys.length > 0) {
        store.update((f) => unlock(f, keys, deps.now()));
        // On disk soon: a crash must not leave the XP paid and the unlock forgotten.
        void store.flush().catch(() => undefined);
        announce(keys);
        notify();
        const again = due(gameIds);
        if (again.some((k) => keys.includes(k))) break;
        keys = again;
      }
    } finally {
      settling = false;
    }
  }

  const offStore = store.subscribe(() => void version++);

  // ─── Opening: what is already on record, silently ──────────────────────────────────────────────

  let credited = 0;
  if (!frozen) {
    guard('crediting earlier games', () => {
      const records = duck.view().games;
      store.update((f) =>
        creditPast(
          f,
          deps.sets,
          (id) => {
            const s = library.stats(id);
            const r = records[id];
            if (s === undefined && r === undefined) return undefined;
            const ended = r === undefined ? 0 : r.wins + r.losses + r.draws + r.finishes;
            return { plays: Math.max(s?.plays ?? 0, ended), ...(s?.best !== undefined ? { best: s.best } : {}), wins: r?.wins ?? 0, draws: r?.draws ?? 0 };
          },
          deps.now(),
        ),
      );
      const ids = deps.games().map((g) => g.id);
      for (let keys = due(ids); keys.length > 0; keys = due(ids)) {
        store.update((f) => unlock(f, keys, deps.now()));
        credited += keys.length;
      }
      if (credited > 0) log(`${credited} unlocked from earlier games`);
    });
  }

  // The duck hatched, gained a level or returned promptly; a game was played for the first time.
  told = list(HUB_ACHIEVEMENTS_ID);
  const onSignal = (): void =>
    guard('a hub signal', () => {
      version++;
      // An unlock's own XP: `settle` looks again and tells the listeners when it is through.
      if (settling) return;
      settle([]);
      if (list(HUB_ACHIEVEMENTS_ID) !== told) notify();
    });
  const offDuck = duck.subscribe(onSignal);
  const offLibrary = library.subscribe(onSignal);

  // ─── A session ─────────────────────────────────────────────────────────────────────────────────

  function start(run: RunStart): RunRecorder {
    const { gameId } = run;
    if (frozen) return { event: () => undefined, restart: () => undefined };
    guard('starting a run', () => {
      if (run.specs !== undefined && specsOf(gameId).length === 0 && run.specs.length > 0) {
        adopted.set(gameId, run.specs);
        version++;
      }
      store.update((f) => beginRun(f, gameId, run.seed, run.continued));
    });
    /** Said by the game for whoever earned them: they wait for the result of the same run. */
    let onWin: string[] = [];
    let movesBefore = 0;

    function awarded(id: string, progress: number | undefined): void {
      const key = keyOf(gameId, id);
      const spec = specsOf(gameId).find((s) => keyOf(gameId, s.id) === key);
      if (spec === undefined) return;
      if (progress !== undefined && progress < 1) store.update((f) => bookShare(f, gameId, id, progress));
      else if (spec.onWin === true) onWin.push(key);
      else settle([gameId], [key]);
    }

    function ended(result: GameResultEvent): void {
      const end = runEnd(result, day(deps.now()), 0, run.level);
      const said = end.outcome === 'win' ? onWin : [];
      onWin = [];
      const rival = run.rival?.();
      const beaten = rival !== undefined && end.outcome === 'win' && !rival.benched && rival.moves > movesBefore ? rival.id : undefined;
      movesBefore = rival?.moves ?? 0;
      store.update((f) => {
        const scored = end.score !== undefined ? bookScore(f, gameId, end.score) : f;
        const booked = bookEnd(scored, gameId, specsOf(gameId), end);
        return beaten !== undefined ? bookProviderWin(booked, beaten) : booked;
      });
      settle([gameId], said);
      notify();
    }

    return {
      event: (event) => {
        if (event.type === 'cue' || event.type === 'music' || event.type === 'best') return;
        guard(`an event of ${gameId}`, () => {
          if (event.type === 'stat') {
            store.update((f) => bookStat(f, gameId, event.key, event.delta));
            settle([gameId], [], false);
          } else if (event.type === 'score') {
            if (event.player !== 0) return;
            store.update((f) => bookScore(f, gameId, event.score));
            settle([gameId], [], false);
          } else if (event.type === 'achievement') awarded(event.id, event.progress);
          else ended(event);
        });
      },
      restart: (seed) =>
        guard(`a restart of ${gameId}`, () => {
          onWin = [];
          movesBefore = run.rival?.().moves ?? 0;
          store.update((f) => beginRun(f, gameId, seed, false));
          notify();
        }),
    };
  }

  return {
    credited,
    list,
    totals(gameId) {
      return stable(
        `totals:${gameId ?? '*'}`,
        (): AchievementTotals => {
          const all = viewsOf(gameId);
          const got = all.filter((v) => v.unlockedAt !== undefined);
          const medals = (m: Medal): number => got.filter((v) => v.medal === m).length;
          return { unlocked: got.length, total: all.length, bronze: medals('bronze'), silver: medals('silver'), gold: medals('gold') };
        },
        sameFields,
      );
    },
    recent(limit) {
      return stable(
        `recent:${limit}`,
        () => {
          const order = new Map(Object.keys(store.get().unlocked).map((k, i) => [k, i]));
          return everything()
            .filter((v) => v.unlockedAt !== undefined)
            .sort((a, b) => b.unlockedAt! - a.unlockedAt! || order.get(b.key)! - order.get(a.key)!)
            .slice(0, Math.max(0, limit));
        },
        sameList,
      );
    },
    nearest(gameId) {
      return stable(
        `nearest:${gameId ?? '*'}`,
        () => {
          let best: AchievementView | undefined;
          for (const v of viewsOf(gameId)) {
            if (v.unlockedAt !== undefined || v.have === undefined || v.goal === undefined || v.have <= 0) continue;
            if (best === undefined || v.have / v.goal > best.have! / best.goal!) best = v;
          }
          return best;
        },
        same,
      );
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start,
    lanResult({ gameId, result, localSeat }) {
      if (frozen) return;
      guard(`a LAN result of ${gameId}`, () => {
        const end = runEnd(result, day(deps.now()), localSeat, undefined, true);
        if (end.outcome === 'abandoned') return;
        store.update((f) => bookLan(bookEnd(f, gameId, specsOf(gameId), end)));
        settle([gameId]);
        notify();
      });
    },
    dispose() {
      offStore();
      offDuck();
      offLibrary();
      listeners.clear();
    },
  };
}
