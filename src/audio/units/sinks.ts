/**
 * The OS sinks, behind the sink interfaces of the contract (src/engine/contracts/audio.ts): a child
 * process fed PCM on stdin (pw-cat, pacat, aplay, ffplay, mpv, the Windows waveOut helper), the macOS
 * clip helper (one long-lived `osascript` that plays clips with AVAudioPlayer), one process per clip
 * (afplay), and a sink that records what it is asked to a file (tests, and SUDOCADE_FAKE_AUDIO).
 *
 * A sink is opened from a `SinkSpec`, which is plain data: the provider that chose it lives on the
 * main thread, the sink lives wherever the engine runs (the audio worker).
 *
 * **Nothing here throws or stalls its caller.** A child that cannot start, exits, closes its stdin
 * (EPIPE), or stops reading is reported once through `onFail` and the sink goes quiet: `write` and
 * `play` then do nothing. Every stream has an `error` listener (an unhandled one would end the
 * process). A sink holds no more than its pacing lead: `write` answers false above it and `onDrain`
 * fires when there is room, by the playback clock (`createPacer`), not by how fast the pipe takes
 * bytes, so sound is never queued seconds ahead.
 *
 * A unit (see units/compose.ts): self-contained; Node comes in through `host`.
 */

/** How a PCM child reports that it plays. */
export type PositionKind = 'none' | 'ffplay' | 'pw-cat';

/** A sink, as data. */
export type SinkSpec =
  | {
      readonly kind: 'process';
      readonly id: string;
      readonly command: string;
      readonly args: readonly string[];
      readonly rate: 44_100 | 48_000;
      readonly channels: 1 | 2;
      /** How far ahead of playback the engine writes, in ms (default 60). */
      readonly leadMs?: number;
      readonly position?: PositionKind;
      /** A line on the child's stderr that says it is ready for samples; until then nothing is written. */
      readonly ready?: string;
      /** How long the child may hold bytes without reading before it counts as blocked (default 2000 ms). */
      readonly blockMs?: number;
    }
  | { readonly kind: 'clip-helper'; readonly id: string; readonly command: string; readonly args: readonly string[] }
  | { readonly kind: 'clip-spawn'; readonly id: string; readonly command: string; readonly args: readonly string[]; readonly dir: string }
  | { readonly kind: 'record'; readonly id: string; readonly file: string };

/** Options of a clip as this unit takes them (the contract's CueOptions). */
export interface ClipPlayOptions {
  readonly volume?: number;
  readonly pan?: number;
  readonly pitch?: number;
}

/** The contract's PcmStreamSink. */
export interface OpenPcmSink {
  readonly kind: 'pcm';
  readonly format: { readonly sampleRate: 44_100 | 48_000; readonly channels: 1 | 2 };
  write(samples: Int16Array): boolean;
  onDrain(listener: () => void): () => void;
  close(): Promise<void>;
}

/** The contract's ClipSink, plus what the built-in clip sinks can do beyond it (all optional for a plug-in). */
export interface OpenClipSink {
  readonly kind: 'clip';
  preload(clips: ReadonlyMap<string, Uint8Array>): Promise<void>;
  play(clipId: string, options?: ClipPlayOptions): void;
  loop(clipId: string | null): void;
  close(): Promise<void>;
  /** Registers a clip that is a WAV file on disk (a long music loop is not copied through a pipe). */
  preloadFile?(clipId: string, path: string): void;
  /** Starts the looping music at `volume`, crossfading over `fadeMs`, or stops it with null. */
  loopAt?(clipId: string | null, volume: number, fadeMs: number): void;
  /** Moves the music volume to `volume` over `fadeMs`. */
  musicVolume?(volume: number, fadeMs: number): void;
  /** Stops every one-shot. */
  hush?(): void;
}

export type OpenSink = OpenPcmSink | OpenClipSink;

export interface SinkHooks {
  /** The sink died; called once. Open another one. */
  onFail(reason: string): void;
}

