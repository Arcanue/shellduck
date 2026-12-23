import { describe, expect, it } from 'vitest';
import { Mode, Phase, type SplashState } from './rules.js';
import { SPLASH_LINES, splashTalk } from './talk.js';
import { startedMatch } from './testing.js';

const moods = (s: SplashState): readonly (string | undefined)[] => s.ducks.map((_, i) => splashTalk(s, i)?.mood);

describe('what a duck in the pond says', () => {
  it('greets before the first round, is quiet while it swims and says when it is out', () => {
    const s = startedMatch({ ducks: 2 });
    expect(moods(s).slice(0, 2)).toEqual(['greet', 'greet']);
    s.phase = Phase.Play;
    expect(splashTalk(s, 1)?.lines).toEqual([]);
    s.ducks[1]!.alive = 0;
    expect(splashTalk(s, 1)?.lines).toEqual(SPLASH_LINES.out);
    // In Party a soaked duck swims on in a moment.
    s.mode = Mode.Party;
    expect(splashTalk(s, 1)?.lines).toEqual([]);
  });

  it('tells its own round from the other one, and from one that neither of the two won', () => {
    const s = startedMatch({ ducks: 3, bestOf: 5 });
    s.phase = Phase.RoundOver;
    const lines = (winner: number): unknown => {
      s.roundWinner = winner;
      return [splashTalk(s, 0)?.lines, splashTalk(s, 1)?.lines];
    };
    expect(lines(1)).toEqual([SPLASH_LINES.lostRound, SPLASH_LINES.wonRound]);
    expect(lines(2)).toEqual([SPLASH_LINES.others, SPLASH_LINES.others]);
    expect(lines(-1)).toEqual([SPLASH_LINES.nobody, SPLASH_LINES.nobody]);
  });

  it('leaves the last round to the words for the match', () => {
    const s = startedMatch({ ducks: 2, bestOf: 3 });
    s.phase = Phase.RoundOver;
    s.roundWinner = 0;
    s.ducks[0]!.wins = 2;
    expect(splashTalk(s, 1)?.lines).toEqual([]);
    s.phase = Phase.MatchOver;
    s.matchWinner = 0;
    expect(moods(s).slice(0, 2)).toEqual(['win', 'loss']);
  });

  it('has a voice only for a duck that is there, once the match is on', () => {
    const s = startedMatch({ ducks: 2 });
    for (const seat of [-1, 2, 3, 0.5]) expect(splashTalk(s, seat), String(seat)).toBeUndefined();
    s.phase = Phase.Setup;
    expect(splashTalk(s, 1)).toBeUndefined();
  });
});
