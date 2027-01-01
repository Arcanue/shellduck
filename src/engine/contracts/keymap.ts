/**
 * Keymaps: named actions, their bindings per context, and hint metadata.
 *
 * One table drives everything (report 01 §3.2, synthesis §4.2): the router resolves key and mouse
 * events to actions, the hint bar is generated from the focused context's actions, `?` help lists
 * them all, and every hint chip is a click target that fires its action. Games declare a keymap too,
 * so their controls show in the hint bar and can be remapped without the game knowing the keys.
 *
 * Conventions:
 * - Action ids are `namespace.verb`: 'nav.up', 'hub.play', 'game.pause', 'cloud-hopper.flap'.
 * - Contexts are 'global', 'hub', 'picker', 'pause', 'text', 'sidebar', 'game:<id>', …; a context's
 *   `parent` is consulted when it has no binding for an event.
 * - Never bind Alt/Option on macOS (it types characters there) and keep every action reachable by
 *   keyboard (mouse reporting can be off).
 */

import type { Rect, Size } from './geometry.js';
import type { GlyphTier } from './glyph.js';
import {
  COMMAND_MODS,
  LOCK_MODS,
  Mod,
  isSpecialKey,
  keyText,
  type DecodedEvent,
  type HeldKeys,
  type InputEvent,
  type KeyEvent,
  type KeyName,
  type MouseButton,
  type MouseInputEvent,
  type PointerState,
  type WheelDirection,
} from './input.js';

/** An action id, `namespace.verb`. */
export type ActionId = string;

/** A keymap context id. */
export type ContextId = string;

/** Which key phase fires a chord. Repeats fire 'press' chords only for actions with `repeat: true`. */
export type ChordTrigger = 'press' | 'release';

/**
 * A key binding. Three ways to match, because keyboards and encodings disagree:
 * - **key**: the logical key (`KeyEvent.key`) with exactly these modifiers (default none). For named
 *   keys, letters and digits: 'enter', 'ctrl+k', 'shift+j'.
 * - **code**: the base-layout key (`KeyEvent.code`), for game movement that must stay put on AZERTY.
 *   Modifiers are ignored unless `mods` is given, so holding Shift to sprint does not stop W.
 * - **text**: the produced text (`keyText`), for punctuation whose key differs between kitty and
 *   legacy input ('?'). Shift is ignored; Ctrl, Alt, Super, Hyper and Meta must be up. In kitty game
 *   mode the terminal sends no text, so the text is derived from the shifted key (kitty flag 4).
 */
export type KeyChord =
  | { readonly kind: 'key'; readonly key: KeyName; readonly mods?: number; readonly on?: ChordTrigger }
  | { readonly kind: 'code'; readonly code: KeyName; readonly mods?: number; readonly on?: ChordTrigger }
  | { readonly kind: 'text'; readonly text: string; readonly on?: ChordTrigger };
// A code chord without `mods` matches whatever modifiers are held, by design: Shift+W still thrusts
// while Shift sprints. So one Shift+W press fires both a 'code:w' action and a 'shift+code:w' one
// when a keymap binds both; bind the plain one with `mods: 0` to make them exclusive.

/**
 * A mouse binding. 'click' matches the clicks the router synthesizes from a down and an up on the
 * same **hit target** when the receiver registers targets (a HitRegistry), else on the same **cell**;
 * `clicks: 2` binds a double click (play from the picker, report 03 §4.2), and without `clicks` any
 * click count matches. 'wheel' matches a wheel event in `direction`. Right-click means Back
 * everywhere. Real-time games bind 'down' rather than 'click': a click only exists once the button
 * is back up.
 */
export type MouseChord =
  | {
      readonly kind: 'mouse';
      readonly button: MouseButton;
      readonly action: 'click' | 'down' | 'up';
      readonly mods?: number;
      /** 'click' only: the exact click count to match (2 = double click). */
      readonly clicks?: number;
    }
  | { readonly kind: 'wheel'; readonly direction: WheelDirection; readonly mods?: number };

/** Any binding. */
export type Chord = KeyChord | MouseChord;

/** Hint bar groups, in display order (report 03 §4.5): primary, back, navigation, context, help. */
export type HintGroup = 'primary' | 'back' | 'nav' | 'context' | 'help';

/** Display order of hint groups. */
export const HINT_GROUP_ORDER: readonly HintGroup[] = Object.freeze(['primary', 'back', 'nav', 'context', 'help']);

