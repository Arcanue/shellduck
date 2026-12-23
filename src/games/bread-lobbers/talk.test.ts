/** What the opponent has to say about Bread Lobbers (seat 0 is the player, seat 1 talks). */

import { describe, expect, it } from 'vitest';
import type { TalkCue } from '../../engine/contracts/index.js';
import { arena } from './fixtures.js';
import { initLob } from './module-state.js';
import { LOB_LINES as L, lobTalk } from './talk.js';
import { OUT_SOAKED, type LobGame, type ShotRecord } from './types.js';

const talk = (st: LobGame): TalkCue => lobTalk(st, 1)!;

/** The turn after a throw by `seat` that took `damage` (one number per duck) with bread `weapon`. */
function after(seat: number, damage: readonly number[], more: Partial<ShotRecord> = {}): LobGame {
  const st = arena({ ducks: damage.map((_, i) => 30 + 40 * i) });
  st.turnCount = 4;
  st.turn = (seat + 1) % damage.length;
  st.last = { seat, weapon: 0, angle: 45, power: 50, hitX: 9, hitY: 9, damage: [...damage], outs: damage.map(() => 0), bounces: 0, skipped: false, direct: false, warped: false, done: true, ...more };
  return st;
}

describe('bread lobbers talk', () => {
  it('leaves the setup card alone, then greets, and thinks on its own turn only', () => {
    expect(lobTalk(initLob(1, { mode: 'vs-ai' }), 1)).toBeUndefined();
    const st = arena({ ducks: [30, 90] });
    st.turnCount = 1;
    expect(talk(st)).toMatchObject({ mood: 'greet', big: true, lines: L.greet });
    expect(talk(st).thinking).toBeUndefined();
    st.turn = 1;
    expect(talk(st).thinking).toBeDefined();
  });

  it('knows whose bread hit whom, once it has landed', () => {
    expect(talk(after(1, [12, 0]))).toMatchObject({ mood: 'took', big: true, lines: L.iHit });
    expect(talk(after(1, [45, 0]))).toMatchObject({ mood: 'took', lines: L.iHitHard });
    expect(talk(after(0, [0, 12]))).toMatchObject({ mood: 'lost', big: true, lines: L.youHit });
    expect(talk(after(0, [0, 45]))).toMatchObject({ mood: 'lost', lines: L.youHitHard });
    expect(talk(after(0, [0, 0]))).toMatchObject({ mood: 'took', lines: L.youMiss });
    expect(talk(after(1, [0, 0]))).toMatchObject({ mood: 'lost', lines: L.iMiss });
    expect(talk(after(0, [20, 0]))).toMatchObject({ lines: L.youSelf });
    expect(talk(after(1, [0, 20]))).toMatchObject({ lines: L.iSelf });
    const flying = after(0, [0, 0]);
    Object.assign(flying, { phase: 'flight', turn: 0 });
    expect(talk(flying).lines).toEqual([]);
    flying.turn = 1;
    expect(talk(flying).lines).toBe(L.throwing);
  });

  it('does not call a warp a miss, and keeps out of what other ducks do to each other', () => {
    expect(talk(after(0, [0, 0], { warped: true })).lines).toEqual([]);
    expect(talk(after(0, [0, 0, 30])).lines).toEqual([]);
    expect(talk(after(2, [30, 0, 0])).lines).toEqual([]);
  });

  it('says a throw once: a turn that ran out has nothing new', () => {
    const st = after(1, [12, 0]);
    st.turn = 1;
    st.turnCount++;
    expect(talk(st).lines).toEqual([]);
  });

  it('says goodbye when it is out and others play on, and has a last word', () => {
    const st = after(0, [0, 50, 0]);
    st.ducks[1]!.out = OUT_SOAKED;
    expect(talk(st)).toMatchObject({ lines: L.soaked });
    st.phase = 'over';
    st.winner = 2;
    expect(talk(st)).toMatchObject({ mood: 'draw', lines: L.others });
    st.winner = 0;
    expect(talk(st)).toMatchObject({ mood: 'loss', big: true });
    st.winner = 1;
    expect(talk(st)).toMatchObject({ mood: 'win', big: true });
  });
});
