/**
 * The rollback session: one per computer, 2 to 4 of them in a full mesh, each owning its own copy
 * of the simulation. See `index.ts` for the algorithm and its bounds; this file is the bookkeeping.
 *
 * Inputs are facts. An input for (player, frame) is created once, by that player's session, and
 * never changes; every session ends up with the same input for every confirmed frame, so every
 * simulation ends up in the same state. Everything else here (prediction, rollback, acknowledgement,
 * relay after a disconnect) is about getting those facts to every session and correcting the frames
 * that were simulated before they arrived.
 */

import type { InputCodec } from '../contracts/index.js';
import { createTimeline } from './timeline.js';
import { createRttEstimator, frameSkew, localAdvantage, recommendInputDelay, rttFromEcho, type RttEstimator } from './timing.js';
import { ROLLBACK_DEFAULTS, ROLLBACK_LIMITS } from './types.js';
import type { AdvanceResult, AdvanceWait, PeerGoneReason, PeerInfo, RollbackConfig, RollbackLink, RollbackOptions, RollbackSession, RollbackStats, RollbackStatus } from './types.js';
import { NO_ECHO, createWireEncoder, decodePacket, type OutSection, type WirePacket, type WireStatus } from './wire.js';

/** Inputs kept per seat (a power of two, far above any window the limits allow). */
const INPUT_RING = 256;
const RING_MASK = INPUT_RING - 1;
/** A gap in our own clock longer than this is our stall, not the peers' silence. */
const HITCH_MS = 250;
/** Goodbye datagrams sent by `close()`. */
const BYE_REPEATS = 3;
/** Checksums kept per side (ours, and each peer's reports) until both sides have confirmed the frame. */
const CHECKSUM_RING = 16;

/** One seat's inputs. */
interface Seat<I> {
  readonly index: number;
  readonly kind: 'local' | 'remote' | 'empty';
  /** Real inputs by frame. */
  readonly inputs: (I | undefined)[];
  readonly inputFrames: Int32Array;
  /** The guess each frame was last simulated with, while its real input was missing. */
  readonly used: (I | undefined)[];
  readonly usedFrames: Int32Array;
  /** Last frame of real input held without a gap (-1: none). */
  last: number;
  /** Out of the match: only relayed inputs are accepted now. */
  gone: boolean;
  /** Its last input is agreed by everyone left: neutral from `last + 1` on, forever. */
  final: boolean;
}

/** What we know about one remote session. */
interface Peer<I> {
  readonly seat: Seat<I>;
  readonly link: RollbackLink;
  readonly rtt: RttEstimator;
  heardAt: number;
  heardOnce: boolean;
  interrupted: boolean;
  goneAt: number;
  /** Last frame of our input it acknowledged. */
  acked: number;
  /** Its report of the last frame it holds, and whether it marked the seat gone, per seat. */
  readonly theirLast: Int32Array;
  readonly theirGone: boolean[];
  remoteFrame: number;
  remoteFrameAt: number;
  remoteAdvantage: number;
  /** Smoothed frames we run ahead of it. */
  skew: number;
  echoTime: number;
  echoAt: number;
  /** The checksums it reported, by checksum slot, and whether each was compared with ours yet. */
  readonly checksumFrames: Int32Array;
  readonly checksums: Uint32Array;
  readonly checksumDone: Uint8Array;
}

function newSeat<I>(index: number, kind: Seat<I>['kind']): Seat<I> {
  return {
    index,
    kind,
    inputs: new Array<I | undefined>(INPUT_RING).fill(undefined),
    inputFrames: new Int32Array(INPUT_RING).fill(-1),
    used: new Array<I | undefined>(INPUT_RING).fill(undefined),
    usedFrames: new Int32Array(INPUT_RING).fill(-1),
    last: -1,
    gone: false,
    final: kind === 'empty',
  };
}

