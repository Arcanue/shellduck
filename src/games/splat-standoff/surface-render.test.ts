// Splat Standoff's layout and renderer: every tier and size draws whole; the timer, the plan and the
// verdict are on screen in words; a click lands on what was drawn there; and what the rival hides is
// not drawn (two matches that differ only in hidden things render to the same cells).
import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, PixelMode, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { DEFAULT_COLOR } from '../../engine/contracts/index.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { splatStandoff } from './engine.js';
import { NEXT_DELAY, T_DONE, T_FIRE, T_LAND, drainSplat, initSplat, stepSplat, type SplatGame, type SplatInput } from './module-state.js';
import type { ActionKind, Plan } from './rules.js';
import { bankOf } from './surface-art.js';
import { BUTTON_KEYS, BUTTON_WORDS, MIN_COLS, MIN_ROWS, chipAt, splatLayout, zoneAt } from './surface-layout.js';
import { seatNames } from './surface-render.js';

const SENTINEL = '¤';

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

const ctx = (over: Partial<RenderCtx> = {}): RenderCtx => ({ timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode: 'vs-ai', quitKey: 'menu', ...over });

const plan = (spot: number, action: ActionKind, target = -1): Plan => ({ spot, action, target });

function match(seconds = 15, mode: 'vs-ai' | 'attract' = 'vs-ai'): SplatGame {
  const st = initSplat(1, { mode, options: { howto: 'off', planSeconds: seconds } });
  stepSplat(st, []);
  drainSplat(st);
  return st;
}
function both(st: SplatGame, a: Plan, b: Plan): SplatGame {
  stepSplat(st, [
    { player: 0, input: { kind: 'commit', plan: a } },
    { player: 1, input: { kind: 'commit', plan: b } },
  ]);
  drainSplat(st);
  return st;
}
function wait(st: SplatGame, steps: number): SplatGame {
  for (let i = 0; i < steps; i++) stepSplat(st, []);
  drainSplat(st);
  return st;
}
function send(st: SplatGame, ...inputs: SplatInput[]): SplatGame {
  for (const input of inputs) stepSplat(st, [{ player: 0, input }]);
  drainSplat(st);
  return st;
}
function pastReveal(st: SplatGame): SplatGame {
  while (st.phase === 'reveal') stepSplat(st, [{ player: 0, input: { kind: 'next' } }]);
  drainSplat(st);
  return st;
}
/** Placed on 1 and 3 (spots 2 and 4), first round open. */
const placed = (seconds = 15): SplatGame => both(match(seconds), plan(1, 'place'), plan(3, 'place'));
/** A reveal `frames` steps in: seat 0 shoots at 3, seat 1 does `rival`. */
const revealAt = (frames: number, rival: Plan = plan(3, 'brace'), mine: Plan = plan(1, 'shoot', 3)): SplatGame => wait(both(placed(), mine, rival), frames);

function setOver(): SplatGame {
  const st = both(match(), plan(0, 'place'), plan(4, 'place'));
  for (let i = 0; i < 3; i++) pastReveal(both(st, plan(0, 'shoot', 4), plan(4, 'shoot', 2)));
  return wait(st, NEXT_DELAY + 2);
}
function matchOver(): SplatGame {
  const st = setOver();
  send(st, { kind: 'next' });
  both(st, plan(0, 'place'), plan(4, 'place'));
  for (let i = 0; i < 3; i++) pastReveal(both(st, plan(0, 'shoot', 2), plan(4, 'shoot', 0)));
  send(wait(st, NEXT_DELAY + 2), { kind: 'next' });
  both(st, plan(0, 'place'), plan(4, 'place'));
  for (let i = 0; i < 3; i++) pastReveal(both(st, plan(0, 'shoot', 2), plan(4, 'shoot', 0)));
  return wait(st, NEXT_DELAY + 2);
}
function lastFeather(): SplatGame {
  const st = placed();
  for (let i = 0; i < 3; i++) pastReveal(both(st, plan(1, 'shoot', 3), plan(3, 'shoot', 1)));
  return both(st, plan(1, 'place'), plan(2, 'place'));
}