/** What an action is, for the hint bar, help and the command palette. */
export interface ActionSpec {
  readonly id: ActionId;
  /** Short label for the hint bar: 'Play', 'Back', 'Flap'. */
  readonly label: string;
  /** Longer text for `?` help and the command palette. */
  readonly description?: string;
  readonly group: HintGroup;
  /** Order within the group, lowest first (default 100). The hint bar drops the highest first. */
  readonly priority?: number;
  /** Fires again on key auto-repeat (lists: yes; toggles and confirms: no). */
  readonly repeat?: boolean;
  /** Shown in the hint bar (default true); false keeps it in help only. */
  readonly hint?: boolean;
  /**
   * Chip legend override, e.g. '↑↓' for a move action bound to both arrows. A plain string is used
   * at every glyph tier, so it must be ASCII; give `{ ascii, unicode }` when the nicer legend needs
   * G1 glyphs (arrows), and `ascii` is shown at glyph tier 0.
   */
  readonly chip?: ChipLegend;
}

/** A hint-chip legend: one ASCII string, or an ASCII form plus a G1+ form. */
export type ChipLegend = string | { readonly ascii: string; readonly unicode: string };

/** The legend to show at `tier` (`unicode` from glyph tier 1 up, else `ascii`). */
export function chipLegend(legend: ChipLegend, tier: GlyphTier): string {
  return typeof legend === 'string' ? legend : tier >= 1 ? legend.unicode : legend.ascii;
}

/** The chords that trigger one action. The first key chord is the one shown on the hint chip. */
export interface Binding {
  readonly action: ActionId;
  readonly chords: readonly Chord[];
}

/** The actions and bindings of one context. User remaps replace `bindings` entries by action id. */
export interface Keymap {
  readonly context: ContextId;
  readonly actions: readonly ActionSpec[];
  readonly bindings: readonly Binding[];
  /** Context consulted next when this one has no binding for an event. */
  readonly parent?: ContextId;
}

/** One chip in the hint bar: `[chip] label`, clickable. */
export interface HintChip {
  readonly action: ActionId;
  /** Key legend, e.g. 'Enter', 'Ctrl+K', '↑'. */
  readonly chip: string;
  readonly label: string;
  readonly group: HintGroup;
  readonly priority: number;
}

/** A clickable region registered while drawing (hint chips, tabs, list rows, session rows). */
export interface HitTarget {
  /** Region in root-surface cells. */
  readonly rect: Rect;
  /** Action fired on click, if any. */
  readonly action?: ActionId;
  /** Widget id, for targets that handle clicks themselves (list rows, sliders). */
  readonly id?: string;
  /** The widget shows a hover highlight while the pointer is over it (needs 1003). */
  readonly hover?: boolean;
  /** Payload passed along with the click (a list index, a session id). */
  readonly data?: unknown;
}

/** Hit regions for the current frame. Rebuilt every frame by whoever draws. */
export interface HitRegistry {
  /** Forgets all regions; call before drawing a frame. */
  begin(): void;
  /** Adds a region. Later regions are on top. */
  add(target: HitTarget): void;
  /** The topmost region containing the cell, or undefined. */
  hitTest(x: number, y: number): HitTarget | undefined;
}

// ─── Pure helpers ────────────────────────────────────────────────────────────────────────────────

const MOD_NAMES: Readonly<Record<string, number>> = {
  ctrl: Mod.Ctrl,
  control: Mod.Ctrl,
  alt: Mod.Alt,
  opt: Mod.Alt,
  option: Mod.Alt,
  shift: Mod.Shift,
  super: Mod.Super,
  cmd: Mod.Super,
  hyper: Mod.Hyper,
  meta: Mod.Meta,
};

const KEY_ALIASES: Readonly<Record<string, KeyName>> = {
  esc: 'escape',
  return: 'enter',
  del: 'delete',
  ins: 'insert',
  pgup: 'pageup',
  pgdn: 'pagedown',
  bksp: 'backspace',
  arrowup: 'up',
  arrowdown: 'down',
  arrowleft: 'left',
  arrowright: 'right',
};

/**
 * Parses a chord spec: `[mod+]…key`. Modifiers: ctrl, alt, shift, super (cmd), hyper, meta.
 * The key part is a named key ('enter', 'esc', 'pgup', 'f5', 'kp5', 'space'), a letter or digit, an upper-
 * case letter (= Shift + letter), `code:<key>` for a base-layout binding, or any other single
 * character, which becomes a text chord ('?'). Throws on an unknown name, so typos fail at load.
 */
