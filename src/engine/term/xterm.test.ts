/**
 * Integration: the session with the engine's real input decoder against a real terminal emulator
 * (headless xterm.js 6, the engine VS Code's terminal runs on). Checks what the scripted fakes
 * cannot: that real reply bytes decode into the facts the probe expects, and that the teardown really
 * leaves a real emulator's modes and screen as they were.
 */

import xterm from '@xterm/headless';
import { afterEach, describe, expect, it } from 'vitest';
import { TEARDOWN_SEQUENCE, type DecodedEvent, type Size, type TermIO } from '../contracts/index.js';
import { createMemoryCapsCache } from './cache.js';
import { enterPrefix, transition, MODES_OFF } from './modes.js';
import { openTerminal, type SudocadeTerminalSession } from './session.js';
import { FakeProcess } from './testkit.js';

type HeadlessTerminal = InstanceType<typeof xterm.Terminal>;

/** A TermIO whose other end is a headless xterm.js. */
class XtermIO implements TermIO {
  readonly isTTY = true;
  readonly platform = 'darwin';
  readonly outFd = 1;
  readonly vtInput = true;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly term: HeadlessTerminal;
  raw = false;
  private readonly data = new Set<(chunk: Uint8Array) => void>();
  private parsed: Promise<void> = Promise.resolve();

  constructor(env: Readonly<Record<string, string | undefined>>) {
    this.env = env;
    this.term = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true });
    this.term.onData((d) => {
      const chunk = new TextEncoder().encode(d);
      for (const listener of [...this.data]) listener(chunk);
    });
  }

  size(): Size {
    return { width: this.term.cols, height: this.term.rows };
  }

  write(bytes: Uint8Array | string): void {
    const text = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes);
    this.parsed = this.parsed.then(() => new Promise<void>((resolve) => this.term.write(text, resolve)));
  }

  /** Resolves once xterm has parsed everything written so far (and had a moment to answer). */
  async drained(): Promise<void> {
    await this.parsed;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  onData(listener: (chunk: Uint8Array) => void): () => void {
    this.data.add(listener);
    return () => {
      this.data.delete(listener);
    };
  }

  onResize(): () => void {
    return () => {};
  }

  setRawMode(raw: boolean): void {
    this.raw = raw;
  }
}

const VSCODE_ENV = { TERM: 'xterm-256color', TERM_PROGRAM: 'vscode', COLORTERM: 'truecolor' };

const sessions: SudocadeTerminalSession[] = [];
afterEach(() => {
  for (const s of sessions.splice(0)) s.restore();
});

async function openXterm(): Promise<{ io: XtermIO; session: SudocadeTerminalSession }> {
  const io = new XtermIO(VSCODE_ENV);
  const session = await openTerminal(io, { cache: createMemoryCapsCache(), process: new FakeProcess('darwin'), timeoutMs: 2000 });
  sessions.push(session);
  return { io, session };
}

function modesOf(term: HeadlessTerminal) {
  return {
    buffer: term.buffer.active.type,
    mouse: term.modes.mouseTrackingMode,
    paste: term.modes.bracketedPasteMode,
    focus: term.modes.sendFocusMode,
    sync: term.modes.synchronizedOutputMode,
    wrap: term.modes.wraparoundMode,
  };
}

const CLEAN = { buffer: 'normal', mouse: 'none', paste: false, focus: false, sync: false, wrap: true };

