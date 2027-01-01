/**
 * The Claude provider: the player's own Claude Code CLI as an opponent (synthesis §3.6, decision O1).
 *
 * **Probe** (no tokens, no credential file read by Sudocade): is `claude` on PATH, `claude --version`,
 * and `claude auth status --json`, where the CLI itself says whether somebody is signed in. Only the
 * `loggedIn` flag is read from that answer; the account name, e-mail and organisation in it are
 * never kept, shown or logged.
 *
 * **A match** is one warm process, started when the match starts and closed when it ends:
 *
 *     claude -p --input-format stream-json --output-format stream-json --verbose
 *            --model <model> --effort low --tools "" --strict-mcp-config --disable-slash-commands
 *            --setting-sources project --no-session-persistence
 *            --system-prompt <rules + answer format> --json-schema <{choiceId}>
 *
 * run in the empty `$SUDOCADE_HOME/ai` directory with `SUDOCADE_INTERNAL=1`. No tools, no MCP servers, no
 * slash commands, no user or local settings (so no hooks or plugins of the player's own setup run in
 * it), nothing saved as a session. Never `--bare`. Starting the process spends nothing: a request is
 * made only when a move is asked for (one JSON line on stdin), and its answer is the `result` line's
 * `structured_output` (or its text, parsed as JSON).
 *
 * A request that is called off mid-way (the 15 s limit) leaves the process in the middle of a turn,
 * so it is stopped and a fresh one is started for the next move. After `maxTurns` moves the process
 * is replaced too, which keeps the conversation (and so the tokens per move) from growing without
 * end in a long match. There is never more than one process per match at a time.
 */

import type { MatchSession, MatchSpec, ModelInfo, MoveRequest } from '../engine/contracts/index.js';
import { providerEnv } from './env.js';
import { cliCommand, findOnPath, runOnce, spawnLines, type LineProcess, type ProcessExit } from './process.js';
import { buildMovePrompt, buildSystemPrompt, DECISION_SCHEMA, parseDecision, TALK_DECISION_SCHEMA } from './prompt.js';
import { abortError, ProviderError, SIGN_IN_PATTERN, type DescribedProvider, type MoveDecisionDetail, type ProviderProbeDetail, type Spent } from './types.js';

/** The models offered. Aliases, so they follow Claude Code's own idea of the current Haiku, Sonnet and Opus. */
export const CLAUDE_MODELS: readonly ModelInfo[] = Object.freeze([
  Object.freeze({ id: 'haiku', label: 'Haiku · smallest and fastest', default: true }),
  Object.freeze({ id: 'sonnet', label: 'Sonnet · mid-size' }),
  Object.freeze({ id: 'opus', label: 'Opus · largest, uses the most' }),
]);

/** What a match against Claude costs. */
export const CLAUDE_COST_NOTE = 'Every move Claude makes is one small model request through your Claude Code sign-in. It counts against your plan or API credit.';

/** Options shared by the CLI providers. */
export interface CliProviderOptions {
  /** The hub's environment (PATH, HOME). The child gets it without agent-session variables and with SUDOCADE_INTERNAL. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The empty working directory for opponent calls (`$SUDOCADE_HOME/ai`). */
  readonly cwd: string;
  readonly platform?: string;
  /** The command (default: the CLI's name). */
  readonly command?: string;
  /** One-line notes for the hub log (never prompt or answer text). */
  readonly log?: (message: string) => void;
  /** Time limit of one probe command (default 8 s). */
  readonly probeTimeoutMs?: number;
  /** Moves one process answers before a fresh one replaces it (default 30). */
  readonly maxTurns?: number;
  /** Sudocade's version, for CLIs that ask who is calling. */
  readonly version?: string;
  /**
   * False: never look for the CLI and never start it; the provider then says it is not started in
   * this run. For runs that must not touch the player's real tools (`mayStartClis`). Default true.
   */
  readonly allowCli?: boolean;
}

/** What a CLI provider reports when it may not start its CLI (`CliProviderOptions.allowCli`). */
export function notStartedProbe(name: string): ProviderProbeDetail {
  return { ok: false, state: 'error', reason: `${name} is not started in a test run.`, models: [] };
}

/** The arguments of a match's warm Claude process. */
export function claudeMatchArgs(spec: Pick<MatchSpec, 'game' | 'rules' | 'model' | 'talk'>): string[] {
  return [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--model',
    spec.model ?? 'haiku',
    '--effort',
    'low',
    '--tools',
    '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--setting-sources',
    'project',
    '--no-session-persistence',
    '--system-prompt',
    buildSystemPrompt(spec),
    '--json-schema',
    JSON.stringify(spec.talk !== undefined ? TALK_DECISION_SCHEMA : DECISION_SCHEMA),
  ];
}

