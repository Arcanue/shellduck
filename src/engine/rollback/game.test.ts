import { describe, expect, it } from 'vitest';
import type { GameEvent, GameModule, GameOpts, Keymap, SeatInfo } from '../contracts/index.js';
import { createRng, defineGame, hash32, parseChord, rect, seedRng } from '../contracts/index.js';
import { botRngSeed, createMatch, type Match } from '../game/match.js';
import { startGameSession, type GameSession } from '../game/session.js';
import { TEST_THEME, TIER_A_INPUT, fakeDisplay, fakeInput, fakeTracker, key, recordingAudio } from '../game/testing/fakes.js';
import { createTextSurface } from '../game/testing/text-surface.js';
import { duel, leakyDuel, walker, type DuelInput, type DuelState } from '../game/testing/toy-games.js';
import { manualClock } from '../loop/index.js';
import { createRollbackMatch, gameEffects, gameSim, rollbackBotSeed, syncTestGame, type RollbackMatch, type RollbackMatchOptions } from './game.js';
import { createSimNetwork, type LinkConditions, type SimNetwork } from './sim-link.js';
import type { RollbackEvent } from './types.js';

const FRAME_MS = 1000 / 60;

// ─── Tug: a rollback-ready game for 2 to 4 seats, with cues, scores, a result and a bot ───────────

interface TugState {
  readonly score: Int32Array;
  readonly rng: Uint32Array;
  over: number;
  events: GameEvent[];
}

const TUG_WIN = 1500;

/** What a broken variant gets wrong. */
type TugBug = 'none' | 'rng-not-saved' | 'restore-forgets-over';

function tugGame(seats: number, bug: TugBug = 'none'): GameModule<TugState, number> {
  const bytesLength = seats * 4 + 1 + (bug === 'rng-not-saved' ? 0 : 16);
  return defineGame<TugState, number>({
    meta: {
      id: 'tug',
      title: 'Tug',
      tagline: 'Pull.',
      kind: 'action',
      pacing: 'realtime',
      players: { min: 2, max: 4 },
      modes: ['vs-ai', 'lan'],
      net: 'rollback',
      simHz: 60,
      minTier: 'A',
      needsReleaseEvents: false,
      minCols: 20,
      minRows: 4,
      simAbi: 'tug/1',
      saveVersion: 1,
    },
    init: (seed) => ({ score: new Int32Array(seats), rng: seedRng(seed), over: 0, events: [] }),
    step(state, inputs, frame) {
      const rng = createRng(state.rng);
      for (const { player, input } of inputs) {
        const before = state.score[player]!;
        const now = before + (input & 3) + (frame % seats === player ? rng.int(3) : 0);
        state.score[player] = now;
        if ((input & 4) !== 0 && frame % 5 === 0) state.events.push({ type: 'cue', cue: 'sfx.jump', pitch: player });
        if (Math.floor(now / 100) > Math.floor(before / 100)) state.events.push({ type: 'score', player, score: now });
        if (state.over === 0 && now >= TUG_WIN) {
          state.over = 1;
          state.events.push({ type: 'result', outcome: 'win', winner: player, scores: [...state.score] });
        }
      }
    },
    render(state, view) {
      view.clear();
      view.text(0, 0, [...state.score].join(' '));
    },
    input: () => null,
    sample: (ctx) => (ctx.isHeld('tug.pull') ? 3 : 0) | (ctx.pressed('tug.shout') ? 4 : 0),
    bot: (_state, _player, _level, rng) => rng.int(8),
    demo: { kind: 'static' },
    codec: {
      size: 1,
      neutral: 0,
      encode(input, out, offset) {
        out.setUint8(offset, input & 7);
        return 1;
      },
      decode(src, offset) {
        const v = src.getUint8(offset);
        if (v > 7) throw new RangeError(`bad tug input ${v}`);
        return { input: v, size: 1 };
      },
    },
    snapshot(state) {
      const bytes = new Uint8Array(bytesLength);
      const dv = new DataView(bytes.buffer);
      for (let p = 0; p < seats; p++) dv.setInt32(p * 4, state.score[p]!, true);
      bytes[seats * 4] = state.over;
      if (bug !== 'rng-not-saved') for (let i = 0; i < 4; i++) dv.setUint32(seats * 4 + 1 + i * 4, state.rng[i]!, true);
      return bytes;
    },
    restore(bytes) {
      if (bytes.length !== bytesLength) throw new RangeError('tug snapshot length');
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const score = new Int32Array(seats);
      for (let p = 0; p < seats; p++) score[p] = dv.getInt32(p * 4, true);
      const rng = seedRng(0);
      if (bug !== 'rng-not-saved') for (let i = 0; i < 4; i++) rng[i] = dv.getUint32(seats * 4 + 1 + i * 4, true);
      return { score, rng, over: bug === 'restore-forgets-over' ? 0 : bytes[seats * 4]!, events: [] };
    },
    events: {
      drain(state) {
        const out = state.events;
        state.events = [];
        return out;
      },
    },
  });
}

// ─── Set-up ──────────────────────────────────────────────────────────────────────────────────────

/** The opts one computer builds: its own seat is 'local', other people's 'remote', the rest bots. */
function optsFor(seats: number, humans: readonly number[], me: number): GameOpts {
  const list: SeatInfo[] = [];
  for (let p = 0; p < seats; p++) list.push({ kind: p === me ? 'local' : humans.includes(p) ? 'remote' : 'bot', name: `p${p}` });
  return { mode: 'lan', seats: list, viewport: { width: 40, height: 8 }, options: {}, perks: [] };
}

