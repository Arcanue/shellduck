/**
 * Hub settings, schema v1: `<home>/config.json` (home.ts `SudocadePaths.config`; synthesis §4.6).
 *
 * Rules:
 * - Parsing never throws and never loses the user's file: unknown keys are kept (`extra`) and
 *   written back, bad values fall back to defaults with a `problem` for Settings › About.
 * - A file from an older version runs through SETTINGS_MIGRATIONS in order before parsing; a file
 *   from a newer version is read best-effort and not rewritten (so a downgrade cannot destroy it).
 * - Writes are atomic (home.ts AtomicWriter) and debounced by the store.
 * - Secrets never live here: provider keys stay with the providers (synthesis §3.6).
 */

import { BUILTIN_THEME_IDS, DEFAULT_CONTROLS_SETTINGS, DEFAULT_THEME_ID, parseControlsSettings, serializeControlsSettings, type AlertKind, type AudioStatus, type BotLevel, type ControlsSettings, type HubCueId, type ThemeId } from '../../engine/contracts/index.js';
// app.ts imports this module for types only, so this value import makes no cycle at run time.
import { SECTION_IDS, type SectionId } from './app.js';
import type { HubTerminalSetting } from './windows.js';

/** The schema version this build writes. */
export const SETTINGS_VERSION = 1;

/** Where the sessions sidebar starts while a game runs (F2 cycles it; app.ts `nextSidebarPreference`). */
export type SidebarDefault = 'strip' | 'panel' | 'hidden';

/** How loud an alert is: nothing, a badge in the sidebar, a toast, or a toast plus bell / OS notice. */
export type AlertLevel = 'off' | 'badge' | 'toast' | 'loud';

/** The sections the hub can open on (app.ts SECTION_IDS). */
export type StartSection = 'games' | 'sessions' | 'last';

/** Where the music comes from: the installed music pack when it has the track (else the built-in songs), the built-in songs only, or no music. */
export type MusicSource = 'pack' | 'procedural' | 'off';

/** The opponent id that means "the game's own bot" (the local provider). */
export const LOCAL_OPPONENT_ID = 'local';

/** What the player set for one provider (Providers section). */
export interface OpponentProviderSetting {
  /** The model to play with (`ModelInfo.id` from the provider's probe); absent: the provider's default. */
  readonly model?: string;
  /** The player turned this provider off: it is never started, probed or offered. */
  readonly off?: boolean;
}

/** The opponent chosen in one game's Options. */
export interface OpponentGameSetting {
  /** LOCAL_OPPONENT_ID or a provider id. */
  readonly provider: string;
  /** The built-in bot's strength for this game (with LOCAL_OPPONENT_ID). */
  readonly level?: BotLevel;
}

