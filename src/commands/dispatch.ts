/**
 * Runs a routed command. Separate from src/main.ts (which only wires real dependencies) so every
 * branch, including the hand-off to the legacy CLI, is unit-testable.
 */

import { SECTION_IDS } from '../hub/contracts/app.js';
import { OPEN_USAGE, type OpenArgs } from '../hub/contracts/open.js';
import { EMPTY_HOST, type CommandContext, type CommandHost, type CommandIO } from './io.js';
import { ACHIEVEMENTS_USAGE, HUB_USAGE, LIST_USAGE, PLAY_USAGE, TERM_RESET_USAGE, type DoctorArgs, type HelpTopic, type HubArgs, type ListFormat, type RoutableGame, type Route, type SetupAgent } from './router.js';

/**
 * The keys of `sudocade config` (src/core/config.ts DEFAULT_CONFIG), listed here so that printing a
 * usage does not load the classic games' config module; dispatch.test.ts keeps the two in step.
 */
export const CONFIG_KEYS: readonly string[] = Object.freeze(['terminalCommand', 'bell', 'desktopNotify', 'realClaudeModel', 'fontSize']);

/** Arguments of `sudocade report` (unchecked: see Route 'report'). */
export interface ReportArgs {
  readonly agent: string;
  readonly event: string;
  readonly args: readonly string[];
}

/** Arguments of `sudocade setup claude|codex …`. */
export interface SetupArgs {
  readonly agent: SetupAgent;
  readonly args: readonly string[];
}

/** Arguments of `sudocade classic <game> …`. */
export interface ClassicArgs {
  readonly gameId: string;
  readonly args: readonly string[];
}

/** A game as `sudocade list` prints it (from the hub catalog, src/games/catalog.ts HUB_GAMES). */
export interface ListedGame {
  readonly id: string;
  readonly title: string;
  readonly tagline: string;
  /** 'engine': runs on the new engine; 'classic': a 0.2 game run as `sudocade classic` (◦). */
  readonly kind: 'engine' | 'classic';
}

/**
 * The commands this entry runs itself. Each module is imported on first use only, so `sudocade
 * --version` and legacy routes load nothing, and `sudocade open` never loads the engine.
 */
export interface EngineCommands {
  play(route: { readonly gameId: string; readonly args: readonly string[] }, io: CommandIO): Promise<number>;
  doctor(args: DoctorArgs, io: CommandIO, version: string): Promise<number>;
  termReset(mode: Extract<Route, { kind: 'term-reset' }>['mode'], io: CommandIO): Promise<number>;
  /** src/commands/open.ts (owner: ipc). */
  open(args: OpenArgs, ctx: CommandContext): Promise<number>;
  /** src/commands/hub.ts (owner: integrate). */
  hub(args: HubArgs, ctx: CommandContext): Promise<number>;
  /** src/commands/status.ts (owner: ipc). */
  status(args: { readonly json: boolean }, ctx: CommandContext): Promise<number>;
  /** src/commands/achievements.ts. */
  achievements(args: { readonly game?: string; readonly json: boolean }, ctx: CommandContext): Promise<number>;
  /** src/commands/report.ts (owner: sessions). */
  report(args: ReportArgs, ctx: CommandContext): Promise<number>;
  /** src/commands/setup.ts (owner: plugins). */
  setup(args: SetupArgs, ctx: CommandContext): Promise<number>;
  /** src/commands/classic.ts (owner: games). */
  classic(args: ClassicArgs, ctx: CommandContext): Promise<number>;
  /** The hub catalog for `sudocade list`. */
  games(): Promise<readonly ListedGame[]>;
}

/** The real commands, each imported when it is first called. */
export async function loadEngineCommands(): Promise<EngineCommands> {
  return {
    play: async (route, io) => (await import('./play.js')).runPlay(route, io),
    doctor: async (args, io, version) => (await import('./doctor.js')).runDoctor(args, io, version),
    termReset: async (mode, io) => (await import('./term-reset.js')).runTermReset(mode, io),
    open: async (args, ctx) => (await import('./open.js')).runOpen(args, ctx),
    hub: async (args, ctx) => (await import('./hub.js')).runHub(args, ctx),
    status: async (args, ctx) => (await import('./status.js')).runStatus(args, ctx),
    achievements: async (args, ctx) => (await import('./achievements.js')).runAchievements(args, ctx),
    report: async (args, ctx) => (await import('./report.js')).runReport(args, ctx),
    setup: async (args, ctx) => (await import('./setup.js')).runSetup(args, ctx),
    classic: async (args, ctx) => (await import('./classic.js')).runClassic(args, ctx),
    games: async () => {
      const { HUB_GAMES } = await import('../games/catalog.js');
      return HUB_GAMES.map((g) => ({ id: g.info.id, title: g.info.title, tagline: g.info.tagline, kind: g.runtime.kind === 'engine' ? 'engine' : 'classic' }));
    },
  };
}