/** Inputs held for a while, then changed (testing/scripts.ts `heldInputs`, for a 3-bit game). */
function heldBits(seed: number): (player: number) => number {
  const rngs = new Map<number, ReturnType<typeof createRng>>();
  const held = new Map<number, number>();
  return (player) => {
    let rng = rngs.get(player);
    if (rng === undefined) rngs.set(player, (rng = createRng(seed * 101 + player)));
    if (rng.chance(0.15)) held.set(player, rng.int(8));
    return held.get(player) ?? 0;
  };
}

interface Seat<S> {
  readonly player: number;
  readonly match: RollbackMatch<S, number>;
  /** Events `step()` returned, with the tick they came out on. */
  readonly events: { readonly event: GameEvent; readonly tick: number }[];
  readonly net: RollbackEvent[];
  /** Inputs per confirmed frame. */
  readonly confirmed: (readonly number[])[];
  /** Hash of the state after each confirmed frame. */
  readonly hashes: number[];
  ticks: number;
  frozen: boolean;
}

interface Table<S> {
  readonly seats: Seat<S>[];
  readonly network: SimNetwork;
  readonly timeMs: number;
  seat(player: number): Seat<S>;
  /** Ticks every seat that is not frozen at 60 Hz for `ms`. */
  run(ms: number): void;
  runUntil(done: () => boolean, maxMs: number): boolean;
}

/** Some computers playing one game through `createRollbackMatch` over the simulated network. */
function table<S>(
  game: GameModule<S, number>,
  seatCount: number,
  humans: readonly number[],
  over: { readonly seed?: number; readonly input?: (player: number) => number; readonly conditions?: LinkConditions; readonly match?: Partial<RollbackMatchOptions<S, number>> } = {},
): Table<S> {
  let time = 0;
  const network = createSimNetwork({ now: () => time, seed: 11, ...(over.conditions !== undefined ? { conditions: over.conditions } : {}) });
  const input = over.input ?? heldBits(2);
  const seats: Seat<S>[] = humans.map((player) => {
    const net: RollbackEvent[] = [];
    const confirmed: (readonly number[])[] = [];
    const hashes: number[] = [];
    const match = createRollbackMatch<S, number>({
      game,
      seed: over.seed ?? 5,
      opts: optsFor(seatCount, humans, player),
      localPlayer: player,
      remotes: humans.filter((p) => p !== player).map((p) => ({ player: p, link: network.endpoint(player, p) })),
      now: () => time + player * 977,
      config: { checksumInterval: 1 },
      ...over.match,
      onEvent: (event) => net.push(event),
      onConfirmed(frame, inputs, hash) {
        confirmed[frame] = inputs.slice();
        if (hash !== undefined) hashes[frame] = hash;
      },
    });
    return { player, match, events: [], net, confirmed, hashes, ticks: 0, frozen: false };
  });
  let done: () => boolean = () => false;
  const tickAll = (): boolean => {
    for (const seat of seats) {
      if (seat.frozen) continue;
      const out = seat.match.step({ sampled: { player: seat.player, input: input(seat.player) } });
      for (const event of out) seat.events.push({ event, tick: seat.ticks });
      seat.ticks++;
    }
    time += FRAME_MS;
    return done();
  };
  return {
    seats,
    network,
    get timeMs() {
      return time;
    },
    seat(player) {
      return seats.find((s) => s.player === player)!;
    },
    run(ms) {
      const until = time + ms;
      done = () => false;
      while (time < until) tickAll();
    },
    runUntil(check, maxMs) {
      const until = time + maxMs;
      done = check;
      while (time < until) if (tickAll()) return true;
      return false;
    },
  };
}

const roughLink: LinkConditions = { latencyMs: 14, jitterMs: 8, loss: 0.1, spike: { everyMs: 1300, forMs: 90 } };

/** The events and state hashes of a straight run of `inputs` through the game host's own match. */
function straightRun<S>(game: GameModule<S, number>, seed: number, opts: GameOpts, inputs: readonly (readonly number[])[]): { events: GameEvent[][]; hashes: number[] } {
  const match = createMatch({ game, seed, opts });
  const events: GameEvent[][] = [];
  const hashes: number[] = [];
  for (const frameInputs of inputs) {
    events.push([...match.step({ scripted: frameInputs.map((input, player) => ({ player, input })) })]);
    hashes.push(hash32(game.snapshot!(match.state)));
  }
  return { events, hashes };
}

const cuesOf = (events: readonly GameEvent[]): GameEvent[] => events.filter((e) => e.type === 'cue');
const othersOf = (events: readonly GameEvent[]): GameEvent[] => events.filter((e) => e.type !== 'cue');

// ─── gameSim ─────────────────────────────────────────────────────────────────────────────────────

