/**
 * The hub launcher, installed as `<home>/bin/sudocade-hub` (POSIX sh) or `<home>\bin\sudocade-hub.cmd`
 * (Windows): what a new hub window runs, and what `sudocade open` runs when the hub runs inline.
 *
 * It runs this same sudocade (`CommandHost.self`: the runtime's absolute path, its flags and the entry
 * script, so a window whose PATH lacks node still works and a dev build runs the dev build) with the
 * arguments it is given (`hub --window …`), and:
 * - starts the hub again when it exits HUB_RESTART_EXIT_CODE (75: it asked to restart, after an
 *   upgrade), at most LAUNCHER_RESTART_LIMIT.max times within LAUNCHER_RESTART_LIMIT.windowMs, then
 *   says why and stops, so a broken upgrade cannot loop forever. The restart runs the launcher *file*
 *   again, not the command this run started with: the newer client rewrites it (with its own sudocade,
 *   which for a plugin lives in a new versioned directory) before it asks the hub to restart, so the
 *   hub that comes back is the new one. sh re-executes `$0`, carrying the restart times in
 *   `SUDOCADE_HUB_RESTARTS`; cmd.exe reads a batch file from disk as it goes, so its `goto` back to the
 *   command line runs the rewritten line (and the line that runs sudocade jumps on by label, never
 *   reading on at an offset into a file that changed meanwhile);
 * - puts the terminal back when the hub died without doing it itself (POSIX: KILL and crash signals,
 *   with the engine's TEARDOWN_SEQUENCE and the user's own `stty -g`; Windows: a negative NTSTATUS
 *   exit runs `sudocade term-reset`);
 * - passes a HUP or TERM aimed at the launcher alone (`kill`, a supervisor, `sudocade open --here`
 *   handing on its own) to the hub: sh runs a trap only once a foreground command has ended, so the
 *   hub runs as a background job the launcher `wait`s for (a trap interrupts `wait`). Without job
 *   control it stays in the terminal's foreground process group, and it gets the launcher's own
 *   stdin through fd 3 (a background command's stdin would otherwise be /dev/null). A signal the
 *   terminal sends the whole group reaches the hub twice; the hub's exit is idempotent;
 * - never leaves a live hub behind: INT and QUIT from the terminal (Ctrl+C, Ctrl+\ in a moment the
 *   terminal is cooked, a classic game's hand-over) reach the hub too, which decides; TSTP (Ctrl+Z
 *   then) must not stop the launcher. All three are caught with an empty trap (a caught signal is
 *   reset to the default in the hub, an ignored one would be inherited), and a trap that cut the
 *   `wait` short is followed by another `wait` for as long as the hub is alive (`kill -0`). The
 *   launcher's exit status is always the hub's own;
 * - in a hub window (`SUDOCADE_HUB=1`, set by `hubWindowEnv`), keeps the window open after a failure
 *   until a key is pressed, so the reason can be read before the window closes;
 * - then closes that window on a Mac in Ghostty and Terminal.app, which keep a window whose command
 *   ended ("Process exited", "[Process completed]"): `closeWindowSh`. The others close it themselves;
 * - exports SUDOCADE_HOME when the home itself came from SUDOCADE_HOME, so the hub in a fresh window uses
 *   the same home (and endpoint) as the client that opened it.
 *
 * Every value is quoted for its shell: `shQuote` for sh, `quoteCmdArg` for cmd (a value cmd cannot
 * hold safely makes the generator return undefined instead). The `.cmd` never enables delayed
 * expansion and uses CRLF line endings (cmd's label search misbehaves on LF-only files).
 * `scripts/launcher/sudocade-hub.sh` and `.cmd` are the package-relative copies (`kind: 'package'`:
 * `node` from PATH or SUDOCADE_NODE, the repo's `dist/main.js` or SUDOCADE_MAIN); a test keeps them
 * identical to this generator. `sudocade term-reset --launcher` prints the `self` kind for the sudocade
 * that runs it (absolute paths, so it works from any directory). This is the only launcher
 * generator (DEC-14).
 */

