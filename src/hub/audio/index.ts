/**
 * The hub's sound: one audio port (src/audio) and what the hub does with it.
 *
 * - **Settings.** `settings.audio` goes to the port when it changes (volumes, mute, the music
 *   source, quiet while unfocused, ducking under alerts).
 * - **Music by context.** The hub theme in the hub; in a game, the track the game asks for, else the
 *   one for its shelf. A game that stops its music (`music(null)`) gets the context's track back.
 *   A win or a loss plays its jingle over the music.
 * - **Cues from the bus.** What the player does that the shell's own state does not show: a
 *   favourite, a setting, a jump, a launch. The shell plays the rest (navigation, overlays, toasts)
 *   through `shell`.
 * - **Games.** `game` is the AudioPort a game session gets: cues and music go through, but a game can
 *   not change the user's volumes or mode, and cannot dispose the hub's port. Previews get no port
 *   at all, so they are silent.
 * - **The bell.** One gate for the terminal bell (the port's fallback and the session alerts'), so
 *   two askers ring once, and no bell rings on top of an alert sound the player is hearing.
 *
 * Nothing here runs on the render path: every call is a message to the audio worker at most, and
 * the port is built so that no failure of sound can break or slow the hub.
 */

import { join } from 'node:path';

import type { AlertKind, AudioPort, AudioSinkProvider, AudioStatus, CueId, CueOptions, HubCueId, MusicTrackId } from '../../engine/contracts/index.js';
import { findPack, packageRootOf, type MusicPack } from '../../audio/pack.js';
import { createAudioPort, type AudioPortOptions, type HubAudioPort } from '../../audio/port.js';
import { builtinSinkProviders } from '../../audio/providers.js';
import type { GameSlot, HubBus, HubCommand, HubNotice, HubSettings, SettingsPatch, ShellAudio } from '../contracts/index.js';

/** The terminal bell. */
const BEL = '\x07';
/** Bells closer together than this are one. */
export const BELL_GAP_MS = 1_000;

/** The music of a shelf, for a game that asks for none (classic games never do). */
export const SHELF_MUSIC: Readonly<Record<string, MusicTrackId>> = Object.freeze({ arcade: 'bgm.arcade', action: 'bgm.action', board: 'bgm.calm', puzzle: 'bgm.calm', party: 'bgm.party' });

/** The track the hub itself plays. */
export const HUB_MUSIC: MusicTrackId = 'bgm.hub';

export interface HubAudioOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
  readonly isTTY: boolean;
  /**
   * The hub's audio sink registry. The built-in sinks are registered into it here, the way a plugin
   * registers its own (as the window chain does with its adapters), and the sink is chosen among all
   * of them. A sink a plugin registered under a built-in's id is kept.
   */
  readonly sinks?: { has(id: string): boolean; register(sink: AudioSinkProvider): unknown; list(): readonly AudioSinkProvider[] };
  /** The sinks to choose from, instead of a registry (tests). Neither given: the built-in ones. */
  readonly providers?: readonly AudioSinkProvider[];
  readonly settings: { get(): HubSettings; subscribe(listener: (next: HubSettings, previous: HubSettings) => void): () => void };
  readonly bus: Pick<HubBus, 'onCommand' | 'onNotice'>;
  /** The shelf of a game (`catalog.get(id)?.info.shelf`), for its default music. */
  readonly shelfOf: (gameId: string) => string | undefined;
  /** Writes to the hub's own terminal (the bell). */
  readonly writeRaw: (bytes: string) => void;
  /** The Sudocade home: rendered loops are cached under it, and an installed pack is looked for there. */
  readonly home?: string;
  /** Epoch or monotonic ms (default `performance.now`). */
  readonly now?: () => number;
  readonly log: (message: string) => void;
  /** Tests: the port to use instead of a real one. */
  readonly port?: HubAudioPort;
  /** Tests: replaces the worker (see AudioPortOptions). */
  readonly startWorker?: AudioPortOptions['startWorker'];
}

/** The hub's sound. */
export interface HubAudio {
  readonly port: HubAudioPort;
  /** What the shell gets. */
  readonly shell: ShellAudio;
  /** What a game session gets (never a preview). */
  readonly game: AudioPort;
  /** The installed music pack, if any (`sudocade doctor audio` and Settings name it). */
  readonly pack: MusicPack | undefined;
  /**
   * The session alerts' bell: rings unless a bell just rang, or the alert's own sound is being
   * heard (sound on, window focused). Other sequences (desktop notifications) are not its business.
   */
  bell(): void;
  /** The duck levelled up. */
  levelUp(): void;
  /** Stops the sound at once; resolves when the worker and the player are gone. Never rejects; safe to call twice. */
  dispose(): Promise<void>;
}