/** A child process, as much of it as the sinks use. */
export interface SinkChild {
  readonly stdin: { write(chunk: Uint8Array, taken?: () => void): boolean; end(): void; on(event: string, listener: (...args: never[]) => void): unknown; readonly writableLength: number } | null;
  readonly stdout: { on(event: string, listener: (...args: never[]) => void): unknown } | null;
  readonly stderr: { on(event: string, listener: (...args: never[]) => void): unknown } | null;
  on(event: string, listener: (...args: never[]) => void): unknown;
  kill(signal?: string): boolean;
  unref?(): void;
}

/** What the sinks need from Node. */
export interface SinkHost {
  spawn(command: string, args: readonly string[], options: { stdio: readonly string[]; windowsHide: boolean }): SinkChild;
  appendFile(path: string, text: string): void;
  writeFile(path: string, bytes: Uint8Array): void;
  mkdir(path: string): void;
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
}

/** The playback clock of a PCM sink: how many frames are written but not yet played. Pure: `now` comes in. */
export interface Pacer {
  /** Counts `frames` as written at `now`. */
  wrote(frames: number, now: number): void;
  /** Frames written and not yet played. */
  lead(now: number): number;
  /** Above the high mark: stop writing. */
  full(now: number): boolean;
  /** Milliseconds until the lead is down to the low mark (0: now). */
  msUntilLow(now: number): number;
  /** The player says it has played `frames` in total at `now`. */
  position(frames: number, now: number): void;
  /** The player says it starts (or restarts) playing now: what is queued is at most the high mark. */
  started(now: number): void;
  written(): number;
}

export interface SinksLib {
  createPacer(options: { readonly rate: number; readonly highFrames: number; readonly lowFrames: number }): Pacer;
  /** What a line of a PCM child's stderr says about its playback. */
  parsePosition(kind: PositionKind, line: string): { readonly started?: boolean; readonly seconds?: number };
  /** The 64-byte header of a command to the clip helper. */
  helperHeader(op: string, id: string, a?: number, b?: number, c?: number, length?: number): Uint8Array;
  /** Opens a sink. Never throws: a sink that cannot start reports through `hooks.onFail` (asynchronously). */
  open(spec: SinkSpec, hooks: SinkHooks): OpenSink;
}

