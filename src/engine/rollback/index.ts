/**
 * Rollback netcode (synthesis §3.10, report 05 §4.6, modelled on GGPO and GGRS): the deterministic
 * real-time core under Wake Riders, Beak Brawl and every other game whose `meta.net` is 'rollback'.
 * Layer rule: this directory imports `contracts/` and `util/` only; the game host sits above it.
 *
 * ## The algorithm
 *
 * Every computer runs its own copy of the simulation and only **inputs** cross the network. An
 * input for (player, frame) is a fact: made once by that player's session, never changed. A frame
 * is *confirmed* when every player's input for it is here; equal inputs give equal states, so all
 * peers agree on every confirmed frame (the simulation must be deterministic: engine.md §6).
 *
 * One tick (`session.advance(localInput)`, called at `simHz`):
 * 1. **Receive.** Read every link. A datagram that fails the strict parser is dropped and counted.
 *    New inputs are stored; one that differs from the guess its frame was simulated with marks that
 *    frame as wrong.
 * 2. **Roll back.** If a frame is marked, load the snapshot taken at its start and re-simulate up
 *    to the present with the inputs now known.
 * 3. **Step.** Schedule the local input `inputDelay` frames ahead and simulate one new frame. A
 *    player whose input for it has not arrived is *predicted*: its last known input, repeated.
 * 4. **Confirm.** Frames whose inputs are all here are settled: their events are delivered, their
 *    snapshots dropped, and on every `checksumInterval`-th frame the state hash is noted.
 * 5. **Send** each peer one datagram: every local input it has not acknowledged yet (so a lost
 *    datagram needs no retransmit), an acknowledgement, the frame count, the newest hash, timing.
 *
 * Around that loop:
 * - **Input delay** hides latency: with a delay of at least the one-way trip, inputs arrive before
 *   they are needed and nothing is rolled back. It starts at `inputDelay.min` (1 on a LAN) and
 *   follows half the measured round trip up to `inputDelay.max`, one frame at a time, after the
 *   estimate has disagreed for `delayAdjustFrames`; a decrease waits for a tick whose input repeats
 *   the last one, so no key press is ever dropped by it.
 * - **Time sync.** Each side tells the other how far ahead it believes it runs; half the difference
 *   is the real skew. The peer that is a frame or more ahead idles a tick (at most every other
 *   tick), so neither runs ahead and makes the other do all the rolling back.
 * - **Checksums.** Peers compare the hash of confirmed frames; a difference is a 'desync' event
 *   (a bug in the game's determinism, never a network condition).
 * - **A peer that stops.** After `interruptAfterMs` of silence the host hears 'peer-interrupted';
 *   every session runs on to its prediction limit and waits there. After `disconnectAfterMs` the
 *   peer is dropped ('peer-gone'). The peers left relay the inputs the gone peer managed to send
 *   until all hold the same ones, then each reports 'peer-final' with the same last frame; from the
 *   next frame on that seat's input is neutral everywhere (or the host hands it to a bot), and the
 *   match goes on. Who one peer drops, all drop; a session that learns it was dropped stops
 *   ('dropped'). `close()` says goodbye, which is the same thing without the wait.
 * - **Side effects** (types.ts `EffectPolicy`). A frame can be simulated several times, so events do
 *   not leave the simulation directly: a sound cue is delivered the first time its (frame, cue)
 *   appears and never again; results, scores and achievements are delivered once, when their frame
 *   is confirmed. Every event of the confirmed timeline is delivered exactly once. A cue of a frame
 *   that a late input then changes has been heard all the same; such "ghosts" are counted
 *   (`stats.ghostEffects`, 0.2 to 1.2% of cues in the soak runs). A host that would rather hear
 *   nothing unconfirmed holds cues too (`createRollbackMatch` `confirmedCues`, or a policy with no
 *   `immediateKey`), and gets them late instead.
 *
 * ## The bounds
 *
 * With `maxPrediction = P` (default 8 frames: 133 ms at 60 Hz, more than a 90 ms Wi-Fi stall):
 * - at most P frames are ever simulated on a guess; then `advance()` waits ('prediction');
 * - a rollback re-simulates at most P frames, at most once per `advance()`, so one tick runs at
 *   most **P + 1 simulation steps** and P + 1 snapshots are saved;
 * - the session keeps P + 2 snapshots and 256 inputs per seat, whatever the match length;
 * - at most `maxDatagramsPerTick` (64) datagrams per peer are parsed per tick, each at most
 *   `maxDatagramBytes` (1200); one datagram per peer is sent per tick, normally about 55 bytes for
 *   a 2-player match with 1-byte inputs.
 * The session reports its own worst case in `stats` (`maxRollbackFrames`, `maxStepsPerTick`,
 * `maxPredictedFrames`); the soak tests assert the bounds over 10,000-frame matches. Measured there
 * (3 to 27 ms latency per link, 10% loss, 90 ms stalls): two and three peers reach a rollback of 6
 * frames and 7 steps in a tick, four peers the full 8 and 9. The sustained worst case, inputs a
 * whole window late and different on every frame, sits at 8 and 9 on every tick and no higher
 * (session.test.ts). Such a tick, toy simulation included, averaged 4 to 13 microseconds on the
 * development Mac: the cost of a real game's tick is nine times its own `step` and `snapshot`.
 *
 * ## How a game opts in
 *
 * 1. Make `step` deterministic and keep all state in `S` (contracts/game.ts); use contracts/fixed.ts
 *    for anything that would be `Math.sin`.
 * 2. Add `codec` (inputs as bytes; `sample()` must return an input every step), `snapshot` and
 *    `restore` (canonical bytes of the whole state, RNG and pending events included), and set
 *    `meta.net: 'rollback'`. `validateGame` checks these are present.
 * 3. In the game's tests: `expect(syncTestGame({ game, seed, frames, opts })).toEqual([])`, and for
 *    the network a `createSwarm` run with `compareSwarm` (harness.ts) under the conditions the game
 *    must survive.
 * 4. The host starts a LAN match with `createRollbackMatch`, which has the shape of the game host's
 *    `Match`: `startGameSession({ …, createMatch: (o) => createRollbackMatch({ ...o, localPlayer,
 *    remotes, now: clock.now }) })`. Rendering reads `match.state` as before. `startGameSession`
 *    sees `poll`/`close` on the match (game/session.ts `NetMatchHooks`) and does the rest itself:
 *    while its loop is paused (menu, lost focus, too small, the embedder) it calls `match.poll()`
 *    at the tick rate, so the peers wait at their prediction limit instead of dropping it; it never
 *    lets the loop sleep on `game.idle()`; and when the session ends it calls `match.close()`.
 *    A host that drives a rollback match without `startGameSession` must do these three itself.
 *    (layer.test.ts checks the layer rule above.)
 * A simulation that is not a `GameModule` implements the four methods of `RollbackSim` (types.ts)
 * and uses `createRollbackSession` directly.
 *
 * ## The link
 *
 * `RollbackLink` is two methods: `send(datagram)` and `receive()`. Tests use `createSimNetwork`
 * (sim-link.ts: latency, jitter, loss, duplication, 90 ms stalls, cuts). The LAN transport of
 * `src/net` adapts its unreliable channel to the same interface; pairing, encryption and rate
 * limits stay there.
 */

