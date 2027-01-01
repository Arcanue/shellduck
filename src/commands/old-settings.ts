/**
 * The player's own settings variables from before the rename (`DUCKY_VT_INPUT=1` in a shell profile)
 * keep working: each one stands in for its `SUDOCADE_` name when that is not set (DECISIONS D7).
 *
 * Only what a player sets is here. DUCKY_HOME is read where the home is resolved (contracts/home.ts),
 * because hook scripts need it too. DUCKY_COMMAND is left out on purpose: it names the old program.
 */

/** The settings, without their prefix. */
export const OLD_SETTINGS: readonly string[] = Object.freeze(['VT_INPUT', 'TIER', 'FULL_REPAINT', 'MOSH', 'AUDIO', 'AUDIO_BACKEND', 'NO_AUDIO', 'MUSIC_DIR', 'LAN_BIND', 'LAN_DISCOVERY', 'INTRO']);

/** Gives every old setting in `env` its new name. A variable with the new name always wins. */
export function adoptOldSettings(env: Record<string, string | undefined>): void {
  for (const name of OLD_SETTINGS) {
    const value = env[`DUCKY_${name}`];
    if (value !== undefined) env[`SUDOCADE_${name}`] ??= value;
  }
}