/** Settings v1. */
export interface HubSettings {
  readonly v: 1;
  /** A theme id from the theme registry (BUILTIN_THEME_IDS or a plugin's). */
  readonly theme: ThemeId;
  readonly hub: {
    /** How `sudocade open` opens the hub window (windows.ts HubTerminalSetting). */
    readonly terminal: HubTerminalSetting;
    readonly startSection: StartSection;
    /**
     * The section the hub showed last (decision DEC-18): the shell writes it, debounced, while
     * `startSection` is 'last', and opens on it at boot. Undefined until first written.
     */
    readonly lastSection?: SectionId;
  };
  readonly sidebar: { readonly default: SidebarDefault };
  readonly mouse: {
    /** Mouse reporting on (off leaves selection to the terminal). */
    readonly enabled: boolean;
    /** Hover highlights and previews (needs any-motion tracking). */
    readonly hover: boolean;
  };
  /** Fewer animations: no attract demos, no tweened transitions, still frames for previews. */
  readonly reduceMotion: boolean;
  readonly notifications: {
    /** A session needs permission or input. */
    readonly needsYou: AlertLevel;
    readonly done: AlertLevel;
    readonly error: AlertLevel;
    /** Also alert while a game runs (otherwise needs-you is a badge only until the game pauses). */
    readonly whilePlaying: boolean;
    /** Desktop notification when the hub window is not focused (loud level only). */
    readonly osNotify: boolean;
  };
  readonly preview: {
    /** Dwell on a picker row before its demo starts. */
    readonly dwellMs: number;
    /**
     * Idle time on the Games section before the full-window attract reel starts (0 = never;
     * synthesis §4.4, decision DEC-19). Settings › Previews offers Never, 30 s, 90 s and 5 min.
     */
    readonly attractAfterMs: number;
  };
  /**
   * Who sits opposite the player in games that seat an AI (decision D9: the built-in bot unless the
   * player chose otherwise). Ids only: a provider's sign-in stays with its own CLI.
   */
  readonly opponents: {
    /** The default opponent: LOCAL_OPPONENT_ID or a provider id ('claude', 'codex', a plugin's). */
    readonly default: string;
    /** The built-in bot's default strength. */
    readonly level: BotLevel;
    /** The opponent talks during a match (the speech bubble). Off: Claude and Codex are not asked for a line either. */
    readonly talk: boolean;
    /** Per provider id. */
    readonly providers: Readonly<Record<string, OpponentProviderSetting>>;
    /** Per game id: what that game's Options last chose. */
    readonly games: Readonly<Record<string, OpponentGameSetting>>;
  };
  /** Sound (Settings › Sound; the header chip and `m` flip `muted`). Volumes are slider positions, 0..1. */
  readonly audio: {
    readonly master: number;
    readonly music: number;
    readonly effects: number;
    /** Everything silent. */
    readonly muted: boolean;
    readonly musicSource: MusicSource;
    /** The music stops while the hub window is not focused (you are back in a coding session). */
    readonly quietUnfocused: boolean;
    /** The music steps back while a session alert sounds. */
    readonly duckOnAlert: boolean;
  };
  /** LAN play (the Multiplayer section; synthesis §3.10 and §3.12). */
  readonly lan: {
    /** Off: the hub opens no network socket at all. A fresh install is off until the player turns it on. */
    readonly enabled: boolean;
    /** The name friends see (at most 24 characters). Empty: "Duck" and four symbols of the fingerprint. */
    readonly name: string;
    /** The UDP port friends connect to (1024 … 65535), or 0 to let the system choose one each time. */
    readonly port: number;
    /** The player has read the first-time explainer of the Multiplayer section. */
    readonly explained: boolean;
  };
  /** Control schemes of real-time games (Tier B controls): the scheme override, globally and per game. */
  readonly controls: ControlsSettings;
}

/** Defaults: what a fresh install uses and what bad values fall back to. */
export const DEFAULT_SETTINGS: HubSettings = deepFreeze({
  v: 1,
  theme: DEFAULT_THEME_ID,
  hub: { terminal: { kind: 'auto' }, startSection: 'games' },
  // The panel names each session; the play layout narrows it to the strip when the game needs the room.
  sidebar: { default: 'panel' },
  mouse: { enabled: true, hover: true },
  reduceMotion: false,
  notifications: { needsYou: 'toast', done: 'badge', error: 'toast', whilePlaying: true, osNotify: false },
  preview: { dwellMs: 600, attractAfterMs: 90_000 },
  opponents: { default: LOCAL_OPPONENT_ID, level: 'easy', talk: true, providers: {}, games: {} },
  audio: { master: 0.8, music: 0.5, effects: 0.7, muted: false, musicSource: 'pack', quietUnfocused: true, duckOnAlert: true },
  lan: { enabled: false, name: '', port: 47777, explained: false },
  controls: DEFAULT_CONTROLS_SETTINGS,
} satisfies HubSettings);

/** Bounds of the numeric settings. */
export const SETTINGS_LIMITS = Object.freeze({ dwellMs: { min: 0, max: 5_000 }, attractAfterMs: { min: 0, max: 3_600_000 } });

/** A migration from version `from` to `from + 1`, on raw JSON. */
export interface SettingsMigration {
  readonly from: number;
  migrate(raw: Record<string, unknown>): Record<string, unknown>;
}

/**
 * Migrations, ascending. Version 0 is the 0.2 `~/.claude-game` config shape (`{ theme?, ... }`
 * without `v`): its known keys are mapped, the rest is dropped (the old file stays where it was).
 */