describe('session against headless xterm.js with the real decoder', () => {
  it('probes: DECRQM answers, DA2, DA1; no kitty keyboard', async () => {
    const { session } = await openXterm();
    expect(session.caps.probe.answered).toBe(true);
    expect(session.facts.da1).toEqual([1, 2]);
    expect(session.facts.da2?.[0]).toBe(0);
    expect(session.facts.modes).toMatchObject({ '1006': 2, '2026': 2, '2048': 0 });
    expect(session.caps.terminal.name).toBe('vscode');
    expect(session.caps.keyboard.kitty).toBe(false);
    expect(session.caps.syncOutput).toBe('yes');
    expect(session.caps.tier).toBe('B');
  });

  it('enters and restores, leaving every mode as it was', async () => {
    const { io, session } = await openXterm();
    await io.drained();
    expect(modesOf(io.term)).toEqual(CLEAN);
    session.enter();
    await io.drained();
    expect(modesOf(io.term)).toMatchObject({ buffer: 'alternate', mouse: 'drag', paste: true, focus: true, wrap: false });
    session.setMouseTracking('motion');
    await io.drained();
    expect(io.term.modes.mouseTrackingMode).toBe('any');
    session.setMouseTracking('buttons');
    await io.drained();
    expect(io.term.modes.mouseTrackingMode).toBe('vt200');
    session.restore();
    await io.drained();
    expect(modesOf(io.term)).toEqual(CLEAN);
    expect(io.raw).toBe(false);
  });

  it('suspends and resumes on a real emulator', async () => {
    const { io, session } = await openXterm();
    session.enter();
    session.suspend();
    await io.drained();
    expect(modesOf(io.term)).toEqual(CLEAN);
    session.resume();
    await io.drained();
    expect(modesOf(io.term)).toMatchObject({ buffer: 'alternate', mouse: 'drag', paste: true });
    session.restore();
    await io.drained();
    expect(modesOf(io.term)).toEqual(CLEAN);
  });

  it('decodes typed keys and focus reports', async () => {
    const { io, session } = await openXterm();
    session.enter();
    await io.drained();
    const seen: DecodedEvent[] = [];
    session.onEvent((e) => seen.push(e));
    io.term.input('q');
    io.term.input('\x1b[I');
    await io.drained();
    const kinds = seen.filter((e) => e.type !== 'reply');
    expect(kinds[0]).toMatchObject({ type: 'key', key: 'q' });
    expect(kinds[1]).toMatchObject({ type: 'focus', focused: true });
  });
});

describe('autowrap is off while a game is on screen (review: right-edge scroll)', () => {
  /** The visible rows of the active buffer. */
  const rows = (term: HeadlessTerminal): string[] => {
    const buf = term.buffer.active;
    return Array.from({ length: term.rows }, (_, y) => buf.getLine(buf.viewportY + y)?.translateToString(true) ?? '');
  };

  it('a glyph the terminal draws wider than measured cannot wrap from the last column and scroll', async () => {
    const io = new XtermIO(VSCODE_ENV);
    io.term.resize(10, 4);
    // What the presenter sends when the engine measured a glyph as one column but the terminal draws
    // it as two (VS16 emoji on some terminals; xterm.js draws CJK wide, so that stands in for it):
    // four full rows, then the glyph printed in the bottom-right cell.
    const frame = ['row0-----', 'row1-----', 'row2-----', 'row3-----'].map((r, y) => `\x1b[${y + 1};1H${r}`).join('') + '\x1b[4;10H\u4e2d';
    io.write(enterPrefix(undefined) + frame);
    await io.drained();
    expect(rows(io.term)[0]).toBe('row0-----');
    expect(rows(io.term)[3]?.startsWith('row3-----')).toBe(true);

    // Without DECAWM off the same bytes scroll the whole screen up one row (the review's repro).
    const wrapping = new XtermIO(VSCODE_ENV);
    wrapping.term.resize(10, 4);
    wrapping.write('\x1b[?1049h' + frame);
    await wrapping.drained();
    expect(rows(wrapping.term)[0]).toBe('row1-----');
  });
});

describe('TEARDOWN_SEQUENCE on headless xterm.js', () => {
  it('resets every mode the engine can switch on, from any state', async () => {
    const io = new XtermIO(VSCODE_ENV);
    const everything = { mouse: 'motion', mousePixels: true, focus: true, paste: true, themeReports: true, inBandResize: true, visibility: true, kittyFlags: 15, win32Input: true } as const;
    io.write(enterPrefix('x') + transition(MODES_OFF, everything) + '\x1b[?2026h');
    await io.drained();
    expect(modesOf(io.term)).toMatchObject({ buffer: 'alternate', mouse: 'any', paste: true, focus: true, sync: true });
    io.write(TEARDOWN_SEQUENCE);
    await io.drained();
    expect(modesOf(io.term)).toEqual(CLEAN);
    // Twice is as good as once.
    io.write(TEARDOWN_SEQUENCE);
    await io.drained();
    expect(modesOf(io.term)).toEqual(CLEAN);
  });
});
