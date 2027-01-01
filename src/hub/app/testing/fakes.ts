/**
 * Fakes for the shell's tests, stories and the demo: an in-memory session registry, settings store,
 * game library and window chain, plus `connectFakeHost`, which answers the shell's bus commands the
 * way the real host does (game slot changes, jumps, settings, favourites). Deterministic: the clock
 * is injected and jumps resolve synchronously unless asked otherwise.
 */

import type { Theme } from '../../../engine/contracts/index.js';
import { createRegistry } from '../../../engine/util/index.js';
import { HUB_GAMES } from '../../../games/catalog.js';
import { classicHubEntry, type HubGameEntry } from '../../contracts/catalog.js';
import type {
  AchievementTotals,
  AchievementView,
  AchievementsService,
  AdapterDetection,
  GameSlot,
  HubBus,
  HubCatalog,
  HubServices,
  HubSettings,
  JumpResult,
  LanService,
  PreviewInfo,
  SavedOpponent,
  SessionChange,
  SessionRecord,
  SessionRegistry,
  SessionState,
  SessionView,
  SettingsPatch,
  SettingsStore,
  ShelfContext,
  WindowAdapter,
} from '../../contracts/index.js';
import { applySettingsPatch, compareSessions, countSessions, createHubBus, DEFAULT_SETTINGS, HUB_ACHIEVEMENTS_ID, needsYou, reduceGameSlot, sessionKey } from '../../contracts/index.js';
import { BUILTIN_THEMES } from '../../../tui/index.js';
import { fakeLan } from '../../net/testing/fake-lan.js';

/** A fixed clock: 1 Dec 2026 12:00 UTC. */
/**
 * The catalog the hub shell tests see. Every real built-in now runs on the engine, but the shell still has a
 * classic path (child process, title card, "◦ classic" legend), so the games that used to be classic are kept
 * as classic entries here (same info, classic runtime). The real catalog is covered by src/games/catalog.test.ts
 * and src/hub/catalog.test.ts.
 */
const WAS_CLASSIC = new Set(['token-muncher', 'byte-runner', 'block-drop', 'chess', 'four-in-a-row', 'sudoku', 'merge-up', 'bug-sweeper', 'rps', 'hangman']);
export const FAKE_GAMES: readonly HubGameEntry[] = Object.freeze(HUB_GAMES.map((e) => (WAS_CLASSIC.has(e.info.id) ? classicHubEntry(e.info) : e)));

export const FAKE_NOW = Date.UTC(2026, 11, 1, 12, 0, 0);

/** A settable clock. */
export interface FakeClock {
  now(): number;
  set(ms: number): void;
  advance(ms: number): void;
}

export function fakeClock(start = FAKE_NOW): FakeClock {
  let t = start;
  return { now: () => t, set: (ms) => void (t = ms), advance: (ms) => void (t += ms) };
}

/** A session for fixtures. */
export interface FakeSessionSpec {
  readonly agent?: 'claude' | 'codex';
  readonly id: string;
  readonly state: SessionState;
  /** Seconds ago. */
  readonly ago: number;
  readonly cwd: string;
  readonly title?: string;
  readonly waitingFor?: string;
  readonly precision?: SessionView['precision'];
  readonly seen?: boolean;
  readonly hidden?: boolean;
  readonly term?: string;
}

/** The demo sessions (report 03 §4.9): one needs you, two working, one done, one idle. */
export const DEMO_SESSIONS: readonly FakeSessionSpec[] = Object.freeze([
  { agent: 'codex', id: 's-web', state: 'needs-permission', ago: 12, cwd: '/Users/pip/code/web-app', title: 'Fix the flaky login test', waitingFor: 'Allow `npm test`?', precision: 'exact', term: 'ghostty' },
  { agent: 'claude', id: 's-api', state: 'working', ago: 240, cwd: '/Users/pip/code/api-server', title: 'Editing src/routes.ts', precision: 'tab', term: 'iTerm.app' },
  { agent: 'claude', id: 's-infra', state: 'working', ago: 31, cwd: '/Users/pip/code/infra', title: 'Running terraform plan', precision: 'window', term: 'ghostty' },
  { agent: 'claude', id: 's-sudocade', state: 'done', ago: 60, cwd: '/Users/pip/code/duck-camera', title: 'Finished: 3 files changed', precision: 'exact', term: 'ghostty' },
  { agent: 'codex', id: 's-notes', state: 'idle', ago: 7200, cwd: '/Users/pip/notes', title: 'Waiting for input', precision: 'app', term: 'Apple_Terminal' },
] satisfies FakeSessionSpec[]);

