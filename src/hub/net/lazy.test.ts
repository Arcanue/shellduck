import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { manualClock } from '../../engine/loop/clock.js';
import { createLazyLanService, type LanFacadeOptions } from './lazy.js';
import { lanWorld, type LanWorld } from './testing/lan-world.js';

let world: LanWorld | undefined;
afterEach(async () => {
  await world?.dispose();
  world = undefined;
});

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '../..');

/** Every module `entry` loads at start (static imports, not `import type`, not `import()`), as paths under src or `node:` ids. */
function staticGraph(entry: string): Set<string> {
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    if (file.startsWith('node:') || !file.startsWith(SRC)) return;
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/^(?:import|export)\s+(?!type\b)(?:[^;'"]*?\sfrom\s+)?['"]([^'"]+)['"]/gm)) {
      const spec = m[1]!;
      if (spec.startsWith('node:')) seen.add(spec);
      else if (spec.startsWith('.')) visit(join(dirname(file), spec).replace(/\.js$/, '.ts'));
      else seen.add(spec);
    }
  };
  visit(entry);
  return seen;
}

function facadeOptions(settings: LanFacadeOptions['settings'], logs: string[]): LanFacadeOptions {
  return { paths: { identity: '/nonexistent/identity', friends: '/nonexistent/friends.json' }, settings, clock: manualClock(0), version: '0.3.0-test', platform: 'linux', env: {}, log: (l) => logs.push(l) };
}

describe('the lazily loaded LAN service', () => {
  it('loads none of the network stack at hub start: no transport, crypto, discovery socket or dgram in its static imports', () => {
    const graph = [...staticGraph(join(HERE, 'lazy.ts'))].map((p) => p.replace(SRC, 'src'));
    expect(graph).not.toContain('node:dgram');
    expect(graph.some((p) => p.startsWith('src/net/transport') || p.startsWith('src/net/session') || p.startsWith('src/net/pairing') || p.includes('src/net/discovery/mdns') || p.includes('src/net/crypto/handshake'))).toBe(false);
    expect(graph).not.toContain('src/hub/net/service.ts');
    expect(graph).not.toContain('src/hub/net/index.ts');
    // main.ts reaches LAN play only through the facade and the notice listener.
    const main = readFileSync(join(SRC, 'hub/main.ts'), 'utf8');
    expect(main).not.toMatch(/from '\.\/net\/index\.js'/);
  });

  it('answers like the real service while LAN play is off, and loads it the first time LAN play is turned on', async () => {
    world = lanWorld();
    const hub = world.hub('Ada', { lan: { enabled: false, name: '', explained: false } });
    let loads = 0;
    const logs: string[] = [];
    const lazy = createLazyLanService(facadeOptions(hub.settings, logs), async () => {
      loads++;
      return hub.service;
    });
    let heard = 0;
    lazy.subscribe(() => heard++);
    await lazy.open();
    expect(loads).toBe(0);
    expect(lazy.loaded).toBe(false);
    const off = lazy.snapshot();
    expect(off).toMatchObject({ state: 'off', name: 'Duck', explained: false, friends: [], addresses: [] });
    expect(off.explainer.lines.length).toBeGreaterThan(0);
    expect(lazy.report()).toEqual({ state: 'off', sockets: 0, friends: 0, online: 0, discovery: 'off' });
    // Commands that make no sense while off do nothing, and load nothing.
    lazy.offerCode();
    lazy.hostTable();
    lazy.noteLocalGame('Block Drop');
    expect(loads).toBe(0);
    expect(hub.socketRequests).toEqual([]);

    lazy.setEnabled(true);
    await lazy.settled();
    await world.until(() => lazy.snapshot().state === 'on', 5000);
    expect(loads).toBe(1);
    expect(lazy.loaded).toBe(true);
    expect(lazy.snapshot().state).toBe('on');
    expect(hub.socketRequests.length).toBe(1);
    expect(heard).toBeGreaterThan(0);
    // From now on every call is the real service's.
    lazy.offerCode();
    expect(lazy.snapshot().pairing.state).toBe('offering');
    lazy.setEnabled(false);
    await lazy.settled();
    expect(lazy.report().sockets).toBe(0);
    lazy.setEnabled(true);
    await lazy.settled();
    expect(loads).toBe(1);
  });

  it('closes without loading anything when LAN play was never on, and says why it is off in the log', async () => {
    world = lanWorld();
    const hub = world.hub('Bo', { lan: { enabled: false } });
    const logs: string[] = [];
    let loads = 0;
    const lazy = createLazyLanService(facadeOptions(hub.settings, logs), async () => {
      loads++;
      return hub.service;
    });
    await lazy.open();
    await lazy.close();
    expect(loads).toBe(0);
    expect(logs).toEqual(['lan: closed (LAN play was off; the network code was never loaded)']);
  });

  it('says so when the network code cannot be loaded, and tries again on Refresh', async () => {
    world = lanWorld();
    const hub = world.hub('Cy', { lan: { enabled: true } });
    const logs: string[] = [];
    let fail = true;
    const lazy = createLazyLanService(facadeOptions(hub.settings, logs), async () => {
      if (fail) throw new Error('chunk missing');
      return hub.service;
    });
    await lazy.open();
    expect(lazy.snapshot()).toMatchObject({ state: 'failed', problem: expect.stringContaining('chunk missing') });
    fail = false;
    lazy.refresh();
    await lazy.settled();
    await world.until(() => lazy.snapshot().state === 'on', 5000);
    expect(lazy.snapshot().state).toBe('on');
  });
});
