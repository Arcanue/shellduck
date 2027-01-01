/**
 * The built-in audio sinks as providers for the audio sink registry (decision O11: a plug-in adds
 * its own with `registries.audioSinks.register`).
 *
 *   macOS    jxa (the osascript clip helper) → ffplay → mpv → afplay → bell
 *   Linux    pw-cat → pacat → ffplay → mpv → aplay → bell
 *   Windows  pwsh (the waveOut helper) → ffplay → mpv → bell
 *
 * A probe only looks: is the program on PATH, is there a sound server to talk to. It never starts a
 * player and never makes a sound. A built-in also carries its sink as data (`spec`), so the audio
 * worker opens it on its own thread; `open()` opens the same sink in the calling thread, for a
 * caller that wants to drive it directly.
 */

import * as childProcess from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, posix } from 'node:path';

import type { AudioSink, AudioSinkProbe, AudioSinkProvider } from '../engine/contracts/index.js';
import { encodePowerShell, JXA_HELPER, PWSH_HELPER } from './helpers.js';
import { loadUnits } from './units/compose.js';
import type { SinkSpec } from './units/sinks.js';

/** What a probe may look at. The tests pass a fake one per platform. */
export interface ProbeHost {
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The absolute path of a program on PATH, or undefined. */
  which(command: string): string | undefined;
  exists(path: string): boolean;
  /** Where a sink may keep temporary files. */
  readonly tmpdir: string;
}

/** A provider this package ships. */
export interface BuiltinSinkProvider extends AudioSinkProvider {
  /** The sink as data, for the audio worker. Absent for the bell (the hub rings it itself). */
  readonly spec?: () => SinkSpec;
}

/** The real machine. */
export function nodeProbeHost(env: Readonly<Record<string, string | undefined>> = process.env, platform: string = process.platform): ProbeHost {
  const exists = (path: string): boolean => {
    try {
      fs.accessSync(path);
      return true;
    } catch {
      return false;
    }
  };
  return {
    platform,
    env,
    exists,
    tmpdir: tmpdir(),
    which(command) {
      const extensions = platform === 'win32' ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';') : [''];
      for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter)) {
        if (dir === '') continue;
        for (const extension of extensions) {
          const candidate = join(dir, command.toLowerCase().endsWith(extension.toLowerCase()) ? command : command + extension);
          try {
            fs.accessSync(candidate, fs.constants.X_OK);
            if (fs.statSync(candidate).isFile()) return candidate;
          } catch {
            // Not here.
          }
        }
      }
      return undefined;
    },
  };
}

const FFPLAY_ARGS = ['-hide_banner', '-nodisp', '-autoexit', '-loglevel', 'info', '-stats', '-fflags', 'nobuffer', '-probesize', '32', '-analyzeduration', '0', '-f', 's16le', '-ar', '48000', '-ch_layout', 'stereo', '-i', 'pipe:0'];
const MPV_ARGS = ['--no-terminal', '--no-video', '--no-config', '--cache=no', '--audio-buffer=0.05', '--demuxer=rawaudio', '--demuxer-rawaudio-format=s16le', '--demuxer-rawaudio-rate=48000', '--demuxer-rawaudio-channels=2', '-'];

/** Opens a built-in's sink in this thread. A sink that fails goes quiet (see units/sinks.ts). */
function openHere(spec: SinkSpec): Promise<AudioSink> {
  const units = loadUnits();
  const sink = units.sinksFor(units.nodeHost(childProcess, fs, () => {})).open(spec, { onFail: () => {} });
  return Promise.resolve(sink as AudioSink);
}

/** The bell: always there, alerts only. `ring` is the hub's raw channel to the terminal. */
export function bellSinkProvider(ring: () => void = () => {}): BuiltinSinkProvider {
  return {
    id: 'bell',
    priority: 0,
    probe: () => Promise.resolve({ ok: true }),
    open: () => Promise.resolve({ kind: 'bell', ring, close: () => Promise.resolve() }),
  };
}

