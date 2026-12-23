import { describe, expect, it } from 'vitest';
import type { TalkCue } from '../../engine/contracts/index.js';
import { Phase } from './data.js';
import { modeIndex } from './modes.js';
import { Screen, initBrawl, type BrawlState } from './module-state.js';
import { BRAWL_LINES, brawlTalk } from './talk.js';

const inFight = (change: (s: BrawlState) => void = () => {}): BrawlState => {
  const s = initBrawl(1, { options: { start: 'fight' } });
  change(s);
  return s;
};
const both = (s: BrawlState): readonly (TalkCue | undefined)[] => [brawlTalk(s, 0), brawlTalk(s, 1)];

describe('what a fighter says', () => {
  it('greets before the first round and is quiet while they fight', () => {
    const intro = inFight();
    expect(intro.fight.phase).toBe(Phase.INTRO);
    expect(both(intro).map((c) => c?.mood)).toEqual(['greet', 'greet']);
    const on = inFight((s) => (s.fight.phase = Phase.FIGHT));
    expect(both(on).map((c) => c?.lines)).toEqual([[], []]);
    // The second round begins without another hello.
    expect(both(inFight((s) => (s.fight.round = 2))).map((c) => c?.lines)).toEqual([[], []]);
  });

  it('says who took the round, and the match only when it is won', () => {
    const down = inFight((s) => {
      s.fight.phase = Phase.KO;
      s.fight.roundWinner = 1;
      s.fight.p[1].wins = 1;
    });
    expect(both(down).map((c) => c?.lines)).toEqual([BRAWL_LINES.lostRound, BRAWL_LINES.wonRound]);
    down.fight.p[1].wins = 2;
    const [lost, won] = both(down);
    expect([lost?.mood, won?.mood]).toEqual(['loss', 'win']);
    // The same words on the result screen: the cue keeps its name.
    down.fight.phase = Phase.MATCH_END;
    down.screen = Screen.RESULT;
    expect(both(down).map((c) => c?.id)).toEqual([lost?.id, won?.id]);
    down.fight.p[0].wins = 2;
    expect(both(down).map((c) => c?.mood)).toEqual(['draw', 'draw']);
  });

  it('has no words in the menus, for a dummy, or in the demo', () => {
    expect(both(initBrawl(1))).toEqual([undefined, undefined]);
    for (const mode of ['training', 'lesson']) expect(both(inFight((s) => (s.mode = modeIndex(mode)))), mode).toEqual([undefined, undefined]);
    expect(both(initBrawl(1, { mode: 'attract' }))).toEqual([undefined, undefined]);
    expect(brawlTalk(inFight(), 2)).toBeUndefined();
  });
});