export const SETTINGS_MIGRATIONS: readonly SettingsMigration[] = Object.freeze([
  {
    from: 0,
    migrate(raw: Record<string, unknown>): Record<string, unknown> {
      const out: Record<string, unknown> = { v: 1 };
      if (typeof raw.theme === 'string') out.theme = raw.theme;
      if (typeof raw.mouse === 'boolean') out.mouse = { enabled: raw.mouse };
      if (typeof raw.reduceMotion === 'boolean') out.reduceMotion = raw.reduceMotion;
      return out;
    },
  },
]);

/** Runs every migration from the file's version up to SETTINGS_VERSION. */
export function migrateSettings(raw: Record<string, unknown>, migrations: readonly SettingsMigration[] = SETTINGS_MIGRATIONS): { readonly raw: Record<string, unknown>; readonly from: number } {
  const from = typeof raw.v === 'number' && Number.isInteger(raw.v) && raw.v >= 0 ? raw.v : 0;
  let cur = raw;
  for (let v = from; v < SETTINGS_VERSION; v++) {
    const m = migrations.find((x) => x.from === v);
    cur = m !== undefined ? m.migrate(cur) : { ...cur, v: v + 1 };
  }
  return { raw: cur, from };
}

/** The outcome of reading a settings file. */
export interface SettingsParse {
  readonly settings: HubSettings;
  /** Readable notes about values that were ignored. */
  readonly problems: readonly string[];
  /** The version the file had when it was older (it should be rewritten). */
  readonly migratedFrom?: number;
  /** The file is from a newer build: use it, but do not write it back. */
  readonly readOnly: boolean;
  /** The file's schema version when it is newer than SETTINGS_VERSION (why it is read-only). */
  readonly newerVersion?: number;
  /** Top-level keys this build does not know, kept on write. */
  readonly extra: Readonly<Record<string, unknown>>;
}

const KNOWN_KEYS: ReadonlySet<string> = new Set(['v', 'theme', 'hub', 'sidebar', 'mouse', 'reduceMotion', 'notifications', 'preview', 'opponents', 'audio', 'lan', 'controls']);
/** A provider id: 'local', 'claude', or a plugin's namespaced 'acme.llama'. */
const OPPONENT_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** A model id as a CLI names it ('haiku', 'gpt-6-luna'). */
const OPPONENT_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const BOT_LEVELS: ReadonlySet<string> = new Set(['easy', 'normal', 'hard']);
/** Entries kept of `opponents.providers` and `opponents.games`. */
const OPPONENT_MAX_ENTRIES = 128;
const ALERT_LEVELS: ReadonlySet<string> = new Set(['off', 'badge', 'toast', 'loud']);

/**
 * Reads settings from parsed JSON (anything). `isTheme` says whether a theme id is installed; by
 * default only built-in themes are accepted.
 */
