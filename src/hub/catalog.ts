/**
 * The catalog the shell sees (app.ts `HubCatalog`): the hub's games plus why one cannot run on this
 * terminal right now. Built over the game registry, so a plugin game registered at runtime shows up
 * (as an engine entry) next to the built-ins.
 */

import type { GameCatalogEntry, Registry, TerminalCaps } from '../engine/contracts/index.js';
import { meetsTier } from '../engine/contracts/index.js';
import { engineHubEntry, type HubCatalog, type HubGameEntry } from './contracts/index.js';

/** What `createHubCatalog` needs. */
export interface HubCatalogOptions {
  /** The built-in entries (src/games/catalog.ts HUB_GAMES). */
  readonly builtins: readonly HubGameEntry[];
  /** The engine game registry: entries not in `builtins` are listed too (plugins). */
  readonly games?: Registry<GameCatalogEntry>;
  /** The terminal's capabilities now (they can improve after late probe replies). */
  readonly caps: () => TerminalCaps;
  /** Classic games can run (the legacy CLI sits next to this sudocade). */
  readonly classicAvailable: boolean;
}

/** Why `entry` cannot run on a terminal with `caps`, or undefined. */
export function unavailableReason(entry: HubGameEntry, caps: TerminalCaps, classicAvailable: boolean): string | undefined {
  const info = entry.info;
  if (entry.runtime.kind === 'classic') {
    return classicAvailable ? undefined : `${info.title} is a classic game, and the classic games are not installed next to this sudocade.`;
  }
  const meta = entry.runtime.meta;
  if (!meetsTier(caps.tier, meta.minTier)) return `${info.title} needs a tier ${meta.minTier} terminal; ${caps.terminal.name} is tier ${caps.tier} here.`;
  if (meta.needsReleaseEvents && !caps.keyboard.releaseEvents) return `${info.title} needs key release events (kitty keyboard protocol), which ${caps.terminal.name} does not send.`;
  return undefined;
}

/** The shell's catalog. */
export function createHubCatalog(options: HubCatalogOptions): HubCatalog & { refresh(): void } {
  let entries: readonly HubGameEntry[] = options.builtins;
  const rebuild = (): void => {
    const known = new Set(options.builtins.map((e) => e.info.id));
    const extra = (options.games?.list() ?? []).filter((g) => !known.has(g.meta.id)).map((g) => engineHubEntry(g, { controls: 'See the help screen in game' }));
    entries = Object.freeze([...options.builtins, ...extra]);
  };
  rebuild();
  options.games?.onChange(rebuild);
  return {
    get entries() {
      return entries;
    },
    get: (id) => entries.find((e) => e.info.id === id),
    unavailable(id) {
      const entry = entries.find((e) => e.info.id === id);
      if (entry === undefined) return `There is no game "${id}".`;
      return unavailableReason(entry, options.caps(), options.classicAvailable);
    },
    refresh: rebuild,
  };
}
