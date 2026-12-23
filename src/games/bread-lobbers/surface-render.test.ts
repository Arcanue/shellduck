// The renderer: every moment of a match at every size the game is shown at, in each of its three
// looks (colour half blocks, coloured glyphs, no colour at all); what the HUD and the cards say; and
// that drawing never changes the state.
import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, PixelMode, RootSurface, SeatInfo } from '../../engine/contracts/index.js';
import { Attr, DEFAULT_COLOR } from '../../engine/contracts/index.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { breadLobbers } from './engine.js';
import { arena, run, settle, testSeats } from './fixtures.js';
import { drainLob, initLob, stepLob } from './module-state.js';
import { NEXT_DELAY, SIM_HZ, WEAPONS } from './rules.js';
import { ART } from './palette.js';
import { cellOfMap, inRect, lobLayout, setupLayout } from './surface-layout.js';
import { HURRY_SECONDS, drawLobTitleCard, renderLob, type LobRenderCtx } from './surface-render.js';
import { BANNER_DIRECT, BANNER_FIZZLE, BANNER_KO, BANNER_MISS, BANNER_SKIP, BANNER_SOAKED, BANNER_TIDE, BANNER_TIME_UP, BANNER_TURN, BANNER_WARP, CARD_HELP, CARD_PAUSED, OUT_SOAKED, cloneLob, type LobGame } from './types.js';

const SENTINEL = '¤';

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

const SEATS: readonly SeatInfo[] = [
  { kind: 'local', name: 'You' },
  { kind: 'bot', name: 'Bot', level: 'normal' },
];
const ctx = (over: Partial<LobRenderCtx> = {}): LobRenderCtx => ({ timeMs: 0, theme: TEST_THEME, reducedMotion: false, mode: 'vs-ai', player: 0, seats: SEATS, ...over });

function draw(st: LobGame, w = 80, h = 24, c: LobRenderCtx = ctx(), tier: GlyphTier = 1, depth: ColorDepth = 'truecolor'): RootSurface {
  const s = surface(w, h, tier, depth);
  renderLob(st, s, c);
  return s;
}
const text = (st: LobGame, w = 80, h = 24, c: LobRenderCtx = ctx(), tier: GlyphTier = 1, depth: ColorDepth = 'truecolor'): string => draw(st, w, h, c, tier, depth).toText();

/** A real generated match (seed 7), started: past its first frame, which has no signs in the sky yet. */
function started(seed = 7, ducks = 2): LobGame {
  const st = initLob(seed, { mode: 'vs-ai', seats: testSeats(ducks) });
  stepLob(st, [{ player: 0, input: { kind: 'next' } }]);
  stepLob(st, []);
  drainLob(st);
  return st;
}

/** The moments of a match worth drawing. */
function states(): [string, LobGame][] {
  const ready = initLob(7, { mode: 'vs-ai', seats: testSeats(2) });
  const aim = started();
  const pull = started();
  stepLob(pull, [{ player: 0, input: { kind: 'pull', phase: 'start', x: 60, y: 40 } }]);
  stepLob(pull, [{ player: 0, input: { kind: 'pull', phase: 'move', x: 40, y: 60 } }]);
  const flight = started();
  stepLob(flight, [{ player: 0, input: { kind: 'shot', angle: 60, power: 60, weapon: 1 } }]);
  run(flight, 14);
  const blast = started();
  stepLob(blast, [{ player: 0, input: { kind: 'shot', angle: 60, power: 60, weapon: 0 } }]);
  for (let i = 0; i < 2000 && blast.blasts.length === 0; i++) stepLob(blast, []);
  run(blast, 3);
  const four = started(21, 4);
  four.ducks[2]!.out = OUT_SOAKED;
  four.ducks[2]!.hp = 0;
  four.ducks[3]!.hp = 7;
  const paused = started();
  paused.card = CARD_PAUSED;
  const help = started();
  help.card = CARD_HELP;
  const over = arena({ ducks: [30, 87], mode: 'vs-ai' });
  over.ducks[1]!.hp = 5;
  stepLob(over, [{ player: 0, input: { kind: 'shot', angle: 45, power: 50, weapon: 0 } }]);
  settle(over);
  run(over, NEXT_DELAY + 1);
  for (const st of [ready, aim, pull, flight, blast, four, paused, help, over]) drainLob(st);
  return [
    ['the ready card', ready],
    ['aiming', aim],
    ['a slingshot pull', pull],
    ['seeds in flight', flight],
    ['a blast', blast],
    ['four ducks, one in the pond', four],
    ['paused', paused],
    ['the help card', help],
    ['round over', over],
  ];
}

/** Views a match is played in, then previews and scraps. */
const PLAY_SIZES: readonly (readonly [number, number])[] = [
  [56, 17],
  [57, 19],
  [64, 20],
  [77, 23],
  [80, 24],
  [120, 40],
  [157, 47],
  [200, 60],
  [250, 30],
  [70, 70],
];
const SMALL_SIZES: readonly (readonly [number, number])[] = [
  [60, 16],
  [40, 12],
  [30, 10],
  [20, 6],
  [8, 3],
  [1, 1],
];