/** The cue for a command on the bus, if it has one (pure). */
export function commandCue(command: HubCommand): HubCueId | undefined {
  switch (command.type) {
    case 'game.favorite':
      return command.on ? 'ui.favorite' : 'ui.unfavorite';
    case 'game.launch':
      return 'game.launch';
    case 'game.restart':
    case 'game.switch-last':
    case 'session.jump':
    case 'session.jump-urgent':
      return 'ui.confirm';
    case 'sidebar.cycle':
      return 'ui.toggle';
    case 'settings.update':
      return settingsCue(command.patch);
    default:
      return undefined;
  }
}

/** A changed setting clicks; moving through the themes ticks; what the shell saves by itself is silent. */
function settingsCue(patch: SettingsPatch): HubCueId | undefined {
  const keys = Object.keys(patch);
  if (keys.length === 0) return undefined;
  if (keys.length === 1 && patch.hub !== undefined && Object.keys(patch.hub).every((k) => k === 'lastSection')) return undefined;
  if (keys.length === 1 && patch.theme !== undefined) return 'nav.move';
  return 'ui.toggle';
}

/** The track for what is in the slot: the hub's own, the game's choice, or its shelf's. */
export function contextMusic(slot: GameSlot, asked: MusicTrackId | null | undefined, shelfOf: (gameId: string) => string | undefined): MusicTrackId {
  if (slot.status === 'idle') return HUB_MUSIC;
  if (asked !== undefined && asked !== null) return asked;
  return SHELF_MUSIC[shelfOf(slot.gameId) ?? ''] ?? 'bgm.arcade';
}

