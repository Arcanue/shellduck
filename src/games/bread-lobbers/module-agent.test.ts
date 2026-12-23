// The agent seat: exactly five throws on offer, each played out by the engine beforehand, and what
// each one promises is what the engine then does when it is chosen.
import { describe, expect, it } from 'vitest';
import type { BotLevel, SeatInput } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { lobBot } from './bot.js';
import { arena, settle, testSeats } from './fixtures.js';
import { CANDIDATE_COUNT, describeRecord, lobCandidates, lobPublicState, lobShotOptions } from './module-agent.js';
import { isLobInput } from './module-keymap.js';
import { drainLob, initLob, stepLob } from './module-state.js';
import { NEXT_DELAY, WEAPONS } from './rules.js';
import { cloneLob, type LobGame, type LobInput } from './types.js';

/** A match `turns` turns in, with seat 0 about to throw (bots in the other seats; seat 0 passes). */
function agentTurn(seed: number, ducks: number, turns: number): LobGame | null {
  const levels: BotLevel[] = ['normal', 'hard', 'easy', 'normal'];
  const st = initLob(seed, { mode: 'vs-ai', seats: testSeats(ducks), options: { turnSeconds: 0 } });
  stepLob(st, [{ player: 0, input: { kind: 'next' } }]);
  const rngs = levels.map((_, i) => createRng(seedRng(hash32(`agent/${seed}/${i}`))));
  let mine = 0;
  for (let step = 0; step < 40000 && st.phase !== 'over'; step++) {
    const inputs: SeatInput<LobInput>[] = [];
    if (st.phase === 'aim' && st.turn === 0) {
      if (mine === turns) break;
      // The agent's earlier turns: it takes its own best candidate, as a provider might.
      const best = lobCandidates(st, 0)[0]!;
      inputs.push({ player: 0, input: best.input });
      mine++;
    }
    for (let p = 1; p < ducks; p++) {
      const input = lobBot(st, p, levels[p]!, rngs[p]!);
      if (input !== null) inputs.push({ player: p, input });
    }
    stepLob(st, inputs);
    drainLob(st);
  }
  return st.phase === 'aim' && st.turn === 0 ? st : null;
}

