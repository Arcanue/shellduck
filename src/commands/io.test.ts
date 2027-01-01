import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { realEntryScript, streamIO } from './io.js';
import { legacyCliPath } from './classic.js';
import { findPackageRoot } from './setup.js';

/** A stream whose reader went away: every write fails with EPIPE, emitted as an 'error' event. */
class BrokenPipe extends EventEmitter {
  readonly written: string[] = [];
  write(chunk: string): boolean {
    this.written.push(chunk);
    queueMicrotask(() => this.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })));
    return false;
  }
}

describe('streamIO', () => {
  // Catches a revert of the 'error' listener: an EventEmitter 'error' with no listener throws.
  it('a reader that went away (EPIPE) ends output quietly instead of throwing', async () => {
    const out = new BrokenPipe();
    const err = new BrokenPipe();
    const io = streamIO(out, err);
    io.out('first');
    await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(() => io.out('second')).not.toThrow();
    // After the EPIPE nothing more is written to that stream; stderr is separate.
    expect(out.written).toEqual(['first\n']);
    io.err('note');
    expect(err.written).toEqual(['note\n']);
  });

  it('a stream whose write throws is treated as gone', () => {
    const io = streamIO(
      {
        write: () => {
          throw Object.assign(new Error('EPIPE'), { code: 'EPIPE' });
        },
        on: () => undefined,
      },
      { write: () => true, on: () => undefined },
    );
    expect(() => io.out('a')).not.toThrow();
    expect(() => io.out('b')).not.toThrow();
  });

  it.skipIf(process.platform === 'win32')('a real process printing many lines into `head -1` exits 0 with no stack', () => {
    const script = [
      "import { streamIO } from './src/commands/io.ts';",
      'const io = streamIO(process.stdout, process.stderr);',
      "for (let i = 0; i < 20000; i++) io.out('session line ' + i + ' '.repeat(80));",
      "setTimeout(() => process.exit(0), 50);",
    ].join('\n');
    const r = spawnSync('/bin/sh', ['-c', `"${process.execPath}" --import tsx --input-type=module -e "$SCRIPT" | head -1`], {
      cwd: process.cwd(),
      env: { ...process.env, SCRIPT: script },
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(r.stdout.split('\n')[0]).toMatch(/^session line 0/);
    expect(r.stderr).not.toMatch(/EPIPE|Error|at /);
  });
});

describe('realEntryScript', () => {
  it('keeps a path it cannot resolve', () => {
    expect(
      realEntryScript('/no/such/bin/sudocade', () => {
        throw new Error('ENOENT');
      }),
    ).toBe('/no/such/bin/sudocade');
  });

  // `npm link` and a global install put a link named `sudocade` in a bin folder. Run through it,
  // process.argv[1] is the link: without resolving it `sudocade setup` found no marketplace and
  // `sudocade classic` found no cli.js.
  it.skipIf(process.platform === 'win32')('resolves an npm bin link, so the marketplace and the classic CLI are found', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sudocade-entry-'));
    try {
      const pkg = join(root, 'lib', 'node_modules', 'sudocade');
      mkdirSync(join(pkg, 'dist'), { recursive: true });
      mkdirSync(join(pkg, '.claude-plugin'), { recursive: true });
      mkdirSync(join(root, 'bin'), { recursive: true });
      writeFileSync(join(pkg, 'dist', 'main.js'), '');
      writeFileSync(join(pkg, 'dist', 'cli.js'), '');
      writeFileSync(join(pkg, '.claude-plugin', 'marketplace.json'), '{ "name": "sudocade" }');
      const link = join(root, 'bin', 'sudocade');
      symlinkSync(join('..', 'lib', 'node_modules', 'sudocade', 'dist', 'main.js'), link);

      const exists = (p: string): boolean => p.endsWith(join('dist', 'cli.js'));
      // Through the link nothing is found: this is what the fix is for.
      expect(await findPackageRoot(['/usr/bin/node', link], process.platform)).toBeUndefined();
      expect(legacyCliPath(['/usr/bin/node', link], () => false)).toBeUndefined();

      const real = realEntryScript(link);
      expect(real.endsWith(join('sudocade', 'dist', 'main.js'))).toBe(true);
      expect(await findPackageRoot(['/usr/bin/node', real], process.platform)).toBe(realEntryScript(pkg));
      expect(legacyCliPath(['/usr/bin/node', real], exists)).toBe(join(realEntryScript(pkg), 'dist', 'cli.js'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
