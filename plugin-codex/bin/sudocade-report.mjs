#!/usr/bin/env node
// Sudocade hook writer for Windows, and for any machine without /bin/sh:
// `node sudocade-report.mjs <agent> <event>`, with the hook's JSON on stdin.
//
// It does what sudocade-report (POSIX sh) does: it writes one event file to the Sudocade inbox
// (<home>/inbox/<epoch-s>-<pid>-<agent>-<event>.evt, format in src/hub/contracts/inbox.ts) and
// prints {} (nothing for `permission`). It never fails the agent: nothing on stderr, and every error
// ends in exit 0. It imports only Node built-ins, so a plugin installed from the marketplace needs no
// npm install. It stops reading stdin after 1.5 s (inbox.ts REPORT_STDIN_TIMEOUT_MS). A run takes
// about 25 ms, most of it starting Node.
//
// Of the hook's JSON it keeps only what the hub reads (inbox.ts minimalHookPayload): session_id,
// cwd, tool_name (permission), notification_type and message (notify), top-level keys only. The
// prompt, the tool input and output and the assistant's last message never reach the disk. With more
// than MAX_WAITING_EVENTS events waiting (no hub has run for a long while) it writes nothing more.
//
// The rules are the same in all three writers (see the sh writer's header): skip internal sessions,
// unknown agents and events, a Claude session its mod reports, and events with no session id (the
// payload's, else CLAUDE_CODE_SESSION_ID / CODEX_THREAD_ID); permission sets the pending marker,
// tool needs and consumes it, notify leaves it, the rest clear it; ppid is CLAUDE_PID for Claude.
//
// Windows only: Codex runs this through cmd.exe (sudocade-report.cmd), so the parent is a short-lived
// cmd.exe, not the agent. On a session's start event the writer looks up the agent once (one
// PowerShell Get-CimInstance walk up the parents, at most AGENT_PID_TIMEOUT_MS) and writes it as an
// `agentpid=` header: the first codex/claude/node process above any shells and console hosts.
//
// The same file ships in plugin/libexec and plugin-codex/bin, and a test checks that they are identical.

import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';

const LIMITS = { start: 8192, prompt: 2048, tool: 2048, permission: 16384, notify: 8192, stop: 4096, error: 8192, interrupt: 4096, end: 4096 };
const TERMINAL_ENV_KEYS = [
  'TERM', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'LC_TERMINAL', '__CFBundleIdentifier', 'GHOSTTY_SURFACE_ID',
  'ITERM_SESSION_ID', 'TERM_SESSION_ID', 'KITTY_WINDOW_ID', 'KITTY_LISTEN_ON', 'KITTY_PID', 'WEZTERM_PANE',
  'WEZTERM_UNIX_SOCKET', 'ALACRITTY_WINDOW_ID', 'ALACRITTY_SOCKET', 'KONSOLE_DBUS_SERVICE', 'KONSOLE_DBUS_WINDOW',
  'KONSOLE_DBUS_SESSION', 'GNOME_TERMINAL_SCREEN', 'WINDOWID', 'WT_SESSION', 'WARP_FOCUS_URL', 'TERMINAL_EMULATOR',
  'TMUX', 'TMUX_PANE', 'SSH_CONNECTION',
  'HYPRLAND_INSTANCE_SIGNATURE', 'WAYLAND_DISPLAY', 'DISPLAY',
];
const STDIN_TIMEOUT_MS = 1500;
const MAX_WAITING_EVENTS = 1000;

/** The longest the Windows agent lookup may take (the hook itself is async, with a 5 s budget). */
export const AGENT_PID_TIMEOUT_MS = 1500;
/** How many parents the agent lookup climbs. */
export const AGENT_PID_MAX_DEPTH = 8;
/** Processes an agent runs as (liveness.ts names the same agents). */
export const AGENT_NAMES = /^(?:codex|claude|node)(?:\.exe)?$/i;
/** Shells and console hosts between a hook and its agent (liveness.ts WRAPPER_NAMES). */
export const WRAPPER_NAMES = /^(?:cmd|conhost|openconsole|powershell|pwsh|sh|dash|bash|zsh|fish|ksh|tcsh|csh)(?:\.exe)?$/i;
/**
 * The lookup script, a constant: the start pid arrives in $env:SUDOCADE_ARG_PID and is checked as an
 * integer before it reaches the WQL filter. Output: `pid<TAB>ppid<TAB>name`, one line per parent.
 */
