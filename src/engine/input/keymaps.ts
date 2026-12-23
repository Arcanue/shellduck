/**
 * Keymap resolution: from a focus context to the chain of keymaps that apply, from events to the
 * actions they fire, and from keymaps to hint chips and help entries.
 *
 * Rules (contracts/keymap.ts):
 * - A context's `parent` is consulted when it has no binding for an event, so a chain is the context
 *   followed by its ancestors, innermost first.
 * - An inner keymap that binds an action owns it: outer bindings of the same action id are ignored
 *   (that is how a game or a user remap replaces a default without the default still firing).
 * - The first keymap in the chain with a matching binding wins, and every matching binding in that
 *   keymap fires (a code chord and a key chord may both match one key).
 */

import {
  HINT_GROUP_ORDER,
  LOCK_MODS,
  Mod,
  chordMatchesKey,
  chordMatchesMouse,
  formatChord,
  hintsFor,
  parseChord,
  type ActionId,
  type ActionSpec,
  type Binding,
  type Chord,
  type ContextId,
  type GlyphTier,
  type HintChip,
  type HintGroup,
  type HintOptions,
  type KeyEvent,
  type Keymap,
  type MouseButton,
  type MouseInputEvent,
  type Registry,
} from '../contracts/index.js';
import { createRegistry } from '../util/index.js';

// ─── Chains and remaps ───────────────────────────────────────────────────────────────────────────

/** User remaps from Settings: the chords that replace an action's bindings, by action id. */
export type KeymapRemaps = Readonly<Record<ActionId, readonly Chord[]>>;

/** A keymap with `remaps` applied: bindings of remapped actions it declares or binds are replaced. */
export function applyRemaps(map: Keymap, remaps: KeymapRemaps): Keymap {
  const ids = Object.keys(remaps);
  if (ids.length === 0) return map;
  const owned = new Set<ActionId>([...map.actions.map((a) => a.id), ...map.bindings.map((b) => b.action)]);
  const touched = ids.filter((id) => owned.has(id));
  if (touched.length === 0) return map;
  const bindings: Binding[] = map.bindings.filter((b) => remaps[b.action] === undefined);
  for (const id of touched) bindings.push({ action: id, chords: remaps[id]! });
  return { ...map, bindings };
}

/**
 * The chain for `context`: the context's keymap, then its parent's, and so on, innermost first,
 * with `remaps` applied. Stops at a missing context or a cycle (`validateChain` reports both).
 */
export function keymapChain(lookup: (context: ContextId) => Keymap | undefined, context: ContextId, remaps: KeymapRemaps = {}): Keymap[] {
  const chain: Keymap[] = [];
  const seen = new Set<ContextId>();
  let id: ContextId | undefined = context;
  while (id !== undefined && !seen.has(id)) {
    seen.add(id);
    const map = lookup(id);
    if (!map) break;
    chain.push(applyRemaps(map, remaps));
    id = map.parent;
  }
  return chain;
}

/** Keymaps by context, pluggable like everything else (games register theirs as `game:<id>`). */
export interface KeymapSet {
  readonly registry: Registry<Keymap>;
  /** The chain for a context (see `keymapChain`). */
  chain(context: ContextId, remaps?: KeymapRemaps): Keymap[];
}

/** A keymap set holding `maps` (DEFAULT_KEYMAPS when omitted). */
export function createKeymapSet(maps: readonly Keymap[] = DEFAULT_KEYMAPS): KeymapSet {
  const registry = createRegistry<Keymap>('keymap', (m) => m.context);
  for (const m of maps) registry.register(m);
  return {
    registry,
    chain: (context, remaps) => keymapChain((id) => registry.get(id), context, remaps),
  };
}

/**
 * Parses remaps stored as chord specs (`{ 'nav.up': ['w', 'up'] }`). Bad specs are reported and
 * left out, so one typo in a settings file does not unbind everything else.
 */
