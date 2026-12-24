/**
 * The window service (contracts/windows.ts `WindowChain`): the adapter registry plus the chain that
 * jumps to a session, raises the hub, and opens the hub window (hub.md §6, research 07 §6).
 *
 * A jump runs the adapters in layer order (multiplexer → terminal → compositor → app → session),
 * each layer by `order`; `chainStops` decides when it ends. Rules on top of the contract:
 * - **Budget.** The whole run gets FOCUS_CHAIN_BUDGET_MS: every command an adapter runs is capped to
 *   what is left, and an adapter that does not answer in time is recorded as timed out.
 * - **In-window steps need a raise.** A multiplexer or terminal success that does not stop the chain
 *   (tmux selected the pane, WezTerm activated the pane, Ghostty presented a surface on Wayland)
 *   only counts at its precision when a later step raised the window to at least 'window'. Otherwise
 *   it is lowered to what the raise reached, so the ◉ ◎ ○ △ marker never overclaims.
 * - **Lazy facts.** The agent's tty (when the record lacks one) and, on Linux, the emulator pid are
 *   resolved through `ps` right before the run (research 07 §2.1).
 * - **On Linux the process tree names the terminal**, for a jump and for a new hub window: many
 *   terminals there set no variable of their own (identify.ts).
 * - **One at a time.** Runs are serialized, so a double click never races two osascript calls.
 * - Nothing throws: adapter errors and timeouts become failed attempts.
 */

import {
  adaptersFor,
  chainStops,
  cleanUntrustedText,
  comparePrecision,
  expandTerminalArgv,
  FOCUS_CHAIN_BUDGET_MS,
  isSafeTtyPath,
  summarizeJump,
  type AdapterContext,
  type AdapterDetection,
  type AdapterLayer,
  type CommandRunner,
  type FocusAttempt,
  type FocusResult,
  type FocusTarget,
  type HubTerminalSetting,
  type JumpResult,
  type OpenWindowResult,
  type OpenWindowSpec,
  type PermissionHint,
  type Precision,
  type SelfTarget,
  type WindowAdapter,
  type WindowChain,
  type WindowTarget,
} from '../contracts/index.js';
import type { Registry } from '../../engine/contracts/index.js';
import { createRegistry } from '../../engine/util/index.js';
import { registerBuiltinWindowAdapters, type BuiltinAdapterOptions } from './builtins.js';
import { windowOptions } from './launch.js';
import { appUnknown, envForTerminal, envOnTerminal, identifyTerminal } from './identify.js';
import { ancestorsOf, findEmulator, namesTerminalsByProcess, processTable, ttyOfPid } from './procinfo.js';
import { adapterEnv, adapterFacts, errorText, failed, type ChainTarget } from './types.js';

/** How long one adapter's `detect` may take. */
export const DETECT_TIMEOUT_MS = 3_000;
/** How long one adapter's `openWindow` may take. */
export const OPEN_ATTEMPT_TIMEOUT_MS = 8_000;
/** Terminals that may start and end with an error before opening stops: then the hub is at fault, not they. */
export const MAX_EXITED_WINDOWS = 3;
/** Longest directions text kept. */
const DIRECTIONS_MAX = 240;

/** What `createWindowChain` needs. */
export interface WindowChainOptions {
  /** `process.platform`. */
  readonly platform: string;
  /** The hub's (or `ducky open`'s) environment; adapters see only the whitelisted part. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly runner: CommandRunner;
  /** Epoch ms. */
  now(): number;
  log?(message: string): void;
  /** A registry to use (plugins may already be in it); default: a new one. */
  readonly adapters?: Registry<WindowAdapter>;
  /** Built-in adapters to register (ids already present are left alone); `false` registers none. */
  readonly builtins?: BuiltinAdapterOptions | false;
  /**
   * Linux: processes that run in the terminal a new hub window was asked from, best first (`ducky
   * open` itself, then the agent whose `/play` started it). The first one with a terminal above it
   * says which terminal that is. Without any, `OpenWindowSpec.invoking` decides alone.
   */
  readonly invokingPids?: readonly number[];
  /** Total time for one jump or self-focus (default FOCUS_CHAIN_BUDGET_MS). */
  readonly budgetMs?: number;
  /** Monotonic ms for durations and the budget (default `performance.now`). */
  readonly clock?: () => number;
}

