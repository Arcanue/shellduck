/**
 * Test help for Rivals and a game's Opponent page: the real shell over the real provider service,
 * with toy rivals instead of Claude Code and Codex (nothing is started, no request is made).
 */

import { afterEach, expect } from 'vitest';

import type { GlyphTier, MatchSession, OpponentProvider } from '../../../engine/contracts/index.js';
import { DEFAULT_KEYMAPS } from '../../../engine/input/index.js';
import { createRegistry } from '../../../engine/util/index.js';
import { createLocalProvider, type DescribedProvider, type ProviderProbeDetail } from '../../../providers/index.js';
import { h } from '../../../tui/index.js';
import { renderUi, type TestUi } from '../../../tui/testing/render.js';
import { DEFAULT_SETTINGS, type GameSlot, type HubSettings, type SavedOpponent, type SectionId } from '../../contracts/index.js';
import { createHubProviders, type HubProviders } from '../../providers/service.js';
import { memoryUsageStore, type UsageStore } from '../../providers/usage.js';
import { HubShell, SHELL_KEYMAPS, type HubShellProps } from '../shell.js';
import { connectFakeHost, fakeLibrary, type FakeLibrary, type FakeServices } from './fakes.js';
import { shellStory, storySetup } from './story.js';

export const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
export const SIZES = [
  [60, 20],
  [80, 24],
  [100, 30],
  [120, 36],
  [160, 48],
  [200, 60],
] as const;

export interface Toy extends DescribedProvider {
  probes: number;
  detail: ProviderProbeDetail;
}
function toy(id: string, name: string, detail: ProviderProbeDetail): Toy {
  const p: Toy = {
    id,
    name,
    cost: { kind: 'tokens', note: `Every move ${name} makes is one small model request through your ${name} sign-in. It counts against your plan or API credit.` },
    probes: 0,
    detail,
    probe: async () => {
      p.probes++;
      return p.detail;
    },
    startMatch: async (): Promise<MatchSession> => Promise.reject(new Error('not in this test')),
  };
  return p;
}
const CLAUDE_READY: ProviderProbeDetail = {
  ok: true,
  state: 'ready',
  version: '2.1.353',
  models: [
    { id: 'haiku', label: 'Haiku · smallest and fastest', default: true },
    { id: 'sonnet', label: 'Sonnet · balanced' },
    { id: 'opus', label: 'Opus · strongest, costs the most' },
  ],
};
const CODEX_SIGNED_OUT: ProviderProbeDetail = { ok: false, state: 'not-signed-in', version: '0.179.0', reason: 'Codex is installed but not signed in.', fix: 'Run "codex login" in a terminal, then Check again.', models: [] };

export interface Screen {
  readonly ui: TestUi;
  readonly services: FakeServices;
  readonly providers: HubProviders;
  readonly usage: UsageStore;
  readonly claude: Toy;
  readonly codex: Toy;
  readonly commands: readonly { readonly type: string }[];
  opponents(): HubSettings['opponents'];
  /** The words on the screen, without the picture's half blocks between them. */
  text(): string;
  /** The screen as one line: words that wrapped are whole again. */
  flat(): string;
  keys(...keys: string[]): void;
  click(needle: string, dx?: number): void;
  /** Lets frames go by, so what glides arrives. */
  pass(ms: number): void;
}
const open: (() => void)[] = [];
/** Unmounts what a test opened. Call it once per test file. */
export function closeScreensAfterEach(): void {
  afterEach(() => {
    for (const close of open.splice(0)) close();
  });
}

export interface ScreenOptions {
  opponents?: Partial<HubSettings['opponents']>;
  claude?: ProviderProbeDetail;
  codex?: ProviderProbeDetail;
  slot?: GameSlot;
  /** A saved match of the game, and whom it is played against (left out of `saved`: an older save). */
  saved?: Readonly<Record<string, SavedOpponent | null>>;
  extra?: readonly OpponentProvider[];
  tier?: GlyphTier;
}

const savedMatches = (saved: Readonly<Record<string, SavedOpponent | null>>): FakeLibrary =>
  fakeLibrary({ continue: Object.keys(saved), opponents: Object.fromEntries(Object.entries(saved).filter((e): e is [string, SavedOpponent] => e[1] !== null)) });

/** Opens the page `at` ("providers/claude", "games/game/tic-tac-toe/opponent"). */
export async function screen(at: string, size: readonly [number, number] = [160, 48], options: ScreenOptions = {}): Promise<Screen> {
  // At Normal, which has a strength on either side of it.
  const settings: HubSettings = { ...DEFAULT_SETTINGS, opponents: { ...DEFAULT_SETTINGS.opponents, level: 'normal', ...options.opponents } };
  const { services, props } = storySetup(shellStory('games'), { settings, ...(options.slot !== undefined ? { slot: options.slot } : {}), ...(options.saved !== undefined ? { library: savedMatches(options.saved) } : {}) });
  const host = connectFakeHost(services);
  const registry = createRegistry<OpponentProvider>('provider', (p) => p.id);
  const claude = toy('claude', 'Claude', options.claude ?? CLAUDE_READY);
  const codex = toy('codex', 'Codex', options.codex ?? CODEX_SIGNED_OUT);
  for (const p of [createLocalProvider(), claude, codex, ...(options.extra ?? [])]) registry.register(p);
  const usage = memoryUsageStore(services.now);
  const providers = createHubProviders({ registry, settings: services.settings, bus: services.bus, usage, now: services.now });
  const [section, ...path] = at.split('/');
  const shellProps: HubShellProps = { ...props, providers, section: section as SectionId, path, ...(options.slot !== undefined ? { view: 'hub' } : {}) };
  const ui = renderUi(h(HubShell, shellProps), { width: size[0], height: size[1], keymaps: [...DEFAULT_KEYMAPS, ...SHELL_KEYMAPS], now: services.now, slotOwner: () => undefined, ...(options.tier !== undefined ? { tier: options.tier } : {}) });
  open.push(() => {
    ui.unmount();
    host.disconnect();
    providers.dispose();
  });
  // The screen asked for a check when it mounted: let the toy probes answer.
  await tick();
  await tick();
  const s: Screen = {
    ui,
    services,
    providers,
    usage,
    claude,
    codex,
    get commands() {
      return host.commands;
    },
    opponents: () => services.settings.get().opponents,
    text: () => {
      ui.paint();
      return ui.text().replace(/[▀▄█]/g, ' ');
    },
    flat: () => s.text().replace(/\s+/g, ' '),
    keys: (...keys) => {
      for (const k of keys) {
        ui.key(k);
        ui.paint();
      }
    },
    click: (needle, dx = 1) => {
      ui.paint();
      const p = ui.find(needle);
      expect(p, `"${needle}" is on screen:\n${ui.text()}`).toBeDefined();
      ui.click(p!.x + dx, p!.y);
      ui.paint();
    },
    pass: (ms) => {
      for (let left = ms; left > 0; left -= 40) {
        services.clock.advance(40);
        ui.paint();
      }
    },
  };
  s.pass(80);
  return s;
}
export const launches = (s: Screen): unknown[] => s.commands.filter((c) => c.type === 'game.launch' || c.type === 'game.quit');
export const fits = (s: Screen, [w, hgt]: readonly [number, number]): void => {
  const lines = s.text().split('\n');
  expect(lines.length).toBeLessThanOrEqual(hgt);
  for (const line of lines) expect([...line].length, line).toBeLessThanOrEqual(w);
};
export const LAUNCH = { type: 'game.launch', gameId: 'tic-tac-toe' };