function toView(spec: FakeSessionSpec, now: number, seq: number): SessionView {
  const agent = spec.agent ?? 'claude';
  const record: SessionRecord = {
    v: 1,
    agent,
    id: spec.id,
    seq,
    state: spec.state,
    since: now - spec.ago * 1000,
    cwd: spec.cwd,
    ...(spec.title !== undefined ? { title: spec.title } : {}),
    ...(spec.waitingFor !== undefined ? { waitingFor: spec.waitingFor } : {}),
    env: spec.term !== undefined ? { TERM_PROGRAM: spec.term } : {},
    source: 'hook',
  };
  return { key: sessionKey(agent, spec.id), record, shown: spec.state, seen: spec.seen ?? false, hidden: spec.hidden ?? false, ...(spec.precision !== undefined ? { precision: spec.precision } : {}) };
}

/** A registry over an in-memory list, with test controls. */
export interface FakeRegistry extends SessionRegistry {
  /** Replaces every session. */
  setSessions(specs: readonly FakeSessionSpec[]): void;
  /** Changes one session's state (as a hook event would); alerts fire for needs-* and error. */
  setState(key: string, state: SessionState, extra?: { readonly waitingFor?: string; readonly title?: string }): void;
  /** Changes several sessions in one registry change (events that arrive in one flush). */
  setStates(changes: readonly (readonly [key: string, state: SessionState])[]): void;
  /** Whether sessions are on screen: a `setVisible(true)` or at least one `holdVisible` hold is in force. */
  readonly visible: boolean;
  /** `holdVisible` holds in force (the real registry counts them the same way). */
  readonly holds: number;
  /** What `setFocused` last said (the hub window has the focus; true at start, as in the real registry). */
  readonly focused: boolean;
  holdVisible(): () => void;
  setFocused(focused: boolean): void;
  readonly jumps: readonly string[];
  /** What `jump` resolves with (default: ok at the session's precision). */
  jumpResult?: (key: string) => JumpResult;
}

