// Realtime gate G2 (and the rollback share of G5): four simulated players on links of different
// latency, 10% loss, jitter and 90 ms stalls stay in sync for a whole match; the sync-test passes for
// 10,000 frames; and what a rollback costs per frame is measured.
//
//   npx tsx scripts/gate/realtime-g2.mts      -> $SUDOCADE_GATE_OUT/realtime-g2.json   (exit 1 when a check fails)
//
// Pure simulation: no pty, no network, no files but the result. Wall clock is read only here, to time
// the work; the simulations use their own clocks.
import { createRng, type GameEvent } from '../../src/engine/contracts/index.js';
import { compareSwarm, createSwarm, gameSim, replayConfirmed, ROLLBACK_DEFAULTS, syncTestGame, type GameSnapshot, type LinkConditions } from '../../src/engine/rollback/index.js';
import { bumperSwarm, heldInputs, syncProblems } from '../../src/engine/rollback/testing/scripts.js';
import { wakeRiders } from '../../src/games/wake-riders/engine.js';
import { masherKeys } from '../../src/games/wake-riders/golden.js';
import { decide } from '../../src/games/wake-riders/bot.js';
import { IN_GO, type WakeInput } from '../../src/games/wake-riders/module-input.js';
import { seatsOf, wakeOpts } from '../../src/games/wake-riders/testing.js';
import { log, writeResult } from './lib.mts';

const P = ROLLBACK_DEFAULTS.maxPrediction;
const rough = (from: number, to: number): LinkConditions => ({
  latencyMs: [3, 11, 19, 27][(from + 2 * to) % 4]!,
  jitterMs: 4,
  loss: 0.1,
  spike: { everyMs: 1500 + 100 * (from + to), forMs: 90, offsetMs: 200 * from + 70 * to },
});

const checks: { name: string; ok: boolean; detail: unknown }[] = [];
const check = (name: string, ok: boolean, detail: unknown): void => {
  checks.push({ name, ok, detail });
  log(ok ? 'PASS' : 'FAIL', name, JSON.stringify(detail));
};
const ms = (): number => performance.now();

// 1. The sync-test: every frame rolled back 7 frames and re-simulated, 10,000 frames of Wake Riders.
{
  const t0 = ms();
  const problems = syncTestGame({ game: wakeRiders, seed: 0x5eed, frames: 10_000, opts: wakeOpts(seatsOf(0, 2, 'hard'), { setup: false, riders: 4, rounds: 2 }), distance: 7 });
  check('sync-test, 10,000 frames, distance 7 (four riders, whole matches)', problems.length === 0, { problems: problems.slice(0, 3), ms: Math.round(ms() - t0) });
  const mash = masherKeys(11);
  const t1 = ms();
  const p2 = syncTestGame({ game: wakeRiders, seed: 9, frames: 10_000, opts: wakeOpts(seatsOf(1, 1, 'normal')), input: (player, frame) => (player === 0 ? mash(frame) : 0), distance: 7 });
  check('sync-test, 10,000 frames, a person at the keys through cards and rematches', p2.length === 0, { problems: p2.slice(0, 3), ms: Math.round(ms() - t1) });
}

// 2. The rollback core's own soak: four peers, rough links, 10,000 confirmed frames, a toy simulation.
{
  const swarm = bumperSwarm(4, { seed: 5, input: heldInputs(5), conditions: rough });
  const t0 = ms();
  const done = swarm.runUntilConfirmed(10_000, 340_000);
  const wall = ms() - t0;
  const report = compareSwarm(swarm);
  const stats = swarm.peers.map((p) => p.session.stats);
  check('soak, 4 peers, 10,000 frames, rough links', done && syncProblems(swarm).length === 0 && report.ok && report.hashesCompared >= 10_000, {
    framesCompared: report.framesCompared,
    hashesCompared: report.hashesCompared,
    rollbacks: stats.map((s) => s.rollbacks),
    maxRollbackFrames: Math.max(...stats.map((s) => s.maxRollbackFrames)),
    maxStepsPerTick: Math.max(...stats.map((s) => s.maxStepsPerTick)),
    desyncs: stats.reduce((n, s) => n + s.desyncs, 0),
    wallMsFor10kFramesAllPeers: Math.round(wall),
  });
  check('soak stays inside the bounds (prediction, rollback depth, steps per tick)', stats.every((s) => s.maxPredictedFrames <= P && s.maxRollbackFrames <= P && s.maxStepsPerTick <= P + 1), { maxPrediction: P });
}

