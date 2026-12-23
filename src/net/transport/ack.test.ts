/**
 * Packet-level acks: the receive window (duplicates, the ack fields, loss seen on the way in), the
 * sent-packet table (acks, loss on the way out), the round-trip estimator and the token bucket.
 */

import { describe, expect, it } from 'vitest';
import { createRng } from '../../engine/contracts/rng.js';
import { ACK_BITS, LOSS_WINDOW_PACKETS, RECEIVE_WINDOW_PACKETS, ReceiveWindow, SENT_TABLE_PACKETS, SentPackets } from './ack.js';
import { MAX_RTT_SAMPLE_MS, RttEstimator, TokenBucket } from './rtt.js';

describe('ReceiveWindow', () => {
  it('tells new from duplicate from too old', () => {
    const w = new ReceiveWindow();
    expect(w.check(1)).toBe('new');
    w.mark(1);
    expect(w.check(1)).toBe('duplicate');
    w.mark(5);
    expect(w.check(3)).toBe('new');
    w.mark(3);
    expect(w.check(3)).toBe('duplicate');
    expect(w.check(5)).toBe('duplicate');
    expect(w.highest).toBe(5);
    expect(w.received).toBe(3);
    w.mark(5 + RECEIVE_WINDOW_PACKETS);
    // 5 is now exactly one window behind: too old to tell apart.
    expect(w.check(5)).toBe('old');
    expect(w.check(6)).toBe('new');
    expect(w.check(5 + RECEIVE_WINDOW_PACKETS)).toBe('duplicate');
  });

  it('builds ack bits for the 32 packets before the highest', () => {
    const w = new ReceiveWindow();
    expect(w.ackBits()).toBe(0);
    w.mark(1);
    expect(w.ackBits()).toBe(0);
    w.mark(2);
    expect(w.ackBits()).toBe(0b1);
    w.mark(4);
    // highest 4: bit 0 is packet 3 (missing), bit 1 is 2, bit 2 is 1.
    expect(w.ackBits()).toBe(0b110);
    for (let s = 5; s <= 40; s++) w.mark(s);
    expect(w.ackBits()).toBe(0xffffffff);
    w.mark(42);
    expect(w.ackBits()).toBe(0xfffffffe);
  });

  it('forgets a slot when its sequence number is reused by the window moving on', () => {
    const w = new ReceiveWindow();
    w.mark(7);
    // 7 + window lands in the same slot; it must read as new, and so must its neighbours.
    for (const jump of [RECEIVE_WINDOW_PACKETS - 1, RECEIVE_WINDOW_PACKETS, RECEIVE_WINDOW_PACKETS + 1, 5 * RECEIVE_WINDOW_PACKETS]) {
      const v = new ReceiveWindow();
      v.mark(7);
      v.mark(8);
      v.mark(7 + jump);
      expect(v.check(7 + jump)).toBe('duplicate');
      for (let s = Math.max(9, 7 + jump - RECEIVE_WINDOW_PACKETS + 1); s < 7 + jump; s += 97) {
        if (s === 7 || s === 8) continue;
        expect(v.check(s), `jump ${jump}, seq ${s}`).toBe('new');
      }
    }
    expect(w.check(7)).toBe('duplicate');
  });

  it('agrees with a brute-force model on random arrival orders', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const rng = createRng(seed);
      const w = new ReceiveWindow();
      const model = new Set<number>();
      let highest = 0;
      for (let step = 0; step < 4000; step++) {
        // Mostly near the front, sometimes far back, sometimes a jump ahead.
        const roll = rng.int(100);
        const seq = Math.max(1, roll < 80 ? highest + rng.range(-20, 3) : roll < 95 ? highest - rng.int(1500) : highest + rng.int(300));
        const expected = seq > highest ? 'new' : seq <= highest - RECEIVE_WINDOW_PACKETS ? 'old' : model.has(seq) ? 'duplicate' : 'new';
        expect(w.check(seq)).toBe(expected);
        if (expected === 'new') {
          w.mark(seq);
          model.add(seq);
          highest = Math.max(highest, seq);
        }
        if (step % 50 === 0) {
          let bits = 0;
          for (let i = 0; i < ACK_BITS; i++) if (model.has(highest - 1 - i)) bits |= 1 << i;
          expect(w.ackBits()).toBe(bits >>> 0);
          expect(w.highest).toBe(highest);
        }
      }
      expect(w.received).toBe(model.size);
    }
  });

  it('measures the loss on the way in from the gaps', () => {
    const w = new ReceiveWindow();
    expect(w.lossIn()).toBeUndefined();
    // Every fourth packet missing.
    for (let s = 1; s <= 600; s++) if (s % 4 !== 0) w.mark(s);
    expect(w.lossIn()).toBeCloseTo(0.25, 2);
    // Then a clean stretch: the figure follows.
    for (let s = 601; s <= 1000; s++) w.mark(s);
    expect(w.lossIn()).toBe(0);
    // The newest packets are left out: a late one is not yet a lost one.
    const fresh = new ReceiveWindow();
    for (let s = 1; s <= 100; s++) fresh.mark(s);
    fresh.mark(100 + ACK_BITS);
    expect(fresh.lossIn()).toBe(0);
  });
});

