/**
 * Deterministic simulation harness: run a game headless for N steps with scripted inputs and hash its
 * state, for determinism tests now and for lockstep and rollback sync tests later (report 05 §4.8,
 * §5.5: "sync-test for rollback; cross-runtime hash CI for determinism").
 *
 * Everything runs through the same match core as the live host (`createMatch`), so inputs, bots and
 * event draining happen in exactly the order a real session applies them.
 */

import type { DemoInput, GameEvent, GameMeta, GameModule, GameOpts, InputCodec, SeatInput } from '../contracts/index.js';
import { MAX_SNAPSHOT_BYTES, hash32 } from '../contracts/index.js';
import { createMatch } from './match.js';

// ─── Hashing ─────────────────────────────────────────────────────────────────────────────────────

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
/** Float64 bytes are hashed little-endian on every machine. */
const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** Incremental FNV-1a over a canonical byte encoding of plain data. */
class CanonicalHasher {
  h = FNV_OFFSET;
  private readonly f64 = new Float64Array(1);
  private readonly f64Bytes = new Uint8Array(this.f64.buffer);
  private readonly seen = new Set<object>();

  byte(b: number): void {
    this.h = Math.imul(this.h ^ (b & 0xff), FNV_PRIME);
  }

  u32(v: number): void {
    this.byte(v);
    this.byte(v >>> 8);
    this.byte(v >>> 16);
    this.byte(v >>> 24);
  }

  string(s: string): void {
    this.u32(s.length);
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      this.byte(c);
      this.byte(c >>> 8);
    }
  }

  number(n: number): void {
    // Little-endian float64 bits, with every NaN folded into one, so -0 and 0 differ (they can
    // diverge later: 1 / -0) but NaN payloads, which engines may not preserve, do not.
    this.f64[0] = Number.isNaN(n) ? Number.NaN : n;
    for (let i = 0; i < 8; i++) this.byte(this.f64Bytes[LITTLE_ENDIAN ? i : 7 - i]!);
  }

  value(v: unknown): void {
    switch (typeof v) {
      case 'undefined':
        this.byte(0);
        return;
      case 'boolean':
        this.byte(v ? 2 : 1);
        return;
      case 'number':
        this.byte(3);
        this.number(v);
        return;
      case 'bigint':
        this.byte(4);
        this.string(v.toString());
        return;
      case 'string':
        this.byte(5);
        this.string(v);
        return;
      case 'function':
      case 'symbol':
        throw new TypeError(`canonicalHash: state must be plain data, found a ${typeof v}`);
      case 'object':
        break;
    }
    if (v === null) {
      this.byte(6);
      return;
    }
    const obj = v as object;
    if (this.seen.has(obj)) throw new TypeError('canonicalHash: state must be plain data, found a cycle');
    this.seen.add(obj);
    try {
      this.object(obj);
    } finally {
      this.seen.delete(obj);
    }
  }

  private object(obj: object): void {
    if (ArrayBuffer.isView(obj)) {
      this.byte(7);
      this.string(obj.constructor.name);
      const bytes = new Uint8Array(obj.buffer, obj.byteOffset, obj.byteLength);
      this.u32(bytes.length);
      for (let i = 0; i < bytes.length; i++) this.byte(bytes[i]!);
      return;
    }
    if (Array.isArray(obj)) {
      this.byte(8);
      this.u32(obj.length);
      for (let i = 0; i < obj.length; i++) this.value(obj[i]);
      return;
    }
    if (obj instanceof Map) {
      // Insertion order is kept: iterating a Map is part of what a step does, so two runs that built
      // the same entries in a different order really are different states.
      this.byte(9);
      this.u32(obj.size);
      for (const [k, val] of obj) {
        this.value(k);
        this.value(val);
      }
      return;
    }
    if (obj instanceof Set) {
      this.byte(10);
      this.u32(obj.size);
      for (const k of obj) this.value(k);
      return;
    }
    // Plain objects: keys sorted, so a state rebuilt by `restore` or `deserialize` in another field
    // order hashes the same as the original.
    this.byte(11);
    const keys = Object.keys(obj).sort();
    this.u32(keys.length);
    for (const k of keys) {
      this.string(k);
      this.value((obj as Record<string, unknown>)[k]);
    }
  }
}

