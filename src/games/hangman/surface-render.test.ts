import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, PixelMode, Rect, RenderCtx, RootSurface } from '../../engine/contracts/index.js';
import { Attr, DEFAULT_COLOR, resolveRgb } from '../../engine/contracts/index.js';
import { DEMO_FRAME_BUDGET_MS, demoFps, runDemoHeadless } from '../../engine/game/demo.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BUILTIN_THEMES, tokensFor } from '../../tui/themes/index.js';
import { DEMO_SEEDS, HM_DEMO, HmDemoRun, openingGuesses } from './demo.js';
import { hangman } from './engine.js';
import { ALPHABET, MAX_WORD, SECRETS, secretIndex } from './lexicon.js';
import { HM_META } from './meta.js';
import { ACTION_CONFIRM, ACTION_HINT, ACTION_SHUFFLE, ACTION_SWAP, legend } from './module-keymap.js';
import { END_ANIM, MAX_BALLOONS, NEXT_DELAY, drainHm, initHm, redactHm, setterOf, stepHm, type HmGame, type HmInput } from './module-state.js';
import { ART, ART_16, ART_256, artFor, paletteFor } from './palette.js';
import { FONT, FONT_H, FONT_W } from './surface-font.js';
import { KEY_ROWS, OFFER_SLOTS, T_ACTION, T_NONE, T_OFFER, hmLayout, targetAt, tileFor } from './surface-layout.js';
import { seatNames, statusText, wordTiles } from './surface-render.js';
import { POP_ORDER, balloonUp, rigTop, sceneGeometry, textRig } from './surface-scene.js';
import { framesOver, TIME_SLACK } from '../../engine/testing/slack.js';

const SENTINEL = '¤';

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

const ctx = (mode: RenderCtx['mode'] = 'vs-ai', player = 0, more: Partial<RenderCtx> = {}): RenderCtx => ({ timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player, mode, ...more });

const act = (st: HmGame, player: number, input: HmInput): void => {
  stepHm(st, [{ player, input }]);
  drainHm(st);
};
const settle = (st: HmGame, steps: number): HmGame => {
  for (let i = 0; i < steps; i++) stepHm(st, []);
  drainHm(st);
  return st;
};
const guessAll = (st: HmGame, letters: string): HmGame => {
  for (const letter of letters) act(st, st.guesser, { kind: 'guess', letter });
  return st;
};
const wrongLetters = (word: string, n: number): string =>
  ALPHABET.filter((l) => !word.includes(l))
    .slice(0, n)
    .join('');

/** A round on a chosen secret (seat 1 sets it unless the options say otherwise). */
function roundOn(word: string, opts: Parameters<typeof initHm>[1] = { mode: 'vs-ai' }): HmGame {
  const st = initHm(3, opts);
  const index = secretIndex(word);
  if (!st.offers.includes(index)) st.offers[0] = index;
  act(st, setterOf(st), { kind: 'pick', index: st.offers.indexOf(index) });
  return st;
}

interface Shot {
  readonly name: string;
  readonly state: HmGame;
  readonly mode: RenderCtx['mode'];
  readonly player: number;
}

function shots(): Shot[] {
  const mid = settle(guessAll(roundOn('pebble'), 'ezq'), 70);
  const hinted = roundOn('pebble');
  guessAll(hinted, 'ez');
  act(hinted, 0, { kind: 'hint' });
  const hovering = settle(guessAll(roundOn('pebble'), 'ez'), 70);
  const lay = hmLayout(77, 23);
  act(hovering, 0, { kind: 'point', x: lay.keys[0]!.x + 1, y: lay.keys[0]!.y, w: 77, h: 23, press: false });
  const choosing = settle(initHm(5, { mode: 'vs-ai', options: { role: 'set' } }), 5);
  act(choosing, 0, { kind: 'move', dir: 'down' });
  return [
    { name: 'choosing a word (setter)', state: choosing, mode: 'vs-ai', player: 0 },
    { name: 'waiting for the word (guesser)', state: settle(initHm(5, { mode: 'vs-ai' }), 5), mode: 'vs-ai', player: 0 },
    { name: 'mid-round', state: mid, mode: 'vs-ai', player: 0 },
    { name: 'a balloon popping', state: settle(guessAll(roundOn('pebble'), 'ez'), 2), mode: 'vs-ai', player: 0 },
    { name: 'a letter just found', state: settle(guessAll(roundOn('pebble'), 'e'), 1), mode: 'vs-ai', player: 0 },
    { name: 'the hint taken', state: settle(hinted, 3), mode: 'vs-ai', player: 0 },
    { name: 'the pointer on a key', state: hovering, mode: 'vs-ai', player: 0 },
    { name: 'the setter watching', state: settle(guessAll(roundOn('pebble'), 'ez'), 70), mode: 'vs-ai', player: 1 },
    { name: 'a long word', state: settle(guessAll(roundOn('polymorphism'), 'oeza'), 70), mode: 'vs-ai', player: 0 },
    { name: 'solved, lifting off', state: settle(guessAll(roundOn('pebble'), 'zpebl'), 9), mode: 'vs-ai', player: 0 },
    { name: 'solved', state: settle(guessAll(roundOn('pebble'), 'zpebl'), 90), mode: 'vs-ai', player: 0 },
    { name: 'the splash', state: settle(guessAll(roundOn('pebble'), wrongLetters('pebble', MAX_BALLOONS)), 9), mode: 'vs-ai', player: 0 },
    { name: 'sunk', state: settle(guessAll(roundOn('pebble'), wrongLetters('pebble', MAX_BALLOONS)), 90), mode: 'vs-ai', player: 0 },
    { name: 'sunk, seen by the setter', state: settle(guessAll(roundOn('pebble'), wrongLetters('pebble', MAX_BALLOONS)), 90), mode: 'vs-ai', player: 1 },
    { name: 'attract, mid-round', state: settle(guessAll(roundOn('pebble', { mode: 'attract' }), 'ezq'), 20), mode: 'attract', player: 0 },
    { name: 'attract, choosing', state: settle(initHm(5, { mode: 'attract' }), 5), mode: 'attract', player: 0 },
  ];
}