describe('gameSim()', () => {
  it('seeds a bot the way the game host does', () => {
    for (const seed of [0, 1, 7, 0xffffffff, -3, 2 ** 40 + 5]) {
      for (let player = 0; player < 4; player++) expect(rollbackBotSeed(seed, player)).toBe(botRngSeed(seed, player));
    }
  });

  it('refuses a game that cannot roll back', () => {
    expect(() => gameSim({ game: walker, seed: 1, opts: optsFor(1, [0], 0) })).toThrow(/walker cannot roll back: it needs codec, snapshot\(\) and restore\(\)/);
  });

  it("plays the very match the game host's createMatch plays, bot included", () => {
    const opts = optsFor(2, [0], 0);
    const host = createMatch({ game: duel, seed: 21, opts });
    const sim = gameSim({ game: duel, seed: 21, opts });
    expect(sim.botSeats).toEqual([1]);
    const pick = heldBits(4);
    for (let frame = 0; frame < 500; frame++) {
      const input = pick(0);
      const hostEvents = host.step({ sampled: { player: 0, input } });
      // What goes in for a bot's seat does not matter: the bot's input replaces it.
      const simEvents = sim.step([input, 5], frame);
      expect(simEvents).toEqual(hostEvents);
      expect(sim.lastInputs).toEqual(host.lastInputs);
      if (frame % 50 === 49) expect(duel.snapshot!(sim.state)).toEqual(duel.snapshot!(host.state));
    }
    expect(sim.hash()).toBe(hash32(duel.snapshot!(host.state)));
  });

  it('saves and loads the state and the bot generators together', () => {
    const sim = gameSim({ game: duel, seed: 3, opts: optsFor(2, [], -1) });
    expect(sim.botSeats).toEqual([0, 1]);
    for (let frame = 0; frame < 40; frame++) sim.step([0, 0], frame);
    const saved = sim.save();
    const first: number[] = [];
    for (let frame = 40; frame < 80; frame++) {
      sim.step([0, 0], frame);
      first.push(sim.hash());
    }
    sim.load(saved);
    const again: number[] = [];
    for (let frame = 40; frame < 80; frame++) {
      sim.step([0, 0], frame);
      again.push(sim.hash());
    }
    expect(again).toEqual(first);
    expect(new Set(first).size).toBeGreaterThan(10);
    // The saved snapshot is its own copy.
    expect(saved.bots).not.toBe(sim.save().bots);
  });

  it('leaves bots out when asked, and uses the hash a game brings', () => {
    const sim = gameSim({ game: { ...duel, hash: (state: DuelState) => state.pos[0]! * 3 - 1 }, seed: 3, opts: optsFor(2, [], -1), bots: false });
    expect(sim.botSeats).toEqual([]);
    sim.step([1, 2], 0);
    expect(sim.lastInputs).toEqual([{ player: 0, input: 1 }, { player: 1, input: 2 }]);
    // pos starts at -4; one step left: -5. As an unsigned 32-bit number.
    expect(sim.hash()).toBe((-5 * 3 - 1) >>> 0);
  });

  it('hands a seat to the bot from a given frame, and only from there', () => {
    const sim = gameSim({ game: tugGame(3), seed: 9, opts: optsFor(3, [0, 1, 2], 0) });
    expect(sim.botSeats).toEqual([]);
    sim.takeOver(2, 10);
    const seat2: number[] = [];
    for (let frame = 0; frame < 60; frame++) {
      sim.step([1, 1, 1], frame);
      seat2.push(sim.lastInputs[2]!.input);
    }
    expect(seat2.slice(0, 10)).toEqual(new Array(10).fill(1));
    expect(new Set(seat2.slice(10)).size).toBeGreaterThan(4);
    expect(() => sim.takeOver(3, 0)).toThrow(/seat 3 is not in this match/);
    const { bot: _bot, ...botless } = tugGame(2);
    expect(() => gameSim({ game: botless, seed: 1, opts: optsFor(2, [0, 1], 0) }).takeOver(1, 0)).toThrow(/tug has no bot\(\)/);
  });
});

describe('gameEffects()', () => {
  it('lets cues out at once under their cue id and holds everything else for confirmation', () => {
    const seen: string[] = [];
    const policy = gameEffects((event, frame, confirmed) => seen.push(`${event.type}@${frame}:${confirmed}`));
    expect(policy.immediateKey?.({ type: 'cue', cue: 'sfx.hit', pan: 1 })).toBe('sfx.hit');
    expect(policy.immediateKey?.({ type: 'cue', cue: 'sfx.hit', pan: -1 })).toBe('sfx.hit');
    for (const event of [{ type: 'music', track: null }, { type: 'score', player: 0, score: 1 }, { type: 'stat', key: 'k', delta: 1 }, { type: 'achievement', id: 'a' }, { type: 'result', outcome: 'win' }] as const) {
      expect(policy.immediateKey?.(event)).toBeNull();
    }
    policy.deliver({ type: 'score', player: 0, score: 1 }, 4, true);
    expect(seen).toEqual(['score@4:true']);
  });
});

// ─── syncTestGame ────────────────────────────────────────────────────────────────────────────────

