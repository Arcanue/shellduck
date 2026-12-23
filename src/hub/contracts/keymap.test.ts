import { describe, expect, it } from 'vitest';
import { rect, type InputEvent } from '../../engine/contracts/index.js';
import { routeHubInput, type HubInputState } from './keymap.js';
import { chordMatchesKey, type KeyEvent } from '../../engine/contracts/index.js';
import { HUB_ACTIONS, HUB_GLOBAL_KEYMAP, hubActionAllowed, PLAY_SAFE_ACTIONS } from './keymap.js';

const key = (k: string, mods = 0): KeyEvent => ({ type: 'key', key: k, code: k, mods, action: 'press', source: 'legacy', time: 0 });

describe('hub-global keymap', () => {
  it('binds F2 to the sidebar and Ctrl+K to the palette', () => {
    const sidebar = HUB_GLOBAL_KEYMAP.bindings.find((b) => b.action === HUB_ACTIONS.sidebar)!;
    expect(sidebar.chords.some((c) => chordMatchesKey(c, key('f2')))).toBe(true);
    const palette = HUB_GLOBAL_KEYMAP.bindings.find((b) => b.action === HUB_ACTIONS.palette)!;
    expect(palette.chords[0]).toMatchObject({ kind: 'key', key: 'k' });
    // F1 is help everywhere (the hub labels it so), under its own id: `?` stays the engine's.
    const help = HUB_GLOBAL_KEYMAP.bindings.find((b) => b.action === HUB_ACTIONS.helpAnywhere)!;
    expect(help.chords.some((c) => chordMatchesKey(c, key('f1')))).toBe(true);
    // F3 jumps to the session that needs you most from anywhere (DEC-2).
    const jump = HUB_GLOBAL_KEYMAP.bindings.find((b) => b.action === HUB_ACTIONS.jumpAnywhere)!;
    expect(jump.chords.some((c) => chordMatchesKey(c, key('f3')))).toBe(true);
    expect(HUB_GLOBAL_KEYMAP.actions.find((a) => a.id === HUB_ACTIONS.jumpAnywhere)?.description).toBe('Jump to the session that needs you most (a game pauses first)');
    expect(HUB_GLOBAL_KEYMAP.actions.map((a) => a.id).sort()).toEqual([HUB_ACTIONS.helpAnywhere, HUB_ACTIONS.jumpAnywhere, HUB_ACTIONS.palette, HUB_ACTIONS.sidebar].sort());
  });

  it('lets only play-safe actions through while a game has focus', () => {
    // F1 included (regression: in a game F1 reached the engine, whose F1 resumed from the pause menu).
    // F3 included (regression SH-08: no single key jumped while a game ran).
    expect([...PLAY_SAFE_ACTIONS]).toEqual(['app.sidebar', 'hub.helpAnywhere', 'hub.jumpAnywhere']);
    expect(hubActionAllowed(HUB_ACTIONS.helpAnywhere, true)).toBe(true);
    expect(hubActionAllowed(HUB_ACTIONS.jumpAnywhere, true)).toBe(true);
    expect(hubActionAllowed(HUB_ACTIONS.sidebar, true)).toBe(true);
    expect(hubActionAllowed(HUB_ACTIONS.palette, true)).toBe(false);
    expect(hubActionAllowed(HUB_ACTIONS.palette, false)).toBe(true);
    expect(HUB_ACTIONS.section(3)).toBe('hub.section3');
  });
});

describe('routeHubInput (O4: the sidebar works while a game runs)', () => {
  const key = (k: string): InputEvent => ({ type: 'key', key: k, mods: 0, kind: 'press', time: 0 }) as unknown as InputEvent;
  const click = (x: number, y: number): InputEvent => ({ type: 'mouse', action: 'click', button: 'left', x, y, mods: 0, time: 0 }) as unknown as InputEvent;
  const playing: HubInputState = { gameOnScreen: true, gameHasFocus: true, gameRect: rect(0, 0, 77, 23), overlayOpen: false };

  it('lets only F1, F2 and F3 through to the hub while the game has focus', () => {
    expect(routeHubInput(key('f2'), HUB_ACTIONS.sidebar, playing)).toEqual({ to: 'hub', action: HUB_ACTIONS.sidebar });
    expect(routeHubInput(key('f3'), HUB_ACTIONS.jumpAnywhere, playing)).toEqual({ to: 'hub', action: HUB_ACTIONS.jumpAnywhere });
    expect(routeHubInput(key('f1'), HUB_ACTIONS.helpAnywhere, playing)).toEqual({ to: 'hub', action: HUB_ACTIONS.helpAnywhere });
    expect(routeHubInput(key('k'), HUB_ACTIONS.palette, playing)).toEqual({ to: 'game' });
    expect(routeHubInput(key('a'), undefined, playing)).toEqual({ to: 'game' });
    expect(routeHubInput(key('k'), HUB_ACTIONS.palette, { ...playing, gameHasFocus: false })).toEqual({ to: 'hub', action: HUB_ACTIONS.palette });
  });

  it('sends clicks on the sidebar to the UI and clicks in the viewport to the game', () => {
    expect(routeHubInput(click(78, 3), undefined, playing)).toEqual({ to: 'ui' });
    expect(routeHubInput(click(10, 3), undefined, playing)).toEqual({ to: 'game' });
    expect(routeHubInput(click(10, 23), undefined, playing)).toEqual({ to: 'ui' });
  });

  it('gives an open overlay everything and keeps a drag with its receiver', () => {
    const overlay = { ...playing, overlayOpen: true };
    expect(routeHubInput(click(10, 3), undefined, overlay)).toEqual({ to: 'ui' });
    expect(routeHubInput(key('a'), undefined, overlay)).toEqual({ to: 'ui' });
    expect(routeHubInput(click(78, 3), undefined, { ...playing, pointerCapture: 'game' })).toEqual({ to: 'game' });
  });

  it('broadcasts focus and resize, and sends paste where keys go', () => {
    expect(routeHubInput({ type: 'focus', focused: false } as unknown as InputEvent, undefined, playing)).toEqual({ to: 'all' });
    expect(routeHubInput({ type: 'paste', text: 'x' } as unknown as InputEvent, undefined, { ...playing, gameHasFocus: false })).toEqual({ to: 'ui' });
  });
});
