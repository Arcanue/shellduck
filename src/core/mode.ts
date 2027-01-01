/**
 * Which app the classic (legacy Ink) games run in.
 *
 * The hub runs a classic game as `sudocade classic <id>` with SUDOCADE_CLASSIC=1 (src/hub/classic/runner.ts
 * CLASSIC_ENV). In that mode the hub owns everything around the game: its branding, the session
 * alerts, the instance registry and progression. The classic app then shows the game alone, never
 * offers a real-model opponent (it would spend model tokens; real-model opponents come back with the
 * Phase 2 provider layer, DEC-5) and hides the legacy XP and level display (Phase 2 progression).
 *
 * The direct legacy CLI (`sudocade chess`, `sudocade play`, `dist/cli.js`) runs without the marker and
 * keeps its own menu, header, alerts and the labelled "Real Claude" opt-in.
 */

/** The marker the hub sets for a classic child (same name as CLASSIC_ENV in src/hub/classic/runner.ts). */
export const HUB_CLASSIC_ENV = 'SUDOCADE_CLASSIC';

/** True when this process runs a classic game for the hub. */
export function inHub(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env[HUB_CLASSIC_ENV] === '1';
}