describe('syncTestGame()', () => {
  const bots = (seats: number): GameOpts => optsFor(seats, [], -1);

  it('passes rollback-safe games', () => {
    expect(syncTestGame({ game: duel, seed: 1, frames: 600, opts: bots(2) })).toEqual([]);
    expect(syncTestGame({ game: duel, seed: 2, frames: 300, opts: bots(2), distance: 7 })).toEqual([]);
    expect(syncTestGame({ game: tugGame(4), seed: 3, frames: 900, opts: bots(4), distance: 3 })).toEqual([]);
    // Scripted inputs instead of bots.
    const pick = heldBits(6);
    expect(syncTestGame({ game: tugGame(3), seed: 4, frames: 600, opts: optsFor(3, [0, 1, 2], 0), input: (player) => pick(player) })).toEqual([]);
  });

  it('catches a module-level counter leaking into step()', () => {
    const problems = syncTestGame({ game: leakyDuel(), seed: 1, frames: 300, opts: bots(2) });
    expect(problems.length).toBeGreaterThan(0);
    // The leak only shows once a punch lands, which takes the two bots a while.
    expect(problems[0]).toMatchObject({ kind: 'desync' });
  });

  it('catches state that snapshot() leaves out', () => {
    const problems = syncTestGame({ game: tugGame(2, 'rng-not-saved'), seed: 1, frames: 200, opts: bots(2) });
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.map((p) => p.kind)).toContain('desync');
  });

  it('catches a restore() that loses what snapshot() wrote', () => {
    const problems = syncTestGame({ game: tugGame(2, 'restore-forgets-over'), seed: 1, frames: 1200, opts: bots(2) });
    expect(problems.length).toBeGreaterThan(0);
    expect(problems[0]).toMatchObject({ kind: 'save-load' });
    // Nothing is wrong until somebody has won.
    expect(problems[0]!.frame).toBeGreaterThan(300);
  });
});

// ─── createRollbackMatch ─────────────────────────────────────────────────────────────────────────