export function parseRemaps(spec: Readonly<Record<ActionId, readonly string[]>>): { remaps: KeymapRemaps; errors: string[] } {
  const remaps: Record<ActionId, Chord[]> = {};
  const errors: string[] = [];
  for (const [action, specs] of Object.entries(spec)) {
    const chords: Chord[] = [];
    for (const s of specs) {
      try {
        chords.push(parseChord(s));
      } catch (e) {
        errors.push(`${action}: ${(e as Error).message}`);
      }
    }
    if (chords.length > 0 || specs.length === 0) remaps[action] = chords;
  }
  return { remaps, errors };
}

// ─── Compiled chains and resolution ──────────────────────────────────────────────────────────────

/** One binding entry after shadowing. */
export interface CompiledEntry {
  readonly action: ActionId;
  readonly chord: Chord;
  /** The action fires on key auto-repeat (`ActionSpec.repeat`). */
  readonly repeat: boolean;
}

/** A chain prepared for resolving events. Build once per chain, not per event. */
export interface CompiledChain {
  /** Entries per keymap, innermost first, with shadowed actions removed. */
  readonly layers: readonly (readonly CompiledEntry[])[];
  /** Every action's spec (innermost declaration wins). */
  readonly specs: ReadonlyMap<ActionId, ActionSpec>;
}

/** Prepares a chain: applies shadowing (an inner binding of an action hides outer ones). */
export function compileChain(chain: readonly Keymap[]): CompiledChain {
  const specs = new Map<ActionId, ActionSpec>();
  for (const map of chain) for (const spec of map.actions) if (!specs.has(spec.id)) specs.set(spec.id, spec);
  const claimed = new Set<ActionId>();
  const layers: CompiledEntry[][] = [];
  for (const map of chain) {
    const entries: CompiledEntry[] = [];
    const mine = new Set<ActionId>();
    for (const binding of map.bindings) {
      if (claimed.has(binding.action)) continue;
      mine.add(binding.action);
      const repeat = specs.get(binding.action)?.repeat === true;
      for (const chord of binding.chords) entries.push({ action: binding.action, chord, repeat });
    }
    for (const id of mine) claimed.add(id);
    layers.push(entries);
  }
  return { layers, specs };
}

/** An action an event fired, and whether it fired through a release chord. */
export interface FiredAction {
  readonly action: ActionId;
  /** True for `on: 'release'` key chords and mouse 'up' chords. */
  readonly release: boolean;
}

/** The actions a key event fires (first matching layer wins; each action at most once). */
export function resolveKey(compiled: CompiledChain, ev: KeyEvent): FiredAction[] {
  for (const layer of compiled.layers) {
    const fired = collect(layer, (e) => chordMatchesKey(e.chord, ev, e.repeat), (e) => (e.chord.kind === 'key' || e.chord.kind === 'code' || e.chord.kind === 'text') && e.chord.on === 'release');
    if (fired.length > 0) return fired;
  }
  return [];
}

/** The actions a mouse event fires ('down', 'up', 'click' and 'wheel' chords). */
export function resolveMouse(compiled: CompiledChain, ev: MouseInputEvent): FiredAction[] {
  for (const layer of compiled.layers) {
    const fired = collect(layer, (e) => chordMatchesMouse(e.chord, ev), (e) => e.chord.kind === 'mouse' && e.chord.action === 'up');
    if (fired.length > 0) return fired;
  }
  return [];
}

/**
 * The actions a mouse button holds while it is down: those with any mouse chord on that button and
 * modifiers (ActionState.isHeld: "a mouse chord whose button is held"), first matching layer only.
 */
export function mouseHoldActions(compiled: CompiledChain, button: MouseButton, mods: number): ActionId[] {
  const m = mods & ~LOCK_MODS;
  for (const layer of compiled.layers) {
    const ids = new Set<ActionId>();
    for (const e of layer) if (e.chord.kind === 'mouse' && e.chord.button === button && (e.chord.mods ?? 0) === m) ids.add(e.action);
    if (ids.size > 0) return [...ids];
  }
  return [];
}

