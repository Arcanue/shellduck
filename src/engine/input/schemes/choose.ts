/**
 * Which control scheme a game starts with, how it is described in the game's help, and whether two
 * players can share the keyboard: all decided from the terminal's input capabilities.
 *
 * Defaults (decision D4, risk R5):
 * - With key releases (Tier A: kitty flags 2|8, win32-input-mode) holds are exact: 'hold'.
 * - Without (Terminal.app, VTE, WezTerm by default, tmux): the game's `tierB` choice, else the first
 *   tap-friendly scheme it offers (latch, turn, cruise), else what it offers first. 'hold' still
 *   works there (inferred), but only as the player's explicit choice.
 * - A player override (Settings, or switching mid-game) wins whenever the game offers that scheme.
 */

import { formatChord, isControlScheme, type SchemeOverride, type ControlSchemeId, type ControlsSpec, type GlyphTier, type InputCaps, type Keymap } from '../../contracts/index.js';

export { isControlScheme, type SchemeOverride };

/** Tap-friendly schemes in the order they are preferred on Tier B. */
export const TIER_B_PREFERENCE: readonly ControlSchemeId[] = Object.freeze(['latch', 'turn', 'cruise']);

/** The scheme the terminal calls for, ignoring any override. */
export function defaultScheme(spec: Pick<ControlsSpec, 'schemes' | 'tierB'>, caps: Pick<InputCaps, 'releaseEvents'>): ControlSchemeId {
  const offered = spec.schemes;
  const first = offered[0] ?? 'hold';
  if (caps.releaseEvents) return offered.includes('hold') ? 'hold' : first;
  if (spec.tierB !== undefined && offered.includes(spec.tierB)) return spec.tierB;
  return TIER_B_PREFERENCE.find((s) => offered.includes(s)) ?? first;
}

/** The scheme to start with: the override when the game offers it, else the terminal's default. */
export function chooseScheme(spec: Pick<ControlsSpec, 'schemes' | 'tierB'>, caps: Pick<InputCaps, 'releaseEvents'>, override: SchemeOverride = 'auto'): ControlSchemeId {
  if (override !== 'auto' && spec.schemes.includes(override)) return override;
  return defaultScheme(spec, caps);
}

/** Display names, for Settings and the help. */
export const SCHEME_NAMES: Readonly<Record<ControlSchemeId, string>> = Object.freeze({ hold: 'Hold', latch: 'Latch', cruise: 'Cruise', turn: 'Turn in place' });

/** The first key bound to `action` in `keymap`, as a chip legend ('↑'), or the action's id when unbound. */
function keyOf(keymap: Keymap | undefined, action: string | undefined, tier: GlyphTier): string {
  if (action === undefined) return '';
  const chord = keymap?.bindings.find((b) => b.action === action)?.chords.find((c) => c.kind === 'key' || c.kind === 'code' || c.kind === 'text');
  return chord === undefined ? action : formatChord(chord, tier);
}

/**
 * How the active scheme plays, for the host's pause card: one line, which wraps in a narrow window.
 * It says what the keys do and never the scheme's name, which means nothing outside Settings. Each
 * control is named by its first key; the `?` screen lists the others.
 */
export function schemeHelp(
  scheme: ControlSchemeId,
  spec: ControlsSpec,
  caps: Pick<InputCaps, 'releaseEvents'>,
  options: { readonly keymap?: Keymap; readonly tier?: GlyphTier } = {},
): string[] {
  const tier = options.tier ?? 1;
  const k = (a: string | undefined): string => keyOf(options.keymap, a, tier);
  const a = spec.actions;
  const dirs = [a.up, a.left, a.down, a.right].map(k).join(' ');
  const said: string[] = [];
  // The game's own sentence for this scheme, when it gives one (ControlsSpec.help).
  const own = spec.help?.(scheme, (action) => k(action));
  if (own !== undefined) said.push(own);
  else if (scheme === 'hold') said.push(`Hold ${dirs} to move.`);
  else if (scheme === 'latch') said.push(`Tap ${dirs} to start moving that way; tap it again${a.stop !== undefined ? ` or ${k(a.stop)}` : ''} to stop.`);
  else if (scheme === 'cruise') said.push(`${k(a.up)} and ${k(a.down)} change speed, ${k(a.left)} and ${k(a.right)} steer.`, ...(a.stop !== undefined ? [`${k(a.stop)} stops.`] : []));
  else said.push(`Tap ${dirs} to face that way, tap again to step, hold to walk.`);
  // Holds are guessed from key repeat there, and that feels different.
  if (scheme === 'hold' && !caps.releaseEvents) said.push('In this terminal a tap moves a little, and a held key takes a moment to start.');
  if (a.cycle !== undefined && spec.schemes.length > 1) said.push(`${k(a.cycle)} changes the controls.`);
  return [said.join(' ')];
}

/** Whether two players can share this keyboard, with the sentence to show next to the option. */
export interface SharedKeyboard {
  readonly available: boolean;
  readonly text: string;
}

/**
 * Two players on one keyboard: only with real key releases, because without them only the last key
 * pressed repeats, so the second player's key silences the first one's (report 05 §3.3). Real-time
 * couch play is not a mode today (DECISIONS.md O5); this is the helper any future offer must use.
 */
export function sharedKeyboard(caps: Pick<InputCaps, 'releaseEvents'>): SharedKeyboard {
  return caps.releaseEvents
    ? { available: true, text: 'Two players can share this keyboard: this terminal reports key releases.' }
    : {
        available: false,
        text: 'Two players on one keyboard needs a terminal that reports key releases (Ghostty, kitty, foot, iTerm2, Windows Terminal, or WezTerm with the kitty protocol on). This one repeats only the last key pressed.',
      };
}

/** Problems with a controls declaration against the game's keymap (empty when valid). */
export function validateControls(spec: ControlsSpec, keymap: Keymap | undefined): string[] {
  const problems: string[] = [];
  if (spec.schemes.length === 0) problems.push('controls.schemes is empty');
  for (const s of spec.schemes) if (!isControlScheme(s)) problems.push(`unknown control scheme "${String(s)}"`);
  if (new Set(spec.schemes).size !== spec.schemes.length) problems.push('controls.schemes lists a scheme twice');
  if (spec.tierB !== undefined && !spec.schemes.includes(spec.tierB)) problems.push(`controls.tierB "${spec.tierB}" is not offered`);
  if (spec.cruise !== undefined && (!Number.isInteger(spec.cruise.min) || !Number.isInteger(spec.cruise.max) || spec.cruise.min > 0 || spec.cruise.max < 1)) {
    problems.push('controls.cruise needs integers with min ≤ 0 < max');
  }
  const a = spec.actions;
  for (const [name, id] of Object.entries(a)) {
    if (id === undefined) continue;
    const def = keymap?.actions.find((x) => x.id === id);
    if (def === undefined) {
      problems.push(`controls.actions.${name} "${id}" is not an action of the game's keymap`);
      continue;
    }
    const direction = name === 'up' || name === 'down' || name === 'left' || name === 'right';
    if (direction && def.repeat !== true) problems.push(`direction action "${id}" needs repeat: true, so key repeat reaches hold inference on Tier B`);
  }
  return problems;
}