/**
 * The chain plus what Settings and `ducky doctor windows` use. (What a jump can be expected to reach
 * before trying it has one predictor, sessions/precision.ts `expectedPrecision`; the adapters'
 * `promises` / `raises` are facts for listings.)
 */
export interface DuckyWindowChain extends WindowChain {
  /** The context adapters run with (whitelisted env, runner, clock). */
  readonly context: AdapterContext;
}

interface Step {
  readonly adapter: WindowAdapter;
  readonly layer: AdapterLayer;
  readonly result: FocusResult;
  readonly ms: number;
  precision: Precision;
  detail: string | undefined;
}

/** Resolves with `undefined` when `promise` takes longer than `ms`. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise<T | undefined>((resolve, reject) => {
    const timer = setTimeout(() => resolve(undefined), Math.max(0, ms));
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

const TTY_KINDS = new Set(['ghostty-mac', 'terminal-app']);

/** Whether a cached target still fits what is known about the session now. */
export function cachedTargetValid(cached: WindowTarget, target: FocusTarget): boolean {
  if (TTY_KINDS.has(cached.kind)) return target.tty !== undefined && cached.id === target.tty;
  if (cached.kind === 'iterm2') return cached.id === target.tty || (target.env.ITERM_SESSION_ID ?? '').endsWith(cached.id);
  return true;
}

/** Moves the adapter `id` to the front of its own layer (the cached rung is tried first). */
export function preferInLayer<A extends WindowAdapter>(list: readonly A[], id: string): A[] {
  const i = list.findIndex((a) => a.id === id);
  if (i < 0) return [...list];
  const chosen = list[i]!;
  const first = list.findIndex((a) => a.layer === chosen.layer);
  const out = list.filter((_, j) => j !== i);
  out.splice(first, 0, chosen);
  return out;
}

/**
 * Lowers in-window steps (non-stopping multiplexer and terminal successes) to the precision of the
 * window raise that followed them, when that raise did not reach 'window'.
 */
export function settleInWindowSteps(steps: Step[]): void {
  const inWindow = steps.filter((s) => s.result.ok && s.result.notified !== true && (s.layer === 'multiplexer' || s.layer === 'terminal') && !chainStops(s.layer, s.result));
  if (inWindow.length === 0) return;
  let raise: Precision | undefined;
  for (const s of steps) {
    if (!s.result.ok || inWindow.includes(s) || s.result.precision === 'none') continue;
    if (s.layer !== 'terminal' && s.layer !== 'compositor' && s.layer !== 'app') continue;
    raise = raise === undefined || comparePrecision(s.result.precision, raise) < 0 ? s.result.precision : raise;
  }
  if (raise !== undefined && comparePrecision(raise, 'window') <= 0) return;
  for (const s of inWindow) {
    s.precision = raise ?? 'none';
    s.detail = `${s.detail ?? 'selected'}; its window was not raised`;
  }
}