function states(): [string, SplatGame, RenderCtx['mode']][] {
  const drill = initSplat(1, {});
  const lesson = send(wait(initSplat(1, {}), NEXT_DELAY), { kind: 'lock' }, { kind: 'lock' });
  return [
    ['drill intro', drill, 'vs-ai'],
    ['drill lesson', lesson, 'vs-ai'],
    ['start spots', send(match(), { kind: 'cursor', dir: 1 }), 'vs-ai'],
    ['planning a shot', send(placed(), { kind: 'action', action: 'shoot' }, { kind: 'digit', spot: 4 }), 'vs-ai'],
    ['planning a dive, refused lob', send(placed(), { kind: 'dive', dir: 1 }, { kind: 'action', action: 'lob' }), 'vs-ai'],
    ['locked in', send(placed(), { kind: 'lock' }), 'vs-ai'],
    ['reveal: popping up', revealAt(T_FIRE - 2), 'vs-ai'],
    ['reveal: in flight', revealAt(T_FIRE + 9, plan(3, 'shoot', 1)), 'vs-ai'],
    ['reveal: blocked', revealAt(T_LAND + 3), 'vs-ai'],
    ['reveal: both hit', revealAt(T_DONE + 5, plan(3, 'shoot', 1)), 'vs-ai'],
    ['reveal: a miss and a hidden dive', revealAt(T_DONE, plan(0, 'dive'), plan(1, 'shoot', 4)), 'vs-ai'],
    ['reveal: quiet round', revealAt(12, plan(3, 'brace'), plan(2, 'brace')), 'vs-ai'],
    ['rules card', send(placed(), { kind: 'help', cmd: 'toggle' }), 'vs-ai'],
    ['set over', setOver(), 'vs-ai'],
    ['match over', matchOver(), 'vs-ai'],
    ['last feather', lastFeather(), 'vs-ai'],
    ['attract reveal', wait(both(both(match(0, 'attract'), plan(1, 'place'), plan(3, 'place')), plan(1, 'shoot', 3), plan(3, 'shoot', 2)), T_LAND + 2), 'attract'],
  ];
}

const SIZES: readonly (readonly [number, number])[] = [
  [MIN_COLS, MIN_ROWS],
  [32, 11],
  [44, 18],
  [60, 28],
  [60, 36],
  [77, 23],
  [117, 39],
  [157, 47],
  [197, 59],
  [197, 23],
  [50, 50],
  [20, 6],
  [3, 2],
];

