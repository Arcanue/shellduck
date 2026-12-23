import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { realClock } from './clock.js';
import { firstRunExplainer, knockFailureMessage, nobodyFoundHelp, statusMessage, terminalAppName } from './explainer.js';
import { type KnockFailure, KNOCK_SIZE, Knocker, decodeKnock, encodeKnock, isKnockPacket, parseJoinAddress, parseManualJoin } from './manual.js';
import { openUdpPort } from './node-socket.js';
import type { DatagramPort, PacketSource } from './socket.js';

describe('the typed address', () => {
  it('reads the forms a person types', () => {
    expect(parseJoinAddress('192.168.1.20:47777')).toEqual({ ok: true, value: { host: '192.168.1.20', port: 47777, family: 4 } });
    expect(parseJoinAddress('  10.0.0.5:1 ')).toEqual({ ok: true, value: { host: '10.0.0.5', port: 1, family: 4 } });
    expect(parseJoinAddress('[fe80::1%en0]:47777')).toEqual({ ok: true, value: { host: 'fe80::1%en0', port: 47777, family: 6 } });
    expect(parseJoinAddress('[2001:db8::7]:5000')).toEqual({ ok: true, value: { host: '2001:db8::7', port: 5000, family: 6 } });
    expect(parseJoinAddress('fe80::1', 47777)).toEqual({ ok: true, value: { host: 'fe80::1', port: 47777, family: 6 } });
    expect(parseJoinAddress('pond-box.local:47777')).toEqual({ ok: true, value: { host: 'pond-box.local', port: 47777, family: 'name' } });
    expect(parseJoinAddress('192.168.1.20', 47777)).toEqual({ ok: true, value: { host: '192.168.1.20', port: 47777, family: 4 } });
  });

  it('says what to fix for each mistake', () => {
    const msg = (t: string, d?: number) => {
      const r = parseJoinAddress(t, d);
      return r.ok ? 'ok' : r.message;
    };
    expect(msg('')).toMatch(/Type the address on your friend's screen/);
    expect(msg('192.168.1.20')).toMatch(/Add the port/);
    expect(msg('192.168.1.20:0')).toMatch(/from 1 to 65535/);
    expect(msg('192.168.1.20:99999')).toMatch(/from 1 to 65535/);
    expect(msg('192.168.1.20:port')).toMatch(/from 1 to 65535/);
    expect(msg('udp://192.168.1.20:5')).toMatch(/without "udp:\/\/"/);
    expect(msg('192.168.1:5')).toMatch(/not a complete address/);
    expect(msg('224.0.0.251:5353')).toMatch(/not one computer's address/);
    expect(msg('255.255.255.255:5')).toMatch(/not one computer's address/);
    expect(msg('[ff02::fb]:5353')).toMatch(/not one computer's address/);
    expect(msg('[fe80::1%$(rm)]:5')).toMatch(/network interface name/);
    expect(msg('bad host!:5')).toMatch(/is not an address/);
    expect(msg('x'.repeat(400))).toMatch(/too long/);
  });

  it('leaves the pairing code to the pairing layer', () => {
    const check = (t: string) => (t.trim().length === 6 ? { ok: true as const, value: t.trim().toUpperCase() } : { ok: false as const, message: 'The code has 6 characters.' });
    expect(parseManualJoin('10.0.0.1:4000', ' abc123', check)).toEqual({ ok: true, value: { target: { host: '10.0.0.1', port: 4000, family: 4 }, code: 'ABC123' } });
    expect(parseManualJoin('10.0.0.1:4000', 'abc', check)).toEqual({ ok: false, message: 'The code has 6 characters.' });
    expect(parseManualJoin('', 'abc123', check).ok).toBe(false);
  });
});

describe('knock packets', () => {
  it('round-trip, have a fixed size and a distinct magic, and reject anything else', () => {
    const k = { protocol: 513, heard: true, nonce: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]), echo: new Uint8Array(8).fill(9) };
    const bytes = encodeKnock(k);
    expect(bytes.length).toBe(KNOCK_SIZE);
    expect(Buffer.from(bytes.subarray(0, 4)).toString()).toBe('DKNK');
    expect(isKnockPacket(bytes)).toBe(true);
    expect(decodeKnock(bytes)).toEqual(k);
    expect(decodeKnock(bytes.subarray(0, 23))).toBeUndefined();
    const badFlags = Uint8Array.from(bytes);
    badFlags[7] = 0x82;
    expect(decodeKnock(badFlags)).toBeUndefined();
    const badFormat = Uint8Array.from(bytes);
    badFormat[4] = 2;
    expect(decodeKnock(badFormat)).toBeUndefined();
    expect(isKnockPacket(new Uint8Array(KNOCK_SIZE))).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------
// The double knock on loopback, with real UDP sockets

const opened: DatagramPort[] = [];
const knockers: Knocker[] = [];

afterEach(() => {
  for (const k of knockers.splice(0)) k.close();
  for (const s of opened.splice(0)) s.close();
});

async function port(): Promise<DatagramPort> {
  const p = await openUdpPort({ port: 0, address: '127.0.0.1' });
  opened.push(p);
  return p;
}

const key = (p: PacketSource) => `${p.address}|${p.port}`;

/**
 * A stateful firewall in front of a socket, as ufw's default "deny incoming" with conntrack: a
 * packet gets in only from an endpoint this socket has sent to first.
 */
function firewalled(inner: DatagramPort): DatagramPort {
  const sentTo = new Set<string>();
  return {
    port: inner.port,
    send(data, to) {
      sentTo.add(key(to));
      inner.send(data, to);
    },
    onPacket(h) {
      return inner.onPacket((d, from) => {
        if (sentTo.has(key(from))) h(d, from);
      });
    },
    onError: (h) => inner.onError(h),
    close: () => inner.close(),
  };
}

/** Everything this socket sends is lost (a one-way block on the path out). */
function muted(inner: DatagramPort): DatagramPort {
  return { ...inner, port: inner.port, send() {}, onPacket: (h) => inner.onPacket(h), onError: (h) => inner.onError(h), close: () => inner.close() };
}

function knocker(socket: DatagramPort, protocol = 1, timeoutMs = 1500): Knocker {
  const k = new Knocker({ socket, clock: realClock, protocol, randomBytes: (n) => new Uint8Array(randomBytes(n)), intervalMs: 40, timeoutMs });
  knockers.push(k);
  return k;
}

const at = (p: DatagramPort): PacketSource => ({ address: '127.0.0.1', port: p.port });

describe('manual join and the double knock on loopback', () => {
  it('joins a host by its typed address', async () => {
    const hostSock = await port();
    const joinSock = await port();
    knocker(hostSock);
    const r = await knocker(joinSock).knock(at(hostSock));
    expect(r.ok).toBe(true);
  });

  it('works when only the joiner is behind a stateful firewall (the host reply is "established")', async () => {
    const hostSock = await port();
    const joinSock = await port();
    knocker(hostSock);
    const r = await knocker(firewalled(joinSock)).knock(at(hostSock));
    expect(r.ok).toBe(true);
  });

  it('fails with "no answer" when the host is behind a firewall and does not knock back', async () => {
    const hostSock = await port();
    const joinSock = await port();
    knocker(firewalled(hostSock));
    const r = await knocker(joinSock, 1, 600).knock(at(hostSock));
    expect(r).toEqual({ ok: false, failure: { kind: 'no-answer', target: at(hostSock), port: joinSock.port } });
  });

  it('gets through when the host knocks back to the joiner it learned about (one firewall)', async () => {
    const hostSock = await port();
    const joinSock = await port();
    const host = knocker(firewalled(hostSock));
    const joiner = knocker(joinSock);
    const [j, h] = await Promise.all([joiner.knock(at(hostSock)), host.knock(at(joinSock))]);
    expect(j.ok && h.ok).toBe(true);
  });

  it('gets through two stateful firewalls when both sides knock (the double knock)', async () => {
    const hostSock = await port();
    const joinSock = await port();
    const host = knocker(firewalled(hostSock));
    const joiner = knocker(firewalled(joinSock));
    const [j, h] = await Promise.all([joiner.knock(at(hostSock)), host.knock(at(joinSock))]);
    expect(j.ok).toBe(true);
    expect(h.ok).toBe(true);
  });

  it('says "one-way" when their knocks arrive but ours never do', async () => {
    const hostSock = await port();
    const joinSock = await port();
    const host = knocker(hostSock, 1, 600);
    const joiner = knocker(muted(joinSock), 1, 600);
    const [j] = await Promise.all([joiner.knock(at(hostSock)), host.knock(at(joinSock))]);
    expect(j.ok ? 'ok' : j.failure.kind).toBe('one-way');
  });

  it('reports another protocol version instead of joining', async () => {
    const hostSock = await port();
    const joinSock = await port();
    knocker(hostSock, 2);
    const r = await knocker(joinSock, 1).knock(at(hostSock));
    expect(r).toEqual({ ok: false, failure: { kind: 'version', target: at(hostSock), theirs: 2, ours: 1 } });
  });

  it('times out on a port where nobody listens', async () => {
    const joinSock = await port();
    const nobody = await port();
    const target = at(nobody);
    nobody.close();
    const r = await knocker(joinSock, 1, 500).knock(target);
    expect(r.ok ? 'ok' : r.failure.kind).toBe('no-answer');
  });

  it('cancels pending knocks on close', async () => {
    const joinSock = await port();
    const k = knocker(joinSock, 1, 5000);
    const p = k.knock({ address: '127.0.0.1', port: 9 });
    k.close();
    expect(await p).toEqual({ ok: false, failure: { kind: 'cancelled', target: { address: '127.0.0.1', port: 9 } } });
  });
});

describe('messages a person can act on', () => {
  const target = { address: '192.168.1.20', port: 47777 };
  const failures: KnockFailure[] = [
    { kind: 'no-answer', target, port: 47778 },
    { kind: 'one-way', target, port: 47778 },
    { kind: 'version', target, theirs: 3, ours: 2 },
    { kind: 'blocked', target, detail: 'send EHOSTUNREACH' },
    { kind: 'cancelled', target },
  ];
  const ACTION = /\b(Check|Update|turn on|runs|Allow|allow|types|swap|Start again|Or )/;

  it('every knock failure has a title and a next step, on every platform', () => {
    for (const platform of ['darwin', 'linux', 'win32']) {
      for (const f of failures) {
        const e = knockFailureMessage(f, platform, 'Ghostty');
        expect(e.title.length).toBeGreaterThan(0);
        expect(e.lines.join(' '), `${platform} ${f.kind}`).toMatch(ACTION);
        // Never an escape sequence or control character.
        expect([e.title, ...e.lines].join('')).not.toMatch(/[\u0000-\u001f\u007f]/);
      }
    }
    expect(knockFailureMessage(failures[0]!, 'linux', 'x').lines.join(' ')).toContain('sudo ufw allow 47777/udp');
    expect(knockFailureMessage(failures[3]!, 'darwin', 'Ghostty').lines.join(' ')).toContain('Local Network → turn on Ghostty');
    expect(knockFailureMessage({ kind: 'no-answer', target: { address: 'fe80::1', port: 5 }, port: 6 }, 'linux', 'x').title).toContain('[fe80::1]:5');
  });

  it('explains the local network question before it comes, per platform', () => {
    expect(firstRunExplainer('darwin', 'Ghostty').lines.join(' ')).toMatch(/macOS may ask if Ghostty .* Choose Allow/);
    expect(firstRunExplainer('win32', 'Windows Terminal').lines.join(' ')).toMatch(/private networks/);
    expect(firstRunExplainer('linux', 'kitty').lines.join(' ')).toMatch(/type the address/);
    for (const p of ['darwin', 'linux', 'win32']) {
      // What others see, what they never see, and who can sit down: said on every system.
      expect(firstRunExplainer(p, 'x').lines.join(' ')).toMatch(/the name you pick, a random id, a port and a version\. Never your user name, computer name or sessions/);
      expect(firstRunExplainer(p, 'x').lines.join(' ')).toMatch(/Only friends you paired with by code/);
      expect(nobodyFoundHelp(p, 'Ghostty', 47777).lines.join(' ')).toMatch(/type the address on their screen, like 192\.168\.1\.20:47777/);
    }
    expect(nobodyFoundHelp('linux', 'x', 47777).lines.join(' ')).toContain('sudo ufw allow 47777/udp');
    // firewalld (Fedora and friends) is named too.
    expect(nobodyFoundHelp('linux', 'x', 47777).lines.join(' ')).toContain('firewall-cmd --add-port=47777/udp');
  });

  it('turns every discovery status into a line, or nothing when it works', () => {
    expect(statusMessage({ state: 'active' }, 'darwin', 'Ghostty')).toBeUndefined();
    for (const state of ['blocked', 'failed', 'no-network', 'port-in-use'] as const) {
      for (const p of ['darwin', 'linux', 'win32']) {
        const line = statusMessage({ state, problem: state, detail: 'x' }, p, 'Ghostty');
        expect(line, `${state} ${p}`).toMatch(/[A-Z]/);
      }
    }
    expect(statusMessage({ state: 'blocked', problem: 'blocked', detail: '' }, 'darwin', 'Ghostty')).toContain('Local Network');
  });

  it('names the terminal app from its environment', () => {
    expect(terminalAppName({ TERM_PROGRAM: 'ghostty' })).toBe('Ghostty');
    expect(terminalAppName({ TERM_PROGRAM: 'Apple_Terminal' })).toBe('Terminal');
    expect(terminalAppName({ TERM_PROGRAM: 'iTerm.app' })).toBe('iTerm2');
    expect(terminalAppName({ WT_SESSION: '1' })).toBe('Windows Terminal');
    expect(terminalAppName({})).toBe('your terminal app');
  });
});
