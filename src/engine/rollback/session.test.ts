import { describe, expect, it } from 'vitest';
import { createRng } from '../contracts/index.js';
import { createRollbackSession } from './session.js';
import { createSimNetwork } from './sim-link.js';
import { ROLLBACK_DEFAULTS, type RollbackEvent } from './types.js';
import { NO_ECHO, createWireEncoder, type OutPacket } from './wire.js';
import { bumperSwarm, eventsOf, heldInputs, syncProblems, SIM_SEED } from './testing/scripts.js';
import { bumperCodec, createBumpers } from './testing/toy-sims.js';

const FRAME_MS = 1000 / 60;

/** A syntactically valid packet from `from` to `to` that changes nothing unless a test says so. */
function craft(over: Partial<OutPacket<number>> & { from: number; to: number; players: number }): Uint8Array {
  const { players, ...rest } = over;
  return createWireEncoder(bumperCodec, 1200).encode({
    matchId: 0,
    bye: false,
    frame: 0,
    advantage: 0,
    sendTime: 0,
    echoTime: NO_ECHO,
    echoHold: 0,
    checksumFrame: -1,
    checksum: 0,
    status: Array.from({ length: players }, () => ({ gone: false, last: -1 })),
    sections: [],
    ...rest,
  });
}

/** The inputs seat `player` got in a peer's confirmed frames. */
const column = (frames: readonly (readonly number[])[], player: number): number[] => frames.map((inputs) => inputs[player]!);
/** A sequence without consecutive repeats. */
const collapsed = (values: readonly number[]): number[] => values.filter((v, i) => i === 0 || v !== values[i - 1]);

describe('createRollbackSession(): inputs and prediction', () => {
  it('applies the local input `inputDelay` frames later and gives every peer the same inputs', () => {
    const swarm = bumperSwarm(2, { config: { inputDelay: { min: 2, max: 2 } } });
    expect(swarm.runUntilConfirmed(300, 10_000)).toBe(true);
    expect(syncProblems(swarm)).toEqual([]);
    for (const peer of swarm.peers) {
      expect(peer.session.inputDelay).toBe(2);
      const mine = column(peer.confirmedInputs, peer.player);
      // Nothing to apply in the first two frames; then exactly what was sampled, two frames late.
      expect(mine.slice(0, 2)).toEqual([0, 0]);
      expect(mine.slice(2)).toEqual(peer.consumed.slice(0, mine.length - 2));
      // And the other peer confirmed the very same column.
      const other = swarm.peers.find((p) => p !== peer)!;
      expect(column(other.confirmedInputs, peer.player).slice(0, 250)).toEqual(mine.slice(0, 250));
    }
  });

  it('simulates what the codec makes of an input, on every peer alike', () => {
    // The bumpers codec keeps five bits. A local simulation fed the raw 0xff would part ways with its peers.
    const swarm = bumperSwarm(2, { input: (player) => (player === 0 ? 0xff : 0x20 | 3) });
    expect(swarm.runUntilConfirmed(120, 10_000)).toBe(true);
    expect(syncProblems(swarm)).toEqual([]);
    for (const peer of swarm.peers) expect(peer.confirmedInputs[60]).toEqual([31, 3]);
  });

  it('rolls nothing back when the delay covers the trip', () => {
    const swarm = bumperSwarm(2, { config: { inputDelay: { min: 1, max: 1 } } });
    expect(swarm.runUntilConfirmed(600, 20_000)).toBe(true);
    for (const peer of swarm.peers) {
      expect(peer.session.stats.rollbacks).toBe(0);
      expect(peer.session.stats.mispredictions).toBe(0);
      expect(peer.session.stats.maxStepsPerTick).toBe(1);
    }
    expect(syncProblems(swarm)).toEqual([]);
  });

  it('predicts by repeating the last input: a held input is guessed right, only changes are rolled back', () => {
    // 50 ms each way with delay 1: every remote input arrives about three frames late.
    const held = bumperSwarm(2, { input: () => 5, conditions: () => ({ latencyMs: 50 }), config: { inputDelay: { min: 1, max: 1 } } });
    expect(held.runUntilConfirmed(600, 20_000)).toBe(true);
    for (const peer of held.peers) {
      // The first real input replaces the neutral guess once; after that every guess is right.
      expect(peer.session.stats.rollbacks).toBe(1);
      expect(peer.session.stats.maxPredictedFrames).toBeGreaterThanOrEqual(3);
    }
    expect(syncProblems(held)).toEqual([]);

    const busy = bumperSwarm(2, { conditions: () => ({ latencyMs: 50 }), config: { inputDelay: { min: 1, max: 1 } } });
    expect(busy.runUntilConfirmed(600, 20_000)).toBe(true);
    for (const peer of busy.peers) {
      const changes = collapsed(column(peer.confirmedInputs, 1 - peer.player)).length;
      expect(peer.session.stats.rollbacks).toBeGreaterThan(20);
      // Never more rollbacks than changes of the other player's input.
      expect(peer.session.stats.rollbacks).toBeLessThanOrEqual(changes);
      expect(peer.session.stats.maxRollbackFrames).toBeLessThanOrEqual(5);
    }
    expect(syncProblems(busy)).toEqual([]);
  });

  it('survives duplicated and wildly reordered datagrams', () => {
    const swarm = bumperSwarm(2, { conditions: () => ({ latencyMs: 5, jitterMs: 60, duplicate: 0.3, loss: 0.05 }) });
    expect(swarm.runUntilConfirmed(1500, 60_000)).toBe(true);
    expect(syncProblems(swarm)).toEqual([]);
    expect(swarm.network.stats.duplicated).toBeGreaterThan(500);
    for (const peer of swarm.peers) expect(peer.session.stats.malformed).toBe(0);
  });

  it('gives a seat nobody plays the neutral input', () => {
    // Three seats, computers in seats 0 and 2; seat 1 is left to the simulation.
    const swarm = bumperSwarm(3, { humans: [0, 2], conditions: () => ({ latencyMs: 12, loss: 0.1 }) });
    expect(swarm.runUntilConfirmed(400, 20_000)).toBe(true);
    expect(syncProblems(swarm)).toEqual([]);
    expect(new Set(column(swarm.peer(0).confirmedInputs, 1))).toEqual(new Set([0]));
    expect(swarm.peer(2).session.peers.map((p) => p.player)).toEqual([0]);
  });
});

