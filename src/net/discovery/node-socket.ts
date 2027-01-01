/**
 * The real sockets, on node:dgram (works on Bun too: we always bind before addMembership).
 *
 * Platform differences handled here (and listed for the owner checks in the result file):
 * - Sharing port 5353 with the system responder (mDNSResponder, Avahi, systemd-resolved, Windows'
 *   own mDNS in the DNS Client service):
 *   - macOS/BSD: `reuseAddr` (libuv sets SO_REUSEPORT there), which mDNSResponder also uses.
 *   - Linux: `reuseAddr` and, where the kernel supports it, `reusePort`; if binding with reusePort
 *     fails we bind again without it.
 *   - Windows: `reuseAddr` (SO_REUSEADDR). `reusePort` is never passed: Node raises on platforms
 *     without it (macOS, Windows).
 *   - If 5353 cannot be shared at all, the socket binds a random port and works "query only": one
 *     -shot queries get unicast replies (RFC 6762 §6.7) so browsing still works, but others cannot
 *     see our announcement. The socket's `mode` says so; `SudocadeDiscovery` then reports the status
 *     `port-in-use` (the explainer's "others cannot see this computer") and does not announce.
 * - Interfaces: we join 224.0.0.251 on every up, non-internal IPv4 interface by address and send on
 *   each in turn (`setMulticastInterface`), never assuming en0 (TN3179). Apple's AWDL/low-latency
 *   WLAN (`awdl*`, `llw*`), tunnels (`utun*`, `tun*`, `wg*`), and container/VM bridges are skipped:
 *   multicast there wakes AWDL (latency spikes) or leaks into VMs.
 * - IPv6: a second socket joins ff02::fb per interface. The interface is named by `::%<name>` on
 *   macOS/Linux and by `::%<scope id>` (a number) on Windows. IPv6 is best effort: if it fails,
 *   IPv4 carries on alone.
 * - Multicast TTL 255 (RFC 6762 §11) and loopback on, so two hubs on one machine see each other.
 * - Privacy of the A/AAAA records (synthesis §3.12): an interface with an IPv4 address announces
 *   only that. IPv6 addresses are announced only for an interface without IPv4, and never one whose
 *   interface id is EUI-64 (`xxff:fexx` in the middle: it embeds the MAC, the same on every network
 *   and every session). A link-local address only when nothing else is left (it needs a zone the
 *   peer cannot know). The packets' own source address is a separate matter: see the owner checks.
 * - Errors map to `SocketProblem`: EHOSTUNREACH/EPERM/EACCES (the macOS Local Network permission
 *   denial shows up as EHOSTUNREACH) → `blocked`; ENETUNREACH/ENETDOWN/EADDRNOTAVAIL → `no-network`;
 *   EADDRINUSE → `port-in-use`.
 * - The interface list is read again every 5 s (and before a send, at most every 5 s): new interfaces
 *   are joined, and when the announced addresses change `onAddressesChanged` fires, so
 *   `SudocadeDiscovery` announces the new A/AAAA records and the old ones are flushed (RFC 6762 §10.2).
 */

import { createSocket, type Socket } from 'node:dgram';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import { MDNS_IPV4, MDNS_IPV6, MDNS_PORT, type DatagramPort, type MdnsSocket, type PacketSource, type SocketError, type SocketProblem } from './socket.js';

export function problemOf(err: unknown): SocketError {
  const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : '';
  const detail = err instanceof Error ? err.message : String(err);
  const map: Record<string, SocketProblem> = {
    EHOSTUNREACH: 'blocked',
    EPERM: 'blocked',
    EACCES: 'blocked',
    ENETUNREACH: 'no-network',
    ENETDOWN: 'no-network',
    EADDRNOTAVAIL: 'no-network',
    EADDRINUSE: 'port-in-use',
  };
  return { problem: map[code] ?? 'failed', detail };
}

// ------------------------------------------------------------------------------------------------
// The interface plan (pure, so every platform's rules are tested on any machine)

// `veth` also matches Windows' Hyper-V `vEthernet (...)`; `virtualbox`/`vmware` are Windows' names for
// the VirtualBox host-only and VMware NAT adapters.
const SKIP_IFACE = /^(awdl|llw|utun|tun|tap|wg|ipsec|gif|stf|anpi|ap\d|bridge|docker|br-|veth|virbr|vmnet|vboxnet|virtualbox|vmware|lxc|lxd|cni|flannel|cali|zt|tailscale)/i;

/** An IPv6 address whose interface id is modified EUI-64 (built from the MAC address). */
export function isEui64(address: string): boolean {
  const groups = expandIpv6(address.split('%')[0]!);
  if (!groups) return false;
  // Interface id groups 5..8: aabb:ccff:fedd:eeff → bytes 11 and 12 are ff fe.
  return (groups[5]! & 0xff) === 0xff && groups[6]! >> 8 === 0xfe;
}

