import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sudocadePaths, resolveSudocadeHome } from '../../src/hub/contracts/home.js';
import { makeRaiseRequest, RAISE_POLL_MS, RAISE_REQUEST_TTL_MS } from '../../src/hub/contracts/raise.js';
import { TERMINAL_ENV_KEYS } from '../../src/hub/contracts/sessions.js';
import { modHomeFor, nodePlatform, resolveModHome, type ModHome } from '../../plugin/src/home.js';
import { checkRaise, RAISE_TITLE, startRaiseWatcher } from '../../plugin/src/raise.js';
import { MOD_TERMINAL_ENV_NAMES, readTerminalEnv } from '../../plugin/src/terminal-env.js';
import { createFakeIo, makeHomeDirs } from './fake-io.js';

let dir: string;
let home: ModHome;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sudocade-mod-raise-'));
  home = modHomeFor(process.platform, { SUDOCADE_HOME: join(dir, 'home') })!;
  await makeHomeDirs(home.home);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const NOW = 1_800_000_000_000;

async function put(id: string, body: unknown): Promise<string> {
  const path = join(home.raise, `claude-${id}.json`);
  await writeFile(path, typeof body === 'string' ? body : JSON.stringify(body));
  return path;
}

describe('raise requests', () => {
  it('shows a valid request once, deleting the file first', async () => {
    const io = createFakeIo({ now: NOW });
    await put('sess-1', makeRaiseRequest('claude', 'sess-1', NOW - 1000, 'abc', 'Snake paused. Back to Claude?'));
    expect(await checkRaise(io, home, 'sess-1')).toBe(true);
    expect(io.notifies).toEqual([{ text: 'Snake paused. Back to Claude?', title: RAISE_TITLE }]);
    expect(await readdir(home.raise)).toEqual([]);
    expect(await checkRaise(io, home, 'sess-1')).toBe(false);
    expect(io.notifies).toHaveLength(1);
  });

  it('deletes and ignores expired, mismatched, oversized and malformed requests', async () => {
    const io = createFakeIo({ now: NOW });
    const cases: [string, unknown][] = [
      ['sess-1', makeRaiseRequest('claude', 'sess-1', NOW - RAISE_REQUEST_TTL_MS - 1, 'a')],
      ['sess-2', makeRaiseRequest('claude', 'other', NOW, 'a')],
      ['sess-3', { ...makeRaiseRequest('claude', 'sess-3', NOW, 'a'), text: 'x'.repeat(5000) }],
      ['sess-4', '{"v":1,'],
      ['sess-5', makeRaiseRequest('codex', 'sess-5', NOW, 'a')],
    ];
    for (const [id, body] of cases) {
      await put(id, body);
      expect(await checkRaise(io, home, id)).toBe(false);
    }
    expect(io.notifies).toEqual([]);
    expect(await readdir(home.raise)).toEqual([]);
  });

  it('never looks outside run/raise for an unsafe id', async () => {
    const io = createFakeIo({ now: NOW });
    await writeFile(join(home.home, 'claude-x.json'), JSON.stringify(makeRaiseRequest('claude', 'x', NOW, 'a')));
    expect(await checkRaise(io, home, '../claude-x')).toBe(false);
    expect(await checkRaise(io, home, undefined)).toBe(false);
    expect(await readFile(join(home.home, 'claude-x.json'), 'utf8')).toContain('"x"');
  });

  it('the watcher follows the current id and stops when cancelled', async () => {
    const io = createFakeIo({ now: NOW });
    let id = 'sess-1';
    const timer = startRaiseWatcher(io, home, () => id);
    await io.advance(RAISE_POLL_MS);
    expect(io.notifies).toEqual([]);
    id = 'sess-2';
    await put('sess-2', makeRaiseRequest('claude', 'sess-2', NOW + RAISE_POLL_MS, 'b'));
    await io.advance(RAISE_POLL_MS);
    expect(io.notifies).toHaveLength(1);
    timer.cancel();
    await put('sess-2', makeRaiseRequest('claude', 'sess-2', NOW + 2 * RAISE_POLL_MS, 'c'));
    await io.advance(RAISE_POLL_MS * 3);
    expect(io.notifies).toHaveLength(1);
    expect(io.timerCount()).toBe(0);
  });
});

describe('home', () => {
  it('maps Claude Code platform words', () => {
    expect(nodePlatform('macos')).toBe('darwin');
    expect(nodePlatform('windows')).toBe('win32');
    expect(nodePlatform('wsl')).toBe('linux');
    expect(nodePlatform('linux')).toBe('linux');
    expect(nodePlatform('unknown')).toBeUndefined();
    expect(nodePlatform(undefined)).toBeUndefined();
  });

  it('resolves the same home and folders as every other Sudocade writer', () => {
    const cases: [string, Record<string, string>, string][] = [
      ['darwin', { HOME: '/Users/me' }, '/Users/me'],
      ['linux', { HOME: '/home/me', XDG_STATE_HOME: '/home/me/.state' }, '/home/me'],
      ['linux', { HOME: '/home/me', XDG_STATE_HOME: 'relative' }, '/home/me'],
      ['win32', { USERPROFILE: 'C:\\Users\\me', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }, 'C:\\Users\\me'],
      ['darwin', { HOME: '/Users/me', SUDOCADE_HOME: '/tmp/dh' }, '/Users/me'],
    ];
    for (const [platform, vars, homedir] of cases) {
      const mine = modHomeFor(platform, vars)!;
      const theirs = resolveSudocadeHome({ env: vars, platform, homedir }).path;
      const paths = sudocadePaths({ env: vars, platform, homedir });
      expect(mine.home).toBe(theirs);
      expect(mine.sessions).toBe(paths.sessions);
      expect(mine.raise).toBe(paths.raise);
    }
  });

  it('gives up without an absolute home', async () => {
    expect(modHomeFor('darwin', {})).toBeUndefined();
    expect(modHomeFor('darwin', { HOME: 'relative' })).toBeUndefined();
    expect(modHomeFor('win32', { HOME: '/x' })).toBeUndefined();
    expect(await resolveModHome(createFakeIo({ info: { platform: 'unknown' }, homeVars: { HOME: '/Users/me' } }))).toBeUndefined();
    expect((await resolveModHome(createFakeIo({ info: { platform: 'macos' }, homeVars: { HOME: '/Users/me' } })))?.home).toBe('/Users/me/.sudocade');
  });
});

describe('terminal env', () => {
  it('reads exactly the record whitelist', async () => {
    expect([...MOD_TERMINAL_ENV_NAMES].sort()).toEqual([...TERMINAL_ENV_KEYS].sort());
    const io = createFakeIo({ terminal: { TERM_PROGRAM: 'ghostty', GHOSTTY_SURFACE_ID: '7', TMUX: '' } });
    expect(await readTerminalEnv(io)).toEqual({ TERM_PROGRAM: 'ghostty', GHOSTTY_SURFACE_ID: '7' });
  });

  it('register.ts reads the variables in the order terminal-env.ts names them', async () => {
    const source = await readFile(fileURLToPath(new URL('../../plugin/src/register.ts', import.meta.url)), 'utf8');
    const block = source.slice(source.indexOf('terminalVars: ()'), source.indexOf(']),', source.indexOf('terminalVars: ()')));
    const names = [...block.matchAll(/\$\.env\.get\('([A-Za-z_]+)'\)/g)].map((m) => m[1]);
    expect(names).toEqual([...MOD_TERMINAL_ENV_NAMES]);
  });
});
