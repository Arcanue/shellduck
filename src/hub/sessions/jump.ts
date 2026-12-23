/**
 * Jump helpers: what the registry hands the window chain (windows.ts `FocusTarget`), and the results
 * it gives without running the chain (a session that ended, a background session with no terminal,
 * a chain that overran its budget). The orchestration itself lives in registry.ts.
 */

import { isSafeTtyPath, projectName, type SessionRecord } from '../contracts/sessions.js';
import { FOCUS_CHAIN_BUDGET_MS, type FocusTarget, type JumpResult } from '../contracts/windows.js';
import { CLAUDE_BACKGROUND_TARGET } from './precision.js';

/** The registry gives up on a chain that has not answered after this long. */
export const JUMP_GUARD_MS = FOCUS_CHAIN_BUDGET_MS + 1_000;

/**
 * The FocusTarget for a record. The tty is passed only when it is a safe device path; the cached
 * target only when it is a real window handle (not the background-session marker). Every other
 * value is checked again by the adapters (`terminalEnvArg`, windows.ts).
 */
export function focusTargetFor(record: SessionRecord, emulatorPid?: number): FocusTarget {
  const target = record.target !== undefined && record.target.kind !== CLAUDE_BACKGROUND_TARGET ? record.target : undefined;
  return {
    agent: record.agent,
    id: record.id,
    env: record.env,
    ...(record.title !== undefined ? { title: record.title } : {}),
    ...(record.cwd !== '' ? { cwd: record.cwd } : {}),
    ...(record.tty !== undefined && isSafeTtyPath(record.tty) ? { tty: record.tty } : {}),
    ...(record.agentPid !== undefined ? { agentPid: record.agentPid } : {}),
    ...(emulatorPid !== undefined ? { emulatorPid } : {}),
    ...(target !== undefined ? { target } : {}),
  };
}

/** True for a Claude background session (`claude agents` lists it without a terminal). */
export function isBackgroundSession(record: SessionRecord): boolean {
  return record.target?.kind === CLAUDE_BACKGROUND_TARGET;
}

/** A jump that did not run the chain. */
export function jumpWithoutChain(directions: string): JumpResult {
  return { ok: false, precision: 'none', attempts: [], directions };
}

function label(record: SessionRecord): string {
  const agent = record.agent === 'claude' ? 'Claude' : record.agent === 'codex' ? 'Codex' : record.agent;
  const where = record.cwd !== '' ? projectName(record.cwd) : undefined;
  return where !== undefined ? `${agent} in ${where}` : agent;
}

/** Directions for a session whose agent has exited. */
export function endedDirections(record: SessionRecord): string {
  return `${label(record)} has ended; there is no window to switch to.`;
}

/** Directions for a Claude background session. */
export function backgroundDirections(record: SessionRecord): string {
  return `${label(record)} runs in the background: open \`claude agents\` in any terminal to answer it.`;
}

/** Directions when the session is not known (any more). */
export const UNKNOWN_SESSION_DIRECTIONS = 'That session is no longer listed.';

/** Directions when the chain overran JUMP_GUARD_MS. */
export const JUMP_TIMEOUT_DIRECTIONS = 'Switching took too long; the terminal may be showing a permission dialog.';