function checkedConfig(partial: Partial<RollbackConfig> | undefined): RollbackConfig {
  const config: RollbackConfig = { ...ROLLBACK_DEFAULTS, ...partial };
  const int = (name: string, value: number, min: number, max: number): void => {
    if (!(Number.isInteger(value) && value >= min && value <= max)) throw new RangeError(`rollback config: ${name} must be an integer in ${min}..${max}, got ${value}`);
  };
  int('simHz', config.simHz, 1, 240);
  int('maxPrediction', config.maxPrediction, 1, ROLLBACK_LIMITS.maxPrediction);
  int('inputDelay.min', config.inputDelay.min, 0, ROLLBACK_LIMITS.maxInputDelay);
  int('inputDelay.max', config.inputDelay.max, config.inputDelay.min, ROLLBACK_LIMITS.maxInputDelay);
  int('delayAdjustFrames', config.delayAdjustFrames, 1, 1_000_000);
  int('checksumInterval', config.checksumInterval, 1, 1_000_000);
  int('syncIntervalFrames', config.syncIntervalFrames, 1, 1_000_000);
  int('maxDatagramBytes', config.maxDatagramBytes, 96, 65_507);
  int('maxDatagramsPerTick', config.maxDatagramsPerTick, 1, 1_000_000);
  if (!(config.syncThreshold > 0)) throw new RangeError('rollback config: syncThreshold must be above 0');
  if (!(config.interruptAfterMs > 0 && config.disconnectAfterMs >= config.interruptAfterMs && config.startGraceMs >= config.disconnectAfterMs)) {
    throw new RangeError('rollback config: need 0 < interruptAfterMs ≤ disconnectAfterMs ≤ startGraceMs');
  }
  return config;
}

