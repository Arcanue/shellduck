/**
 * SUDOCADE_HOME: where every Sudocade file lives, and the rules for writing there (synthesis §3.2,
 * research 07 §7.1, DECISIONS.md O6 and the engineering rules).
 *
 * | Platform | Default home                                   | Hub endpoint                                   |
 * |----------|------------------------------------------------|------------------------------------------------|
 * | macOS    | `~/.sudocade`                                     | `<home>/run/hub.sock` (≤ 103 bytes)            |
 * | Linux    | `${XDG_STATE_HOME:-~/.local/state}/sudocade`      | `$XDG_RUNTIME_DIR/sudocade/hub.sock` (≤ 107 bytes)|
 * | Windows  | `%LOCALAPPDATA%\sudocade`                         | `\\.\pipe\sudocade-<hash>`                  |
 *
 * `SUDOCADE_HOME` (absolute) overrides the home everywhere, and then the endpoint always lives under
 * `<home>/run`, so a test with a temporary home can never reach the owner's real hub. Every
 * directory is created with mode 0700 and every file with 0600: the hub token in `run/hub.json` is
 * the only authentication the socket has (Node exposes no peer credentials).
 *
 * Pure: no I/O. The home builder (`src/hub/home`) implements the directory creation, the atomic
 * writer, the launch lock and log rotation described here.
 */

import { hash32 } from '../../engine/contracts/index.js';
import { cleanUntrustedText } from './text.js';

/** Environment variable that moves the whole tree (tests, portable installs). Must be absolute. */
export const SUDOCADE_HOME_ENV = 'SUDOCADE_HOME';
/**
 * The same variable under the name this app had until 2027 (DECISIONS D7). It still counts when
 * SUDOCADE_HOME is not set, so files kept in a folder of the player's own choice are found.
 */
export const OLD_HOME_ENV = 'DUCKY_HOME';

/** Directory mode for every Sudocade directory. */
export const DIR_MODE = 0o700;
/** File mode for every Sudocade file (state, tokens, logs). */
export const FILE_MODE = 0o600;
/** Mode of the launcher script in `bin/`. */
export const EXEC_MODE = 0o700;

/** `sun_path` limits in bytes, without the terminating NUL (research 07 §7.1; claim 29 in the synthesis). */
export const SOCKET_PATH_MAX_BYTES: Readonly<Record<'darwin' | 'linux' | 'default', number>> = Object.freeze({
  darwin: 103,
  linux: 107,
  default: 103,
});

/** What resolving the home needs from the process (all injected, so tests never see the real one). */
export interface HomeEnv {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** `process.platform`. */
  readonly platform: string;
  /** `os.homedir()`. */
  readonly homedir: string;
  /** `process.getuid?.()`; used for the short-socket fallback directory. */
  readonly uid?: number;
  /** `os.userInfo().username`; part of the Windows pipe name. */
  readonly username?: string;
}

/** Where the home came from. */
export type HomeSource = 'env' | 'default';

/** The resolved home directory. */
export interface ResolvedHome {
  readonly path: string;
  readonly source: HomeSource;
  /** Set when `SUDOCADE_HOME` was present but ignored (relative or empty), as one readable line. */
  readonly warning?: string;
}

/** The hub's IPC endpoint. Binding it is the singleton lock (synthesis §1 row 5). */
export type HubEndpoint =
  /** A Unix domain socket in a 0700 directory. `fallback` means the preferred path was too long. */
  | { readonly kind: 'unix'; readonly path: string; readonly dir: string; readonly fallback: boolean }
  /** A Windows named pipe (it vanishes with its owner, so it can never be stale). */
  | { readonly kind: 'pipe'; readonly path: string };

