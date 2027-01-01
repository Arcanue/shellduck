/**
 * Top-level command routing for the `sudocade` binary.
 *
 * Two apps ship together until every classic game is ported: commands the new engine and hub own
 * (`sudocade`, `open`, `hub`, `status`, `achievements`, `report`, `setup claude|codex`, `list`, `random`, `play <engine
 * game>`, `<engine game>`, `doctor`, `term-reset`, `help`, `--version`, and `<command> --help`) are
 * handled here, and everything else (`sudocade chess`, `sudocade play`, `sudocade settings`, `sudocade config`,
 * old hooks and their flags) goes to the legacy Ink CLI (src/cli.tsx) unchanged. Pure: no I/O (the
 * random pick takes its numbers from the context), so every route is unit-tested.
 */

import { HUB_ACHIEVEMENTS_WORD } from '../hub/contracts/achievements.js';
import { SECTION_IDS, type SectionId } from '../hub/contracts/app.js';
import type { OpenSource } from '../hub/contracts/ipc.js';
import { parseOpenArgs, type OpenArgs } from '../hub/contracts/open.js';
import { isSafeSessionId } from '../hub/contracts/sessions.js';

/** Options for `sudocade doctor`. */
export interface DoctorArgs {
  /** Machine-readable output. */
  readonly json: boolean;
  /** Run the render/encode benchmark as well. */
  readonly bench: boolean;
  /** Optional section to report on alone (`sudocade doctor audio`). */
  readonly topic?: string;
}

/** Options for `sudocade hub` (what a hub window runs; also usable by hand to run the hub inline). */
export interface HubArgs {
  /** Start or resume this game once the hub is up. */
  readonly game?: string;
  /** Open on this section. */
  readonly section?: SectionId;
  /** Who launched it (passed through by `sudocade open`). */
  readonly from?: OpenSource;
  /** The agent session that asked (passed through by `sudocade open`). */
  readonly session?: string;
  /**
   * Marks a hub started by `sudocade open` in its own window (`--window`, DEC-20). Accepted and passed
   * through; the window's own launcher (SUDOCADE_HUB=1) drives what happens on quit.
   */
  readonly window: boolean;
}

/** Agents `sudocade setup` and `sudocade report` know. */
export type SetupAgent = 'claude' | 'codex';

/**
 * Commands with their own `--help` text (dispatch.ts `commandHelp`). The last four belong to the
 * legacy CLI: only their help is answered here, so that `sudocade uninstall --help` prints a usage
 * instead of uninstalling and `sudocade config --help` is not read as a key.
 */
export const HELP_TOPICS = ['open', 'hub', 'status', 'achievements', 'report', 'setup', 'classic', 'play', 'list', 'random', 'doctor', 'term-reset', 'settings', 'config', 'uninstall', 'desktop'] as const;
export type HelpTopic = (typeof HELP_TOPICS)[number];

/** How `sudocade list` prints the catalog. */
export type ListFormat = 'table' | 'json' | 'ids';

/** A game of the hub catalog, as routing needs it (src/games/catalog.ts HUB_GAMES). */
export interface RoutableGame {
  readonly id: string;
  /** Runs on the new engine (`sudocade play`); false for a classic game (`sudocade classic`). */
  readonly engine: boolean;
  /** The game's name, for its own help (`sudocade chess --help`). */
  readonly title?: string;
}

