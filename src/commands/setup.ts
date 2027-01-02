/**
 * `sudocade setup claude|codex [options]`: installs the Sudocade plugin for an agent through the agent's
 * own CLI, from the `sudocade` marketplace (.claude-plugin/marketplace.json: `sudocade` for Claude
 * Code, `sudocade-codex` for Codex), and prepares the Sudocade home (`ensureHome`, `bin/sudocade-hub`).
 *
 * - Everything it writes is under the HOME it is given (`ctx.env.HOME`, `USERPROFILE` on Windows):
 *   the Sudocade home, and through the agents' CLIs their own config. Tests pass a temp HOME and a fake
 *   runner. It is idempotent: a second run finds everything in place and changes nothing.
 * - It never edits a shell rc file unless `--add-to-path` is given, and then only appends one marked
 *   line, once.
 * - Once the new plugin is in, it retires older installs, unless `--keep-legacy` is given: this app's plugins
 *   under its names from before (LEGACY_IDS), and for Claude the claude-game install (its plugin,
 *   its marketplace, and the `claude-game … hook <event>` settings hooks, with a backup). Two of them
 *   side by side would both want `/play` and report every session twice.
 * - Codex: Codex runs plugin hooks only once the person trusts them in `/hooks`, and asks again
 *   whenever the hooks change (trust is kept per hook bundle); setup says so. Codex installs a copy of
 *   the plugin (`<CODEX_HOME>/plugins/cache/sudocade/sudocade-codex/<version>/`), and
 *   `codex plugin marketplace upgrade` does not refresh a local marketplace: setup compares the copy
 *   with this package's plugin-codex/ and runs `codex plugin add` again when they differ (or when it
 *   is not installed and enabled), and leaves an identical copy, and its trust, alone.
 *   `!sudocade` (the zero-token way to open the hub from Codex) needs `sudocade` on PATH.
 * - `--pet` is reserved for the desktop pet (a later phase) and only says so.
 */

import { appendFile, lstat, mkdir, readFile, realpath, stat } from 'node:fs/promises';
import type { AtomicWriter } from '../hub/contracts/home.js';
import { basenameOf, dirnameOf, isAbsolutePath, joinPath } from '../hub/contracts/home.js';
import { cmdArgProblems, commandOk, describeResult, isWindowsBatch, quoteCmdArg, type CommandResult, type CommandRunner } from '../hub/contracts/runner.js';
import { createAtomicWriter, currentUid, ensureHome, homeEnvOf, importOldHome, installLauncher, pathsFor, shQuote } from '../hub/home/index.js';
import type { SetupArgs } from './dispatch.js';
import type { CommandContext } from './io.js';

/** The marketplace name (.claude-plugin/marketplace.json). */
export const MARKETPLACE = 'sudocade';
/** What each agent installs from it. */
export const PLUGIN_IDS = Object.freeze({ claude: `sudocade@${MARKETPLACE}`, codex: `sudocade-codex@${MARKETPLACE}` });
/** What older installs are called, newest first: Shellduck, Ducky Games, claude-game. Setup retires them. */
export const LEGACY_IDS = Object.freeze({
  claude: Object.freeze(['ducky@shellduck', 'ducky@ducky-games', 'arcade@claude-game-arcade']),
  codex: Object.freeze(['ducky-codex@shellduck', 'ducky@shellduck', 'ducky-codex@ducky-games', 'ducky@ducky-games']),
});
/** Their marketplaces. */
export const LEGACY_MARKETPLACES = Object.freeze(['shellduck', 'ducky-games', 'claude-game-arcade']);
/** The line `--add-to-path` puts before its PATH line (and looks for, to add it once). */
export const PATH_MARKER = '# Sudocade: sudocade on PATH (added by `sudocade setup --add-to-path`)';
/** The files of plugin-codex/ that Codex's cached copy must match (the hooks, their writer, the manifest). */
export const CODEX_PLUGIN_FILES = Object.freeze(['.codex-plugin/plugin.json', 'hooks/codex-hooks.json', 'bin/sudocade-report', 'bin/sudocade-report.mjs', 'bin/sudocade-report.cmd']);
/** How to get `sudocade` onto PATH. */
export const GET_SUDOCADE = 'run `npm install -g sudocade`';
/** Timeouts: agent CLIs that may clone a marketplace, and quick queries. */
export const SETUP_TIMEOUTS = Object.freeze({ install: 180_000, query: 20_000 });

