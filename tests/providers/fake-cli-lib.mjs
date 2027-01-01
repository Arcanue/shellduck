// Shared by the fake `claude` and `codex` executables (tests only; nothing here calls a model).
//
// The fakes are scripted by one JSON file and report into one log, both in the directory
// `$SUDOCADE_FAKE_AI_DIR` (default `$HOME/fake-ai`):
//
//   config.json   { "claude": { ...script }, "codex": { ...script } }   re-read before every answer
//   log.ndjson    one JSON line per start, request, answer and exit
//   live-<cli>-<pid>.json   while a warm process runs
//
// A script: { version, signedIn, mode, modes, slowMs, tokens, tokensGrowth, requestsPerMove, costUsd,
//             hookWriter, agentsListLive }
//   mode   what every move does: good | illegal | garbage | slow | crash | signin
//   modes  the same per move, in order, counted over every process of that CLI (a process that
//          crashed and its replacement share the list); when it runs out, `mode` applies
//   tokens, tokensGrowth   what a move uses: `tokens`, plus `tokensGrowth` for every earlier move of
//          the same process (a conversation is read again on every turn, so its turns grow)
//   requestsPerMove   model responses in one move (codex: a turn that first ran a command)
//   say    what it says to the player with a move, when it is asked to: one line, or a list that
//          takes turns (default: an empty line)
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const DIR = process.env.SUDOCADE_FAKE_AI_DIR ?? join(process.env.HOME ?? '.', 'fake-ai');

const DEFAULTS = { version: '9.9.9', signedIn: true, mode: 'good', modes: [], slowMs: 60_000, tokens: 321, tokensGrowth: 0, requestsPerMove: 1, costUsd: 0.0012, agentsListLive: false };

export function script(cli) {
  try {
    const all = JSON.parse(readFileSync(join(DIR, 'config.json'), 'utf8'));
    return { ...DEFAULTS, ...(all[cli] ?? {}) };
  } catch {
    return { ...DEFAULTS };
  }
}

export function log(cli, entry) {
  try {
    mkdirSync(DIR, { recursive: true });
    appendFileSync(join(DIR, 'log.ndjson'), `${JSON.stringify({ cli, pid: process.pid, at: Date.now(), ...entry })}\n`);
  } catch {
    // The log is best effort.
  }
}

/** The line to the player with the `n`th answer (from 1), or undefined when the prompt did not ask for one. */
export function lineFor(cli, prompt, n) {
  if (!prompt.includes('"say"')) return undefined;
  const { say } = script(cli);
  if (Array.isArray(say)) return say[(n - 1) % say.length] ?? '';
  return say ?? '';
}

/** The mode of the next move of `cli` (moves are counted in a file, across processes). */
export function nextMode(cli) {
  const file = join(DIR, `moves-${cli}.count`);
  let n = 0;
  try {
    n = Number.parseInt(readFileSync(file, 'utf8'), 10) || 0;
  } catch {
    // The first move.
  }
  try {
    mkdirSync(DIR, { recursive: true });
    writeFileSync(file, String(n + 1));
  } catch {
    // Best effort.
  }
  const s = script(cli);
  return (Array.isArray(s.modes) ? s.modes[n] : undefined) ?? s.mode;
}

/**
 * The variables a test looks at: the internal markers, what must have been dropped (the outer agent
 * session's own) and what must have stayed (the player's settings for the CLI). Of a variable whose
 * name says it holds a secret only "(set)" is reported, never the value.
 */
export function envReport() {
  const watched = (k) =>
    ['SUDOCADE_INTERNAL', 'CLAUDE_GAME_INTERNAL', 'CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_PROJECT_DIR', 'CLAUDE_CONFIG_DIR', 'SUDOCADE_HOME', 'SUDOCADE_CLAUDE_MOD'].includes(k) || /^(CLAUDE_CODE_|CLAUDE_PLUGIN_|CODEX_|ANTHROPIC_|OPENAI_)/.test(k);
  const secret = (k) => /TOKEN|KEY|SECRET|PASSWORD/.test(k);
  return Object.fromEntries(
    Object.keys(process.env)
      .filter(watched)
      .sort()
      .map((k) => [k, secret(k) ? '(set)' : process.env[k]]),
  );
}

/** Marks this process as a live warm process until it exits. */
export function markLive(cli) {
  const file = join(DIR, `live-${cli}-${process.pid}.json`);
  try {
    mkdirSync(DIR, { recursive: true });
    writeFileSync(file, JSON.stringify({ pid: process.pid, cwd: process.cwd(), startedAt: Date.now() }));
  } catch {
    // Best effort.
  }
  process.on('exit', () => {
    try {
      rmSync(file, { force: true });
    } catch {
      // Gone already.
    }
    log(cli, { event: 'exit' });
  });
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => process.exit(0));
}

/** The warm processes of `cli` alive now. */
export function liveProcesses(cli) {
  if (!existsSync(DIR)) return [];
  const out = [];
  for (const name of readdirSync(DIR)) {
    if (!name.startsWith(`live-${cli}-`)) continue;
    try {
      out.push(JSON.parse(readFileSync(join(DIR, name), 'utf8')));
    } catch {
      // Being written or removed.
    }
  }
  return out;
}

/**
 * What a real CLI does when a session starts: it runs the player's hooks. With the script's
 * `hookWriter` set (Sudocade's own status hook), this runs it with this process's environment, so a test
 * can see that a provider child (SUDOCADE_INTERNAL) leaves no session behind.
 */
export function runSessionHook(cli, sessionId) {
  const writer = script(cli).hookWriter;
  if (typeof writer !== 'string' || writer === '') return;
  const r = spawnSync('sh', [writer, cli, 'start'], { input: JSON.stringify({ session_id: sessionId, cwd: process.cwd(), hook_event_name: 'SessionStart' }), env: process.env, timeout: 5000 });
  log(cli, { event: 'hook', status: r.status });
}

/** Reads stdin as lines; `onEnd` when it closes. */
export function readLines(onLine, onEnd) {
  let pending = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    pending += chunk;
    let at = pending.indexOf('\n');
    while (at >= 0) {
      const line = pending.slice(0, at);
      pending = pending.slice(at + 1);
      if (line.trim() !== '') onLine(line);
      at = pending.indexOf('\n');
    }
  });
  process.stdin.on('end', onEnd);
}

export function out(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}