/** Where a command line goes. */
export type Route =
  /** Open or focus the hub (`sudocade`, `sudocade open`, `/play`, `!sudocade`). */
  | { readonly kind: 'open'; readonly args: OpenArgs }
  /** Run the hub in this terminal. */
  | { readonly kind: 'hub'; readonly args: HubArgs }
  /** Print sessions and the hub's state (`--json`: ipc.ts StatusReport). */
  | { readonly kind: 'status'; readonly json: boolean }
  /** Print what is unlocked: every game's count, or one set (a game's id, or `sudocade` for the hub-wide one). */
  | { readonly kind: 'achievements'; readonly json: boolean; readonly game?: string }
  /**
   * Hook fallback: record an agent event. Agent and event are passed through unchecked (they may be
   * empty): the command validates them and, being a hook, always exits 0.
   */
  | { readonly kind: 'report'; readonly agent: string; readonly event: string; readonly args: readonly string[] }
  /** Install or check the plugin for an agent; the remaining options belong to the setup command. */
  | { readonly kind: 'setup'; readonly agent: SetupAgent; readonly args: readonly string[] }
  /** Internal: run a classic (legacy Ink) game in this terminal, as the hub's child process. */
  | { readonly kind: 'classic'; readonly gameId: string; readonly args: readonly string[] }
  /** Run an engine game. */
  | { readonly kind: 'play'; readonly gameId: string; readonly args: readonly string[] }
  | ({ readonly kind: 'doctor' } & DoctorArgs)
  /** Restore a terminal left raw after a hard kill, or print the commands that do. */
  | { readonly kind: 'term-reset'; readonly mode: 'reset' | 'print' | 'powershell' | 'launcher' }
  | { readonly kind: 'version' }
  /**
   * Print the Sudocade help, one command's usage (`sudocade <command> --help`, `sudocade help <command>`)
   * or, with `game`, how to play that game from the command line (`sudocade chess --help`).
   */
  | { readonly kind: 'help'; readonly topic?: HelpTopic; readonly game?: RoutableGame }
  /** Print the hub catalog (`sudocade list`). */
  | { readonly kind: 'list'; readonly format: ListFormat }
  /** Hand the untouched argv to the legacy CLI. */
  | { readonly kind: 'legacy' }
  /** Bad arguments for an engine command: print `message` and exit 2. */
  | { readonly kind: 'usage-error'; readonly message: string };

/** What routing needs to know about the world. */
export interface RouterContext {
  /** Ids of games that run on the new engine. */
  readonly engineGames: ReadonlySet<string>;
  /** The environment, for inferring who runs `sudocade open` (CODEX_THREAD_ID, CLAUDECODE). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * The hub catalog (src/main.ts passes HUB_GAMES). With it, `--game` ids of `open` and `hub` are
   * checked and `sudocade random` picks from it; without it (some tests) neither happens and `random`
   * stays with the legacy CLI.
   */
  readonly hubGames?: readonly RoutableGame[];
  /** Random numbers in [0, 1) for `sudocade random` (default Math.random). */
  readonly random?: () => number;
}

/** Flags that make a bare `sudocade --…` an open (`sudocade --here`). */
const OPEN_FLAGS: ReadonlySet<string> = new Set(['--here', '--json', '--from', '--session', '--game']);
/** Flags only the legacy interactive app understands: a command line with one stays legacy. */
const LEGACY_FLAGS: ReadonlySet<string> = new Set(['--from-hook', '--embedded', '--claude-pane', '--launch-scope']);

const flagName = (arg: string): string => (arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg);

const isHelpFlag = (arg: string): boolean => arg === '--help' || arg === '-h';

/**
 * Routes `argv` (without the node and script paths).
 * - No arguments, or only open flags: open or focus the hub.
 * - `<command> --help` (or `-h`) prints that command's usage, for every command this router owns.
 * - `play <id>` and a bare `<id>` go to the engine when `<id>` is an engine game (the old Ink versions
 *   of ported games are not reachable from here, DEC-16); classic games and a bare `play` (the classic
 *   menu) stay with the legacy CLI, unless every catalog game is an engine game: then a bare `play` opens the hub. `random` and `play random` pick a game from the hub catalog.
 * - `setup claude|codex` is new; any other `setup` (`setup --hooks`) stays legacy.
 * - Legacy flags (`--from-hook`, `--embedded`, …) and every other command stay with the legacy CLI,
 *   unless no classic game is left: then the line is read as the legacy CLI would (legacyLineRoute).
 */