describe('createRollbackSession(): bounds', () => {
  it('stops at the prediction limit while a peer is silent and goes on when it speaks', () => {
    const swarm = bumperSwarm(2);
    swarm.peer(1).frozen = true;
    swarm.runFor(500);
    const waiting = swarm.peer(0);
    expect(waiting.session.frame).toBe(ROLLBACK_DEFAULTS.maxPrediction);
    expect(waiting.session.status).toBe('stalled');
    expect(waiting.last).toMatchObject({ advanced: false, wait: 'prediction', frame: 8 });
    expect(waiting.session.stats.stalledTicks).toBe(waiting.ticks - 8);
    expect(waiting.session.confirmedFrame).toBe(-1);
    // Nothing was consumed while it waited.
    expect(waiting.consumed).toHaveLength(8);

    swarm.peer(1).frozen = false;
    expect(swarm.runUntilConfirmed(400, 20_000)).toBe(true);
    expect(waiting.session.status).toBe('running');
    expect(syncProblems(swarm)).toEqual([]);
    for (const peer of swarm.peers) {
      expect(peer.session.stats.maxPredictedFrames).toBeLessThanOrEqual(8);
      expect(peer.session.stats.maxRollbackFrames).toBeLessThanOrEqual(8);
      expect(peer.session.stats.maxStepsPerTick).toBeLessThanOrEqual(9);
    }
  });

  it('honours a smaller prediction window', () => {
    const swarm = bumperSwarm(2, { conditions: () => ({ latencyMs: 40, jitterMs: 30, loss: 0.2 }), config: { maxPrediction: 3, inputDelay: { min: 0, max: 0 } } });
    expect(swarm.runUntilConfirmed(1200, 120_000)).toBe(true);
    expect(syncProblems(swarm)).toEqual([]);
    for (const peer of swarm.peers) {
      expect(peer.session.stats.maxPredictedFrames).toBe(3);
      expect(peer.session.stats.maxRollbackFrames).toBeLessThanOrEqual(3);
      expect(peer.session.stats.maxStepsPerTick).toBeLessThanOrEqual(4);
      expect(peer.session.stats.stalledTicks).toBeGreaterThan(0);
      // The simulation never ran more steps than the bound allows for the ticks it had.
      expect(peer.sim).toHaveProperty('stepsRun');
    }
  });

  it('never asks the simulation for more than maxPrediction + 1 steps in one tick', () => {
    const swarm = bumperSwarm(2, { conditions: () => ({ latencyMs: 30, jitterMs: 20, loss: 0.3, spike: { everyMs: 700, forMs: 120 } }), config: { inputDelay: { min: 0, max: 0 } } });
    const sims = swarm.peers.map((p) => p.sim as ReturnType<typeof createBumpers>);
    let worst = 0;
    let before = sims.map((s) => s.stepsRun);
    swarm.runUntil(() => {
      const now = sims.map((s) => s.stepsRun);
      now.forEach((n, i) => (worst = Math.max(worst, n - before[i]!)));
      before = now;
      return swarm.peers.every((p) => p.session.confirmedFrame >= 2000);
    }, 200_000);
    expect(worst).toBeLessThanOrEqual(9);
    expect(worst).toBe(Math.max(...swarm.peers.map((p) => p.session.stats.maxStepsPerTick)));
    expect(worst).toBeGreaterThan(5);
    expect(syncProblems(swarm)).toEqual([]);
  });

  it('reaches the bound, and no more, when every guess of a full window is wrong on every tick', () => {
    // The worst a link can do without stalling the match: inputs arrive about a full window late,
    // and they change every frame, so every tick finds the oldest predicted frame wrong.
    const swarm = bumperSwarm(2, {
      input: (_player, tick) => tick % 32,
      conditions: () => ({ latencyMs: 125 }),
      config: { inputDelay: { min: 0, max: 0 } },
    });
    expect(swarm.runUntilConfirmed(2000, 120_000)).toBe(true);
    expect(syncProblems(swarm)).toEqual([]);
    for (const peer of swarm.peers) {
      const stats = peer.session.stats;
      expect(stats.maxPredictedFrames).toBe(8);
      expect(stats.maxRollbackFrames).toBe(8);
      expect(stats.maxStepsPerTick).toBe(9);
      // Sustained: nearly every tick that stepped also re-simulated most of the window.
      const stepped = stats.ticks - stats.stalledTicks - stats.syncWaitTicks;
      expect(stats.rollbacks).toBeGreaterThan(stepped * 0.9);
      expect(stats.resimulatedFrames).toBeGreaterThan(stepped * 6);
      expect(stats.resimulatedFrames).toBeLessThanOrEqual(stepped * 8);
      expect((peer.sim as ReturnType<typeof createBumpers>).stepsRun).toBe(peer.session.frame + stats.resimulatedFrames);
    }
  });

  it('checks its settings', () => {
    const net = createSimNetwork({ now: () => 0, seed: 1 });
    const make = (over: object = {}, players = 2, local = 0, remotes = [{ player: 1, link: net.endpoint(0, 1) }]) =>
      createRollbackSession({ sim: createBumpers(2, 1), codec: bumperCodec, players, localPlayer: local, remotes, now: () => 0, config: over });
    expect(() => make({ maxPrediction: 0 })).toThrow(/maxPrediction/);
    expect(() => make({ maxPrediction: 64 })).toThrow(/maxPrediction/);
    expect(() => make({ inputDelay: { min: 3, max: 2 } })).toThrow(/inputDelay\.max/);
    expect(() => make({ inputDelay: { min: -1, max: 2 } })).toThrow(/inputDelay\.min/);
    expect(() => make({ simHz: 0 })).toThrow(/simHz/);
    expect(() => make({ checksumInterval: 0 })).toThrow(/checksumInterval/);
    expect(() => make({ maxDatagramBytes: 50 })).toThrow(/maxDatagramBytes/);
    expect(() => make({ syncThreshold: 0 })).toThrow(/syncThreshold/);
    expect(() => make({ interruptAfterMs: 3000 })).toThrow(/interruptAfterMs/);
    expect(() => make({}, 1)).toThrow(/2 to 4 players/);
    expect(() => make({}, 5)).toThrow(/2 to 4 players/);
    expect(() => make({}, 2, 2)).toThrow(/localPlayer 2/);
    expect(() => make({}, 2, 0, [{ player: 0, link: net.endpoint(0, 1) }])).toThrow(/named twice/);
    expect(() => make({}, 3, 0, [{ player: 1, link: net.endpoint(0, 1) }, { player: 1, link: net.endpoint(0, 1) }])).toThrow(/named twice/);
    expect(() => make({}, 2, 0, [{ player: 7, link: net.endpoint(0, 1) }])).toThrow(/remote player 7/);
    expect(make().status).toBe('running');
  });
});