export { ROLLBACK_DEFAULTS, ROLLBACK_LIMITS } from './types.js';
export type {
  AdvanceResult,
  AdvanceWait,
  EffectPolicy,
  PeerGoneReason,
  PeerInfo,
  RollbackConfig,
  RollbackEvent,
  RollbackLink,
  RollbackOptions,
  RollbackSession,
  RollbackSim,
  RollbackStats,
  RollbackStatus,
} from './types.js';

export { createRollbackSession } from './session.js';

export { createSyncTest } from './sync-test.js';
export type { SyncTestOptions, SyncTestProblem, SyncTestSession } from './sync-test.js';

export { createRollbackMatch, gameEffects, gameSim, rollbackBotSeed, syncTestGame } from './game.js';
export type { GameSim, GameSimOptions, GameSnapshot, RollbackMatch, RollbackMatchOptions, RollbackStepInputs, SyncTestGameOptions } from './game.js';

export { MAX_ECHO_HOLD_MS, MAX_RTT_MS, createRttEstimator, frameSkew, localAdvantage, recommendInputDelay, rttFromEcho } from './timing.js';
export type { RttEstimator } from './timing.js';

export { FLAG_BYE, NO_ECHO, STATUS_GONE, WIRE_MAGIC, WIRE_VERSION, createWireEncoder, decodePacket } from './wire.js';
export type { OutPacket, OutSection, WireEncoder, WireExpect, WirePacket, WireSection, WireStatus } from './wire.js';

export { createTimeline } from './timeline.js';
export type { Timeline, TimelineOptions, TimelineStats } from './timeline.js';

export { createSimNetwork } from './sim-link.js';
export type { LinkConditions, SimNetwork, SimNetworkOptions, SimNetworkStats } from './sim-link.js';

export { compareSwarm, createSwarm, replayConfirmed } from './harness.js';
export type { Swarm, SwarmEffect, SwarmOptions, SwarmPeer, SwarmReport } from './harness.js';
