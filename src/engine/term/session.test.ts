import { afterEach, describe, expect, it, vi } from 'vitest';
import { KITTY_FLAGS_GAME, KITTY_FLAGS_TEXT, Seq, TEARDOWN_SEQUENCE, type DecodedEvent, type TerminalCaps, type Tier } from '../contracts/index.js';
import { createMemoryCapsCache, type CapsCache } from './cache.js';
import { KITTY_DELETE_IMAGES } from './modes.js';
import { CELL_SIZE_QUERY, identifyBatch, kittyConfirmBatch } from './probe.js';
import { BUILTIN_TERMINAL_PROFILES } from './profiles.js';
import { CLOSE_WAIT_MS, EXIT_ANSWER_MS, EXIT_DRAIN_MS, SUSPEND_WAIT_MS, openTerminal, type DuckyTerminalSession, type OpenTerminalOptions } from './session.js';
import { FakeWriter, PERSONAS, createRig, settle, type PersonaId, type TerminalPersona, type TestRig } from './testkit.js';

const open: DuckyTerminalSession[] = [];

afterEach(() => {
  for (const s of open.splice(0)) s.restore();
  vi.useRealTimers();
});

interface Opened extends TestRig {
  readonly session: DuckyTerminalSession;
  readonly cache: CapsCache;
}

/** Opens a session on a scripted terminal; advances the clock by `advance` ms if it is still probing. */
async function openOn(
  persona: TerminalPersona,
  options: { rig?: Parameters<typeof createRig>[1]; session?: OpenTerminalOptions; cache?: CapsCache; advance?: number } = {},
): Promise<Opened> {
  const rig = createRig(persona, options.rig);
  const cache = options.cache ?? createMemoryCapsCache(() => 1);
  const promise = openTerminal(rig.io, { decoder: rig.decoder, clock: rig.clock, cache, process: rig.process, ...options.session });
  let done = false;
  void promise.then(
    () => (done = true),
    () => (done = true),
  );
  await settle();
  if (!done && options.advance !== undefined) {
    rig.clock.advance(options.advance);
    await settle();
  }
  const session = await promise;
  open.push(session);
  return { ...rig, session, cache };
}

function events(session: DuckyTerminalSession): DecodedEvent[] {
  const list: DecodedEvent[] = [];
  session.onEvent((e) => list.push(e));
  return list;
}

describe('openTerminal against recorded terminals', () => {
  const expected: Record<PersonaId, { tier: Tier; name: string }> = {
    ghostty: { tier: 'A', name: 'ghostty' },
    kitty: { tier: 'A', name: 'kitty' },
    iterm2: { tier: 'A', name: 'iterm2' },
    appleTerminal: { tier: 'B', name: 'apple-terminal' },
    alacritty: { tier: 'A', name: 'alacritty' },
    cosmicTerm: { tier: 'B', name: 'cosmic-term' },
    contour: { tier: 'A', name: 'contour' },
    terminology: { tier: 'B', name: 'terminology' },
    urxvt: { tier: 'B', name: 'urxvt' },
    st: { tier: 'B', name: 'st' },
    xterm: { tier: 'B', name: 'xterm' },
    qterminal: { tier: 'B', name: 'unknown' },
    wezterm: { tier: 'B', name: 'wezterm' },
    weztermKitty: { tier: 'A', name: 'wezterm' },
    foot: { tier: 'A', name: 'foot' },
    konsole: { tier: 'A', name: 'konsole' },
    vte: { tier: 'B', name: 'vte' },
    windowsTerminal: { tier: 'A', name: 'windows-terminal' },
    windowsTerminalLegacyKeys: { tier: 'A', name: 'windows-terminal' },
    vscode: { tier: 'A', name: 'vscode' },
    vscodeOld: { tier: 'B', name: 'vscode' },
    warp: { tier: 'A', name: 'warp' },
    rio: { tier: 'A', name: 'rio' },
    tabby: { tier: 'B', name: 'tabby' },
    hyper: { tier: 'B', name: 'hyper' },
    zed: { tier: 'B', name: 'zed' },
    jetbrains: { tier: 'B', name: 'jetbrains' },
    tmux: { tier: 'B', name: 'tmux' },
    zellij: { tier: 'B', name: 'zellij' },
    linuxConsole: { tier: 'C', name: 'linux-console' },
    silent: { tier: 'D', name: 'unknown' },
  };

  for (const [id, persona] of Object.entries(PERSONAS) as [PersonaId, TerminalPersona][]) {
    it(`${persona.name}: Tier ${expected[id].tier}, and the terminal comes back clean`, async () => {
      const { session, terminal, io, clock } = await openOn(persona, { advance: 1500 });
      expect(session.caps.terminal.name).toBe(expected[id].name);
      expect(session.caps.tier).toBe(expected[id].tier);
      // Probing leaves nothing behind on the main screen.
      expect(terminal.pristine).toBe(true);
      expect(terminal.garbage).toEqual([]);
      session.enter();
      await settle();
      expect(terminal.screen).toBe('alt');
      expect(terminal.cursorVisible).toBe(false);
      session.restore();
      expect(terminal.pristine).toBe(true);
      expect(terminal.garbage).toEqual([]);
      // A terminal that never answered may still answer late: cooked mode waits one probe timeout.
      clock.advance(1500);
      await settle();
      expect(io.raw).toBe(false);
    });
  }

  it('reads back what zellij really honours (flag 1 only)', async () => {
    const { session } = await openOn(PERSONAS.zellij);
    expect(session.caps.keyboard).toMatchObject({ kitty: true, flags: 1, releaseEvents: false });
  });

  it('uses win32-input-mode on Windows Terminal without kitty, and turns it off again', async () => {
    const { session, terminal } = await openOn(PERSONAS.windowsTerminalLegacyKeys);
    expect(session.caps.keyboard).toMatchObject({ kitty: false, win32Input: true });
    expect(session.repaint).toBe('full');
    session.enter();
    expect(terminal.modes.has(9001)).toBe(true);
    session.restore();
    expect(terminal.pristine).toBe(true);
  });

  it('drops to Tier C input on Windows without VT input, and asks nothing about 9001', async () => {
    const { session, io } = await openOn(PERSONAS.windowsTerminal, { rig: { vtInput: false } });
    expect(session.caps.tier).toBe('C');
    expect(session.caps.mouse.sgr).toBe(false);
    expect(io.output).not.toContain('\x1b[?9001$p');
  });
});