function expandIpv6(address: string): number[] | undefined {
  if (address.includes('.')) return undefined;
  const halves = address.split('::');
  if (halves.length > 2) return undefined;
  const part = (t: string): number[] => (t === '' ? [] : t.split(':').map((g) => parseInt(g, 16)));
  const head = part(halves[0]!);
  const tail = halves.length === 2 ? part(halves[1]!) : [];
  const fill = 8 - head.length - tail.length;
  if (fill < 0 || (halves.length === 1 && fill !== 0)) return undefined;
  const groups = [...head, ...new Array<number>(fill).fill(0), ...tail];
  return groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : undefined;
}

/** True when two address lists hold the same addresses (order ignored). */
export function sameAddressSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a.map((x) => x.toLowerCase()));
  return b.every((x) => set.has(x.toLowerCase()));
}

export interface InterfacePlan {
  readonly v4: readonly { readonly name: string; readonly address: string }[];
  /** `scope` is what goes after `::%`: the name, or the numeric scope id on Windows. */
  readonly v6: readonly { readonly name: string; readonly scope: string }[];
  /** Addresses for our A/AAAA records. */
  readonly announce: readonly string[];
  readonly skipped: readonly string[];
}

export function planInterfaces(
  ifaces: Readonly<Record<string, readonly NetworkInterfaceInfo[] | undefined>>,
  platform: NodeJS.Platform,
): InterfacePlan {
  const v4: { name: string; address: string }[] = [];
  const v6: { name: string; scope: string }[] = [];
  const announce: string[] = [];
  const skipped: string[] = [];
  for (const [name, infos] of Object.entries(ifaces)) {
    if (!infos || infos.length === 0) continue;
    if (infos.every((i) => i.internal)) continue;
    if (SKIP_IFACE.test(name)) {
      skipped.push(name);
      continue;
    }
    const ipv4 = infos.filter((i) => !i.internal && i.family === 'IPv4' && !i.address.startsWith('169.254.'));
    const ipv6 = infos.filter((i) => !i.internal && i.family === 'IPv6');
    for (const i of ipv4) {
      v4.push({ name, address: i.address });
      announce.push(i.address);
    }
    const linkLocal = ipv6.find((i) => /^fe80:/i.test(i.address));
    if (linkLocal) v6.push({ name, scope: platform === 'win32' ? String(linkLocal.scopeid ?? 0) : name });
    if (ipv4.length > 0) continue;
    // IPv6-only interface: announce what does not identify the device across networks and sessions.
    const routable = ipv6.filter((i) => !/^fe80:/i.test(i.address) && !isEui64(i.address));
    for (const i of routable) announce.push(i.address);
    if (routable.length === 0 && linkLocal && !isEui64(linkLocal.address)) announce.push(linkLocal.address);
  }
  return { v4, v6, announce: [...new Set(announce)], skipped };
}

// ------------------------------------------------------------------------------------------------
// mDNS socket

export interface OpenMdnsOptions {
  readonly platform?: NodeJS.Platform;
  /** Tests and the owner script may turn IPv6 off. */
  readonly ipv6?: boolean;
  readonly interfaces?: () => Readonly<Record<string, readonly NetworkInterfaceInfo[] | undefined>>;
}

export interface OpenedMdns {
  readonly socket: MdnsSocket;
  /** `shared`: on 5353 with the system responder. `query-only`: 5353 was taken (see header). Also `socket.mode`. */
  readonly mode: 'shared' | 'query-only';
  readonly plan: InterfacePlan;
}

/**
 * Reads the interface list again and says what changed: the plan (to join new interfaces) and
 * whether the announced addresses moved. Pure apart from `read`, so it is tested without sockets.
 */
export class InterfaceWatcher {
  private current: InterfacePlan;
  private readonly read: () => Readonly<Record<string, readonly NetworkInterfaceInfo[] | undefined>>;
  private readonly platform: NodeJS.Platform;
  constructor(read: () => Readonly<Record<string, readonly NetworkInterfaceInfo[] | undefined>>, platform: NodeJS.Platform) {
    this.read = read;
    this.platform = platform;
    this.current = planInterfaces(read(), platform);
  }

  get plan(): InterfacePlan {
    return this.current;
  }

  /** Re-reads the interfaces; returns the new announce list when it changed, else undefined. */
  check(): readonly string[] | undefined {
    let next: InterfacePlan;
    try {
      next = planInterfaces(this.read(), this.platform);
    } catch {
      return undefined;
    }
    const moved = !sameAddressSet(this.current.announce, next.announce);
    this.current = next;
    return moved ? next.announce : undefined;
  }
}

