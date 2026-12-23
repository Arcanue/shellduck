/**
 * The hub's provider service: the one place that knows the provider registry, the opponent settings,
 * what each provider's probe said and what it used.
 *
 * - **For the shell** (`ProvidersService`, `src/hub/app/rivals.ts`): the list of
 *   providers as the Providers section and a game's Options show them. Probes run when a screen asks
 *   (`check()`), at most once per provider at a time, and are remembered for a few minutes; a
 *   provider the player turned off is never probed. A probe runs the CLI's own version and sign-in
 *   commands and never a model request.
 * - **For the game host** (`seat`): the seats of a new match and, when a provider plays, the game
 *   module wrapped by the provider seat driver. A match against a provider is announced with a toast
 *   that says it spends tokens before the first request can be made; every move the built-in bot
 *   makes in a provider's place is announced too. Those toasts use ids starting `provider:`, which the
 *   shell shows even when "alert me while a game runs" is off: they are about the game on screen.
 * - **Usage**: matches, moves, fallbacks, tokens and dollars per provider, from the seat driver's
 *   events, into the usage store. A match counts once its provider took part in it.
 *
 * Nothing here reads a credential, and nothing a remote peer does reaches a provider (the seat
 * driver refuses matches with a remote seat).
 */

import { canSeatProvider, seatsFor } from '../../engine/app/seats.js';
import type { AnyGameModule, OpponentProvider, PlayMode, Registry, SeatInfo } from '../../engine/contracts/index.js';
import { PROVIDER_TIMEOUT_MS } from '../../engine/contracts/index.js';
import { createSeatDriver, LOCAL_PROVIDER_ID, MATCH_TOKEN_BUDGET, MAX_SAY_CHARS, probeDetail, type DescribedProvider, type ProviderFailureKind, type ProviderProbeDetail, type SeatDriverEvent, type SeatOffReason } from '../../providers/index.js';
import { LEVEL_LABEL, resolveOpponent, savedPick, shortModel, type OpponentPick, type ProviderView, type ProvidersService } from '../app/rivals.js';
import { cleanUntrustedText, type HubBus, type SettingsStore, type ToastLevel } from '../contracts/index.js';
import type { SavedOpponent } from '../library.js';
import type { UsageStore } from './usage.js';

/** How long a probe's answer is good for before a screen asks again. */
export const PROBE_TTL_MS = 5 * 60_000;
/** A probe that takes longer than this counts as failed. */
export const PROBE_LIMIT_MS = 30_000;
/** How long a provider toast stays (longer than a session toast: it explains something). */
export const PROVIDER_TOAST_MS = 7_000;

/** What a plugin provider that does not state its cost is shown with. */
export const UNKNOWN_COST_NOTE = 'This provider does not say what a match costs. Assume every move is a paid model request.';

/** The seats and module of a new match (the game host's `seating` hook). */
export interface Seating {
  readonly module: AnyGameModule;
  readonly mode: PlayMode | 'attract';
  readonly seats: readonly SeatInfo[];
  /** The match is over: ends what was started for it. */
  end(): void;
  /** Who holds the opponent's seat (a game that seats an AI): kept with a Continue save, to seat again. */
  readonly opponent?: SavedOpponent;
  /**
   * The provider in the opponent's seat, when one was seated: the moves it made itself so far, and
   * whether the built-in bot has its seat for the rest of the match (a win then is not over it).
   */
  readonly rival?: () => { readonly id: string; readonly moves: number; readonly benched: boolean };
  /** Where a provider's own words go (cleaned, one short line), each with the move they are about. */
  readonly onSay?: (listener: (text: string) => void) => void;
}

/** The hub's provider service. */
export interface HubProviders extends ProvidersService {
  /**
   * Chooses the seats of a new match of `gameId` and wraps the module when a provider plays. A run
   * continued from a save passes the opponent it was saved with (`saved`): the same one plays on,
   * whatever the settings say now, or the built-in bot with a toast when it cannot.
   */
  seat(gameId: string, module: AnyGameModule, saved?: SavedOpponent): Seating;
  /** Ends every running match's provider sessions (hub shutdown). */
  dispose(): void;
}

