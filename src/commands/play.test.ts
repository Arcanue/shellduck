import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AnyGameModule, ExitSignal, PlayGameOptions, PlayOutcome, TermIO } from '../engine/index.js';
import { parsePlayFlags, readPlaySettings, runPlay, type PlayDeps, type PlaySettings } from './play.js';

const GAME = { meta: { id: 'cloud-hopper' } } as unknown as AnyGameModule;
const IO = { isTTY: true } as unknown as TermIO;

function harness(outcome: PlayOutcome | ((o: PlayGameOptions) => PlayOutcome)) {
  const out: string[] = [];
  const err: string[] = [];
  const plays: PlayGameOptions[] = [];
  const exits: ExitSignal[] = [];
  const deps: PlayDeps = {
    loadGame: async (id) => (id === 'cloud-hopper' ? GAME : undefined),
    termIO: () => IO,
    play: async (o) => (plays.push(o), typeof outcome === 'function' ? outcome(o) : outcome),
    exitAfterSignal: (s) => exits.push(s),
  };
  return { deps, out, err, plays, exits, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
}

describe('parsePlayFlags', () => {
  it('reads seed, sidebar and writer', () => {
    expect(parsePlayFlags([])).toEqual({});
    expect(parsePlayFlags(['--seed', '42', '--sidebar', '--writer', 'inline'])).toEqual({ seed: 42, sidebar: 'expanded', writer: 'inline' });
    expect(parsePlayFlags(['--seed=7', '--writer=worker'])).toEqual({ seed: 7, writer: 'worker' });
    expect(parsePlayFlags(['--seed', '4294967295'])).toEqual({ seed: 4294967295 });
  });

  it('rejects bad values and unknown options with the usage line', () => {
    for (const args of [['--seed'], ['--seed', '-1'], ['--seed', '1.5'], ['--seed', '4294967296'], ['--seed', 'abc'], ['--writer', 'turbo'], ['--fast'], ['extra']]) {
      const r = parsePlayFlags(args);
      expect('error' in r && r.error.includes('Usage: sudocade play')).toBe(true);
    }
  });
});

describe('runPlay', () => {
  it('plays the game with the flags and returns its exit code', async () => {
    const h = harness({ exitCode: 0 });
    expect(await runPlay({ gameId: 'cloud-hopper', args: ['--seed', '9', '--sidebar'] }, h.io, h.deps)).toBe(0);
    expect(h.plays).toHaveLength(1);
    expect(h.plays[0]).toMatchObject({ game: GAME, io: IO, seed: 9, sidebar: 'expanded' });
    expect([...h.out, ...h.err]).toEqual([]);
  });

  it('prints why a game could not run, on stderr', async () => {
    const h = harness({ exitCode: 1, refused: 'tier', message: 'Cloud Hopper needs tier C' });
    expect(await runPlay({ gameId: 'cloud-hopper', args: [] }, h.io, h.deps)).toBe(1);
    expect(h.err).toEqual(['Cloud Hopper needs tier C']);
  });

  it('arms the forced exit when a signal ends the game', async () => {
    const h = harness((o) => {
      o.onSignal?.('SIGTERM');
      return { exitCode: 143, signal: 'SIGTERM' };
    });
    expect(await runPlay({ gameId: 'cloud-hopper', args: [] }, h.io, h.deps)).toBe(143);
    expect(h.exits).toEqual(['SIGTERM']);
  });

  it('exits 2 for bad flags or an unknown game, without starting anything', async () => {
    const h = harness({ exitCode: 0 });
    expect(await runPlay({ gameId: 'cloud-hopper', args: ['--nope'] }, h.io, h.deps)).toBe(2);
    expect(await runPlay({ gameId: 'nope', args: [] }, h.io, h.deps)).toBe(2);
    expect(h.plays).toEqual([]);
    expect(h.err[1]).toBe('No engine game called "nope".');
  });
});

// CR-10 (finish): `sudocade play` always used scheme 'auto' and ignored config.json's controls.
describe("sudocade play and the player's settings", () => {
  const WAKE = { meta: { id: 'wake-riders' }, controls: { schemes: ['latch', 'cruise'] } } as unknown as AnyGameModule;
  const DEFAULTS: PlaySettings = { controls: { scheme: 'auto', mouseLook: true, look: { sensitivity: 100 } }, talk: true, mouse: true };

  it('passes them on, and controls only to a game with controls', async () => {
    const asked: string[] = [];
    const h = harness({ exitCode: 0 });
    const settings: PlaySettings = { controls: { ...DEFAULTS.controls, scheme: 'cruise' }, talk: false, mouse: false };
    const deps: PlayDeps = { ...h.deps, loadGame: async (id) => (id === 'wake-riders' ? WAKE : GAME), settings: async (id) => (asked.push(id), settings) };
    await runPlay({ gameId: 'wake-riders', args: [] }, h.io, deps);
    await runPlay({ gameId: 'cloud-hopper', args: [] }, h.io, deps);
    expect(asked).toEqual(['wake-riders', 'cloud-hopper']);
    expect(h.plays[0]).toMatchObject({ controls: { scheme: 'cruise', mouseLook: true }, talk: false, mouse: false });
    expect(h.plays[1]).toMatchObject({ talk: false, mouse: false });
    expect(h.plays[1]!.controls).toBeUndefined();
  });

  it('reads them from config.json in SUDOCADE_HOME, the scheme of the game before the global one', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sudocade-play-'));
    try {
      const host = { env: { SUDOCADE_HOME: dir, HOME: dir }, platform: process.platform, homedir: dir };
      expect(await readPlaySettings(host, 'wake-riders')).toEqual(DEFAULTS);
      await writeFile(
        join(dir, 'config.json'),
        JSON.stringify({ v: 1, mouse: { enabled: false }, opponents: { talk: false }, controls: { scheme: 'cruise', games: { 'wake-riders': 'latch' }, mouseLook: false, lookSensitivity: 150 } }),
      );
      expect(await readPlaySettings(host, 'wake-riders')).toEqual({ controls: { scheme: 'latch', mouseLook: false, look: { sensitivity: 150 } }, talk: false, mouse: false });
      expect((await readPlaySettings(host, 'other')).controls.scheme).toBe('cruise');
      await writeFile(join(dir, 'config.json'), '{ not json');
      expect(await readPlaySettings(host, 'wake-riders')).toEqual(DEFAULTS);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