/** `sudocade setup` options. */
export interface SetupOptions {
  readonly help: boolean;
  /** Print what would happen; change nothing and run no agent command. */
  readonly dryRun: boolean;
  /** Where the marketplace comes from (path, owner/repo or git URL); default: this package. */
  readonly marketplace?: string;
  /** Claude Code install scope. */
  readonly scope: 'user' | 'project' | 'local';
  readonly addToPath: boolean;
  readonly keepLegacy: boolean;
  readonly pet: boolean;
}

/** The usage text. */
export const SETUP_USAGE = [
  'usage: sudocade setup claude|codex [options]',
  '  --dry-run, --print       show what would happen; change nothing',
  '  --marketplace <source>   install from this marketplace (path, owner/repo or git URL)',
  '  --scope user|project|local  Claude Code install scope (default user)',
  '  --add-to-path            put sudocade on PATH: a shim in the Sudocade home and one line in your shell rc file',
  '  --keep-legacy            leave older installs (Shellduck, Ducky Games, claude-game) alone',
  '  --pet                    the desktop pet (not available yet)',
].join('\n');

/** Parses the options after `setup <agent>`. */
export function parseSetupOptions(args: readonly string[]): { readonly ok: true; readonly options: SetupOptions } | { readonly ok: false; readonly error: string } {
  let options: SetupOptions = { help: false, dryRun: false, scope: 'user', addToPath: false, keepLegacy: false, pet: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const [flag, inline] = a.startsWith('--') && a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
    const value = (): string | undefined => inline ?? args[++i];
    switch (flag) {
      case '-h':
      case '--help':
        options = { ...options, help: true };
        break;
      case '--dry-run':
      case '--print':
        options = { ...options, dryRun: true };
        break;
      case '--add-to-path':
        options = { ...options, addToPath: true };
        break;
      case '--keep-legacy':
        options = { ...options, keepLegacy: true };
        break;
      case '--pet':
        options = { ...options, pet: true };
        break;
      case '--marketplace': {
        const v = value();
        if (v === undefined || v.trim() === '' || v.startsWith('-')) return { ok: false, error: '--marketplace needs a source' };
        options = { ...options, marketplace: v };
        break;
      }
      case '--scope': {
        const v = value();
        if (v !== 'user' && v !== 'project' && v !== 'local') return { ok: false, error: '--scope must be user, project or local' };
        options = { ...options, scope: v };
        break;
      }
      default:
        return { ok: false, error: `unknown option ${JSON.stringify(a.slice(0, 40))}` };
    }
  }
  return { ok: true, options };
}

/** What setup needs besides the command context (tests pass fakes). */
export interface SetupDeps {
  readonly runner: CommandRunner;
  readonly writer: AtomicWriter;
  readonly uid?: number;
}

/** Runs `sudocade setup`; resolves to the exit code (0 done, 1 failed, 2 bad arguments). */
export async function runSetup(args: SetupArgs, ctx: CommandContext): Promise<number> {
  const { createNodeRunner } = await import('../hub/windows/index.js');
  const uid = currentUid();
  return setupWith(args, ctx, { runner: createNodeRunner(), writer: createAtomicWriter(), ...(uid !== undefined ? { uid } : {}) });
}

/** The folder holding `.claude-plugin/marketplace.json` above the running script, if any. */
export async function findPackageRoot(self: readonly string[], platform: string): Promise<string | undefined> {
  const script = [...self].reverse().find((part) => /\.(m?js|ts|tsx)$/i.test(part) && isAbsolutePath(part, platform));
  if (script === undefined) return undefined;
  let dir = dirnameOf(script);
  for (let depth = 0; depth < 4 && dir !== '' && dir !== dirnameOf(dir); depth++, dir = dirnameOf(dir)) {
    const text = await readFile(joinPath(platform, dir, '.claude-plugin', 'marketplace.json'), 'utf8').catch(() => undefined);
    if (text !== undefined && text.includes(`"${MARKETPLACE}"`)) return dir;
  }
  return undefined;
}

/** True when `self` runs from npx's throwaway cache, which must not become a plugin source. */
export function isNpxCache(self: readonly string[]): boolean {
  return self.some((part) => /[\\/]_npx[\\/]/.test(part));
}