describe('SentPackets', () => {
  it('acks through the ack field and the bits, each packet once', () => {
    const sent = new SentPackets<string>();
    for (let s = 1; s <= 10; s++) sent.add(s, s * 10, `p${s}`);
    const got: string[] = [];
    // ack 5 with bits for 4 and 2.
    sent.onAck(5, 0b101, (p, largest) => got.push(`${p.contents}${largest ? '*' : ''}`));
    expect(got).toEqual(['p5*', 'p4', 'p2']);
    sent.onAck(5, 0b101, (p) => got.push(p.contents));
    expect(got).toHaveLength(3);
    // A later ack reports 3 as well; the largest is not new, so no '*' sample.
    sent.onAck(6, 0b00111, (p, largest) => got.push(`${p.contents}${largest ? '*' : ''}`));
    expect(got.slice(3)).toEqual(['p6*', 'p3']);
    expect(sent.acked).toBe(5);
    expect(sent.highestAcked).toBe(6);
    sent.onAck(0, 0, () => got.push('never'));
    expect(got).toHaveLength(5);
  });

  it('writes a packet off once no ack can name it, and counts the loss', () => {
    const sent = new SentPackets<number>();
    for (let s = 1; s <= 100; s++) sent.add(s, 0, s);
    const lost: number[] = [];
    // Packets 1 to 100; the peer acks 40 and everything back to 8, except 20.
    sent.onAck(40, 0xffffffff & ~(1 << (40 - 1 - 20)), () => {});
    sent.sweep(1, 1_000_000, (p) => lost.push(p.seq));
    // 1…6 are more than 33 behind the ack and were never named; 7 is exactly at the edge (40 − 33).
    expect(lost).toEqual([1, 2, 3, 4, 5, 6, 7]);
    // 20 can still be named by an ack up to 52.
    sent.onAck(53, 0xffffffff, () => {});
    sent.sweep(2, 1_000_000, (p) => lost.push(p.seq));
    expect(lost).toEqual([1, 2, 3, 4, 5, 6, 7, 20]);
    expect(sent.lost).toBe(8);
    expect(sent.acked).toBe(45);
  });

  it('writes a packet off after the loss timeout whatever the acks say', () => {
    const sent = new SentPackets<number>();
    sent.add(1, 100, 1);
    sent.add(2, 200, 2);
    sent.add(3, 300, 3);
    const lost: number[] = [];
    sent.sweep(1099, 1000, (p) => lost.push(p.seq));
    expect(lost).toEqual([]);
    sent.sweep(1100, 1000, (p) => lost.push(p.seq));
    expect(lost).toEqual([1]);
    sent.sweep(1300, 1000, (p) => lost.push(p.seq));
    expect(lost).toEqual([1, 2, 3]);
    // A late ack still delivers the contents, but the packet stays counted as lost.
    const late: number[] = [];
    sent.onAck(3, 0b11, (p) => late.push(p.seq));
    expect(late).toEqual([3, 2, 1]);
    expect(sent.lost).toBe(3);
    expect(sent.acked).toBe(0);
  });

  it('smooths the outgoing loss over the last 256 outcomes', () => {
    const sent = new SentPackets<undefined>();
    expect(sent.lossOut()).toBeUndefined();
    let seq = 0;
    const round = (count: number, lostEvery: number): void => {
      for (let i = 0; i < count; i++) {
        seq++;
        sent.add(seq, seq, undefined);
        if (lostEvery === 0 || seq % lostEvery !== 0) sent.onAck(seq, 0, () => {});
        else sent.onAck(seq - 1, 0, () => {});
        sent.sweep(seq, 1e9);
      }
    };
    round(400, 5);
    expect(sent.lossOut()).toBeCloseTo(0.2, 1);
    round(LOSS_WINDOW_PACKETS + 40, 0);
    expect(sent.lossOut()).toBe(0);
  });

  it('never grows: old entries give way, and an ack for a forgotten packet is ignored', () => {
    const sent = new SentPackets<number>();
    const total = SENT_TABLE_PACKETS * 3 + 5;
    for (let s = 1; s <= total; s++) sent.add(s, s, s);
    // Nothing was ever acked: all but the newest table-full were written off as they were overwritten.
    expect(sent.lost).toBe(total - SENT_TABLE_PACKETS);
    const got: number[] = [];
    sent.onAck(5, 0b1111, (p) => got.push(p.seq));
    expect(got).toEqual([]);
    sent.onAck(total, 0, (p) => got.push(p.seq));
    expect(got).toEqual([total]);
    sent.clear();
    sent.onAck(total - 1, 0, (p) => got.push(p.seq));
    expect(got).toEqual([total]);
  });
});