/** What `sudocade list` prints for `format` (one string per line). */
export function formatGameList(games: readonly ListedGame[], format: ListFormat): string[] {
  if (format === 'json') return [JSON.stringify(games.map((g) => ({ id: g.id, title: g.title, tagline: g.tagline, kind: g.kind })))];
  if (format === 'ids') return [...games.map((g) => g.id), 'random'];
  const idW = Math.max(14, ...games.map((g) => g.id.length)) + 2;
  const titleW = Math.max(18, ...games.map((g) => g.title.length)) + 2;
  const row = (mark: string, id: string, title: string, tagline: string) => `  ${mark} ${id.padEnd(idW)}${title.padEnd(titleW)}${tagline}`;
  return [
    ...games.map((g) => row(g.kind === 'classic' ? '◦' : ' ', g.id, g.title, g.tagline)),
    row(' ', 'random', 'Surprise me', 'Sudocade picks one of the games above.'),
    '',
    ...(games.some((g) => g.kind === 'classic') ? ['  ◦ classic game: it takes over the whole window while you play.'] : []),
    '  Play one with `sudocade <id>` (or `sudocade play <id>`), or pick it in the hub (`sudocade`).',
  ];
}

/** The Sudocade help (`sudocade --help`): every command, one help, no legacy block. */
export function sudocadeHelp(version: string): string {
  return [
    '',
    `  Sudocade ${version}: a game hub for your terminal, made for the time your Claude Code and`,
    '  Codex sessions work.',
    '',
    '  The hub',
    '    sudocade                             open the hub, or bring it to the front',
    '                                         (/play in Claude Code and !sudocade in Codex do the same)',
    '    sudocade open [game] [--here]        the same; --here runs it in this terminal',
    '    sudocade hub                         run the hub in this terminal (what its window runs)',
    '    sudocade status [--json]             your agent sessions and the hub, at a glance',
    '    sudocade achievements [game]         what you have unlocked, in all or in one game',
    '    sudocade setup claude|codex          install the Sudocade plugin for Claude Code or Codex',
    '',
    '  Games',
    '    sudocade list [--json]               every game: id, title and what it is (◦ = classic)',
    '    sudocade <game>                      play one game in this terminal, without the hub',
    '    sudocade play <game>                 the same (sudocade snake, sudocade play chess)',
    '    sudocade random                      a random game',
    '',
    '  Legacy (the 0.2 install; every game now runs on the new engine)',
    '    sudocade settings                    the old 0.2 settings (or: sudocade config [key] [value])',
    '    sudocade uninstall                   remove the old 0.2 hooks, /play plugin and launcher entry',
    '',
    '  Terminal',
    '    sudocade doctor [--json] [--bench]   what this terminal supports',
    '    sudocade term-reset                  fix a terminal left garbled by a killed game',
    "                                         (if Enter does nothing, use the terminal's own Reset or",
    '                                         close the tab; `sudocade term-reset --launcher` prints a',
    '                                         wrapper that restores after a hard kill by itself)',
    '',
    '  sudocade <command> --help shows the options of one command. sudocade --version prints the version.',
    '',
  ].join('\n');
}