export function parseChord(spec: string): KeyChord {
  const s = spec.trim();
  if (s === '') throw new SyntaxError('empty chord');
  // A trailing '+' is the plus key itself: 'ctrl++' or '+'.
  const parts = s.endsWith('+') ? [...s.slice(0, -1).split('+').filter((p) => p !== ''), '+'] : s.split('+');
  const keyPart = parts.pop()!;
  let mods = 0;
  for (const p of parts) {
    const m = MOD_NAMES[p.toLowerCase()];
    if (m === undefined) throw new SyntaxError(`unknown modifier "${p}" in chord "${spec}"`);
    mods |= m;
  }
  if (keyPart.toLowerCase().startsWith('code:')) {
    const code = normalizeKey(keyPart.slice(5));
    return mods ? { kind: 'code', code, mods } : { kind: 'code', code };
  }
  const chars = [...keyPart];
  if (chars.length === 1) {
    const c = chars[0]!;
    if (c === ' ') return { kind: 'key', key: 'space', ...(mods ? { mods } : {}) };
    if (/^[a-z0-9]$/.test(c)) return { kind: 'key', key: c, ...(mods ? { mods } : {}) };
    if (/^[A-Z]$/.test(c)) return { kind: 'key', key: c.toLowerCase(), mods: mods | Mod.Shift };
    // Punctuation: with Ctrl/Alt/… it must be a key chord (no text is produced); alone, match text.
    // 'shift+/' is ambiguous across layouts, so the shifted character itself must be written ('?').
    if (mods === Mod.Shift) throw new SyntaxError(`write the shifted character instead of "${spec}"`);
    return mods ? { kind: 'key', key: c, mods } : { kind: 'text', text: c };
  }
  const key = normalizeKey(keyPart);
  return mods ? { kind: 'key', key, mods } : { kind: 'key', key };
}

function normalizeKey(name: string): KeyName {
  const k = name.toLowerCase();
  const aliased = KEY_ALIASES[k] ?? k;
  if ([...aliased].length === 1 || isSpecialKey(aliased)) return aliased;
  throw new SyntaxError(`unknown key "${name}"`);
}

const KEY_LEGENDS: Readonly<Record<string, string>> = {
  escape: 'Esc',
  enter: 'Enter',
  tab: 'Tab',
  backspace: 'Bksp',
  space: 'Space',
  insert: 'Ins',
  delete: 'Del',
  pageup: 'PgUp',
  pagedown: 'PgDn',
  home: 'Home',
  end: 'End',
  kpenter: 'Num Enter',
  kpadd: 'Num +',
  kpsubtract: 'Num -',
  kpmultiply: 'Num *',
  kpdivide: 'Num /',
  kpdecimal: 'Num .',
  kpequal: 'Num =',
  mediaplaypause: 'Play/Pause',
  volumeup: 'Vol+',
  volumedown: 'Vol-',
  mute: 'Mute',
};

const ARROWS: Readonly<Record<string, readonly [string, string]>> = {
  up: ['↑', 'Up'],
  down: ['↓', 'Down'],
  left: ['←', 'Left'],
  right: ['→', 'Right'],
};

function keyLegend(key: KeyName, tier: GlyphTier): string {
  const arrow = ARROWS[key];
  if (arrow) return tier >= 1 ? arrow[0] : arrow[1];
  const legend = KEY_LEGENDS[key];
  if (legend) return legend;
  if (/^f\d+$/.test(key)) return key.toUpperCase();
  if (/^kp\d$/.test(key)) return `Num ${key.slice(2)}`;
  if (key.startsWith('kp')) return `Num ${keyLegend(key.slice(2), tier)}`;
  return [...key].length === 1 ? key.toUpperCase() : key[0]!.toUpperCase() + key.slice(1);
}

/**
 * The legend for a chip: 'Ctrl+K', 'Shift+J', 'Esc', '↑' (or 'Up' at glyph tier 0), '?'.
 * Plain letters show upper-case ('[F] Favorite'), so Shift is always spelled out.
 */
