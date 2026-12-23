/**
 * Fakes for the game host's seams: display, input source, action tracker, audio, plus a theme and
 * event builders. They follow the contracts closely enough to test the host's behaviour, not more.
 */

import type {
  ActionId,
  ActionTracker,
  AudioPort,
  AudioStatus,
  CueId,
  CueOptions,
  DecodedEvent,
  FrameStats,
  HeldKeys,
  InputCaps,
  InputEvent,
  KeyEvent,
  KeyName,
  Keymap,
  MouseButton,
  MouseInputEvent,
  MusicTrackId,
  PointerState,
  Size,
  Surface,
  ThemeTokens,
} from '../../contracts/index.js';
import { chordMatchesKey, chordMatchesMouse, rgb } from '../../contracts/index.js';
import type { GameDisplay, InputSource } from '../display.js';

// ─── Theme ───────────────────────────────────────────────────────────────────────────────────────

const c = (n: number): number => rgb((n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);

/** A complete set of theme tokens with distinct colours, for tests. */
export const TEST_THEME: ThemeTokens = Object.freeze<ThemeTokens>({
  surface: { base: c(0x101010), raised: c(0x181818), sunken: c(0x080808), overlay: c(0x202020), sidebar: c(0x141414), scrim: c(0x000000) },
  text: { primary: c(0xf0f0f0), secondary: c(0xc0c0c0), muted: c(0x808080), disabled: c(0x505050), onAccent: c(0x000001), link: c(0x3080f0) },
  accent: { primary: c(0xf5c518), secondary: c(0x20b2aa) },
  brand: { duckYellow: c(0xf5c518), pondTeal: c(0x20b2aa), beak: c(0xff8c00) },
  status: { success: c(0x00c000), danger: c(0xe00000), warning: c(0xe0a000), info: c(0x00a0e0) },
  session: { needsYou: c(0xff4040), working: c(0x40a0ff), done: c(0x40ff40), idle: c(0x606060), error: c(0xff0000) },
  focus: { ring: c(0xffff00), selectionBg: c(0x303080), selectionFg: c(0xffffff), hoverBg: c(0x282828) },
  border: { subtle: c(0x303030), normal: c(0x505050), strong: c(0x909090) },
  chip: { keyBg: c(0xd0d0d0), keyFg: c(0x000002), label: c(0xa0a0a0) },
  players: [c(0xf5c518), c(0x20b2aa), c(0xe04080), c(0x80e040)],
});

/** Input caps of a Tier A terminal. */
export const TIER_A_INPUT: InputCaps = Object.freeze({ releaseEvents: true, mouse: true, mouseMotion: true, mousePixels: false, baseLayoutKeys: true });

// ─── Display ─────────────────────────────────────────────────────────────────────────────────────

/** A display over a test surface that records every presented frame as text. */
export interface FakeDisplay extends GameDisplay {
  /** Settable: true makes the session skip frames. */
  backpressure: boolean;
  /** Settable: the stats the next presents return (merged over the defaults). */
  stats: Partial<FrameStats>;
  /** Text of the root at every present. */
  readonly frames: string[];
  readonly presents: number;
  /** The last presented frame's text. */
  readonly last: string;
  /** Swaps the surface (a resize that reallocates the root). */
  setSurface(surface: Surface): void;
}

/** A display presenting `surface`. Set `returnStats: false` to model an embedder that coalesces. */
export function fakeDisplay(surface: Surface, options: { readonly returnStats?: boolean } = {}): FakeDisplay {
  let current = surface;
  let frameId = 0;
  const frames: string[] = [];
  const display: FakeDisplay = {
    backpressure: false,
    stats: {},
    frames,
    get presents() {
      return frames.length;
    },
    get last() {
      return frames.at(-1) ?? '';
    },
    surface: () => current,
    present() {
      frames.push(current.toText());
      if (options.returnStats === false) return undefined;
      return { frameId: ++frameId, bytes: 1000, cellsChanged: 10, encodeMs: 0.1, fullRepaint: false, skipped: false, fenced: true, ...display.stats };
    },
    setSurface(next) {
      current = next;
    },
  };
  return display;
}

// ─── Input source ────────────────────────────────────────────────────────────────────────────────

/** An input source tests push events into. */
export interface FakeInput extends InputSource {
  emit(event: DecodedEvent): void;
  readonly listeners: number;
}

export function fakeInput(): FakeInput {
  const listeners = new Set<(event: DecodedEvent) => void>();
  return {
    onEvent(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit(event) {
      for (const l of [...listeners]) l(event);
    },
    get listeners() {
      return listeners.size;
    },
  };
}

// ─── Events ──────────────────────────────────────────────────────────────────────────────────────

/** A kitty-style key event (code = key unless given). */
export function key(name: KeyName, options: { readonly action?: KeyEvent['action']; readonly mods?: number; readonly code?: KeyName; readonly time?: number } = {}): KeyEvent {
  return { type: 'key', action: options.action ?? 'press', key: name, code: options.code ?? name, mods: options.mods ?? 0, source: 'kitty', time: options.time ?? 0 };
}

/** A mouse event at root cell (x, y). */
export function mouse(action: MouseInputEvent['action'], x: number, y: number, options: { readonly button?: MouseButton; readonly px?: number; readonly py?: number; readonly clicks?: number } = {}): MouseInputEvent {
  return {
    type: 'mouse',
    action,
    button: options.button ?? (action === 'move' ? 'none' : 'left'),
    x,
    y,
    dx: 0,
    dy: 0,
    mods: 0,
    time: 0,
    ...(options.px !== undefined ? { px: options.px } : {}),
    ...(options.py !== undefined ? { py: options.py } : {}),
    ...(options.clicks !== undefined ? { clicks: options.clicks } : {}),
  };
}

// ─── Action tracker ──────────────────────────────────────────────────────────────────────────────

/** A minimal ActionTracker over key, code and mouse chords, plus call counters. */
export interface FakeTracker extends ActionTracker {
  readonly fed: InputEvent[];
  readonly endSteps: number;
  readonly releaseAlls: number;
  /** Every view size the host set, in order. */
  readonly views: (Size | undefined)[];
}

const EMPTY_POINTER: PointerState = Object.freeze({ known: false, x: 0, y: 0, inside: false, buttons: new Set<MouseButton>(), moveX: 0, moveY: 0, wheelX: 0, wheelY: 0 });

export function fakeTracker(chain: readonly Keymap[]): FakeTracker {
  const down = new Map<KeyName, number>();
  const downKeys = new Set<KeyName>();
  const buttons = new Set<MouseButton>();
  const pressedLatch = new Set<ActionId>();
  const releasedLatch = new Set<ActionId>();
  const fed: InputEvent[] = [];
  let endSteps = 0;
  let releaseAlls = 0;

  const repeatable = (action: ActionId): boolean => chain.some((m) => m.actions.some((a) => a.id === action && a.repeat === true));
  const bindings = chain.flatMap((m) => m.bindings);

  const actionsHeldBy = (code: KeyName, keyName: KeyName): ActionId[] =>
    bindings.filter((b) => b.chords.some((ch) => (ch.kind === 'code' && ch.code === code) || (ch.kind === 'key' && ch.key === keyName))).map((b) => b.action);

  const held: HeldKeys = {
    isHeld: (code) => down.has(code),
    heldMs: (code, now) => (down.has(code) ? now - down.get(code)! : 0),
    held: () => [...down.keys()],
    inferred: false,
  };

  const views: (Size | undefined)[] = [];
  const tracker: FakeTracker = {
    chain,
    held,
    pointer: EMPTY_POINTER,
    fed,
    views,
    setView(size) {
      views.push(size);
    },
    get endSteps() {
      return endSteps;
    },
    get releaseAlls() {
      return releaseAlls;
    },
    feed(ev) {
      fed.push(ev);
      const fired: ActionId[] = [];
      if (ev.type === 'key') {
        if (ev.action === 'release') {
          down.delete(ev.code);
          downKeys.delete(ev.key);
          for (const a of actionsHeldBy(ev.code, ev.key)) releasedLatch.add(a);
        } else if (ev.action === 'press') {
          down.set(ev.code, ev.time);
          downKeys.add(ev.key);
        }
        for (const b of bindings) {
          if (!fired.includes(b.action) && b.chords.some((ch) => chordMatchesKey(ch, ev, repeatable(b.action)))) fired.push(b.action);
        }
      } else if (ev.type === 'mouse') {
        if (ev.action === 'down') buttons.add(ev.button);
        if (ev.action === 'up') buttons.delete(ev.button);
        for (const b of bindings) if (!fired.includes(b.action) && b.chords.some((ch) => chordMatchesMouse(ch, ev))) fired.push(b.action);
      }
      for (const a of fired) pressedLatch.add(a);
      return fired;
    },
    isHeld(action) {
      return bindings.some(
        (b) =>
          b.action === action &&
          b.chords.some((ch) => (ch.kind === 'code' && down.has(ch.code)) || (ch.kind === 'key' && downKeys.has(ch.key)) || (ch.kind === 'mouse' && buttons.has(ch.button))),
      );
    },
    pressed: (action) => pressedLatch.has(action),
    released: (action) => releasedLatch.has(action),
    endStep() {
      endSteps++;
      pressedLatch.clear();
      releasedLatch.clear();
    },
    releaseAll() {
      releaseAlls++;
      for (const [code] of down) for (const a of actionsHeldBy(code, code)) releasedLatch.add(a);
      down.clear();
      downKeys.clear();
      buttons.clear();
    },
  };
  return tracker;
}

// ─── Audio ───────────────────────────────────────────────────────────────────────────────────────

/** An AudioPort that records calls. */
export interface RecordingAudio extends AudioPort {
  readonly cues: { readonly id: CueId; readonly options?: CueOptions }[];
  readonly tracks: (MusicTrackId | null)[];
  readonly pauses: boolean[];
  readonly focuses: boolean[];
}

export function recordingAudio(): RecordingAudio {
  const status: AudioStatus = { available: true, backend: 'test', mode: 'full' };
  const cues: { id: CueId; options?: CueOptions }[] = [];
  const tracks: (MusicTrackId | null)[] = [];
  const pauses: boolean[] = [];
  const focuses: boolean[] = [];
  return {
    cues,
    tracks,
    pauses,
    focuses,
    cue: (id, options) => cues.push(options === undefined ? { id } : { id, options }),
    music: (track) => tracks.push(track),
    alert: () => {},
    setVolume: () => {},
    setMode: () => {},
    duck: () => {},
    pause: (p) => pauses.push(p),
    focus: (f) => focuses.push(f),
    status,
    dispose: async () => {},
  };
}