export function parseSettings(input: unknown, isTheme: (id: string) => boolean = (id) => (BUILTIN_THEME_IDS as readonly string[]).includes(id)): SettingsParse {
  const problems: string[] = [];
  if (input === undefined || input === null) return { settings: DEFAULT_SETTINGS, problems, readOnly: false, extra: {} };
  if (typeof input !== 'object' || Array.isArray(input)) {
    return { settings: DEFAULT_SETTINGS, problems: ['config.json is not an object; using defaults'], readOnly: true, extra: {} };
  }
  const original = input as Record<string, unknown>;
  const newer = typeof original.v === 'number' && original.v > SETTINGS_VERSION;
  const { raw, from } = newer ? { raw: original, from: SETTINGS_VERSION } : migrateSettings(original);
  const D = DEFAULT_SETTINGS;
  const obj = (v: unknown, name: string): Record<string, unknown> => {
    if (v === undefined) return {};
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
    problems.push(`${name} must be an object`);
    return {};
  };
  const pick = <T>(v: unknown, name: string, ok: (x: unknown) => x is T, fallback: T): T => {
    if (v === undefined) return fallback;
    if (ok(v)) return v;
    problems.push(`${name} has a bad value; using the default`);
    return fallback;
  };
  const isBool = (x: unknown): x is boolean => typeof x === 'boolean';
  const isLevel = (x: unknown): x is AlertLevel => typeof x === 'string' && ALERT_LEVELS.has(x);
  const inRange = (lim: { min: number; max: number }) => (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= lim.min && x <= lim.max;

  let theme: ThemeId = D.theme;
  if (raw.theme !== undefined) {
    if (typeof raw.theme === 'string' && isTheme(raw.theme)) theme = raw.theme;
    else problems.push(`theme "${String(raw.theme).slice(0, 40)}" is not installed; using ${D.theme}`);
  }
  const hub = obj(raw.hub, 'hub');
  const sidebar = obj(raw.sidebar, 'sidebar');
  const mouse = obj(raw.mouse, 'mouse');
  const notes = obj(raw.notifications, 'notifications');
  const preview = obj(raw.preview, 'preview');
  const opponents = obj(raw.opponents, 'opponents');
  const audio = obj(raw.audio, 'audio');
  const isVolume = inRange({ min: 0, max: 1 });
  const isOpponent = (x: unknown): x is string => typeof x === 'string' && OPPONENT_ID.test(x);
  const isBotLevel = (x: unknown): x is BotLevel => typeof x === 'string' && BOT_LEVELS.has(x);
  const isRecord = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);
  // Entries that do not read as what they should be are dropped one by one, with one note for the lot.
  const opponentEntries = <T>(v: unknown, name: string, read: (entry: Record<string, unknown>) => T | undefined): Record<string, T> => {
    const out: Record<string, T> = {};
    let dropped = 0;
    for (const [id, entry] of Object.entries(obj(v, name)).slice(0, OPPONENT_MAX_ENTRIES)) {
      const value = OPPONENT_ID.test(id) && isRecord(entry) ? read(entry) : undefined;
      if (value !== undefined) out[id] = value;
      else dropped++;
    }
    if (dropped > 0) problems.push(`${name} has ${dropped} bad ${dropped === 1 ? 'entry' : 'entries'}; ignored`);
    return out;
  };
  const opponentProviders = opponentEntries<OpponentProviderSetting>(opponents.providers, 'opponents.providers', (e) => {
    if ((e.model !== undefined && !(typeof e.model === 'string' && OPPONENT_MODEL.test(e.model))) || (e.off !== undefined && typeof e.off !== 'boolean')) return undefined;
    return { ...(typeof e.model === 'string' ? { model: e.model } : {}), ...(e.off === true ? { off: true } : {}) };
  });
  const opponentGames = opponentEntries<OpponentGameSetting>(opponents.games, 'opponents.games', (e) => {
    if (!isOpponent(e.provider) || (e.level !== undefined && !isBotLevel(e.level))) return undefined;
    return { provider: e.provider, ...(e.level !== undefined ? { level: e.level } : {}) };
  });
  const lan = obj(raw.lan, 'lan');
  // An unknown section (a later build's, or a typo) is dropped: the hub then opens on Games.
  const lastSection = pick<SectionId | undefined>(hub.lastSection, 'hub.lastSection', (x): x is SectionId => typeof x === 'string' && (SECTION_IDS as readonly string[]).includes(x), undefined);
  const controls = parseControlsSettings(raw.controls);
  problems.push(...controls.problems);
  const settings: HubSettings = {
    v: 1,
    theme,
    hub: {
      terminal: pick(hub.terminal, 'hub.terminal', isTerminalSetting, D.hub.terminal),
      startSection: pick(hub.startSection, 'hub.startSection', (x): x is StartSection => x === 'games' || x === 'sessions' || x === 'last', D.hub.startSection),
      ...(lastSection !== undefined ? { lastSection } : {}),
    },
    sidebar: { default: pick(sidebar.default, 'sidebar.default', (x): x is SidebarDefault => x === 'strip' || x === 'panel' || x === 'hidden', D.sidebar.default) },
    mouse: { enabled: pick(mouse.enabled, 'mouse.enabled', isBool, D.mouse.enabled), hover: pick(mouse.hover, 'mouse.hover', isBool, D.mouse.hover) },
    reduceMotion: pick(raw.reduceMotion, 'reduceMotion', isBool, D.reduceMotion),
    notifications: {
      needsYou: pick(notes.needsYou, 'notifications.needsYou', isLevel, D.notifications.needsYou),
      done: pick(notes.done, 'notifications.done', isLevel, D.notifications.done),
      error: pick(notes.error, 'notifications.error', isLevel, D.notifications.error),
      whilePlaying: pick(notes.whilePlaying, 'notifications.whilePlaying', isBool, D.notifications.whilePlaying),
      osNotify: pick(notes.osNotify, 'notifications.osNotify', isBool, D.notifications.osNotify),
    },
    preview: {
      dwellMs: pick(preview.dwellMs, 'preview.dwellMs', inRange(SETTINGS_LIMITS.dwellMs), D.preview.dwellMs),
      attractAfterMs: pick(preview.attractAfterMs, 'preview.attractAfterMs', inRange(SETTINGS_LIMITS.attractAfterMs), D.preview.attractAfterMs),
    },
    opponents: {
      default: pick(opponents.default, 'opponents.default', isOpponent, D.opponents.default),
      level: pick(opponents.level, 'opponents.level', isBotLevel, D.opponents.level),
      talk: pick(opponents.talk, 'opponents.talk', isBool, D.opponents.talk),
      providers: opponentProviders,
      games: opponentGames,
    },
    audio: {
      master: pick(audio.master, 'audio.master', isVolume, D.audio.master),
      music: pick(audio.music, 'audio.music', isVolume, D.audio.music),
      effects: pick(audio.effects, 'audio.effects', isVolume, D.audio.effects),
      muted: pick(audio.muted, 'audio.muted', isBool, D.audio.muted),
      musicSource: pick(audio.musicSource, 'audio.musicSource', (x): x is MusicSource => x === 'pack' || x === 'procedural' || x === 'off', D.audio.musicSource),
      quietUnfocused: pick(audio.quietUnfocused, 'audio.quietUnfocused', isBool, D.audio.quietUnfocused),
      duckOnAlert: pick(audio.duckOnAlert, 'audio.duckOnAlert', isBool, D.audio.duckOnAlert),
    },
    lan: {
      enabled: pick(lan.enabled, 'lan.enabled', isBool, D.lan.enabled),
      name: pick(lan.name, 'lan.name', isLanName, D.lan.name),
      port: pick(lan.port, 'lan.port', isLanPort, D.lan.port),
      explained: pick(lan.explained, 'lan.explained', isBool, D.lan.explained),
    },
    controls: controls.value,
  };
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) if (!KNOWN_KEYS.has(k)) extra[k] = v;
  return { settings, problems, readOnly: newer, extra, ...(from < SETTINGS_VERSION ? { migratedFrom: from } : {}), ...(newer ? { newerVersion: original.v as number } : {}) };
}