export function routeCommand(argv: readonly string[], ctx: RouterContext): Route {
  const [cmd, ...rest] = argv;
  if (cmd === undefined || (cmd.startsWith('--') && OPEN_FLAGS.has(flagName(cmd)) && !argv.some((a) => LEGACY_FLAGS.has(flagName(a))))) {
    if (argv.some(isHelpFlag)) return { kind: 'help', topic: 'open' };
    return openRoute(argv, ctx);
  }
  const help = commandHelpRoute(cmd, rest, ctx);
  if (help !== undefined) return help;
  switch (cmd) {
    case 'open':
      return openRoute(rest, ctx);
    case 'hub':
      return parseHub(rest, ctx);
    case 'status':
      return parseStatus(rest);
    case 'achievements':
      return parseAchievements(rest, ctx);
    case 'report':
      return { kind: 'report', agent: rest[0] ?? '', event: rest[1] ?? '', args: rest.slice(2) };
    case 'setup':
    case 'install': {
      const agent = rest[0];
      if (cmd === 'setup' && (agent === 'claude' || agent === 'codex')) return { kind: 'setup', agent, args: rest.slice(1) };
      return { kind: 'legacy' };
    }
    case 'classic': {
      const id = rest[0];
      if (id === undefined || id.startsWith('-')) return { kind: 'usage-error', message: 'Usage: sudocade classic <game> (used by the hub to run a classic game)' };
      return { kind: 'classic', gameId: id, args: rest.slice(1) };
    }
    case 'version':
    case '--version':
    case '-v':
      return { kind: 'version' };
    case 'help':
    case '--help':
    case '-h': {
      const topic = rest[0];
      if (topic !== undefined && (HELP_TOPICS as readonly string[]).includes(topic)) return { kind: 'help', topic: topic as HelpTopic };
      const game = topic === undefined ? undefined : gameOf(topic, ctx);
      if (game !== undefined) return { kind: 'help', topic: 'play', game };
      return { kind: 'help' };
    }
    case 'list':
      return parseList(rest);
    case 'random':
      return randomRoute(rest, ctx);
    case 'doctor':
      return parseDoctor(rest);
    case 'term-reset':
      return parseTermReset(rest);
    case 'play': {
      const id = rest[0];
      if (id === 'random') return randomRoute(rest.slice(1), ctx);
      if (id !== undefined && ctx.engineGames.has(id)) return { kind: 'play', gameId: id, args: rest.slice(1) };
      // The classic menu lists only games without an engine port: with none left, a bare `play` opens the hub.
      if (id === undefined && ctx.hubGames !== undefined && ctx.hubGames.every((g) => g.engine)) return openRoute([], ctx);
      if (id !== undefined && id.startsWith('-') && noClassicLeft(ctx)) return legacyLineRoute(argv, ctx);
      return { kind: 'legacy' };
    }
    default:
      // A ported game by its bare id (`sudocade snake`) runs its engine port, like `sudocade play snake`.
      if (ctx.engineGames.has(cmd)) return { kind: 'play', gameId: cmd, args: rest };
      if (cmd.startsWith('-') && noClassicLeft(ctx)) return legacyLineRoute(argv, ctx);
      return { kind: 'legacy' };
  }
}

/** True when the catalog has no classic game left, so the legacy menu would list nothing. */
function noClassicLeft(ctx: RouterContext): boolean {
  return ctx.hubGames !== undefined && ctx.hubGames.length > 0 && ctx.hubGames.every((g) => g.engine);
}

/**
 * An old interactive command line (`--embedded`, `--from-hook`, `--claude-pane`, `--launch-scope`:
 * what 0.2's /play and old hooks run) once no classic game is left. It is read the way src/cli.tsx
 * reads it; then a game id runs that game's engine port, `random` picks from the catalog, and a line
 * with no game opens the hub (the legacy menu it used to open would be empty). `settings`, an unknown
 * id and an unknown flag stay with the legacy CLI, which shows the settings or prints the error.
 */
function legacyLineRoute(argv: readonly string[], ctx: RouterContext): Route {
  let session: string | undefined;
  let game: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (i === 0 && (a === 'play' || a === 'open')) continue;
    if (a === '--session') session = argv[++i];
    else if (a === '--claude-pane' || a === '--launch-scope') i++;
    else if (a === '--from-hook' || a === '--embedded') continue;
    else if (a.startsWith('-')) return { kind: 'legacy' };
    else game = a;
  }
  if (game === 'random') return randomRoute([], ctx);
  if (game !== undefined) return ctx.engineGames.has(game) ? { kind: 'play', gameId: game, args: [] } : { kind: 'legacy' };
  return openRoute(session !== undefined && isSafeSessionId(session) ? ['--session', session] : [], ctx);
}

/** The catalog's game `id` (or an engine game the catalog was not given), if it is one. */
function gameOf(id: string, ctx: RouterContext): RoutableGame | undefined {
  return ctx.hubGames?.find((g) => g.id === id) ?? (ctx.engineGames.has(id) ? { id, engine: true } : undefined);
}

/**
 * `<command> --help` / `-h`, before any command's own parser (which would call the flag unknown) and
 * before the legacy CLI (which would run the command: `sudocade uninstall --help` must not uninstall).
 * - `report` and `config` only take it first, so hook arguments and a config value pass untouched;
 *   `hook` (the old 0.2 hooks) is never touched.
 * - `setup claude|codex --help` stays with the setup command, which lists its options itself.
 * - A game id (`sudocade snake --help`, `sudocade play chess --help`) gets that game's own usage.
 * - Anything else that asks for help gets the Sudocade help: never an "Unknown option --help".
 */
