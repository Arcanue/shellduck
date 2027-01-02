import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CommandResult } from '../hub/contracts/runner.js';
import { createFakeRunner, type FakeRunner, type RunnerFixture } from '../hub/contracts/testing.js';
import { createAtomicWriter } from '../hub/home/index.js';
import type { CommandContext } from './io.js';
import { agentArgv, CODEX_PLUGIN_FILES, codexCopyState, codexPluginEnabled, isLegacyHookCommand, isNpxCache, LEGACY_IDS, LEGACY_MARKETPLACES, parseSetupOptions, PATH_MARKER, PLUGIN_IDS, rcFileFor, setupWith, stripLegacyHooks, USER_PATH_SCRIPT } from './setup.js';

/**
 * The platform the real-file tests run as: this machine's kind of paths. (macOS and Linux both run
 * as darwin, as they always have: the Sudocade home is then `~/.sudocade` on either.)
 */
const PLATFORM = process.platform === 'win32' ? 'win32' : 'darwin';
const WIN = PLATFORM === 'win32';
/** The Sudocade home under HOME, `/`-separated as `tree` lists it. */
const SUDOCADE_REL = WIN ? 'AppData/Local/sudocade' : '.sudocade';
/** The variable the agent CLIs get HOME through. */
const HOME_VAR = WIN ? 'USERPROFILE' : 'HOME';
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

let dir: string;
let home: string;
let pkg: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sudocade-setup-'));
  home = join(dir, 'home');
  pkg = join(dir, 'pkg');
  await mkdir(home);
  await mkdir(join(pkg, '.claude-plugin'), { recursive: true });
  await mkdir(join(pkg, 'dist'));
  await writeFile(join(pkg, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'sudocade', plugins: [] }));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function context(env: Record<string, string> = {}, platform: string = PLATFORM, self = [WIN ? 'C:\\node\\node.exe' : '/usr/local/bin/node', join(pkg, 'dist', 'main.js')]): CommandContext & { lines: string[]; errors: string[] } {
  const lines: string[] = [];
  const errors: string[] = [];
  return {
    env: { HOME: home, ...(platform === 'win32' && !('USERPROFILE' in env) ? { USERPROFILE: home } : {}), SHELL: '/bin/zsh', ...env },
    platform,
    cwd: dir,
    self,
    version: '0.3.0-alpha.0',
    io: { out: (l) => lines.push(l), err: (l) => errors.push(l) },
    lines,
    errors,
  };
}

const ok = (stdout = ''): Partial<CommandResult> => ({ code: 0, stdout });

function runner(fixtures: RunnerFixture[] = [], programs: Record<string, string> = { claude: '/opt/bin/claude', codex: '/opt/bin/codex', sudocade: '/opt/bin/sudocade' }): FakeRunner {
  return createFakeRunner(
    [
      { match: ['/opt/bin/claude', '--version'], result: ok('2.1.353 (Claude Code)\n') },
      { match: ['/opt/bin/codex', '--version'], result: ok('codex-cli 0.175.0\n') },
      { match: ['/opt/bin/claude', 'plugin', 'list', '--json'], result: ok('[]') },
      { match: ['/opt/bin/claude', 'plugin', 'marketplace', 'list', '--json'], result: ok('[]') },
      ...fixtures,
      { match: ['/opt/bin/claude', '…'], result: ok('{"outcome":"ok","message":"Successfully done"}\n') },
      { match: ['/opt/bin/codex', '…'], result: ok('Added.\n') },
    ],
    { programs, strict: true },
  );
}

const deps = (r: FakeRunner) => ({ runner: r, writer: createAtomicWriter(), uid: process.getuid?.() ?? 0 });

/** Every file under `root`, relative. */
async function tree(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (d: string, rel: string): Promise<void> => {
    for (const name of await readdir(d)) {
      const s = await lstat(join(d, name));
      if (s.isDirectory()) await walk(join(d, name), `${rel}${name}/`);
      else out.push(`${rel}${name}`);
    }
  };
  await walk(root, '');
  return out.sort();
}

