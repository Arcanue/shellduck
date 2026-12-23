/** What the opponent has to say about Pond Push (seat 0 is the player, seat 1 talks), and that a plan stays a secret. */

import { describe, expect, it } from 'vitest';
import type { TalkCue } from '../../engine/contracts/index.js';
import { CRACK_AT, initPond, initPondMatch, stepPond, type PondState } from './module-state.js';
import { FALL_FRAMES } from './physics.js';
import { POND_LINES as L, pondTalk } from './talk.js';

const talk = (st: PondState): TalkCue => pondTalk(st, 1)!;

function match(players = 2): PondState {
  const seats = Array.from({ length: players }, (_, i) => (i === 0 ? { kind: 'local' as const, name: 'You' } : { kind: 'bot' as const, name: 'Bot' }));
  const st = initPond(3, { mode: 'lan', seats });
  expect(st.setup).toBeNull();
  return st;
}
/** Right after the crack of a round: `fell` says for each duck in the water who touched it last (-1: nobody). */
function cracked(fell: Readonly<Record<number, number>>, now = false): PondState {
  const st = match();
  st.phase = 'shrink';
  st.phaseFrames = CRACK_AT + 1;
  for (const [i, by] of Object.entries(fell)) Object.assign(st.ducks[Number(i)]!, { alive: false, lastHit: by, fall: now ? 1 : FALL_FRAMES });
  return st;
}

describe('pond push talk', () => {
  it('leaves the setup card alone, then greets while it plans', () => {
    const card = initPondMatch(3, { mode: 'vs-ai', seats: [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Bot' }] });
    expect(card.setup).not.toBeNull();
    expect(pondTalk(card, 1)).toBeUndefined();
    expect(talk(match())).toMatchObject({ mood: 'greet', big: true, lines: L.greet });
    expect(talk(match()).thinking).toBeDefined();
  });

  it('says that it is ready and never what for', () => {
    const cues = [0, 5, 9].map((dir) => {
      const st = match();
      stepPond(st, [{ player: 1, input: { kind: 'plan', moves: [0, 1, 2, 3].map(() => ({ dir, power: 3 })), lock: true } }]);
      expect(st.locked[1]).toBe(true);
      return talk(st);
    });
    expect(cues[0]).toMatchObject({ lines: L.ready });
    expect(cues[1]).toEqual(cues[0]);
    expect(cues[2]).toEqual(cues[0]);
  });

  it('knows who pushed whom (ducks 0 to 3 are yours, 4 to 7 its own)', () => {
    expect(talk(cracked({ 0: 1 }))).toMatchObject({ mood: 'took', big: true, lines: L.iPushed });
    expect(talk(cracked({ 0: 1, 1: 1 }))).toMatchObject({ lines: L.iPushedMany, words: { many: 'Two' } });
    expect(talk(cracked({ 4: 0 }))).toMatchObject({ mood: 'lost', big: true, lines: L.youPushed });
    expect(talk(cracked({ 4: 0, 5: 0, 6: 0 }))).toMatchObject({ lines: L.youPushedMany, words: { many: 'Three' } });
    expect(talk(cracked({ 0: 1, 4: 0 }))).toMatchObject({ lines: L.both });
  });

  it('waits for the ice to crack before it says that nobody fell in', () => {
    const st = cracked({});
    st.phaseFrames = CRACK_AT;
    expect(talk(st).lines).toEqual([]);
    st.phaseFrames++;
    expect(talk(st)).toMatchObject({ lines: L.dry });
    expect(talk(cracked({ 2: -1 }, true))).toMatchObject({ mood: 'took', lines: L.iceYours });
    expect(talk(cracked({ 6: -1 }, true))).toMatchObject({ mood: 'lost', lines: L.iceMine });
    // A duck that went in a round ago is old news.
    expect(talk(cracked({ 2: -1 })).lines).toEqual([]);
  });

  it('feels the last duck, says goodbye, and has a last word', () => {
    const st = match(3);
    st.round = 2;
    for (const i of [3, 4]) st.ducks[i]!.alive = false;
    expect(talk(st)).toMatchObject({ mood: 'threatened', lines: L.onlyMe });
    st.ducks[5]!.alive = false;
    expect(talk(st)).toMatchObject({ lines: L.out });
    st.phase = 'over';
    st.winner = 2;
    expect(talk(st)).toMatchObject({ mood: 'draw', lines: L.others });
    st.winner = 0;
    expect(talk(st)).toMatchObject({ mood: 'loss', big: true });
  });
});