export function fakeRegistry(clock: Pick<FakeClock, 'now'>, specs: readonly FakeSessionSpec[] = DEMO_SESSIONS): FakeRegistry {
  let seq = 1;
  let views: SessionView[] = specs.map((s) => toView(s, clock.now(), seq++));
  const listeners = new Set<(c: SessionChange) => void>();
  const jumps: string[] = [];
  let visible = false;
  let holds = 0;
  let focused = true;
  const emit = (change: SessionChange): void => {
    for (const l of [...listeners]) l(change);
  };
  const sorted = (): SessionView[] => [...views].sort(compareSessions);
  const patch = (key: string, f: (v: SessionView) => SessionView): void => {
    views = views.map((v) => (v.key === key ? f(v) : v));
  };
  const reg: FakeRegistry = {
    list(options = {}) {
      return sorted().filter((v) => (options.includeHidden === true || !v.hidden) && (options.includeGone === true || v.shown !== 'gone') && (options.agent === undefined || v.record.agent === options.agent));
    },
    get: (key) => views.find((v) => v.key === key),
    counts: () => countSessions(sorted().filter((v) => !v.hidden)),
    mostUrgent() {
      const list = reg.list();
      return list.find((v) => needsYou(v.shown) || v.shown === 'error') ?? list.find((v) => v.shown === 'done' && !v.seen);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    markSeen(key) {
      patch(key, (v) => ({ ...v, seen: true }));
      emit({ kind: 'view', keys: [key], alerts: [] });
    },
    hide(key) {
      patch(key, (v) => ({ ...v, hidden: true }));
      emit({ kind: 'view', keys: [key], alerts: [] });
    },
    unhide(key) {
      patch(key, (v) => ({ ...v, hidden: false }));
      emit({ kind: 'view', keys: [key], alerts: [] });
    },
    setVisible(v) {
      visible = v;
    },
    // Counted, like the real registry (sessions/registry.ts): the Sessions screen and the play
    // sidebar each hold while mounted, so the shell's tests run the path the hub runs.
    holdVisible() {
      holds++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds--;
      };
    },
    setFocused(next) {
      focused = next;
    },
    get visible() {
      return visible || holds > 0;
    },
    get holds() {
      return holds;
    },
    get focused() {
      return focused;
    },
    jumps,
    refresh: async () => undefined,
    async jump(key) {
      jumps.push(key);
      reg.markSeen(key);
      const v = views.find((x) => x.key === key);
      return reg.jumpResult?.(key) ?? { ok: v !== undefined, precision: v?.precision ?? 'none', attempts: [] };
    },
    stop: async () => undefined,
    setSessions(next) {
      views = next.map((s) => toView(s, clock.now(), seq++));
      emit({ kind: 'updated', keys: views.map((v) => v.key), alerts: [] });
    },
    setState(key, state, extra = {}) {
      patch(key, (v) => ({ ...v, shown: state, seen: false, hidden: false, record: { ...v.record, state, seq: seq++, since: clock.now(), ...extra } }));
      emit({ kind: 'updated', keys: [key], alerts: needsYou(state) || state === 'error' ? [key] : [] });
    },
    setStates(changes) {
      for (const [key, state] of changes) patch(key, (v) => ({ ...v, shown: state, seen: false, hidden: false, record: { ...v.record, state, seq: seq++, since: clock.now() } }));
      emit({ kind: 'updated', keys: changes.map(([k]) => k), alerts: changes.filter(([, st]) => needsYou(st) || st === 'error').map(([k]) => k) });
    },
  };
  return reg;
}

