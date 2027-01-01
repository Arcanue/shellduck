import { describe, expect, it } from 'vitest';
import { HELP_TOPICS, routeCommand, type RouterContext } from './router.js';

const ctx = { engineGames: new Set(['cloud-hopper']) };

/** The real shape: engine ports and classic games, as src/main.ts passes HUB_GAMES. */
const hubGames = [
  { id: 'cloud-hopper', engine: true },
  { id: 'snake', engine: true },
  { id: 'chess', engine: false },
  { id: 'tic-tac-toe', engine: true },
  { id: 'sudoku', engine: false },
];
const full: RouterContext = { engineGames: new Set(['cloud-hopper', 'snake', 'tic-tac-toe']), hubGames };

describe('routeCommand()', () => {
  it('routes play to the engine only for engine games', () => {
    expect(routeCommand(['play', 'cloud-hopper'], ctx)).toEqual({ kind: 'play', gameId: 'cloud-hopper', args: [] });
    expect(routeCommand(['play', 'cloud-hopper', '--seed', '4'], ctx)).toEqual({ kind: 'play', gameId: 'cloud-hopper', args: ['--seed', '4'] });
    expect(routeCommand(['play', 'snake'], ctx)).toEqual({ kind: 'legacy' });
    expect(routeCommand(['play', 'random'], ctx)).toEqual({ kind: 'legacy' });
    expect(routeCommand(['play'], ctx)).toEqual({ kind: 'legacy' });
  });

  it('opens the hub for a bare play once every catalog game is an engine game', () => {
    const allEngine: RouterContext = { engineGames: new Set(['snake']), hubGames: [{ id: 'snake', engine: true }] };
    expect(routeCommand(['play'], allEngine).kind).toBe('open');
    expect(routeCommand(['play'], full)).toEqual({ kind: 'legacy' });
  });

  // CR-01: with every classic game ported the legacy menu is empty and crashed on these lines.
  it('reads old interactive lines itself once no classic game is left', () => {
    const allEngine: RouterContext = { engineGames: new Set(['snake', 'chess']), hubGames: [{ id: 'snake', engine: true }, { id: 'chess', engine: true }], random: () => 0.9 };
    expect(routeCommand(['--embedded'], allEngine).kind).toBe('open');
    expect(routeCommand(['--from-hook'], allEngine).kind).toBe('open');
    const withSession = routeCommand(['--embedded', '--session', 'abc-123'], allEngine);
    expect(withSession.kind === 'open' && withSession.args.session).toBe('abc-123');
    expect(routeCommand(['--session', 'abc-123', '--from-hook', '--claude-pane', '%3', '--launch-scope', 'tmux@1'], allEngine).kind).toBe('open');
    expect(routeCommand(['--embedded', 'snake'], allEngine)).toEqual({ kind: 'play', gameId: 'snake', args: [] });
    expect(routeCommand(['--embedded', 'random'], allEngine)).toEqual({ kind: 'play', gameId: 'chess', args: [] });
    expect(routeCommand(['play', '--embedded'], allEngine).kind).toBe('open');
    // Settings, an unknown game and an unknown flag stay with the legacy CLI (it shows or reports them).
    expect(routeCommand(['--embedded', 'settings'], allEngine)).toEqual({ kind: 'legacy' });
    expect(routeCommand(['--embedded', 'nope'], allEngine)).toEqual({ kind: 'legacy' });
    expect(routeCommand(['--embedded', '--bogus'], allEngine)).toEqual({ kind: 'legacy' });
    // With a classic game left they keep their legacy route.
    expect(routeCommand(['--embedded'], full)).toEqual({ kind: 'legacy' });
  });

  it('routes doctor with its flags', () => {
    expect(routeCommand(['doctor'], ctx)).toEqual({ kind: 'doctor', json: false, bench: false });
    expect(routeCommand(['doctor', '--json', '--bench'], ctx)).toEqual({ kind: 'doctor', json: true, bench: true });
    expect(routeCommand(['doctor', 'audio', '--json'], ctx)).toEqual({ kind: 'doctor', json: true, bench: false, topic: 'audio' });
  });

  it('routes term-reset and its output modes', () => {
    expect(routeCommand(['term-reset'], ctx)).toEqual({ kind: 'term-reset', mode: 'reset' });
    expect(routeCommand(['term-reset', '--print'], ctx)).toEqual({ kind: 'term-reset', mode: 'print' });
    expect(routeCommand(['term-reset', '--powershell'], ctx)).toEqual({ kind: 'term-reset', mode: 'powershell' });
    expect(routeCommand(['term-reset', '--launcher'], ctx)).toEqual({ kind: 'term-reset', mode: 'launcher' });
    expect(routeCommand(['term-reset', '--bogus'], ctx).kind).toBe('usage-error');
    expect(routeCommand(['term-reset', '--print', '--launcher'], ctx).kind).toBe('usage-error');
  });

  it('rejects unknown doctor options and extra arguments', () => {
    expect(routeCommand(['doctor', '--fast'], ctx).kind).toBe('usage-error');
    expect(routeCommand(['doctor', 'audio', 'video'], ctx).kind).toBe('usage-error');
  });

  it('answers version and help itself', () => {
    for (const v of ['version', '--version', '-v']) expect(routeCommand([v], ctx)).toEqual({ kind: 'version' });
    for (const h of ['help', '--help', '-h']) expect(routeCommand([h], ctx)).toEqual({ kind: 'help' });
    expect(routeCommand(['help', 'open'], ctx)).toEqual({ kind: 'help', topic: 'open' });
    expect(routeCommand(['help', 'cloud-hopper'], ctx)).toEqual({ kind: 'help', topic: 'play', game: { id: 'cloud-hopper', engine: true } });
    expect(routeCommand(['help', 'nonsense'], ctx)).toEqual({ kind: 'help' });
  });

  it('hands every other command line to the legacy CLI untouched', () => {
    for (const argv of [['hook', 'stop'], ['setup'], ['setup', '--hooks'], ['install'], ['install', 'claude'], ['chess'], ['play'], ['play', 'chess'], ['settings'], ['--from-hook', '--session', 'x'], ['--session', 'x', '--from-hook'], ['--embedded'], ['--embedded', 'snake'], ['config', 'fontSize', '15'], ['plugin'], ['launcher'], ['desktop'], ['uninstall']]) {
      expect(routeCommand(argv, full), argv.join(' ')).toEqual({ kind: 'legacy' });
    }
  });
});