export const AGENT_PID_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "if ($env:SUDOCADE_ARG_PID -notmatch '^[0-9]{1,10}$') { exit 0 }",
  '$id = [uint32]$env:SUDOCADE_ARG_PID',
  `for ($i = 0; $i -lt ${AGENT_PID_MAX_DEPTH}; $i++) {`,
  "  $p = Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId=' + $id) | Select-Object -First 1",
  '  if (-not $p) { break }',
  '  @($p.ProcessId, $p.ParentProcessId, $p.Name) -join "`t"',
  '  if ($p.ParentProcessId -eq $id -or $p.ParentProcessId -eq 0) { break }',
  '  $id = $p.ParentProcessId',
  '}',
].join('\n');

const env = process.env;
const platform = process.platform;
const [agent = '', event = ''] = process.argv.slice(2);

/** True for an absolute path on this platform (home.ts isAbsolutePath). */
function isAbsolute(p) {
  if (platform === 'win32') return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\');
  return p.startsWith('/');
}

/** Joins path segments with this platform's separator (home.ts joinPath). */
function join(first, ...rest) {
  const sep = platform === 'win32' ? '\\' : '/';
  let out = first.replace(/[\\/]+$/, '');
  if (out === '' && first !== '') out = first.slice(0, 1);
  for (const part of rest) {
    const p = part.replace(/^[\\/]+|[\\/]+$/g, '');
    if (p !== '') out = /[\\/]$/.test(out) ? `${out}${p}` : `${out}${sep}${p}`;
  }
  return out;
}

/** The Sudocade home (home.ts resolveSudocadeHome). */
function sudocadeHome() {
  const override = env.SUDOCADE_HOME || env.DUCKY_HOME;
  if (override !== undefined && override !== '' && isAbsolute(override)) return join(override);
  let home;
  try {
    home = homedir();
  } catch {
    home = env.HOME ?? env.USERPROFILE ?? '';
  }
  if (platform === 'darwin') return join(home, '.sudocade');
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA;
    return join(local !== undefined && isAbsolute(local) ? local : join(home, 'AppData', 'Local'), 'sudocade');
  }
  const state = env.XDG_STATE_HOME;
  return join(state !== undefined && isAbsolute(state) ? state : join(home, '.local', 'state'), 'sudocade');
}

/** Reads stdin: keeps the first `limit` bytes, drains the rest, gives up after STDIN_TIMEOUT_MS. */
function readStdin(limit) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    const chunks = [];
    let kept = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      process.stdin.removeAllListeners('data');
      process.stdin.pause();
      resolve(Buffer.concat(chunks).toString('utf8'));
    };
    const timer = setTimeout(finish, STDIN_TIMEOUT_MS);
    process.stdin.on('data', (chunk) => {
      if (kept < limit) {
        const part = chunk.subarray(0, limit - kept);
        chunks.push(part);
        kept += part.length;
      }
    });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
  });
}

/** A file-safe session id (sessions.ts isSafeSessionId), else undefined. */
function safeId(v) {
  return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(v) && !v.includes('..') ? v : undefined;
}

/** True when nothing but the body's own opening brace opens an object or array before `index`. */
function topLevelAt(body, index) {
  const before = body.slice(0, index);
  const open = before.indexOf('{');
  return open !== -1 && !/[{[]/.test(before.slice(open + 1));
}

/** A top-level string field of the hook JSON, or of a cut-short body the first complete top-level one. */
export function stringField(payload, body, key) {
  if (payload !== undefined) return typeof payload[key] === 'string' ? payload[key] : undefined;
  const m = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.){0,2048})"`).exec(body);
  if (m === null || !topLevelAt(body, m.index)) return undefined;
  try {
    const v = JSON.parse(`"${m[1]}"`);
    return typeof v === 'string' ? v : undefined;
  } catch {
    return undefined;
  }
}

