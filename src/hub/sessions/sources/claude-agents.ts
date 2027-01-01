/**
 * The 'claude-agents' source: `claude agents --json` (documented as the supported way to read
 * session state from outside Claude Code; read-only, no model request) every 3 s while the hub window
 * is focused and the Sessions screen or the play sidebar is on screen (DEC-11; one run at once when
 * the focus comes back with either shown). It adds sessions the mod never reported (started before Sudocade was installed, mods
 * disabled), corrects stale states, backfills pids and titles, and marks sessions it stopped
 * listing as gone. Records it emits have source 'reconcile', the lowest rank, so they never
 * overrule a fresh mod or hook report (sessions.ts `shouldReplace`).
 *
 * Output shape (Claude Code 2.1.353, a JSON array; sanitised fixture in fixtures/claude-agents.json):
 * - always `cwd`, `kind` ('interactive' | 'background'), `startedAt` (epoch ms);
 * - interactive and alive: `pid`, `status` ('busy' | 'waiting' | 'idle'), `waitingFor` when waiting;
 * - background: `id` (short job id), `state` ('working' | 'blocked' | 'done' | 'failed' | 'stopped');
 * - when set: `sessionId`, `name` (the session title).
 * Parsing is defensive: unknown fields are ignored, bad rows skipped, strings cleaned and capped, and
 * an object wrapping the array (`{ sessions: [...] }`) is accepted too.
 */

import { isWindowsBatch } from '../../contracts/runner.js';
import type { RefreshReason, SessionSource, SessionSourceContext, SessionSourceHandle } from '../../contracts/session-registry.js';
import { cleanText, isSafeSessionId, SESSION_TIMING, sessionKey, type SessionRecord, type SessionState } from '../../contracts/sessions.js';
import type { WindowTarget } from '../../contracts/windows.js';
import { internalAgentDirs, isInternalCwd } from '../fsutil.js';
import { CLAUDE_BACKGROUND_TARGET } from '../precision.js';
import { isBuiltinContext } from '../types.js';

/** `claude agents --json` gives up after this long. */
export const CLAUDE_AGENTS_TIMEOUT_MS = 2_000;
/** Rows read from one answer. */
export const CLAUDE_AGENTS_MAX_ROWS = 500;
/** Polls in a row a session must be missing from before it is marked gone. */
export const ABSENT_POLLS_FOR_GONE = 2;
/** A session reported this recently by another source is never marked gone for being absent. */
export const ABSENT_GRACE_MS = 60_000;

/** One row of `claude agents --json`, cleaned. */
export interface ClaudeAgentRow {
  readonly kind: 'interactive' | 'background' | 'other';
  readonly sessionId?: string;
  /** Background job id. */
  readonly jobId?: string;
  readonly pid?: number;
  readonly cwd: string;
  readonly name?: string;
  readonly status?: string;
  readonly state?: string;
  readonly waitingFor?: string;
  readonly startedAt?: number;
}

/** The result of parsing the command's stdout. */
export type ClaudeAgentsParse = { readonly ok: true; readonly rows: readonly ClaudeAgentRow[] } | { readonly ok: false; readonly problem: string };

/** Parses `claude agents --json` output (untrusted; never throws). */
export function parseClaudeAgents(stdout: string): ClaudeAgentsParse {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    return { ok: false, problem: 'not JSON' };
  }
  const list = Array.isArray(data) ? data : isObject(data) ? (Array.isArray(data.sessions) ? data.sessions : Array.isArray(data.agents) ? data.agents : undefined) : undefined;
  if (list === undefined) return { ok: false, problem: 'not a list of sessions' };
  const rows: ClaudeAgentRow[] = [];
  for (const raw of list.slice(0, CLAUDE_AGENTS_MAX_ROWS)) {
    if (!isObject(raw)) continue;
    const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() !== '' ? cleanText(v, max) || undefined : undefined);
    const kind = raw.kind === 'interactive' || raw.kind === 'background' ? raw.kind : 'other';
    const sessionId = typeof raw.sessionId === 'string' && isSafeSessionId(raw.sessionId) ? raw.sessionId : undefined;
    const jobId = typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw.id) ? raw.id : undefined;
    const pid = typeof raw.pid === 'number' && Number.isInteger(raw.pid) && raw.pid > 0 && raw.pid < 2 ** 31 ? raw.pid : undefined;
    const startedAt = typeof raw.startedAt === 'number' && Number.isFinite(raw.startedAt) && raw.startedAt > 0 ? raw.startedAt : undefined;
    const name = text(raw.name, 200);
    const status = text(raw.status, 32);
    const state = text(raw.state, 32);
    const waitingFor = text(raw.waitingFor, 200);
    rows.push({
      kind,
      cwd: text(raw.cwd, 1024) ?? '',
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(jobId !== undefined ? { jobId } : {}),
      ...(pid !== undefined ? { pid } : {}),
      ...(startedAt !== undefined ? { startedAt } : {}),
      ...(name !== undefined ? { name } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(state !== undefined ? { state } : {}),
      ...(waitingFor !== undefined ? { waitingFor } : {}),
    });
  }
  return { ok: true, rows };
}