/** Every path under the home. Directories end without a separator. */
export interface SudocadePaths {
  readonly home: string;
  readonly homeSource: HomeSource;
  /** Runtime files: the socket (macOS), `hub.json`, the launch lock. */
  readonly run: string;
  readonly endpoint: HubEndpoint;
  /** `run/hub.json`: pid, version, protocol, token, the hub's own terminal (ipc.ts `HubInfo`). */
  readonly hubInfo: string;
  /** `run/launch-hub.lock`: taken by `sudocade open` while it opens a window (LaunchClaim). */
  readonly launchLock: string;
  /** `run/raise/`: raise requests the hub leaves for an agent's own integration (raise.ts). */
  readonly raise: string;
  /** `run/screen`: the size of the screen the hub last ran on, for the next window (Windows). */
  readonly screen: string;
  /** `sessions/<agent>-<id>.json`: one SessionRecord per agent session. */
  readonly sessions: string;
  /** `inbox/*.evt`: hook events (Codex, and Claude's fallback hooks). Hooks append; the hub consumes. */
  readonly inbox: string;
  /** `pending/`: permission markers the sh hook shim checks before starting Node on PostToolUse. */
  readonly pending: string;
  /** `store/{profile,duck,stats,achievements}.json`: hub-written, versioned. */
  readonly store: string;
  /** `saves/<game>.json`: Continue-shelf snapshots. */
  readonly saves: string;
  /** `identity/`: the LAN Ed25519 key (Phase 3). */
  readonly identity: string;
  /** `friends.json`: pinned LAN friend keys (Phase 3). */
  readonly friends: string;
  /** `config.json`: settings (settings.ts, `HubSettings`). */
  readonly config: string;
  /** `terminals.json`: the per-terminal capability cache. */
  readonly terminals: string;
  /** `ai/`: the empty working directory for opponent calls. */
  readonly ai: string;
  /** `bin/`: the launcher script. */
  readonly bin: string;
  /** `bin/sudocade-hub` (POSIX sh) or `bin/sudocade-hub.cmd` (Windows): what a new hub window runs. */
  readonly launcher: string;
  /** `log/`: rotating logs, never holding tokens or hook payloads (LOG_POLICY). */
  readonly log: string;
  /** `log/hub.log`. */
  readonly hubLog: string;
}

/** Directories the home builder creates (mode DIR_MODE) before anything is written. */
export const HOME_DIRS: readonly (keyof SudocadePaths)[] = Object.freeze([
  'home',
  'run',
  'raise',
  'sessions',
  'inbox',
  'pending',
  'store',
  'saves',
  'identity',
  'ai',
  'bin',
  'log',
] as const);

/** Path separator for a platform. */
export function pathSep(platform: string): '/' | '\\' {
  return platform === 'win32' ? '\\' : '/';
}

/** True for an absolute path on `platform` (`/x`, `C:\x`, `\\server\x`). */
export function isAbsolutePath(path: string, platform: string): boolean {
  if (platform === 'win32') return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');
  return path.startsWith('/');
}

/**
 * Joins path segments with the platform separator, dropping empty segments and doubled separators.
 * The first segment keeps its leading separator (`/`, `\\` for UNC).
 */
export function joinPath(platform: string, first: string, ...rest: readonly string[]): string {
  const sep = pathSep(platform);
  const trimmed = first.replace(/[\\/]+$/, '');
  // A bare root ("/") keeps its separator; anything else loses trailing ones.
  let out = trimmed === '' && first !== '' ? first.slice(0, 1) : trimmed;
  for (const part of rest) {
    const p = part.replace(/^[\\/]+/, '').replace(/[\\/]+$/, '');
    if (p === '') continue;
    out = out === '' ? p : /[\\/]$/.test(out) ? `${out}${p}` : `${out}${sep}${p}`;
  }
  return out;
}

/** The directory part of a path (everything before the last separator). */
export function dirnameOf(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return i <= 0 ? (i === 0 ? path.slice(0, 1) : '.') : path.slice(0, i);
}

/** The last path segment. */
export function basenameOf(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const i = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return trimmed.slice(i + 1);
}

/** UTF-8 byte length of a string (socket path limits count bytes, not characters). */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** Eight lowercase hex digits of hash32 (names derived from paths and users; not secret). */
export function hex8(text: string): string {
  return hash32(text).toString(16).padStart(8, '0');
}

/**
 * Resolves the home directory: `SUDOCADE_HOME` when absolute, else the platform default. A relative or
 * empty `SUDOCADE_HOME` (a script's unset variable) is ignored with a `warning` the commands print.
 * The old DUCKY_HOME stands in for a SUDOCADE_HOME that is not set or empty.
 */
