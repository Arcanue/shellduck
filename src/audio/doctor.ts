/**
 * The Audio section of `sudocade doctor`: what the hub would do for sound on this machine, and why.
 * Which mode the environment allows, the sink chosen, what every other sink's probe said, the sound
 * settings, and where the music comes from (the music pack when its loops are installed, else the
 * built-in chiptunes).
 *
 * Collecting it makes no sound: the probes only look for a player on PATH and for its socket. A
 * test tone is played only when asked (`sudocade doctor audio-test`): one short "done" chime through
 * the sink the hub would use, at the volumes in Settings, even when sound is muted there (the report
 * says so). Without a sink the tone is the terminal bell; where sound is off (CI, a test run,
 * `SUDOCADE_AUDIO=off`) nothing is played and the report says why.
 *
 * The hub always runs in a terminal, so the selection is made as in one, also when the report is
 * piped to a file.
 */

import type { AudioSinkProvider } from '../engine/contracts/index.js';
import { findPack } from './pack.js';
import { createAudioPort, DEFAULT_AUDIO_SETTINGS, type AudioPortOptions, type AudioSettings } from './port.js';
import { builtinSinkProviders, nodeProbeHost } from './providers.js';
import { selectSinks, type SinkSelection } from './select.js';

/** How long the test tone is given to sound before the sink is closed. */
export const TEST_TONE_MS = 1500;

/** One sink of this platform and what its probe said. */
export interface AudioDoctorSink {
  readonly id: string;
  readonly ok: boolean;
  readonly reason?: string;
  readonly latencyMs?: number;
}

/** The Audio section (also under `audio` in `--json`). */
export interface AudioDoctorReport {
  /** The most this environment allows: `full`, `sfx`, `alerts`, `bell` or `off`. */
  readonly mode: SinkSelection['ceiling'];
  /** The sink the hub opens (`bell` when there is no player, null when sound is off). */
  readonly sink: string | null;
  /** One sentence: why this sink, or why none. */
  readonly why: string;
  /** Every sink for this platform, best first (empty when the environment turned sound off). */
  readonly sinks: readonly AudioDoctorSink[];
  readonly settings: AudioSettings;
  /** What plays as music: the pack, the built-in chiptunes, or nothing. */
  readonly music: { readonly source: 'pack' | 'procedural' | 'off'; readonly pack: { readonly dir: string; readonly tracks: number } | null };
  /** Present only when a test tone was asked for. */
  readonly tone?: { readonly played: boolean; readonly through?: string; readonly detail: string };
}

