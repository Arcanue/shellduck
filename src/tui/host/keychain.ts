/**
 * The keymap chain for the focused element (hub.md §9.2): the focused element's own keymap, the
 * engine `text` context when it is a text field, then each ancestor's keymap up to the active focus
 * scope (a dialog does not see the keys of the screen behind it), then the parents of every keymap
 * in that list (`picker` → `hub` → `nav` → `global`), and finally `nav` and `global` if still
 * missing. Innermost first, one keymap per context.
 */

import type { Chord, ContextId, GlyphTier, HintChip, Keymap } from '../../engine/contracts/index.js';
import { Mod, formatChord, hintsFor } from '../../engine/contracts/index.js';
import { liveChords, type CompiledChain } from '../../engine/input/index.js';
import type { UiNode } from './node.js';

/** The engine contexts every chain ends with. */
export const FALLBACK_CONTEXTS: readonly ContextId[] = Object.freeze(['nav', 'global']);

/**
 * Where keys go while nothing has the focus: down from `root` through the first elements that take
 * keys, so a screen with nothing to select still answers Esc.
 */
function restingNode(root: UiNode): UiNode {
  const takesKeys = (n: UiNode): boolean => n.props.keymap !== undefined || n.props.onAction !== undefined;
  const find = (n: UiNode): UiNode | undefined => {
    for (const c of n.children) {
      const hit = takesKeys(c) ? c : find(c);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  let at = root;
  for (let next = find(at); next !== undefined; next = find(at)) at = next;
  return at;
}

/** The focus path: `start` and its ancestors, innermost first, stopping after `scope` (inclusive). */
export function focusPath(start: UiNode | null, scope: UiNode | null, root: UiNode): UiNode[] {
  const path: UiNode[] = [];
  for (let n: UiNode | null = start ?? scope ?? restingNode(root); n !== null; n = n.parent) {
    path.push(n);
    if (n === scope) break;
  }
  return path;
}

/** Builds the chain for a focus path. `lookup` resolves contexts (with the user's remaps applied). */
export function buildChain(path: readonly UiNode[], lookup: (context: ContextId) => Keymap | undefined): Keymap[] {
  const chain: Keymap[] = [];
  const seen = new Set<ContextId>();
  const push = (map: Keymap | undefined): void => {
    if (map === undefined || seen.has(map.context)) return;
    seen.add(map.context);
    chain.push(map);
  };
  const first = path[0];
  for (const node of path) {
    push(node.props.keymap as Keymap | undefined);
    if (node === first && node.kind === 'input') push(lookup('text'));
  }
  for (let i = 0; i < chain.length; i++) {
    let parent = chain[i]!.parent;
    const guard = new Set<ContextId>();
    while (parent !== undefined && !guard.has(parent)) {
      guard.add(parent);
      const map = lookup(parent);
      if (map === undefined) break;
      push(map);
      parent = map.parent;
    }
  }
  for (const ctx of FALLBACK_CONTEXTS) push(lookup(ctx));
  return chain;
}

/**
 * Hint chips for a chain: actions whose every chord is shadowed by an inner binding are left out,
 * and a chip whose usual key is shadowed shows a key that still works (in the picker Enter plays,
 * so Select is offered on Space).
 */
export function chainHints(chain: readonly Keymap[], compiled: CompiledChain, tier: GlyphTier, consumed?: (chord: Chord) => boolean): HintChip[] {
  const live = liveChords(compiled);
  if (consumed !== undefined) {
    for (const [action, chords] of live) {
      const left = chords.filter((c) => !consumed(c));
      if (left.length === 0) live.delete(action);
      else if (left.length !== chords.length) live.set(action, left);
    }
  }
  const chips = hintsFor(chain, { tier, available: (action) => live.has(action) });
  return chips.map((chip) => {
    const spec = compiled.specs.get(chip.action);
    if (spec?.chip !== undefined) return chip;
    const chords = live.get(chip.action) ?? [];
    const key = chords.find((c: Chord) => c.kind === 'key' || c.kind === 'code' || c.kind === 'text') ?? chords[0];
    if (key === undefined) return chip;
    const legend = formatChord(key, tier);
    return legend === chip.chip ? chip : { ...chip, chip: legend };
  });
}

/** Keys a focused text field uses for editing (typing, Backspace, cursor keys): not shortcuts. */
export function textFieldConsumes(chord: Chord): boolean {
  if (chord.kind === 'text') return true;
  if (chord.kind !== 'key') return false;
  const mods = chord.mods ?? 0;
  if (['backspace', 'delete', 'left', 'right', 'home', 'end'].includes(chord.key)) return true;
  return (mods & ~Mod.Shift) === 0 && (chord.key === 'space' || [...chord.key].length === 1);
}
