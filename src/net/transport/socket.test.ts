/**
 * Addresses and socket failures: the small helpers every layer above uses, and the path by which a
 * send the system refused (macOS denying Local Network access, most of all) reaches whoever listens.
 */

import { describe, expect, it } from 'vitest';
import { CHANNEL_CONTROL } from './config.js';
import { MAX_HOST_CHARS, addressKey, classifySocketError, formatAddress, isValidPort, parseAddress, sameAddress } from './socket.js';
import type { SocketError } from './socket.js';
import { simPair } from './testkit.js';

describe('addresses', () => {
  it('print and parse IPv4 and IPv6, and round-trip', () => {
    expect(formatAddress({ host: '192.168.1.20', port: 47000 })).toBe('192.168.1.20:47000');
    expect(formatAddress({ host: 'fe80::1', port: 47000 })).toBe('[fe80::1]:47000');
    expect(parseAddress('192.168.1.20:47000')).toEqual({ host: '192.168.1.20', port: 47000 });
    expect(parseAddress('  10.0.0.1:1 ')).toEqual({ host: '10.0.0.1', port: 1 });
    expect(parseAddress('[fe80::1%en0]:65535')).toEqual({ host: 'fe80::1%en0', port: 65535 });
    for (const address of [{ host: '127.0.0.1', port: 9 }, { host: '::1', port: 47000 }, { host: '2001:db8::7', port: 5 }]) {
      expect(parseAddress(formatAddress(address))).toEqual(address);
    }
  });

  it('refuse what is not an address and a port, without ever looking a name up', () => {
    const bad = ['', ' ', 'host', '10.0.0.1', '10.0.0.1:', ':47000', '10.0.0.1:0', '10.0.0.1:65536', '10.0.0.1:-1', '10.0.0.1:4x', '10.0.0.1:1.5', '10.0.0.1:123456', 'fe80::1:47000', '[fe80::1]47000', '[fe80::1]', '[]:5', 'a b:5', 'a/b:5', 'a\n:5', `${'a'.repeat(MAX_HOST_CHARS + 1)}:5`];
    for (const text of bad) expect(parseAddress(text), JSON.stringify(text)).toBeUndefined();
    // A host name is syntactically an address here; whether it is an IP is the socket's question
    // (udp.ts refuses anything that is not an IP literal, so nothing is ever resolved).
    expect(parseAddress('sudocade.local:47000')).toEqual({ host: 'sudocade.local', port: 47000 });
    expect(parseAddress(`${'a'.repeat(MAX_HOST_CHARS)}:5`)).toBeDefined();
  });

  it('compare without regard to the case of an IPv6 address', () => {
    expect(sameAddress({ host: 'FE80::A', port: 5 }, { host: 'fe80::a', port: 5 })).toBe(true);
    expect(sameAddress({ host: '10.0.0.1', port: 5 }, { host: '10.0.0.1', port: 6 })).toBe(false);
    expect(sameAddress({ host: '10.0.0.1', port: 5 }, { host: '10.0.0.2', port: 5 })).toBe(false);
    expect(addressKey({ host: 'FE80::A', port: 5 })).toBe(addressKey({ host: 'fe80::a', port: 5 }));
    expect(addressKey({ host: '10.0.0.1', port: 5 })).not.toBe(addressKey({ host: '10.0.0.15', port: 5 }));
    expect(addressKey({ host: '10.0.0.1', port: 51 })).not.toBe(addressKey({ host: '10.0.0.15', port: 1 }));
  });

  it('know a valid port', () => {
    for (const port of [1, 80, 47000, 65535]) expect(isValidPort(port)).toBe(true);
    for (const port of [0, -1, 65536, 1.5, NaN, Infinity, '80', null, undefined]) expect(isValidPort(port)).toBe(false);
  });
});

describe('socket failures', () => {
  it('are sorted into kinds a person can be told about', () => {
    // What macOS answers when the terminal app was denied Local Network access, and its relatives.
    for (const code of ['EHOSTUNREACH', 'EPERM', 'EACCES']) expect(classifySocketError(code)).toBe('local-network-denied');
    for (const code of ['ENETUNREACH', 'ENETDOWN', 'EADDRNOTAVAIL', 'EHOSTDOWN']) expect(classifySocketError(code)).toBe('unreachable');
    expect(classifySocketError('EMSGSIZE')).toBe('too-large');
    expect(classifySocketError('ERR_SOCKET_DGRAM_NOT_RUNNING')).toBe('closed');
    expect(classifySocketError('EBADF')).toBe('closed');
    expect(classifySocketError('ESOMETHING')).toBe('other');
    expect(classifySocketError(undefined)).toBe('other');
  });

  it('reach the endpoint’s listeners with the address, are counted, and break nothing', () => {
    const pair = simPair();
    const { guest, host } = pair.connect();
    const seen: SocketError[] = [];
    const stop = pair.guest.onSocketError((e) => seen.push(e));
    // From now on the system refuses every send, as macOS does without Local Network permission.
    pair.guestSocket.refuseSends({ kind: 'local-network-denied', code: 'EHOSTUNREACH', message: 'send EHOSTUNREACH' });
    expect(guest.send(CHANNEL_CONTROL, Uint8Array.of(1))).toBe('ok');
    pair.run(600);
    expect(seen.length).toBeGreaterThan(2);
    expect(seen[0]).toEqual({ kind: 'local-network-denied', code: 'EHOSTUNREACH', message: 'send EHOSTUNREACH', to: pair.hostAddress });
    expect(pair.guest.counters().socketErrors).toBe(seen.length);
    // Nothing leaves, so the peer hears nothing: both ends see the link go quiet, neither throws.
    expect(guest.state).toBe('connected');
    expect(host.health).toBe('unstable');
    // Permission granted: the queued message goes through and the link recovers.
    pair.guestSocket.refuseSends(undefined);
    const got: number[] = [];
    host.onMessage((_, data) => got.push(data[0]!));
    pair.run(1500);
    expect(got).toEqual([1]);
    expect(host.health).toBe('ok');
    const count = seen.length;
    stop();
    pair.guestSocket.refuseSends({ kind: 'other', code: undefined, message: 'x' });
    pair.run(300);
    expect(seen).toHaveLength(count);
    expect(pair.guest.counters().socketErrors).toBeGreaterThan(count);
  });

  it('a connection attempt that the system refuses to send fails with connect-timeout, and says why on the way', () => {
    const pair = simPair();
    pair.guestSocket.refuseSends({ kind: 'local-network-denied', code: 'EHOSTUNREACH', message: 'send EHOSTUNREACH' });
    const kinds = new Set<string>();
    pair.guest.onSocketError((e) => kinds.add(e.kind));
    const attempt = pair.guest.connect(pair.hostAddress);
    // The very first send already failed: a screen can explain the permission before the timeout.
    expect([...kinds]).toEqual(['local-network-denied']);
    pair.run(5100, 10);
    expect(attempt.closeInfo).toEqual({ reason: 'connect-timeout', code: 0, detail: 0 });
    expect(pair.host.counters().datagramsIn).toBe(0);
  });
});