describe('ported games and random (DEC-16, CL-08)', () => {
  it('runs a ported game by its bare id on the engine, like `sudocade play <id>`', () => {
    expect(routeCommand(['snake'], full)).toEqual({ kind: 'play', gameId: 'snake', args: [] });
    expect(routeCommand(['tic-tac-toe'], full)).toEqual({ kind: 'play', gameId: 'tic-tac-toe', args: [] });
    expect(routeCommand(['cloud-hopper', '--seed', '7'], full)).toEqual({ kind: 'play', gameId: 'cloud-hopper', args: ['--seed', '7'] });
    expect(routeCommand(['play', 'snake'], full)).toEqual({ kind: 'play', gameId: 'snake', args: [] });
    // A classic game keeps its legacy route.
    expect(routeCommand(['chess'], full)).toEqual({ kind: 'legacy' });
  });

  it('picks `sudocade random` from the hub catalog: engine games play, classic games run as classic', () => {
    const at = (r: number): RouterContext => ({ ...full, random: () => r });
    expect(routeCommand(['random'], at(0))).toEqual({ kind: 'play', gameId: 'cloud-hopper', args: [] });
    expect(routeCommand(['random'], at(0.45))).toEqual({ kind: 'classic', gameId: 'chess', args: [] });
    expect(routeCommand(['random'], at(0.9999))).toEqual({ kind: 'classic', gameId: 'sudoku', args: [] });
    expect(routeCommand(['play', 'random'], at(0.7))).toEqual({ kind: 'play', gameId: 'tic-tac-toe', args: [] });
    // Every pick is a catalog game, never the legacy roulette.
    for (let i = 0; i < 50; i++) {
      const r = routeCommand(['random'], at(i / 50));
      expect(r.kind === 'play' || r.kind === 'classic', String(i)).toBe(true);
      expect(hubGames.map((g) => g.id)).toContain((r as { gameId: string }).gameId);
    }
    expect(routeCommand(['random', 'now'], full).kind).toBe('usage-error');
    // Without a catalog (some callers) it stays with the legacy CLI.
    expect(routeCommand(['random'], ctx)).toEqual({ kind: 'legacy' });
  });
});