/**
 * A 32-bit hash of plain data (objects, arrays, typed arrays, Maps, Sets, numbers, strings, …):
 * equal data gives equal hashes on every runtime. For games without `snapshot`, where the host has
 * nothing canonical to hash. Throws on functions, symbols and cycles: game state must be plain data.
 */
export function canonicalHash(value: unknown): number {
  const h = new CanonicalHasher();
  h.value(value);
  return h.h >>> 0;
}

/**
 * The desync hash of a game state (contracts/game.ts `hash`): the game's own `hash`, else
 * `hash32(snapshot(state))`, else `canonicalHash(state)`.
 */
export function stateHash<S>(game: Pick<GameModule<S, unknown>, 'hash' | 'snapshot'>, state: S): number {
  if (game.hash !== undefined) return game.hash(state) >>> 0;
  if (game.snapshot !== undefined) return hash32(game.snapshot(state));
  return canonicalHash(state);
}

// ─── Running ─────────────────────────────────────────────────────────────────────────────────────

/** Scripted inputs: a recording, or a function producing each step's inputs. */
export type SimScript<S, I> = readonly DemoInput<I>[] | ((frame: number, state: S) => readonly SeatInput<I>[] | undefined);

/** An event and the step that produced it. */
export interface TaggedEvent {
  readonly frame: number;
  readonly event: GameEvent;
}

/** Options for `runSimulation`. */
export interface SimulationOptions<S, I> {
  readonly game: GameModule<S, I>;
  readonly seed: number;
  /** Steps to run. */
  readonly steps: number;
  /** Match options; missing fields come from `simulationOpts`. */
  readonly opts?: Partial<GameOpts>;
  readonly inputs?: SimScript<S, I>;
  /** Drive 'bot' and 'provider' seats with `game.bot` (default true). */
  readonly bots?: boolean;
  /** Record a hash after every `hashEvery` steps (default 0: only the final hash). */
  readonly hashEvery?: number;
  /** Called after every step with the events it produced. */
  readonly onStep?: (state: S, frame: number, events: readonly GameEvent[]) => void;
}

/** What `runSimulation` returns. */
export interface SimulationResult<S, I> {
  readonly state: S;
  /** Steps run. */
  readonly frames: number;
  /** Hash of the final state. */
  readonly hash: number;
  /** Hashes recorded every `hashEvery` steps: `frame` is the step just completed. */
  readonly hashes: readonly { readonly frame: number; readonly hash: number }[];
  readonly events: readonly TaggedEvent[];
  /** The inputs each step applied, in order (feed them back to reproduce the run without bots). */
  readonly inputs: readonly (readonly SeatInput<I>[])[];
}

/**
 * Default match options for headless runs: solo, seat 0 local plus bots for the rest of
 * `players.min`, an 80×24 viewport, no options, no perks.
 */
export function simulationOpts(game: { readonly meta: GameMeta }, partial: Partial<GameOpts> = {}): GameOpts {
  const count = Math.max(1, game.meta.players.min);
  const seats =
    partial.seats ??
    Array.from({ length: count }, (_, i) => (i === 0 ? { kind: 'local' as const, name: 'Player' } : { kind: 'bot' as const, name: `Bot ${i}`, level: 'normal' as const }));
  return {
    mode: partial.mode ?? (count > 1 ? 'vs-ai' : 'solo'),
    seats,
    viewport: partial.viewport ?? { width: 80, height: 24 },
    options: partial.options ?? {},
    perks: partial.perks ?? [],
    ...(partial.best !== undefined ? { best: partial.best } : {}),
  };
}

