/**
 * The terminal session (contracts/terminal.ts TerminalSession): raw mode, the probe, the caps, the
 * modes, the decoder on stdin, and the teardown on every exit path.
 *
 * Lifecycle:
 *
 * ```text
 *   passive ── no TTY, CI or TERM=dumb: no raw mode, no bytes written, nothing read, Tier D
 *   ready ───── raw mode on, probe done (or painted from the cache, confirming in the background)
 *     │ enter()                       │ SIGTSTP
 *     ▼                               ▼
 *   entered ── alt screen + modes ─► suspended ── SIGCONT ─► entered (full repaint requested)
 *     │ restore() (any state, any exit path)
 *     ▼
 *   closed
 * ```
 *
 * **Replies.** The decoder (src/engine/input) owns stdin and splits replies off as TermReplies; the
 * session routes each one to the oldest outstanding query batch (`ReplyCollector`), and handles the
 * rest (cell sizes after a resize, colour-scheme changes) itself. Every decoded event, replies
 * included, then goes to `onEvent` listeners in order (the host needs `dsr` replies for the
 * presenter's frame fences). See probe.ts for why term/ does not parse bytes itself.
 *
 * **Never block the first paint** (report 02 §3.1 #3): with a cache entry for this terminal,
 * `openTerminal` resolves at once and the probe confirms in the background (`onCaps` fires if
 * anything changed). Without one it waits for the DA1 sentinel: 250 ms at most locally, 1500 ms
 * over SSH or a multiplexer.
 *
 * **A timeout is not a verdict.** One slow first answer (a busy machine, a slow SSH hop) must not
 * lock a terminal out of every game. So an unanswered probe is never saved to the cache, a cached
 * `answered: false` (written by older builds) is ignored and probed again in the foreground, and the
 * late replies still upgrade the caps live and are saved then (report 02 §3.2 #3).
 *
 * **Replies never reach the shell.** The terminal answers queries on stdin. Cooked mode echoes
 * whatever is in flight and leaves it in the tty queue for the shell to read as typed input, so
 * `restore()` keeps raw mode and keeps reading until the replies of every batch in flight have
 * landed, for at most the probe timeout (`settle()`), before it switches back. The screen side of
 * the teardown is still immediate. Exit paths that cannot wait (`exit`, a crash, a re-raised signal)
 * use `restoreNow()`, which reads the replies synchronously for at most EXIT_DRAIN_MS where the IO
 * can (`SyncDrainIO`). A SIGTSTP stop does the same for frame fences: after the teardown it sends a
 * DA1 sentinel and keeps raw mode until the sentinel's reply arrives (the terminal answers in order,
 * so every earlier reply has landed and the teardown was parsed), for at most SUSPEND_WAIT_MS, and
 * only then goes cooked and stops. Otherwise a fence reply could echo as `^[[0n` at the prompt.
 * `restore()` uses the same sentinel on every exit that can wait (quit, a handled signal, a
 * hand-back to a parent): the presenter's frame fences are not query batches, so without it a
 * fence still in flight at exit echoed at the prompt (Phase 0 gate, D3). It waits at most
 * CLOSE_WAIT_MS for the sentinel.
 *
 * **Deviation:** `restore()` before `enter()` writes nothing. Nothing on screen was changed (the
 * probe's kitty push is popped in the same write), and the canonical teardown would pop the user's
 * title and, through `?1049l`'s cursor restore, move the shell's cursor to the top-left corner.
 */

import { KITTY_FLAGS_GAME, KITTY_FLAGS_TEXT, Seq, oscTitle } from '../contracts/index.js';
import type {
  CapsOverrides,
  CapsSource,
  Clock,
  DecodedEvent,
  InputDecoder,
  KeyboardMode,
  MouseTracking,
  ProbeOptions,
  RawWriter,
  ResizeEvent,
  Size,
  TermIO,
  TermReply,
  TerminalCaps,
  TerminalProfile,
  TerminalSession,
} from '../contracts/index.js';
import { createDecoder } from '../input/index.js';
import { createFileCapsCache, cacheKey, type CapsCache } from './cache.js';
import { deriveCaps, estimatedFacts, repaintMode, sameCaps } from './derive.js';
import { PROBE_TIMEOUT_LOCAL_MS, escTimeoutMs, fingerprintEnvironment, isInteractive, mergeOverrides, overridesFromEnv, probeTimeoutMs, type EnvFingerprint } from './env.js';
import { MODES_OFF, enterPrefix, screenPrefix, teardownSequence, transition, type ModeState } from './modes.js';
import { sudocadeHome, terminalsCachePath } from './paths.js';
import {
  CELL_SIZE_QUERY,
  NO_FACTS,
  ReplyCollector,
  WIDTH_SENTINELS,
  identifyBatch,
  kittyConfirmBatch,
  mergeFacts,
  paletteBatch,
  widthProbeBytes,
  type CollectorSpec,
  type IdentifyPlan,
  type ProbeFacts,
  type QueryBatch,
} from './probe.js';
import type { SyncDrainIO } from './node-io.js';
import { installExitHooks, nodeProcess, type ExitSignal, type ProcessLike } from './process.js';
import { BUILTIN_TERMINAL_PROFILES, extendedQuirks, resolveIdentity, type IdentityMatch } from './profiles.js';

/** Options for `openTerminal`: the contract's ProbeOptions plus the session's seams and settings. */
export interface OpenTerminalOptions extends ProbeOptions {
  /** The decoder that owns stdin (default: `createDecoder` from src/engine/input). */
  readonly decoder?: InputDecoder;
  /** Engine clock for reply times and timeouts (default: `performance.now` + `setTimeout`). */
  readonly clock?: Clock;
  /** The probe cache (default: `$SUDOCADE_HOME/terminals.json`); null disables it entirely. */
  readonly cache?: CapsCache | null;
  /** Where exit, signal and job-control hooks go (default: the real process); null installs none. */
  readonly process?: ProcessLike | null;
  /** After restore on SIGINT/SIGTERM/SIGHUP: return true to exit yourself instead of re-raising. */
  readonly onSignal?: (signal: ExitSignal) => boolean;
  /** Keyboard encoding `enter()` pushes (default 'game'). */
  readonly keyboard?: KeyboardMode;
  /** Mouse tracking `enter()` turns on (default 'drag': clicks, drags and wheel; no hover). */
  readonly mouse?: MouseTracking;
  /**
   * Start with 1016 pixel mouse reports when the terminal confirms them and the cell size is known
   * (the session then tells the decoder, `InputDecoder.setMousePixels`, on every change). Off by
   * default: only games that aim with sub-cell precision need it (they ask with `setMouseTracking`),
   * and cell reports are cheaper to route.
   */
  readonly pixelMouse?: boolean;
  /** Window title set on `enter()` (OSC 2). */
  readonly title?: string;
  /** Measure glyph widths with cursor position reports on `enter()` when unknown (default true). */
  readonly measureWidths?: boolean;
  /** Diagnostics: cache errors, late replies. */
  readonly log?: (message: string) => void;
}

