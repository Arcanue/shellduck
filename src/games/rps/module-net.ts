/**
 * Rock Paper Scissors with a friend: the game's network seat spec (`NetChoiceSpec`,
 * src/net/games/choice-screen.ts). A choice is one byte, the throw. The other computer learns only
 * that there is one until both have thrown.
 */

import { CUE, NEXT_DELAY, HISTORY_CAP, type RpsGame, type RpsInput } from './module-state.js';

const isThrow = (move: number | undefined): move is number => move === 0 || move === 1 || move === 2;

/** `seat` has thrown; `move` is -1 while nobody here knows what. */
function lock(state: RpsGame, seat: 0 | 1, move: number): void {
  if (!state.locked[seat]) {
    state.locked[seat] = true;
    state.lockFrames[seat] = 0;
    state.events.push({ type: 'cue', cue: CUE.lock, pan: seat === 0 ? -0.5 : 0.5 });
  }
  state.hidden[seat] = move;
}

export const RPS_NET = Object.freeze({
  netAbi: 'rps-net-1',
  maxChoiceBytes: 1,
  start(state: RpsGame, setup: { readonly round: number }): void {
    state.match = setup.round;
  },
  choosing: (s: RpsGame) => s.phase === 'choose',
  winner: (s: RpsGame) => (s.phase === 'over' ? s.matchWinner : undefined),
  choice(input: RpsInput, state: RpsGame, seat: number): Uint8Array | undefined {
    const move = input.kind === 'throw' ? input.move : input.kind === 'confirm' ? state.cursor[seat] : undefined;
    return isThrow(move) ? Uint8Array.of(move) : undefined;
  },
  valid: (choice: Uint8Array) => choice.length === 1 && isThrow(choice[0]),
  play(state: RpsGame, choices: readonly Uint8Array[]): void {
    lock(state, 0, choices[0]![0]!);
    lock(state, 1, choices[1]![0]!);
  },
  chosen: (state: RpsGame, seat: number) => lock(state, seat as 0 | 1, -1),
  // A throw after a reveal goes on to the next round and is thrown there.
  between: (input: RpsInput): RpsInput => (input.kind === 'throw' ? { kind: 'next' } : input),
  shown: (s: RpsGame) => s.phaseFrames >= NEXT_DELAY - 1,
  snapshot(s: RpsGame): Uint8Array {
    const h = s.history[0].length;
    const out = new Uint8Array(12 + HISTORY_CAP * 2);
    const v = new DataView(out.buffer);
    v.setUint32(0, s.seed, true);
    v.setUint16(4, s.round, true);
    out.set([s.phase === 'over' ? 1 : 0, s.score[0], s.score[1], s.matchWinner + 2, Math.min(255, s.drawStreak), h], 6);
    out.set(s.history[0], 12 + 0);
    out.set(s.history[1], 12 + HISTORY_CAP);
    return out;
  },
});
