import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunResult } from '../../plugin/src/api.js';
import { sudocadeCommand, parseOpenOutput, parsePlayArgs, PLAY_TEXT, RESULT_POLL_MS, RESULT_WAIT_MS, runPlay, splitCommand } from '../../plugin/src/play.js';
import { createFakeIo, flushAsync, type RecordedRun } from './fake-io.js';

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugin');
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sudocade-mod-play-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const OPTIONS = { command: '', sessionId: 'sess-1', nonce: () => 'n1' } as const;

describe('splitCommand', () => {
  it('splits like a shell, without expanding anything', () => {
    expect(splitCommand('')).toEqual([]);
    expect(splitCommand('  sudocade  ')).toEqual(['sudocade']);
    expect(splitCommand('node /opt/sudocade/dist/main.js')).toEqual(['node', '/opt/sudocade/dist/main.js']);
    expect(splitCommand(`node "/Users/me/My Games/main.js"`)).toEqual(['node', '/Users/me/My Games/main.js']);
    expect(splitCommand(`node '/a b/$HOME' x\\ y`)).toEqual(['node', '/a b/$HOME', 'x y']);
    expect(splitCommand(`"" a`)).toEqual(['', 'a']);
    expect(splitCommand(`sudocade; rm -rf ~`)).toEqual(['sudocade;', 'rm', '-rf', '~']);
  });
});

describe('parsePlayArgs', () => {
  it('takes one game id, or none', () => {
    expect(parsePlayArgs('')).toEqual({});
    expect(parsePlayArgs('   ')).toEqual({});
    expect(parsePlayArgs('snake')).toEqual({ game: 'snake' });
    expect(parsePlayArgs(' Cloud-Hopper ')).toEqual({ game: 'cloud-hopper' });
  });

  it('refuses anything else with one cleaned line', () => {
    for (const bad of ['../etc', 'snake chess', '--here', 'a'.repeat(33), 'x\u001b[2J', '-rf']) {
      const out = parsePlayArgs(bad);
      expect('error' in out).toBe(true);
      if ('error' in out) expect(out.error).not.toMatch(/[\u0000-\u001f]/);
    }
  });
});

describe('parseOpenOutput', () => {
  it('reads the last JSON line and ignores incomplete output', () => {
    expect(parseOpenOutput('')).toBeUndefined();
    expect(parseOpenOutput('{"outcome":"opened","mess')).toBeUndefined();
    expect(parseOpenOutput('not json')).toBeUndefined();
    expect(parseOpenOutput('{"outcome":1,"message":"x"}')).toBeUndefined();
    expect(parseOpenOutput('warning\n{"outcome":"opened","exitCode":0,"message":"Sudocade: hub opened.","steps":[]}\n')).toEqual({ outcome: 'opened', exitCode: 0, message: 'Sudocade: hub opened.' });
  });
});

describe('sudocadeCommand', () => {
  it('prefers the option, then the bundled sudocade, then sudocade on PATH', async () => {
    const io = createFakeIo({ pluginRoot: dir });
    expect(await sudocadeCommand(io, 'node "/x y/main.js"')).toEqual(['node', '/x y/main.js']);
    expect(await sudocadeCommand(io, '')).toEqual(['sudocade']);
    await mkdir(join(dir, 'game'));
    await writeFile(join(dir, 'game', 'sudocade.mjs'), '');
    expect(await sudocadeCommand(io, '   ')).toEqual(['node', `${dir}/game/sudocade.mjs`]);
  });
});

