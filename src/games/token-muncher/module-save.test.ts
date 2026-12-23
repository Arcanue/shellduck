import { describe, expect, it } from 'vitest';
import type { JsonValue, SeatInput } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { canonicalHash, runSimulation } from '../../engine/game/sim.js';
import { tokenMuncher } from './engine.js';
import type { TmInput } from './module-keymap.js';
import { deserializeTokenMuncher, serializeTokenMuncher } from './module-save.js';
import { drainTokenMuncher, initTokenMuncher, stepTokenMuncher, type TmGame } from './module-state.js';

const HARD = { seats: [{ kind: 'bot' as const, name: 'Bot', level: 'hard' as const }] };

/** A state from real play, `seconds` in, plus the inputs that would follow. */
function played(seed: number, seconds: number, level: 'easy' | 'normal' | 'hard' = 'hard'): TmGame {
  return runSimulation({ game: tokenMuncher, seed, steps: 60 * seconds, opts: { seats: [{ kind: 'bot', name: 'Bot', level }] } }).state;
}

/** Plays `steps` more with the hard bot from a fixed RNG, returning the hash after each step. */
function continueFrom(st: TmGame, steps: number): number[] {
  const rng = createRng(77);
  const out: number[] = [];
  for (let i = 0; i < steps; i++) {
    const input = tokenMuncher.bot?.(st, 0, 'hard', rng) ?? null;
    const inputs: SeatInput<TmInput>[] = input === null ? [] : [{ player: 0, input }];
    stepTokenMuncher(st, inputs);
    drainTokenMuncher(st);
    out.push(canonicalHash({ ...st, events: [], musicOn: true }));
  }
  return out;
}

const roundTrip = (st: TmGame): TmGame => deserializeTokenMuncher(JSON.parse(JSON.stringify(serializeTokenMuncher(st))) as JsonValue);

