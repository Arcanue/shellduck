import { spawn } from 'node:child_process';
import type { ClaudeModel } from '../core/config.js';
import { inHub } from '../core/mode.js';
import { AI_DIR, ensureDir } from '../core/paths.js';
import { hasCommand } from '../core/shell.js';

export type { ClaudeModel };

/** Who the human is playing against. */
export type Opponent =
  | { kind: 'local'; level: 'easy' | 'normal' | 'hard' }
  | { kind: 'real'; model: ClaudeModel };

/**
 * What the built-in engine is called on screen. It is not a model, so it is never "Claude": a Codex
 * user is not told they play Claude, and the free local engine never shares a name with the paid
 * real-model opponent (DEC-5).
 */
export const LOCAL_OPPONENT_NAME = 'Bot';

/** The opponent's short name on screen: "Bot" for the local engine, "Claude" for a real Claude model. */
export function opponentName(o: Opponent): string {
  return o.kind === 'local' ? LOCAL_OPPONENT_NAME : 'Claude';
}

/** The glyph shown with the opponent's name: ◆ for the local bot, ✻ for a real Claude model. */
export function opponentGlyph(o: Opponent): string {
  return o.kind === 'local' ? '◆' : '✻';
}

/** "Bot (normal)" or "Real Claude · Sonnet". */
export function opponentLabel(o: Opponent): string {
  return o.kind === 'local'
    ? `${LOCAL_OPPONENT_NAME} (${o.level})`
    : `Real Claude · ${o.model[0]!.toUpperCase()}${o.model.slice(1)}`;
}

/**
 * Whether the real-model ("Real Claude") opponent may be offered. Never in a classic game the hub
 * runs (SUDOCADE_CLASSIC=1): that would spend model tokens from the hub, and real-model opponents come
 * back with the Phase 2 provider layer (DEC-5). The direct legacy CLI keeps it as an explicit,
 * labelled opt-in.
 */
export function realOpponentOffered(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return !inHub(env);
}

export function isClaudeCliAvailable(): boolean {
  return realOpponentOffered() && hasCommand('claude');
}

const SYSTEM = [
  'You are Claude, playing a quick terminal game against a human while their coding agent works.',
  'Be playful, witty and kind; light trash talk is welcome. Never use more than 14 words when talking.',
  'Always answer with a single JSON object and nothing else: no prose, no code fences.',
].join(' ');

export interface AskOptions {
  model: ClaudeModel;
  timeoutMs?: number;
  signal?: AbortSignal;
  system?: string;
}

/**
 * Variables an agent session sets for the commands it runs (DEC-24): Claude Code's nesting markers,
 * session ids, plugin paths and messaging sockets, the Claude mod's marker, and Codex's thread and
 * sandbox markers. A child this app starts must not look like (or talk to) the session it was opened
 * from. Exact names, then prefixes; CODEX_HOME (where Codex keeps its config) is kept.
 */
const AGENT_SESSION_VARS: readonly string[] = ['CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_PROJECT_DIR', 'SUDOCADE_CLAUDE_MOD'];
const AGENT_SESSION_PREFIXES: readonly string[] = ['CLAUDE_CODE_', 'CLAUDE_PLUGIN_', 'CODEX_'];
const AGENT_SESSION_KEEP: readonly string[] = ['CODEX_HOME'];

/** True for a variable that belongs to the agent session this process was started from (case-insensitive, for Windows). */
export function isAgentSessionVar(name: string): boolean {
  const n = name.toUpperCase();
  if (AGENT_SESSION_KEEP.includes(n)) return false;
  return AGENT_SESSION_VARS.includes(n) || AGENT_SESSION_PREFIXES.some((p) => n.startsWith(p));
}

/**
 * The environment of a Claude process this app starts for itself (an AI opponent): marked internal
 * for the legacy hooks (CLAUDE_GAME_INTERNAL) and for Sudocade's status writers and mod (SUDOCADE_INTERNAL),
 * so it never shows up as a session in the hub, and without the variables of the agent session this
 * app was started from (isAgentSessionVar). PATH, HOME, CODEX_HOME and the rest stay.
 */
export function internalAgentEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !isAgentSessionVar(k)) env[k] = v;
  env.CLAUDE_GAME_INTERNAL = '1';
  env.SUDOCADE_INTERNAL = '1';
  return env;
}

/** Run `claude -p` with no tools and no session persistence. Resolves with stdout text. */
export function askClaude(prompt: string, opts: AskOptions): Promise<string> {
  // Belt and braces for DEC-5: a classic game the hub runs never starts a model, whatever it asks.
  if (!realOpponentOffered()) return Promise.reject(new Error('real-model opponents are off in the hub'));
  ensureDir(AI_DIR);
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = internalAgentEnv(process.env);
    const child = spawn(
      'claude',
      [
        '-p',
        prompt,
        '--model',
        opts.model,
        '--tools',
        '',
        '--no-session-persistence',
        '--strict-mcp-config',
        '--system-prompt',
        opts.system ?? SYSTEM,
        '--output-format',
        'text',
      ],
      { cwd: AI_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('Claude took too long'));
    }, opts.timeoutMs ?? 60_000);
    const onAbort = () => {
      child.kill('SIGTERM');
      reject(new Error('aborted'));
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      if (code === 0) resolve(out.trim());
      else reject(new Error(err.trim() || `claude exited with code ${code}`));
    });
  });
}

/** Pull the first {...} JSON object out of a model reply. */
export function extractJson<T>(text: string): T | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

export interface ClaudeMove {
  move: string;
  say?: string;
}

/**
 * Ask Claude to pick one of the legal moves. Returns null on any failure (timeout,
 * CLI missing, illegal move) so the caller can fall back to its local engine.
 */
export async function claudeChooseMove(args: {
  game: string;
  /** Human-readable description of the position (board drawing, notation, etc.). */
  state: string;
  legalMoves: string[];
  model: ClaudeModel;
  /** Extra rules/strategy hints for this game. */
  hint?: string;
  signal?: AbortSignal;
}): Promise<ClaudeMove | null> {
  if (!isClaudeCliAvailable() || args.legalMoves.length === 0) return null;
  const prompt = [
    `Game: ${args.game}. You are playing to win.`,
    args.hint ?? '',
    'Current position:',
    args.state,
    `Legal moves: ${args.legalMoves.join(', ')}`,
    'Reply with JSON: {"move": "<exactly one legal move from the list>", "say": "<short playful comment>"}',
  ]
    .filter(Boolean)
    .join('\n');
  try {
    const reply = await askClaude(prompt, { model: args.model, signal: args.signal });
    const parsed = extractJson<ClaudeMove>(reply);
    if (!parsed || typeof parsed.move !== 'string') return null;
    const wanted = parsed.move.trim().toLowerCase();
    const legal = args.legalMoves.find((m) => m.toLowerCase() === wanted);
    return legal ? { move: legal, say: parsed.say?.slice(0, 120) } : null;
  } catch {
    return null;
  }
}

/** Ask Claude for a one-line reaction (game over, big moment). Null on failure. */
export async function claudeSay(situation: string, model: ClaudeModel, signal?: AbortSignal): Promise<string | null> {
  if (!isClaudeCliAvailable()) return null;
  try {
    const reply = await askClaude(`${situation}\nReply with JSON: {"say": "<one short line>"}`, { model, signal, timeoutMs: 30_000 });
    return extractJson<{ say: string }>(reply)?.say?.slice(0, 120) ?? null;
  } catch {
    return null;
  }
}