describe('sudocade list (CL-03)', () => {
  it('is routed here, with its formats', () => {
    expect(routeCommand(['list'], ctx)).toEqual({ kind: 'list', format: 'table' });
    expect(routeCommand(['list', '--json'], ctx)).toEqual({ kind: 'list', format: 'json' });
    expect(routeCommand(['list', '--ids'], ctx)).toEqual({ kind: 'list', format: 'ids' });
    expect(routeCommand(['list', '--all'], ctx).kind).toBe('usage-error');
    expect(routeCommand(['list', '--json', '--ids'], ctx).kind).toBe('usage-error');
  });
});

describe('<command> --help (CL-05)', () => {
  it('prints the usage of every command this router owns, with --help and -h', () => {
    const cases: Array<[string[], string]> = [
      [['open'], 'open'],
      [['hub'], 'hub'],
      [['status'], 'status'],
      [['achievements'], 'achievements'],
      [['doctor'], 'doctor'],
      [['term-reset'], 'term-reset'],
      [['classic'], 'classic'],
      [['play'], 'play'],
      [['report'], 'report'],
      [['setup'], 'setup'],
      [['list'], 'list'],
      [['random'], 'random'],
      // The legacy CLI's commands: their help is answered here, the commands themselves stay legacy.
      [['settings'], 'settings'],
      [['config'], 'config'],
      [['uninstall'], 'uninstall'],
      [['desktop'], 'desktop'],
    ];
    expect(cases.map(([, t]) => t).sort()).toEqual([...HELP_TOPICS].sort());
    for (const [argv, topic] of cases) {
      for (const flag of ['--help', '-h']) expect(routeCommand([...argv, flag], full), `${argv.join(' ')} ${flag}`).toEqual({ kind: 'help', topic });
    }
  });

  it('finds the flag after other arguments, and for game ids', () => {
    expect(routeCommand(['open', '--game', 'snake', '--help'], full)).toEqual({ kind: 'help', topic: 'open' });
    expect(routeCommand(['hub', '--window', '-h'], full)).toEqual({ kind: 'help', topic: 'hub' });
    expect(routeCommand(['doctor', 'audio', '--help'], full)).toEqual({ kind: 'help', topic: 'doctor' });
    expect(routeCommand(['--here', '--help'], full)).toEqual({ kind: 'help', topic: 'open' });
    expect(routeCommand(['install', '--help'], full)).toEqual({ kind: 'help', topic: 'setup' });
  });

  // Regression (CR-20): `sudocade chess --help` printed the usage of `sudocade play`.
  it('gives a game id the usage of that game', () => {
    const snake = full.hubGames!.find((g) => g.id === 'snake')!;
    const chess = full.hubGames!.find((g) => g.id === 'chess')!;
    expect(chess.engine).toBe(false);
    expect(routeCommand(['snake', '--help'], full)).toEqual({ kind: 'help', topic: 'play', game: snake });
    expect(routeCommand(['chess', '-h'], full)).toEqual({ kind: 'help', topic: 'play', game: chess });
    expect(routeCommand(['play', 'snake', '--help'], full)).toEqual({ kind: 'help', topic: 'play', game: snake });
    expect(routeCommand(['play', '--help', 'chess'], full)).toEqual({ kind: 'help', topic: 'play', game: chess });
    expect(routeCommand(['play', 'nosuchgame', '--help'], full)).toEqual({ kind: 'help', topic: 'play' });
    expect(routeCommand(['help', 'chess'], full)).toEqual({ kind: 'help', topic: 'play', game: chess });
    // Without a catalog an engine id is still known.
    expect(routeCommand(['snake', '--help'], { engineGames: new Set(['snake']) })).toEqual({ kind: 'help', topic: 'play', game: { id: 'snake', engine: true } });
  });

  // Regression (CR-20): `sudocade settings --help` answered 'Unknown option --help', `sudocade config --help`
  // 'Unknown key "--help"', and `sudocade uninstall --help` went to the legacy CLI, which uninstalled.
  it('never hands a request for help to the legacy CLI', () => {
    expect(routeCommand(['settings', '--help'], full)).toEqual({ kind: 'help', topic: 'settings' });
    expect(routeCommand(['config', '-h'], full)).toEqual({ kind: 'help', topic: 'config' });
    expect(routeCommand(['uninstall', '--help'], full)).toEqual({ kind: 'help', topic: 'uninstall' });
    for (const cmd of ['desktop', 'launcher', 'plugin']) {
      expect(routeCommand([cmd, '--help'], full), cmd).toEqual({ kind: 'help', topic: 'desktop' });
      expect(routeCommand([cmd, 'remove', '-h'], full), cmd).toEqual({ kind: 'help', topic: 'desktop' });
    }
    expect(routeCommand(['help', 'uninstall'], full)).toEqual({ kind: 'help', topic: 'uninstall' });
    // A command nobody knows that asks for help gets the Sudocade help.
    expect(routeCommand(['nonsense', '--help'], full)).toEqual({ kind: 'help' });
    expect(routeCommand(['version', '-h'], full)).toEqual({ kind: 'help' });
  });

  it('leaves a config value, the old hooks and legacy flag lines alone', () => {
    // Only a leading --help asks for help: `-h` may be part of a terminal command to store.
    expect(routeCommand(['config', 'terminalCommand', 'xterm', '-h'], full)).toEqual({ kind: 'legacy' });
    expect(routeCommand(['hook', 'stop', '--help'], full)).toEqual({ kind: 'legacy' });
    expect(routeCommand(['--embedded', '--help'], full)).toEqual({ kind: 'legacy' });
    // Without the flag the legacy commands still run.
    for (const cmd of ['settings', 'config', 'uninstall', 'desktop']) expect(routeCommand([cmd], full), cmd).toEqual({ kind: 'legacy' });
  });

  it('leaves hook arguments and the setup command\'s own --help alone', () => {
    // A hook passes its own arguments: only a leading --help is a request for help.
    expect(routeCommand(['report', 'codex', 'stop', '--help'], full)).toEqual({ kind: 'report', agent: 'codex', event: 'stop', args: ['--help'] });
    expect(routeCommand(['setup', 'claude', '--help'], full)).toEqual({ kind: 'setup', agent: 'claude', args: ['--help'] });
    expect(routeCommand(['setup', 'codex', '-h'], full)).toEqual({ kind: 'setup', agent: 'codex', args: ['-h'] });
  });
});

