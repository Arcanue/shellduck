// No child of the hub outlives it (`sudocade hub` from source in the harness pty, windows faked).
//
// The hub starts two kinds of long-lived children: the audio player (the osascript clip helper on
// macOS; pw-cat, pacat or aplay on Linux; ffplay anywhere) and, during a match against an AI, the warm
// `claude` or `codex` process. Both are designed to end when their stdin ends, that is when the hub is
// gone however it went. This suite proves it for every way a hub ends: `q`, SIGHUP (the window was
// closed), SIGTERM, and SIGKILL. The signal goes to the hub's pid ALONE (not to the pty's process
// group, which would end the children too and prove nothing), and the children are checked before the
// pty is closed (closing it would send them SIGHUP).
//
// Real players are never started: the player on PATH is a shim that runs the fake player of
// src/audio/testing (it plays nothing and records what it got), and the AI CLIs are the fakes of
// tests/providers. Skipped without a pty, and on platforms other than macOS and Linux.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { REPO_ROOT, ptySupported } from '../engine/testing/paths.js';
import type { PtySession } from '../engine/testing/pty.js';
import { installFakeAi, type FakeAi } from '../../tests/providers/fakes.js';
import { makeHubHome, playAgainstClaude, startSudocade, waitForHome, type HubHome } from './testing/hub-harness.js';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const FAKES = join(REPO_ROOT, 'src', 'audio', 'testing');

/** The player each platform's first choice runs, as a fake shim on PATH. */
interface Player {
  /** SUDOCADE_AUDIO_BACKEND. */
  readonly backend: string;
  /** The program the sink looks for on PATH. */
  readonly command: string;
  /** The fake it runs. */
  readonly fake: 'fake-clip-helper.mjs' | 'fake-pcm-sink.mjs';
}
const PLAYERS: Readonly<Record<string, readonly Player[]>> = {
  darwin: [
    { backend: 'jxa', command: 'osascript', fake: 'fake-clip-helper.mjs' },
    { backend: 'ffplay', command: 'ffplay', fake: 'fake-pcm-sink.mjs' },
  ],
  linux: [
    { backend: 'pw-cat', command: 'pw-cat', fake: 'fake-pcm-sink.mjs' },
    { backend: 'pacat', command: 'pacat', fake: 'fake-pcm-sink.mjs' },
    { backend: 'aplay', command: 'aplay', fake: 'fake-pcm-sink.mjs' },
  ],
};
const players = PLAYERS[process.platform] ?? [];
const EXITS = ['quit', 'HUP', 'TERM', 'KILL'] as const;
type Exit = (typeof EXITS)[number];

let homes: HubHome[] = [];
let fakes: FakeAi[] = [];
let strays: number[] = [];
const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
afterEach(() => {
  // Nothing a test started may outlive it, even when the test failed half way.
  for (const pid of [...strays, ...fakes.flatMap((f) => f.alive())]) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Gone already.
    }
  }
  for (const h of homes) h.cleanup();
  homes = [];
  fakes = [];
  strays = [];
});

/** A home with the fake AI CLIs and a fake `player` first on PATH; each player start appends its pid to `pids`. */
function setup(player: Player): { readonly h: HubHome; readonly fake: FakeAi; readonly pids: () => number[]; readonly env: Record<string, string> } {
  const h = makeHubHome();
  homes.push(h);
  const fake = installFakeAi(h.dir);
  fakes.push(fake);
  fake.script({ claude: { version: '2.1.353' }, codex: { signedIn: false } });
  const pidFile = join(h.dir, 'player.pids');
  const shim = join(fake.bin, player.command);
  // `exec` keeps the shim's pid: the pid written is the player's own.
  writeFileSync(shim, `#!/bin/sh\necho $$ >> '${pidFile}'\nexec '${process.execPath}' '${join(FAKES, player.fake)}' --log '${join(h.dir, 'player.log')}'\n`);
  chmodSync(shim, 0o755);
  // Linux sinks look for their sound server before they are chosen.
  const runtime = join(h.dir, 'xdg-runtime');
  mkdirSync(join(runtime, 'pulse'), { recursive: true });
  writeFileSync(join(runtime, 'pipewire-0'), '');
  writeFileSync(join(runtime, 'pulse', 'native'), '');
  // Built-in music: the run does not depend on an installed pack.
  writeFileSync(join(h.sudocade, 'config.json'), JSON.stringify({ v: 1, audio: { musicSource: 'procedural' } }));
  const pids = (): number[] =>
    existsSync(pidFile)
      ? readFileSync(pidFile, 'utf8')
          .split('\n')
          .filter((l) => l.trim() !== '')
          .map(Number)
      : [];
  // SUDOCADE_FAKE_AUDIO lets sound start under a test runner; SUDOCADE_AUDIO_BACKEND then insists on the player.
  const env = { ...fake.env, SUDOCADE_FAKE_AUDIO: join(h.dir, 'record.ndjson'), SUDOCADE_AUDIO_BACKEND: player.backend, XDG_RUNTIME_DIR: runtime };
  return { h, fake, pids, env };
}