/** The stdin line that asks for one move. */
export function claudeUserLine(text: string): string {
  return JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
}

/**
 * What a turn used, in tokens: the `usage` of its `result` line (input, output and both cache
 * counts).
 *
 * A warm process is Claude Code's streaming input mode: several user turns in one process, each
 * ending in its own `result` line. There `usage` covers **that turn only**, while `total_cost_usd`
 * (and `modelUsage`) are running totals for the process (Claude Code's documentation, "Track cost
 * and usage", section "Track costs in streaming input mode"). So the tokens of a move are this
 * figure as it stands, never a difference between two results: in a conversation that grows by a
 * few hundred tokens a move, the difference would be those few hundred and the count far too low.
 */
export function claudeUsageTokens(usage: unknown): number {
  if (!isObject(usage)) return 0;
  return num(usage.input_tokens) + num(usage.output_tokens) + num(usage.cache_creation_input_tokens) + num(usage.cache_read_input_tokens);
}

/**
 * What a turn cost, from `total_cost_usd`: the running total of the process, of which `seen` was
 * counted already. Returns the turn's share and the total to remember.
 *
 * - A total of zero says nothing (a result after a crash may carry its cost fields zeroed): the
 *   turn counts as free and the total seen stays, so a later result is not counted twice.
 * - A total below the one seen means the count began again (the CLI reset it): the new total is
 *   what was spent since.
 */
export function claudeTurnCost(seen: number, total: number): { readonly spent: number; readonly seen: number } {
  if (!(total > 0)) return { spent: 0, seen };
  return { spent: total >= seen ? total - seen : total, seen: total };
}

function exitError(name: string, exit: ProcessExit, tail: string): ProviderError {
  if (exit.spawnError !== undefined) return new ProviderError(/ENOENT/.test(exit.spawnError) ? 'not-installed' : 'crashed', `${name} could not be started`);
  if (SIGN_IN_PATTERN.test(tail)) return new ProviderError('not-signed-in', `${name} is not signed in`);
  return new ProviderError('crashed', `${name} stopped (exit ${exit.code ?? exit.signal ?? '?'})`);
}

/** Reads the sign-in state from `claude auth status --json` (only the `loggedIn` flag). */
export function claudeSignedIn(stdout: string, code: number | null): boolean | undefined {
  try {
    const data: unknown = JSON.parse(stdout);
    if (isObject(data) && typeof data.loggedIn === 'boolean') return data.loggedIn;
  } catch {
    // Not JSON: an older CLI, or a text answer.
  }
  if (/not logged in|logged out/i.test(stdout)) return false;
  if (code === 0 && /logged in/i.test(stdout)) return true;
  return undefined;
}

