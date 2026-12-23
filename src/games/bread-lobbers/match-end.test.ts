// The end of a match: the first duck with three rounds has won it, and the way on leads back to the
// setup card, with its choices as they were and new banks. From the end of any round the setup is a
// key or a click away. Previews and LAN matches have neither.
import { describe, expect, it } from 'vitest';
import type { GameEvent } from '../../engine/contracts/index.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { breadLobbers } from './engine.js';
import { act, run, testSeats } from './fixtures.js';
import { deserializeLob, serializeLob } from './module-save.js';
import { drainLob, initLob, matchOver, setupOpen, stepLob } from './module-state.js';
import { MATCH_ROUNDS, NEXT_DELAY, SIM_HZ } from './rules.js';
import { SETUP_LEVEL, SETUP_TIMER, setupPick, type LobGame } from './types.js';

function start(ducks = 2, mode: 'vs-ai' | 'lan' | 'attract' = 'vs-ai'): LobGame {
  const st = initLob(5, { mode, seats: testSeats(ducks) });
  if (st.phase === 'ready') stepLob(st, [{ player: 0, input: { kind: 'next' } }]);
  return st;
}

/** Ends the round for `winner`: every other duck runs out of health with the next turn that passes. */
function winRound(st: LobGame, winner: number): GameEvent[] {
  st.ducks.forEach((d, i) => {
    if (i !== winner) d.hp = 0;
  });
  const events = act(st, st.turn, { kind: 'pass' });
  expect([st.phase, st.winner]).toEqual(['over', winner]);
  run(st, NEXT_DELAY);
  return events;
}

describe('bread-lobbers: the end of a match', () => {
  it(`the first duck with ${MATCH_ROUNDS} rounds wins it, and going on leads to the setup of a new one`, () => {
    const st = start(3);
    stepLob(st, []);
    const seed = st.seed;
    for (const winner of [0, 1, 1, 0]) {
      expect(winRound(st, winner).filter((e) => e.type === 'result')).toHaveLength(1);
      expect(matchOver(st)).toBe(false);
      act(st, 0, { kind: 'next' });
      expect(st.phase).toBe('aim');
    }
    winRound(st, 0);
    expect([matchOver(st), st.wins]).toEqual([true, [3, 2, 0]]);
    act(st, 0, { kind: 'fire' });
    expect([setupOpen(st), st.round, st.wins, st.draws, st.seats, st.card]).toEqual([true, 0, [0, 0, 0], 0, 3, 0]);
    expect(st.seed).not.toBe(seed);
    // It is the match that its new seed starts, with the choices made before.
    const fresh = initLob(st.seed, { mode: 'vs-ai', seats: testSeats(3) });
    expect(canonicalHash({ ...st, frames: 0, musicOn: false, events: [] })).toBe(canonicalHash(fresh));
    expect(breadLobbers.serialize!(st)).toBeNull();
    act(st, 0, { kind: 'next' });
    expect(st.phase).toBe('aim');
  });

  it('S or a click goes back to the setup from any round, with the ducks, levels and turn limit as they were', () => {
    const st = initLob(5, { mode: 'vs-ai', seats: testSeats(2) });
    act(st, 0, { kind: 'aim', da: -1, dp: 0 });
    act(st, 0, { kind: 'pull', phase: 'start', x: 0, y: 0, pick: setupPick(SETUP_LEVEL + 2, 2) });
    act(st, 0, { kind: 'pull', phase: 'start', x: 0, y: 0, pick: setupPick(SETUP_TIMER, 3) });
    act(st, 0, { kind: 'next' });
    // Not in the middle of a round, and not before the card is up.
    act(st, 0, { kind: 'setup' });
    expect(st.phase).toBe('aim');
    st.ducks[1]!.hp = st.ducks[2]!.hp = 0;
    act(st, 0, { kind: 'pass' });
    act(st, 0, { kind: 'setup' });
    expect(st.phase).toBe('over');
    run(st, NEXT_DELAY);
    act(st, 0, { kind: 'setup' });
    expect([setupOpen(st), st.seats, st.levels, st.turnSteps, st.wins]).toEqual([true, 3, [1, 1, 2], 60 * SIM_HZ, [0, 0, 0]]);
  });

  it('a match saved on its last card ends the same way after Continue', () => {
    const st = start();
    for (const winner of [1, 1, 1]) {
      if (st.phase === 'over') act(st, 0, { kind: 'next' });
      winRound(st, winner);
    }
    const back = deserializeLob(JSON.parse(JSON.stringify(serializeLob(st))) as never);
    expect(matchOver(back)).toBe(true);
    act(back, 0, { kind: 'next' });
    act(st, 0, { kind: 'next' });
    drainLob(back);
    expect([setupOpen(back), back.seed]).toEqual([true, st.seed]);
  });

  it('previews play on without end, and a LAN match has no way to a setup', () => {
    const demo = start(2, 'attract');
    for (let i = 0; i < 5; i++) {
      winRound(demo, 0);
      expect(matchOver(demo)).toBe(false);
      act(demo, 0, { kind: 'next' });
    }
    expect([demo.round, demo.wins]).toEqual([5, [5, 0]]);
    const lan = start(2, 'lan');
    winRound(lan, 0);
    act(lan, 0, { kind: 'setup' });
    expect(lan.phase).toBe('over');
  });
});
