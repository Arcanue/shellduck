/**
 * The small pictures, drawn as letters (palette.ts SPRITE), each in two sizes so that they stay
 * sharp: the world stretches with the window, the pictures never do. A dot is see-through.
 */

import { TRANSPARENT } from '../../engine/contracts/index.js';
import { Pix } from '../../engine/util/pixkit.js';
import { SPRITE } from './palette.js';

const art = (rows: string): Pix => {
  const lines = rows.trim().split('\n').map((l) => l.trim());
  const pix = new Pix(lines[0]!.length, lines.length);
  lines.forEach((line, y) => [...line].forEach((ch, x) => {
    pix.data[y * pix.width + x] = SPRITE[ch] ?? TRANSPARENT;
  }));
  return pix;
};

export interface Sprite {
  readonly big: readonly Pix[];
  readonly small: readonly Pix[];
}

export const ROCKET: Sprite = {
  big: [
    art(`
    ....R....
    ...RRR...
    ..sYYYs..
    ..SYeYO..
    ..SYYYS..
    .RSSSSsR.
    RRSBSBsRR
    R..sss..R`),
  ],
  small: [
    art(`
    ..R..
    .YYY.
    .YeO.
    RSSsR
    R.s.R`),
  ],
};

export const DUCKLING: Sprite = {
  big: [
    art(`
    .YY..
    .YeO.
    YYYY.
    .YY..`),
  ],
  small: [
    art(`
    YY.
    YYO`),
  ],
};

/** By kind (types.ts Kind), two frames each: wings up, wings down. */
export const SHIPS: readonly Sprite[] = [
  // The kite: a magpie with its wings out.
  {
    big: [
      art(`
      W.......W
      BW.KKK.WB
      .BKKeKKB.
      ..WWWWW..
      ...WgW...
      ....K....`),
      art(`
      .........
      ...KKK...
      .BKKeKKB.
      BWWWWWWWB
      W..WgW..W
      ....K....`),
    ],
    small: [
      art(`
      W.K.W
      BKKKB
      ..g..`),
      art(`
      ..K..
      BKKKB
      W.g.W`),
    ],
  },
  // The lantern ship: a round balloon with a lamp under it.
  {
    big: [
      art(`
      ...PPPPP...
      .PPWPPPPPP.
      PPWPPPPPPPP
      .PPPPPPPPP.
      ...PPPPP...
      ...t.t.t...
      ...TgLgT...
      ....gLg....`),
    ],
    small: [
      art(`
      .PPPP.
      PWPPPP
      .PPPP.
      ..gL..`),
    ],
  },
  // The diver: a dart that points at the water.
  {
    big: [
      art(`
      DD.....DD
      KDD...DDK
      .KKDKDKK.
      ..KKeKK..
      ...KWK...
      ...KWK...
      ....O....`),
    ],
    small: [
      art(`
      D...D
      KDKDK
      .KKK.
      ..O..`),
    ],
  },
  // The mirror barge: a flat tray of mirrors.
  {
    big: [
      art(`
      ...K..K..K...
      ..KKK.K.KKK..
      TTTTTTTTTTTTT
      MMWMMMMWMMMMm
      mMMMMWMMMMWMm
      .mmmmmmmmmmm.`),
    ],
    small: [
      art(`
      .K..K..
      TTTTTTT
      MWMMWMm
      .mmmmm.`),
    ],
  },
  // The tinker: a tool box with a propeller.
  {
    big: [
      art(`
      GGGG.GGGG
      ....s....
      ..QQQQQ..
      .QQQWQQQ.
      .QQWWWQQ.
      .QQQWQQQ.
      ..QQQQQ..`),
      art(`
      ..GG.GG..
      ....s....
      ..QQQQQ..
      .QQQWQQQ.
      .QQWWWQQ.
      .QQQWQQQ.
      ..QQQQQ..`),
    ],
    small: [
      art(`
      GG.GG
      .QWQ.
      .WWW.
      .QWQ.`),
    ],
  },
  // The nest carrier: a basket of twigs with heads looking out.
  {
    big: [
      art(`
      ...K...K...K...
      ..KeK.KeK.KeK..
      ..WWW.WWW.WWW..
      TTtTTTtTTTtTTtT
      tTTTtTTTtTTTtTT
      .TtTTTtTTTtTTT.
      ..tTTtTTTtTTt..
      ....TTTTTTT....`),
    ],
    small: [
      art(`
      .K..K..K.
      .W..W..W.
      TtTTtTTtT
      .tTTtTTt.
      ...TTT...`),
    ],
  },
];

/** The pictures on the cards, by upgrade. */
export const CARD_ART: readonly Pix[] = [
  art(`
  ..g....g..
  ..g....g..
  ..........
  .ss....ss.
  .SS....SS.
  .SSSSSSSS.
  .ssssssss.`),
  art(`
  ....g.....
  ..........
  ....g.....
  ....g.....
  ..........
  ...sSs....
  ...sSs....
  ..ssSss...`),
  art(`
  ...MMMMMM...
  .MM......MM.
  M..........M
  .....R......
  ....SSS.....
  ...RSSSR....`),
  art(`
  ...MMMM...
  ..MWMMMM..
  ..MWMMMM..
  ..MMMMMM..
  ...MMMM...
  ....MM....`),
  art(`
  .YY......YY.
  .YeO....YeO.
  YYYY...YYYY.
  .YY.....YY..`),
  art(`
  M...M...M
  M...M...M
  .M..M..M.
  .M..M..M.
  ..M.M.M..
  ...MMM...
  ....R....`),
  art(`
  ...sss...
  .sssssss.
  .sGGGGGs.
  .sGGGGGs.
  .sGGGGGs.
  .sssssss.`),
  art(`
  .RR...RR.
  RRRR.RRRR
  RWRRRRRRR
  .RRRRRRR.
  ..RRRRR..
  ...RRR...
  ....R....`),
];
