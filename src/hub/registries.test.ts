import { describe, expect, it } from 'vitest';

import { BUILTIN_TERMINAL_PROFILES } from '../engine/term/index.js';
import { ENGINE_GAMES } from '../games/catalog.js';
import { BUILTIN_THEMES } from '../tui/index.js';
import { createHubRegistries } from './registries.js';

describe('createHubRegistries', () => {
  it('registers the built-in games, themes and terminal profiles the way a plugin registers its own', () => {
    const r = createHubRegistries();
    expect(r.games.list().map((g) => g.meta.id)).toEqual(ENGINE_GAMES.map((g) => g.meta.id));
    expect(r.themes.list().map((t) => t.id)).toEqual(BUILTIN_THEMES.map((t) => t.id));
    expect(r.terminals.list().map((p) => p.id)).toEqual(BUILTIN_TERMINAL_PROFILES.map((p) => p.id));
    expect(r.windowAdapters.list()).toEqual([]);
    expect(r.sessionSources.list()).toEqual([]);
    expect(r.audioSinks.list()).toEqual([]);
    expect(r.providers.list()).toEqual([]);
  });

  it('gives every hub its own registries', () => {
    const a = createHubRegistries();
    const b = createHubRegistries();
    a.windowAdapters.register({ id: 'test', label: 'Test', layer: 'app', detect: async () => ({ available: false }), focus: async () => ({ ok: false, precision: 'none' }) } as never);
    expect(a.windowAdapters.list()).toHaveLength(1);
    expect(b.windowAdapters.list()).toHaveLength(0);
  });
});