/** `sudocade setup` with its dependencies. */
export async function setupWith(args: SetupArgs, ctx: CommandContext, deps: SetupDeps): Promise<number> {
  const out = (line: string): void => ctx.io.out(line);
  const parsed = parseSetupOptions(args.args);
  if (!parsed.ok) {
    ctx.io.err(`sudocade setup: ${parsed.error}`);
    ctx.io.err(SETUP_USAGE);
    return 2;
  }
  const o = parsed.options;
  if (o.help) {
    out(SETUP_USAGE);
    return 0;
  }
  if (o.pet) {
    out('sudocade setup --pet: the desktop pet is not available yet. Nothing was changed.');
    return 0;
  }
  const { platform } = ctx;
  const home = platform === 'win32' ? (ctx.env.USERPROFILE ?? ctx.env.HOME) : ctx.env.HOME;
  if (home === undefined || !isAbsolutePath(home, platform)) {
    ctx.io.err('sudocade setup: cannot find your home folder (HOME is not set to an absolute path).');
    return 1;
  }
  const source = o.marketplace ?? (isNpxCache(ctx.self) ? undefined : await findPackageRoot(ctx.self, platform));
  if (source === undefined) {
    ctx.io.err(
      isNpxCache(ctx.self)
        ? `sudocade setup: sudocade is running from npx, whose files do not last. To install it, ${GET_SUDOCADE}, then run \`sudocade setup ${args.agent}\` again, or pass --marketplace <owner/repo>.`
        : 'sudocade setup: cannot find the Sudocade marketplace next to this sudocade. Pass --marketplace <path or owner/repo>.',
    );
    return 1;
  }
  const agentName = args.agent === 'claude' ? 'Claude Code' : 'Codex';
  out(`Sudocade setup for ${agentName}${o.dryRun ? ' (dry run: nothing is changed)' : ''}`);

  // The Sudocade home and its hub launcher.
  const host = { env: ctx.env, platform, homedir: home, ...(deps.uid !== undefined ? { uid: deps.uid } : {}) };
  const paths = pathsFor(host);
  if (o.dryRun) out(`  would prepare ${paths.home} and ${paths.launcher}`);
  else {
    const imported = await importOldHome(homeEnvOf(host));
    if (imported.kind === 'failed') {
      ctx.io.err(`sudocade setup: ${imported.message}`);
      return 1;
    }
    if (imported.kind === 'imported') out(`  your duck, saves and settings: copied from ${imported.from} (left there as a backup)`);
    const check = await ensureHome(paths, { platform, ...(deps.uid !== undefined ? { uid: deps.uid } : {}) });
    if (!check.ok) {
      for (const p of check.problems) ctx.io.err(`sudocade setup: ${p}`);
      return 1;
    }
    const launcher = ctx.self.length > 0 ? await installLauncher(paths, platform, { kind: 'self', self: ctx.self }, deps.writer) : undefined;
    out(`  Sudocade home: ${paths.home}${launcher?.ok === false ? ` (launcher not written: ${launcher.reason})` : ''}`);
  }

  // The agent's CLI.
  const program = args.agent;
  const resolved = await deps.runner.which(program);
  if (resolved === undefined) {
    ctx.io.err(`sudocade setup: ${agentName} is not installed here (no \`${program}\` on PATH). Install it, then run \`sudocade setup ${program}\` again.`);
    return 1;
  }
  // The agent CLI writes its config under the same home setup reads (CODEX_HOME / CLAUDE_CONFIG_DIR when set).
  const codexHome = ctx.env.CODEX_HOME !== undefined && isAbsolutePath(ctx.env.CODEX_HOME, platform) ? ctx.env.CODEX_HOME : joinPath(platform, home, '.codex');
  const configDir = ctx.env.CLAUDE_CONFIG_DIR !== undefined && isAbsolutePath(ctx.env.CLAUDE_CONFIG_DIR, platform) ? { CLAUDE_CONFIG_DIR: ctx.env.CLAUDE_CONFIG_DIR } : {};
  const childEnv = {
    ...(platform === 'win32' ? { USERPROFILE: home } : { HOME: home }),
    ...(args.agent === 'codex' && ctx.env.CODEX_HOME !== undefined ? { CODEX_HOME: codexHome } : {}),
    ...(args.agent === 'claude' ? configDir : {}),
  };
  const run = async (cliArgs: readonly string[], timeoutMs: number): Promise<CommandResult> => {
    const argv = agentArgv(resolved, cliArgs, platform, ctx.env);
    if (argv === undefined) return { code: null, signal: null, stdout: '', stderr: 'an argument cannot pass through cmd.exe safely', timedOut: false, error: 'bad-argv' };
    return deps.runner.run(argv, { timeoutMs, env: childEnv });
  };
  const step = async (label: string, cliArgs: readonly string[], timeoutMs = SETUP_TIMEOUTS.install): Promise<boolean> => {
    if (o.dryRun) {
      out(`  would run: ${program} ${cliArgs.join(' ')}`);
      return true;
    }
    let r = await run(cliArgs, timeoutMs);
    // Codex refuses to re-point a marketplace ("already added from a different source", e.g. after
    // sudocade moved or was installed from elsewhere); Claude Code re-points it itself. It is ours: re-point it.
    if (!commandOk(r) && cliArgs[1] === 'marketplace' && cliArgs[2] === 'add' && /different source/i.test(`${r.stderr}\n${r.stdout}`)) {
      const removed = await run(['plugin', 'marketplace', 'remove', MARKETPLACE], timeoutMs);
      if (commandOk(removed)) {
        out(`  marketplace: ${MARKETPLACE} pointed elsewhere; moved it to ${cliArgs[3] ?? 'this package'}`);
        r = await run(cliArgs, timeoutMs);
      }
    }
    // Claude Code keeps a folder under the name it was first added with, so a clone added before the
    // rename stays e.g. `shellduck` and has no `sudocade@sudocade`: remove that name and add it again.
    const old = o.keepLegacy || !commandOk(r) ? undefined : LEGACY_MARKETPLACES.find((m) => r.stdout.includes(`"marketplace":"${m}"`));
    if (old !== undefined && commandOk(await run(['plugin', 'marketplace', 'remove', old], timeoutMs))) {
      out(`  removed the old marketplace ${old}`);
      r = await run(cliArgs, timeoutMs);
    }
    if (commandOk(r)) {
      out(`  ${label}: ${lastLineMessage(r.stdout) ?? 'done'}`);
      return true;
    }
    const why = lastLine(r.stderr) || lastLine(r.stdout);
    ctx.io.err(`sudocade setup: ${label} failed (${describeResult([program], r)})${why !== '' ? `: ${why}` : ''}`);
    return false;
  };

  if (!o.dryRun) {
    const version = await run(['--version'], SETUP_TIMEOUTS.query);
    if (commandOk(version)) out(`  ${agentName} ${firstLine(version.stdout)}`);
  }

  let ok = true;
  let codexCopy: CodexCopy | undefined;
  if (args.agent === 'claude') {
    ok = (await step('marketplace', ['plugin', 'marketplace', 'add', source, '--scope', o.scope, '--json'])) && (await step('plugin', ['plugin', 'install', PLUGIN_IDS.claude, '--scope', o.scope, '--json']));
  } else {
    codexCopy = await codexCopyState(source, codexHome, platform);
    ok = await step('marketplace', ['plugin', 'marketplace', 'add', source]);
    if (ok && codexCopy.state === 'current') out(`  plugin: ${PLUGIN_IDS.codex} ${codexCopy.version ?? ''} is installed and up to date`.replace(/ +$/, ''));
    else if (ok) {
      if (codexCopy.state === 'stale') out(`  plugin: Codex has an older copy of ${PLUGIN_IDS.codex}; adding it again`);
      ok = await step('plugin', ['plugin', 'add', PLUGIN_IDS.codex]);
      if (ok && !o.dryRun && codexCopy.state !== 'unknown' && (await codexCopyState(source, codexHome, platform)).state !== 'current') {
        out(`  Note: Codex's copy of ${PLUGIN_IDS.codex} still differs from ${joinPath(platform, source, 'plugin-codex')}. Run \`codex plugin add ${PLUGIN_IDS.codex}\` to refresh it.`);
      }
    }
  }
  if (!ok) return 1;
  // After the new plugin is in place: a failed install above leaves the old one working.
  if (!o.keepLegacy) {
    if (args.agent === 'claude') await retireLegacyClaude(ctx, o.dryRun, home, run, deps.writer);
    else await retireLegacyCodex(ctx, o.dryRun, codexHome, run);
  }

  if (o.addToPath) await addToPath(ctx, o.dryRun, home, paths.bin, deps.writer, deps.runner);
  const onPath = o.addToPath || (await deps.runner.which('sudocade')) !== undefined;

  out('');
  if (args.agent === 'claude') {
    out('Done. In Claude Code, type /play (or /sudocade) to open Sudocade: it uses no tokens.');
    out('Sessions already running pick the plugin up after /reload-plugins or a restart.');
  } else {
    const trust =
      codexCopy?.state === 'current'
        ? ['  1. Nothing changed in the hooks, so the trust you gave them in /hooks stays. (Not trusted yet? Start', '     Codex, type /hooks, and trust the seven Sudocade hooks.)']
        : codexCopy?.state === 'stale'
          ? ['  1. The hooks changed, so Codex asks you to trust them again: start Codex, type /hooks, and trust the', '     seven Sudocade hooks.']
          : ['  1. Codex runs a plugin\'s hooks only after you trust them: start Codex, type /hooks, and trust the', '     seven Sudocade hooks.'];
    out(o.dryRun ? 'Then, in Codex:' : 'Done. Two things to finish in Codex:');
    for (const line of trust) out(line);
    out('     Each runs sudocade-report, which writes one small file per event to');
    out(`     ${paths.inbox} so the hub can show the session as working, done or waiting for you.`);
    out('  2. Type !sudocade in Codex to open the hub. Codex adds its one-line output to your next turn, nothing else.');
    out(`Updating: after each sudocade-codex update, re-trust its hooks in /hooks. From a local clone, update with`);
    out(`  \`sudocade setup codex\` (or \`codex plugin add ${PLUGIN_IDS.codex}\`); \`codex plugin marketplace upgrade\``);
    out('  does not refresh a local marketplace.');
  }
  if (!onPath) out(`Note: \`sudocade\` is not on your PATH. To put it there, ${GET_SUDOCADE}, or run \`sudocade setup ${args.agent} --add-to-path\`.`);
  return 0;
}

