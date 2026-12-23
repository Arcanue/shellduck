/**
 * Who you play against, as plain data: the view of a provider ("rival" on screen), who the opponent
 * of a game is, what a match costs, and the settings patches (decisions O1 and D9).
 *
 * The Rivals screen, a game's Opponent page, the provider service (`src/hub/providers`) and the
 * game host all use these functions, so the screen and the match cannot disagree. Nothing here makes
 * a model request. A match against a provider does, one per move, and every place that leads to such
 * a match says so first: a new one starts from the Opponent page only (`paidOpponent`), so its cost
 * statement is on screen before the key or the click that starts it.
 */

import { useMemo, useSyncExternalStore } from 'react';

import type { BotLevel, ModelInfo } from '../../engine/contracts/index.js';
import { LOCAL_OPPONENT_ID, type HubGameEntry, type HubSettings, type SavedOpponent, type SettingsPatch } from '../contracts/index.js';
import { groupDigits } from './format.js';

// ─── The view model ──────────────────────────────────────────────────────────────────────────────

/** A provider's state on screen: what its probe found, 'off' (the player's switch), or not asked yet. */
export type ProviderViewState = 'ready' | 'not-installed' | 'not-signed-in' | 'error' | 'off' | 'checking';

/** What a provider used so far (all matches, kept across restarts). */
export interface ProviderUsage {
  /** Matches it took part in: it answered at least once, or a request to it failed. A match in which it could not even be started is not one. */
  readonly matches: number;
  /** Moves it made. */
  readonly moves: number;
  /** Moves the built-in bot made for it (a timeout, an error, an illegal answer). */
  readonly fallbacks: number;
  /** Tokens its CLI reported. */
  readonly tokens: number;
  /** US dollars its CLI reported (Claude Code does; 0 when the CLI does not say). */
  readonly costUsd: number;
  /** Epoch ms of the last move. */
  readonly lastAt?: number;
}

/** No usage. */
export const NO_USAGE: ProviderUsage = Object.freeze({ matches: 0, moves: 0, fallbacks: 0, tokens: 0, costUsd: 0 });

/** One provider as the screens show it. */
export interface ProviderView {
  readonly id: string;
  readonly name: string;
  readonly state: ProviderViewState;
  /** Why it is not ready, in one line. */
  readonly reason?: string;
  /** What to do about it. */
  readonly fix?: string;
  /** The CLI's version. */
  readonly version?: string;
  /** Costs nothing (the built-in bot). */
  readonly free: boolean;
  /** One plain sentence: what a match against it costs. */
  readonly costNote: string;
  /** The models (for the built-in bot: the strengths). */
  readonly models: readonly ModelInfo[];
  /** The model a match would use now: the player's choice when the provider still lists it, else its default. */
  readonly model?: string;
  readonly usage: ProviderUsage;
}

/** The bounds of a match against a provider. */
export interface ProviderLimits {
  /** How long one move may take before the built-in bot moves instead. */
  readonly moveTimeoutMs: number;
  /** Tokens after which a match stops asking its provider. */
  readonly matchTokens: number;
}

/** What the shell needs from the provider layer. */
export interface ProvidersService {
  readonly limits: ProviderLimits;
  /** Every registered provider, the built-in bot first. The same array until something changes. */
  list(): readonly ProviderView[];
  subscribe(listener: () => void): () => void;
  /**
   * Asks the providers for their state again: runs each CLI's own version and sign-in commands.
   * Never a model request. Without `force`, only what was not asked recently.
   */
  check(force?: boolean): void;
  /** The opponent of the engine match that is live now (running or paused), when the service seated it. */
  playing(): { readonly gameId: string; readonly pick: OpponentPick } | undefined;
}

// ─── Pure logic (shared with src/hub/providers) ──────────────────────────────────────────────────

export const LEVELS: readonly BotLevel[] = ['easy', 'normal', 'hard'];
export const LEVEL_LABEL: Readonly<Record<BotLevel, string>> = { easy: 'Easy', normal: 'Normal', hard: 'Hard' };

/** A state in words. */
export function providerStateText(state: ProviderViewState): string {
  switch (state) {
    case 'ready':
      return 'ready';
    case 'not-installed':
      return 'not installed';
    case 'not-signed-in':
      return 'not signed in';
    case 'error':
      return 'problem';
    case 'off':
      return 'off';
    case 'checking':
      return 'checking';
  }
}

/** The opponent a match starts with. */
export interface OpponentPick {
  /** LOCAL_OPPONENT_ID or a provider id. */
  readonly provider: string;
  /** The bot's strength (the provider's fallback strength is always Normal). */
  readonly level: BotLevel;
  /** The model, for a provider. */
  readonly model?: string;
  /** 'Built-in bot · Normal', 'Claude'. */
  readonly label: string;
  readonly free: boolean;
  /** The player chose a provider that cannot play now: why the bot plays instead. */
  readonly instead?: string;
}