export function resolveSudocadeHome(h: HomeEnv): ResolvedHome {
  const name = (h.env[SUDOCADE_HOME_ENV] ?? '') === '' && h.env[OLD_HOME_ENV] !== undefined ? OLD_HOME_ENV : SUDOCADE_HOME_ENV;
  const override = h.env[name];
  let warning: string | undefined;
  if (override !== undefined) {
    if (override !== '' && isAbsolutePath(override, h.platform)) return { path: joinPath(h.platform, override), source: 'env' };
    warning = override === '' ? `${name} is set but empty; using the default home` : `${name} must be an absolute path; ignoring "${override}"`;
  }
  const path = defaultHome(h, 'sudocade');
  return warning === undefined ? { path, source: 'default' } : { path, source: 'default', warning };
}

/** Where the default home was under the old name: read once, to bring a player's files (home/import-old.ts). */
export function oldDefaultHome(h: HomeEnv): string {
  return defaultHome(h, 'ducky');
}

function defaultHome(h: HomeEnv, name: string): string {
  const p = h.platform;
  if (p === 'darwin') return joinPath(p, h.homedir, `.${name}`);
  if (p === 'win32') {
    const local = h.env.LOCALAPPDATA;
    const base = local !== undefined && isAbsolutePath(local, p) ? local : joinPath(p, h.homedir, 'AppData', 'Local');
    return joinPath(p, base, name);
  }
  // Linux and every other Unix: XDG state (the spec says relative values must be ignored).
  const state = h.env.XDG_STATE_HOME;
  const base = state !== undefined && isAbsolutePath(state, p) ? state : joinPath(p, h.homedir, '.local', 'state');
  return joinPath(p, base, name);
}

/** The socket length limit for `platform`. */
export function socketPathLimit(platform: string): number {
  return platform === 'darwin' ? SOCKET_PATH_MAX_BYTES.darwin : platform === 'linux' ? SOCKET_PATH_MAX_BYTES.linux : SOCKET_PATH_MAX_BYTES.default;
}

/**
 * The hub endpoint for a home.
 * - Windows: a named pipe whose name hashes the user and the home, so a test home gets its own pipe.
 * - Linux with the default home: `$XDG_RUNTIME_DIR/sudocade/hub.sock` (tmpfs, cleared at logout).
 * - Otherwise: `<home>/run/hub.sock`.
 * - When that path is over the `sun_path` limit: `/tmp/sudocade-<uid>/<hash of home>.sock`. `/tmp`, not
 *   `$TMPDIR`, because sandboxes rewrite `$TMPDIR` and the hook writers and the hub must agree. The
 *   hub creates that directory 0700 and both sides refuse it unless it is owned by the user and not
 *   group- or world-accessible (`privateDirProblems` on an `lstat`, which also refuses a symlink).
 *
 * Security: on Unix the socket's directory (0700, checked as above) keeps other users out, and the
 * hub also chmods the socket 0600 after binding. A Windows pipe name is global and predictable, so
 * another user could create it first: libuv binds with FILE_FLAG_FIRST_PIPE_INSTANCE (the hub then
 * fails to bind and says so instead of sharing the name), and the token in `run/hub.json` (inside the
 * per-user `%LOCALAPPDATA%`) is fresh for every hub start, so a squatter that receives a client's
 * request learns only a dead hub's token. Either way the token is what authenticates a client.
 */
export function hubEndpoint(h: HomeEnv, home: ResolvedHome): HubEndpoint {
  const p = h.platform;
  if (p === 'win32') {
    const who = (h.username ?? h.env.USERNAME ?? 'user').toLowerCase();
    return { kind: 'pipe', path: `\\\\.\\pipe\\sudocade-${hex8(`${who}|${home.path.toLowerCase()}`)}` };
  }
  const runtime = h.env.XDG_RUNTIME_DIR;
  const dir =
    p === 'linux' && home.source === 'default' && runtime !== undefined && isAbsolutePath(runtime, p) ? joinPath(p, runtime, 'sudocade') : joinPath(p, home.path, 'run');
  const path = joinPath(p, dir, 'hub.sock');
  if (utf8Length(path) <= socketPathLimit(p)) return { kind: 'unix', path, dir, fallback: false };
  const shortDir = `/tmp/sudocade-${h.uid ?? hex8(h.homedir)}`;
  return { kind: 'unix', path: `${shortDir}/${hex8(home.path)}.sock`, dir: shortDir, fallback: true };
}