/** `waitingFor` words (shared with the mod's `session.state`) that mean a permission decision. */
const PERMISSION_WAITS = /permission|sandbox request|worker request/i;

/** The state a row implies, or undefined when it says nothing usable. */
export function claudeAgentRowState(row: ClaudeAgentRow): { readonly state: SessionState; readonly waitingFor?: string } | undefined {
  if (row.kind === 'interactive') {
    switch (row.status) {
      case 'busy':
        return { state: 'working' };
      case 'idle':
        return { state: 'idle' };
      case 'waiting': {
        const state: SessionState = row.waitingFor !== undefined && PERMISSION_WAITS.test(row.waitingFor) ? 'needs-permission' : 'needs-input';
        return { state, waitingFor: row.waitingFor ?? (state === 'needs-permission' ? 'permission' : 'input') };
      }
      default:
        return undefined;
    }
  }
  if (row.kind === 'background') {
    switch (row.state) {
      case 'working':
        return { state: 'working' };
      case 'blocked':
        return { state: 'needs-input', waitingFor: row.waitingFor ?? 'a reply in agent view' };
      case 'done':
        return { state: 'done' };
      case 'failed':
        return { state: 'error' };
      case 'stopped':
        return { state: 'gone' };
      default:
        return undefined;
    }
  }
  return undefined;
}

/** Options of the claude-agents source. */
export interface ClaudeAgentsSourceOptions {
  /**
   * The hub's environment: `CLAUDE_CONFIG_DIR` is passed on so the command lists the same sessions
   * the user's `claude` sees. Nothing else is (the child runs with a clean environment).
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Re-check PATH for `claude` this often after it was missing. */
  readonly whichRetryMs?: number;
  /** The user's home, for the legacy classic games' `~/.claude-game/ai` (default from `env`). */
  readonly homedir?: string;
}

/** Creates the 'claude-agents' source. */
export function createClaudeAgentsSource(options: ClaudeAgentsSourceOptions = {}): SessionSource {
  return {
    id: 'claude-agents',
    label: 'claude agents --json',
    agents: ['claude'],
    intervalMs: SESSION_TIMING.reconcileMs,
    onlyWhenVisible: true,
    async start(ctx) {
      return startClaudeAgents(ctx, options);
    },
  };
}