describe('splat-standoff layout', () => {
  it('keeps the three bands, the spots and the buttons inside the view, and maps clicks back', () => {
    for (const [w, h] of SIZES) {
      for (const bare of [false, true]) {
        const lay = splatLayout(w, h, bare);
        const name = `${w}x${h}${bare ? ' bare' : ''}`;
        expect(lay.farBank.y + lay.farBank.height, name).toBe(lay.pond.y);
        expect(lay.pond.y + lay.pond.height, name).toBe(lay.nearBank.y);
        expect(lay.nearBank.y + lay.nearBank.height, name).toBeLessThanOrEqual(h);
        expect(lay.farBank.y, name).toBeGreaterThanOrEqual(0);
        expect(lay.spotX[0], name).toBeGreaterThanOrEqual(0);
        expect(lay.spotX[4]! + lay.spotW, name).toBeLessThanOrEqual(Math.max(w, 5));
        const rows = [lay.header, lay.nearHud, lay.status].filter((r) => r >= 0);
        expect(new Set(rows).size, name).toBe(rows.length);
        for (const r of rows) expect(r < lay.scene.y || r >= lay.scene.y + lay.scene.height, name).toBe(true);
        expect(lay.headerRows, name).toBe(lay.scene.y);
        expect(lay.panel.y, name).toBe(lay.scene.y + lay.scene.height);
        if (lay.mini) {
          expect(lay.buttons).toEqual([]);
          continue;
        }
        expect(lay.pond.height, name).toBeGreaterThanOrEqual(1);
        // The duck, its cover and the number each have a row of their own on either bank.
        expect(lay.farBank.height, name).toBeGreaterThanOrEqual(3);
        expect(lay.nearBank.height, name).toBeGreaterThanOrEqual(3);
        for (let i = 0; i < 5; i++) {
          const cx = lay.spotX[i]! + Math.floor(lay.spotW / 2);
          expect(zoneAt(lay, cx, lay.farBank.y + lay.farBank.height - 1), name).toEqual({ zone: 'far', index: i });
          expect(zoneAt(lay, cx, lay.nearBank.y), name).toEqual({ zone: 'near', index: i });
          expect(zoneAt(lay, cx, lay.nearBank.y + lay.nearBank.height - 1), name).toEqual({ zone: 'near', index: i });
          const b = lay.buttons[i]!;
          expect(b.x, name).toBeGreaterThanOrEqual(0);
          expect(b.x + b.width, name).toBeLessThanOrEqual(w);
          expect(b.y, name).toBeGreaterThan(lay.panel.y);
          expect(b.y + b.height, name).toBe(h);
          // The word and its key fit on the button.
          expect(b.width, name).toBeGreaterThanOrEqual(b.height === 1 ? 5 : Math.max(BUTTON_WORDS[i]!.length, BUTTON_KEYS[i]!.length));
          if (i > 0) expect(b.x, name).toBeGreaterThan(lay.buttons[i - 1]!.x + lay.buttons[i - 1]!.width - 1);
          expect(zoneAt(lay, b.x, b.y)).toEqual(i === 4 ? { zone: 'lock', index: 0 } : { zone: 'action', index: i });
          expect(zoneAt(lay, b.x + b.width - 1, b.y + b.height - 1).zone).toBe(i === 4 ? 'lock' : 'action');
        }
        expect(zoneAt(lay, 0, lay.pond.y).zone).toBe('none');
        expect(zoneAt(lay, 0, lay.header).zone).toBe('none');
        // The drill's chips stand apart, inside the view, off the rows of numbers.
        const [drill, skip] = [lay.chips[0]!, lay.chips[1]!];
        expect(drill.x + drill.width, name).toBeLessThan(skip.x);
        expect(drill.x >= 0 && skip.x + skip.width <= w, name).toBe(true);
        expect(drill.y >= lay.pond.y && drill.y < lay.nearBank.y + lay.nearBank.height - 1, name).toBe(true);
        for (const [r, chip] of [[drill, 'drill'], [skip, 'skip'], [lay.skip!, 'leave']] as const) {
          expect([chipAt(lay, r.x, r.y), chipAt(lay, r.x + r.width - 1, r.y + r.height - 1)], name).toEqual([chip, chip]);
          expect(chipAt(lay, r.x - 1, r.y), name).toBeUndefined();
        }
      }
    }
  });

  it('grows with the window, and draws icons and tall buttons in a large one', () => {
    for (const far of [true, false]) {
      const units = ([[MIN_COLS, MIN_ROWS], [77, 23], [117, 39], [197, 59]] as const).map(([w, h]) => bankOf(splatLayout(w, h), far).u);
      for (let i = 1; i < units.length; i++) expect(units[i]).toBeGreaterThan(units[i - 1]!);
    }
    expect([splatLayout(77, 23).big, splatLayout(117, 39).big, splatLayout(197, 23).big]).toEqual([false, true, false]);
    expect([splatLayout(MIN_COLS, MIN_ROWS), splatLayout(77, 23), splatLayout(157, 47)].map((l) => l.buttons[0]!.height)).toEqual([1, 3, 5]);
    expect(splatLayout(39, 23).mini).toBe(true);
    expect(splatLayout(77, 13).mini).toBe(true);
  });

  it('keeps covers and ducks inside their column and their bank', () => {
    for (const [w, h] of SIZES) {
      const lay = splatLayout(w, h);
      if (lay.mini) continue;
      for (const far of [true, false]) {
        const bank = bankOf(lay, far);
        expect(13 * bank.u, `${w}x${h}`).toBeLessThanOrEqual(lay.spotW);
        expect(bank.coverBase, `${w}x${h}`).toBeLessThanOrEqual(bank.bottom);
        expect(bank.duckBase, `${w}x${h}`).toBeLessThan(bank.bottom);
        expect(bank.duckBase - 10.5 * bank.u, `${w}x${h}`).toBeGreaterThanOrEqual(bank.top - 1);
      }
    }
  });
});

