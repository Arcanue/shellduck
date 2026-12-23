/**
 * Quack Bluff with a friend: the game's network seat spec (`NetSecretSpec`, src/net/games/secret-screen.ts).
 *
 * - Every round is a deal. A player's dice come from its own sealed secret and the other's salt:
 *   nobody can choose dice, and the other computer cannot know them. In this computer's state the
 *   friend's hand is empty until the cups lift.
 * - An act is a bid (quantity, face) or a call. A call opens both secrets, and each computer rolls the
 *   other's dice from them before the call is settled. The bid wheel stays on this screen.
 */

import { createRng } from '../../engine/contracts/index.js';
import { isRaise } from './rules.js';
import { NEXT_DELAY, ROLL_FRAMES, fillRevealed, totalDice, type QbGame, type QbInput } from './state.js';

const CALLS = ['call', 'exact'] as const;
const SECRET_BYTES = 16;
const PHASES = ['roll', 'bid', 'reveal', 'over'] as const;

/** `count` dice from 32 bytes of chance. */
function roll(seed: Uint8Array, count: number): number[] {
  const rng = createRng(new Uint32Array(seed.slice(0, 16).buffer));
  return Array.from({ length: count }, () => 1 + rng.int(6)).sort((a, b) => a - b);
}

function inputOf(act: Uint8Array): QbInput | undefined {
  if (act.length === 1 && act[0]! < CALLS.length) return { kind: CALLS[act[0]!]! };
  return act.length === 2 ? { kind: 'bid', qty: act[0]!, face: act[1]! } : undefined;
}

export const QB_NET = Object.freeze({
  netAbi: 'qb-net-1',
  maxActBytes: SECRET_BYTES,
  start(state: QbGame, setup: { readonly round: number }): void {
    state.starter = setup.round % state.n;
    state.turn = state.starter;
  },
  waits: (s: QbGame, deals: number): 'deal' | number | undefined => (s.round > deals ? 'deal' : s.phase === 'bid' ? s.turn : undefined),
  winner: (s: QbGame) => (s.phase === 'over' ? s.winner : undefined),
  secret: (_s: QbGame, _seat: number, _input: QbInput | undefined, random: (count: number) => Uint8Array) => ({ secret: random(SECRET_BYTES) }),
  fits: (shown: Uint8Array): boolean => shown.length === 0,
  deal(state: QbGame, seat: number, dealt: { readonly seed: Uint8Array }): undefined {
    state.dice[seat] = roll(dealt.seed, state.counts[seat]!);
  },
  act(input: QbInput, s: QbGame, seat: number): Uint8Array | undefined {
    const bid = input.kind === 'confirm' ? s.pick[seat]! : input.kind === 'bid' ? ([input.qty, input.face] as const) : undefined;
    const act = bid !== undefined ? Uint8Array.of(bid[0], bid[1]) : input.kind === 'call' || input.kind === 'exact' ? Uint8Array.of(CALLS.indexOf(input.kind)) : undefined;
    return act !== undefined && QB_NET.legal(act, s, seat) ? act : undefined;
  },
  legal(act: Uint8Array, s: QbGame, seat: number): boolean {
    const input = inputOf(act);
    if (input === undefined || s.phase !== 'bid' || s.turn !== seat) return false;
    if (input.kind === 'bid') return isRaise(s.bid, input, totalDice(s), s.rules);
    return s.bid !== null && s.bid.by !== seat && (input.kind === 'call' || s.rules.exact);
  },
  opens: (act: Uint8Array): boolean => act.length === 1,
  honest: (opened: { readonly secrets: readonly Uint8Array[] }, seat: number): boolean => opened.secrets[seat]!.length === SECRET_BYTES,
  play(state: QbGame, _seat: number, act: Uint8Array, _answer: undefined | Uint8Array, opened: { readonly seeds: readonly Uint8Array[] } | undefined): QbInput {
    opened?.seeds.forEach((seed, p) => fillRevealed(state, p, roll(seed, state.counts[p]!)));
    return inputOf(act)!;
  },
  // The step rolled a hand for everybody from the match's own seed: nobody plays with those. The cups
  // go on shaking until the real dice are there.
  undealt(state: QbGame): void {
    state.dice = state.dice.map(() => []);
    if (state.phaseFrames > ROLL_FRAMES - 8) state.phaseFrames -= 12;
  },
  shown: (s: QbGame): boolean => s.phaseFrames >= NEXT_DELAY - 1,
  snapshot(s: QbGame): Uint8Array {
    const bid = s.bid === null ? [0, 0, 0] : [s.bid.qty, s.bid.face, s.bid.by];
    return Uint8Array.from([s.round >> 8, s.round, PHASES.indexOf(s.phase), s.turn, s.starter, ...s.counts, ...bid, s.history.length, s.winner + 1, ...s.told, ...s.honest, ...s.callsWon]);
  },
});