/** The hook JSON as an object, or undefined for a cut-short or malformed body. */
function parseBody(body) {
  try {
    const parsed = JSON.parse(body);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** The fields the hub reads (inbox.ts minimalHookPayload), as the JSON written after `--`. */
function minimalBody(event, payload, body, sid) {
  const out = {};
  const keep = (key, ok) => {
    const v = stringField(payload, body, key);
    if (v !== undefined && v !== '' && ok(v)) out[key] = v;
  };
  if (sid !== undefined) out.session_id = sid;
  keep('cwd', (v) => v.length <= 1024);
  if (event === 'permission') keep('tool_name', (v) => v.length <= 128 && /^[A-Za-z0-9_.:@/-]+$/.test(v));
  if (event === 'notify') {
    keep('notification_type', (v) => v.length <= 64 && /^[a-z_]+$/.test(v));
    keep('message', (v) => v.length <= 512);
  }
  return JSON.stringify(out);
}

/** More events wait than a hub would ever need: none has run for a long while. */
function inboxFull(inbox) {
  try {
    let n = 0;
    for (const name of readdirSync(inbox)) if (name.endsWith('.evt') && ++n > MAX_WAITING_EVENTS) return true;
  } catch {
    return false;
  }
  return false;
}

/** Parses the lookup's `pid<TAB>ppid<TAB>name` lines. */
export function parseProcessLines(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const [pid, ppid, name] = line.split('\t');
    if (!/^\d{1,10}$/.test(pid?.trim() ?? '') || name === undefined) continue;
    out.push({ pid: Number(pid.trim()), ppid: /^\d{1,10}$/.test(ppid?.trim() ?? '') ? Number(ppid.trim()) : 0, name: name.trim() });
  }
  return out;
}

/**
 * The agent's pid above `startPid` (the hook's parent): walks up through shells and console hosts
 * (WRAPPER_NAMES) to the first process named like an agent (AGENT_NAMES). Undefined when the chain
 * ends, loops, runs past AGENT_PID_MAX_DEPTH or reaches anything else first: a guess would let a
 * reused pid stand for the session.
 *
 * @param startPid the pid to start from (the writer's parent)
 * @param lookup returns `{ pid, ppid, name }` rows for the chain above `startPid` (tests inject it)
 */
export function resolveAgentPid(startPid, lookup) {
  if (!Number.isInteger(startPid) || startPid <= 0) return undefined;
  let rows;
  try {
    rows = lookup(startPid);
  } catch {
    return undefined;
  }
  const byPid = new Map();
  for (const r of rows ?? []) if (r !== null && typeof r === 'object' && Number.isInteger(r.pid)) byPid.set(r.pid, r);
  const seen = new Set();
  let pid = startPid;
  for (let depth = 0; depth < AGENT_PID_MAX_DEPTH; depth++) {
    const row = byPid.get(pid);
    if (row === undefined || seen.has(pid)) return undefined;
    seen.add(pid);
    const name = String(row.name ?? '').replace(/^.*[\\/]/, '');
    if (AGENT_NAMES.test(name)) return pid;
    if (!WRAPPER_NAMES.test(name) || !Number.isInteger(row.ppid) || row.ppid <= 0) return undefined;
    pid = row.ppid;
  }
  return undefined;
}

/** The real lookup on Windows: one PowerShell run of AGENT_PID_SCRIPT, at most AGENT_PID_TIMEOUT_MS. */
function windowsProcessChain(startPid) {
  const root = env.SystemRoot ?? env.SYSTEMROOT;
  const exe = root !== undefined && /^[A-Za-z]:\\[^"]*$/.test(root) ? `${root.replace(/\\+$/, '')}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe` : 'powershell.exe';
  const encoded = Buffer.from(AGENT_PID_SCRIPT, 'utf16le').toString('base64');
  const r = spawnSync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
    env: { ...env, SUDOCADE_ARG_PID: String(startPid) },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: AGENT_PID_TIMEOUT_MS,
    windowsHide: true,
  });
  return r.status === 0 && typeof r.stdout === 'string' ? parseProcessLines(r.stdout) : [];
}