/** A settings store in memory (validation from the contract). */
export function fakeSettings(initial: HubSettings = DEFAULT_SETTINGS, isTheme?: (id: string) => boolean): SettingsStore & { readonly updates: readonly SettingsPatch[] } {
  let settings = initial;
  const listeners = new Set<(s: HubSettings, p: HubSettings) => void>();
  const updates: SettingsPatch[] = [];
  return {
    get: () => settings,
    update(patch) {
      updates.push(patch);
      const r = applySettingsPatch(settings, patch, isTheme);
      if (r.problems.length > 0 || r.settings === settings) return r.problems;
      const previous = settings;
      settings = r.settings;
      for (const l of [...listeners]) l(settings, previous);
      return [];
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    updates,
  };
}

/** A game library in memory. */
export interface FakeLibrary {
  shelfContext(): ShelfContext;
  savedOpponent(id: string): SavedOpponent | undefined;
  stats(id: string): { readonly best?: number; readonly plays: number } | undefined;
  subscribe(listener: () => void): () => void;
  setFavorite(id: string, on: boolean): void;
  played(id: string, score?: number): void;
}

export function fakeLibrary(init: { readonly favorites?: readonly string[]; readonly recent?: readonly string[]; readonly continue?: readonly string[]; readonly opponents?: Readonly<Record<string, SavedOpponent>>; readonly stats?: Readonly<Record<string, { best?: number; plays: number }>> } = {}): FakeLibrary {
  let favorites = new Set(init.favorites ?? []);
  let recent = [...(init.recent ?? [])];
  const cont = [...(init.continue ?? [])];
  const stats = new Map(Object.entries(init.stats ?? {}));
  const listeners = new Set<() => void>();
  let ctx: ShelfContext = { favorites, recent, continue: cont };
  const changed = (): void => {
    ctx = { favorites, recent, continue: cont };
    for (const l of [...listeners]) l();
  };
  return {
    shelfContext: () => ctx,
    savedOpponent: (id) => init.opponents?.[id],
    stats: (id) => stats.get(id),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setFavorite(id, on) {
      favorites = new Set(favorites);
      if (on) favorites.add(id);
      else favorites.delete(id);
      changed();
    },
    played(id, score) {
      const s = stats.get(id) ?? { plays: 0 };
      stats.set(id, { plays: s.plays + 1, ...(score !== undefined || s.best !== undefined ? { best: Math.max(score ?? 0, s.best ?? 0) } : {}) });
      recent = [id, ...recent.filter((r) => r !== id)];
      changed();
    },
  };
}

/** The demo library: a few favourites, recents, saves and bests. */
export function demoLibrary(): FakeLibrary {
  return fakeLibrary({
    favorites: ['snake', 'cloud-hopper', 'sudoku'],
    recent: ['cloud-hopper', 'snake', 'chess'],
    continue: ['cloud-hopper', 'chess'],
    stats: { snake: { best: 412, plays: 31 }, 'cloud-hopper': { best: 96, plays: 12 }, chess: { plays: 4 }, sudoku: { best: 1, plays: 9 }, 'block-drop': { best: 12400, plays: 22 } },
  });
}

/** Window adapters for Settings › Window. */
export function fakeWindows(): HubServices['windows'] {
  const adapters = createRegistry<WindowAdapter>('window adapter', (a) => a.id);
  const adapter = (id: string, label: string, available: boolean, reason?: string): WindowAdapter => ({
    id,
    label,
    layer: 'terminal',
    detect: async (): Promise<AdapterDetection> => ({ available, ...(reason !== undefined ? { reason } : {}) }),
    openWindow: async () => ({ ok: available }),
  }) as unknown as WindowAdapter;
  adapters.register(adapter('ghostty-mac', 'Ghostty', true));
  adapters.register(adapter('iterm2', 'iTerm2', false, 'not installed'));
  adapters.register(adapter('terminal-app', 'Terminal (macOS)', true));
  // Registered but not for this platform: detectAll (like the real chain's ordered()) leaves it out.
  adapters.register(adapter('hyprland', 'Hyprland', true));
  return {
    adapters,
    detectAll: async () => Promise.all(adapters.list().filter((a) => a.id !== 'hyprland').map(async (a) => ({ adapter: a, detection: await a.detect({} as never) }))),
  };
}

/** Options for `fakeServices`. */
export interface FakeServicesOptions {
  readonly clock?: FakeClock;
  readonly sessions?: readonly FakeSessionSpec[];
  readonly settings?: HubSettings;
  readonly library?: FakeLibrary;
  readonly slot?: GameSlot;
  readonly unavailable?: Readonly<Record<string, string>>;
  readonly themes?: readonly Theme[];
  readonly bus?: HubBus;
  /** The LAN service (default: a fake with LAN play off). */
  readonly lan?: LanService;
}

/** Fake services plus their controls. */
export interface FakeServices extends HubServices {
  readonly clock: FakeClock;
  readonly registry: FakeRegistry;
  readonly settingsStore: ReturnType<typeof fakeSettings>;
  readonly lib: FakeLibrary;
  setSlot(slot: GameSlot): void;
  setPreview(preview: PreviewInfo | undefined): void;
}

/** Eight made-up medals per game; every third game has some won (for stories, tests and screenshots). */
export function fakeAchievements(now = FAKE_NOW): AchievementsService {
  const TITLES = ['First splash', 'Warm feathers', 'Steady paddle', 'Quick wings', 'High water', 'No bread left', 'Storm rider', 'Pond legend'] as const;
  const lists = new Map<string, readonly AchievementView[]>();
  const list = (gameId: string): readonly AchievementView[] => {
    let l = lists.get(gameId);
    if (l === undefined) {
      const nth = gameId === HUB_ACHIEVEMENTS_ID ? 0 : FAKE_GAMES.findIndex((g) => g.info.id === gameId);
      const won = nth % 3 === 0 ? 3 : nth % 3 === 1 ? 1 : 0;
      l = TITLES.map((title, i): AchievementView => {
        const hidden = i === 7;
        const unlocked = i < won;
        return {
          key: `${gameId}/a${i}`,
          gameId,
          id: `a${i}`,
          title: hidden && !unlocked ? '???' : title,
          description: hidden && !unlocked ? 'Something the pond keeps to itself.' : `Do the thing number ${i + 1} without getting wet.`,
          medal: i < 4 ? 'bronze' : i < 6 ? 'silver' : 'gold',
          hidden,
          ...(unlocked ? { unlockedAt: now - (i + 1) * 86_400_000 } : {}),
          ...(i === 3 && !unlocked ? { have: 7, goal: 25 } : {}),
        };
      });
      lists.set(gameId, l);
    }
    return l;
  };
  const cache = new Map<string, AchievementTotals>();
  const totals = (gameId?: string): AchievementTotals => {
    const id = gameId ?? '*';
    let t = cache.get(id);
    if (t === undefined) {
      const all = gameId !== undefined ? list(gameId) : [HUB_ACHIEVEMENTS_ID, ...FAKE_GAMES.map((g) => g.info.id)].flatMap((g) => list(g));
      const won = all.filter((x) => x.unlockedAt !== undefined);
      const of = (m: string): number => won.filter((x) => x.medal === m).length;
      t = { unlocked: won.length, total: all.length, bronze: of('bronze'), silver: of('silver'), gold: of('gold') };
      cache.set(id, t);
    }
    return t;
  };
  return { list, totals, recent: () => [], nearest: () => undefined, subscribe: () => () => undefined };
}

/** Everything the shell needs, in memory. */
export function fakeServices(options: FakeServicesOptions = {}): FakeServices {
  const clock = options.clock ?? fakeClock();
  const registry = fakeRegistry(clock, options.sessions ?? DEMO_SESSIONS);
  const themes = createRegistry<Theme>('theme', (t) => t.id);
  for (const t of options.themes ?? BUILTIN_THEMES) themes.register(t);
  const settingsStore = fakeSettings(options.settings ?? DEFAULT_SETTINGS, (id) => themes.has(id));
  const lib = options.library ?? demoLibrary();
  const unavailable = options.unavailable ?? {};
  const catalog: HubCatalog = { entries: FAKE_GAMES, get: (id) => FAKE_GAMES.find((g) => g.info.id === id), unavailable: (id) => unavailable[id] };
  let slot: GameSlot = options.slot ?? { status: 'idle' };
  let preview: PreviewInfo | undefined;
  return {
    version: '1.0.0-dev',
    platform: 'darwin',
    catalog,
    sessions: registry,
    settings: settingsStore,
    bus: options.bus ?? createHubBus(),
    library: lib,
    themes,
    windows: fakeWindows(),
    lan: options.lan ?? fakeLan(),
    achievements: fakeAchievements(),
    gameSlot: () => slot,
    preview: () => preview,
    now: clock.now,
    clock,
    registry,
    settingsStore,
    lib,
    setSlot: (s) => void (slot = s),
    setPreview: (p) => void (preview = p),
  };
}

/** What the fake host saw. */
export interface FakeHostLog {
  readonly commands: readonly import('../../contracts/index.js').HubCommand[];
  readonly quit: boolean;
  readonly preview: { readonly gameId: string | undefined; readonly rect?: { x: number; y: number; width: number; height: number } } | undefined;
}

/**
 * Answers the shell's commands like the hub host: launches and pauses through `reduceGameSlot`
 * (engine games go on screen, classic games stay "running" behind the hub), jumps (jump.started,
 * then jump.result), settings, favourites, hides and seen marks. Returns the log and a disconnect.
 *
 * The slot transitions are a MODEL of src/hub/game-host.ts, not the host itself: `reduceGameSlot`
 * (contracts/app.ts) mirrors what game-host does to its own slot — `game.pause` with reason 'menu'
 * opens the pause menu (pausedBy menu, menuOpen), any other reason pauses without it; `game.resume`
 * resumes (game-host clears the hub's own reasons); `session.jump` pauses a running game for
 * 'session-jump' before jumping; `game.quit` empties the slot and remembers it as `last`. game-host
 * keeps its own transitions (it also drives the engine session and classic children), so a change
 * to either must be made in both. The shell harness (demo-main.ts) shares the real input routing
 * (display.ts createHubInputRouter).
 */
export function connectFakeHost(services: FakeServices, options: { readonly onTheme?: (id: string) => void; readonly asyncJumps?: boolean } = {}): FakeHostLog & { disconnect(): void } {
  const bus = services.bus;
  const commands: import('../../contracts/index.js').HubCommand[] = [];
  let quit = false;
  let preview: FakeHostLog['preview'];
  let slot: GameSlot = services.gameSlot();
  const setSlot = (next: GameSlot): void => {
    slot = next;
    services.setSlot(next);
    bus.notify({ type: 'game.changed', slot: next });
  };
  const jump = (key: string): void => {
    bus.notify({ type: 'jump.started', key });
    const finish = (result: JumpResult): void => bus.notify({ type: 'jump.result', key, result });
    const p = services.registry.jump(key);
    if (options.asyncJumps === true) void p.then(finish);
    else {
      // Resolve now for deterministic tests (the fake registry's jump has no awaits before returning).
      const v = services.registry.get(key);
      finish(services.registry.jumpResult?.(key) ?? { ok: v !== undefined, precision: v?.precision ?? 'none', attempts: [] });
    }
  };
  const off = bus.onCommand((c) => {
    commands.push(c);
    switch (c.type) {
      case 'game.launch': {
        const entry = services.catalog.get(c.gameId);
        if (entry === undefined) return;
        setSlot(reduceGameSlot(slot, { type: 'launch', gameId: c.gameId, runtime: entry.runtime.kind, now: services.now() }).slot);
        return;
      }
      case 'game.pause':
        setSlot(reduceGameSlot(slot, { type: 'pause', reason: c.reason ?? 'menu', menu: (c.reason ?? 'menu') === 'menu' }).slot);
        return;
      case 'game.resume':
        setSlot(reduceGameSlot(slot, { type: 'resume' }).slot);
        return;
      case 'game.quit':
        setSlot({ status: 'idle', ...(slot.status !== 'idle' ? { last: slot.gameId } : {}) });
        return;
      case 'session.jump':
        if (slot.status === 'running') setSlot(reduceGameSlot(slot, { type: 'pause', reason: 'session-jump' }).slot);
        jump(c.key);
        return;
      case 'session.jump-urgent': {
        const u = services.registry.mostUrgent();
        if (u !== undefined) jump(u.key);
        return;
      }
      case 'session.seen':
        services.registry.markSeen(c.key);
        return;
      case 'session.hide':
        services.registry.hide(c.key);
        return;
      case 'session.unhide':
        services.registry.unhide(c.key);
        return;
      case 'settings.update': {
        const before = services.settings.get().theme;
        services.settings.update(c.patch);
        const after = services.settings.get().theme;
        if (after !== before) options.onTheme?.(after);
        return;
      }
      case 'game.favorite':
        services.lib.setFavorite(c.gameId, c.on);
        return;
      case 'preview.set':
        preview = { gameId: c.gameId, ...(c.rect !== undefined ? { rect: c.rect } : {}) };
        return;
      case 'hub.quit':
        if (c.confirmed === true) quit = true;
        return;
      default:
        return;
    }
  });
  return {
    get commands() {
      return commands;
    },
    get quit() {
      return quit;
    },
    get preview() {
      return preview;
    },
    disconnect: off,
  };
}