describe('runPlay', () => {
  it('starts `sudocade open` detached, toasts, then toasts the result and removes the file', async () => {
    const data = join(dir, 'data');
    await mkdir(data);
    const io = createFakeIo({ pluginRoot: '/p', hookEnv: { CLAUDE_PLUGIN_DATA: data, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'sess-1' } });
    await runPlay(io, 'snake', OPTIONS);
    expect(io.runs).toHaveLength(1);
    const run = io.runs[0]!;
    expect(run.argv).toEqual(['node', '/p/libexec/detach.mjs', `${data}/open-n1.json`, 'sudocade', 'open', '--from', 'claude', '--session', 'sess-1', '--game', 'snake', '--json']);
    // The session's own hook variables go to sudocade, so it knows who asked.
    expect(run.env).toMatchObject({ CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'sess-1' });
    expect(io.toasts.map((t) => t.text)).toEqual([PLAY_TEXT.opening]);

    // Half-written output is not a result yet.
    await writeFile(join(data, 'open-n1.json'), '{"outcome":"opened","exitCode":0,"mes');
    await io.advance(RESULT_POLL_MS);
    expect(io.toasts).toHaveLength(1);
    await writeFile(join(data, 'open-n1.json'), '{"outcome":"opened","exitCode":0,"message":"Sudocade: hub opened.\\u001b[31m","steps":[]}\n');
    await io.advance(RESULT_POLL_MS);
    expect(io.toasts.map((t) => t.text)).toEqual([PLAY_TEXT.opening, 'Sudocade: hub opened. [31m']);
    expect(await readdir(data)).toEqual([]);
    expect(io.timerCount()).toBe(0);
  });

  it('gives up after RESULT_WAIT_MS with one line', async () => {
    const data = join(dir, 'data');
    await mkdir(data);
    const io = createFakeIo({ hookEnv: { CLAUDE_PLUGIN_DATA: data } });
    await runPlay(io, '', OPTIONS);
    await io.advance(RESULT_WAIT_MS + RESULT_POLL_MS);
    expect(io.toasts.at(-1)?.text).toBe(PLAY_TEXT.noAnswer);
    expect(io.timerCount()).toBe(0);
  });

  it('passes no --session or --game it does not have, and works without a data folder', async () => {
    const io = createFakeIo({ pluginRoot: '/p' });
    await runPlay(io, '', { ...OPTIONS, sessionId: undefined });
    expect(io.runs[0]!.argv).toEqual(['node', '/p/libexec/detach.mjs', '-', 'sudocade', 'open', '--from', 'claude', '--json']);
    expect(io.timerCount()).toBe(0);
  });

  it('uses SUDOCADE_COMMAND', async () => {
    const io = createFakeIo({ pluginRoot: '/p' });
    expect(await runPlay(io, '', { ...OPTIONS, command: 'node /opt/sudocade/main.js' })).toBe(true);
    expect(io.runs[0]!.argv.slice(3, 6)).toEqual(['node', '/opt/sudocade/main.js', 'open']);
  });

  it('says what is missing: sudocade (exit 127), Node (cannot start), anything else', async () => {
    const cases: [RunResult | Error, string][] = [
      [{ exitCode: 127, stdout: '', stderr: '' }, PLAY_TEXT.notFound],
      [new Error('ENOENT'), PLAY_TEXT.noNode],
      [{ exitCode: 1, stdout: '', stderr: '' }, PLAY_TEXT.failed],
    ];
    for (const [answer, text] of cases) {
      const io = createFakeIo({
        run: () => {
          if (answer instanceof Error) throw answer;
          return answer;
        },
      });
      expect(await runPlay(io, '', OPTIONS)).toBe(false);
      expect(io.toasts.map((t) => t.text)).toEqual([text]);
      expect(io.timerCount()).toBe(0);
    }
  });

  it('points to a way to get sudocade that works (the npm package is not published)', () => {
    expect(PLAY_TEXT.notFound).not.toMatch(/npm (i|install) -g/);
    expect(PLAY_TEXT.notFound).toContain('npm link');
    expect(PLAY_TEXT.notFound).toContain('SUDOCADE_COMMAND');
  });

  it('starts nothing for a bad game id or in a hosted session', async () => {
    const io = createFakeIo();
    await runPlay(io, '../../x', OPTIONS);
    await runPlay(io, 'snake', { ...OPTIONS, hosted: true });
    expect(io.runs).toEqual([]);
    expect(io.toasts.map((t) => t.text)).toEqual([PLAY_TEXT.badGame('../../x'), PLAY_TEXT.hosted]);
  });
});

/** Really runs the program (for the detach launcher), like `$.process.run`. */
function realRun(run: RecordedRun): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const [file, ...args] = run.argv;
    execFile(file!, args, { env: { ...process.env, ...run.env }, timeout: run.timeoutMs }, (error, stdout, stderr) => {
      if (error !== null && typeof error.code !== 'number') return reject(error);
      resolve({ exitCode: typeof error?.code === 'number' ? error.code : 0, stdout, stderr });
    });
  });
}

describe('runPlay through the real detach launcher', () => {
  it('returns at once while sudocade keeps running, and picks up its result', async () => {
    const data = join(dir, 'data');
    await mkdir(data);
    // A stand-in for sudocade: answers `open … --json` after a moment, like the real one.
    const fake = join(dir, 'fake-sudocade.mjs');
    await writeFile(
      fake,
      `const args = process.argv.slice(2);\nsetTimeout(() => process.stdout.write(JSON.stringify({ outcome: 'opened', exitCode: 0, message: 'Sudocade: opened for ' + args[args.indexOf('--session') + 1], steps: [] }) + '\\n'), 300);\n`,
    );
    await chmod(fake, 0o700);
    const io = createFakeIo({ pluginRoot: PLUGIN, hookEnv: { CLAUDE_PLUGIN_DATA: data }, run: realRun });
    const started = Date.now();
    await runPlay(io, '', { ...OPTIONS, command: `${JSON.stringify(process.execPath)} ${JSON.stringify(fake)}` });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(io.toasts.map((t) => t.text)).toEqual([PLAY_TEXT.opening]);
    for (let i = 0; i < 40 && io.toasts.length < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      await io.advance(RESULT_POLL_MS);
    }
    await flushAsync();
    expect(io.toasts.at(-1)?.text).toBe('Sudocade: opened for sess-1');
  });

  it('reports a missing sudocade as not found', async () => {
    const io = createFakeIo({ pluginRoot: PLUGIN, run: realRun });
    await runPlay(io, '', { ...OPTIONS, command: 'sudocade-definitely-not-installed-xyz' });
    expect(io.toasts.map((t) => t.text)).toEqual([PLAY_TEXT.notFound]);
  });
});