/** What the service needs. */
export interface HubProvidersOptions {
  readonly registry: Registry<OpponentProvider>;
  readonly settings: Pick<SettingsStore, 'get' | 'subscribe'>;
  readonly bus: Pick<HubBus, 'notify'>;
  readonly usage: UsageStore;
  /** Epoch ms. */
  readonly now: () => number;
  readonly log?: (message: string) => void;
  readonly probeTtlMs?: number;
  /** Time limit of one move (default PROVIDER_TIMEOUT_MS). */
  readonly moveTimeoutMs?: number;
}

const BOT = 'The built-in bot (Normal)';

/** The toast for a move the bot made in a provider's place. */
export function fallbackText(name: string, kind: ProviderFailureKind, timeoutMs: number, rest: SeatOffReason | undefined): string {
  const seconds = Math.round(timeoutMs / 1000);
  const why: Readonly<Record<ProviderFailureKind, string>> = {
    timeout: `${name} took longer than ${seconds} s.`,
    crashed: `${name} stopped unexpectedly.`,
    garbage: `${name}'s answer could not be read.`,
    illegal: `${name} picked a move that is not legal.`,
    'not-signed-in': `${name} is not signed in.`,
    'not-installed': `${name} is not installed.`,
    failed: `${name} reported an error.`,
    aborted: `${name} did not answer.`,
  };
  if (rest === 'failures') return `${why[kind]} That is three times in a row, so the built-in bot (Normal) plays the rest of this match.`;
  if (rest !== undefined) return `${why[kind]} ${BOT} plays the rest of this match.`;
  return `${why[kind]} ${BOT} moved instead.`;
}

/** The toast for a provider seat the bot holds without a failed request. */
export function offText(name: string, reason: SeatOffReason): string {
  switch (reason) {
    case 'budget':
      return `${name} has used this match's limit of ${MATCH_TOKEN_BUDGET.toLocaleString('en-US').replace(/,/g, ' ')} tokens. ${BOT} plays the rest.`;
    case 'lan':
      return `${name} does not play in matches with friends. ${BOT} plays.`;
    case 'unsupported':
      return `This game cannot seat ${name}. ${BOT} plays.`;
    default:
      return `${name} is not available. ${BOT} plays.`;
  }
}

