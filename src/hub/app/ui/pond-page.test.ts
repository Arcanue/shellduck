// The ducks on the water of the Friends pages: a hat finds room under the title, or stays off.
import { describe, expect, it } from 'vitest';

import { WEAR_IDS } from '../../../engine/util/index.js';
import { duckHeight, fitting } from '../scene/ducks.js';
import { DUCK, pondPageLayout, seatLook, seatsHeight, type PondSeat } from './pond-page.js';

const HATS = WEAR_IDS.filter((w) => w.slot === 'head').map((w) => w.id);
const seat = (over: Partial<PondSeat> = {}): PondSeat => ({ key: 'me', stage: 'grown', ...over });

describe('the ducks of a page', () => {
  it('need the height of the tallest hat among them; a free seat needs none', () => {
    expect(seatsHeight([])).toBe(DUCK.height);
    expect(seatsHeight([seat(), seat({ wear: { neck: 'bell' } })])).toBe(DUCK.height);
    const tall = duckHeight({ stage: 'grown', wear: { head: 'party-hat' } });
    expect(seatsHeight([seat(), seat({ wear: { head: 'party-hat' } })])).toBe(tall);
    expect(seatsHeight([seat({ empty: true, wear: { head: 'party-hat' } })])).toBe(DUCK.height);
    // A friend's hat of a newer build is no hat here.
    expect(seatsHeight([seat({ wear: { head: '__proto__' } })])).toBe(DUCK.height);
  });

  it('no hat reaches into the words over it, in any window', () => {
    const wrong: string[] = [];
    let hatted = 0;
    for (const head of HATS) {
      const seats = [seat({ wear: { head } }), seat({ key: 'bo' })];
      for (let width = 60; width <= 220; width += 20)
        for (let height = 20; height <= 70; height += 2)
          for (const foot of [1, 3, 5]) {
            const l = pondPageLayout({ width, height }, { foot, count: 2, labels: 1, lines: 1, tall: seatsHeight(seats) });
            if (l.scale === undefined) continue;
            const ceiling = (1 + l.top + l.titleRows + 1) * 2;
            const look = fitting(seatLook(seats[0]!), (l.floor - ceiling) / l.scale);
            if (look.wear?.head !== undefined) hatted++;
            const top = l.floor - duckHeight(look) * l.scale;
            if (look.wear?.head !== undefined && top < ceiling) wrong.push(`${head} at ${width}×${height}/${foot}: hat from ${top}, words to ${ceiling}`);
          }
    }
    expect(wrong).toEqual([]);
    expect(hatted).toBeGreaterThan(1_000);
  });

  it('a page without hats is laid out as before, and a hat never costs a duck its place', () => {
    for (let width = 60; width <= 220; width += 20)
      for (let height = 20; height <= 70; height += 2) {
        const o = { foot: 3, count: 2, labels: 1, lines: 1 };
        expect(pondPageLayout({ width, height }, { ...o, tall: DUCK.height })).toEqual(pondPageLayout({ width, height }, o));
        expect(pondPageLayout({ width, height }, { ...o, tall: 22 }).scale === undefined).toBe(pondPageLayout({ width, height }, o).scale === undefined);
      }
  });

  it('hats show at the sizes the hub is made for', () => {
    for (const [width, height] of [[160, 48], [120, 36], [80, 24]] as const) {
      const seats = [seat({ wear: { head: 'wizard-hat' } }), seat({ key: 'bo' })];
      const l = pondPageLayout({ width, height }, { foot: 1, count: 2, labels: 1, lines: 1, tall: seatsHeight(seats) });
      const room = (l.floor - (1 + l.top + l.titleRows + 1) * 2) / l.scale!;
      expect(fitting(seatLook(seats[0]!), room).wear?.head, `${width}×${height}`).toBe('wizard-hat');
    }
  });
});