/** Codex's installed copy of sudocade-codex against this package's plugin-codex/. */
export interface CodexCopy {
  /**
   * `current`: installed, enabled and identical; `stale`: installed but different (an older
   * version); `missing`: not installed or not enabled; `unknown`: the marketplace is not a local
   * folder with plugin-codex/ (`codex plugin add` then decides).
   */
  readonly state: 'current' | 'stale' | 'missing' | 'unknown';
  /** The version in plugin-codex/.codex-plugin/plugin.json. */
  readonly version?: string;
}

/** Compares `<codexHome>/plugins/cache/sudocade/sudocade-codex/<version>/` with `<source>/plugin-codex/`. */
export async function codexCopyState(source: string, codexHome: string, platform: string): Promise<CodexCopy> {
  const plugin = joinPath(platform, source, 'plugin-codex');
  const manifest = await readFile(joinPath(platform, plugin, '.codex-plugin', 'plugin.json'), 'utf8').catch(() => undefined);
  if (manifest === undefined) return { state: 'unknown' };
  let version: string | undefined;
  try {
    const v = (JSON.parse(manifest) as { version?: unknown }).version;
    version = typeof v === 'string' && /^[0-9A-Za-z.+-]{1,64}$/.test(v) && !v.includes('..') ? v : undefined;
  } catch {
    version = undefined;
  }
  if (version === undefined) return { state: 'unknown' };
  const config = await readFile(joinPath(platform, codexHome, 'config.toml'), 'utf8').catch(() => '');
  if (!codexPluginEnabled(config, PLUGIN_IDS.codex)) return { state: 'missing', version };
  const cache = joinPath(platform, codexHome, 'plugins', 'cache', MARKETPLACE, 'sudocade-codex', version);
  let installed = false;
  let same = true;
  for (const rel of CODEX_PLUGIN_FILES) {
    const parts = rel.split('/');
    const [want, have] = await Promise.all([readFile(joinPath(platform, plugin, ...parts)).catch(() => undefined), readFile(joinPath(platform, cache, ...parts)).catch(() => undefined)]);
    if (have !== undefined) installed = true;
    if (want === undefined || have === undefined || !want.equals(have)) same = false;
  }
  if (!installed) return { state: 'missing', version };
  return { state: same ? 'current' : 'stale', version };
}

