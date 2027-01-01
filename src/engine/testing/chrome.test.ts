import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { findChrome, htmlSizeHint, htmlToPng } from './chrome.js';

const dir = mkdtempSync(join(tmpdir(), 'sudocade-chrome-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A stand-in browser: writes the arguments it got to the --screenshot path (or fails). */
function fakeChrome(name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

describe.skipIf(process.platform === 'win32')('htmlToPng', () => {
  it('passes the window size, scale, a throwaway profile and the file URL', async () => {
    const chrome = fakeChrome(
      'chrome-ok',
      'for a in "$@"; do case "$a" in --screenshot=*) out="${a#--screenshot=}";; esac; done\nprintf "%s\\n" "$@" > "$out"',
    );
    const html = join(dir, 'page.html');
    writeFileSync(html, '<p>x</p>');
    const result = await htmlToPng(html, join(dir, 'page.png'), { width: 300.4, height: 200, scale: 2, chrome });
    expect(result).toEqual({ ok: true, png: join(dir, 'page.png') });
    const args = readFileSync(join(dir, 'page.png'), 'utf8').trim().split('\n');
    expect(args).toContain('--headless=new');
    // Without these Chrome reaches for the login keychain, and a temporary HOME has none: macOS
    // then puts a "Keychain Not Found" dialog on the screen of whoever owns the machine.
    expect(args).toContain('--use-mock-keychain');
    expect(args).toContain('--password-store=basic');
    expect(args).toContain('--window-size=301,200');
    expect(args).toContain('--force-device-scale-factor=2');
    expect(args.some((a) => a.startsWith('--user-data-dir=') && !a.includes('Library/Application Support'))).toBe(true);
    expect(args[args.length - 1]).toBe(`file://${html}`);
  });

  it('reports a failing browser instead of throwing', async () => {
    const chrome = fakeChrome('chrome-bad', 'echo broken >&2; exit 3');
    const result = await htmlToPng(join(dir, 'page.html'), join(dir, 'bad.png'), { width: 10, height: 10, chrome });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toMatch(/Chrome failed[\s\S]*broken/);
  });

  it('reports a browser that wrote nothing', async () => {
    const chrome = fakeChrome('chrome-silent', 'exit 0');
    const result = await htmlToPng(join(dir, 'page.html'), join(dir, 'none.png'), { width: 10, height: 10, chrome });
    expect(result).toEqual({ ok: false, reason: 'Chrome ran but wrote no screenshot' });
  });
});

describe.skipIf(process.platform === 'win32')('findChrome', () => {
  it('honours $CHROME, then app bundles, then PATH', () => {
    const onPath = fakeChrome('chromium', 'exit 0');
    expect(findChrome({ CHROME: onPath })).toBe(onPath);
    expect(findChrome({ CHROME: join(dir, 'missing') })).toBeUndefined();
    expect(findChrome({ PATH: `/nonexistent:${dir}` }, [])).toBe(onPath);
    expect(findChrome({ PATH: '/nonexistent' }, [onPath])).toBe(onPath);
    expect(findChrome({ PATH: '/nonexistent' }, [])).toBeUndefined();
    expect(existsSync(onPath)).toBe(true);
  });
});

describe('htmlSizeHint', () => {
  it('reads the size meta tag', () => {
    expect(htmlSizeHint('<meta name="harness-size" content="924x744">')).toEqual({ width: 924, height: 744 });
    expect(htmlSizeHint('<p>no hint</p>')).toBeUndefined();
  });
});
