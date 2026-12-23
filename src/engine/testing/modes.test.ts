import { describe, expect, it } from 'vitest';

import { Seq, TEARDOWN_SEQUENCE, kittyPush } from '../contracts/terminal.js';
import { ModeTracker, modeIsDefault, trackModes } from './modes.js';

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);

/** What the engine sends on entry (report 02 §3.4). */
const ENTER = [
  Seq.altScreenEnter,
  Seq.cursorHide,
  Seq.titlePush,
  Seq.mouseSgrOn,
  Seq.mouseButtonsOn,
  Seq.mouseDragOn,
  Seq.focusOn,
  Seq.pasteOn,
  Seq.inBandResizeOn,
  kittyPush(15),
  '\x1b[1;38;2;255;0;0m',
].join('');

describe('ModeTracker', () => {
  it('follows the engine entry sequence', () => {
    const s = trackModes(bytes(ENTER));
    expect(s.altScreen).toBe(true);
    expect(s.cursorVisible).toBe(false);
    expect(s.kitty).toEqual({ main: [], alt: [15] });
    expect(s.modes.get(1006)).toBe(true);
    expect(s.modes.get(2004)).toBe(true);
    expect(s.titleDepth).toBe(1);
    expect(s.sgr).toEqual({ fg: true, bg: false, underlineColor: false, attrs: ['bold'] });
  });

  it('is back at defaults after TEARDOWN_SEQUENCE', () => {
    const s = trackModes(bytes(ENTER + TEARDOWN_SEQUENCE));
    expect(s.altScreen).toBe(false);
    expect(s.cursorVisible).toBe(true);
    expect(s.kitty).toEqual({ main: [], alt: [] });
    for (const m of [1000, 1002, 1003, 1004, 1006, 1016, 2004, 2026, 2048, 9001]) expect(modeIsDefault(s, m)).toBe(true);
    expect(s.sgr).toEqual({ fg: false, bg: false, underlineColor: false, attrs: [] });
    expect(s.titleDepth).toBe(0);
  });

  it('keeps one kitty stack per screen', () => {
    const s = trackModes(bytes(`${kittyPush(1)}${Seq.altScreenEnter}${kittyPush(15)}${kittyPush(1)}\x1b[<u${Seq.altScreenLeave}`));
    expect(s.kitty).toEqual({ main: [1], alt: [15] });
  });

  it('handles kitty set modes and multi-pops', () => {
    const t = new ModeTracker();
    t.feed(bytes('\x1b[>1u\x1b[=8;2u'));
    expect(t.snapshot().kitty.main).toEqual([9]);
    t.feed(bytes('\x1b[=1;3u'));
    expect(t.snapshot().kitty.main).toEqual([8]);
    t.feed(bytes('\x1b[>3u\x1b[<9u'));
    expect(t.snapshot().kitty.main).toEqual([]);
  });

  it('gives the same result whatever the chunking', () => {
    const all = bytes(ENTER + '\x1b]2;a title with \x1b[?1049l inside\x07\x1bP+q544e\x1b\\' + TEARDOWN_SEQUENCE.slice(0, 40));
    const whole = trackModes(all);
    const t = new ModeTracker();
    for (const b of all) t.feed(new Uint8Array([b]));
    expect(t.snapshot()).toEqual(whole);
  });

  it('skips OSC, DCS and APC payloads', () => {
    const s = trackModes(bytes(`${Seq.altScreenEnter}\x1b]2;[?1049l\x07\x1bP+q[?25l\x1b\\\x1b_Ga=T;[>15u\x1b\\`));
    expect(s.altScreen).toBe(true);
    expect(s.cursorVisible).toBe(true);
    expect(s.kitty.alt).toEqual([]);
    expect(s.dcs).toBe(1);
    expect(s.apc).toBe(1);
  });

  it('ends a string at any ESC, like the VT500 parser terminals use', () => {
    const s = trackModes(bytes('\x1b]2;title \x1b[?25l still text\x07'));
    expect(s.cursorVisible).toBe(false);
  });

  it('counts frames and fences', () => {
    const s = trackModes(bytes(`${Seq.syncBegin}x${Seq.syncEnd}${Seq.fence}${Seq.syncBegin}y${Seq.syncEnd}${Seq.fence}`));
    expect(s.syncFrames).toBe(2);
    expect(s.fences).toBe(2);
  });

  it('parses SGR colour parameters without mistaking them for attributes', () => {
    // 38;5;1 must not set bold (1); 48;2;3;4;5 must not set italic (3) or blink (5).
    let s = trackModes(bytes('\x1b[38;5;1m\x1b[48;2;3;4;5m'));
    expect(s.sgr).toEqual({ fg: true, bg: true, underlineColor: false, attrs: [] });
    s = trackModes(bytes('\x1b[4:3m\x1b[58:2::1:2:3m'));
    expect(s.sgr.attrs).toEqual(['underline']);
    expect(s.sgr.underlineColor).toBe(true);
    s = trackModes(bytes('\x1b[1;7m\x1b[22;27m\x1b[39;49;59m'));
    expect(s.sgr).toEqual({ fg: false, bg: false, underlineColor: false, attrs: [] });
  });

  it('resets everything on RIS', () => {
    const s = trackModes(bytes(`${ENTER}\x1bc`));
    expect(s.altScreen).toBe(false);
    expect(s.kitty).toEqual({ main: [], alt: [] });
    expect(s.cursorVisible).toBe(true);
  });
});