function collect(layer: readonly CompiledEntry[], matches: (e: CompiledEntry) => boolean, isRelease: (e: CompiledEntry) => boolean): FiredAction[] {
  const fired: FiredAction[] = [];
  const seen = new Set<ActionId>();
  for (const e of layer) {
    if (seen.has(e.action) || !matches(e)) continue;
    seen.add(e.action);
    fired.push({ action: e.action, release: isRelease(e) });
  }
  return fired;
}

// ─── Validation ──────────────────────────────────────────────────────────────────────────────────

/** A stable identity for a chord, so two equal chords compare equal. */
export function chordIdentity(chord: Chord): string {
  switch (chord.kind) {
    case 'key':
      return `key:${chord.key}:${chord.mods ?? 0}:${chord.on ?? 'press'}`;
    case 'code':
      return `code:${chord.code}:${chord.mods ?? '*'}:${chord.on ?? 'press'}`;
    case 'text':
      return `text:${chord.text}:${chord.on ?? 'press'}`;
    case 'mouse':
      return `mouse:${chord.button}:${chord.action}:${chord.mods ?? 0}:${chord.clicks ?? '*'}`;
    case 'wheel':
      return `wheel:${chord.direction}:${chord.mods ?? 0}`;
  }
}

/**
 * Problems in one keymap: duplicate action ids, bindings with no chords, and the same chord bound to
 * two actions (the second would fire too, which is never what anyone meant). Bindings of actions
 * declared elsewhere in the chain are allowed ('text' binds 'app.quit').
 */
export function validateKeymap(map: Keymap): string[] {
  const problems: string[] = [];
  const ids = new Set<ActionId>();
  for (const spec of map.actions) {
    if (ids.has(spec.id)) problems.push(`${map.context}: action "${spec.id}" is declared twice`);
    ids.add(spec.id);
  }
  const owner = new Map<string, ActionId>();
  for (const binding of map.bindings) {
    if (binding.chords.length === 0) problems.push(`${map.context}: "${binding.action}" has a binding with no chords`);
    for (const chord of binding.chords) {
      const id = chordIdentity(chord);
      const other = owner.get(id);
      if (other !== undefined && other !== binding.action) problems.push(`${map.context}: ${formatChord(chord, 0)} is bound to both "${other}" and "${binding.action}"`);
      owner.set(id, binding.action);
    }
  }
  return problems;
}

/** Problems in a whole set: each keymap's, plus missing parents, parent cycles and undeclared actions. */
export function validateKeymaps(maps: readonly Keymap[]): string[] {
  const byContext = new Map(maps.map((m) => [m.context, m] as const));
  const problems = maps.flatMap(validateKeymap);
  for (const map of maps) {
    if (map.parent !== undefined && !byContext.has(map.parent)) problems.push(`${map.context}: parent "${map.parent}" does not exist`);
    const chain = keymapChain((id) => byContext.get(id), map.context);
    const last = chain[chain.length - 1];
    if (last?.parent !== undefined && byContext.has(last.parent)) problems.push(`${map.context}: parent chain has a cycle`);
    const declared = new Set(chain.flatMap((m) => m.actions.map((a) => a.id)));
    for (const b of map.bindings) if (!declared.has(b.action)) problems.push(`${map.context}: "${b.action}" is bound but declared nowhere in its chain`);
  }
  return problems;
}

// ─── Hints and help ──────────────────────────────────────────────────────────────────────────────

/**
 * The chords of each action that can actually fire: a chord is dead when an inner layer binds the
 * same chord to another action (the inner layer wins, so the outer one never sees it). In the
 * picker, Enter plays, so nav's "Select" on Enter must not be offered.
 */
