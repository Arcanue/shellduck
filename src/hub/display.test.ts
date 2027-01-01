// The hub display's input routing (fake terminal, inline writer): a click on the UI that launches a
// game must not also play in it, and the display never rebuilds a presenter after dispose().
import { describe, expect, it, vi } from 'vitest';

import type { DecodedEvent, InputEvent, Keymap, MouseInputEvent, TerminalCaps } from '../engine/contracts/index.js';
import type { Rect } from '../engine/contracts/index.js';
import { Attr, FRAME_BUDGETS, MULTI_CLICK_MS, Mod, mix, rect, rgb } from '../engine/contracts/index.js';
import { createQuantizer } from '../engine/render/index.js';
import { testCaps } from '../engine/render/present-fixture.js';
import type { SudocadeTerminalSession } from '../engine/term/index.js';
import type { ReactElement } from 'react';
import { Box, Input, Portal, Slot, Text, h, useUiEnv } from '../tui/index.js';
import { builtinTheme } from '../tui/index.js';
import { SLOT_GAME, SLOT_PREVIEW } from './contracts/index.js';
import { SCRIM_AMOUNT } from '../tui/host/paint.js';
import { createHubDisplay, createHubInputRouter, HUB_OWED_RETRY_MS, HUB_UI_MIN_FRAME_MS, LAUNCH_KEY_HOLD_MAX, LAUNCH_KEY_HOLD_MS, type GameFocus, type HubDisplay } from './display.js';

interface FakeTerm {
  /** Every tracking the display asked for, `+px` with pixel reports. */
  readonly tracking: string[];
  readonly term: SudocadeTerminalSession;
  emit(event: DecodedEvent): void;
  readonly writers: unknown[];
}