describe('the probe', () => {
  it('writes the identify batch, then the kitty round trip, and nothing on screen', async () => {
    const { io } = await openOn(PERSONAS.ghostty);
    const plan = { minimal: false, modes: true, dcs: false, apc: true, win32: false };
    expect(io.output).toBe(identifyBatch(plan).bytes + kittyConfirmBatch().bytes);
    expect(io.output).not.toContain(Seq.altScreenEnter);
  });

  it('skips the kitty round trip when the terminal has no kitty protocol', async () => {
    const { io } = await openOn(PERSONAS.appleTerminal);
    expect(io.output).not.toContain(kittyConfirmBatch().bytes);
  });

  it('sends DCS only to terminals known to be DCS-safe, and only when truecolor is in doubt', async () => {
    // A DCS-safe terminal whose profile does not promise truecolor: XTGETTCAP RGB settles it. (The built-in
    // xterm profile was one until its colours were measured, so this is a copy of it without the promise.)
    const profiles = BUILTIN_TERMINAL_PROFILES.map((p) => (p.id === 'xterm' ? { ...p, quirks: { ...p.quirks, truecolor: false } } : p));
    const xterm: TerminalPersona = { name: 'XTerm(390)', env: { TERM: 'xterm-256color', XTERM_VERSION: 'XTerm(390)' }, da1: '?64;1;2;6;9;15;16;17;18;21;22;28', xtversion: 'XTerm(390)', tcapRgb: true };
    const x = await openOn(xterm, { session: { profiles } });
    expect(x.io.output).toContain('\x1bP+q524742\x1b\\');
    expect(x.session.caps.colorDepth).toBe('truecolor');
    x.session.restore();
    // foot is DCS-safe but known to do truecolor: nothing to ask.
    const foot = await openOn({ ...PERSONAS.foot, env: { TERM: 'foot' } });
    expect(foot.io.output).not.toContain('\x1bP');
    expect(foot.session.caps.colorDepth).toBe('truecolor');
    foot.session.restore();
    const ghostty = await openOn(PERSONAS.ghostty);
    expect(ghostty.io.output).not.toContain('\x1bP');
  });

  it('never sends DCS or APC through tmux', async () => {
    const { io } = await openOn(PERSONAS.tmux);
    expect(io.output).not.toContain('\x1bP');
    expect(io.output).not.toContain('\x1b_');
  });

  it('sends only DA1 to the Linux console', async () => {
    const { io, session } = await openOn(PERSONAS.linuxConsole);
    expect(io.output).toBe(Seq.da1);
    session.enter();
    expect(io.output).not.toContain('$p');
  });

  it('gives up after 250 ms locally and sends nothing more', async () => {
    const rig = createRig(PERSONAS.silent);
    const promise = openTerminal(rig.io, { decoder: rig.decoder, clock: rig.clock, cache: null, process: rig.process });
    await settle();
    rig.clock.advance(249);
    await settle();
    let done = false;
    void promise.then(() => (done = true));
    await settle();
    expect(done).toBe(false);
    rig.clock.advance(1);
    const session = await promise;
    open.push(session);
    expect(session.caps.tier).toBe('D');
    expect(session.caps.probe).toMatchObject({ answered: false, timeoutMs: 250 });
    const before = rig.io.output;
    session.enter();
    // Alternate screen and cursor only: no queries to a terminal that does not answer.
    expect(rig.io.output.slice(before.length)).toBe(Seq.altScreenEnter + Seq.cursorHide + Seq.autowrapOff + Seq.titlePush);
  });

  it('waits 1500 ms over SSH', async () => {
    const rig = createRig(PERSONAS.silent, { env: { TERM: 'xterm-256color', SSH_TTY: '/dev/pts/3' } });
    const promise = openTerminal(rig.io, { decoder: rig.decoder, clock: rig.clock, cache: null, process: rig.process });
    let done = false;
    void promise.then(() => (done = true));
    rig.clock.advance(1000);
    await settle();
    expect(done).toBe(false);
    rig.clock.advance(500);
    open.push(await promise);
    expect(done).toBe(true);
  });

  it('upgrades live when the replies arrive after the timeout', async () => {
    const rig = createRig(PERSONAS.ghostty);
    rig.terminal.hold = true;
    const promise = openTerminal(rig.io, { decoder: rig.decoder, clock: rig.clock, cache: null, process: rig.process });
    rig.clock.advance(250);
    const session = await promise;
    open.push(session);
    expect(session.caps.tier).toBe('D');
    const upgrades: TerminalCaps[] = [];
    session.onCaps((c) => upgrades.push(c));
    rig.terminal.release();
    expect(upgrades).toHaveLength(1);
    expect(session.caps.tier).toBe('A');
    expect(session.caps.terminal.name).toBe('ghostty');
  });

  it('honours an explicit timeout and the env source (no probe at all)', async () => {
    const { io, session } = await openOn(PERSONAS.ghostty, { session: { source: 'env' } });
    expect(io.output).toBe('');
    expect(session.caps.probe.source).toBe('env');
    expect(session.caps.tier).toBe('A');
  });

  it('reports durations from the engine clock', async () => {
    const rig = createRig(PERSONAS.kitty);
    rig.terminal.hold = true;
    const promise = openTerminal(rig.io, { decoder: rig.decoder, clock: rig.clock, cache: null, process: rig.process });
    rig.clock.advance(12);
    rig.terminal.release();
    await settle();
    const session = await promise;
    open.push(session);
    expect(session.caps.probe.durationMs).toBe(12);
  });
});

