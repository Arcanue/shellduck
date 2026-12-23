// Runs the pty host's own unit tests (scripts/harness/test_ptyrun.py: key encodings, the profile
// replies, the parser, the DSL) under `npm test`, so a Python change cannot slip past CI.
import { spawnSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import { HARNESS_DIR, PTYRUN_PATH, pythonCommand, ptySupported } from './paths.js';

describe.skipIf(!ptySupported())('ptyrun.py', () => {
  it('passes its unit tests', () => {
    const r = spawnSync(pythonCommand(), ['-m', 'unittest', 'discover', '-s', HARNESS_DIR, '-p', 'test_*.py'], { encoding: 'utf8', timeout: 60_000 });
    expect(r.error).toBeUndefined();
    // unittest reports on stderr; show it whole when something fails.
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/Ran \d+ tests[\s\S]*OK/);
  });

  it('runs on the Python 3.9 standard library alone', () => {
    const r = spawnSync(pythonCommand(), ['-c', 'import sys; print(sys.version_info >= (3, 9))'], { encoding: 'utf8' });
    expect(r.stdout.trim()).toBe('True');
    const help = spawnSync(pythonCommand(), ['-I', PTYRUN_PATH, '--list-profiles'], { encoding: 'utf8' });
    expect(help.status).toBe(0);
    expect(help.stdout).toMatch(/ghostty[\s\S]*terminal-app[\s\S]*windows-terminal[\s\S]*dumb/);
  });
});
