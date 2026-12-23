// Preload for the new-games gates' hub runs from source (node --import tsx --import <this>):
// turns on Featherstorm's debug HUD (the pilot reads it; it also shows the detail level, `dN`) in a
// hub run from source. The hub loads the game lazily from the same file, so this sets the flag on
// the module the hub will use.
//
// GATE_STARVE_FILE=<path>: while that file exists, the hub's own thread is kept busy for
// GATE_STARVE_MS (default 45) of every 50 ms, as a machine too busy to draw would. It costs one core
// at most, and only while the gate asks for it. Gate only: nothing in the product reads these.
import { existsSync } from 'node:fs';

const { DEV } = await import(new URL('../../src/games/featherstorm/surface-render.ts', import.meta.url).href);
DEV.debugHud = true;

const starveFile = process.env.GATE_STARVE_FILE;
if (starveFile) {
  const busyMs = Number(process.env.GATE_STARVE_MS ?? 45);
  const timer = setInterval(() => {
    if (!existsSync(starveFile)) return;
    const until = performance.now() + busyMs;
    while (performance.now() < until) {
      // busy: the event loop cannot run a frame
    }
  }, 50);
  timer.unref();
}
