/**
 * Wake Riders over the rollback core: simulated players on the in-memory network, with a different
 * latency on every link, loss, jitter and 90 ms stalls. Every peer must confirm the same inputs and
 * the same state hash for every frame, those hashes must be what a straight run of the confirmed
 * inputs gives, and the match must really be played to its end.
 *
 * (The real LAN hookup comes with the net stream; this is the same session and the same wire format
 * over a simulated link.)
 */

import { describe, expect, it } from 'vitest';

import { createRng, type GameEvent, type GameOpts, type GameResultEvent } from '../../engine/contracts/index.js';
import { compareSwarm, createSwarm, gameSim, replayConfirmed, type GameSim, type GameSnapshot, type LinkConditions, type Swarm } from '../../engine/rollback/index.js';
import { decide } from './bot.js';
import { wakeRiders } from './engine.js';
import { masherKeys } from './golden.js';
import { IN_GO, type WakeInput } from './module-input.js';
import { PHASE_MATCH_END, type WakeState } from './module-state.js';
import { seatsOf, wakeOpts } from './testing.js';

type WakeSwarm = Swarm<WakeInput, GameEvent, GameSnapshot>;

/** A different path for every pair and direction: 3 to 27 ms, 10% loss, a 90 ms stall every 1.5 to 2.1 s. */
function rough(from: number, to: number): LinkConditions {
  return {
    latencyMs: [3, 11, 19, 27][(from + 2 * to) % 4]!,
    jitterMs: 4,
    loss: 0.1,
    spike: { everyMs: 1500 + 100 * (from + to), forMs: 90, offsetMs: 200 * from + 70 * to },
  };
}

/** Worse: 35 to 70 ms each way, 20% loss, duplicates, longer stalls. */
function bad(from: number, to: number): LinkConditions {
  return {
    latencyMs: from < to ? 35 : 70,
    jitterMs: 12,
    loss: 0.2,
    duplicate: 0.05,
    spike: { everyMs: 1100, forMs: 90, offsetMs: 300 * from },
  };
}

interface Table {
  readonly swarm: WakeSwarm;
  readonly sims: ReadonlyMap<number, GameSim<WakeState, WakeInput>>;
  readonly opts: GameOpts;
  readonly seed: number;
}

/**
 * A match with a peer in every seat. Seats listed in `pilots` are steered by a bot that looks at
 * its own peer's (predicted) pond, as a person looks at their screen, and steers early by the
 * session's input delay, as a person learns to; the others mash keys. Every player also confirms
 * cards now and then, so rounds and rematches move on.
 */
function table(seats: number, options: Record<string, string | number | boolean>, seed: number, conditions: (from: number, to: number) => LinkConditions, pilots: readonly number[]): Table {
  const opts = wakeOpts(seatsOf(seats), options, 'lan');
  const sims = new Map<number, GameSim<WakeState, WakeInput>>();
  const mash = Array.from({ length: seats }, (_, p) => masherKeys(seed * 10 + p));
  const rngs = Array.from({ length: seats }, (_, p) => createRng(seed * 100 + p));
  const swarm: WakeSwarm = createSwarm<WakeInput, GameEvent, GameSnapshot>({
    players: seats,
    createSim(player) {
      const sim = gameSim({ game: wakeRiders, seed, opts });
      sims.set(player, sim);
      return sim;
    },
    codec: wakeRiders.codec!,
    input(player, tick) {
      const confirm = tick % 131 === 17 * player ? IN_GO : 0;
      if (!pilots.includes(player)) return mash[player]!(tick + 40) | confirm;
      // What the pond will look like when this input takes effect, if everyone rides on.
      let state = sims.get(player)!.state;
      const delay = swarm.peer(player).session.inputDelay;
      if (delay > 0) {
        state = wakeRiders.restore!(wakeRiders.snapshot!(state));
        for (let k = 0; k < delay; k++) {
          wakeRiders.step(state, [], 0);
          wakeRiders.events!.drain(state);
        }
      }
      return decide(state, player, player % 2 === 0 ? 2 : 1, rngs[player]!) | confirm;
    },
    seed,
    conditions,
    config: { checksumInterval: 1 },
    immediateKey: (event) => (event.type === 'cue' ? event.cue : null),
  });
  return { swarm, sims, opts, seed };
}

/** The confirmed match results a peer delivered, in order. */
function results(t: Table, player: number): GameResultEvent[] {
  return t.swarm
    .peer(player)
    .effects.filter((e) => e.confirmed)
    .flatMap((e) => (e.event.type === 'result' ? [e.event] : []));
}

