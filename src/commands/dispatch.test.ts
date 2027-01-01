import { describe, expect, it } from 'vitest';
import { BORROWED_NAME_PATTERN } from '../hub/contracts/catalog.js';
import { DEFAULT_CONFIG } from '../core/config.js';
import { CONFIG_KEYS, commandHelp, dispatch, sudocadeHelp, formatGameList, gameHelp, loadEngineCommands, type DispatchDeps, type EngineCommands, type ListedGame } from './dispatch.js';
import type { CommandContext } from './io.js';
import { HELP_TOPICS, routeCommand } from './router.js';

function harness(): { deps: DispatchDeps; out: string[]; err: string[]; legacyCalls: () => number } {
  const out: string[] = [];
  const err: string[] = [];
  let legacy = 0;
  return {
    out,
    err,
    legacyCalls: () => legacy,
    deps: {
      io: { out: (l) => out.push(l), err: (l) => err.push(l) },
      version: '0.3.0-test',
      runLegacy: async () => {
        legacy++;
      },
    },
  };
}

/** Fake commands; any command not overridden fails the test if called. */
function fakeCommands(_calls: string[], over: Partial<EngineCommands> = {}): EngineCommands {
  const unexpected = (name: string) => async (): Promise<never> => {
    throw new Error(`unexpected ${name}`);
  };
  return {
    play: unexpected('play'),
    doctor: unexpected('doctor'),
    termReset: unexpected('termReset'),
    open: unexpected('open'),
    hub: unexpected('hub'),
    status: unexpected('status'),
    achievements: unexpected('achievements'),
    report: unexpected('report'),
    setup: unexpected('setup'),
    classic: unexpected('classic'),
    games: unexpected('games'),
    ...over,
  };
}

