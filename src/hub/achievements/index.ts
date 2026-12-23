/**
 * Achievements: the data in `store/achievements.json` and the rules over it (model.ts), the hub-wide
 * set (hub-set.ts) and the service (service.ts). Free of file I/O and of game code; the store
 * (src/hub/store/achievements-store.ts) reads and writes, src/games/achievements.ts has the sets.
 */

export * from './hub-set.js';
export * from './model.js';
export * from './service.js';
