import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { KITTY_FLAGS_GAME, KITTY_FLAGS_TEXT, Seq, TEARDOWN_SEQUENCE } from '../contracts/index.js';
import {
  KITTY_DELETE_IMAGES,
  MODES_OFF,
  TERM_RESET_SEQUENCE,
  enterPrefix,
  resetTerminal,
  teardownPowerShellCommand,
  teardownSequence,
  teardownShellCommand,
  transition,
  type ModeState,
} from './modes.js';
import { FakeTerminal, PERSONAS, mouseEncodingOf } from './testkit.js';

const GAME: ModeState = {
  mouse: 'drag',
  mousePixels: false,
  focus: true,
  paste: true,
  themeReports: true,
  inBandResize: true,
  visibility: true,
  kittyFlags: KITTY_FLAGS_GAME,
  win32Input: false,
};

function terminalAfter(...writes: string[]): FakeTerminal {
  const t = new FakeTerminal(PERSONAS.ghostty);
  t.connect(() => {});
  for (const w of writes) t.receive(w);
  return t;
}

describe('transition', () => {
  it('is empty when nothing changes', () => {
    expect(transition(GAME, GAME)).toBe('');
    expect(transition(MODES_OFF, MODES_OFF)).toBe('');
  });

  it('turns SGR encoding on before tracking, and pushes the keyboard last', () => {
    const bytes = transition(MODES_OFF, GAME);
    expect(bytes.indexOf(Seq.mouseSgrOn)).toBeLessThan(bytes.indexOf(Seq.mouseButtonsOn));
    expect(bytes.indexOf(Seq.mouseButtonsOn)).toBeLessThan(bytes.indexOf(Seq.mouseDragOn));
    expect(bytes.endsWith(`\x1b[>${KITTY_FLAGS_GAME}u`)).toBe(true);
    expect(bytes).not.toContain(Seq.mouseMotionOn);
  });

  it('switches keyboard modes with exactly one pop and one push', () => {
    const bytes = transition(GAME, { ...GAME, kittyFlags: KITTY_FLAGS_TEXT });
    expect(bytes).toBe(Seq.kittyPop + `\x1b[>${KITTY_FLAGS_TEXT}u`);
    const t = terminalAfter(Seq.altScreenEnter, transition(MODES_OFF, GAME), bytes);
    expect(t.kittyStacks.alt).toEqual([KITTY_FLAGS_TEXT]);
  });

  it('raises mouse tracking by adding the missing levels', () => {
    expect(transition(GAME, { ...GAME, mouse: 'motion' })).toBe(Seq.mouseMotionOn);
  });

  it('lowers mouse tracking by resetting and re-setting from the bottom (xterm treats it as one setting)', () => {
    const motion = { ...GAME, mouse: 'motion' as const };
    const bytes = transition(motion, GAME);
    expect(bytes).toBe(Seq.mouseMotionOff + Seq.mouseButtonsOn + Seq.mouseDragOn);
    const t = terminalAfter(transition(MODES_OFF, motion), bytes);
    expect(t.mouseTracking).toBe(1002);
    expect(t.modes.has(1006)).toBe(true);
  });

  it('turns the mouse off completely, SGR last', () => {
    const bytes = transition({ ...GAME, mousePixels: true }, { ...GAME, mouse: 'off', mousePixels: false });
    expect(bytes).toBe(Seq.mousePixelsOff + Seq.mouseDragOff + Seq.mouseButtonsOff + Seq.mouseSgrOff);
  });

  it('switches 1016 on, and off back to SGR cells (resetting it would leave X10)', () => {
    expect(transition(GAME, { ...GAME, mousePixels: true })).toBe(Seq.mousePixelsOn);
    const off = transition({ ...GAME, mousePixels: true }, GAME);
    expect(off).toBe(Seq.mousePixelsOff + Seq.mouseSgrOn);
    const t = terminalAfter(transition(MODES_OFF, { ...GAME, mousePixels: true }), off);
    expect(mouseEncodingOf(t)).toBe('sgr');
    expect(t.mouseTracking).toBe(1002);
  });

  it('keeps SGR when 1016 goes off while tracking changes level', () => {
    const from = { ...GAME, mouse: 'motion' as const, mousePixels: true };
    const t = terminalAfter(transition(MODES_OFF, from), transition(from, GAME));
    expect(mouseEncodingOf(t)).toBe('sgr');
    expect(t.mouseTracking).toBe(1002);
  });

  it('swaps kitty for win32-input-mode', () => {
    const win = { ...GAME, kittyFlags: 0, win32Input: true };
    expect(transition(GAME, win)).toBe(Seq.kittyPop + Seq.win32InputOn);
    expect(transition(win, MODES_OFF).startsWith(Seq.win32InputOff)).toBe(true);
  });

  it('round-trips: on then off leaves the terminal clean', () => {
    const t = terminalAfter(transition(MODES_OFF, { ...GAME, mouse: 'motion', mousePixels: true }), transition({ ...GAME, mouse: 'motion', mousePixels: true }, MODES_OFF));
    expect(t.modes.size).toBe(0);
    expect(t.kittyStacks.main).toEqual([]);
  });
});

