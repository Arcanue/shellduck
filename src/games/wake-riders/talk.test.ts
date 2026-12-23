import { describe, expect, it } from 'vitest';
import { PHASE_COUNTDOWN, PHASE_MATCH_END, PHASE_RACE, PHASE_ROUND_END, PHASE_SETUP } from './module-state.js';
import { WAKE_LINES, wakeTalk } from './talk.js';
import { raceOf } from './testing.js';

describe('what a rider says', () => {
  it('greets before the first round, is quiet while it rides and says when it is thrown', () => {
    const s = raceOf(2);
    expect([wakeTalk(s, 0)?.lines, wakeTalk(s, 1)?.lines]).toEqual([[], []]);
    s.r[1]!.alive = false;
    expect(wakeTalk(s, 1)?.lines).toEqual(WAKE_LINES.out);
    s.phase = PHASE_COUNTDOWN;
    expect(wakeTalk(s, 1)?.mood).toBe('greet');
    s.round = 2;
    expect(wakeTalk(s, 1)?.lines).toEqual([]);
  });

  it('tells its own round from the other one, and leaves the last to the words for the match', () => {
    const s = raceOf(3);
    s.phase = PHASE_ROUND_END;
    const lines = (winner: number): unknown => {
      s.roundWinner = winner;
      return [wakeTalk(s, 0)?.lines, wakeTalk(s, 1)?.lines];
    };
    expect(lines(0)).toEqual([WAKE_LINES.wonRound, WAKE_LINES.lostRound]);
    expect(lines(2)).toEqual([WAKE_LINES.others, WAKE_LINES.others]);
    expect(lines(-1)).toEqual([WAKE_LINES.nobody, WAKE_LINES.nobody]);
    s.r[0]!.points = s.target;
    expect(lines(0)).toEqual([[], []]);
    s.phase = PHASE_MATCH_END;
    s.matchWinner = 0;
    expect([wakeTalk(s, 0)?.mood, wakeTalk(s, 1)?.mood]).toEqual(['win', 'loss']);
  });

  it('has a voice only for a rider who is there, once the match is on', () => {
    const s = raceOf(2);
    for (const seat of [-1, 2, 0.5]) expect(wakeTalk(s, seat), String(seat)).toBeUndefined();
    s.phase = PHASE_SETUP;
    expect(wakeTalk(s, 1)).toBeUndefined();
  });
});