export function liveChords(compiled: CompiledChain): Map<ActionId, Chord[]> {
  const live = new Map<ActionId, Chord[]>();
  const inner = new Set<string>();
  for (const layer of compiled.layers) {
    const here: string[] = [];
    for (const e of layer) {
      const id = chordIdentity(e.chord);
      here.push(id);
      if (inner.has(id)) continue;
      live.set(e.action, [...(live.get(e.action) ?? []), e.chord]);
    }
    for (const id of here) inner.add(id);
  }
  return live;
}

/**
 * Hint chips for a context of a keymap set: `hintsFor` over its chain, leaving out actions whose
 * every chord is shadowed by an inner layer, since pressing their key would do something else.
 */
export function hintsForContext(set: KeymapSet, context: ContextId, options: HintOptions, remaps?: KeymapRemaps): HintChip[] {
  const chain = set.chain(context, remaps);
  const live = liveChords(compileChain(chain));
  return hintsFor(chain, { ...options, available: (action) => live.has(action) && (options.available?.(action) ?? true) });
}

/** Width in cells of a chip as the hint bar draws it: `[chip] label`. */
export function chipWidth(chip: Pick<HintChip, 'chip' | 'label'>): number {
  return [...chip.chip].length + 3 + [...chip.label].length;
}

/**
 * The chips that fit in `width` cells with `gap` cells between them. Chips are dropped highest
 * `priority` value first (the least important), ties from the end, and the rest keep their order.
 * Legends and labels are assumed one cell per code point, which holds for the G0–G1 glyphs keymaps use.
 */
export function fitHints(chips: readonly HintChip[], width: number, gap = 2): HintChip[] {
  const kept = [...chips];
  const total = (): number => kept.reduce((sum, c, i) => sum + chipWidth(c) + (i > 0 ? gap : 0), 0);
  while (kept.length > 0 && total() > width) {
    let drop = kept.length - 1;
    for (let i = kept.length - 1; i >= 0; i--) if (kept[i]!.priority > kept[drop]!.priority) drop = i;
    kept.splice(drop, 1);
  }
  return kept;
}

/** One row of the `?` help overlay. */
export interface HelpEntry {
  readonly action: ActionId;
  readonly label: string;
  readonly description?: string;
  readonly group: HintGroup;
  /** Every key and mouse legend bound to the action, keys first. */
  readonly keys: readonly string[];
}

/**
 * A chord's legend in the help sheet: like `formatChord`, except that a letter shows in the case it
 * is typed (`j`, `f`, `q`; `J` for Shift+J), so `j Move` never reads like `J Jump` beside it.
 */
export function helpLegend(chord: Chord, tier: GlyphTier = 1): string {
  if (chord.kind === 'key' && /^[a-z]$/.test(chord.key)) {
    const mods = (chord.mods ?? 0) & ~LOCK_MODS;
    if (mods === 0) return chord.key;
    if (mods === Mod.Shift) return chord.key.toUpperCase();
  }
  return formatChord(chord, tier);
}

/**
 * Everything the chain can do, for the help overlay and the command palette: all actions (hidden
 * hints included), each with all its live legends (see `liveChords`, `helpLegend`), ordered like the
 * hint bar.
 */
export function helpEntries(chain: readonly Keymap[], tier: GlyphTier = 1): HelpEntry[] {
  const compiled = compileChain(chain);
  const chordsOf = liveChords(compiled);
  const entries: HelpEntry[] = [];
  for (const spec of compiled.specs.values()) {
    const chords = chordsOf.get(spec.id) ?? [];
    const isKey = (c: Chord): boolean => c.kind === 'key' || c.kind === 'code' || c.kind === 'text';
    const keys = [...new Set([...chords.filter(isKey), ...chords.filter((c) => !isKey(c))].map((c) => helpLegend(c, tier)))];
    if (keys.length === 0) continue;
    entries.push({ action: spec.id, label: spec.label, ...(spec.description !== undefined ? { description: spec.description } : {}), group: spec.group, keys });
  }
  const order = (g: HintGroup): number => HINT_GROUP_ORDER.indexOf(g);
  const priority = (id: ActionId): number => compiled.specs.get(id)?.priority ?? 100;
  return entries.sort((a, b) => order(a.group) - order(b.group) || priority(a.action) - priority(b.action) || a.label.localeCompare(b.label));
}