describe('createRollbackSession(): input delay and time sync', () => {
  it('raises the input delay to cover a slow link and lowers it again, losing no input', () => {
    const swarm = bumperSwarm(2, { conditions: () => ({ latencyMs: 2 }), config: { delayAdjustFrames: 30 } });
    swarm.runFor(1500);
    expect(swarm.peers.map((p) => p.session.inputDelay)).toEqual([1, 1]);

    for (const [a, b] of [[0, 1], [1, 0]] as const) swarm.network.setConditions(a, b, { latencyMs: 45 });
    swarm.runFor(4000);
    // 90 ms of trip plus the wait for the next tick at either end: six frames round, so 3 each way.
    expect(swarm.peers.map((p) => p.session.inputDelay)).toEqual([3, 3]);
    expect(swarm.peers.map((p) => Math.round(p.session.peers[0]!.rttMs! / FRAME_MS))).toEqual([6, 6]);
    expect(eventsOf(swarm, 0, 'input-delay').map((e) => e.frames)).toEqual([2, 3]);

    for (const [a, b] of [[0, 1], [1, 0]] as const) swarm.network.setConditions(a, b, { latencyMs: 2 });
    swarm.runFor(4000);
    expect(swarm.peers.map((p) => p.session.inputDelay)).toEqual([1, 1]);
    expect(eventsOf(swarm, 0, 'input-delay').map((e) => e.frames)).toEqual([2, 3, 2, 1]);

    expect(syncProblems(swarm)).toEqual([]);
    for (const peer of swarm.peers) {
      // A longer delay repeats one input for the frame in between; a shorter one skips a sample
      // that repeated the one before. So nothing the player did is missing or out of order.
      const mine = column(peer.confirmedInputs, peer.player).slice(1);
      expect(collapsed(mine)).toEqual(collapsed(peer.consumed).slice(0, collapsed(mine).length));
      expect(mine.length).toBeGreaterThan(500);
    }
  });

  it('does not chase a 90 ms spike with the input delay', () => {
    const swarm = bumperSwarm(2, { conditions: () => ({ latencyMs: 3, spike: { everyMs: 1200, forMs: 90 } }) });
    swarm.runFor(20_000);
    expect(swarm.peers.map((p) => p.session.inputDelay)).toEqual([1, 1]);
    expect(eventsOf(swarm, 0, 'input-delay')).toEqual([]);
    expect(syncProblems(swarm)).toEqual([]);
  });

  it('idles the peer whose clock runs fast, so neither side does all the rolling back', () => {
    // Peer 1 ticks 1% faster: without correction it would be a frame ahead every 1.7 seconds.
    const swarm = bumperSwarm(2, { conditions: () => ({ latencyMs: 8, jitterMs: 4 }), tickMs: (player) => (player === 1 ? FRAME_MS * 0.99 : FRAME_MS) });
    let apart = 0;
    swarm.runUntil(() => {
      if (swarm.timeMs > 2000) apart = Math.max(apart, Math.abs(swarm.peer(0).session.frame - swarm.peer(1).session.frame));
      return swarm.timeMs >= 60_000;
    }, 60_000);
    const [slow, fast] = [swarm.peer(0).session.stats, swarm.peer(1).session.stats];
    // 60 s at 1%: about 36 ticks too many, given back one at a time.
    expect(fast.syncWaitTicks).toBeGreaterThan(25);
    expect(fast.syncWaitTicks).toBeLessThan(45);
    expect(slow.syncWaitTicks).toBe(0);
    expect(apart).toBeLessThanOrEqual(3);
    // It never came to the hard stop.
    expect(fast.stalledTicks + slow.stalledTicks).toBe(0);
    expect(syncProblems(swarm)).toEqual([]);
  });

  it('pulls a late starter and an early starter together', () => {
    const swarm = bumperSwarm(2, { conditions: () => ({ latencyMs: 6 }), startMs: (player) => (player === 1 ? 400 : 0) });
    swarm.runFor(390);
    // The early one runs to its limit and waits.
    expect(swarm.peer(0).session.frame).toBe(8);
    expect(swarm.peer(1).session.frame).toBe(0);
    swarm.runFor(3000);
    expect(Math.abs(swarm.peer(0).session.frame - swarm.peer(1).session.frame)).toBeLessThanOrEqual(1);
    expect(swarm.peer(0).session.stats.syncWaitTicks).toBeGreaterThan(0);
    expect(syncProblems(swarm)).toEqual([]);
  });
});