import { readFile, stat } from 'node:fs/promises';
import { TEARDOWN_SEQUENCE } from '../../engine/contracts/index.js';
import { EXEC_MODE, type AtomicWriter, type SudocadePaths } from '../contracts/home.js';
import { HUB_DUPLICATE_EXIT_CODE, HUB_RESTART_EXIT_CODE, LAUNCHER_RESTART_LIMIT } from '../contracts/ipc.js';
import { cmdArgProblems, quoteCmdArg } from '../contracts/runner.js';

/** What the launcher runs. */
export type LauncherTarget =
  /** This sudocade, by absolute paths (the installed `bin/sudocade-hub`). */
  | { readonly kind: 'self'; readonly self: readonly string[]; readonly home?: string }
  /**
   * The package's own `dist/main.js`, relative to the script (`scripts/launcher/` → `../../dist`;
   * SUDOCADE_MAIN overrides it), `node` from PATH (SUDOCADE_NODE overrides it).
   */
  | { readonly kind: 'package'; readonly main?: string };

/** Where `kind: 'package'` finds the entry script, relative to the launcher (`scripts/launcher/`). */
export const PACKAGE_LAUNCHER_MAIN = '../../dist/main.js';

/** Quotes a word for `sh`. */
export function shQuote(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

const RESTART_MESSAGE = `Sudocade: the hub asked to restart more than ${LAUNCHER_RESTART_LIMIT.max} times within ${Math.round(LAUNCHER_RESTART_LIMIT.windowMs / 1000)} s; not starting it again. Run \`sudocade doctor\`.`;

/** The `printf` that writes the teardown (the sequence holds no quote, percent or backslash). */
function teardownPrintf(): string {
  if (/['%\\]/.test(TEARDOWN_SEQUENCE)) throw new Error('teardown sequence cannot be quoted for printf');
  return `printf '${TEARDOWN_SEQUENCE.replaceAll('\x1b', '\\033')}'`;
}

/** `osascript` with `lines` as its script and `arg` (a shell word) as its one argument. */
function osascriptSh(lines: readonly string[], arg: string): string {
  return `osascript ${['on run argv', ...lines, 'end run'].map((l) => `-e ${shQuote(l)}`).join(' ')} ${arg}`;
}

/**
 * The end of a hub window on a Mac. Ghostty waits for a key after a window's own command, whatever
 * `wait after command` says (seen in 1.4.0), and Terminal.app keeps the window by default.
 * - Ghostty closes the one terminal on this tty, at once and without a question.
 * - Terminal.app asks before it closes a window in which something runs, so its window is looked up
 *   now and closed just after this script ended, and only when it holds no other tab.
 * An ended window keeps the name of its tty, which macOS gives out again: `pid` and `busy` tell the
 * live one. Each app only scripts itself, so macOS asks for no permission; `is running` keeps a wrong
 * TERM_PROGRAM from starting an app. A failure leaves the window as it was.
 */
function closeWindowSh(): string[] {
  const ghostty = 'application id "com.mitchellh.ghostty"';
  const terminal = 'application id "com.apple.Terminal"';
  return [
    '# Ghostty and Terminal.app keep a window whose command ended: close the one this hub had.',
    'if [ "${SUDOCADE_HUB:-}" = 1 ] && [ "$sudocade_signal" != 129 ] && [ -t 0 ] && command -v osascript >/dev/null 2>&1; then',
    '  sudocade_tty=$(tty)',
    '  case ${TERM_PROGRAM:-} in',
    '    ghostty)',
    `      ${osascriptSh([`if ${ghostty} is running then tell ${ghostty} to close (first terminal whose tty is (item 1 of argv) and pid is not 0)`], '"$sudocade_tty"')} >/dev/null 2>&1 ;;`,
    '    Apple_Terminal)',
    `      sudocade_window=$(${osascriptSh([`if ${terminal} is not running then return`, `tell ${terminal}`, 'repeat with w in windows', 'if (count of tabs of w) is 1 and (tty of tab 1 of w) is (item 1 of argv) and (busy of tab 1 of w) then return id of w', 'end repeat', 'end tell'], '"$sudocade_tty"')} 2>/dev/null)`,
    '      if [ -n "$sudocade_window" ]; then',
    "        (trap '' HUP; sleep 0.4",
    `          ${osascriptSh([`tell ${terminal} to close (first window whose id is ((item 1 of argv) as integer)) saving no`], '"$sudocade_window"')}) </dev/null >/dev/null 2>&1 &`,
    '      fi ;;',
    '  esac',
    'fi',
  ];
}

/** The statuses after which a hub window closes without waiting for a key (not failures). */
const NO_PAUSE_STATUSES = [0, HUB_DUPLICATE_EXIT_CODE, 129, 130, 131, 143] as const;

/** The POSIX launcher. Uses only sh, printf, stty, date and read (and dirname, readlink for `package`). */
export function hubLauncherSh(target: LauncherTarget): string {
  if (target.kind === 'self' && target.self.length === 0) throw new Error('the launcher needs the command that runs sudocade');
  const slots = Array.from({ length: LAUNCHER_RESTART_LIMIT.max }, (_, i) => `sudocade_r${i + 1}`);
  const windowS = Math.round(LAUNCHER_RESTART_LIMIT.windowMs / 1000);
  const command = target.kind === 'self' ? target.self.map(shQuote).join(' ') : '"$sudocade_node" "$sudocade_main"';
  const setup =
    target.kind === 'self'
      ? target.home !== undefined
        ? [`SUDOCADE_HOME=${shQuote(target.home)}`, 'export SUDOCADE_HOME', '']
        : []
      : [
          '# Resolve symlinks (npm installs bin entries as links) to find the package directory.',
          'sudocade_self=$0',
          'while [ -h "$sudocade_self" ]; do',
          '  sudocade_link=$(readlink "$sudocade_self") || break',
          '  case $sudocade_link in',
          '    /*) sudocade_self=$sudocade_link ;;',
          '    *) sudocade_self=$(dirname -- "$sudocade_self")/$sudocade_link ;;',
          '  esac',
          'done',
          'sudocade_here=$(CDPATH= cd -- "$(dirname -- "$sudocade_self")" && pwd) || exit 1',
          `sudocade_main=\${SUDOCADE_MAIN:-"$sudocade_here"/${shQuote(target.main ?? PACKAGE_LAUNCHER_MAIN)}}`,
          'sudocade_node=${SUDOCADE_NODE:-node}',
          '',
        ];
  return [
    '#!/bin/sh',
    target.kind === 'self'
      ? '# Sudocade hub launcher (generated by src/hub/home/launcher.ts; `sudocade open` rewrites it).'
      : '# Sudocade hub launcher (generated by src/hub/home/launcher.ts; do not edit by hand).',
    '#',
    '# Runs sudocade with the given arguments (`hub --window ...`), starts the hub again when it exits',
    `# ${HUB_RESTART_EXIT_CODE} (it asked to restart; at most ${LAUNCHER_RESTART_LIMIT.max} times in ${windowS} s), and puts the terminal back`,
    '# if the hub was killed before it could (kill -9, the OOM killer).',
    ...(target.kind === 'package' ? ['# Override the runtime with SUDOCADE_NODE and the entry script with SUDOCADE_MAIN.'] : []),
    '',
    ...setup,
    "# The line settings to put back after a hard kill (the user's own, not `stty sane`).",
    'sudocade_stty=$(stty -g 2>/dev/null)',
    '',
    'sudocade_restore() {',
    `  ${teardownPrintf()}`,
    '  if [ -n "$sudocade_stty" ] && stty "$sudocade_stty" 2>/dev/null; then :; else stty sane 2>/dev/null; fi',
    '}',
    '',
    '# A HUP or TERM interrupts the `wait` below and is passed on to the hub (it may have come to this',
    '# script alone: `kill`, a supervisor, `sudocade open --here`); then no restart and no pause follow.',
    '# INT, QUIT and TSTP only come from the terminal, to the whole group: the hub got them too and',
    '# decides, and this script must neither exit nor stop under a live hub. Caught, not ignored: an',
    '# ignored signal would be ignored in the hub as well.',
    'sudocade_signal=',
    'sudocade_pass=',
    "trap 'sudocade_signal=129; sudocade_pass=HUP' HUP",
    "trap 'sudocade_signal=143; sudocade_pass=TERM' TERM",
    "trap ':' INT",
    "trap ':' QUIT",
    "trap ':' TSTP",
    '',
    '# When the last restarts happened (epoch seconds), oldest first. A restart runs this file again',
    '# (a newer sudocade may have rewritten it) and hands them over in SUDOCADE_HUB_RESTARTS.',
    ...slots.map((s) => `${s}=`),
    'for sudocade_t in ${SUDOCADE_HUB_RESTARTS:-}; do',
    "  case $sudocade_t in ''|*[!0-9]*) continue ;; esac",
    ...slots.slice(0, -1).map((s, i) => `  ${s}=$${slots[i + 1]}`),
    `  ${slots[slots.length - 1]}=$sudocade_t`,
    'done',
    'unset SUDOCADE_HUB_RESTARTS',
    'while :; do',
    '  # In the background so a trap can run while it plays; fd 3 hands it our stdin (see above).',
    '  sudocade_pid=',
    `  { ${command} "$@" 0<&3 3<&- & sudocade_pid=$!; } 3<&0`,
    '  if [ -z "$sudocade_pid" ]; then',
    '    # No stdin to hand on (fd 0 closed): run it in the foreground.',
    `    ${command} "$@"`,
    '    status=$?',
    '  else',
    '    # A trap that ran (or cut the wait short) left a signal to pass on; then wait for the hub to end,',
    '    # again after every trap, until it is gone: the status is the hub\'s own.',
    '    while :; do',
    '      if [ -n "$sudocade_pass" ]; then',
    '        kill -s "$sudocade_pass" "$sudocade_pid" 2>/dev/null',
    '        sudocade_pass=',
    '      fi',
    '      wait "$sudocade_pid"',
    '      status=$?',
    '      if [ -n "$sudocade_pass" ]; then continue; fi',
    '      if kill -0 "$sudocade_pid" 2>/dev/null; then continue; fi',
    '      break',
    '    done',
    '  fi',
    '  case $status in',
    '    # HUP, INT, QUIT, TERM: the hub caught them, restored, and exited 128+n.',
    '    129|130|131|143) ;;',
    '    # Any other signal (KILL, SEGV, ABRT, BUS, ...) ran nothing in the hub.',
    '    *) if [ "$status" -gt 128 ]; then sudocade_restore; fi ;;',
    '  esac',
    `  if [ "$status" -ne ${HUB_RESTART_EXIT_CODE} ] || [ -n "$sudocade_signal" ]; then break; fi`,
    '  sudocade_now=$(date +%s 2>/dev/null)',
    "  case $sudocade_now in ''|*[!0-9]*) sudocade_now=0 ;; esac",
    `  if [ -n "$${slots[0]}" ] && [ $((sudocade_now - ${slots[0]})) -lt ${windowS} ]; then`,
    `    printf '%s\\n' ${shQuote(RESTART_MESSAGE)} >&2`,
    '    break',
    '  fi',
    ...slots.slice(0, -1).map((s, i) => `  ${s}=$${slots[i + 1]}`),
    `  ${slots[slots.length - 1]}=$sudocade_now`,
    '  # Run the launcher file again, not the command parsed above: after an upgrade it names the new',
    '  # sudocade (the old one may be gone with its versioned directory).',
    '  if [ -f "$0" ] && [ -r "$0" ]; then',
    `    SUDOCADE_HUB_RESTARTS="${slots.map((s) => `$${s}`).join(' ')}"`,
    '    export SUDOCADE_HUB_RESTARTS',
    '    exec /bin/sh "$0" "$@"',
    '  fi',
    'done',
    '# A hub window closes with its command: on a failure, keep it until Enter so the reason shows.',
    'if [ "${SUDOCADE_HUB:-}" = 1 ] && [ -z "$sudocade_signal" ] && [ -t 0 ]; then',
    '  case $status in',
    `    ${NO_PAUSE_STATUSES.join('|')}) ;;`,
    '    *) printf \'\\n%s\' "Sudocade stopped (status $status). Press Enter to close this window." >&2; read -r sudocade_line ;;',
    '  esac',
    'fi',
    ...closeWindowSh(),
    'exit "$status"',
    '',
  ].join('\n');
}

/**
 * The Windows launcher (a `.cmd`, CRLF). Undefined when a path cannot be quoted for cmd.exe
 * (`quoteCmdArg`: a double quote or a line break).
 */
export function hubLauncherCmd(target: LauncherTarget): string | undefined {
  let setup: string[];
  let command: string;
  if (target.kind === 'self') {
    if (target.self.length === 0) return undefined;
    const quoted = target.self.map(quoteCmdArg);
    if (quoted.some((q) => q === undefined)) return undefined;
    command = quoted.join(' ');
    const home = target.home === undefined ? undefined : quoteCmdArg(`SUDOCADE_HOME=${target.home}`);
    if (target.home !== undefined && home === undefined) return undefined;
    setup = home !== undefined ? [`set ${home}`] : [];
  } else {
    const main = quoteCmdArg(`sudocade_main=%~dp0${(target.main ?? PACKAGE_LAUNCHER_MAIN).replace(/\//g, '\\')}`);
    if (main === undefined) return undefined;
    // %~dp0 must stay an expansion: undo quoteCmdArg's doubling for it alone.
    setup = [
      `set ${main.replace('%%~dp0', '%~dp0')}`,
      'if defined SUDOCADE_MAIN set "sudocade_main=%SUDOCADE_MAIN%"',
      'set "sudocade_node=node"',
      'if defined SUDOCADE_NODE set "sudocade_node=%SUDOCADE_NODE%"',
    ];
    command = '"%sudocade_node%" "%sudocade_main%"';
  }
  const slots = Array.from({ length: LAUNCHER_RESTART_LIMIT.max }, (_, i) => `sudocade_r${i + 1}`);
  const windowS = Math.round(LAUNCHER_RESTART_LIMIT.windowMs / 1000);
  const lines = [
    '@echo off',
    'rem Sudocade hub launcher (generated by src/hub/home/launcher.ts; do not edit by hand).',
    'rem',
    'rem Runs sudocade with the given arguments (`hub --window ...`), starts the hub again when it exits',
    `rem ${HUB_RESTART_EXIT_CODE} (it asked to restart; at most ${LAUNCHER_RESTART_LIMIT.max} times in ${windowS} s), and runs \`sudocade term-reset\``,
    'rem when the hub crashed before it could put the console back.',
    'setlocal EnableExtensions DisableDelayedExpansion',
    ...setup,
    ...slots.map((s) => `set "${s}="`),
    'rem The restart below jumps back here by label: cmd.exe reads this file as it goes, so after an',
    'rem upgrade rewrote it, the rewritten line (the new sudocade) runs. The jump on the same line keeps',
    'rem cmd.exe from reading on at an offset into a file that changed while the hub ran.',
    ':sudocade_run',
    `${command} %* & goto sudocade_after`,
    ':sudocade_after',
    'set "sudocade_status=%ERRORLEVEL%"',
    `if not "%sudocade_status%"=="${HUB_RESTART_EXIT_CODE}" goto sudocade_done`,
    'call :sudocade_now',
    `if not defined ${slots[0]} goto sudocade_again`,
    `set /a sudocade_age=sudocade_now-${slots[0]}`,
    'if %sudocade_age% LSS 0 set /a sudocade_age+=86400',
    `if %sudocade_age% GEQ ${windowS} goto sudocade_again`,
    `echo ${RESTART_MESSAGE} 1>&2`,
    'goto sudocade_done',
    ':sudocade_again',
    ...slots.slice(0, -1).map((s, i) => `set "${s}=%${slots[i + 1]}%"`),
    `set "${slots[slots.length - 1]}=%sudocade_now%"`,
    'goto sudocade_run',
    ':sudocade_done',
    'rem A negative status is an NTSTATUS crash: nothing ran in the hub to restore the console.',
    `if %sudocade_status% LSS 0 ${command} term-reset`,
    'rem A hub window closes with its command: on a failure, keep it until a key so the reason shows.',
    `if "%SUDOCADE_HUB%"=="1" ${NO_PAUSE_STATUSES.map((n) => `if not "%sudocade_status%"=="${n}"`).join(' ')} (`,
    '  echo.',
    '  echo Sudocade stopped ^(status %sudocade_status%^). Press any key to close this window.',
    '  pause >nul',
    ')',
    'rem Windows Terminal keeps a tab whose command failed. The reason was shown above: let it close.',
    'if defined SUDOCADE_WT_WINDOW exit /b 0',
    'exit /b %sudocade_status%',
    '',
    'rem Seconds since midnight from the clock (spaces padded to zeros; : . and , all separate).',
    ':sudocade_now',
    'for /f "tokens=1-3 delims=:.," %%a in ("%TIME: =0%") do set /a "sudocade_now=(1%%a-100)*3600+(1%%b-100)*60+(1%%c-100)"',
    'exit /b 0',
    '',
  ];
  return lines.join('\r\n');
}

/** The launcher text for `platform`, or undefined when it cannot be written safely. */
export function launcherScriptFor(platform: string, target: LauncherTarget): string | undefined {
  if (target.kind === 'self' && target.self.length === 0) return undefined;
  return platform === 'win32' ? hubLauncherCmd(target) : hubLauncherSh(target);
}

/** The outcome of `installLauncher`. */
export type LauncherInstall = { readonly ok: true; readonly path: string; readonly changed: boolean } | { readonly ok: false; readonly reason: string };

/**
 * Writes `paths.launcher` (mode 0700, atomically) unless it already holds exactly this text. `bin/`
 * must exist (ensureHome). Never throws.
 */
export async function installLauncher(paths: SudocadePaths, platform: string, target: Extract<LauncherTarget, { kind: 'self' }>, writer: AtomicWriter): Promise<LauncherInstall> {
  const text = launcherScriptFor(platform, target);
  if (text === undefined) return { ok: false, reason: target.self.length === 0 ? 'unknown command' : 'path cannot be quoted for cmd.exe' };
  try {
    const [current, st] = await Promise.all([readFile(paths.launcher, 'utf8').catch(() => undefined), stat(paths.launcher).catch(() => undefined)]);
    const modeOk = platform === 'win32' || (st !== undefined && (st.mode & 0o777) === EXEC_MODE);
    if (current === text && modeOk) return { ok: true, path: paths.launcher, changed: false };
    await writer.writeFile(paths.launcher, text, { mode: EXEC_MODE });
    return { ok: true, path: paths.launcher, changed: true };
  } catch (error) {
    const code = error !== null && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : 'error';
    return { ok: false, reason: `cannot write the launcher (${code})` };
  }
}

/**
 * The argv that runs the installed launcher with `args`. POSIX: the script itself (it is 0700 with a
 * shebang). Windows: `cmd.exe /d /c <launcher.cmd> …` (a batch file is never a program on its own,
 * runner.ts), or undefined when a value is not safe on a cmd.exe line (`cmdArgProblems`): then run
 * sudocade directly instead.
 */
export function launcherArgv(paths: SudocadePaths, platform: string, args: readonly string[], env: Readonly<Record<string, string | undefined>> = {}): string[] | undefined {
  if (platform !== 'win32') return [paths.launcher, ...args];
  if ([paths.launcher, ...args].some((a) => cmdArgProblems(a) !== undefined)) return undefined;
  const comspec = env.ComSpec ?? env.COMSPEC;
  const cmd = comspec !== undefined && /^[A-Za-z]:\\/.test(comspec) && cmdArgProblems(comspec) === undefined ? comspec : 'cmd.exe';
  return [cmd, '/d', '/c', paths.launcher, ...args];
}
