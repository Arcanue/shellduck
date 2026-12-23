/**
 * The Codex provider: the player's own Codex CLI as an opponent (synthesis §3.6, decision O1).
 *
 * **Probe** (no tokens, no credential file read by Shellduck): is `codex` on PATH, `codex --version`,
 * `codex login status` (the CLI itself says whether somebody is signed in: exit 0, or "Not logged
 * in" with exit 1), and the model catalog from `codex debug models` (the bundled one when that
 * fails). The default model is the smallest fast one the catalog describes (decision D9).
 *
 * **A match** is one warm `codex app-server` process (JSON-RPC, one JSON object per line on stdin and
 * stdout), started when the match starts and closed when it ends:
 *
 *     → initialize, initialized
 *     → thread/start  { model, cwd: $DUCKY_HOME/ai, approvalPolicy: 'never', sandbox: 'read-only',
 *                       ephemeral: true, baseInstructions: <rules + answer format> }
 *     → turn/start    { threadId, input: [text], effort: 'low', outputSchema: <{choiceId: enum}> }   per move
 *     ← item/completed (the agent message), thread/tokenUsage/updated, turn/completed
 *
 * Starting the process and the thread spends nothing; a model request is made only by `turn/start`.
 * The thread is ephemeral (nothing is saved as a Codex session), read-only, and never asks for an
 * approval; anything the server asks the client for is refused. The process carries
 * `DUCKY_INTERNAL=1`, so the player's own Codex hooks (Shellduck's status hook among them) stay silent
 * in it. A request called off mid-way leaves a turn running, so the process is stopped and a fresh
 * one is started for the next move; after `maxTurns` moves it is replaced as well.
 */

import type { MatchSession, MatchSpec, ModelInfo, MoveRequest } from '../engine/contracts/index.js';
import { notStartedProbe, type CliProviderOptions } from './claude.js';
import { providerEnv } from './env.js';
import { cliCommand, findOnPath, runOnce, spawnLines, type LineProcess, type ProcessExit } from './process.js';
import { buildMovePrompt, buildSystemPrompt, decisionSchemaFor, parseDecision } from './prompt.js';
import { abortError, ProviderError, SIGN_IN_PATTERN, type DescribedProvider, type MoveDecisionDetail, type ProviderProbeDetail, type Spent } from './types.js';

/** What a match against Codex costs. */
export const CODEX_COST_NOTE = 'Every move Codex makes is one small model request through your Codex sign-in. It counts against your plan or API credit.';

/** Models listed at most. */
export const CODEX_MAX_MODELS = 24;

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * What a turn used, in tokens, from the `thread/tokenUsage/updated` notifications of the turn:
 * `last` is the usage of the thread's latest model response, `total` the thread's running total, of
 * which `seenTotal` was counted in earlier turns.
 *
 * A turn is usually one model response, and then the growth of the total and `last` say the same.
 * A turn in which the model first ran a command (the thread is read-only, not tool-less) is two or
 * more responses, and only the growth of the total covers them all. The larger of the two is
 * taken, so a total that is missing can never make the count lower than the last response.
 * Undefined when the CLI reported neither.
 */
export function codexTurnTokens(seenTotal: number, total: number | undefined, last: number | undefined): number | undefined {
  if (total === undefined && last === undefined) return undefined;
  const growth = total !== undefined && total > seenTotal ? total - seenTotal : 0;
  return Math.max(growth, last ?? 0);
}

const SMALL_WORDS = /\b(affordable|cheap|cheaper|small|smaller|smallest|simpler|easier|lightweight|light)\b/i;
const SMALL_SLUG = /(^|[-.])(nano|mini|lite|small|luna|spark|flash)($|[-.])/i;
const OLD_WORDS = /\b(legacy|previous|deprecated)\b/i;

/**
 * The models of `codex debug models` output the player can pick (visibility 'list'), in catalog
 * order, with the smallest fast one marked as the default: a model whose name or description says
 * small or affordable, current ones before legacy ones, then catalog order. None is marked when the
 * catalog names no such model: Codex then uses its own default.
 */
