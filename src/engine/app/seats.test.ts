import { describe, expect, it } from 'vitest';

import { DEFAULT_BOT_NAME, defaultSeats } from './seats.js';

describe('defaultSeats', () => {
  it("names bot seats 'Bot', never the duck's default name (D7)", () => {
    expect(DEFAULT_BOT_NAME).toBe('Bot');
    expect(defaultSeats({ modes: ['vs-ai'], players: { min: 2, max: 2 } }).seats[1]?.name).toBe('Bot');
  });

  it('seats one local player for a solo game', () => {
    expect(defaultSeats({ modes: ['solo'], players: { min: 1, max: 1 } })).toEqual({ mode: 'solo', seats: [{ kind: 'local', name: 'You' }] });
  });

  it('seats you against a bot for a vs-ai game (Tic-Tac-Toe)', () => {
    expect(defaultSeats({ modes: ['vs-ai'], players: { min: 2, max: 2 } })).toEqual({
      mode: 'vs-ai',
      seats: [
        { kind: 'local', name: 'You' },
        { kind: 'bot', name: DEFAULT_BOT_NAME, level: 'normal' },
      ],
    });
    expect(defaultSeats({ modes: ['vs-ai', 'lan'], players: { min: 2, max: 2 } }, { level: 'hard', name: 'Ada' }).seats).toEqual([
      { kind: 'local', name: 'Ada' },
      { kind: 'bot', name: DEFAULT_BOT_NAME, level: 'hard' },
    ]);
  });

  it('fills every seat with a hard bot in attract mode', () => {
    expect(defaultSeats({ modes: ['vs-ai'], players: { min: 2, max: 2 } }, { attract: true })).toEqual({
      mode: 'attract',
      seats: [
        { kind: 'bot', name: DEFAULT_BOT_NAME, level: 'hard' },
        { kind: 'bot', name: DEFAULT_BOT_NAME, level: 'hard' },
      ],
    });
    expect(defaultSeats({ modes: ['solo'], players: { min: 1, max: 1 } }, { attract: true }).seats).toHaveLength(1);
  });
});