describe('dispatch()', () => {
  it('prints the version', async () => {
    const h = harness();
    expect(await dispatch({ kind: 'version' }, h.deps)).toBe(0);
    expect(h.out).toEqual(['0.3.0-test']);
    expect(h.legacyCalls()).toBe(0);
  });

  it('prints one Sudocade help and never hands over to the legacy CLI (CL-04)', async () => {
    const h = harness();
    expect(await dispatch({ kind: 'help' }, h.deps)).toBe(0);
    const text = h.out.join('\n');
    for (const cmd of ['sudocade open', 'sudocade hub', 'sudocade status', 'sudocade setup claude|codex', 'sudocade list', 'sudocade random', 'sudocade play', 'sudocade doctor', 'sudocade term-reset', 'sudocade settings', 'sudocade config']) {
      expect(text, cmd).toContain(cmd);
    }
    expect(text).toBe(sudocadeHelp('0.3.0-test'));
    expect(text).toContain('Sudocade 0.3.0-test');
    expect(text).toContain('Legacy (the 0.2 install');
    // CR-10: no classic game is listed any more, so the help does not advertise a classic games section.
    expect(text).not.toContain('Classic games');
    expect(text).not.toMatch(/claude-game/i);
    expect(text).not.toContain('Claude Game');
    // DEC-17: the standalone sidebar is not advertised as a live sessions view.
    expect(text).not.toContain('F2: sessions sidebar');
    expect(text).not.toContain('being built alongside');
    expect(h.legacyCalls()).toBe(0);
    expect(h.err).toEqual([]);
  });

  it('prints one command\'s usage for `<command> --help`, with exit code 0 (CL-05)', async () => {
    for (const topic of HELP_TOPICS) {
      const h = harness();
      expect(await dispatch({ kind: 'help', topic }, h.deps), topic).toBe(0);
      const text = h.out.join('\n');
      expect(text, topic).toMatch(new RegExp(`^Usage: sudocade ${topic}\\b`));
      expect(text, topic).toBe(commandHelp(topic));
      expect(text, topic).not.toMatch(/claude-game/i);
      expect(h.legacyCalls()).toBe(0);
    }
  });

  it('routes and prints `<command> --help` end to end for every command (CL-05)', async () => {
    const ctx = { engineGames: new Set(['snake']), hubGames: [{ id: 'snake', engine: true }] };
    for (const argv of [
      ['open', '--help'],
      ['hub', '-h'],
      ['status', '--help'],
      ['achievements', '--help'],
      ['doctor', '-h'],
      ['term-reset', '--help'],
      ['classic', '--help'],
      ['play', '--help'],
      ['report', '--help'],
      ['setup', '-h'],
      ['list', '--help'],
      ['random', '-h'],
      ['settings', '--help'],
      ['config', '--help'],
      ['uninstall', '-h'],
      ['desktop', '--help'],
    ]) {
      const h = harness();
      expect(await dispatch(routeCommand(argv, ctx), h.deps), argv.join(' ')).toBe(0);
      expect(h.out.join('\n'), argv.join(' ')).toMatch(new RegExp(`^Usage: sudocade ${argv[0]}`));
      expect(h.err, argv.join(' ')).toEqual([]);
      expect(h.legacyCalls()).toBe(0);
    }
  });

  // Regression (CR-20): these three went to the legacy CLI, which answered 'Unknown option --help',
  // 'Unknown key "--help"' and, for uninstall, removed the old install.
  it('answers --help for the legacy commands itself: settings, config, uninstall, the retired launcher', async () => {
    const ctx = { engineGames: new Set(['snake']), hubGames: [{ id: 'snake', engine: true }] };
    const run = async (argv: string[]): Promise<string> => {
      const h = harness();
      expect(await dispatch(routeCommand(argv, ctx), h.deps), argv.join(' ')).toBe(0);
      expect(h.legacyCalls(), argv.join(' ')).toBe(0);
      expect(h.err).toEqual([]);
      return h.out.join('\n');
    };
    expect(await run(['settings', '--help'])).toContain('sudocade config [key] [value]');
    const config = await run(['config', '--help']);
    for (const key of Object.keys(DEFAULT_CONFIG)) expect(config, key).toContain(key);
    expect([...CONFIG_KEYS].sort()).toEqual(Object.keys(DEFAULT_CONFIG).sort());
    expect(await run(['uninstall', '--help'])).toMatch(/^Usage: sudocade uninstall\n {2}Removes what an old 0\.2 install left behind/);
    for (const cmd of ['launcher', 'plugin']) expect(await run([cmd, '--help']), cmd).toMatch(/^Usage: sudocade desktop remove/);
    // Nothing printable but text: no escape bytes in any usage.
    for (const topic of HELP_TOPICS) expect(commandHelp(topic), topic).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f]/);
  });

  // Regression (CR-20): `sudocade chess --help` printed the usage of `sudocade play`.
  it('prints a game\'s own usage for `<game> --help`', async () => {
    const ctx = {
      engineGames: new Set(['snake']),
      hubGames: [
        { id: 'snake', engine: true, title: 'Snake' },
        { id: 'chess', engine: false, title: 'Chess' },
      ],
    };
    const chess = harness();
    expect(await dispatch(routeCommand(['chess', '--help'], ctx), chess.deps)).toBe(0);
    expect(chess.out.join('\n')).toBe(gameHelp({ id: 'chess', engine: false, title: 'Chess' }));
    expect(chess.out.join('\n')).toMatch(/^Usage: sudocade chess\n {2}Plays Chess in this terminal \(`sudocade play chess` is the same\)\. A classic game/);
    expect(chess.out.join('\n')).not.toContain('--seed');
    expect(chess.legacyCalls()).toBe(0);
    const snake = harness();
    expect(await dispatch(routeCommand(['play', 'snake', '-h'], ctx), snake.deps)).toBe(0);
    expect(snake.out.join('\n')).toMatch(/^Usage: sudocade snake \[--seed N\] \[--sidebar\] \[--writer worker\|inline\]\n {2}Plays Snake in this terminal, without the hub/);
    expect(snake.out.join('\n')).toContain('`sudocade open snake` opens the hub on it');
    // A game the catalog gave no title for is named by its id.
    expect(gameHelp({ id: 'snake', engine: true })).toContain('Plays snake in this terminal');
  });

  it('hands legacy routes over without printing anything', async () => {
    const h = harness();
    expect(await dispatch({ kind: 'legacy' }, h.deps)).toBeUndefined();
    expect(h.legacyCalls()).toBe(1);
    expect([...h.out, ...h.err]).toEqual([]);
  });

  it('runs engine commands through the lazily loaded command set', async () => {
    const h = harness();
    const calls: string[] = [];
    const commands = fakeCommands(calls, {
      play: async (route) => (calls.push(`play ${route.gameId} ${route.args.join(' ')}`), 0),
      doctor: async (args, _io, version) => (calls.push(`doctor ${JSON.stringify(args)} ${version}`), 0),
      termReset: async (mode) => (calls.push(`term-reset ${mode}`), 0),
    });
    let loads = 0;
    const deps = { ...h.deps, commands: async () => (loads++, commands) };
    expect(await dispatch({ kind: 'play', gameId: 'cloud-hopper', args: ['--seed', '4'] }, deps)).toBe(0);
    expect(await dispatch({ kind: 'doctor', json: true, bench: false }, deps)).toBe(0);
    expect(await dispatch({ kind: 'term-reset', mode: 'print' }, deps)).toBe(0);
    expect(calls).toEqual(['play cloud-hopper --seed 4', 'doctor {"json":true,"bench":false} 0.3.0-test', 'term-reset print']);
    expect(loads).toBe(3);
    expect(h.legacyCalls()).toBe(0);
  });

  it('runs hub commands with a command context built from the host', async () => {
    const h = harness();
    const seen: Array<[string, unknown, CommandContext]> = [];
    const log = (name: string) => async (args: unknown, ctx: CommandContext) => (seen.push([name, args, ctx]), 0);
    const commands = fakeCommands([], { open: log('open'), hub: log('hub'), status: log('status'), achievements: log('achievements'), report: log('report'), setup: log('setup'), classic: log('classic') });
    const host = { env: { CODEX_THREAD_ID: 'th_1' }, platform: 'linux', cwd: '/w', self: ['/usr/bin/node', '/app/dist/main.js'] };
    const deps = { ...h.deps, host, commands: async () => commands };
    await dispatch({ kind: 'open', args: { from: 'codex', session: 'th_1', here: false, json: false } }, deps);
    await dispatch({ kind: 'hub', args: { window: true, game: 'snake' } }, deps);
    await dispatch({ kind: 'status', json: true }, deps);
    await dispatch({ kind: 'achievements', json: false, game: 'snake' }, deps);
    await dispatch({ kind: 'report', agent: 'codex', event: 'stop', args: [] }, deps);
    await dispatch({ kind: 'setup', agent: 'claude', args: ['--check'] }, deps);
    await dispatch({ kind: 'classic', gameId: 'chess', args: [] }, deps);
    expect(seen.map(([name, args]) => [name, args])).toEqual([
      ['open', { from: 'codex', session: 'th_1', here: false, json: false }],
      ['hub', { window: true, game: 'snake' }],
      ['status', { json: true }],
      ['achievements', { json: false, game: 'snake' }],
      ['report', { agent: 'codex', event: 'stop', args: [] }],
      ['setup', { agent: 'claude', args: ['--check'] }],
      ['classic', { gameId: 'chess', args: [] }],
    ]);
    const ctx = seen[0]![2];
    expect(ctx).toMatchObject({ ...host, version: '0.3.0-test' });
    ctx.io.out('hello');
    expect(h.out).toEqual(['hello']);
  });

  it('gives hub commands an empty host by default', async () => {
    const h = harness();
    let ctx: CommandContext | undefined;
    const commands = fakeCommands([], { status: async (_a, c) => ((ctx = c), 0) });
    await dispatch({ kind: 'status', json: false }, { ...h.deps, commands: async () => commands });
    expect(ctx).toMatchObject({ env: {}, platform: 'unknown', self: [] });
  });

  it('passes engine exit codes through', async () => {
    const h = harness();
    const commands = fakeCommands([], { play: async () => 143, open: async () => 3 });
    expect(await dispatch({ kind: 'play', gameId: 'x', args: [] }, { ...h.deps, commands: async () => commands })).toBe(143);
    expect(await dispatch({ kind: 'open', args: { from: 'shell', here: true, json: false } }, { ...h.deps, commands: async () => commands })).toBe(3);
  });

  it('never loads the engine for version, help or legacy routes', async () => {
    const h = harness();
    let loads = 0;
    const deps = { ...h.deps, commands: async (): Promise<EngineCommands> => (loads++, Promise.reject(new Error('not loaded'))) };
    await dispatch({ kind: 'version' }, deps);
    await dispatch({ kind: 'help' }, deps);
    await dispatch({ kind: 'help', topic: 'play' }, deps);
    await dispatch({ kind: 'legacy' }, deps);
    await dispatch({ kind: 'usage-error', message: 'x' }, deps);
    expect(loads).toBe(0);
  });

  it('loads the real commands, each on first use', async () => {
    const commands = await loadEngineCommands();
    for (const name of ['play', 'doctor', 'termReset', 'open', 'hub', 'status', 'achievements', 'report', 'setup', 'classic', 'games'] as const) {
      expect(typeof commands[name], name).toBe('function');
    }
  });

  it('lists the hub catalog: every hub game, hub taglines, ◦ for classic, no borrowed names (CL-03)', async () => {
    const games = await (await loadEngineCommands()).games();
    const { HUB_GAMES } = await import('../games/catalog.js');
    expect(games.map((g) => g.id)).toEqual(HUB_GAMES.map((g) => g.info.id));
    expect(games.find((g) => g.id === 'chess')).toMatchObject({ kind: 'engine', tagline: HUB_GAMES.find((g) => g.info.id === 'chess')!.info.tagline });
    expect(games.find((g) => g.id === 'snake')).toMatchObject({ kind: 'engine' });
    const h = harness();
    expect(await dispatch({ kind: 'list', format: 'table' }, { ...h.deps, commands: loadEngineCommands })).toBe(0);
    const text = h.out.join('\n');
    for (const g of HUB_GAMES) {
      const row = h.out.find((l) => l.includes(` ${g.info.id} `));
      expect(row, g.info.id).toBeDefined();
      expect(row!).toContain(g.info.title);
      expect(row!).toContain(g.info.tagline);
      expect(row!.trimStart().startsWith('◦'), g.info.id).toBe(g.runtime.kind === 'classic');
    }
    expect(text).toContain('random');
    // The legacy list's wording is gone: no Claude-only taglines, no borrowed names.
    expect(text).not.toMatch(/claude/i);
    expect(BORROWED_NAME_PATTERN.test(text)).toBe(false);
    expect(h.legacyCalls()).toBe(0);
  });

  it('prints `sudocade list --json` as one valid JSON array and --ids one id per line', async () => {
    const games: ListedGame[] = [
      { id: 'snake', title: 'Snake', tagline: 'Eat, grow.', kind: 'engine' },
      { id: 'chess', title: 'Chess', tagline: 'Full rules.', kind: 'classic' },
    ];
    const json = formatGameList(games, 'json');
    expect(json).toHaveLength(1);
    expect(JSON.parse(json[0]!)).toEqual(games);
    expect(formatGameList(games, 'ids')).toEqual(['snake', 'chess', 'random']);
    const table = formatGameList(games, 'table');
    expect(table[0]).toMatch(/^ {4}snake +Snake +Eat, grow\.$/);
    expect(table[1]).toMatch(/^ {2}◦ chess +Chess +Full rules\.$/);
    const h = harness();
    const commands = fakeCommands([], { games: async () => games });
    expect(await dispatch({ kind: 'list', format: 'json' }, { ...h.deps, commands: async () => commands })).toBe(0);
    expect(JSON.parse(h.out.join('\n'))).toEqual(games);
  });

  it('reports usage errors with exit code 2', async () => {
    const h = harness();
    expect(await dispatch({ kind: 'usage-error', message: 'bad' }, h.deps)).toBe(2);
    expect(h.err).toEqual(['bad']);
  });
});