describe('token-muncher saves', () => {
  it('has nothing to save on the title screen or the game-over card', () => {
    expect(serializeTokenMuncher(initTokenMuncher(1, { mode: 'solo' }))).toBeNull();
    let over: TmGame | undefined;
    runSimulation({ game: tokenMuncher, seed: 1, steps: 60 * 70, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'easy' }] }, onStep: (s) => void (over ??= s.core.phase === 'over' ? structuredClone(s) : undefined) });
    expect(over).toBeDefined();
    expect(serializeTokenMuncher(over!)).toBeNull();
  });

  it('round-trips every savable phase exactly', () => {
    const phases = new Map<string, TmGame>();
    runSimulation({
      game: tokenMuncher,
      seed: 7,
      steps: 60 * 120,
      opts: HARD,
      onStep: (s) => {
        if (s.waiting) return;
        const key = `${s.core.phase}${s.core.frightT > 0 ? '+fright' : ''}${s.core.bonus !== null ? '+bonus' : ''}${s.core.popups.length > 0 ? '+popup' : ''}`;
        if (!phases.has(key)) phases.set(key, structuredClone(s));
      },
    });
    for (const want of ['ready', 'play', 'play+fright', 'dying', 'clear']) expect([...phases.keys()].some((k) => k.startsWith(want)), want).toBe(true);
    for (const [key, st] of phases) {
      const data = serializeTokenMuncher(st);
      expect(data, key).not.toBeNull();
      const back = roundTrip(st);
      expect(serializeTokenMuncher(back), key).toEqual(data);
      expect(back.core.maze.tiles, key).toEqual(st.core.maze.tiles);
      expect(back.paused).toBe(false);
    }
  });

  it('a restored run plays on exactly as the saved one would have', () => {
    for (const [seed, seconds] of [
      [21, 30],
      [7, 47],
      [229, 96],
    ] as const) {
      const a = played(seed, seconds);
      expect(serializeTokenMuncher(a)).not.toBeNull();
      const b = roundTrip(a);
      expect(continueFrom(b, 60 * 20)).toEqual(continueFrom(a, 60 * 20));
    }
  });

  it('a paused run comes back unpaused (the host holds it behind its own menu)', () => {
    const st = played(3, 10);
    st.paused = true;
    expect(roundTrip(st).paused).toBe(false);
  });

  describe('refuses what it cannot trust', () => {
    const good = serializeTokenMuncher(played(21, 30)) as { [k: string]: JsonValue };
    const core = good['core'] as { [k: string]: JsonValue };
    const bad = (patch: (save: { [k: string]: JsonValue }, core: { [k: string]: JsonValue }) => void): JsonValue => {
      const save = JSON.parse(JSON.stringify(good)) as { [k: string]: JsonValue };
      patch(save, save['core'] as { [k: string]: JsonValue });
      return save;
    };

    it('accepts the untouched save', () => {
      expect(() => deserializeTokenMuncher(good)).not.toThrow();
      expect(core['maze']).toBe(0);
    });

    it('a version 1 save of the old port (a different shape) is refused', () => {
      const old = { seed: 1, run: 0, board: 0, level: 1, score: 120, lives: 3, muncher: { tile: 300, dir: 'left' }, bugs: [], pellets: [] };
      expect(() => deserializeTokenMuncher(old as JsonValue)).toThrow();
      expect(() => deserializeTokenMuncher(null)).toThrow();
      expect(() => deserializeTokenMuncher([1, 2] as JsonValue)).toThrow();
    });

    const cases: [string, (s: { [k: string]: JsonValue }, c: { [k: string]: JsonValue }) => void][] = [
      ['a maze that does not match the level', (_s, c) => void (c['maze'] = 1)],
      ['a token where the maze has a wall', (_s, c) => void (c['tiles'] = (c['tiles'] as string[]).map((r, y) => (y === 0 ? `.${r.slice(1)}` : r)))],
      ['a short maze row', (_s, c) => void (c['tiles'] = (c['tiles'] as string[]).map((r, y) => (y === 3 ? r.slice(1) : r)))],
      ['an eaten count that disagrees with the maze', (_s, c) => void (c['eaten'] = (c['eaten'] as number) + 1)],
      ['the spark inside a wall', (_s, c) => void Object.assign(c['player'] as object, { x: 0, y: 0 })],
      ['a bug inside a wall', (_s, c) => void ((c['bugs'] as { [k: string]: JsonValue }[])[0]!['y'] = 0)],
      ['three bugs', (_s, c) => void (c['bugs'] = (c['bugs'] as JsonValue[]).slice(1))],
      ['an unknown bug state', (_s, c) => void ((c['bugs'] as { [k: string]: JsonValue }[])[1]!['state'] = 'flying')],
      ['the game-over phase', (_s, c) => void (c['phase'] = 'over')],
      ['no lives', (_s, c) => void (c['lives'] = 0)],
      ['a fractional score', (_s, c) => void (c['score'] = 10.5)],
      ['a NaN-like timer', (_s, c) => void (c['frightT'] = 'NaN')],
      ['a progress past one tile', (_s, c) => void ((c['player'] as { [k: string]: JsonValue })['acc'] = 1.5)],
      ['a bad direction', (_s, c) => void ((c['player'] as { [k: string]: JsonValue })['dir'] = 'north')],
      ['an unknown bonus kind', (_s, c) => void (c['collected'] = [99])],
      ['an unknown achievement', (s) => void (s['awarded'] = ['secret'])],
      ['a goal inside a wall', (s) => void (s['goal'] = 0)],
      ['a long trail', (s) => void (s['trail'] = Array.from({ length: 9 }, () => ({ x: 1, y: 1, dir: 'left', q: 0 })))],
      ['a popup with markup', (_s, c) => void (c['popups'] = [{ x: 1, y: 1, text: '\u001b[2J', color: '#FFFFFF', t: 100, born: 0 }])],
    ];
    for (const [name, patch] of cases) {
      it(`refuses ${name}`, () => {
        expect(() => deserializeTokenMuncher(bad(patch))).toThrow(/save/);
      });
    }
  });
});