describe('bread-lobbers renderer: every moment, every size, every look', () => {
  const LOOKS: readonly (readonly [GlyphTier, ColorDepth])[] = [
    [1, 'truecolor'],
    [2, 'truecolor'],
    [1, '256'],
    [1, '16'],
    [1, 'mono'],
    [0, 'truecolor'],
    [0, '16'],
    [0, 'mono'],
  ];
  const all = states();
  for (const [tier, depth] of LOOKS) {
    it(`G${tier}, ${depth}: paints every cell, breaks no cell, ${tier === 0 ? 'and uses nothing but ASCII' : 'at play sizes and in previews'}`, () => {
      for (const [name, st] of all) {
        for (const [w, h] of [...PLAY_SIZES, ...SMALL_SIZES]) {
          for (const mode of ['vs-ai', 'attract'] as const) {
            const s = surface(w, h, tier, depth);
            s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
            renderLob(st, s, ctx({ mode }));
            const t = s.toText();
            expect(t.includes(SENTINEL), `${name} ${w}x${h} ${mode}`).toBe(false);
            expect(checkSurfaceInvariants(s.storage), `${name} ${w}x${h} ${mode}`).toEqual([]);
            if (tier === 0) expect(t, `${name} ${w}x${h}`).toMatch(/^[\x20-\x7e\n]*$/);
          }
        }
      }
    });
  }

  it('with no colour, nothing is coloured: bold and inverse carry it all', () => {
    for (const [name, st] of all) {
      for (const tier of [0, 1] as const) {
        const s = draw(st, 80, 24, ctx(), tier, 'mono');
        let inverse = 0;
        for (let y = 0; y < 24; y++) {
          for (let x = 0; x < 80; x++) {
            const c = s.cellAt(x, y)!;
            expect([c.fg, c.bg], `${name} ${x},${y} '${c.glyph}'`).toEqual([DEFAULT_COLOR, DEFAULT_COLOR]);
            if ((c.attrs & Attr.Inverse) !== 0) inverse++;
          }
        }
        // The picked bread and the health flags stand out by inverse video.
        expect(inverse, name).toBeGreaterThan(5);
      }
    }
  });

  it('never changes the state it draws, and the same state and time draw the same frame', () => {
    for (const [name, st] of all) {
      const before = canonicalHash(st);
      const a = text(st, 120, 40);
      const b = text(st, 120, 40);
      text(st, 30, 10);
      text(st, 80, 24, ctx(), 0, 'mono');
      expect(canonicalHash(st), name).toBe(before);
      expect(b).toBe(a);
    }
  });

  it('breadLobbers.render is this renderer, and it copes with a host that names no seats', () => {
    const st = started();
    const s = surface(80, 24);
    breadLobbers.render(st, s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode: 'vs-ai' });
    expect(s.toText()).toContain('THROW');
    expect(text(st, 120, 40, { timeMs: 0, theme: TEST_THEME, reducedMotion: false, mode: 'vs-ai', player: 0 })).toContain('Duck 1');
  });
});

/** Row `y` of the bar of controls, counted from its top. */
const barRow = (t: string, w: number, h: number, y: number): string => t.split('\n')[lobLayout(w, h).bar!.y + y]!;