// 3. Wake Riders itself: four players, rough links, a whole match, then the confirmed past of every peer
//    must be what a straight run of its inputs gives.
{
  const seats = 4;
  const seed = 7;
  const opts = wakeOpts(seatsOf(seats), { rounds: 3 }, 'lan');
  const sims = new Map<number, ReturnType<typeof gameSim<never, WakeInput>>>();
  const mash = Array.from({ length: seats }, (_, p) => masherKeys(seed * 10 + p));
  const rngs = Array.from({ length: seats }, (_, p) => createRng(seed * 100 + p));
  const swarm = createSwarm<WakeInput, GameEvent, GameSnapshot>({
    players: seats,
    createSim(player) {
      const sim = gameSim({ game: wakeRiders, seed, opts });
      sims.set(player, sim as never);
      return sim;
    },
    codec: wakeRiders.codec!,
    input(player, tick) {
      const confirm = tick % 131 === 17 * player ? IN_GO : 0;
      if (player === 3) return mash[player]!(tick + 40) | confirm;
      let state = (sims.get(player) as unknown as { state: Parameters<typeof decide>[0] }).state;
      const delay = swarm.peer(player).session.inputDelay;
      if (delay > 0) {
        state = wakeRiders.restore!(wakeRiders.snapshot!(state as never)) as never;
        for (let k = 0; k < delay; k++) {
          wakeRiders.step(state as never, [], 0);
          wakeRiders.events!.drain(state as never);
        }
      }
      return decide(state, player, player % 2 === 0 ? 2 : 1, rngs[player]!) | confirm;
    },
    seed,
    conditions: rough,
    config: { checksumInterval: 1 },
    immediateKey: (event) => (event.type === 'cue' ? event.cue : null),
  });
  const results = (p: number): number => swarm.peer(p).effects.filter((e) => e.confirmed && e.event.type === 'result').length;
  const t0 = ms();
  const ended = swarm.runUntil(() => swarm.peers.every((p) => results(p.player) >= 1), 600_000);
  const frames = Math.min(...swarm.peers.map((p) => p.confirmedInputs.length));
  const more = swarm.runUntilConfirmed(frames + 300, 60_000);
  const wall = ms() - t0;
  const report = compareSwarm(swarm);
  const replay = swarm.peers.map((p) => replayConfirmed(gameSim({ game: wakeRiders, seed, opts }), p));
  const stats = swarm.peers.map((p) => p.session.stats);
  check('Wake Riders, 4 players, rough links, a whole match in sync', ended && more && report.ok && report.hashesCompared >= frames && replay.every((r) => r === undefined) && stats.every((s) => s.desyncs === 0 && s.malformed === 0), {
    frames,
    hashesCompared: report.hashesCompared,
    rollbacks: stats.map((s) => s.rollbacks),
    resimulatedFrames: stats.map((s) => s.resimulatedFrames),
    maxRollbackFrames: Math.max(...stats.map((s) => s.maxRollbackFrames)),
    ghostEffects: stats.map((s) => s.ghostEffects),
    wallMs: Math.round(wall),
  });
  // G5: rollback work per frame. The swarm runs all four peers in one process, so a peer's share is a quarter.
  const steps = stats.reduce((n, s) => n + s.ticks, 0);
  const resim = stats.reduce((n, s) => n + s.resimulatedFrames, 0);
  const perPeerFrameMs = wall / (frames * seats);
  check('rollback work per frame: well inside the 16.7 ms step at 60 Hz (peer share, harness included)', perPeerFrameMs < 4, { msPerPeerFrame: +perPeerFrameMs.toFixed(3), resimulatedShare: +(resim / Math.max(1, steps)).toFixed(3) });
}

writeResult('realtime-g2.json', checks);
process.exit(checks.every((c) => c.ok) ? 0 : 1);