// ─── Defaults ────────────────────────────────────────────────────────────────────────────────────

/** An action with its default bindings, for `defineKeymap`. */
export interface ActionDef extends ActionSpec {
  /** Chord specs (`parseChord` syntax): 'enter', 'ctrl+c', '?', 'code:w'. The first is the chip. */
  readonly keys?: readonly string[];
  /** Extra chords that have no spec syntax (mouse, wheel, release triggers). */
  readonly chords?: readonly Chord[];
}

/**
 * Builds a keymap from action definitions with their default keys. Throws on a bad chord spec, so a
 * typo in a default keymap fails at load (and in tests), not silently at play time.
 */
export function defineKeymap(def: { readonly context: ContextId; readonly parent?: ContextId; readonly actions: readonly ActionDef[] }): Keymap {
  const actions: ActionSpec[] = [];
  const bindings: Binding[] = [];
  for (const { keys, chords, ...spec } of def.actions) {
    actions.push(spec);
    const all = [...(keys ?? []).map((k) => parseChord(k)), ...(chords ?? [])];
    if (all.length > 0) bindings.push({ action: spec.id, chords: all });
  }
  return { context: def.context, actions, bindings, ...(def.parent !== undefined ? { parent: def.parent } : {}) };
}

/**
 * Global: always reachable from every context except text fields. Ctrl+C always arrives as key 'c'
 * with Ctrl (raw mode, kitty `CSI 99;5u`), never as SIGINT, so quitting is an action like any other.
 */
const GLOBAL = defineKeymap({
  context: 'global',
  actions: [
    { id: 'app.quit', label: 'Quit', description: 'Quit (asks first while a game is running)', group: 'back', priority: 900, hint: false, keys: ['ctrl+c'] },
    { id: 'app.help', label: 'Help', description: 'Show every key for this screen', group: 'help', priority: 900, keys: ['?', 'f1'] },
  ],
});

/** List and grid navigation (synthesis §4.2): arrows, vi keys, paging, confirm and back. */
const NAV = defineKeymap({
  context: 'nav',
  parent: 'global',
  actions: [
    { id: 'nav.confirm', label: 'Select', group: 'primary', priority: 10, keys: ['enter', 'space'] },
    { id: 'nav.back', label: 'Back', group: 'back', priority: 10, keys: ['esc', 'backspace'], chords: [{ kind: 'mouse', button: 'right', action: 'click' }] },
    { id: 'nav.up', label: 'Up', group: 'nav', priority: 10, repeat: true, hint: false, keys: ['up', 'k'], chords: [{ kind: 'wheel', direction: 'up' }] },
    { id: 'nav.down', label: 'Down', group: 'nav', priority: 11, repeat: true, hint: false, keys: ['down', 'j'], chords: [{ kind: 'wheel', direction: 'down' }] },
    { id: 'nav.left', label: 'Left', group: 'nav', priority: 20, repeat: true, hint: false, keys: ['left', 'h'] },
    { id: 'nav.right', label: 'Right', group: 'nav', priority: 21, repeat: true, hint: false, keys: ['right', 'l'] },
    { id: 'nav.pageUp', label: 'Page up', group: 'nav', priority: 30, repeat: true, hint: false, keys: ['pgup'] },
    { id: 'nav.pageDown', label: 'Page down', group: 'nav', priority: 31, repeat: true, hint: false, keys: ['pgdn'] },
    { id: 'nav.first', label: 'First', group: 'nav', priority: 32, hint: false, keys: ['home'] },
    { id: 'nav.last', label: 'Last', group: 'nav', priority: 33, hint: false, keys: ['end'] },
  ],
});

