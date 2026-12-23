// Quack Bluff's achievements go to the person in a local match: Poker Bill (a called bid of yours
// stands with not one matching die of your own) and Last Cup Standing (win at a table of four or
// more). Previews and LAN matches award none.
import { describe, expect, it } from 'vitest';
import type { GameEvent, PlayMode, SeatInfo } from '../../engine/contracts/index.js';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { quackBluff } from './engine.js';
import type { QbGame, QbInput } from './state.js';
import { ACHIEVEMENT, drainQb, newQb, stepQb } from './step.js';

const SEATS: SeatInfo[] = [
  { kind: 'local', name: 'You' },
  { kind: 'bot', name: 'Bot', level: 'normal' },
];

function table(n: number, mode: PlayMode | 'attract' = 'vs-ai'): QbGame {
  const st = newQb(3, { mode, seats: SEATS, options: { table: n } });
  while (st.phase === 'roll') stepQb(st, []);
  drainQb(st);
  return st;
}

function play(st: QbGame, moves: [number, QbInput][]): GameEvent[] {
  const events: GameEvent[] = [];
  for (const [p, input] of moves) {
    stepQb(st, [{ player: p, input }]);
    events.push(...drainQb(st));
  }
  for (let i = 0; i < 400 && st.phase === 'reveal'; i++) {
    stepQb(st, []);
    events.push(...drainQb(st));
  }
  return events;
}

const ids = (events: readonly GameEvent[]): string[] => events.flatMap((e) => (e.type === 'achievement' ? [e.id] : []));

describe('quack-bluff achievements', () => {
  it('every hub-evaluated rule fires from the events of real play (its bot in your seat, at a table of six)', () => {
    const tapes = [1, 2].map((seed) => playTape({ game: quackBluff, seed, foe: 'easy', options: { table: 6 } }));
    expect(silentRules('quack-bluff', ACHIEVEMENTS, tapes)).toEqual([]);
  });

  it('lists them for the duck store', () => {
    expect(quackBluff.events?.achievements?.map((a) => a.id)).toEqual(expect.arrayContaining([ACHIEVEMENT.pokerBill, ACHIEVEMENT.lastCup]));
  });

  it('Poker Bill: your bid on 6s is called and stands while you hold no 6 and no wild one', () => {
    const st = table(2);
    expect(st.person).toBe(0);
    st.dice = [
      [2, 2, 3, 3, 4],
      [1, 5, 6, 6, 6],
    ];
    st.turn = 0;
    const events = play(st, [
      [0, { kind: 'bid', qty: 2, face: 6 }],
      [1, { kind: 'call' }],
    ]);
    expect(st.call?.bidStood).toBe(true);
    expect(ids(events)).toEqual([ACHIEVEMENT.pokerBill]);
  });

  it('no Poker Bill with a matching die of your own, nor for a bot, a preview or a LAN match', () => {
    const own = table(2);
    own.dice = [
      [2, 2, 3, 3, 6],
      [1, 5, 6, 6, 6],
    ];
    own.turn = 0;
    expect(ids(play(own, [[0, { kind: 'bid', qty: 2, face: 6 }], [1, { kind: 'call' }]]))).toEqual([]);
    const bot = table(2);
    bot.dice = [
      [1, 5, 6, 6, 6],
      [2, 2, 3, 3, 4],
    ];
    bot.turn = 1;
    expect(ids(play(bot, [[1, { kind: 'bid', qty: 2, face: 6 }], [0, { kind: 'call' }]]))).toEqual([]);
    for (const mode of ['lan', 'attract'] as const) {
      const st = table(2, mode);
      expect(st.person).toBe(-1);
      st.dice = [
        [2, 2, 3, 3, 4],
        [1, 5, 6, 6, 6],
      ];
      st.turn = 0;
      expect(ids(play(st, [[0, { kind: 'bid', qty: 2, face: 6 }], [1, { kind: 'call' }]])), mode).toEqual([]);
    }
  });

  it('Last Cup Standing: you win at a table of four, not of two', () => {
    for (const n of [4, 2]) {
      const st = table(n);
      st.counts = st.counts.map((_, p) => (p === 0 ? 2 : p === 1 ? 1 : 0));
      st.dice = st.counts.map((c, p) => (p === 0 ? [4, 4] : p === 1 ? [2] : []).slice(0, c));
      st.out = Array.from({ length: n - 2 }, (_, k) => k + 2);
      st.turn = 0;
      st.starter = 0;
      const events = play(st, [
        [0, { kind: 'bid', qty: 2, face: 4 }],
        [1, { kind: 'call' }],
      ]);
      expect(st.winner, `table ${n}`).toBe(0);
      expect(ids(events), `table ${n}`).toEqual(n >= 4 ? [ACHIEVEMENT.lastCup] : []);
    }
  });
});