function commandHelpRoute(cmd: string, rest: readonly string[], ctx: RouterContext): Route | undefined {
  const asked = rest.some(isHelpFlag);
  if (!asked) return undefined;
  switch (cmd) {
    case 'hook':
      return undefined;
    case 'report':
    case 'config':
      return isHelpFlag(rest[0] ?? '') ? { kind: 'help', topic: cmd } : undefined;
    case 'setup':
    case 'install':
      return rest[0] === 'claude' || rest[0] === 'codex' ? undefined : { kind: 'help', topic: 'setup' };
    case 'play': {
      const id = rest.find((a) => !a.startsWith('-'));
      const game = id === undefined ? undefined : gameOf(id, ctx);
      return game === undefined ? { kind: 'help', topic: 'play' } : { kind: 'help', topic: 'play', game };
    }
    case 'launcher':
    case 'plugin':
      // Retired with the 0.2 install; what is left of them is `remove`.
      return { kind: 'help', topic: 'desktop' };
    default: {
      if ((HELP_TOPICS as readonly string[]).includes(cmd)) return { kind: 'help', topic: cmd as HelpTopic };
      const game = gameOf(cmd, ctx);
      if (game !== undefined) return { kind: 'help', topic: 'play', game };
      // A legacy flag line (`--embedded …`, what an old hook runs) stays with the legacy CLI.
      if (cmd.startsWith('-')) return undefined;
      return { kind: 'help' };
    }
  }
}

/** The message for a `--game` id the catalog does not have. */
export function unknownGameMessage(id: string): string {
  return `Unknown game "${id.slice(0, 40)}". Run \`sudocade list\`.`;
}

/** True when `id` is not in the catalog (never when routing has no catalog). */
function unknownGame(id: string | undefined, ctx: RouterContext): id is string {
  return id !== undefined && ctx.hubGames !== undefined && !ctx.hubGames.some((g) => g.id === id);
}

function openRoute(args: readonly string[], ctx: RouterContext): Route {
  const parsed = parseOpenArgs(args, ctx.env ?? {});
  if (!parsed.ok) return { kind: 'usage-error', message: parsed.message };
  if (unknownGame(parsed.args.game, ctx)) return { kind: 'usage-error', message: unknownGameMessage(parsed.args.game) };
  return { kind: 'open', args: parsed.args };
}

export const LIST_USAGE = 'Usage: sudocade list [--json | --ids]';

/**
 * The usage line of `sudocade play` (also `sudocade play --help`). It lives here, not in play.ts, so that
 * dispatch.ts needs no static import of play.ts: that module is imported on first use only.
 */
export const PLAY_USAGE = 'Usage: sudocade play <game> [--seed N] [--sidebar] [--writer worker|inline]';

function parseList(args: readonly string[]): Route {
  if (args.length === 0) return { kind: 'list', format: 'table' };
  if (args.length === 1 && args[0] === '--json') return { kind: 'list', format: 'json' };
  if (args.length === 1 && args[0] === '--ids') return { kind: 'list', format: 'ids' };
  return { kind: 'usage-error', message: `${args.length > 1 ? 'list takes at most one option' : `Unknown option ${args[0]} for list`}. ${LIST_USAGE}` };
}

/**
 * `sudocade random` (and `sudocade play random`): a game picked from the hub catalog, run the way its own id
 * would run (an engine game with `sudocade play`, a classic game with `sudocade classic`). Without a
 * catalog it stays with the legacy CLI (its roulette).
 */
function randomRoute(args: readonly string[], ctx: RouterContext): Route {
  if (args.length > 0) return { kind: 'usage-error', message: `random takes no arguments. Usage: sudocade random` };
  const games = ctx.hubGames;
  if (games === undefined || games.length === 0) return { kind: 'legacy' };
  const r = (ctx.random ?? Math.random)();
  const pick = games[Math.min(games.length - 1, Math.max(0, Math.floor(r * games.length)))]!;
  return pick.engine ? { kind: 'play', gameId: pick.id, args: [] } : { kind: 'classic', gameId: pick.id, args: [] };
}

export const HUB_USAGE = 'Usage: sudocade hub [--game <id>] [--section <name>] [--from claude|codex|shell] [--session <id>] [--window]';
const GAME_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

