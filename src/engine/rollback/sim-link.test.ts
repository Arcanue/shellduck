import { describe, expect, it } from 'vitest';
import { createSimNetwork, type LinkConditions } from './sim-link.js';

function network(conditions: LinkConditions = {}, seed = 1) {
  const clock = { ms: 0 };
  const net = createSimNetwork({ now: () => clock.ms, seed, conditions });
  return { clock, net, a: net.endpoint(0, 1), b: net.endpoint(1, 0) };
}

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);
const firsts = (datagrams: readonly Uint8Array[]): number[] => datagrams.map((d) => d[0]!);

describe('createSimNetwork()', () => {
  it('is a perfect wire by default: whole datagrams, in order, in both directions', () => {
    const { net, a, b } = network();
    a.send(bytes(1, 2, 3));
    a.send(bytes(4));
    b.send(bytes(9));
    expect(b.receive()).toEqual([bytes(1, 2, 3), bytes(4)]);
    expect(b.receive()).toEqual([]);
    expect(a.receive()).toEqual([bytes(9)]);
    expect(net.stats).toMatchObject({ sent: 3, delivered: 3, lost: 0 });
    expect(net.endpoint(0, 1)).toBe(a);
  });

  it('copies what is sent, so a sender reusing its buffer changes nothing on the wire', () => {
    const { a, b } = network();
    const buffer = bytes(7, 7);
    a.send(buffer);
    buffer.fill(0);
    expect(b.receive()).toEqual([bytes(7, 7)]);
  });

  it('delays by the latency', () => {
    const { clock, a, b } = network({ latencyMs: 25 });
    a.send(bytes(1));
    clock.ms = 24.9;
    expect(b.receive()).toEqual([]);
    clock.ms = 25;
    expect(b.receive()).toEqual([bytes(1)]);
  });

  it('adds jitter within its range, which reorders datagrams', () => {
    const { clock, a, b } = network({ latencyMs: 10, jitterMs: 30 }, 5);
    for (let i = 0; i < 100; i++) {
      clock.ms = i;
      a.send(bytes(i));
    }
    clock.ms = 9.99;
    expect(b.receive()).toEqual([]);
    clock.ms = 99 + 10 + 30;
    const order = firsts(b.receive());
    expect(order).toHaveLength(100);
    expect([...order].sort((x, y) => x - y)).toEqual(Array.from({ length: 100 }, (_, i) => i));
    expect(order).not.toEqual([...order].sort((x, y) => x - y));
  });

  it('loses about the configured share, per direction', () => {
    const { net, a, b } = network({}, 9);
    net.setConditions(0, 1, { loss: 0.1 });
    for (let i = 0; i < 10_000; i++) {
      a.send(bytes(1));
      b.send(bytes(2));
    }
    expect(b.receive().length).toBeGreaterThan(8800);
    expect(net.stats.lost).toBeGreaterThan(900);
    expect(net.stats.lost).toBeLessThan(1100);
    // The other direction is untouched.
    expect(a.receive()).toHaveLength(10_000);
  });

  it('duplicates about the configured share', () => {
    const { net, a, b } = network({ duplicate: 0.25 }, 3);
    for (let i = 0; i < 2000; i++) a.send(bytes(1));
    expect(b.receive().length).toBe(2000 + net.stats.duplicated);
    expect(net.stats.duplicated).toBeGreaterThan(400);
    expect(net.stats.duplicated).toBeLessThan(600);
  });

  it('holds everything sent during a periodic stall and releases it together afterwards', () => {
    const { clock, net, a, b } = network({ latencyMs: 5, spike: { everyMs: 1000, forMs: 90, offsetMs: 1000 } });
    const arrivals = new Map<number, number>();
    for (let t = 0; t <= 2200; t += 10) {
      clock.ms = t;
      a.send(bytes(t / 10));
      for (const d of b.receive()) arrivals.set(d[0]!, t);
    }
    // Before the first stall: 5 ms later, seen at the next 10 ms poll.
    expect(arrivals.get(50)).toBe(510);
    // Sent at 1000..1080, inside the stall (1000..1090): all arrive when it ends, at 1095.
    for (let sent = 1000; sent <= 1080; sent += 10) expect(arrivals.get(sent / 10)).toBe(1100);
    expect(arrivals.get(109)).toBe(1100);
    expect(arrivals.get(120)).toBe(1210);
    // The next one is 1000 ms later.
    expect(arrivals.get(2000 / 10)).toBe(2100);
    expect(arrivals.get(2080 / 10)).toBe(2100);
    expect(arrivals.get(2090 / 10)).toBe(2100);
    expect(arrivals.get(2100 / 10)).toBe(2110);
    expect(net.stats.held).toBe(18);
  });

  it('cuts and heals a link, and isolates an endpoint from everyone', () => {
    const clock = { ms: 0 };
    const net = createSimNetwork({ now: () => clock.ms, seed: 1 });
    const [ab, ba, ac, ca, bc] = [net.endpoint(0, 1), net.endpoint(1, 0), net.endpoint(0, 2), net.endpoint(2, 0), net.endpoint(1, 2)];
    net.cut(0, 1);
    ab.send(bytes(1));
    ba.send(bytes(2));
    ac.send(bytes(3));
    expect(ba.receive()).toEqual([]);
    expect(ab.receive()).toEqual([]);
    expect(ca.receive()).toEqual([bytes(3)]);
    net.heal(0, 1);
    ab.send(bytes(4));
    expect(ba.receive()).toEqual([bytes(4)]);
    net.isolate(2);
    ac.send(bytes(5));
    ca.send(bytes(6));
    bc.send(bytes(7));
    expect(ca.receive()).toEqual([]);
    expect(ac.receive()).toEqual([]);
    expect(net.endpoint(2, 1).receive()).toEqual([]);
    expect(net.stats.cut).toBe(5);
  });

  it('injects raw bytes as if a peer had sent them', () => {
    const { net, b } = network({ latencyMs: 50, loss: 1 });
    net.inject(0, 1, bytes(0xba, 0xad));
    expect(b.receive()).toEqual([bytes(0xba, 0xad)]);
    expect(net.stats.injected).toBe(1);
  });

  it('is the same run for the same seed and another for another', () => {
    const run = (seed: number): number[] => {
      const { clock, a, b } = network({ latencyMs: 5, jitterMs: 20, loss: 0.3, duplicate: 0.1 }, seed);
      const got: number[] = [];
      for (let t = 0; t < 300; t++) {
        clock.ms = t;
        a.send(bytes(t & 255));
        got.push(...firsts(b.receive()));
      }
      return got;
    };
    expect(run(4)).toEqual(run(4));
    expect(run(4)).not.toEqual(run(5));
  });
});
