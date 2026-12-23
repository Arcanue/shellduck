import { describe, expect, it } from 'vitest';
import { defineGame, validateGame, validateGameMeta, type GameMeta, type GameModule } from './game.js';
import { createRng } from './rng.js';

const meta: GameMeta = {
  id: 'coin-flip',
  title: 'Coin Flip',
  tagline: 'Heads or tails.',
  kind: 'quick',
  pacing: 'turn-based',
  players: { min: 1, max: 2 },
  modes: ['solo', 'vs-ai'],
  net: 'local',
  simHz: 30,
  minTier: 'C',
  needsReleaseEvents: false,
  minCols: 20,
  minRows: 8,
  simAbi: 'coin-flip/1',
  saveVersion: 1,
};

interface State {
  readonly rng: Uint32Array;
  heads: number;
  flips: number;
}

/** A complete toy game, also a compile-time check that the contract is implementable. */
const coinFlip = defineGame<State, 'flip'>({
  meta,
  init: (seed) => ({ rng: createRng(seed).snapshot(), heads: 0, flips: 0 }),
  step(state, inputs) {
    const rng = createRng(state.rng);
    for (const _ of inputs) {
      state.flips++;
      if (rng.chance(0.5)) state.heads++;
    }
  },
  render(state, view, ctx) {
    view.text(0, 0, `${state.heads}/${state.flips}`, { fg: ctx.theme.text.primary });
  },
  input: (ev) => (ev.type === 'key' && ev.action === 'press' && ev.key === 'space' ? 'flip' : null),
  bot: () => 'flip',
  demo: { kind: 'bot', seeds: [1, 2, 3] },
});

describe('validateGameMeta()', () => {
  it('accepts valid metadata', () => {
    expect(validateGameMeta(meta)).toEqual([]);
  });

  it('rejects ids that are not kebab-case', () => {
    for (const id of ['Coin', 'coin_flip', '-coin', 'coin-', '9lives', '', 'a'.repeat(33)]) {
      expect(validateGameMeta({ ...meta, id })).not.toEqual([]);
    }
    expect(validateGameMeta({ ...meta, id: 'tic-tac-toe2' })).toEqual([]);
  });

  it('checks players, modes and net class agree', () => {
    expect(validateGameMeta({ ...meta, modes: ['solo'], players: { min: 2, max: 1 } })).toEqual(['players.max must be an integer ≥ players.min']);
    expect(validateGameMeta({ ...meta, modes: [] })).toHaveLength(1);
    expect(validateGameMeta({ ...meta, players: { min: 1, max: 1 }, modes: ['solo', 'vs-ai'] })).toHaveLength(1);
    expect(validateGameMeta({ ...meta, players: { min: 1, max: 1 }, modes: ['solo'] })).toEqual([]);
    expect(validateGameMeta({ ...meta, modes: ['lan'] })).toEqual(["lan mode needs a net class other than 'local'"]);
  });

  it("allows minTier 'D' only for keyboard-only turn-based games", () => {
    expect(validateGameMeta({ ...meta, minTier: 'D' })).toEqual([]);
    expect(validateGameMeta({ ...meta, minTier: 'D', pacing: 'realtime' })).toEqual(["minTier 'D' is only for turn-based games"]);
    expect(validateGameMeta({ ...meta, minTier: 'D', needsReleaseEvents: true })).toEqual(["minTier 'D' cannot need release events"]);
  });

  it('requires an ASCII form for the icon', () => {
    expect(validateGameMeta({ ...meta, icon: { g0: '@', g2: '◉' } })).toEqual([]);
    expect(validateGameMeta({ ...meta, icon: { g0: '()', g3: '🦆' } })).toEqual([]);
    expect(validateGameMeta({ ...meta, icon: { g0: '◉' } })).toEqual(['icon.g0 must be one or two printable ASCII characters']);
    expect(validateGameMeta({ ...meta, icon: { g0: 'abc' } })).toHaveLength(1);
  });

  it('checks numeric fields', () => {
    expect(validateGameMeta({ ...meta, simHz: 0 })).toHaveLength(1);
    expect(validateGameMeta({ ...meta, simHz: 30.5 })).toHaveLength(1);
    expect(validateGameMeta({ ...meta, minCols: 0 })).toHaveLength(1);
    expect(validateGameMeta({ ...meta, saveVersion: 0 })).toHaveLength(1);
    expect(validateGameMeta({ ...meta, simAbi: ' ' })).toHaveLength(1);
  });
});