describe('the cache', () => {
  it('paints from the cache at once and confirms in the background', async () => {
    const cache = createMemoryCapsCache(() => 1);
    const first = await openOn(PERSONAS.ghostty, { cache });
    first.session.enter();
    await settle();
    first.session.restore();
    expect(cache.list()).toHaveLength(1);
    expect(cache.list()[0]?.facts.widths).toBeDefined();

    // Same terminal, but it answers slowly: the session must not wait for it.
    const rig = createRig(PERSONAS.ghostty);
    rig.terminal.hold = true;
    const session = await openTerminal(rig.io, { decoder: rig.decoder, clock: rig.clock, cache, process: rig.process });
    open.push(session);
    expect(session.caps.tier).toBe('A');
    expect(session.caps.probe.source).toBe('cache');
    const changes: TerminalCaps[] = [];
    session.onCaps((c) => changes.push(c));
    rig.terminal.release();
    await settle();
    // The background confirmation found nothing new: no repaint for consumers.
    expect(changes).toEqual([]);
    expect(session.facts.widths).toEqual(first.session.facts.widths);
    // Widths are known, so entering does not measure them again.
    session.enter();
    expect(rig.io.output).not.toContain('\x1b[6n');
  });

  it('keeps the cached record when the background probe goes unanswered', async () => {
    const cache = createMemoryCapsCache(() => 1);
    (await openOn(PERSONAS.ghostty, { cache })).session.restore();
    const { da1: _answers, ...silentGhostty } = PERSONAS.ghostty;
    const rig = createRig(silentGhostty);
    const session = await openTerminal(rig.io, { decoder: rig.decoder, clock: rig.clock, cache, process: rig.process });
    open.push(session);
    rig.clock.advance(250);
    expect(session.caps.tier).toBe('A');
    expect(cache.list()[0]?.facts.answered).toBe(true);
  });

  it('upgrades when the terminal gained a feature since the cached probe', async () => {
    const cache = createMemoryCapsCache(() => 1);
    (await openOn(PERSONAS.wezterm, { cache })).session.restore();
    const rig = createRig({ ...PERSONAS.wezterm, kitty: 31 });
    rig.terminal.hold = true;
    const session = await openTerminal(rig.io, { decoder: rig.decoder, clock: rig.clock, cache, process: rig.process });
    open.push(session);
    expect(session.caps.tier).toBe('B');
    const changes: TerminalCaps[] = [];
    session.onCaps((c) => changes.push(c));
    rig.terminal.release();
    await settle();
    expect(changes.map((c) => c.tier)).toEqual(['A']);
    expect(session.caps.probe.source).toBe('probe');
  });

  it('never saves a timeout: one slow first answer must not lock the terminal out for good', async () => {
    const cache = createMemoryCapsCache(() => 1);
    (await openOn(PERSONAS.silent, { cache, advance: 250 })).session.restoreNow();
    expect(cache.list()).toEqual([]);
  });

  it('does not trust a cached timeout (older builds saved them): it probes again in the foreground', async () => {
    const cache = createMemoryCapsCache(() => 1);
    const first = await openOn(PERSONAS.ghostty, { cache });
    first.session.restore();
    const key = cache.list()[0]?.key ?? '';
    // What an older build left behind after one slow probe (the review's repro).
    cache.put(key, { ...first.session.facts, answered: false, durationMs: 250, timeoutMs: 250, modes: {}, da1: undefined, xtversion: undefined, kittyFlags: undefined } as never);
    const second = await openOn(PERSONAS.ghostty, { cache });
    expect(second.session.caps.probe.source).toBe('probe');
    expect(second.session.caps.tier).toBe('A');
    expect(second.session.caps.keyboard.kitty).toBe(true);
    // And the fresh answer replaced the bad entry.
    expect(cache.get(key)?.facts.answered).toBe(true);
  });

  it('saves the late answer when a first probe timed out (the next launch is right)', async () => {
    const cache = createMemoryCapsCache(() => 1);
    const rig = createRig(PERSONAS.ghostty);
    rig.terminal.hold = true;
    const promise = openTerminal(rig.io, { decoder: rig.decoder, clock: rig.clock, cache, process: rig.process });
    rig.clock.advance(250);
    const session = await promise;
    open.push(session);
    expect(session.caps.tier).toBe('D');
    expect(cache.list()).toEqual([]);
    rig.terminal.release();
    await settle();
    expect(session.caps.tier).toBe('A');
    expect(cache.list()[0]?.facts.answered).toBe(true);
  });

  it('applies per-terminal overrides stored in the cache, under caller and environment overrides', async () => {
    const cache = createMemoryCapsCache(() => 1);
    const first = await openOn(PERSONAS.ghostty, { cache });
    first.session.restore();
    const entry = cache.list()[0];
    cache.setOverrides(entry?.key ?? '', { tier: 'B', colorDepth: '256' });
    const second = await openOn(PERSONAS.ghostty, { cache, session: { overrides: { colorDepth: '16' } } });
    expect(second.session.caps.tier).toBe('B');
    expect(second.session.caps.colorDepth).toBe('16');
    second.session.restore();
    const third = await openOn(PERSONAS.ghostty, { cache, rig: { env: { ...PERSONAS.ghostty.env, DUCKY_TIER: 'C' } } });
    expect(third.session.caps.tier).toBe('C');
  });

  it('re-probes when asked not to use the cache', async () => {
    const cache = createMemoryCapsCache(() => 1);
    (await openOn(PERSONAS.ghostty, { cache })).session.restore();
    const { session } = await openOn(PERSONAS.ghostty, { cache, session: { useCache: false } });
    expect(session.caps.probe.source).toBe('probe');
  });
});

describe('enter', () => {
  it('enters the alternate screen, pushes game flags and the modes the caps allow', async () => {
    const { session, terminal } = await openOn(PERSONAS.ghostty, { session: { title: 'Shellduck' } });
    session.enter();
    expect(terminal.screen).toBe('alt');
    expect(terminal.cursorVisible).toBe(false);
    expect(terminal.title).toBe('Shellduck');
    expect(terminal.titleDepth).toBe(1);
    expect(terminal.kittyStacks.alt).toEqual([KITTY_FLAGS_GAME]);
    expect(terminal.kittyStacks.main).toEqual([]);
    expect(terminal.mouseTracking).toBe(1002);
    for (const mode of [1006, 1004, 2004, 2031, 2033, 2048]) expect(terminal.modes.has(mode)).toBe(true);
    expect(terminal.modes.has(1016)).toBe(false);
  });

  it('reads the flags back on the alternate screen and measures glyph widths', async () => {
    const { session } = await openOn(PERSONAS.vte);
    session.enter();
    await settle();
    expect(session.facts.widths).toEqual({ ambiguous: 1, emoji: 2, vs16: 1, zwj: 4 });
    expect(session.caps.unicode).toMatchObject({ vs16Wide: false, zwjJoined: false });
  });

  it('is idempotent', async () => {
    const { session, io } = await openOn(PERSONAS.ghostty);
    session.enter();
    const after = io.output;
    session.enter();
    expect(io.output).toBe(after);
  });

  it('can skip the width probe', async () => {
    const { session, io } = await openOn(PERSONAS.ghostty, { session: { measureWidths: false } });
    session.enter();
    expect(io.output).not.toContain('\x1b[6n');
  });

  it('turns on 1016 pixel reports only when asked and the decoder can convert them', async () => {
    const { session, terminal, decoder } = await openOn(PERSONAS.ghostty, { session: { pixelMouse: true } });
    session.enter();
    expect(terminal.modes.has(1016)).toBe(true);
    expect(decoder.cellPx).toEqual({ width: 8, height: 17 });
    session.setMouseTracking('off');
    expect(terminal.modes.has(1016)).toBe(false);
    expect(decoder.cellPx).toBeUndefined();
  });

  it('switches pixel reports with the tracking, for a game whose view the mouse turns', async () => {
    const { session, terminal, decoder } = await openOn(PERSONAS.ghostty);
    session.enter();
    expect(terminal.modes.has(1016)).toBe(false);
    session.setMouseTracking('motion', true);
    expect([terminal.modes.has(1003), terminal.modes.has(1016)]).toEqual([true, true]);
    expect(decoder.cellPx).toEqual({ width: 8, height: 17 });
    // Back to the menus: cells again, and the decoder knows.
    session.setMouseTracking('drag');
    expect([terminal.modes.has(1003), terminal.modes.has(1016)]).toEqual([false, false]);
    expect(decoder.cellPx).toBeUndefined();
  });

  it('starts in the keyboard and mouse modes the caller chose', async () => {
    const { session, terminal } = await openOn(PERSONAS.ghostty, { session: { keyboard: 'text', mouse: 'motion' } });
    session.enter();
    expect(terminal.kittyStacks.alt).toEqual([KITTY_FLAGS_TEXT]);
    expect(terminal.mouseTracking).toBe(1003);
  });
});