describe('--game ids are checked against the catalog (CL-06)', () => {
  it('rejects an unknown id for open and hub with a pointer to sudocade list', () => {
    const message = 'Unknown game "nosuchgame". Run `sudocade list`.';
    expect(routeCommand(['open', '--game', 'nosuchgame'], full)).toEqual({ kind: 'usage-error', message });
    expect(routeCommand(['open', 'nosuchgame'], full)).toEqual({ kind: 'usage-error', message });
    expect(routeCommand(['--game=nosuchgame'], full)).toEqual({ kind: 'usage-error', message });
    expect(routeCommand(['--here', '--game', 'nosuchgame'], full)).toEqual({ kind: 'usage-error', message });
    expect(routeCommand(['hub', '--game', 'nosuchgame'], full)).toEqual({ kind: 'usage-error', message });
    expect(routeCommand(['hub', '--game=nosuchgame', '--window'], full)).toEqual({ kind: 'usage-error', message });
  });

  it('accepts every catalog id, engine and classic', () => {
    expect(routeCommand(['open', '--game', 'chess'], full)).toMatchObject({ kind: 'open', args: { game: 'chess' } });
    expect(routeCommand(['open', 'snake'], full)).toMatchObject({ kind: 'open', args: { game: 'snake' } });
    expect(routeCommand(['hub', '--game', 'sudoku'], full)).toMatchObject({ kind: 'hub', args: { game: 'sudoku' } });
    expect(routeCommand(['open'], full)).toMatchObject({ kind: 'open' });
  });
});