function bindSocket(type: 'udp4' | 'udp6', port: number, address: string, reusePort: boolean): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = createSocket({ type, reuseAddr: true, ...(reusePort ? { reusePort: true } : {}), ...(type === 'udp6' ? { ipv6Only: true } : {}) });
    const fail = (err: Error): void => {
      s.removeAllListeners();
      try {
        s.close();
      } catch {
        // already closed
      }
      reject(err);
    };
    s.once('error', fail);
    try {
      s.bind({ port, address, exclusive: false }, () => {
        s.off('error', fail);
        resolve(s);
      });
    } catch (err) {
      fail(err as Error);
    }
  });
}

async function bindShared(type: 'udp4' | 'udp6', address: string, platform: NodeJS.Platform): Promise<{ socket: Socket; mode: 'shared' | 'query-only' }> {
  if (platform === 'linux') {
    try {
      return { socket: await bindSocket(type, MDNS_PORT, address, true), mode: 'shared' };
    } catch {
      // Kernel without SO_REUSEPORT, or the other socket did not set it: try without.
    }
  }
  try {
    return { socket: await bindSocket(type, MDNS_PORT, address, false), mode: 'shared' };
  } catch (err) {
    if (problemOf(err).problem !== 'port-in-use') throw err;
    return { socket: await bindSocket(type, 0, address, false), mode: 'query-only' };
  }
}

/** Opens the real mDNS sockets. Rejects with a `SocketError` the explainer understands. */
export async function openMdnsSocket(opts: OpenMdnsOptions = {}): Promise<OpenedMdns> {
  const platform = opts.platform ?? process.platform;
  const readIfaces = opts.interfaces ?? networkInterfaces;
  const watcher = new InterfaceWatcher(readIfaces, platform);
  let plan = watcher.plan;
  if (plan.v4.length === 0 && plan.v6.length === 0) {
    throw { problem: 'no-network', detail: 'no network interface with an address is up' } satisfies SocketError;
  }
  let v4: Socket;
  let mode: 'shared' | 'query-only';
  try {
    ({ socket: v4, mode } = await bindShared('udp4', '0.0.0.0', platform));
  } catch (err) {
    throw problemOf(err);
  }
  let v6: Socket | undefined;
  if (opts.ipv6 !== false && plan.v6.length > 0 && mode === 'shared') {
    try {
      v6 = (await bindShared('udp6', '::', platform)).socket;
    } catch {
      v6 = undefined;
    }
  }
  const joined4 = new Set<string>();
  const joined6 = new Set<string>();
  const join = (): void => {
    for (const i of plan.v4) {
      if (joined4.has(i.address)) continue;
      try {
        v4.addMembership(MDNS_IPV4, i.address);
      } catch {
        // Already a member through another socket of ours, or the interface went away.
      }
      joined4.add(i.address);
    }
    if (v6)
      for (const i of plan.v6) {
        if (joined6.has(i.scope)) continue;
        try {
          v6.addMembership(MDNS_IPV6, `::%${i.scope}`);
        } catch {
          // best effort
        }
        joined6.add(i.scope);
      }
  };
  try {
    v4.setMulticastTTL(255);
    v4.setMulticastLoopback(true);
    if (v6) {
      v6.setMulticastTTL(255);
      v6.setMulticastLoopback(true);
    }
  } catch {
    // Not fatal: defaults still reach the local link.
  }
  join();

  const packetHandlers: ((d: Uint8Array, f: PacketSource) => void)[] = [];
  const errorHandlers: ((e: SocketError) => void)[] = [];
  const sentHandlers: (() => void)[] = [];
  const movedHandlers: ((addresses: readonly string[]) => void)[] = [];
  const emitError = (err: unknown): void => {
    const e = problemOf(err);
    for (const h of errorHandlers) h(e);
  };
  const onMessage = (msg: Buffer, rinfo: { address: string; port: number }): void => {
    const address = rinfo.address.startsWith('::ffff:') ? rinfo.address.slice(7) : rinfo.address;
    const data = new Uint8Array(msg.buffer, msg.byteOffset, msg.byteLength);
    for (const h of packetHandlers) h(data, { address, port: rinfo.port });
  };
  v4.on('message', onMessage);
  v4.on('error', emitError);
  v6?.on('message', onMessage);
  v6?.on('error', emitError);

  // Sends go out one at a time: setMulticastInterface applies to the socket, so the next interface
  // may be chosen only after the previous send completed.
  let queue: Promise<void> = Promise.resolve();
  let closed = false;
  let planAt = Date.now();
  const refreshPlan = (): void => {
    if (closed || Date.now() - planAt < 5000) return;
    planAt = Date.now();
    const moved = watcher.check();
    plan = watcher.plan;
    join();
    if (moved) for (const h of movedHandlers) h(moved);
  };
  // A Wi-Fi switch must be noticed even while the query back-off is long: look every 5 s.
  const watchTimer = setInterval(refreshPlan, 5000);
  watchTimer.unref?.();
  /** Resolves true when the datagram left without an error. */
  const sendOn = (s: Socket, data: Uint8Array, port: number, address: string, iface?: string): Promise<boolean> =>
    new Promise((resolve) => {
      if (closed) return resolve(false);
      try {
        if (iface !== undefined) s.setMulticastInterface(iface);
        s.send(data, port, address, (err) => {
          if (err) emitError(err);
          resolve(!err);
        });
      } catch (err) {
        emitError(err);
        resolve(false);
      }
    });
  const enqueue = (job: () => Promise<void>): void => {
    queue = queue.then(job, job);
  };

  const socket: MdnsSocket = {
    sendMulticast(data) {
      if (closed) return;
      refreshPlan();
      const copy = Uint8Array.from(data);
      enqueue(async () => {
        let ok4 = true;
        let ok6 = true;
        let sent6 = false;
        for (const i of plan.v4) ok4 = (await sendOn(v4, copy, MDNS_PORT, MDNS_IPV4, i.address)) && ok4;
        if (v6)
          for (const i of plan.v6) {
            sent6 = true;
            ok6 = (await sendOn(v6, copy, MDNS_PORT, MDNS_IPV6, `::%${i.scope}`)) && ok6;
          }
        // IPv6 is best effort (header): IPv4 decides whether the network works, unless there is none.
        const worked = plan.v4.length > 0 ? ok4 : sent6 && ok6;
        if (worked && !closed) for (const h of sentHandlers) h();
      });
    },
    sendUnicast(data, to) {
      if (closed) return;
      const copy = Uint8Array.from(data);
      const s = to.address.includes(':') ? v6 : v4;
      if (!s) return;
      enqueue(async () => void (await sendOn(s, copy, to.port, to.address)));
    },
    onPacket(h) {
      packetHandlers.push(h);
    },
    onError(h) {
      errorHandlers.push(h);
    },
    onMulticastSent(h) {
      sentHandlers.push(h);
    },
    localAddresses() {
      return plan.announce;
    },
    onAddressesChanged(h) {
      movedHandlers.push(h);
    },
    mode,
    close() {
      if (closed) return;
      clearInterval(watchTimer);
      // Let queued goodbyes leave first (at most half a second), then close.
      const done = (): void => {
        closed = true;
        for (const s of [v4, v6]) {
          if (!s) continue;
          s.removeAllListeners('message');
          try {
            s.close();
          } catch {
            // already closed
          }
        }
      };
      const timer = setTimeout(done, 500);
      void queue.then(() => {
        clearTimeout(timer);
        done();
      });
    },
  };
  return { socket, mode, plan };
}

