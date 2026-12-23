import { describe, expect, it } from 'vitest';
import { COMMAND_MODS, LOCK_MODS, MAX_FUNCTION_KEY, Mod, SPECIAL_KEY_NAMES, isSpecialKey, keyText, type KeyEvent } from './input.js';

type TextFields = Pick<KeyEvent, 'key' | 'text' | 'shifted' | 'mods'>;
const ev = (key: string, over: Partial<TextFields> = {}): TextFields => ({ key, mods: 0, ...over });

describe('isSpecialKey()', () => {
  it('knows named keys, including keypad, media and modifier keys', () => {
    for (const name of ['escape', 'kp5', 'kpbegin', 'kpseparator', 'mediarecord', 'leftshift', 'isoshift5', 'unidentified']) {
      expect(isSpecialKey(name)).toBe(true);
    }
  });

  it('accepts function keys F1 to F35 only', () => {
    expect(isSpecialKey('f1')).toBe(true);
    expect(isSpecialKey('f13')).toBe(true);
    expect(isSpecialKey(`f${MAX_FUNCTION_KEY}`)).toBe(true);
    expect(isSpecialKey('f0')).toBe(false);
    expect(isSpecialKey('f36')).toBe(false);
  });

  it('treats printable keys as not special', () => {
    for (const name of ['a', '/', '1', 'é', 'f']) expect(isSpecialKey(name)).toBe(false);
  });

  it('has no duplicate names', () => {
    expect(new Set(SPECIAL_KEY_NAMES).size).toBe(SPECIAL_KEY_NAMES.length);
  });
});

describe('modifier masks', () => {
  it('separates lock keys from command modifiers', () => {
    expect(LOCK_MODS & COMMAND_MODS).toBe(0);
    expect(COMMAND_MODS & Mod.Shift).toBe(0);
  });
});

describe('keyText()', () => {
  it('prefers text the terminal sent', () => {
    expect(keyText(ev('a', { text: 'å' }))).toBe('å');
  });

  it('derives text for kitty game-mode presses, which carry none', () => {
    expect(keyText(ev('a'))).toBe('a');
    expect(keyText(ev('a', { mods: Mod.Shift }))).toBe('A');
    expect(keyText(ev('/', { mods: Mod.Shift, shifted: '?' }))).toBe('?');
    expect(keyText(ev('space'))).toBe(' ');
    expect(keyText(ev('1'))).toBe('1');
  });

  it('applies Caps Lock to letters only', () => {
    expect(keyText(ev('a', { mods: Mod.CapsLock }))).toBe('A');
    expect(keyText(ev('a', { mods: Mod.CapsLock | Mod.Shift }))).toBe('a');
    expect(keyText(ev('1', { mods: Mod.CapsLock }))).toBe('1');
  });

  it('gives no text for named keys, command chords, or unknown shifted punctuation', () => {
    expect(keyText(ev('enter'))).toBeUndefined();
    expect(keyText(ev('kp5'))).toBeUndefined();
    expect(keyText(ev('c', { mods: Mod.Ctrl }))).toBeUndefined();
    expect(keyText(ev('x', { mods: Mod.Alt }))).toBeUndefined();
    expect(keyText(ev('/', { mods: Mod.Shift }))).toBeUndefined();
  });

  it('ignores Num Lock', () => {
    expect(keyText(ev('q', { mods: Mod.NumLock }))).toBe('q');
  });
});