/** Why a provider in `state` cannot play ("Claude is not signed in"). */
export function unavailableText(view: Pick<ProviderView, 'name' | 'state'>): string {
  switch (view.state) {
    case 'not-installed':
      return `${view.name} is not installed`;
    case 'not-signed-in':
      return `${view.name} is not signed in`;
    case 'off':
      return `${view.name} is turned off in Rivals`;
    case 'error':
      return `${view.name} has a problem (see Rivals)`;
    default:
      return `${view.name} is not available`;
  }
}

/**
 * Who a match of `gameId` is played against: the game's own choice (its Opponent page), else the default
 * opponent. A provider that is known not to be usable (off, not installed, not signed in, a problem,
 * no longer registered) gives the built-in bot at Normal, with the reason in `instead`. A provider
 * that was not asked yet ('checking') is tried: the match itself falls back, visibly, if it cannot
 * start.
 */
export function resolveOpponent(opponents: HubSettings['opponents'], gameId: string | undefined, views: readonly ProviderView[]): OpponentPick {
  const own = gameId !== undefined && Object.prototype.hasOwnProperty.call(opponents.games, gameId) ? opponents.games[gameId] : undefined;
  const provider = own?.provider ?? opponents.default;
  const level = own?.level ?? opponents.level;
  const local = (lvl: BotLevel, instead?: string): OpponentPick => ({ provider: LOCAL_OPPONENT_ID, level: lvl, label: `Built-in bot · ${LEVEL_LABEL[lvl]}`, free: true, ...(instead !== undefined ? { instead } : {}) });
  if (provider === LOCAL_OPPONENT_ID) return local(level);
  const view = views.find((v) => v.id === provider);
  if (view === undefined) return local(level, `"${provider}" is not installed any more`);
  if (view.state !== 'ready' && view.state !== 'checking') return local(level, unavailableText(view));
  return { provider: view.id, level: 'normal', label: view.name, free: view.free, ...(view.model !== undefined ? { model: view.model } : {}) };
}

/**
 * Who a saved match of `gameId` goes on against: the opponent it was saved with, as if the game's own
 * choice named it (the bot steps in for a provider that cannot play now, as for a new match).
 */
export function savedPick(opponents: HubSettings['opponents'], gameId: string, saved: SavedOpponent, views: readonly ProviderView[]): OpponentPick {
  const pick = resolveOpponent({ ...opponents, games: { ...opponents.games, [gameId]: { provider: saved.provider, level: saved.level } } }, gameId, views);
  return saved.model !== undefined && pick.provider === saved.provider ? { ...pick, model: saved.model } : pick;
}

/** One row of a game's opponent chooser. */
export interface OpponentOption {
  readonly key: string;
  readonly provider: string;
  readonly level?: BotLevel;
  readonly label: string;
  /** 'free', 'uses tokens', or why it cannot be picked. */
  readonly note: string;
  readonly available: boolean;
  readonly free: boolean;
}

/** The rows of a game's opponent chooser: the bot at each strength, then every other provider. */
export function opponentOptions(views: readonly ProviderView[]): OpponentOption[] {
  const rows: OpponentOption[] = LEVELS.map((level) => ({ key: `${LOCAL_OPPONENT_ID}:${level}`, provider: LOCAL_OPPONENT_ID, level, label: `Built-in bot · ${LEVEL_LABEL[level]}`, note: 'free', available: true, free: true }));
  for (const v of views) {
    if (v.id === LOCAL_OPPONENT_ID) continue;
    const available = v.state === 'ready';
    const model = v.models.find((m) => m.id === v.model)?.label ?? v.model;
    rows.push({ key: v.id, provider: v.id, label: v.name, note: available ? `${model !== undefined ? `${shortModel(model)} · ` : ''}${v.free ? 'free' : 'uses tokens'}` : providerStateText(v.state), available, free: v.free });
  }
  return rows;
}

/** A model label without its description ("Haiku · smallest and fastest" → "Haiku"). */
export function shortModel(label: string): string {
  return label.split(' · ')[0] ?? label;
}

/** The key of the chooser row that `pick` is. */
export function optionKeyOf(pick: Pick<OpponentPick, 'provider' | 'level'>): string {
  return pick.provider === LOCAL_OPPONENT_ID ? `${LOCAL_OPPONENT_ID}:${pick.level}` : pick.provider;
}

/** What a rival has used so far, as one line (`5 200 tokens in 3 matches · $0.02`); nothing when it never played. */
export function usageText(usage: ProviderUsage): string | undefined {
  if (usage.matches === 0 && usage.moves === 0) return undefined;
  const what = usage.tokens > 0 ? `${groupDigits(usage.tokens)} tokens` : `${groupDigits(usage.moves)} ${usage.moves === 1 ? 'move' : 'moves'}`;
  const cost = usage.costUsd > 0 ? ` · $${usage.costUsd < 0.01 ? usage.costUsd.toFixed(4) : usage.costUsd.toFixed(2)}` : '';
  return `${what} in ${groupDigits(usage.matches)} ${usage.matches === 1 ? 'match' : 'matches'}${cost}`;
}

