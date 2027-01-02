/**
 * The marketplace, the two plugins' manifests, their hooks files, the built mod and the detach
 * launcher. `claude plugin validate` and `claude plugin test` run only when `claude` is on PATH
 * (both read-only and token-free).
 */

import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOOK_EVENTS } from '../../src/hub/contracts/inbox.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const json = (path: string): Record<string, unknown> => JSON.parse(readFileSync(join(ROOT, path), 'utf8')) as Record<string, unknown>;
const hasClaude = spawnSync('claude', ['--version'], { encoding: 'utf8' }).status === 0;
const VERSION = json('package.json').version;

describe('marketplace', () => {
  const market = json('.claude-plugin/marketplace.json') as { name: string; plugins: { name: string; source: string; version: string }[]; renames: Record<string, string> };

  it('lists sudocade and sudocade-codex from this repository at the package version', () => {
    expect(market.name).toBe('sudocade');
    expect(market.plugins.map((p) => [p.name, p.source])).toEqual([
      ['sudocade', './plugin'],
      ['sudocade-codex', './plugin-codex'],
    ]);
    for (const p of market.plugins) expect(p.version).toBe(VERSION);
  });

  // Without the map, an install from before the rename stops loading as soon as it updates its marketplace.
  it('moves installs under the old plugin names to the new ones', () => {
    expect(market.renames).toEqual({ ducky: 'sudocade', 'ducky-codex': 'sudocade-codex' });
    for (const name of Object.values(market.renames)) expect(market.plugins.map((p) => p.name)).toContain(name);
  });

  it('each plugin has the manifests its agents read, with matching names and versions', () => {
    const claude = json('plugin/.claude-plugin/plugin.json');
    const codex = json('plugin/.codex-plugin/plugin.json');
    const codexHooks = json('plugin-codex/.codex-plugin/plugin.json');
    expect([claude.name, codex.name, codexHooks.name]).toEqual(['sudocade', 'sudocade', 'sudocade-codex']);
    for (const m of [claude, codex, codexHooks]) expect(m.version).toBe(VERSION);
    // Codex would otherwise load the Claude hooks file: an explicit empty object means "no hooks".
    expect(codex.hooks).toEqual({});
    expect(codexHooks.hooks).toBe('./hooks/codex-hooks.json');
    // Codex reads .claude-plugin/ only when .codex-plugin/ is missing; the Codex-only plugin has none.
    expect(existsSync(join(ROOT, 'plugin-codex', '.claude-plugin'))).toBe(false);
  });

  it('declares no plugin options: the CLI would ask for them at install (SUDOCADE_COMMAND replaces `command`)', () => {
    expect(json('plugin/.claude-plugin/plugin.json').userConfig).toBeUndefined();
  });

  // `claude plugin validate` asks every plugin to say which hosts its code reaches. The mod and the
  // hook writers reach none (the hub is a local socket or pipe), so the list is declared empty, and
  // this keeps that true: no network API in the mod's sources, the built mod or the hook writers.
  it('declares that it reaches no network host, and its code uses no network API', () => {
    expect(json('plugin/.claude-plugin/plugin.json').network).toEqual({ hosts: [] });
    const code = ['plugin/src', 'plugin/libexec', 'plugin-codex/bin']
      .flatMap((dir) => readdirSync(join(ROOT, dir)).map((name) => join(dir, name)))
      .concat(['plugin/hooks/register.js', 'plugin/hooks/hooks.json', 'plugin-codex/hooks/codex-hooks.json']);
    expect(code.length).toBeGreaterThan(8);
    for (const file of code) {
      const text = readFileSync(join(ROOT, file), 'utf8');
      expect(text, file).not.toMatch(/\bfetch\s*\(|https?:\/\/|node:(http|https|http2|dgram|tls|dns)\b|\b(curl|wget)\b|XMLHttpRequest|WebSocket/);
    }
  });

  it('the npm package ships the plugins but not their sources, tests or build scripts', () => {
    const files = (json('package.json') as { files: string[] }).files;
    expect(files.filter((f) => f.startsWith('plugin/')).sort()).toEqual(
      ['plugin/.claude-plugin/icon.png', 'plugin/.claude-plugin/plugin.json', 'plugin/.codex-plugin', 'plugin/README.md', 'plugin/THIRD-PARTY-LICENSES.md', 'plugin/game', 'plugin/hooks', 'plugin/libexec'].sort(),
    );
    expect(files).not.toContain('plugin');
    for (const dir of ['plugin/src', 'plugin/tests', 'plugin/scripts']) expect(files.some((f) => f === dir || f.startsWith(`${dir}/`))).toBe(false);
  });

  it('ships no top-level bin/ (it would join the Bash tool PATH)', () => {
    expect(existsSync(join(ROOT, 'plugin', 'bin'))).toBe(false);
  });
});

describe('Codex hooks', () => {
  const file = json('plugin-codex/hooks/codex-hooks.json') as { hooks: Record<string, { hooks: Record<string, unknown>[] }[]> };
  const expected: Record<string, string> = {
    SessionStart: 'start',
    UserPromptSubmit: 'prompt',
    PermissionRequest: 'permission',
    PostToolUse: 'tool',
    Stop: 'stop',
    Interrupt: 'interrupt',
    SessionEnd: 'end',
  };

  it('has only the fields Codex accepts (deny_unknown_fields)', () => {
    expect(Object.keys(file).sort()).toEqual(['description', 'hooks']);
    for (const groups of Object.values(file.hooks)) {
      for (const group of groups) {
        expect(Object.keys(group)).toEqual(['hooks']);
        for (const h of group.hooks) {
          for (const key of Object.keys(h)) expect(['type', 'command', 'commandWindows', 'timeout', 'async', 'statusMessage', 'onFailure']).toContain(key);
        }
      }
    }
  });

  it('runs the writer for each event, async except SessionEnd, within Codex timeout limits', () => {
    expect(Object.keys(file.hooks).sort()).toEqual(Object.keys(expected).sort());
    for (const [name, ev] of Object.entries(expected)) {
      const [h] = file.hooks[name]![0]!.hooks;
      expect(h!.type).toBe('command');
      expect(h!.command).toBe(`sh "$PLUGIN_ROOT/bin/sudocade-report" codex ${ev}`);
      expect(h!.commandWindows).toBe(`"%PLUGIN_ROOT%\\bin\\sudocade-report.cmd" codex ${ev}`);
      expect(HOOK_EVENTS).toContain(ev);
      if (name === 'SessionEnd') expect(h!.async).toBeUndefined();
      else expect(h!.async).toBe(true);
      // SessionEnd and Interrupt are clamped to 1-3 s.
      expect(h!.timeout).toBeLessThanOrEqual(name === 'SessionEnd' || name === 'Interrupt' ? 3 : 10);
    }
  });
});

describe('Claude hooks.json', () => {
  const file = json('plugin/hooks/hooks.json') as { modules: string[]; hooks: Record<string, { matcher?: string; hooks: Record<string, unknown>[] }[]> };

  it('loads the built mod and keeps fallback settings hooks that call the writer', () => {
    expect(file.modules).toEqual(['./register.js']);
    const events = Object.fromEntries(Object.entries(file.hooks).map(([name, groups]) => [name, /claude (\w+)$/.exec(String(groups[0]!.hooks[0]!.command))![1]]));
    expect(events).toEqual({
      SessionStart: 'start',
      UserPromptSubmit: 'prompt',
      PermissionRequest: 'permission',
      PostToolUse: 'tool',
      Notification: 'notify',
      Stop: 'stop',
      StopFailure: 'error',
      Interrupt: 'interrupt',
      SessionEnd: 'end',
    });
    for (const groups of Object.values(file.hooks)) {
      for (const h of groups[0]!.hooks) expect(h.command).toMatch(/^sh "\$\{CLAUDE_PLUGIN_ROOT\}\/libexec\/sudocade-report" claude \w+$/);
    }
    expect(file.hooks.SessionEnd![0]!.hooks[0]!.async).toBeUndefined();
  });
});

describe('the built mod', () => {
  it('is up to date with plugin/src and the contracts', async () => {
    // @ts-expect-error -- a plain .mjs script without types
    const { buildMod, MOD_OUTPUT } = (await import('../../plugin/scripts/build-mod.mjs')) as { buildMod: () => Promise<string>; MOD_OUTPUT: string };
    const built = await buildMod();
    expect(built === readFileSync(MOD_OUTPUT, 'utf8'), 'plugin/hooks/register.js is stale: run `node plugin/scripts/build-mod.mjs`').toBe(true);
    // One self-contained module: no imports, no Node, no engine code.
    expect(built).not.toMatch(/^\s*import\s/m);
    expect(built).not.toMatch(/\brequire\(|node:|process\.env|globalThis/);
    expect(built).toMatch(/export \{[^}]*\bregister\b/);
  }, 30_000);

  it.runIf(hasClaude)('passes `claude plugin validate` (plugin and marketplace)', () => {
    for (const dir of ['plugin', '.']) {
      const r = spawnSync('claude', ['plugin', 'validate', join(ROOT, dir)], { encoding: 'utf8', timeout: 60_000 });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain('Validation passed');
    }
  }, 120_000);

  it.runIf(hasClaude)('passes its kit tests (`claude plugin test plugin`, plugin/tests/*.test.ts)', () => {
    const r = spawnSync('claude', ['plugin', 'test', join(ROOT, 'plugin')], { encoding: 'utf8', timeout: 120_000 });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout + r.stderr).not.toMatch(/\b[1-9]\d* fail/);
  }, 150_000);
});

describe('detach launcher', () => {
  const DETACH = join(ROOT, 'plugin', 'libexec', 'detach.mjs');
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sudocade-detach-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const detach = (...args: string[]) => spawnSync(process.execPath, [DETACH, ...args], { encoding: 'utf8', timeout: 10_000 });

  it('returns at once while the program runs on, its stdout in a new private result file', async () => {
    const child = join(dir, 'slow.mjs');
    await writeFile(child, `setTimeout(() => process.stdout.write('done\\n'), 400);\n`);
    const result = join(dir, 'result.json');
    const started = Date.now();
    const r = detach(result, process.execPath, child);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: true, pid: expect.any(Number) });
    // (Windows has no POSIX modes.)
    if (process.platform !== 'win32') expect(statSync(result).mode & 0o777).toBe(0o600);
    for (let i = 0; i < 50 && (await readFile(result, 'utf8')) === ''; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await readFile(result, 'utf8')).toBe('done\n');
  });

  it('says not-found (127), refuses an existing result file (1) and bad usage (2)', async () => {
    expect(detach('-', 'sudocade-definitely-not-installed-xyz').status).toBe(127);
    const taken = join(dir, 'taken.json');
    await writeFile(taken, 'x');
    const r = detach(taken, process.execPath, '-e', '0');
    expect(r.status).toBe(1);
    expect(await readFile(taken, 'utf8')).toBe('x');
    expect(detach().status).toBe(2);
    expect(detach('-').status).toBe(2);
  });
});

describe('line endings in every checkout', () => {
  const git = spawnSync('git', ['--version'], { encoding: 'utf8' });
  it.skipIf(git.status !== 0 || !existsSync(join(ROOT, '.git')))('keeps shipped scripts and the bundled mod LF and batch files CRLF, even with core.autocrlf', () => {
    const files = ['plugin/libexec/sudocade-report', 'plugin-codex/bin/sudocade-report', 'plugin/libexec/sudocade-report.mjs', 'plugin/hooks/register.js', 'plugin/hooks/hooks.json', 'plugin/libexec/sudocade-report.cmd', 'plugin-codex/bin/sudocade-report.cmd', 'scripts/launcher/sudocade-hub.cmd'];
    const r = spawnSync('git', ['check-attr', 'eol', '--', ...files], { cwd: ROOT, encoding: 'utf8' });
    expect(r.status).toBe(0);
    const eol = Object.fromEntries(r.stdout.trim().split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.lastIndexOf(':') + 1).trim()]));
    for (const f of files) expect(eol[f], f).toBe(f.endsWith('.cmd') ? 'crlf' : 'lf');
  });
});
