/**
 * The renderer: every screen on every tier and size, the HUD's numbers, nothing told by colour
 * alone, a fighter never cut off, the sprites (a readable pose per state, four different fighters),
 * and what a frame costs to paint.
 */

import { describe, expect, it } from 'vitest';
import type { Surface } from '../../engine/contracts/index.js';
import { Attr, rgb } from '../../engine/contracts/index.js';
import { HOLD_SCHEME, TAPS_SCHEME } from './controls.js';
import { MATCH_END_FRAMES, MAX_HEALTH, MAX_SEPARATION, METER_BAR, Phase, SIM_HZ, STAGES, SUB } from './data.js';
import { FIGHTERS } from './fighters.js';
import { Hot, LEVEL_NAMES, PAUSE_ITEMS, RESULT_ITEMS, hudRows, menuLayout, pauseLayout, resultLayout, scaleFor, selectLayout } from './layout.js';
import { MODES } from './modes.js';
import { Cmd } from './module-keymap.js';
import { RESULT_LOCK_FRAMES, Row, Screen, hashBrawl, type BrawlState } from './module-state.js';
import { wordWidth } from './paint.js';
import { textWidth } from '../../engine/util/pixkit.js';
import { OFF, ON, ORIGIN_X, POSE_IDS, SPRITE_H, SPRITE_W, Variant, sprite } from './sprites.js';
import { Banner } from './state.js';
import { drawBrawlTitleCard, renderBrawl } from './surface-render.js';
import { barSpan } from './surface-hud.js';
import { brief, titleFace } from './surface-menus.js';
import { MARGIN, OVERSCROLL, cameraFor, fighterSpot, paintScene, poseOf, wordsOf } from './surface-scene.js';
import { lab, place } from './test-lab.js';
import { TIERS, VIEW_SIZES, cmd, copyOf, drawCtx, gallery, makeView, shown, stepWith } from './test-view.js';
import { playMatch } from './tournament.js';
import { TIME_SLACK } from '../../engine/testing/slack.js';

const TRANSPARENT = 0xfe000000;
/** As far apart as two fighters get, in pixels. */
const WIDEST = MAX_SEPARATION / SUB;

function draw(state: BrawlState, w: number, h: number, tier: keyof typeof TIERS = 'full', over: Parameters<typeof drawCtx>[0] = {}): Surface {
  const view = makeView(w, h, TIERS[tier]);
  renderBrawl(state, view, drawCtx(over));
  return view;
}

/** The rows of a view as strings. */
function rows(view: Surface): string[] {
  return view.toText().split('\n');
}

describe('every screen, every size, every tier', () => {
  it('draws without changing the state, the same picture every time', () => {
    for (const { name, state, attract } of gallery()) {
      const before = hashBrawl(state);
      for (const [w, h] of VIEW_SIZES) {
        for (const tier of Object.keys(TIERS) as (keyof typeof TIERS)[]) {
          const over = attract ? ({ mode: 'attract' } as const) : {};
          const first = draw(state, w, h, tier, over).toText();
          expect(first.trim().length, `${name} ${w}×${h} ${tier}`).toBeGreaterThan(20);
          expect(draw(state, w, h, tier, over).toText(), `${name} ${w}×${h} ${tier}`).toBe(first);
        }
      }
      expect(hashBrawl(state), name).toBe(before);
    }
  });

  it('survives views too small to play in, down to one cell', () => {
    for (const { state } of gallery()) {
      for (const [w, h] of [
        [1, 1],
        [2, 5],
        [9, 3],
        [20, 6],
        [32, 11],
        [44, 18],
        [60, 28],
        [300, 90],
      ] as const) {
        for (const tier of ['full', 'ascii'] as const) expect(() => draw(state, w, h, tier)).not.toThrow();
      }
    }
  });

  it('writes every line whole at the smallest size: blurbs, reasons, help, buttons', () => {
    const [w, h] = VIEW_SIZES[0]!;
    // The mode menu: every mode's name, and the line of the one the keys are on, only.
    MODES.forEach((mode, i) => {
      const s = copyOf(shown('menu'));
      s.menuAt = i;
      const menu = draw(s, w, h).toText();
      for (const other of MODES) expect(menu).toContain(other.title);
      expect(MODES.filter((m) => menu.includes(m.blurb))).toEqual([mode]);
    });
    // The select screen, one choice at a time: what there is to choose, the way on, and in the first
    // step the chosen fighter's description.
    for (let i = 0; i < FIGHTERS.length; i++) {
      const s = copyOf(shown('select'));
      s.pick = i;
      const text = draw(s, w, h).toText();
      expect(text).toContain(FIGHTERS[i]!.blurb);
      for (const def of FIGHTERS) expect(text).toContain(def.name);
      expect(text).toContain('Next');
    }
    for (const [row, names] of [
      [Row.FIGHTER, FIGHTERS.map((f) => f.name)],
      [Row.FOE, ['Random', ...FIGHTERS.map((f) => f.name)]],
      [Row.STAGE, STAGES.map((x) => x.name)],
      [Row.LEVEL, LEVEL_NAMES],
    ] as const) {
      const s = copyOf(shown('select'));
      s.row = row;
      for (const [vw, vh] of VIEW_SIZES) {
        const text = draw(s, vw, vh).toText();
        for (const name of names) expect(text, `${vw}×${vh} step ${row}`).toContain(name);
        expect(text).toContain('Back');
        expect(text.includes('FIGHT!')).toBe(row === Row.LEVEL);
      }
    }
    for (const [state, scheme] of [
      [shown('help, hold'), HOLD_SCHEME],
      [shown('help, taps'), TAPS_SCHEME],
    ] as const) {
      const text = draw(state, w, h).toText();
      expect(text).toContain(`CONTROLS: ${scheme.name.toUpperCase()}`);
      expect(text).toContain(scheme.summary);
      for (const [what, how] of scheme.lines) {
        expect(text).toContain(what);
        expect(text, how).toContain(how);
      }
      expect(text).toContain('Either side of the keyboard works.');
      expect(text).toContain('[ Close ]');
    }
    expect(draw(shown('help over select'), w, h).toText()).toContain('Either side of the keyboard works.');
    const result = draw(shown('result'), w, h).toText();
    for (const item of RESULT_ITEMS) expect(result).toContain(item);
    for (const word of ['You', 'CPU', 'Rounds', 'Hits', 'Best combo', 'Perfect Braces']) expect(result).toContain(word);
    const paused = draw(shown('paused'), w, h).toText();
    for (const item of ['PAUSED', ...PAUSE_ITEMS]) expect(paused).toContain(item);
  });

  it('shows no card of its own under the host menu, and no prompt in a preview', () => {
    const [w, h] = VIEW_SIZES[1]!;
    expect(draw(shown('paused'), w, h).toText()).toContain('PAUSED');
    expect(draw(shown('paused'), w, h, 'full', { menuOpen: true }).toText()).not.toContain('PAUSED');
    expect(draw(shown('help, hold'), w, h, 'full', { menuOpen: true }).toText()).not.toContain('CONTROLS');
    const attract = draw(shown('attract'), 44, 18, 'full', { mode: 'attract' }).toText();
    expect(attract).toContain('CPU');
    expect(attract).not.toMatch(/P1|Enter|quit/);
  });

  it('the title card names the game at every preview size, on every tier', () => {
    for (const [w, h] of [
      [32, 11],
      [44, 18],
      [44, 24],
      [60, 28],
      [60, 36],
      [120, 40],
    ] as const) {
      for (const tier of Object.keys(TIERS) as (keyof typeof TIERS)[]) {
        const view = makeView(w, h, TIERS[tier]);
        drawBrawlTitleCard(view, drawCtx());
        const text = view.toText();
        // Where a pixel is a whole cell the picture is all background colours, and the name is text.
        if (tier === 'cells') expect(text, `${w}×${h} ${tier}`).toContain('BEAK BRAWL');
        else expect(text.replace(/\s/g, '').length, `${w}×${h} ${tier}`).toBeGreaterThan(w);
      }
    }
    expect(() => drawBrawlTitleCard(makeView(1, 1), drawCtx())).not.toThrow();
  });
});