/** Every Sudocade path for this process. */
export function sudocadePaths(h: HomeEnv): SudocadePaths {
  const resolved = resolveSudocadeHome(h);
  const p = h.platform;
  const home = resolved.path;
  const at = (...parts: string[]): string => joinPath(p, home, ...parts);
  return Object.freeze({
    home,
    homeSource: resolved.source,
    run: at('run'),
    endpoint: hubEndpoint(h, resolved),
    hubInfo: at('run', 'hub.json'),
    launchLock: at('run', 'launch-hub.lock'),
    raise: at('run', 'raise'),
    screen: at('run', 'screen'),
    sessions: at('sessions'),
    inbox: at('inbox'),
    pending: at('pending'),
    store: at('store'),
    saves: at('saves'),
    identity: at('identity'),
    friends: at('friends.json'),
    config: at('config.json'),
    terminals: at('terminals.json'),
    ai: at('ai'),
    bin: at('bin'),
    launcher: at('bin', p === 'win32' ? 'sudocade-hub.cmd' : 'sudocade-hub'),
    log: at('log'),
    hubLog: at('log', 'hub.log'),
  });
}

/**
 * The home resolution in POSIX sh, for hook shims and launchers that cannot run Node. It sets
 * `sudocade_home` exactly as `resolveSudocadeHome` would on macOS, Linux and other Unixes (an absolute
 * SUDOCADE_HOME or the old DUCKY_HOME, else `~/.sudocade` on Darwin, else XDG state; relative values ignored; trailing slashes
 * dropped). Hook writers paste it verbatim (or source a file holding it) instead of writing their
 * own, and test it against `resolveSudocadeHome`. One `uname` call (~1 ms); no other process.
 */
export const SUDOCADE_HOME_SH = [
  'case "${SUDOCADE_HOME:-${DUCKY_HOME:-}}" in',
  '  /*) sudocade_home=${SUDOCADE_HOME:-$DUCKY_HOME} ;;',
  '  *) case "$(uname -s)" in',
  '       Darwin) sudocade_home=${HOME%/}/.sudocade ;;',
  '       *) case "${XDG_STATE_HOME:-}" in /*) sudocade_home=$XDG_STATE_HOME ;; *) sudocade_home=${HOME%/}/.local/state ;; esac',
  '          while [ "${sudocade_home%/}" != "$sudocade_home" ] && [ "$sudocade_home" != / ]; do sudocade_home=${sudocade_home%/}; done',
  '          sudocade_home=${sudocade_home%/}/sudocade ;;',
  '     esac ;;',
  'esac',
  'while [ "${sudocade_home%/}" != "$sudocade_home" ] && [ "$sudocade_home" != / ]; do sudocade_home=${sudocade_home%/}; done',
].join('\n');

/** What `lstat` says about a directory that must be private (fields of `fs.Stats`). */
export interface PrivateDirStat {
  /** Owner uid (undefined on Windows). */
  readonly uid?: number;
  /** `st_mode` (permission bits are checked on Unix only). */
  readonly mode: number;
  readonly isDirectory: boolean;
  readonly isSymbolicLink: boolean;
}

/**
 * Problems with a directory that must belong to this user alone: the home, `run/`, the Linux
 * `$XDG_RUNTIME_DIR/sudocade` and above all the `/tmp/sudocade-<uid>` socket fallback, which another user
 * could create first. Check it with `lstat` before binding or connecting; any problem means "do not
 * use it" (the client reports `denied`). Empty when fine. On Windows only the kind is checked
 * (`%LOCALAPPDATA%` is already per-user by ACL).
 */