async function startClaudeAgents(ctx: SessionSourceContext, options: ClaudeAgentsSourceOptions): Promise<SessionSourceHandle> {
  const retryMs = options.whichRetryMs ?? 60_000;
  let program: string | undefined;
  let checkedAt = Number.NEGATIVE_INFINITY;
  let polls = 0;
  let lastProblem = '';
  const absent = new Map<string, number>();
  const internalDirs = internalAgentDirs(ctx.paths.ai, options.env ?? process.env, ctx.platform, options.homedir);

  const locate = async (): Promise<string | undefined> => {
    if (program !== undefined) return program;
    const now = ctx.now();
    if (now - checkedAt < retryMs) return undefined;
    checkedAt = now;
    const found = await ctx.runner.which('claude');
    if (found === undefined) return undefined;
    if (ctx.platform === 'win32' && isWindowsBatch(found)) {
      say('claude is a batch-file shim here; skipping `claude agents` (install the native build to enable it)');
      return undefined;
    }
    program = found;
    return program;
  };

  const say = (problem: string): void => {
    if (problem === lastProblem) return;
    lastProblem = problem;
    ctx.log(problem);
  };

  const poll = async (): Promise<void> => {
    const bin = await locate();
    if (bin === undefined) return;
    const configDir = options.env?.CLAUDE_CONFIG_DIR;
    const r = await ctx.runner.run([bin, 'agents', '--json'], {
      timeoutMs: CLAUDE_AGENTS_TIMEOUT_MS,
      cleanEnv: true,
      // SUDOCADE_INTERNAL keeps any Sudocade integration inside that process silent.
      env: { SUDOCADE_INTERNAL: '1', ...(configDir !== undefined && configDir !== '' ? { CLAUDE_CONFIG_DIR: configDir } : {}) },
    });
    if (r.error === 'not-found') {
      program = undefined;
      return;
    }
    if (r.error !== undefined || r.timedOut || r.code !== 0) {
      say(`claude agents --json failed (${r.timedOut ? 'timed out' : r.error ?? `exit ${String(r.code)}`})`);
      return;
    }
    const parsed = parseClaudeAgents(r.stdout);
    if (!parsed.ok) {
      say(`claude agents --json: ${parsed.problem}`);
      return;
    }
    lastProblem = '';
    apply(parsed.rows, polls === 0);
    polls++;
  };

  const apply = (rows: readonly ClaudeAgentRow[], firstPoll: boolean): void => {
    const now = ctx.now();
    const current = new Map<string, SessionRecord>(ctx.current().map((r) => [sessionKey(r.agent, r.id), r]));
    const listed = new Set<string>();
    for (const row of rows) {
      if (row.sessionId === undefined) continue;
      // Sudocade's own opponents run in <home>/ai (the legacy classic games in ~/.claude-game/ai); they
      // are never sessions.
      if (isInternalCwd(row.cwd, internalDirs, ctx.platform)) continue;
      const key = sessionKey('claude', row.sessionId);
      listed.add(key);
      absent.delete(key);
      const implied = claudeAgentRowState(row);
      const existing = current.get(key);
      const target: WindowTarget | undefined =
        row.kind === 'background' && row.jobId !== undefined ? { kind: CLAUDE_BACKGROUND_TARGET, id: row.jobId, precision: 'none', adapter: 'claude-agents' } : undefined;
      if (existing !== undefined && isBuiltinContext(ctx)) {
        ctx.backfill('claude', row.sessionId, {
          ...(existing.agentPid === undefined && row.pid !== undefined ? { agentPid: row.pid } : {}),
          ...(existing.title === undefined && row.name !== undefined ? { title: row.name } : {}),
          ...(existing.target === undefined && target !== undefined ? { target } : {}),
        });
      }
      if (implied === undefined || (existing === undefined && implied.state === 'gone')) continue;
      // Nothing new: same state, or "idle" for a session that is done (done is idle the user has not seen).
      if (existing !== undefined && (existing.state === implied.state || (implied.state === 'idle' && existing.state === 'done'))) continue;
      const record: SessionRecord = {
        v: 1,
        agent: 'claude',
        id: row.sessionId,
        seq: existing !== undefined ? Math.max(now, existing.seq + 1) : now,
        state: implied.state,
        since: now,
        cwd: row.cwd,
        env: {},
        source: 'reconcile',
        ...(row.name !== undefined ? { title: row.name } : {}),
        ...(implied.waitingFor !== undefined ? { waitingFor: implied.waitingFor } : {}),
        ...(row.pid !== undefined ? { agentPid: row.pid } : {}),
        ...(target !== undefined ? { target } : {}),
      };
      // A session found in a state it was already in raises no alert (and never at the first poll).
      if (isBuiltinContext(ctx)) ctx.emit(record, { quiet: firstPoll || existing === undefined });
      else ctx.emit(record);
    }
    // Sessions no longer listed: gone, unless liveness can decide (a pid) or another source spoke lately.
    for (const [key, rec] of current) {
      if (rec.agent !== 'claude' || rec.state === 'gone' || listed.has(key)) continue;
      if (rec.agentPid !== undefined || now - rec.seq < ABSENT_GRACE_MS) {
        absent.delete(key);
        continue;
      }
      const n = (absent.get(key) ?? 0) + 1;
      absent.set(key, n);
      if (n < ABSENT_POLLS_FOR_GONE) continue;
      absent.delete(key);
      ctx.emit({ ...withoutWaiting(rec), seq: Math.max(now, rec.seq + 1), state: 'gone', since: now, source: 'reconcile' });
    }
  };

  return {
    async refresh(_reason: RefreshReason) {
      try {
        await poll();
      } catch (error) {
        say(`claude agents --json: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    stop() {
      absent.clear();
    },
  };
}

function withoutWaiting(rec: SessionRecord): SessionRecord {
  const { waitingFor: _w, ...rest } = rec;
  return rest;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
