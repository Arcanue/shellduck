import { describe, expect, it } from 'vitest';

import { WEAR_IDS, wearIcon } from '../../engine/util/index.js';
import { COIN_AWARDS, LEVEL_COINS } from './rules.js';
import { SHOP, SHOP_SLOTS, shopItem } from './shop.js';

describe('the shop', () => {
  it('sells exactly what there is a picture of, in the place it is drawn at', () => {
    const drawn = WEAR_IDS.map((w) => `${w.slot}/${w.id}`).sort();
    expect(SHOP.map((i) => `${i.slot}/${i.id}`).sort()).toEqual(drawn);
    for (const i of SHOP) {
      const icon = wearIcon(i.id);
      expect(icon.length, i.id).toBeGreaterThan(3);
      expect(icon.length, i.id).toBeLessThanOrEqual(10);
      for (const row of icon) expect(row.length, i.id).toBeLessThanOrEqual(13);
    }
  });

  it('has ids that fit in the file and over the wire, once each', () => {
    expect(new Set(SHOP.map((i) => i.id)).size).toBe(SHOP.length);
    for (const i of SHOP) {
      expect(i.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(shopItem(i.id)).toBe(i);
    }
    expect(shopItem('constructor')).toBeUndefined();
  });

  it('has few words', () => {
    for (const i of SHOP) {
      expect(i.label.length, i.id).toBeLessThanOrEqual(19);
      expect(i.line.length, i.id).toBeLessThanOrEqual(34);
    }
  });

  it('goes up in price inside a place: something after three games in every place, the crown the dearest', () => {
    // Two new bests and a finished run, and the level they bring.
    const early = 2 * COIN_AWARDS.best + COIN_AWARDS.finish + LEVEL_COINS;
    for (const slot of SHOP_SLOTS) {
      const prices = SHOP.filter((i) => i.slot === slot).map((i) => i.price);
      expect(prices.length, slot).toBeGreaterThanOrEqual(7);
      expect([...prices].sort((a, b) => a - b), slot).toEqual(prices);
      expect(prices[0], slot).toBeLessThanOrEqual(early);
    }
    expect(Math.max(...SHOP.map((i) => i.price))).toBe(shopItem('crown')!.price);
  });
});
