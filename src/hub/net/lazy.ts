/**
 * The hub's LAN service, loaded only when LAN play is on.
 *
 * LAN play is off on a fresh install, and most hubs never turn it on, so the hub should not pay for
 * the network stack (crypto, multicast DNS, the transport, `node:dgram`) at every start. This facade
 * is what `main.ts` imports: it answers like the real service does while LAN play is off (the same
 * snapshot, the same settings writes), and the first time the settings say "on" it imports the real
 * service (`./index.js`), hands it the listeners and forwards every call from then on.
 *
 * Nothing here opens a socket or reads the identity; that is all the real service's work.
 */

import { emptyLanSnapshot, type LanSnapshot } from '../contracts/index.js';
import { firstRunExplainer, terminalAppName } from '../../net/discovery/explainer.js';
import { cleanPeerName } from '../../net/identity/names.js';
import type { GameCatalogEntry } from '../../engine/contracts/index.js';
import type { HubLanService, LanReport, LanServiceOptions } from './service.js';

/** What builds the real service (default: import `./index.js` and call `createSystemLanService`). */
export type LanServiceLoader = (options: LanFacadeOptions) => Promise<HubLanService>;

export type LanFacadeOptions = Omit<LanServiceOptions, 'openSocket' | 'openDiscovery' | 'bindHost' | 'localAddresses' | 'resolve' | 'testConditions'> & {
  /** The game catalog: its LAN games (`meta.net` + `loadNet`) are loaded with the network code. */
  readonly gameCatalog?: () => readonly GameCatalogEntry[];
};

const loadSystem: LanServiceLoader = async ({ gameCatalog, ...options }) => {
  const net = await import('./index.js');
  const log = options.log ?? (() => undefined);
  const fromCatalog = gameCatalog === undefined ? [] : await net.lanGamesFromCatalog(gameCatalog(), (id, why) => log(`lan: ${id} cannot be played over LAN: ${why}`));
  return net.createSystemLanService({ ...options, games: [...fromCatalog, ...(options.games ?? [])] });
};

/** The LAN service, with the network code loaded on first use. `load` is for tests. */
export function createLazyLanService(options: LanFacadeOptions, load: LanServiceLoader = loadSystem): HubLanService & { readonly loaded: boolean } {
  const { settings } = options;
  const log = options.log ?? (() => undefined);
  const listeners = new Set<() => void>();
  let real: HubLanService | undefined;
  let loading: Promise<HubLanService | undefined> | undefined;
  let opened = false;
  let closed = false;
  /** The network code could not be loaded: why, in words. */
  let loadProblem: string | undefined;

  const emit = (): void => {
    for (const listener of [...listeners]) listener();
  };

  /** Imports and opens the real service (once). */
  const ensure = (): Promise<HubLanService | undefined> => {
    loading ??= load(options).then(
      async (service) => {
        if (closed) {
          await service.close();
          return undefined;
        }
        real = service;
        // The real service knows every listener from now on.
        service.subscribe(emit);
        if (opened) await service.open();
        emit();
        return service;
      },
      (error: unknown) => {
        const why = error instanceof Error ? error.message : String(error);
        log(`lan: could not load LAN play: ${why}`);
        loadProblem = `Friends could not be loaded (${why}). Try again, or reinstall Ducky Games.`;
        loading = undefined;
        emit();
        return undefined;
      },
    );
    return loading;
  };

  const wanted = (): boolean => settings.get().lan.enabled;
  const unsubscribe = settings.subscribe((next, previous) => {
    if (real !== undefined) return;
    if (next.lan.enabled && !previous.lan.enabled && opened) void ensure();
    else if (next.lan.explained !== previous.lan.explained || next.lan.name !== previous.lan.name) emit();
  });

  const offSnapshot = (): LanSnapshot => {
    const lan = settings.get().lan;
    const terminal = terminalAppName(options.env);
    const name = lan.name.trim() === '' ? 'Duck' : cleanPeerName(lan.name);
    const state = !wanted() || !opened ? 'off' : loadProblem !== undefined ? 'failed' : 'starting';
    return { ...emptyLanSnapshot(name, lan.explained), state, ...(state === 'failed' ? { problem: loadProblem! } : {}), explainer: firstRunExplainer(options.platform, terminal) };
  };
  const offReport = (): LanReport => ({ state: 'off', sockets: 0, friends: 0, online: 0, discovery: 'off' });

  return {
    get loaded() {
      return real !== undefined;
    },
    snapshot: () => real?.snapshot() ?? offSnapshot(),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setEnabled(enabled) {
      if (real !== undefined) return real.setEnabled(enabled);
      if (wanted() === enabled) {
        if (enabled && opened) {
          loadProblem = undefined;
          void ensure();
        }
        return;
      }
      settings.update({ lan: { enabled, ...(enabled ? { explained: true } : {}) } });
    },
    setName(name) {
      if (real !== undefined) return real.setName(name);
      return settings.update({ lan: { name: name.trim() === '' ? '' : cleanPeerName(name) } })[0];
    },
    markExplained() {
      if (real !== undefined) return real.markExplained();
      if (!settings.get().lan.explained) settings.update({ lan: { explained: true } });
    },
    refresh() {
      if (real !== undefined) return real.refresh();
      if (loadProblem !== undefined && wanted() && opened) {
        loadProblem = undefined;
        emit();
        void ensure();
      }
    },
    offerCode: () => real?.offerCode(),
    cancelCode: () => real?.cancelCode(),
    pairWith: (address, code) => real?.pairWith(address, code),
    connect: (address) => real?.connect(address),
    joinAt: (address) => real?.joinAt(address),
    removeFriend: (key) => real?.removeFriend(key),
    renameFriend: (key, name) => real?.renameFriend(key, name),
    hostTable: () => real?.hostTable(),
    joinFriend: (key) => real?.joinFriend(key),
    leaveTable: () => real?.leaveTable(),
    setReady: (ready) => real?.setReady(ready),
    chooseGame: (id) => real?.chooseGame(id),
    setOption: (key, value) => real?.setOption(key, value),
    start: () => real?.start(),
    pause: (paused) => real?.pause(paused),
    rematch: (want) => real?.rematch(want),
    forfeit: () => real?.forfeit(),
    toLobby: () => real?.toLobby(),
    act: (id) => real?.act(id),

    async open() {
      opened = true;
      if (real !== undefined) return real.open();
      if (wanted()) await ensure();
    },
    async settled() {
      await loading;
      await real?.settled();
    },
    async close() {
      if (closed) return;
      closed = true;
      unsubscribe();
      const service = real ?? (loading !== undefined ? await loading : undefined);
      if (service !== undefined) await service.close();
      else log('lan: closed (LAN play was off; the network code was never loaded)');
      listeners.clear();
    },
    noteJump: () => real?.noteJump(),
    noteLocalGame: (title) => real?.noteLocalGame(title),
    noteAway: () => real?.noteAway(),
    report: () => real?.report() ?? offReport(),
  };
}
