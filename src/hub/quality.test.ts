/**
 * The quality link (CR-06, GM-04 follow-up): in the hub the ladder's colour rungs did nothing. The
 * composition root applied only a rung's pixel mode, never its colours, and built the ladder without
 * the game's own pixel modes; and a pixel mode one game stepped down to stayed on the root for the
 * hub's screens and the next game.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { AnyGameModule, DecodedEvent, FrameStats, Keymap, QualityStep, RootSurface } from '../engine/contracts/index.js';
import { FRAME_BUDGETS, rect } from '../engine/contracts/index.js';
import { measureUnicodeOf, surfaceCapsOf } from '../engine/app/index.js';
import { TEST_THEME, fakeInput } from '../engine/game/testing/fakes.js';
import { walker } from '../engine/game/testing/toy-games.js';
import { manualClock } from '../engine/loop/index.js';
import { createGlyphMeasure, createSurface } from '../engine/index.js';
import { testCaps } from '../engine/render/present-fixture.js';
import type { SudocadeTerminalSession } from '../engine/term/index.js';
import { Box, Slot, builtinTheme, h } from '../tui/index.js';
import { createHubPauseOverlay } from './app/index.js';
import { SLOT_GAME, createHubBus, engineHubEntry, type GameSlot, type HubGameEntry } from './contracts/index.js';
import { createHubDisplay, HUB_UI_MIN_FRAME_MS } from './display.js';
import { createGameHost, type GameHost } from './game-host.js';
import { createAtomicWriter } from './home/index.js';
import { openGameLibrary } from './library.js';
import { createQualityLink, rungInForce } from './quality.js';

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups) await c().catch(() => undefined);
  cleanups = [];
});

const RUNG: QualityStep = { fps: 10, pixelMode: 'half', colorDepth: '256', rgbBits: 8 };
const running: GameSlot = { status: 'running', gameId: 'walker', runtime: 'engine', startedAt: 0 };

describe('rungInForce', () => {
  it('is the live engine game’s rung only while that game draws on screen', () => {
    expect(rungInForce(running, true, RUNG)).toBe(RUNG);
    expect(rungInForce({ ...running, status: 'paused', pausedBy: 'menu', menuOpen: true }, true, RUNG)).toBe(RUNG);
    // Hidden behind a hub section, ended, or a classic game (it owns the whole terminal itself).
    expect(rungInForce({ ...running, status: 'paused', pausedBy: 'host' }, false, RUNG)).toBeUndefined();
    expect(rungInForce({ status: 'idle' }, false, RUNG)).toBeUndefined();
    expect(rungInForce({ ...running, runtime: 'classic' }, true, RUNG)).toBeUndefined();
  });
});

describe('createQualityLink', () => {
  it('builds the ladder from the pixel modes the game draws with, and applies its first rung', () => {
    const caps = testCaps({ colorDepth: 'truecolor' });
    expect(caps.pixelModes).toContain('octant');
    const applied: (QualityStep | undefined)[] = [];
    const link = createQualityLink({ caps: () => caps, apply: (r) => void applied.push(r), slot: () => running, visible: () => true, current: () => undefined });
    // A game that draws half blocks only (Snake, Cloud Hopper, Tic-Tac-Toe): no octant, sextant or
    // quadrant rung, which would each cost a step down and save nothing.
    const half = link.ladder({ pixelModes: ['half'] });
    expect(new Set(half.rungs.map((r) => r.pixelMode))).toEqual(new Set(['half']));
    expect(applied).toEqual([half.current]);
    expect(half.current).toMatchObject({ pixelMode: 'half', colorDepth: 'truecolor', rgbBits: 8 });
    // The last one has fewer colours, and still 24 bits of them (engine.md §8).
    expect(half.rungs.slice(-2).map((r) => `${r.colorDepth}/${r.rgbBits}`)).toEqual(['truecolor/8', 'truecolor/5']);
    // A game that names no modes gets every mode the terminal draws.
    const any = link.ladder({});
    expect(any.current.pixelMode).toBe('octant');
    expect(new Set(any.rungs.map((r) => r.pixelMode))).toEqual(new Set(['octant', 'sextant', 'quadrant', 'half']));
  });

  /** A game host over a real ladder whose every frame is reported `bytes` large (so only fewer colours can help). */
  async function hostOver(o: { root: () => RootSurface; present: () => FrameStats | undefined; apply: (rung: QualityStep | undefined) => void; bytes: number }) {
    const dir = await mkdtemp(join(tmpdir(), 'sudocade-quality-'));
    const library = await openGameLibrary({ paths: { store: dir, saves: dir }, writer: createAtomicWriter(), now: () => 1_000, debounceMs: 0 });
    cleanups.push(async () => {
      await library.close().catch(() => undefined);
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    });
    const clock = manualClock();
    // Over a slow link, where the ladder goes all the way down to 256 colours.
    const caps = testCaps({ colorDepth: 'truecolor', budget: FRAME_BUDGETS.ssh });
    const bus = createHubBus();
    const meta = { ...walker.meta, pixelModes: ['half'] as const };
    const entry: HubGameEntry = engineHubEntry({ meta, load: async () => ({ ...walker, meta }) as unknown as AnyGameModule }, { controls: 'Arrows walk' });
    const applied: (QualityStep | undefined)[] = [];
    let host: GameHost | undefined;
    const link = createQualityLink({
      caps: () => caps,
      apply: (r) => {
        applied.push(r);
        o.apply(r);
      },
      slot: () => host!.slot(),
      visible: () => host!.visible,
      current: () => host!.session()?.quality,
    });
    host = createGameHost({
      catalog: { get: (id) => (id === 'walker' ? entry : undefined), unavailable: () => undefined },
      library,
      bus,
      clock,
      now: () => 5_000,
      root: o.root,
      present: () => {
        const stats = o.present();
        return stats === undefined ? undefined : { ...stats, bytes: o.bytes };
      },
      backpressure: () => false,
      input: fakeInput(),
      caps: () => caps,
      theme: () => TEST_THEME,
      reducedMotion: () => false,
      overlay: createHubPauseOverlay(bus),
      ladder: (m) => link.ladder(m),
      onQuality: (rung) => link.onQuality(rung),
      runClassic: async () => ({ kind: 'exited' }),
      requestFrame: () => undefined,
      log: () => undefined,
      seed: () => 42,
    });
    bus.onCommand((cmd) => host!.handle(cmd));
    await host.launch('walker');
    return { host, link, clock, caps, applied };
  }

  it('hands every ladder move of a real game session to the screen, down to the colour rungs, and resets when the game leaves', async () => {
    const caps = testCaps({ colorDepth: 'truecolor' });
    const root = createSurface({ size: { width: 80, height: 24 }, caps: surfaceCapsOf(caps), measure: createGlyphMeasure(measureUnicodeOf(caps)) });
    let presents = 0;
    const { host, link, clock, applied } = await hostOver({
      root: () => root,
      present: (): FrameStats => ({ frameId: ++presents, bytes: 0, cellsChanged: 1, encodeMs: 0.1, fullRepaint: false, skipped: false, fenced: false }),
      apply: () => undefined,
      // Far over the byte target at every frame rate.
      bytes: FRAME_BUDGETS.gpu.bytesPerFrame * 40,
    });
    host.placed(rect(2, 1, 40, 12), false);
    link.sync();
    const first = host.session()!.quality!;
    expect(applied[0]).toEqual(first);
    expect(first).toMatchObject({ pixelMode: 'half', rgbBits: 8, colorDepth: 'truecolor' });

    for (let t = 0; t < 60_000; t += 5) clock.advance(5);
    const seen = applied.filter((r): r is QualityStep => r !== undefined).map((r) => `${r.fps}:${r.colorDepth}/${r.rgbBits}`);
    // Frame-rate rungs first, then 5-bit RGB, then the 256-colour cube: each one reached the screen.
    expect(seen).toContain('15:truecolor/8');
    expect(seen.some((s) => s.endsWith('truecolor/5'))).toBe(true);
    expect(seen[seen.length - 1]).toMatch(/:256\/8$/);
    expect(host.session()!.quality).toMatchObject({ colorDepth: '256' });
    expect(applied[applied.length - 1]).toEqual(host.session()!.quality);

    // Behind a hub section the game no longer draws: the hub's screens get the terminal's best back…
    host.placed(undefined, false);
    link.sync();
    expect(applied[applied.length - 1]).toBeUndefined();
    // …and the game's rung returns with the game.
    host.placed(rect(2, 1, 40, 12), false);
    link.sync();
    expect(applied[applied.length - 1]).toMatchObject({ colorDepth: '256' });
    // Ended: nothing is left in force for the next game or the picker preview.
    host.handle({ type: 'game.quit', save: false });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    link.sync();
    expect(host.slot().status).toBe('idle');
    expect(applied[applied.length - 1]).toBeUndefined();
  });

  // The whole chain on the hub's real display: game session → ladder → link → display → bytes.
  it('a game whose ladder reaches the 256-colour rung is written in palette colours, and the hub in truecolor again afterwards', async () => {
    const listeners = new Set<(e: DecodedEvent) => void>();
    const termCaps = testCaps({ colorDepth: 'truecolor' });
    const term = {
      caps: termCaps,
      size: { width: 80, height: 24 },
      repaint: () => undefined,
      attachWriter: () => undefined,
      setMouseTracking: () => undefined,
      setKeyboardMode: () => undefined,
      onEvent: (l: (e: DecodedEvent) => void) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      onCaps: () => () => undefined,
    } as unknown as SudocadeTerminalSession;
    const wall = { now: 10_000 };
    const answerFence = (): void => [...listeners].forEach((l) => l({ type: 'reply', kind: 'dsr', status: 0, time: wall.now } as DecodedEvent));
    const written: string[] = [];
    const display = await createHubDisplay({
      term,
      io: { outFd: -1, write: (bytes: Uint8Array) => void written.push(Buffer.from(bytes).toString('latin1')) } as never,
      clock: () => wall.now,
      now: () => wall.now,
      tokens: () => builtinTheme('duck').tokens,
      reducedMotion: () => true,
      mouse: () => ({ enabled: false, hover: false }),
      keymap: (): Keymap | undefined => undefined,
      writer: 'inline',
      log: () => undefined,
    });
    cleanups.push(async () => display.dispose());
    const { host, link, clock } = await hostOver({
      root: () => display.root(),
      present: () => {
        wall.now += 50;
        const stats = display.compose();
        // The terminal keeps up: it answers every frame's fence at once.
        answerFence();
        return stats;
      },
      apply: (rung) => display.setQuality(rung),
      bytes: FRAME_BUDGETS.gpu.bytesPerFrame * 40,
    });
    display.afterPaint((paint) => {
      const at = paint.slots.get(SLOT_GAME);
      host.placed(at, at !== undefined && paint.damagedSlots.has(SLOT_GAME));
      link.sync();
    });
    const playScreen = h(Box, { width: '100%', height: '100%', bg: 'surface.base' }, h(Slot, { slot: SLOT_GAME, position: 'absolute', left: 0, top: 0, width: 40, height: 12 }));
    display.ui.render(playScreen);
    display.request(true);
    await new Promise((r) => setTimeout(r, HUB_UI_MIN_FRAME_MS + 5));
    answerFence();
    expect(host.visible).toBe(true);
    expect(display.root().pixelMode).toBe('half');
    // As the composition root does once a game runs: the playing frame budget, not the idle one.
    display.setBudget(true);

    const TRUE = /\x1b\[[0-9;]*[34]8;2;\d+;\d+;\d+/;
    const CUBE = /\x1b\[[0-9;]*[34]8;5;\d+/;
    const run = (ms: number): string => {
      written.length = 0;
      for (let t = 0; t < ms; t += 5) clock.advance(5);
      return written.join('');
    };
    // At the top rung the game's frames carry 24-bit colours.
    const before = run(200);
    expect(before).toMatch(TRUE);
    expect(before).not.toMatch(CUBE);
    // Every frame is over the byte target: the ladder walks down to its last rung.
    run(60_000);
    expect(host.session()!.quality).toMatchObject({ colorDepth: '256' });
    const after = run(2_000);
    expect(after).toMatch(CUBE);
    expect(after).not.toMatch(TRUE);

    // The game ends: the hub's own screen is drawn in the terminal's full colours and finest pixels.
    host.handle({ type: 'game.quit', save: false });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(host.slot().status).toBe('idle');
    written.length = 0;
    answerFence();
    wall.now += 1_000;
    display.ui.render(h(Box, { width: '100%', height: '100%', bg: 'accent.primary' }));
    display.request(true);
    await new Promise((r) => setTimeout(r, HUB_UI_MIN_FRAME_MS + 5));
    expect(display.root().pixelMode).toBe('octant');
    expect(written.join('')).toMatch(TRUE);
    expect(written.join('')).not.toMatch(CUBE);
  });
});