describe('the HUD', () => {
  /** A fight screen with the fighters' numbers set by hand. */
  function hud(set: (s: BrawlState) => void, w = 91, h = 33, tier: keyof typeof TIERS = 'full'): string[] {
    const s = copyOf(shown('second pair'));
    set(s);
    return rows(draw(s, w, h, tier));
  }

  it('names both seats and fighters, the rounds won and the clock in whole seconds', () => {
    const lines = hud((s) => {
      s.fight.p[0].wins = 1;
      s.fight.timer = 37 * SIM_HZ + 1;
    });
    expect(lines[0]).toContain('P1 BRUNA ●○');
    expect(lines[0]).toContain('○○ CPU ZIP');
    expect(lines[0]!.slice(44, 47)).toBe('38 ');
    expect(hud((s) => void (s.fight.timer = 37 * SIM_HZ))[0]!.slice(44, 46)).toBe('37');
    expect(hud((s) => void (s.fight.timer = 0))[0]!.slice(44, 46)).toBe('00');
    // Without block glyphs the marks are plain characters.
    expect(hud((s) => void (s.fight.p[1].wins = 1), 91, 33, 'ascii')[0]).toContain('*. CPU ZIP');
  });

  it('health bars empty from the outside towards the clock, in proportion', () => {
    const fill = (line: string): [number, number] => {
      const mid = line.length >> 1;
      return [(line.slice(0, mid).match(/█/g) ?? []).length, (line.slice(mid).match(/█/g) ?? []).length];
    };
    const full = fill(hud(() => {})[1]!);
    const [a, b] = fill(
      hud((s) => {
        s.fight.p[0].hp = MAX_HEALTH;
        s.fight.p[1].hp = MAX_HEALTH / 2;
      })[1]!,
    );
    expect(a).toBeGreaterThan(35);
    expect(b).toBe(Math.round(a / 2));
    expect(full[0]).toBeLessThanOrEqual(a);
    // One point of health is still one cell; none is none.
    const [low, none] = fill(
      hud((s) => {
        s.fight.p[0].hp = 1;
        s.fight.p[1].hp = 0;
      })[1]!,
    );
    expect([low, none]).toEqual([1, 0]);
    // The left bar's last cell is next to the clock, the right bar's first.
    const line = hud((s) => {
      s.fight.p[0].hp = 200;
      s.fight.p[1].hp = 200;
    })[1]!;
    const mid = line.length >> 1;
    expect(line.slice(mid - 8, mid - 2)).toBe('██████');
    expect(line.slice(mid + 2, mid + 8)).toBe('██████');
    expect(line[2]).toBe('░');
  });

  it('the Bread Meter says what it can pay for; two rows of HUD show it as a count', () => {
    const label = (meter: number): string =>
      hud((s) => {
        s.fight.p[0].meter = meter;
        s.fight.p[1].meter = 0;
      })[2]!;
    expect(label(0)).toContain('BREAD');
    expect(label(METER_BAR)).toContain('EX');
    expect(label(METER_BAR * 2)).toContain('BURST');
    expect(label(METER_BAR * 3)).toContain('SUPER');
    const cells = (line: string): number => (line.slice(0, line.length >> 1).match(/█/g) ?? []).length;
    expect(cells(label(METER_BAR * 3))).toBe(24);
    expect(cells(label(METER_BAR))).toBe(8);
    expect(cells(label(0))).toBe(0);
    // 80 × 24: two rows.
    expect(hudRows(77, 23)).toBe(2);
    expect(hudRows(91, 33)).toBe(3);
    const small = hud((s) => void (s.fight.p[0].meter = METER_BAR * 2), 77, 23);
    expect(small[0]).toContain('BREAD 2');
    // A narrow view keeps the two labels apart.
    const narrow = hud(() => {}, 60, 28)[2]!;
    expect(narrow.match(/BREAD/g)).toHaveLength(2);
    expect(narrow).not.toContain('BREBREAD');
    // And drops what does not fit beside the clock, whole words at a time: the count, the seat, the name.
    expect(hud(() => {}, 60, 20)[0]).toMatch(/^ P1 BRUNA ○○ BREAD 0 +\d\d +BREAD 0 ○○ CPU ZIP $/);
    expect(hud(() => {}, 44, 18)[0]).toMatch(/^ P1 BRUNA ○○ +\d\d +○○ CPU ZIP $/);
    expect(hud(() => {}, 26, 11)[0]).toMatch(/^ BRUNA ○○ +\d\d +○○ ZIP $/);
    expect(hud(() => {}, 20, 11)[0]).toMatch(/^ ○○ +\d\d +○○ $/);
  });
});