/** Groups a recording by frame. */
function scriptOf<S, I>(script: SimScript<S, I> | undefined): (frame: number, state: S) => readonly SeatInput<I>[] | undefined {
  if (script === undefined) return () => undefined;
  if (typeof script === 'function') return script;
  const byFrame = new Map<number, SeatInput<I>[]>();
  for (const di of script) {
    const list = byFrame.get(di.frame) ?? [];
    list.push({ player: di.player, input: di.input });
    byFrame.set(di.frame, list);
  }
  return (frame) => byFrame.get(frame);
}

/** Runs `steps` steps headless and hashes the result. */
export function runSimulation<S, I>(options: SimulationOptions<S, I>): SimulationResult<S, I> {
  const { game } = options;
  if (!(Number.isInteger(options.steps) && options.steps >= 0)) throw new RangeError(`steps must be an integer ≥ 0, got ${options.steps}`);
  const opts = simulationOpts(game, options.opts);
  const match = createMatch({ game, seed: options.seed, opts, bots: options.bots !== false });
  const script = scriptOf(options.inputs);
  const hashEvery = options.hashEvery ?? 0;
  const hashes: { frame: number; hash: number }[] = [];
  const events: TaggedEvent[] = [];
  const inputs: (readonly SeatInput<I>[])[] = [];
  for (let i = 0; i < options.steps; i++) {
    const frame = match.frame;
    const scripted = script(frame, match.state);
    const stepEvents = match.step(scripted !== undefined ? { scripted } : undefined);
    inputs.push(match.lastInputs);
    for (const event of stepEvents) events.push({ frame, event });
    options.onStep?.(match.state, frame, stepEvents);
    if (hashEvery > 0 && (frame + 1) % hashEvery === 0) hashes.push({ frame, hash: stateHash(game, match.state) });
  }
  return { state: match.state, frames: match.frame, hash: stateHash(game, match.state), hashes, events, inputs };
}

/** Where two runs that should be identical first differ. */
export interface DeterminismReport {
  readonly ok: boolean;
  /** First step after which the hashes differ. */
  readonly frame?: number;
  readonly hashes?: readonly [number, number];
}

/**
 * Runs the same simulation twice, hashing after every step, and reports the first step where the two
 * runs differ. Catches `Math.random`, clocks, module-level state and iteration over unordered input.
 */
export function checkDeterminism<S, I>(options: Omit<SimulationOptions<S, I>, 'hashEvery' | 'onStep'>): DeterminismReport {
  const a = runSimulation({ ...options, hashEvery: 1 });
  const b = runSimulation({ ...options, hashEvery: 1 });
  for (let i = 0; i < a.hashes.length; i++) {
    const ha = a.hashes[i]!;
    const hb = b.hashes[i]!;
    if (ha.hash !== hb.hash) return { ok: false, frame: ha.frame, hashes: [ha.hash, hb.hash] };
  }
  return { ok: true };
}

// ─── Rollback sync test ──────────────────────────────────────────────────────────────────────────

/** Options for `rollbackSyncTest`. */
export interface SyncTestOptions<S, I> extends Omit<SimulationOptions<S, I>, 'hashEvery' | 'onStep'> {
  /** Frames rolled back and re-simulated at every check (GGPO's sync test uses 1–8; default 7). */
  readonly distance?: number;
  /** Check every this many steps (default 1). */
  readonly every?: number;
}

/** A problem `rollbackSyncTest` found. */
export interface SyncTestProblem {
  readonly frame: number;
  readonly kind: 'desync' | 'snapshot-size' | 'snapshot-not-canonical' | 'restore-threw';
  readonly detail: string;
}

/**
 * GGPO-style sync test for rollback games (report 05 §4.6): run forward recording a snapshot before
 * every step and the inputs each step applied; at every check, restore the snapshot from `distance`
 * steps back, re-simulate with the same inputs and compare state hashes and snapshot bytes with the
 * forward run. Also checks every snapshot fits MAX_SNAPSHOT_BYTES and that `snapshot(restore(b))`
 * gives back `b` (canonical bytes). Returns the problems found (empty when the game is rollback-safe).
 */
