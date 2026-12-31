// Controls: both schemes, presses, the mouse, and the words of the hint bar.
import { describe, expect, it } from 'vitest';
import type { InputCtx, InputEvent } from '../../engine/contracts/index.js';
import { ACTION, BEAMCATCHER_CONTROLS, BEAMCATCHER_KEYMAP, beamInput, beamSample, beamScreenKeys } from './module-keymap.js';
import { initBeam } from './module-state.js';
import { cardRects } from './surface-layout.js';
import { B, Phase } from './types.js';

const VIEW = { width: 120, height: 40 } as InputCtx['view'];
const KEY = { type: 'key' } as InputEvent;
const mouse = (action: string, x: number, y: number) => ({ type: 'mouse', button: 'left', action, x, y }) as unknown as InputEvent;
const pad = (scheme: 'hold' | 'latch', moveX: -1 | 0 | 1, taps: string[] = []) => ({ controls: { scheme, moveX, moveY: 0, taps } }) as unknown as InputCtx;

describe('controls', () => {
  it('every action of the control schemes is in the keymap, and moves let key repeat through', () => {
    const { actions } = BEAMCATCHER_CONTROLS;
    for (const id of [actions.left, actions.right, actions.up, actions.down]) expect(BEAMCATCHER_KEYMAP.actions.find((a) => a.id === id)?.repeat, id).toBe(true);
    expect(BEAMCATCHER_CONTROLS.schemes).toEqual(['hold', 'latch']);
  });

  it('presses become bits, two in one event both count, and an unknown key is no input', () => {
    expect(beamInput(KEY, { actions: [ACTION.shield], view: VIEW })).toMatchObject({ b: B.Shield });
    expect(beamInput(KEY, { actions: [ACTION.shield, ACTION.card1], view: VIEW })?.b).toBe(B.Shield | B.Card1);
    expect(beamInput(KEY, { actions: [], view: VIEW })).toBeNull();
    expect(beamInput(KEY, { actions: [ACTION.left], view: VIEW })).toBeNull();
  });

  it('moving comes through sample, with the scheme it came by', () => {
    expect(beamSample(pad('hold', 1))).toMatchObject({ m: 1, b: B.Hold });
    expect(beamSample(pad('latch', -1, ['left']))).toMatchObject({ m: -1, b: B.Latch | B.Left });
  });

  it('a click and a drag send the rocket there; a click on a card names the card', () => {
    expect(beamInput(mouse('down', 60, 30), { actions: [ACTION.point], view: VIEW })!.x).toBeCloseTo(80.67, 1);
    expect(beamInput(mouse('drag', 0, 30), { actions: [], view: VIEW })).toMatchObject({ b: 0, c: -1 });
    expect(beamInput(mouse('move', 5, 5), { actions: [], view: VIEW })).toBeNull();
    for (const [width, height] of [[120, 40], [80, 22], [40, 16]] as const) {
      cardRects(width, height).forEach((r, i) => {
        expect(r.x >= 0 && r.y > 0 && r.x + r.width <= width && r.y + r.height < height, `${width}×${height} card ${i}`).toBe(true);
        expect(beamInput(mouse('down', r.x + 1, r.y + 1), { actions: [ACTION.point], view: { width, height } as InputCtx['view'] })).toMatchObject({ c: i });
      });
    }
  });

  it('the hint bar names what the open card takes, and the same list every time', () => {
    const s = initBeam(1, {});
    expect(beamScreenKeys(s)?.[0]).toMatchObject({ action: ACTION.shield, label: 'Start' });
    expect(beamScreenKeys(s)).toBe(beamScreenKeys(s));
    s.phase = Phase.Cards;
    expect(beamScreenKeys(s)?.map((k) => k.label)).toEqual(['Choose', 'Take']);
    s.phase = Phase.Play;
    expect(beamScreenKeys(s)).toBeUndefined();
  });

  it('the words about the controls follow the scheme', () => {
    const keys = (id: string): string => id.split('.')[1]!;
    expect(BEAMCATCHER_CONTROLS.help!('hold', keys)).toContain('Hold');
    expect(BEAMCATCHER_CONTROLS.help!('latch', keys)).toContain('Tap');
  });
});