/** True when config.toml has `[plugins."<id>"]` with `enabled = true`. */
export function codexPluginEnabled(configToml: string, id: string): boolean {
  let inSection = false;
  for (const raw of configToml.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (line.startsWith('[')) {
      inSection = line === `[plugins."${id}"]` || line === `[plugins.'${id}']`;
      continue;
    }
    if (inSection && /^enabled\s*=\s*true$/.test(line)) return true;
  }
  return false;
}

/** argv for the agent CLI at `program`; Windows .cmd shims go through cmd.exe when every argument is safe there. */
export function agentArgv(program: string, args: readonly string[], platform: string, env: Readonly<Record<string, string | undefined>>): string[] | undefined {
  if (platform !== 'win32' || !isWindowsBatch(program)) return [program, ...args];
  if ([program, ...args].some((a) => cmdArgProblems(a) !== undefined)) return undefined;
  const comspec = env.ComSpec ?? env.COMSPEC;
  const cmd = comspec !== undefined && /^[A-Za-z]:\\/.test(comspec) && cmdArgProblems(comspec) === undefined ? comspec : 'cmd.exe';
  return [cmd, '/d', '/s', '/c', program, ...args];
}

/** The last non-empty line (where CLIs put the error after any warnings), cut short. */
function lastLine(text: string): string {
  return (text.split(/\r?\n/).filter((l) => l.trim() !== '').at(-1) ?? '').trim().slice(0, 200);
}

