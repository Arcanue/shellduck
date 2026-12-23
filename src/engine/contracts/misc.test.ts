import { describe, expect, it } from 'vitest';
import { silentAudio } from './audio.js';
import { WRITER_CONTROL_WORDS, WRITER_SLOT_COUNT, WriterControl, SlotState } from './present.js';
import { KITTY_FLAGS_GAME, KITTY_FLAGS_TEXT, Seq, TEARDOWN_SEQUENCE, kittyPush, oscTitle, stripControls } from './terminal.js';
import { BUILTIN_THEME_IDS, DEFAULT_THEME_ID, isBuiltinThemeId, type ThemeId } from './theme.js';

describe('silentAudio()', () => {
  it('accepts every call and reports itself unavailable', async () => {
    const audio = silentAudio();
    audio.cue('ui.confirm');
    audio.cue('cloud-hopper/flap', { volume: 0.5 });
    audio.music('bgm.hub');
    audio.alert('done');
    audio.setVolume('music', 0.3);
    audio.duck(true);
    expect(audio.status).toEqual({ available: false, backend: 'none', mode: 'off' });
    await expect(audio.dispose()).resolves.toBeUndefined();
  });
});

describe('themes', () => {
  it('lists the six built-in themes with duck as the default', () => {
    expect(BUILTIN_THEME_IDS).toEqual(['duck', 'claude-ember', 'codex', 'gameboy', 'r36s-dark', 'high-contrast']);
    expect(DEFAULT_THEME_ID).toBe('duck');
    expect(isBuiltinThemeId('gameboy')).toBe(true);
    expect(isBuiltinThemeId('solarized')).toBe(false);
  });

  it('accepts plugin theme ids (decision O11)', () => {
    const plugin: ThemeId = 'acme.sunset';
    expect(isBuiltinThemeId(plugin)).toBe(false);
  });
});

describe('terminal sequences', () => {
  it('uses kitty flags 15 for games and 1 for text', () => {
    expect(KITTY_FLAGS_GAME).toBe(15);
    // Flag 16 (associated text) is undefined without flag 8, so text fields use disambiguation only.
    expect(KITTY_FLAGS_TEXT).toBe(1);
    expect(kittyPush(KITTY_FLAGS_GAME)).toBe('\x1b[>15u');
  });

  it('tears down in the order report 02 §3.4 requires', () => {
    const at = (s: string): number => TEARDOWN_SEQUENCE.indexOf(s);
    // Pop kitty flags first, while still on the alternate screen; leave the alternate screen last.
    expect(at(Seq.kittyPop)).toBe(0);
    expect(TEARDOWN_SEQUENCE.endsWith(Seq.altScreenLeave)).toBe(true);
    for (const s of [Seq.win32InputOff, Seq.mouseSgrOff, Seq.mouseMotionOff, Seq.focusOff, Seq.pasteOff, Seq.syncEnd, Seq.sgrReset, Seq.cursorShow]) {
      expect(at(s)).toBeGreaterThan(0);
    }
  });

  it('contains no DCS or APC strings (unsafe on Terminal.app)', () => {
    expect(TEARDOWN_SEQUENCE).not.toContain('\x1bP');
    expect(TEARDOWN_SEQUENCE).not.toContain('\x1b_');
  });

  it('strips controls and bidi overrides from untrusted titles', () => {
    expect(stripControls('a\x1b]0;evil\x07b\u202ec\u009bd')).toBe('a]0;evilbcd');
    expect(oscTitle('Ducky\x07 Games')).toBe('\x1b]2;Ducky Games\x1b\\');
  });
});

describe('writer protocol layout', () => {
  it('fits every control field inside the control array', () => {
    expect(WriterControl.SlotFrameBase + WRITER_SLOT_COUNT).toBeLessThanOrEqual(WRITER_CONTROL_WORDS);
    expect(WriterControl.SlotLengthBase).toBe(WriterControl.SlotStateBase + WRITER_SLOT_COUNT);
    expect(new Set(Object.values(SlotState)).size).toBe(4);
  });
});
