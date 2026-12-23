// Hidden information in Quack Bluff: another seat's dice never reach publicState, the agent seat's
// candidates, a bot's decision or a rendered frame while the cups are down; each seat's dice come
// from its own seed stream alone.
import { describe, expect, it } from 'vitest';
import type { RootSurface, SeatInfo } from '../../engine/contracts/index.js';
import { createRng, seedRng } from '../../engine/contracts/index.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { decideTurn, qbBot } from './bot.js';
import { STYLES } from './characters.js';
import { quackBluff } from './engine.js';
import { qbCandidates, qbPublicState } from './module-agent.js';
import { diceSeed, initQb, seatView, type QbGame } from './state.js';
import { beginRound, newQb, stepQb } from './step.js';

const seats = (n: number): SeatInfo[] => Array.from({ length: n }, (_, i) => (i === 0 ? { kind: 'local', name: 'You' } : { kind: 'bot', name: 'Bot', level: 'hard' }));

/** A match in its bidding with a few bids on the table. */
function midRound(seed: number, n = 4): QbGame {
  const st = newQb(seed, { mode: 'vs-ai', seats: seats(n), options: { table: n } });
  while (st.phase !== 'bid') stepQb(st, []);
  const bids: [number, number][] = [
    [2, 3],
    [3, 3],
    [3, 5],
  ];
  for (const [qty, face] of bids) stepQb(st, [{ player: st.turn, input: { kind: 'bid', qty, face } }]);
  return st;
}

/** The same state with every seat but `keep` holding other dice (same counts). */
function swapHidden(st: QbGame, keep: number): QbGame {
  const copy = structuredClone(st);
  copy.dice = copy.dice.map((hand, p) => (p === keep ? hand : hand.map((d) => (d % 6) + 1)));
  return copy;
}

function surface(width: number, height: number): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

describe('quack-bluff hidden dice', () => {
  it('publicState shows the seat its own dice and no one else’s', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const st = midRound(seed);
      for (let p = 0; p < st.n; p++) {
        const text = qbPublicState(st, p);
        expect(text).toContain(`Your dice: ${st.dice[p]!.join(' ')}.`);
        expect(qbPublicState(swapHidden(st, p), p)).toBe(text);
      }
    }
  });

  it("the agent seat's candidates do not depend on other seats' dice", () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const st = midRound(seed);
      const p = st.turn;
      const cands = qbCandidates(st, p);
      expect(cands.length).toBeGreaterThan(2);
      expect(qbCandidates(swapHidden(st, p), p)).toEqual(cands);
      // Nobody else gets any.
      for (let q = 0; q < st.n; q++) if (q !== p) expect(qbCandidates(st, q)).toEqual([]);
    }
  });

  it("a bot's choice depends on its own dice and the bids only", () => {
    for (const seed of [11, 12, 13, 14]) {
      const st = midRound(seed, 5);
      const p = st.turn;
      for (const level of ['easy', 'normal', 'hard'] as const) {
        for (const style of STYLES) {
          const a = decideTurn(seatView(st, p), level, style, createRng(seed));
          const b = decideTurn(seatView(swapHidden(st, p), p), level, style, createRng(seed));
          expect(b).toEqual(a);
        }
        st.turnFrames = 60;
        const swapped = swapHidden(st, p);
        expect(qbBot(swapped, p, level, createRng(seed))).toEqual(qbBot(st, p, level, createRng(seed)));
      }
    }
  });

  it('seatView carries only the seat’s own hand until the cups are up', () => {
    const st = midRound(3);
    const view = seatView(st, 2);
    expect(view.own).toEqual(st.dice[2]);
    expect(view.reveal).toBeNull();
    const keys = Object.keys(view).sort();
    expect(keys).toEqual(['bid', 'counts', 'history', 'honest', 'n', 'own', 'phase', 'reveal', 'round', 'rules', 'seat', 'starter', 'told', 'total', 'turn', 'winner']);
  });

  it('a frame shows the other seats’ dice only once the cups are up', () => {
    const st = midRound(4);
    for (const [w, h] of [
      [80, 24],
      [120, 40],
      [200, 60],
      [44, 16],
    ] as const) {
      const ctx = { timeMs: 0, theme: BUILTIN_THEMES[0]!.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode: 'vs-ai' as const };
      const a = surface(w, h);
      const b = surface(w, h);
      quackBluff.render(st, a, ctx);
      quackBluff.render(swapHidden(st, 0), b, ctx);
      expect(b.toText(), `${w}×${h}`).toBe(a.toText());
    }
  });

  it("each seat's dice come from its own stream: other seats, the table size and play do not change them", () => {
    const hands = (st: QbGame): number[][] => st.dice.map((h) => [...h]);
    const four = newQb(77, { mode: 'vs-ai', seats: seats(4), options: { table: 4 } });
    const six = newQb(77, { mode: 'vs-ai', seats: seats(6), options: { table: 6 } });
    for (let p = 0; p < 4; p++) expect(six.dice[p]).toEqual(four.dice[p]);
    // Re-seed seat 2's stream: only seat 2's dice change.
    const other = initQb(77, { mode: 'vs-ai', seats: seats(4), options: { table: 4 } });
    other.diceRng[2] = seedRng(diceSeed(999, 2));
    beginRound(other);
    const base = hands(four);
    const changed = hands(other);
    expect(changed[0]).toEqual(base[0]);
    expect(changed[1]).toEqual(base[1]);
    expect(changed[3]).toEqual(base[3]);
    expect(changed[2]).not.toEqual(base[2]);
    // A seat's second roll depends on its own stream and die count only, not on how the round went.
    const a = newQb(5, { mode: 'vs-ai', seats: seats(3), options: { table: 3 } });
    const b = newQb(5, { mode: 'vs-ai', seats: seats(3), options: { table: 3 } });
    a.history.push({ qty: 9, face: 6, by: 1 });
    b.bubbles[2]!.frames = 3;
    beginRound(a);
    beginRound(b);
    expect(a.dice).toEqual(b.dice);
    const expected = createRng(diceSeed(5, 1));
    const roll = (): number[] => Array.from({ length: 5 }, () => 1 + expected.int(6)).sort((x, y) => x - y);
    roll();
    expect(a.dice[1]).toEqual(roll());
  });
});
