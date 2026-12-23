import { describe, expect, it } from 'vitest';

import { DEFAULT_COLOR, ansi, rgb } from '../../engine/contracts/index.js';
import { fit256 } from './fit256.js';

const hex = (c: number): string => `#${(c & 0xffffff).toString(16).padStart(6, '0')}`;

describe('fit256', () => {
  it('keeps the hue of dark colours, whose nearest neighbours are greys', () => {
    expect(hex(fit256(rgb(0x16, 0x43, 0x43)))).toBe('#005f5f');
    expect(hex(fit256(rgb(0x18, 0x20, 0x48)))).toBe('#00005f');
    expect(hex(fit256(rgb(0x4e, 0x2c, 0x4a)))).toBe('#5f005f');
  });

  it('leaves greys and the terminal’s own colours alone', () => {
    for (const c of [rgb(0x26, 0x26, 0x26), rgb(0xee, 0xf0, 0xee), DEFAULT_COLOR, ansi(3)]) expect(fit256(c)).toBe(c);
  });

  it('goes louder only where it is let', () => {
    const magenta = rgb(0x8f, 0x4a, 0x6c);
    expect(fit256(magenta, 0.1)).not.toBe(fit256(magenta));
  });
});
