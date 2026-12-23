/**
 * The channel state machines on their own: fragmentation and reassembly at the boundaries, the
 * send window, retransmit timing, the receive buffer's hard bound (an unfinished message can never
 * hold more than the layout allows), and the sequenced channel's one rule.
 */

import { describe, expect, it } from 'vitest';
import { createRng } from '../../engine/contracts/rng.js';
import { bytesEqual } from './bytes.js';
import { MAX_MESSAGE_NUMBER, ReliableReceiver, ReliableSender, SequencedReceiver, SequencedSender, retransmitDelay } from './channels.js';
import type { FragmentRef } from './channels.js';
import { FRAGMENT_PAYLOAD_BYTES, MAX_RELIABLE_MESSAGE_BYTES, resolveChannels } from './config.js';
import type { ChannelSpec, ResolvedChannel } from './config.js';
import { patternBytes } from './testkit.js';
import { fragmentCount, fragmentLength, reliableFrameBytes } from './wire.js';

const F = FRAGMENT_PAYLOAD_BYTES;
const reliable = (spec: Omit<ChannelSpec, 'kind'> = {}): ResolvedChannel => resolveChannels([{ kind: 'reliable', ...spec }])[0]!;
const sequenced = (spec: Omit<ChannelSpec, 'kind'> = {}): ResolvedChannel => resolveChannels([{ kind: 'sequenced', ...spec }])[0]!;

/** Every fragment the sender has due at `now`, as if packets had unlimited room. */
function drain(sender: ReliableSender, now: number, rto = 100): FragmentRef[] {
  const out: FragmentRef[] = [];
  sender.startScan();
  for (;;) {
    const ref = sender.take(now, rto, 1000, 1e9);
    if (ref === undefined) return out;
    if (ref === 'full') throw new Error('unlimited room cannot be full');
    out.push(ref);
  }
}

/** Hands one fragment to a receiver the way a decoded frame would arrive. */
function deliver(receiver: ReliableReceiver, ref: FragmentRef): boolean {
  const { message, index } = ref;
  const total = message.data.length;
  const start = total <= F ? 0 : index * F;
  return receiver.accept(message.id, total, index, message.data.subarray(start, start + fragmentLength(total, index)));
}