describe('enterPrefix', () => {
  it('enters the alternate screen, hides the cursor, turns autowrap off, pushes the title and sets ours', () => {
    expect(enterPrefix(undefined)).toBe(Seq.altScreenEnter + Seq.cursorHide + Seq.autowrapOff + Seq.titlePush);
    expect(enterPrefix('Sudocade \x07Hub')).toBe(Seq.altScreenEnter + Seq.cursorHide + Seq.autowrapOff + Seq.titlePush + '\x1b]2;Sudocade Hub\x1b\\');
  });
});

describe('teardown', () => {
  it('is the contract sequence, ending with leaving the alternate screen', () => {
    expect(teardownSequence({ images: false })).toBe(TEARDOWN_SEQUENCE);
    expect(TERM_RESET_SEQUENCE).toBe(TEARDOWN_SEQUENCE);
    expect(TEARDOWN_SEQUENCE.startsWith(Seq.kittyPop)).toBe(true);
    expect(TEARDOWN_SEQUENCE.endsWith(Seq.altScreenLeave)).toBe(true);
  });

  it('deletes kitty images right after the pop when images were used', () => {
    const bytes = teardownSequence({ images: true });
    expect(bytes).toBe(Seq.kittyPop + KITTY_DELETE_IMAGES + TEARDOWN_SEQUENCE.slice(Seq.kittyPop.length));
  });

  it('undoes everything enter and every transition switched on', () => {
    const everything: ModeState = { ...GAME, mouse: 'motion', mousePixels: true, win32Input: true };
    const t = terminalAfter(enterPrefix('x'), transition(MODES_OFF, everything), teardownSequence({ images: false }));
    expect(t.pristine).toBe(true);
  });

  it('is idempotent and harmless on a terminal in its normal state', () => {
    const t = terminalAfter(TEARDOWN_SEQUENCE, TEARDOWN_SEQUENCE);
    expect(t.screen).toBe('main');
    expect(t.cursorVisible).toBe(true);
    expect(t.modes.size).toBe(0);
  });
});

describe('resetTerminal (sudocade term-reset)', () => {
  it('writes the teardown and runs stty on POSIX', () => {
    const written: string[] = [];
    let stty = 0;
    const ok = resetTerminal({ write: (b) => void written.push(b), platform: 'darwin', stty: () => (stty += 1) > 0 });
    expect(ok).toBe(true);
    expect(written).toEqual([TERM_RESET_SEQUENCE]);
    expect(stty).toBe(1);
  });

  it('reports a failed stty but still writes the teardown', () => {
    const written: string[] = [];
    expect(resetTerminal({ write: (b) => void written.push(b), platform: 'linux', stty: () => false })).toBe(false);
    expect(
      resetTerminal({
        write: () => {},
        platform: 'linux',
        stty: () => {
          throw new Error('ENOENT');
        },
      }),
    ).toBe(false);
    expect(written).toHaveLength(1);
  });

  it('toggles raw mode on Windows', () => {
    const calls: boolean[] = [];
    expect(resetTerminal({ write: () => {}, platform: 'win32', setRawMode: (r) => void calls.push(r) })).toBe(true);
    expect(calls).toEqual([true, false]);
    expect(resetTerminal({ write: () => {}, platform: 'win32' })).toBe(false);
  });
});

describe('launcher commands', () => {
  it('builds a POSIX command that prints exactly the teardown', () => {
    const cmd = teardownShellCommand();
    expect(cmd).toMatch(/^printf '.*'; stty sane 2>\/dev\/null$/);
    if (process.platform !== 'win32') {
      const printed = execFileSync('sh', ['-c', cmd.replace(/; stty.*$/, '')], { encoding: 'utf8' });
      expect(printed).toBe(TERM_RESET_SEQUENCE);
    }
  });

  it('builds a PowerShell command without raw escapes', () => {
    const cmd = teardownPowerShellCommand();
    expect(cmd.startsWith('$e=[char]27; [Console]::Write("')).toBe(true);
    expect(cmd).not.toContain('\x1b');
    expect(cmd.replaceAll('${e}', '\x1b')).toContain(TERM_RESET_SEQUENCE);
  });
});
