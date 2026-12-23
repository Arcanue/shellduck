/**
 * A fake `$` (ModApi) and `on` for the register.ts wiring tests, built over the FakeIo (real temp-dir
 * files, manual clock). It records command registrations and env writes, and can refuse names.
 */

import type { CommandSpec, ModApi, On, RunInit } from '../../plugin/src/api.js';
import { createFakeIo, type FakeIo, type FakeIoOptions } from './fake-io.js';

/** A registered hook, as `on` received it. */
export interface Registered {
  readonly event: string;
  readonly matcher?: { readonly command: string };
  readonly hook: (...args: never[]) => unknown;
  catcher?: (...args: never[]) => unknown;
}

/** Options of `createFakeApi`. */
export interface FakeApiOptions extends FakeIoOptions {
  /** The session's environment, as `$.env.get` reads it. */
  readonly env?: Record<string, string>;
  /** Command names (or aliases) another plugin already holds. */
  readonly taken?: readonly string[];
}

/** The fake `$`, what it saw, and the hooks `on` collected. */
export interface FakeApi {
  readonly $: ModApi;
  readonly io: FakeIo;
  readonly env: Map<string, string>;
  readonly commands: CommandSpec[];
  readonly hooks: Registered[];
  readonly on: On;
  /** Calls the hook(s) for `event` (and the matcher's command, if given) like the engine; `next` answers `{ next: true }`. */
  fire(event: string, e: unknown, command?: string): Promise<unknown>;
}

/** A new fake `$`. */
export function createFakeApi(options: FakeApiOptions = {}): FakeApi {
  const io = createFakeIo(options);
  const env = new Map(Object.entries(options.env ?? {}));
  const commands: CommandSpec[] = [];
  const hooks: Registered[] = [];
  const taken = new Set(options.taken ?? []);
  const $: ModApi = {
    fs: { read: io.read, write: io.write, rename: io.rename, remove: io.remove, exists: io.exists },
    env: {
      get: async (name) => env.get(name),
      set: async (name, value) => {
        if (value === undefined) env.delete(name);
        else env.set(name, value);
        return {};
      },
    },
    clock: { now: io.now, after: io.after, every: io.every },
    ui: {
      toast: (text, init) => {
        if (text !== undefined) io.toast(text, init?.timeoutMs);
      },
      notify: (text, init) => io.notify(text, init?.title ?? ''),
    },
    process: {
      run: (argv: readonly string[], init?: RunInit) => io.run(argv, init?.env ?? {}, init?.timeoutMs ?? 0),
      hookEnv: io.hookEnv,
    },
    session: { id: io.sessionId, cwd: io.cwd, info: io.info },
    plugin: { root: io.pluginRoot },
    command: {
      register: async (spec) => {
        for (const name of [spec.name, ...(spec.aliases ?? [])]) if (taken.has(name)) throw new Error(`/${name} is taken`);
        commands.push(spec);
        return { command: spec.name };
      },
    },
  };
  const on = ((event: string, a: unknown, b?: unknown) => {
    const entry: Registered =
      b === undefined ? { event, hook: a as Registered['hook'] } : { event, matcher: a as { command: string }, hook: b as Registered['hook'] };
    hooks.push(entry);
    return {
      catch(handler: NonNullable<Registered['catcher']>) {
        entry.catcher = handler;
      },
    };
  }) as unknown as On;
  const fire = async (event: string, e: unknown, command?: string): Promise<unknown> => {
    const matching = hooks.filter((h) => h.event === event && (command === undefined || h.matcher?.command === command));
    let result: unknown = { next: true };
    for (const h of matching) {
      const next = async (): Promise<unknown> => ({ next: true });
      result = await (h.hook as unknown as (a: ModApi, b: unknown, c: typeof next) => unknown)($, e, next);
    }
    return result;
  };
  return { $, io, env, commands, hooks, on, fire };
}
