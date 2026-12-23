/**
 * NetSim around a real socket: the same loss, delay, repeats, overtaking and stalls as the in-memory
 * network, applied to the datagrams of any `DatagramSocket`. Two hubs on 127.0.0.1 can then play
 * through a simulated bad Wi-Fi with nothing but their real UDP sockets in between (report 05 §4.11).
 *
 * The wrapper has the shape of the socket it wraps, so the transport does not know it is there.
 * `outbound` conditions shape what this end sends, `inbound` what it receives; shaping only one
 * side's outbound and inbound is the same as shaping both directions of the link. With the system
 * clock the timing is real and therefore not repeatable to the millisecond; the random decisions
 * still come from the seed.
 */

import type { Clock } from '../../engine/contracts/loop.js';
import { hash32 } from '../../engine/contracts/rng.js';
import type { DatagramHandler, DatagramSocket, NetAddress, SocketErrorHandler } from '../transport/socket.js';
import type { LinkConditions } from './conditions.js';
import { LinkShaper, applyDamage } from './shaper.js';
import type { LinkStats } from './shaper.js';

/** How to wrap a socket in simulated conditions. */
export interface ImpairOptions {
  /** The clock delays run on: `systemClock()` around a real socket. */
  readonly clock: Clock;
  /** Seed of every random decision. Default 1. */
  readonly seed?: number;
  /** Conditions for datagrams this socket sends. Default: untouched. */
  readonly outbound?: LinkConditions;
  /** Conditions for datagrams this socket receives. Default: untouched. */
  readonly inbound?: LinkConditions;
}

/** A socket wrapped in simulated conditions. */
export interface ImpairedSocket extends DatagramSocket {
  /** What happened to the datagrams sent through the wrapper (a copy). */
  outboundStats(): LinkStats;
  /** What happened to the datagrams received through the wrapper (a copy). */
  inboundStats(): LinkStats;
  /** Changes the conditions from now on; undefined leaves a direction as it is. */
  setConditions(outbound: LinkConditions | undefined, inbound: LinkConditions | undefined): void;
}

/** Wraps `inner` so that its traffic passes through simulated conditions. Closing the wrapper closes `inner`. */
export function impairSocket(inner: DatagramSocket, options: ImpairOptions): ImpairedSocket {
  const { clock } = options;
  const seed = (options.seed ?? 1) >>> 0;
  const start = clock.now();
  const out = new LinkShaper(options.outbound, hash32(`${seed}|out`), start);
  const inn = new LinkShaper(options.inbound, hash32(`${seed}|in`), start);
  // Timers of datagrams still on their way, so closing leaves none behind.
  const pending = new Set<() => void>();
  let handler: DatagramHandler | undefined;
  let closed = false;

  // Datagrams this end has sent that are still "on the wire": closing hands them to the real socket
  // at once (a goodbye sent just before closing still leaves), where received ones are dropped.
  const outgoing = new Map<() => void, () => void>();

  const later = (at: number, run: () => void, out = false): void => {
    if (at <= clock.now()) {
      run();
      return;
    }
    const cancel = clock.at(at, () => {
      pending.delete(cancel);
      outgoing.delete(cancel);
      if (!closed) run();
    });
    pending.add(cancel);
    if (out) outgoing.set(cancel, run);
  };

  inner.receive((data, from) => {
    if (closed) return;
    for (const arrival of inn.plan(clock.now())) {
      const bytes = applyDamage(data, arrival);
      later(arrival.at, () => handler?.(bytes, from));
    }
  });

  return {
    get local(): NetAddress {
      return inner.local;
    },
    get closed(): boolean {
      return closed || inner.closed;
    },
    send(data: Uint8Array, to: NetAddress): void {
      if (closed) return;
      for (const arrival of out.plan(clock.now())) {
        const bytes = applyDamage(data, arrival);
        later(arrival.at, () => inner.send(bytes, to), true);
      }
    },
    receive(next: DatagramHandler | undefined): void {
      handler = next;
    },
    errors(next: SocketErrorHandler | undefined): void {
      inner.errors(next);
    },
    close(): Promise<void> {
      closed = true;
      handler = undefined;
      const flush = [...outgoing.values()];
      for (const cancel of pending) cancel();
      pending.clear();
      outgoing.clear();
      for (const send of flush) {
        try {
          if (!inner.closed) send();
        } catch {
          // a send on a closing socket is best effort
        }
      }
      return inner.close();
    },
    outboundStats: () => ({ ...out.stats }),
    inboundStats: () => ({ ...inn.stats }),
    setConditions(outbound, inbound) {
      const now = clock.now();
      if (outbound !== undefined) out.setConditions(outbound, now);
      if (inbound !== undefined) inn.setConditions(inbound, now);
    },
  };
}
