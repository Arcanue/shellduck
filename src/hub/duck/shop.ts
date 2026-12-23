/**
 * The duck shop: what a duck can wear, what it costs and what is said about it. Coins are earned by
 * playing (rules.ts) and buy nothing but looks. The pictures are drawn by src/engine/util/duck-wear.ts,
 * under the same ids; an id in a player's file that is not listed here is kept, not shown.
 *
 * Prices, against about 10 coins for a win and 10 for a level: one thing in every place after two or
 * three games, a good one after an evening, the crown after a week or two.
 */

import type { WearSlot } from '../../engine/contracts/index.js';

/** The places of the shop, from the head down. */
export const SHOP_SLOTS: readonly WearSlot[] = Object.freeze(['head', 'eyes', 'neck', 'body']);

/** One thing in the shop. */
export interface ShopItem {
  readonly id: string;
  readonly slot: WearSlot;
  readonly label: string;
  /** Coins. */
  readonly price: number;
  /** One short line about it. */
  readonly line: string;
}

const item = (slot: WearSlot, id: string, label: string, price: number, line: string): ShopItem => Object.freeze({ id, slot, label, price, line });

/** Everything on the shelves, by place and price. */
export const SHOP: readonly ShopItem[] = Object.freeze([
  item('head', 'party-hat', 'Party hat', 15, 'It is always somebody’s birthday.'),
  item('head', 'beanie', 'Beanie', 30, 'Knitted by a very patient goose.'),
  item('head', 'straw-hat', 'Straw hat', 40, 'For long days on the pond.'),
  item('head', 'propeller-cap', 'Propeller cap', 60, 'Flying is still up to the wings.'),
  item('head', 'flower-crown', 'Flower crown', 75, 'The bees are very interested.'),
  item('head', 'headphones', 'Headphones', 90, 'Now playing: more quacking.'),
  item('head', 'chef-hat', 'Chef’s hat', 100, 'Bread, but make it fancy.'),
  item('head', 'pirate-hat', 'Pirate hat', 140, 'Captain of the whole puddle.'),
  item('head', 'wizard-hat', 'Wizard hat', 200, 'Knows one spell. It is “quack”.'),
  item('head', 'top-hat', 'Top hat', 260, 'Good evening, pond.'),
  item('head', 'crown', 'Crown', 600, 'The pond has a new ruler.'),

  item('eyes', '3d-glasses', '3D glasses', 20, 'The pond in 3D. Very real.'),
  item('eyes', 'round-glasses', 'Round glasses', 35, 'Has read one whole book.'),
  item('eyes', 'eye-patch', 'Eye patch', 45, 'The eye is fine. It is the look.'),
  item('eyes', 'heart-glasses', 'Heart glasses', 70, 'In love with the snack bar.'),
  item('eyes', 'shades', 'Shades', 90, 'Too cool for the shallow end.'),
  item('eyes', 'goggles', 'Goggles', 120, 'Sees the bottom of the pond.'),
  item('eyes', 'monocle', 'Monocle', 220, 'Indeed. Quite. Quack.'),

  item('neck', 'red-scarf', 'Red scarf', 20, 'Warm neck, brave heart.'),
  item('neck', 'bandana', 'Bandana', 30, 'Fastest duck in the west pond.'),
  item('neck', 'bell', 'Bell', 40, 'So nobody is ever surprised.'),
  item('neck', 'striped-scarf', 'Striped scarf', 50, 'Two stripes faster.'),
  item('neck', 'check-scarf', 'Checked scarf', 60, 'Smells a little of pine.'),
  item('neck', 'bow-tie', 'Bow tie', 80, 'For very important puddles.'),
  item('neck', 'medal', 'Medal', 160, 'First place at something.'),
  item('neck', 'gold-chain', 'Gold chain', 320, 'Heavy, but worth it.'),

  item('body', 'sailor-shirt', 'Sailor shirt', 40, 'Never been to sea. Do not ask.'),
  item('body', 'hi-vis', 'Safety vest', 50, 'Traffic stops for this duck.'),
  item('body', 'backpack', 'Backpack', 70, 'It is all snacks.'),
  item('body', 'trousers', 'High-waist trousers', 90, 'As high as trousers go.'),
  item('body', 'swim-ring', 'Swim ring', 110, 'Better safe than soggy.'),
  item('body', 'raincoat', 'Raincoat', 150, 'Water off a duck’s back.'),
  item('body', 'cape', 'Cape', 260, 'By day, an ordinary duck.'),
  item('body', 'tuxedo', 'Tuxedo', 400, 'The name is Duck.'),
]);

const BY_ID: ReadonlyMap<string, ShopItem> = new Map(SHOP.map((i) => [i.id, i]));

/** The thing with this id, when this build sells it. */
export function shopItem(id: string): ShopItem | undefined {
  return BY_ID.get(id);
}
