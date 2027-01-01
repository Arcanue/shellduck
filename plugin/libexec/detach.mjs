#!/usr/bin/env node
// Starts a program that outlives whoever started this script, then exits at once:
//
//   node detach.mjs <result-file | -> <program> [args...]
//
// The Claude mod runs `sudocade open` through this script. A child of the mod's `$.process.spawn`
// dies with the module, and `$.process.run` waits for every process holding its pipes. Here the
// program starts in its own process group (a new console on Windows), with stdin and stderr
// ignored and stdout going to <result-file> (created new, mode 0600) or nowhere for `-`. The
// script prints one JSON line and exits:
//   exit 0   {"ok":true,"pid":123}         the program started
//   exit 127 {"ok":false,"error":"not-found"}
//   exit 1   {"ok":false,"error":"<code>"} it could not start, or the result file exists
//   exit 2   {"ok":false,"error":"usage"}
//
// Windows: a bare program name that is not an .exe (`sudocade`, an npm .cmd shim) cannot start
// without a shell, so after ENOENT it is retried once as `cmd.exe /d /s /c <program> <args...>`,
// but only when PATH has it (cmd.exe itself always starts, so a missing program would look started)
// and every argument is safe on a cmd.exe line (no quotes, line breaks, %, !, & | < > ^).
// Only Node built-ins are used.

import { spawn } from 'node:child_process';
import { closeSync, openSync, statSync } from 'node:fs';
import { join } from 'node:path';

const [out, program, ...args] = process.argv.slice(2);

function finish(code, result) {
  process.stdout.write(`${JSON.stringify(result)}\n`, () => process.exit(code));
}

/** Why `arg` cannot go on a cmd.exe line safely (src/hub/contracts/runner.ts cmdArgProblems). */
function cmdUnsafe(arg) {
  return /["\r\n%!&|<>^]/.test(arg);
}

/** Whether PATH holds `program` with one of PATHEXT's extensions (Windows only). */
function onPath(program) {
  const exts = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter((e) => e !== '');
  const names = [...(/\.[^.]+$/.test(program) ? [program] : []), ...exts.map((e) => program + e)];
  for (const entry of (process.env.PATH ?? '').split(';')) {
    const dir = entry.replace(/^"(.*)"$/, '$1');
    if (dir === '') continue;
    for (const name of names) {
      try {
        if (statSync(join(dir, name)).isFile()) return true;
      } catch {
        // Not here.
      }
    }
  }
  return false;
}

function start(file, argv, stdout) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, argv, { detached: true, stdio: ['ignore', stdout, 'ignore'], windowsHide: true });
    } catch (error) {
      resolve({ ok: false, error: error?.code ?? 'spawn-failed' });
      return;
    }
    child.once('error', (error) => resolve({ ok: false, error: error?.code ?? 'spawn-failed' }));
    child.once('spawn', () => {
      child.unref();
      resolve({ ok: true, pid: child.pid });
    });
  });
}

async function main() {
  if (out === undefined || out === '' || program === undefined || program === '') return finish(2, { ok: false, error: 'usage' });
  let fd = 'ignore';
  if (out !== '-') {
    try {
      fd = openSync(out, 'wx', 0o600);
    } catch (error) {
      return finish(1, { ok: false, error: error?.code ?? 'result-file' });
    }
  }
  let result = await start(program, args, fd);
  const bare = !/[\\/]/.test(program) && !/\.(exe|com)$/i.test(program);
  if (!result.ok && result.error === 'ENOENT' && process.platform === 'win32' && bare && ![program, ...args].some(cmdUnsafe) && onPath(program)) {
    const comspec = process.env.ComSpec ?? process.env.COMSPEC;
    const cmd = comspec !== undefined && /^[A-Za-z]:\\/.test(comspec) && !cmdUnsafe(comspec) ? comspec : 'cmd.exe';
    result = await start(cmd, ['/d', '/s', '/c', program, ...args], fd);
  }
  if (typeof fd === 'number') closeSync(fd);
  if (result.ok) return finish(0, result);
  return result.error === 'ENOENT' ? finish(127, { ok: false, error: 'not-found' }) : finish(1, result);
}

main().catch(() => finish(1, { ok: false, error: 'internal' }));
