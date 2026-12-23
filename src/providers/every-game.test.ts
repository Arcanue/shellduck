/**
 * Every game of the catalog that can seat Claude or Codex, played to the end with a provider in
 * every opponent seat and the game's own bot in the player's. The provider is a function here: no
 * CLI, no model. What a game tells it goes through the real prompt builder, so a list too long to
 * send, a label cut short or two moves that read the same show up for the game that has them.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { canSeatProvider, seatsFor } from '../engine/app/seats.js';
import { createRng, type AnyGameModule, type GameOpts, type MoveRequest, type OpponentProvider, type SeatInfo } from '../engine/contracts/index.js';
import { createMatch } from '../engine/game/index.js';
import { ENGINE_GAMES } from '../games/catalog.js';
import { MAX_LABEL_CHARS, MAX_STATE_CHARS, buildMovePrompt, listedCandidates } from './prompt.js';
import { createSeatDriver, MATCH_TOKEN_BUDGET, type SeatDriver, type SeatDriverEvent } from './seat-driver.js';

/** What a CLI's own instructions and answer cost on top of the prompt, per move (docs/research: 4 characters a token). */
const OVERHEAD_TOKENS = 200;
/** Steps after which a match is stuck (30 minutes at 60 Hz). */
const MAX_STEPS = 60 * 60 * 30;
/** What a person presses, a second apart (the last one again and again), where only a person can start the match or send a card away. */
const OPENING: Readonly<Record<string, readonly unknown[]>> = {
  'splat-standoff': [{ kind: 'help', cmd: 'skip' }, { kind: 'next' }],
  'bread-lobbers': [{ kind: 'next' }],
};

let drivers: SeatDriver<unknown, unknown>[] = [];
afterEach(async () => {
  for (const d of drivers.splice(0)) await d.close();
});

function scripted(requests: MoveRequest[], pick: (n: number, of: number) => number): OpponentProvider {
  return {
    id: 'test.rival',
    name: 'Rival',
    probe: async () => ({ ok: true, models: [] }),
    startMatch: async () => ({
      decide: async (request) => {
        requests.push(request);
        const listed = listedCandidates(request.candidates);
        return { choiceId: listed[pick(requests.length, listed.length)]!.id, tokens: 0 };
      },
      close: async () => undefined,
    }),
  };
}

const games: { readonly id: string; readonly game: AnyGameModule }[] = [];
for (const entry of ENGINE_GAMES) {
  const game = await entry.load();
  if (canSeatProvider(game)) games.push({ id: entry.meta.id, game });
}

it('the games with an AI rival', () => {
  expect(games.map((g) => g.id)).toEqual(['tic-tac-toe', 'splat-standoff', 'chess', 'four-in-a-row', 'rps', 'hangman', 'bread-lobbers', 'quack-bluff', 'pond-push']);
});

describe.each(games)('$id', ({ game }) => {
  it.each([
    ['its best move each time', () => 0],
    ['any move on the list', (n: number, of: number) => (n * 7919) % of],
  ] as const)('a provider that takes %s plays a whole match', { timeout: 120_000 }, async (_, pick) => {
    const base = seatsFor(game.meta, { provider: 'test.rival', name: 'Rival' });
    const opening = OPENING[game.meta.id];
    const seats: readonly SeatInfo[] = opening !== undefined ? base.seats : base.seats.map((s, i) => (i === 0 ? { kind: 'bot', name: 'You', level: 'normal' } : s));
    const rng = createRng(5);
    const requests: MoveRequest[] = [];
    const events: SeatDriverEvent[] = [];
    const driver = createSeatDriver({ game, seats, provider: () => scripted(requests, pick), onEvent: (e) => events.push(e) });
    drivers.push(driver);
    const opts: GameOpts = { mode: 'vs-ai', seats, viewport: { width: 120, height: 40 }, options: {}, perks: [] };
    const match = createMatch({ game: driver.game, seed: 11, opts });
    let ended = false;
    let steps = 0;
    for (; steps < MAX_STEPS && !ended; steps++) {
      const own = opening === undefined ? null : steps % 60 === 59 ? opening[Math.min(opening.length, Math.ceil(steps / 60)) - 1] : game.bot!(match.state, 0, 'normal', rng);
      for (const e of match.step({ scripted: own === null ? [] : [{ player: 0, input: own }] })) if (e.type === 'result') ended = true;
      if (driver.asking > 0) await new Promise((r) => setImmediate(r));
    }
    expect(ended, `an end within ${MAX_STEPS} steps, after ${requests.length} questions`).toBe(true);
    expect(events.filter((e) => e.type === 'fallback' || e.type === 'off')).toEqual([]);
    expect(requests.length).toBeGreaterThan(0);

    let characters = 0;
    for (const r of requests) {
      const listed = listedCandidates(r.candidates);
      expect(new Set(r.candidates.map((c) => c.id)).size, 'every id once').toBe(r.candidates.length);
      expect(new Set(listed.map((c) => c.label)).size, `every label once: ${listed.map((c) => c.label).join(' | ')}`).toBe(listed.length);
      expect(Math.max(...listed.map((c) => c.label.length)), 'labels are not cut').toBeLessThanOrEqual(MAX_LABEL_CHARS);
      expect(r.publicState.length, 'the position is not cut').toBeLessThanOrEqual(MAX_STATE_CHARS);
      expect(r.publicState.trim()).not.toBe('');
      characters += buildMovePrompt(r).length;
    }
    // A warm session is one conversation, but its context is cached: what counts is what is new.
    expect(characters / 4 + requests.length * OVERHEAD_TOKENS, `${requests.length} questions`).toBeLessThan(MATCH_TOKEN_BUDGET);
  });
});
