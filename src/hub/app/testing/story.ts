/**
 * Named shell stories: fake services in a known state plus the shell props, for unit tests, the
 * harness demo (`demo-main.ts --story <name>`) and screenshots. Every hub screen has one.
 */

import type { AchievementView, GameSlot, HubSettings, SectionId } from '../../contracts/index.js';
import { DEFAULT_SETTINGS } from '../../contracts/index.js';
import { memoryDuckPort, type DuckView } from '../duck.js';
import type { HubShellProps } from '../shell.js';
import { NO_USAGE, type ProviderView, type ProvidersService } from '../rivals.js';
import type { ShellOverlay, ShellView } from '../state.js';
import { DEMO_SESSIONS, fakeLibrary, fakeServices, type FakeServices, type FakeServicesOptions } from './fakes.js';

/** What a story sets up. */
export interface ShellStory {
  readonly name: string;
  readonly description: string;
  readonly options: FakeServicesOptions;
  readonly section?: SectionId;
  readonly overlay?: ShellOverlay;
  /** Start on the hub screens although a game is on screen. */
  readonly view?: ShellView;
  /** Something to do right after the first render (raise an alert, push a toast). */
  readonly after?: (services: FakeServices) => void;
  /** A level-up whose banner is owed. */
  readonly levelUp?: DuckView['levelUp'];
}

const sidebar = (pref: HubSettings['sidebar']['default']): HubSettings => ({ ...DEFAULT_SETTINGS, sidebar: { default: pref } });
const playing = (now: number, status: 'running' | 'paused' = 'running', menuOpen = false): GameSlot =>
  status === 'running'
    ? { status, gameId: 'cloud-hopper', runtime: 'engine', startedAt: now - 102_000 }
    : { status, gameId: 'cloud-hopper', runtime: 'engine', startedAt: now - 102_000, pausedBy: menuOpen ? 'menu' : 'session-jump', menuOpen };
const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);

/** The achievement of the stories. */
const demoUnlock: AchievementView = { key: 'cloud-hopper/sky-high', id: 'sky-high', gameId: 'cloud-hopper', title: 'Sky High', description: 'Pass 50 gates in one run', medal: 'gold', hidden: false, unlockedAt: NOW };

/** Every story by name. */
export const SHELL_STORIES: readonly ShellStory[] = Object.freeze<ShellStory[]>([
  { name: 'games', description: 'Games: shelves, preview, list, details', options: {} },
  { name: 'games-empty', description: 'Games on a fresh install: no sessions, nothing played', options: { sessions: [], library: fakeLibrary() } },
  { name: 'sessions', description: 'Sessions: every agent session, urgency first', options: {}, section: 'sessions' },
  { name: 'multiplayer', description: 'Multiplayer: LAN play off, the first-time explainer', options: {}, section: 'multiplayer' },
  { name: 'profile', description: 'Profile: the egg, or the duck and its numbers', options: {}, section: 'profile' },
  { name: 'providers', description: 'Providers: the built-in bot, Claude (ready) and Codex (not installed)', options: {}, section: 'providers' },
  { name: 'settings', description: 'Settings: display and themes', options: {}, section: 'settings' },
  { name: 'paused-hub', description: 'A game paused behind the hub (paused chip, G resumes)', options: { slot: playing(NOW, 'paused') }, view: 'hub' },
  { name: 'play', description: 'Playing with the sessions strip', options: { slot: playing(NOW), settings: sidebar('strip') } },
  { name: 'play-panel', description: 'Playing with the sessions panel', options: { slot: playing(NOW), settings: sidebar('panel') } },
  { name: 'play-hidden', description: 'Playing with the sidebar hidden', options: { slot: playing(NOW), settings: sidebar('hidden') } },
  { name: 'pause', description: 'The pause menu over the game', options: { slot: playing(NOW, 'paused', true), settings: sidebar('panel') } },
  { name: 'jumped', description: 'Paused by a jump to a session', options: { slot: playing(NOW, 'paused'), settings: sidebar('panel') } },
  { name: 'help', description: 'The ? help sheet', options: {}, overlay: { kind: 'help' } },
  { name: 'palette', description: 'The Ctrl+K command palette', options: {}, overlay: { kind: 'palette', query: '' } },
  {
    name: 'confirm',
    description: 'The quit confirm',
    options: { slot: playing(NOW, 'paused') },
    overlay: { kind: 'confirm', id: 'hub.quit', title: 'Quit Ducky Games?', body: 'Your place is kept if the game can save.', confirmLabel: 'Quit', cancelLabel: 'Stay' },
  },
  {
    name: 'toasts',
    description: 'Alerts as toasts (a session starts needing you, another finishes)',
    options: { sessions: DEMO_SESSIONS.map((s) => (s.id === 's-web' ? { ...s, state: 'working' as const } : s)) },
    after: (svc) => {
      svc.registry.setState('codex-s-web', 'needs-permission', { waitingFor: 'Allow `npm test`?' });
      svc.registry.setState('claude-s-api', 'done', { title: 'Routes refactored' });
    },
  },
  { name: 'toasts-play', description: 'An alert toast over the game', options: { slot: playing(NOW), settings: sidebar('panel'), sessions: DEMO_SESSIONS.map((s) => (s.id === 's-web' ? { ...s, state: 'working' as const } : s)) }, after: (svc) => svc.registry.setState('codex-s-web', 'needs-permission', { waitingFor: 'Allow `npm test`?' }) },
  { name: 'level-up', description: 'The duck reached a level and a stage', options: {}, levelUp: { from: 9, level: 10, stage: 'Grown Duck', stageId: 'grown' } },
  { name: 'achievement', description: 'An achievement on Home', options: {}, after: (svc) => svc.bus.notify({ type: 'achievement.unlocked', achievement: demoUnlock, gameTitle: 'Cloud Hopper' }) },
  { name: 'achievement-play', description: 'An achievement during a game, with an alert', options: { slot: playing(NOW), settings: sidebar('strip') }, after: (svc) => svc.bus.notify({ type: 'achievement.unlocked', achievement: demoUnlock, gameTitle: 'Cloud Hopper' }) },
]);