export function formatChord(chord: Chord, tier: GlyphTier = 1): string {
  switch (chord.kind) {
    case 'text':
      return chord.text === ' ' ? 'Space' : chord.text;
    case 'key':
    case 'code':
      return modPrefix(chord.mods ?? 0) + keyLegend(chord.kind === 'key' ? chord.key : chord.code, tier);
    case 'mouse': {
      const what = chord.action === 'click' ? (chord.clicks === 2 ? 'Double-Click' : chord.clicks === 3 ? 'Triple-Click' : 'Click') : chord.action === 'down' ? 'Press' : 'Release';
      const button = chord.button === 'left' || chord.button === 'none' ? '' : `${chord.button[0]!.toUpperCase()}${chord.button.slice(1)}-`;
      return modPrefix(chord.mods ?? 0) + button + what;
    }
    case 'wheel':
      return `${modPrefix(chord.mods ?? 0)}Wheel ${chord.direction}`;
  }
}

function modPrefix(mods: number): string {
  let s = '';
  if (mods & Mod.Ctrl) s += 'Ctrl+';
  if (mods & Mod.Alt) s += 'Alt+';
  if (mods & Mod.Shift) s += 'Shift+';
  if (mods & Mod.Super) s += 'Super+';
  if (mods & Mod.Hyper) s += 'Hyper+';
  if (mods & Mod.Meta) s += 'Meta+';
  return s;
}

/**
 * True when a key event triggers the chord. Pass `allowRepeat` for actions with `repeat: true`.
 * Lock keys never matter; see KeyChord for the per-kind modifier rules.
 */
export function chordMatchesKey(chord: Chord, ev: KeyEvent, allowRepeat = false): boolean {
  const trigger = chord.kind === 'key' || chord.kind === 'code' || chord.kind === 'text' ? (chord.on ?? 'press') : undefined;
  if (trigger === undefined) return false;
  if (trigger === 'press' ? !(ev.action === 'press' || (allowRepeat && ev.action === 'repeat')) : ev.action !== 'release') return false;
  const mods = ev.mods & ~LOCK_MODS;
  switch (chord.kind) {
    case 'key':
      return ev.key === chord.key && mods === (chord.mods ?? 0);
    case 'code':
      return ev.code === chord.code && (chord.mods === undefined || mods === chord.mods);
    case 'text':
      return (mods & COMMAND_MODS) === 0 && keyText(ev) === chord.text;
    default:
      return false;
  }
}

/**
 * True when a mouse event triggers a 'down', 'up', 'click' or 'wheel' chord. Click chords match only
 * the router's synthesized 'click' events (never a bare 'up'), and a chord with `clicks` matches only
 * that click count.
 */
export function chordMatchesMouse(chord: Chord, ev: MouseInputEvent): boolean {
  const mods = ev.mods & ~LOCK_MODS;
  if (chord.kind === 'wheel') return ev.action === 'wheel' && ev.wheel === chord.direction && mods === (chord.mods ?? 0);
  if (chord.kind !== 'mouse') return false;
  if (ev.action !== chord.action || ev.button !== chord.button || mods !== (chord.mods ?? 0)) return false;
  return chord.action !== 'click' || chord.clicks === undefined || chord.clicks === (ev.clicks ?? 1);
}

/** Options for `hintsFor`. */
export interface HintOptions {
  /** Glyph tier for legends (arrows need G1). */
  readonly tier: GlyphTier;
  /** Whether an action works on the focused element right now; unavailable ones are hidden. */
  readonly available?: (action: ActionId) => boolean;
}

/**
 * The hint chips for a focus chain, innermost keymap first (an inner context's action shadows an
 * outer one with the same id). Hidden and unavailable actions are left out (report 03 §4.5: hide,
 * don't grey out). Sorted by group, then priority, then label; the hint bar drops from the end.
 */
export function hintsFor(keymaps: readonly Keymap[], options: HintOptions): HintChip[] {
  const seen = new Set<ActionId>();
  const chips: HintChip[] = [];
  for (const map of keymaps) {
    for (const spec of map.actions) {
      if (seen.has(spec.id)) continue;
      seen.add(spec.id);
      if (spec.hint === false || (options.available && !options.available(spec.id))) continue;
      const binding = map.bindings.find((b) => b.action === spec.id);
      const shown = binding?.chords.find((c) => c.kind === 'key' || c.kind === 'code' || c.kind === 'text') ?? binding?.chords[0];
      const chip = spec.chip !== undefined ? chipLegend(spec.chip, options.tier) : shown ? formatChord(shown, options.tier) : undefined;
      if (chip === undefined) continue;
      chips.push({ action: spec.id, chip, label: spec.label, group: spec.group, priority: spec.priority ?? 100 });
    }
  }
  const order = (g: HintGroup): number => HINT_GROUP_ORDER.indexOf(g);
  return chips.sort((a, b) => order(a.group) - order(b.group) || a.priority - b.priority || a.label.localeCompare(b.label));
}

