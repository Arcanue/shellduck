/**
 * Playing engine games with a friend: the network seat (README.md in this folder says how a game takes it).
 *
 * - `screen.ts`: what a running match gives the hub: the game's picture, its keys, how it stands.
 * - `turn-seat.ts`, `turn-screen.ts`: model A (turns, host referee, a state hash every turn) for any
 *   turn-based `GameModule`, plus the game's small `NetTurnSpec`.
 * - `choice-screen.ts`: model B (everybody chooses at once, commit and reveal), plus the game's
 *   small `NetChoiceSpec`.
 * - `secret-screen.ts`: each player knows something the other must not (hidden dice, a word), plus the
 *   game's small `NetSecretSpec`.
 * - `race-seat.ts`: model C (same seed, played alone, results compared); no game uses it yet.
 *
 * Production code here imports only `src/engine/contracts` and `src/net/session`.
 */

export type { NetScreen, NetScreenStats } from './screen.js';
export { createTurnSeat, netSimAbi, seatsOfLink, turnRulesOf } from './turn-seat.js';
export type { NetTurnSpec, PeerActivity, TurnSeat, TurnSeatOptions } from './turn-seat.js';
export { createTurnScreen } from './turn-screen.js';
export type { TurnScreen } from './turn-screen.js';
export { createChoiceScreen } from './choice-screen.js';
export type { ChoiceScreenOptions, NetChoiceSpec } from './choice-screen.js';
export { createSecretScreen } from './secret-screen.js';
export type { NetSecretSpec, Opened, SecretScreenOptions } from './secret-screen.js';
export { createRaceSeat } from './race-seat.js';
export type { NetRaceSpec, RaceSeat } from './race-seat.js';
