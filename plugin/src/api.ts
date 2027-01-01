/**
 * The part of the Claude Code mod API (`$`, the `claude-code` module of Claude Code 2.1.35x) that the
 * Sudocade mod uses, written out so the mod can be type-checked and unit-tested without Claude Code
 * installed. Every member has the shape the real API documents (see the plugin-authoring types,
 * `claude-code.d.ts`); vitest implements it with a fake (tests/plugin/fake-api.ts).
 *
 * Only what is listed here may be used: the mod has no Node, no DOM and no network.
 */

/** `$.process.run`'s result. */
export interface RunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** `$.process.run`'s options. */
export interface RunInit {
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  readonly stdin?: string;
  readonly timeoutMs?: number;
}

/** A timer from `$.clock.after` / `$.clock.every`. */
export interface Timer {
  cancel(): void;
}

/** `$.session.info()`, the fields the mod reads. */
export interface SessionInfo {
  readonly platform?: 'macos' | 'windows' | 'wsl' | 'linux' | 'unknown';
  /** True on the hosted server, whose machine is not the person's own. */
  readonly isHosted?: boolean;
}

/** What `$.command.register` takes. */
export interface CommandSpec {
  readonly name: string;
  readonly description: string;
  readonly argumentHint?: string;
  readonly immediate?: true;
  readonly aliases?: readonly string[];
  readonly isTerminalOnly?: true;
}

/** The engine interface `$`, cut to what the mod uses. */
export interface ModApi {
  readonly fs: {
    /** Rejects when missing. */
    read(path: string): Promise<string>;
    /** Creates the file (and its directories). */
    write(path: string, data: string): Promise<void>;
    rename(from: string, to: string): Promise<void>;
    /** Rejects when missing. */
    remove(path: string): Promise<void>;
    exists(path: string): Promise<boolean>;
  };
  readonly env: {
    /** `name` must be a string literal (checked by `claude plugin validate`). */
    get(name: string): Promise<string | undefined>;
    /** `name` must be a string literal. Affects this process and everything it starts after. */
    set(name: string, value: string | undefined): Promise<{ readonly deny?: string }>;
  };
  readonly clock: {
    now(): Promise<number>;
    after(ms: number, fn: () => void): Timer;
    every(ms: number, fn: () => void): Timer;
  };
  readonly ui: {
    toast(text: string | undefined, options?: { readonly timeoutMs?: number }): void;
    notify(text: string, options?: { readonly title?: string }): Promise<unknown>;
  };
  readonly process: {
    /** No shell. Rejects when the program cannot start or runs past the timeout. */
    run(argv: readonly string[], init?: RunInit): Promise<RunResult>;
    /** CLAUDECODE, CLAUDE_CODE_SESSION_ID, CLAUDE_PID, CLAUDE_PLUGIN_ROOT, CLAUDE_PLUGIN_DATA, … */
    hookEnv(): Promise<Record<string, string>>;
  };
  readonly session: {
    id(): Promise<string>;
    cwd(): Promise<string>;
    info(): Promise<SessionInfo>;
  };
  readonly plugin: {
    readonly root: string;
  };
  readonly command: {
    register(spec: CommandSpec): Promise<{ readonly command: string }>;
  };
}

/**
 * What the mod's helpers use instead of `$`. `claude plugin validate` requires `$` to be spelled
 * `$.noun.method(...)` at every call site and never passed around, so the `session.start` hook
 * builds this object from closures over its own `$` (register.ts) and hands that to the helpers.
 * Tests implement it directly (tests/plugin/fake-io.ts).
 */