/** Creates the service. */
export function createHubProviders(options: HubProvidersOptions): HubProviders {
  const { registry, settings, usage } = options;
  const log = options.log ?? (() => undefined);
  const ttl = options.probeTtlMs ?? PROBE_TTL_MS;
  const moveTimeoutMs = options.moveTimeoutMs ?? PROVIDER_TIMEOUT_MS;
  const probes = new Map<string, { readonly detail: ProviderProbeDetail; readonly at: number }>();
  const probing = new Set<string>();
  const listeners = new Set<() => void>();
  const matches = new Set<{ close(): Promise<void> }>();
  let views: readonly ProviderView[] | undefined;
  let toastSeq = 0;
  /** The match the game host last asked seats for, until it ends. */
  let playing: { readonly gameId: string; readonly pick: OpponentPick } | undefined;

  const changed = (): void => {
    views = undefined;
    for (const l of [...listeners]) l();
  };
  const toast = (level: ToastLevel, text: string, id: string): void => options.bus.notify({ type: 'toast', toast: { id, level, text, createdAt: options.now(), ttlMs: PROVIDER_TOAST_MS } });
  const nameOf = (id: string): string => registry.get(id)?.name ?? id;
  const isOff = (id: string): boolean => id !== LOCAL_PROVIDER_ID && settings.get().opponents.providers[id]?.off === true;

  function build(): readonly ProviderView[] {
    const o = settings.get().opponents;
    const all = [...registry.list()].sort((a, b) => Number(b.id === LOCAL_PROVIDER_ID) - Number(a.id === LOCAL_PROVIDER_ID));
    return Object.freeze(
      all.map((p): ProviderView => {
        const cost = (p as DescribedProvider).cost;
        const probe = probes.get(p.id)?.detail;
        const off = isOff(p.id);
        const models = probe?.models ?? [];
        const wanted = p.id === LOCAL_PROVIDER_ID ? o.level : o.providers[p.id]?.model;
        // A saved model the provider no longer lists is not used: its default is.
        const model = wanted !== undefined && (models.length === 0 || models.some((m) => m.id === wanted)) ? wanted : models.find((m) => m.default === true)?.id;
        return {
          id: p.id,
          name: p.name,
          state: off ? 'off' : (probe?.state ?? 'checking'),
          ...(probe?.reason !== undefined && !off ? { reason: probe.reason } : {}),
          ...(probe?.fix !== undefined && !off ? { fix: probe.fix } : {}),
          ...(probe?.version !== undefined ? { version: probe.version } : {}),
          free: cost?.kind === 'free',
          costNote: cost?.note ?? UNKNOWN_COST_NOTE,
          models,
          ...(model !== undefined && (probe !== undefined || p.id !== LOCAL_PROVIDER_ID) ? { model } : {}),
          usage: usage.get(p.id),
        };
      }),
    );
  }

  function probeOne(p: OpponentProvider): void {
    if (probing.has(p.id)) return;
    probing.add(p.id);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('the check took too long')), PROBE_LIMIT_MS)));
    Promise.race([Promise.resolve().then(() => p.probe()), limit])
      .then(
        (result) => probeDetail(result),
        (error: unknown): ProviderProbeDetail => {
          log(`provider ${p.id}: the check failed: ${error instanceof Error ? error.message : String(error)}`);
          return { ok: false, state: 'error', reason: `${p.name} could not be checked.`, models: [] };
        },
      )
      .then((detail) => {
        if (timer !== undefined) clearTimeout(timer);
        probing.delete(p.id);
        probes.set(p.id, { detail, at: options.now() });
        log(`provider ${p.id}: ${detail.state}${detail.version !== undefined ? ` (version ${detail.version})` : ''}`);
        changed();
      });
  }

  function check(force = false): void {
    const now = options.now();
    for (const p of registry.list()) {
      if (isOff(p.id)) continue;
      const have = probes.get(p.id);
      if (force || have === undefined || now - have.at > ttl) probeOne(p);
    }
  }

  /**
   * `match.counted`: this match is in the provider's usage already. A match counts once the provider
   * took part in it (it answered, or a request to it failed), not when its seat was set up: a CLI
   * that could not even be started played no match.
   */
  function onEvent(event: SeatDriverEvent, title: string, model: string | undefined, match: { counted: boolean }): void {
    const name = nameOf(event.provider);
    const played = (): { matches?: number } => {
      if (match.counted) return {};
      match.counted = true;
      return { matches: 1 };
    };
    switch (event.type) {
      case 'match-start':
        // A restart of the match is a new one.
        match.counted = false;
        // Said when the match (or a restart of it) begins, before its first request can be made.
        toast('info', `${title} against ${name}${model !== undefined ? ` (${model})` : ''}: every move it makes spends tokens.`, `provider:start:${++toastSeq}`);
        return;
      case 'move':
        usage.add(event.provider, { ...played(), moves: 1, ...(event.spent.tokens !== undefined ? { tokens: event.spent.tokens } : {}), ...(event.spent.costUsd !== undefined ? { costUsd: event.spent.costUsd } : {}) });
        return;
      case 'fallback':
        usage.add(event.provider, { ...(event.rest === 'cannot-start' ? {} : played()), fallbacks: 1, ...(event.spent.tokens !== undefined ? { tokens: event.spent.tokens } : {}), ...(event.spent.costUsd !== undefined ? { costUsd: event.spent.costUsd } : {}) });
        log(`provider ${event.provider}: no usable move (${event.kind}, ${event.ms} ms)${event.rest !== undefined ? `; the bot keeps the seat (${event.rest})` : ''}`);
        toast('warning', fallbackText(name, event.kind, moveTimeoutMs, event.rest), `provider:fallback:${++toastSeq}`);
        // What the probe said may be out of date (signed out since, uninstalled): ask again.
        if (event.rest === 'cannot-start') {
          const p = registry.get(event.provider);
          if (p !== undefined) probeOne(p);
        }
        return;
      case 'off':
        log(`provider ${event.provider}: the bot has the seat (${event.reason})`);
        toast('warning', offText(name, event.reason), `provider:off:${++toastSeq}`);
        return;
      default:
        return;
    }
  }

  function seat(gameId: string, module: AnyGameModule, saved?: SavedOpponent): Seating {
    const meta = module.meta;
    const now = settings.get().opponents;
    // A game that cannot seat a provider keeps the seats it always had, at the strength that is set.
    if (!canSeatProvider(module)) return { module, ...seatsFor(meta, { provider: LOCAL_PROVIDER_ID, level: now.level }), end: () => undefined };
    const current = views ?? (views = build());
    const chosen = saved === undefined ? resolveOpponent(now, gameId, current) : savedPick(now, gameId, saved, current);
    if (chosen.instead !== undefined) toast('warning', `${meta.title}: ${chosen.instead}, so the built-in bot (${LEVEL_LABEL[chosen.level]}) plays.`, `provider:instead:${++toastSeq}`);
    const provider = chosen.provider === LOCAL_PROVIDER_ID ? undefined : registry.get(chosen.provider);
    const pick: OpponentPick = provider === undefined && chosen.provider !== LOCAL_PROVIDER_ID ? { provider: LOCAL_PROVIDER_ID, level: now.level, label: `Built-in bot · ${LEVEL_LABEL[now.level]}`, free: true } : chosen;
    const mine = { gameId, pick };
    playing = mine;
    const ended = (): void => {
      if (playing === mine) playing = undefined;
    };
    // What a save keeps: the opponent that really sits (the bot, when the chosen provider could not).
    const opponent: SavedOpponent = { provider: pick.provider, level: pick.level, ...(pick.model !== undefined ? { model: pick.model } : {}) };
    if (provider === undefined) return { module, ...seatsFor(meta, { provider: LOCAL_PROVIDER_ID, level: pick.level }), end: ended, opponent };
    const view = current.find((v) => v.id === pick.provider);
    const label = view?.models.find((m) => m.id === pick.model)?.label ?? pick.model;
    const model = label !== undefined ? shortModel(label) : undefined;
    const seating = seatsFor(meta, { provider: provider.id, name: provider.name });
    const counting = { counted: false };
    const rival = { moves: 0, benched: false };
    let hear: (text: string) => void = () => undefined;
    const driver = createSeatDriver({
      game: module,
      seats: seating.seats,
      provider: (id) => (isOff(id) ? undefined : registry.get(id)),
      model: (id) => (id === pick.provider ? pick.model : undefined),
      onEvent: (event) => {
        if (event.type === 'match-start') rival.benched = false;
        else if (event.type === 'move') rival.moves++;
        else if (event.type === 'off' || (event.type === 'fallback' && event.rest !== undefined)) rival.benched = true;
        onEvent(event, meta.title, model, counting);
      },
      talk: () => settings.get().opponents.talk,
      // A model's text: as untrusted as a session title.
      onSay: (_player, text) => hear(cleanUntrustedText(text, MAX_SAY_CHARS)),
      timeoutMs: moveTimeoutMs,
    });
    matches.add(driver);
    // The probe never ran (the hub just started): ask now, so Providers shows what the match finds.
    if (view?.state === 'checking') probeOne(provider);
    log(`provider ${provider.id}: a match of ${gameId} starts${pick.model !== undefined ? ` (model ${pick.model})` : ''}`);
    return {
      module: driver.game as AnyGameModule,
      mode: seating.mode,
      seats: seating.seats,
      opponent,
      rival: () => ({ id: provider.id, ...rival }),
      onSay: (listener) => {
        hear = listener;
      },
      end: () => {
        ended();
        matches.delete(driver);
        void driver.close();
      },
    };
  }

  const offSettings = settings.subscribe((next, previous) => {
    if (next.opponents !== previous.opponents) changed();
  });
  const offRegistry = registry.onChange(() => {
    for (const id of [...probes.keys()]) if (!registry.has(id)) probes.delete(id);
    changed();
  });
  const offUsage = usage.subscribe(changed);
  // The built-in bot needs no CLI: it is ready from the start.
  const local = registry.get(LOCAL_PROVIDER_ID);
  if (local !== undefined) probeOne(local);

  return {
    limits: Object.freeze({ moveTimeoutMs, matchTokens: MATCH_TOKEN_BUDGET }),
    list: () => (views ??= build()),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    check,
    playing: () => playing,
    seat,
    dispose() {
      offSettings();
      offRegistry();
      offUsage();
      for (const m of [...matches]) void m.close();
      matches.clear();
      listeners.clear();
    },
  };
}