describe('bread-lobbers renderer: signs and controls', () => {
  it('80×24: the ducks, the wind and the clock share one row; under the picture stand the breads, three gauges with their keys, and the throw', () => {
    const st = started();
    st.wind = 5;
    const t = text(st);
    expect(t.split('\n')[0]).toMatch(/^▶You {2} Bot +Wind →→→ 5 {2} 20 $/);
    const lay = lobLayout(80, 24);
    for (let i = 0; i < WEAPONS.length; i++) {
      const r = lay.chips[i]!;
      const head = barRow(t, 80, 24, 0).slice(r.x, r.x + r.width);
      expect(head.trim()[0], head).toBe(String(i + 1));
      expect(head.trim().at(-1), head).toBe(WEAPONS[i]!.ammo < 0 ? '∞' : String(WEAPONS[i]!.ammo));
    }
    const d = st.ducks[0]!;
    expect(barRow(t, 80, 24, 0)).toMatch(/ A +waddle 20 +D +THROW/);
    expect(barRow(t, 80, 24, 1)).toMatch(new RegExp(` ← +aim ${d.angle}° +→ +Crumb`));
    expect(barRow(t, 80, 24, 2)).toMatch(new RegExp(` ↓ +power ${d.power} +↑ +Space`));
    // Nothing is said twice, and there is no table of keys.
    expect(t).not.toMatch(/Quit|Pause|Fuel|Round|Bread Lobbers/);
  });

  it('every control is a rect of the layout, inside the view, apart from the others, and written inside its rect', () => {
    for (const [w, h] of PLAY_SIZES) {
      const lay = lobLayout(w, h);
      const rects = [...lay.chips, ...lay.gauges, lay.walkLeft!, lay.walkRight!, lay.aimLeft!, lay.aimRight!, lay.powerDown!, lay.powerUp!, lay.fire!];
      for (const r of rects) {
        expect(inRect(lay.bar, r.x, r.y) && inRect(lay.bar, r.x + r.width - 1, r.y + r.height - 1), `${w}x${h}`).toBe(true);
        for (const o of rects) if (o !== r) expect(o.x + o.width <= r.x || r.x + r.width <= o.x || o.y + o.height <= r.y || r.y + r.height <= o.y, `${w}x${h}`).toBe(true);
      }
      for (const [tier, depth] of [[1, 'truecolor'], [0, 'mono']] as const) {
        const s = draw(started(21, 4), w, h, ctx(), tier, depth);
        const [walk, aim, power] = lay.gauges;
        for (const [r, word] of [[walk!, 'waddle 20'], [aim!, 'aim '], [power!, 'power ']] as const) expect(s.rowText(r.y).slice(r.x, r.x + r.width), `${w}x${h}`).toContain(word);
      }
    }
  });

  it('the bread in hand is named on the throw, and says what it does while it is not the usual one', () => {
    for (const [w, h] of PLAY_SIZES) {
      const st = started();
      st.round = 1; // not the first turn of the match, which has a line of its own
      expect(text(st, w, h)).not.toContain('never runs out');
      for (let i = 1; i < WEAPONS.length; i++) {
        st.ducks[0]!.weapon = i;
        const t = text(st, w, h);
        const lay = lobLayout(w, h);
        const button = t.split('\n').slice(lay.fire!.y).map((r) => r.slice(lay.fire!.x, lay.fire!.x + lay.fire!.width)).join(' ');
        expect(button, `${w}x${h}`).toContain(lay.big ? WEAPONS[i]!.name : WEAPONS[i]!.short);
        expect(button).toContain('Space');
        expect(t.split('\n')[lay.world.height - 1], `${w}x${h}`).toContain(` ${WEAPONS[i]!.name}: `);
      }
      // Only while you can throw it.
      st.phase = 'flight';
      expect(text(st, w, h)).not.toContain(': ');
    }
  });

  it('your first turn has one line about how to throw; after that the controls speak for themselves', () => {
    const st = started();
    expect(text(st)).toContain('Use the keys below, or drag back and let go');
    st.turnCount = 3;
    expect(text(st)).not.toContain('drag back');
  });

  it('while it is not your turn the controls rest: no key is offered and nothing can be pressed', () => {
    const st = started();
    const mine = draw(st);
    st.turn = 1;
    const theirs = draw(st);
    const lay = lobLayout(80, 24);
    for (const r of [lay.aimLeft!, lay.powerUp!, lay.fire!]) expect(theirs.cellAt(r.x, r.y)!.bg).not.toBe(mine.cellAt(r.x, r.y)!.bg);
    expect(theirs.toText()).not.toContain('Space');
  });

  it.each<[number, string]>([
    [0, '- 0'],
    [1, '→ 1'],
    [3, '→→ 3'],
    [6, '→→→ 6'],
    [10, '→→→→→ 10'],
    [-1, '← 1'],
    [-4, '←← 4'],
    [-10, '←←←←← 10'],
  ])('the wind at %i reads "%s"', (wind, shown) => {
    const st = started();
    st.wind = wind;
    expect(text(st).split('\n')[0]).toContain(` Wind ${shown} `);
    // Without Unicode: > and <.
    expect(text(st, 80, 24, ctx(), 0).split('\n')[0]).toContain(` Wind ${shown.replaceAll('→', '>').replaceAll('←', '<')} `);
  });

  it('large views paint the wind as chevrons that point its way, as many as it is strong', () => {
    const lit = (wind: number): number[] => {
      const st = started();
      st.wind = wind;
      const calm = started();
      calm.wind = 0;
      const a = draw(st, 157, 47, ctx({ reducedMotion: true }));
      const b = draw(calm, 157, 47, ctx({ reducedMotion: true }));
      const out: number[] = [];
      for (let x = 110; x < 146; x++) if (a.cellAt(x, 1)!.fg !== b.cellAt(x, 1)!.fg || a.cellAt(x, 1)!.bg !== b.cellAt(x, 1)!.bg || a.cellAt(x, 3)!.bg !== b.cellAt(x, 3)!.bg || a.cellAt(x, 3)!.fg !== b.cellAt(x, 3)!.fg) out.push(x);
      return out;
    };
    expect(lit(9).length).toBeGreaterThan(lit(3).length);
    expect(lit(-9)[0]).toBeLessThanOrEqual(lit(9)[0]!);
    expect(text(started(), 157, 47)).toContain('Wind');
  });

  it('the clock counts down in seconds, turns urgent in the last five, and shows no limit as ∞', () => {
    const st = started();
    const at = (g: LobGame, tier: GlyphTier = 1): string => text(g, 80, 24, ctx(), tier).split('\n')[0]!;
    expect(at(st)).toMatch(/ 20 $/);
    st.timer = 19 * SIM_HZ + 1;
    expect(at(st)).toMatch(/ 20 $/);
    st.timer = 19 * SIM_HZ;
    expect(at(st)).toMatch(/ 19 $/);
    st.timer = HURRY_SECONDS * SIM_HZ + 1;
    const calm = draw(st).cellAt(78, 0)!;
    const calmMono = draw(st, 80, 24, ctx(), 0, 'mono').cellAt(78, 0)!;
    st.timer = HURRY_SECONDS * SIM_HZ;
    const urgent = draw(st).cellAt(78, 0)!;
    const urgentMono = draw(st, 80, 24, ctx(), 0, 'mono').cellAt(78, 0)!;
    expect(urgent.bg).not.toBe(calm.bg);
    expect(calmMono.attrs & Attr.Inverse).toBe(0);
    expect(urgentMono.attrs & Attr.Inverse).toBe(Attr.Inverse);
    expect(at(st)).toMatch(/ {2}5 $/);
    // Only while aiming: bread in the air is not a reason to hurry.
    st.phase = 'flight';
    expect(draw(st).cellAt(78, 0)!.bg).toBe(calm.bg);
    const free = initLob(7, { mode: 'vs-ai', seats: testSeats(2), options: { turnSeconds: 0 } });
    stepLob(free, [{ player: 0, input: { kind: 'next' } }]);
    stepLob(free, []);
    expect(at(free)).toMatch(/∞ $/);
    expect(at(free, 0)).toMatch(/ -- $/);
    // Large views paint it: a panel that turns to the colour of danger.
    st.phase = 'aim';
    const big = draw(st, 157, 47).cellAt(146, 2)!;
    st.timer = 15 * SIM_HZ;
    expect(draw(st, 157, 47).cellAt(146, 2)!.bg).not.toBe(big.bg);
  });

  it('fuel, angle, power and the picked bread follow the duck whose turn it is', () => {
    const st = started();
    const d = st.ducks[0]!;
    d.fuel = 7;
    d.angle = 123;
    d.power = 5;
    d.weapon = 3;
    const s = draw(st);
    const lay = lobLayout(80, 24);
    expect(s.toText()).toContain('waddle 7');
    expect(s.toText()).toContain('aim 123°');
    expect(s.toText()).toContain('power 5');
    // A gauge is filled as far as its value goes: a third of the fuel, a sliver of the power.
    const filled = (r: { x: number; y: number; width: number }): number => {
      const full = s.cellAt(r.x, r.y)!.bg;
      let n = 0;
      for (let k = 0; k < r.width; k++) if (s.cellAt(r.x + k, r.y)!.bg === full) n++;
      return n;
    };
    expect(filled(lay.gauges[0]!)).toBe(Math.round((13 * 7) / 20));
    expect(filled(lay.gauges[2]!)).toBe(1);
    const picked = s.cellAt(lay.chips[3]!.x + 1, lay.chips[3]!.y)!;
    const other = s.cellAt(lay.chips[2]!.x + 1, lay.chips[2]!.y)!;
    expect(picked.bg).not.toBe(other.bg);
    // A bread that has run out is greyed, and its count is 0.
    d.ammo[1] = 0;
    const gone = draw(st);
    const r = lay.chips[1]!;
    expect(gone.cellAt(r.x + r.width - 2, r.y)!.glyph === '0' || gone.cellAt(r.x + r.width - 3, r.y)!.glyph === '0').toBe(true);
    expect(gone.cellAt(r.x, r.y)!.fg).not.toBe(s.cellAt(r.x, r.y)!.fg);
  });

  it('the row of ducks: whose turn it is, who is out, the rounds won; health stands over the ducks alone', () => {
    const st = started(21, 4);
    st.ducks[1]!.hp = 50;
    st.ducks[2]!.out = OUT_SOAKED;
    st.ducks[3]!.out = 1;
    st.wins = [2, 0, 1, 0];
    const seats = [{ kind: 'local' as const, name: 'You' }, ...[1, 2, 3].map(() => ({ kind: 'bot' as const, name: 'Bot', level: 'easy' as const }))];
    const rows = text(st, 100, 30, ctx({ seats })).split('\n');
    expect(rows[0]).toMatch(/^▶You ●2 {2} Bot 2 {2} Bot 3 ● {2} Bot 4 /);
    const mono = text(st, 100, 30, ctx({ seats }), 0, 'mono').split('\n')[0]!;
    expect(mono).toMatch(/^>1 You \*2 {2} 2 Bot 2 {2} x Bot 3 \* {2} x Bot 4 /);
    // Flags over the two ducks still standing, and none for the others.
    const all = rows.slice(0, 27).join('\n');
    expect(all.match(/100/g)?.length).toBe(1);
    expect(all.match(/50/g)?.length).toBe(1);
    // Large views: a panel each, with a mark for every round won.
    const big = text(st, 157, 47, ctx({ seats })).split('\n');
    for (const name of ['You', 'Bot 2', 'Bot 3', 'Bot 4']) expect(big[1]).toContain(name);
    expect(big[2]).toMatch(/●●.*●/);
  });

  it('four ducks with long names keep clear of the wind and the clock at every size', () => {
    const seats = ['Marguerite', 'Bartholomew', 'Bot', 'Bot'].map((name, i): SeatInfo => (i === 0 ? { kind: 'local', name } : { kind: 'bot', name, level: 'easy' }));
    for (const [w, h] of PLAY_SIZES) {
      for (const wind of [-10, 0, 10]) {
        const st = started(21, 4);
        st.wind = wind;
        st.wins = [3, 12, 0, 1];
        const lay = lobLayout(w, h);
        const row = text(st, w, h, ctx({ seats })).split('\n')[lay.big ? 2 : 0]!;
        expect(row, `${w}x${h}`).toContain(wind === 0 ? (lay.big ? ' 0' : '- 0 ') : '10');
        if (lay.big) continue;
        expect(row, `${w}x${h}: ${row}`).toMatch(/^▶M\S* .*B.*(→{5}|←{5}|-) \d+ {3}20 $/);
      }
    }
  });

  it('a hit shows what it took over the duck, and then lets go', () => {
    const st = arena({ ducks: [30, 120], mode: 'vs-ai' });
    const seen = (timeMs: number, reducedMotion = false): string => text(st, 120, 40, ctx({ timeMs, reducedMotion }));
    expect(seen(0)).not.toContain('-27');
    st.ducks[1]!.hp = 73;
    expect(seen(40)).toContain(' -27 ');
    expect(seen(900)).toContain(' -27 ');
    expect(seen(2000)).not.toContain('-27');
    // With reduced motion nothing pops up: the number over the duck says it.
    st.ducks[1]!.hp = 50;
    expect(seen(2040, true)).not.toContain('-23');
    expect(seen(2040, true)).toContain('50');
  });

  it('a flag sits just above its duck at every play size, and the turn marker above the flag', () => {
    for (const [w, h] of PLAY_SIZES) {
      const st = arena({ ducks: [30, 120], mode: 'vs-ai' });
      st.ducks[0]!.hp = 77;
      st.ducks[1]!.hp = 66;
      run(st, 2);
      const s = draw(st, w, h);
      const lay = lobLayout(w, h);
      for (const [i, hp] of [
        [0, '77'],
        [1, '66'],
      ] as const) {
        const d = st.ducks[i]!;
        const head = cellOfMap(lay, d.x, d.y - 5);
        let found = -1;
        for (let y = Math.max(0, head.y - 4); y <= head.y && found < 0; y++) if (s.rowText(y).slice(Math.max(0, head.x - 3), head.x + 4).includes(hp)) found = y;
        expect(found, `${w}x${h} duck ${i}`).toBeGreaterThanOrEqual(0);
        // Large views paint the marker; smaller ones write it.
        if (i === 0 && lay.big) {
          const tip = [...Array(15).keys()].map((k) => s.cellAt(head.x - 1 + (k % 3), found - 1 - Math.floor(k / 3))!);
          expect(tip.some((c) => c.fg === ART.gold || c.bg === ART.gold), `${w}x${h} marker`).toBe(true);
        } else if (i === 0) {
          const above = [s.rowText(found - 1), s.rowText(found - 2)].map((r) => r.slice(Math.max(0, head.x - 2), head.x + 3)).join('');
          expect(above, `${w}x${h} marker`).toContain('▼');
        }
      }
    }
  });

  it('the turn marker bobs with the clock and holds still for reduced motion', () => {
    const st = arena({ ducks: [30, 120], mode: 'vs-ai' });
    const at = (timeMs: number, reducedMotion = false): number => text(st, 80, 24, ctx({ timeMs, reducedMotion })).split('\n').findIndex((r) => r.includes('▼'));
    expect(at(0)).not.toBe(at(500));
    expect(at(0)).toBe(at(1000));
    expect(at(0, true)).toBe(at(500, true));
  });
});

