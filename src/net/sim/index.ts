/**
 * NetSim: bad networks on demand (synthesis §7 Phase 3 and 4, report 05 §4.11 and §5.5).
 *
 * A simulated link adds latency, jitter, loss, duplicates, overtaking (reordering), damaged bytes,
 * and stalls: periodic ones (the 90 ms AWDL pattern of two Macs on Wi-Fi, `AWDL_SPIKES`) and
 * scripted ones. Every decision comes from a seeded generator and the simulation's clock, so with a
 * manual clock a test is exact: the same seed gives the same losses and the same arrival order,
 * every run, on every runtime.
 *
 * Two ways to use it:
 * - `createSimNetwork({ clock, seed })`: an in-memory network. `bind()` gives sockets with the
 *   transport's `DatagramSocket` shape; no operating-system socket is involved. For unit, property
 *   and fuzz tests (`tap` and `inject` let a test watch, forge and replay datagrams).
 * - `impairSocket(realSocket, { clock, outbound, inbound })`: the same conditions around a real
 *   socket, for two hubs on 127.0.0.1 (gate tools, demos).
 *
 * `NETSIM_PROFILES` names ready-made conditions (`wifi`, `awdl`, `lossy`, `hostile`, …) and
 * `parseNetSimSpec('lossy,spike=90/1500,seed=7')` reads them from one line of text.
 *
 * Production code here imports only `src/engine/contracts` and the socket types of
 * `src/net/transport`.
 */

export { AWDL_SPIKES, CLEAN, NETSIM_PROFILES, parseNetSimSpec, resolveConditions } from './conditions.js';
export type { LinkConditions, NetSimSpec, ResolvedConditions, ScriptedWindow, SpikeProfile } from './conditions.js';
export { impairSocket } from './impair.js';
export type { ImpairOptions, ImpairedSocket } from './impair.js';
export { SimNetwork, createSimNetwork } from './network.js';
export type { SimNetworkOptions, SimSocket, TappedDatagram } from './network.js';
export { DRAWS_PER_DATAGRAM, LinkShaper, applyDamage, zeroLinkStats } from './shaper.js';
export type { Arrival, LinkStats } from './shaper.js';