function fakeTerm(caps: TerminalCaps = testCaps()): FakeTerm {
  const listeners = new Set<(e: DecodedEvent) => void>();
  const writers: unknown[] = [];
  const tracking: string[] = [];
  const term = {
    caps,
    size: { width: 80, height: 24 },
    repaint: () => undefined,
    attachWriter: (w: unknown) => void writers.push(w),
    setMouseTracking: (mode: string, pixels?: boolean) => void tracking.push(`${mode}${pixels === true ? '+px' : ''}`),
    setKeyboardMode: () => undefined,
    onEvent: (l: (e: DecodedEvent) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    onCaps: () => () => undefined,
  } as unknown as SudocadeTerminalSession;
  return { term, writers, tracking, emit: (e) => [...listeners].forEach((l) => l(e)) };
}

async function setup(): Promise<{ display: HubDisplay; t: FakeTerm; clock: { now: number }; game: InputEvent[]; ui: string[]; toastClicks: () => number; hover: () => boolean; frames: () => number }> {
  const t = fakeTerm();
  const clock = { now: 10_000 };
  const display = await createHubDisplay({
    term: t.term,
    io: { outFd: -1, write: () => undefined } as never,
    clock: () => clock.now,
    now: () => clock.now,
    tokens: () => builtinTheme('duck').tokens,
    reducedMotion: () => true,
    mouse: () => ({ enabled: true, hover: false }),
    keymap: (): Keymap | undefined => undefined,
    writer: 'inline',
    log: () => undefined,
  });
  const game: InputEvent[] = [];
  const ui: string[] = [];
  display.gameInput.onEvent((e) => void game.push(e as InputEvent));
  let onScreen = false;
  display.routing({ game: () => ({ onScreen, hasFocus: onScreen, rect: onScreen ? rect(0, 0, 60, 24) : undefined }), overlayOpen: () => false });
  // The play screen: the game slot, and a toast drawn over its top-right corner.
  let toastClicks = 0;
  let hover = false;
  let frames = 0;
  display.afterPaint(() => void frames++);
  display.ui.render(
    h(
      Box,
      { width: '100%', height: '100%' },
      h(Slot, { slot: SLOT_GAME, position: 'absolute', left: 0, top: 0, width: 60, height: 24 }),
      h(
        Portal,
        null,
        h(Box, {
          layer: 'overlay',
          position: 'absolute',
          top: 0,
          left: 40,
          width: 20,
          height: 3,
          bg: 'surface.overlay',
          hoverStyle: { bold: true },
          onClick: () => void toastClicks++,
          onPointerEnter: () => void (hover = true),
          onPointerLeave: () => void (hover = false),
        }),
      ),
    ),
  );
  // The "UI" launches the game on its first press (a click on the selected picker row).
  const realDispatch = display.ui.dispatch.bind(display.ui);
  (display.ui as { dispatch: typeof realDispatch }).dispatch = (event) => {
    if (event.type === 'mouse') {
      ui.push(event.action);
      if (event.action === 'down') onScreen = true;
    }
    return realDispatch(event);
  };
  return { display, t, clock, game, ui, toastClicks: () => toastClicks, hover: () => hover, frames: () => frames };
}

/** Lets the frame scheduler run (a paced frame is at most HUB_UI_MIN_FRAME_MS away). */
const nextFrame = (): Promise<void> => new Promise((r) => setTimeout(r, HUB_UI_MIN_FRAME_MS + 5));

const mouse = (action: MouseInputEvent['action'], x: number, y: number, time: number): DecodedEvent => ({ type: 'mouse', action, button: 'left', x, y, mods: 0, dx: 0, dy: 0, time }) as DecodedEvent;

describe('the mouse the hub asks the terminal for', () => {
  it('is plain motion in pixels while a game turns its view with it, and drags in cells before and after', async () => {
    const t = fakeTerm();
    const clock = { now: 10_000 };
    let look = false;
    let enabled = true;
    const display = await createHubDisplay({
      term: t.term,
      io: { outFd: -1, write: () => undefined } as never,
      clock: () => clock.now,
      now: () => clock.now,
      tokens: () => builtinTheme('duck').tokens,
      reducedMotion: () => true,
      mouse: () => ({ enabled, hover: false }),
      keymap: (): Keymap | undefined => undefined,
      writer: 'inline',
      log: () => undefined,
    });
    display.routing({ game: () => ({ onScreen: true, hasFocus: true, rect: rect(0, 0, 60, 24), look }), overlayOpen: () => false });
    const frame = async (): Promise<void> => {
      clock.now += 50;
      display.request(true);
      await nextFrame();
    };
    await frame();
    look = true;
    await frame();
    await frame();
    look = false;
    await frame();
    look = true;
    enabled = false;
    await frame();
    expect(t.tracking).toEqual(['drag', 'motion+px', 'drag', 'off']);
    await display.dispose();
  });
});

describe('hub display routing', () => {
  it('a game whose view the pointer turns hears it over the list and the toasts too, and not under a dialog', async () => {
    const { display, t, clock, game } = await setup();
    let look = false;
    let overlay = false;
    display.routing({ game: () => ({ onScreen: true, hasFocus: true, rect: rect(0, 0, 60, 24), look }), overlayOpen: () => overlay });
    const heard = (x: number, y: number): number => {
      game.length = 0;
      t.emit(mouse('move', x, y, (clock.now += 1000)));
      return game.length;
    };
    // The view, the list beside it, a toast over it.
    expect([heard(10, 10), heard(70, 10), heard(50, 1)]).toEqual([1, 0, 0]);
    look = true;
    expect([heard(10, 10), heard(70, 10), heard(50, 1)]).toEqual([1, 1, 1]);
    // A click there is the list's alone.
    game.length = 0;
    t.emit(mouse('down', 70, 10, (clock.now += 1000)));
    t.emit(mouse('up', 70, 10, clock.now));
    expect(game).toEqual([]);
    overlay = true;
    expect(heard(70, 10)).toBe(0);
    await display.dispose();
  });

  it('drops the second press of the double-click that launched a game (and its release), not later ones', async () => {
    const { display, t, clock, game, ui } = await setup();
    t.emit(mouse('down', 10, 5, clock.now));
    t.emit(mouse('up', 10, 5, clock.now));
    expect(ui).toEqual(['down', 'up']);
    clock.now += 150;
    t.emit(mouse('down', 10, 5, clock.now));
    t.emit(mouse('drag', 11, 5, clock.now));
    t.emit(mouse('up', 11, 5, clock.now));
    expect(game.filter((e) => e.type === 'mouse')).toEqual([]);
    clock.now += MULTI_CLICK_MS;
    t.emit(mouse('down', 10, 5, clock.now));
    t.emit(mouse('up', 10, 5, clock.now));
    expect(game.filter((e) => e.type === 'mouse').map((e) => (e as MouseInputEvent).action)).toEqual(['down', 'up', 'click']);
    await display.dispose();
  });

  // Regression (SH-16): any press on the game within MULTI_CLICK_MS of a UI press was dropped, so
  // a click on the Pause chip followed at once by a click on a pause-menu row did nothing.
  it('a press on the game somewhere else right after a UI press is a new click and reaches the game', async () => {
    const { display, t, clock, game } = await setup();
    // The UI press that puts the game on screen (the hint bar's chip, bottom right).
    t.emit(mouse('down', 70, 22, clock.now));
    t.emit(mouse('up', 70, 22, clock.now));
    clock.now += 60;
    t.emit(mouse('down', 8, 11, clock.now));
    t.emit(mouse('up', 8, 11, clock.now));
    expect(game.filter((e) => e.type === 'mouse').map((e) => (e as MouseInputEvent).action)).toEqual(['down', 'up', 'click']);
    await display.dispose();
    // A hand that slips one cell during a double click is still that double click.
    const again = await setup();
    again.t.emit(mouse('down', 10, 5, again.clock.now));
    again.t.emit(mouse('up', 10, 5, again.clock.now));
    again.clock.now += 120;
    again.t.emit(mouse('down', 11, 6, again.clock.now));
    again.t.emit(mouse('up', 11, 6, again.clock.now));
    expect(again.game.filter((e) => e.type === 'mouse')).toEqual([]);
    await again.display.dispose();
  });

  // Regression (SH-16): the game only ever got presses and releases, so the pause menu's rows
  // ("a click picks") could not be picked with the mouse in the hub.
  it('follows a press and release on the same game cell with a click; a drag away makes none', async () => {
    const { display, t, clock, game } = await setup();
    t.emit(mouse('down', 70, 22, clock.now));
    t.emit(mouse('up', 70, 22, clock.now));
    clock.now += MULTI_CLICK_MS;
    t.emit(mouse('down', 8, 11, clock.now));
    t.emit(mouse('up', 8, 11, clock.now));
    const events = game.filter((e): e is MouseInputEvent => e.type === 'mouse');
    expect(events.map((e) => e.action)).toEqual(['down', 'up', 'click']);
    expect(events[2]).toMatchObject({ action: 'click', button: 'left', clicks: 1, x: 8, y: 11 });
    game.length = 0;
    clock.now += MULTI_CLICK_MS;
    t.emit(mouse('down', 8, 11, clock.now));
    t.emit(mouse('drag', 12, 11, clock.now));
    t.emit(mouse('up', 12, 11, clock.now));
    expect(game.filter((e): e is MouseInputEvent => e.type === 'mouse').map((e) => e.action)).toEqual(['down', 'drag', 'up']);
    await display.dispose();
  });

  it('a click on UI drawn over the game (a needs-you toast) reaches the UI, not the game under it', async () => {
    const { display, t, clock, game, toastClicks } = await setup();
    // Put the game on screen (a press elsewhere on the UI first), then wait out the double-click window.
    t.emit(mouse('down', 70, 5, clock.now));
    t.emit(mouse('up', 70, 5, clock.now));
    clock.now += MULTI_CLICK_MS;
    t.emit(mouse('down', 45, 1, clock.now));
    t.emit(mouse('up', 45, 1, clock.now));
    expect(toastClicks()).toBe(1);
    expect(game.filter((e) => e.type === 'mouse')).toEqual([]);
    clock.now += MULTI_CLICK_MS;
    // Beside the toast the game still gets its clicks.
    t.emit(mouse('down', 10, 10, clock.now));
    t.emit(mouse('up', 10, 10, clock.now));
    expect(game.filter((e) => e.type === 'mouse').map((e) => (e as MouseInputEvent).action)).toEqual(['down', 'up', 'click']);
    await display.dispose();
  });

  // Regression (SH-10): pointer motion over a toast on the game went to the game (no hover on the
  // toast, and a motion-driven game would react to it).
  it('pointer motion over UI drawn on the game reaches the UI (hover), not the game; leaving it tells the UI', async () => {
    const { display, t, clock, game, hover } = await setup();
    t.emit(mouse('down', 70, 5, clock.now));
    t.emit(mouse('up', 70, 5, clock.now));
    clock.now += MULTI_CLICK_MS;
    t.emit(mouse('move', 45, 1, clock.now));
    await nextFrame();
    expect(hover()).toBe(true);
    expect(game.filter((e) => e.type === 'mouse')).toEqual([]);
    t.emit(mouse('move', 10, 10, clock.now));
    await nextFrame();
    expect(hover()).toBe(false);
    expect(game.filter((e) => e.type === 'mouse').map((e) => (e as MouseInputEvent).action)).toEqual(['move']);
    await display.dispose();
  });

  it('the release of a press that started on UI over the game goes to the UI, even over the game', async () => {
    const { display, t, clock, game, ui } = await setup();
    t.emit(mouse('down', 70, 5, clock.now));
    t.emit(mouse('up', 70, 5, clock.now));
    clock.now += MULTI_CLICK_MS;
    ui.length = 0;
    t.emit(mouse('down', 45, 1, clock.now));
    t.emit(mouse('drag', 20, 10, clock.now));
    t.emit(mouse('up', 20, 10, clock.now));
    expect(ui).toEqual(['down', 'drag', 'up']);
    expect(game.filter((e) => e.type === 'mouse')).toEqual([]);
    await display.dispose();
  });

  // Regression (SH-10): every pointer move asked for an urgent frame (80 moves in 555 ms, 80 paints).
  it('paces frames for pointer motion (100 moves in 500 ms, at most 16 frames); a key still paints at once', async () => {
    const { display, t, clock, frames } = await setup();
    await nextFrame();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      // One frame on the fake clock first: the pace counts from the last frame, which so far was on
      // the real clock (the worker's age, so the first paced frame could be seconds away under load).
      t.emit({ type: 'key', key: 'x', mods: 0, action: 'press', time: clock.now } as unknown as DecodedEvent);
      await Promise.resolve();
      await Promise.resolve();
      const before = frames();
      for (let i = 0; i < 100; i++) {
        t.emit(mouse('move', 70 + (i % 5), 5 + (i % 7), clock.now));
        await Promise.resolve();
        vi.advanceTimersByTime(5);
      }
      expect(frames() - before).toBeGreaterThan(0);
      expect(frames() - before).toBeLessThanOrEqual(16);
    } finally {
      vi.useRealTimers();
    }
    const k = frames();
    t.emit({ type: 'key', key: 'x', mods: 0, action: 'press', time: clock.now } as unknown as DecodedEvent);
    await Promise.resolve();
    await Promise.resolve();
    expect(frames()).toBe(k + 1);
    t.emit({ type: 'key', key: 'x', mods: 0, action: 'release', time: clock.now } as unknown as DecodedEvent);
    await Promise.resolve();
    await Promise.resolve();
    expect(frames()).toBe(k + 1);
    await display.dispose();
  });

  // Regression (SH-15): the preview stayed at full brightness under the help sheet's scrim.
  it('dims a slot under a scrim like the UI around it, on every frame its owner paints', async () => {
    const t = fakeTerm();
    const theme = builtinTheme('duck').tokens;
    const display = await createHubDisplay({
      term: t.term,
      io: { outFd: -1, write: () => undefined } as never,
      clock: () => 0,
      now: () => 0,
      tokens: () => theme,
      reducedMotion: () => true,
      mouse: () => ({ enabled: false, hover: false }),
      keymap: (): Keymap | undefined => undefined,
      writer: 'inline',
      log: () => undefined,
    });
    const red = rgb(200, 40, 40);
    const scrim = theme.surface.scrim;
    let slotRect: Rect | undefined;
    const ownerPaints = (): void => {
      if (slotRect !== undefined) display.root().view(slotRect).fill({ x: 0, y: 0, width: slotRect.width, height: slotRect.height }, { fg: red, bg: red });
    };
    display.afterPaint((paint) => {
      slotRect = paint.slots.get(SLOT_PREVIEW);
      ownerPaints();
    });
    display.ui.render(
      h(
        Box,
        { width: '100%', height: '100%', bg: 'surface.base' },
        h(Slot, { slot: SLOT_PREVIEW, position: 'absolute', left: 0, top: 0, width: 20, height: 10 }),
        h(Portal, null, h(Box, { layer: 'overlay', scrim: true, position: 'absolute', left: 40, top: 5, width: 20, height: 5, bg: 'surface.overlay' })),
      ),
    );
    display.request(true);
    await nextFrame();
    expect(slotRect).toBeDefined();
    const ui = display.root().cellAt(30, 15)!;
    expect(ui.bg).toBe(mix(theme.surface.base, scrim, SCRIM_AMOUNT));
    const cell = display.root().cellAt(5, 5)!;
    expect(cell.attrs & Attr.Dim).not.toBe(0);
    expect(cell.bg).toBe(mix(red, scrim, SCRIM_AMOUNT));
    // A demo frame repaints the slot and composes: dimmed again, exactly once.
    ownerPaints();
    display.compose();
    expect(display.root().cellAt(5, 5)!.bg).toBe(mix(red, scrim, SCRIM_AMOUNT));
    display.compose();
    expect(display.root().cellAt(5, 5)!.bg).toBe(mix(red, scrim, SCRIM_AMOUNT));
    await display.dispose();
  });

  // Regression: a slot owner's frame presented with no cursor, so one demo frame after the command
  // palette opened (or beside the picker's search field) hid the text cursor until the next UI frame.
  it('keeps the text cursor of a focused field when a slot owner presents its frame', async () => {
    const t = fakeTerm();
    const written: string[] = [];
    // The presenter paces frames on this clock: a second apart, none is skipped.
    const clock = { now: 0 };
    const display = await createHubDisplay({
      term: t.term,
      io: { outFd: -1, write: (bytes: Uint8Array) => void written.push(Buffer.from(bytes).toString('latin1')) } as never,
      clock: () => clock.now,
      now: () => clock.now,
      tokens: () => builtinTheme('duck').tokens,
      reducedMotion: () => true,
      mouse: () => ({ enabled: false, hover: false }),
      keymap: (): Keymap | undefined => undefined,
      writer: 'inline',
      log: () => undefined,
    });
    let slotRect: Rect | undefined;
    let shade = 40;
    const ownerPaints = (): void => {
      const c = rgb(shade, shade, shade);
      shade += 20;
      if (slotRect !== undefined) display.root().view(slotRect).fill({ x: 0, y: 0, width: slotRect.width, height: slotRect.height }, { fg: c, bg: c });
    };
    display.afterPaint((paint) => {
      slotRect = paint.slots.get(SLOT_PREVIEW);
      ownerPaints();
    });
    display.ui.render(
      h(
        Box,
        { width: '100%', height: '100%', bg: 'surface.base' },
        h(Slot, { slot: SLOT_PREVIEW, position: 'absolute', left: 0, top: 0, width: 20, height: 10 }),
        h(Box, { position: 'absolute', left: 30, top: 2, width: 20, height: 1 }, h(Input, { value: 'se', onChange: () => undefined, autoFocus: true })),
      ),
    );
    display.request(true);
    await nextFrame();
    const SHOW = '\x1b[?25h';
    const HIDE = '\x1b[?25l';
    expect(written.join(''), 'the UI frame shows the cursor in the field').toContain(SHOW);
    expect(written.join('').lastIndexOf(SHOW)).toBeGreaterThan(written.join('').lastIndexOf(HIDE));
    // A demo frame: new cells in the slot, the cursor left where the UI put it.
    written.length = 0;
    clock.now += 1000;
    ownerPaints();
    expect(display.compose()?.skipped).toBe(false);
    expect(written.join('').length, 'the demo frame was written').toBeGreaterThan(0);
    expect(written.join('')).not.toContain(HIDE);
    // The same frame again changes nothing at all (no stray cursor-only frame).
    written.length = 0;
    clock.now += 1000;
    display.compose();
    expect(written.join('')).not.toContain(HIDE);
    await display.dispose();
  });

  // Both clocks sent a frame while a game opened: about 60 large frames a second on a 30 fps terminal.
  it('while a page ripples open, a slot owner’s picture goes out with the UI’s next frame, not on its own', async () => {
    const t = fakeTerm();
    const clock = { now: 0 };
    const display = await createHubDisplay({
      term: t.term,
      io: { outFd: -1, write: () => undefined } as never,
      clock: () => clock.now,
      now: () => clock.now,
      tokens: () => builtinTheme('duck').tokens,
      reducedMotion: () => false,
      mouse: () => ({ enabled: false, hover: false }),
      keymap: (): Keymap | undefined => undefined,
      writer: 'inline',
      log: () => undefined,
    });
    let ripple: () => void = () => undefined;
    const Page = (): ReactElement => {
      const env = useUiEnv();
      ripple = () => env.transition({ kind: 'open', ms: 300 });
      return h(Box, { width: '100%', height: '100%', bg: 'surface.base' }, h(Slot, { slot: SLOT_PREVIEW, position: 'absolute', left: 0, top: 0, width: 20, height: 10 }));
    };
    display.ui.render(h(Page, null));
    display.request(true);
    await nextFrame();
    clock.now += 1000;
    expect(display.compose(), 'nothing moves: the owner’s frame goes out').toBeDefined();

    ripple();
    display.request(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(display.ui.transitioning).toBe(true);
    expect(display.compose(), 'the next ripple frame takes it along').toBeUndefined();

    clock.now += 1000;
    await nextFrame();
    expect(display.ui.transitioning).toBe(false);
    clock.now += 1000;
    expect(display.compose()).toBeDefined();
    await display.dispose();
  });

  // A toast that came up while a game opened was gone: the owner drew over it, its frame waited for the
  // UI's, and the UI then kept the owner's cells as the toast's.
  it('a toast over a slot is still there after the owner drew under it while the page rippled open', async () => {
    const t = fakeTerm();
    const clock = { now: 0 };
    const display = await createHubDisplay({
      term: t.term,
      io: { outFd: -1, write: () => undefined } as never,
      clock: () => clock.now,
      now: () => clock.now,
      tokens: () => builtinTheme('duck').tokens,
      reducedMotion: () => false,
      mouse: () => ({ enabled: false, hover: false }),
      keymap: (): Keymap | undefined => undefined,
      writer: 'inline',
      log: () => undefined,
    });
    let ripple: () => void = () => undefined;
    const Page = (props: { readonly n: number }): ReactElement => {
      const env = useUiEnv();
      ripple = () => env.transition({ kind: 'open', ms: 300 });
      return h(
        Box,
        { width: '100%', height: '100%', bg: 'surface.base' },
        h(Slot, { slot: SLOT_PREVIEW, position: 'absolute', left: 0, top: 0, width: 20, height: 10 }),
        h(Box, { position: 'absolute', left: 30, top: 5 }, h(Text, null, `clock ${props.n}`)),
        h(Portal, null, h(Box, { layer: 'overlay', position: 'absolute', top: 1, left: 2, bg: 'surface.raised' }, h(Text, null, 'set aside'))),
      );
    };
    display.ui.render(h(Page, { n: 0 }));
    display.request(true);
    await nextFrame();
    ripple();
    display.request(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(display.ui.transitioning).toBe(true);
    for (let i = 0; i < 3; i++) {
      display.root().fill(rect(0, 0, 20, 10), { fg: rgb(255, 255, 255), bg: rgb(0, 80, 0) }, '#');
      expect(display.compose()).toBeUndefined();
      // Something else on the page changes: the UI paints, and keeps what the overlay's cells hold.
      display.ui.render(h(Page, { n: i + 1 }));
      clock.now += 40;
      await nextFrame();
    }
    clock.now += 1000;
    await nextFrame();
    expect(display.ui.transitioning).toBe(false);
    expect(display.root().rowText(1).slice(0, 20)).toBe('##set aside#########');
    await display.dispose();
  });

  // CR-06 (GM-04 follow-up): in the hub a quality rung changed only the pixel mode. Its colours (5-bit
  // RGB, the 256-colour cube) never reached the presenter, so the ladder's last rungs saved no byte.
  it('setQuality applies a rung’s colours and pixel mode to the screen, and undefined puts the terminal’s best back', async () => {
    const t = fakeTerm();
    const clock = { now: 10_000 };
    const written: string[] = [];
    const display = await createHubDisplay({
      term: t.term,
      io: { outFd: -1, write: (bytes: Uint8Array) => void written.push(Buffer.from(bytes).toString('latin1')) } as never,
      clock: () => clock.now,
      now: () => clock.now,
      tokens: () => builtinTheme('duck').tokens,
      reducedMotion: () => true,
      mouse: () => ({ enabled: false, hover: false }),
      keymap: (): Keymap | undefined => undefined,
      writer: 'inline',
      log: () => undefined,
    });
    let slotRect: Rect | undefined;
    let shade = 41;
    // The slot owner (a game) repaints its cells in a new colour each frame.
    const ownerPaints = (): void => {
      const c = rgb(shade, 90, 200 - shade);
      shade += 23;
      if (slotRect !== undefined) display.root().view(slotRect).fill({ x: 0, y: 0, width: slotRect.width, height: slotRect.height }, { fg: c, bg: c });
    };
    display.afterPaint((paint) => {
      slotRect = paint.slots.get(SLOT_GAME);
      ownerPaints();
    });
    display.ui.render(h(Box, { width: '100%', height: '100%', bg: 'surface.base' }, h(Slot, { slot: SLOT_GAME, position: 'absolute', left: 0, top: 0, width: 20, height: 10 })));
    display.request(true);
    await nextFrame();
    const frame = (): string => {
      written.length = 0;
      clock.now += 1000;
      ownerPaints();
      expect(display.compose()?.skipped).toBe(false);
      return written.join('');
    };
    const TRUE = /\x1b\[[0-9;]*[34]8;2;\d+;\d+;\d+/;
    const CUBE = /\x1b\[[0-9;]*[34]8;5;\d+/;
    expect(display.root().pixelMode).toBe('octant');
    expect(frame()).toMatch(TRUE);

    // The 256-colour rung: the same kind of frame now goes out in palette colours only.
    display.setQuality({ pixelMode: 'half', colorDepth: '256', rgbBits: 8 });
    expect(display.root().pixelMode).toBe('half');
    const cube = frame();
    expect(cube).toMatch(CUBE);
    expect(cube).not.toMatch(TRUE);

    // The 5-bit rung: truecolor again, every channel snapped to 5 bits (the low three bits repeat the top three).
    display.setQuality({ pixelMode: 'half', colorDepth: 'truecolor', rgbBits: 5 });
    const five = frame();
    expect(five).not.toMatch(CUBE);
    const channels = [...five.matchAll(/[34]8;2;(\d+);(\d+);(\d+)/g)].flatMap((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
    expect(channels.length).toBeGreaterThan(0);
    // Every channel sent is one the 5-bit quantizer leaves alone.
    const fiveBit = createQuantizer('truecolor', { rgbBits: 5 });
    const isFiveBit = (v: number): boolean => fiveBit.quantize(rgb(v, v, v)) === rgb(v, v, v);
    for (const v of channels) expect(isFiveBit(v), `channel ${v} is a 5-bit value`).toBe(true);

    // No rung (the game left the screen): the terminal's best again, colours and pixel mode.
    display.setQuality(undefined);
    expect(display.root().pixelMode).toBe('octant');
    const best = frame();
    expect(best).toMatch(TRUE);
    expect(best).not.toMatch(CUBE);
    // The full 8 bits are back: some channel is not a 5-bit value.
    expect([...best.matchAll(/[34]8;2;(\d+);(\d+);(\d+)/g)].flatMap((m) => [Number(m[1]), Number(m[2]), Number(m[3])]).some((v) => !isFiveBit(v))).toBe(true);
    await display.dispose();
  });

  // CR-18: a frame skipped behind an unanswered fence was sent only when the terminal answered. On a
  // terminal or multiplexer that never answers `CSI 5 n` it stayed unpainted until the next key.
  it('sends a frame it owes although the terminal never answers the fence (timed retry)', async () => {
    const t = fakeTerm();
    const clock = { now: 10_000 };
    const written: string[] = [];
    const display = await createHubDisplay({
      term: t.term,
      io: { outFd: -1, write: (bytes: Uint8Array) => void written.push(Buffer.from(bytes).toString('latin1')) } as never,
      clock: () => clock.now,
      now: () => clock.now,
      tokens: () => builtinTheme('duck').tokens,
      reducedMotion: () => true,
      mouse: () => ({ enabled: false, hover: false }),
      keymap: (): Keymap | undefined => undefined,
      writer: 'inline',
      log: () => undefined,
    });
    const screen = (label: string) => h(Box, { width: '100%', height: '100%' }, h(Text, null, label));
    display.ui.render(screen('first-frame'));
    display.request(true);
    await nextFrame();
    expect(written.join('')).toContain('first-frame');
    // The frame carried a fence, and this terminal (the fake emits no reply) never answers it.
    expect(written.join('')).toContain('\x1b[5n');

    // A change right behind it: held back, as the fence is still out.
    written.length = 0;
    clock.now += 20;
    display.ui.render(screen('second-frame'));
    display.request(true);
    await nextFrame();
    expect(written.join('')).not.toContain('second-frame');

    // No key, no reply, no other event: once the fence has timed out the retry sends the frame.
    clock.now += 1_000;
    await new Promise((r) => setTimeout(r, HUB_OWED_RETRY_MS * 2 + HUB_UI_MIN_FRAME_MS + 20));
    expect(written.join('')).toContain('second-frame');
    await display.dispose();
  });

  // O5: a whole-picture change of a game (a crash flash, a restart) was one frame of 65 to 84 KB in a
  // 200×60 window, over the 64 KiB a frame may carry. While a game's rung is in force no frame is
  // larger than its byte target; the rest of the repaint follows on the terminal's reply.
  it('holds a game’s frames to its rung’s byte target and sends the rest on the reply, or by the timed retry when the reply is lost', async () => {
    // A slow link's budget (16 KiB a frame at 20 fps), so an 80×24 screen is enough to go over it.
    const budget = FRAME_BUDGETS.ssh;
    const t = fakeTerm(testCaps({ budget }));
    const clock = { now: 10_000 };
    const frames: number[] = [];
    const display = await createHubDisplay({
      term: t.term,
      io: { outFd: -1, write: (bytes: Uint8Array) => void frames.push(bytes.length) } as never,
      clock: () => clock.now,
      now: () => clock.now,
      tokens: () => builtinTheme('duck').tokens,
      reducedMotion: () => true,
      mouse: () => ({ enabled: false, hover: false }),
      keymap: (): Keymap | undefined => undefined,
      writer: 'inline',
      log: () => undefined,
    });
    let slotRect: Rect | undefined;
    display.afterPaint((paint) => void (slotRect = paint.slots.get(SLOT_GAME)));
    display.ui.render(h(Box, { width: '100%', height: '100%' }, h(Slot, { slot: SLOT_GAME, position: 'absolute', left: 0, top: 0, width: 80, height: 24 })));
    display.request(true);
    await nextFrame();
    let shade = 0;
    /** The game repaints `rows` rows of its slot, every cell in colours of its own. */
    const gamePaints = (rows: number): void => {
      shade += 1;
      const view = display.root().view(slotRect!);
      for (let y = 0; y < rows; y++) for (let x = 0; x < 80; x++) view.set(x, y, '▀', { fg: rgb(100 + x, 100 + y + shade, 155), bg: rgb(255 - x, 200 - y, 100 + shade) });
    };
    /** The terminal answers the fence of the frame it was sent last. */
    const reply = async (): Promise<void> => {
      clock.now += 5;
      t.emit({ type: 'reply', kind: 'dsr', status: 0, time: clock.now } as DecodedEvent);
      await nextFrame();
    };
    await reply();

    // No rung in force (the hub's own screens): the frame goes out whole, whatever it weighs.
    frames.length = 0;
    gamePaints(24);
    const whole = display.compose()!;
    expect(whole.bytes).toBeGreaterThan(budget.bytesPerFrame * 3);
    expect(whole.deferredRows).toBeUndefined();
    expect(frames).toEqual([whole.bytes]);
    await reply();

    // The game's rung: its next whole-picture change is cut to the target (16 KiB at 20 fps).
    display.setQuality({ pixelMode: 'octant', colorDepth: 'truecolor', rgbBits: 8, fps: 20 });
    frames.length = 0;
    gamePaints(24);
    const cut = display.compose()!;
    expect(cut.bytes).toBeLessThanOrEqual(budget.bytesPerFrame);
    expect(cut.bytes).toBeGreaterThan(budget.bytesPerFrame * 0.7);
    expect(cut.deferredRows).toBeGreaterThan(10);
    expect(frames).toEqual([cut.bytes]);
    // Every reply releases the next part; the game draws nothing in between.
    for (let i = 0; i < 12; i++) await reply();
    expect(frames.length).toBeGreaterThanOrEqual(4);
    for (const bytes of frames) expect(bytes).toBeLessThanOrEqual(budget.bytesPerFrame);
    expect(frames.reduce((a, b) => a + b, 0)).toBeGreaterThan(whole.bytes * 0.9);
    // The picture is whole: nothing is left to send.
    expect(display.compose()?.bytes).toBe(0);

    // A slower rung may carry proportionally more a frame (the target is a rate): 15 fps, 21 KiB.
    display.setQuality({ pixelMode: 'octant', colorDepth: 'truecolor', rgbBits: 8, fps: 15 });
    frames.length = 0;
    gamePaints(24);
    const slower = display.compose()!;
    expect(slower.bytes).toBeGreaterThan(budget.bytesPerFrame);
    expect(slower.bytes).toBeLessThanOrEqual((budget.bytesPerFrame * 20) / 15);
    for (let i = 0; i < 12; i++) await reply();
    expect(display.compose()?.bytes).toBe(0);

    // The reply is lost while the game is still: the timed retry sends the rest once the fence timed out.
    display.setQuality({ pixelMode: 'octant', colorDepth: 'truecolor', rgbBits: 8, fps: 20 });
    frames.length = 0;
    gamePaints(7);
    const lost = display.compose()!;
    expect(lost.deferredRows).toBeGreaterThan(0);
    expect(frames.length).toBe(1);
    clock.now += 1_100;
    await new Promise((r) => setTimeout(r, HUB_OWED_RETRY_MS * 2 + HUB_UI_MIN_FRAME_MS + 20));
    expect(frames.length).toBe(2);
    expect(frames[1]!).toBeLessThanOrEqual(budget.bytesPerFrame);
    clock.now += 1_100;
    expect(display.compose()?.bytes).toBe(0);

    // The rung is dropped (the game left the screen): frames are whole again.
    display.setQuality(undefined);
    gamePaints(24);
    expect(display.compose()?.deferredRows).toBeUndefined();
    await display.dispose();
  });

  it('never builds a presenter again after dispose (a late classic hand-back)', async () => {
    const { display, t } = await setup();
    await display.dispose();
    const before = t.writers.length;
    await display.revive();
    expect(t.writers.length).toBe(before);
  });
});

// CR-09 (regression from the launch wipe): for ~240 ms after a launch the play screen is up but no
// game takes keys, so they went to the shell, where a digit switches sections and leaves the new
// game paused behind one. Tic-Tac-Toe is played with digits.
describe('hub input router: keys typed while a game launches', () => {
  const key = (k: string, action: 'press' | 'repeat' | 'release' = 'press', mods = 0): InputEvent => ({ type: 'key', action, key: k, code: k, mods, source: 'kitty', time: 0 }) as InputEvent;
  function rig() {
    const clock = { now: 1_000 };
    const focus: { -readonly [K in keyof GameFocus]: GameFocus[K] } = { onScreen: false, hasFocus: false, rect: undefined, launching: false };
    let overlay = false;
    const ui: string[] = [];
    const game: string[] = [];
    const fired: string[] = [];
    const label = (e: InputEvent): string => (e.type === 'key' ? `${e.key}${e.action === 'press' ? '' : `:${e.action}`}` : e.type);
    const router = createHubInputRouter({
      ui: { dispatch: (e: InputEvent) => (ui.push(label(e)), true), fire: (a: string) => (fired.push(a), true), hitTest: () => undefined } as never,
      clock: () => clock.now,
      game: () => focus,
      overlayOpen: () => overlay,
      toGame: (e) => void game.push(label(e)),
    });
    const appear = (): void => {
      focus.launching = false;
      focus.onScreen = true;
      focus.hasFocus = true;
      focus.rect = rect(0, 0, 60, 20);
    };
    return { router, clock, focus, ui, game, fired, appear, setOverlay: (open: boolean) => void (overlay = open) };
  }

  it('keeps them for the game and plays them in order once it has focus; the shell sees none', () => {
    const t = rig();
    // Enter launches (the UI's key); the game is loading behind the wipe.
    t.router.route(key('enter'));
    expect(t.ui).toEqual(['enter']);
    t.focus.launching = true;
    t.router.route(key('enter', 'release'));
    t.router.route(key('5'));
    t.router.route(key('5', 'release'));
    t.router.route(key('right'));
    t.router.route({ type: 'paste', text: 'x', time: 0 } as InputEvent);
    // Nothing reached the shell (no section switch), nothing the game yet.
    expect(t.ui).toEqual(['enter']);
    expect(t.game).toEqual([]);
    // The session starts in its slot: the display settles the router after the paint.
    t.clock.now += 240;
    t.appear();
    t.router.settle();
    // The release of the Enter that launched the game is not the game's; the rest is, in order.
    expect(t.game).toEqual(['5', '5:release', 'right', 'paste']);
    expect(t.ui).toEqual(['enter']);
    // Settling again replays nothing, and later keys go straight to the game.
    t.router.settle();
    t.router.route(key('1'));
    expect(t.game).toEqual(['5', '5:release', 'right', 'paste', '1']);
  });

  it('a key routed after the game appeared comes after the kept ones (no settle call in between)', () => {
    const t = rig();
    t.focus.launching = true;
    t.router.route(key('5'));
    t.appear();
    t.router.route(key('6'));
    expect(t.game).toEqual(['5', '6']);
  });

  it('hub-global keys, Ctrl+C and an open dialog work as always while a game launches', () => {
    const t = rig();
    t.focus.launching = true;
    t.router.route(key('f1'));
    expect(t.fired.length).toBe(1);
    t.router.route(key('c', 'press', Mod.Ctrl));
    expect(t.ui).toEqual(['c']);
    // A dialog (the quit question) takes the keys itself.
    t.setOverlay(true);
    t.router.route(key('enter'));
    expect(t.ui).toEqual(['c', 'enter']);
    expect(t.game).toEqual([]);
  });

  it('drops them when the launch comes to nothing, when they are stale, and past the cap', () => {
    // The launch failed (a module that does not load): the keys are gone, the next goes to the shell.
    const failed = rig();
    failed.focus.launching = true;
    failed.router.route(key('5'));
    failed.focus.launching = false;
    failed.router.route(key('2'));
    expect(failed.ui).toEqual(['2']);
    failed.appear();
    failed.router.settle();
    expect(failed.game).toEqual([]);

    // A key typed long before the game appeared is not played into it.
    const stale = rig();
    stale.focus.launching = true;
    stale.router.route(key('5'));
    stale.clock.now += LAUNCH_KEY_HOLD_MS - 100;
    stale.router.route(key('6'));
    stale.clock.now += 200;
    stale.appear();
    stale.router.settle();
    expect(stale.game).toEqual(['6']);

    // A hand resting on the keyboard does not grow a queue.
    const many = rig();
    many.focus.launching = true;
    for (let i = 0; i < LAUNCH_KEY_HOLD_MAX + 20; i++) many.router.route(key('a'));
    many.appear();
    many.router.settle();
    expect(many.game.length).toBe(LAUNCH_KEY_HOLD_MAX);
  });
});
