// The Providers section of `sudocade doctor` against the fake CLIs: ready, not installed, and the text.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { installFakeAi } from '../../tests/providers/fakes.js';
import { collectProvidersDoctor, formatProvidersDoctor } from './doctor.js';

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function rig(which: { claude?: boolean; codex?: boolean }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sudocade-pdoc-')));
  roots.push(root);
  const fake = installFakeAi(root, which);
  return { root, env: { ...fake.env, HOME: root } };
}

describe('doctor: providers', () => {
  it('reports the bot, a ready Claude and a missing Codex, and never starts a match', async () => {
    const r = rig({ codex: false });
    const report = await collectProvidersDoctor({ env: r.env, cwd: r.root, platform: process.platform, version: '9.9.9', allowCli: true });
    expect(report.providers.map((p) => [p.id, p.state])).toEqual([
      ['local', 'ready'],
      ['claude', 'ready'],
      ['codex', 'not-installed'],
    ]);
    const text = formatProvidersDoctor(report).join('\n');
    expect(text).toMatch(/Built-in bot\s+ready/);
    expect(text).toMatch(/Claude\s+ready/);
    expect(text).toMatch(/Codex\s+not installed/);
    expect(text).toContain('Fix:');
  });

  it('does not start the CLIs when it may not (a test run)', async () => {
    const r = rig({});
    const report = await collectProvidersDoctor({ env: r.env, cwd: r.root, platform: process.platform, version: '9.9.9', allowCli: false });
    expect(report.providers.find((p) => p.id === 'claude')?.state).toBe('error');
  });
});