export function rollbackSyncTest<S, I>(options: SyncTestOptions<S, I>): SyncTestProblem[] {
  const { game } = options;
  const snapshot = game.snapshot;
  const restore = game.restore;
  if (snapshot === undefined || restore === undefined) throw new Error(`${game.meta.id} has no snapshot()/restore(): it cannot roll back`);
  const distance = options.distance ?? 7;
  const every = options.every ?? 1;
  if (!(Number.isInteger(distance) && distance >= 1)) throw new RangeError('distance must be an integer ≥ 1');

  const opts = simulationOpts(game, options.opts);
  const match = createMatch({ game, seed: options.seed, opts, bots: options.bots !== false });
  const script = scriptOf(options.inputs);
  const before: Uint8Array[] = [];
  const after: Uint8Array[] = [];
  const applied: (readonly SeatInput<I>[])[] = [];
  const problems: SyncTestProblem[] = [];
  const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

  for (let i = 0; i < options.steps; i++) {
    const frame = match.frame;
    const snap = snapshot(match.state);
    before[frame] = snap;
    if (snap.length > MAX_SNAPSHOT_BYTES) problems.push({ frame, kind: 'snapshot-size', detail: `${snap.length} bytes > ${MAX_SNAPSHOT_BYTES}` });
    try {
      const again = snapshot(restore(snap));
      if (!same(again, snap)) problems.push({ frame, kind: 'snapshot-not-canonical', detail: 'snapshot(restore(b)) differs from b' });
    } catch (error) {
      problems.push({ frame, kind: 'restore-threw', detail: String(error) });
      return problems;
    }
    const scripted = script(frame, match.state);
    match.step(scripted !== undefined ? { scripted } : undefined);
    applied[frame] = match.lastInputs;
    after[frame] = snapshot(match.state);

    if (frame + 1 < distance || (frame + 1) % every !== 0) continue;
    const from = frame + 1 - distance;
    const replay = restore(before[from]!);
    for (let f = from; f <= frame; f++) {
      game.step(replay, applied[f]!, f);
      game.events?.drain(replay);
    }
    const expected = stateHash(game, match.state);
    const actual = stateHash(game, replay);
    if (expected !== actual || !same(snapshot(replay), after[frame]!)) {
      problems.push({ frame, kind: 'desync', detail: `re-simulating ${distance} steps from frame ${from} gave hash ${actual}, expected ${expected}` });
    }
  }
  return problems;
}

// ─── Input codecs ────────────────────────────────────────────────────────────────────────────────

/**
 * Checks an input codec against sample inputs (and its `neutral`): every input must survive
 * encode → decode unchanged (compared with `canonicalHash`), report the bytes it wrote, and use
 * exactly `codec.size` bytes when the codec is fixed-size. Returns readable problems.
 */
export function checkInputCodec<I>(codec: InputCodec<I>, samples: readonly I[]): string[] {
  const problems: string[] = [];
  const buffer = new ArrayBuffer(4096);
  for (const input of [codec.neutral, ...samples]) {
    const view = new DataView(buffer);
    const label = JSON.stringify(input) ?? String(input);
    let written: number;
    try {
      written = codec.encode(input, view, 3);
    } catch (error) {
      problems.push(`encode(${label}) threw: ${String(error)}`);
      continue;
    }
    if (codec.size > 0 && written !== codec.size) problems.push(`encode(${label}) wrote ${written} bytes, codec.size is ${codec.size}`);
    try {
      const decoded = codec.decode(view, 3);
      if (decoded.size !== written) problems.push(`decode(${label}) read ${decoded.size} bytes, encode wrote ${written}`);
      if (canonicalHash(decoded.input) !== canonicalHash(input)) problems.push(`${label} decoded as ${JSON.stringify(decoded.input)}`);
    } catch (error) {
      problems.push(`decode(${label}) threw: ${String(error)}`);
    }
  }
  return problems;
}