describe('createRollbackMatch()', () => {
  it("has the shape of the game host's Match", () => {
    const network = createSimNetwork({ now: () => 0, seed: 1 });
    const match = createRollbackMatch({ game: duel, seed: 1, opts: optsFor(2, [0, 1], 0), localPlayer: 0, remotes: [{ player: 1, link: network.endpoint(0, 1) }], now: () => 0 });
    // The assignment is the test: it must compile.
    const asHostMatch: Match<DuelState, DuelInput> = match;
    expect(asHostMatch.strictInputs).toBe(true);
    expect(asHostMatch.frame).toBe(0);
    expect(asHostMatch.botSeats).toEqual([]);
    expect(asHostMatch.game).toBe(duel);
    expect(asHostMatch.state.hp[0]).toBe(9);
    // simHz comes from the game.
    expect(match.session.inputDelay).toBe(1);
    expect(match.lastAdvance).toBeUndefined();
  });

  it('keeps two computers on one duel over a rough link, equal to a local run of the same inputs', () => {
    const t = table(duel, 2, [0, 1], { conditions: roughLink });
    expect(t.runUntil(() => t.seats.every((s) => s.match.session.confirmedFrame >= 3000), 120_000)).toBe(true);
    const [a, b] = [t.seat(0), t.seat(1)];
    expect(a.confirmed.slice(0, 3000)).toEqual(b.confirmed.slice(0, 3000));
    expect(a.hashes.slice(0, 3000)).toEqual(b.hashes.slice(0, 3000));
    const reference = straightRun(duel, 5, optsFor(2, [0, 1], 0), a.confirmed.slice(0, 3000));
    expect(a.hashes.slice(0, 3000)).toEqual(reference.hashes);
    for (const seat of t.seats) {
      expect(seat.net.filter((e) => e.type !== 'input-delay')).toEqual([]);
      const stats = seat.match.session.stats;
      expect(stats.rollbacks).toBeGreaterThan(20);
      expect(stats.desyncs).toBe(0);
      // Every hit of the confirmed match was heard; what else was heard is counted as a ghost.
      const referenceCues = reference.events.flat().length;
      expect(referenceCues).toBeGreaterThan(15);
      const heard = seat.events.length;
      expect(heard).toBeGreaterThanOrEqual(referenceCues);
      expect(heard - referenceCues).toBeLessThanOrEqual(stats.ghostEffects + 8);
    }
  });

  it('delivers scores and the result once, in order, on every computer of a four-seat match with a bot', () => {
    const game = tugGame(4);
    const t = table(game, 4, [0, 1, 3], { conditions: roughLink, seed: 8 });
    expect(t.seats.map((s) => s.match.botSeats)).toEqual([[2], [2], [2]]);
    expect(t.runUntil(() => t.seats.every((s) => s.match.session.confirmedFrame >= 2500), 120_000)).toBe(true);
    const frames = Math.min(...t.seats.map((s) => s.match.session.confirmedFrame)) + 1;
    const reference = straightRun(game, 8, optsFor(4, [0, 1, 3], 0), t.seat(0).confirmed.slice(0, frames));
    const referenceOthers = othersOf(reference.events.flat());
    expect(referenceOthers.filter((e) => e.type === 'result')).toHaveLength(1);
    expect(referenceOthers.filter((e) => e.type === 'score').length).toBeGreaterThan(40);
    for (const seat of t.seats) {
      expect(seat.hashes.slice(0, frames)).toEqual(reference.hashes);
      // The bot's seat is in sync through every rollback: its inputs are part of the confirmed hash.
      const delivered = othersOf(seat.events.map((e) => e.event));
      // A seat may be a few confirmed frames ahead of the slowest: compare what both have.
      expect(delivered.slice(0, referenceOthers.length)).toEqual(referenceOthers);
      expect(delivered.filter((e) => e.type === 'result')).toHaveLength(1);
      expect(seat.match.session.stats.rollbacks).toBeGreaterThan(20);
      const cues = cuesOf(seat.events.map((e) => e.event)).length;
      const referenceCues = cuesOf(reference.events.flat()).length;
      expect(referenceCues).toBeGreaterThan(100);
      expect(cues).toBeGreaterThanOrEqual(referenceCues);
    }
  });

  it('hears each cue once and nothing else when no guess is ever wrong', () => {
    const game = tugGame(2);
    const t = table(game, 2, [0, 1], { conditions: { latencyMs: 4 }, seed: 12 });
    expect(t.runUntil(() => t.seats.every((s) => s.match.session.confirmedFrame >= 900), 60_000)).toBe(true);
    for (const seat of t.seats) {
      expect(seat.match.session.stats.rollbacks).toBe(0);
      const frames = seat.match.session.confirmedFrame + 1;
      const reference = straightRun(game, 12, optsFor(2, [0, 1], 0), seat.confirmed.slice(0, frames));
      // Cues come out on the tick their frame is first simulated, the rest a few ticks later; apart they are equal.
      const mine = seat.events.map((e) => e.event);
      const predictedCues = seat.match.frame - frames;
      expect(cuesOf(mine).slice(0, cuesOf(reference.events.flat()).length)).toEqual(cuesOf(reference.events.flat()));
      expect(cuesOf(mine).length - cuesOf(reference.events.flat()).length).toBeLessThanOrEqual(predictedCues * 2);
      expect(othersOf(mine)).toEqual(othersOf(reference.events.flat()));
    }
  });

  it('with confirmedCues hears exactly the confirmed match and not one cue more, however rough the link', () => {
    const game = tugGame(3);
    const t = table(game, 3, [0, 1, 2], { conditions: roughLink, seed: 14, match: { confirmedCues: true } });
    expect(t.runUntil(() => t.seats.every((s) => s.match.session.confirmedFrame >= 2000), 120_000)).toBe(true);
    for (const seat of t.seats) {
      const frames = seat.match.session.confirmedFrame + 1;
      const reference = straightRun(game, 14, optsFor(3, [0, 1, 2], 0), seat.confirmed.slice(0, frames));
      expect(seat.match.session.stats.rollbacks).toBeGreaterThan(20);
      expect(seat.match.session.stats.ghostEffects).toBe(0);
      expect(cuesOf(reference.events.flat()).length).toBeGreaterThan(100);
      // Every event, cues included, in the order of the confirmed timeline.
      expect(seat.events.map((e) => e.event)).toEqual(reference.events.flat());
    }
  });

  it('takes one input per tick for the local seat only: queued, then sampled, then scripted', () => {
    const t = table(tugGame(2), 2, [0, 1], { input: () => 0, match: { config: { checksumInterval: 1, inputDelay: { min: 0, max: 0 } } } });
    const match = t.seat(0).match;
    match.queue(0, 1);
    match.queue(0, 2);
    match.queue(1, 7);
    expect(match.queued).toBe(2);
    match.step();
    expect(match.queued).toBe(0);
    expect(match.lastInputs).toEqual([{ player: 0, input: 2 }, { player: 1, input: 0 }]);
    match.queue(0, 1);
    match.step({ sampled: { player: 0, input: 3 } });
    expect(match.lastInputs[0]).toEqual({ player: 0, input: 3 });
    match.queue(0, 1);
    match.step({ sampled: { player: 0, input: null } });
    expect(match.lastInputs[0]).toEqual({ player: 0, input: 1 });
    match.step({ sampled: { player: 0, input: 3 }, scripted: [{ player: 1, input: 6 }, { player: 0, input: 5 }] });
    expect(match.lastInputs[0]).toEqual({ player: 0, input: 5 });
    match.queue(0, 4);
    match.clearQueue();
    match.step({ sampled: { player: 1, input: 7 } });
    expect(match.lastInputs).toEqual([{ player: 0, input: 0 }, { player: 1, input: 0 }]);
    expect(match.frame).toBe(5);
  });

  it('says when a tick waited, and its frame does not grow', () => {
    const t = table(duel, 2, [0, 1]);
    t.seat(1).frozen = true;
    t.run(400);
    const match = t.seat(0).match;
    expect(match.frame).toBe(8);
    expect(match.lastAdvance).toEqual({ advanced: false, wait: 'prediction', frame: 8, resimulated: 0 });
    expect(match.session.status).toBe('stalled');
    t.seat(1).frozen = false;
    t.run(400);
    expect(match.lastAdvance).toMatchObject({ advanced: true, wait: 'none' });
    expect(match.frame).toBeGreaterThan(20);
  });

  it('does not swallow a key press sampled on a tick that waited, but drops what was pressed during a long stand-still', () => {
    const pressAfter = (waitTicks: number): number[] => {
      const inputs = [0, 0];
      const t = table(tugGame(2), 2, [0, 1], { input: (player) => inputs[player]! });
      const tick = (): void => t.run(FRAME_MS);
      const mine = t.seat(0);
      t.seat(1).frozen = true;
      for (let i = 0; i < 8; i++) tick();
      expect(mine.match.frame).toBe(8);
      // The press lands on a tick the session spends at its prediction limit.
      inputs[0] = 4;
      tick();
      expect(mine.match.lastAdvance).toMatchObject({ advanced: false, wait: 'prediction' });
      inputs[0] = 0;
      for (let i = 1; i < waitTicks; i++) tick();
      expect(mine.match.frame).toBe(8);
      t.seat(1).frozen = false;
      for (let i = 0; i < 40; i++) tick();
      expect(mine.match.frame).toBeGreaterThan(30);
      // Both computers agree on what seat 0 did.
      const frames = Math.min(mine.match.session.confirmedFrame, t.seat(1).match.session.confirmedFrame) + 1;
      expect(t.seat(1).confirmed.slice(0, frames)).toEqual(mine.confirmed.slice(0, frames));
      return mine.confirmed.slice(0, frames).map((frameInputs) => frameInputs[0]!);
    };
    // A short wait: the press comes out once, on the first frame that could take it (frame 8, plus the input delay of 1).
    const short = pressAfter(3);
    expect(short.filter((input) => input === 4)).toHaveLength(1);
    expect(short.indexOf(4)).toBe(9);
    // Ten ticks of stand-still: it is gone.
    expect(pressAfter(10).filter((input) => input === 4)).toHaveLength(0);
  });

  it('keeps the local input on time: the line of waiting inputs empties when a sample repeats', () => {
    const inputs = [0, 0];
    const t = table(tugGame(2), 2, [0, 1], { input: (player) => inputs[player]! });
    const tick = (): void => t.run(FRAME_MS);
    const mine = t.seat(0);
    t.seat(1).frozen = true;
    for (let i = 0; i < 8; i++) tick();
    // Two ticks waited with two different inputs, then a third input held from the tick it steps again.
    inputs[0] = 1;
    tick();
    inputs[0] = 2;
    tick();
    t.seat(1).frozen = false;
    tick();
    inputs[0] = 3;
    for (let i = 0; i < 30; i++) tick();
    const frames = mine.match.session.confirmedFrame + 1;
    const seat0 = mine.confirmed.slice(0, frames).map((frameInputs) => frameInputs[0]!);
    // 1 and 2 each for one frame, in order, then 3 for good: nothing lost, nothing repeated, one tick late at most.
    const from = seat0.indexOf(1);
    expect(from).toBeGreaterThanOrEqual(9);
    expect(seat0.slice(from, from + 6)).toEqual([1, 2, 3, 3, 3, 3]);
    expect(new Set(seat0.slice(from + 2))).toEqual(new Set([3]));
    // And the input sampled now is the one applied now.
    inputs[0] = 5;
    tick();
    inputs[0] = 6;
    const frame = mine.match.frame;
    tick();
    tick();
    tick();
    t.run(200);
    const later = mine.confirmed.map((frameInputs) => frameInputs[0]!);
    // Sampled on the tick that simulated `frame`: applied `inputDelay` (1) frames later.
    expect(later[frame]).toBe(5);
    expect(later[frame + 1]).toBe(6);
  });

  it('poll() keeps a paused computer in the match and holds its events for the next step', () => {
    const game = tugGame(2);
    const t = table(game, 2, [0, 1], { conditions: { latencyMs: 5 }, input: () => 7 });
    t.run(500);
    const paused = t.seat(1);
    paused.frozen = true;
    const before = paused.events.length;
    const frame = paused.match.frame;
    const until = t.timeMs + 4000;
    t.runUntil(() => {
      paused.match.poll();
      return t.timeMs >= until;
    }, 5000);
    expect(paused.match.frame).toBe(frame);
    expect(paused.events).toHaveLength(before);
    expect(t.seat(0).net.filter((e) => e.type !== 'input-delay')).toEqual([]);
    expect(t.seat(0).match.session.status).toBe('stalled');
    paused.frozen = false;
    t.run(1000);
    expect(t.seat(0).match.session.status).toBe('running');
    // The frames confirmed while it only polled gave their scores on its first step back.
    const frames = Math.min(...t.seats.map((s) => s.match.session.confirmedFrame)) + 1;
    const reference = straightRun(game, 5, optsFor(2, [0, 1], 0), paused.confirmed.slice(0, frames));
    expect(othersOf(paused.events.map((e) => e.event)).slice(0, othersOf(reference.events.flat()).length)).toEqual(othersOf(reference.events.flat()));
    expect(t.seat(0).hashes.slice(0, frames)).toEqual(paused.hashes.slice(0, frames));
  });

  it('idles a seat on the neutral input when its player leaves', () => {
    const t = table(tugGame(3), 3, [0, 1, 2], { conditions: roughLink });
    t.run(1500);
    t.seat(2).match.close();
    t.seat(2).frozen = true;
    t.run(3000);
    const finals = [0, 1].map((p) => t.seat(p).net.filter((e) => e.type === 'peer-final'));
    expect(finals[0]).toHaveLength(1);
    expect(finals[1]).toEqual(finals[0]);
    const last = (finals[0]![0] as Extract<RollbackEvent, { type: 'peer-final' }>).lastFrame;
    const frames = Math.min(t.seat(0).match.session.confirmedFrame, t.seat(1).match.session.confirmedFrame) + 1;
    expect(frames).toBeGreaterThan(last + 100);
    expect(new Set(t.seat(0).confirmed.slice(last + 1, frames).map((inputs) => inputs[2]))).toEqual(new Set([0]));
    expect(t.seat(0).hashes.slice(0, frames)).toEqual(t.seat(1).hashes.slice(0, frames));
    expect(t.seat(2).match.session.status).toBe('closed');
    expect(t.seat(2).match.step()).toEqual([]);
  });

  it('hands the seat to the same bot at the same frame on every computer left (botTakeOver)', () => {
    const game = tugGame(3);
    const t = table(game, 3, [0, 1, 2], { conditions: roughLink, match: { botTakeOver: true } });
    t.run(1500);
    // This one just vanishes: the two left find out by its silence and settle its last frame between them.
    t.seat(2).frozen = true;
    t.run(6000);
    const finals = [0, 1].map((p) => t.seat(p).net.filter((e) => e.type === 'peer-final'));
    expect(finals[0]).toHaveLength(1);
    expect(finals[1]).toEqual(finals[0]);
    const last = (finals[0]![0] as Extract<RollbackEvent, { type: 'peer-final' }>).lastFrame;
    const frames = Math.min(t.seat(0).match.session.confirmedFrame, t.seat(1).match.session.confirmedFrame) + 1;
    expect(frames).toBeGreaterThan(last + 150);
    expect(t.seat(0).hashes.slice(0, frames)).toEqual(t.seat(1).hashes.slice(0, frames));
    for (const p of [0, 1]) expect(t.seat(p).match.session.stats.desyncs).toBe(0);

    // A straight run that hands the seat over at the same frame gives the same states …
    const sim = gameSim({ game, seed: 5, opts: optsFor(3, [0, 1, 2], 0) });
    sim.takeOver(2, last + 1);
    const botInputs: number[] = [];
    for (let frame = 0; frame < frames; frame++) {
      sim.step(t.seat(0).confirmed[frame]!, frame);
      if (frame > last) botInputs.push(sim.lastInputs[2]!.input);
      sim.save();
      expect(sim.hash(), `frame ${frame}`).toBe(t.seat(0).hashes[frame]);
    }
    // … and the bot really plays: its seat is not idling.
    expect(new Set(botInputs).size).toBeGreaterThan(4);
    // The session's own record of the seat is the neutral input: the bot lives in the simulation.
    expect(new Set(t.seat(0).confirmed.slice(last + 1, frames).map((inputs) => inputs[2]))).toEqual(new Set([0]));
  });
});