export function parseCodexModels(stdout: string): ModelInfo[] {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    return [];
  }
  const list = isObject(data) && Array.isArray(data.models) ? data.models : Array.isArray(data) ? data : [];
  const rows: { readonly id: string; readonly label: string; readonly priority: number; readonly small: number }[] = [];
  for (const raw of list) {
    if (!isObject(raw) || typeof raw.slug !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(raw.slug)) continue;
    if (raw.visibility !== undefined && raw.visibility !== 'list') continue;
    const name = typeof raw.display_name === 'string' && raw.display_name.trim() !== '' ? raw.display_name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, 48) : raw.slug;
    const description = typeof raw.description === 'string' ? raw.description : '';
    const small = (SMALL_SLUG.test(raw.slug) ? 2 : 0) + (SMALL_WORDS.test(description) ? 2 : 0) - (OLD_WORDS.test(description) ? 1 : 0);
    rows.push({ id: raw.slug, label: name, priority: typeof raw.priority === 'number' && Number.isFinite(raw.priority) ? raw.priority : rows.length + 1_000, small });
  }
  rows.sort((a, b) => a.priority - b.priority);
  const shown = rows.slice(0, CODEX_MAX_MODELS);
  const best = shown.filter((r) => r.small >= 2).sort((a, b) => b.small - a.small || a.priority - b.priority)[0];
  return shown.map((r) => ({ id: r.id, label: r === best ? `${r.label} · small and fast` : r.label, ...(r === best ? { default: true } : {}) }));
}

/** Whether `codex login status` says somebody is signed in. */
export function codexSignedIn(output: string, code: number | null): boolean {
  if (/not logged in|logged out/i.test(output)) return false;
  return code === 0;
}

function exitError(exit: ProcessExit, tail: string): ProviderError {
  if (exit.spawnError !== undefined) return new ProviderError(/ENOENT/.test(exit.spawnError) ? 'not-installed' : 'crashed', 'Codex could not be started');
  if (SIGN_IN_PATTERN.test(tail)) return new ProviderError('not-signed-in', 'Codex is not signed in');
  return new ProviderError('crashed', `Codex stopped (exit ${exit.code ?? exit.signal ?? '?'})`);
}

function rpcFailure(message: string, spent?: Spent): ProviderError {
  return SIGN_IN_PATTERN.test(message) ? new ProviderError('not-signed-in', 'Codex is not signed in', spent) : new ProviderError('failed', 'Codex reported an error', spent);
}

/** One `codex app-server` connection: requests by id, notifications to one listener, server requests refused. */
interface Rpc {
  readonly proc: LineProcess;
  request(method: string, params: unknown): Promise<unknown>;
  notify(method: string, params?: unknown): void;
  onNotification(handler: (method: string, params: Record<string, unknown>) => void): void;
  /** Rejects everything waiting (the process is being dropped). */
  fail(error: ProviderError): void;
}

function connect(proc: LineProcess): Rpc {
  let nextId = 1;
  const waiting = new Map<number, { readonly resolve: (v: unknown) => void; readonly reject: (e: Error) => void }>();
  let listener: (method: string, params: Record<string, unknown>) => void = () => undefined;
  const fail = (error: ProviderError): void => {
    for (const w of [...waiting.values()]) w.reject(error);
    waiting.clear();
  };
  void proc.exited.then((exit) => fail(exitError(exit, proc.stderrTail())));
  proc.onLine((line) => {
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!isObject(msg)) return;
    const { id, method } = msg;
    if (typeof method === 'string') {
      // A request from the server (an approval, a tool call, a token refresh): Shellduck allows none of them.
      if (typeof id === 'number' || typeof id === 'string') proc.write(JSON.stringify({ id, error: { code: -32601, message: 'Shellduck does not handle this request' } }));
      else listener(method, isObject(msg.params) ? msg.params : {});
      return;
    }
    if (typeof id !== 'number') return;
    const w = waiting.get(id);
    if (w === undefined) return;
    waiting.delete(id);
    if (isObject(msg.error)) w.reject(rpcFailure(typeof msg.error.message === 'string' ? msg.error.message : ''));
    else w.resolve(msg.result);
  });
  return {
    proc,
    request(method, params) {
      return new Promise((resolve, reject) => {
        const id = nextId++;
        waiting.set(id, { resolve, reject });
        if (!proc.write(JSON.stringify({ id, method, params }))) {
          waiting.delete(id);
          reject(new ProviderError('crashed', 'Codex is not running'));
        }
      });
    },
    notify(method, params) {
      proc.write(JSON.stringify(params === undefined ? { method } : { method, params }));
    },
    onNotification(handler) {
      listener = handler;
    },
    fail,
  };
}

