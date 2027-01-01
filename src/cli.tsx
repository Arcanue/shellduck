/**
 * The legacy Ink CLI: the classic games (0.2's games, until they are ported to the new engine), their
 * menu (`sudocade play`), settings and config, and the old hooks' entry points. src/main.ts routes here
 * every command line it does not own itself; it also stays reachable as dist/cli.js, because hooks
 * written by older installs point at that file.
 */
import pkg from '../package.json' with { type: 'json' };
import { coerceConfigValue, DEFAULT_CONFIG, loadConfig, saveConfig, type Config } from './core/config.js';
import type { HookEvent } from './core/hooks.js';

// React in development mode records a performance measure for every render and never frees them,
// which leaks memory fast in games that redraw every frame. React and Ink are loaded lazily below,
// so setting this here (before any import of them) puts them in production mode.
process.env.NODE_ENV ??= 'production';

/** The package version (the same as `sudocade --version`). */
const VERSION: string = pkg.version;

/**
 * What `setup`, `install` and `plugin` say now that `sudocade setup` installs the plugins. No old product
 * name in it: Sudocade is the only name the CLI uses (CL-04).
 */
const SETUP_MOVED = [
  '  The old setup has moved: the Sudocade plugin replaces the old hooks, tmux split and auto-open.',
  '    sudocade setup claude    /play in Claude Code (and removes the old hooks and plugin)',
  '    sudocade setup codex     !sudocade and session status for Codex',
].join('\n');

/** What `sudocade desktop` / `sudocade launcher` say: the old app-launcher entry is retired (CL-04). */
const LAUNCHER_RETIRED =
  '  The app-launcher entry is retired: `sudocade` (or `sudocade open`) opens Sudocade in its own window. `sudocade desktop remove` removes an old entry.';

/** The message for a game id the classic games do not know. */
const unknownGameText = (id: string): string => `Unknown game "${id}". Run \`sudocade list\`.`;