// ------------------------------------------------------------------------------------------------
// Plain UDP port (manual join, knocks)

export interface OpenUdpOptions {
  /** 0 picks a free port. */
  readonly port: number;
  /** Default '0.0.0.0'. Tests bind '127.0.0.1'. */
  readonly address?: string;
  readonly type?: 'udp4' | 'udp6';
}

export function openUdpPort(opts: OpenUdpOptions): Promise<DatagramPort> {
  const type = opts.type ?? 'udp4';
  return new Promise((resolve, reject) => {
    const s = createSocket({ type, ...(type === 'udp6' ? { ipv6Only: false } : {}) });
    const packetHandlers = new Set<(d: Uint8Array, f: PacketSource) => void>();
    const errorHandlers = new Set<(e: SocketError) => void>();
    const onBindError = (err: Error): void => {
      s.removeAllListeners();
      reject(problemOf(err));
    };
    s.once('error', onBindError);
    s.bind({ port: opts.port, address: opts.address ?? (type === 'udp6' ? '::' : '0.0.0.0') }, () => {
      s.off('error', onBindError);
      let closed = false;
      s.on('error', (err) => errorHandlers.forEach((h) => h(problemOf(err))));
      s.on('message', (msg, rinfo) => {
        const address = rinfo.address.startsWith('::ffff:') ? rinfo.address.slice(7) : rinfo.address;
        const data = new Uint8Array(msg.buffer, msg.byteOffset, msg.byteLength);
        for (const h of [...packetHandlers]) h(data, { address, port: rinfo.port });
      });
      resolve({
        port: s.address().port,
        send(data, to) {
          if (closed) return;
          s.send(data, to.port, to.address, (err) => {
            if (err) errorHandlers.forEach((h) => h(problemOf(err)));
          });
        },
        onPacket(h) {
          packetHandlers.add(h);
          return () => packetHandlers.delete(h);
        },
        onError(h) {
          errorHandlers.add(h);
          return () => errorHandlers.delete(h);
        },
        close() {
          if (closed) return;
          closed = true;
          s.close();
        },
      });
    });
  });
}
