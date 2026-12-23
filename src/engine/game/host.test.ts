/**
 * Tests for the host's small pieces: cards, the pause overlay, the host keymap, event forwarding and
 * XP, and the presenter display seam.
 */

import { describe, expect, it } from 'vitest';
import type { FenceAck, FrameStats, GameMeta, GameResultEvent, Presenter, RootSurface } from '../contracts/index.js';
import { Attr, Mod, parseChord } from '../contracts/index.js';
import { centerLines, centerText, drawTitleCard, drawTooSmallCard, firstFitting } from './cards.js';
import { connectFenceAcks, presenterDisplay } from './display.js';
import { VERSUS_XP, baseXpFor, cueOptionsOf, forwardToAudio } from './events.js';
import { ACTION_PAUSE, ACTION_QUIT, GAME_HOST_KEYMAP, hostActionFor } from './host-keymap.js';
import { defaultPauseOverlay } from './overlay.js';
import { TEST_THEME, fakeInput, key, mouse, recordingAudio } from './testing/fakes.js';
import { createTextSurface } from './testing/text-surface.js';
import { WALKER_META, walker } from './testing/toy-games.js';

const ctx = { timeMs: 0, theme: TEST_THEME, reducedMotion: false };

describe('cards', () => {
  it('firstFitting() and centerText()', () => {
    const view = createTextSurface(10, 3);
    expect(firstFitting(view, ['far too long here', 'fits', 'x'])).toBe('fits');
    expect(firstFitting(view, ['far too long here'])).toBeUndefined();
    expect(centerText(view, 1, 'abcd')).toBe(3);
    expect(view.rowText(1)).toBe('   abcd   ');
    expect(centerText(view, 0, 'a much longer line')).toBe(0);
    expect(view.rowText(0)).toBe('a much lon');
  });

  it('centerLines() centres vertically and keeps the first lines that fit', () => {
    const view = createTextSurface(6, 2);
    centerLines(view, [{ text: 'one' }, { text: 'two' }, { text: 'three' }]);
    expect(view.toText()).toBe(' one  \n two  ');
  });

  it('the too-small card says what is needed and how to leave', () => {
    const view = createTextSurface(30, 6);
    drawTooSmallCard(view, { width: 40, height: 12 }, ctx);
    expect(view.toText().split('\n').map((r) => r.trim())).toEqual(['', 'Make the window bigger', 'Needs 40x12, now 30x6', '', 'Esc menu  Ctrl+C quit', '']);
    const titleX = view.rowText(1).indexOf('Make');
    expect(view.cellAt(titleX, 1)).toMatchObject({ fg: TEST_THEME.status.warning, attrs: Attr.Bold });
    expect(view.cellAt(0, 0)?.bg).toBe(TEST_THEME.surface.base);
  });

  it('the too-small card fits any size, down to 1×1', () => {
    for (let w = 1; w <= 24; w++) {
      for (let h = 1; h <= 5; h++) {
        const view = createTextSurface(w, h);
        expect(() => drawTooSmallCard(view, { width: 40, height: 12 }, ctx)).not.toThrow();
        expect(view.toText().trim()).not.toBe('');
      }
    }
    const tiny = createTextSurface(1, 1);
    drawTooSmallCard(tiny, { width: 40, height: 12 }, ctx);
    expect(tiny.toText()).toBe('+');
    const empty = createTextSurface(0, 0);
    expect(() => drawTooSmallCard(empty, { width: 4, height: 4 }, ctx)).not.toThrow();
  });

  it('the title card shows icon, title and tagline in the accent', () => {
    const meta: GameMeta = { ...WALKER_META, accent: 0x03102030 };
    const view = createTextSurface(30, 7);
    drawTitleCard(view, meta, ctx);
    expect(view.toText().split('\n').map((r) => r.trim())).toEqual(['', 'W', '', 'Walker', 'Walk left and right.', '', '']);
    const x = view.rowText(3).indexOf('Walker');
    expect(view.cellAt(x, 3)).toMatchObject({ fg: 0x03102030, attrs: Attr.Bold });
    const small = createTextSurface(4, 1);
    drawTitleCard(small, WALKER_META, ctx);
    expect(small.toText()).toBe('Walk');
  });
});

