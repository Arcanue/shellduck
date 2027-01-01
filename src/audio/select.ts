/**
 * Which sink, and why: the environment first (is sound wanted here at all?), then the providers of
 * the registry by priority, probed without making a sound. `sudocade doctor audio` prints the result.
 *
 * - `SUDOCADE_AUDIO=off|bell|alerts|sfx|full` caps the mode; `SUDOCADE_NO_AUDIO=1` is `off`.
 * - `SUDOCADE_FAKE_AUDIO=<file>`: a recording sink that writes what it is asked to play to that file and
 *   outranks everything (the pty harness tests use it; it makes no sound, so it is allowed anywhere).
 * - Under a test runner (`VITEST`), in CI, without a terminal, or in a harness run (`SUDOCADE_NO_WINDOWS`):
 *   off. Automated runs never play sound.
 * - Over SSH: the bell only (a player would sound on the far machine, in an empty room).
 * - `SUDOCADE_AUDIO_BACKEND=<id>` insists on one provider.
 * - Otherwise the first provider for this platform whose probe says yes; when none does, the bell.
 */

import type { AudioSinkProvider } from '../engine/contracts/index.js';
import { recordSinkProvider } from './providers.js';

export interface AudioEnvironment {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
  /** stdout is a terminal. */
  readonly isTTY: boolean;
}

/** A provider and what its probe said. */
export interface SinkCandidate {
  readonly id: string;
  readonly priority: number;
  readonly ok: boolean;
  readonly reason?: string;
  readonly latencyMs?: number;
  readonly provider: AudioSinkProvider;
}

export interface SinkSelection {
  /** The most this environment allows. */
  readonly ceiling: 'full' | 'sfx' | 'alerts' | 'bell' | 'off';
  /** One sentence: why this ceiling, or why this sink. */
  readonly why: string;
  /** Every provider for this platform, best first, probed (empty when the environment said off). */
  readonly candidates: readonly SinkCandidate[];
  /** The sink to open: the best candidate that is not the bell. Absent: bell or nothing. */
  readonly chosen?: SinkCandidate;
}

const PROBE_TIMEOUT_MS = 1500;

async function probe(provider: AudioSinkProvider): Promise<SinkCandidate> {
  const base = { id: provider.id, priority: provider.priority, provider };
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      provider.probe(),
      new Promise<{ ok: false; reason: string }>((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, reason: 'the probe did not answer' }), PROBE_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    return { ...base, ok: result.ok === true, ...(result.reason !== undefined ? { reason: result.reason } : {}), ...('latencyMs' in result && result.latencyMs !== undefined ? { latencyMs: result.latencyMs } : {}) };
  } catch (error) {
    return { ...base, ok: false, reason: `the probe failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

const MODES = ['off', 'bell', 'alerts', 'sfx', 'full'] as const;

/** Decides. Never throws and never makes a sound. */
export async function selectSinks(providers: readonly AudioSinkProvider[], environment: AudioEnvironment): Promise<SinkSelection> {
  const { env, platform } = environment;
  const asked = (env.SUDOCADE_AUDIO ?? '').trim().toLowerCase();
  if (asked === 'off' || (env.SUDOCADE_NO_AUDIO !== undefined && env.SUDOCADE_NO_AUDIO !== '' && env.SUDOCADE_NO_AUDIO !== '0')) {
    return { ceiling: 'off', why: asked === 'off' ? 'turned off by SUDOCADE_AUDIO=off' : 'turned off by SUDOCADE_NO_AUDIO', candidates: [] };
  }
  const fake = env.SUDOCADE_FAKE_AUDIO;
  let ceiling: SinkSelection['ceiling'] = (MODES as readonly string[]).includes(asked) ? (asked as SinkSelection['ceiling']) : 'full';
  let why = '';
  if (fake === undefined || fake === '') {
    if (env.VITEST !== undefined) return { ceiling: 'off', why: 'off under a test runner (set SUDOCADE_FAKE_AUDIO=<file> to record instead)', candidates: [] };
    if (env.CI !== undefined && env.CI !== '' && env.CI !== '0' && env.CI !== 'false') return { ceiling: 'off', why: 'off in CI', candidates: [] };
    if (!environment.isTTY) return { ceiling: 'off', why: 'off: not running in a terminal', candidates: [] };
    // The hub's test harness and the gate scripts set this ("touch no real window"): no real sound either.
    if (env.SUDOCADE_NO_WINDOWS !== undefined && env.SUDOCADE_NO_WINDOWS !== '' && env.SUDOCADE_NO_WINDOWS !== '0') return { ceiling: 'off', why: 'off in an automated run (SUDOCADE_NO_WINDOWS)', candidates: [] };
    if (env.SSH_CONNECTION !== undefined || env.SSH_CLIENT !== undefined || env.SSH_TTY !== undefined) {
      ceiling = 'bell';
      why = 'over SSH: the terminal bell only (a player would sound on the remote machine)';
    }
  }
  if (ceiling === 'bell' && why === '') why = 'bell only by SUDOCADE_AUDIO=bell';

  const all = fake !== undefined && fake !== '' ? [recordSinkProvider(fake), ...providers.filter((p) => p.id !== 'record')] : [...providers];
  const here = all.filter((p) => p.platforms === undefined || p.platforms.includes(platform));
  // Best first; equal priorities keep their registration order.
  const sorted = here.map((p, i) => ({ p, i })).sort((a, b) => b.p.priority - a.p.priority || a.i - b.i).map((x) => x.p);
  const candidates = await Promise.all(sorted.map(probe));
  if (ceiling === 'bell') return { ceiling, why, candidates };

  const backend = (env.SUDOCADE_AUDIO_BACKEND ?? '').trim();
  const pool = backend === '' ? candidates : candidates.filter((c) => c.id === backend);
  const chosen = pool.find((c) => c.ok && c.priority > 0 && c.id !== 'bell');
  if (chosen !== undefined) {
    const skipped = pool.filter((c) => c.priority > chosen.priority && !c.ok);
    const because = backend !== '' ? `asked for by SUDOCADE_AUDIO_BACKEND=${backend}` : skipped.length === 0 ? `the first choice on ${platform}` : `${skipped.map((c) => `${c.id}: ${c.reason ?? 'unavailable'}`).join('; ')}`;
    return { ceiling, why: `${chosen.id} (${because})`, candidates, chosen };
  }
  if (backend !== '') {
    const named = candidates.find((c) => c.id === backend);
    return { ceiling: 'bell', why: named === undefined ? `SUDOCADE_AUDIO_BACKEND=${backend}: no such sink on ${platform}; bell only` : `SUDOCADE_AUDIO_BACKEND=${backend}: ${named.reason ?? 'unavailable'}; bell only`, candidates };
  }
  const reasons = candidates.filter((c) => !c.ok).map((c) => `${c.id}: ${c.reason ?? 'unavailable'}`);
  return { ceiling: 'bell', why: `no audio player found, bell only${reasons.length > 0 ? ` (${reasons.join('; ')})` : ''}`, candidates };
}