/** The JSON to write: the settings plus the unknown keys that were read. */
export function serializeSettings(settings: HubSettings, extra: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return { ...extra, ...settings, controls: serializeControlsSettings(settings.controls) };
}

/** A partial update (one level deep for the nested groups; `hub.lastSection` included). */
export type SettingsPatch = {
  readonly theme?: ThemeId;
  readonly reduceMotion?: boolean;
  readonly hub?: Partial<HubSettings['hub']>;
  readonly sidebar?: Partial<HubSettings['sidebar']>;
  readonly mouse?: Partial<HubSettings['mouse']>;
  readonly notifications?: Partial<HubSettings['notifications']>;
  readonly preview?: Partial<HubSettings['preview']>;
  /** `providers` and `games` replace the whole map: send the merged one. */
  readonly opponents?: Partial<HubSettings['opponents']>;
  readonly audio?: Partial<HubSettings['audio']>;
  readonly lan?: Partial<HubSettings['lan']>;
  readonly controls?: Partial<ControlsSettings>;
};

/** Applies a patch. A patch with any bad value is refused whole: the settings stay as they were. */
export function applySettingsPatch(settings: HubSettings, patch: SettingsPatch, isTheme?: (id: string) => boolean): { readonly settings: HubSettings; readonly problems: readonly string[] } {
  const merged = {
    ...settings,
    ...(patch.theme !== undefined ? { theme: patch.theme } : {}),
    ...(patch.reduceMotion !== undefined ? { reduceMotion: patch.reduceMotion } : {}),
    hub: { ...settings.hub, ...patch.hub },
    sidebar: { ...settings.sidebar, ...patch.sidebar },
    mouse: { ...settings.mouse, ...patch.mouse },
    notifications: { ...settings.notifications, ...patch.notifications },
    preview: { ...settings.preview, ...patch.preview },
    opponents: { ...settings.opponents, ...patch.opponents },
    audio: { ...settings.audio, ...patch.audio },
    lan: { ...settings.lan, ...patch.lan },
    // Through its JSON form, so the unknown keys it carries are not read back as a key named "extra".
    controls: serializeControlsSettings({ ...settings.controls, ...patch.controls }),
  };
  const parsed = parseSettings(merged, isTheme);
  return parsed.problems.length === 0 ? { settings: parsed.settings, problems: [] } : { settings, problems: parsed.problems };
}

