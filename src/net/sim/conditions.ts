/**
 * What a simulated link does to datagrams: the knobs of NetSim, a few named profiles, and a one-line
 * text form so a gate tool or a hidden setting can ask for bad weather without code.
 *
 * All times are milliseconds on the simulation's clock; all probabilities are 0…1 per datagram.
 */

/** Periodic stalls: the radio goes away for a moment and everything sent meanwhile arrives late, together. */
export interface SpikeProfile {
  /** Shortest time between the starts of two stalls. */
  readonly everyMs: number;
  /** Random extra time between stalls (uniform 0…this). Default 0. */
  readonly everyJitterMs?: number;
  /** How long a stall holds traffic. */
  readonly durationMs: number;
  /** When the first stall starts, counted from the link's start. Default: one `everyMs` in. */
  readonly firstAtMs?: number;
}

/** A scripted window, counted from the link's start. */
export interface ScriptedWindow {
  readonly atMs: number;
  readonly durationMs: number;
}

/** The conditions of one direction of a link. Everything defaults to a perfect link. */
export interface LinkConditions {
  /** One-way delay. */
  readonly latencyMs?: number;
  /** Each datagram's delay varies by up to this much either way (uniform), never below zero. */
  readonly jitterMs?: number;
  /** Probability that a datagram is lost. */
  readonly loss?: number;
  /** Probability that a datagram arrives twice (the copy takes its own delay). */
  readonly duplicate?: number;
  /** Probability that a datagram is held back `reorderDelayMs` longer, so later ones overtake it. */
  readonly reorder?: number;
  /** The extra delay of a held-back datagram. Default 2 × jitterMs + 20. */
  readonly reorderDelayMs?: number;
  /** Probability that one byte of a datagram is changed on the way (for hostile-input tests). */
  readonly corrupt?: number;
  /** Periodic stalls (the AWDL pattern of report 05 §4.1). */
  readonly spikes?: SpikeProfile;
  /** Scripted stalls: datagrams sent inside a window wait until it ends. */
  readonly stalls?: readonly ScriptedWindow[];
  /** Scripted outages: datagrams sent inside a window are lost. */
  readonly outages?: readonly ScriptedWindow[];
}

/** A perfect link. */
export const CLEAN: LinkConditions = Object.freeze({});

/**
 * The roadmap's spike profile (synthesis §7 Phase 4, report 05 §4.1): on a Mac, AWDL takes the Wi-Fi
 * radio off-channel for about 90 ms every one to two seconds.
 */
export const AWDL_SPIKES: SpikeProfile = Object.freeze({ everyMs: 1000, everyJitterMs: 1000, durationMs: 90 });

/** Named conditions for tests, gates and demos. */
export const NETSIM_PROFILES: Readonly<Record<string, LinkConditions>> = Object.freeze({
  /** Nothing in the way. */
  clean: CLEAN,
  /** A wired LAN. */
  lan: Object.freeze({ latencyMs: 0.3, jitterMs: 0.1 }),
  /** Ordinary home Wi-Fi. */
  wifi: Object.freeze({ latencyMs: 3, jitterMs: 2, loss: 0.01 }),
  /** Wi-Fi on two Macs: the same, with the 90 ms AWDL stalls. */
  awdl: Object.freeze({ latencyMs: 3, jitterMs: 2, loss: 0.01, spikes: AWDL_SPIKES }),
  /** A bad link: slow, lossy, with repeats and overtaking. */
  lossy: Object.freeze({ latencyMs: 40, jitterMs: 20, loss: 0.1, duplicate: 0.03, reorder: 0.05 }),
  /** The worst the transport is tested against: a fifth of all packets lost, repeats, overtaking and stalls. */
  hostile: Object.freeze({ latencyMs: 40, jitterMs: 30, loss: 0.2, duplicate: 0.1, reorder: 0.1, spikes: AWDL_SPIKES }),
});

/** Conditions with every field present and checked. */
export interface ResolvedConditions {
  readonly latencyMs: number;
  readonly jitterMs: number;
  readonly loss: number;
  readonly duplicate: number;
  readonly reorder: number;
  readonly reorderDelayMs: number;
  readonly corrupt: number;
  readonly spikes: Required<SpikeProfile> | undefined;
  readonly stalls: readonly ScriptedWindow[];
  readonly outages: readonly ScriptedWindow[];
}

function nonNegative(value: number | undefined, fallback: number, what: string): number {
  const v = value ?? fallback;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new RangeError(`${what} must be a number ≥ 0, got ${String(v)}`);
  return v;
}

function probability(value: number | undefined, what: string): number {
  const v = value ?? 0;
  if (typeof v !== 'number' || !(v >= 0 && v <= 1)) throw new RangeError(`${what} must be a probability 0…1, got ${String(v)}`);
  return v;
}

function windows(list: readonly ScriptedWindow[] | undefined, what: string): readonly ScriptedWindow[] {
  if (list === undefined) return [];
  return list
    .map((w, i) => ({ atMs: nonNegative(w.atMs, 0, `${what}[${i}].atMs`), durationMs: nonNegative(w.durationMs, 0, `${what}[${i}].durationMs`) }))
    .sort((a, b) => a.atMs - b.atMs);
}

