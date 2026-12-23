// Pond Push's achievement goes to the person in a local match: Last Duck Floating (win with a single
// duck left on the ice). Previews and LAN matches award none.
import { describe, expect, it } from 'vitest';
import type { GameEvent, PlayMode } from '../../engine/contracts/index.js';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { pondPush } from './engine.js';
import { ACHIEVEMENT, drainPond, duckIndex, initPond, stepPond, type PondState } from './module-state.js';
import { FALL_FRAMES } from './physics.js';

const SEATS = [
  { kind: 'local' as const, name: 'You' },
  { kind: 'bot' as const, name: 'Bot', level: 'normal' as const },
];

/** A floe where seat `winner` keeps `left` ducks and the other seat has none; then play to the end. */
function finish(left: number, winner: number, mode: PlayMode | 'attract' = 'vs-ai'): GameEvent[] {
  const st: PondState = initPond(4, { mode, seats: SEATS, options: { planSeconds: 5 } });
  for (let p = 0; p < 2; p++) {
    for (let k = 0; k < st.ducksPer; k++) {
      const d = st.ducks[duckIndex(st, p, k)]!;
      if (p === winner && k < left) continue;
      d.alive = false;
      d.fall = FALL_FRAMES;
    }
  }
  const events: GameEvent[] = [];
  for (let i = 0; i < 2000 && st.phase !== 'over'; i++) {
    stepPond(st, st.phase === 'plan' ? [0, 1].map((p) => ({ player: p, input: { kind: 'lock' as const } })) : []);
    events.push(...drainPond(st));
  }
  expect(st.winner).toBe(winner);
  return events;
}

const ids = (events: readonly GameEvent[]): string[] => events.flatMap((e) => (e.type === 'achievement' ? [e.id] : []));

describe('pond-push achievements', () => {
  it('every hub-evaluated rule fires from the events of real play (its bot in your seat)', () => {
    const tapes = [3, 8, 12].map((seed) => playTape({ game: pondPush, seed, foe: 'easy', options: { players: 2 } }));
    expect(silentRules('pond-push', ACHIEVEMENTS, tapes)).toEqual([]);
  });

  it('lists it for the duck store', () => {
    expect(pondPush.events?.achievements?.map((a) => a.id)).toContain(ACHIEVEMENT.lastDuck);
  });

  it('Last Duck Floating: you win with one duck on the ice', () => {
    expect(ids(finish(1, 0))).toEqual([ACHIEVEMENT.lastDuck]);
  });

  it('not with two ducks left, not for a bot, not in a preview or a LAN match', () => {
    expect(ids(finish(2, 0))).toEqual([]);
    expect(ids(finish(1, 1))).toEqual([]);
    expect(ids(finish(1, 0, 'lan'))).toEqual([]);
    expect(ids(finish(1, 0, 'attract'))).toEqual([]);
  });
});