describe('bread-lobbers agent seat: five simulated candidates', () => {
  it(`offers exactly ${CANDIDATE_COUNT} throws on its turn, each a legal one-message shot with a distinct id, best first`, () => {
    let offered = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const st = agentTurn(seed * 53, 2 + (seed % 3), seed % 4);
      if (st === null) continue;
      const cands = lobCandidates(st, 0);
      expect(cands, `seed ${seed * 53}`).toHaveLength(CANDIDATE_COUNT);
      expect(new Set(cands.map((c) => c.id)).size).toBe(CANDIDATE_COUNT);
      for (let i = 0; i < cands.length; i++) {
        const c = cands[i]!;
        expect(isLobInput(c.input)).toBe(true);
        expect(c.input.kind).toBe('shot');
        expect(c.score).toBeGreaterThanOrEqual(-1);
        expect(c.score).toBeLessThanOrEqual(1);
        if (i > 0) expect(c.score).toBeLessThanOrEqual(cands[i - 1]!.score);
        expect(c.label.length).toBeGreaterThan(20);
        expect(c.label).not.toMatch(/undefined|NaN|\[object/);
      }
      offered++;
    }
    expect(offered).toBeGreaterThan(20);
  });

  it('what a candidate predicts is what the engine does when it is chosen: landing, damage, outs (every candidate, 30 matches)', () => {
    let checked = 0;
    let hurting = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const st = agentTurn(seed * 97, 2 + (seed % 3), seed % 3);
      if (st === null) continue;
      for (const option of lobShotOptions(st, 0)) {
        const live = cloneLob(st);
        // ONE choice back: the candidate's input, through the same step the match uses.
        stepLob(live, [{ player: 0, input: option.input }]);
        expect(live.phase, option.id).toBe('flight');
        settle(live);
        const real = live.last!;
        expect(real.done).toBe(true);
        expect([real.hitX, real.hitY], option.id).toEqual([option.record.hitX, option.record.hitY]);
        expect(real.damage, option.id).toEqual(option.record.damage);
        expect(real.outs, option.id).toEqual(option.record.outs);
        expect(real).toEqual(option.record);
        // And the words say the same thing as the numbers.
        expect(option.label).toContain(describeRecord(real));
        checked++;
        if (real.damage.some((v, i) => v > 0 && i !== 0)) hurting++;
      }
    }
    expect(checked).toBeGreaterThan(100);
    // The offers are worth having: most of them hurt somebody.
    expect(hurting).toBeGreaterThan(checked * 0.5);
  });

  it('working the candidates out changes nothing, and asking twice gives the same answer', () => {
    const st = agentTurn(606, 3, 1)!;
    const before = canonicalHash(st);
    const a = lobCandidates(st, 0);
    const b = lobCandidates(st, 0);
    expect(canonicalHash(st)).toBe(before);
    expect(b).toEqual(a);
  });

  it('the five are a real choice: more than one kind of bread while the cupboard is full', () => {
    let varied = 0;
    let total = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const st = agentTurn(seed * 211, 2, 0);
      if (st === null) continue;
      total++;
      if (new Set(lobShotOptions(st, 0).map((o) => o.input.weapon)).size >= 2) varied++;
    }
    expect(varied).toBeGreaterThanOrEqual(total - 1);
  });

  it('still offers five when only crumbs are left and one duck stands', () => {
    const st = arena({ ducks: [30, 120] });
    st.ducks[0]!.ammo = [-1, 0, 0, 0, 0, 0];
    const cands = lobShotOptions(st, 0);
    expect(cands).toHaveLength(CANDIDATE_COUNT);
    expect(cands.every((c) => c.input.weapon === 0)).toBe(true);
    expect(cands[0]!.record.damage[1]).toBeGreaterThan(0);
  });

  it('offers nothing out of turn, while bread is flying or while a card is up; start and next round on the cards', () => {
    const st = arena({ ducks: [30, 120] });
    expect(lobCandidates(st, 1)).toEqual([]);
    expect(lobCandidates(st, 7)).toEqual([]);
    expect(lobCandidates(st, -1)).toEqual([]);
    st.card = 1;
    expect(lobCandidates(st, 0)).toEqual([]);
    st.card = 0;
    stepLob(st, [{ player: 0, input: { kind: 'shot', angle: 45, power: 50, weapon: 0 } }]);
    expect(lobCandidates(st, 0)).toEqual([]);
    const fresh = initLob(5, { mode: 'vs-ai', seats: testSeats(2) });
    expect(lobCandidates(fresh, 0).map((c) => c.id)).toEqual(['start']);
    expect(lobCandidates(fresh, 1)).toEqual([]);
    const over = arena({ ducks: [30, 87] });
    over.ducks[1]!.hp = 5;
    stepLob(over, [{ player: 0, input: { kind: 'shot', angle: 45, power: 50, weapon: 0 } }]);
    settle(over);
    expect(over.phase).toBe('over');
    expect(lobCandidates(over, 1)).toEqual([]);
    for (let i = 0; i < NEXT_DELAY; i++) stepLob(over, []);
    expect(lobCandidates(over, 1).map((c) => c.id)).toEqual(['next']);
  });

  it('publicState says what is on the screen: who is where, health, wind, bread, whose turn', () => {
    const st = arena({ ducks: [30, 120, 150], wind: -4 });
    st.ducks[1]!.hp = 61;
    st.ducks[2]!.out = 2;
    const text = lobPublicState(st, 0);
    expect(text).toContain('You are Duck 1');
    expect(text).toContain('Duck 1 (you): at x 30, standing on y 60, health 100.');
    expect(text).toContain('Duck 2: at x 120, standing on y 60, health 61.');
    expect(text).toContain('Duck 3: out, in the pond.');
    expect(text).toContain('Wind: 4 of 10 to the left');
    expect(text).toContain('It is your turn');
    expect(text).toContain('20 s left');
    for (const w of WEAPONS) expect(text).toContain(w.name);
    expect(text).toContain('Ground height');
    expect(text).toMatch(/0 is flat to the right, 90 straight up, 180 flat to the left/);
    // From the other seat it is somebody else's turn.
    expect(lobPublicState(st, 1)).toContain("It is Duck 1's turn");
    // A spectator (no seat) gets the same picture without "you".
    expect(lobPublicState(st, -1)).not.toContain('(you)');
    expect(text).not.toMatch(/undefined|NaN/);
  });
});