/**
 * Reads and writes settings. The file-backed store needs `node:fs`, so it lives with the other home
 * I/O in `src/hub/home` (`createSettingsStore(paths, writer)`, ipc builder); the shell only consumes
 * this interface (an in-memory fake in its tests). `sudocade open` reads `hub.terminal` with the same
 * module's one-shot reader, without a store.
 */
export interface SettingsStore {
  get(): HubSettings;
  /** Applies a patch, persists it (debounced, atomic) and notifies subscribers; returns the problems. */
  update(patch: SettingsPatch): readonly string[];
  subscribe(listener: (settings: HubSettings, previous: HubSettings) => void): () => void;
  /**
   * What is wrong with the settings file now, in words (Settings › About lists them): values that
   * were ignored when it was read, a file this build may not rewrite, the last failed save. Empty
   * when all is well. Optional: an in-memory store has no file.
   */
  problems?(): readonly string[];
  /** The settings file (`SudocadePaths.config`), for Settings › About. */
  readonly file?: string;
}

/** A LAN display name as stored: plain text of at most 24 characters, no control characters (the net layer cleans it again). */
function isLanName(x: unknown): x is string {
  // eslint-disable-next-line no-control-regex
  return typeof x === 'string' && [...x].length <= 24 && !/[\u0000-\u001f\u007f-\u009f]/.test(x);
}

/** A LAN port: 0 (the system chooses) or an unprivileged port. */
function isLanPort(x: unknown): x is number {
  return typeof x === 'number' && Number.isInteger(x) && (x === 0 || (x >= 1024 && x <= 65535));
}

/**
 * The hub's sound as the shell sees it (src/hub/audio makes it from the audio port). Without one
 * (stories, tests of other screens) the shell shows no sound control at all: no chip, no `m`.
 */
export interface ShellAudio {
  /** Plays a hub cue (the port limits the rate of each, which also removes duplicates). */
  cue(id: HubCueId): void;
  /** A session alert that has just come on screen. */
  alert(kind: AlertKind): void;
  /** What plays now: the sink and the mode in force. `starting`: the sink is still being opened. `pack`: a music pack is installed. */
  status(): AudioStatus & { readonly starting?: boolean; readonly pack?: boolean };
  /** Calls `listener` when the status changes; returns the unsubscribe. */
  onStatus(listener: () => void): () => void;
}

function isTerminalSetting(x: unknown): x is HubTerminalSetting {
  if (x === null || typeof x !== 'object' || Array.isArray(x)) return false;
  const o = x as Record<string, unknown>;
  if (o.kind === 'auto') return true;
  if (o.kind === 'adapter') return typeof o.id === 'string' && /^[a-z0-9][a-z0-9.-]{0,63}$/.test(o.id);
  if (o.kind === 'argv') return Array.isArray(o.argv) && o.argv.length > 0 && o.argv.length <= 64 && o.argv.every((a) => typeof a === 'string' && a.length <= 4096);
  return false;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}