describe('fragmentation and reassembly', () => {
  it('round-trips messages of every boundary size', () => {
    const sizes = [0, 1, F - 1, F, F + 1, 2 * F - 1, 2 * F, 2 * F + 1, 10 * F, 65 * F - 1, 65 * F];
    const channel = reliable();
    const sender = new ReliableSender(channel);
    const receiver = new ReliableReceiver(channel);
    const got: Uint8Array[] = [];
    sizes.forEach((size, i) => {
      expect(sender.enqueue(patternBytes(i + 1, size)), `size ${size}`).toBe('ok');
      const refs = drain(sender, i);
      expect(refs).toHaveLength(fragmentCount(size));
      expect(refs).toHaveLength(size <= F ? 1 : Math.ceil(size / F));
      for (const ref of refs) expect(deliver(receiver, ref)).toBe(true);
      got.push(...receiver.takeReady());
      for (const ref of refs) sender.ack(ref);
      expect(sender.queued).toBe(0);
      expect(sender.queuedBytes).toBe(0);
    });
    expect(got).toHaveLength(sizes.length);
    sizes.forEach((size, i) => {
      expect(got[i]).toHaveLength(size);
      expect(bytesEqual(got[i]!, patternBytes(i + 1, size)), `size ${size}`).toBe(true);
    });
    expect(receiver.bufferedBytes).toBe(0);
    expect(receiver.held).toBe(0);
    expect(sender.enqueue(new Uint8Array(65 * F + 1))).toBe('too-large');
  });

  it('carries the largest message any layout allows', () => {
    const channel = reliable({ maxMessageBytes: MAX_RELIABLE_MESSAGE_BYTES });
    const sender = new ReliableSender(channel);
    const receiver = new ReliableReceiver(channel);
    const big = patternBytes(9, MAX_RELIABLE_MESSAGE_BYTES);
    expect(sender.enqueue(big)).toBe('ok');
    const refs = drain(sender, 0);
    expect(refs).toHaveLength(256);
    for (const ref of refs.reverse()) deliver(receiver, ref);
    const out = receiver.takeReady();
    expect(out).toHaveLength(1);
    expect(bytesEqual(out[0]!, big)).toBe(true);
  });

  it('reassembles fragments in any order, with repeats, exactly once', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const rng = createRng(seed);
      const channel = reliable();
      const sender = new ReliableSender(channel);
      const receiver = new ReliableReceiver(channel);
      const sizes = Array.from({ length: 6 }, () => rng.pick([0, 5, F, F + 1, 3 * F + 7, 9 * F]));
      sizes.forEach((size, i) => sender.enqueue(patternBytes(seed * 100 + i, size)));
      const refs = drain(sender, 0);
      // Every fragment twice, in a random order.
      const arrivals = rng.shuffle([...refs, ...refs]);
      const got: Uint8Array[] = [];
      for (const ref of arrivals) {
        expect(deliver(receiver, ref)).toBe(true);
        got.push(...receiver.takeReady());
      }
      expect(got).toHaveLength(sizes.length);
      sizes.forEach((size, i) => expect(bytesEqual(got[i]!, patternBytes(seed * 100 + i, size)), `seed ${seed} message ${i}`).toBe(true));
      expect(receiver.duplicates).toBe(refs.length);
      expect(receiver.bufferedBytes).toBe(0);
      expect(receiver.delivered).toBe(sizes.length);
    }
  });

  it('holds a finished message until every older one is finished', () => {
    const channel = reliable();
    const sender = new ReliableSender(channel);
    const receiver = new ReliableReceiver(channel);
    sender.enqueue(patternBytes(1, 2 * F + 5));
    sender.enqueue(patternBytes(2, 10));
    sender.enqueue(patternBytes(3, F + 1));
    const refs = drain(sender, 0);
    expect(refs.map((r) => `${r.message.id}/${r.index}`)).toEqual(['0/0', '0/1', '0/2', '1/0', '2/0', '2/1']);
    for (const i of [3, 4, 5, 0, 2]) deliver(receiver, refs[i]!);
    expect(receiver.takeReady()).toEqual([]);
    expect(receiver.held).toBe(3);
    expect(receiver.bufferedBytes).toBe(10 + F + 1 + F + 5);
    deliver(receiver, refs[1]!);
    const out = receiver.takeReady();
    expect(out.map((m) => m.length)).toEqual([2 * F + 5, 10, F + 1]);
    expect(receiver.held).toBe(0);
    expect(receiver.bufferedBytes).toBe(0);
    expect(receiver.nextId).toBe(3);
  });

  it('keeps its own copy of what arrives and of what is sent', () => {
    const channel = reliable();
    const sender = new ReliableSender(channel);
    const receiver = new ReliableReceiver(channel);
    const original = patternBytes(4, F + 10);
    sender.enqueue(original);
    original.fill(0);
    const refs = drain(sender, 0);
    const wire = refs[0]!.message.data.slice();
    receiver.accept(0, wire.length, 0, wire.subarray(0, F));
    wire.fill(0xee, 0, F);
    receiver.accept(0, wire.length, 1, wire.subarray(F));
    expect(bytesEqual(receiver.takeReady()[0]!, patternBytes(4, F + 10))).toBe(true);
  });
});