/** How to play one game from the command line (`sudocade chess --help`, `sudocade play snake --help`, `sudocade help snake`). */
export function gameHelp(game: RoutableGame): string {
  const name = game.title ?? game.id;
  const hub = `  In the hub (\`sudocade\`) it is in Games; \`sudocade open ${game.id}\` opens the hub on it.`;
  if (game.engine) {
    return [
      `Usage: sudocade ${game.id} [--seed N] [--sidebar] [--writer worker|inline]`,
      `  Plays ${name} in this terminal, without the hub (\`sudocade play ${game.id}\` is the same).`,
      '  --seed N            start from a fixed seed',
      '  --sidebar           start with the sidebar open (F2 toggles it)',
      '  --writer worker|inline   how frames reach the terminal (default worker)',
      hub,
    ].join('\n');
  }
  return [
    `Usage: sudocade ${game.id}`,
    `  Plays ${name} in this terminal (\`sudocade play ${game.id}\` is the same). A classic game (◦ in`,
    '  `sudocade list`): it takes over the whole window and has no options.',
    hub,
  ].join('\n');
}

/** The usage of one command (`sudocade <command> --help`, `sudocade help <command>`). */
export function commandHelp(topic: HelpTopic): string {
  return COMMAND_HELP[topic].join('\n');
}

const COMMAND_HELP: Readonly<Record<HelpTopic, readonly string[]>> = {
  open: [
    OPEN_USAGE,
    '  Opens the Sudocade hub in its own terminal window, or brings it to the front if it is open.',
    '  A bare `sudocade` does the same; so do /play in Claude Code and !sudocade in Codex.',
    '  [game], --game <id>   start or resume that game (ids: sudocade list)',
    '  --here                run the hub in this terminal instead of a new window',
    '  --from, --session     who asks (set by the plugins; inferred otherwise)',
    '  --json                print one JSON object instead of a line',
  ],
  hub: [
    HUB_USAGE,
    '  Runs the hub in this terminal. A hub window runs this; `sudocade open --here` is the usual way.',
    '  --game <id>         start or resume that game (ids: sudocade list)',
    `  --section <name>    open on that section: ${SECTION_IDS.join(', ')}`,
    '  --from, --session   who asked (passed through by `sudocade open`)',
    '  --window            marks a hub that `sudocade open` started in its own window',
  ],
  status: ['Usage: sudocade status [--json]', '  Your Claude Code and Codex sessions and the hub, at a glance. Works without a running hub.', '  --json   one JSON object (the hub status report)'],
  achievements: [
    ACHIEVEMENTS_USAGE,
    '  What you have unlocked: a count for every game, or every achievement of one. Works without a',
    '  running hub.',
    '  [game]   a game id (sudocade list), or `sudocade` for the ones that span all games',
    '  --json   one JSON object',
  ],
  report: [
    'Usage: sudocade report <claude|codex> <event> [--session <id>]',
    '  The hook writer built into sudocade, for hooks you wire up yourself: records an agent event for',
    '  the hub. The Sudocade plugins run their own writers. Being a hook, it always exits 0 and prints {}.',
  ],
  setup: [
    'Usage: sudocade setup claude|codex [options]',
    '  Installs the Sudocade plugin: /play for Claude Code, !sudocade and session status for Codex.',
    '  sudocade setup claude --help (or codex --help) lists the options.',
  ],
  classic: [
    'Usage: sudocade classic <game>',
    '  Runs a classic game (◦ in `sudocade list`) in this terminal. The hub uses it to start classic',
    '  games; `sudocade <game>` is the everyday way.',
  ],
  play: [
    PLAY_USAGE,
    '  Plays one game in this terminal, without the hub (`sudocade <game>` does the same). Your sessions',
    '  show in the hub: run `sudocade`. Ids: sudocade list.',
    '  --seed N            start from a fixed seed (engine games)',
    '  --sidebar           start with the sidebar open (F2 toggles it)',
    '  --writer worker|inline   how frames reach the terminal (default worker)',
    '  A bare `sudocade play` opens the hub (every game now runs on the new engine).',
  ],
  list: [LIST_USAGE, '  Every game: id, title and tagline; ◦ marks a classic game.', '  --json   one JSON array', '  --ids    the ids only, one per line'],
  random: ['Usage: sudocade random', '  Plays a random game from `sudocade list` in this terminal.'],
  doctor: [
    'Usage: sudocade doctor [topic] [--json] [--bench]',
    '  What this terminal supports: colours, glyphs, mouse, keyboard, sizes; then the hub, sound and AI opponents.',
    '  topic     terminal, hub, audio, audio-test (also plays a short test tone) or providers',
    '  --json    machine-readable output',
    '  --bench   also measure how fast it draws',
  ],
  'term-reset': [
    TERM_RESET_USAGE,
    '  Puts a terminal back after a hub or game was killed without a chance to restore it.',
    '  --print        the sh command that does the same',
    '  --powershell   the PowerShell equivalent',
    '  --launcher     a wrapper that restores after a hard kill by itself',
    "  If Enter does nothing, use the terminal's own Reset or close the tab.",
  ],
  settings: [
    'Usage: sudocade settings',
    '  Opens the settings of the classic games (◦ in `sudocade list`) in this terminal: the terminal',
    '  bell, desktop notifications, the terminal and font size for new windows, the Real Claude model.',
    '  `sudocade config [key] [value]` reads and sets the same values. The hub has its own Settings',
    '  section (`sudocade`, then 6).',
  ],
  config: [
    'Usage: sudocade config [key] [value]',
    "  The classic games' settings as plain values.",
    '  sudocade config                 print all of them as JSON',
    '  sudocade config <key>           print one',
    '  sudocade config <key> <value>   set one (true/false, a number or text, as the key needs)',
    `  Keys: ${CONFIG_KEYS.join(', ')}`,
  ],
  uninstall: [
    'Usage: sudocade uninstall',
    '  Removes what an old 0.2 install left behind: its Claude Code hooks, the old /play plugin and',
    '  the app-launcher entry. The Sudocade plugins and your Sudocade home stay.',
  ],
  desktop: [
    'Usage: sudocade desktop remove',
    '  Removes the app-launcher entry an old 0.2 install made (`sudocade launcher remove` is the same).',
    '  The entry itself is retired: `sudocade` opens Sudocade in its own window.',
    '  `sudocade plugin remove` removes the old /play plugin from Claude Code.',
  ],
};