describe('defaultPauseOverlay()', () => {
  const draw = (w: number, h: number) => {
    const overlay = defaultPauseOverlay();
    const view = createTextSurface(w, h);
    view.text(0, 0, 'game frame');
    overlay.draw(view, { ...ctx, meta: WALKER_META });
    return { overlay, view };
  };

  it('draws a boxed menu over the dimmed game', () => {
    const { view } = draw(40, 12);
    const text = view.toText();
    expect(text).toContain('Paused');
    expect(text).toContain('> Resume');
    expect(text).toContain('Restart');
    expect(text).toContain('Quit');
    expect(view.rowText(0)).toBe('game frame' + ' '.repeat(30));
    expect(view.cellAt(0, 0)!.attrs & Attr.Dim).toBe(Attr.Dim);
  });

  it('falls back to one line in small views', () => {
    expect(draw(20, 3).view.toText()).toContain('Paused - Esc resume');
    expect(draw(8, 2).view.toText()).toContain('Paused');
    expect(() => draw(0, 0)).not.toThrow();
  });

  it('moves with arrows, vim keys, tab and the wheel, and wraps', () => {
    const o = defaultPauseOverlay();
    expect(o.input(key('down'))).toBeUndefined();
    expect(o.selected).toBe(1);
    o.input(key('j'));
    o.input(key('j'));
    expect(o.selected).toBe(0);
    o.input(key('up'));
    expect(o.selected).toBe(2);
    o.input(key('tab', { mods: Mod.Shift }));
    expect(o.selected).toBe(1);
    o.input(key('k', { action: 'repeat' }));
    expect(o.selected).toBe(0);
    o.input({ ...mouse('wheel', 0, 0, { button: 'none' }), wheel: 'down' });
    expect(o.selected).toBe(1);
    o.onOpen?.();
    expect(o.selected).toBe(0);
  });

  it('answers commands, ignoring releases, repeats of Enter and modified keys', () => {
    const o = defaultPauseOverlay();
    expect(o.input(key('enter'))).toBe('resume');
    o.input(key('down'));
    expect(o.input(key('space'))).toBe('restart');
    expect(o.input(key('enter', { action: 'repeat' }))).toBeUndefined();
    expect(o.input(key('enter', { action: 'release' }))).toBeUndefined();
    expect(o.input(key('escape'))).toBe('resume');
    expect(o.input(key('p'))).toBe('resume');
    expect(o.input(key('r'))).toBe('restart');
    expect(o.input(key('q'))).toBe('quit');
    expect(o.input(key('q', { mods: Mod.Ctrl }))).toBeUndefined();
    expect(o.input(key('q', { mods: Mod.CapsLock }))).toBe('quit');
    expect(o.input(key('x'))).toBeUndefined();
  });

  it('picks rows with the mouse', () => {
    const { overlay, view } = draw(40, 12);
    const rows = view.toText().split('\n');
    const quitRow = rows.findIndex((r) => r.includes('Quit'));
    const col = rows[quitRow]!.indexOf('Quit');
    overlay.input(mouse('move', col, quitRow));
    expect(overlay.selected).toBe(2);
    expect(overlay.input(mouse('click', col, quitRow))).toBe('quit');
    expect(overlay.input(mouse('click', 0, quitRow))).toBeUndefined();
    expect(overlay.input(mouse('click', col, 0))).toBeUndefined();
    expect(overlay.input({ type: 'paste', text: 'q', truncated: false, time: 0 })).toBeUndefined();
  });
});

describe('host keymap', () => {
  it('maps Esc and F1 to pause and Ctrl+C to quit, presses only', () => {
    expect(hostActionFor(GAME_HOST_KEYMAP, key('escape'))).toBe(ACTION_PAUSE);
    expect(hostActionFor(GAME_HOST_KEYMAP, key('f1'))).toBe(ACTION_PAUSE);
    expect(hostActionFor(GAME_HOST_KEYMAP, key('c', { mods: Mod.Ctrl }))).toBe(ACTION_QUIT);
    expect(hostActionFor(GAME_HOST_KEYMAP, key('c'))).toBeUndefined();
    expect(hostActionFor(GAME_HOST_KEYMAP, key('escape', { action: 'release' }))).toBeUndefined();
    expect(hostActionFor(GAME_HOST_KEYMAP, key('escape', { action: 'repeat' }))).toBeUndefined();
    expect(hostActionFor(GAME_HOST_KEYMAP, mouse('click', 0, 0))).toBeUndefined();
    expect(hostActionFor(GAME_HOST_KEYMAP, { type: 'paste', text: '\x1b', truncated: false, time: 0 })).toBeUndefined();
  });

  it('follows remapped bindings, mouse chords included', () => {
    const remapped = { ...GAME_HOST_KEYMAP, bindings: [{ action: ACTION_PAUSE, chords: [parseChord('p'), { kind: 'mouse' as const, button: 'right' as const, action: 'down' as const }] }] };
    expect(hostActionFor(remapped, key('p'))).toBe(ACTION_PAUSE);
    expect(hostActionFor(remapped, key('escape'))).toBeUndefined();
    expect(hostActionFor(remapped, mouse('down', 3, 3, { button: 'right' }))).toBe(ACTION_PAUSE);
  });
});