function hubPid(h: HubHome): number | undefined {
  try {
    return (JSON.parse(readFileSync(join(h.sudocade, 'run', 'hub.json'), 'utf8')) as { pid: number }).pid;
  } catch {
    return undefined;
  }
}

/** Starts a Tic-Tac-Toe match against the fake Claude and makes one move: the warm process is up. */
async function matchAgainstClaude(app: PtySession, fake: FakeAi): Promise<void> {
  await playAgainstClaude(app, 'Tic-Tac-Toe');
  await app.waitFor((s) => s.contains('Your move'), { timeoutMs: 15_000, what: 'my move against Claude' });
  await app.key('5');
  for (let i = 0; i < 150 && fake.alive('claude').length === 0; i++) await sleep(40);
}

/** Polls until every pid is gone (or the time is up); returns those still running. */
async function gone(pids: readonly number[], ms = 6000): Promise<number[]> {
  const t0 = Date.now();
  let left = pids.filter(isAlive);
  while (left.length > 0 && Date.now() - t0 < ms) {
    await sleep(50);
    left = left.filter(isAlive);
  }
  return left;
}

describe.skipIf(!ptySupported() || players.length === 0)('no child of the hub outlives it', () => {
  const cases: [Exit, string, Player][] = [
    // The platform's first player through every exit; the others through the hardest one.
    ...players.slice(0, 1).flatMap((p) => EXITS.map((exit): [Exit, string, Player] => [exit, p.command, p])),
    ...players.slice(1).map((p): [Exit, string, Player] => ['KILL', p.command, p]),
  ];
  it.each(cases)('after %s of the hub mid-match: the %s player and the warm Claude are gone', async (exit, _name, player) => {
    const { h, fake, pids, env } = setup(player);
    const app = await startSudocade(h, ['hub'], { cols: 120, rows: 40, env });
    try {
      await waitForHome(app);
      // The player is up (the hello quack goes through it).
      for (let i = 0; i < 150 && pids().length === 0; i++) await sleep(40);
      expect(pids(), `the fake ${player.command} was started`).not.toEqual([]);
      expect(pids().filter(isAlive), `the fake ${player.command} is running`).not.toEqual([]);
      await matchAgainstClaude(app, fake);
      const ai = fake.alive('claude');
      expect(ai, 'the warm Claude process is running').toHaveLength(1);
      const hub = hubPid(h);
      expect(hub, 'run/hub.json names the hub').toBeDefined();
      strays.push(...pids(), ...ai);

      if (exit === 'quit') {
        // The player quits the hub from inside the match: Ctrl+C asks "Quit Sudocade?", a second confirms.
        await app.key('ctrl+c');
        await app.waitForText('Quit Sudocade?', { timeoutMs: 3000 });
        await app.key('ctrl+c');
        await app.waitForExit({ timeoutMs: 15_000 });
      } else {
        process.kill(hub!, `SIG${exit}`);
      }
      // The hub itself is gone (by its own exit, or by the signal) ...
      expect(await gone([hub!], 15_000), 'the hub process').toEqual([]);
      // ... and, BEFORE the pty closes (which would hang its children up), so are its children.
      expect(await gone(pids()), `the ${player.command} player after ${exit}`).toEqual([]);
      expect(await gone(ai), `the warm Claude after ${exit}`).toEqual([]);
    } finally {
      await app.close();
    }
  }, 120_000);
});