/** Creates the window service. */
export function createWindowChain(options: WindowChainOptions): DuckyWindowChain {
  const platform = options.platform;
  const clock = options.clock ?? (() => performance.now());
  const budgetMs = options.budgetMs ?? FOCUS_CHAIN_BUDGET_MS;
  const registry = options.adapters ?? createRegistry<WindowAdapter>('window adapter', (a) => a.id);
  if (options.builtins !== false) registerBuiltinWindowAdapters(registry, platform, options.builtins ?? {});
  const log = (m: string): void => options.log?.(m);

  const ctx: AdapterContext = {
    platform,
    env: adapterEnv(options.env, platform),
    runner: options.runner,
    now: () => options.now(),
    log,
  };

  // ─── Detection (cached per adapter object) ─────────────────────────────────────────────────────
  let detections = new WeakMap<WindowAdapter, Promise<AdapterDetection>>();
  const detect = (adapter: WindowAdapter): Promise<AdapterDetection> => {
    let p = detections.get(adapter);
    if (p === undefined) {
      const run = async (): Promise<AdapterDetection> => {
        try {
          return (await withTimeout(adapter.detect(ctx), DETECT_TIMEOUT_MS)) ?? { available: false, reason: 'detection timed out' };
        } catch (error) {
          return { available: false, reason: errorText(error) };
        }
      };
      p = run();
      detections.set(adapter, p);
    }
    return p;
  };
  const ordered = (): WindowAdapter[] => adaptersFor(registry.list(), platform);
  const safeMatches = (adapter: WindowAdapter, target: FocusTarget): boolean => {
    if (adapter.matches === undefined) return true;
    try {
      return adapter.matches(target);
    } catch {
      return false;
    }
  };

  // ─── Serialization ─────────────────────────────────────────────────────────────────────────────
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const p = queue.then(task, task);
    queue = p.catch(() => undefined);
    return p;
  };

  /** A context whose commands never run past `deadline`. */
  const budgeted = (deadline: number): AdapterContext => ({
    ...ctx,
    runner: {
      run: (argv, o) => ctx.runner.run(argv, { ...o, timeoutMs: Math.max(1, Math.min(o.timeoutMs, Math.floor(deadline - clock()))) }),
      spawnDetached: (argv, o) => ctx.runner.spawnDetached(argv, o),
      which: (program) => ctx.runner.which(program),
    },
  });

  const enrich = async (target: ChainTarget, runCtx: AdapterContext): Promise<ChainTarget> => {
    if (platform === 'win32' || target.agentPid === undefined) return target;
    let out = target;
    if (out.tty === undefined || !isSafeTtyPath(out.tty)) {
      const tty = await ttyOfPid(runCtx, target.agentPid);
      if (typeof tty === 'string') out = { ...out, tty };
      else if (tty === null) log(`windows: agent ${target.agentPid} of ${target.agent}-${target.id} is gone`);
    }
    // A record written without the session's environment says nothing about its terminal, and then
    // no terminal adapter matches it: the jump made no attempt at all and fell to written
    // directions. That is every session the hub found through the agent's own list (a session
    // started before its plugin was loaded). The process tree still knows: the emulator above the
    // agent names the terminal. Seen on a real Mac, where all five sessions were of this kind.
    // On macOS the same walk says which editor a `TERM_PROGRAM=vscode` or an IDE session is in when
    // its bundle id is missing or was inherited from another app.
    const unnamed = out.env.TMUX === undefined && (identifyTerminal(out.env) === undefined || (platform === 'darwin' && appUnknown(out.env)));
    const wantsPid = out.emulatorPid === undefined && platform !== 'darwin' && out.env.TMUX === undefined;
    if (unnamed || wantsPid) {
      const table = await processTable(runCtx);
      const emulator = table === undefined ? undefined : findEmulator(table, target.agentPid, platform);
      if (table !== undefined && emulator === undefined && wantsPid) out = { ...out, ancestorPids: ancestorsOf(table, target.agentPid) };
      if (emulator !== undefined) {
        if (wantsPid) out = { ...out, emulatorPid: emulator.pid };
        if (namesTerminalsByProcess(platform) && out.env.TMUX === undefined) out = { ...out, env: envOnTerminal(out.env, emulator.terminal, emulator.bundleId) };
        else if (unnamed) out = { ...out, env: { ...out.env, ...envForTerminal(emulator.terminal, emulator.bundleId) } };
      }
    }
    return out;
  };

  const directionsFor = (target: FocusTarget): string | undefined => {
    for (const adapter of ordered()) {
      if (adapter.directions === undefined || !safeMatches(adapter, target)) continue;
      try {
        const text = adapter.directions(target);
        if (typeof text === 'string' && text.trim() !== '') return cleanUntrustedText(text, DIRECTIONS_MAX);
      } catch {
        // A plugin's directions failing must not lose the jump result.
      }
    }
    return undefined;
  };

  const run = async (mode: 'target' | 'self', start: ChainTarget, fresh: boolean): Promise<JumpResult> => {
    const deadline = clock() + budgetMs;
    const runCtx = budgeted(deadline);
    let first: ChainTarget = mode === 'target' ? await enrich(start, runCtx) : start;
    let list = ordered().filter((a) => mode === 'target' || (a.layer !== 'session' && a.layer !== 'directions'));
    const cached = first.target;
    if (cached !== undefined && mode === 'target') {
      if (!fresh && cachedTargetValid(cached, first) && cached.adapter !== undefined) list = preferInLayer(list, cached.adapter);
      else if (!cachedTargetValid(cached, first) || fresh) {
        const { target: _drop, ...rest } = first;
        void _drop;
        first = rest;
      }
    }

    const steps: Step[] = [];
    let current: ChainTarget = first;
    let stopped: Step | undefined;
    for (const adapter of list) {
      const method = mode === 'self' ? adapter.focusSelf : adapter.focusTarget;
      if (method === undefined || !safeMatches(adapter, current)) continue;
      const skip = (detail: string): Step => ({ adapter, layer: adapter.layer, result: failed(detail), ms: 0, precision: 'none', detail });
      // A first detection counts against the budget too (it goes on in the background and is cached).
      const detection = await withTimeout(detect(adapter), Math.max(0, deadline - clock()));
      if (detection === undefined) {
        steps.push(skip('skipped: out of time'));
        break;
      }
      if (!detection.available) {
        if (adapter.matches !== undefined) steps.push(skip(`unavailable: ${detection.reason ?? 'not on this machine'}`));
        continue;
      }
      const remaining = deadline - clock();
      if (remaining <= 0) {
        steps.push(skip('skipped: out of time'));
        break;
      }
      const t0 = clock();
      let result: FocusResult;
      try {
        const answer = await withTimeout((method as (t: FocusTarget, c: AdapterContext) => Promise<FocusResult>).call(adapter, current, runCtx), remaining);
        result = answer ?? failed('timed out');
      } catch (error) {
        result = failed(errorText(error));
      }
      if (!result.ok && result.precision !== 'none') result = { ...result, precision: 'none' };
      const step: Step = { adapter, layer: adapter.layer, result, ms: Math.round(clock() - t0), precision: result.precision, detail: result.detail };
      steps.push(step);
      if (result.ok && result.next !== undefined) current = result.next;
      if (chainStops(adapter.layer, result)) {
        stopped = step;
        break;
      }
    }

    settleInWindowSteps(steps);
    const attempts: FocusAttempt[] = steps.map((s) => ({
      adapter: s.adapter.id,
      layer: s.layer,
      ok: s.result.ok,
      precision: s.result.ok ? s.precision : 'none',
      ...(s.detail !== undefined ? { detail: cleanUntrustedText(s.detail, 200) } : {}),
      ms: s.ms,
    }));
    let permission: PermissionHint | undefined;
    for (const s of steps) if (permission === undefined && s.result.permission !== undefined) permission = s.result.permission;
    const notified = steps.some((s) => s.result.ok && s.result.notified === true);
    const resolvedStep = stopped?.result.ok === true ? stopped : steps.find((s) => s.result.ok && s.result.resolved !== undefined && s.layer !== 'multiplexer');
    let resolved: WindowTarget | undefined;
    if (resolvedStep !== undefined && resolvedStep.result.ok && resolvedStep.result.notified !== true) {
      const r = resolvedStep.result.resolved;
      resolved = {
        kind: r?.kind ?? resolvedStep.adapter.id,
        id: r?.id ?? start.tty ?? start.id,
        // Never more than the step was credited with after settling.
        precision: r !== undefined && comparePrecision(r.precision, resolvedStep.precision) > 0 ? r.precision : resolvedStep.precision,
        adapter: r?.adapter ?? resolvedStep.adapter.id,
        ...(r?.app !== undefined ? { app: r.app } : {}),
        resolvedAt: r?.resolvedAt ?? options.now(),
      };
    }
    // Directions describe the session: its record's env, plus what tmux learned about the client.
    const directions = mode === 'target' ? directionsFor({ ...current, env: { ...start.env, ...current.env } }) : undefined;
    const summary = summarizeJump(attempts, {
      ...(directions !== undefined ? { directions } : {}),
      ...(permission !== undefined ? { permission } : {}),
      ...(resolved !== undefined ? { resolved } : {}),
      notified,
    });
    log(`windows: ${mode === 'self' ? 'self' : `${start.agent}-${start.id}`} → ${summary.precision} (${attempts.map((a) => `${a.adapter}:${a.ok ? a.precision : 'x'}`).join(' ')})`);
    return summary;
  };

  const openWith = async (adapter: WindowAdapter, spec: OpenWindowSpec): Promise<OpenWindowResult> => {
    if (adapter.openWindow === undefined) return { ok: false, detail: `${adapter.id} cannot open windows` };
    try {
      return (await withTimeout(adapter.openWindow(spec, ctx), OPEN_ATTEMPT_TIMEOUT_MS)) ?? { ok: false, detail: `${adapter.id}: timed out` };
    } catch (error) {
      return { ok: false, detail: `${adapter.id}: ${errorText(error)}` };
    }
  };

  /**
   * Linux: `spec` with the terminal the process tree finds above whoever asked for the window. Inside
   * tmux the tree ends at its server, so the variables tmux was started with stay.
   */
  const fromInvokingTerminal = async (spec: OpenWindowSpec): Promise<OpenWindowSpec> => {
    const pids = options.invokingPids ?? [];
    if (!namesTerminalsByProcess(platform) || pids.length === 0 || spec.invoking.TMUX !== undefined || spec.invoking.SSH_CONNECTION !== undefined) return spec;
    const table = await processTable(ctx);
    if (table === undefined) return spec;
    for (const pid of pids) {
      const emulator = findEmulator(table, pid, platform);
      if (emulator !== undefined) return { ...spec, invoking: envOnTerminal(spec.invoking, emulator.terminal, emulator.bundleId) };
    }
    return spec;
  };

  const openWindow = async (asked: OpenWindowSpec, setting: HubTerminalSetting): Promise<OpenWindowResult & { readonly adapter?: string }> => {
    const spec = await fromInvokingTerminal(asked);
    const notes: string[] = [];
    let permission: PermissionHint | undefined;
    const tried = new Set<string>();
    const note = (id: string, r: OpenWindowResult): void => {
      notes.push(`${id}: ${r.detail ?? 'failed'}`);
      if (permission === undefined && r.permission !== undefined) permission = r.permission;
    };
    const done = (id: string, r: OpenWindowResult) => ({ ...r, ok: true as const, adapter: id, ...(r.permission === undefined && permission !== undefined ? { permission } : {}) });

    if (setting.kind === 'argv') {
      const argv = expandTerminalArgv(setting.argv, spec.argv);
      if (argv === undefined) notes.push('argv: the hub.terminal template is empty');
      else {
        const r = await ctx.runner.spawnDetached(argv, windowOptions(spec, ctx.platform));
        if (r.ok) return { ok: true, adapter: 'argv', detail: `started ${argv[0]}` };
        notes.push(`argv: ${argv[0]} ${r.error}`);
      }
    } else if (setting.kind === 'adapter') {
      const chosen = registry.get(setting.id);
      tried.add(setting.id);
      if (chosen === undefined || (chosen.platforms !== undefined && !chosen.platforms.includes(platform))) notes.push(`${setting.id}: not available on ${platform}`);
      else {
        const r = await openWith(chosen, spec);
        if (r.ok) return done(chosen.id, r);
        note(chosen.id, r);
      }
    }

    // 'auto', and the fallback after a chosen terminal failed.
    const invoking: FocusTarget = { agent: 'shell', id: 'invoking', env: spec.invoking };
    const all = ordered().filter((a) => a.openWindow !== undefined && (a.layer === 'terminal' || a.layer === 'app'));
    const candidates: WindowAdapter[] = all.filter((a) => a.matches !== undefined && safeMatches(a, invoking));
    const defaults = all
      .filter((a) => adapterFacts(a).defaultOpen !== undefined)
      .sort((a, b) => adapterFacts(a).defaultOpen!.order - adapterFacts(b).defaultOpen!.order || a.id.localeCompare(b.id));
    const installed: WindowAdapter[] = [];
    for (const adapter of defaults) {
      if (candidates.includes(adapter)) continue;
      try {
        const usable = await withTimeout(adapterFacts(adapter).defaultOpen!.usable(ctx), DETECT_TIMEOUT_MS);
        if (usable === true) candidates.push(adapter);
        else if (usable === 'installed') installed.push(adapter);
      } catch {
        // An adapter that cannot tell is not a default.
      }
    }
    candidates.push(...installed);
    let exited = 0;
    for (const adapter of candidates) {
      if (tried.has(adapter.id)) continue;
      tried.add(adapter.id);
      const r = await openWith(adapter, spec);
      if (r.ok) return done(adapter.id, r);
      note(adapter.id, r);
      if (r.exited === true && ++exited >= MAX_EXITED_WINDOWS) break;
    }
    return { ok: false, detail: notes.length > 0 ? cleanUntrustedText(notes.join('; '), 400) : 'no terminal could open a window', ...(permission !== undefined ? { permission } : {}) };
  };

  return {
    adapters: registry,
    context: ctx,
    async detectAll(o) {
      if (o?.fresh === true) detections = new WeakMap();
      const list = ordered();
      const results = await Promise.all(list.map((adapter) => detect(adapter)));
      return list.map((adapter, i) => ({ adapter, detection: results[i]! }));
    },
    focus: (target, o) => serial(() => run('target', target, o?.fresh === true)),
    focusSelf: (self: SelfTarget) => serial(() => run('self', self, false)),
    openWindow,
  };
}