describe('events', () => {
  it('forwards cues with only the options set, and music', () => {
    const audio = recordingAudio();
    expect(cueOptionsOf({ type: 'cue', cue: 'sfx.jump' })).toEqual({});
    expect(Object.keys(cueOptionsOf({ type: 'cue', cue: 'sfx.jump', pan: -1 }))).toEqual(['pan']);
    expect(forwardToAudio(audio, { type: 'cue', cue: 'sfx.hit', volume: 0.5, pitch: 2 })).toBeUndefined();
    expect(forwardToAudio(audio, { type: 'music', track: 'bgm.calm' })).toBe('bgm.calm');
    expect(forwardToAudio(audio, { type: 'music', track: null })).toBeNull();
    expect(forwardToAudio(audio, { type: 'stat', key: 'k', delta: 1 })).toBeUndefined();
    expect(audio.cues).toEqual([{ id: 'sfx.hit', options: { volume: 0.5, pitch: 2 } }]);
    expect(audio.tracks).toEqual(['bgm.calm', null]);
  });

  it('turns results into base XP', () => {
    const r = (over: Partial<GameResultEvent>): GameResultEvent => ({ type: 'result', outcome: 'complete', ...over });
    expect(baseXpFor(walker, r({ scores: [42.9] }), 0)).toBe(42);
    expect(baseXpFor(walker, r({ scores: [-5] }), 0)).toBe(0);
    expect(baseXpFor(walker, r({ scores: [10, 99] }), 1)).toBe(99);
    expect(baseXpFor(walker, r({ outcome: 'abandoned', scores: [500] }), 0)).toBe(0);
    expect(baseXpFor(walker, r({ outcome: 'win' }), 0)).toBe(VERSUS_XP.win);
    expect(baseXpFor(walker, r({ outcome: 'win', winner: 1 }), 0)).toBe(0);
    expect(baseXpFor(walker, r({ outcome: 'draw' }), 0)).toBe(VERSUS_XP.draw);
    expect(baseXpFor(walker, r({ outcome: 'loss' }), 0)).toBe(0);
    expect(baseXpFor(walker, r({ scores: [Number.NaN] }), 0)).toBe(0);
    const custom = { events: { drain: () => [], xpFor: (res: GameResultEvent) => (res.scores?.[0] ?? 0) * 2.5 } };
    expect(baseXpFor(custom, r({ scores: [3] }), 0)).toBe(7);
    expect(baseXpFor({ events: { drain: () => [], xpFor: () => Number.POSITIVE_INFINITY } }, r({}), 0)).toBe(0);
    // The game's xpFor hears the local seat, for neutral versus results.
    const seen: (number | undefined)[] = [];
    baseXpFor({ events: { drain: () => [], xpFor: (_res: GameResultEvent, player?: number) => (seen.push(player), 1) } }, r({ outcome: 'win', winner: 1 }), 1);
    expect(seen).toEqual([1]);
  });
});

describe('display', () => {
  function fakePresenter() {
    const presents: { cursor: unknown }[] = [];
    let pending: FenceAck | undefined;
    const presenter = {
      backpressure: false,
      present(_root: RootSurface, options?: { cursor?: unknown }): FrameStats {
        presents.push({ cursor: options?.cursor });
        return { frameId: presents.length, bytes: 1, cellsChanged: 1, encodeMs: 0, fullRepaint: false, skipped: false, fenced: true };
      },
      acknowledge(now: number): FenceAck | undefined {
        const ack = pending === undefined ? undefined : { ...pending, latencyMs: now };
        pending = undefined;
        return ack;
      },
      expectAck(frameId: number) {
        pending = { frameId, latencyMs: 0 };
      },
    };
    return { presenter, presents };
  }

  it('presenterDisplay() composes, presents with a hidden cursor and reports backpressure', () => {
    const root = createTextSurface(10, 2) as unknown as RootSurface;
    const { presenter, presents } = fakePresenter();
    const composed: unknown[] = [];
    const display = presenterDisplay(root, presenter as unknown as Presenter, { compose: (r) => composed.push(r) });
    expect(display.surface()).toBe(root);
    expect(display.present()?.frameId).toBe(1);
    expect(composed).toEqual([root]);
    expect(presents).toEqual([{ cursor: null }]);
    presenter.backpressure = true;
    expect(display.backpressure).toBe(true);
    const withCursor = presenterDisplay(root, presenter as unknown as Presenter, { cursor: { x: 1, y: 1, shape: 'bar', visible: true } as never });
    withCursor.present();
    expect(presents[1]!.cursor).toMatchObject({ x: 1 });
  });

  it('connectFenceAcks() acknowledges CSI 0 n replies and forwards matched acks', () => {
    const input = fakeInput();
    const { presenter } = fakePresenter();
    const acks: FenceAck[] = [];
    let now = 0;
    const off = connectFenceAcks(input, presenter, { fenceAck: (a) => acks.push(a) }, () => now);
    input.emit({ type: 'reply', kind: 'dsr', status: 0, time: 0 });
    expect(acks).toEqual([]);
    presenter.expectAck(7);
    now = 12;
    input.emit({ type: 'reply', kind: 'dsr', status: 3, time: 0 });
    input.emit(key('a'));
    expect(acks).toEqual([]);
    input.emit({ type: 'reply', kind: 'dsr', status: 0, time: 0 });
    expect(acks).toEqual([{ frameId: 7, latencyMs: 12 }]);
    off();
    expect(input.listeners).toBe(0);
  });
});
