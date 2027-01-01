import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { hasCommand, selfCommand } from './shell.js';

/*
 * The legacy Claude Code plugin ("arcade" from the "claude-game-arcade" marketplace) that
 * `claude-game setup` used to install. The Sudocade plugin (`sudocade setup claude`) replaces it and
 * removes it; what is left here only finds and removes an old install (`claude-game status`,
 * `claude-game uninstall`, `claude-game plugin remove`).
 */

export const MARKETPLACE = 'claude-game-arcade';
export const PLUGIN = 'arcade';
export const PLUGIN_ID = `${PLUGIN}@${MARKETPLACE}`;

export interface PluginStep {
  ok: boolean;
  detail: string;
}

function claude(args: string[]): { ok: boolean; out: string } {
  // CLAUDE_GAME_INTERNAL and SUDOCADE_INTERNAL: our own hooks and status writers ignore anything this
  // child might trigger.
  const r = spawnSync('claude', args, {
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, CLAUDE_GAME_INTERNAL: '1', SUDOCADE_INTERNAL: '1' },
  });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
}

/** Is the plugin installed for this user? */
export function pluginInstalled(): boolean {
  if (!hasCommand('claude')) return false;
  const r = claude(['plugin', 'list', '--json']);
  return r.ok && r.out.includes(`"${PLUGIN_ID}"`);
}

export function uninstallPlugin(): PluginStep {
  if (!hasCommand('claude')) return { ok: false, detail: 'the `claude` CLI is not on your PATH' };
  const r = claude(['plugin', 'uninstall', PLUGIN_ID, '--scope', 'user']);
  claude(['plugin', 'marketplace', 'remove', MARKETPLACE]);
  return { ok: r.ok, detail: firstLine(r.out) };
}

function firstLine(s: string): string {
  return s.split('\n').find((l) => l.trim())?.trim() ?? 'unknown error';
}