/** A story by name (throws on unknown names, listing the known ones). */
export function shellStory(name: string): ShellStory {
  const s = SHELL_STORIES.find((x) => x.name === name);
  if (s === undefined) throw new Error(`Unknown story "${name}". Stories: ${SHELL_STORIES.map((x) => x.name).join(', ')}`);
  return s;
}

/** A fixed provider list for the Providers story: no CLI is run. */
export function fakeProviders(): ProvidersService {
  const views: readonly ProviderView[] = [
    { id: 'local', name: 'Built-in bot', state: 'ready', free: true, costNote: 'Free. Runs on your computer.', models: [], usage: NO_USAGE },
    { id: 'claude', name: 'Claude', state: 'ready', version: '2.1.0', free: false, costNote: 'Every move is one small model request.', models: [{ id: 'haiku', label: 'Haiku · smallest and fastest', default: true }], model: 'haiku', usage: { matches: 3, moves: 14, fallbacks: 0, tokens: 5200, costUsd: 0.02 } },
    { id: 'codex', name: 'Codex', state: 'not-installed', reason: 'The codex command was not found.', fix: 'Install Codex, then press R to check again.', free: false, costNote: 'Every move is one small model request.', models: [], usage: NO_USAGE },
  ];
  return { limits: { moveTimeoutMs: 15_000, matchTokens: 20_000 }, list: () => views, subscribe: () => () => undefined, check: () => undefined, playing: () => undefined };
}

const STORY_DUCK = { name: 'Pip', level: 7, stage: 'Fledgling', xp: 640, xpToNext: 860 };

/** Fake services and shell props for a story. */
export function storySetup(story: ShellStory, extra: FakeServicesOptions = {}): { readonly services: FakeServices; readonly props: HubShellProps } {
  const services = fakeServices({ ...story.options, ...extra });
  const props: HubShellProps = {
    services,
    random: () => 0.37,
    ...(story.name === 'providers' ? { providers: fakeProviders() } : {}),
    duck: STORY_DUCK,
    ...(story.levelUp !== undefined ? { progress: memoryDuckPort({ ...STORY_DUCK, levelUp: story.levelUp }) } : {}),
    ...(story.section !== undefined ? { section: story.section } : {}),
    ...(story.overlay !== undefined ? { overlay: story.overlay } : {}),
    ...(story.view !== undefined ? { view: story.view } : {}),
  };
  return { services, props };
}