describe('RttEstimator', () => {
  it('starts from the first sample and smooths after it', () => {
    const rtt = new RttEstimator();
    expect(rtt.srtt).toBeUndefined();
    expect(rtt.rto(100, 30, 1000, 8)).toBe(100);
    expect(rtt.sample(80, 0)).toBe(true);
    expect(rtt.srtt).toBe(80);
    expect(rtt.rttvar).toBe(40);
    // 80 + 4 × 40 + 8.
    expect(rtt.rto(100, 30, 1000, 8)).toBe(248);
    for (let i = 0; i < 200; i++) rtt.sample(80, 0);
    expect(rtt.srtt).toBeCloseTo(80, 6);
    expect(rtt.rttvar).toBeLessThan(0.001);
    expect(rtt.rto(100, 30, 1000, 8)).toBeCloseTo(88, 2);
    expect(rtt.min).toBe(80);
    expect(rtt.samples).toBe(201);
  });

  it('subtracts the time the peer held the ack', () => {
    const rtt = new RttEstimator();
    rtt.sample(330, 250);
    expect(rtt.srtt).toBe(80);
    expect(rtt.latest).toBe(80);
  });

  it('clamps the timeout between its floor and ceiling', () => {
    const rtt = new RttEstimator();
    for (let i = 0; i < 100; i++) rtt.sample(0.4, 0);
    expect(rtt.rto(100, 30, 1000, 0)).toBe(30);
    for (let i = 0; i < 100; i++) rtt.sample(5000, 0);
    expect(rtt.rto(100, 30, 1000, 0)).toBe(1000);
  });

  it('refuses samples that make no sense and keeps its estimate', () => {
    const rtt = new RttEstimator();
    rtt.sample(50, 0);
    for (const [elapsed, delay] of [
      [-1, 0],
      [10, -1],
      [10, 11],
      [NaN, 0],
      [10, NaN],
      [Infinity, 0],
      [MAX_RTT_SAMPLE_MS + 1, 0],
    ] as const) {
      expect(rtt.sample(elapsed, delay), `${elapsed}, ${delay}`).toBe(false);
    }
    expect(rtt.srtt).toBe(50);
    expect(rtt.rejected).toBe(7);
    expect(rtt.samples).toBe(1);
  });
});

describe('TokenBucket', () => {
  it('allows a burst, then the sustained rate', () => {
    const bucket = new TokenBucket(100, 10, 0);
    let taken = 0;
    while (bucket.take(0)) taken++;
    expect(taken).toBe(10);
    expect(bucket.ready(0)).toBe(false);
    expect(bucket.wait(0)).toBeCloseTo(10, 6);
    expect(bucket.take(9.9)).toBe(false);
    expect(bucket.take(10.1)).toBe(true);
    // One second later it is full again, and no fuller.
    taken = 0;
    while (bucket.take(2000)) taken++;
    expect(taken).toBe(10);
  });

  it('holds the long-run rate under constant demand', () => {
    const bucket = new TokenBucket(200, 60, 0);
    let taken = 0;
    for (let t = 0; t <= 10_000; t += 0.5) if (bucket.take(t)) taken++;
    // Ten seconds at 200 a second, plus the first burst.
    expect(taken).toBeGreaterThanOrEqual(2059);
    expect(taken).toBeLessThanOrEqual(2061);
  });

  it('does not go backwards when time does', () => {
    const bucket = new TokenBucket(10, 2, 100);
    expect(bucket.take(100)).toBe(true);
    expect(bucket.take(100)).toBe(true);
    expect(bucket.take(50)).toBe(false);
    expect(bucket.take(100)).toBe(false);
    expect(bucket.wait(100)).toBeGreaterThan(0);
  });
});