/** Every event of a straight run of the inputs a peer confirmed, as `frame:json`, cues and the rest apart. */
function reference(t: Table, frames: number): { cues: string[]; others: string[]; state: WakeState } {
  const sim = gameSim({ game: wakeRiders, seed: t.seed, opts: t.opts });
  const inputs = t.swarm.peers[0]!.confirmedInputs;
  const cues: string[] = [];
  const others: string[] = [];
  for (let frame = 0; frame < frames; frame++) {
    for (const event of sim.step(inputs[frame]!, frame) ?? []) (event.type === 'cue' ? cues : others).push(`${frame}:${JSON.stringify(event)}`);
  }
  return { cues, others, state: sim.state };
}

function expectInSync(t: Table, frames: number): void {
  const report = compareSwarm(t.swarm);
  expect(report.mismatch).toBeUndefined();
  expect(report.ok).toBe(true);
  expect(report.framesCompared).toBeGreaterThanOrEqual(frames);
  // A hash for every confirmed frame (checksumInterval 1), agreed on by the peers that reported it.
  expect(report.hashesCompared).toBeGreaterThanOrEqual(frames);
  for (const peer of t.swarm.peers) {
    // The ground truth: no rollback at all, straight through the inputs this peer confirmed.
    expect(replayConfirmed(gameSim({ game: wakeRiders, seed: t.seed, opts: t.opts }), peer), `peer ${peer.player}`).toBeUndefined();
    expect(peer.hashes.size, `peer ${peer.player}`).toBeGreaterThanOrEqual(frames);
    const stats = peer.session.stats;
    expect(stats.desyncs).toBe(0);
    expect(stats.malformed).toBe(0);
    expect(peer.session.status).not.toBe('dropped');
    // The network really was rough, and the game really was rolled back (a wrong guess of a rival's
    // keys is what rolls back, so riders that seldom turn roll back seldom).
    expect(stats.rollbacks).toBeGreaterThan(5);
    expect(stats.maxRollbackFrames).toBeGreaterThanOrEqual(2);
  }
  expect(Math.max(...t.swarm.peers.map((p) => p.session.stats.rollbacks))).toBeGreaterThan(20);
}

