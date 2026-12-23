/** Small rules about lists of games. */

/**
 * A pick for `r`: uniform over the list, never the current game when there is a choice. `random`
 * returns [0, 1) (injected; tests pass a fixed sequence).
 */
export function randomPick(count: number, current: number, random: () => number): number {
  if (count <= 1) return 0;
  const r = Math.min(count - 2, Math.floor(random() * (count - 1)));
  return r >= current ? r + 1 : r;
}