describe('bread-lobbers renderer: arcs, bread and craters', () => {
  /** Cells of the world rect whose glyph is `glyph`. */
  const count = (s: RootSurface, glyph: string): number => {
    let n = 0;
    for (let y = 1; y < lobLayout(s.width, s.height).world.height; y++) for (const ch of s.rowText(y)) if (ch === glyph) n++;
    return n;
  };

  it('the aim shows as a dotted arc that follows the angle and the power, and hides behind a card', () => {
    const st = arena({ ducks: [30, 120], mode: 'vs-ai' });
    const glyphs = (g: LobGame): string => text(g, 120, 40, ctx(), 1, 'mono');
    const a = draw(st, 120, 40, ctx(), 1, 'mono');
    expect(count(a, '·')).toBeGreaterThanOrEqual(6);
    const before = glyphs(st);
    stepLob(st, [{ player: 0, input: { kind: 'aim', da: 20, dp: 0 } }]);
    expect(glyphs(st)).not.toBe(before);
    const lower = glyphs(st);
    stepLob(st, [{ player: 0, input: { kind: 'aim', da: 0, dp: 30 } }]);
    expect(glyphs(st)).not.toBe(lower);
    // (The host's menu is up too, so the pause card's own dots are not in the count.)
    st.card = CARD_PAUSED;
    expect(count(draw(st, 120, 40, ctx({ menuOpen: true }), 1, 'mono'), '·')).toBe(0);
  });

  it('in colour the arc is drawn in pixels: the frame changes with the aim and nowhere else', () => {
    const st = arena({ ducks: [30, 120], mode: 'vs-ai' });
    const a = draw(st, 120, 40);
    const moved = cloneLob(st);
    moved.ducks[0]!.angle = 70;
    const b = draw(moved, 120, 40);
    let changed = 0;
    for (let y = 0; y < 35; y++) {
      for (let x = 0; x < 120; x++) {
        const p = a.cellAt(x, y)!;
        const q = b.cellAt(x, y)!;
        if (p.fg !== q.fg || p.bg !== q.bg || p.glyph !== q.glyph) changed++;
      }
    }
    expect(changed).toBeGreaterThan(4);
    expect(changed).toBeLessThan(60);
    // Of the controls only the angle changed.
    const aim = lobLayout(120, 40).gauges[1]!.y;
    for (let y = 35; y < 40; y++) expect(b.rowText(y) === a.rowText(y), `row ${y}`).toBe(y !== aim);
  });

  it('bread in flight leaves a trail, and what it hits is a crater in the picture', () => {
    const st = arena({ ducks: [30, 120], mode: 'vs-ai' });
    const before = text(st, 120, 40, ctx(), 0, 'mono');
    stepLob(st, [{ player: 0, input: { kind: 'shot', angle: 45, power: 50, weapon: 0 } }]);
    run(st, 20);
    const mid = draw(st, 120, 40, ctx(), 0, 'mono');
    expect(count(mid, 'o')).toBe(1);
    expect(count(mid, '.')).toBeGreaterThan(3);
    settle(st);
    run(st, 60);
    st.banner = null;
    const after = text(st, 120, 40, ctx({ player: 1 }), 0, 'mono');
    // The flat bank has a hole in it now: fewer ground glyphs in the world rows.
    const ground = (t: string): number => t.split('\n').slice(1, 35).join('').replace(/[^%#_]/g, '').length;
    expect(ground(after)).toBeLessThan(ground(before) - 3);
  });

  it('a slingshot pull shows its band from the duck to the pointer', () => {
    const st = arena({ ducks: [100, 20], mode: 'vs-ai' });
    stepLob(st, [{ player: 0, input: { kind: 'pull', phase: 'start', x: 100, y: 50 } }]);
    stepLob(st, [{ player: 0, input: { kind: 'pull', phase: 'move', x: 125, y: 70 } }]);
    expect(count(draw(st, 120, 40, ctx(), 0, 'mono'), '+')).toBe(1);
    const a = draw(st, 120, 40);
    stepLob(st, [{ player: 0, input: { kind: 'pull', phase: 'cancel', x: 0, y: 0 } }]);
    const b = draw(st, 120, 40);
    let changed = 0;
    for (let y = 1; y < 35; y++) for (let x = 0; x < 120; x++) if (a.cellAt(x, y)!.fg !== b.cellAt(x, y)!.fg || a.cellAt(x, y)!.bg !== b.cellAt(x, y)!.bg) changed++;
    expect(changed).toBeGreaterThan(3);
  });
});

describe('bread-lobbers renderer: cards and banners', () => {
  /** Cells of the view that hold one of the picture's title colours. */
  const gold = (s: RootSurface): number => {
    let n = 0;
    for (let y = 0; y < s.height; y++) for (let x = 0; x < s.width; x++) if (s.cellAt(x, y)!.fg === ART.gold || s.cellAt(x, y)!.bg === ART.gold) n++;
    return n;
  };

  it('the setup: who plays and how long a turn lasts, one thing to press, and no word about the rest', () => {
    const ready = initLob(7, { mode: 'vs-ai', seats: testSeats(2) });
    for (const [w, h] of PLAY_SIZES) {
      const s = draw(ready, w, h);
      const t = s.toText();
      for (const word of ['Ducks', 'You', 'Bot', ' Easy ', ' Normal ', ' Hard ', 'Turn', ' 20s ', ' none ', ' Space ', 'START', '↑ ↓']) expect(t, `${w}x${h}`).toContain(word);
      for (const word of ['waddle', 'THROW', 'aim', 'Mouse', 'Quit', 'not in this match', 'click']) expect(t, `${w}x${h}`).not.toContain(word);
      // The card stands inside the picture: a click on it is never a click on a control.
      const sl = setupLayout(w, h)!;
      expect(sl.titleY).toBeGreaterThanOrEqual(0);
      expect(sl.titleRows).toBeGreaterThanOrEqual(4);
      expect(sl.box.y + sl.box.height, `${w}x${h}`).toBeLessThanOrEqual(lobLayout(w, h).world.height);
      expect(sl.box.x + sl.box.width).toBeLessThanOrEqual(w);
      expect(gold(s), `${w}x${h} title`).toBeGreaterThan(30);
    }
    const ascii = text(ready, 80, 24, ctx(), 0);
    expect(ascii).toContain('BREAD LOBBERS');
    expect(ascii).toContain('^ v');
  });

  it('a match whose setup is not yours says what it is about, and how to start', () => {
    const lan = initLob(5, { mode: 'lan', seats: [{ kind: 'local', name: 'A' }, { kind: 'remote', name: 'B' }] });
    for (const [w, h] of PLAY_SIZES) {
      const t = text(lan, w, h);
      expect(t, `${w}x${h}`).toContain('Last duck on the bank wins.');
      expect(t).toContain('START');
    }
  });

  it('the breads: all six with a picture and what each is for, inside the view at every size', () => {
    const st = started();
    st.card = CARD_HELP;
    for (const [w, h] of PLAY_SIZES) {
      for (const tier of [0, 1] as const) {
        const t = text(st, w, h, ctx(), tier);
        for (let i = 0; i < WEAPONS.length; i++) expect(t, `${w}x${h}`).toMatch(new RegExp(` ${i + 1} .*${WEAPONS[i]!.name}`));
        expect(t).toContain('bounces twice, skips off the pond');
        expect(t).toContain(' Space ');
        expect(t).toContain('BACK');
      }
    }
  });

  it('the pause has two things to do and says nothing else', () => {
    const st = started();
    st.card = CARD_PAUSED;
    for (const [w, h] of PLAY_SIZES) {
      const words = text(st, w, h).replace(/[^A-Za-z ]/g, ' ').trim().split(/\s+/);
      expect(words, `${w}x${h}`).toEqual(['P', 'Go', 'on', 'H', 'Breads']);
    }
    expect(text(st, 80, 24, ctx(), 0)).toContain('PAUSED');
  });

  it('the end of a round names the winner in letters, the rounds won, and how to go on', () => {
    const over = states().find(([n]) => n === 'round over')![1];
    for (const [w, h] of PLAY_SIZES) {
      const s = draw(over, w, h);
      expect(s.toText(), `${w}x${h}`).toMatch(/You ●○○ {3}Bot ○○○/);
      expect(s.toText()).toContain(' Space ');
      expect(s.toText()).toContain('NEXT ROUND');
      expect(s.toText()).not.toMatch(/Q (quit|menu)|knocked/);
    }
    // Among characters the frame says who won.
    const plain = (g: LobGame, c = ctx()): string => text(g, 80, 24, c, 0);
    expect(plain(over)).toContain('YOU WIN!');
    const theirs = [
      { kind: 'bot' as const, name: 'Bot', level: 'hard' as const },
      { kind: 'local' as const, name: 'You' },
    ];
    expect(plain(over, ctx({ player: 1, seats: theirs }))).toContain('BOT WINS');
    const draw2 = cloneLob(over);
    draw2.winner = -1;
    expect(plain(draw2)).toContain('A DRAW');
    // It waits a moment before covering the last blast.
    const fresh = cloneLob(over);
    fresh.overFrames = NEXT_DELAY - 1;
    expect(text(fresh)).not.toContain('NEXT ROUND');
  });

  it('the end of a match says whose it is, and that the way on is a new one', () => {
    const over = cloneLob(states().find(([n]) => n === 'round over')![1]);
    expect(text(over)).toContain('Round 1, first to 3');
    expect(text(over)).toMatch(/ S {2}Setup/);
    over.wins = [3, 1];
    for (const [w, h] of PLAY_SIZES) {
      const s = text(over, w, h);
      expect(s, `${w}x${h}`).toContain('The match is yours!');
      expect(s).toMatch(/You ●●● {3}Bot ●○○/);
      expect(s).toContain('NEW MATCH');
      expect(s).not.toMatch(/NEXT ROUND|Setup/);
    }
    over.winner = 1;
    over.wins = [2, 3];
    expect(text(over)).toContain('Bot wins the match');
    expect(text(over, 80, 24, ctx(), 0)).toContain('Bot ***');
  });

  it('long names are written as far as there is room, and a winner whose name fits no letters is a line of text', () => {
    const long: SeatInfo[] = [
      { kind: 'local', name: 'Bartholomew' },
      { kind: 'provider', name: 'Claude Opus 5', provider: 'claude', level: 'normal' },
      { kind: 'bot', name: 'Bot', level: 'normal' },
      { kind: 'bot', name: 'Bot', level: 'normal' },
    ];
    const c = ctx({ seats: long, reducedMotion: true });
    const four = started(7, 4);
    expect(text(four, 157, 47, c)).toMatch(/Bartholomew.*Claude Opus 5.*Bot 3.*Bot 4/);
    expect(text(four, 77, 23, c).split('\n')[0]).toMatch(/Barthol.*Claude.*Bot 3.*Bot 4/);
    const two = started(7, 2);
    expect(text(two, 57, 19, c).split('\n')[0]).toMatch(/Bartholomew.*Claude Opus 5/);
    // The setup: a row without choices is all name.
    const ready = initLob(7, { mode: 'vs-ai', seats: long });
    for (const [w, h] of [[57, 19], [157, 47]] as const) expect(text(ready, w, h, c)).toMatch(/Claude Opus 5/);
    const over = cloneLob(states().find(([n]) => n === 'round over')![1]);
    over.winner = 1;
    expect(text(over, 57, 19, c)).toContain('CLAUDE OPUS 5 WINS');
    expect(text(over, 157, 47, c)).not.toContain('CLAUDE OPUS 5 WINS'); // there it is letters
    expect(text(over, 57, 19, c)).toMatch(/Bartholomew ○○○|Bartholomew ●○○/);
  });

  it('the name comes in and the winner hops; with reduced motion the end is simply there', () => {
    const over = states().find(([n]) => n === 'round over')![1];
    const at = (overFrames: number, reducedMotion: boolean): (number | undefined)[] => {
      const g = cloneLob(over);
      g.overFrames = overFrames;
      const s = draw(g, 157, 47, ctx({ reducedMotion }));
      return Array.from({ length: 157 * 47 }, (_, i) => s.cellAt(i % 157, Math.floor(i / 157))?.bg);
    };
    expect(at(NEXT_DELAY, false)).not.toEqual(at(NEXT_DELAY + 80, false));
    expect(at(NEXT_DELAY, true)).toEqual(at(NEXT_DELAY + 80, true));
    expect(at(NEXT_DELAY + 80, true)).toEqual(at(NEXT_DELAY + 80, false));
  });

  it("the host's pause menu gets the middle of the view to itself", () => {
    for (const [name, st] of states()) {
      const t = text(st, 80, 24, ctx({ menuOpen: true }));
      for (const word of ['PAUSED', 'BREADS', 'START', 'NEXT ROUND', 'Go on']) expect(t, name).not.toContain(word);
      expect(t).toContain('Wind ');
    }
  });

  it.each<[number, number, string, string]>([
    [BANNER_TURN, 0, ' Your turn ', " Bot's turn "],
    [BANNER_TIME_UP, 0, " Time's up ", " Time's up "],
    [BANNER_SOAKED, 0, ' You are in the pond ', ' Bot is in the pond '],
    [BANNER_KO, 0, ' You flap off for a rest ', ' Bot flaps off for a rest '],
    [BANNER_TIDE, -1, ' The pond is rising ', ' The pond is rising '],
    [BANNER_DIRECT, 0, ' Special delivery! ', ' Special delivery! '],
    [BANNER_SKIP, 0, ' Skipped off the pond! ', ' Skipped off the pond! '],
    [BANNER_WARP, 0, ' Feather Warp! ', ' Feather Warp! '],
    [BANNER_FIZZLE, 0, ' The feather fizzles ', ' The feather fizzles '],
    [BANNER_MISS, 0, ' Nothing but crumbs ', ' Nothing but crumbs '],
  ])('banner %i reads right for you and for a bot', (kind, seat, mine, theirs) => {
    const st = started();
    st.banner = { kind, seat, frames: 30 };
    expect(text(st).split('\n')[2]).toContain(mine);
    st.banner = { kind, seat: seat < 0 ? seat : 1, frames: 30 };
    expect(text(st).split('\n')[2]).toContain(theirs);
    // Large views say it in letters, on a plate of the duck's colour: no text.
    expect(text(st, 157, 47)).not.toContain(theirs.trim());
    // Friendly words only: nobody dies at the pond.
    expect(`${mine}${theirs}`).not.toMatch(/kill|dead|die|blood|destroy/i);
  });

  it('a preview has no cards, no buttons and no "your turn": the picture and what just happened', () => {
    for (const [name, st] of states()) {
      const t = text(st, 80, 24, ctx({ mode: 'attract' }));
      for (const word of ['PAUSED', 'BREADS', 'START', 'Space', 'Your turn', '▼']) expect(t, name).not.toContain(word);
    }
    const over = states().find(([n]) => n === 'round over')![1];
    const bots = [
      { kind: 'bot' as const, name: 'Bot', level: 'hard' as const },
      { kind: 'bot' as const, name: 'Bot', level: 'hard' as const },
    ];
    expect(text(over, 80, 24, ctx({ mode: 'attract', seats: bots })).split('\n')[2]).toContain(' Bot 1 wins ');
  });

  it('views too small for the HUD show the pond alone and keep the duck whose turn it is in sight', () => {
    for (const [w, h] of [
      [60, 16],
      [40, 12],
      [30, 10],
    ] as const) {
      for (const turn of [0, 1]) {
        const st = arena({ ducks: [12, 150], mode: 'attract' });
        st.turn = turn;
        st.ducks[turn]!.hp = 91;
        const t = text(st, w, h, ctx({ mode: 'attract' }));
        expect(t).not.toContain('Wind');
        expect(t).not.toContain('waddle');
        expect(t, `${w}x${h} turn ${turn}`).toContain('91');
      }
    }
  });
});

describe('bread-lobbers title card', () => {
  it('draws the pond and the name everywhere it fits, in every look', () => {
    for (const [w, h] of [...PLAY_SIZES, ...SMALL_SIZES]) {
      for (const [tier, depth] of [
        [1, 'truecolor'],
        [0, 'mono'],
        [1, 'mono'],
        [0, '16'],
      ] as const) {
        const s = surface(w, h, tier, depth);
        s.fill({ x: 0, y: 0, width: w, height: h }, {}, SENTINEL);
        drawLobTitleCard(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
        expect(s.toText().includes(SENTINEL), `${w}x${h}`).toBe(false);
        expect(checkSurfaceInvariants(s.storage)).toEqual([]);
        if (w >= 15 && h >= 3) expect(s.toText(), `${w}x${h}`).toContain(' BREAD LOBBERS ');
      }
    }
    expect(breadLobbers.titleCard).toBe(drawLobTitleCard);
  });

  it('is a still: the same picture whenever it is drawn, and it never touches a live match', () => {
    const a = surface(60, 20);
    const b = surface(60, 20);
    drawLobTitleCard(a, { timeMs: 0, theme: TEST_THEME, reducedMotion: true });
    const live = started();
    run(live, 50);
    drawLobTitleCard(b, { timeMs: 0, theme: TEST_THEME, reducedMotion: true });
    expect(b.toText()).toBe(a.toText());
  });
});
