import { describe, expect, it } from 'vitest';
import { DUCK_THEME_TOKENS } from '../../engine/index.js';
import { hex } from '../../engine/contracts/index.js';
import { HOST_ELEMENTS, resolveColorRef, SLOT_GAME, SLOT_PREVIEW } from './ui.js';

describe('resolveColorRef', () => {
  it('resolves token paths, player seats and raw colours', () => {
    expect(resolveColorRef('text.primary', DUCK_THEME_TOKENS)).toBe(DUCK_THEME_TOKENS.text.primary);
    expect(resolveColorRef('session.needsYou', DUCK_THEME_TOKENS)).toBe(DUCK_THEME_TOKENS.session.needsYou);
    expect(resolveColorRef('players.2', DUCK_THEME_TOKENS)).toBe(DUCK_THEME_TOKENS.players[2]);
    expect(resolveColorRef(hex('#123456'), DUCK_THEME_TOKENS)).toBe(hex('#123456'));
  });

  it('returns undefined for unknown paths', () => {
    for (const bad of ['text.nope', 'nope.primary', 'players.4', 'players.x', 'text', '.x']) {
      expect(resolveColorRef(bad as never, DUCK_THEME_TOKENS), bad).toBeUndefined();
    }
  });

  it('names prefixed host elements and the two slots', () => {
    expect(HOST_ELEMENTS.every((e) => e.startsWith('sudocade-'))).toBe(true);
    expect(SLOT_GAME).not.toBe(SLOT_PREVIEW);
  });
});
