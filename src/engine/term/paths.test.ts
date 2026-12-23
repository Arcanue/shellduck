import { describe, expect, it } from 'vitest';
import { duckyPaths, isAbsolutePath } from '../../hub/contracts/home.js';
import { TERMINALS_CACHE_FILE, duckyHome, isAbsolutePathOn, terminalsCachePath } from './paths.js';

describe('duckyHome', () => {
  it('honours an absolute DUCKY_HOME on every platform', () => {
    for (const platform of ['darwin', 'linux', 'freebsd']) {
      expect(duckyHome({ DUCKY_HOME: '/srv/ducky' }, platform, '/home/u')).toBe('/srv/ducky');
    }
    expect(duckyHome({ DUCKY_HOME: 'D:\\ducky' }, 'win32', 'C:\\Users\\u')).toBe('D:\\ducky');
    expect(duckyHome({ DUCKY_HOME: '\\\\server\\share\\ducky' }, 'win32', 'C:\\Users\\u')).toBe('\\\\server\\share\\ducky');
  });

  it('ignores a blank DUCKY_HOME', () => {
    expect(duckyHome({ DUCKY_HOME: '  ' }, 'darwin', '/Users/u')).toBe('/Users/u/.ducky');
    expect(duckyHome({ DUCKY_HOME: '' }, 'linux', '/home/u')).toBe('/home/u/.local/state/ducky');
  });

  // RT-16: the hub ignored a relative DUCKY_HOME (and now says so) while the probe cache followed
  // it: `terminals.json` landed in a directory relative to wherever the hub was started.
  it('ignores a relative DUCKY_HOME, as the hub does, so the probe cache stays in the home the hub uses', () => {
    expect(duckyHome({ DUCKY_HOME: 'relative/home' }, 'darwin', '/Users/u')).toBe('/Users/u/.ducky');
    expect(duckyHome({ DUCKY_HOME: './home' }, 'linux', '/home/u')).toBe('/home/u/.local/state/ducky');
    expect(duckyHome({ DUCKY_HOME: 'ducky' }, 'win32', 'C:\\Users\\u')).toBe('C:\\Users\\u\\AppData\\Local\\ducky');
    // A POSIX path is not absolute on Windows, nor a drive path on POSIX.
    expect(duckyHome({ DUCKY_HOME: '/srv/ducky' }, 'win32', 'C:\\Users\\u')).toBe('C:\\Users\\u\\AppData\\Local\\ducky');
    expect(duckyHome({ DUCKY_HOME: 'C:\\ducky' }, 'darwin', '/Users/u')).toBe('/Users/u/.ducky');
  });

  // The engine cannot import the hub (engine.md §2), so the rule exists twice: this keeps the two
  // from drifting apart. Paths are compared as directories: on Windows `/` and `\\` both separate,
  // and a trailing separator means nothing.
  const same = (path: string, platform: string): string => (platform === 'win32' ? path.replaceAll('/', '\\') : path).replace(/(?<=.)[\\/]+$/, '');
  it('names the same home as the hub for every kind of DUCKY_HOME, XDG_STATE_HOME and LOCALAPPDATA', () => {
    const homes = { darwin: '/Users/u', linux: '/home/u', win32: 'C:\\Users\\u' } as const;
    const values = [undefined, '', '  ', 'relative/home', './x', '/abs/home', ' /abs/home', 'C:\\abs\\home', 'C:/abs/home', '\\\\server\\share', 'C:relative'];
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      for (const key of ['DUCKY_HOME', 'XDG_STATE_HOME', 'LOCALAPPDATA']) {
        for (const value of values) {
          const env = value === undefined ? {} : { [key]: value };
          const hub = duckyPaths({ env, platform, homedir: homes[platform], uid: 501, username: 'u' }).home;
          expect(same(duckyHome(env, platform, homes[platform]), platform), `${platform} ${key}=${JSON.stringify(value)}`).toBe(same(hub, platform));
          if (value !== undefined) expect(isAbsolutePathOn(value, platform)).toBe(isAbsolutePath(value, platform));
        }
      }
    }
  });

  it('uses ~/.ducky on macOS', () => {
    expect(duckyHome({}, 'darwin', '/Users/u')).toBe('/Users/u/.ducky');
  });

  it('uses XDG_STATE_HOME on Linux, falling back to ~/.local/state', () => {
    expect(duckyHome({ XDG_STATE_HOME: '/x/state' }, 'linux', '/home/u')).toBe('/x/state/ducky');
    expect(duckyHome({}, 'linux', '/home/u')).toBe('/home/u/.local/state/ducky');
  });

  it('ignores a relative XDG_STATE_HOME, as the XDG spec requires', () => {
    expect(duckyHome({ XDG_STATE_HOME: 'state' }, 'linux', '/home/u')).toBe('/home/u/.local/state/ducky');
  });

  it('uses %LOCALAPPDATA%\\ducky on Windows, with a fallback under the profile', () => {
    expect(duckyHome({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'win32', 'C:\\Users\\u')).toBe('C:\\Users\\u\\AppData\\Local\\ducky');
    expect(duckyHome({}, 'win32', 'C:\\Users\\u')).toBe('C:\\Users\\u\\AppData\\Local\\ducky');
  });
});

describe('terminalsCachePath', () => {
  it('joins with the platform separator', () => {
    expect(terminalsCachePath('/Users/u/.ducky', 'darwin')).toBe(`/Users/u/.ducky/${TERMINALS_CACHE_FILE}`);
    expect(terminalsCachePath('C:\\d', 'win32')).toBe(`C:\\d\\${TERMINALS_CACHE_FILE}`);
  });
});