/** Builds the hub's sound and starts it (the sink opens in the background). */
export function createHubAudio(options: HubAudioOptions): HubAudio {
  const now = options.now ?? (() => performance.now());
  const audioOf = (s: HubSettings): HubSettings['audio'] => s.audio;
  const pack = options.port === undefined ? findPack({ env: options.env, ...(options.home !== undefined ? { sudocadeHome: options.home } : {}), ...optionalRoot() }) : undefined;

  let lastBell = -Infinity;
  const ring = (): void => {
    const t = now();
    if (t - lastBell < BELL_GAP_MS) return;
    lastBell = t;
    try {
      options.writeRaw(BEL);
    } catch {
      // A terminal that is going away: no bell.
    }
  };

  const sinks = (): readonly AudioSinkProvider[] => {
    if (options.providers !== undefined) return options.providers;
    const builtins = builtinSinkProviders();
    const registry = options.sinks;
    if (registry === undefined) return builtins;
    for (const sink of builtins) if (!registry.has(sink.id)) registry.register(sink);
    return registry.list();
  };
  const port =
    options.port ??
    createAudioPort({
      providers: sinks(),
      environment: { env: options.env, platform: options.platform, isTTY: options.isTTY },
      settings: audioOf(options.settings.get()),
      bell: ring,
      pack: pack?.tracks ?? null,
      ...(options.home !== undefined ? { cacheDir: join(options.home, 'cache', 'audio') } : {}),
      log: options.log,
      ...(options.startWorker !== undefined ? { startWorker: options.startWorker } : {}),
    });

  let starting = true;
  let disposed = false;
  let disposing: Promise<void> | undefined;
  let focused = true;
  let slot: GameSlot = { status: 'idle' };
  /** What the game in the slot asked for: a track, null ("stop": back to the context's), or nothing yet. */
  let asked: MusicTrackId | null | undefined;
  const statusListeners = new Set<() => void>();
  const tell = (): void => {
    for (const listener of [...statusListeners]) {
      try {
        listener();
      } catch (error) {
        options.log(`audio: a status listener threw: ${String(error)}`);
      }
    }
  };
  const offStatus = port.onStatus(tell);
  const safely = (what: string, fn: () => void): void => {
    try {
      fn();
    } catch (error) {
      options.log(`audio: ${what} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const music = (fadeMs?: number): void => port.music(contextMusic(slot, asked, options.shelfOf), fadeMs !== undefined ? { fadeMs } : undefined);

  // The hub's own music from the start; the duck says hello once the sound is there.
  music(0);
  void port.whenReady().then(() => {
    if (disposed) return;
    starting = false;
    tell();
    port.cue('duck.quack');
  });

  const offSettings = options.settings.subscribe((next, previous) => {
    // Every patch makes a new settings object: compare what is in it.
    const a = audioOf(next);
    const b = audioOf(previous);
    if ((Object.keys(a) as (keyof typeof a)[]).some((k) => a[k] !== b[k])) safely('settings', () => port.configure(a));
  });
  const offCommand = options.bus.onCommand((command: HubCommand) => {
    const cue = commandCue(command);
    if (cue !== undefined) safely('a cue', () => port.cue(cue));
  });
  const offNotice = options.bus.onNotice((notice: HubNotice) => {
    safely('a notice', () => {
      if (notice.type === 'game.changed') {
        const before = slot;
        slot = notice.slot;
        const changed = slot.status === 'idle' ? before.status !== 'idle' : before.status === 'idle' || before.gameId !== slot.gameId;
        if (!changed) return;
        // Another game, or none: what the last one asked for is over, and so is its pause.
        asked = undefined;
        if (slot.status === 'idle') port.pause(false);
        music();
      } else if (notice.type === 'game.result') {
        const outcome = notice.outcome ?? (/: you won\b/.test(notice.summary) ? 'win' : /: you lost\b/.test(notice.summary) ? 'loss' : undefined);
        if (outcome === 'win') port.jingle('victory');
        else if (outcome === 'loss') port.jingle('defeat');
      } else if (notice.type === 'focus') {
        focused = notice.focused;
        port.focus(notice.focused);
      } else if (notice.type === 'hub.closing') {
        port.music(null, { fadeMs: 150 });
      }
    });
  });

  const game: AudioPort = {
    cue: (id: CueId, cueOptions?: CueOptions) => port.cue(id, cueOptions),
    music(track: MusicTrackId | null, musicOptions?: { readonly fadeMs?: number }) {
      // A jingle is a one-shot over the music, not the game's track.
      if (track !== null && track.startsWith('jingle/')) {
        port.music(track);
        return;
      }
      asked = track;
      music(musicOptions?.fadeMs);
    },
    alert: (kind: AlertKind) => port.alert(kind),
    // The volumes and the mode are the user's (Settings › Sound), not a game's.
    setVolume: () => {},
    setMode: () => {},
    duck: (active: boolean) => port.duck(active),
    pause: (paused: boolean) => port.pause(paused),
    // The hub tells the port about focus itself (one source: the terminal's focus reports).
    focus: () => {},
    get status(): AudioStatus {
      return port.status;
    },
    // The port is the hub's: a game session that ends must not stop the hub's sound.
    dispose: () => Promise.resolve(),
  };

  const shell: ShellAudio = {
    cue: (id) => safely('a cue', () => port.cue(id)),
    alert: (kind) => safely('an alert', () => port.alert(kind)),
    status: () => (starting || pack !== undefined ? { ...port.status, ...(starting ? { starting: true } : {}), ...(pack !== undefined ? { pack: true } : {}) } : port.status),
    onStatus(listener) {
      statusListeners.add(listener);
      return () => void statusListeners.delete(listener);
    },
  };

  return {
    port,
    shell,
    game,
    pack,
    bell() {
      // The alert's own sound is playing and the player is looking at the hub: no bell on top of it.
      // In the background the bell still goes out: it is what makes the terminal ask for attention.
      const m = port.status.mode;
      if (focused && port.status.available && (m === 'full' || m === 'sfx' || m === 'alerts')) return;
      ring();
    },
    levelUp() {
      safely('the level-up', () => {
        // With music on, the jingle; without, the short cue.
        if (port.status.mode === 'full' && port.settings().musicSource !== 'off') port.jingle('levelup');
        else port.cue('progress.levelup');
      });
    },
    dispose() {
      if (disposing !== undefined) return disposing;
      disposed = true;
      offSettings();
      offCommand();
      offNotice();
      offStatus();
      statusListeners.clear();
      // The port stops the sound at once and resolves when its worker and player are gone.
      disposing = port.dispose().catch((error: unknown) => options.log(`audio: stopping failed: ${String(error)}`));
      return disposing;
    },
  };
}

/** The package this code runs from (for the pack a checkout builds under assets/music/loops). */
function optionalRoot(): { readonly packageRoot?: string } {
  try {
    const root = packageRootOf(import.meta.dirname);
    return root !== undefined ? { packageRoot: root } : {};
  } catch {
    return {};
  }
}