/** The Claude provider. */
export function createClaudeProvider(options: CliProviderOptions): DescribedProvider {
  const command = options.command ?? 'claude';
  const platform = options.platform ?? process.platform;
  const log = options.log ?? (() => undefined);
  const env = (): Record<string, string> => providerEnv(options.env);
  const locate = (): string | undefined => findOnPath(command, options.env, platform);

  async function probe(): Promise<ProviderProbeDetail> {
    if (options.allowCli === false) return notStartedProbe('Claude Code');
    const file = locate();
    if (file === undefined) return { ok: false, state: 'not-installed', reason: 'Claude Code is not installed (no `claude` on PATH).', fix: 'Install Claude Code, then check again.', models: [] };
    const cli = cliCommand(file, options.env, platform);
    if (cli === undefined) return { ok: false, state: 'error', reason: '`claude` here is a batch shim, which Sudocade cannot start without a shell.', fix: 'Install the native Claude Code (claude.exe).', models: [] };
    const run = { env: env(), cwd: options.cwd, timeoutMs: options.probeTimeoutMs ?? 8_000 };
    const ver = await runOnce(cli.file, [...cli.args, '--version'], run);
    if (ver.spawnError !== undefined || ver.timedOut || ver.code !== 0) {
      log(`provider claude: --version failed (${ver.spawnError ?? (ver.timedOut ? 'timed out' : `exit ${ver.code}`)})`);
      return { ok: false, state: 'error', reason: '`claude --version` did not answer.', fix: 'Run `claude --version` in a terminal to see why.', models: [] };
    }
    const version = /\d+\.\d+\.\d+/.exec(ver.stdout)?.[0];
    const auth = await runOnce(cli.file, [...cli.args, 'auth', 'status', '--json'], run);
    const signedIn = auth.spawnError !== undefined || auth.timedOut ? undefined : claudeSignedIn(auth.stdout, auth.code);
    const base = { models: CLAUDE_MODELS, ...(version !== undefined ? { version } : {}) };
    if (signedIn === false) return { ok: false, state: 'not-signed-in', reason: 'Claude Code is not signed in.', fix: 'Run `claude` in a terminal and sign in (/login).', ...base };
    // An older CLI without `auth status` cannot be asked: it counts as ready, and a match says so if it is not.
    return { ok: true, state: 'ready', ...base };
  }

  async function startMatch(spec: MatchSpec): Promise<MatchSession> {
    if (options.allowCli === false) throw new ProviderError('failed', 'Claude Code is not started in a test run');
    const file = locate();
    if (file === undefined) throw new ProviderError('not-installed', 'Claude Code is not installed');
    const cli = cliCommand(file, options.env, platform);
    if (cli === undefined) throw new ProviderError('crashed', 'Claude Code here is a batch shim');
    const maxTurns = Math.max(1, options.maxTurns ?? 30);
    let proc: LineProcess | undefined;
    let turns = 0;
    /** The process's running `total_cost_usd` counted so far (a new process starts at zero). */
    let seenCost = 0;
    let closed = false;
    const start = (): LineProcess => {
      turns = 0;
      seenCost = 0;
      proc = spawnLines(cli.file, [...cli.args, ...claudeMatchArgs(spec)], { env: env(), cwd: options.cwd });
      const started = proc;
      void started.exited.then((exit) => {
        if (exit.spawnError !== undefined || (exit.code !== 0 && exit.code !== null)) log(`provider claude: process ended (${exit.spawnError ?? `exit ${exit.code}`})`);
      });
      return started;
    };
    start();

    const read = (msg: Record<string, unknown>, request: MoveRequest): MoveDecisionDetail => {
      // `usage` is this turn's; `total_cost_usd` runs on for the whole process (see claudeUsageTokens).
      const cost = claudeTurnCost(seenCost, num(msg.total_cost_usd));
      seenCost = cost.seen;
      const spent: Spent = { tokens: claudeUsageTokens(msg.usage), costUsd: cost.spent };
      const text = typeof msg.result === 'string' ? msg.result : '';
      if (msg.is_error === true || (typeof msg.subtype === 'string' && msg.subtype !== 'success')) {
        if (SIGN_IN_PATTERN.test(text)) throw new ProviderError('not-signed-in', 'Claude Code is not signed in', spent);
        throw new ProviderError('failed', 'Claude Code reported an error', spent);
      }
      let choice: ReturnType<typeof parseDecision>;
      try {
        choice = parseDecision(msg.structured_output ?? text, request.candidates);
      } catch (error) {
        if (error instanceof ProviderError) throw new ProviderError(error.kind, error.message, spent);
        throw error;
      }
      return { ...choice, ...(spent.tokens !== undefined && spent.tokens > 0 ? { tokens: spent.tokens } : {}), ...(spent.costUsd !== undefined && spent.costUsd > 0 ? { costUsd: spent.costUsd } : {}) };
    };

    return {
      async decide(request, signal) {
        if (closed) throw new ProviderError('failed', 'the match is over');
        if (signal.aborted) throw abortError();
        if (proc === undefined || !proc.alive || turns >= maxTurns) {
          await proc?.stop(0);
          if (closed) throw new ProviderError('failed', 'the match is over');
          start();
        }
        const p = proc!;
        turns++;
        return new Promise<MoveDecisionDetail>((resolve, reject) => {
          let settled = false;
          const finish = (run: () => void): void => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', onAbort);
            p.onLine(() => undefined);
            run();
          };
          // Called off mid-turn: the process would answer the old question later, so it is not reused.
          const onAbort = (): void =>
            finish(() => {
              void p.stop(0);
              reject(abortError());
            });
          signal.addEventListener('abort', onAbort, { once: true });
          void p.exited.then((exit) => finish(() => reject(exitError('Claude Code', exit, p.stderrTail()))));
          p.onLine((line) => {
            let msg: unknown;
            try {
              msg = JSON.parse(line);
            } catch {
              return;
            }
            if (!isObject(msg) || msg.type !== 'result') return;
            const result = msg;
            finish(() => {
              try {
                resolve(read(result, request));
              } catch (error) {
                reject(error);
              }
            });
          });
          if (!p.write(claudeUserLine(buildMovePrompt(request)))) finish(() => reject(new ProviderError('crashed', 'Claude Code is not running')));
        });
      },
      async close() {
        closed = true;
        await proc?.stop();
      },
    };
  }

  return { id: 'claude', name: 'Claude', cost: { kind: 'tokens', note: CLAUDE_COST_NOTE }, probe, startMatch };
}
