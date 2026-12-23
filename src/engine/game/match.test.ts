import { describe, expect, it } from 'vitest';
import type { GameOpts, SeatInfo } from '../contracts/index.js';
import { createRng, validateGame } from '../contracts/index.js';
import { botRngSeed, createMatch, restartSeed, usesStrictInputs } from './match.js';
import { duel, turnGame, walker } from './testing/toy-games.js';

const seats = (...kinds: SeatInfo['kind'][]): SeatInfo[] => kinds.map((kind, i) => ({ kind, name: `P${i}`, ...(kind === 'bot' ? { level: 'hard' as const } : {}) }));
const opts = (s: SeatInfo[], options: GameOpts['options'] = {}): GameOpts => ({ mode: 'solo', seats: s, viewport: { width: 80, height: 24 }, options, perks: [] });

describe('toy games', () => {
  it('are valid modules', () => {
    expect(validateGame(walker)).toEqual([]);
    expect(validateGame(turnGame)).toEqual([]);
    expect(validateGame(duel)).toEqual([]);
  });
});

describe('createMatch()', () => {
  it('inits deterministically and counts frames from 0', () => {
    const m = createMatch({ game: walker, seed: 5, opts: opts(seats('local')) });
    expect(m.frame).toBe(0);
    expect(m.state.ticks).toBe(0);
    m.step();
    m.step();
    expect(m.frame).toBe(2);
    expect(m.state.ticks).toBe(2);
  });

  it('orders inputs by seat, then arrival: queued, sampled, scripted, bot', () => {
    const m = createMatch({ game: walker, seed: 1, opts: opts(seats('local', 'bot')) });
    m.queue(0, 'jump');
    m.queue(0, 'left');
    expect(m.queued).toBe(2);
    m.step({ sampled: { player: 0, input: 'right' }, scripted: [{ player: 1, input: 'jump' }, { player: 0, input: 'jump' }] });
    const [botMove] = m.state.log.filter((l) => l.startsWith('0:1:') && !l.endsWith('jump'));
    expect(m.state.log).toEqual(['0:0:jump', '0:0:left', '0:0:right', '0:0:jump', '0:1:jump', botMove]);
    expect(m.queued).toBe(0);
    expect(m.lastInputs.map((i) => i.player)).toEqual([0, 0, 0, 0, 1, 1]);
  });

  it('drops null samples and keeps nulls from bots out', () => {
    const m = createMatch({ game: walker, seed: 1, opts: opts(seats('local')) });
    m.step({ sampled: { player: 0, input: null } });
    expect(m.state.log).toEqual([]);
    expect(m.lastInputs).toEqual([]);
  });

  it('drives bot and provider seats from a host-owned RNG derived from the seed', () => {
    const a = createMatch({ game: walker, seed: 9, opts: opts(seats('local', 'bot')) });
    const b = createMatch({ game: walker, seed: 9, opts: opts(seats('local', 'provider')) });
    for (let i = 0; i < 20; i++) {
      a.step();
      b.step();
    }
    expect(a.botSeats).toEqual([1]);
    expect(b.botSeats).toEqual([1]);
    expect(a.state.log).toEqual(b.state.log);
    // The bot's choices are exactly the stream of the documented seed.
    const rng = createRng(botRngSeed(9, 1));
    const expected = Array.from({ length: 20 }, (_, f) => `${f}:1:${rng.chance(0.5) ? 'left' : 'right'}`);
    expect(a.state.log).toEqual(expected);
  });

  it('leaves remote seats alone and can switch bots off', () => {
    const m = createMatch({ game: walker, seed: 9, opts: opts(seats('local', 'remote')) });
    m.step();
    expect(m.botSeats).toEqual([]);
    const off = createMatch({ game: walker, seed: 9, opts: opts(seats('bot', 'bot')), bots: false });
    off.step();
    expect(off.state.log).toEqual([]);
  });

  it('gives lockstep/rollback games exactly one input per seat, neutral when missing', () => {
    expect(usesStrictInputs(duel)).toBe(true);
    expect(usesStrictInputs(walker)).toBe(false);
    const m = createMatch({ game: duel, seed: 3, opts: opts(seats('local', 'remote')) });
    expect(m.strictInputs).toBe(true);
    m.step();
    expect(m.lastInputs).toEqual([
      { player: 0, input: 0 },
      { player: 1, input: 0 },
    ]);
    m.queue(0, 1);
    m.step({ sampled: { player: 0, input: 2 }, scripted: [{ player: 1, input: 4 }, { player: 7, input: 1 }] });
    expect(m.lastInputs).toEqual([
      { player: 0, input: 2 },
      { player: 1, input: 4 },
    ]);
  });

  it('drains events after every step', () => {
    const m = createMatch({ game: walker, seed: 1, opts: opts(seats('local'), { endAt: 2 }) });
    m.queue(0, 'jump');
    expect(m.step()).toEqual([
      { type: 'music', track: 'bgm.arcade' },
      { type: 'cue', cue: 'sfx.jump', pitch: 1 },
    ]);
    expect(m.step()).toEqual([{ type: 'result', outcome: 'complete', scores: [10] }]);
    expect(m.step()).toEqual([]);
  });

  it('continues from a save at its frame', () => {
    const m = createMatch({ game: walker, seed: 1, opts: opts(seats('local')), restore: { data: { x: 4, jumps: 2, ticks: 50 }, frame: 50 } });
    expect(m.frame).toBe(50);
    expect(m.state.x).toBe(4);
    expect(() => createMatch({ game: duel, seed: 1, opts: opts(seats('local', 'bot')), restore: { data: null, frame: 0 } })).toThrow(/deserialize/);
    expect(() => createMatch({ game: walker, seed: 1, opts: opts(seats('local')), restore: { data: {}, frame: -1 } })).toThrow(RangeError);
  });

  it('clearQueue() drops pending inputs', () => {
    const m = createMatch({ game: walker, seed: 1, opts: opts(seats('local')) });
    m.queue(0, 'jump');
    m.clearQueue();
    m.step();
    expect(m.state.jumps).toBe(0);
  });
});

describe('seed derivations', () => {
  it('are stable, distinct per seat and per restart', () => {
    expect(botRngSeed(1, 0)).toBe(botRngSeed(1, 0));
    expect(botRngSeed(1, 0)).not.toBe(botRngSeed(1, 1));
    expect(botRngSeed(1, 0)).not.toBe(botRngSeed(2, 0));
    expect(restartSeed(1, 1)).not.toBe(restartSeed(1, 2));
    expect(restartSeed(1, 1)).toBe(restartSeed(1, 1));
    // Pinned: these feed recorded bot replays, so a change here must bump every game's simAbi.
    expect(botRngSeed(42, 1)).toMatchInlineSnapshot(`674171252`);
    expect(restartSeed(42, 1)).toMatchInlineSnapshot(`2569769450`);
  });
});
