// `cliCommand`: how a CLI found on PATH is started without a shell. An npm batch shim on Windows is
// read, never run: its target is started directly. The shims are written to a temporary directory;
// the rules are checked on every platform (a batch file is told by its name).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cliCommand, runOnce } from './process.js';

let dir: string;
const env = { PATH: [dirname(process.execPath)].join(delimiter), PATHEXT: '.EXE;.CMD' };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sudocade-shim-'));
  mkdirSync(join(dir, 'pkg'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** What npm's cmd-shim writes today; `target` is relative to the shim. */
const shim = (target: string, prog = '"%_prog%"  '): string =>
  ['@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '', `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & ${prog}"%dp0%\\${target}" %*`, ''].join('\r\n');

function install(text: string): string {
  const file = join(dir, 'codex.cmd');
  writeFileSync(file, text);
  return file;
}

describe('cliCommand', () => {
  it('starts a program as it is', () => {
    expect(cliCommand('/opt/bin/codex', env)).toEqual({ file: '/opt/bin/codex', args: [] });
  });

  it.runIf(process.platform === 'win32')('starts the script behind an npm shim with node, and arguments arrive untouched', async () => {
    writeFileSync(join(dir, 'pkg', 'cli.js'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
    for (const text of [shim('pkg\\cli.js'), '@"%~dp0\\node.exe" "%~dp0\\pkg\\cli.js" %*\r\n']) {
      const cli = cliCommand(install(text), env)!;
      expect(cli.args).toEqual([join(dir, 'pkg', 'cli.js')]);
      const args = ['a b', '"q"', '%PATH%', '& echo no', '^|<>'];
      const r = await runOnce(cli.file, [...cli.args, ...args], { env: { SystemRoot: process.env.SystemRoot ?? '' }, cwd: dir, timeoutMs: 20_000 });
      expect(JSON.parse(r.stdout)).toEqual(args);
    }
  });

  it.runIf(process.platform === 'win32')('starts an .exe behind a shim directly', () => {
    writeFileSync(join(dir, 'pkg', 'claude.exe'), '');
    expect(cliCommand(install(shim('pkg\\claude.exe', '')), env)).toEqual({ file: join(dir, 'pkg', 'claude.exe'), args: [] });
  });

  it('refuses any other batch file, a shim whose target is gone, and one with no node', () => {
    expect(cliCommand(install('@echo off\r\ncall something.bat %*\r\n'), env)).toBeUndefined();
    expect(cliCommand(install(shim('pkg\\gone.js')), env)).toBeUndefined();
    writeFileSync(join(dir, 'pkg', 'cli.js'), '');
    expect(cliCommand(install(shim('pkg\\cli.js')), { PATH: '' })).toBeUndefined();
    expect(cliCommand(join(dir, 'missing.cmd'), env)).toBeUndefined();
  });
});