function parseHub(args: readonly string[], ctx: RouterContext): Route {
  let game: string | undefined;
  let section: SectionId | undefined;
  let from: OpenSource | undefined;
  let session: string | undefined;
  let window = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const name = flagName(a);
    const inline = a.includes('=') ? a.slice(a.indexOf('=') + 1) : undefined;
    if (name === '--window') {
      window = true;
      continue;
    }
    if (name !== '--game' && name !== '--section' && name !== '--from' && name !== '--session') {
      return { kind: 'usage-error', message: `${a.startsWith('-') ? `Unknown option ${a}` : `Unexpected argument "${a}"`} for hub. ${HUB_USAGE}` };
    }
    const v = inline ?? args[++i];
    if (v === undefined || v.startsWith('--')) return { kind: 'usage-error', message: `${name} needs a value. ${HUB_USAGE}` };
    if (name === '--game') {
      if (!GAME_ID.test(v)) return { kind: 'usage-error', message: `"${v.slice(0, 40)}" is not a game id. ${HUB_USAGE}` };
      if (unknownGame(v, ctx)) return { kind: 'usage-error', message: unknownGameMessage(v) };
      game = v;
    } else if (name === '--section') {
      if (!(SECTION_IDS as readonly string[]).includes(v)) return { kind: 'usage-error', message: `Unknown section "${v.slice(0, 40)}" (${SECTION_IDS.join(', ')}). ${HUB_USAGE}` };
      section = v as SectionId;
    } else if (name === '--from') {
      if (v !== 'claude' && v !== 'codex' && v !== 'shell') return { kind: 'usage-error', message: `--from must be claude, codex or shell. ${HUB_USAGE}` };
      from = v;
    } else {
      if (v !== '' && !isSafeSessionId(v)) return { kind: 'usage-error', message: `"${v.slice(0, 40)}" is not a session id. ${HUB_USAGE}` };
      if (v !== '') session = v;
    }
  }
  return {
    kind: 'hub',
    args: {
      window,
      ...(game !== undefined ? { game } : {}),
      ...(section !== undefined ? { section } : {}),
      ...(from !== undefined ? { from } : {}),
      ...(session !== undefined ? { session } : {}),
    },
  };
}

function parseStatus(args: readonly string[]): Route {
  let json = false;
  for (const a of args) {
    if (a === '--json') json = true;
    else return { kind: 'usage-error', message: `Unknown option ${a} for status. Usage: sudocade status [--json]` };
  }
  return { kind: 'status', json };
}

export const ACHIEVEMENTS_USAGE = 'Usage: sudocade achievements [game] [--json]';

function parseAchievements(args: readonly string[], ctx: RouterContext): Route {
  let json = false;
  let game: string | undefined;
  for (const a of args) {
    if (a === '--json') json = true;
    else if (a.startsWith('-')) return { kind: 'usage-error', message: `Unknown option ${a} for achievements. ${ACHIEVEMENTS_USAGE}` };
    else if (game !== undefined) return { kind: 'usage-error', message: `Unexpected argument "${a.slice(0, 40)}". ${ACHIEVEMENTS_USAGE}` };
    else if (a !== HUB_ACHIEVEMENTS_WORD && unknownGame(a, ctx)) return { kind: 'usage-error', message: unknownGameMessage(a) };
    else game = a;
  }
  return { kind: 'achievements', json, ...(game !== undefined ? { game } : {}) };
}

function parseDoctor(args: readonly string[]): Route {
  let json = false;
  let bench = false;
  let topic: string | undefined;
  for (const a of args) {
    if (a === '--json') json = true;
    else if (a === '--bench') bench = true;
    else if (a.startsWith('-')) return { kind: 'usage-error', message: `Unknown option ${a} for doctor. Usage: sudocade doctor [topic] [--json] [--bench]` };
    else if (topic === undefined) topic = a;
    else return { kind: 'usage-error', message: `Unexpected argument "${a}". Usage: sudocade doctor [topic] [--json] [--bench]` };
  }
  return topic === undefined ? { kind: 'doctor', json, bench } : { kind: 'doctor', json, bench, topic };
}

export const TERM_RESET_USAGE = 'Usage: sudocade term-reset [--print | --powershell | --launcher]';

function parseTermReset(args: readonly string[]): Route {
  if (args.length === 0) return { kind: 'term-reset', mode: 'reset' };
  if (args.length > 1) return { kind: 'usage-error', message: `term-reset takes at most one option. ${TERM_RESET_USAGE}` };
  switch (args[0]) {
    case '--print':
      return { kind: 'term-reset', mode: 'print' };
    case '--powershell':
      return { kind: 'term-reset', mode: 'powershell' };
    case '--launcher':
      return { kind: 'term-reset', mode: 'launcher' };
    default:
      return { kind: 'usage-error', message: `Unknown option ${args[0]} for term-reset. ${TERM_RESET_USAGE}` };
  }
}