export interface AudioDoctorDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
  /** The sinks to choose from (default: the built-in ones, probed on this machine). */
  readonly providers?: readonly AudioSinkProvider[];
  /** The sound settings from config.json (default: the defaults). */
  readonly settings?: AudioSettings;
  /** Where a music pack may be installed. */
  readonly sudocadeHome?: string;
  readonly packageRoot?: string;
  /** Play the test tone. */
  readonly tone?: boolean;
  /** Rings the terminal bell (the tone of a machine without a player). Absent: no bell. */
  readonly bell?: () => void;
  readonly toneMs?: number;
  /** Tests: the audio worker. */
  readonly startWorker?: AudioPortOptions['startWorker'];
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function playTone(deps: AudioDoctorDeps, providers: readonly AudioSinkProvider[], selection: SinkSelection, settings: AudioSettings): Promise<NonNullable<AudioDoctorReport['tone']>> {
  if (selection.ceiling === 'off') return { played: false, detail: `not played: sound is ${selection.why}` };
  const ring = (): NonNullable<AudioDoctorReport['tone']> => {
    if (deps.bell === undefined) return { played: false, detail: 'not played: there is no audio player, and no terminal to ring' };
    deps.bell();
    return { played: true, through: 'bell', detail: 'rang the terminal bell (there is no audio player to play a tone)' };
  };
  if (selection.chosen === undefined) return ring();
  // The tone alone: no music, and never muted (it was asked for).
  const port = createAudioPort({
    providers,
    environment: { env: deps.env, platform: deps.platform, isTTY: true },
    settings: { ...settings, muted: false, musicSource: 'off' },
    ...(deps.startWorker !== undefined ? { startWorker: deps.startWorker } : {}),
  });
  try {
    await port.whenReady();
    const through = port.status.backend;
    if (!port.status.available || !port.testTone()) return ring();
    await sleep(deps.toneMs ?? TEST_TONE_MS);
    // The sink may have died while the tone played (no device, a player that exits at once).
    if (!port.status.available) return { played: false, through, detail: `${through} started and then stopped: no sound device, or the player cannot open it` };
    const quiet = settings.master === 0 || settings.effects === 0 ? ' (the volume in Settings is 0: nothing to hear)' : '';
    return { played: true, through, detail: `played a short chime through ${through}${quiet}` };
  } catch (error) {
    return { played: false, detail: `not played: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    await port.dispose().catch(() => undefined);
  }
}

/** Collects the Audio section. Makes no sound unless `tone` is set. Never throws. */
export async function collectAudioDoctor(deps: AudioDoctorDeps): Promise<AudioDoctorReport> {
  const settings = deps.settings ?? DEFAULT_AUDIO_SETTINGS;
  const providers = deps.providers ?? builtinSinkProviders(nodeProbeHost(deps.env, deps.platform));
  const selection = await selectSinks(providers, { env: deps.env, platform: deps.platform, isTTY: true });
  const sink = selection.ceiling === 'off' ? null : (selection.chosen?.id ?? 'bell');
  let pack: ReturnType<typeof findPack>;
  try {
    pack = findPack({ env: deps.env, ...(deps.sudocadeHome !== undefined ? { sudocadeHome: deps.sudocadeHome } : {}), ...(deps.packageRoot !== undefined ? { packageRoot: deps.packageRoot } : {}) });
  } catch {
    pack = undefined;
  }
  const source = settings.musicSource === 'off' ? 'off' : settings.musicSource === 'pack' && pack !== undefined ? 'pack' : 'procedural';
  const tone = deps.tone === true ? await playTone(deps, providers, selection, settings) : undefined;
  return {
    mode: selection.ceiling,
    sink,
    why: selection.why,
    sinks: selection.candidates.map((c) => ({ id: c.id, ok: c.ok, ...(c.reason !== undefined ? { reason: c.reason } : {}), ...(c.latencyMs !== undefined ? { latencyMs: c.latencyMs } : {}) })),
    settings,
    music: { source, pack: pack === undefined ? null : { dir: pack.dir, tracks: pack.ids.length } },
    ...(tone !== undefined ? { tone } : {}),
  };
}

const row = (label: string, value: string): string => `  ${label.padEnd(18)}${value}`;
const percent = (v: number): string => `${Math.round(v * 100)}%`;

const MODE_TEXT: Readonly<Record<AudioDoctorReport['mode'], string>> = Object.freeze({
  full: 'music, effects and alerts',
  sfx: 'effects and alerts, no music (SUDOCADE_AUDIO=sfx)',
  alerts: 'session alerts only (SUDOCADE_AUDIO=alerts)',
  bell: 'the terminal bell only',
  off: 'off',
});

/** The Audio section as text for people. */
export function formatAudioDoctor(r: AudioDoctorReport): string[] {
  const lines = ['Audio'];
  const s = r.settings;
  if (r.mode === 'off') lines.push(row('Sound', `off: ${r.why}`));
  else if (r.sink === 'bell') lines.push(row('Sound', r.why));
  else lines.push(row('Sound', `on${s.muted ? ', but muted in Settings (m in the hub unmutes)' : ''}: ${MODE_TEXT[r.mode]}`));
  if (r.mode !== 'off' && r.sink !== 'bell') {
    const latency = r.sinks.find((c) => c.id === r.sink)?.latencyMs;
    lines.push(row('Sink', `${r.why}${latency !== undefined ? `, about ${latency} ms` : ''}`));
  }
  const others = r.sinks.filter((c) => c.id !== r.sink && c.id !== 'bell');
  // With the bell because no player was found, the line above already says what each probe answered.
  if (others.length > 0 && (r.sink !== 'bell' || others.some((c) => c.ok))) lines.push(row('Other sinks', others.map((c) => (c.ok ? `${c.id} (available)` : `${c.id} (${c.reason ?? 'unavailable'})`)).join(', ')));
  lines.push(row('Volume', `master ${percent(s.master)}, music ${percent(s.music)}, effects ${percent(s.effects)}${s.muted ? ', muted' : ''}`));
  const pack = r.music.pack;
  const packText = pack === null ? 'no music pack installed' : `music pack: ${pack.tracks} track${pack.tracks === 1 ? '' : 's'} in ${pack.dir}`;
  lines.push(row('Music', r.music.source === 'off' ? `off in Settings (${packText})` : r.music.source === 'pack' ? packText : pack === null ? 'built-in chiptunes (no music pack installed)' : `built-in chiptunes, chosen in Settings (${packText})`));
  lines.push(row('Test tone', r.tone !== undefined ? r.tone.detail : 'not played: `sudocade doctor audio-test` plays one'));
  return lines;
}