export interface ModIo {
  /** `$.plugin.root`. */
  readonly pluginRoot: string;
  exists(path: string): Promise<boolean>;
  /** Rejects when missing. */
  read(path: string): Promise<string>;
  /** Creates the file. The mod only writes into folders that already exist. */
  write(path: string, data: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** Rejects when missing. */
  remove(path: string): Promise<void>;
  now(): Promise<number>;
  after(ms: number, fn: () => void): Timer;
  every(ms: number, fn: () => void): Timer;
  /** A toast for `timeoutMs` (default 4000). */
  toast(text: string, timeoutMs?: number): void;
  notify(text: string, title: string): Promise<unknown>;
  /** No shell; `env` is set over Claude Code's own. Rejects when it cannot start or runs past `timeoutMs`. */
  run(argv: readonly string[], env: Record<string, string>, timeoutMs: number): Promise<RunResult>;
  hookEnv(): Promise<Record<string, string>>;
  sessionId(): Promise<string>;
  cwd(): Promise<string>;
  info(): Promise<SessionInfo>;
  /** `$.env.get('SUDOCADE_HOME')`, `DUCKY_HOME` (the old name), `HOME`, `USERPROFILE`, `LOCALAPPDATA`, `XDG_STATE_HOME`. */
  homeVars(): Promise<{ readonly [K in 'SUDOCADE_HOME' | 'DUCKY_HOME' | 'HOME' | 'USERPROFILE' | 'LOCALAPPDATA' | 'XDG_STATE_HOME']?: string | undefined }>;
  /** The terminal variables, one per name of terminal-env.ts MOD_TERMINAL_ENV_NAMES, in that order. */
  terminalVars(): Promise<readonly (string | undefined)[]>;
}

/** The `session.state` event input. */
export interface SessionStateEvent {
  readonly status: 'busy' | 'waiting' | 'idle';
  readonly waitingFor?: string;
}

/** The `turn.start` event input (fields the mod reads). It comes for a turn nobody typed too: a background task that finished, a queued message. */
export interface TurnStartEvent {
  /** Set for a subagent's turn; the mod reports the main loop only. */
  readonly agentId?: string;
}

/** The `turn.complete` event input (fields the mod reads). */
export interface TurnCompleteEvent {
  readonly reason: 'answer' | 'aborted' | 'refusal' | 'error';
  /** Set for a subagent's turn; the mod reports the main loop only. */
  readonly agentId?: string;
}

/** The `session.start` event input. */
export interface SessionStartEvent {
  readonly cwd: string;
  readonly isInteractive: boolean;
}

/** The `session.end` event input. */
export interface SessionEndEvent {
  /** `clear` keeps the process under a new id; `unload` turns this plugin off only. */
  readonly reason: string;
  readonly sessionId: string;
}

/** The `command.run` event input. */
export interface CommandRunEvent {
  readonly command: string;
  readonly args: string;
}

/** The `tool.call` event input (fields the mod reads). */
export interface ToolCallEvent {
  readonly tool: string;
}

/** A hook: `($, e, next)`. */
export type Hook<E, R> = ($: ModApi, e: E, next: (e: E) => Promise<R>) => R | Promise<R>;

/** What `on` returns: `.catch(handler)` answers for the hook when it throws or overruns its budget. */
export interface Registration<E> {
  catch(handler: ($: ModApi, e: E, next: CaughtNext<E>) => unknown): void;
}

/** `next` inside a `.catch` handler: `called` says whether the failed hook had called it. */
export type CaughtNext<E> = ((e: E) => Promise<unknown>) & { readonly called?: boolean };

/** `on(event, hook)` / `on(event, matcher, hook)`, cut to the events the mod uses. */
export interface On {
  (event: 'session.start', hook: Hook<SessionStartEvent, unknown>): Registration<SessionStartEvent>;
  (event: 'session.state', hook: Hook<SessionStateEvent, unknown>): Registration<SessionStateEvent>;
  (event: 'turn.start', hook: Hook<TurnStartEvent, unknown>): Registration<TurnStartEvent>;
  (event: 'turn.complete', hook: Hook<TurnCompleteEvent, unknown>): Registration<TurnCompleteEvent>;
  (event: 'session.end', hook: Hook<SessionEndEvent, unknown>): Registration<SessionEndEvent>;
  (event: 'tool.call', hook: Hook<ToolCallEvent, unknown>): Registration<ToolCallEvent>;
  (event: 'command.run', matcher: { readonly command: string }, hook: Hook<CommandRunEvent, unknown>): Registration<CommandRunEvent>;
}

/** The plugin's `userConfig` values (the Sudocade plugin declares none; SUDOCADE_COMMAND replaces its old option). */
export type PluginOptions = Readonly<Record<string, string | number | boolean | readonly string[]>>;
