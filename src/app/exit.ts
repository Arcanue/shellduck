/** Why the app is closing: 'claude' = the player chose "back to Claude" from the DONE alert. */
export type ExitReason = 'user' | 'claude';

let reason: ExitReason = 'user';

export const setExitReason = (r: ExitReason): void => {
  reason = r;
};
export const exitReason = (): ExitReason => reason;
