/**
 * `/play [game]` (alias `/ducky`): opens the Ducky hub without spending a model token.
 *
 * The command answers `{}` (no transcript row, nothing for the model) after starting
 * `ducky open --from claude --session <id> [--game <g>] --json` through libexec/detach.mjs, so the hub
 * window outlives the mod (a child of `$.process.spawn` dies with the module, and `$.process.run`
 * waits for every process holding its pipes). `ducky open` writes its one-line JSON result
 * (contracts/open.ts OpenResult) to a file in the plugin's data folder; the mod polls it and shows
 * its message as a toast.
 *
 * Which ducky runs: the DUCKY_COMMAND environment variable when set (a shell's, or the `env` block
 * of Claude Code's settings.json), else the bundled `game/ducky.mjs` (`node <root>/game/ducky.mjs`,
 * so a marketplace install needs no npm install), else `ducky` on PATH.
 */

import type { ModIo } from './api.js';
import { cleanUntrustedText, type OpenResult } from './contracts.js';

/** A game id (contracts/open.ts parseOpenArgs). */
export const GAME_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** How often the result file is checked. */
export const RESULT_POLL_MS = 250;
/** How long the result is waited for (`ducky open` gives a new window 8 s to come up). */
export const RESULT_WAIT_MS = 15_000;
/** Timeout of the detach launcher itself (it exits as soon as the child has started). */
export const DETACH_TIMEOUT_MS = 10_000;

/** The fixed toasts. */
export const PLAY_TEXT = Object.freeze({
  opening: 'Ducky Games: opening the hub…',
  noNode: 'Ducky Games needs Node.js 22.12 or newer on PATH to open the hub.',
  notFound: 'Ducky Games: `ducky` was not found. Run `npm link` in a clone of ducky-games, or set DUCKY_COMMAND to a command that runs it.',
  failed: 'Ducky Games: could not start `ducky open`. Run `ducky doctor` in a terminal.',
  noAnswer: 'Ducky Games: the hub did not answer. Run `ducky doctor` in a terminal.',
  hosted: 'Ducky Games runs on your own computer, so it cannot open from a hosted session.',
  badGame: (arg: string) => `Ducky Games: "${cleanUntrustedText(arg, 32)}" is not a game id. Try /play with no argument.`,
});

/**
 * Splits DUCKY_COMMAND into argv words, the way a POSIX shell would for plain words, single
 * quotes, double quotes and backslash escapes. Nothing is expanded: no variables, no globs.
 */
export function splitCommand(text: string): string[] {
  const words: string[] = [];
  let word = '';
  let inWord = false;
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote === "'") {
      if (c === "'") quote = undefined;
      else word += c;
    } else if (quote === '"') {
      if (c === '"') quote = undefined;
      else if (c === '\\' && i + 1 < text.length && /["\\$`]/.test(text[i + 1]!)) word += text[++i];
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      inWord = true;
    } else if (c === '\\' && i + 1 < text.length) {
      word += text[++i];
      inWord = true;
    } else if (/\s/.test(c)) {
      if (inWord) words.push(word);
      word = '';
      inWord = false;
    } else {
      word += c;
      inWord = true;
    }
  }
  if (inWord) words.push(word);
  return words;
}

/** The game id in `/play`'s arguments: undefined for none, an error text for a bad one. */
export function parsePlayArgs(args: string): { readonly game?: string } | { readonly error: string } {
  const words = args.trim().split(/\s+/).filter((w) => w !== '');
  if (words.length === 0) return {};
  const game = words[0]!.toLowerCase();
  if (words.length > 1 || !GAME_ID.test(game) || game.length > 32) return { error: PLAY_TEXT.badGame(args.trim()) };
  return { game };
}

/** Reads `ducky open --json` output; undefined while it is incomplete or not an OpenResult. */
export function parseOpenOutput(text: string): Pick<OpenResult, 'outcome' | 'message' | 'exitCode'> | undefined {
  const line = text.trim().split('\n').pop()?.trim() ?? '';
  if (!line.startsWith('{')) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const o = value as Record<string, unknown>;
  if (typeof o.outcome !== 'string' || typeof o.message !== 'string') return undefined;
  return { outcome: o.outcome as OpenResult['outcome'], message: o.message, exitCode: typeof o.exitCode === 'number' ? o.exitCode : 0 };
}

