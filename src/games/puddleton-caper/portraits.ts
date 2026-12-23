/** The faces of whoever is talking: twelve pixels square, on the panel's colour. In the order of missions.ts CAST. */

import { U } from './palette.js';
import { drawing, type Sprite } from './sprites.js';

const INKS: Readonly<Record<string, number>> = Object.freeze({
  y: U.F_YELLOW,
  e: U.F_GREY,
  s: U.F_BLUE,
  n: U.F_NAVY,
  g: U.F_GREEN,
  G: U.F_GREEN_D,
  b: U.F_SHELL,
  B: U.F_SHELL_D,
  w: U.F_WHITE,
  k: U.F_BLACK,
  o: U.F_ORANGE,
  m: U.F_PLUM,
  p: U.F_PINK,
  t: U.F_TEAL,
  a: U.GOLD,
});

export const PORTRAITS: readonly Sprite[] = Object.freeze([
  // Nana Crumpet: a grey bun and round glasses.
  drawing(['.....ee.....', '...eeeeee...', '..eeyyyyee..', '..yyyyyyyy..', '.ykkkyykkky.', '.ykwkkkkwky.', '.ykkkyykkky.', '..yyoooooy..', '...yyoooy...', '..ppyyyypp..', '.pppppppppp.', '.ppwppppwpp.'], INKS),
  // Fitch, a heron with a crest and too much beak.
  drawing(['.nn.........', '..nnnn......', '...ssssss...', '..ssssssss..', '..sswwssww..', '..sswkssKw..', '..sssssooooo', '..ssssoooooo', '..sssss.....', '...ssss.....', '..wwsssww...', '.wwwsssswww.'], { ...INKS, K: U.F_BLACK }),
  // Moss, a turtle in no hurry.
  drawing(['....gggg....', '..gggggggg..', '..gwwggwwg..', '..gwkggkwg..', '..gggggggg..', '..gGGGGGgg..', '...gggggg...', '..bbbbbbbb..', '.bBBbBBbBBb.', '.bbbBbbBbbb.', '.bBBbBBbBBb.', '..bbbbbbbb..'], INKS),
  // Duchess Brie, a swan with a crown.
  drawing(['...a..a..a..', '...aaaaaaa..', '...wwwwwww..', '..wwwwwwww..', '..wwkwwkww..', '..wwwwwwww..', '..wwoooooo..', '...wwoooo...', '....www.....', '...mwwwm....', '..mmmmmmmm..', '.mmammammam.'], INKS),
  // Sergeant Honkwell of the Goose Patrol.
  drawing(['...tttttt...', '..tttaattt..', '.tttttttttt.', '..kkkkkkkk..', '..wwwwwwww..', '..wkkwwkkw..', '..wwwwwwww..', '..wwoooooo..', '..wwoooooo..', '...wwwwww...', '..tttwwttt..', '.ttttaatttt.'], INKS),
]);

/** The head of a goose, for Heat. */
export const GOOSE_HEAD: Sprite = drawing(['.www..', 'wwwkw.', 'wwwwoo', '.www..'], INKS);
export const GOOSE_GONE: Sprite = drawing(['.www..', 'wwwww.', 'wwwwww', '.www..'], { w: U.LINE });