describe('versus over the simulated network', () => {
  it('four players with different latencies, loss and 90 ms stalls finish a match in sync', () => {
    const t = table(4, { rounds: 3 }, 7, rough, [0, 1, 2]);
    const done = (): boolean => t.swarm.peers.every((p) => results(t, p.player).length >= 1);
    expect(t.swarm.runUntil(done, 600_000)).toBe(true);
    // And a little further: into whatever comes after the match.
    const frames = Math.min(...t.swarm.peers.map((p) => p.confirmedInputs.length));
    expect(t.swarm.runUntilConfirmed(frames + 300, 60_000)).toBe(true);
    const total = frames + 300;
    expectInSync(t, total);

    // The match was played: rounds, wipeouts, a winner with two rounds, the same on every peer.
    const first = results(t, 0)[0]!;
    expect(first.outcome).toBe('win');
    expect(first.scores).toHaveLength(4);
    expect(first.scores![first.winner!]).toBe(3);
    // A real match: minutes of play, not four wipeouts at the first corner.
    expect(frames).toBeGreaterThan(3000);
    for (const peer of t.swarm.peers) expect(results(t, peer.player)[0]).toEqual(first);

    // Events: everything of the confirmed timeline once, in order; every cue of it heard, none twice.
    const ref = reference(t, total);
    expect(ref.others.filter((e) => e.includes('"type":"result"')).length).toBeGreaterThanOrEqual(1);
    expect(ref.cues.filter((e) => e.includes('wake-riders/wipeout')).length).toBeGreaterThanOrEqual(6);
    expect(ref.cues.filter((e) => e.includes('wake-riders/go')).length).toBeGreaterThanOrEqual(2);
    for (const peer of t.swarm.peers) {
      const confirmed = peer.effects.filter((e) => e.confirmed && e.frame < total).map((e) => `${e.frame}:${JSON.stringify(e.event)}`);
      expect(confirmed).toEqual(ref.others);
      // Cues are heard on prediction. Two of a kind in one frame are two sounds (two riders thrown
      // at once), so count them: every cue of the confirmed timeline was heard, and what else was
      // heard is the price of predicting, counted by the session and a small share.
      const heard = new Map<string, number>();
      let heardTotal = 0;
      for (const e of peer.effects) {
        if (e.confirmed || e.event.type !== 'cue' || e.frame >= total) continue;
        const key = `${e.frame}:${e.event.cue}`;
        heard.set(key, (heard.get(key) ?? 0) + 1);
        heardTotal++;
      }
      const wanted = new Map<string, number>();
      for (const c of ref.cues) {
        const at = c.indexOf(':');
        const key = `${c.slice(0, at)}:${(JSON.parse(c.slice(at + 1)) as { cue: string }).cue}`;
        wanted.set(key, (wanted.get(key) ?? 0) + 1);
      }
      expect([...wanted].filter(([key, n]) => (heard.get(key) ?? 0) < n)).toEqual([]);
      // On this network a rival's last-moment turn often arrives after the guess that it rode on
      // into a wake: a wipeout heard that never was. Counted by the session, and bounded here.
      const ghosts = heardTotal - ref.cues.length;
      expect(ghosts).toBeGreaterThanOrEqual(0);
      expect(ghosts).toBeLessThanOrEqual(peer.session.stats.ghostEffects);
      expect(ghosts).toBeLessThan(ref.cues.length * 0.1);
    }
  }, 240_000);

  it('on a link like a real LAN (2 to 5 ms, nothing lost) nobody hears a wipeout that never was', () => {
    const lan = (from: number, to: number): LinkConditions => ({ latencyMs: 2 + ((from + to) % 4), jitterMs: 1, loss: 0 });
    const t = table(4, { rounds: 2 }, 21, lan, [0, 1, 2, 3]);
    expect(t.swarm.runUntilConfirmed(3600, 120_000)).toBe(true);
    const report = compareSwarm(t.swarm);
    expect(report.ok).toBe(true);
    expect(report.hashesCompared).toBeGreaterThanOrEqual(3600);
    for (const peer of t.swarm.peers) {
      expect(replayConfirmed(gameSim({ game: wakeRiders, seed: t.seed, opts: t.opts }), peer)).toBeUndefined();
      expect(peer.session.stats.desyncs).toBe(0);
      // Inputs arrive before their frame is simulated: nothing to guess, nothing to take back.
      expect(peer.session.stats.ghostEffects).toBe(0);
      expect(peer.session.stats.maxRollbackFrames).toBeLessThanOrEqual(1);
    }
  }, 240_000);

  it('the confirmed state of every peer is the same match, card for card', () => {
    const t = table(4, { rounds: 2, pond: 'stones' }, 3, rough, [0, 1, 2, 3]);
    expect(t.swarm.runUntilConfirmed(2400, 120_000)).toBe(true);
    expectInSync(t, 2400);
    // Peers predict ahead by different amounts; their newest states may differ, their confirmed past may not.
    const frames = t.swarm.peers.map((p) => p.session.frame);
    expect(Math.max(...frames) - Math.min(...frames)).toBeLessThan(30);
  }, 240_000);

  it('two players and two computer riders stay in sync on a bad link: 35 and 70 ms, 20% loss, duplicates', () => {
    const t = table(2, { riders: 4, rounds: 2 }, 11, bad, [0]);
    expect(t.sims.size).toBe(2);
    expect(t.sims.get(0)!.state.riders).toBe(4);
    const done = (): boolean => t.swarm.peers.every((p) => results(t, p.player).length >= 1);
    expect(t.swarm.runUntil(done, 600_000)).toBe(true);
    const frames = Math.min(...t.swarm.peers.map((p) => p.confirmedInputs.length));
    expectInSync(t, frames);
    expect(results(t, 1)[0]).toEqual(results(t, 0)[0]);
    // The riders beyond the seats rode: they are in the scores.
    expect(results(t, 0)[0]!.scores).toHaveLength(4);
  }, 240_000);

  it('three players: a match can be played again, and peers agree on the second one too', () => {
    const t = table(3, { rounds: 2, pond: 'puddle' }, 5, rough, [0, 1]);
    const done = (): boolean => t.swarm.peers.every((p) => results(t, p.player).length >= 2);
    expect(t.swarm.runUntil(done, 900_000)).toBe(true);
    const frames = Math.min(...t.swarm.peers.map((p) => p.confirmedInputs.length));
    expectInSync(t, frames);
    for (const peer of t.swarm.peers) expect(results(t, peer.player)).toEqual(results(t, 0));
    const ref = reference(t, frames);
    expect(ref.state.matches).toBeGreaterThanOrEqual(2);
    // No setup card on the LAN: after a match it is Play again or nothing.
    expect([PHASE_MATCH_END, 1, 2, 3]).toContain(ref.state.phase);
  }, 240_000);

  it('is the same run every time: the harness, the session and the game are deterministic', () => {
    const summary = (): unknown => {
      const t = table(3, { rounds: 2 }, 9, rough, [0]);
      t.swarm.runUntilConfirmed(900, 60_000);
      return t.swarm.peers.map((p) => [p.session.frame, p.session.stats.rollbacks, p.session.stats.resimulatedFrames, p.hashes.get(800)]);
    };
    expect(summary()).toEqual(summary());
  }, 120_000);
});