function firstLine(text: string): string {
  return (text.split(/\r?\n/).find((l) => l.trim() !== '') ?? '').trim().slice(0, 200);
}

/** The `message` of a `--json` result line, or the last plain line. */
function lastLineMessage(stdout: string): string | undefined {
  const lines = stdout.split(/\r?\n/).filter((l) => l.trim() !== '');
  const last = lines.at(-1);
  if (last === undefined) return undefined;
  try {
    const parsed = JSON.parse(last) as { message?: unknown };
    if (typeof parsed.message === 'string') return firstLine(parsed.message);
  } catch {
    // Not JSON: the CLI's own line.
  }
  return firstLine(last);
}

type Run = (args: readonly string[], timeoutMs: number) => Promise<CommandResult>;

/** Ids in a `--json` list (`[{ id | name }]`), or undefined when the output is not one. */
function listedIds(r: CommandResult): { id: string; scope?: string }[] | undefined {
  if (!commandOk(r)) return undefined;
  try {
    const value: unknown = JSON.parse(r.stdout);
    if (!Array.isArray(value)) return undefined;
    return value.flatMap((v: unknown) => {
      if (v === null || typeof v !== 'object') return [];
      const rec = v as { id?: unknown; name?: unknown; scope?: unknown };
      const id = typeof rec.id === 'string' ? rec.id : typeof rec.name === 'string' ? rec.name : undefined;
      return id === undefined ? [] : [{ id, ...(typeof rec.scope === 'string' ? { scope: rec.scope } : {}) }];
    });
  } catch {
    return undefined;
  }
}

/** A legacy settings hook: what `claude-game setup` wrote (src/core/install.ts `isOurs`). */
export function isLegacyHookCommand(command: unknown): boolean {
  return typeof command === 'string' && command.includes('claude-game') && / hook (prompt|stop|notify|end)$/.test(command);
}

/** `settings` without legacy hooks, or undefined when it has none. */
export function stripLegacyHooks(settings: Record<string, unknown>): Record<string, unknown> | undefined {
  const hooks = settings.hooks;
  if (hooks === null || typeof hooks !== 'object' || Array.isArray(hooks)) return undefined;
  let changed = false;
  const kept: Record<string, unknown> = {};
  for (const [event, groups] of Object.entries(hooks as Record<string, unknown>)) {
    if (!Array.isArray(groups)) {
      kept[event] = groups;
      continue;
    }
    const next = groups.flatMap((g: unknown) => {
      if (g === null || typeof g !== 'object' || !Array.isArray((g as { hooks?: unknown }).hooks)) return [g];
      const list = (g as { hooks: unknown[] }).hooks;
      const rest = list.filter((h) => !isLegacyHookCommand((h as { command?: unknown } | null)?.command));
      if (rest.length === list.length) return [g];
      changed = true;
      return rest.length > 0 ? [{ ...(g as object), hooks: rest }] : [];
    });
    if (next.length > 0) kept[event] = next;
  }
  if (!changed) return undefined;
  const { hooks: _old, ...others } = settings;
  return Object.keys(kept).length > 0 ? { ...others, hooks: kept } : others;
}