// ─── Action state ────────────────────────────────────────────────────────────────────────────────

/**
 * Action-level input state: what games and widgets ask instead of looking at keys. Bindings come
 * from the keymap after user remaps, so a remapped key changes nothing in the game.
 */
export interface ActionState {
  /**
   * True while any chord bound to `action` is down: a key chord whose key, or code chord whose base-
   * layout key, is held (real on Tier A, inferred on Tier B), or a mouse chord whose button is held.
   */
  isHeld(action: ActionId): boolean;
  /**
   * True when `action` fired since the previous fixed step (a press or allowed repeat, a click, a
   * wheel notch). `sample()` needs this: a tap that starts and ends between two steps is invisible to
   * `isHeld`, and fighters and lockstep games produce all of their input in `sample()`.
   */
  pressed(action: ActionId): boolean;
  /** True when a release chord for `action` fired, or a held chord for it was let go, since the previous step. */
  released(action: ActionId): boolean;
}

/**
 * Resolves events to actions for one focus chain and keeps the action, held-key and pointer state a
 * receiver (the running game, or a focused widget) reads. Implemented in `src/engine/input`
 * (`createActionTracker`); the game host builds `InputCtx` from it. One tracker per receiver, so a
 * game's held state is never polluted by keys pressed while the pause menu had focus.
 */
export interface ActionTracker extends ActionState {
  /** The keymaps consulted, innermost first, with user remaps applied. */
  readonly chain: readonly Keymap[];
  /** Held keys behind `isHeld`. */
  readonly held: HeldKeys;
  /** The pointer relative to the receiver's view. */
  readonly pointer: PointerState;
  /**
   * Feeds one event (mouse coordinates already relative to the receiver's view) and returns the
   * actions it fired, innermost keymap first, each at most once. Repeats fire only actions with
   * `repeat: true`. Focus, resize and visibility events fire nothing.
   */
  feed(ev: InputEvent): readonly ActionId[];
  /**
   * Ends a fixed step: clears the `pressed`/`released` latches and the pointer's per-step motion and
   * wheel sums. The host calls it right after it sampled the step's input.
   */
  endStep(): void;
  /** Releases every key and button (focus lost, pause, session jump); fires `released` for held actions. */
  releaseAll(now: number): void;
  /**
   * The receiver's view size, so `pointer.inside` can be computed (undefined: inside means x, y ≥ 0).
   * The game host calls it whenever the viewport changes.
   */
  setView(size: Size | undefined): void;
}

// ─── Routing ─────────────────────────────────────────────────────────────────────────────────────

/** Something that receives input: a game view or a focused widget (hub chrome, Phase 1). */
export interface InputReceiver {
  /** Where the receiver draws, in root-surface cells. Mouse events are made relative to its origin. */
  readonly viewport: Rect;
  /** The receiver's action tracker, fed every event first. */
  readonly tracker?: ActionTracker;
  /** Every event after the tracker saw it, with the actions it fired. */
  onInput?(ev: InputEvent, actions: readonly ActionId[]): void;
}

/**
 * The input router (implemented in `src/engine/input`, `createInputRouter`): the one place decoded
 * events go after the decoder when several receivers share the screen (the hub). Replies go to a
 * reply sink, focus/visibility/resize to a system sink and the receiver, clicks are synthesized
 * (MouseChord) with hit targets consulted first, and switching receivers releases the old one's
 * holds. `sudocade play` has a single receiver (the game host) and feeds it the session's events
 * directly; the hub puts this router in front of the same game host.
 */
export interface InputRouter {
  /** Routes a batch of decoded events, in order. */
  dispatch(events: readonly DecodedEvent[]): void;
  /** The current receiver. */
  readonly receiver: InputReceiver | undefined;
  /** Changes the receiver; the old one's holds are released at `now`. */
  setReceiver(receiver: InputReceiver | undefined, now: number): void;
  /**
   * Advances hold inference for the receiver (Tier B releases, the Tier A stale-release net) and
   * returns the actions the synthesized releases fired.
   */
  tick(now: number): readonly ActionId[];
  /** Updates the cell size used for pixel coordinates (1016 switched on or off, font zoom). */
  setCellPx(cellPx: Size | undefined): void;
}
