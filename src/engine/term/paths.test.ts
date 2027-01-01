import { describe, expect, it } from 'vitest';
import { sudocadePaths, isAbsolutePath } from '../../hub/contracts/home.js';
import { TERMINALS_CACHE_FILE, sudocadeHome, isAbsolutePathOn, terminalsCachePath } from './paths.js';

describe('sudocadeHome', () => {
  it('honours an absolute SUDOCADE_HOME on every platform', () => {
    for (const platform of ['darwin', 'linux', 'freebsd']) {
      expect(sudocadeHome({ SUDOCADE_HOME: '/srv/sudocade' }, platform, '/home/u')).toBe('/srv/sudocade');
    }
    expect(sudocadeHome({ SUDOCADE_HOME: 'D:\\sudocade' }, 'win32', 'C:\\Users\\u')).toBe('D:\\sudocade');
    expect(sudocadeHome({ SUDOCADE_HOME: '\\\\server\\share\\sudocade' }, 'win32', 'C:\\Users\\u')).toBe('\\\\server\\share\\sudocade');
  });

  it('ignores a blank SUDOCADE_HOME', () => {
    expect(sudocadeHome({ SUDOCADE_HOME: '  ' }, 'darwin', '/Users/u')).toBe('/Users/u/.sudocade');
    expect(sudocadeHome({ SUDOCADE_HOME: '' }, 'linux', '/home/u')).toBe('/home/u/.local/state/sudocade');
  });

  // RT-16: the hub ignored a relative SUDOCADE_HOME (and now says so) while the probe cache followed
  // it: `terminals.json` landed in a directory relative to wherever the hub was started.
  it('ignores a relative SUDOCADE_HOME, as the hub does, so the probe cache stays in the home the hub uses', () => {
    expect(sudocadeHome({ SUDOCADE_HOME: 'relative/home' }, 'darwin', '/Users/u')).toBe('/Users/u/.sudocade');
    expect(sudocadeHome({ SUDOCADE_HOME: './home' }, 'linux', '/home/u')).toBe('/home/u/.local/state/sudocade');
    expect(sudocadeHome({ SUDOCADE_HOME: 'sudocade' }, 'win32', 'C:\\Users\\u')).toBe('C:\\Users\\u\\AppData\\Local\\sudocade');
    // A POSIX path is not absolute on Windows, nor a drive path on POSIX.
    expect(sudocadeHome({ SUDOCADE_HOME: '/srv/sudocade' }, 'win32', 'C:\\Users\\u')).toBe('C:\\Users\\u\\AppData\\Local\\sudocade');
    expect(sudocadeHome({ SUDOCADE_HOME: 'C:\\sudocade' }, 'darwin', '/Users/u')).toBe('/Users/u/.sudocade');
  });

  // The engine cannot import the hub (engine.md §2), so the rule exists twice: this keeps the two
  // from drifting apart. Paths are compared as directories: on Windows `/` and `\\` both separate,
  // and a trailing separator means nothing.
  const same = (path: string, platform: string): string => (platform === 'win32' ? path.replaceAll('/', '\\') : path).replace(/(?<=.)[\\/]+$/, '');
  it('names the same home as the hub for every kind of SUDOCADE_HOME, XDG_STATE_HOME and LOCALAPPDATA', () => {
    const homes = { darwin: '/Users/u', linux: '/home/u', win32: 'C:\\Users\\u' } as const;
    const values = [undefined, '', '  ', 'relative/home', './x', '/abs/home', ' /abs/home', 'C:\\abs\\home', 'C:/abs/home', '\\\\server\\share', 'C:relative'];
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      for (const key of ['SUDOCADE_HOME', 'DUCKY_HOME', 'XDG_STATE_HOME', 'LOCALAPPDATA']) {
        for (const value of values) {
          const env = value === undefined ? {} : { [key]: value };
          const hub = sudocadePaths({ env, platform, homedir: homes[platform], uid: 501, username: 'u' }).home;
          expect(same(sudocadeHome(env, platform, homes[platform]), platform), `${platform} ${key}=${JSON.stringify(value)}`).toBe(same(hub, platform));
          if (value !== undefined) expect(isAbsolutePathOn(value, platform)).toBe(isAbsolutePath(value, platform));
        }
      }
    }
  });

  it('uses ~/.sudocade on macOS', () => {
    expect(sudocadeHome({}, 'darwin', '/Users/u')).toBe('/Users/u/.sudocade');
  });

  it('uses XDG_STATE_HOME on Linux, falling back to ~/.local/state', () => {
    expect(sudocadeHome({ XDG_STATE_HOME: '/x/state' }, 'linux', '/home/u')).toBe('/x/state/sudocade');
    expect(sudocadeHome({}, 'linux', '/home/u')).toBe('/home/u/.local/state/sudocade');
  });

  it('ignores a relative XDG_STATE_HOME, as the XDG spec requires', () => {
    expect(sudocadeHome({ XDG_STATE_HOME: 'state' }, 'linux', '/home/u')).toBe('/home/u/.local/state/sudocade');
  });

  it('uses %LOCALAPPDATA%\\sudocade on Windows, with a fallback under the profile', () => {
    expect(sudocadeHome({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'win32', 'C:\\Users\\u')).toBe('C:\\Users\\u\\AppData\\Local\\sudocade');
    expect(sudocadeHome({}, 'win32', 'C:\\Users\\u')).toBe('C:\\Users\\u\\AppData\\Local\\sudocade');
  });
});

describe('terminalsCachePath', () => {
  it('joins with the platform separator', () => {
    expect(terminalsCachePath('/Users/u/.sudocade', 'darwin')).toBe(`/Users/u/.sudocade/${TERMINALS_CACHE_FILE}`);
    expect(terminalsCachePath('C:\\d', 'win32')).toBe(`C:\\d\\${TERMINALS_CACHE_FILE}`);
  });
});
