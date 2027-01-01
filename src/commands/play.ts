/**
 * `sudocade play <engine-game-id> [--seed N] [--sidebar] [--writer worker|inline]`: runs an engine game
 * in this terminal's alternate screen (src/engine/app/play.ts does the work).
 *
 * Exit codes: 0 after the player quits, 1 when the game cannot run here (not a terminal, tier too
 * low) or failed, 2 for bad arguments, 128+n after signal n. Messages go to stderr after the terminal
 * is restored, so they land on the normal screen where the player can read them.
 */

import type { AnyGameModule, ControlChoice, ExitSignal, PlayGameOptions, PlayOutcome, TermIO } from '../engine/index.js';
import type { CommandIO } from './io.js';
import { PLAY_USAGE } from './router.js';

/** Arguments for `sudocade play`. */
export interface PlayArgs {
  readonly gameId: string;
  readonly args: readonly string[];
}

/** Parsed `sudocade play` flags. */
export interface PlayFlags {
  readonly seed?: number;
  readonly sidebar?: 'collapsed' | 'expanded';
  readonly writer?: 'worker' | 'inline';
}

/** What the command needs from the world (tests inject fakes; `defaultPlayDeps` is production). */
export interface PlayDeps {
  readonly loadGame: (id: string) => Promise<AnyGameModule | undefined>;
  readonly termIO: () => TermIO;
  readonly play: (options: PlayGameOptions) => Promise<PlayOutcome>;
  /**
   * Forces the exit (128+n) a moment after signal n, in case something still holds the event loop
   * open (the terminal is already restored by then). Production: an unref'd timer around
   * `process.exit`, so a clean shutdown never waits for it.
   */
  readonly exitAfterSignal: (signal: ExitSignal) => void;
  /**
   * The player's settings for a game, read from config.json. Production never throws: a missing or
   * broken file gives the defaults, as leaving this out does. Read only: `sudocade play` does not write
   * config.json (a running hub owns it).
   */
  readonly settings?: (gameId: string) => Promise<PlaySettings>;
}

/** The usage line of `sudocade play` (defined in router.ts, which dispatch.ts loads anyway). */
export { PLAY_USAGE };
const USAGE = PLAY_USAGE;

/** Parses the flags after the game id, or returns a usage message. */
export function parsePlayFlags(args: readonly string[]): PlayFlags | { readonly error: string } {
  let seed: number | undefined;
  let sidebar: PlayFlags['sidebar'];
  let writer: PlayFlags['writer'];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--sidebar') sidebar = 'expanded';
    else if (a === '--seed' || a.startsWith('--seed=')) {
      const value = a === '--seed' ? args[++i] : a.slice('--seed='.length);
      const n = value !== undefined && /^\d+$/.test(value) ? Number(value) : Number.NaN;
      if (!Number.isSafeInteger(n) || n > 0xffffffff) return { error: `--seed needs a whole number from 0 to 4294967295. ${USAGE}` };
      seed = n;
    } else if (a === '--writer' || a.startsWith('--writer=')) {
      const value = a === '--writer' ? args[++i] : a.slice('--writer='.length);
      if (value !== 'worker' && value !== 'inline') return { error: `--writer is worker or inline. ${USAGE}` };
      writer = value;
    } else return { error: `Unknown option ${a}. ${USAGE}` };
  }
  return { ...(seed !== undefined ? { seed } : {}), ...(sidebar !== undefined ? { sidebar } : {}), ...(writer !== undefined ? { writer } : {}) };
}

/** Production dependencies. Loaded lazily so `sudocade --version` never loads the engine. */
export async function defaultPlayDeps(): Promise<PlayDeps> {
  const [engine, catalog] = await Promise.all([import('../engine/index.js'), import('../games/catalog.js')]);
  return {
    settings: (id) => readPlaySettings({ env: process.env, platform: process.platform }, id),
    loadGame: (id) => (catalog.findEngineGame(id) === undefined ? Promise.resolve(undefined) : catalog.loadEngineGame(id)),
    termIO: () => engine.createNodeTermIO(),
    play: (options) => engine.playGame(options),
    exitAfterSignal: (signal) => {
      setTimeout(() => process.exit(engine.signalExitCode(signal)), 1500).unref();
    },
  };
}

/** What the player's settings say about a game played with `sudocade play`. */
export interface PlaySettings {
  /** Its remembered scheme, else Settings › Playing › Controls, and mouse look. */
  readonly controls: ControlChoice;
  /** Settings › Playing › Opponent talks. */
  readonly talk: boolean;
  /** Whether Sudocade listens to the mouse at all. */
  readonly mouse: boolean;
}

/** `PlaySettings` from config.json in the Sudocade home `host` points at. Never throws: a missing or unreadable file gives the defaults. */
export async function readPlaySettings(host: { readonly env: Readonly<Record<string, string | undefined>>; readonly platform: string; readonly homedir?: string }, gameId: string): Promise<PlaySettings> {
  try {
    const [home, contracts, input] = await Promise.all([import('../hub/home/index.js'), import('../hub/contracts/home.js'), import('../engine/contracts/index.js')]);
    const homeEnv = home.homeEnvOf(host);
    // Only settings are read here, and a game without them plays with the defaults: no need to stop.
    await home.importOldHome(homeEnv);
    const { settings } = await home.readSettingsOnce(contracts.sudocadePaths(homeEnv).config);
    return { controls: input.controlsFor(settings.controls, gameId), talk: settings.opponents.talk, mouse: settings.mouse.enabled };
  } catch {
    return { controls: { scheme: 'auto', mouseLook: true, look: { sensitivity: 100 } }, talk: true, mouse: true };
  }
}

/** Runs the command and returns the process exit code. */
export async function runPlay(args: PlayArgs, io: CommandIO, deps?: PlayDeps): Promise<number> {
  const flags = parsePlayFlags(args.args);
  if ('error' in flags) {
    io.err(flags.error);
    return 2;
  }
  const d = deps ?? (await defaultPlayDeps());
  const game = await d.loadGame(args.gameId);
  if (game === undefined) {
    io.err(`No engine game called "${args.gameId}".`);
    return 2;
  }
  const settings = await d.settings?.(args.gameId);
  const outcome = await d.play({
    game,
    io: d.termIO(),
    ...flags,
    ...(settings !== undefined ? { talk: settings.talk, mouse: settings.mouse } : {}),
    ...(settings !== undefined && game.controls !== undefined ? { controls: settings.controls } : {}),
    onSignal: (signal: ExitSignal) => d.exitAfterSignal(signal),
  });
  if (outcome.message !== undefined) io.err(outcome.message);
  return outcome.exitCode;
}