describe('validateGame()', () => {
  it('accepts a complete module', () => {
    expect(validateGame(coinFlip)).toEqual([]);
  });

  it('requires bot() for vs-ai and bot demos', () => {
    const { bot: _bot, ...rest } = coinFlip;
    expect(validateGame(rest)).toEqual(["a 'bot' demo needs bot()", 'vs-ai mode needs bot()']);
  });

  it('requires paired snapshot/restore and serialize/deserialize', () => {
    expect(validateGame({ ...coinFlip, snapshot: () => new Uint8Array() })).toEqual(['snapshot() and restore() come together']);
    expect(validateGame({ ...coinFlip, serialize: () => null })).toEqual(['serialize() and deserialize() come together']);
  });

  it('requires the rollback toolkit for lockstep and rollback games', () => {
    const problems = validateGame({ ...coinFlip, meta: { ...meta, net: 'rollback' } });
    // hash() is optional: the host falls back to hash32(snapshot(state)).
    expect(problems).toEqual(['rollback netcode needs codec', 'rollback netcode needs sample', 'rollback netcode needs snapshot', 'rollback netcode needs restore']);
  });

  it('requires candidates() and publicState() together, for turn-based games only', () => {
    const candidates = (): readonly [] => [];
    expect(validateGame({ ...coinFlip, candidates })).toEqual(['candidates() and publicState() come together']);
    expect(validateGame({ ...coinFlip, candidates, publicState: () => '' })).toEqual([]);
    expect(validateGame({ ...coinFlip, meta: { ...meta, pacing: 'realtime' }, candidates, publicState: () => '' })).toEqual(['candidates() is for turn-based games only']);
  });

  it('accepts replay demos with recordings, and needs no bot() for them', () => {
    const replay = { kind: 'replay', recordings: [{ seed: 7, inputs: [{ frame: 0, player: 0, input: 'flip' }] }] } as const;
    const { bot: _bot, ...noBot } = coinFlip;
    expect(validateGame({ ...noBot, meta: { ...meta, modes: ['solo'] }, demo: replay })).toEqual([]);
    expect(validateGame({ ...coinFlip, demo: { kind: 'replay', recordings: [] } })).toEqual(['demo.recordings is empty']);
  });

  it('requires demo seeds for animated demos', () => {
    expect(validateGame({ ...coinFlip, demo: { kind: 'bot', seeds: [] } })).toEqual(['demo.seeds is empty']);
    expect(validateGame({ ...coinFlip, demo: { kind: 'static' } })).toEqual([]);
  });
});

describe('the toy game', () => {
  it('is deterministic in its seed', () => {
    const run = (seed: number): State => {
      const s = coinFlip.init(seed, { mode: 'solo', seats: [], viewport: { width: 20, height: 8 }, options: {}, perks: [] });
      for (let f = 0; f < 50; f++) coinFlip.step(s, [{ player: 0, input: 'flip' }], f);
      return s;
    };
    expect(run(5)).toEqual(run(5));
    const outcomes = new Set([5, 6, 7, 8, 9].map((seed) => run(seed).heads));
    expect(outcomes.size).toBeGreaterThan(1);
  });

  it('is a valid GameModule', () => {
    const asModule: GameModule<State, 'flip'> = coinFlip;
    expect(asModule.meta.id).toBe('coin-flip');
  });
});
