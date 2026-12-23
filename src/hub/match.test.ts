/** A match with a friend as a game for the hub: what its game says about the friend, and who the friend is. */

import { describe, expect, it } from 'vitest';

import { chess } from '../games/chess/engine.js';
import { CHESS_NET } from '../games/chess/module-net.js';
import { rps } from '../games/rps/engine.js';
import { RPS_NET } from '../games/rps/module-net.js';
import type { NetScreen } from '../net/games/index.js';
import { choiceMatch, turnMatch, type ScreenMatch } from '../net/games/testkit.js';
import { matchGame, type MatchGame } from './match.js';
import { lanMatch, type LanMatchFriend } from './net/match.js';

const FRIEND: LanMatchFriend = { duck: () => ({ stage: 'grown' }), send: () => undefined, onSay: () => () => undefined };

/** Both ends of a match as the two hubs play it. */
function games(x: ScreenMatch<never>, friend?: LanMatchFriend): readonly MatchGame[] {
  const tables = [x.m.hostTable, x.m.guestTables[0]!] as const;
  return (x.screens as readonly NetScreen<unknown, unknown>[]).map((screen, i) => matchGame(lanMatch({ id: 'x', title: 'X' }, x.links[i]!, screen, () => tables[i]!.state, friend), { giveUp: () => undefined, leave: () => undefined }));
}
/** What the friend feels, as each end shows it. */
const friendFeels = (both: readonly MatchGame[]): (string | undefined)[] => both.map((g, i) => g.module.talk?.({} as never, 1 - i)?.mood);

describe('the friend across the table', () => {
  it('is there when their Shellduck knows the chat, and not when it does not', () => {
    const x = turnMatch(chess, CHESS_NET);
    expect(games(x as never, FRIEND)[0]!.friend).toBe(FRIEND);
    expect('friend' in games(x as never)[0]!).toBe(false);
  });

  it('is moved by the game in the picture, each end from its own side', () => {
    const x = turnMatch(chess, CHESS_NET);
    const both = games(x as never, FRIEND);
    x.run(10);
    expect(friendFeels(both)).toEqual(x.screens.map((s, i) => chess.talk!(s.state, 1 - i)!.mood));
    expect(friendFeels(both)).toEqual(['greet', 'greet']);
  });

  it('wins or loses by the end the table knows, also one the game does not', () => {
    const x = turnMatch(chess, CHESS_NET);
    const both = games(x as never, FRIEND);
    x.links[1]!.forfeit();
    expect(x.runUntil(() => x.links.every((l) => l.ended !== undefined))).toBe(true);
    // The guest gave up: to the host its friend has lost, to the guest its friend has won.
    expect(friendFeels(both)).toEqual(['loss', 'win']);

    // Nobody won: nobody looks like it.
    const y = turnMatch(chess, CHESS_NET);
    const none = games(y as never, FRIEND);
    y.links[0]!.abort('desync');
    y.run(60);
    expect(y.links[0]!.ended!.winner).toBeUndefined();
    expect(friendFeels(none)[0]).toBeUndefined();
  });

  it('gives nothing away of a throw before both hands are out, only that it is made', () => {
    const shown = [0, 1, 2].map((move) => {
      const x = choiceMatch(rps, RPS_NET);
      const both = games(x as never, FRIEND);
      x.run(30);
      x.screens[1]!.input({ kind: 'throw', move } as never);
      const seen: string[] = [];
      for (let i = 0; i < 60; i++) {
        x.run(1);
        seen.push(JSON.stringify(both[0]!.module.talk!({} as never, 1)));
      }
      expect(x.screens[0]!.state).toMatchObject({ phase: 'choose', locked: [false, true] });
      return seen;
    });
    expect(shown[1]).toEqual(shown[0]);
    expect(shown[2]).toEqual(shown[0]);
  });
});