export function privateDirProblems(stat: PrivateDirStat, uid: number | undefined, platform: string): string[] {
  const problems: string[] = [];
  if (stat.isSymbolicLink) problems.push('is a symbolic link');
  else if (!stat.isDirectory) problems.push('is not a directory');
  if (platform !== 'win32') {
    if (uid !== undefined && stat.uid !== undefined && stat.uid !== uid) problems.push(`is owned by uid ${stat.uid}, not ${uid}`);
    if ((stat.mode & 0o077) !== 0) problems.push(`is accessible to others (mode ${(stat.mode & 0o777).toString(8)})`);
  }
  return problems;
}

// ─── Atomic writes ───────────────────────────────────────────────────────────────────────────────

/**
 * Every persistent file carries its schema version (DECISIONS.md: "every file is versioned"); readers
 * migrate step by step and refuse versions newer than they know.
 */
export interface VersionedFile {
  readonly v: number;
}

/** Options for an atomic write. */
export interface AtomicWriteOptions {
  /** File mode (default FILE_MODE). */
  readonly mode?: number;
  /** fsync the file before the rename (default true; hooks may skip it to stay in milliseconds). */
  readonly fsync?: boolean;
}

/**
 * The atomic writer (implemented in `src/hub/home`). The contract every writer of Sudocade state keeps,
 * the sh hook included:
 * 1. Write the whole content to `atomicTempPath(target, pid, nonce)`, a dot file **in the same
 *    directory** (rename is atomic only within one filesystem), created with O_EXCL and `mode`.
 * 2. fsync it (unless `fsync: false`), close it, then `rename` it over the target.
 * 3. On any error, unlink the temp file and rethrow (hooks swallow instead).
 * Readers therefore see the old file or the new one, never a torn one. The hub deletes leftover temp
 * files older than a minute (TEMP_FILE_PATTERN) when it starts.
 */
export interface AtomicWriter {
  writeFile(target: string, data: string | Uint8Array, options?: AtomicWriteOptions): Promise<void>;
  /** `JSON.stringify(value)` plus a newline, written as above. */
  writeJson(target: string, value: VersionedFile, options?: AtomicWriteOptions): Promise<void>;
}

/** Matches the temp files `atomicTempPath` makes (for cleanup). */
export const TEMP_FILE_PATTERN = /^\..+\.\d+\.[a-z0-9]{1,16}\.tmp$/;

/** The temp file for an atomic write of `target`: `<dir>/.<name>.<pid>.<nonce>.tmp`. */
export function atomicTempPath(target: string, pid: number, nonce: string): string {
  const dir = dirnameOf(target);
  const sep = target.includes('\\') && !target.includes('/') ? '\\' : '/';
  const safeNonce = nonce.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16) || '0';
  return `${dir}${sep}.${basenameOf(target)}.${Math.max(0, Math.floor(pid))}.${safeNonce}.tmp`;
}

// ─── Launch lock ─────────────────────────────────────────────────────────────────────────────────

/** How long a launch claim protects a window that is still opening (research 07 §6.1). */
export const LAUNCH_CLAIM_GRACE_MS = 15_000;
/** The same on Windows, where a busy machine can take 15 s to start a hub: longer than `sudocade open` waits there. */
export const WIN_LAUNCH_CLAIM_GRACE_MS = 30_000;

/**
 * The content of `run/launch-hub.lock`, created with O_EXCL by the `sudocade open` that won the right to
 * open a window. Anyone who finds a claim younger than the grace period waits for the socket instead
 * of opening a second window; an older claim (or one whose pid is gone) is stale and may be replaced.
 * The hub removes the claim once its socket is bound.
 */
export interface LaunchClaim extends VersionedFile {
  readonly v: 1;
  readonly pid: number;
  /** Epoch ms when the claim was taken. */
  readonly at: number;
  readonly scope: 'hub';
}

/** True when a claim no longer protects anything. */
export function isClaimStale(claim: LaunchClaim, now: number, graceMs: number = LAUNCH_CLAIM_GRACE_MS, pidAlive?: boolean): boolean {
  return pidAlive === false || now - claim.at >= graceMs || claim.at > now + 60_000;
}