describe('the HUD of a large window', () => {
  const at = (set: (s: BrawlState) => void, w = 117, h = 39, ctx: Partial<Parameters<typeof drawCtx>[0]> = {}, s = copyOf(shown('second pair'))): Surface => {
    set(s);
    return draw(s, w, h, 'full', ctx);
  };
  const bars = (view: Surface, y = 1): [number, number] => {
    const line = rows(view)[y]!;
    const mid = line.length >> 1;
    return [(line.slice(0, mid).match(/█/g) ?? []).length, (line.slice(mid).match(/█/g) ?? []).length];
  };

  it('is a picture: no words, two rows of bar a side, in proportion, emptying towards the clock', () => {
    for (const [w, h] of [[92, 34], [117, 39], [157, 47], [197, 59]] as const) {
      expect(hudRows(w, h)).toBe(7);
      const full = at((s) => void ((s.fight.p[0].hp = MAX_HEALTH), (s.fight.p[1].hp = MAX_HEALTH / 2)), w, h);
      expect(rows(full).slice(0, 6).join('')).not.toMatch(/[A-Za-z]{2}/);
      const [a, b] = bars(full);
      expect(a).toBe(barSpan(w, 0).w);
      expect(barSpan(w, 0).w).toBe(barSpan(w, 1).w);
      expect(b).toBe(Math.round(a / 2));
      expect(bars(full, 2)).toEqual([a, b]);
      const line = rows(full)[1]!;
      expect(line[barSpan(w, 1).x]).toBe('█');
      expect(line[w - 16]).toBe(' ');
      // One point of health is still one cell; none is none.
      expect(bars(at((s) => void ((s.fight.p[0].hp = 1), (s.fight.p[1].hp = 0)), w, h))).toEqual([1, 0]);
    }
  });

  it('what was just lost stays pale for a moment and then drains; reduced motion shows the end state', () => {
    for (const still of [false, true]) {
      const s = copyOf(shown('second pair'));
      s.fight.p[0].hp = MAX_HEALTH;
      at(() => {}, 117, 39, { timeMs: 1000, reducedMotion: still }, s);
      s.fight.p[0].hp = MAX_HEALTH / 2;
      const bar = barSpan(117, 0);
      const half = bar.x + (bar.w >> 1);
      // A bar that never held more: what an empty cell looks like.
      const empty = draw(copyOf(s), 117, 39).cellAt(bar.x, 1)!.bg;
      const pale = (timeMs: number): number => {
        const view = at(() => {}, 117, 39, { timeMs, reducedMotion: still }, s);
        let n = 0;
        for (let x = bar.x; x < half - 1; x++) if (view.cellAt(x, 1)!.bg !== empty) n++;
        return n;
      };
      const seen = [1016, 1300, 1420, 1600, 4000].map(pale);
      if (still) expect(seen).toEqual([0, 0, 0, 0, 0]);
      else {
        // The whole loss waits, then shrinks, then is gone.
        expect(seen[0]).toBe(half - 1 - bar.x);
        expect(seen[1]).toBe(seen[0]);
        expect(seen[3]).toBeLessThan(seen[0]!);
        expect(seen[3]).toBeGreaterThan(0);
        expect(seen[4]).toBe(0);
      }
    }
  });

  it('falls back to words without colour or half blocks', () => {
    for (const tier of ['cells', 'mono', 'ascii'] as const) expect(draw(copyOf(shown('second pair')), 117, 39, tier).toText()).toContain('P1 BRUNA');
  });
});

describe('the keys a fight starts with', () => {
  it('are shown while round one gets going, then go away', () => {
    const s = copyOf(shown('second pair'));
    for (const [w, h, tier] of [[157, 47, 'full'], [117, 39, 'full'], [77, 23, 'full'], [77, 23, 'ascii']] as const) {
      s.fight.round = 1;
      s.fight.frame = 30;
      for (const key of ['A D move', 'F light', 'G heavy', 'T brace']) expect(draw(copyOf(s), w, h, tier).toText()).toContain(key);
      s.fight.frame = 301;
      expect(draw(copyOf(s), w, h, tier).toText()).not.toContain('F light');
      s.fight.round = 2;
      s.fight.frame = 30;
      expect(draw(copyOf(s), w, h, tier).toText()).not.toContain('F light');
    }
  });
});