describe('the send window', () => {
  it('sends only the oldest windowMessages messages, and moves on as they are acked in order', () => {
    const sender = new ReliableSender(reliable({ windowMessages: 3 }));
    for (let i = 0; i < 6; i++) sender.enqueue(Uint8Array.of(i));
    const first = drain(sender, 0);
    expect(first.map((r) => r.message.id)).toEqual([0, 1, 2]);
    // Acking a later message does not open the window: the receiver still holds it.
    sender.ack(first[2]!);
    expect(drain(sender, 1).map((r) => r.message.id)).toEqual([]);
    expect(sender.queued).toBe(6);
    sender.ack(first[0]!);
    expect(sender.queued).toBe(5);
    expect(drain(sender, 2).map((r) => r.message.id)).toEqual([3]);
    sender.ack(first[1]!);
    // 0, 1 and 2 are done: the queue starts at 3.
    expect(sender.queued).toBe(3);
    expect(drain(sender, 3).map((r) => r.message.id)).toEqual([4, 5]);
  });

  it('keeps the bytes in flight within windowBytes, but always lets the oldest message go', () => {
    const sender = new ReliableSender(reliable({ maxMessageBytes: 4 * F, windowBytes: 6 * F, windowMessages: 32 }));
    sender.enqueue(new Uint8Array(4 * F));
    sender.enqueue(new Uint8Array(2 * F));
    sender.enqueue(new Uint8Array(1));
    sender.enqueue(new Uint8Array(4 * F));
    const refs = drain(sender, 0);
    // 4F + 2F fills the window exactly; the 1-byte message must wait.
    expect(refs.map((r) => r.message.id)).toEqual([0, 0, 0, 0, 1, 1]);
    expect(sender.nextDueAt(0, 100, 1000)).toBe(100);
    for (const r of refs.slice(0, 4)) sender.ack(r);
    expect(drain(sender, 1).map((r) => r.message.id)).toEqual([2]);
    for (const r of refs.slice(4)) sender.ack(r);
    // 1 byte + 4F fits.
    expect(drain(sender, 2).map((r) => r.message.id)).toEqual([3, 3, 3, 3]);
  });

  it("answers 'backpressure' when the queue is full, by bytes or by count, and recovers", () => {
    const byBytes = new ReliableSender(reliable({ maxMessageBytes: 1000, windowBytes: 1000, sendQueueBytes: 2500 }));
    expect(byBytes.enqueue(new Uint8Array(1000))).toBe('ok');
    expect(byBytes.enqueue(new Uint8Array(1000))).toBe('ok');
    expect(byBytes.enqueue(new Uint8Array(501))).toBe('backpressure');
    expect(byBytes.enqueue(new Uint8Array(500))).toBe('ok');
    expect(byBytes.queuedBytes).toBe(2500);
    for (const r of drain(byBytes, 0)) byBytes.ack(r);
    expect(byBytes.enqueue(new Uint8Array(1000))).toBe('ok');

    const byCount = new ReliableSender(reliable({ sendQueueMessages: 2 }));
    expect(byCount.enqueue(Uint8Array.of(1))).toBe('ok');
    expect(byCount.enqueue(Uint8Array.of(2))).toBe('ok');
    expect(byCount.enqueue(Uint8Array.of(3))).toBe('backpressure');
  });

  it("stops with 'full' when a frame does not fit the packet, and carries on in the next", () => {
    const sender = new ReliableSender(reliable());
    sender.enqueue(new Uint8Array(100));
    sender.enqueue(new Uint8Array(2 * F));
    sender.startScan();
    const space = reliableFrameBytes(100, 0) + 20;
    const a = sender.take(0, 100, 1000, space);
    expect(a).toMatchObject({ index: 0 });
    expect(sender.take(0, 100, 1000, space - reliableFrameBytes(100, 0))).toBe('full');
    // Same scan, a fresh packet: the fragment that did not fit comes first, nothing is skipped.
    const b = sender.take(0, 100, 1000, 1200);
    const c = sender.take(0, 100, 1000, 1200);
    expect([b, c].map((r) => (r as FragmentRef).index)).toEqual([0, 1]);
    expect(sender.take(0, 100, 1000, 1200)).toBeUndefined();
  });
});

describe('retransmission', () => {
  it('doubles the wait with every send, up to the ceiling', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 30].map((n) => retransmitDelay(40, 1000, n))).toEqual([40, 80, 160, 320, 640, 1000, 1000, 1000, 1000]);
    expect(retransmitDelay(40, 100, 0)).toBe(40);
  });

  it('sends an unacked fragment again when its timeout passes, and only that fragment', () => {
    const sender = new ReliableSender(reliable());
    sender.enqueue(new Uint8Array(3 * F));
    const first = drain(sender, 0);
    expect(first).toHaveLength(3);
    sender.ack(first[1]!);
    expect(drain(sender, 99)).toEqual([]);
    expect(sender.nextDueAt(50, 100, 1000)).toBe(100);
    const again = drain(sender, 100);
    expect(again.map((r) => r.index)).toEqual([0, 2]);
    expect(sender.retransmits).toBe(2);
    // Second wait is twice as long.
    expect(drain(sender, 299)).toEqual([]);
    expect(sender.nextDueAt(150, 100, 1000)).toBe(300);
    expect(drain(sender, 300).map((r) => r.index)).toEqual([0, 2]);
    sender.ack(again[0]!);
    sender.ack(again[1]!);
    expect(sender.queued).toBe(0);
    expect(sender.nextDueAt(300, 100, 1000)).toBe(Infinity);
    // Acking the same fragment again changes nothing.
    sender.ack(again[0]!);
    expect(sender.queuedBytes).toBe(0);
  });

  it('reports work due now for a message never sent, and Infinity for an empty queue', () => {
    const sender = new ReliableSender(reliable());
    expect(sender.nextDueAt(5, 100, 1000)).toBe(Infinity);
    sender.enqueue(Uint8Array.of(1));
    expect(sender.nextDueAt(5, 100, 1000)).toBe(5);
  });
});