/** The session state (see the file comment). */
export type SessionState = 'passive' | 'ready' | 'entered' | 'suspended' | 'closed';

/** TerminalSession plus what the hub, `sudocade doctor` and tests need to see. */
export interface SudocadeTerminalSession extends TerminalSession {
  readonly state: SessionState;
  readonly keyboardMode: KeyboardMode;
  readonly mouseTracking: MouseTracking;
  /** The profile that named this terminal (quirks, tips), if any. */
  readonly profile: TerminalProfile | undefined;
  /** The merged overrides in force (cache entry, caller, environment). */
  readonly overrides: CapsOverrides;
  /** `PresenterOptions.repaint` for this terminal. */
  readonly repaint: 'diff' | 'full';
  /** The probe facts behind `caps` (for `sudocade doctor` and bug reports). */
  readonly facts: ProbeFacts;
  /** Kitty images were shown: the teardown deletes them (APC, only where APC is safe). */
  markGraphicsUsed(): void;
  /** SIGCONT handling: resume after our own suspend, or re-assert raw mode after someone else's stop. */
  handleContinue(): void;
  /**
   * Resolves once no query batch is in flight: every batch got its DA1, or the probe timeout passed
   * since this call. Late replies to a batch that already timed out count as in flight (they upgrade
   * the caps when they land). Short-lived callers (`sudocade doctor`, a tier refusal) await this before
   * reading the caps or restoring.
   */
  settle(): Promise<void>;
  /** Resolves when the session is fully closed: cooked mode back, stdin and hooks released. */
  readonly closed: Promise<void>;
  /**
   * `restore()` for exit paths that cannot wait for the event loop (`exit`, a crash, a re-raised
   * signal): everything happens before it returns. Replies still on their way are read
   * synchronously for at most EXIT_DRAIN_MS where the IO can do that.
   */
  restoreNow(): void;
}

/**
 * The longest a SIGTSTP stop waits for the terminal to answer the stop sentinel (see the file
 * comment). It usually answers within a millisecond; a terminal that never does still stops after
 * this, with the writer worker's teardown long written.
 */
export const SUSPEND_WAIT_MS = 300;

/**
 * The longest `restore()` keeps raw mode while it waits for the close sentinel (see the file
 * comment). A terminal answers DA1 within milliseconds; this only bounds one that never does.
 */
export const CLOSE_WAIT_MS = 300;

/**
 * The longest `restoreNow()` keeps raw mode and reads stdin, synchronously, for replies still on
 * their way (a frame fence written just before a crash). On a local terminal the DA1 sentinel it
 * sends is answered within a millisecond or two and ends the wait; over SSH or a multiplexer no
 * sentinel is sent (its own reply could not be back in time) and the whole bound is spent.
 */
export const EXIT_DRAIN_MS = 30;

/**
 * The same bound where a sentinel was sent. Its reply ends the wait, so only a computer too busy to
 * answer at once spends any of this (on a loaded one 30 ms let the replies echo at the prompt).
 */
export const EXIT_ANSWER_MS = 200;