/** Builds the sinks library. Self-contained: see the file comment. */
export function sinksUnit(host: SinkHost): SinksLib {
  const createPacer = (options: { readonly rate: number; readonly highFrames: number; readonly lowFrames: number }): Pacer => {
    const rate = options.rate;
    let written = 0;
    let basePlayed = 0;
    let baseTime = -1;
    const played = (now: number): number => (baseTime < 0 ? 0 : basePlayed + ((now - baseTime) * rate) / 1000);
    const settle = (now: number): void => {
      // An underrun: the player ran dry. It does not catch up, so neither does the clock.
      if (baseTime < 0 || played(now) > written) {
        basePlayed = written;
        baseTime = now;
      }
    };
    return {
      wrote(frames, now) {
        settle(now);
        written += frames;
      },
      lead(now) {
        settle(now);
        return written - played(now);
      },
      full(now) {
        settle(now);
        return written - played(now) >= options.highFrames;
      },
      msUntilLow(now) {
        settle(now);
        const over = written - played(now) - options.lowFrames;
        return over <= 0 ? 0 : (over * 1000) / rate;
      },
      position(frames, now) {
        if (!(frames >= 0) || frames > written) return;
        basePlayed = frames;
        baseTime = now;
      },
      started(now) {
        basePlayed = Math.max(0, written - options.highFrames);
        baseTime = now;
      },
      written: () => written,
    };
  };

  const parsePosition = (kind: PositionKind, line: string): { readonly started?: boolean; readonly seconds?: number } => {
    if (kind === 'ffplay') {
      // The status line: "   1.23 M-A:  0.000 fd=   0 aq=  12KB vq=    0KB sq=    0B"
      const m = /^\s*(-?\d+(?:\.\d+)?)\s+M-A:/.exec(line);
      if (m !== null) {
        const seconds = Number(m[1]);
        if (seconds >= 0) return { seconds };
      }
      return {};
    }
    if (kind === 'pw-cat') return /state changed.*->\s*streaming/.test(line) ? { started: true } : {};
    return {};
  };

  const helperHeader = (op: string, id: string, a = 0, b = 0, c = 0, length = 0): Uint8Array => {
    const text = `${op} ${id} ${Math.floor(a)} ${Math.floor(b)} ${Math.floor(c)} ${Math.floor(length)}`;
    const out = new Uint8Array(64).fill(32);
    for (let i = 0; i < text.length && i < 64; i++) out[i] = text.charCodeAt(i) & 0x7f;
    return out;
  };

  /** Splits a stream of chunks into lines (CR and LF both end one: ffplay's status line uses CR). */
  const lines = (onLine: (line: string) => void): ((chunk: unknown) => void) => {
    let rest = '';
    return (chunk) => {
      rest += String(chunk);
      if (rest.length > 65_536) rest = rest.slice(-4096);
      for (;;) {
        let i = -1;
        for (let k = 0; k < rest.length; k++) {
          const ch = rest.charCodeAt(k);
          if (ch === 10 || ch === 13) {
            i = k;
            break;
          }
        }
        if (i < 0) return;
        const line = rest.slice(0, i);
        rest = rest.slice(i + 1);
        if (line.length > 0) onLine(line);
      }
    };
  };

  /** Starts a child with every stream guarded. `died` is called once, whatever went wrong. */
  const start = (command: string, args: readonly string[], stdout: boolean, died: (reason: string) => void): SinkChild | null => {
    let over = false;
    const end = (reason: string): void => {
      if (over) return;
      over = true;
      died(reason);
    };
    let child: SinkChild;
    try {
      child = host.spawn(command, args, { stdio: ['pipe', stdout ? 'pipe' : 'ignore', 'pipe'], windowsHide: true });
    } catch (error) {
      host.setTimeout(() => end(`${command}: ${String((error as { code?: unknown }).code ?? (error as Error).message)}`), 0);
      return null;
    }
    child.on('error', ((error: { code?: unknown; message?: string }) => end(`${command}: ${String(error.code ?? error.message)}`)) as never);
    child.on('exit', ((code: number | null, signal: string | null) => end(`${command} exited (${signal ?? code})`)) as never);
    child.stdin?.on('error', ((error: { code?: unknown }) => end(`${command}: ${String(error.code ?? 'stdin error')}`)) as never);
    child.stdout?.on('error', (() => {}) as never);
    child.stderr?.on('error', (() => {}) as never);
    child.unref?.();
    return child;
  };

  const stop = (child: SinkChild | null): Promise<void> =>
    new Promise((resolve) => {
      if (child === null) {
        resolve();
        return;
      }
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        resolve();
      };
      child.on('exit', finish as never);
      try {
        child.stdin?.end();
      } catch {
        // Already closed.
      }
      // A helper exits on end of input; one that does not is stopped.
      host.setTimeout(() => {
        try {
          child.kill();
        } catch {
          // Already gone.
        }
        host.setTimeout(finish, 50);
      }, 250);
    });

  const openProcess = (spec: Extract<SinkSpec, { kind: 'process' }>, hooks: SinkHooks): OpenPcmSink => {
    const channels = spec.channels;
    const rate = spec.rate;
    const leadMs = spec.leadMs ?? 60;
    const pacer = createPacer({ rate, highFrames: Math.floor((leadMs * rate) / 1000), lowFrames: Math.floor((Math.max(10, leadMs - 20) * rate) / 1000) });
    const blockMs = spec.blockMs ?? 2000;
    const listeners = new Set<() => void>();
    let dead = false;
    let closing = false;
    let ready = spec.ready === undefined;
    let stuckSince = -1;
    let timer: unknown;
    let waiting = false;
    let heldUp = false;
    const openedAt = host.now();

    const fail = (reason: string): void => {
      if (dead) return;
      dead = true;
      if (timer !== undefined) host.clearTimeout(timer);
      timer = undefined;
      try {
        child?.kill();
      } catch {
        // Already gone.
      }
      if (!closing) hooks.onFail(reason);
    };
    const child = start(spec.command, spec.args, false, fail);
    const position = spec.position ?? 'none';
    child?.stderr?.on(
      'data',
      lines((line) => {
        if (!ready && spec.ready !== undefined && line.includes(spec.ready)) {
          ready = true;
          wake();
          return;
        }
        if (position === 'none') return;
        const p = parsePosition(position, line);
        if (p.started === true) pacer.started(host.now());
        else if (p.seconds !== undefined) pacer.position(p.seconds * rate, host.now());
      }) as never,
    );

    /** True when the child holds bytes and has not taken any for too long: it is stopped. */
    const stuck = (now: number): boolean => {
      const held = child?.stdin?.writableLength ?? 0;
      if (held === 0) {
        stuckSince = -1;
        return false;
      }
      if (stuckSince < 0) stuckSince = now;
      if (now - stuckSince < blockMs) return false;
      fail(`${spec.command} stopped reading`);
      return true;
    };
    const wake = (): void => {
      if (!waiting || dead) return;
      if (timer !== undefined) host.clearTimeout(timer);
      timer = undefined;
      poll();
    };
    /** Waits until there is room, then tells the engine. */
    const poll = (): void => {
      if (dead || timer !== undefined) return;
      const now = host.now();
      if (!ready) {
        if (now - openedAt > 8000) {
          fail(`${spec.command} never became ready`);
          return;
        }
        timer = host.setTimeout(tick, 50);
        return;
      }
      if (stuck(now)) return;
      const held = child?.stdin?.writableLength ?? 0;
      heldUp = held > 0;
      const wait = heldUp ? 10 : pacer.msUntilLow(now);
      if (wait <= 0) {
        waiting = false;
        for (const listener of [...listeners]) listener();
        return;
      }
      timer = host.setTimeout(tick, Math.max(2, wait));
    };
    const tick = (): void => {
      timer = undefined;
      poll();
    };

    return {
      kind: 'pcm',
      format: { sampleRate: rate, channels },
      write(samples) {
        // A dead sink takes everything and plays nothing: the engine hears of it through onFail.
        if (dead || child === null || child.stdin === null) return true;
        const now = host.now();
        if (!ready) {
          waiting = true;
          poll();
          return false;
        }
        try {
          // A pipe on Windows takes every write a moment later, so each one is held for an instant: go on
          // as soon as it is taken. A timer alone (about 16 ms there) would starve the player.
          child.stdin.write(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength), () => {
            if (heldUp && !dead && child.stdin?.writableLength === 0) wake();
          });
        } catch (error) {
          fail(`${spec.command}: ${String((error as { code?: unknown }).code ?? 'write failed')}`);
          return true;
        }
        pacer.wrote(samples.length / channels, now);
        if (stuck(now)) return true;
        if (pacer.full(now) || child.stdin.writableLength > 0) {
          waiting = true;
          poll();
          return false;
        }
        return true;
      },
      onDrain(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      close() {
        closing = true;
        if (timer !== undefined) host.clearTimeout(timer);
        timer = undefined;
        listeners.clear();
        const wasDead = dead;
        dead = true;
        return wasDead ? Promise.resolve() : stop(child);
      },
    };
  };

  const clamp = (v: number | undefined, low: number, high: number, fallback: number): number => (v === undefined || v !== v ? fallback : v < low ? low : v > high ? high : v);

  const openHelper = (spec: Extract<SinkSpec, { kind: 'clip-helper' }>, hooks: SinkHooks): OpenClipSink => {
    let dead = false;
    let closing = false;
    const known = new Set<string>();
    const fail = (reason: string): void => {
      if (dead) return;
      dead = true;
      try {
        child?.kill();
      } catch {
        // Already gone.
      }
      if (!closing) hooks.onFail(reason);
    };
    const child = start(spec.command, spec.args, true, fail);
    child?.stdout?.on('data', (() => {}) as never);
    child?.stderr?.on('data', (() => {}) as never);
    const send = (header: Uint8Array, payload?: Uint8Array): void => {
      if (dead || child === null || child.stdin === null) return;
      // A helper that has stopped reading is not fed without end.
      if (child.stdin.writableLength > 64 * 1024 * 1024) {
        fail(`${spec.command} stopped reading`);
        return;
      }
      try {
        child.stdin.write(header);
        if (payload !== undefined) child.stdin.write(payload);
      } catch (error) {
        fail(`${spec.command}: ${String((error as { code?: unknown }).code ?? 'write failed')}`);
      }
    };
    const safeId = (id: string): string => id.replace(/[^A-Za-z0-9._/@+-]/g, '_').slice(0, 40);
    return {
      kind: 'clip',
      preload(clips) {
        for (const [id, bytes] of clips) {
          known.add(id);
          send(helperHeader('L', safeId(id), 0, 0, 0, bytes.length), bytes);
        }
        return Promise.resolve();
      },
      preloadFile(id, path) {
        const bytes = new Uint8Array(path.length * 3);
        let n = 0;
        // UTF-8, by hand: a unit has no TextEncoder it can count on being the same everywhere.
        for (let i = 0; i < path.length; i++) {
          let c = path.codePointAt(i)!;
          if (c > 0xffff) i++;
          if (c < 0x80) bytes[n++] = c;
          else if (c < 0x800) {
            bytes[n++] = 0xc0 | (c >> 6);
            bytes[n++] = 0x80 | (c & 63);
          } else if (c < 0x10000) {
            bytes[n++] = 0xe0 | (c >> 12);
            bytes[n++] = 0x80 | ((c >> 6) & 63);
            bytes[n++] = 0x80 | (c & 63);
          } else {
            c &= 0x1fffff;
            bytes[n++] = 0xf0 | (c >> 18);
            bytes[n++] = 0x80 | ((c >> 12) & 63);
            bytes[n++] = 0x80 | ((c >> 6) & 63);
            bytes[n++] = 0x80 | (c & 63);
          }
        }
        known.add(id);
        send(helperHeader('F', safeId(id), 0, 0, 0, n), bytes.subarray(0, n));
      },
      play(id, options) {
        if (!known.has(id)) return;
        send(helperHeader('P', safeId(id), clamp(options?.volume, 0, 1, 1) * 1000, clamp(options?.pan, -1, 1, 0) * 1000 + 1000));
      },
      loop(id) {
        if (id !== null && !known.has(id)) return;
        send(helperHeader('M', id === null ? '-' : safeId(id), 1000, 300));
      },
      loopAt(id, volume, fadeMs) {
        if (id !== null && !known.has(id)) return;
        send(helperHeader('M', id === null ? '-' : safeId(id), clamp(volume, 0, 1, 1) * 1000, clamp(fadeMs, 0, 10_000, 300)));
      },
      musicVolume(volume, fadeMs) {
        send(helperHeader('V', '-', clamp(volume, 0, 1, 1) * 1000, clamp(fadeMs, 0, 10_000, 0)));
      },
      hush() {
        send(helperHeader('S', '-'));
      },
      close() {
        closing = true;
        const wasDead = dead;
        dead = true;
        return wasDead ? Promise.resolve() : stop(child);
      },
    };
  };

  /** One process per clip (afplay): no mixing, no music, some latency. A fallback. */
  const openSpawn = (spec: Extract<SinkSpec, { kind: 'clip-spawn' }>, hooks: SinkHooks): OpenClipSink => {
    const files = new Map<string, string>();
    const running = new Set<SinkChild>();
    let failures = 0;
    let dead = false;
    return {
      kind: 'clip',
      preload(clips) {
        try {
          host.mkdir(spec.dir);
          let n = 0;
          for (const [id, bytes] of clips) {
            const path = `${spec.dir}/${id.replace(/[^A-Za-z0-9._-]/g, '_')}-${files.size + n++}.wav`;
            host.writeFile(path, bytes);
            files.set(id, path);
          }
        } catch (error) {
          if (!dead) {
            dead = true;
            hooks.onFail(`${spec.id}: ${String((error as { code?: unknown }).code ?? (error as Error).message)}`);
          }
        }
        return Promise.resolve();
      },
      play(id, options) {
        const path = files.get(id);
        if (dead || path === undefined || running.size >= 4) return;
        const volume = clamp(options?.volume, 0, 1, 1);
        const args = spec.args.map((a) => (a === '{file}' ? path : a === '{volume}' ? String(Math.round(volume * 100) / 100) : a));
        const child = start(spec.command, args, false, (reason) => {
          if (child !== null) running.delete(child);
          // The player exits after every clip; only a player that cannot run at all is a failure.
          if (/exited \(0\)/.test(reason)) {
            failures = 0;
            return;
          }
          if (++failures >= 3 && !dead) {
            dead = true;
            hooks.onFail(reason);
          }
        });
        if (child !== null) {
          running.add(child);
          try {
            child.stdin?.end();
          } catch {
            // Not needed.
          }
        }
      },
      loop() {
        // No looping player: music stays off with this sink.
      },
      close() {
        dead = true;
        for (const child of running) {
          try {
            child.kill();
          } catch {
            // Already gone.
          }
        }
        running.clear();
        return Promise.resolve();
      },
    };
  };

  /** Writes what it is asked to play as lines of JSON: the fake sink of the tests. */
  const openRecord = (spec: Extract<SinkSpec, { kind: 'record' }>, hooks: SinkHooks): OpenClipSink => {
    let dead = false;
    const line = (value: Record<string, unknown>): void => {
      if (dead) return;
      try {
        host.appendFile(spec.file, `${JSON.stringify(value)}\n`);
      } catch (error) {
        dead = true;
        hooks.onFail(`${spec.id}: ${String((error as { code?: unknown }).code ?? (error as Error).message)}`);
      }
    };
    const round = (v: number | undefined, fallback: number): number => Math.round(clamp(v, -1, 1, fallback) * 1000) / 1000;
    line({ t: 'open', sink: spec.id });
    return {
      kind: 'clip',
      preload(clips) {
        line({ t: 'preload', clips: [...clips.keys()], bytes: [...clips.values()].reduce((n, b) => n + b.length, 0) });
        return Promise.resolve();
      },
      preloadFile(id, path) {
        line({ t: 'preload-file', clip: id, path });
      },
      play(id, options) {
        line({ t: 'play', clip: id, volume: round(options?.volume, 1), pan: round(options?.pan, 0) });
      },
      loop(id) {
        line({ t: 'loop', clip: id });
      },
      loopAt(id, volume, fadeMs) {
        line({ t: 'loop', clip: id, volume: round(volume, 1), fadeMs: Math.round(fadeMs) });
      },
      musicVolume(volume, fadeMs) {
        line({ t: 'music-volume', volume: round(volume, 1), fadeMs: Math.round(fadeMs) });
      },
      hush() {
        line({ t: 'hush' });
      },
      close() {
        line({ t: 'close' });
        dead = true;
        return Promise.resolve();
      },
    };
  };

  const open = (spec: SinkSpec, hooks: SinkHooks): OpenSink => {
    if (spec.kind === 'process') return openProcess(spec, hooks);
    if (spec.kind === 'clip-helper') return openHelper(spec, hooks);
    if (spec.kind === 'clip-spawn') return openSpawn(spec, hooks);
    return openRecord(spec, hooks);
  };

  return { createPacer, parsePosition, helperHeader, open };
}