/** The hub shell: sections, the session shortcuts and quit (synthesis §4.2; no sound keys until Phase 2's audio). */
const HUB = defineKeymap({
  context: 'hub',
  parent: 'nav',
  actions: [
    ...[1, 2, 3, 4, 5, 6, 7].map((n): ActionDef => ({ id: `hub.section${n}`, label: `Tab ${n}`, group: 'nav', priority: 50 + n, hint: false, keys: [String(n)] })),
    { id: 'hub.nextSection', label: 'Next tab', group: 'nav', priority: 40, hint: false, keys: ['tab', ']'] },
    { id: 'hub.prevSection', label: 'Previous tab', group: 'nav', priority: 41, hint: false, keys: ['shift+tab', '['] },
    { id: 'hub.urgent', label: 'Urgent session', description: 'Jump to the session that needs you most', group: 'context', priority: 20, keys: ['J'] },
    { id: 'hub.resume', label: 'Resume game', description: 'Back to the paused game', group: 'context', priority: 21, keys: ['G'] },
    { id: 'hub.quit', label: 'Quit hub', description: 'Close the hub (sessions keep running)', group: 'back', priority: 90, keys: ['q'] },
  ],
});

/** The games picker. Double-click plays, like Enter (report 03 §4.2). */
const PICKER = defineKeymap({
  context: 'picker',
  parent: 'hub',
  actions: [
    { id: 'picker.play', label: 'Play', group: 'primary', priority: 1, keys: ['enter', 'space'], chords: [{ kind: 'mouse', button: 'left', action: 'click', clicks: 2 }] },
    { id: 'picker.favourite', label: 'Favorite', group: 'context', priority: 30, keys: ['f'] },
    { id: 'picker.options', label: 'Options', group: 'context', priority: 31, keys: ['o'] },
    { id: 'picker.random', label: 'Random', group: 'context', priority: 32, keys: ['r'] },
    { id: 'picker.search', label: 'Search', group: 'context', priority: 33, keys: ['/'] },
  ],
});

/** The pause menu (a list, so it inherits navigation). */
const PAUSE = defineKeymap({
  context: 'pause',
  parent: 'nav',
  actions: [
    { id: 'pause.resume', label: 'Resume', group: 'primary', priority: 1, keys: ['esc', 'p'] },
    { id: 'pause.restart', label: 'Restart', group: 'context', priority: 30, keys: ['r'] },
    { id: 'pause.quit', label: 'Quit to hub', group: 'back', priority: 20, keys: ['q'] },
  ],
});

/**
 * Text fields. No parent: every printable key is typing, so global keys like '?' must not fire.
 * Ctrl+C still quits.
 */
const TEXT = defineKeymap({
  context: 'text',
  actions: [
    { id: 'text.submit', label: 'Done', group: 'primary', priority: 1, keys: ['enter'] },
    { id: 'text.cancel', label: 'Cancel', group: 'back', priority: 1, keys: ['esc'] },
    { id: 'app.quit', label: 'Quit', group: 'back', priority: 900, hint: false, keys: ['ctrl+c'] },
  ],
});

/**
 * In-game basics every game shares; a game's own keymap (`game:<id>`) names 'game' as its parent
 * and may shadow these. Esc pauses rather than quitting, so a stray Esc never loses a run.
 */
const GAME = defineKeymap({
  context: 'game',
  parent: 'global',
  actions: [{ id: 'game.pause', label: 'Pause', group: 'back', priority: 10, keys: ['esc', 'p'] }],
});

/** The engine's default contexts: global, nav, hub, picker, pause, text and game. */
export const DEFAULT_KEYMAPS: readonly Keymap[] = Object.freeze([GLOBAL, NAV, HUB, PICKER, PAUSE, TEXT, GAME]);