async function main() {
  if (event !== 'permission') {
    try {
      writeSync(1, '{}\n');
    } catch {
      // Nobody reads stdout: nothing to do.
    }
  }
  const on = (v) => v !== undefined && v !== '' && v !== '0';
  const limit = Object.hasOwn(LIMITS, event) ? LIMITS[event] : 0;
  const skip =
    on(env.SUDOCADE_INTERNAL) ||
    on(env.CLAUDE_GAME_INTERNAL) ||
    (agent !== 'claude' && agent !== 'codex') ||
    limit === 0 ||
    (agent === 'claude' && env.SUDOCADE_CLAUDE_MOD !== undefined && env.SUDOCADE_CLAUDE_MOD !== '' && env.SUDOCADE_CLAUDE_MOD === env.CLAUDE_PID);
  const body = await readStdin(skip ? 0 : limit);
  if (skip) return;

  const payload = parseBody(body);
  const sid = safeId(stringField(payload, body, 'session_id')) ?? safeId(agent === 'claude' ? env.CLAUDE_CODE_SESSION_ID : env.CODEX_THREAD_ID);
  // Without an id the hub could not key the event.
  if (sid === undefined) return;

  const home = sudocadeHome();
  const pending = join(home, 'pending');
  const mark = join(pending, `${agent}-${sid}`);
  if (event === 'permission') {
    mkdirSync(pending, { recursive: true, mode: 0o700 });
    closeSync(openSync(mark, 'w', 0o600));
  } else if (event === 'tool') {
    if (!existsSync(mark)) return;
    rmSync(mark, { force: true });
  } else if (event !== 'notify' && existsSync(mark)) {
    rmSync(mark, { force: true });
  }

  const inbox = join(home, 'inbox');
  mkdirSync(inbox, { recursive: true, mode: 0o700 });
  if (inboxFull(inbox)) return;
  const claudePid = agent === 'claude' && /^\d{1,10}$/.test(env.CLAUDE_PID ?? '') && Number(env.CLAUDE_PID) > 0 ? Number(env.CLAUDE_PID) : undefined;
  const ppid = claudePid ?? process.ppid;
  const agentPid = platform === 'win32' && event === 'start' && claudePid === undefined ? resolveAgentPid(process.ppid, windowsProcessChain) : undefined;
  const now = Date.now();
  const lines = [`agent=${agent}`, `event=${event}`, `ppid=${ppid}`, `ts=${now}`];
  if (agentPid !== undefined) lines.push(`agentpid=${agentPid}`);
  lines.push(`session=${sid}`);
  const cwd = process.cwd();
  if (!/[\r\n]/.test(cwd)) lines.push(`cwd=${cwd}`);
  for (const key of TERMINAL_ENV_KEYS) {
    const v = env[key];
    if (typeof v === 'string' && v !== '' && !/[\r\n]/.test(v)) lines.push(`${key}=${v}`);
  }
  lines.push('--', minimalBody(event, payload, body, sid));
  const name = `${Math.floor(now / 1000)}-${process.pid}-${agent}-${event}.evt`;
  const tmp = join(inbox, `.${name}.${process.pid}.0.tmp`);
  try {
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      writeSync(fd, `${lines.join('\n')}\n`);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, join(inbox, name));
  } catch {
    rmSync(tmp, { force: true });
  }
}

// Run as a hook (`node …/sudocade-report.mjs <agent> <event>`); imported (tests), it only exports.
if (/sudocade-report\.mjs$/i.test(process.argv[1] ?? '')) {
  main()
    .catch(() => undefined)
    .finally(() => process.exit(0));
}