/** Removes this app's Codex plugins and marketplaces under its older names, those config.toml lists. */
async function retireLegacyCodex(ctx: CommandContext, dryRun: boolean, codexHome: string, run: Run): Promise<void> {
  const out = (line: string): void => ctx.io.out(line);
  const config = await readFile(joinPath(ctx.platform, codexHome, 'config.toml'), 'utf8').catch(() => '');
  const sections = new Set(config.split(/\r?\n/).map((l) => l.replace(/#.*$/, '').trim().replace(/'/g, '"')));
  const jobs: { readonly what: string; readonly args: readonly string[] }[] = [
    ...LEGACY_IDS.codex.filter((id) => sections.has(`[plugins."${id}"]`)).map((id) => ({ what: `plugin ${id}`, args: ['plugin', 'remove', id] })),
    ...LEGACY_MARKETPLACES.filter((m) => sections.has(`[marketplaces.${m}]`) || sections.has(`[marketplaces."${m}"]`)).map((m) => ({ what: `marketplace ${m}`, args: ['plugin', 'marketplace', 'remove', m] })),
  ];
  for (const job of jobs) {
    if (dryRun) {
      out(`  would remove the old ${job.what}`);
      continue;
    }
    const r = await run(job.args, SETUP_TIMEOUTS.install);
    out(commandOk(r) ? `  removed the old ${job.what}` : `  could not remove the old ${job.what} (${describeResult(['codex'], r)})`);
  }
}

/** Uninstalls the older plugins and marketplaces and strips the legacy settings hooks (backup first). */
async function retireLegacyClaude(ctx: CommandContext, dryRun: boolean, home: string, run: Run, writer: AtomicWriter): Promise<void> {
  const out = (line: string): void => ctx.io.out(line);
  if (dryRun) out(`  would remove older plugins (${LEGACY_IDS.claude.join(', ')}) and claude-game settings hooks, if present`);
  else {
    const plugins = listedIds(await run(['plugin', 'list', '--json'], SETUP_TIMEOUTS.query)) ?? [];
    for (const p of plugins.filter((x) => LEGACY_IDS.claude.includes(x.id))) {
      const r = await run(['plugin', 'uninstall', p.id, '--scope', p.scope ?? 'user', '--json'], SETUP_TIMEOUTS.install);
      out(commandOk(r) ? `  removed the old plugin ${p.id}` : `  could not remove the old plugin ${p.id} (${describeResult(['claude'], r)})`);
    }
    const markets = listedIds(await run(['plugin', 'marketplace', 'list', '--json'], SETUP_TIMEOUTS.query)) ?? [];
    for (const m of LEGACY_MARKETPLACES.filter((name) => markets.some((x) => x.id === name))) {
      const r = await run(['plugin', 'marketplace', 'remove', m], SETUP_TIMEOUTS.install);
      if (commandOk(r)) out(`  removed the old marketplace ${m}`);
    }
  }
  const configDir = ctx.env.CLAUDE_CONFIG_DIR !== undefined && isAbsolutePath(ctx.env.CLAUDE_CONFIG_DIR, ctx.platform) ? ctx.env.CLAUDE_CONFIG_DIR : joinPath(ctx.platform, home, '.claude');
  const file = joinPath(ctx.platform, configDir, 'settings.json');
  const text = await readFile(file, 'utf8').catch(() => undefined);
  if (text === undefined) return;
  let settings: unknown;
  try {
    settings = JSON.parse(text);
  } catch {
    out(`  ${file} is not valid JSON; left as it is`);
    return;
  }
  if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) return;
  const stripped = stripLegacyHooks(settings as Record<string, unknown>);
  if (stripped === undefined) return;
  if (dryRun) {
    out(`  would remove the legacy claude-game hooks from ${file}`);
    return;
  }
  // A settings.json managed by a dotfile manager is a symlink: write the file it points to (the
  // atomic rename would otherwise replace the link with a plain file), and keep its mode.
  const linked = await lstat(file).then((st) => st.isSymbolicLink(), () => false);
  const target = linked ? await realpath(file).catch(() => file) : file;
  const mode = await stat(target).then((st) => st.mode & 0o777, () => 0o600);
  const backup = `${file}.sudocade-setup.bak`;
  await writer.writeFile(backup, text, { mode: 0o600 });
  await writer.writeFile(target, `${JSON.stringify(stripped, null, 2)}\n`, { mode });
  out(`  removed the legacy claude-game hooks from ${target === file ? file : `${file} (${target})`} (backup: ${basenameOf(backup)})`);
}

/** The rc file for the person's shell, and the line that puts `bin` on PATH in it. */
export function rcFileFor(shell: string | undefined, home: string, platform: string, bin: string): { readonly file: string; readonly line: string } {
  const name = basenameOf(shell ?? '');
  if (name === 'fish') return { file: joinPath(platform, home, '.config', 'fish', 'conf.d', 'sudocade.fish'), line: `fish_add_path --prepend ${shQuote(bin)}` };
  const line = `export PATH=${shQuote(bin)}:"$PATH"`;
  if (name === 'zsh') return { file: joinPath(platform, home, '.zshrc'), line };
  if (name === 'bash') return { file: joinPath(platform, home, platform === 'darwin' ? '.bash_profile' : '.bashrc'), line };
  return { file: joinPath(platform, home, '.profile'), line };
}

/**
 * Puts $env:SUDOCADE_ARG_BIN first in the user's own PATH, once. It edits the stored text, so entries
 * such as %USERPROFILE%\bin stay as they are, and tells running programs (setting any user variable
 * through .NET sends the notice). Prints "added" or "already".
 */
export const USER_PATH_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$bin = $env:SUDOCADE_ARG_BIN',
  '$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($env:SUDOCADE_ARG_KEY)',
  "$old = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')",
  "$parts = @($old -split ';' | Where-Object { $_ -ne '' })",
  "if (@($parts | Where-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\\') -ieq $bin.TrimEnd('\\') }).Count -gt 0) { 'already'; exit 0 }",
  "$kind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }",
  "$key.SetValue('Path', ((@($bin) + $parts) -join ';'), $kind)",
  "[Environment]::SetEnvironmentVariable('SUDOCADE_PATH_NOTICE', $null, 'User')",
  "'added'",
].join('\n');

/** `--add-to-path` on Windows: `sudocade.cmd` (and `sudocade` for Git Bash) in `<home>\bin`, and that folder in the user's PATH. */
async function addToWindowsPath(ctx: CommandContext, dryRun: boolean, bin: string, writer: AtomicWriter, runner: CommandRunner): Promise<void> {
  const out = (line: string): void => ctx.io.out(line);
  if (ctx.self.length === 0) return;
  const words = ctx.self.map(quoteCmdArg);
  const byHand = `Add ${bin} to your user PATH in Settings > System > About > Advanced system settings, or ${GET_SUDOCADE}.`;
  if (words.some((w) => w === undefined)) {
    out(`  could not write a sudocade command for ${ctx.self.join(' ')}: ${GET_SUDOCADE}`);
    return;
  }
  const shims = [
    { file: joinPath(ctx.platform, bin, 'sudocade.cmd'), text: ['@echo off', 'rem Sudocade: runs sudocade (written by `sudocade setup --add-to-path`).', `${words.join(' ')} %*`, ''].join('\r\n') },
    { file: joinPath(ctx.platform, bin, 'sudocade'), text: ['#!/bin/sh', '# Sudocade: runs sudocade (written by `sudocade setup --add-to-path`).', `exec ${ctx.self.map((w) => shQuote(w.replace(/\\/g, '/'))).join(' ')} "$@"`, ''].join('\n') },
  ];
  if (dryRun) {
    for (const s of shims) out(`  would write ${s.file}`);
    out(`  would add to your user PATH: ${bin}`);
    return;
  }
  for (const s of shims) if ((await readFile(s.file, 'utf8').catch(() => undefined)) !== s.text) await writer.writeFile(s.file, s.text, { mode: 0o700 });
  const r = await runner.run(['powershell.exe', '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(USER_PATH_SCRIPT, 'utf16le').toString('base64')], {
    timeoutMs: SETUP_TIMEOUTS.query,
    cleanEnv: true,
    env: { SUDOCADE_ARG_BIN: bin, SUDOCADE_ARG_KEY: 'Environment' },
  });
  const said = commandOk(r) ? r.stdout.trim() : '';
  if (said === 'already') out('  your user PATH already has sudocade');
  else if (said === 'added') out('  added sudocade to your user PATH (open a new terminal to use it)');
  else out(`  could not change your user PATH. ${byHand}`);
}

/** `--add-to-path`: a `sudocade` shim in `<home>/bin` and one marked line in the rc file (once). */
async function addToPath(ctx: CommandContext, dryRun: boolean, home: string, bin: string, writer: AtomicWriter, runner: CommandRunner): Promise<void> {
  const out = (line: string): void => ctx.io.out(line);
  if (ctx.platform === 'win32') {
    await addToWindowsPath(ctx, dryRun, bin, writer, runner);
    return;
  }
  if (ctx.self.length === 0) return;
  const shim = joinPath(ctx.platform, bin, 'sudocade');
  const shimText = ['#!/bin/sh', '# Sudocade: runs sudocade (written by `sudocade setup --add-to-path`).', `exec ${ctx.self.map(shQuote).join(' ')} "$@"`, ''].join('\n');
  const { file, line } = rcFileFor(ctx.env.SHELL, home, ctx.platform, bin);
  const current = await readFile(file, 'utf8').catch(() => '');
  const has = current.includes(PATH_MARKER);
  if (dryRun) {
    out(`  would write ${shim}`);
    if (!has) out(`  would add to ${file}: ${line}`);
    return;
  }
  if ((await readFile(shim, 'utf8').catch(() => undefined)) !== shimText) await writer.writeFile(shim, shimText, { mode: 0o700 });
  if (has) {
    out(`  ${file} already puts sudocade on PATH`);
    return;
  }
  await mkdir(dirnameOf(file), { recursive: true });
  // Appending keeps the file's owner, mode and any symlink (dotfile managers) as they are.
  await appendFile(file, `${current === '' || current.endsWith('\n') ? '' : '\n'}\n${PATH_MARKER}\n${line}\n`);
  out(`  added sudocade to PATH in ${file} (open a new terminal to use it)`);
}
