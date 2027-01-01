// `sudocade achievements [game] [--json]`: reads the stores of a temporary home and writes nothing.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { HUB_GAMES } from '../games/catalog.js';
import { runAchievements, type AchievementsReportSet } from './achievements.js';
import type { CommandContext } from './io.js';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'sudocade-cmd-achievements-'));
  mkdirSync(join(home, 'store'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

async function run(args: { game?: string; json?: boolean }, env: Record<string, string> = { LANG: 'en_US.UTF-8' }) {
  const out: string[] = [];
  const err: string[] = [];
  const ctx: CommandContext = { env: { SUDOCADE_HOME: home, HOME: home, ...env }, platform: process.platform, cwd: home, self: [], version: '0', io: { out: (l) => out.push(l), err: (l) => err.push(l) } };
  const code = await runAchievements({ json: args.json ?? false, ...(args.game !== undefined ? { game: args.game } : {}) }, ctx);
  return { code, out, err };
}
const save = (value: unknown, name = 'achievements'): void => writeFileSync(join(home, 'store', `${name}.json`), JSON.stringify(value));

describe('sudocade achievements', () => {
  it('a new home: every game with nothing unlocked, and nothing is written', async () => {
    const r = await run({});
    expect(r.code).toBe(0);
    expect(r.err).toEqual([]);
    expect(r.out[0]).toBe(`0 of ${HUB_GAMES.length * 8 + 16} achievements unlocked`);
    for (const g of HUB_GAMES) expect(r.out.join('\n')).toContain(g.info.title);
    expect(readdirSync(join(home, 'store'))).toEqual([]);
  });

  it('one game: what is unlocked, how far the rest is, a secret only by its tease', async () => {
    save({ v: 1, unlocked: { 'snake/appetizer': 5 }, games: { snake: { totals: { apples: 61 }, best: { apples: 19 } } } });
    const r = await run({ game: 'snake' });
    expect(r.out[0]).toBe('Snake: 1 of 8 unlocked (1 bronze)');
    expect(r.out.find((l) => l.includes('Appetizer'))).toMatch(/^ {2}★ Appetizer +bronze {2}Eat 5 apples in one run\.$/);
    expect(r.out.find((l) => l.includes('Apple Crate'))).toMatch(/· .*\(61 of 250\)$/);
    expect(r.out.join('\n')).not.toContain('Wall to Wall');
    expect((await run({ game: 'snake' }, { LANG: 'C' })).out.join('\n')).toMatch(/^[\x20-\x7e\n]+$/);
  });

  it('--json is one object with the totals and every achievement, secrets kept', async () => {
    save({ v: 1, unlocked: { 'snake/appetizer': 5, 'ducky/pond-hopper': 6 } });
    const r = await run({ json: true });
    expect(r.out).toHaveLength(1);
    const report = JSON.parse(r.out[0]!) as { totals: { unlocked: number; bronze: number }; sets: AchievementsReportSet[] };
    expect(report.totals).toMatchObject({ unlocked: 2, bronze: 2 });
    expect(report.sets.map((s) => s.id)).toEqual([...HUB_GAMES.map((g) => g.info.id), 'sudocade']);
    expect(r.out[0]).not.toContain('Wall to Wall');
    const one = JSON.parse((await run({ json: true, game: 'sudocade' })).out[0]!) as typeof report;
    expect(one.sets).toHaveLength(1);
    expect(one.totals.unlocked).toBe(1);
  });

  it('says so when a file is from a newer build', async () => {
    save({ v: 7, unlocked: { 'snake/appetizer': 5 } });
    const r = await run({ game: 'snake' });
    expect(r.code).toBe(0);
    expect(r.out[0]).toContain('1 of 8');
    expect(r.err.join()).toContain('newer Sudocade');
  });
});