/** A DA1 reply (`CSI ? … c`) in a byte stream read as latin1. */
const DA1_REPLY = /\x1b\[\?[0-9;]*c/g;

/** An expired batch older than this stops waiting for its DA1 (the decoder's swallow window is 3 s). */
export const STALE_BATCH_MS = 10_000;

/** Events held while nobody listens yet (typing during the probe), oldest dropped first. */
const MAX_BUFFERED_EVENTS = 512;

/** The production clock: `performance.now()` with `setTimeout` to absolute deadlines. */
export function systemTermClock(): Clock {
  return {
    now: () => performance.now(),
    at(deadline, callback) {
      const timer = setTimeout(callback, Math.max(0, deadline - performance.now()));
      return () => clearTimeout(timer);
    },
  };
}

interface Outstanding {
  readonly collector: ReplyCollector;
  readonly onDone: (collector: ReplyCollector, answered: boolean) => void;
  readonly onLate?: (collector: ReplyCollector) => void;
  cancel: () => void;
  expired: boolean;
}

/** One live session per process object: a second one would fight over raw mode and the teardown. */
const liveSessions = new WeakMap<object, TermSession>();

class TermSession implements SudocadeTerminalSession {
  readonly io: TermIO;
  private readonly options: OpenTerminalOptions;
  private readonly clock: Clock;
  private readonly fp: EnvFingerprint;
  private readonly profiles: readonly TerminalProfile[];
  private readonly cache: CapsCache | null;
  private readonly proc: ProcessLike | null;
  private readonly key: string;
  private readonly timeoutMs: number;
  private decoder: InputDecoder | undefined;

  private stateValue: SessionState;
  private suspendedFrom: 'ready' | 'entered' = 'entered';
  private factsValue: ProbeFacts = NO_FACTS;
  private factsFromProbe = false;
  private match: IdentityMatch = { identity: { name: 'unknown', via: 'none' }, profile: undefined };
  private capsValue: TerminalCaps | undefined;
  private overridesValue: CapsOverrides = {};
  private sizeValue: Size;
  private applied: ModeState = MODES_OFF;
  private keyboard: KeyboardMode;
  private mouse: MouseTracking;
  private pixels: boolean;
  private title: string | undefined;
  private writer: RawWriter | undefined;
  private imagesUsed = false;
  /** False after the identify batch went unanswered: send nothing more (report 02 §3.2). */
  private queriesAllowed = true;

  private readonly listeners = new Set<(event: DecodedEvent) => void>();
  private readonly capsListeners = new Set<(caps: TerminalCaps) => void>();
  private buffered: DecodedEvent[] = [];
  private readonly outstanding: Outstanding[] = [];
  private readonly cleanups: (() => void)[] = [];
  private cancelFlush: (() => void) | undefined;
  private lastCellPx: Size | undefined;
  private lastKeyboardModes: { kitty: boolean; win32: boolean } | undefined;
  /** Probe rounds `start()` awaits; `restore()` releases them so `openTerminal` never hangs. */
  private readonly waiters = new Set<() => void>();
  /** `settle()` callers, released when nothing is in flight any more (or their bound passes). */
  private readonly settleWaiters = new Set<() => void>();
  /** Closed, but raw mode stays on while the replies in flight are read (see the file comment). */
  private draining = false;
  /** A SIGTSTP stop waiting for the DA1 sentinel's reply (raw mode still on until it fires). */
  private stopWhenAnswered: (() => void) | undefined;
  /** `restore()` waiting for its close sentinel's DA1 reply; cancels the CLOSE_WAIT_MS timer too. */
  private closeWhenAnswered: (() => void) | undefined;
  private cancelCloseWait: (() => void) | undefined;
  /**
   * Set by `restoreNow()`: the process ends now, so `restore()` must not send the close sentinel
   * and wait for the event loop. A reply nobody reads lands on the cooked tty and echoes at the
   * prompt as `^[[?62;…c` (Phase 1 gate: the crash path echoed it in 11 of 16 harness runs);
   * `drainNow()` sends its own sentinel only where it can read the reply before it returns.
   */
  private closingNow = false;
  /** Suspended with raw mode still on: `cookForStop` (or closing) must turn it off. */
  private rawWhileStopping = false;
  /** The state `restore()` found: decides whether raw mode is ours to turn off. */
  private closedFrom: SessionState | undefined;
  private finished = false;
  private resolveClosed: () => void = () => {};
  readonly closed: Promise<void> = new Promise((resolve) => (this.resolveClosed = resolve));

  constructor(io: TermIO, options: OpenTerminalOptions) {
    this.io = io;
    this.options = options;
    this.clock = options.clock ?? systemTermClock();
    this.fp = fingerprintEnvironment(io);
    this.profiles = options.profiles ?? BUILTIN_TERMINAL_PROFILES;
    this.proc = options.process === undefined ? nodeProcess() : options.process;
    this.key = cacheKey(this.fp, io.env);
    this.timeoutMs = options.timeoutMs ?? probeTimeoutMs(this.fp.caps);
    this.keyboard = options.keyboard ?? 'game';
    this.mouse = options.mouse ?? 'drag';
    this.pixels = options.pixelMouse === true;
    this.title = options.title;
    this.sizeValue = io.size();
    this.stateValue = isInteractive(this.fp) ? 'ready' : 'passive';
    this.cache =
      options.cache !== undefined
        ? options.cache
        : this.stateValue === 'passive'
          ? null
          : createFileCapsCache(terminalsCachePath(sudocadeHome(io.env, io.platform), io.platform), {
              onError: (e) => this.log(`terminals.json not saved: ${String(e)}`),
            });
  }

  // ─── Public surface ────────────────────────────────────────────────────────────────────────────

  get caps(): TerminalCaps {
    if (this.capsValue === undefined) throw new Error('terminal session is not open yet');
    return this.capsValue;
  }

  get size(): Size {
    return this.sizeValue;
  }

  get state(): SessionState {
    return this.stateValue;
  }

  get keyboardMode(): KeyboardMode {
    return this.keyboard;
  }

  get mouseTracking(): MouseTracking {
    return this.mouse;
  }

  get profile(): TerminalProfile | undefined {
    return this.match.profile;
  }

  get overrides(): CapsOverrides {
    return this.overridesValue;
  }

  get repaint(): 'diff' | 'full' {
    return repaintMode(this.caps, this.overridesValue, this.match.profile);
  }

  get facts(): ProbeFacts {
    return this.factsValue;
  }

  onEvent(listener: (event: DecodedEvent) => void): () => void {
    this.listeners.add(listener);
    if (this.listeners.size === 1 && this.buffered.length > 0) {
      queueMicrotask(() => {
        const events = this.buffered;
        this.buffered = [];
        for (const event of events) this.emit(event);
      });
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  onCaps(listener: (caps: TerminalCaps) => void): () => void {
    this.capsListeners.add(listener);
    return () => {
      this.capsListeners.delete(listener);
    };
  }

  enter(): void {
    if (this.stateValue !== 'ready') return;
    const desired = this.desiredModes();
    const prefix = enterPrefix(this.title) + transition(MODES_OFF, desired);
    this.setApplied(desired);
    this.stateValue = 'entered';
    const batch = this.enterBatch(desired);
    if (batch === undefined) {
      this.out(prefix);
      return;
    }
    this.send(batch.batch, batch.spec, {
      prefix,
      onDone: (collector) => {
        // Only the game-flags read-back and the widths are new facts; a read-back after pushing text
        // flags lands in `kittyFlags` and says nothing about what game mode honours.
        const { kittyHonoured, widths } = collector.partial;
        const sizes = pixelSizes(collector);
        if (kittyHonoured === undefined && widths === undefined && sizes === undefined) return;
        const update = { ...sizes, ...(kittyHonoured !== undefined ? { kittyHonoured } : {}), ...(widths !== undefined ? { widths } : {}) };
        this.updateFacts(mergeFacts(this.factsValue, update), kittyHonoured !== undefined || widths !== undefined);
      },
    });
  }

  attachWriter(writer: RawWriter | undefined): void {
    // Closing is final. A writer attached after the teardown (a presenter the host was still
    // building when a signal arrived) is stopped at once: its first frame would otherwise land on
    // the user's main screen with the cursor hidden and colours set (Phase 1 audit RT-01).
    if (writer !== undefined && this.stateValue === 'closed') {
      this.safely(() => writer.abortSync());
      return;
    }
    this.writer = writer;
  }

  setKeyboardMode(mode: KeyboardMode): void {
    this.keyboard = mode;
    this.reconcileModes();
  }

  setMouseTracking(mode: MouseTracking, pixels = this.options.pixelMouse === true): void {
    this.mouse = mode;
    this.pixels = pixels;
    this.reconcileModes();
  }

  setTitle(title: string): void {
    this.title = title;
    if (this.stateValue === 'entered') this.out(oscTitle(title));
  }

  markGraphicsUsed(): void {
    this.imagesUsed = true;
  }

  suspend(): void {
    this.suspendFor(undefined);
  }

  /**
   * The suspend behind both `suspend()` and SIGTSTP. With `stopNow` (the signal path) raw mode stays
   * on and a DA1 sentinel goes out; its reply calls `stopNow`, and the stop goes cooked right before
   * it (`cookForStop`). Returns whether it is waiting for that reply.
   */
  private suspendFor(stopNow: (() => void) | undefined): boolean {
    // Stopping mid-drain would park the shell's terminal in raw mode: give up on the replies.
    if (this.draining) this.finishClose();
    if (this.io.platform === 'win32') return false;
    if (this.stateValue === 'entered') {
      this.out(teardownSequence({ images: this.imagesUsed && this.caps.probe.apcSafe }));
      this.setApplied(MODES_OFF);
      this.suspendedFrom = 'entered';
    } else if (this.stateValue === 'ready') {
      this.suspendedFrom = 'ready';
    } else {
      return false;
    }
    if (stopNow === undefined) this.safely(() => this.io.setRawMode(false));
    this.stateValue = 'suspended';
    this.emit({ type: 'visibility', visible: false, time: this.clock.now() });
    if (stopNow === undefined) return false;
    this.rawWhileStopping = true;
    this.stopWhenAnswered = stopNow;
    this.out(Seq.da1);
    return true;
  }

  /** Right before our own SIGSTOP: cooked mode, which `suspendFor` held back. */
  private cookForStop(): void {
    this.stopWhenAnswered = undefined;
    if (!this.rawWhileStopping) return;
    this.rawWhileStopping = false;
    this.safely(() => this.io.setRawMode(false));
  }

  resume(): void {
    if (this.stateValue !== 'suspended') return;
    // A SIGCONT before the stop: raw mode never went off, and the sentinel's reply means nothing now.
    this.stopWhenAnswered = undefined;
    this.rawWhileStopping = false;
    this.safely(() => this.io.setRawMode(true));
    if (this.suspendedFrom === 'ready') {
      this.stateValue = 'ready';
      this.emit({ type: 'visibility', visible: true, time: this.clock.now() });
      return;
    }
    const desired = this.desiredModes();
    this.setApplied(desired);
    this.out(enterPrefix(this.title) + transition(MODES_OFF, desired));
    this.stateValue = 'entered';
    this.emit({ type: 'visibility', visible: true, time: this.clock.now() });
    this.requestRepaint();
  }

  handleContinue(): void {
    if (this.stateValue === 'suspended') {
      this.resume();
      return;
    }
    if (this.stateValue !== 'ready' && this.stateValue !== 'entered') return;
    // Stopped by someone else (`kill -STOP`, a debugger): the shell may have put the TTY back in
    // cooked mode, and libuv skips setRawMode(true) when it believes raw mode is already on.
    this.safely(() => {
      this.io.setRawMode(false);
      this.io.setRawMode(true);
    });
    if (this.stateValue !== 'entered') return;
    // Re-send every mode except the kitty entry, which the shell does not pop (pushing again would
    // leave two entries for one teardown pop).
    const desired = this.desiredModes();
    const keep: ModeState = { ...MODES_OFF, kittyFlags: this.applied.kittyFlags, win32Input: this.applied.win32Input };
    this.setApplied(desired);
    this.out(screenPrefix() + (this.title !== undefined ? oscTitle(this.title) : '') + transition(keep, desired));
    this.requestRepaint();
  }

  restore(): void {
    if (this.stateValue === 'closed') return;
    const previous = this.stateValue;
    this.closedFrom = previous;
    this.stateValue = 'closed';
    if (liveSessions.get(this.proc ?? this) === this) liveSessions.delete(this.proc ?? this);
    for (const release of [...this.waiters]) release();
    this.waiters.clear();
    if (previous !== 'passive') {
      const writer = this.writer;
      this.writer = undefined;
      if (writer !== undefined) this.safely(() => writer.abortSync());
      if (previous === 'entered') {
        const images = this.imagesUsed && this.capsValue?.probe.apcSafe === true;
        this.safely(() => this.io.write(teardownSequence({ images })));
      }
      this.setApplied(MODES_OFF);
    }
    // Raw mode is still on (ready or entered) and the terminal may still owe us replies (probe
    // batches, frame fences): keep reading them so they are neither echoed nor left in the tty queue
    // for the shell (see the file comment). The DA1 sentinel goes out after the teardown; the terminal
    // answers in order, so its reply means every earlier one has been read.
    const raw = previous === 'ready' || previous === 'entered';
    // The process ends now: `restoreNow()` reads what it can synchronously and finishes the close.
    if (this.closingNow) return;
    // Only after enter(): before it nothing sent fences, and restore() then writes nothing at all.
    const sentinel = previous === 'entered' && this.queriesAllowed;
    if (sentinel || (raw && this.inFlight())) {
      this.draining = true;
      const answered = sentinel ? this.closeSentinel() : Promise.resolve();
      void Promise.all([answered, this.settle()]).then(() => this.finishClose());
      return;
    }
    this.finishClose();
  }

  /** Sends the close sentinel; resolves when it is answered or after CLOSE_WAIT_MS. */
  private closeSentinel(): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        this.closeWhenAnswered = undefined;
        this.cancelCloseWait?.();
        this.cancelCloseWait = undefined;
        resolve();
      };
      this.closeWhenAnswered = done;
      this.cancelCloseWait = this.clock.at(this.clock.now() + CLOSE_WAIT_MS, done);
      // The writer is gone (aborted above), so this lands right behind the teardown. A TTY that
      // cannot be written to will not answer either: go cooked at once.
      try {
        this.io.write(Seq.da1);
      } catch (error) {
        this.log(`terminal I/O failed: ${String(error)}`);
        done();
      }
    });
  }

  restoreNow(): void {
    this.closingNow = true;
    const wasEntered = this.stateValue === 'entered';
    this.restore();
    if (!this.finished) this.drainNow(wasEntered);
    this.finishClose();
  }

  /**
   * The synchronous half of `restoreNow()`: raw mode is still on and the process ends as soon as
   * this returns, so replies still on their way are read here, for at most EXIT_DRAIN_MS, instead of
   * landing on the cooked tty (a frame fence written right before a crash echoed `^[[0n` at the
   * prompt in about 1 of 40 mid-game crashes, Phase 1 audit RT-14). With a sentinel: EXIT_ANSWER_MS.
   *
   * What it waits for is a DA1 reply per query still unanswered: the terminal answers in order, so
   * the last one means everything before it was read. Those are the probe batches in flight, a close
   * or stop sentinel `restore()` or a SIGTSTP already sent, and, for a session that was drawing, one
   * new sentinel behind the teardown (frame fences are the presenter's, so the session cannot know
   * whether one is out). No new sentinel goes out on a slow link (SSH, a multiplexer), where its reply
   * could not be back in time and would be the one that echoes: there the whole bound is spent
   * reading. An IO that cannot read synchronously (Windows, tests) skips all of it.
   */
  private drainNow(wasEntered: boolean): void {
    const io = this.io as TermIO & Partial<SyncDrainIO>;
    const raw = this.closedFrom === 'ready' || this.closedFrom === 'entered' || this.rawWhileStopping;
    if (!raw || typeof io.drainInputSync !== 'function') return;
    let expected = this.outstanding.filter((o) => !o.expired).length + (this.closeWhenAnswered !== undefined ? 1 : 0) + (this.stopWhenAnswered !== undefined ? 1 : 0);
    // Nothing was asked and nothing was drawn: no reply can be on its way.
    if (expected === 0 && !wasEntered) return;
    const sentinel = wasEntered && this.queriesAllowed && probeTimeoutMs(this.fp.caps) <= PROBE_TIMEOUT_LOCAL_MS;
    let tail = '';
    let seen = 0;
    this.safely(() => {
      io.drainInputSync?.(
        sentinel ? EXIT_ANSWER_MS : EXIT_DRAIN_MS,
        (chunk) => {
          if (expected === 0) return false;
          for (const byte of chunk) tail += String.fromCharCode(byte);
          let last = 0;
          DA1_REPLY.lastIndex = 0;
          while (DA1_REPLY.exec(tail) !== null) {
            seen += 1;
            last = DA1_REPLY.lastIndex;
          }
          // Keep only what could still be the start of a reply cut in two by the read.
          tail = tail.slice(Math.max(last, tail.length - 32));
          return seen >= expected;
        },
        () => {
          // Only now, with the terminal open for reading: a sentinel whose reply nobody reads would
          // be the reply that echoes. A write that fails (the terminal hung up) ends the drain.
          if (!sentinel) return;
          this.io.write(Seq.da1);
          expected += 1;
        },
      );
    });
  }

  settle(): Promise<void> {
    if (this.finished || !this.inFlight()) return Promise.resolve();
    return new Promise((resolve) => {
      let cancel: () => void = () => {};
      const done = (): void => {
        this.settleWaiters.delete(done);
        cancel();
        resolve();
      };
      this.settleWaiters.add(done);
      cancel = this.clock.at(this.clock.now() + this.timeoutMs, done);
    });
  }

  /** True while a batch waits for its DA1 (a timed-out one too, until it goes stale). */
  private inFlight(): boolean {
    const now = this.clock.now();
    return this.outstanding.some((o) => !o.expired || now - o.collector.startedAt <= STALE_BATCH_MS);
  }

  /** Releases `settle()` callers once nothing is in flight. */
  private checkSettled(): void {
    if (this.settleWaiters.size === 0 || this.inFlight()) return;
    for (const done of [...this.settleWaiters]) done();
  }

  /** The second half of `restore()`: cooked mode, stdin and hooks released. Idempotent. */
  private finishClose(): void {
    if (this.finished || this.stateValue !== 'closed') return;
    this.finished = true;
    this.draining = false;
    for (const o of this.outstanding) o.cancel();
    this.outstanding.length = 0;
    this.cancelFlush?.();
    this.cancelFlush = undefined;
    // Suspended already went cooked (unless closed while its stop waited); passive never left it.
    if (this.closedFrom === 'ready' || this.closedFrom === 'entered' || this.rawWhileStopping) this.safely(() => this.io.setRawMode(false));
    this.rawWhileStopping = false;
    this.stopWhenAnswered = undefined;
    this.closeWhenAnswered = undefined;
    this.cancelCloseWait?.();
    this.cancelCloseWait = undefined;
    for (const cleanup of this.cleanups.splice(0).reverse()) this.safely(cleanup);
    for (const done of [...this.settleWaiters]) done();
    this.resolveClosed();
  }

  // ─── Opening ───────────────────────────────────────────────────────────────────────────────────

  async start(): Promise<void> {
    const cached = this.cache !== null && this.stateValue !== 'passive' ? this.cache.get(this.key) : undefined;
    this.overridesValue = mergeOverrides(cached?.overrides, this.options.overrides, overridesFromEnv(this.io.env));

    if (this.stateValue === 'passive') {
      this.setFactsFromEstimate('env', false);
      return;
    }
    const owner = this.proc ?? this;
    const live = liveSessions.get(owner);
    if (live !== undefined && live.state !== 'closed') throw new Error('a terminal session is already open in this process');
    liveSessions.set(owner, this);

    try {
      this.io.setRawMode(true);
      if (this.proc !== null) {
        this.cleanups.push(
          installExitHooks(this.proc, {
            restore: () => this.restoreNow(),
            restoreSoon: () => this.restore(),
            suspend: (stopNow) => (this.suspendFor(stopNow) ? SUSPEND_WAIT_MS : 0),
            beforeStop: () => this.cookForStop(),
            resume: () => this.handleContinue(),
            ...(this.options.onSignal !== undefined ? { onSignal: this.options.onSignal } : {}),
          }),
        );
      }
      this.decoder = this.options.decoder ?? createDecoder({ escTimeoutMs: escTimeoutMs(this.fp.caps) });
      this.syncDecoderKeyboard();
      this.cleanups.push(this.io.onData((chunk) => this.feed(chunk)));
      this.cleanups.push(this.io.onResize(() => this.handleResize()));

      const source = this.options.source;
      const skipProbe = source !== undefined && source !== 'probe' && source !== 'cache';
      if (skipProbe) {
        this.setFactsFromEstimate(source, true);
        return;
      }
      // A cached timeout says only that one probe was slow, never that the terminal is mute.
      if (cached !== undefined && cached.facts.answered && this.options.useCache !== false) {
        this.factsValue = cached.facts;
        this.recompute('cache', false);
        void this.identify(true);
        return;
      }
      await this.identify(false);
      if (this.stateValue !== 'closed' && this.queriesAllowed && this.factsValue.kittyFlags !== undefined && this.overridesValue.keyboard !== 'legacy') {
        await this.confirmKitty();
      }
      this.recompute('probe', false);
      // Closed while probing (a signal, an exit): the caps stay readable, nothing is saved.
      if (this.stateValue !== 'closed') this.persist();
    } catch (error) {
      this.restore();
      throw error;
    }
  }

  private setFactsFromEstimate(source: CapsSource, assume: boolean): void {
    const env = resolveIdentity({ term: this.fp.term }, this.io.env, this.profiles);
    this.factsValue = estimatedFacts(env.profile);
    this.recompute(source, false, assume && env.profile !== undefined);
  }

  /** What the identify batch may contain, from the environment alone (nothing has answered yet). */
  private identifyPlan(): IdentifyPlan {
    const envMatch = resolveIdentity({ term: this.fp.term }, this.io.env, this.profiles);
    const q = extendedQuirks(envMatch.profile);
    const known = envMatch.profile !== undefined && envMatch.identity.via === 'env';
    const passthrough = !this.fp.caps.isTmux && !this.fp.caps.isScreen;
    return {
      minimal: this.fp.minimalProbe,
      modes: q.printsModeQueries !== true,
      // DCS only to terminals positively known to be safe, and only when truecolor is still open.
      dcs: known && passthrough && q.dcsSafe === true && !this.fp.colorterm && q.truecolor !== true,
      apc: known && passthrough && q.apcSafe === true && this.overridesValue.graphics !== 'cells',
      win32: this.io.platform === 'win32' && this.io.vtInput,
    };
  }

  /**
   * Round 1. In the background (cache hit) the fresh answers replace the cached round-1 facts, while
   * measurements only enter() makes (kitty read-back, widths) are kept if the terminal is the same.
   */
  private identify(background: boolean): Promise<void> {
    return this.wait((resolve) => {
      const base = (collector: ReplyCollector, answered: boolean): ProbeFacts =>
        mergeFacts(NO_FACTS, { ...collector.partial, answered, durationMs: Math.round(collector.durationMs ?? this.timeoutMs), timeoutMs: this.timeoutMs });
      const finish = (fresh: ProbeFacts): void => {
        const facts = background || this.factsFromProbe ? carryMeasurements(fresh, this.factsValue) : fresh;
        if (background) this.updateFacts(facts, true, 'probe');
        else this.factsValue = facts;
      };
      this.send(identifyBatch(this.identifyPlan()), { label: 'identify', kitty: 'kittyFlags' }, {
        onDone: (collector, answered) => {
          if (!answered) {
            this.queriesAllowed = false;
            this.log(`no DA1 reply within ${this.timeoutMs} ms`);
            // In the background a silent terminal keeps its cached record.
            if (!background) finish(base(collector, false));
          } else {
            finish(base(collector, true));
          }
          resolve();
        },
        onLate: (collector) => {
          // "If replies trickle in later, upgrade live and do not restart" (report 02 §3.2).
          this.queriesAllowed = true;
          this.log('late DA1 reply: upgrading capabilities');
          this.updateFacts(carryMeasurements(base(collector, true), this.factsValue), true, 'probe');
        },
      });
    });
  }

  /** Round 2: push game flags, read back, pop (one write). */
  private confirmKitty(): Promise<void> {
    return this.wait((resolve) => {
      this.send(kittyConfirmBatch(), { label: 'kitty', kitty: 'kittyHonoured' }, {
        onDone: (collector) => {
          const honoured = collector.partial.kittyHonoured;
          if (honoured !== undefined) this.factsValue = { ...this.factsValue, kittyHonoured: honoured };
          resolve();
        },
        onLate: (collector) => {
          const honoured = collector.partial.kittyHonoured;
          if (honoured !== undefined) this.updateFacts({ ...this.factsValue, kittyHonoured: honoured }, true);
        },
      });
    });
  }

  /** The queries `enter()` appends: the kitty read-back on the alternate screen, and the width probe. */
  private enterBatch(desired: ModeState): { batch: QueryBatch; spec: CollectorSpec } | undefined {
    if (!this.queriesAllowed || !this.factsValue.answered || this.fp.minimalProbe) return undefined;
    let bytes = '';
    const expects: QueryBatch['expects'][number][] = [];
    if (desired.kittyFlags !== 0) {
      bytes += Seq.kittyQuery;
      expects.push('kittyKeyboard');
    }
    const measure = this.options.measureWidths !== false && this.factsValue.widths === undefined;
    if (measure) {
      bytes += widthProbeBytes();
      for (let i = 0; i < WIDTH_SENTINELS.length; i++) expects.push('cpr');
    }
    if (bytes === '') return undefined;
    expects.push('da1');
    return {
      batch: { bytes: bytes + Seq.da1, expects },
      spec: {
        label: 'enter',
        kitty: desired.kittyFlags === KITTY_FLAGS_GAME ? 'kittyHonoured' : 'kittyFlags',
        ...(measure ? { widths: WIDTH_SENTINELS.map((s) => s.key) } : {}),
      },
    };
  }

  /** A promise `restore()` can release early (see `waiters`). */
  private wait(run: (resolve: () => void) => void): Promise<void> {
    if (this.stateValue === 'closed') return Promise.resolve();
    return new Promise((resolvePromise) => {
      const release = (): void => {
        this.waiters.delete(release);
        resolvePromise();
      };
      this.waiters.add(release);
      run(release);
    });
  }

  // ─── Queries and replies ───────────────────────────────────────────────────────────────────────

  private send(
    batch: QueryBatch,
    spec: CollectorSpec,
    handlers: { prefix?: string; onDone: Outstanding['onDone']; onLate?: Outstanding['onLate'] },
  ): void {
    // Nothing new goes out once closed (a colour-scheme flip read mid-drain, say).
    if (this.stateValue === 'closed') return;
    const collector = new ReplyCollector(spec, this.clock.now());
    const entry: Outstanding = {
      collector,
      onDone: handlers.onDone,
      ...(handlers.onLate !== undefined ? { onLate: handlers.onLate } : {}),
      cancel: () => {},
      expired: false,
    };
    entry.cancel = this.clock.at(collector.startedAt + this.timeoutMs, () => {
      entry.expired = true;
      entry.onDone(collector, false);
    });

    this.outstanding.push(entry);
    const decoder = this.decoder;
    if (decoder !== undefined) for (const kind of batch.expects) decoder.expect(kind, collector.startedAt);
    this.out((handlers.prefix ?? '') + batch.bytes);
  }

  private feed(chunk: Uint8Array): void {
    const decoder = this.decoder;
    if (decoder === undefined || (this.stateValue === 'closed' && !this.draining)) return;
    this.dispatch(decoder.feed(chunk, this.clock.now()));
    if (!this.draining) this.armFlush();
  }

  /** Arms the lone-ESC timer the decoder asks for. */
  private armFlush(): void {
    this.cancelFlush?.();
    this.cancelFlush = undefined;
    const decoder = this.decoder;
    const deadline = decoder?.deadline;
    if (decoder === undefined || deadline === undefined) return;
    this.cancelFlush = this.clock.at(deadline, () => {
      this.cancelFlush = undefined;
      if (this.stateValue === 'closed') return;
      this.dispatch(decoder.flush(this.clock.now()));
      this.armFlush();
    });
  }

  private dispatch(events: readonly DecodedEvent[]): void {
    for (const event of events) {
      if (this.stateValue === 'closed') {
        // Draining: replies still complete their batches (and late ones still upgrade the saved
        // facts); keys typed in these few ms are dropped, since nobody is listening any more.
        if (this.draining && event.type === 'reply') this.handleReply(event);
        continue;
      }
      if (event.type === 'reply') {
        this.handleReply(event);
      } else if (event.type === 'resize') {
        if (!this.handleReportedResize(event)) continue;
      }
      this.emit(event);
    }
  }

  private handleReply(reply: TermReply): void {
    // A batch that timed out keeps its place so its late replies cannot be mistaken for the next
    // batch's; but one whose DA1 never comes must not swallow replies forever.
    while (this.outstanding[0]?.expired === true && reply.time - this.outstanding[0].collector.startedAt > STALE_BATCH_MS) {
      this.outstanding.shift();
    }
    const head = this.outstanding[0];
    if (head !== undefined && head.collector.accept(reply)) {
      if (head.collector.done) {
        this.outstanding.shift();
        if (head.expired) {
          head.onLate?.(head.collector);
        } else {
          head.cancel();
          head.onDone(head.collector, true);
        }
        this.checkSettled();
      }
      return;
    }
    this.checkSettled();
    if (reply.kind === 'da1' && this.closeWhenAnswered !== undefined) {
      // The close sentinel: every reply sent before it has been read. Go cooked now.
      this.closeWhenAnswered();
      return;
    }
    if (reply.kind === 'da1' && this.stopWhenAnswered !== undefined) {
      // The stop sentinel: everything sent before it was parsed and answered. Stop now.
      const stop = this.stopWhenAnswered;
      this.stopWhenAnswered = undefined;
      stop();
      return;
    }
    // Unsolicited replies: cell sizes after a resize, colour-scheme changes.
    if (reply.kind === 'window' && (reply.op === 4 || reply.op === 6)) {
      const [h, w] = reply.params;
      if (h !== undefined && w !== undefined && h > 0 && w > 0) {
        this.updateFacts({ ...this.factsValue, [reply.op === 6 ? 'cellPx' : 'textPx']: { width: w, height: h } }, false);
      }
    } else if (reply.kind === 'colorScheme') {
      // The scheme flipped (2031): read the new default colours, which decide `palette.dark`.
      if (this.queriesAllowed && this.stateValue !== 'suspended') {
        this.send(paletteBatch(), { label: 'palette', kitty: 'kittyFlags' }, {
          onDone: (collector) => {
            const { fg, bg } = collector.partial;
            this.updateFacts({ ...this.factsValue, ...pixelSizes(collector), ...(fg !== undefined ? { fg } : {}), ...(bg !== undefined ? { bg } : {}) }, false);
          },
        });
      }
    }
  }

  // ─── Resize ────────────────────────────────────────────────────────────────────────────────────

  private handleResize(): void {
    if (this.stateValue === 'closed' || this.stateValue === 'passive') return;
    const size = this.io.size();
    if (size.width === this.sizeValue.width && size.height === this.sizeValue.height) return;
    this.sizeValue = size;
    // The old text-area size no longer matches the grid; the cell size (16 t) survives a resize.
    const { textPx: _stale, ...rest } = this.factsValue;
    this.updateFacts(rest, false);
    this.emit({ type: 'resize', cols: size.width, rows: size.height, time: this.clock.now() });
    // In-band resize (2048) reports pixels by itself; otherwise ask (font zoom changes cell size).
    const asks = this.queriesAllowed && this.factsValue.answered && !this.fp.minimalProbe && !this.capsValue?.inBandResize;
    if (asks && (this.stateValue === 'entered' || this.stateValue === 'ready')) {
      this.decoder?.expect('window', this.clock.now());
      this.out(CELL_SIZE_QUERY);
    }
  }

  /** An in-band (2048) resize from the decoder. Returns false for a duplicate of the last size. */
  private handleReportedResize(event: ResizeEvent): boolean {
    const sameCells = event.cols === this.sizeValue.width && event.rows === this.sizeValue.height;
    const px = event.widthPx !== undefined && event.heightPx !== undefined && event.widthPx > 0 && event.heightPx > 0 ? { width: event.widthPx, height: event.heightPx } : undefined;
    const old = this.factsValue.textPx;
    const samePx = px === undefined || (old !== undefined && old.width === px.width && old.height === px.height);
    if (sameCells && samePx) return false;
    this.sizeValue = { width: event.cols, height: event.rows };
    if (px !== undefined) {
      // 2048 gives the text area; the cell size follows from the grid, so drop a stale 16 t answer.
      const { cellPx: _stale, ...rest } = this.factsValue;
      this.updateFacts({ ...rest, textPx: px }, false);
    }
    return true;
  }

  /** Asks the host for a full repaint: a resize event with the current size (presenter.resize invalidates). */
  private requestRepaint(): void {
    const size = this.io.size();
    this.sizeValue = size;
    this.emit({ type: 'resize', cols: size.width, rows: size.height, time: this.clock.now() });
  }

  // ─── Caps and modes ────────────────────────────────────────────────────────────────────────────

  private updateFacts(facts: ProbeFacts, persist: boolean, source?: CapsSource): void {
    this.factsValue = facts;
    if (persist) this.factsFromProbe = true;
    this.recompute(source ?? this.capsValue?.probe.source ?? 'probe', true);
    if (persist) this.persist();
  }

  private recompute(source: CapsSource, notify: boolean, assumeAnswered = false): void {
    const facts = this.factsValue;
    this.match = resolveIdentity({ xtversion: facts.xtversion, da1: facts.da1, da2: facts.da2, term: this.fp.term }, this.io.env, this.profiles);
    const caps = deriveCaps({
      env: this.fp,
      facts,
      identity: this.match.identity,
      profile: this.match.profile,
      overrides: this.overridesValue,
      size: this.sizeValue,
      source,
      assumeAnswered,
    });
    const previous = this.capsValue;
    this.capsValue = caps;
    if (source === 'probe' && this.stateValue !== 'passive') this.factsFromProbe = true;
    this.syncDecoderCellPx(caps);
    this.syncDecoderKeyboard();
    if (!notify || previous === undefined || sameCaps(previous, caps)) return;
    this.reconcileModes();
    for (const listener of [...this.capsListeners]) listener(caps);
  }

  /**
   * Records the modes the terminal is in. The decoder learns about 1016 here, before the bytes that
   * switch it go out, so no pixel report can be read as cells.
   */
  private setApplied(modes: ModeState): void {
    this.applied = modes;
    if (this.capsValue !== undefined) this.syncDecoderCellPx(this.capsValue);
    this.syncDecoderKeyboard();
  }

  /**
   * Tells the decoder whether a bare ESC can still be a key (not while kitty flag 1 is honoured)
   * and whether `CSI … _` can be a win32 record (only while 9001 is on).
   */
  private syncDecoderKeyboard(): void {
    const decoder = this.decoder;
    if (decoder === undefined) return;
    const honoured = this.capsValue?.keyboard.kitty === true ? this.capsValue.keyboard.flags : 0;
    const modes = { kitty: (this.applied.kittyFlags & honoured & 1) !== 0, win32: this.applied.win32Input };
    if (modes.kitty === this.lastKeyboardModes?.kitty && modes.win32 === this.lastKeyboardModes.win32) return;
    this.lastKeyboardModes = modes;
    decoder.setKeyboardModes(modes);
  }

  private syncDecoderCellPx(caps: TerminalCaps): void {
    const decoder = this.decoder;
    if (decoder === undefined) return;
    const cell = this.applied.mousePixels ? caps.cellPx : undefined;
    if (cell?.width === this.lastCellPx?.width && cell?.height === this.lastCellPx?.height) return;
    this.lastCellPx = cell;
    decoder.setMousePixels(cell);
  }

  private desiredModes(): ModeState {
    const caps = this.caps;
    const mouse: MouseTracking = !caps.mouse.sgr ? 'off' : this.mouse === 'motion' && !caps.mouse.motion ? 'drag' : this.mouse;
    const kittyFlags = !caps.keyboard.kitty ? 0 : this.keyboard === 'game' ? KITTY_FLAGS_GAME : this.keyboard === 'text' ? KITTY_FLAGS_TEXT : 0;
    return {
      mouse,
      // 1016 only when asked for and the cell size is known (the decoder converts pixels to cells).
      mousePixels: mouse !== 'off' && this.pixels && caps.mouse.pixels && caps.cellPx !== undefined && this.decoder !== undefined,
      focus: caps.focusEvents,
      paste: caps.bracketedPaste,
      themeReports: caps.themeReports,
      inBandResize: caps.inBandResize,
      visibility: caps.visibilityReports,
      kittyFlags,
      win32Input: !caps.keyboard.kitty && caps.keyboard.win32Input && this.keyboard === 'game',
    };
  }

  /** Brings the terminal's modes in line with the settings and caps (only while entered). */
  private reconcileModes(): void {
    if (this.stateValue !== 'entered') return;
    const desired = this.desiredModes();
    const bytes = transition(this.applied, desired);
    this.setApplied(desired);
    if (bytes !== '') this.out(bytes);
  }

  private persist(): void {
    // An unanswered probe is not saved: the next launch probes again rather than trusting a timeout.
    if (this.cache === null || !this.factsFromProbe || this.stateValue === 'passive' || !this.factsValue.answered) return;
    try {
      this.cache.put(this.key, this.factsValue);
    } catch (error) {
      this.log(`terminals.json not saved: ${String(error)}`);
    }
  }

  // ─── Output and events ─────────────────────────────────────────────────────────────────────────

  /** The session's own output: through the writer worker once it owns fd 1, else straight to the TTY. */
  private out(bytes: string): void {
    if (bytes === '' || this.stateValue === 'passive' || this.stateValue === 'closed') return;
    const writer = this.writer;
    this.safely(() => (writer !== undefined ? writer.writeRaw(bytes) : this.io.write(bytes)));
  }

  private emit(event: DecodedEvent): void {
    if (this.listeners.size === 0) {
      // Only input is held for a late subscriber: replies already did their job (the probe), and
      // stale ones would only confuse a presenter waiting for its own fence.
      if (event.type === 'reply') return;
      this.buffered.push(event);
      if (this.buffered.length > MAX_BUFFERED_EVENTS) this.buffered.shift();
      return;
    }
    for (const listener of [...this.listeners]) listener(event);
  }

  private safely(run: () => void): void {
    try {
      run();
    } catch (error) {
      this.log(`terminal I/O failed: ${String(error)}`);
    }
  }

  private log(message: string): void {
    this.options.log?.(message);
  }
}