/** The Sudocade help (one help for the whole CLI, src/commands/dispatch.ts). */
async function printHelp(): Promise<void> {
  const { sudocadeHelp } = await import('./commands/dispatch.js');
  console.log(sudocadeHelp(VERSION));
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);

  switch (cmd) {
    case 'hook': {
      const { runHook } = await import('./core/hooks.js');
      try {
        await runHook(rest[0] as HookEvent, { fromPlugin: rest.includes('--from-plugin') });
      } catch {
        /* hooks must never break Claude Code */
      }
      process.exit(0);
    }
    case 'setup':
    case 'install': {
      console.log(SETUP_MOVED);
      process.exitCode = 1;
      return;
    }
    case 'uninstall': {
      const { uninstallHooks } = await import('./core/install.js');
      const r = uninstallHooks();
      console.log(`  ✻ old hooks removed from ${r.file}`);
      const { removeLauncher } = await import('./core/desktop.js');
      if (removeLauncher()) console.log('  ✻ old app-launcher entry removed');
      const { uninstallPlugin } = await import('./core/plugin.js');
      if (uninstallPlugin().ok) console.log('  ✻ old /play plugin removed from Claude Code');
      console.log('  (This removes the old 0.2 install only: the Sudocade plugins and the Sudocade home stay.)');
      return;
    }
    case 'plugin': {
      if (rest[0] === 'remove' || rest[0] === 'uninstall') {
        const { uninstallPlugin } = await import('./core/plugin.js');
        const r = uninstallPlugin();
        console.log(r.ok ? '  ✻ old /play plugin removed from Claude Code' : `  could not remove the old plugin: ${r.detail}`);
        return;
      }
      console.log(SETUP_MOVED);
      process.exitCode = 1;
      return;
    }
    case 'launcher':
    case 'desktop': {
      if (rest[0] === 'remove' || rest[0] === 'uninstall') {
        const { removeLauncher } = await import('./core/desktop.js');
        console.log(removeLauncher() ? '  ✻ old app-launcher entry removed' : '  no old app-launcher entry found');
        return;
      }
      console.log(LAUNCHER_RETIRED);
      process.exitCode = 1;
      return;
    }
    case 'open': {
      const target = rest[0];
      if (target) await assertGame(target);
      const { openGameWindow } = await import('./core/desktop.js');
      if (openGameWindow(target ? [target] : []) === 'opened') {
        if (process.stdout.isTTY) console.log('  ✻ the classic games are opening in a new window. Have fun!');
        return;
      }
      // No terminal to open: play right here if we can, else explain.
      if (process.stdin.isTTY && process.stdout.isTTY) break;
      const msg = 'No terminal found to open the classic games in. Set one: sudocade config terminalCommand "alacritty -e"';
      console.error(`  ${msg}`);
      const { desktopNotify } = await import('./core/notify.js');
      desktopNotify('Sudocade', msg);
      process.exit(1);
    }
    case 'status': {
      const { readSessions } = await import('./core/status.js');
      const { hooksInstalled } = await import('./core/install.js');
      const { launcherInstalled, launcherSupported } = await import('./core/desktop.js');
      const { formatDuration } = await import('./ui/theme.js');
      if (hooksInstalled()) console.log('  hooks:    old 0.2 hooks installed (sudocade setup claude replaces them)');
      const { pluginInstalled } = await import('./core/plugin.js');
      if (pluginInstalled()) console.log('  plugin:   old arcade plugin installed (sudocade setup claude replaces it)');
      console.log('  /play:    run `sudocade setup claude` to install the Sudocade plugin');
      if (launcherSupported() && launcherInstalled()) console.log('  launcher: old app-launcher entry installed (sudocade desktop remove removes it)');
      const { liveInstances } = await import('./core/instances.js');
      const games = liveInstances();
      const where: Record<string, string> = { terminal: 'terminal', embedded: '/play' };
      console.log(`  games:    ${games.length ? games.map((g) => `${where[g.kind] ?? g.kind} pid ${g.pid}`).join(', ') : 'none open'}`);
      const ss = readSessions();
      if (!ss.length) console.log('  no active Claude Code sessions: free play, run sudocade any time');
      for (const s of ss) {
        const t = formatDuration((s.finishedAt ?? Date.now()) - s.startedAt);
        console.log(`  ${s.state.padEnd(9)} ${s.project.padEnd(24)} ${t}${s.message ? `  ${s.message}` : ''}`);
      }
      return;
    }
    case 'config': {
      if (!rest[0]) {
        console.log(JSON.stringify(loadConfig(), null, 2));
        return;
      }
      const key = rest[0] as keyof Config;
      if (!(key in DEFAULT_CONFIG)) {
        console.error(`Unknown key "${key}". Keys: ${Object.keys(DEFAULT_CONFIG).join(', ')}`);
        process.exit(1);
      }
      if (rest[1] === undefined) {
        console.log(String(loadConfig()[key]));
        return;
      }
      saveConfig({ [key]: coerceConfigValue(key, rest.slice(1).join(' ')) } as Partial<Config>);
      console.log(`  ${key} = ${JSON.stringify(loadConfig()[key])}`);
      return;
    }
    case 'list': {
      // The hub catalog, exactly as `sudocade list` prints it (src/main.ts routes `list` there itself).
      const { HUB_GAMES } = await import('./games/catalog.js');
      const { formatGameList } = await import('./commands/dispatch.js');
      const games = HUB_GAMES.map((g) => ({ id: g.info.id, title: g.info.title, tagline: g.info.tagline, kind: g.runtime.kind === 'engine' ? ('engine' as const) : ('classic' as const) }));
      for (const line of formatGameList(games, rest[0] === '--ids' ? 'ids' : rest[0] === '--json' ? 'json' : 'table')) console.log(line);
      return;
    }
    case 'help':
    case '--help':
    case '-h':
      await printHelp();
      return;
    case 'version':
    case '--version':
    case '-v':
      console.log(VERSION);
      return;
  }

  // Interactive app. Flags: --embedded, --session <id>, [play|open] [game-id|random]. Older installs
  // also pass --from-hook, --claude-pane <id> and --launch-scope <s> (the removed auto-open and tmux
  // split): accepted and ignored, so an old hook or tmux binding still opens the games.
  const args = [cmd, ...rest].filter((a): a is string => a !== undefined);
  if (args[0] === 'play' || args[0] === 'open') args.shift();
  let sessionId: string | undefined;
  let initialGame: string | undefined;
  let embedded = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--session') sessionId = args[++i];
    else if (a === '--claude-pane' || a === '--launch-scope') i++;
    else if (a === '--from-hook') continue;
    else if (a === '--embedded') embedded = true;
    else if (a.startsWith('-')) {
      console.error(`Unknown option ${a}. Run \`sudocade --help\`.`);
      process.exit(1);
    } else initialGame = a;
  }
  const surprise = initialGame === 'random';
  const openSettings = initialGame === 'settings';
  if (surprise || openSettings) initialGame = undefined;
  if (initialGame) await assertGame(initialGame);
  const { runApp } = await import('./app/run.js');
  await runApp({ initialGame, sessionId, surprise, embedded, openSettings });
}

async function assertGame(id: string): Promise<void> {
  if (id === 'random' || id === 'settings') return;
  const { GAMES } = await import('./games/index.js');
  if (!GAMES.some((g) => g.id === id)) {
    console.error(unknownGameText(id));
    // 2, a usage error: the same as `sudocade open --game <unknown>` (CL-06).
    process.exit(2);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
