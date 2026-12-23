/**
 * Tic-Tac-Toe with a friend, built the way the hub builds it from the catalog, at hand for the tests
 * and gate tools (scripts/gate/net-sim.mts) that need it without loading the catalog.
 */

import { turnRulesOf } from '../../net/games/index.js';
import type { TurnGame } from '../../net/session/index.js';
import { ticTacToe } from '../../games/tic-tac-toe/engine.js';
import { TTT_NET } from '../../games/tic-tac-toe/module-net.js';
import type { TttGame } from '../../games/tic-tac-toe/module-state.js';
import { turnGameAdapter, type LanGameAdapter } from './games.js';

/** The state of a LAN Tic-Tac-Toe match: the engine game's own. */
export type TicTacToeState = TttGame;

/** The rules as model A plays them (the engine game's, through the network seat). */
export const TICTACTOE_RULES: TurnGame<TttGame> = turnRulesOf(ticTacToe, TTT_NET);

/**
 * Tic-Tac-Toe as a LAN game, built the way the hub builds it from the catalog (`turnGameAdapter`),
 * at hand for tests and gate tools that need it without loading the catalog.
 */
export const TICTACTOE: LanGameAdapter = turnGameAdapter(ticTacToe, TTT_NET);
