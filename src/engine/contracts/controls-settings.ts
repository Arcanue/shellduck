/**
 * The proposed `controls` settings block (hub settings, `src/hub/contracts/settings.ts`; the stream
 * integrator wires it): the player's scheme override, globally and per game, and mouse look.
 *
 *   "controls": { "scheme": "auto", "games": { "wake-riders": "latch" },
 *                 "mouseLook": true, "lookSensitivity": 100 }
 *
 * Parsing follows the settings rules: never throws, unknown keys are kept, bad values fall back to
 * the defaults with a readable problem. `controlsFor` is what a session asks at start; `withGameScheme`
 * is what a mid-game switch writes back, so the choice persists to the next match.
 */

import { CONTROL_SCHEME_IDS, type ControlSchemeId, type JsonValue } from './game.js';

/** The player's choice: a scheme, or 'auto' to follow the terminal. */
export type SchemeOverride = ControlSchemeId | 'auto';

/** True when `id` names a control scheme. */
export function isControlScheme(id: unknown): id is ControlSchemeId {
  return typeof id === 'string' && (CONTROL_SCHEME_IDS as readonly string[]).includes(id);
}

export interface ControlsSettings {
  /** Default for every game: 'auto' follows the terminal. */
  readonly scheme: SchemeOverride;
  /** Per-game choices, by game id; they win over `scheme`. */
  readonly games: Readonly<Record<string, ControlSchemeId>>;
  /** In games whose view the mouse turns: true follows the pointer, false only a drag. */
  readonly mouseLook: boolean;
  /** Mouse look sensitivity in percent, 25–400. */
  readonly lookSensitivity: number;
  /** Keys this build does not know, written back unchanged. */
  readonly extra?: Readonly<Record<string, JsonValue>>;
}

export const DEFAULT_CONTROLS_SETTINGS: ControlsSettings = Object.freeze({ scheme: 'auto', games: Object.freeze({}), mouseLook: true, lookSensitivity: 100 });

export const LOOK_SENSITIVITY_RANGE: readonly [number, number] = Object.freeze([25, 400]);

const GAME_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** Parses the block; `problems` names every value that fell back to its default. */
export function parseControlsSettings(raw: unknown): { readonly value: ControlsSettings; readonly problems: readonly string[] } {
  const problems: string[] = [];
  if (raw === undefined) return { value: DEFAULT_CONTROLS_SETTINGS, problems };
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { value: DEFAULT_CONTROLS_SETTINGS, problems: ['controls is not an object; using defaults'] };
  const o = raw as Record<string, unknown>;
  const known = new Set(['scheme', 'games', 'mouseLook', 'lookSensitivity']);
  const extra: Record<string, JsonValue> = {};
  for (const [k, v] of Object.entries(o)) if (!known.has(k)) extra[k] = v as JsonValue;

  let scheme: SchemeOverride = DEFAULT_CONTROLS_SETTINGS.scheme;
  if (o['scheme'] !== undefined) {
    if (o['scheme'] === 'auto' || isControlScheme(o['scheme'])) scheme = o['scheme'];
    else problems.push(`controls.scheme "${String(o['scheme'])}" is not a control scheme; using auto`);
  }
  const games: Record<string, ControlSchemeId> = {};
  if (o['games'] !== undefined) {
    if (o['games'] === null || typeof o['games'] !== 'object' || Array.isArray(o['games'])) problems.push('controls.games is not an object; ignored');
    else
      for (const [id, s] of Object.entries(o['games'] as Record<string, unknown>)) {
        if (!GAME_ID.test(id)) problems.push(`controls.games: "${id}" is not a game id; ignored`);
        else if (!isControlScheme(s)) problems.push(`controls.games.${id} "${String(s)}" is not a control scheme; ignored`);
        else games[id] = s;
      }
  }
  let mouseLook = DEFAULT_CONTROLS_SETTINGS.mouseLook;
  if (o['mouseLook'] !== undefined) {
    if (typeof o['mouseLook'] === 'boolean') mouseLook = o['mouseLook'];
    else problems.push('controls.mouseLook is not true or false; using true');
  }
  let lookSensitivity = DEFAULT_CONTROLS_SETTINGS.lookSensitivity;
  if (o['lookSensitivity'] !== undefined) {
    const v = o['lookSensitivity'];
    if (typeof v === 'number' && Number.isInteger(v) && v >= LOOK_SENSITIVITY_RANGE[0] && v <= LOOK_SENSITIVITY_RANGE[1]) lookSensitivity = v;
    else problems.push(`controls.lookSensitivity must be an integer ${LOOK_SENSITIVITY_RANGE[0]}–${LOOK_SENSITIVITY_RANGE[1]}; using 100`);
  }
  const value: ControlsSettings = { scheme, games, mouseLook, lookSensitivity, ...(Object.keys(extra).length > 0 ? { extra } : {}) };
  return { value, problems };
}

/** The block as JSON, unknown keys included. */
export function serializeControlsSettings(s: ControlsSettings): { readonly [key: string]: JsonValue } {
  return { ...(s.extra ?? {}), scheme: s.scheme, games: { ...s.games }, mouseLook: s.mouseLook, lookSensitivity: s.lookSensitivity };
}

/** The override a session for `gameId` starts with. */
export function schemeFor(s: ControlsSettings, gameId: string): SchemeOverride {
  return s.games[gameId] ?? s.scheme;
}

/** What these settings say about one session: spread it into the options of `createControls`. */
export interface ControlChoice {
  readonly scheme: SchemeOverride;
  readonly mouseLook: boolean;
  readonly look: { readonly sensitivity: number };
}

/** The choice a session for `gameId` starts with. */
export function controlsFor(s: ControlsSettings, gameId: string): ControlChoice {
  return { scheme: schemeFor(s, gameId), mouseLook: s.mouseLook, look: { sensitivity: s.lookSensitivity } };
}

/** Settings after the player picked `scheme` for `gameId` (in Options or mid-game); 'auto' clears it. */
export function withGameScheme(s: ControlsSettings, gameId: string, scheme: SchemeOverride): ControlsSettings {
  const games = { ...s.games };
  if (scheme === 'auto') delete games[gameId];
  else games[gameId] = scheme;
  return { ...s, games };
}