/** Fills in defaults and checks every field. Throws RangeError for conditions that make no sense. */
export function resolveConditions(c: LinkConditions = CLEAN): ResolvedConditions {
  const jitterMs = nonNegative(c.jitterMs, 0, 'jitterMs');
  let spikes: Required<SpikeProfile> | undefined;
  if (c.spikes !== undefined) {
    const everyMs = nonNegative(c.spikes.everyMs, 0, 'spikes.everyMs');
    const durationMs = nonNegative(c.spikes.durationMs, 0, 'spikes.durationMs');
    if (everyMs <= 0) throw new RangeError('spikes.everyMs must be greater than 0');
    spikes = {
      everyMs,
      durationMs,
      everyJitterMs: nonNegative(c.spikes.everyJitterMs, 0, 'spikes.everyJitterMs'),
      firstAtMs: nonNegative(c.spikes.firstAtMs, everyMs, 'spikes.firstAtMs'),
    };
  }
  return {
    latencyMs: nonNegative(c.latencyMs, 0, 'latencyMs'),
    jitterMs,
    loss: probability(c.loss, 'loss'),
    duplicate: probability(c.duplicate, 'duplicate'),
    reorder: probability(c.reorder, 'reorder'),
    reorderDelayMs: nonNegative(c.reorderDelayMs, 2 * jitterMs + 20, 'reorderDelayMs'),
    corrupt: probability(c.corrupt, 'corrupt'),
    spikes,
    stalls: windows(c.stalls, 'stalls'),
    outages: windows(c.outages, 'outages'),
  };
}

/** What `parseNetSimSpec` returns. */
export type NetSimSpec =
  | { readonly ok: true; readonly conditions: LinkConditions; readonly seed: number | undefined }
  | { readonly ok: false; readonly error: string };

/**
 * Reads conditions from one line of text: a profile name, key=value pairs, or both, separated by
 * commas. Later entries override earlier ones.
 *
 *   awdl
 *   latency=40,jitter=10,loss=0.05
 *   lossy,dup=0.1,spike=90/1500,seed=7
 *
 * Keys: `latency`, `jitter` (ms); `loss`, `dup`, `reorder`, `corrupt` (0…1, or a percentage like
 * `5%`); `reorder-delay` (ms); `spike=<duration>/<every>` or `spike=<duration>/<every>+<jitter>`
 * (ms); `seed` (an integer, returned separately).
 */
export function parseNetSimSpec(text: string): NetSimSpec {
  let conditions: { -readonly [K in keyof LinkConditions]: LinkConditions[K] } = {};
  let seed: number | undefined;
  const fail = (error: string): NetSimSpec => ({ ok: false, error });
  for (const raw of text.split(',')) {
    const part = raw.trim();
    if (part === '') continue;
    const eq = part.indexOf('=');
    if (eq < 0) {
      const profile = Object.prototype.hasOwnProperty.call(NETSIM_PROFILES, part) ? NETSIM_PROFILES[part] : undefined;
      if (profile === undefined) return fail(`unknown profile "${part}" (known: ${Object.keys(NETSIM_PROFILES).join(', ')})`);
      conditions = { ...conditions, ...profile };
      continue;
    }
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    const number = (): number | undefined => (/^[0-9]+(\.[0-9]+)?$/.test(value) ? Number(value) : undefined);
    const share = (): number | undefined => {
      const m = /^([0-9]+(?:\.[0-9]+)?)(%?)$/.exec(value);
      if (m === null) return undefined;
      const v = m[2] === '%' ? Number(m[1]) / 100 : Number(m[1]);
      return v >= 0 && v <= 1 ? v : undefined;
    };
    switch (key) {
      case 'latency':
      case 'jitter':
      case 'reorder-delay': {
        const v = number();
        if (v === undefined) return fail(`${key} needs a number of milliseconds, got "${value}"`);
        if (key === 'latency') conditions.latencyMs = v;
        else if (key === 'jitter') conditions.jitterMs = v;
        else conditions.reorderDelayMs = v;
        break;
      }
      case 'loss':
      case 'dup':
      case 'reorder':
      case 'corrupt': {
        const v = share();
        if (v === undefined) return fail(`${key} needs a share between 0 and 1 (or 0% to 100%), got "${value}"`);
        if (key === 'loss') conditions.loss = v;
        else if (key === 'dup') conditions.duplicate = v;
        else if (key === 'reorder') conditions.reorder = v;
        else conditions.corrupt = v;
        break;
      }
      case 'spike': {
        const m = /^([0-9]+(?:\.[0-9]+)?)\/([0-9]+(?:\.[0-9]+)?)(?:\+([0-9]+(?:\.[0-9]+)?))?$/.exec(value);
        if (m === null || Number(m[2]) <= 0) return fail(`spike needs <duration>/<every> or <duration>/<every>+<jitter> in milliseconds, got "${value}"`);
        conditions.spikes = { durationMs: Number(m[1]), everyMs: Number(m[2]), everyJitterMs: m[3] === undefined ? 0 : Number(m[3]) };
        break;
      }
      case 'seed': {
        if (!/^[0-9]{1,10}$/.test(value)) return fail(`seed needs a whole number, got "${value}"`);
        seed = Number(value) >>> 0;
        break;
      }
      default:
        return fail(`unknown key "${key}" (known: latency, jitter, loss, dup, reorder, reorder-delay, corrupt, spike, seed)`);
    }
  }
  try {
    resolveConditions(conditions);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  return { ok: true, conditions, seed };
}