/** What dispatch needs from the outside world. */
export interface DispatchDeps {
  readonly io: CommandIO;
  /** The package version (`sudocade --version`). */
  readonly version: string;
  /**
   * Starts the legacy Ink CLI, which reads `process.argv` itself and owns the process from then on
   * (it may call `process.exit`).
   */
  readonly runLegacy: () => Promise<unknown>;
  /** The engine commands (default `loadEngineCommands`; tests pass fakes). */
  readonly commands?: () => Promise<EngineCommands>;
  /** The process facts hub commands get (default EMPTY_HOST; src/main.ts passes `processHost()`). */
  readonly host?: CommandHost;
}

/**
 * Runs the route. Returns the exit code for engine commands, or undefined after handing over to the
 * legacy CLI (which sets its own exit status).
 */
export async function dispatch(route: Route, deps: DispatchDeps): Promise<number | undefined> {
  const commands = deps.commands ?? loadEngineCommands;
  const ctx = (): CommandContext => ({ ...(deps.host ?? EMPTY_HOST), io: deps.io, version: deps.version });
  switch (route.kind) {
    case 'version':
      deps.io.out(deps.version);
      return 0;
    case 'help':
      deps.io.out(route.game !== undefined ? gameHelp(route.game) : route.topic === undefined ? sudocadeHelp(deps.version) : commandHelp(route.topic));
      return 0;
    case 'list': {
      const games = await (await commands()).games();
      for (const line of formatGameList(games, route.format)) deps.io.out(line);
      return 0;
    }
    case 'doctor': {
      const { kind: _kind, ...args } = route;
      return (await commands()).doctor(args, deps.io, deps.version);
    }
    case 'play':
      return (await commands()).play(route, deps.io);
    case 'term-reset':
      return (await commands()).termReset(route.mode, deps.io);
    case 'open':
      return (await commands()).open(route.args, ctx());
    case 'hub':
      return (await commands()).hub(route.args, ctx());
    case 'status':
      return (await commands()).status({ json: route.json }, ctx());
    case 'achievements':
      return (await commands()).achievements({ json: route.json, ...(route.game !== undefined ? { game: route.game } : {}) }, ctx());
    case 'report':
      return (await commands()).report({ agent: route.agent, event: route.event, args: route.args }, ctx());
    case 'setup':
      return (await commands()).setup({ agent: route.agent, args: route.args }, ctx());
    case 'classic':
      return (await commands()).classic({ gameId: route.gameId, args: route.args }, ctx());
    case 'usage-error':
      deps.io.err(route.message);
      return 2;
    case 'legacy':
      await deps.runLegacy();
      return undefined;
  }
}
