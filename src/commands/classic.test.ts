import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { legacyCliPath, runClassic, type ClassicCommandDeps } from './classic.js';
import type { CommandContext } from './io.js';

/** As `legacyCliPath` spells them on this platform. */
const CLI = join('/app/dist', 'cli.js');
const CLI_TSX = join('/repo/src', 'cli.tsx');

function ctx(self: readonly string[] = ['/usr/bin/node', '/app/dist/main.js']) {
  const out: string[] = [];
  const err: string[] = [];
  const c: CommandContext = { env: {}, platform: 'darwin', cwd: '/w', self, io: { out: (l) => void out.push(l), err: (l) => void err.push(l) }, version: '0.0.0' };
  return { c, out, err };
}

function deps(over: Partial<ClassicCommandDeps> = {}) {
  const ran: [string, string][] = [];
  const d: ClassicCommandDeps = {
    exists: (p) => p === CLI || p === '/src/cli.tsx',
    isTTY: () => true,
    runLegacy: async (cli, id) => void ran.push([cli, id]),
    legacyIdFor: async (id) => (id === 'blocks' ? 'tetris' : undefined),
    ...over,
  };
  return { d, ran };
}

describe('sudocade classic', () => {
  it('finds the legacy CLI beside the entry script, built or from source', () => {
    const exists = (p: string) => [CLI, CLI_TSX].includes(p);
    expect(legacyCliPath(['/usr/bin/node', '/app/dist/main.js'], exists)).toBe(CLI);
    expect(legacyCliPath(['/usr/bin/node', '--import', 'tsx', '/repo/src/main.ts'], exists)).toBe(CLI_TSX);
    expect(legacyCliPath(['/usr/bin/node', '/app/dist/other.js'], exists)).toBeUndefined();
    expect(legacyCliPath([], exists)).toBeUndefined();
  });

  it('runs the legacy CLI for the game, mapping hub ids to legacy ids', async () => {
    const { c, err } = ctx();
    const { d, ran } = deps();
    expect(await runClassic({ gameId: 'snake', args: [] }, c, d)).toBe(0);
    expect(await runClassic({ gameId: 'blocks', args: [] }, c, d)).toBe(0);
    expect(ran).toEqual([
      [CLI, 'snake'],
      [CLI, 'tetris'],
    ]);
    expect(err).toEqual([]);
  });

  it('refuses bad ids, extra arguments, no TTY and a missing legacy CLI', async () => {
    const { d, ran } = deps();
    const a = ctx();
    expect(await runClassic({ gameId: '../x', args: [] }, a.c, d)).toBe(2);
    expect(await runClassic({ gameId: 'Snake', args: [] }, a.c, d)).toBe(2);
    expect(await runClassic({ gameId: 'snake', args: ['--fast'] }, a.c, d)).toBe(2);
    expect(await runClassic({ gameId: 'snake', args: [] }, a.c, { ...d, isTTY: () => false })).toBe(1);
    expect(await runClassic({ gameId: 'snake', args: [] }, ctx(['/usr/bin/node', '/nowhere/main.js']).c, d)).toBe(1);
    expect(ran).toEqual([]);
    expect(a.err.join('\n')).toContain('needs a terminal');
  });

  it('still tries the id when the catalog fails to load', async () => {
    const { c } = ctx();
    const { d, ran } = deps({ legacyIdFor: async () => Promise.reject(new Error('broken')) });
    expect(await runClassic({ gameId: 'snake', args: [] }, c, d)).toBe(0);
    expect(ran).toEqual([[CLI, 'snake']]);
  });
});