// ─── Through the game host ───────────────────────────────────────────────────────────────────────

const DUEL_KEYMAP: Keymap = {
  context: 'game:duel',
  actions: [
    { id: 'duel.left', label: 'Left', group: 'nav' },
    { id: 'duel.right', label: 'Right', group: 'nav' },
    { id: 'duel.punch', label: 'Punch', group: 'primary' },
  ],
  bindings: [
    { action: 'duel.left', chords: [parseChord('code:a')] },
    { action: 'duel.right', chords: [parseChord('code:d')] },
    { action: 'duel.punch', chords: [parseChord('space')] },
  ],
};

describe('startGameSession() with createRollbackMatch', () => {
  function lanPair(conditions: LinkConditions = { latencyMs: 5 }, game: GameModule<DuelState, DuelInput> = duel) {
    const clock = manualClock();
    const network = createSimNetwork({ now: clock.now, seed: 4, conditions });
    const hosts = [0, 1].map((player) => {
      const display = fakeDisplay(createTextSurface(40, 8));
      const input = fakeInput();
      const audio = recordingAudio();
      const net: RollbackEvent[] = [];
      const hashes: number[] = [];
      const dispatched: GameEvent[] = [];
      let match: RollbackMatch<DuelState, DuelInput> | undefined;
      const session: GameSession<DuelState> = startGameSession<DuelState, DuelInput>({
        game,
        seed: 77,
        opts: optsFor(2, [0, 1], player),
        clock,
        display,
        input,
        tracker: fakeTracker([DUEL_KEYMAP]),
        inputCaps: TIER_A_INPUT,
        viewport: rect(0, 0, 40, 8),
        theme: TEST_THEME,
        audio,
        menuOnBlur: false,
        hooks: { onEvent: (event) => dispatched.push(event) },
        createMatch: (o) =>
          (match = createRollbackMatch({
            ...o,
            localPlayer: player,
            remotes: [{ player: 1 - player, link: network.endpoint(player, 1 - player) }],
            now: clock.now,
            config: { checksumInterval: 1 },
            onEvent: (event) => net.push(event),
            onConfirmed: (frame, _inputs, hash) => {
              if (hash !== undefined) hashes[frame] = hash;
            },
          })),
      });
      // No keep-alive here: the game host polls a paused networked match itself (session.ts NetMatchHooks).
      return { player, session, display, input, audio, net, hashes, dispatched, match: match! };
    });
    clock.flush();
    return { clock, network, hosts };
  }

  it('runs a LAN duel through the unchanged loop, input, audio and rendering of the game host', () => {
    const { clock, hosts } = lanPair();
    const [a, b] = [hosts[0]!, hosts[1]!];
    expect(a.match.session.status).toBe('running');
    // Walk towards each other, then both punch a few times.
    a.input.emit(key('d'));
    b.input.emit(key('a'));
    clock.advance(50);
    a.input.emit(key('d', { action: 'release' }));
    b.input.emit(key('a', { action: 'release' }));
    for (let i = 0; i < 6; i++) {
      clock.advance(100);
      a.input.emit(key('space'));
      clock.advance(100);
      b.input.emit(key('space'));
    }
    clock.advance(500);
    // 1.75 s at 60 Hz, and neither waited on the other.
    for (const host of hosts) {
      expect(host.session.frame).toBeGreaterThanOrEqual(104);
      expect(host.session.frame).toBeLessThanOrEqual(106);
      expect(host.match.session.stats.stalledTicks).toBe(0);
      expect(host.net.filter((e) => e.type !== 'input-delay')).toEqual([]);
      expect(host.match.session.stats.desyncs).toBe(0);
    }
    const confirmed = Math.min(a.hashes.length, b.hashes.length);
    expect(confirmed).toBeGreaterThan(95);
    expect(a.hashes.slice(0, confirmed)).toEqual(b.hashes.slice(0, confirmed));
    // Punches landed, and both heard every one of them exactly once through the host's audio port.
    const hpLost = 18 - a.session.state.hp[0]! - a.session.state.hp[1]!;
    expect(hpLost).toBeGreaterThanOrEqual(6);
    for (const host of hosts) {
      expect(host.audio.cues.filter((c) => c.id === 'sfx.hit')).toHaveLength(hpLost);
      expect(host.dispatched.filter((e) => e.type === 'cue')).toHaveLength(hpLost);
    }
    // Nothing is held now: both screens show the same match.
    expect(a.display.last).toBe(b.display.last);
    expect(a.display.last).toContain(`hp ${a.session.state.hp[0]}/${a.session.state.hp[1]}`);
    for (const host of hosts) host.session.stop();
  });

  it('survives one side sitting in its pause menu, and a restart builds a new rollback match', () => {
    const { clock, hosts } = lanPair();
    const [a, b] = [hosts[0]!, hosts[1]!];
    clock.advance(500);
    b.session.openMenu();
    const frame = b.session.frame;
    clock.advance(4000);
    expect(b.session.frame).toBe(frame);
    // The other side ran to its prediction limit and waits there, connected.
    expect(a.session.frame).toBeLessThanOrEqual(frame + 9);
    expect(a.match.session.status).toBe('stalled');
    expect(a.net.filter((e) => e.type !== 'input-delay')).toEqual([]);
    b.session.closeMenu();
    clock.advance(1000);
    expect(a.match.session.status).toBe('running');
    expect(b.session.frame).toBeGreaterThan(frame + 50);
    const confirmed = Math.min(a.hashes.length, b.hashes.length);
    expect(confirmed).toBeGreaterThan(frame + 40);
    expect(a.hashes.slice(0, confirmed)).toEqual(b.hashes.slice(0, confirmed));

    // Leaving says goodbye: the other side drops it at once and plays on.
    b.match.close();
    b.session.stop();
    clock.advance(200);
    expect(a.net.filter((e) => e.type === 'peer-gone')).toEqual([{ type: 'peer-gone', player: 1, reason: 'bye' }]);
    expect(a.match.session.status).toBe('running');
    a.session.stop();
  });

  it('keeps a paused host connected for any pause reason, with nobody else polling', () => {
    const { clock, hosts } = lanPair();
    const [a, b] = [hosts[0]!, hosts[1]!];
    clock.advance(500);
    // The embedder's pause, then lost focus on top of it, together far longer than the 2 s timeout.
    b.session.pause();
    clock.advance(1500);
    b.input.emit({ type: 'focus', focused: false, time: clock.now() });
    clock.advance(3000);
    b.session.resume();
    clock.advance(1500);
    expect(b.session.pausedBy.has('focus')).toBe(true);
    expect(a.match.session.status).toBe('stalled');
    expect(a.net.filter((e) => e.type !== 'input-delay')).toEqual([]);
    expect(b.net.filter((e) => e.type !== 'input-delay')).toEqual([]);
    const frame = b.session.frame;
    b.input.emit({ type: 'focus', focused: true, time: clock.now() });
    clock.advance(1000);
    expect(a.match.session.status).toBe('running');
    expect(b.session.frame).toBeGreaterThan(frame + 50);
    // Unpaused, the host polls no more: the keep-alive timer is gone, only the loop ticks.
    const confirmed = Math.min(a.hashes.length, b.hashes.length);
    expect(a.hashes.slice(0, confirmed)).toEqual(b.hashes.slice(0, confirmed));
    for (const host of hosts) host.session.stop();
    expect(clock.pending).toBe(0);
  });

  it('never lets the loop sleep on idle() under a networked match', () => {
    // A game that would idle at once (a waiting screen, say): solo it sleeps, on LAN it must tick on.
    const sleepy: GameModule<DuelState, DuelInput> = { ...duel, idle: () => true };
    const { clock, hosts } = lanPair({ latencyMs: 5 }, sleepy);
    clock.advance(4000);
    for (const host of hosts) {
      expect(host.session.frame).toBeGreaterThan(230);
      expect(host.net.filter((e) => e.type !== 'input-delay')).toEqual([]);
      expect(host.match.session.status).toBe('running');
    }
    for (const host of hosts) host.session.stop();
  });

  it('says goodbye when the session ends, so the peer drops the seat at once', () => {
    const { clock, hosts } = lanPair();
    const [a, b] = [hosts[0]!, hosts[1]!];
    clock.advance(500);
    b.session.stop();
    expect(b.match.session.status).toBe('closed');
    clock.advance(200);
    expect(a.net.filter((e) => e.type === 'peer-gone')).toEqual([{ type: 'peer-gone', player: 1, reason: 'bye' }]);
    a.session.stop();
  });
});
