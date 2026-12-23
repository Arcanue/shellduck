import path from 'node:path';
import { findClaudeProcess, sameProcess } from './proc.js';
import { getSession, putSession, removeSession } from './status.js';

/**
 * prompt: a turn started (status → working; games are no longer opened automatically). resume: work goes on after you
 * answered a question (working again, same start time, nothing opened). stop: done. notify: needs you.
 * end: the session closed.
 */
export type HookEvent = 'prompt' | 'resume' | 'stop' | 'notify' | 'end';
export const HOOK_EVENTS: readonly HookEvent[] = ['prompt', 'resume', 'stop', 'notify', 'end'];

interface HookPayload {
  session_id?: string;
  cwd?: string;
  hook_event_name?: string;
  message?: string;
}

function readStdin(timeoutMs = 1500): Promise<string> {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    let data = '';
    const done = () => resolve(data);
    const t = setTimeout(done, timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (data += c));
    process.stdin.on('end', () => {
      clearTimeout(t);
      done();
    });
    process.stdin.on('error', done);
  });
}

/**
 * `claude -p` and Agent SDK runs (scripts, CI, other tools) fire the same hooks as an interactive
 * session. They must not open game windows or shout DONE! at you, so they are ignored entirely.
 */
export function isHeadless(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^sdk/i.test(env.CLAUDE_CODE_ENTRYPOINT ?? '') || !!env.CLAUDE_AGENT_SDK_VERSION;
}

/**
 * Entry point for Claude Code hooks. Must be fast, must never print to stdout
 * (UserPromptSubmit stdout is injected into Claude's context) and must never fail.
 */
export async function runHook(event: HookEvent, opts: { fromPlugin?: boolean } = {}): Promise<void> {
  // Our own `claude -p` calls (Real Claude opponent) must not affect status or open windows.
  if (process.env.CLAUDE_GAME_INTERNAL || isHeadless()) return;
  if (!HOOK_EVENTS.includes(event)) return;
  // The plugin and `claude-game setup`'s settings hooks report the same things: let the settings
  // hooks win when both are installed, so nothing is counted twice.
  if (opts.fromPlugin) {
    const { hooksInstalled } = await import('./install.js');
    if (hooksInstalled()) return;
  }

  let payload: HookPayload = {};
  try {
    payload = JSON.parse((await readStdin()) || '{}') as HookPayload;
  } catch {
    /* ignore malformed input */
  }
  const sessionId = payload.session_id ?? 'default';
  const cwd = payload.cwd ?? process.cwd();
  const now = Date.now();
  const prev = getSession(sessionId);
  // Remember which Claude process this is, so a closed terminal (no SessionEnd) clears its status.
  const known = prev?.claudePid !== undefined && sameProcess(prev.claudePid, prev.claudeStart);
  const claude = event === 'end' || known ? undefined : findClaudeProcess();
  const base = {
    sessionId,
    cwd,
    project: path.basename(cwd) || cwd,
    startedAt: prev?.startedAt ?? now,
    updatedAt: now,
    claudePid: claude ? claude.pid : known ? prev!.claudePid : undefined,
    claudeStart: claude ? claude.start : known ? prev!.claudeStart : undefined,
  };

  switch (event) {
    case 'prompt':
      putSession({ ...base, state: 'working', startedAt: now, message: undefined, finishedAt: undefined });
      break;
    case 'resume':
      // Back to work after a permission prompt or a question: no new window, same start time.
      if (prev?.state === 'working') break;
      putSession({ ...base, state: 'working', message: undefined, finishedAt: undefined });
      break;
    case 'stop':
      putSession({ ...base, state: 'done', finishedAt: now });
      break;
    case 'notify':
      // "Waiting for your input" after Claude already finished is not news; permission prompts mid-task are.
      if (prev?.state === 'done') break;
      putSession({ ...base, state: 'attention', message: payload.message ?? 'Claude needs your attention' });
      break;
    case 'end':
      removeSession(sessionId);
      break;
  }
}
