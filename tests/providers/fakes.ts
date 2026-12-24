/**
 * Fake `claude` and `codex` executables for tests (fake-claude.mjs, fake-codex.mjs): installed into
 * a temporary directory that goes first on PATH, scripted through one JSON file and reporting into
 * one log. No test ever runs a real CLI or spends a token: the PATH a test gets holds the fakes and
 * the system directories only, so a CLI that is "not installed" here is not found anywhere else
 * either.
 */

import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** What a fake does for one move. */
export type FakeMode = 'good' | 'illegal' | 'garbage' | 'slow' | 'crash' | 'signin' | 'approval';

/** The script of one fake CLI. */
export interface FakeScript {
  readonly version?: string;
  readonly signedIn?: boolean;
  /** Every move (default 'good'). */
  readonly mode?: FakeMode;
  /** Per move, in order; `mode` applies after the last. */
  readonly modes?: readonly FakeMode[];
  /** How long a 'slow' move takes (default 60 s: longer than the provider time limit). */
  readonly slowMs?: number;
  /** Tokens and dollars one move reports. */
  readonly tokens?: number;
  readonly costUsd?: number;
  /** Tokens a move uses on top of `tokens` for every earlier move of the same process (a conversation grows). Default 0. */
  readonly tokensGrowth?: number;
  /** Model responses in one move (Codex: a turn that first ran a command). Default 1. */
  readonly requestsPerMove?: number;
  /** What it says to the player with a move, when asked to: one line, or a list that takes turns. Default: an empty line. */
  readonly say?: string | readonly string[];
  /** A status hook the fake runs when a session starts, as the real CLI runs the player's hooks. */
  readonly hookWriter?: string;
  /** `claude agents --json` lists the warm opponent processes as sessions. */
  readonly agentsListLive?: boolean;
}

/** One line of the fakes' log. */
export interface FakeLogEntry {
  readonly cli: 'claude' | 'codex';
  readonly pid: number;
  readonly at: number;
  readonly event: string;
  readonly argv?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  readonly prompt?: string;
  readonly ids?: readonly string[];
  readonly mode?: string;
  readonly choiceId?: string;
  readonly text?: string;
  readonly instructions?: string;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly refused?: boolean;
  readonly schema?: boolean;
  readonly effort?: string;
  readonly status?: number | null;
}

/** The installed fakes. */
export interface FakeAi {
  /** Where the script and the log live (`DUCKY_FAKE_AI_DIR`). */
  readonly dir: string;
  /** The directory holding the fake executables. */
  readonly bin: string;
  /** PATH with the fakes first and only system directories after them. */
  readonly path: string;
  /** Variables to add to a process that should find the fakes. */
  readonly env: Readonly<Record<string, string>>;
  /** Replaces the script (the fakes re-read it before every answer). */
  script(next: { readonly claude?: FakeScript; readonly codex?: FakeScript }): void;
  log(): FakeLogEntry[];
  /** Pids of every warm match process a fake started. */
  started(cli?: 'claude' | 'codex'): number[];
  /** Those of them still running. */
  alive(cli?: 'claude' | 'codex'): number[];
}

/** System directories only: `sh`, `ps` and friends, never a real `claude` or `codex`. */
export const SYSTEM_PATH = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32') : '/usr/bin:/bin:/usr/sbin:/sbin';

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Installs the fakes under `root` (a temporary directory). Leave a CLI out to test "not installed". */
export function installFakeAi(root: string, which: { readonly claude?: boolean; readonly codex?: boolean } = {}): FakeAi {
  const dir = join(root, 'fake-ai');
  const bin = join(root, 'fake-bin');
  mkdirSync(dir, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const install = (name: 'claude' | 'codex'): void => {
    if (process.platform === 'win32') {
      // What `npm install -g` leaves there: a batch shim around a script. PATH gets node.exe's directory
      // no more than on POSIX (it may hold the real CLIs), so the shim's own node.exe is a hard link.
      const node = join(bin, 'node.exe');
      if (!existsSync(node)) {
        try {
          linkSync(process.execPath, node);
        } catch {
          copyFileSync(process.execPath, node);
        }
      }
      // A shim names its script relative to itself, and the repository may be on another drive: a script
      // beside the shim passes it on.
      writeFileSync(join(bin, `${name}.mjs`), `await import(${JSON.stringify(pathToFileURL(join(HERE, `fake-${name}.mjs`)).href)});\n`);
      writeFileSync(join(bin, `${name}.cmd`), `@ECHO off\r\nSET dp0=%~dp0\r\n"%dp0%\\node.exe"  "%dp0%\\${name}.mjs" %*\r\n`);
      return;
    }
    const file = join(bin, name);
    writeFileSync(file, `#!/bin/sh\nexec '${process.execPath}' '${join(HERE, `fake-${name}.mjs`)}' "$@"\n`);
    chmodSync(file, 0o755);
  };
  if (which.claude !== false) install('claude');
  if (which.codex !== false) install('codex');
  // A CLI a test leaves out must not be found after all: Linux packages put the real ones in /usr/bin.
  const left = (['claude', 'codex'] as const).filter((name) => which[name] === false);
  const system = SYSTEM_PATH.split(delimiter).filter((d) => !left.some((name) => existsSync(join(d, name))));
  const path = [bin, ...system].join(delimiter);
  const logFile = join(dir, 'log.ndjson');
  const log = (): FakeLogEntry[] =>
    existsSync(logFile)
      ? readFileSync(logFile, 'utf8')
          .split('\n')
          .filter((l) => l.trim() !== '')
          .map((l) => JSON.parse(l) as FakeLogEntry)
      : [];
  const started = (cli?: 'claude' | 'codex'): number[] => [...new Set(log().filter((e) => e.event === 'start' && (cli === undefined || e.cli === cli)).map((e) => e.pid))];
  return {
    dir,
    bin,
    path,
    env: { PATH: path, DUCKY_FAKE_AI_DIR: dir },
    script: (next) => writeFileSync(join(dir, 'config.json'), JSON.stringify(next)),
    log,
    started,
    alive: (cli) => started(cli).filter(isAlive),
  };
}