/** The three sizes the brief names, the game areas `sudocade play` gives them, the minimum, and odd ones. */
const SIZES: readonly (readonly [number, number])[] = [
  [80, 24],
  [120, 40],
  [200, 60],
  [77, 23],
  [117, 39],
  [197, 59],
  [40, 14],
  [44, 18],
  [60, 28],
  [56, 18],
  [70, 8],
  [39, 12],
  [133, 29],
  [94, 23],
  [157, 49],
  [300, 80],
  [30, 12],
  [16, 8],
  [10, 4],
  [3, 2],
  [1, 1],
];

const playable = (w: number, h: number): boolean => w >= HM_META.minCols! && h >= HM_META.minRows!;
const inside = (r: Rect, w: number, h: number): boolean => r.x >= 0 && r.y >= 0 && r.x + r.width <= w && r.y + r.height <= h;
const overlap = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

function draw(shot: Pick<Shot, 'state' | 'mode' | 'player'>, w: number, h: number, tier: GlyphTier = 1, depth: ColorDepth = 'truecolor', more: Partial<RenderCtx> = {}): RootSurface {
  const s = surface(w, h, tier, depth);
  hangman.render(shot.state, s, ctx(shot.mode, shot.player, more));
  return s;
}

/** Every cell's glyph, colours and attributes: two frames are the same frame when these are equal. */
function cells(s: RootSurface): string {
  const out: string[] = [];
  for (let y = 0; y < s.height; y++) for (let x = 0; x < s.width; x++) {
    const c = s.cellAt(x, y)!;
    out.push(`${c.glyph}|${c.fg}|${c.bg}|${c.attrs}`);
  }
  return out.join('\n');
}

describe('hangman layout', () => {
  it('keeps every part inside the view and apart from the others, at every playable size', () => {
    for (const [w, h] of SIZES) {
      const lay = hmLayout(w, h);
      const at = `${w}x${h}`;
      expect(inside(lay.scene, w, h), at).toBe(true);
      if (!playable(w, h)) continue;
      expect(lay.kind, at).not.toBe('mini');
      expect(lay.scene.width, at).toBeGreaterThanOrEqual(16);
      expect(lay.scene.height, at).toBeGreaterThanOrEqual(5);
      for (const r of [lay.main, lay.word, lay.board, ...lay.keys, ...lay.offers, ...lay.actions]) expect(inside(r, w, h), at).toBe(true);
      expect(overlap(lay.scene, lay.main), at).toBe(false);
      // Top to bottom: score, clue, word, message, keyboard, buttons.
      const rows = [lay.header ?? -1, lay.clue!, lay.word.y, lay.word.y + lay.word.height - 1, lay.info!, lay.board.y, lay.board.y + lay.board.height - 1, lay.actions[0].y];
      for (let i = 1; i < rows.length; i++) expect(rows[i]!, `${at} row ${i}`).toBeGreaterThanOrEqual(rows[i - 1]!);
      expect(lay.clue!).toBeLessThan(lay.word.y);
      expect(lay.info!).toBeLessThan(lay.board.y);
      if (lay.header !== undefined) expect(lay.header, at).toBeLessThan(lay.main.y);
      // Beside the play column the picture runs from top to bottom.
      if (lay.kind === 'side') expect([lay.scene.y, lay.scene.height], at).toEqual([0, h]);
    }
  });

  it('gives all 26 letters a key in three staggered rows, and maps every cell of a key back to its letter', () => {
    for (const [w, h] of SIZES) {
      if (!playable(w, h)) continue;
      const lay = hmLayout(w, h);
      const at = `${w}x${h}`;
      for (let i = 0; i < 26; i++) {
        const r = lay.keys[i]!;
        expect(r.width, at).toBeGreaterThanOrEqual(3);
        expect(r.height, at).toBeGreaterThanOrEqual(1);
        for (let j = i + 1; j < 26; j++) expect(overlap(r, lay.keys[j]!), `${at} ${i}/${j}`).toBe(false);
        for (let y = r.y; y < r.y + r.height; y++) for (let x = r.x; x < r.x + r.width; x++) expect(targetAt(lay, 'keys', x, y), `${at} key ${i}`).toBe(i);
        // The same cell is no letter while the offers are up, and nothing while the board is empty.
        expect(targetAt(lay, 'offers', r.x, r.y)).not.toBe(i);
        expect(targetAt(lay, 'none', r.x, r.y)).toBe(T_NONE);
      }
      KEY_ROWS.forEach((row, k) => {
        const ys = new Set([...row].map((l) => lay.keys[l.charCodeAt(0) - 97]!.y));
        expect(ys.size, `${at} row ${k}`).toBe(1);
        const xs = [...row].map((l) => lay.keys[l.charCodeAt(0) - 97]!.x);
        for (let i = 1; i < xs.length; i++) expect(xs[i]! - xs[i - 1]!).toBe(lay.keyW + lay.gapX);
      });
      for (let i = 0; i < OFFER_SLOTS; i++) {
        const r = lay.offers[i]!;
        expect(r.width, at).toBeGreaterThanOrEqual(19);
        for (let j = i + 1; j < OFFER_SLOTS; j++) expect(overlap(r, lay.offers[j]!)).toBe(false);
        for (const [x, y] of [[r.x, r.y], [r.x + r.width - 1, r.y + r.height - 1]] as const) expect(targetAt(lay, 'offers', x, y), `${at} offer ${i}`).toBe(T_OFFER + i);
      }
      for (const slot of [0, 1]) {
        const r = lay.actions[slot]!;
        expect(r.width, at).toBeGreaterThanOrEqual(19);
        for (const panel of ['keys', 'offers', 'none'] as const) expect(targetAt(lay, panel, r.x + 1, r.y), `${at} action ${slot}`).toBe(T_ACTION + slot);
      }
      expect(overlap(lay.actions[0], lay.actions[1])).toBe(false);
      expect(targetAt(lay, 'keys', lay.scene.x, lay.scene.y)).toBe(T_NONE);
      expect(targetAt(lay, 'keys', -1, -1)).toBe(T_NONE);
    }
  });

  it('uses the room it gets: small keys at 80×24, keycaps at 120×40, big keys and the pixel alphabet at 200×60', () => {
    for (const [small, mid, big] of [
      [hmLayout(80, 24), hmLayout(120, 40), hmLayout(200, 60)],
      [hmLayout(77, 23), hmLayout(117, 39), hmLayout(197, 59)],
    ] as const) {
      expect(small.kind).toBe('side');
      expect([small.keyW, small.keyH]).toEqual([3, 1]);
      expect([mid.keyW, mid.keyH]).toEqual([5, 3]);
      expect([big.keyW, big.keyH]).toEqual([7, 3]);
      expect(tileFor(small, 6, true)).toEqual({ w: 3, h: 2, gap: 1 });
      expect(tileFor(mid, 6, true)).toEqual({ w: 5, h: 3, gap: 1 });
      expect(tileFor(big, 6, true)).toEqual({ w: 7, h: 5, gap: 2 });
      // Without pixels the big tile is not on offer.
      expect(tileFor(big, 6, false)).toEqual({ w: 5, h: 3, gap: 1 });
      expect(mid.scene.width).toBeGreaterThan(small.scene.width);
      expect(big.scene.width).toBeGreaterThan(mid.scene.width);
    }
    expect(hmLayout(44, 18).kind).toBe('stack');
    expect(hmLayout(40, 14).kind).toBe('stack');
    expect(hmLayout(30, 12).kind).toBe('mini');
    expect(hmLayout(80, 24)).toBe(hmLayout(80, 24));
  });

  it('fits the longest word into the word area at every playable size', () => {
    for (const [w, h] of SIZES) {
      if (!playable(w, h)) continue;
      const lay = hmLayout(w, h);
      for (let n = 4; n <= MAX_WORD; n++) {
        for (const big of [true, false]) {
          const t = tileFor(lay, n, big);
          expect(n * t.w + (n - 1) * t.gap, `${w}x${h} ${n} letters`).toBeLessThanOrEqual(lay.word.width);
          expect(t.h).toBeLessThanOrEqual(lay.word.height);
        }
      }
    }
  });
});