describe('the receive buffer never exceeds its bound', () => {
  it('refuses messages beyond the window and bytes beyond the budget, except for the oldest missing message', () => {
    const channel = reliable({ maxMessageBytes: 4 * F, windowMessages: 4, windowBytes: 6 * F });
    const receiver = new ReliableReceiver(channel);
    const part = new Uint8Array(F);
    // Ids 4 and up are outside the window of [0, 4).
    expect(receiver.accept(4, 4 * F, 0, part)).toBe(false);
    expect(receiver.accept(MAX_MESSAGE_NUMBER, 4 * F, 0, part)).toBe(false);
    // Fill the budget with pieces of messages 1 and 2 (6 fragments), never finishing them.
    for (let i = 0; i < 3; i++) expect(receiver.accept(1, 4 * F, i, part)).toBe(true);
    for (let i = 0; i < 3; i++) expect(receiver.accept(2, 4 * F, i, part)).toBe(true);
    expect(receiver.bufferedBytes).toBe(6 * F);
    // No more room for anything but the oldest missing message.
    expect(receiver.accept(3, 4 * F, 0, part)).toBe(false);
    expect(receiver.accept(1, 4 * F, 3, part)).toBe(false);
    expect(receiver.bufferedBytes).toBe(6 * F);
    for (let i = 0; i < 4; i++) expect(receiver.accept(0, 4 * F, i, part)).toBe(true);
    expect(receiver.takeReady()).toHaveLength(1);
    // Message 0 left; 1 is now the oldest and may complete even though the buffer is full.
    expect(receiver.bufferedBytes).toBe(6 * F);
    expect(receiver.accept(1, 4 * F, 3, part)).toBe(true);
    expect(receiver.takeReady()).toHaveLength(1);
    expect(receiver.bufferedBytes).toBe(3 * F);
    expect(receiver.refused).toBe(4);
  });

  it('stays within windowBytes + maxMessageBytes under a hostile stream of first fragments', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const rng = createRng(seed);
      const channel = reliable({ maxMessageBytes: 8 * F, windowMessages: 16, windowBytes: 16 * F });
      const bound = channel.windowBytes + channel.maxMessageBytes;
      const receiver = new ReliableReceiver(channel);
      let peak = 0;
      for (let step = 0; step < 20_000; step++) {
        const id = receiver.nextId + rng.int(40);
        // One length per id (a changing length is refused outright, which would spare the buffer).
        const total = F + 1 + (Math.imul(id + seed, 0x9e3779b1) >>> 0) % (7 * F);
        const index = rng.int(fragmentCount(total));
        // Leave every message one fragment short most of the time, so nothing completes by luck.
        if (index === 0 && rng.chance(0.9)) continue;
        receiver.accept(id, total, index, new Uint8Array(fragmentLength(total, index)));
        receiver.takeReady();
        peak = Math.max(peak, receiver.bufferedBytes);
        expect(receiver.bufferedBytes).toBeLessThanOrEqual(bound);
        expect(receiver.held).toBeLessThanOrEqual(channel.windowMessages);
      }
      // The budget was really pushed against, not merely never approached.
      expect(peak).toBeGreaterThan(channel.windowBytes - 2 * F);
      receiver.clear();
      expect(receiver.bufferedBytes).toBe(0);
      expect(receiver.held).toBe(0);
    }
  });

  it('refuses a fragment that contradicts the length an earlier fragment gave', () => {
    const receiver = new ReliableReceiver(reliable());
    expect(receiver.accept(0, 3 * F, 0, new Uint8Array(F))).toBe(true);
    expect(receiver.accept(0, 2 * F, 1, new Uint8Array(F))).toBe(false);
    expect(receiver.accept(0, 3 * F, 1, new Uint8Array(F))).toBe(true);
    expect(receiver.refused).toBe(1);
    expect(receiver.bufferedBytes).toBe(2 * F);
  });

  it('an honest sender through its own window never has a frame refused, in any arrival order', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const rng = createRng(seed);
      const channel = reliable({ maxMessageBytes: 6 * F, windowMessages: 8, windowBytes: 12 * F });
      const sender = new ReliableSender(channel);
      const receiver = new ReliableReceiver(channel);
      const sent: Uint8Array[] = [];
      const got: Uint8Array[] = [];
      let inFlight: FragmentRef[] = [];
      let now = 0;
      while (got.length < 120) {
        while (sent.length < 120 && rng.chance(0.5)) {
          const data = patternBytes(seed * 1000 + sent.length, rng.pick([0, 3, F, F + 1, 2 * F + 9, 6 * F]));
          if (sender.enqueue(data) !== 'ok') break;
          sent.push(data);
        }
        now += 150;
        inFlight.push(...drain(sender, now));
        rng.shuffle(inFlight);
        // A random share arrives now; of those, some acks get back. The rest stays in flight or is lost.
        const arriving = inFlight.splice(0, rng.int(inFlight.length + 1));
        for (const ref of arriving) {
          if (rng.chance(0.2)) continue;
          expect(deliver(receiver, ref), `seed ${seed}`).toBe(true);
          got.push(...receiver.takeReady());
          if (rng.chance(0.7)) sender.ack(ref);
        }
        if (rng.chance(0.3)) inFlight = [];
        expect(receiver.bufferedBytes).toBeLessThanOrEqual(channel.windowBytes);
      }
      expect(receiver.refused).toBe(0);
      got.forEach((m, i) => expect(bytesEqual(m, sent[i]!), `seed ${seed} message ${i}`).toBe(true));
    }
  });
});