/** Starts a rollback session on `options.sim`, whose current state becomes frame 0 on every peer. */
export function createRollbackSession<I, E = never, Snap = unknown>(options: RollbackOptions<I, E, Snap>): RollbackSession<I> {
  const config = checkedConfig(options.config);
  const codec: InputCodec<I> = options.codec;
  const playerCount = options.players;
  if (!(Number.isInteger(playerCount) && playerCount >= ROLLBACK_LIMITS.minPlayers && playerCount <= ROLLBACK_LIMITS.maxPlayers)) {
    throw new RangeError(`a rollback match has ${ROLLBACK_LIMITS.minPlayers} to ${ROLLBACK_LIMITS.maxPlayers} players, got ${playerCount}`);
  }
  const seatIndex = (player: number, what: string): number => {
    if (!(Number.isInteger(player) && player >= 0 && player < playerCount)) throw new RangeError(`${what} ${player} is not a seat of a ${playerCount}-player match`);
    return player;
  };
  const localIndex = seatIndex(options.localPlayer, 'localPlayer');
  const remoteSeats = new Set<number>();
  for (const remote of options.remotes) {
    seatIndex(remote.player, 'remote player');
    if (remote.player === localIndex || remoteSeats.has(remote.player)) throw new RangeError(`seat ${remote.player} is named twice`);
    remoteSeats.add(remote.player);
  }

  const seats: Seat<I>[] = [];
  for (let p = 0; p < playerCount; p++) seats.push(newSeat<I>(p, p === localIndex ? 'local' : remoteSeats.has(p) ? 'remote' : 'empty'));
  const local = seats[localIndex]!;
  const startedAt = options.now();
  const peers: Peer<I>[] = options.remotes
    .map(({ player, link }) => ({
      seat: seats[player]!,
      link,
      rtt: createRttEstimator(),
      heardAt: startedAt,
      heardOnce: false,
      interrupted: false,
      goneAt: 0,
      acked: -1,
      theirLast: new Int32Array(playerCount).fill(-1),
      theirGone: new Array<boolean>(playerCount).fill(false),
      remoteFrame: 0,
      remoteFrameAt: startedAt,
      remoteAdvantage: 0,
      skew: 0,
      echoTime: NO_ECHO,
      echoAt: startedAt,
      checksumFrames: new Int32Array(CHECKSUM_RING).fill(-1),
      checksums: new Uint32Array(CHECKSUM_RING),
      checksumDone: new Uint8Array(CHECKSUM_RING),
    }))
    .sort((a, b) => a.seat.index - b.seat.index);

  const timeline = createTimeline<I, E, Snap>({ sim: options.sim, window: config.maxPrediction, hashEvery: config.checksumInterval, effects: options.effects });
  const encoder = createWireEncoder(codec, config.maxDatagramBytes);
  const scratchA = new DataView(new ArrayBuffer(1024));
  const scratchB = new DataView(new ArrayBuffer(1024));
  const stepInputs = new Array<I>(playerCount).fill(codec.neutral);
  const finalInputs = new Array<I>(playerCount).fill(codec.neutral);

  const stats: RollbackStats = {
    ticks: 0,
    stalledTicks: 0,
    syncWaitTicks: 0,
    rollbacks: 0,
    resimulatedFrames: 0,
    maxRollbackFrames: 0,
    maxStepsPerTick: 0,
    maxPredictedFrames: 0,
    mispredictions: 0,
    ghostEffects: 0,
    packetsSent: 0,
    packetsReceived: 0,
    bytesSent: 0,
    malformed: 0,
    lastMalformed: undefined,
    flooded: 0,
    gaps: 0,
    checksumsCompared: 0,
    desyncs: 0,
  };

  let status: RollbackStatus = 'running';
  // Read through functions: `status` changes inside calls, which control-flow narrowing cannot see.
  const ended = (): boolean => status === 'closed' || status === 'dropped';
  let delay = config.inputDelay.min;
  let delayVotes = 0;
  /** Earliest frame simulated with a guess that turned out wrong. */
  let firstIncorrect = Number.POSITIVE_INFINITY;
  let prevNow = startedAt;
  let syncTick = 0;
  let lastSyncEval = 0;
  let pendingSkips = 0;
  let checksumFrame = -1;
  let checksum = 0;
  const ownChecksumFrames = new Int32Array(CHECKSUM_RING).fill(-1);
  const ownChecksums = new Uint32Array(CHECKSUM_RING);

  // ─── Inputs ───────────────────────────────────────────────────────────────────────────────────

  /** The input every peer will see: what the codec makes of it (a codec may drop bits). */
  const canonical = (input: I): I => {
    codec.encode(input, scratchA, 0);
    return codec.decode(scratchA, 0).input;
  };

  /** True when two inputs are the same bytes on the wire. */
  const same = (a: I | undefined, b: I): boolean => {
    if (a === b) return true;
    if (a === undefined) return false;
    const n = codec.encode(a, scratchA, 0);
    if (codec.encode(b, scratchB, 0) !== n) return false;
    for (let i = 0; i < n; i++) if (scratchA.getUint8(i) !== scratchB.getUint8(i)) return false;
    return true;
  };

  const neutral = canonical(codec.neutral);
  let lastLocal = neutral;

  const store = (seat: Seat<I>, frame: number, input: I): void => {
    seat.inputs[frame & RING_MASK] = input;
    seat.inputFrames[frame & RING_MASK] = frame;
  };

  /** The real input of `seat` for `frame`, if it is still held. */
  const held = (seat: Seat<I>, frame: number): I | undefined => (seat.inputFrames[frame & RING_MASK] === frame ? seat.inputs[frame & RING_MASK] : undefined);

  /** The input to simulate `frame` with: the real one, or a guess that is remembered for comparison. */
  const inputFor = (seat: Seat<I>, frame: number): I => {
    const slot = frame & RING_MASK;
    if (frame <= seat.last) {
      seat.usedFrames[slot] = -1;
      return held(seat, frame) ?? neutral;
    }
    if (seat.final) return neutral;
    // Repeat the last real input: most inputs are held for many frames.
    const guess = seat.last >= 0 ? (held(seat, seat.last) ?? neutral) : neutral;
    seat.used[slot] = guess;
    seat.usedFrames[slot] = frame;
    return guess;
  };

  const inputsFor = (frame: number): readonly I[] => {
    for (const seat of seats) stepInputs[seat.index] = inputFor(seat, frame);
    return stepInputs;
  };

  /** Takes real inputs for consecutive frames from `start`; marks the first frame a guess got wrong. */
  const accept = (seat: Seat<I>, start: number, inputs: readonly I[]): void => {
    if (seat.final) return;
    if (start > seat.last + 1) {
      stats.gaps++;
      return;
    }
    for (let i = seat.last + 1 - start; i < inputs.length; i++) {
      const frame = start + i;
      // Never further ahead than the ring can keep apart from the frames still needed.
      if (frame - timeline.settled >= INPUT_RING - 1) break;
      const input = inputs[i]!;
      store(seat, frame, input);
      seat.last = frame;
      if (frame < timeline.frame) {
        const slot = frame & RING_MASK;
        const guessed = seat.usedFrames[slot] === frame ? seat.used[slot] : undefined;
        if (!same(guessed, input)) {
          stats.mispredictions++;
          if (frame < firstIncorrect) firstIncorrect = frame;
        }
        seat.usedFrames[slot] = -1;
      }
    }
  };

  /** The last frame for which every seat's real input is here: nothing up to it can change. */
  const confirmedFrame = (): number => {
    let min = local.last;
    for (const seat of seats) if (!seat.final && seat.last < min) min = seat.last;
    return min;
  };

  // ─── Peers ────────────────────────────────────────────────────────────────────────────────────

  const emit = options.onEvent ?? ((): void => {});

  const markGone = (seat: Seat<I>, reason: PeerGoneReason, now: number): void => {
    if (seat.gone || seat.kind !== 'remote') return;
    seat.gone = true;
    const peer = peers.find((p) => p.seat === seat);
    if (peer !== undefined) peer.goneAt = now;
    emit({ type: 'peer-gone', player: seat.index, reason });
  };

  /** A gone seat becomes final once every peer still in the match holds exactly the inputs we hold. */
  const finalizeGone = (): void => {
    for (const seat of seats) {
      if (!seat.gone || seat.final) continue;
      let agreed = true;
      for (const peer of peers) {
        if (peer.seat === seat || peer.seat.gone) continue;
        if (!peer.theirGone[seat.index] || peer.theirLast[seat.index] !== seat.last) agreed = false;
      }
      if (!agreed) continue;
      seat.final = true;
      // Frames past its last input may have been simulated on a repeat of it; the host may also
      // hand the seat to a bot from here. Either way they are simulated again.
      if (seat.last + 1 < timeline.frame && seat.last + 1 < firstIncorrect) firstIncorrect = seat.last + 1;
      emit({ type: 'peer-final', player: seat.index, lastFrame: seat.last });
    }
  };

  const advantageOver = (peer: Peer<I>, now: number): number => localAdvantage(timeline.frame, peer.remoteFrame, now - peer.remoteFrameAt, peer.rtt.rttMs, config.simHz);

  const checksumSlot = (frame: number): number => Math.floor(frame / config.checksumInterval) % CHECKSUM_RING;

  /** Compares our hash after `frame` frames with the peer's, once both are known. */
  const compareChecksum = (peer: Peer<I>, frame: number): void => {
    const slot = checksumSlot(frame);
    if (ownChecksumFrames[slot] !== frame || peer.checksumFrames[slot] !== frame || peer.checksumDone[slot] === 1) return;
    const mine = ownChecksums[slot]!;
    const theirs = peer.checksums[slot]!;
    // Once per frame and peer: it repeats its newest checksum in every packet.
    peer.checksumDone[slot] = 1;
    stats.checksumsCompared++;
    if (mine === theirs) return;
    stats.desyncs++;
    emit({ type: 'desync', frame, player: peer.seat.index, local: mine, remote: theirs });
  };

  const handle = (peer: Peer<I>, packet: WirePacket<I>, now: number): void => {
    stats.packetsReceived++;
    peer.heardAt = now;
    peer.heardOnce = true;
    if (peer.interrupted) {
      peer.interrupted = false;
      emit({ type: 'peer-resumed', player: peer.seat.index });
    }
    const rtt = rttFromEcho(now, packet.echoTime, packet.echoHold, NO_ECHO);
    if (rtt !== undefined) peer.rtt.sample(rtt);
    peer.echoTime = packet.sendTime;
    peer.echoAt = now;
    if (packet.frame >= peer.remoteFrame) {
      peer.remoteFrame = packet.frame;
      peer.remoteFrameAt = now;
      peer.remoteAdvantage = packet.advantage / 4;
    }
    for (const seat of seats) {
      const theirs = packet.status[seat.index]!;
      if (theirs.last > peer.theirLast[seat.index]!) peer.theirLast[seat.index] = theirs.last;
      if (theirs.gone) peer.theirGone[seat.index] = true;
    }
    // It cannot have more of our input than we made.
    peer.acked = Math.min(local.last, peer.theirLast[localIndex]!);

    if (packet.status[localIndex]!.gone) {
      status = 'dropped';
      emit({ type: 'dropped', by: peer.seat.index });
      return;
    }
    // A match continues only with peers everyone can reach: who one peer dropped, all drop.
    for (const seat of seats) {
      if (seat !== peer.seat && seat.kind === 'remote' && packet.status[seat.index]!.gone) markGone(seat, 'relayed', now);
    }
    for (const section of packet.sections) {
      const seat = seats[section.player]!;
      if (seat.kind !== 'remote') continue;
      if (seat === peer.seat || seat.gone) accept(seat, section.start, section.inputs);
    }
    if (packet.bye) markGone(peer.seat, 'bye', now);
    const reported = packet.checksumFrame;
    if (reported >= 0 && reported % config.checksumInterval === 0 && reported > peer.checksumFrames[checksumSlot(reported)]!) {
      peer.checksumFrames[checksumSlot(reported)] = reported;
      peer.checksums[checksumSlot(reported)] = packet.checksum;
      peer.checksumDone[checksumSlot(reported)] = 0;
      compareChecksum(peer, reported);
    }
  };

  const receive = (now: number): void => {
    for (const peer of peers) {
      const datagrams = peer.link.receive();
      // A gone peer is frozen: what it still sends is read off the link and ignored.
      if (peer.seat.gone) continue;
      let handled = 0;
      for (const datagram of datagrams) {
        if (ended()) return;
        if (peer.seat.gone) break;
        if (handled++ >= config.maxDatagramsPerTick) {
          stats.flooded += datagrams.length - config.maxDatagramsPerTick;
          break;
        }
        const packet = decodePacket(datagram, codec, { players: playerCount, from: peer.seat.index, to: localIndex, matchId: config.matchId });
        if (typeof packet === 'string') {
          stats.malformed++;
          stats.lastMalformed = packet;
          continue;
        }
        handle(peer, packet, now);
      }
    }
  };

  const checkSilence = (now: number): void => {
    for (const peer of peers) {
      if (peer.seat.gone) continue;
      const silentMs = now - peer.heardAt;
      if (silentMs >= (peer.heardOnce ? config.disconnectAfterMs : config.startGraceMs)) {
        markGone(peer.seat, 'timeout', now);
      } else if (peer.heardOnce && !peer.interrupted && silentMs >= config.interruptAfterMs) {
        peer.interrupted = true;
        emit({ type: 'peer-interrupted', player: peer.seat.index, silentMs });
      }
    }
  };

  const send = (now: number, bye: boolean): void => {
    const statusList: WireStatus[] = seats.map((seat) => ({ gone: seat === local ? bye : seat.gone, last: seat.last }));
    for (const peer of peers) {
      // A dropped peer is told so for a while (it may only have lost our direction), then left alone.
      if (peer.seat.gone && now - peer.goneAt > config.disconnectAfterMs) continue;
      const sections: OutSection<I>[] = [];
      if (!peer.seat.gone) {
        // Only from a frame still held: a peer that acknowledges nothing for hundreds of frames gets nothing rather than made-up inputs.
        if (local.last > peer.acked && held(local, peer.acked + 1) !== undefined) {
          sections.push({ player: localIndex, start: peer.acked + 1, count: local.last - peer.acked, input: (frame) => held(local, frame) ?? neutral });
        }
        // What a gone player sent us and this peer lacks: relayed, so we all end with the same inputs.
        for (const seat of seats) {
          const theirs = peer.theirLast[seat.index]!;
          if (seat.kind !== 'remote' || seat === peer.seat || !seat.gone || theirs >= seat.last || held(seat, theirs + 1) === undefined) continue;
          sections.push({ player: seat.index, start: theirs + 1, count: seat.last - theirs, input: (frame) => held(seat, frame) ?? neutral });
        }
      }
      const datagram = encoder.encode({
        matchId: config.matchId,
        bye,
        from: localIndex,
        to: peer.seat.index,
        frame: timeline.frame,
        advantage: peer.heardOnce ? advantageOver(peer, now) * 4 : 0,
        sendTime: Math.floor(now) >>> 0,
        echoTime: peer.heardOnce ? peer.echoTime : NO_ECHO,
        echoHold: now - peer.echoAt,
        checksumFrame,
        checksum,
        status: statusList,
        sections,
      });
      peer.link.send(datagram);
      stats.packetsSent++;
      stats.bytesSent += datagram.length;
    }
  };

  // ─── One tick ─────────────────────────────────────────────────────────────────────────────────

  /** A monotonic `now`; our own long pause is not counted as the peers' silence. */
  const tickNow = (): number => {
    let now = options.now();
    if (!(now >= prevNow)) now = prevNow;
    const elapsed = now - prevNow;
    prevNow = now;
    if (elapsed > HITCH_MS) for (const peer of peers) peer.heardAt += elapsed;
    return now;
  };

  /** Receive, drop the silent, agree on the dropped, and re-simulate what a late input changed. */
  const catchUp = (now: number): number => {
    receive(now);
    if (ended()) return 0;
    checkSilence(now);
    finalizeGone();
    const to = firstIncorrect;
    firstIncorrect = Number.POSITIVE_INFINITY;
    return to < timeline.frame ? timeline.rollback(to, inputsFor) : 0;
  };

  const onSettle = (frame: number, hashAfter: number | undefined): void => {
    if (hashAfter !== undefined) {
      checksumFrame = frame + 1;
      checksum = hashAfter;
      ownChecksumFrames[checksumSlot(checksumFrame)] = checksumFrame;
      ownChecksums[checksumSlot(checksumFrame)] = hashAfter;
      for (const peer of peers) compareChecksum(peer, checksumFrame);
    }
    if (options.onConfirmed !== undefined) {
      for (const seat of seats) finalInputs[seat.index] = frame <= seat.last ? (held(seat, frame) ?? neutral) : neutral;
      options.onConfirmed(frame, finalInputs, hashAfter);
    }
  };

  const settle = (): void => {
    timeline.settle(confirmedFrame(), onSettle);
    stats.rollbacks = timeline.stats.rollbacks;
    stats.resimulatedFrames = timeline.stats.resimulatedFrames;
    stats.maxRollbackFrames = timeline.stats.maxRollbackFrames;
    stats.ghostEffects = timeline.stats.ghostEffects;
  };

  /** True when this tick should idle so that slower peers catch up. */
  const syncWait = (now: number): boolean => {
    syncTick++;
    let ahead = 0;
    for (const peer of peers) {
      if (peer.seat.gone || !peer.heardOnce) continue;
      peer.skew += (frameSkew(advantageOver(peer, now), peer.remoteAdvantage) - peer.skew) / 8;
      if (peer.skew > ahead) ahead = peer.skew;
    }
    if (pendingSkips === 0 && syncTick - lastSyncEval >= config.syncIntervalFrames && ahead >= config.syncThreshold) {
      lastSyncEval = syncTick;
      pendingSkips = Math.min(Math.floor(ahead), config.maxPrediction);
    }
    // Every other tick at most: a run of skipped ticks would be a visible freeze.
    if (pendingSkips === 0 || syncTick % 2 !== 0) return false;
    pendingSkips--;
    for (const peer of peers) peer.skew -= 1;
    return true;
  };

  /** Moves the input delay one frame toward what the measured round trip recommends. */
  const adaptDelay = (input: I): void => {
    let rtt: number | undefined;
    for (const peer of peers) {
      const ms = peer.seat.gone ? undefined : peer.rtt.rttMs;
      if (ms !== undefined && (rtt === undefined || ms > rtt)) rtt = ms;
    }
    const want = recommendInputDelay(rtt, config.simHz, config.inputDelay.min, config.inputDelay.max);
    if (want === delay) {
      delayVotes = 0;
      return;
    }
    if (++delayVotes < config.delayAdjustFrames) return;
    // A shorter delay skips one sample (its frame already has an input), so it waits for a tick
    // whose input repeats the last one: nothing the player did is lost.
    if (want < delay && !same(lastLocal, input)) return;
    delay += want > delay ? 1 : -1;
    delayVotes = 0;
    emit({ type: 'input-delay', frames: delay });
  };

  const result = (advanced: boolean, wait: AdvanceWait, resimulated: number): AdvanceResult => ({ advanced, wait, frame: timeline.frame, resimulated });

  // Frames before the first delayed input have nothing to apply.
  for (let frame = 0; frame < delay; frame++) store(local, frame, neutral);
  local.last = delay - 1;

  return {
    advance(localInput) {
      if (ended()) return result(false, 'ended', 0);
      stats.ticks++;
      const now = tickNow();
      const resimulated = catchUp(now);
      if (ended()) return result(false, 'ended', resimulated);
      // Settle before stepping: the inputs that just arrived may have confirmed frames the ring must let go of.
      settle();

      let wait: AdvanceWait = 'none';
      if (timeline.frame - 1 - confirmedFrame() >= config.maxPrediction) wait = 'prediction';
      else if (syncWait(now)) wait = 'sync';

      if (wait === 'none') {
        const input = canonical(localInput);
        adaptDelay(input);
        const target = Math.min(timeline.frame + delay, ROLLBACK_LIMITS.maxFrame);
        for (let frame = local.last + 1; frame <= target; frame++) store(local, frame, input);
        if (target > local.last) local.last = target;
        lastLocal = input;
        timeline.step(inputsFor(timeline.frame));
        status = 'running';
      } else {
        status = 'stalled';
        if (wait === 'prediction') stats.stalledTicks++;
        else stats.syncWaitTicks++;
      }

      const predicted = timeline.frame - 1 - confirmedFrame();
      if (predicted > stats.maxPredictedFrames) stats.maxPredictedFrames = predicted;
      const steps = resimulated + (wait === 'none' ? 1 : 0);
      if (steps > stats.maxStepsPerTick) stats.maxStepsPerTick = steps;
      settle();
      send(now, false);
      return result(wait === 'none', wait, resimulated);
    },
    poll() {
      if (ended()) return;
      const now = tickNow();
      const resimulated = catchUp(now);
      if (ended()) return;
      if (resimulated > stats.maxStepsPerTick) stats.maxStepsPerTick = resimulated;
      settle();
      send(now, false);
    },
    close() {
      if (ended()) return;
      const now = tickNow();
      for (let i = 0; i < BYE_REPEATS; i++) send(now, true);
      status = 'closed';
    },
    get status() {
      return status;
    },
    get frame() {
      return timeline.frame;
    },
    get confirmedFrame() {
      return timeline.settled;
    },
    get inputDelay() {
      return delay;
    },
    stats,
    get peers(): readonly PeerInfo[] {
      return peers.map((peer) => ({
        player: peer.seat.index,
        state: peer.seat.gone ? 'gone' : peer.interrupted ? 'interrupted' : 'connected',
        rttMs: peer.rtt.rttMs,
        advantage: peer.skew,
        lastFrame: peer.seat.last,
        acked: peer.acked,
      }));
    },
  };
}