// ─── Logs ────────────────────────────────────────────────────────────────────────────────────────

/** Log rotation: `hub.log` rolls to `hub.log.1` … `hub.log.<keep>` past `maxBytes`. */
export const LOG_POLICY = Object.freeze({
  maxBytes: 1024 * 1024,
  keep: 3,
  /** Longer lines are cut (with a `…` marker) so one bad payload cannot flood the log. */
  maxLineBytes: 4096,
});

/** The renames that rotate `base`, oldest first (`.2 → .3`, `.1 → .2`, `base → .1`); `.keep` is overwritten. */
export function rotationPlan(base: string, keep: number = LOG_POLICY.keep): readonly { readonly from: string; readonly to: string }[] {
  const plan: { from: string; to: string }[] = [];
  for (let i = Math.max(0, Math.floor(keep)) - 1; i >= 1; i--) plan.push({ from: `${base}.${i}`, to: `${base}.${i + 1}` });
  if (keep >= 1) plan.push({ from: base, to: `${base}.1` });
  return plan;
}

/** Keys whose values never reach a log, a status line or `--json` output (case-insensitive). */
export const SECRET_KEY_PATTERN = /(token|secret|password|passwd|apikey|api_key|auth|cookie|credential|private)/i;

/**
 * Secret-looking values inside free text (the hub token, API keys, bearer tokens, JWTs, URL secrets).
 * URL userinfo (`scheme://user:password@`) loses its password; a `key=value` pair (query string, env
 * dump, error text) loses its value when the key matches SECRET_KEY_PATTERN or is one of key, sig,
 * signature (`api_key=`, `access_token=`, `client_secret=`, `token=`).
 */
const SECRET_VALUE_PATTERNS: readonly (readonly [RegExp, string])[] = Object.freeze([
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/?#@]*):[^\s/?#@]+@/gi, '$1:[redacted]@'],
  // An Authorization header: the scheme marks a credential whatever its length (`Authorization:
  // Bearer xyz`). Before the key=value rule, which would take the scheme word for the value and
  // leave the credential (`authorization=Basic dXNlcjpwdw==`).
  [/\b((?:proxy-)?authorization\s*[:=]\s*(?:Bearer|Basic|Token|Digest)\s+)(?!\[redacted\])[^&\s,;'"]+/gi, '$1[redacted]'],
  [new RegExp(`\\b((?:[A-Za-z0-9_.-]*${SECRET_KEY_PATTERN.source}[A-Za-z0-9_.-]*|(?:[A-Za-z0-9_.-]*[_.-])?(?:key|sig|signature))=)(?!\\[redacted\\])[^&\\s;,'"]+`, 'gi'), '$1[redacted]'],
  [/\b[0-9a-f]{64}\b/gi, '[token]'],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, '[key]'],
  [/\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{20,}/g, '[key]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[key]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[key]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[jwt]'],
  // In running text only a long value counts, so 'the basic idea' and 'bearer of news' stay as written.
  [/\b(Bearer|Basic)\s+(?!\[redacted\])[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
] as const);

/** `text` with secret-looking values replaced (see SECRET_VALUE_PATTERNS). */
export function redactText(text: string): string {
  let out = text;
  for (const [re, by] of SECRET_VALUE_PATTERNS) out = out.replace(re, by);
  return out;
}

/**
 * A copy of `value` safe to log: secret-looking keys become `"[redacted]"`, secret-looking values in
 * strings are masked (`redactText`), strings are stripped of control characters and capped, depth and
 * breadth are bounded. Never throws.
 */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[deep]';
  if (typeof value === 'string') return cleanLogText(redactText(value), 512);
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  let n = 0;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (n++ >= 50) break;
    out[k] = SECRET_KEY_PATTERN.test(k) ? '[redacted]' : redact(v, depth + 1);
  }
  return out;
}

/**
 * One log line's text: control characters become spaces, bidi overrides and invisible characters go
 * (text.ts), the result is cut to `max` code points. Loggers also run `redactText` on free text.
 */
export function cleanLogText(text: string, max: number = LOG_POLICY.maxLineBytes): string {
  return cleanUntrustedText(text, max);
}
