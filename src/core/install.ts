import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { selfCommand, shellJoin } from './shell.js';

const EVENTS = {
  UserPromptSubmit: 'prompt',
  Stop: 'stop',
  Notification: 'notify',
  SessionEnd: 'end',
} as const;

interface HookCmd {
  type: string;
  command: string;
  timeout?: number;
}
interface HookGroup {
  matcher?: string;
  hooks: HookCmd[];
}
type Settings = { hooks?: Record<string, HookGroup[]> } & Record<string, unknown>;

export function settingsPath(): string {
  const dir = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
  return path.join(dir, 'settings.json');
}

const isOurs = (cmd: string) => cmd.includes('claude-game') && / hook (prompt|stop|notify|end)$/.test(cmd);

function load(file: string): Settings {
  if (!fs.existsSync(file)) return {};
  const raw = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(raw) as Settings;
  } catch {
    throw new Error(`${file} is not valid JSON; fix it first, nothing was changed.`);
  }
}

function strip(settings: Settings): Settings {
  const hooks = settings.hooks ?? {};
  for (const [event, groups] of Object.entries(hooks)) {
    const kept = groups
      .map((g) => ({ ...g, hooks: g.hooks.filter((h) => !isOurs(h.command)) }))
      .filter((g) => g.hooks.length > 0);
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  if (Object.keys(hooks).length) settings.hooks = hooks;
  else delete settings.hooks;
  return settings;
}

function save(file: string, settings: Settings): string | undefined {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let backup: string | undefined;
  if (fs.existsSync(file)) {
    backup = `${file}.claude-game.bak`;
    fs.copyFileSync(file, backup);
  }
  fs.writeFileSync(file, JSON.stringify(settings, null, 2) + '\n');
  return backup;
}

export function installHooks(): { file: string; backup?: string; command: string } {
  const cmd = selfCommand();
  if (cmd[1]!.endsWith('.tsx') || cmd[1]!.endsWith('.ts')) {
    throw new Error('Run setup from the built CLI (npm run build && node dist/cli.js setup), not from tsx.');
  }
  const file = settingsPath();
  const settings = strip(load(file));
  settings.hooks ??= {};
  for (const [event, arg] of Object.entries(EVENTS)) {
    const group: HookGroup = { hooks: [{ type: 'command', command: `${shellJoin(cmd)} hook ${arg}`, timeout: 10 }] };
    (settings.hooks[event] ??= []).push(group);
  }
  const backup = save(file, settings);
  return { file, backup, command: shellJoin(cmd) };
}

export function uninstallHooks(): { file: string; backup?: string } {
  const file = settingsPath();
  if (!fs.existsSync(file)) return { file };
  const backup = save(file, strip(load(file)));
  return { file, backup };
}

export function hooksInstalled(): boolean {
  try {
    const s = load(settingsPath());
    return Object.values(s.hooks ?? {}).some((gs) => gs.some((g) => g.hooks.some((h) => isOurs(h.command))));
  } catch {
    return false;
  }
}
