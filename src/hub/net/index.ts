/**
 * LAN play in the hub: the service the Multiplayer section talks to, the LAN games, and the lines
 * `sudocade doctor` prints about the network. See service.ts for the rules it keeps.
 */

import { lookup } from 'node:dns/promises';
import { networkInterfaces } from 'node:os';

import { systemClock } from '../../engine/loop/index.js';
import { SudocadeDiscovery, openMdnsSocket, planInterfaces } from '../../net/discovery/index.js';
import { impairSocket, parseNetSimSpec, type LinkConditions } from '../../net/sim/index.js';
import { openUdpSocket } from '../../net/transport/index.js';
import { LAN_PROTOCOL, createLanService, type HubLanService, type LanDiscovery, type LanServiceOptions } from './service.js';

export { createLanGameRegistry, lanGameCount, lanGamesFromCatalog, netTurnSpecProblems, tableGameOf, turnGameAdapter, type LanGameAdapter, type LanGameOption, type LanPlay } from './games.js';
export { LAN_ABI, LAN_PROTOCOL, createLanService, describeEnd, lanOutcome, type HubLanService, type LanMatchResult, type LanDiscovery, type LanReport, type LanServiceOptions } from './service.js';
export { endCard, heldCard, lanMatch, type LanMatch, type LanMatchFriend } from './match.js';
export { lanDoctorLines, type LanDoctorInput, type LanDoctorLine } from './doctor.js';
export { lanNoticeListener, type LanAwayTarget } from './hub-notices.js';

/**
 * Switches for LAN play from the environment:
 * - `SUDOCADE_LAN_BIND`: the IP to listen on (default every IPv4 interface; `127.0.0.1` keeps it on this computer).
 * - `SUDOCADE_LAN_DISCOVERY=off`: no multicast DNS; friends connect by address.
 * - `SUDOCADE_LAN_NETSIM=<spec>`: NetSim bad weather on what this hub sends (`parseNetSimSpec`, e.g.
 *   `awdl,latency=150,loss=10%`), for gate runs of two hubs on 127.0.0.1. A spec that does not parse
 *   is ignored.
 */
export function lanEnvironment(env: Readonly<Record<string, string | undefined>>): { readonly bindHost?: string; readonly discovery: boolean; readonly netsim?: { readonly conditions: LinkConditions; readonly seed?: number } } {
  const bind = env['SUDOCADE_LAN_BIND']?.trim();
  const off = (env['SUDOCADE_LAN_DISCOVERY'] ?? '').trim().toLowerCase();
  const sim = env['SUDOCADE_LAN_NETSIM']?.trim();
  const parsed = sim === undefined || sim === '' ? undefined : parseNetSimSpec(sim);
  return {
    ...(bind !== undefined && /^[0-9a-fA-F.:]{2,45}$/.test(bind) ? { bindHost: bind } : {}),
    discovery: !(off === 'off' || off === '0' || off === 'false' || off === 'no'),
    ...(parsed?.ok === true ? { netsim: { conditions: parsed.conditions, ...(parsed.seed !== undefined ? { seed: parsed.seed } : {}) } } : {}),
  };
}

/** The real network for the service: a UDP socket, multicast DNS, this computer's addresses and the system resolver. */
export function systemLan(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform = process.platform): Pick<LanServiceOptions, 'openSocket' | 'openDiscovery' | 'bindHost' | 'localAddresses' | 'resolve' | 'testConditions'> {
  const { bindHost, discovery, netsim } = lanEnvironment(env);
  const testConditions = netsimNote(env);
  const loopback = bindHost !== undefined && (bindHost.startsWith('127.') || bindHost === '::1');
  return {
    openSocket: async ({ host, port }) => {
      const socket = await openUdpSocket({ host, port, family: host.includes(':') ? 'udp6' : 'udp4' });
      return netsim === undefined ? socket : impairSocket(socket, { clock: systemClock(), outbound: netsim.conditions, ...(netsim.seed !== undefined ? { seed: netsim.seed } : {}) });
    },
    ...(bindHost !== undefined ? { bindHost } : {}),
    ...(testConditions !== undefined ? { testConditions } : {}),
    // Nothing is announced for a hub that only listens on this computer.
    ...(discovery && !loopback
      ? {
          openDiscovery: async (): Promise<LanDiscovery> => {
            const opened = await openMdnsSocket();
            return new SudocadeDiscovery({ socket: opened.socket, protocol: LAN_PROTOCOL });
          },
        }
      : {}),
    localAddresses: () => {
      if (bindHost !== undefined && bindHost !== '0.0.0.0' && bindHost !== '::') return [bindHost];
      return planInterfaces(networkInterfaces(), platform).v4.map((i) => i.address).slice(0, 3);
    },
    resolve: async (host) => (await lookup(host, { family: 4 })).address,
  };
}

/** The words for an active `SUDOCADE_LAN_NETSIM` switch, or undefined when none is in effect. */
export function netsimNote(env: Readonly<Record<string, string | undefined>>): string | undefined {
  if (lanEnvironment(env).netsim === undefined) return undefined;
  const spec = env['SUDOCADE_LAN_NETSIM']!.trim();
  const shown = /^[A-Za-z0-9,=%./ -]{1,80}$/.test(spec) ? ` (${spec})` : '';
  return `Test network conditions are on${shown}: SUDOCADE_LAN_NETSIM delays and drops what this computer sends on purpose. Unset it for normal play.`;
}

/** The LAN service on the real network. */
export function createSystemLanService(options: Omit<LanServiceOptions, 'openSocket' | 'openDiscovery' | 'bindHost' | 'localAddresses' | 'resolve' | 'testConditions'>): HubLanService {
  return createLanService({ ...options, ...systemLan(options.env, options.platform as NodeJS.Platform) });
}