/** The Codex provider. */
export function createCodexProvider(options: CliProviderOptions): DescribedProvider {
  const command = options.command ?? 'codex';
  const platform = options.platform ?? process.platform;
  const log = options.log ?? (() => undefined);
  const env = (): Record<string, string> => providerEnv(options.env);
  const locate = (): string | undefined => findOnPath(command, options.env, platform);

  async function probe(): Promise<ProviderProbeDetail> {
    if (options.allowCli === false) return notStartedProbe('Codex');
    const file = locate();
    if (file === undefined) return { ok: false, state: 'not-installed', reason: 'Codex is not installed (no `codex` on PATH).', fix: 'Install the Codex CLI, then check again.', models: [] };
    const cli = cliCommand(file, options.env, platform);
    if (cli === undefined) return { ok: false, state: 'error', reason: '`codex` here is a batch shim, which Shellduck cannot start without a shell.', fix: 'Install the native Codex CLI (codex.exe).', models: [] };
    const run = { env: env(), cwd: options.cwd, timeoutMs: options.probeTimeoutMs ?? 8_000 };
    const ver = await runOnce(cli.file, [...cli.args, '--version'], run);
    if (ver.spawnError !== undefined || ver.timedOut || ver.code !== 0) {
      log(`provider codex: --version failed (${ver.spawnError ?? (ver.timedOut ? 'timed out' : `exit ${ver.code}`)})`);
      return { ok: false, state: 'error', reason: '`codex --version` did not answer.', fix: 'Run `codex --version` in a terminal to see why.', models: [] };
    }
    const version = /\d+\.\d+\.\d+/.exec(ver.stdout)?.[0];
    const base = version !== undefined ? { version } : {};
    const login = await runOnce(cli.file, [...cli.args, 'login', 'status'], run);
    if (login.spawnError !== undefined || login.timedOut) return { ok: false, state: 'error', reason: '`codex login status` did not answer.', fix: 'Run `codex login status` in a terminal to see why.', models: [], ...base };
    if (!codexSignedIn(`${login.stdout}\n${login.stderr}`, login.code)) return { ok: false, state: 'not-signed-in', reason: 'Codex is not signed in.', fix: 'Run `codex login` in a terminal.', models: [], ...base };
    // The catalog is about a megabyte of JSON; only slugs, names and descriptions are read from it.
    const big = { ...run, maxStdout: 8 * 1024 * 1024 };
    let models = parseCodexModels((await runOnce(cli.file, [...cli.args, 'debug', 'models'], big)).stdout);
    if (models.length === 0) models = parseCodexModels((await runOnce(cli.file, [...cli.args, 'debug', 'models', '--bundled'], big)).stdout);
    return { ok: true, state: 'ready', models, ...base };
  }

  async function startMatch(spec: MatchSpec): Promise<MatchSession> {
    if (options.allowCli === false) throw new ProviderError('failed', 'Codex is not started in a test run');
    const file = locate();
    if (file === undefined) throw new ProviderError('not-installed', 'Codex is not installed');
    const cli = cliCommand(file, options.env, platform);
    if (cli === undefined) throw new ProviderError('crashed', 'Codex here is a batch shim');
    const maxTurns = Math.max(1, options.maxTurns ?? 30);
    let closed = false;
    let turns = 0;
    /** `seenTotal`: the thread's running token total as of its last finished turn (a new thread starts at zero). */
    let live: { readonly rpc: Rpc; readonly thread: Promise<string>; seenTotal: number } | undefined;

    const start = (): NonNullable<typeof live> => {
      turns = 0;
      const proc = spawnLines(cli.file, [...cli.args, 'app-server'], { env: env(), cwd: options.cwd, maxLineBytes: 4 * 1024 * 1024 });
      void proc.exited.then((exit) => {
        if (exit.spawnError !== undefined || (exit.code !== 0 && exit.code !== null)) log(`provider codex: process ended (${exit.spawnError ?? `exit ${exit.code}`})`);
      });
      const rpc = connect(proc);
      const thread = (async (): Promise<string> => {
        await rpc.request('initialize', { clientInfo: { name: 'shellduck', title: 'Shellduck', version: options.version ?? '0.0.0' }, capabilities: null });
        rpc.notify('initialized');
        const started = await rpc.request('thread/start', {
          ...(spec.model !== undefined ? { model: spec.model } : {}),
          cwd: options.cwd,
          approvalPolicy: 'never',
          sandbox: 'read-only',
          ephemeral: true,
          baseInstructions: buildSystemPrompt(spec),
        });
        const id = isObject(started) && isObject(started.thread) ? started.thread.id : undefined;
        if (typeof id !== 'string' || id === '') throw new ProviderError('failed', 'Codex did not start a thread');
        return id;
      })();
      // Looked at when a move is asked for; until then a failed start must not be an unhandled rejection.
      thread.catch(() => undefined);
      live = { rpc, thread, seenTotal: 0 };
      return live;
    };
    start();

    const drop = async (conn: NonNullable<typeof live>): Promise<void> => {
      conn.rpc.onNotification(() => undefined);
      await conn.rpc.proc.stop(0);
    };

    async function turn(conn: NonNullable<typeof live>, request: MoveRequest, signal: AbortSignal): Promise<MoveDecisionDetail> {
      const threadId = await conn.thread;
      if (signal.aborted) throw abortError();
      let answer: string | undefined;
      /** From `thread/tokenUsage/updated`: the latest response's tokens, and the thread's running total. */
      let last: number | undefined;
      let total: number | undefined;
      let failure: string | undefined;
      const spent = (): Spent => {
        const tokens = codexTurnTokens(conn.seenTotal, total, last);
        return tokens !== undefined ? { tokens } : {};
      };
      const done = new Promise<MoveDecisionDetail>((resolve, reject) => {
        // The process ending mid-turn ends the wait (a promise settles once: a finished turn wins).
        void conn.rpc.proc.exited.then((exit) => reject(exitError(exit, conn.rpc.proc.stderrTail())));
        conn.rpc.onNotification((method, params) => {
          if (params.threadId !== undefined && params.threadId !== threadId) return;
          if (method === 'item/completed' && isObject(params.item) && params.item.type === 'agentMessage' && typeof params.item.text === 'string') answer = params.item.text;
          else if (method === 'thread/tokenUsage/updated' && isObject(params.tokenUsage)) {
            const usage = params.tokenUsage;
            if (isObject(usage.last) && typeof usage.last.totalTokens === 'number') last = usage.last.totalTokens;
            if (isObject(usage.total) && typeof usage.total.totalTokens === 'number') total = usage.total.totalTokens;
          }
          else if (method === 'error' && isObject(params.error) && typeof params.error.message === 'string' && params.willRetry !== true) failure = params.error.message;
          else if (method === 'turn/completed') {
            const t = isObject(params.turn) ? params.turn : {};
            const message = isObject(t.error) && typeof t.error.message === 'string' ? t.error.message : failure;
            // What this turn used, once: the next turn counts from the total as it stands now.
            const paid = spent();
            if (total !== undefined && total > conn.seenTotal) conn.seenTotal = total;
            if (t.status !== 'completed') {
              reject(rpcFailure(message ?? '', paid));
              return;
            }
            try {
              const choice = parseDecision(answer ?? '', request.candidates);
              resolve({ ...choice, ...(paid.tokens !== undefined && paid.tokens > 0 ? { tokens: paid.tokens } : {}) });
            } catch (error) {
              reject(error instanceof ProviderError ? new ProviderError(error.kind, error.message, paid) : error);
            }
          }
        });
      });
      // The turn's own failures arrive through `done`; this keeps a failed turn/start from being unhandled.
      done.catch(() => undefined);
      await conn.rpc.request('turn/start', {
        threadId,
        input: [{ type: 'text', text: buildMovePrompt(request), text_elements: [] }],
        effort: 'low',
        outputSchema: decisionSchemaFor(request.candidates, request.talk),
      });
      return done;
    }

    return {
      async decide(request, signal) {
        if (closed) throw new ProviderError('failed', 'the match is over');
        if (signal.aborted) throw abortError();
        let conn = live;
        if (conn === undefined || !conn.rpc.proc.alive || turns >= maxTurns) {
          if (conn !== undefined) await drop(conn);
          if (closed) throw new ProviderError('failed', 'the match is over');
          conn = start();
        }
        turns++;
        const used = conn;
        return new Promise<MoveDecisionDetail>((resolve, reject) => {
          // Called off mid-turn: the thread would still be answering, so the process is not reused.
          const onAbort = (): void => {
            used.rpc.fail(abortError());
            void drop(used);
            reject(abortError());
          };
          signal.addEventListener('abort', onAbort, { once: true });
          turn(used, request, signal)
            .then(resolve, reject)
            .finally(() => {
              signal.removeEventListener('abort', onAbort);
              used.rpc.onNotification(() => undefined);
            });
        });
      },
      async close() {
        closed = true;
        if (live !== undefined) await live.rpc.proc.stop();
      },
    };
  }

  return { id: 'codex', name: 'Codex', cost: { kind: 'tokens', note: CODEX_COST_NOTE }, probe, startMatch };
}