/**
 * Cell and text-area sizes a batch picked up. Answers to a `CSI 16 t` sent after a resize land in
 * whichever batch is waiting when they arrive, so every batch hands them on.
 */
function pixelSizes(collector: ReplyCollector): Pick<ProbeFacts, 'cellPx' | 'textPx'> | undefined {
  const { cellPx, textPx } = collector.partial;
  if (cellPx === undefined && textPx === undefined) return undefined;
  return { ...(cellPx !== undefined ? { cellPx } : {}), ...(textPx !== undefined ? { textPx } : {}) };
}

function sameNumbers(a: readonly number[] | undefined, b: readonly number[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * Keeps measurements that only `enter()` makes (kitty read-back, glyph widths) when a fresh round 1
 * shows the same terminal (same XTVERSION and DA1); drops them when it does not.
 */
export function carryMeasurements(fresh: ProbeFacts, old: ProbeFacts): ProbeFacts {
  const same = fresh.xtversion === old.xtversion && sameNumbers(fresh.da1, old.da1);
  if (!same) return fresh;
  let out = fresh;
  if (out.kittyHonoured === undefined && out.kittyFlags !== undefined && old.kittyHonoured !== undefined) out = { ...out, kittyHonoured: old.kittyHonoured };
  if (out.widths === undefined && old.widths !== undefined) out = { ...out, widths: old.widths };
  return out;
}

/**
 * Opens the terminal: raw mode, exit and signal hooks, the decoder on stdin, then the probe (or the
 * cache, confirming in the background). Does not enter the alternate screen; call `session.enter()`
 * when the first frame is ready. Without a TTY (pipes, CI, `TERM=dumb`) the session is passive:
 * Tier D caps, and nothing is read or written.
 */
export async function openTerminal(io: TermIO, options: OpenTerminalOptions = {}): Promise<SudocadeTerminalSession> {
  const session = new TermSession(io, options);
  await session.start();
  return session;
}