describe('parseSetupOptions', () => {
  it('reads every option and refuses unknown ones', () => {
    expect(parseSetupOptions([])).toEqual({ ok: true, options: { help: false, dryRun: false, scope: 'user', addToPath: false, keepLegacy: false, pet: false } });
    const all = parseSetupOptions(['--print', '--marketplace', 'me/sudocade', '--scope=project', '--add-to-path', '--keep-legacy']);
    expect(all).toMatchObject({ ok: true, options: { dryRun: true, marketplace: 'me/sudocade', scope: 'project', addToPath: true, keepLegacy: true } });
    expect(parseSetupOptions(['--scope', 'world']).ok).toBe(false);
    expect(parseSetupOptions(['--marketplace']).ok).toBe(false);
    expect(parseSetupOptions(['--marketplace', '--dry-run']).ok).toBe(false);
    expect(parseSetupOptions(['--yolo']).ok).toBe(false);
  });
});

describe('sudocade setup claude', () => {
  it('prepares the Sudocade home, retires nothing that is not there, and installs the plugin from this package', async () => {
    const r = runner();
    const ctx = context();
    expect(await setupWith({ agent: 'claude', args: [] }, ctx, deps(r))).toBe(0);
    expect(r.commands()).toEqual([
      '/opt/bin/claude --version',
      `/opt/bin/claude plugin marketplace add ${pkg} --scope user --json`,
      `/opt/bin/claude plugin install ${PLUGIN_IDS.claude} --scope user --json`,
      '/opt/bin/claude plugin list --json',
      '/opt/bin/claude plugin marketplace list --json',
    ]);
    // The CLI writes its config under the same HOME.
    for (const call of r.calls.filter((c) => c.kind === 'run')) expect(call.options).toMatchObject({ env: { [HOME_VAR]: home } });
    expect(ctx.lines.join('\n')).toContain('/play');
    expect(ctx.errors).toEqual([]);
    // Only the Sudocade home was written, all of it under HOME, privately.
    const files = await tree(home);
    expect(files.length).toBeGreaterThan(0);
    expect(files.every((f) => f.startsWith(`${SUDOCADE_REL}/`))).toBe(true);
    if (!WIN) {
      expect(files).toContain('.sudocade/bin/sudocade-hub');
      expect((await stat(join(home, '.sudocade'))).mode & 0o777).toBe(0o700);
      expect((await stat(join(home, '.sudocade', 'bin', 'sudocade-hub'))).mode & 0o777).toBe(0o700);
    }
  });

  it('is idempotent', async () => {
    const first = context();
    await setupWith({ agent: 'claude', args: [] }, first, deps(runner()));
    const before = await tree(home);
    const r = runner();
    const second = context();
    expect(await setupWith({ agent: 'claude', args: [] }, second, deps(r))).toBe(0);
    expect(await tree(home)).toEqual(before);
    expect(second.errors).toEqual([]);
  });

  it('removes the legacy plugin, marketplace and settings hooks after the new plugin is in, keeping a backup and other hooks', async () => {
    const settings = {
      theme: 'dark',
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: "'/usr/bin/node' '/x/claude-game/dist/cli.js' hook stop", timeout: 10 }, { type: 'command', command: 'say done' }] }],
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: '/usr/bin/node /x/claude-game/dist/cli.js hook prompt' }] }],
      },
    };
    await mkdir(join(home, '.claude'));
    const original = JSON.stringify(settings, null, 2);
    await writeFile(join(home, '.claude', 'settings.json'), original);
    const legacy = createFakeRunner(
      [
        { match: ['/opt/bin/claude', 'plugin', 'list', '--json'], result: ok(JSON.stringify([...LEGACY_IDS.claude.map((id) => ({ id, scope: 'user' })), { id: 'other@x' }])) },
        { match: ['/opt/bin/claude', 'plugin', 'marketplace', 'list', '--json'], result: ok(JSON.stringify([...LEGACY_MARKETPLACES.map((name) => ({ name })), { name: 'x' }])) },
        { match: ['/opt/bin/claude', '…'], result: ok('{"outcome":"ok","message":"ok"}') },
      ],
      { programs: { claude: '/opt/bin/claude', sudocade: '/opt/bin/sudocade' }, strict: true },
    );
    const ctx = context();
    expect(await setupWith({ agent: 'claude', args: [] }, ctx, deps(legacy))).toBe(0);
    expect(legacy.commands().filter((c) => / (install|uninstall|remove) /.test(c))).toEqual([
      `/opt/bin/claude plugin install ${PLUGIN_IDS.claude} --scope user --json`,
      '/opt/bin/claude plugin uninstall ducky@shellduck --scope user --json',
      '/opt/bin/claude plugin uninstall ducky@ducky-games --scope user --json',
      '/opt/bin/claude plugin uninstall arcade@claude-game-arcade --scope user --json',
      '/opt/bin/claude plugin marketplace remove shellduck',
      '/opt/bin/claude plugin marketplace remove ducky-games',
      '/opt/bin/claude plugin marketplace remove claude-game-arcade',
    ]);
    const now = JSON.parse(await readFile(join(home, '.claude', 'settings.json'), 'utf8'));
    expect(now).toEqual({ theme: 'dark', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } });
    expect(await readFile(join(home, '.claude', 'settings.json.sudocade-setup.bak'), 'utf8')).toBe(original);
  });

  it.skipIf(process.platform === 'win32')('keeps a symlinked settings.json (a dotfile manager) a symlink, with its mode', async () => {
    const dotfiles = join(dir, 'dotfiles');
    await mkdir(dotfiles);
    await mkdir(join(home, '.claude'));
    const real = join(dotfiles, 'settings.json');
    await writeFile(real, JSON.stringify({ theme: 'dark', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node /x/claude-game/dist/cli.js hook stop' }] }] } }), { mode: 0o644 });
    const { chmod } = await import('node:fs/promises');
    await chmod(real, 0o644);
    await symlink(real, join(home, '.claude', 'settings.json'));
    const ctx = context();
    expect(await setupWith({ agent: 'claude', args: [] }, ctx, deps(runner()))).toBe(0);
    expect((await lstat(join(home, '.claude', 'settings.json'))).isSymbolicLink()).toBe(true);
    expect(JSON.parse(await readFile(real, 'utf8'))).toEqual({ theme: 'dark' });
    expect((await stat(real)).mode & 0o777).toBe(0o644);
    expect(ctx.lines.some((l) => l.includes('removed the legacy claude-game hooks') && l.includes(real))).toBe(true);
  });

  it('--keep-legacy leaves an old install alone', async () => {
    await mkdir(join(home, '.claude'));
    const legacy = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node /claude-game/cli.js hook stop' }] }] } });
    await writeFile(join(home, '.claude', 'settings.json'), legacy);
    const r = runner();
    await setupWith({ agent: 'claude', args: ['--keep-legacy'] }, context(), deps(r));
    expect(r.commands().some((c) => c.includes('plugin list'))).toBe(false);
    expect(await readFile(join(home, '.claude', 'settings.json'), 'utf8')).toBe(legacy);
  });

  it('--dry-run runs no agent command and writes nothing', async () => {
    const r = runner();
    const ctx = context();
    expect(await setupWith({ agent: 'claude', args: ['--dry-run', '--scope', 'project', '--add-to-path'] }, ctx, deps(r))).toBe(0);
    expect(r.commands()).toEqual([]);
    expect(await tree(home)).toEqual([]);
    expect(ctx.lines.join('\n')).toContain(`would run: claude plugin install ${PLUGIN_IDS.claude} --scope project --json`);
  });

  it('says what to do when claude is missing or a step fails', async () => {
    const missing = context();
    expect(await setupWith({ agent: 'claude', args: [] }, missing, deps(runner([], {})))).toBe(1);
    expect(missing.errors.join('\n')).toContain('no `claude` on PATH');

    // Whichever step fails, the old plugin stays as it was.
    await mkdir(join(home, '.claude'));
    const settings = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node /claude-game/cli.js hook stop' }] }] } });
    await writeFile(join(home, '.claude', 'settings.json'), settings);
    for (const [words, why] of [
      [['marketplace', 'add'], 'Marketplace file not found'],
      [['install'], 'Plugin not found'],
    ] as const) {
      const failing = createFakeRunner(
        [
          { match: ['/opt/bin/claude', 'plugin', ...words, '…'], result: { code: 1, stderr: `${why}\n` } },
          { match: ['/opt/bin/claude', 'plugin', 'list', '--json'], result: ok(JSON.stringify(LEGACY_IDS.claude.map((id) => ({ id })))) },
          { match: ['/opt/bin/claude', 'plugin', 'marketplace', 'list', '--json'], result: ok(JSON.stringify(LEGACY_MARKETPLACES.map((name) => ({ name })))) },
          { match: ['/opt/bin/claude', '…'], result: ok('{"outcome":"ok","message":"ok"}') },
        ],
        { programs: { claude: '/opt/bin/claude' }, strict: true },
      );
      const ctx = context();
      expect(await setupWith({ agent: 'claude', args: [] }, ctx, deps(failing))).toBe(1);
      expect(ctx.errors.join('\n')).toContain(why);
      expect(failing.commands().some((c) => c.includes('plugin install'))).toBe(words[0] === 'install');
      expect(failing.commands().filter((c) => / (uninstall|remove) /.test(c))).toEqual([]);
      expect(await readFile(join(home, '.claude', 'settings.json'), 'utf8')).toBe(settings);
    }
  });

  it('adds the marketplace again when Claude Code still has this folder under its older name', async () => {
    const add = `/opt/bin/claude plugin marketplace add ${pkg} --scope user --json`;
    const answer = ok('{"outcome":"ok","marketplace":"shellduck","message":"Marketplace \'shellduck\' already on disk"}\n');
    let added = 0;
    const r = runner([{ match: (argv) => argv[2] === 'marketplace' && argv[3] === 'add' && added++ === 0, result: answer }]);
    expect(await setupWith({ agent: 'claude', args: [] }, context(), deps(r))).toBe(0);
    expect(r.commands().slice(1, 5)).toEqual([add, '/opt/bin/claude plugin marketplace remove shellduck', add, `/opt/bin/claude plugin install ${PLUGIN_IDS.claude} --scope user --json`]);

    const kept = runner([{ match: ['/opt/bin/claude', 'plugin', 'marketplace', 'add', '…'], result: answer }]);
    await setupWith({ agent: 'claude', args: ['--keep-legacy'] }, context(), deps(kept));
    expect(kept.commands().some((c) => c.includes(' remove '))).toBe(false);
  });

  it('uses --marketplace, and refuses npx caches and unknown folders without it', async () => {
    const r = runner();
    await setupWith({ agent: 'claude', args: ['--marketplace', 'someone/sudocade'] }, context(), deps(r));
    expect(r.commands()).toContain('/opt/bin/claude plugin marketplace add someone/sudocade --scope user --json');

    const npx = context({}, PLATFORM, ['/usr/bin/node', '/Users/me/.npm/_npx/abc/node_modules/sudocade/dist/main.js']);
    expect(await setupWith({ agent: 'claude', args: [] }, npx, deps(runner()))).toBe(1);
    expect(npx.errors.join('\n')).toContain('npx');
    expect(npx.errors.join('\n')).toContain('npm install -g sudocade');
    const lost = context({}, PLATFORM, ['/usr/bin/node', join(dir, 'elsewhere', 'main.js')]);
    expect(await setupWith({ agent: 'claude', args: [] }, lost, deps(runner()))).toBe(1);
    expect(isNpxCache(['C:\\Users\\me\\AppData\\Local\\npm-cache\\_npx\\1\\x.js'])).toBe(true);
  });

  it('refuses without an absolute HOME', async () => {
    const ctx = context({ HOME: 'relative', USERPROFILE: 'relative' });
    expect(await setupWith({ agent: 'claude', args: [] }, ctx, deps(runner()))).toBe(1);
  });
});

describe('sudocade setup codex', () => {
  it('adds the marketplace and the hooks plugin, then explains /hooks trust and !sudocade', async () => {
    const r = runner();
    const ctx = context();
    expect(await setupWith({ agent: 'codex', args: [] }, ctx, deps(r))).toBe(0);
    expect(r.commands()).toEqual(['/opt/bin/codex --version', `/opt/bin/codex plugin marketplace add ${pkg}`, `/opt/bin/codex plugin add ${PLUGIN_IDS.codex}`]);
    const text = ctx.lines.join('\n');
    expect(text).toContain('/hooks');
    expect(text).toContain('!sudocade');
    expect(text).not.toContain('not on your PATH');
  });

  it('removes its plugins and marketplaces under the older names, after the new one is in', async () => {
    await mkdir(join(home, '.codex'), { recursive: true });
    const config = '[marketplaces.shellduck]\nsource_type = "git"\n\n[plugins."ducky-codex@shellduck"]\nenabled = true\n\n[plugins."other@x"]\nenabled = true\n';
    await writeFile(join(home, '.codex', 'config.toml'), config);
    const old = ['/opt/bin/codex plugin remove ducky-codex@shellduck', '/opt/bin/codex plugin marketplace remove shellduck'];
    const r = runner();
    expect(await setupWith({ agent: 'codex', args: [] }, context(), deps(r))).toBe(0);
    expect(r.commands().slice(-3)).toEqual([`/opt/bin/codex plugin add ${PLUGIN_IDS.codex}`, ...old]);

    const kept = runner();
    expect(await setupWith({ agent: 'codex', args: ['--keep-legacy'] }, context(), deps(kept))).toBe(0);
    expect(kept.commands().some((c) => c.includes(' remove '))).toBe(false);

    const dry = context();
    await setupWith({ agent: 'codex', args: ['--dry-run'] }, dry, deps(runner()));
    expect(dry.lines.join('\n')).toContain('would remove the old plugin ducky-codex@shellduck');
  });

  it('re-points the marketplace when Codex has it from another source', async () => {
    let added = 0;
    const r = createFakeRunner(
      [
        { match: ['/opt/bin/codex', '--version'], result: ok('codex-cli 0.175.0') },
        {
          match: (argv) => argv[2] === 'marketplace' && argv[3] === 'add' && added++ === 0,
          result: { code: 1, stderr: "Error: marketplace 'sudocade' is already added from a different source; remove it before adding this source\n" },
        },
        { match: ['/opt/bin/codex', '…'], result: ok('ok') },
      ],
      { programs: { codex: '/opt/bin/codex', sudocade: '/opt/bin/sudocade' }, strict: true },
    );
    const ctx = context();
    expect(await setupWith({ agent: 'codex', args: [] }, ctx, deps(r))).toBe(0);
    expect(r.commands()).toEqual([
      '/opt/bin/codex --version',
      `/opt/bin/codex plugin marketplace add ${pkg}`,
      '/opt/bin/codex plugin marketplace remove sudocade',
      `/opt/bin/codex plugin marketplace add ${pkg}`,
      `/opt/bin/codex plugin add ${PLUGIN_IDS.codex}`,
    ]);
    expect(ctx.errors).toEqual([]);
  });

  it('points out when sudocade is not on PATH, with a way that works', async () => {
    const ctx = context();
    await setupWith({ agent: 'codex', args: [] }, ctx, deps(runner([], { codex: '/opt/bin/codex' })));
    const text = ctx.lines.join('\n');
    expect(text).toContain('`sudocade` is not on your PATH');
    expect(text).toContain('npm install -g sudocade');
  });

  it('never tells anyone to `npm link`', async () => {
    const outputs: string[] = [];
    for (const [agent, args, programs] of [
      ['codex', [], { codex: '/opt/bin/codex' }],
      ['claude', [], { claude: '/opt/bin/claude' }],
      ['codex', ['--dry-run', '--add-to-path'], { codex: '/opt/bin/codex' }],
    ] as const) {
      const ctx = context();
      await setupWith({ agent, args: [...args] }, ctx, deps(runner([], programs)));
      outputs.push(...ctx.lines, ...ctx.errors);
    }
    const npx = context({}, PLATFORM, ['/usr/bin/node', '/Users/me/.npm/_npx/abc/node_modules/sudocade/dist/main.js']);
    await setupWith({ agent: 'codex', args: [] }, npx, deps(runner()));
    const win = context({ USERPROFILE: 'C:\\Users\\me' }, 'win32', ['C:\\node\\node.exe', 'C:\\pkg\\dist\\main.js']);
    await setupWith({ agent: 'codex', args: ['--dry-run', '--add-to-path', '--marketplace', 'C:\\pkg'] }, win, deps(createFakeRunner([], { programs: { codex: 'C:\\bin\\codex.exe' }, platform: 'win32', strict: true })));
    outputs.push(...npx.errors, ...win.lines);
    expect(outputs.join('\n')).not.toContain('npm link');
  });
});

describe('sudocade setup codex: the copy Codex installed', () => {
  let codexHome: string;
  const cache = (version: string) => join(codexHome, 'plugins', 'cache', 'sudocade', 'sudocade-codex', version);
  const enabled = `[marketplaces.sudocade]\nsource_type = "local"\n\n[plugins."sudocade-codex@sudocade"]\nenabled = true\n`;
  let version: string;

  beforeEach(async () => {
    codexHome = join(dir, 'codex-home');
    await mkdir(codexHome);
    // This package's Codex plugin, as a clone has it.
    await cp(join(REPO, 'plugin-codex'), join(pkg, 'plugin-codex'), { recursive: true });
    version = (JSON.parse(await readFile(join(pkg, 'plugin-codex', '.codex-plugin', 'plugin.json'), 'utf8')) as { version: string }).version;
  });

  /** A fake codex: every command succeeds and changes nothing (its cache is what `install` puts there). */
  function codex(): FakeRunner {
    return createFakeRunner(
      [
        { match: ['/opt/bin/codex', '--version'], result: ok('codex-cli 0.175.0\n') },
        { match: ['/opt/bin/codex', '…'], result: ok('Added.\n') },
      ],
      { programs: { codex: '/opt/bin/codex', sudocade: '/opt/bin/sudocade' }, strict: true },
    );
  }

  /** Installs the plugin the way Codex does: a copy in its cache, enabled in config.toml. */
  async function install(from = join(pkg, 'plugin-codex')): Promise<void> {
    await rm(cache(version), { recursive: true, force: true });
    await cp(from, cache(version), { recursive: true });
    await writeFile(join(codexHome, 'config.toml'), enabled);
  }

  const setup = async (r: FakeRunner) => {
    const ctx = context({ CODEX_HOME: codexHome });
    const code = await setupWith({ agent: 'codex', args: [] }, ctx, deps(r));
    return { code, text: ctx.lines.join('\n'), errors: ctx.errors };
  };

  it('a first install adds the plugin and asks for /hooks trust', async () => {
    expect(await codexCopyState(pkg, codexHome, PLATFORM)).toEqual({ state: 'missing', version });
    const r = codex();
    const { code, text } = await setup(r);
    expect(code).toBe(0);
    expect(r.commands()).toContain(`/opt/bin/codex plugin add ${PLUGIN_IDS.codex}`);
    expect(text).toContain('trust the');
    // The CLI gets the same CODEX_HOME that was compared.
    for (const call of r.calls.filter((c) => c.kind === 'run')) expect(call.options).toMatchObject({ env: { CODEX_HOME: codexHome } });
  });

  it('adds it again when this package has a newer sudocade-codex than the cached copy, and says to re-trust', async () => {
    await install();
    // The cached copy is an older build: its writer differs.
    await writeFile(join(cache(version), 'bin', 'sudocade-report'), '#!/bin/sh\n# an older writer\n');
    expect((await codexCopyState(pkg, codexHome, PLATFORM)).state).toBe('stale');
    const r = codex();
    const { code, text } = await setup(r);
    expect(code).toBe(0);
    expect(r.commands()).toContain(`/opt/bin/codex plugin add ${PLUGIN_IDS.codex}`);
    expect(text).toContain('older copy');
    expect(text).toContain('trust them again');
    // The fake did not refresh the cache: setup says how to.
    expect(text).toContain(`codex plugin add ${PLUGIN_IDS.codex}`);
  });

  it('leaves an identical, enabled copy (and its trust) alone', async () => {
    await install();
    expect(await codexCopyState(pkg, codexHome, PLATFORM)).toEqual({ state: 'current', version });
    const r = codex();
    const { code, text } = await setup(r);
    expect(code).toBe(0);
    expect(r.commands().some((c) => c.includes('plugin add'))).toBe(false);
    expect(r.commands()).toContain(`/opt/bin/codex plugin marketplace add ${pkg}`);
    expect(text).toContain('up to date');
    expect(text).toContain('trust you gave them in /hooks stays');
  });

  it('adds a copy that is cached but not enabled', async () => {
    await install();
    await writeFile(join(codexHome, 'config.toml'), '[plugins."sudocade-codex@sudocade"]\nenabled = false\n');
    expect((await codexCopyState(pkg, codexHome, PLATFORM)).state).toBe('missing');
    const r = codex();
    await setup(r);
    expect(r.commands()).toContain(`/opt/bin/codex plugin add ${PLUGIN_IDS.codex}`);
  });

  it('says how to update from a local clone: re-trust in /hooks, and `codex plugin add`, not `marketplace upgrade`', async () => {
    const { text } = await setup(codex());
    expect(text).toContain('re-trust its hooks in /hooks');
    expect(text).toContain(`codex plugin add ${PLUGIN_IDS.codex}`);
    expect(text).toContain('`codex plugin marketplace upgrade`');
    expect(text).toContain('does not refresh a local marketplace');
  });

  it('cannot compare a remote marketplace, so leaves it to `codex plugin add`', async () => {
    expect(await codexCopyState('someone/sudocade', codexHome, PLATFORM)).toEqual({ state: 'unknown' });
    const r = codex();
    const ctx = context({ CODEX_HOME: codexHome });
    expect(await setupWith({ agent: 'codex', args: ['--marketplace', 'someone/sudocade'] }, ctx, deps(r))).toBe(0);
    expect(r.commands()).toContain(`/opt/bin/codex plugin add ${PLUGIN_IDS.codex}`);
  });

  it('reads the enabled flag from config.toml', () => {
    expect(codexPluginEnabled(enabled, PLUGIN_IDS.codex)).toBe(true);
    expect(codexPluginEnabled('[plugins."sudocade-codex@sudocade"]\nenabled = false\n', PLUGIN_IDS.codex)).toBe(false);
    expect(codexPluginEnabled('[plugins."other@x"]\nenabled = true\n[plugins."sudocade-codex@sudocade"]\n', PLUGIN_IDS.codex)).toBe(false);
    expect(codexPluginEnabled("[plugins.'sudocade-codex@sudocade']\r\nenabled=true # on\r\n", PLUGIN_IDS.codex)).toBe(true);
    expect(CODEX_PLUGIN_FILES).toContain('hooks/codex-hooks.json');
  });
});

describe('--add-to-path', () => {
  it.skipIf(WIN)('writes a shim and one marked line in the rc file, once, through a symlinked rc file', async () => {
    const real = join(dir, 'dotfiles-zshrc');
    await writeFile(real, 'alias ll="ls -l"');
    await symlink(real, join(home, '.zshrc'));
    for (let i = 0; i < 2; i++) await setupWith({ agent: 'codex', args: ['--add-to-path'] }, context(), deps(runner()));
    const rc = await readFile(real, 'utf8');
    expect(rc.startsWith('alias ll="ls -l"\n')).toBe(true);
    expect(rc.split(PATH_MARKER)).toHaveLength(2);
    expect(rc).toContain(`export PATH='${join(home, '.sudocade', 'bin')}':"$PATH"`);
    expect((await lstat(join(home, '.zshrc'))).isSymbolicLink()).toBe(true);
    const shim = join(home, '.sudocade', 'bin', 'sudocade');
    expect((await stat(shim)).mode & 0o777).toBe(0o700);
    expect(await readFile(shim, 'utf8')).toContain(`exec '/usr/local/bin/node' '${join(pkg, 'dist', 'main.js')}' "$@"`);
  });

  it.runIf(WIN)('writes both shims, and asks for the user PATH once per run', async () => {
    const said = ['added', 'already', undefined];
    const seen: string[] = [];
    for (const word of said) {
      const r = createFakeRunner([{ match: ['powershell.exe', '…'], result: word === undefined ? { code: 1 } : ok(`${word}\r\n`) }, { match: ['/opt/bin/codex', '…'], result: ok('') }], { programs: { codex: '/opt/bin/codex' } });
      const ctx = context();
      await setupWith({ agent: 'codex', args: ['--add-to-path'] }, ctx, deps(r));
      seen.push(ctx.lines.find((l) => l.includes('user PATH'))!.trim());
      const call = r.calls.find((c) => c.argv[0] === 'powershell.exe')!;
      expect(call.options).toMatchObject({ env: { SUDOCADE_ARG_BIN: join(home, 'AppData', 'Local', 'sudocade', 'bin'), SUDOCADE_ARG_KEY: 'Environment' } });
      expect(Buffer.from(call.argv.at(-1)!, 'base64').toString('utf16le')).toBe(USER_PATH_SCRIPT);
    }
    expect(seen[0]).toMatch(/^added sudocade to your user PATH/);
    expect(seen[1]).toBe('your user PATH already has sudocade');
    expect(seen[2]).toMatch(/^could not change your user PATH\. Add /);
    const bin = join(home, 'AppData', 'Local', 'sudocade', 'bin');
    expect(await readFile(join(bin, 'sudocade.cmd'), 'utf8')).toMatch(/^@echo off\r\n[\s\S]*main\.js" %\*\r\n$/);
    expect(await readFile(join(bin, 'sudocade'), 'utf8')).not.toContain('\\');
  });

  // The script runs for real, on a throwaway key instead of the user's own Environment.
  it.runIf(WIN)('puts the folder first in the stored PATH once and keeps %variables% as they are', async () => {
    const { spawnSync } = await import('node:child_process');
    const key = `Software\\SudocadeTest-${process.pid}`;
    const ps = (script: string) => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', env: { ...process.env, SUDOCADE_ARG_BIN: 'C:\\duck pond\\bin', SUDOCADE_ARG_KEY: key } }).stdout.trim();
    try {
      ps(`New-Item 'HKCU:\\${key}' -Force | Out-Null; New-ItemProperty 'HKCU:\\${key}' Path -PropertyType ExpandString -Value '%USERPROFILE%\\x;C:\\y' | Out-Null`);
      expect([ps(USER_PATH_SCRIPT), ps(USER_PATH_SCRIPT)]).toEqual(['added', 'already']);
      expect(ps(`$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('${key}'); "$($k.GetValueKind('Path')) $($k.GetValue('Path', '', 'DoNotExpandEnvironmentNames'))"`)).toBe('ExpandString C:\\duck pond\\bin;%USERPROFILE%\\x;C:\\y');
    } finally {
      ps(`Remove-Item 'HKCU:\\${key}' -Recurse -Force`);
    }
  }, 60_000);

  it('picks the rc file for the shell, and never edits one on Windows', async () => {
    expect(rcFileFor('/bin/bash', '/h', 'linux', '/h/b').file).toBe('/h/.bashrc');
    expect(rcFileFor('/bin/bash', '/h', 'darwin', '/h/b').file).toBe('/h/.bash_profile');
    expect(rcFileFor('/usr/bin/fish', '/h', 'linux', "/h/it's").line).toBe(`fish_add_path --prepend '/h/it'\\''s'`);
    expect(rcFileFor(undefined, '/h', 'linux', '/h/b').file).toBe('/h/.profile');
    // (A dry run: this machine cannot create C:\ paths.)
    const r = createFakeRunner([], { programs: { codex: 'C:\\bin\\codex.exe' }, platform: 'win32', strict: true });
    const ctx = context({ USERPROFILE: 'C:\\Users\\me' }, 'win32', ['C:\\node\\node.exe', 'C:\\pkg\\dist\\main.js']);
    expect(await setupWith({ agent: 'codex', args: ['--dry-run', '--add-to-path', '--marketplace', 'C:\\pkg'] }, ctx, deps(r))).toBe(0);
    const text = ctx.lines.join('\n');
    expect(text).toContain('would add to your user PATH: C:\\Users\\me\\AppData\\Local\\sudocade\\bin');
    expect(text).toContain('would prepare C:\\Users\\me\\AppData\\Local\\sudocade');
  });
});

describe('helpers', () => {
  it('runs Windows .cmd shims through cmd.exe only with safe arguments', () => {
    expect(agentArgv('/opt/claude', ['plugin', 'list'], 'darwin', {})).toEqual(['/opt/claude', 'plugin', 'list']);
    expect(agentArgv('C:\\npm\\claude.cmd', ['plugin', 'list'], 'win32', { ComSpec: 'C:\\Windows\\system32\\cmd.exe' })).toEqual(['C:\\Windows\\system32\\cmd.exe', '/d', '/s', '/c', 'C:\\npm\\claude.cmd', 'plugin', 'list']);
    expect(agentArgv('C:\\npm\\claude.cmd', ['plugin', 'marketplace', 'add', 'C:\\100%\\pkg'], 'win32', {})).toBeUndefined();
    expect(agentArgv('C:\\bin\\claude.exe', ['x'], 'win32', {})).toEqual(['C:\\bin\\claude.exe', 'x']);
  });

  it('recognises only the legacy claude-game hooks', () => {
    expect(isLegacyHookCommand("'/n' '/x/claude-game/dist/cli.js' hook notify")).toBe(true);
    expect(isLegacyHookCommand('claude-game-fork hook stop --extra')).toBe(false);
    expect(isLegacyHookCommand('say hook stop')).toBe(false);
    expect(stripLegacyHooks({ hooks: { Stop: [{ hooks: [{ command: 'say hi' }] }] } })).toBeUndefined();
    expect(stripLegacyHooks({ a: 1, hooks: { Stop: [{ hooks: [{ command: 'claude-game hook stop' }] }] } })).toEqual({ a: 1 });
    expect(stripLegacyHooks({ hooks: 'odd' })).toBeUndefined();
  });

  it('--pet is a stub and --help prints usage', async () => {
    const pet = context();
    expect(await setupWith({ agent: 'claude', args: ['--pet'] }, pet, deps(runner()))).toBe(0);
    expect(pet.lines.join('\n')).toContain('not available yet');
    const help = context();
    expect(await setupWith({ agent: 'codex', args: ['--help'] }, help, deps(runner()))).toBe(0);
    expect(help.lines.join('\n')).toContain('usage: sudocade setup');
    const bad = context();
    expect(await setupWith({ agent: 'codex', args: ['--bogus'] }, bad, deps(runner()))).toBe(2);
    expect(await tree(home)).toEqual([]);
  });
});