describe('splat-standoff renderer', () => {
  const all = states();
  for (const tier of [0, 1, 2] as const) {
    for (const depth of ['truecolor', '16', 'mono'] as const) {
      if (tier > 0 && depth === '16') continue;
      it(`draws every phase at every size (G${tier}, ${depth}) without gaps or broken cells`, () => {
        for (const [name, st, mode] of all) {
          for (const [w, h] of SIZES) {
            const s = surface(w, h, tier, depth);
            s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
            splatStandoff.render(st, s, ctx({ mode }));
            const text = s.toText();
            expect(text.includes(SENTINEL), `${name} ${w}x${h}`).toBe(false);
            expect(checkSurfaceInvariants(s.storage), `${name} ${w}x${h}`).toEqual([]);
            if (tier === 0) expect(text, `${name} ${w}x${h}`).toMatch(/^[\x20-\x7e\n]*$/);
            if (depth === 'mono') {
              for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                  const c = s.cellAt(x, y)!;
                  if (c.fg !== DEFAULT_COLOR || c.bg !== DEFAULT_COLOR) throw new Error(`${name} ${w}x${h}: colour at ${x},${y} without colour support`);
                }
              }
            }
          }
        }
      });
    }
  }

  it('keeps the picture inside the scene: splats and ducks never spill onto the text rows', () => {
    for (const [name, st, mode] of all) {
      for (const [w, h] of SIZES) {
        const s = surface(w, h);
        splatStandoff.render(st, s, ctx({ mode }));
        const lay = splatLayout(w, h, mode === 'attract');
        const rows = s.toText().split('\n');
        for (let y = 0; y < h; y++) {
          if (y >= lay.scene.y && y < lay.scene.y + lay.scene.height) continue;
          // Around the scene pixels are icons and buttons only; a small window's lines have neither.
          if (!lay.big && y <= lay.nearHud) expect(rows[y], `${name} ${w}x${h} row ${y}`).not.toMatch(/[▀▄]/);
        }
      }
    }
  });

  it('never changes the state it draws', () => {
    for (const [name, st, mode] of all) {
      const before = JSON.stringify(st);
      splatStandoff.render(st, surface(117, 39), ctx({ mode }));
      splatStandoff.render(st, surface(77, 23, 0, 'mono'), ctx({ mode }));
      expect(JSON.stringify(st), name).toBe(before);
    }
  });

  const draw = (st: SplatGame, w = 77, h = 23, tier: GlyphTier = 1, depth: ColorDepth = 'truecolor', over: Partial<RenderCtx> = {}): string[] => {
    const s = surface(w, h, tier, depth);
    splatStandoff.render(st, s, ctx(over));
    return s.toText().split('\n');
  };

  it('shows the planning timer in the header, at every size and without colour', () => {
    const st = wait(placed(15), 100);
    // 350 of 450 steps left: 12 seconds.
    for (const [w, h, tier, depth] of [
      [77, 23, 1, 'truecolor'],
      [MIN_COLS, MIN_ROWS, 1, 'truecolor'],
      [197, 59, 1, 'truecolor'],
      [77, 23, 0, 'mono'],
      [MIN_COLS, MIN_ROWS, 0, 'mono'],
    ] as const) {
      const lay = splatLayout(w, h);
      const header = draw(st, w, h, tier, depth)[lay.header + (lay.headerRows >> 1)]!;
      expect(header, `${w}x${h}`).toMatch(/12s\s*$/);
      expect(header, `${w}x${h}`).toMatch(tier === 0 ? /\[#+-+\]/ : /█+░+/);
      expect(header).toMatch(/R1\/8|round 1 of 8/);
    }
    // No timer, no clock on screen.
    expect(draw(placed(0))[0]).not.toMatch(/\ds\s*$/);
    // Under the rules card (against the computer) it says so.
    expect(draw(send(wait(placed(15), 10), { kind: 'help', cmd: 'toggle' }))[0]).toContain('Timer paused');
  });

  const joined = (st: SplatGame, w = 77, h = 23, tier: GlyphTier = 1, depth: ColorDepth = 'truecolor', over: Partial<RenderCtx> = {}): string => draw(st, w, h, tier, depth, over).join('\n');

  it('shows the plan on the picture, with the keys on what they change; plain terminals get it in words', () => {
    const lay = splatLayout(77, 23);
    const st = send(placed(), { kind: 'action', action: 'shoot' }, { kind: 'digit', spot: 4 });
    const rows = draw(st);
    for (let i = 0; i < 5; i++) {
      const b = lay.buttons[i]!;
      expect(rows[b.y + 1]!.slice(b.x, b.x + b.width)).toContain(BUTTON_WORDS[i]!);
      expect(rows[b.y + 2]!.slice(b.x, b.x + b.width)).toContain(BUTTON_KEYS[i]!);
    }
    expect(rows[lay.header]).toMatch(/^ Bot ◆◆◆ ●●● △ /);
    expect(rows[lay.nearHud]).toMatch(/^ You ◆◆◆ ●●● △\s+hidden\s*$/);
    const far = rows.slice(lay.farBank.y, lay.pond.y).join('');
    const near = rows.slice(lay.nearBank.y, lay.panel.y).join('');
    // The arrows are beside the number they move; Tab goes to the other bank.
    expect(far).toContain('◄ 5 ►');
    expect(near).toContain('2 Tab');
    // A `?` over every far spot the rival may be on.
    expect(far.match(/\?/g)).toHaveLength(5);
    // No sentence repeats what the picture shows; a Dive and a refusal are worth one.
    expect(rows.slice(lay.pond.y, lay.nearBank.y).join('')).not.toMatch(/[a-z]{3}/);
    expect(joined(send(placed(), { kind: 'dive', dir: 1 }))).toContain('A Dive is your whole round.');
    expect(joined(send(placed(), { kind: 'action', action: 'lob' }))).toContain('No Charge');
    expect(joined(send(placed(), { kind: 'lock' }))).toMatch(/LOCKED[^]*Enter/);
    expect(joined(send(match(), { kind: 'cursor', dir: 1 }))).toContain('Pick a start spot');
    for (const [tier, depth] of [[1, 'mono'], [0, 'mono'], [0, '16']] as const) expect(joined(st, 77, 23, tier, depth)).toContain('Your plan: stay on 2 and Shoot at 5');
  });

  it('tells in the reveal what happened and why, when the shot lands and not before', () => {
    const lay = splatLayout(77, 23);
    const early = joined(revealAt(T_FIRE), 77, 23, 0, 'mono');
    expect(early).not.toMatch(/THUNK|block|shot/);
    // The cover's hit points drop when the shot lands.
    expect(early).not.toContain('[#.]');
    expect(joined(revealAt(T_DONE), 77, 23, 0, 'mono')).toMatch(/\[#\.\]|\[\*\*\]/);
    const landed = joined(revealAt(T_LAND + 1), 60, 28);
    expect(landed).toContain('You shot at 4: blocked (THUNK)');
    expect(landed).toContain('Bot braced and blocked');
    expect(joined(revealAt(T_LAND + 1), 77, 23, 0, 'mono')).toContain(' THUNK! ');
    // A hit: the feather goes when the splat lands.
    const hit = revealAt(T_LAND + 1, plan(3, 'shoot', 1));
    expect(draw(wait(both(placed(), plan(1, 'shoot', 3), plan(3, 'shoot', 1)), T_LAND - 2))[lay.header]).toContain('◆◆◆');
    const rows = draw(hit);
    expect(rows[lay.header]).toContain('◆◆◇');
    expect(rows[lay.nearHud]).toContain('◆◆◇');
    expect(joined(hit, 77, 23, 0, 'mono')).toContain(' DOUBLE SPLAT! ');
    expect(joined(hit, 117, 39)).toContain('You shot at 4: SPLAT!');
    expect(joined(hit, 117, 39)).toContain('Bot shot at 2: SPLAT!');
    // A hidden rival is named by what it did, never by where.
    const dive = joined(revealAt(T_DONE, plan(0, 'dive'), plan(1, 'shoot', 4)));
    expect(dive).toContain('Bot dove left');
    expect(dive).toContain('You shot at 5: miss');
  });

  it('shows the cards: the drill, the rules, the end of a set and of the match', () => {
    const plain = (st: SplatGame, w = 77, h = 23): string => joined(st, w, h, 1, 'mono');
    for (const [w, h] of [[77, 23], [48, 16], [MIN_COLS, MIN_ROWS]] as const) {
      expect(plain(initSplat(1, {}), w, h)).toContain('SPLAT STANDOFF');
      expect(joined(initSplat(1, {}), w, h)).toMatch(/ Enter {2}Drill .* X {2}Skip it /);
    }
    const lesson = send(wait(initSplat(1, {}), NEXT_DELAY), { kind: 'lock' }, { kind: 'lock' });
    expect(joined(lesson)).toContain('Drill 2/4');
    expect(joined(lesson)).toContain('Shoot: take aim, then lock in.');
    const rules = send(placed(), { kind: 'help', cmd: 'toggle' });
    expect(joined(rules)).toContain('HOW IT WORKS');
    expect(joined(rules)).toContain('Best of three sets.');
    expect(joined(rules, MIN_COLS, MIN_ROWS)).toContain('Best of three sets.');
    expect(plain(setOver())).toContain('YOU WIN THE SET!');
    expect(joined(setOver())).toContain('Bot is drenched.');
    expect(joined(setOver())).toContain('NEXT SET');
    const lost = matchOver();
    expect(plain(lost)).toContain('BOT WINS THE MATCH');
    expect(joined(lost)).toContain('Sets: You 1, Bot 2');
    expect(joined(lost, 157, 47)).toContain('PLAY AGAIN');
    expect(plain(lost, MIN_COLS, MIN_ROWS)).toContain('BOT WINS THE MATCH');
    // Under the host's pause menu the game's own words stay out of the way.
    expect(joined(lost, 77, 23, 1, 'mono', { menuOpen: true })).not.toContain('BOT WINS THE MATCH');
    expect(joined(lastFeather())).toContain('Last Feather');
  });

  it('draws the drill\'s chips where a click finds them, at every size and without pixels', () => {
    const intro = initSplat(1, {});
    const lesson = send(wait(initSplat(1, {}), NEXT_DELAY), { kind: 'lock' }, { kind: 'lock' });
    for (const [w, h] of SIZES) {
      const lay = splatLayout(w, h);
      if (lay.mini) continue;
      for (const [tier, depth] of [[1, 'truecolor'], [0, 'mono']] as const) {
        const rows = draw(intro, w, h, tier, depth);
        const [drill, skip] = lay.chips.map((r) => rows[r.y]!.slice(r.x, r.x + r.width));
        expect([drill, skip], `${w}x${h}`).toEqual([' Enter  Drill ', ' X  Skip it ']);
        const s = lay.skip!;
        expect(draw(lesson, w, h, tier, depth)[lay.headerRows >> 1]!.slice(s.x, s.x + s.width).trim(), `${w}x${h}`).toMatch(/^X +Skip( the drill)?$/);
      }
    }
  });

  it('keeps the lesson on screen when a plan is refused, and lights LOCK IN only for the plan it asks for', () => {
    const lesson = send(wait(initSplat(1, {}), NEXT_DELAY), { kind: 'lock' }, { kind: 'lock' });
    const step = 'Shoot: take aim, then lock in.';
    const lay = splatLayout(77, 23);
    const lock = lay.buttons[4]!;
    const lit = (st: SplatGame): number => {
      const s = surface(77, 23);
      splatStandoff.render(st, s, ctx());
      return s.cellAt(lock.x + 1, lock.y + 1)!.bg;
    };
    expect(joined(lesson)).toContain(step);
    const dark = lit(lesson);
    // The wrong plan: the step itself, marked.
    const wrong = send(structuredClone(lesson), { kind: 'lock' });
    for (const [w, h] of [[157, 47], [77, 23], [57, 19], [MIN_COLS, MIN_ROWS]] as const) expect(joined(wrong, w, h).replace(/\s+/g, ' '), `${w}x${h}`).toContain('Not yet. Shoot: take aim, then lock');
    // Another refusal stands over the step, not in its place.
    const early = joined(send(structuredClone(lesson), { kind: 'action', action: 'lob' }));
    expect(early).toContain('No Charge');
    expect(early).toContain(step);
    expect(lit(send(structuredClone(lesson), { kind: 'action', action: 'shoot' }))).not.toBe(dark);
    expect(lit(match())).not.toBe(dark);
  });

  it('never lays its words over the row of the far numbers', () => {
    for (const [name, st, mode] of all) {
      if (mode === 'attract' || st.help[0]) continue;
      for (const [w, h] of [[MIN_COLS, MIN_ROWS], [48, 16], [57, 19], [77, 23], [97, 29], [157, 47]] as const) {
        const lay = splatLayout(w, h);
        const row = draw(st, w, h)[lay.pond.y - 1]!;
        for (let i = 0; i < 5; i++) if (!st.lastFeather || (i > 0 && i < 4)) expect(row, `${name} ${w}x${h}`).toContain(` ${i + 1} `.trimEnd());
        expect(row.replace(/[ \d◄►?~]|Tab/g, ''), `${name} ${w}x${h}`).not.toMatch(/[A-Za-z]{2}/);
      }
    }
  });

  it('writes a rival\'s whole name where the row has room for it, and the round beside it', () => {
    const seats = [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Claude Opus 5' }] as const;
    const st = wait(placed(15), 100);
    for (const [w, h] of [[157, 47], [77, 23], [57, 19]] as const) {
      const lay = splatLayout(w, h);
      const header = draw(st, w, h, 1, 'truecolor', { seats })[lay.header + (lay.headerRows >> 1)]!;
      expect(header, `${w}x${h}`).toContain('Claude Opus 5 ');
      expect(header, `${w}x${h}`).toMatch(/(R1\/8|round 1 of 8) .*12s\s*$/);
    }
    // With less room it is cut, and the round and the timer stay whole.
    const small = draw(st, MIN_COLS, MIN_ROWS, 1, 'truecolor', { seats })[0]!;
    expect(small).toMatch(/^ Claude\.\. .* S1 R1\/8 .*12s\s*$/);
  });

  it('keeps its words apart from the numbers and the buttons, whatever is said', () => {
    for (const [name, st, mode] of all) {
      if (mode === 'attract' || st.help[0]) continue;
      for (const [w, h] of [[60, 28], [77, 23], [117, 39], [157, 47]] as const) {
        const lay = splatLayout(w, h);
        const rows = draw(st, w, h);
        // The near numbers are whole on every screen, and so is every button.
        const near = rows[lay.nearBank.y + lay.nearBank.height - 1]!;
        for (let i = 0; i < 5; i++) if (!st.lastFeather || (i > 0 && i < 4)) expect(near, `${name} ${w}x${h}`).toContain(String(i + 1));
        if (st.phase !== 'howto') for (let i = 0; i < 4; i++) expect(rows.join('\n'), `${name} ${w}x${h}`).toContain(BUTTON_WORDS[i]!);
      }
    }
  });

  it('draws nothing of what the rival hides: same public position, same cells', () => {
    const base = send(placed(), { kind: 'action', action: 'shoot' });
    const a = JSON.parse(JSON.stringify(base)) as SplatGame;
    const b = JSON.parse(JSON.stringify(base)) as SplatGame;
    // The rival stands elsewhere, has locked another plan and drafted another.
    b.ducks[1].pos = 0;
    a.commits[1] = plan(3, 'brace');
    b.commits[1] = plan(0, 'shoot', 1);
    b.drafts[1] = { spot: 1, action: 'lob', target: 4, far: true };
    for (const [w, h, tier, depth] of [
      [77, 23, 1, 'truecolor'],
      [197, 59, 1, 'truecolor'],
      [77, 23, 0, 'mono'],
    ] as const) {
      const sa = surface(w, h, tier, depth);
      const sb = surface(w, h, tier, depth);
      splatStandoff.render(a, sa, ctx());
      splatStandoff.render(b, sb, ctx());
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) expect(sb.cellAt(x, y), `${x},${y}`).toEqual(sa.cellAt(x, y));
      // The rival's own screen, of course, differs.
      const ra = surface(w, h, tier, depth);
      const rb = surface(w, h, tier, depth);
      splatStandoff.render(a, ra, ctx({ player: 1 }));
      splatStandoff.render(b, rb, ctx({ player: 1 }));
      expect(rb.toText()).not.toBe(ra.toText());
    }
  });

  it('draws the scene in ASCII without colour: covers, ducks, a shot in the air', () => {
    const rows = draw(revealAt(T_FIRE + 9, plan(3, 'shoot', 1)), 77, 23, 0, 'mono');
    const text = rows.join('\n');
    expect(text.match(/\[##\]/g)!.length).toBeGreaterThanOrEqual(9);
    // Both ducks are up and firing; two pellets are over the pond.
    expect(text.match(/\\o\//g)).toHaveLength(2);
    const lay = splatLayout(77, 23);
    const pond = rows.slice(lay.pond.y - 1, lay.pond.y + lay.pond.height + 1).join('');
    expect(pond.match(/o/g)!.length).toBeGreaterThanOrEqual(2);
    const done = draw(revealAt(T_DONE, plan(3, 'shoot', 1)), 77, 23, 0, 'mono').join('\n');
    expect(done.match(/\(\*\)/g)).toHaveLength(2);
    expect(done).toContain('Bot F2 P2 C0');
    // The hidden rival is not on the far bank while planning.
    const planning = draw(placed(), 77, 23, 0, 'mono');
    expect(planning.slice(lay.farBank.y, lay.pond.y).join('')).not.toContain('(o)');
    expect(planning.slice(lay.nearBank.y, lay.panel.y).join('')).toContain('(o)');
  });

  it('reads the same with reduced motion, and names the seats', () => {
    const st = revealAt(T_FIRE + 5);
    const a = surface(117, 39);
    const b = surface(117, 39);
    splatStandoff.render(st, a, ctx({ reducedMotion: true, timeMs: 0, alpha: 0.2 }));
    splatStandoff.render(st, b, ctx({ reducedMotion: true, timeMs: 9000, alpha: 0.9 }));
    for (let y = 0; y < 39; y++) for (let x = 0; x < 117; x++) expect(b.cellAt(x, y)).toEqual(a.cellAt(x, y));
    expect(seatNames('vs-ai', 0)).toEqual(['You', 'Bot']);
    expect(seatNames('lan', 1, [{ kind: 'remote', name: ' Ada ' }, { kind: 'local', name: 'Me' }])).toEqual(['You', 'Ada']);
    expect(seatNames('lan', 0)).toEqual(['You', 'Rival']);
    expect(seatNames('attract', 0)).toEqual(['Pink', 'Blue']);
  });

  it('draws a title card at every size', () => {
    for (const [w, h] of SIZES) {
      for (const [tier, depth] of [
        [1, 'truecolor'],
        [0, 'mono'],
      ] as const) {
        const s = surface(w, h, tier, depth);
        s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
        splatStandoff.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
        expect(s.toText().includes(SENTINEL)).toBe(false);
        if (w >= 20 && h >= 7) expect(s.toText()).toContain('SPLAT STANDOFF');
      }
    }
  });
});