describe('hangman renderer', () => {
  for (const shot of shots()) {
    for (const tier of [0, 1] as const) {
      for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
        it(`draws ${shot.name} at every size (G${tier}, ${depth}) without gaps or broken cells`, () => {
          for (const [w, h] of SIZES) {
            const s = surface(w, h, tier, depth);
            s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
            hangman.render(shot.state, s, ctx(shot.mode, shot.player));
            expect(s.toText().includes(SENTINEL), `${shot.name} ${w}x${h}`).toBe(false);
            expect(checkSurfaceInvariants(s.storage)).toEqual([]);
            if (tier === 0) expect(s.toText()).toMatch(/^[\x20-\x7e\n]*$/);
            if (depth === 'mono') {
              // No colour means none: every cell keeps the terminal's own colours.
              for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
                const c = s.cellAt(x, y)!;
                if (c.fg !== DEFAULT_COLOR || c.bg !== DEFAULT_COLOR) throw new Error(`${shot.name} ${w}x${h}: a colour at ${x},${y}`);
              }
            }
          }
        });
      }
    }
  }

  it('draws each key where a click on it lands, on every kind of terminal', () => {
    const shot = shots()[2]!;
    for (const [w, h] of SIZES) {
      if (!playable(w, h)) continue;
      const lay = hmLayout(w, h);
      for (const tier of [0, 1] as const) {
        for (const depth of ['truecolor', '16', 'mono'] as const) {
          const s = draw(shot, w, h, tier, depth);
          for (const letter of ALPHABET) {
            if (shot.state.wrong.includes(letter) && depth === 'mono') continue;
            const r = lay.keys[letter.charCodeAt(0) - 97]!;
            const found: string[] = [];
            for (let y = r.y; y < r.y + r.height; y++) for (let x = r.x; x < r.x + r.width; x++) found.push(s.cellAt(x, y)!.glyph);
            expect(found.includes(letter.toUpperCase()), `${letter} at ${w}x${h} G${tier} ${depth}`).toBe(true);
          }
        }
      }
    }
  });

  it('draws only cube or ANSI colours in the picture below truecolor (nothing for the quantizer to smear)', () => {
    expect(artFor('truecolor')).toBe(ART);
    expect(artFor('256')).toBe(ART_256);
    expect(artFor('16')).toBe(ART_16);
    for (const [depth, art] of [['256', ART_256], ['16', ART_16]] as const) {
      const pal = paletteFor(TEST_THEME, depth);
      const allowed = new Set<number>([...Object.values(art).filter((v): v is number => typeof v === 'number'), ...art.balloons, pal.duck, pal.beak]);
      for (const shot of shots().filter((s) => ['mid-round', 'a balloon popping', 'the splash', 'solved'].includes(s.name))) {
        const s = draw(shot, 117, 39, 1, depth);
        const r = hmLayout(117, 39).scene;
        for (let y = r.y; y < r.y + r.height; y++) for (let x = r.x; x < r.x + r.width; x++) {
          // Pixels: a space shows only its background, a full block only its foreground.
          const cell = s.cellAt(x, y)!;
          if (cell.glyph !== ' ') expect(allowed.has(cell.fg), `${shot.name} ${depth} fg at ${x},${y}`).toBe(true);
          if (cell.glyph !== '█') expect(allowed.has(cell.bg), `${shot.name} ${depth} bg at ${x},${y}`).toBe(true);
        }
      }
    }
  });

  it('shows one balloon for every one that is left, in the picture and on the balloons line', () => {
    for (let lost = 0; lost <= MAX_BALLOONS; lost++) {
      const st = settle(guessAll(roundOn('pebble'), wrongLetters('pebble', lost)), 90);
      // Pixels: each balloon has its own colour.
      const s = draw({ state: st, mode: 'vs-ai', player: 0 }, 117, 39);
      const r = hmLayout(117, 39).scene;
      const seen = new Set<number>();
      for (let py = r.y * 2; py < (r.y + r.height) * 2; py++) for (let px = r.x; px < r.x + r.width; px++) seen.add(s.pixelAt(px, py));
      for (let slot = 0; slot < MAX_BALLOONS; slot++) expect(seen.has(ART.balloons[slot]!), `lost ${lost} slot ${slot}`).toBe(balloonUp(slot, lost));
      // Text: one mark each, in the picture and on the line.
      for (const [w, h, mark] of [[77, 23, /\(_\)/g], [44, 18, /O/g]] as const) {
        const text = draw({ state: st, mode: 'vs-ai', player: 0 }, w, h, 0, 'mono');
        const lay = hmLayout(w, h);
        const picture = text.view(lay.scene).toText();
        expect((picture.match(mark) ?? []).length, `lost ${lost} at ${w}x${h}`).toBe(MAX_BALLOONS - lost);
        // The line under the word: how to guess before the first letter, how it ended after the last balloon.
        const line = lost === 0 ? 'Type a letter' : lost === MAX_BALLOONS ? 'Splash!' : undefined;
        if (line !== undefined) expect(text.rowText(lay.info!)).toContain(line);
        else expect(text.rowText(lay.info!)).toContain(`Balloons ${'O'.repeat(MAX_BALLOONS - lost)}${'.'.repeat(lost)}`);
      }
      if (lost > 0 && lost < MAX_BALLOONS) expect(draw({ state: st, mode: 'vs-ai', player: 0 }, 77, 23).rowText(hmLayout(77, 23).info!)).toContain(`${'●'.repeat(MAX_BALLOONS - lost)}${'○'.repeat(lost)}`);
    }
    expect([...POP_ORDER].sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('lowers the basket with every lost balloon until it sits in the water', () => {
    for (const [pw, ph] of [[29, 38], [53, 70], [104, 110], [30, 22], [40, 12]] as const) {
      const g = sceneGeometry(pw, ph);
      for (let lost = 1; lost <= MAX_BALLOONS; lost++) expect(rigTop(g, lost), `${pw}x${ph} lost ${lost}`).toBeGreaterThanOrEqual(rigTop(g, lost - 1));
      expect(rigTop(g, MAX_BALLOONS)).toBeGreaterThan(rigTop(g, 0));
      // Up: the basket's bottom is above the water. Down: its rim is above the water, its bottom under it.
      expect(rigTop(g, 0) + g.rimDrop + g.basketH).toBeLessThanOrEqual(g.waterY);
      expect(rigTop(g, MAX_BALLOONS) + g.rimDrop).toBeLessThan(g.waterY);
      expect(rigTop(g, MAX_BALLOONS) + g.rimDrop + g.basketH).toBeGreaterThan(g.waterY);
    }
    for (const [w, h] of [[29, 19], [53, 35], [40, 6], [20, 9]] as const) {
      for (let lost = 1; lost <= MAX_BALLOONS; lost++) expect(textRig(w, h, lost, false).top).toBeGreaterThanOrEqual(textRig(w, h, lost - 1, false).top);
      expect(textRig(w, h, MAX_BALLOONS, false).top).toBeGreaterThan(textRig(w, h, MAX_BALLOONS - 1, false).top);
      expect(textRig(w, h, 3, true).top).toBeLessThanOrEqual(textRig(w, h, 0, false).top);
    }
    // The landed basket is drawn on the water, the duckling's head above it.
    const sunk = draw(shots().find((s) => s.name === 'sunk')!, 77, 23, 0, 'mono');
    const lay = hmLayout(77, 23);
    const picture = sunk.view(lay.scene).toText().split('\n');
    const waterRow = picture.findIndex((row) => row.includes('~'));
    expect(picture[waterRow]).toMatch(/~\\___\/~/);
    expect(picture[waterRow - 2]).toContain('(o>');
    expect(sunk.view(lay.scene).toText()).not.toMatch(/\(_\)/);
  });

  it('says what a key is by its shape without colour: [Q] untried, reverse video found, a dot for a miss', () => {
    const shot = shots()[2]!;
    for (const tier of [0, 1] as const) {
      const s = draw(shot, 77, 23, tier, 'mono');
      const lay = hmLayout(77, 23);
      const keyText = (letter: string): string => {
        const r = lay.keys[letter.charCodeAt(0) - 97]!;
        return s.rowText(r.y).slice(r.x, r.x + r.width);
      };
      expect(keyText('w')).toBe('[W]');
      expect(keyText('e')).toBe(' E ');
      expect(keyText('z')).toBe(' . ');
      const e = lay.keys[4]!;
      expect(s.cellAt(e.x + 1, e.y)!.attrs & Attr.Inverse).toBe(Attr.Inverse);
      const w = lay.keys[22]!;
      expect(s.cellAt(w.x + 1, w.y)!.attrs & Attr.Inverse).toBe(0);
      // The word: found letters in capitals over a rule, blanks as the rule alone.
      const wordRow = (y: number): string => s.rowText(y).slice(lay.word.x, lay.word.x + lay.word.width);
      expect(wordRow(lay.word.y).trim().split(/\s+/)).toEqual(['E', 'E']);
      expect(wordRow(lay.word.y + 1).trim().split(/\s+/).length).toBe(6);
    }
    const hover = draw(shots().find((x) => x.name === 'the pointer on a key')!, 77, 23, 0, 'mono');
    const a = hmLayout(77, 23).keys[0]!;
    expect(hover.rowText(a.y).slice(a.x, a.x + 3)).toBe('>A<');
  });

  it('lights the key under the pointer only while a press on it would count', () => {
    const lay = hmLayout(77, 23);
    const pal = paletteFor(TEST_THEME, 'truecolor');
    const st = settle(guessAll(roundOn('pebble'), 'ez'), 70);
    const a = lay.keys[0]!;
    act(st, 0, { kind: 'point', x: a.x + 1, y: a.y, w: 77, h: 23, press: false });
    const shot = { state: st, mode: 'vs-ai' as const, player: 0 };
    expect(draw(shot, 77, 23).cellAt(a.x + 1, a.y)!.bg).toBe(pal.hover);
    // The other seat's pointer is not this seat's.
    expect(draw({ ...shot, player: 1 }, 77, 23).cellAt(a.x + 1, a.y)!.bg).toBe(pal.key);
    // Tried, with the pointer still resting on it: a plain missed key again.
    act(st, 0, { kind: 'guess', letter: 'a' });
    settle(st, 70);
    expect(st.hover[0]).toBe(0);
    expect(draw(shot, 77, 23).cellAt(a.x + 1, a.y)!.bg).toBe(pal.base);
    // The hint button lights too.
    const h = lay.actions[0];
    act(st, 0, { kind: 'point', x: h.x + 2, y: h.y, w: 77, h: 23, press: false });
    expect(draw(shot, 77, 23).cellAt(h.x + Math.floor(h.width / 2), h.y)!.bg).toBe(pal.hover);
  });

  it('draws a button only where it works: hint, new words, next round, swap', () => {
    const row = (shot: Pick<Shot, 'state' | 'mode' | 'player'>, w = 117, h = 39): string => {
      const lay = hmLayout(w, h);
      return draw(shot, w, h, 0, 'mono').rowText(lay.actions[0].y + Math.floor(lay.actions[0].height / 2));
    };
    const fresh = roundOn('pebble');
    expect(row({ state: fresh, mode: 'vs-ai', player: 0 })).toContain(`[${legend(ACTION_HINT)}] Hint (costs a balloon)`);
    expect(row({ state: fresh, mode: 'vs-ai', player: 0 })).toContain(`[${legend(ACTION_SWAP)}] Swap roles`);
    // The setter has no hint; after a guess nobody swaps; after the hint there is none.
    expect(row({ state: fresh, mode: 'vs-ai', player: 1 })).not.toContain('Hint');
    const played = guessAll(roundOn('pebble'), 'e');
    expect(row({ state: played, mode: 'vs-ai', player: 0 })).not.toContain('Swap');
    act(played, 0, { kind: 'hint' });
    expect(row({ state: played, mode: 'vs-ai', player: 0 }).trim()).toBe('');
    const choosing = initHm(5, { mode: 'vs-ai', options: { role: 'set' } });
    expect(row({ state: choosing, mode: 'vs-ai', player: 0 })).toContain(`[${legend(ACTION_SHUFFLE)}] New words (3 left)`);
    expect(row({ state: choosing, mode: 'vs-ai', player: 1 })).not.toContain('New words');
    for (let i = 0; i < 3; i++) act(choosing, 0, { kind: 'shuffle' });
    expect(row({ state: choosing, mode: 'vs-ai', player: 0 })).not.toContain('New words');
    const over = guessAll(roundOn('pebble'), 'pebl');
    expect(row({ state: over, mode: 'vs-ai', player: 0 }).trim()).toBe('');
    settle(over, NEXT_DELAY);
    expect(row({ state: over, mode: 'vs-ai', player: 0 })).toContain(`[${legend(ACTION_CONFIRM)}] Next round`);
    expect(row({ state: over, mode: 'vs-ai', player: 0 })).toContain('Swap roles');
    // Previews have no buttons, and small views shorten the labels instead of cutting them.
    expect(row({ state: over, mode: 'attract', player: 0 }).trim()).toBe('');
    expect(row({ state: fresh, mode: 'vs-ai', player: 0 }, 77, 23)).toMatch(/\[\?\] Hint +\[Tab\] Swap roles/);
    expect(row({ state: choosing, mode: 'vs-ai', player: 0 }, 77, 23)).not.toContain('New words (');
  });

  it('names the seats and the points, and tells each role what to do', () => {
    expect(seatNames('vs-ai', 0)).toEqual(['You', 'Bot']);
    expect(seatNames('vs-ai', 1)).toEqual(['Bot', 'You']);
    expect(seatNames('lan', 0)).toEqual(['You', 'Rival']);
    expect(seatNames('attract', 0)).toEqual(['', '']);
    expect(seatNames('vs-ai', 0, [{ kind: 'local', name: 'You' }, { kind: 'provider', name: 'Claude', provider: 'claude' }])).toEqual(['You', 'Claude']);
    const text = (name: string, w = 117, h = 39, more: Partial<RenderCtx> = {}): string => {
      const shot = shots().find((s) => s.name === name)!;
      return draw(shot, w, h, 0, 'mono', more).toText();
    };
    const mid = text('mid-round');
    expect(mid).toMatch(/You {2}0 +0 {2}Bot/);
    expect(mid).toContain('Nature - 6 letters');
    expect(mid).toContain('Wrong: Z Q');
    expect(text('mid-round', 117, 39, { seats: [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Ada', level: 'hard' }] })).toMatch(/You {2}0 +0 {2}Ada/);
    expect(text('the setter watching')).toContain('Bot is guessing');
    expect(text('waiting for the word (guesser)')).toContain('You guess this round');
    expect(text('waiting for the word (guesser)')).toContain('Bot is choosing a word');
    const choosing = text('choosing a word (setter)');
    expect(choosing.match(/Pick a word for Bot to guess/g)).toHaveLength(1);
    expect(choosing).toMatch(/> ?3\) [A-Z]+/);
    expect(text('solved')).toContain('Solved! +100');
    expect(text('sunk')).toContain('Splash! +60 for Bot');
    expect(text('sunk, seen by the setter')).toContain('Bot ran out of balloons: +60 for you');
    expect(text('sunk')).toMatch(/You {2}0 +60 {2}Bot/);
    // Narrow views say it shorter, and show the points between rounds when there is no header.
    expect(text('waiting for the word (guesser)', 40, 14)).toContain('You 0 - Bot 0');
    // Previews prompt nobody.
    const attract = text('attract, mid-round', 77, 23);
    expect(attract).not.toMatch(/Your|Enter|Tab|You /);
    // How to guess stands under the word until the first letter, and not behind the host's pause menu.
    const lay = hmLayout(117, 39);
    const fresh: Shot = { ...shots()[0]!, state: roundOn('pebble'), mode: 'vs-ai', player: 0 };
    const line = (more: Partial<RenderCtx>, state = fresh.state): string => draw({ ...fresh, state }, 117, 39, 0, 'mono', more).rowText(lay.info!);
    expect(line({})).toContain('Type a letter, or click a key');
    expect(line({ menuOpen: true })).toContain('Balloons OOOOOOO');
    expect(line({}, settle(guessAll(roundOn('pebble'), 'e'), 90))).toContain('Balloons OOOOOOO');
  });

  it('explains why a key did nothing, to the seat that pressed it', () => {
    const names = ['You', 'Bot'] as const;
    const st = guessAll(roundOn('pebble'), 'ez');
    act(st, 0, { kind: 'guess', letter: 'z' });
    expect(statusText(st, names, 0, false, 80).text).toBe('Z was tried already');
    expect(statusText(st, ['Bot', 'You'], 1, false, 80).text).toContain('is guessing');
    act(st, 0, { kind: 'swap' });
    expect(statusText(st, names, 0, false, 80).text).toBe('Roles swap between rounds, or before the first guess');
    expect(statusText(st, names, 0, false, 30).text).toBe('Swap roles between rounds');
    act(st, 0, { kind: 'hint' });
    expect(statusText(st, names, 0, false, 80).text).toMatch(/^Hint: [PBL], for a balloon$/);
    act(st, 0, { kind: 'hint' });
    expect(statusText(st, names, 0, false, 80).text).toBe('One hint a round');
    // Notes fade, and the line is the balloons' again.
    settle(st, 70);
    expect(statusText(st, names, 0, false, 80).text).toBe('');
  });

  it('shakes the word after a miss and lets it hop when it is solved, but not with reduced motion', () => {
    const word = (state: HmGame, reducedMotion: boolean) => cells(draw({ state, mode: 'vs-ai', player: 0 }, 197, 59, 1, 'truecolor', { reducedMotion }).view(hmLayout(197, 59).word) as RootSurface);
    const missed = guessAll(roundOn('pebble'), 'ez');
    const calm = settle(structuredClone(missed), 90);
    expect(word(missed, false)).not.toBe(word(calm, false));
    expect(word(missed, true)).toBe(word(calm, true));
    const solved = settle(guessAll(roundOn('pebble'), 'pebl'), 5);
    const after = settle(structuredClone(solved), 90);
    expect(word(solved, false)).not.toBe(word(after, false));
    expect(word(solved, true)).toBe(word(after, true));
  });

  it('draws the guesser’s frame from public facts alone: the same frame without the secret, and for any secret behind the same facts', () => {
    const cases: [string, HmGame][] = [
      ['choosing', settle(initHm(5, { mode: 'vs-ai' }), 5)],
      ['mid-round', settle(guessAll(roundOn('burger'), 'ezq'), 70)],
      ['a letter just found', settle(guessAll(roundOn('burger'), 'e'), 1)],
      ['sunk', settle(guessAll(roundOn('burger'), wrongLetters('burger', MAX_BALLOONS)), 90)],
    ];
    for (const [name, st] of cases) {
      for (const [w, h, tier, depth] of [[117, 39, 1, 'truecolor'], [197, 59, 1, 'truecolor'], [77, 23, 0, 'mono'], [44, 18, 1, '256']] as const) {
        const full = cells(draw({ state: st, mode: 'vs-ai', player: 0 }, w, h, tier, depth));
        const blind = cells(draw({ state: redactHm(st, 0), mode: 'vs-ai', player: 0 }, w, h, tier, depth));
        expect(blind === full, `${name} ${w}x${h}`).toBe(true);
      }
    }
    const a = settle(guessAll(roundOn('burger'), 'ezq'), 70);
    const b = settle(guessAll(roundOn('butter'), 'ezq'), 70);
    expect(a.pattern).toBe(b.pattern);
    expect(cells(draw({ state: a, mode: 'vs-ai', player: 0 }, 117, 39)) === cells(draw({ state: b, mode: 'vs-ai', player: 0 }, 117, 39))).toBe(true);
    // The setter's own frame does show its word, faintly; a preview shows nobody's side.
    expect(wordTiles(a, 0).map((t) => t.kind)).toEqual(['hidden', 'hidden', 'hidden', 'hidden', 'found', 'hidden']);
    expect(wordTiles(a, 1).map((t) => `${t.kind}:${t.ch}`)).toEqual(['ghost:b', 'ghost:u', 'ghost:r', 'ghost:g', 'found:e', 'ghost:r']);
    expect(wordTiles(a, -1).every((t) => t.kind !== 'ghost')).toBe(true);
    const lay = hmLayout(77, 23);
    const wordOf = (player: number): string => draw({ state: a, mode: 'vs-ai', player }, 77, 23, 0, 'mono').rowText(lay.word.y).slice(lay.word.x, lay.word.x + lay.word.width).replace(/\s+/g, '');
    const setterWord = wordOf(1);
    const guesserWord = wordOf(0);
    expect(setterWord).toBe('burgEr');
    expect(guesserWord).toBe('E');
    // While the setter chooses, its frame previews the word under the cursor; the guesser's shows no word.
    const choosing = initHm(5, { mode: 'vs-ai', options: { role: 'set' } });
    expect(wordTiles(choosing, 0).map((t) => t.ch).join('')).toBe(SECRETS[choosing.offers[0]!]!.word);
    expect(wordTiles(choosing, 1)).toEqual([]);
    // Over: the word is public, with the letters nobody found marked.
    const sunk = cases[3]![1];
    expect(wordTiles(sunk, 0).map((t) => `${t.kind}:${t.ch}`).join(' ')).toBe('missed:b missed:u missed:r missed:g missed:e missed:r');
  });

  it('writes the word in the pixel alphabet on large views, a bar for each hidden letter', () => {
    expect(FONT.length).toBe(26);
    for (const rows of FONT) {
      expect(rows.length).toBe(FONT_H);
      for (const bits of rows) expect(bits).toBeLessThan(1 << FONT_W);
      // Every letter uses its full height and width.
      expect(rows[0]! | rows[FONT_H - 1]!).toBeGreaterThan(0);
      expect(rows.reduce((a, b) => a | b, 0) & 1).toBe(1);
      expect(rows.reduce((a, b) => a | b, 0) >> (FONT_W - 1)).toBe(1);
    }
    expect(new Set(FONT.map((rows) => rows.join(','))).size).toBe(26);
    const st = settle(guessAll(roundOn('pebble'), 'e'), 70);
    const s = draw({ state: st, mode: 'vs-ai', player: 0 }, 197, 59);
    const lay = hmLayout(197, 59);
    const pal = paletteFor(TEST_THEME, 'truecolor');
    const t = tileFor(lay, 6, true);
    const x0 = lay.word.x + Math.floor((lay.word.width - (6 * t.w + 5 * t.gap)) / 2);
    const tile = (i: number): { ink: number; bar: number } => {
      let ink = 0;
      let bar = 0;
      for (let py = lay.word.y * 2; py < (lay.word.y + t.h) * 2; py++) for (let px = x0 + i * (t.w + t.gap); px < x0 + i * (t.w + t.gap) + t.w; px++) {
        const c = s.pixelAt(px, py);
        if (c === pal.tileText) ink++;
        if (c === pal.slotMark) bar++;
      }
      return { ink, bar };
    };
    // E has 5 + 1 + 1 + 4 + 1 + 1 + 5 = 18 pixels; a hidden letter is a 5-pixel bar.
    expect(tile(1)).toEqual({ ink: 18, bar: 0 });
    expect(tile(5)).toEqual({ ink: 18, bar: 0 });
    expect(tile(0)).toEqual({ ink: 0, bar: 5 });
  });

  it('animates pops, finds and endings from the state’s timers only, and not at all with reduced motion', () => {
    const frame = (st: HmGame, reducedMotion: boolean, timeMs = 0): string => cells(draw({ state: st, mode: 'vs-ai', player: 0 }, 117, 39, 1, 'truecolor', { reducedMotion, timeMs }));
    // The status note and the thinking dots run on their own timers; hold them still to compare the picture.
    const popping = (frames: number): HmGame => {
      const st = settle(guessAll(roundOn('pebble'), 'ez'), frames);
      st.noteFrames = 255;
      st.turnFrames = 0;
      return st;
    };
    expect(frame(popping(1), false)).not.toBe(frame(popping(90), false));
    expect(frame(popping(1), true)).toBe(frame(popping(90), true));
    const found = (frames: number): HmGame => {
      const st = settle(guessAll(roundOn('pebble'), 'e'), frames);
      st.noteFrames = 255;
      st.turnFrames = 0;
      return st;
    };
    expect(frame(found(1), false)).not.toBe(frame(found(90), false));
    expect(frame(found(1), true)).toBe(frame(found(90), true));
    const ending = (letters: string, frames: number): HmGame => {
      const st = settle(guessAll(roundOn('pebble'), letters), frames);
      st.overFrames = Math.max(st.overFrames, NEXT_DELAY);
      return st;
    };
    for (const letters of ['zpebl', wrongLetters('pebble', MAX_BALLOONS)]) {
      const early = settle(guessAll(roundOn('pebble'), letters), NEXT_DELAY);
      const late = settle(guessAll(roundOn('pebble'), letters), END_ANIM + 60);
      expect(frame(early, false)).not.toBe(frame(late, false));
      expect(frame(ending(letters, NEXT_DELAY), true)).toBe(frame(ending(letters, END_ANIM + 60), true));
    }
    // The wall clock is not an input: the same state draws the same frame whenever it is drawn.
    expect(frame(popping(1), false, 0)).toBe(frame(popping(1), false, 123_456));
  });

  it('never changes the state it draws, and draws a title card everywhere', () => {
    for (const shot of shots()) {
      const before = canonicalHash(shot.state);
      draw(shot, 117, 39);
      draw(shot, 197, 59);
      draw(shot, 77, 23, 0, 'mono');
      draw(shot, 30, 12);
      expect(canonicalHash(shot.state), shot.name).toBe(before);
    }
    for (const [w, h] of SIZES) {
      for (const tier of [0, 1] as const) {
        for (const depth of ['truecolor', 'mono'] as const) {
          const s = surface(w, h, tier, depth);
          s.fill({ x: 0, y: 0, width: w, height: h }, {}, SENTINEL);
          hangman.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
          expect(s.toText().includes(SENTINEL)).toBe(false);
          expect(checkSurfaceInvariants(s.storage)).toEqual([]);
          if (tier === 0) expect(s.toText()).toMatch(/^[\x20-\x7e\n]*$/);
        }
      }
    }
    for (const [w, h] of [[44, 18], [30, 12], [80, 24]] as const) {
      const s = surface(w, h);
      hangman.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
      expect(s.toText()).toContain(' HANGMAN ');
    }
    // The card is a round in flight: part of a word, and the prompts left out.
    const card = surface(80, 24, 0, 'mono');
    hangman.titleCard!(card, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
    expect(card.toText()).toContain('Balloons OOOOO..');
    expect(card.toText()).not.toMatch(/Enter|Round|Guessing/);
  });
});

describe('hangman attract demo', () => {
  it('is a custom demo at a valid rate with 3–5 seeds', () => {
    expect(HM_DEMO.kind).toBe('custom');
    expect(demoFps(HM_DEMO)).toBe(10);
    expect(DEMO_SEEDS.length).toBeGreaterThanOrEqual(3);
    expect(DEMO_SEEDS.length).toBeLessThanOrEqual(5);
  });

  it('opens with a scripted round: letters landing, two balloons popping, the word solved inside three seconds', () => {
    for (const seed of DEMO_SEEDS) {
      const run = new HmDemoRun({ width: 44, height: 18 }, seed);
      let frames = 0;
      let sawMiss = false;
      while (run.state.phase !== 'over' && frames < 60) {
        run.step();
        frames++;
        if (run.state.lost > 0 && run.state.phase === 'guess') sawMiss = true;
      }
      expect(frames / 10, `seed ${seed}`).toBeLessThan(3);
      expect(run.state.round).toBe(0);
      expect(run.state.winner).toBe(run.state.guesser);
      expect(run.state.lost).toBe(2);
      expect(sawMiss).toBe(true);
      expect(run.state.pattern).toBe(run.state.reveal);
    }
    for (const s of SECRETS) {
      const script = openingGuesses(s.word);
      expect(new Set(script).size).toBe(script.length);
      expect(script.filter((l) => !s.word.includes(l)).length).toBe(2);
      expect(s.word.includes(script[script.length - 1]!)).toBe(true);
    }
  });

  it('plays sensible further rounds with bots: roles alternate, words get solved, a basket lands now and then', () => {
    let solved = 0;
    let sunk = 0;
    for (const seed of DEMO_SEEDS) {
      const run = new HmDemoRun({ width: 44, height: 18 }, seed);
      const guessers: number[] = [];
      let lastRound = -1;
      // Ten minutes of preview per seed, far past one loop.
      for (let i = 0; i < 6000; i++) {
        run.step();
        const st = run.state;
        if (st.phase === 'over' && st.round !== lastRound) {
          lastRound = st.round;
          guessers.push(st.guesser);
          if (st.winner === st.guesser) solved++;
          else sunk++;
        }
      }
      expect(guessers.length).toBeGreaterThan(20);
      for (let i = 1; i < guessers.length; i++) expect(guessers[i]).toBe(1 - guessers[i - 1]!);
      // One loop (24 s) shows more than the opening round.
      const loop = new HmDemoRun({ width: 44, height: 18 }, seed);
      for (let i = 0; i < 240; i++) loop.step();
      expect(loop.state.round, `seed ${seed}`).toBeGreaterThanOrEqual(2);
    }
    expect(solved).toBeGreaterThan(sunk);
    expect(sunk).toBeGreaterThan(0);
  });

  for (const [w, h] of [
    [30, 12],
    [44, 18],
    [60, 28],
  ] as const) {
    it(`keeps step plus draw within the demo budget at ${w}×${h}`, () => {
      const view = surface(w, h);
      runDemoHeadless(hangman, view, { theme: TEST_THEME, frames: 40 });
      const report = runDemoHeadless(hangman, view, { theme: TEST_THEME, index: 1 });
      expect(report.frameMs.length).toBeGreaterThan(100);
      expect(report.meanFrameMs).toBeLessThan(DEMO_FRAME_BUDGET_MS * TIME_SLACK);
      expect(framesOver(report)).toBeLessThanOrEqual(Math.ceil(report.frameMs.length * 0.05));
    });
  }
});

// In 16 colours the theme's text is the terminal's own colour, which a pixel cannot be: large numbers
// and letters drawn in it left nothing on the screen.
describe('hangman in 16 colours', () => {
  it('shows a found letter on the large tiles', () => {
    const theme = tokensFor(BUILTIN_THEMES[0]!, '16');
    const lay = hmLayout(157, 47);
    const ink = (letters: string): number => {
      const s = surface(157, 47, 1, '16');
      hangman.render(settle(guessAll(roundOn('pebble'), letters), 70), s, ctx('vs-ai', 0, { theme }));
      let n = 0;
      for (let y = lay.word.y * 2; y < (lay.word.y + lay.word.height) * 2 - 2; y++) for (let x = lay.word.x; x < lay.word.x + lay.word.width; x++) if (resolveRgb(s.pixelAt(x, y)) !== undefined) n++;
      return n;
    };
    expect(ink('b')).toBeGreaterThan(ink('') + 16);
  });
});