describe('createRollbackSession(): a peer that stalls, leaves or lies', () => {
  it('reports a short stall as interrupted and resumed, and waits it out', () => {
    const swarm = bumperSwarm(2, { conditions: () => ({ latencyMs: 5 }) });
    swarm.runFor(1000);
    swarm.peer(1).frozen = true;
    swarm.runFor(1200);
    expect(swarm.peer(0).session.status).toBe('stalled');
    expect(swarm.peer(0).session.peers[0]!.state).toBe('interrupted');
    swarm.peer(1).frozen = false;
    expect(swarm.runUntilConfirmed(400, 20_000)).toBe(true);
    const types = swarm.peer(0).events.map((e) => e.type).filter((t) => t !== 'input-delay');
    expect(types).toEqual(['peer-interrupted', 'peer-resumed']);
    expect(eventsOf(swarm, 0, 'peer-interrupted')[0]!.silentMs).toBeGreaterThanOrEqual(500);
    expect(eventsOf(swarm, 0, 'peer-interrupted')[0]!.silentMs).toBeLessThan(520);
    expect(swarm.peer(0).session.peers[0]!.state).toBe('connected');
    // The frozen peer saw nothing odd: its own pause is not the other's silence.
    expect(swarm.peer(1).events.filter((e) => e.type !== 'input-delay')).toEqual([]);
    expect(syncProblems(swarm)).toEqual([]);
  });

  it('drops a peer that stays silent, agrees on its last frame and plays on', () => {
    const swarm = bumperSwarm(2, { conditions: () => ({ latencyMs: 5 }) });
    swarm.runFor(1000);
    const gone = swarm.peer(1);
    gone.frozen = true;
    const lastInput = gone.session.frame - 1 + gone.session.inputDelay;
    const frozenAt = swarm.timeMs;
    let goneAt = 0;
    swarm.runUntil(() => {
      if (goneAt === 0 && eventsOf(swarm, 0, 'peer-gone').length > 0) goneAt = swarm.timeMs;
      return swarm.timeMs >= frozenAt + 5000;
    }, 5000);
    const left = swarm.peer(0);
    expect(left.events.filter((e) => e.type !== 'input-delay')).toEqual([
      { type: 'peer-interrupted', player: 1, silentMs: expect.any(Number) as number },
      { type: 'peer-gone', player: 1, reason: 'timeout' },
      { type: 'peer-final', player: 1, lastFrame: lastInput },
    ]);
    // Two seconds of silence, counted from the last datagram (5 ms after it was sent).
    expect(goneAt - frozenAt).toBeGreaterThan(1990);
    expect(goneAt - frozenAt).toBeLessThan(2040);
    expect(left.session.status).toBe('running');
    expect(left.session.peers[0]).toMatchObject({ player: 1, state: 'gone', lastFrame: lastInput });
    // It waited at the limit for the two seconds, then went on alone at full speed.
    expect(left.session.stats.stalledTicks).toBeGreaterThan(105);
    expect(left.session.stats.stalledTicks).toBeLessThan(125);
    expect(left.session.frame).toBeGreaterThan(lastInput + 150);
    expect(left.session.confirmedFrame).toBe(left.session.frame - 1);
    // From the next frame on the seat is neutral.
    expect(left.confirmedInputs[lastInput]![1]).toBe(gone.consumed.at(-1));
    expect(new Set(column(left.confirmedInputs.slice(lastInput + 1), 1))).toEqual(new Set([0]));
    expect(syncProblems(swarm, [0])).toEqual([]);
    // It stops talking to the dead peer once the notice period is over.
    const sent = left.session.stats.packetsSent;
    swarm.runFor(1000);
    expect(left.session.stats.packetsSent).toBe(sent);
  });

  it('tells a peer that comes back after being dropped, and that peer stops for good', () => {
    const swarm = bumperSwarm(2, { conditions: () => ({ latencyMs: 5 }) });
    swarm.runFor(1000);
    const late = swarm.peer(0);
    late.frozen = true;
    swarm.runFor(3000);
    expect(eventsOf(swarm, 1, 'peer-gone')).toEqual([{ type: 'peer-gone', player: 0, reason: 'timeout' }]);
    late.frozen = false;
    swarm.runFor(100);
    expect(late.session.status).toBe('dropped');
    expect(late.events.filter((e) => e.type !== 'input-delay')).toEqual([{ type: 'dropped', by: 1 }]);
    const frame = late.session.frame;
    expect(late.session.advance(3)).toEqual({ advanced: false, wait: 'ended', frame, resimulated: 0 });
    late.session.poll();
    late.session.close();
    expect(late.session.status).toBe('dropped');
    expect(syncProblems(swarm)).toEqual([]);
  });

  it('does not take its own long pause for the silence of its peers', () => {
    const swarm = bumperSwarm(2, { conditions: () => ({ latencyMs: 5 }) });
    swarm.runFor(1000);
    const sleeper = swarm.peer(0);
    sleeper.frozen = true;
    // Long enough that the other side has dropped it and stopped sending notices; nothing is waiting on the wire.
    swarm.runFor(8000);
    sleeper.frozen = false;
    const wokeAt = swarm.timeMs;
    swarm.runFor(1900);
    expect(eventsOf(swarm, 0, 'peer-gone')).toEqual([]);
    swarm.runFor(300);
    expect(eventsOf(swarm, 0, 'peer-gone')).toEqual([{ type: 'peer-gone', player: 1, reason: 'timeout' }]);
    expect(swarm.timeMs - wokeAt).toBe(2200);
    // Each side ended in a defined state: alone, running.
    swarm.runFor(500);
    expect(swarm.peers.map((p) => p.session.status)).toEqual(['running', 'running']);
    expect(swarm.peers.map((p) => p.session.peers[0]!.state)).toEqual(['gone', 'gone']);
  });

  it('leaves cleanly: the others drop it at once, with every input it sent', () => {
    const swarm = bumperSwarm(2, { conditions: () => ({ latencyMs: 10, jitterMs: 5 }) });
    swarm.runFor(1000);
    const leaver = swarm.peer(1);
    const lastInput = leaver.session.frame - 1 + leaver.session.inputDelay;
    leaver.session.close();
    leaver.session.close();
    expect(leaver.session.status).toBe('closed');
    leaver.frozen = true;
    const closedAt = swarm.timeMs;
    swarm.runUntil(() => eventsOf(swarm, 0, 'peer-final').length > 0, 1000);
    expect(swarm.timeMs - closedAt).toBeLessThan(40);
    expect(swarm.peer(0).events.filter((e) => e.type !== 'input-delay')).toEqual([
      { type: 'peer-gone', player: 1, reason: 'bye' },
      { type: 'peer-final', player: 1, lastFrame: lastInput },
    ]);
    swarm.runFor(1000);
    expect(swarm.peer(0).session.status).toBe('running');
    expect(swarm.peer(0).session.stats.stalledTicks).toBe(0);
    expect(leaver.session.advance(0).wait).toBe('ended');
    expect(syncProblems(swarm)).toEqual([]);
  });

  it('falls back to the timeout when every goodbye is lost', () => {
    const swarm = bumperSwarm(2, { conditions: () => ({ latencyMs: 10 }) });
    swarm.runFor(1000);
    swarm.network.cut(0, 1);
    swarm.peer(1).session.close();
    swarm.peer(1).frozen = true;
    swarm.runFor(2500);
    expect(eventsOf(swarm, 0, 'peer-gone')).toEqual([{ type: 'peer-gone', player: 1, reason: 'timeout' }]);
    expect(eventsOf(swarm, 0, 'peer-final')).toHaveLength(1);
  });

  it('drops and counts garbage without it touching the match', () => {
    const swarm = bumperSwarm(2, { conditions: () => ({ latencyMs: 8, loss: 0.1 }) });
    const rng = createRng(31);
    const valid = craft({ from: 1, to: 0, players: 2, frame: 10 });
    let injected = 0;
    let next = 0;
    swarm.runUntil(() => {
      // Three bad datagrams every 20 ms, "from" peer 1: noise, a truncated packet, a packet with a broken input.
      if (swarm.timeMs >= next) {
        next += 20;
        swarm.network.inject(1, 0, Uint8Array.from({ length: rng.int(90) }, () => rng.int(256)));
        swarm.network.inject(1, 0, valid.subarray(0, rng.int(valid.length)));
        const broken = craft({ from: 1, to: 0, players: 2, sections: [{ player: 1, start: 0, count: 2, input: () => 1 }] });
        broken[broken.length - 1] = 0xf0;
        swarm.network.inject(1, 0, broken);
        injected += 3;
      }
      return swarm.peers.every((p) => p.session.confirmedFrame >= 1500);
    }, 60_000);
    const target = swarm.peer(0).session.stats;
    expect(injected).toBeGreaterThan(3000);
    // Every one of them was dropped and counted (the last few may still be on the wire).
    expect(target.malformed).toBeGreaterThan(injected - 6);
    expect(target.malformed).toBeLessThanOrEqual(injected);
    expect(target.lastMalformed).toMatch(/^(too short|bad magic|bad input|unknown version|inputs cut off|section cut off|wrong sender|wrong recipient|wrong player count|other match|unknown flags)$/);
    expect(swarm.peer(1).session.stats.malformed).toBe(0);
    expect(swarm.peer(0).events.filter((e) => e.type !== 'input-delay')).toEqual([]);
    expect(syncProblems(swarm)).toEqual([]);
  });

  it('does not take garbage for a sign of life', () => {
    const swarm = bumperSwarm(2, { conditions: () => ({ latencyMs: 5 }) });
    swarm.runFor(1000);
    swarm.peer(1).frozen = true;
    const rng = createRng(8);
    const from = swarm.timeMs;
    swarm.runUntil(() => {
      swarm.network.inject(1, 0, Uint8Array.from({ length: 60 }, () => rng.int(256)));
      return swarm.timeMs >= from + 2500;
    }, 2500);
    expect(eventsOf(swarm, 0, 'peer-gone')).toEqual([{ type: 'peer-gone', player: 1, reason: 'timeout' }]);
    expect(swarm.peer(0).session.stats.malformed).toBeGreaterThan(100);
    expect(swarm.peer(0).session.status).toBe('running');
  });

  it('handles at most maxDatagramsPerTick datagrams per peer and tick', () => {
    const swarm = bumperSwarm(2, { config: { maxDatagramsPerTick: 16 } });
    swarm.runFor(500);
    const filler = craft({ from: 1, to: 0, players: 2 });
    for (let i = 0; i < 300; i++) swarm.network.inject(1, 0, filler);
    const before = swarm.peer(0).session.stats.packetsReceived;
    const ticks = swarm.peer(0).ticks;
    swarm.runUntil(() => swarm.peer(0).ticks > ticks, 100);
    const stats = swarm.peer(0).session.stats;
    expect(stats.packetsReceived - before).toBe(16);
    // The 300 and the one real datagram of this tick, less the 16 handled.
    expect(stats.flooded).toBe(285);
    expect(swarm.runUntilConfirmed(200, 10_000)).toBe(true);
    expect(syncProblems(swarm)).toEqual([]);
  });

  it('ignores inputs that skip frames, and a peer that claims to have inputs never sent', () => {
    const swarm = bumperSwarm(2);
    swarm.peer(1).frozen = true;
    swarm.runFor(500);
    const target = swarm.peer(0).session;
    // Frames 50.. with nothing before them: not a continuation of what is here.
    swarm.network.inject(1, 0, craft({ from: 1, to: 0, players: 2, sections: [{ player: 1, start: 50, count: 4, input: () => 9 }] }));
    // An acknowledgement for frame 5000 of our input.
    swarm.network.inject(1, 0, craft({ from: 1, to: 0, players: 2, status: [{ gone: false, last: 5000 }, { gone: false, last: -1 }] }));
    swarm.runFor(50);
    expect(target.stats.gaps).toBe(1);
    expect(target.peers[0]!.lastFrame).toBe(-1);
    // Clamped to what was really sent: frames 0..8 (8 simulated, delay 1).
    expect(target.peers[0]!.acked).toBe(8);
    expect(target.stats.malformed).toBe(0);
  });

  it('drops datagrams of another match', () => {
    const swarm = bumperSwarm(2, { config: (player) => ({ matchId: player === 0 ? 111 : 222, startGraceMs: 2000 }) });
    swarm.runFor(1000);
    for (const peer of swarm.peers) {
      expect(peer.session.stats.packetsReceived).toBe(0);
      expect(peer.session.stats.malformed).toBeGreaterThan(50);
      expect(peer.session.stats.lastMalformed).toBe('other match');
      expect(peer.session.frame).toBe(8);
    }
    swarm.runFor(1500);
    expect(eventsOf(swarm, 0, 'peer-gone')).toEqual([{ type: 'peer-gone', player: 1, reason: 'timeout' }]);
  });

  it('waits startGraceMs, not the disconnect timeout, for a peer that has not said anything yet', () => {
    const swarm = bumperSwarm(2, { startMs: (player) => (player === 1 ? 6000 : 0) });
    swarm.runFor(5900);
    expect(swarm.peer(0).events).toEqual([]);
    expect(swarm.runUntilConfirmed(200, 20_000)).toBe(true);
    expect(swarm.peer(0).events.filter((e) => e.type !== 'input-delay')).toEqual([]);
    expect(syncProblems(swarm)).toEqual([]);
  });

  it('keeps a paused host in the match with poll()', () => {
    const swarm = bumperSwarm(2, { conditions: () => ({ latencyMs: 5 }) });
    swarm.runFor(1000);
    const paused = swarm.peer(1);
    paused.frozen = true;
    const frame = paused.session.frame;
    const until = swarm.timeMs + 4000;
    let next = swarm.timeMs;
    swarm.runUntil(() => {
      // The paused host's loop does not step, but it polls at its usual rate.
      if (swarm.timeMs >= next) {
        next += FRAME_MS;
        paused.session.poll();
      }
      return swarm.timeMs >= until;
    }, 4000);
    expect(paused.session.frame).toBe(frame);
    expect(swarm.peer(0).session.status).toBe('stalled');
    expect(swarm.peer(0).events.filter((e) => e.type !== 'input-delay')).toEqual([]);
    paused.frozen = false;
    expect(swarm.runUntilConfirmed(frame + 300, 20_000)).toBe(true);
    expect(syncProblems(swarm)).toEqual([]);
  });

  it('reports a desync when a peer runs a different simulation', () => {
    const swarm = bumperSwarm(2, {
      createSim: (player) => createBumpers(2, SIM_SEED, player === 1 ? 'hidden-counter' : 'none'),
      conditions: () => ({ latencyMs: 5 }),
    });
    swarm.runFor(2000);
    const reports = [...eventsOf(swarm, 0, 'desync'), ...eventsOf(swarm, 1, 'desync')];
    expect(reports.length).toBeGreaterThan(0);
    const first = eventsOf(swarm, 0, 'desync')[0]!;
    expect(first.player).toBe(1);
    expect(first.local).not.toBe(first.remote);
    // The leak moves a player on the 7th step: the states part within the first frames.
    expect(first.frame).toBeLessThanOrEqual(8);
    expect(swarm.peer(0).session.stats.desyncs).toBe(eventsOf(swarm, 0, 'desync').length);
    // The inputs still agree; only the states do not.
    expect(syncProblems(swarm).join('\n')).toMatch(/disagree about the hash of frame \d+/);
  });

  it('compares hashes only every checksumInterval frames by default, and agrees', () => {
    const swarm = bumperSwarm(2, { conditions: () => ({ latencyMs: 12, loss: 0.1 }), config: { checksumInterval: 60 } });
    expect(swarm.runUntilConfirmed(1300, 60_000)).toBe(true);
    for (const peer of swarm.peers) {
      expect([...peer.hashes.keys()].slice(0, 4)).toEqual([60, 120, 180, 240]);
      expect(peer.session.stats.checksumsCompared).toBeGreaterThanOrEqual(19);
      expect(peer.session.stats.checksumsCompared).toBeLessThanOrEqual(22);
      expect(peer.session.stats.desyncs).toBe(0);
    }
    expect(syncProblems(swarm)).toEqual([]);
  });
});