describe('mode switches', () => {
  it('switches the keyboard with one pop and one push', async () => {
    const { session, terminal } = await openOn(PERSONAS.kitty);
    session.enter();
    session.setKeyboardMode('text');
    expect(terminal.kittyStacks.alt).toEqual([KITTY_FLAGS_TEXT]);
    session.setKeyboardMode('legacy');
    expect(terminal.kittyStacks.alt).toEqual([]);
    session.setKeyboardMode('game');
    expect(terminal.kittyStacks.alt).toEqual([KITTY_FLAGS_GAME]);
    expect(session.keyboardMode).toBe('game');
  });

  it('changes mouse tracking up and down', async () => {
    const { session, terminal } = await openOn(PERSONAS.kitty);
    session.enter();
    session.setMouseTracking('motion');
    expect(terminal.mouseTracking).toBe(1003);
    session.setMouseTracking('buttons');
    expect(terminal.mouseTracking).toBe(1000);
    session.setMouseTracking('off');
    expect(terminal.mouseTracking).toBe(0);
    expect(terminal.modes.has(1006)).toBe(false);
  });

  it('falls back from motion to drag where motion is not supported', async () => {
    const { session, terminal } = await openOn({ ...PERSONAS.kitty, decrqm: { 1006: 2, 1003: 0, 2026: 2 } });
    session.enter();
    session.setMouseTracking('motion');
    expect(terminal.mouseTracking).toBe(1002);
  });

  it('writes nothing before enter, and applies the settings on enter', async () => {
    const { session, io, terminal } = await openOn(PERSONAS.kitty);
    const before = io.output;
    session.setKeyboardMode('text');
    session.setTitle('later');
    expect(io.output).toBe(before);
    session.enter();
    expect(terminal.kittyStacks.alt).toEqual([KITTY_FLAGS_TEXT]);
    expect(terminal.title).toBe('later');
  });

  it('sets the title while entered, stripped of controls', async () => {
    const { session, terminal } = await openOn(PERSONAS.kitty);
    session.enter();
    session.setTitle('evil\x1b]2;x\x07title');
    expect(terminal.title).toBe('evil]2;xtitle');
  });
});

describe('restore', () => {
  it('writes the teardown once, restores cooked mode and unsubscribes everything', async () => {
    const { session, io, terminal, process } = await openOn(PERSONAS.ghostty);
    session.enter();
    await settle();
    const before = io.output.length;
    session.restore();
    // The teardown, then the close sentinel: raw mode holds until the terminal answers it.
    expect(io.output.slice(before)).toBe(TEARDOWN_SEQUENCE + Seq.da1);
    expect(io.raw).toBe(true);
    await settle();
    expect(io.raw).toBe(false);
    expect(io.dataListeners).toBe(0);
    expect(process.totalListeners).toBe(0);
    expect(terminal.pristine).toBe(true);
    const after = io.output.length;
    session.restore();
    session.restore();
    expect(io.output.length).toBe(after);
    expect(session.state).toBe('closed');
  });

  it('aborts the writer first and writes the teardown straight to the TTY', async () => {
    const { session, io } = await openOn(PERSONAS.ghostty);
    session.enter();
    const writer = new FakeWriter(io);
    session.attachWriter(writer);
    session.setMouseTracking('motion');
    expect(writer.raw).toEqual([Seq.mouseMotionOn]);
    session.restore();
    expect(writer.aborted).toBe(1);
    expect(writer.raw).toHaveLength(1);
    expect(io.output.endsWith(TEARDOWN_SEQUENCE + Seq.da1)).toBe(true);
  });

  // Regression (Phase 1 audit RT-01): a signal in the hub's startup window ran the teardown, and
  // the presenter the hub was still building attached afterwards and wrote its first frame onto
  // the user's main screen (cursor hidden, colours set). Closing is final: a late writer is stopped.
  it('stops a writer attached after the session closed, so it can write nothing', async () => {
    const { session, io } = await openOn(PERSONAS.ghostty);
    session.enter();
    session.restore();
    const after = io.output;
    const late = new FakeWriter(io);
    session.attachWriter(late);
    expect(late.aborted).toBe(1);
    // The session never writes through it either (a title or mode change after close).
    session.setTitle('late');
    session.setMouseTracking('motion');
    expect(late.raw).toEqual([]);
    expect(io.output).toBe(after);
    // Detaching stays harmless.
    expect(() => session.attachWriter(undefined)).not.toThrow();
  });

  it('still restores when the writer worker is gone or the TTY write fails', async () => {
    const { session, io, terminal } = await openOn(PERSONAS.ghostty);
    session.enter();
    const writer = new FakeWriter(io);
    writer.throwOnAbort = true;
    session.attachWriter(writer);
    session.restore();
    await settle();
    expect(terminal.pristine).toBe(true);

    const logs: string[] = [];
    const second = await openOn(PERSONAS.ghostty, { session: { log: (m) => logs.push(m) } });
    second.session.enter();
    second.io.failWrites = true;
    expect(() => second.session.restore()).not.toThrow();
    await settle();
    expect(second.io.raw).toBe(false);
    expect(logs.some((m) => m.includes('EIO'))).toBe(true);
  });

  it('writes nothing when nothing was entered', async () => {
    const { session, io } = await openOn(PERSONAS.ghostty);
    const before = io.output;
    session.restore();
    expect(io.output).toBe(before);
    expect(io.raw).toBe(false);
  });

  it('deletes kitty images on terminals where APC is safe, only if images were shown', async () => {
    const ghostty = await openOn(PERSONAS.ghostty);
    ghostty.session.enter();
    ghostty.session.markGraphicsUsed();
    ghostty.session.restore();
    expect(ghostty.terminal.imagesDeleted).toBe(1);
    expect(ghostty.io.output).toContain(Seq.kittyPop + KITTY_DELETE_IMAGES);

    const apple = await openOn(PERSONAS.appleTerminal);
    apple.session.enter();
    apple.session.markGraphicsUsed();
    apple.session.restore();
    expect(apple.io.output).not.toContain(KITTY_DELETE_IMAGES);
    expect(apple.terminal.garbage).toEqual([]);
  });

  it('releases a probe in flight, so openTerminal never hangs', async () => {
    const rig = createRig(PERSONAS.silent);
    const promise = openTerminal(rig.io, { decoder: rig.decoder, clock: rig.clock, cache: createMemoryCapsCache(), process: rig.process, onSignal: () => true });
    rig.process.emit('SIGINT');
    const session = await promise;
    expect(session.state).toBe('closed');
    expect(session.caps.tier).toBe('D');
    // The app exits by itself: raw mode waits out the probe in flight (bounded by its timeout).
    rig.clock.advance(250);
    await settle();
    expect(rig.io.raw).toBe(false);
  });
});

