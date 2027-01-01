/**
 * Achievements as the shell sees them: small views, totals and a service to read them from. The
 * hub (src/hub/achievements) implements the service over `store/achievements.json`; the definitions
 * are data beside each game (`src/games/<id>/achievements.ts`), so nothing here loads a game.
 *
 * Every result is a stable reference while nothing changed, so the shell can read the service
 * through `useSyncExternalStore`.
 */

export type Medal = 'bronze' | 'silver' | 'gold';

/** The `gameId` of the hub-wide achievements. It is in players' files, so it keeps the app's old name. */
export const HUB_ACHIEVEMENTS_ID = 'ducky';
/** What a person types and reads for it (`sudocade achievements sudocade`). */
export const HUB_ACHIEVEMENTS_WORD = 'sudocade';

export interface AchievementView {
  /** `<gameId>/<id>`, or `ducky/<id>` for the hub-wide ones. */
  readonly key: string;
  /** HUB_ACHIEVEMENTS_ID for the hub-wide ones. */
  readonly gameId: string;
  readonly id: string;
  /** '???' for a hidden one that is still locked. */
  readonly title: string;
  /** A short tease for a hidden one that is still locked. */
  readonly description: string;
  readonly medal: Medal;
  readonly hidden: boolean;
  /** Epoch ms. */
  readonly unlockedAt?: number;
  /** Counted ones: progress so far, never more than the goal. */
  readonly have?: number;
  readonly goal?: number;
}

/** The medals are counts of unlocked ones. */
export interface AchievementTotals {
  readonly unlocked: number;
  readonly total: number;
  readonly bronze: number;
  readonly silver: number;
  readonly gold: number;
}

export interface AchievementsService {
  /** In display order: unlocked and locked, hidden ones last. Synchronous: no game code is loaded. */
  list(gameId: string): readonly AchievementView[];
  /** Of one game, or of everything (hub-wide ones included) without a game id. */
  totals(gameId?: string): AchievementTotals;
  /** Newest first. */
  recent(limit: number): readonly AchievementView[];
  /** The locked one closest to done (by have/goal), if any has progress. */
  nearest(gameId?: string): AchievementView | undefined;
  subscribe(listener: () => void): () => void;
}