describe('the select screen', () => {
  it('keeps names, tiles and buttons apart at every size and step', () => {
    for (const [w, h] of [...VIEW_SIZES, [76, 22], [100, 30], [104, 34], [130, 40], [157, 47]] as const) {
      for (let row = 0; row < 4; row++) {
        const lay = selectLayout(w, h, row);
        const spots = [...lay.tiles, lay.back, ...lay.steps, lay.start];
        for (const a of spots) {
          expect(a.x >= 0 && a.y >= 0 && a.x + a.w <= w && a.y + a.h <= h, `${w}×${h} step ${row}: spot ${a.id} inside`).toBe(true);
          expect(a.y, 'under the floor line').toBeGreaterThan(lay.floorRow);
          for (const b of spots) if (a !== b) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${w}×${h} step ${row}: ${a.id} and ${b.id}`).toBe(true);
        }
      }
    }
  });

  it('shows the rival as a shape until it is chosen, and the stage that is chosen behind', () => {
    const s = copyOf(shown('select'));
    const colours = (row: number, stage = 1): Set<number> => {
      s.row = row;
      s.stage = stage;
      const view = draw(s, 157, 47, 'full', { reducedMotion: true });
      const out = new Set<number>();
      for (let y = 8; y < 26; y++) for (let x = 90; x < 150; x++) out.add(view.cellAt(x, y)!.fg);
      return out;
    };
    const dark = colours(Row.FIGHTER);
    const known = colours(Row.FOE);
    expect([...known].filter((v) => !dark.has(v)).length).toBeGreaterThan(3);
    expect(colours(Row.STAGE, 0)).not.toEqual(colours(Row.STAGE, 1));
  });

  it('moves, and holds still with reduced motion', () => {
    const s = copyOf(shown('select'));
    const at = (timeMs: number, reducedMotion: boolean, state = s): string => {
      const view = draw(state, 157, 47, 'full', { timeMs, reducedMotion });
      let out = '';
      for (let y = 0; y < 47; y++) for (let x = 0; x < 157; x++) out += `${view.cellAt(x, y)!.fg},${view.cellAt(x, y)!.bg};`;
      return out;
    };
    expect(at(0, false)).not.toBe(at(900, false));
    for (const name of ['menu', 'select', 'result'] as const) {
      const still = copyOf(shown(name));
      expect(at(0, true, still), name).toBe(at(4321, true, still));
      still.pick = (still.pick + 1) % 4;
      expect(at(4400, true, still), name).toBe(at(9000, true, still));
    }
  });
});

describe('nothing is told by colour alone', () => {
  it('without colour the fight is one-colour glyphs: fighter 1 solid, fighter 2 an outline, a mark over each', () => {
    const f = lab('quill', 'quill', { gap: 30 });
    const { art, cam } = paintScene(f, 77, 42, 1, { mono: true, bare: false, names: ['QUILL', 'QUILL 2'] });
    expect(new Set(art.data)).toEqual(new Set([ON, OFF]));
    const lit = (p: number): number => {
      const { x, y } = fighterSpot(f, p, cam, 77);
      let n = 0;
      for (let yy = y - 16; yy < y; yy++) for (let xx = x - 8; xx <= x + 8; xx++) if (art.data[yy * art.width + xx] === ON) n++;
      return n;
    };
    // The same duck twice: the outline has far fewer pixels lit.
    expect(lit(1)).toBeLessThan(lit(0) * 0.75);
    expect(lit(1)).toBeGreaterThan(30);
    // The marks: one bar over fighter 1, two over fighter 2.
    const bars = (p: number): number => {
      const { x, y } = fighterSpot(f, p, cam, 77);
      const row = y - (FIGHTERS[0]!.height + 7);
      let n = 0;
      for (let xx = x - 2; xx <= x + 2; xx++) if (art.data[row * art.width + xx] === ON) n++;
      return n;
    };
    expect([bars(0), bars(1)]).toEqual([1, 2]);
  });

  it('a mono view holds only spaces and block glyphs in its picture, or plain ASCII without blocks', () => {
    const state = shown('banner');
    // Between the two lines of words on top and the keys a fight starts with at the foot.
    const mono = rows(draw(state, 77, 23, 'mono')).slice(2, -1);
    expect(new Set(mono.join(''))).toEqual(new Set([' ', '▀', '▄', '█']));
    const ascii = rows(draw(state, 77, 23, 'ascii'));
    expect(new Set(ascii.slice(2, -1).join(''))).toEqual(new Set([' ', '"', 'm', '#']));
    expect(ascii.join('')).toMatch(/^[\x20-\x7e]*$/);
    // And every other screen is ASCII too on such a terminal.
    for (const { name, state: s } of gallery()) expect(rows(draw(s, 77, 23, 'ascii')).join(''), name).toMatch(/^[\x20-\x7e]*$/);
  });

  it('what is chosen is bold and marked, and inverse without colour', () => {
    const s = copyOf(shown('select'));
    s.row = Row.LEVEL;
    const lay = selectLayout(77, 23, Row.LEVEL);
    for (const tier of ['full', 'mono'] as const) {
      const view = draw(s, 77, 23, tier);
      const chosen = lay.tiles[s.level]!;
      const other = lay.tiles[(s.level + 1) % 3]!;
      const at = (x: number, y: number): number => view.cellAt(x, y)?.attrs ?? 0;
      expect(at(chosen.x + 1, chosen.y) & Attr.Bold).toBe(Attr.Bold);
      expect(at(other.x + 1, other.y) & Attr.Bold).toBe(0);
      expect(at(chosen.x + 1, chosen.y) & Attr.Inverse).toBe(tier === 'mono' ? Attr.Inverse : 0);
      // And in characters: the value in brackets, the others bare.
      const line = rows(view)[chosen.y]!;
      expect(line).toContain(`[${LEVEL_NAMES[s.level]!}]`);
      expect(line.match(/\[/g)).toHaveLength(1);
    }
    // What Enter presses has a mark in front of it, and the steps done are filled dots.
    expect(rows(draw(s, 77, 23))[lay.start.y]).toContain('>FIGHT!');
    expect(rows(draw(s, 77, 23))[lay.start.y]).toContain('●  ●  ●  ●');
    s.row = Row.FOE;
    expect(rows(draw(s, 77, 23))[lay.start.y]).toContain('●  ●  ○  ○');
    // The pause card and the result.
    const card = pauseLayout(77, 23);
    expect(rows(draw(shown('paused'), 77, 23))[card.items[0]!.y]).toContain('> Resume');
    const result = copyOf(shown('result'));
    result.fight.phaseT = MATCH_END_FRAMES + RESULT_LOCK_FRAMES;
    expect(draw(result, 77, 23).toText()).toContain('>Rematch');
  });

  it('nothing on the result is lit until it answers', () => {
    const s = copyOf(shown('result'));
    s.viewW[0] = 77;
    s.viewH[0] = 23;
    s.fight.phaseT = MATCH_END_FRAMES;
    s.hover[0] = Hot.REMATCH;
    let lit = 0;
    for (let i = 0; i < RESULT_LOCK_FRAMES + 5; i++) {
      const text = draw(s, 77, 23).toText();
      const probe = copyOf(s);
      stepWith(probe, cmd(Cmd.CONFIRM));
      const answers = probe.screen === Screen.FIGHT;
      expect(text.includes('>Rematch'), `frame ${i}`).toBe(answers);
      if (answers) lit++;
      stepWith(s);
    }
    expect(lit).toBeGreaterThan(0);
  });

  it('the pale end of a health bar is what this hit took, however many came before', () => {
    const s = copyOf(shown('intro'));
    s.fight.p[0].hp = MAX_HEALTH;
    const pale = (timeMs: number): number => {
      const view = makeView(157, 47);
      renderBrawl(s, view, drawCtx({ timeMs }));
      const bar = barSpan(157, 0);
      let n = 0;
      for (let x = bar.x; x < bar.x + bar.w; x++) if (view.cellAt(x, 1)!.glyph !== '█' && view.cellAt(x, 1)!.bg === rgb(0xf6, 0xe9, 0xd8)) n++;
      return n;
    };
    const cells = (barSpan(157, 0).w * 100) / MAX_HEALTH;
    expect(pale(0)).toBe(0);
    for (let hit = 1; hit <= 4; hit++) {
      const at = hit * 2000;
      expect(pale(at - 20), `before hit ${hit}`).toBe(0);
      s.fight.p[0].hp -= 100;
      expect(Math.abs(pale(at) - cells), `hit ${hit}`).toBeLessThanOrEqual(1);
      expect(Math.abs(pale(at + 360) - cells), `hit ${hit}`).toBeLessThanOrEqual(1);
      expect(pale(at + 1000), `after hit ${hit}`).toBe(0);
    }
    // Two in quick succession: what both took, until it drains.
    s.fight.p[0].hp -= 100;
    pale(20_000);
    s.fight.p[0].hp -= 100;
    expect(Math.abs(pale(20_200) - 2 * cells)).toBeLessThanOrEqual(1);
    expect(pale(21_200)).toBe(0);
  });

  it('the result: headline, numbers and buttons never meet, and the numbers sit between the two', () => {
    for (const [w, h] of [...VIEW_SIZES, [76, 22], [100, 30], [157, 47]] as const) {
      const lines = rows(draw(shown('result'), w, h));
      const lay = resultLayout(w, h);
      const statsY = lines.findIndex((l) => l.includes('Rounds'));
      expect(statsY, `${w}×${h}`).toBeGreaterThan(lay.headScale === 0 ? 1 : ((lay.headY + 7 * lay.headScale) >> 1));
      const last = lines.findIndex((l) => /Perfect( Braces)?/.test(l));
      expect(last, `${w}×${h}`).toBeGreaterThan(statsY);
      expect(last).toBeLessThan(lay.items[0]!.y - 1);
      // It leaves the two ducks uncovered: each takes up to ten cells to each side, lying down.
      const duck = Math.max(11 * lay.scale, Math.round(w * 0.18)) + 10 * lay.scale;
      expect((w - lay.statsW) >> 1, `${w}×${h}`).toBeGreaterThanOrEqual(duck - 3);
    }
  });

  it('with colour and no half blocks the picture is whole cells', () => {
    const view = draw(shown('banner'), 77, 23, 'cells');
    const picture = rows(view).slice(2).join('');
    expect(picture).not.toMatch(/[▀▄]/);
    // Still a picture: several background colours on the fighters' rows.
    const colours = new Set<number>();
    for (let x = 0; x < 77; x++) colours.add(view.cellAt(x, 17)!.bg);
    expect(colours.size).toBeGreaterThan(3);
    // The pixel font would be mush there: the words are text.
    expect(draw(shown('ko'), 77, 23, 'cells').toText()).toContain(' KO! ');
    expect(draw(shown('intro'), 77, 23, 'cells').toText()).toContain(' ROUND 1 ');
    expect(draw(shown('banner'), 77, 23, 'cells').toText()).toMatch(/ (COUNTER|PERFECT|ARMOR|BURST|TECH)! /);
    expect(draw(shown('combo'), 77, 23, 'cells').toText()).toMatch(/ \d HITS /);
    expect(draw(shown('ko'), 77, 23, 'full').toText()).not.toContain('KO!');
    expect(draw(shown('paused'), 77, 23, 'cells').toText()).not.toMatch(/(COUNTER|PERFECT|ARMOR|BURST|TECH)!/);
  });
});

describe('a fighter is never cut off', () => {
  /** How far each pose reaches from the feet, in sprite units. */
  const reach = new Map<string, { back: number; front: number; top: number }>();
  for (let who = 0; who < FIGHTERS.length; who++) {
    for (const pose of POSE_IDS) {
      const img = sprite(who, pose, 1, Variant.COLOR);
      let top = SPRITE_H;
      let left = SPRITE_W;
      let right = 0;
      for (let y = 0; y < img.height; y++) {
        for (let x = 0; x < img.width; x++) {
          if (img.data[y * img.width + x] === TRANSPARENT) continue;
          top = Math.min(top, y);
          left = Math.min(left, x);
          right = Math.max(right, x);
        }
      }
      reach.set(`${who}|${pose}`, { back: ORIGIN_X - left, front: right - ORIGIN_X + 1, top: SPRITE_H - top });
    }
  }

  it('no pose reaches further behind than the room the camera keeps, or out of its own sprite', () => {
    for (const [key, r] of reach) {
      expect(r.back, key).toBeLessThanOrEqual(MARGIN);
      expect(r.back, key).toBeLessThan(ORIGIN_X);
      expect(r.front, key).toBeLessThan(SPRITE_W - ORIGIN_X);
      expect(r.top, key).toBeLessThan(SPRITE_H);
      expect(r.top, key).toBeGreaterThan(4);
    }
  });

  it('through whole matches of every fighter, both drawn fighters stay inside the picture at every play size', () => {
    const sizes = [...VIEW_SIZES.slice(1), [152, 46], [160, 48]] as const;
    let frames = 0;
    let worst = '';
    for (let a = 0; a < FIGHTERS.length; a++) {
      for (let b = 0; b < FIGHTERS.length; b++) {
        if ((a + b) % 2 === 1 && a > b) continue;
        playMatch({ seed: 900 + a * 7 + b, stage: (a + b) & 1, fighters: [a, b], levels: [2, a === b ? 0 : 2] }, (f) => {
          frames++;
          for (const [w, h] of sizes) {
            const scale = scaleFor(w, h);
            const height = (h - hudRows(w, h)) * 2;
            const cam = cameraFor(f, w, height, scale);
            for (let p = 0; p < 2; p++) {
              const me = f.p[p]!;
              const r = reach.get(`${f.who[p]}|${poseOf(f, p)}`)!;
              const { x, y } = fighterSpot(f, p, cam, w);
              const left = x - (me.face < 0 ? r.front : r.back) * scale;
              const right = x + (me.face < 0 ? r.back : r.front) * scale;
              if (left < 0 || right > w || y - r.top * scale < 0 || y > height) worst = `${FIGHTERS[f.who[p]!]!.name} ${poseOf(f, p)} at ${w}×${h}: ${left}..${right} of ${w}, top ${y - r.top * scale}`;
            }
          }
        });
      }
    }
    expect(frames).toBeGreaterThan(20_000);
    expect(worst).toBe('');
  });

  it('at 80 × 24 the two are drawn at their true distance, as far apart as they get and in the corners', () => {
    const f = lab('bruna', 'mandy');
    place(f, WIDEST);
    const cam = cameraFor(f, 77, 42, 1);
    expect(cam.pinch).toBe(1);
    expect(fighterSpot(f, 1, cam, 77).x - fighterSpot(f, 0, cam, 77).x).toBe(WIDEST);
    // In a corner the camera stops just past the stage's end and the fighter walks to the picture's edge.
    const stage = STAGES[f.stage]!.width;
    place(f, 14, 16);
    const left = cameraFor(f, 77, 42, 1);
    expect(left.left).toBe(-OVERSCROLL);
    expect(fighterSpot(f, 0, left, 77).x).toBe(f.p[0].x / SUB + OVERSCROLL);
    place(f, 14, stage - 16);
    expect(cameraFor(f, 77, 42, 1).left).toBe(stage - 77 + OVERSCROLL);
    // A view wider than the stage shows all of it, centred, and never scrolls.
    place(f, 14, 16);
    expect(cameraFor(f, 197, 112, 1).left).toBe(Math.round((stage - 197) / 2));
    // In a view too narrow for both (a preview) they are pulled together, never cut off.
    place(f, WIDEST);
    const narrow = cameraFor(f, 44, 32, 1);
    expect(narrow.pinch).toBeLessThan(1);
    expect(fighterSpot(f, 0, narrow, 44).x).toBeGreaterThanOrEqual(MARGIN);
    expect(fighterSpot(f, 1, narrow, 44).x).toBeLessThanOrEqual(44 - MARGIN);
    place(f, 16);
    expect(cameraFor(f, 44, 32, 1).pinch).toBe(1);
  });

  it('in the play view of a 60 × 20 window every line is whole and every button is inside', () => {
    expect(brief('One thing: and more, and more.', 80)).toBe('One thing: and more, and more.');
    expect(brief('One thing: and more, and more.', 20)).toBe('One thing.');
    for (const [w, h] of [[56, 18], [57, 19]] as const) {
      for (const f of FIGHTERS) expect(brief(f.blurb, w - 2).length, f.name).toBeLessThanOrEqual(w - 2);
      for (const m of MODES) expect(brief(m.blurb, w - 2).length, m.title).toBeLessThanOrEqual(w - 2);
      for (const text of ['YOUR FIGHTER', 'YOUR RIVAL', 'BEAK BRAWL', 'LADDER CLEAR', 'YOU LOSE', 'MANDY WINS']) expect(textWidth(text, titleFace(text, w)), text).toBeLessThanOrEqual(w - 2);
      const spots = [...resultLayout(w, h).items, ...menuLayout(w, h).items, ...[0, 1, 2, 3].flatMap((row) => { const l = selectLayout(w, h, row); return [...l.tiles, l.back, l.start]; })];
      for (const r of spots) expect(r.x >= 0 && r.x + r.w <= w && r.y >= 0 && r.y < h, JSON.stringify(r)).toBe(true);
    }
  });

  it('twice the size from 152 × 46, with the tallest jump still under the HUD', () => {
    expect(scaleFor(151, 59)).toBe(1);
    expect(scaleFor(152, 45)).toBe(1);
    expect(scaleFor(152, 46)).toBe(2);
    expect(scaleFor(197, 59)).toBe(2);
    for (const [w, h] of [...VIEW_SIZES.slice(1), [152, 46]] as const) {
      const scale = scaleFor(w, h);
      const cam = cameraFor(lab(), w, (h - hudRows(w, h)) * 2, scale);
      // The ceiling (20) and the tallest pose in the air (17) fit above the floor line.
      expect(cam.floorY / scale, `${w}×${h}`).toBeGreaterThanOrEqual(20 * cam.lift + 17);
      // Only a window under 80 × 24 draws jumps lower than they are.
      expect(cam.lift, `${w}×${h}`).toBeCloseTo(h >= 23 ? 1 : h === 19 ? 0.75 : 0.65);
    }
  });
});

describe('sprites', () => {
  const lit = (who: number, pose: (typeof POSE_IDS)[number], variant: number): Uint8Array => {
    const img = sprite(who, pose, 1, variant);
    return Uint8Array.from(img.data, (v) => (v === TRANSPARENT || v === OFF ? 0 : 1));
  };
  const differ = (a: Uint8Array, b: Uint8Array): number => a.reduce((n, v, i) => n + (v !== b[i] ? 1 : 0), 0);

  it('is about 14 × 9 cells, feet on the bottom row', () => {
    for (let who = 0; who < FIGHTERS.length; who++) {
      const img = sprite(who, 'idle', 1, Variant.COLOR);
      let top = img.height;
      let left = img.width;
      let right = 0;
      let bottom = 0;
      for (let y = 0; y < img.height; y++) {
        for (let x = 0; x < img.width; x++) {
          if (img.data[y * img.width + x] === TRANSPARENT) continue;
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
          left = Math.min(left, x);
          right = Math.max(right, x);
        }
      }
      expect(bottom).toBe(SPRITE_H - 1);
      const cols = right - left + 1;
      const cellRows = (bottom - top + 1) / 2;
      expect(cols, FIGHTERS[who]!.name).toBeGreaterThanOrEqual(11);
      expect(cols, FIGHTERS[who]!.name).toBeLessThanOrEqual(17);
      expect(cellRows, FIGHTERS[who]!.name).toBeGreaterThanOrEqual(7);
      expect(cellRows, FIGHTERS[who]!.name).toBeLessThanOrEqual(9);
    }
  });

  it('the four fighters differ in outline and in colour', () => {
    for (let a = 0; a < FIGHTERS.length; a++) {
      for (let b = a + 1; b < FIGHTERS.length; b++) {
        expect(differ(lit(a, 'idle', Variant.SOLID), lit(b, 'idle', Variant.SOLID)), `${a} and ${b}`).toBeGreaterThan(24);
        const colours = (who: number): Set<number> => new Set(sprite(who, 'idle', 1, Variant.COLOR).data);
        const shared = [...colours(a)].filter((c) => c !== TRANSPARENT && colours(b).has(c));
        // At most the eye and the feet.
        expect(shared.length, `${a} and ${b}`).toBeLessThanOrEqual(2);
      }
    }
  });

  it('every state has its own pose: each differs from standing, and the attack poses from each other', () => {
    for (let who = 0; who < FIGHTERS.length; who++) {
      const idle = lit(who, 'idle', Variant.SOLID);
      for (const pose of POSE_IDS) {
        if (pose === 'idle') continue;
        // The quiet poses (a step, a stance, falling) differ a little; everything else a lot.
        const quiet = pose.startsWith('walk') || pose === 'stance' || pose === 'fall' || pose === 'jump' || pose === 'jabWind' || pose === 'breathe';
        // An eye, closed for a moment.
        if (pose === 'blink') continue;
        expect(differ(idle, lit(who, pose, Variant.SOLID)), `${FIGHTERS[who]!.name} ${pose}`).toBeGreaterThan(quiet ? 3 : 9);
      }
      for (const [a, b] of [
        ['jab', 'heavy'],
        ['guard', 'hit'],
        ['down', 'getup'],
        ['jump', 'airKick'],
        ['grab', 'thrown'],
        ['hit', 'airHit'],
        ['win', 'idle'],
        ['sweep', 'heavy'],
      ] as const) {
        expect(differ(lit(who, a, Variant.SOLID), lit(who, b, Variant.SOLID)), `${FIGHTERS[who]!.name} ${a} / ${b}`).toBeGreaterThan(9);
      }
    }
  });

  it('the second look keeps the outline and changes the colours; the outline variant is hollow', () => {
    for (let who = 0; who < FIGHTERS.length; who++) {
      expect(differ(lit(who, 'idle', Variant.COLOR), lit(who, 'idle', Variant.ALT))).toBe(0);
      const main = sprite(who, 'idle', 1, Variant.COLOR).data;
      const alt = sprite(who, 'idle', 1, Variant.ALT).data;
      expect(main.reduce((n, v, i) => n + (v !== alt[i] ? 1 : 0), 0)).toBeGreaterThan(40);
      const solid = lit(who, 'idle', Variant.SOLID).reduce((n, v) => n + v, 0);
      const hollow = lit(who, 'idle', Variant.OUTLINE).reduce((n, v) => n + v, 0);
      expect(hollow).toBeLessThan(solid * 0.75);
      expect(hollow).toBeGreaterThan(solid * 0.25);
    }
  });

  it('twice the size is the same drawing with four times the pixels, and sprites are cached', () => {
    const one = sprite(0, 'idle', 1, Variant.COLOR);
    const two = sprite(0, 'idle', 2, Variant.COLOR);
    expect([two.width, two.height]).toEqual([one.width * 2, one.height * 2]);
    const count = (img: { data: Uint32Array }): number => img.data.reduce((n, v) => n + (v !== TRANSPARENT ? 1 : 0), 0);
    expect(count(two) / count(one)).toBeGreaterThan(3.3);
    expect(count(two) / count(one)).toBeLessThan(4.7);
    expect(sprite(0, 'idle', 2, Variant.COLOR)).toBe(two);
  });
});

describe('what the fight shows', () => {
  const words = (state: BrawlState): string => {
    // The big words are pixels: read them from the picture as lit shapes in the top third.
    const { art, cam } = paintScene(state.fight, 117, 72, 1, { mono: true, bare: false, names: ['A', 'B'] });
    let n = 0;
    for (let y = 0; y < Math.floor(cam.floorY * 0.45); y++) for (let x = 0; x < art.width; x++) if (art.data[y * art.width + x] === ON) n++;
    return String(n);
  };

  it('round calls, KO and the winner are written big; with `bare` (a card is up) nothing is', () => {
    for (const name of ['intro', 'fight call', 'ko', 'match end', 'banner', 'combo']) {
      const f = shown(name).fight;
      const withWords = paintScene(f, 117, 72, 1, { mono: true, bare: false, names: ['QUILL', 'MANDY'] }).art.data.slice();
      const bare = paintScene(f, 117, 72, 1, { mono: true, bare: true, names: ['QUILL', 'MANDY'] }).art.data;
      const extra = withWords.reduce((n, v, i) => n + (v !== bare[i] ? 1 : 0), 0);
      expect(extra, name).toBeGreaterThan(name === 'combo' || name === 'banner' ? 20 : 60);
    }
    // In the open, mid-fight, with no banner: no words at all.
    const quiet = lab('quill', 'zip');
    const a = paintScene(quiet, 117, 72, 1, { mono: true, bare: false, names: ['QUILL', 'ZIP'] }).art.data.slice();
    const b = paintScene(quiet, 117, 72, 1, { mono: true, bare: true, names: ['QUILL', 'ZIP'] }).art.data;
    expect(a).toEqual(b);
    expect(Number(words(shown('ko')))).toBeGreaterThan(40);
  });

  it('a small word never runs into the round call: where the two would meet, the call is drawn alone', () => {
    // A counter hit that ends the round: COUNTER! on the hitter's side, KO! in the middle.
    const ko = copyOf(shown('ko')).fight;
    const quiet = copyOf(shown('ko')).fight;
    ko.banner = Banner.COUNTER;
    ko.bannerP = 0;
    ko.bannerT = 0;
    quiet.banner = Banner.NONE;
    const pixels = (f: typeof ko, w: number, h: number): Uint32Array => paintScene(f, w, h, 1, { mono: true, bare: false, names: ['QUILL', 'MANDY'] }).art.data.slice();
    const differ = (a: Uint32Array, b: Uint32Array): number => a.reduce((n, v, i) => n + (v !== b[i] ? 1 : 0), 0);
    // 80 × 24: the two would overlap, so the picture is the one with the call alone.
    expect(differ(pixels(ko, 77, 42), pixels(quiet, 77, 42))).toBe(0);
    // 120 × 40: there is room for both.
    expect(differ(pixels(ko, 117, 72), pixels(quiet, 117, 72))).toBeGreaterThan(20);
    // Once the call is gone the word is back, at any size.
    ko.phase = Phase.FIGHT;
    quiet.phase = Phase.FIGHT;
    expect(differ(pixels(ko, 77, 42), pixels(quiet, 77, 42))).toBeGreaterThan(20);
    // As text (colour, no half blocks) the two are on different rows at 80 × 24 and both are there.
    const s = copyOf(shown('ko'));
    s.fight.banner = Banner.COUNTER;
    s.fight.bannerP = 0;
    s.fight.bannerT = 0;
    const text = draw(s, 77, 23, 'cells').toText();
    expect(text).toContain(' COUNTER! ');
    expect(text).toContain(' KO! ');
  });

  it('without colour the words stand on a clear plate: no line of the backdrop runs through a letter', () => {
    const look = { mono: true, bare: false, names: ['QUILL', 'MANDY'] as [string, string] };
    for (const [w, h] of [[77, 42], [117, 72]] as const) {
      // The same moment on the dock and on the roof (whose bare tree crosses the sky).
      const dock = copyOf(shown('match end')).fight;
      const roof = copyOf(shown('match end')).fight;
      (dock as { stage: number }).stage = 0;
      (roof as { stage: number }).stage = 1;
      // The painter draws into one canvas per size: keep the first picture before painting the second.
      const first = paintScene(dock, w, h, 1, look);
      const a = { cam: first.cam, art: { data: first.art.data.slice() } };
      const b = paintScene(roof, w, h, 1, look);
      const text = wordsOf(dock, look.names).big;
      expect(text).toMatch(/ WINS$/);
      // As large as fits, like the painter.
      const big = wordWidth(text, 2) > w - 4 ? 1 : 2;
      const wide = wordWidth(text, big);
      const top = Math.max(1, Math.floor(Math.round(a.cam.floorY * 0.3) - (5 * big) / 2));
      const left = Math.round(w / 2 - wide / 2);
      let lit = 0;
      let unlike = 0;
      for (let y = top - 1; y < top + 5 * big + 1; y++) {
        for (let x = left - 2; x < left + wide + 2; x++) {
          if (a.art.data[y * w + x] === ON) lit++;
          if (a.art.data[y * w + x] !== b.art.data[y * w + x]) unlike++;
        }
      }
      expect(unlike, `${w}×${h}`).toBe(0);
      expect(lit, `${w}×${h}`).toBeGreaterThan(60);
      // Elsewhere the two stages are two pictures.
      expect(a.art.data).not.toEqual(b.art.data);
    }
  });

  it('the moments of the gallery are what they say', () => {
    expect(shown('intro').fight.phase).toBe(Phase.INTRO);
    expect(shown('ko').fight.phase).toBe(Phase.KO);
    expect(shown('match end').fight.phase).toBe(Phase.MATCH_END);
    expect(shown('mirror match').fight.who).toEqual([3, 3]);
    expect(shown('paused').paused).toBe(1);
  });

  it('a mirror match gives the second fighter its other colours', () => {
    const f = shown('mirror match').fight;
    const { art } = paintScene(f, 117, 72, 1, { mono: false, bare: true, names: ['MANDY', 'MANDY 2'] });
    const main = new Set(sprite(3, 'idle', 1, Variant.COLOR).data);
    const alt = new Set(sprite(3, 'idle', 1, Variant.ALT).data);
    const seen = new Set(art.data);
    const onlyAlt = [...alt].filter((c) => !main.has(c) && seen.has(c));
    const onlyMain = [...main].filter((c) => !alt.has(c) && seen.has(c));
    expect(onlyAlt.length).toBeGreaterThan(1);
    expect(onlyMain.length).toBeGreaterThan(1);
  });
});

describe('render cost', () => {
  it('paints a 200 × 60 fight in about a millisecond', () => {
    const state = shown('banner');
    const view = makeView(197, 59);
    const ctx = drawCtx();
    for (let i = 0; i < 30; i++) renderBrawl(state, view, ctx);
    const n = 80;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) renderBrawl(state, view, ctx);
    const ms = (performance.now() - t0) / n;
    // The budget is 1 ms on the reference machine at 160 × 48; a shared machine gets headroom.
    expect(ms).toBeLessThan(4 * TIME_SLACK);
  });
});
