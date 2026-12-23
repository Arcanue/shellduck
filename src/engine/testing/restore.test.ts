import { describe, expect, it } from 'vitest';

import { Seq, TEARDOWN_SEQUENCE, kittyPush } from '../contracts/terminal.js';
import { checkRestore, escapeBytes } from './restore.js';

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
const ENTER = `${Seq.altScreenEnter}${Seq.cursorHide}${Seq.titlePush}${Seq.mouseSgrOn}${Seq.mouseButtonsOn}${Seq.focusOn}${Seq.pasteOn}${kittyPush(15)}`;

describe('checkRestore', () => {
  it('passes after the canonical teardown', () => {
    const r = checkRestore(bytes(`${ENTER}\x1b[31mframe${TEARDOWN_SEQUENCE}`));
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('passes for an app that never changed anything', () => {
    expect(checkRestore(bytes('hello\r\n')).ok).toBe(true);
  });

  it('lists everything a crash leaves behind', () => {
    const r = checkRestore(bytes(`${ENTER}\x1b[1;31mframe`));
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual([
      'still on the alternate screen (no CSI ? 1049 l)',
      'cursor left hidden (no CSI ? 25 h)',
      'mouse button reporting left on (CSI ? 1000 h)',
      'focus reporting left on (CSI ? 1004 h)',
      'SGR mouse encoding left on (CSI ? 1006 h)',
      'bracketed paste left on (CSI ? 2004 h)',
      'kitty keyboard flags still pushed on the alternate screen: [15] (pop with CSI < u before leaving it)',
      'SGR not reset: bold, foreground (no CSI 0 m at the end)',
      'window title pushed 1× but not popped (CSI 23 ; 0 t)',
    ]);
    expect(r.tail).toContain('\\e[1;31mframe');
  });

  it('catches kitty flags popped after leaving the alternate screen (the classic bug)', () => {
    const r = checkRestore(bytes(`${Seq.altScreenEnter}${kittyPush(15)}${Seq.altScreenLeave}${Seq.kittyPop}`));
    expect(r.problems).toEqual(['kitty keyboard flags still pushed on the alternate screen: [15] (pop with CSI < u before leaving it)']);
  });

  it('catches kitty flags pushed on the main screen', () => {
    const r = checkRestore(bytes(kittyPush(1)));
    expect(r.problems[0]).toMatch(/main screen: \[1\]/);
  });

  it('honours its options', () => {
    const r = checkRestore(bytes(`\x1b[?1h${Seq.titlePush}\x1b[7m`), { ignoreModes: [1], title: false, sgr: false });
    expect(r.ok).toBe(true);
    expect(checkRestore(bytes('\x1b[?7l')).problems).toEqual(['autowrap left off (CSI ? 7 l)']);
  });
});

describe('escapeBytes', () => {
  it('makes control bytes readable', () => {
    expect(escapeBytes(bytes('\x1b[0m\r\n\x07ok'))).toBe('\\e[0m\\r\\n\\x07ok');
  });
});