describe('the sequenced channel', () => {
  it('delivers only what is newer than everything delivered before', () => {
    const receiver = new SequencedReceiver();
    const order = [1, 2, 2, 5, 3, 4, 5, 6, 1, 9, 8, 10];
    expect(order.filter((seq) => receiver.accept(seq))).toEqual([1, 2, 5, 6, 9, 10]);
    expect(receiver.stale).toBe(6);
    expect(receiver.delivered).toBe(6);
    expect(receiver.accept(0)).toBe(false);
  });

  it('numbers messages from 1 and hands them over in order', () => {
    const sender = new SequencedSender(sequenced());
    sender.enqueue(Uint8Array.of(1));
    sender.enqueue(Uint8Array.of(2));
    expect(sender.peek()).toMatchObject({ seq: 1 });
    sender.shift();
    expect(sender.peek()).toMatchObject({ seq: 2 });
    sender.shift();
    expect(sender.peek()).toBeUndefined();
    expect(sender.queuedBytes).toBe(0);
    sender.shift();
    expect(sender.enqueue(new Uint8Array(1101))).toBe('too-large');
  });

  it('lets the oldest waiting message give way when the queue is full: newer state wins', () => {
    const sender = new SequencedSender(sequenced({ sendQueueMessages: 3 }));
    for (let i = 1; i <= 5; i++) expect(sender.enqueue(Uint8Array.of(i))).toBe('ok');
    expect(sender.queued).toBe(3);
    expect(sender.dropped).toBe(2);
    expect(sender.peek()).toMatchObject({ seq: 3 });

    const byBytes = new SequencedSender(sequenced({ maxMessageBytes: 100, sendQueueBytes: 250 }));
    for (let i = 0; i < 4; i++) byBytes.enqueue(new Uint8Array(100));
    expect(byBytes.queued).toBe(2);
    expect(byBytes.queuedBytes).toBe(200);
    expect(byBytes.dropped).toBe(2);
    byBytes.clear();
    expect(byBytes.queuedBytes).toBe(0);
  });
});