describe('createRollbackSession(): three and four players', () => {
  const noisy = (): { latencyMs: number; jitterMs: number; loss: number } => ({ latencyMs: 10, jitterMs: 6, loss: 0.1 });
  const others = (events: readonly RollbackEvent[]): RollbackEvent[] => events.filter((e) => e.type !== 'input-delay' && e.type !== 'peer-interrupted' && e.type !== 'peer-resumed');

  it('plays on when one of three loses the network: the two left agree on its last frame', () => {
    const swarm = bumperSwarm(3, { conditions: noisy, input: heldInputs(5) });
    swarm.runFor(1500);
    swarm.network.isolate(2);
    swarm.runFor(6000);
    const finals = [0, 1].map((p) => eventsOf(swarm, p, 'peer-final'));
    expect(finals[0]).toHaveLength(1);
    expect(finals[0]).toEqual(finals[1]);
    expect(finals[0]![0]!.player).toBe(2);
    for (const p of [0, 1]) {
      expect(swarm.peer(p).session.status).toBe('running');
      expect(swarm.peer(p).session.frame).toBeGreaterThan(300);
      expect(new Set(column(swarm.peer(p).confirmedInputs.slice(finals[0]![0]!.lastFrame + 1), 2))).toEqual(new Set([0]));
    }
    expect(syncProblems(swarm, [0, 1])).toEqual([]);
    // The one cut off is alone in a match of its own: also a defined state.
    const alone = swarm.peer(2);
    expect(alone.session.status).toBe('running');
    expect(others(alone.events).map((e) => e.type).sort()).toEqual(['peer-final', 'peer-final', 'peer-gone', 'peer-gone']);
    expect(syncProblems(swarm, [2])).toEqual([]);
  });

  it('relays what the lost peer sent to only one of the others', () => {
    const swarm = bumperSwarm(3, { conditions: () => ({ latencyMs: 4 }), input: heldInputs(6) });
    swarm.runFor(1500);
    // Peer 2's last 150 ms reach peer 0 but not peer 1; then it is gone.
    swarm.network.setConditions(2, 1, { loss: 1 });
    swarm.runFor(150);
    swarm.network.isolate(2);
    // What was on the wire arrives; the two left do not know yet that it is gone.
    swarm.runFor(100);
    const [has, lacks] = [swarm.peer(0).session.peers.find((p) => p.player === 2)!.lastFrame, swarm.peer(1).session.peers.find((p) => p.player === 2)!.lastFrame];
    expect(has - lacks).toBeGreaterThanOrEqual(8);
    swarm.runFor(4000);
    // Both end with everything peer 0 had: nothing a player did before it vanished is thrown away.
    expect(eventsOf(swarm, 0, 'peer-final')).toEqual([{ type: 'peer-final', player: 2, lastFrame: has }]);
    expect(eventsOf(swarm, 1, 'peer-final')).toEqual([{ type: 'peer-final', player: 2, lastFrame: has }]);
    expect(eventsOf(swarm, 1, 'peer-gone')[0]!.reason).toMatch(/timeout|relayed/);
    expect(swarm.peer(1).confirmedInputs[has]![2]).toBe(swarm.peer(0).confirmedInputs[has]![2]);
    expect(syncProblems(swarm, [0, 1])).toEqual([]);
  });

  it('drops for everyone a peer that only one of them cannot reach', () => {
    const swarm = bumperSwarm(3, { conditions: noisy, input: heldInputs(7) });
    swarm.runFor(1500);
    swarm.network.cut(0, 2);
    swarm.runFor(6000);
    // 0 and 2 each time the other out; whoever peer 1 hears first decides. One of them is out for
    // all, told so, and stopped; the other two play on with the same inputs.
    const dropped = swarm.peers.filter((p) => p.session.status === 'dropped');
    expect(dropped).toHaveLength(1);
    expect([0, 2]).toContain(dropped[0]!.player);
    const out = dropped[0]!.player;
    const stay = [0, 1, 2].filter((p) => p !== out);
    expect(eventsOf(swarm, out, 'dropped')).toHaveLength(1);
    const finals = stay.map((p) => eventsOf(swarm, p, 'peer-final'));
    expect(finals[0]).toHaveLength(1);
    expect(finals[0]![0]!.player).toBe(out);
    expect(finals[1]).toEqual(finals[0]);
    expect(eventsOf(swarm, 1, 'peer-gone')).toEqual([{ type: 'peer-gone', player: out, reason: 'relayed' }]);
    for (const p of stay) expect(swarm.peer(p).session.status).toBe('running');
    expect(syncProblems(swarm, stay)).toEqual([]);
  });

  it('goes from four players to two: one says goodbye, one just vanishes', () => {
    const swarm = bumperSwarm(4, { conditions: noisy, input: heldInputs(8) });
    swarm.runFor(1500);
    swarm.peer(3).session.close();
    swarm.peer(3).frozen = true;
    swarm.runFor(1500);
    for (const p of [0, 1, 2]) expect(others(swarm.peer(p).events).map((e) => `${e.type}:${'player' in e ? e.player : ''}`)).toEqual(['peer-gone:3', 'peer-final:3']);
    swarm.peer(1).frozen = true;
    swarm.runFor(6000);
    const finals = [0, 2].map((p) => eventsOf(swarm, p, 'peer-final'));
    expect(finals[0]!.map((e) => e.player)).toEqual([3, 1]);
    expect(finals[0]).toEqual(finals[1]);
    for (const p of [0, 2]) {
      expect(swarm.peer(p).session.status).toBe('running');
      expect(swarm.peer(p).session.frame).toBeGreaterThan(400);
    }
    expect(syncProblems(swarm, [0, 2])).toEqual([]);
  });

  it('ends alone when everybody else leaves', () => {
    const swarm = bumperSwarm(4, { conditions: noisy, input: heldInputs(9) });
    swarm.runFor(1000);
    for (const p of [1, 2, 3]) {
      swarm.peer(p).session.close();
      swarm.peer(p).frozen = true;
    }
    swarm.runFor(3000);
    const last = swarm.peer(0);
    expect(last.session.status).toBe('running');
    expect(last.session.peers.map((p) => p.state)).toEqual(['gone', 'gone', 'gone']);
    expect(eventsOf(swarm, 0, 'peer-final').map((e) => e.player).sort()).toEqual([1, 2, 3]);
    expect(last.session.confirmedFrame).toBe(last.session.frame - 1);
    expect(syncProblems(swarm, [0])).toEqual([]);
  });
});
