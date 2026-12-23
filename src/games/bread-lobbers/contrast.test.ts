// Bread Lobbers reads on every built-in theme: the HUD's words and bars, the bread chips (picked,
// plain, out of stock), the urgent timer, the health flags over the ducks, the turn marker, banners,
// every card and the title card reach 4.5:1 for text and 3:1 for other glyphs, at every play size.
import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, RootSurface, SeatInfo } from '../../engine/contracts/index.js';
import { contrastViolations, describeViolations } from '../../engine/game/testing/contrast.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES } from '../../tui/themes/index.js';
import { breadLobbers } from './engine.js';
import { arena, run, settle, testSeats } from './fixtures.js';
import { drainLob, initLob, stepLob } from './module-state.js';
import { NEXT_DELAY, SIM_HZ } from './rules.js';
import { BANNER_DIRECT, BANNER_SOAKED, BANNER_TURN, CARD_HELP, CARD_PAUSED, OUT_SOAKED, type LobGame } from './types.js';

const SIZES = [
  [64, 20],
  [80, 24],
  [120, 40],
  [200, 60],
] as const;

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes: glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'], colorDepth }, measure: defaultMeasure });
}

function started(seed: number, ducks: number): LobGame {
  const st = initLob(seed, { mode: 'vs-ai', seats: testSeats(ducks) });
  stepLob(st, [{ player: 0, input: { kind: 'next' } }]);
  return st;
}

function moments(): [string, LobGame, 'vs-ai' | 'attract'][] {
  const ready = initLob(7, { mode: 'vs-ai', seats: testSeats(2) });
  const aim = started(7, 2);
  aim.banner = { kind: BANNER_TURN, seat: 0, frames: 30 };
  const urgent = started(9, 3);
  urgent.timer = 3 * SIM_HZ;
  urgent.ducks[0]!.ammo[1] = 0;
  urgent.ducks[0]!.weapon = 4;
  urgent.ducks[0]!.fuel = 3;
  const flight = started(7, 2);
  stepLob(flight, [{ player: 0, input: { kind: 'shot', angle: 60, power: 60, weapon: 1 } }]);
  run(flight, 14);
  const four = started(21, 4);
  four.ducks[1]!.hp = 9;
  four.ducks[2]!.out = OUT_SOAKED;
  four.ducks[3]!.out = 1;
  four.banner = { kind: BANNER_SOAKED, seat: 2, frames: 30 };
  four.turn = 1;
  const direct = started(33, 2);
  direct.banner = { kind: BANNER_DIRECT, seat: 0, frames: 30 };
  const paused = started(7, 2);
  paused.card = CARD_PAUSED;
  const help = started(7, 2);
  help.card = CARD_HELP;
  const over = arena({ ducks: [30, 87], mode: 'vs-ai' });
  over.ducks[1]!.hp = 5;
  stepLob(over, [{ player: 0, input: { kind: 'shot', angle: 45, power: 50, weapon: 0 } }]);
  settle(over);
  run(over, NEXT_DELAY + 1);
  const lost = arena({ ducks: [30, 87], mode: 'vs-ai' });
  lost.ducks[1]!.hp = 5;
  stepLob(lost, [{ player: 0, input: { kind: 'shot', angle: 45, power: 50, weapon: 0 } }]);
  settle(lost);
  run(lost, NEXT_DELAY + 1);
  lost.winner = 1;
  const all: [string, LobGame, 'vs-ai' | 'attract'][] = [
    ['ready card', ready, 'vs-ai'],
    ['aiming', aim, 'vs-ai'],
    ['urgent timer, a bread out of stock', urgent, 'vs-ai'],
    ['flight', flight, 'vs-ai'],
    ['four ducks, two out', four, 'vs-ai'],
    ['special delivery banner', direct, 'vs-ai'],
    ['paused', paused, 'vs-ai'],
    ['help card', help, 'vs-ai'],
    ['round won', over, 'vs-ai'],
    ['round lost', lost, 'vs-ai'],
    ['attract', flight, 'attract'],
    ['attract, round over', over, 'attract'],
  ];
  for (const [, st] of all) drainLob(st);
  return all;
}

describe('bread-lobbers: contrast on every built-in theme', () => {
  const all = moments();
  const seatsFor = (st: LobGame): SeatInfo[] => [{ kind: 'local', name: 'You' }, ...Array.from({ length: st.seats - 1 }, (): SeatInfo => ({ kind: 'bot', name: 'Bot', level: 'normal' }))];

  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: text reaches 4.5:1 and glyphs 3:1 (HUD, flags, banners, cards, attract, title card)`, () => {
      for (const [w, h] of SIZES) {
        for (const [name, state, mode] of all) {
          for (const timeMs of [0, 500]) {
            const s = surface(w, h);
            breadLobbers.render(state, s, { timeMs, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, seats: seatsFor(state), quitKey: 'menu' });
            const bad = contrastViolations(s);
            expect(bad, `${name} ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
          }
        }
        const t = surface(w, h);
        breadLobbers.titleCard!(t, { timeMs: 0, theme: theme.tokens, reducedMotion: false });
        const bad = contrastViolations(t);
        expect(bad, `title card ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
      }
    });

    it(`${theme.id}: the coloured-glyph look (terminals without Unicode) reads too`, () => {
      for (const [w, h] of [SIZES[1], SIZES[2]]) {
        for (const [name, state, mode] of all) {
          const s = surface(w, h, 0);
          breadLobbers.render(state, s, { timeMs: 0, theme: theme.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode, seats: seatsFor(state) });
          const bad = contrastViolations(s);
          expect(bad, `${name} ${w}×${h}: ${describeViolations(bad)}`).toEqual([]);
        }
      }
    });
  }

  it('checks something: every frame has hundreds of measured glyphs', () => {
    const s = surface(80, 24);
    breadLobbers.render(all[1]![1], s, { timeMs: 0, theme: BUILTIN_THEMES[0]!.tokens, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode: 'vs-ai' });
    let glyphs = 0;
    for (let y = 0; y < 24; y++) for (let x = 0; x < 80; x++) if (/[\p{L}\p{N}]/u.test(s.cellAt(x, y)!.glyph)) glyphs++;
    expect(glyphs).toBeGreaterThan(80);
    expect(BUILTIN_THEMES.length).toBeGreaterThanOrEqual(5);
  });
});