describe('hub routes', () => {
  it('opens the hub for a bare sudocade, inferring who asks', () => {
    expect(routeCommand([], ctx)).toEqual({ kind: 'open', args: { from: 'shell', here: false, json: false } });
    expect(routeCommand([], { ...ctx, env: { CODEX_THREAD_ID: 'th_7' } })).toEqual({ kind: 'open', args: { from: 'codex', session: 'th_7', here: false, json: false } });
    expect(routeCommand([], { ...ctx, env: { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'c-2' } })).toEqual({ kind: 'open', args: { from: 'claude', session: 'c-2', here: false, json: false } });
  });

  it('routes open with its flags, and bare open flags', () => {
    expect(routeCommand(['open', 'chess'], ctx)).toEqual({ kind: 'open', args: { from: 'shell', game: 'chess', here: false, json: false } });
    expect(routeCommand(['open', '--from', 'claude', '--session', 's1', '--json'], ctx)).toEqual({ kind: 'open', args: { from: 'claude', session: 's1', here: false, json: true } });
    expect(routeCommand(['--here'], ctx)).toEqual({ kind: 'open', args: { from: 'shell', here: true, json: false } });
    expect(routeCommand(['--game=snake'], ctx)).toMatchObject({ kind: 'open', args: { game: 'snake' } });
    expect(routeCommand(['open', '--bogus'], ctx).kind).toBe('usage-error');
    expect(routeCommand(['--from', 'vim'], ctx).kind).toBe('usage-error');
  });

  it('routes hub with its options', () => {
    expect(routeCommand(['hub'], ctx)).toEqual({ kind: 'hub', args: { window: false } });
    expect(routeCommand(['hub', '--window', '--game', 'snake', '--section=sessions', '--from', 'codex', '--session', 'th_1'], ctx)).toEqual({
      kind: 'hub',
      args: { window: true, game: 'snake', section: 'sessions', from: 'codex', session: 'th_1' },
    });
    expect(routeCommand(['hub', '--session', ''], ctx)).toEqual({ kind: 'hub', args: { window: false } });
    for (const bad of [['hub', '--section', 'arcade'], ['hub', '--game', 'Snake!'], ['hub', '--from', 'x'], ['hub', '--game'], ['hub', 'extra'], ['hub', '--nope'], ['hub', '--session', '../x']]) {
      expect(routeCommand(bad, ctx).kind, bad.join(' ')).toBe('usage-error');
    }
  });

  it('routes achievements: all, one game, the hub-wide set; an unknown game or option is a usage error', () => {
    expect(routeCommand(['achievements'], full)).toEqual({ kind: 'achievements', json: false });
    expect(routeCommand(['achievements', '--json', 'snake'], full)).toEqual({ kind: 'achievements', json: true, game: 'snake' });
    expect(routeCommand(['achievements', 'sudocade'], full)).toEqual({ kind: 'achievements', json: false, game: 'sudocade' });
    expect(routeCommand(['achievements', 'nosuchgame'], full)).toEqual({ kind: 'usage-error', message: 'Unknown game "nosuchgame". Run `sudocade list`.' });
    for (const bad of [['--all'], ['snake', 'chess']]) expect(routeCommand(['achievements', ...bad], full).kind, bad.join(' ')).toBe('usage-error');
  });

  it('routes status, report, setup and classic', () => {
    expect(routeCommand(['status'], ctx)).toEqual({ kind: 'status', json: false });
    expect(routeCommand(['status', '--json'], ctx)).toEqual({ kind: 'status', json: true });
    expect(routeCommand(['status', '--all'], ctx).kind).toBe('usage-error');
    expect(routeCommand(['report', 'codex', 'stop'], ctx)).toEqual({ kind: 'report', agent: 'codex', event: 'stop', args: [] });
    expect(routeCommand(['report'], ctx)).toEqual({ kind: 'report', agent: '', event: '', args: [] });
    expect(routeCommand(['setup', 'claude'], ctx)).toEqual({ kind: 'setup', agent: 'claude', args: [] });
    expect(routeCommand(['setup', 'codex', '--check'], ctx)).toEqual({ kind: 'setup', agent: 'codex', args: ['--check'] });
    expect(routeCommand(['classic', 'chess', '--x'], ctx)).toEqual({ kind: 'classic', gameId: 'chess', args: ['--x'] });
    expect(routeCommand(['classic'], ctx).kind).toBe('usage-error');
  });
});