/** A sink that writes what it is asked to play to `file` (SUDOCADE_FAKE_AUDIO, and the tests). It outranks every real sink. */
export function recordSinkProvider(file: string): BuiltinSinkProvider {
  const spec = (): SinkSpec => ({ kind: 'record', id: 'record', file });
  return { id: 'record', priority: 1000, probe: () => Promise.resolve({ ok: true, latencyMs: 0 }), open: () => openHere(spec()), spec };
}

/** The built-in providers, for every platform (each names the platforms it runs on). */
export function builtinSinkProviders(host: ProbeHost = nodeProbeHost()): BuiltinSinkProvider[] {
  const program = (id: string, command: string, platforms: readonly string[] | undefined, priority: number, latencyMs: number, make: (path: string) => SinkSpec, also?: () => string | undefined): BuiltinSinkProvider => {
    const find = (): string | undefined => host.which(command);
    const probe = (): Promise<AudioSinkProbe> => {
      const path = find();
      if (path === undefined) return Promise.resolve({ ok: false, reason: `${command} not found on PATH` });
      const missing = also?.();
      if (missing !== undefined) return Promise.resolve({ ok: false, reason: missing });
      return Promise.resolve({ ok: true, latencyMs });
    };
    const spec = (): SinkSpec => make(find() ?? command);
    return { id, ...(platforms !== undefined ? { platforms } : {}), priority, probe, open: () => openHere(spec()), spec };
  };
  const runtime = host.env.XDG_RUNTIME_DIR;
  const pcm = (id: string, args: readonly string[], extra: Partial<Extract<SinkSpec, { kind: 'process' }>> = {}) => (path: string): SinkSpec => ({ kind: 'process', id, command: path, args, rate: 48_000, channels: 2, ...extra });
  return [
    program('jxa', 'osascript', ['darwin'], 100, 20, (path) => ({ kind: 'clip-helper', id: 'jxa', command: path, args: ['-l', 'JavaScript', '-e', JXA_HELPER] })),
    program('pw-cat', 'pw-cat', ['linux'], 100, 40, pcm('pw-cat', ['--playback', '--raw', '--format=s16', '--rate=48000', '--channels=2', '--latency=20ms', '-v', '-'], { leadMs: 40, position: 'pw-cat' }), () =>
      runtime === undefined ? 'no PipeWire socket (XDG_RUNTIME_DIR is not set)' : host.exists(posix.join(runtime, 'pipewire-0')) ? undefined : `no PipeWire socket at ${posix.join(runtime, 'pipewire-0')}`,
    ),
    program('pacat', 'pacat', ['linux'], 90, 60, pcm('pacat', ['--playback', '--raw', '--format=s16le', '--rate=48000', '--channels=2', '--latency-msec=30', '--client-name=Sudocade'], { leadMs: 60 }), () =>
      host.env.PULSE_SERVER !== undefined || (runtime !== undefined && host.exists(posix.join(runtime, 'pulse', 'native'))) ? undefined : 'no PulseAudio server (no PULSE_SERVER and no pulse/native socket)',
    ),
    program('pwsh', 'powershell.exe', ['win32'], 100, 90, pcm('pwsh', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePowerShell(PWSH_HELPER)], { leadMs: 80, ready: 'ready' })),
    program('ffplay', 'ffplay', undefined, 60, 120, pcm('ffplay', FFPLAY_ARGS, { leadMs: 80, position: 'ffplay' })),
    program('mpv', 'mpv', undefined, 50, 150, pcm('mpv', MPV_ARGS, { leadMs: 80 })),
    program('aplay', 'aplay', ['linux'], 40, 60, pcm('aplay', ['-q', '-t', 'raw', '-f', 'S16_LE', '-r', '48000', '-c', '2', '--buffer-time=40000', '--period-time=10000', '-'], { leadMs: 60 }), () => (host.exists('/proc/asound/cards') ? undefined : 'no ALSA sound card (/proc/asound/cards is missing)')),
    program('afplay', 'afplay', ['darwin'], 30, 150, (path) => ({ kind: 'clip-spawn', id: 'afplay', command: path, args: ['-v', '{volume}', '{file}'], dir: join(host.tmpdir, `sudocade-audio-${process.pid}`) })),
    bellSinkProvider(),
  ];
}