/** What `/play` needs besides `$`. */
export interface PlayOptions {
  /** DUCKY_COMMAND (empty: the bundled ducky, else PATH). */
  readonly command: string;
  /** The reporting session's id, passed as `--session` so the hub can come back to it. */
  readonly sessionId: string | undefined;
  /** Random file-name suffixes. */
  readonly nonce: () => string;
  /** The machine is not the person's own (`$.session.info().isHosted`). */
  readonly hosted?: boolean;
}

/** The command that runs ducky: DUCKY_COMMAND, the bundled bundle, or PATH. */
export async function duckyCommand(io: ModIo, command: string): Promise<string[]> {
  const words = splitCommand(command.trim());
  if (words.length > 0) return words;
  const bundled = `${io.pluginRoot}/game/ducky.mjs`;
  if (await io.exists(bundled).catch(() => false)) return ['node', bundled];
  return ['ducky'];
}

/**
 * Runs `/play`. Resolves once `ducky open` has started (well under a second); its result is toasted
 * later, from a timer. Resolves true when `ducky open` was started (it may be creating the Ducky
 * home: register.ts then has the status reporter look for it), false otherwise. Never throws.
 */
export async function runPlay(io: ModIo, args: string, options: PlayOptions): Promise<boolean> {
  const toast = (text: string): false => {
    io.toast(text);
    return false;
  };
  try {
    if (options.hosted === true) return toast(PLAY_TEXT.hosted);
    const parsed = parsePlayArgs(args);
    if ('error' in parsed) return toast(parsed.error);
    const base = await duckyCommand(io, options.command);
    const env = await io.hookEnv().catch((): Record<string, string> => ({}));
    const data = env.CLAUDE_PLUGIN_DATA;
    const resultFile = data !== undefined && data !== '' ? `${data}/open-${options.nonce()}.json` : undefined;
    const argv = [
      'node',
      `${io.pluginRoot}/libexec/detach.mjs`,
      resultFile ?? '-',
      ...base,
      'open',
      '--from',
      'claude',
      ...(options.sessionId !== undefined ? ['--session', options.sessionId] : []),
      ...(parsed.game !== undefined ? ['--game', parsed.game] : []),
      '--json',
    ];
    let exitCode: number;
    try {
      exitCode = (await io.run(argv, env, DETACH_TIMEOUT_MS)).exitCode;
    } catch {
      return toast(PLAY_TEXT.noNode);
    }
    if (exitCode === 127) return toast(PLAY_TEXT.notFound);
    if (exitCode !== 0) return toast(PLAY_TEXT.failed);
    io.toast(PLAY_TEXT.opening, 3000);
    if (resultFile !== undefined) watchResult(io, resultFile);
    return true;
  } catch {
    // Never disturb Claude.
    return false;
  }
}

/** Polls `file` for `ducky open`'s result, toasts its message, and removes the file. */
function watchResult(io: ModIo, file: string): void {
  const ticks = Math.ceil(RESULT_WAIT_MS / RESULT_POLL_MS);
  let tick = 0;
  let busy = false;
  const timer = io.every(RESULT_POLL_MS, () => {
    if (busy) return;
    busy = true;
    tick++;
    void (async () => {
      const text = await io.read(file).catch(() => undefined);
      const result = text !== undefined ? parseOpenOutput(text) : undefined;
      if (result !== undefined || tick >= ticks) {
        timer.cancel();
        await io.remove(file).catch(() => undefined);
        const message = result !== undefined ? cleanUntrustedText(result.message, 200) : '';
        io.toast(result === undefined ? PLAY_TEXT.noAnswer : message !== '' ? message : PLAY_TEXT.failed);
      }
    })().finally(() => {
      busy = false;
    });
  });
}