describe('the decoder learns the keyboard encodings in force', () => {
  it('kitty flag 1 while game flags are pushed and honoured, legacy otherwise', async () => {
    const { session, decoder } = await openOn(PERSONAS.ghostty);
    expect(decoder.keyboardModes).toEqual({ kitty: false, win32: false });
    session.enter();
    expect(decoder.keyboardModes).toEqual({ kitty: true, win32: false });
    session.setKeyboardMode('legacy');
    expect(decoder.keyboardModes).toEqual({ kitty: false, win32: false });
    session.setKeyboardMode('game');
    session.restore();
    expect(decoder.keyboardModes).toEqual({ kitty: false, win32: false });
  });

  it('win32 records only while 9001 is on', async () => {
    const { session, decoder } = await openOn(PERSONAS.windowsTerminalLegacyKeys);
    session.enter();
    expect(decoder.keyboardModes).toEqual({ kitty: false, win32: true });
    session.restore();
    expect(decoder.keyboardModes).toEqual({ kitty: false, win32: false });
  });

  it('no kitty hint on a terminal that has no kitty protocol', async () => {
    const { session, decoder } = await openOn(PERSONAS.appleTerminal);
    session.enter();
    expect(decoder.keyboardModes?.kitty).toBe(false);
  });
});

describe('replies in flight never reach the shell', () => {
  /** Opens from the cache, so the confirming identify is still on the wire when we get the session. */
  async function fromCache(): Promise<TestRig & { session: DuckyTerminalSession; cache: CapsCache }> {
    const cache = createMemoryCapsCache(() => 1);
    (await openOn(PERSONAS.ghostty, { cache })).session.restore();
    const rig = createRig(PERSONAS.ghostty);
    rig.terminal.hold = true;
    const session = await openTerminal(rig.io, { decoder: rig.decoder, clock: rig.clock, cache, process: rig.process });
    open.push(session);
    return { ...rig, session, cache };
  }

  it('keeps raw mode and keeps reading after restore() until the DA1 lands', async () => {
    const { session, io, terminal } = await fromCache();
    expect(session.caps.probe.source).toBe('cache');
    session.restore();
    expect(session.state).toBe('closed');
    // Cooked mode now would echo the replies and leave them in the tty queue for the shell.
    expect(io.raw).toBe(true);
    expect(io.dataListeners).toBe(1);
    let closed = false;
    void session.closed.then(() => (closed = true));
    terminal.release();
    await settle();
    // The replies were read (and confirmed the cached record) instead of reaching the shell.
    expect(session.caps.probe.source).toBe('probe');
    expect(io.raw).toBe(false);
    expect(io.dataListeners).toBe(0);
    expect(closed).toBe(true);
  });

  it('reads a frame fence still in flight at exit before going cooked (Phase 0 gate D3: it echoed as ^[[0n)', async () => {
    const { session, io, terminal } = await openOn(PERSONAS.ghostty);
    session.enter();
    await settle();
    terminal.hold = true;
    io.write(Seq.fence); // the last frame's fence, unanswered when the player quits
    session.restore();
    expect(terminal.pristine).toBe(true);
    expect(io.raw).toBe(true);
    expect(io.dataListeners).toBe(1);
    terminal.release(); // the fence reply, then the close sentinel's
    await settle();
    expect(io.raw).toBe(false);
    expect(io.dataListeners).toBe(0);
  });

  it('a handled signal waits for the close sentinel too', async () => {
    const { session, io, terminal, process } = await openOn(PERSONAS.ghostty, { session: { onSignal: () => true } });
    session.enter();
    await settle();
    terminal.hold = true;
    io.write(Seq.fence);
    process.emit('SIGTERM');
    expect(session.state).toBe('closed');
    expect(io.raw).toBe(true);
    terminal.release();
    await settle();
    expect(io.raw).toBe(false);
    expect(process.kills).toEqual([]);
  });

  it('goes cooked after CLOSE_WAIT_MS when the terminal never answers the close sentinel', async () => {
    const { session, io, terminal, clock } = await openOn(PERSONAS.ghostty);
    session.enter();
    await settle();
    terminal.hold = true;
    session.restore();
    clock.advance(CLOSE_WAIT_MS - 1);
    await settle();
    expect(io.raw).toBe(true);
    clock.advance(1);
    await settle();
    expect(io.raw).toBe(false);
    expect(io.dataListeners).toBe(0);
  });

  it('restoreNow() does not wait for the close sentinel', async () => {
    const { session, io, terminal } = await openOn(PERSONAS.ghostty);
    session.enter();
    await settle();
    terminal.hold = true;
    session.restoreNow();
    expect(io.raw).toBe(false);
    expect(io.dataListeners).toBe(0);
  });

  it('restoreNow() (a crash, exit) sends no sentinel when nothing can read its reply, which echoed at the prompt (Phase 1 gate)', async () => {
    // An IO without a synchronous read (Windows): the reply would land on the cooked tty.
    const { session, io } = await openOn(PERSONAS.ghostty);
    io.syncDrain = 'unsupported';
    session.enter();
    await settle();
    const before = io.output.length;
    session.restoreNow();
    const after = io.output.slice(before);
    expect(after).toContain(TEARDOWN_SEQUENCE.slice(0, 8));
    expect(after.includes(Seq.da1)).toBe(false);
    expect(io.raw).toBe(false);
    // An uncaught exception reaches the same path through the exit hooks.
    const crashed = await openOn(PERSONAS.kitty);
    crashed.io.syncDrain = 'unsupported';
    crashed.session.enter();
    await settle();
    const mark = crashed.io.output.length;
    crashed.process.emit('uncaughtExceptionMonitor', new Error('boom'));
    expect(crashed.io.output.slice(mark).includes(Seq.da1)).toBe(false);
    expect(crashed.io.raw).toBe(false);
    // A slow link (SSH): the sentinel's own reply could not be back within the bound, so none is
    // sent; the bound is still spent reading what was already on its way.
    const remote = await openOn(PERSONAS.ghostty, { rig: { env: { ...PERSONAS.ghostty.env, SSH_CONNECTION: '10.0.0.2 50000 10.0.0.1 22' } } });
    remote.session.enter();
    await settle();
    const at = remote.io.output.length;
    remote.session.restoreNow();
    expect(remote.io.output.slice(at).includes(Seq.da1)).toBe(false);
    expect(remote.io.drains).toEqual([{ maxMs: EXIT_DRAIN_MS, bytes: '' }]);
    expect(remote.io.raw).toBe(false);
  });

  // Regression (Phase 1 audit RT-14): a crash went cooked at once, so the reply to a frame fence
  // written just before it landed on the cooked tty and echoed `^[[0n` at the prompt (about 1 in 40
  // mid-game crashes). The final restore now reads the replies in flight before it goes cooked.
  it('a crash with a frame fence in flight reads its reply before the tty goes cooked: nothing echoes', async () => {
    for (const event of ['uncaughtExceptionMonitor', 'exit']) {
      const { session, io, terminal, process } = await openOn(PERSONAS.ghostty);
      session.enter();
      await settle();
      const seen = events(session);
      // The presenter's fence is out and the terminal has not answered yet.
      terminal.hold = true;
      io.write(Seq.fence);
      const before = io.output.length;
      process.emit(event, new Error('boom'));
      // The teardown, then one sentinel: its reply ends the read (the terminal answers in order).
      expect(io.output.slice(before)).toBe(TEARDOWN_SEQUENCE + Seq.da1);
      expect(io.drains).toHaveLength(1);
      expect(io.drains[0]?.maxMs).toBe(EXIT_ANSWER_MS);
      expect(io.drains[0]?.bytes).toMatch(/^\x1b\[0n\x1b\[\?[0-9;]+c$/);
      expect(io.raw).toBe(false);
      expect(session.state).toBe('closed');
      expect(terminal.pristine).toBe(true);
      // Nothing is left to arrive on the cooked tty, and nothing was handed to the app.
      terminal.release();
      await settle();
      expect(io.echoed).toBe('');
      expect(seen.filter((e) => e.type === 'reply')).toEqual([]);
    }
  });

  it('without the synchronous read the same crash would echo (what the fake tty models)', async () => {
    const { session, io, terminal, process } = await openOn(PERSONAS.ghostty);
    io.syncDrain = 'unsupported';
    session.enter();
    await settle();
    terminal.hold = true;
    io.write(Seq.fence);
    process.emit('uncaughtExceptionMonitor', new Error('boom'));
    terminal.release();
    expect(io.echoed).toBe('\x1b[0n');
  });

  it('restoreNow() after restore() (a handled signal, then the exit) reads the close sentinel it is still owed', async () => {
    const { session, io, terminal, process } = await openOn(PERSONAS.ghostty, { session: { onSignal: () => true } });
    session.enter();
    await settle();
    terminal.hold = true;
    io.write(Seq.fence);
    process.emit('SIGTERM');
    expect(io.raw).toBe(true);
    const before = io.output.length;
    // The app exits before the terminal answered: the exit hook finishes the close synchronously.
    process.emit('exit');
    // No second sentinel: the one restore() sent is the one waited for.
    expect(io.output.length).toBe(before);
    expect(io.drains.map((d) => d.bytes)).toEqual([expect.stringMatching(/^\x1b\[0n\x1b\[\?[0-9;]+c$/)]);
    expect(io.raw).toBe(false);
    terminal.release();
    await settle();
    expect(io.echoed).toBe('');
  });

  it('restoreNow() reads nothing when nothing was drawn and nothing was asked', async () => {
    const { session, io } = await openOn(PERSONAS.kitty);
    await settle();
    const before = io.output.length;
    session.restoreNow();
    expect(io.output.length).toBe(before);
    expect(io.drains).toEqual([]);
    expect(io.raw).toBe(false);
  });

  it('restoreNow() with a probe batch in flight reads until that batch has its DA1', async () => {
    const { session, io, terminal } = await fromCache();
    // fromCache(): the background probe is out and held.
    session.restoreNow();
    expect(io.drains).toHaveLength(1);
    expect(io.drains[0]?.bytes).toMatch(/\x1b\[\?[0-9;]+c$/);
    expect(io.raw).toBe(false);
    terminal.release();
    await settle();
    expect(io.echoed).toBe('');
  });

  it('gives up after one probe timeout when the replies never come', async () => {
    const { session, io, clock } = await fromCache();
    session.restore();
    clock.advance(249);
    await settle();
    expect(io.raw).toBe(true);
    clock.advance(1);
    await settle();
    expect(io.raw).toBe(false);
  });

  it('settle() resolves once the batch in flight is answered, with the confirmed caps', async () => {
    const { session, terminal } = await fromCache();
    let settled = false;
    void session.settle().then(() => (settled = true));
    await settle();
    expect(settled).toBe(false);
    terminal.release();
    await settle();
    expect(settled).toBe(true);
    expect(session.caps.probe.source).toBe('probe');
  });

  it('settle() waits for late replies to a timed-out probe, bounded by the timeout', async () => {
    const rig = createRig(PERSONAS.ghostty);
    rig.terminal.hold = true;
    const promise = openTerminal(rig.io, { decoder: rig.decoder, clock: rig.clock, cache: null, process: rig.process });
    rig.clock.advance(250);
    const session = await promise;
    open.push(session);
    expect(session.caps.tier).toBe('D');
    let settled = false;
    void session.settle().then(() => (settled = true));
    rig.clock.advance(100);
    await settle();
    expect(settled).toBe(false);
    rig.terminal.release();
    await settle();
    expect(settled).toBe(true);
    expect(session.caps.tier).toBe('A');

    // A terminal that never answers costs one more timeout at most.
    const silent = await openOn(PERSONAS.silent, { advance: 250 });
    let done = false;
    void silent.session.settle().then(() => (done = true));
    silent.clock.advance(250);
    await settle();
    expect(done).toBe(true);
  });

  it('settle() resolves at once when nothing is in flight', async () => {
    const { session } = await openOn(PERSONAS.kitty);
    let settled = false;
    void session.settle().then(() => (settled = true));
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(true);
  });

  it('restoreNow() and the exit hook do not wait', async () => {
    const a = await fromCache();
    a.session.restoreNow();
    expect(a.io.raw).toBe(false);
    expect(a.io.dataListeners).toBe(0);
    const b = await fromCache();
    b.session.restore();
    expect(b.io.raw).toBe(true);
    b.process.emit('exit');
    expect(b.io.raw).toBe(false);
  });

  it('a SIGTSTP mid-drain goes cooked before stopping', async () => {
    const { session, io, process } = await fromCache();
    session.restore();
    expect(io.raw).toBe(true);
    process.emit('SIGTSTP');
    expect(io.raw).toBe(false);
    expect(process.kills).toEqual([[process.pid, 'SIGSTOP']]);
  });

  it('drops keys typed during the drain and sends no new queries', async () => {
    const { session, io, terminal } = await fromCache();
    const seen = events(session);
    session.restore();
    const before = io.output;
    terminal.type('q');
    terminal.type('\x1b[?997;1n');
    await settle();
    expect(seen).toEqual([]);
    expect(io.output).toBe(before);
  });
});

describe('process hooks', () => {
  it('restores and re-raises on SIGINT, SIGTERM and SIGHUP', async () => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      const { session, terminal, process } = await openOn(PERSONAS.kitty);
      session.enter();
      process.emit(signal);
      expect(terminal.pristine).toBe(true);
      expect(process.kills).toEqual([[process.pid, signal]]);
    }
  });

  it('lets the app exit by itself', async () => {
    const seen: string[] = [];
    const { session, terminal, process } = await openOn(PERSONAS.kitty, { session: { onSignal: (s) => seen.push(s) > 0 } });
    session.enter();
    process.emit('SIGTERM');
    expect(terminal.pristine).toBe(true);
    expect(seen).toEqual(['SIGTERM']);
    expect(process.kills).toEqual([]);
  });

  it('restores on exit and on uncaught exceptions', async () => {
    for (const event of ['exit', 'uncaughtExceptionMonitor']) {
      const { session, terminal, process } = await openOn(PERSONAS.kitty);
      session.enter();
      process.emit(event, new Error('boom'));
      expect(terminal.pristine).toBe(true);
      expect(session.state).toBe('closed');
    }
  });

  it('suspends on SIGTSTP and re-enters on SIGCONT with a full repaint', async () => {
    const { session, terminal, process, io } = await openOn(PERSONAS.ghostty, { session: { title: 'Pond' } });
    session.enter();
    const seen = events(session);
    process.emit('SIGTSTP');
    expect(terminal.pristine).toBe(true);
    expect(session.state).toBe('suspended');
    // Raw mode holds until the stop sentinel is answered, then the stop goes cooked.
    expect(io.raw).toBe(true);
    await settle();
    expect(io.raw).toBe(false);
    expect(process.kills).toEqual([[process.pid, 'SIGSTOP']]);
    process.emit('SIGCONT');
    expect(session.state).toBe('entered');
    expect(io.raw).toBe(true);
    expect(terminal.screen).toBe('alt');
    expect(terminal.kittyStacks.alt).toEqual([KITTY_FLAGS_GAME]);
    expect(terminal.titleDepth).toBe(1);
    expect(terminal.title).toBe('Pond');
    await settle();
    expect(seen.filter((e) => e.type !== 'reply').map((e) => e.type)).toEqual(['visibility', 'visibility', 'resize']);
    session.restore();
    expect(terminal.pristine).toBe(true);
  });

  it('queues the teardown and the stop sentinel behind the writer, and stops once it is answered', async () => {
    const { session, process, io } = await openOn(PERSONAS.ghostty);
    session.enter();
    const writer = new FakeWriter(io);
    session.attachWriter(writer);
    process.emit('SIGTSTP');
    expect(writer.raw.slice(-2)).toEqual([TEARDOWN_SEQUENCE, Seq.da1]);
    expect(process.kills).toEqual([]);
    await settle();
    expect(process.kills).toEqual([[process.pid, 'SIGSTOP']]);
    expect(io.raw).toBe(false);
  });

  it('reads a frame fence reply still in flight before going cooked (regression: it echoed as ^[[0n)', async () => {
    const { session, process, io, terminal } = await openOn(PERSONAS.ghostty);
    session.enter();
    terminal.hold = true;
    io.write(Seq.fence); // a frame's fence, unanswered when the player presses Ctrl+Z
    process.emit('SIGTSTP');
    expect(io.raw).toBe(true);
    terminal.release(); // the fence reply, then the sentinel's
    await settle();
    expect(io.raw).toBe(false);
    expect(process.kills).toEqual([[process.pid, 'SIGSTOP']]);
  });

  it('stops after SUSPEND_WAIT_MS when the terminal never answers the sentinel', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const { session, process, io, terminal } = await openOn(PERSONAS.ghostty);
    session.enter();
    terminal.hold = true;
    process.emit('SIGTSTP');
    vi.advanceTimersByTime(SUSPEND_WAIT_MS - 1);
    expect(process.kills).toEqual([]);
    expect(io.raw).toBe(true);
    vi.advanceTimersByTime(1);
    expect(process.kills).toEqual([[process.pid, 'SIGSTOP']]);
    expect(io.raw).toBe(false);
  });

  it('a SIGCONT inside the wait cancels the stop, and the late sentinel reply then means nothing', async () => {
    const { session, process, io, terminal } = await openOn(PERSONAS.ghostty);
    session.enter();
    terminal.hold = true;
    process.emit('SIGTSTP');
    process.emit('SIGCONT');
    expect(session.state).toBe('entered');
    terminal.release();
    await settle();
    expect(process.kills).toEqual([]);
    expect(io.raw).toBe(true);
    session.restore();
  });

  it('re-asserts raw mode and the modes after a stop it did not start, without a second kitty push', async () => {
    const { session, terminal, process, io } = await openOn(PERSONAS.ghostty);
    session.enter();
    io.rawCalls.length = 0;
    process.emit('SIGCONT');
    expect(io.rawCalls).toEqual([false, true]);
    expect(terminal.kittyStacks.alt).toEqual([KITTY_FLAGS_GAME]);
    expect(terminal.titleDepth).toBe(1);
    session.restore();
    expect(terminal.pristine).toBe(true);
  });

  it('suspends from before enter without touching the screen (only the stop sentinel goes out)', async () => {
    const { session, io, process } = await openOn(PERSONAS.ghostty);
    const before = io.output;
    process.emit('SIGTSTP');
    expect(io.output).toBe(before + Seq.da1);
    process.emit('SIGCONT');
    expect(session.state).toBe('ready');
    expect(io.raw).toBe(true);
  });

  it('has no job control on Windows', async () => {
    const { session, process, terminal } = await openOn(PERSONAS.windowsTerminal);
    session.enter();
    expect(process.listenerCount('SIGTSTP')).toBe(0);
    session.suspend();
    expect(session.state).toBe('entered');
    expect(terminal.screen).toBe('alt');
  });

  it('allows one live session per process', async () => {
    const first = await openOn(PERSONAS.kitty);
    const rig = createRig(PERSONAS.kitty);
    await expect(openTerminal(rig.io, { decoder: rig.decoder, clock: rig.clock, cache: null, process: first.process })).rejects.toThrow(/already open/);
    first.session.restore();
    const second = await openTerminal(rig.io, { decoder: rig.decoder, clock: rig.clock, cache: null, process: first.process });
    open.push(second);
    expect(second.state).toBe('ready');
  });
});

describe('resize', () => {
  it('emits a resize and asks for the new cell size where there is no in-band resize', async () => {
    const { session, io, terminal } = await openOn(PERSONAS.alacritty);
    session.enter();
    const seen = events(session);
    const before = io.output.length;
    io.resize({ width: 90, height: 30 });
    expect(session.size).toEqual({ width: 90, height: 30 });
    expect(io.output.slice(before)).toBe(CELL_SIZE_QUERY);
    await settle();
    expect(seen[0]).toMatchObject({ type: 'resize', cols: 90, rows: 30 });
    expect(session.caps.cellPx).toEqual(terminal.persona.cellPx);
    expect(session.facts.textPx).toEqual({ width: 900, height: 630 });
  });

  it('keeps a cell-size answer that arrives while another batch is waiting', async () => {
    const { session, io, terminal } = await openOn({ ...PERSONAS.alacritty, cellPx: { width: 10, height: 21 } });
    // Font zoom: the next 16 t answer is the new cell size. Both answers are held so the palette
    // batch (written after the 16 t query) is waiting when the size answer arrives.
    (terminal.persona as { cellPx?: { width: number; height: number } }).cellPx = { width: 12, height: 25 };
    terminal.hold = true;
    io.resize({ width: 90, height: 30 });
    terminal.type('\x1b[?997;1n');
    terminal.release();
    await settle();
    expect(session.caps.cellPx).toEqual({ width: 12, height: 25 });
  });

  it('ignores a resize that changes nothing', async () => {
    const { session, io } = await openOn(PERSONAS.alacritty);
    const seen = events(session);
    io.resize({ width: 120, height: 40 });
    await settle();
    expect(seen).toEqual([]);
  });

  it('takes in-band resize reports (2048) with pixel sizes, once', async () => {
    const { session, terminal, io } = await openOn(PERSONAS.ghostty);
    session.enter();
    await settle();
    const seen = events(session);
    const before = io.output.length;
    terminal.type('\x1b[48;30;100;510;800t');
    terminal.type('\x1b[48;30;100;510;800t');
    expect(seen.filter((e) => e.type === 'resize')).toHaveLength(1);
    expect(session.size).toEqual({ width: 100, height: 30 });
    expect(session.facts.textPx).toEqual({ width: 800, height: 510 });
    expect(session.caps.cellPx).toEqual({ width: 8, height: 17 });
    // The SIGWINCH that follows is a duplicate and asks nothing.
    io.resize({ width: 100, height: 30 });
    expect(io.output.length).toBe(before);
  });
});

describe('events', () => {
  it('buffers input that arrives before anyone listens', async () => {
    const { session, terminal } = await openOn(PERSONAS.kitty);
    terminal.type('ab');
    const seen = events(session);
    await settle();
    expect(seen.map((e) => (e.type === 'key' ? e.key : e.type))).toEqual(['a', 'b']);
  });

  it('passes replies on to listeners (the presenter needs DSR fences)', async () => {
    const { session, terminal } = await openOn(PERSONAS.kitty);
    const seen = events(session);
    terminal.type('\x1b[0n');
    expect(seen).toMatchObject([{ type: 'reply', kind: 'dsr', status: 0 }]);
  });

  it('flushes a lone ESC when the decoder deadline passes', async () => {
    const { session, terminal, clock } = await openOn(PERSONAS.kitty);
    const seen = events(session);
    terminal.type('\x1b');
    expect(seen).toEqual([]);
    clock.advance(30);
    expect(seen).toMatchObject([{ type: 'key', key: 'escape' }]);
  });

  it('re-reads the palette when the colour scheme flips', async () => {
    const { session, terminal } = await openOn({ ...PERSONAS.ghostty, bg: 'rgb:0000/0000/0000' });
    session.enter();
    await settle();
    expect(session.caps.palette.dark).toBe(true);
    const changes: TerminalCaps[] = [];
    session.onCaps((c) => changes.push(c));
    (terminal.persona as { bg?: string }).bg = 'rgb:ffff/ffff/ffff';
    terminal.type('\x1b[?997;2n');
    await settle();
    expect(session.caps.palette.dark).toBe(false);
    expect(changes).toHaveLength(1);
  });

  it('stops delivering after unsubscribe', async () => {
    const { session, terminal } = await openOn(PERSONAS.kitty);
    const seen: DecodedEvent[] = [];
    const off = session.onEvent((e) => seen.push(e));
    off();
    events(session);
    terminal.type('x');
    expect(seen).toEqual([]);
  });
});

describe('without a terminal', () => {
  it('is passive without a TTY: Tier D, nothing written, nothing read', async () => {
    const { session, io, process } = await openOn(PERSONAS.ghostty, { rig: { isTTY: false } });
    expect(session.state).toBe('passive');
    expect(session.caps.tier).toBe('D');
    session.enter();
    session.setTitle('x');
    session.restore();
    expect(io.output).toBe('');
    expect(io.rawCalls).toEqual([]);
    expect(io.dataListeners).toBe(0);
    expect(process.totalListeners).toBe(0);
  });

  it('is passive in CI and with TERM=dumb', async () => {
    for (const env of [{ ...PERSONAS.ghostty.env, CI: 'true' }, { TERM: 'dumb' }]) {
      const { session, io } = await openOn(PERSONAS.ghostty, { rig: { env } });
      expect(session.state).toBe('passive');
      expect(io.output).toBe('');
    }
  });

  it('opens no cache file when passive', async () => {
    const rig = createRig(PERSONAS.ghostty, { isTTY: false, env: { DUCKY_HOME: '/nonexistent/ducky' } });
    const session = await openTerminal(rig.io, { decoder: rig.decoder, clock: rig.clock, process: rig.process });
    expect(session.caps.tier).toBe('D');
  });
});