/** What one move cost on average so far ("about 620 tokens a move so far"), when there is anything to average. */
export function perMoveText(usage: ProviderUsage): string | undefined {
  if (usage.moves <= 0 || usage.tokens <= 0) return undefined;
  return `About ${groupDigits(Math.round(usage.tokens / usage.moves))} tokens a move so far.`;
}

/** What is said before a match that costs something starts: that it does, then how much, in plain words. */
export interface CostStatement {
  readonly headline: string;
  /** What the provider says a match costs. */
  readonly note: string;
  /** The note, and what a move cost on average so far. */
  readonly detail: string;
}

/** The statement shown before a match against `view` starts; nothing when it is free. */
export function costStatement(view: Pick<ProviderView, 'free' | 'costNote' | 'usage'>): CostStatement | undefined {
  if (view.free) return undefined;
  const average = perMoveText(view.usage);
  return { headline: 'This match spends tokens.', note: view.costNote, detail: average === undefined ? view.costNote : `${view.costNote} ${average}` };
}

/** What a match against a rival that is not free costs, as one line (its page). */
export function costLine(limits: ProviderLimits): string {
  return `Every move spends tokens. After ${groupDigits(limits.matchTokens)} in a match, the bot takes over.`;
}

/** The one line under a rival's name, only when there is something to say. */
export function statusLine(view: Pick<ProviderView, 'state'>, isDefault: boolean): string | undefined {
  switch (view.state) {
    case 'ready':
      return isDefault ? 'Your default rival' : undefined;
    case 'not-installed':
      return 'Not installed';
    case 'not-signed-in':
      return 'Not signed in';
    case 'error':
      return 'Has a problem';
    case 'off':
      return 'Turned off';
    case 'checking':
      return 'Checking…';
  }
}

/** Sets the default opponent. */
export function patchDefaultOpponent(provider: string): SettingsPatch {
  return { opponents: { default: provider } };
}

/** Sets a provider's model. */
export function patchProviderModel(opponents: HubSettings['opponents'], provider: string, model: string): SettingsPatch {
  return { opponents: { providers: { ...opponents.providers, [provider]: { ...opponents.providers[provider], model } } } };
}

/**
 * Turns a provider off or on. Turning the default opponent off makes the built-in bot the default
 * again, so "off" can never leave a match pointed at a provider that may not run.
 */
export function patchProviderOff(opponents: HubSettings['opponents'], provider: string, off: boolean): SettingsPatch {
  const { off: _was, ...rest } = opponents.providers[provider] ?? {};
  return { opponents: { providers: { ...opponents.providers, [provider]: off ? { ...rest, off: true } : rest }, ...(off && opponents.default === provider ? { default: LOCAL_OPPONENT_ID } : {}) } };
}

/** Sets the opponent of one game. */
export function patchGameOpponent(opponents: HubSettings['opponents'], gameId: string, option: Pick<OpponentOption, 'provider' | 'level'>): SettingsPatch {
  return { opponents: { games: { ...opponents.games, [gameId]: { provider: option.provider, ...(option.level !== undefined ? { level: option.level } : {}) } } } };
}

/** Whether `entry` can seat a provider in the hub (an engine game that says so in the catalog). */
export function seatsProviders(entry: Pick<HubGameEntry, 'info' | 'runtime'>): boolean {
  return entry.info.vsProviders && entry.runtime.kind === 'engine';
}

/**
 * The opponent a match of `entry` would spend tokens on, when there is one: the game can seat a
 * provider and whoever sits down is not free. That is the opponent of the saved match when one is
 * continued (`saved`), else the game's own choice, else the default. Such a match is
 * started only from the game's Opponent page, where the cost is stated before the button is pressed:
 * the shell opens that page whenever Play is asked for anywhere else (a game's page, the palette,
 * the attract reel). A provider that cannot play now is not a paid opponent: the bot plays instead.
 */
export function paidOpponent(entry: Pick<HubGameEntry, 'info' | 'runtime'> | undefined, opponents: HubSettings['opponents'], views: readonly ProviderView[], saved?: SavedOpponent): OpponentPick | undefined {
  if (entry === undefined || !seatsProviders(entry)) return undefined;
  const pick = saved === undefined ? resolveOpponent(opponents, entry.info.id, views) : savedPick(opponents, entry.info.id, saved, views);
  return pick.free ? undefined : pick;
}

// ─── Hook ────────────────────────────────────────────────────────────────────────────────────────

/** The providers, re-read after every change. */
export function useProviders(service: ProvidersService): readonly ProviderView[] {
  const subscribe = useMemo(() => (cb: () => void) => service.subscribe(cb), [service]);
  return useSyncExternalStore(subscribe, service.list, service.list);
}
