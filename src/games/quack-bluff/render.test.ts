// Quack Bluff's renderer and layout: every state at every size from the compact card to 200×60, at
// glyph tiers 0-2 and colour depths truecolor, 16 and mono, without gaps or broken cells; the words a
// player needs are on screen; the wheel and buttons sit inside the view and hit-test back to
// themselves; the title card.
import { describe, expect, it } from 'vitest';
import type { ColorDepth, GlyphTier, InputEvent, PixelMode, RootSurface, SeatInfo } from '../../engine/contracts/index.js';
import { Attr, DEFAULT_COLOR, hex } from '../../engine/contracts/index.js';
import { TEST_THEME, fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { checkSurfaceInvariants } from '../../engine/render/surface-check.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { CHARACTERS } from './characters.js';
import { quackBluff } from './engine.js';
import { diceWidth, hitAt, qbLayout } from './layout.js';
import { QB_KEYMAP, qbInput } from './module-keymap.js';
import { HOW_TO_PLAY, verdictText } from './render.js';
import { CHEER_FRAMES, type QbGame, type QbInput } from './state.js';
import { drainQb, newQb, stepQb } from './step.js';

const SENTINEL = '¤';
const SIZES = [
  [40, 16],
  [56, 18],
  [57, 19],
  [60, 20],
  [80, 24],
  [100, 30],
  [120, 40],
  [160, 48],
  [200, 60],
] as const;

function surface(width: number, height: number, glyphTier: GlyphTier = 1, colorDepth: ColorDepth = 'truecolor'): RootSurface {
  const pixelModes: readonly PixelMode[] = glyphTier === 0 ? ['cell'] : ['cell', 'half', 'quadrant'];
  return createSurface({ size: { width, height }, caps: { glyphTier, pixelModes, colorDepth }, measure: defaultMeasure });
}

const seats = (n: number): SeatInfo[] => Array.from({ length: n }, (_, i) => (i === 0 ? { kind: 'local', name: 'You' } : { kind: 'bot', name: 'Bot', level: 'normal' }));
const ctx = (mode: 'vs-ai' | 'attract' = 'vs-ai', player = 0) => ({ timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player, mode, quitKey: 'menu' as const });

function game(n: number, seed = 3): QbGame {
  const st = newQb(seed, { mode: 'vs-ai', seats: seats(n), options: { table: n } });
  return st;
}
function settle(st: QbGame): QbGame {
  while (st.phase === 'roll') stepQb(st, []);
  drainQb(st);
  return st;
}
function act(st: QbGame, player: number, input: QbInput): void {
  stepQb(st, [{ player, input }]);
}

/** A named set of moments: rolling, my turn with bids up, a count under way, the verdict, the end. */
function states(): [string, QbGame, 'vs-ai' | 'attract'][] {
  const out: [string, QbGame, 'vs-ai' | 'attract'][] = [];
  out.push(['rolling', game(4), 'vs-ai']);
  const open = settle(game(4));
  out.push(['opening', open, 'vs-ai']);
  const bids = settle(game(6, 5));
  act(bids, 0, { kind: 'bid', qty: 3, face: 4 });
  act(bids, 1, { kind: 'bid', qty: 4, face: 4 });
  act(bids, 2, { kind: 'bid', qty: 4, face: 6 });
  act(bids, 3, { kind: 'quip', text: 'Feathers up!' });
  act(bids, 3, { kind: 'bid', qty: 5, face: 2 });
  act(bids, 4, { kind: 'bid', qty: 6, face: 2 });
  act(bids, 5, { kind: 'bid', qty: 7, face: 2 });
  out.push(['six ducks, my turn', bids, 'vs-ai']);
  const counting = settle(game(4, 7));
  act(counting, 0, { kind: 'bid', qty: 3, face: 5 });
  act(counting, 1, { kind: 'call' });
  for (let i = 0; i < 20; i++) stepQb(counting, []);
  out.push(['counting', counting, 'vs-ai']);
  const verdict = settle(game(3, 8));
  act(verdict, 0, { kind: 'bid', qty: 2, face: 3 });
  act(verdict, 1, { kind: 'exact' });
  while (verdict.call !== null && verdict.phaseFrames <= verdict.call.verdictAt + 2) stepQb(verdict, []);
  out.push(['verdict', verdict, 'vs-ai']);
  const over = settle(game(2, 9));
  over.counts = [1, 1];
  over.dice = [[3], [5]];
  act(over, 0, { kind: 'bid', qty: 1, face: 5 });
  act(over, 1, { kind: 'call' });
  while (over.phase === 'reveal') stepQb(over, []);
  out.push(['over', over, 'vs-ai']);
  const help = settle(game(4, 10));
  act(help, 0, { kind: 'help' });
  out.push(['help', help, 'vs-ai']);
  const attract = newQb(4, { mode: 'attract', seats: seats(2).map((s) => ({ ...s, kind: 'bot' as const })), options: {} });
  for (let i = 0; i < 400; i++) stepQb(attract, []);
  out.push(['attract', attract, 'attract']);
  return out;
}

describe('quack-bluff layout', () => {
  it('keeps the table, hand, wheel and buttons inside the view and hit-tests them back', () => {
    for (const [w, h] of SIZES) {
      for (const n of [2, 4, 6]) {
        const lay = qbLayout(w, h, n, 0);
        if (lay.compact) continue;
        const inView = (r: { x: number; y: number; width: number; height: number }, what: string): void => {
          expect(r.x, `${what} ${w}×${h}`).toBeGreaterThanOrEqual(0);
          expect(r.y, `${what} ${w}×${h}`).toBeGreaterThanOrEqual(0);
          expect(r.x + r.width, `${what} ${w}×${h}`).toBeLessThanOrEqual(w);
          expect(r.y + r.height, `${what} ${w}×${h}`).toBeLessThanOrEqual(h);
        };
        inView(lay.pond, 'pond');
        for (const c of lay.cards) inView(c.rect, 'card');
        expect(lay.cards).toHaveLength(n - 1);
        const wh = lay.wheel!;
        for (const [name, r] of Object.entries({ qtyUp: wh.qtyUp, qtyDown: wh.qtyDown, faceUp: wh.faceUp, faceDown: wh.faceDown, bid: wh.bid, bluff: wh.bluff, exact: wh.exact })) inView(r, name);
        inView(lay.hand!, 'hand');
        expect(lay.hand!.x + lay.hand!.width).toBeLessThanOrEqual(wh.rect.x);
        expect(lay.pond.y).toBeGreaterThanOrEqual(lay.cards[0]!.rect.y + lay.cards[0]!.rect.height);
        expect(lay.hand!.y).toBeGreaterThanOrEqual(lay.pond.y + lay.pond.height);
        const mid = (r: { x: number; y: number; width: number; height: number }): [number, number] => [r.x + Math.floor(r.width / 2), r.y + Math.floor(r.height / 2)];
        expect(hitAt(lay, ...mid(wh.bid))).toBe('bid');
        expect(hitAt(lay, ...mid(wh.bluff))).toBe('bluff');
        expect(hitAt(lay, ...mid(wh.exact))).toBe('exact');
        expect(hitAt(lay, ...mid(wh.qtyUp))).toBe('qty-up');
        expect(hitAt(lay, ...mid(wh.faceDown))).toBe('face-down');
      }
    }
    expect(qbLayout(50, 18, 4, 0).compact).toBe(true);
    // Tall views keep the pond to a table's size and gather the table in the middle.
    const tall = qbLayout(200, 60, 2, 0);
    expect(tall.pond.height).toBeLessThanOrEqual(26);
    expect(tall.cards[0]!.rect.y).toBeGreaterThan(2);
  });

  it('gathers the table in the middle of tall and wide views', () => {
    for (const [w, h] of [
      [120, 40],
      [160, 48],
      [200, 60],
      [100, 70],
    ] as const) {
      const lay = qbLayout(w, h, 4, 0);
      const below = h - (lay.hand!.y + lay.hand!.height);
      expect(Math.abs(lay.cards[0]!.rect.y - below), `${w}×${h}`).toBeLessThanOrEqual(2);
      const right = w - (lay.pond.x + lay.pond.width);
      expect(Math.abs(lay.pond.x - right), `${w}×${h}`).toBeLessThanOrEqual(1);
    }
  });

  it('everything but the seats lies the same whatever the number of ducks (a click is mapped without the state)', () => {
    for (const [w, h] of SIZES) {
      const two = qbLayout(w, h, 2, 0);
      const six = qbLayout(w, h, 6, 0);
      expect({ ...six, cards: [] }).toEqual({ ...two, cards: [] });
    }
  });

  it('keeps the bubble, the duck, the dice and the name of a seat apart from its neighbours', () => {
    for (const [w, h] of SIZES) {
      for (const n of [2, 4, 6]) {
        const cards = qbLayout(w, h, n, 0).cards;
        cards.forEach((card, i) => {
          expect(card.countY).toBe(card.rect.y + card.rect.height - 1);
          expect(card.diceY).toBeGreaterThan(card.bubble.y + 2);
          expect(card.diceY).toBeLessThan(card.countY);
          if (i > 0) expect(card.rect.x).toBeGreaterThanOrEqual(cards[i - 1]!.rect.x + cards[i - 1]!.rect.width);
        });
      }
    }
  });

  // The hub's game area beside the sessions sidebar: 60x22 at 80x24, up to ~96 columns wide. All five
  // of your own dice and your dice-left pips must be on screen, clear of the bid wheel.
  it('shows all five of your dice beside the wheel at the hub game sizes', () => {
    const own = [6, 2, 5, 3, 4];
    for (const [w, h] of [
      [56, 18],
      [57, 19],
      [60, 20],
      [60, 22],
      [64, 22],
      [70, 22],
      [73, 24],
      [76, 22],
      [84, 30],
      [96, 30],
    ] as const) {
      for (const n of [2, 4, 6]) {
        const lay = qbLayout(w, h, n, 0);
        const hand = lay.hand!;
        const wh = lay.wheel!;
        const tag = `${w}×${h} n=${n}`;
        expect(hand.x + hand.width, tag).toBeLessThan(wh.rect.x);
        // Dice start four columns into the hand; the header is "(•> ▸You ●●●●●".
        expect(4 + diceWidth(5, lay.handDie, lay.handGap), tag).toBeLessThanOrEqual(hand.width);
        expect(9 + 5, tag).toBeLessThanOrEqual(hand.width);
        for (const depth of ['truecolor', 'mono'] as const) {
          const st = settle(game(n, 3));
          st.dice[0] = [...own];
          st.counts[0] = 5;
          const s = surface(w, h, 1, depth);
          quackBluff.render(st, s, ctx());
          const rows = s.toText().split('\n');
          if (lay.handDie === 'small' || lay.handDie === 'tiny') {
            const dieRows = rows.slice(hand.y + 1, hand.y + hand.height).map((r) => [...r].slice(hand.x, hand.x + hand.width).join(''));
            const digits = dieRows.map((r) => r.replace(/[^1-6]/g, '')).find((d) => d.length >= 5);
            expect(digits, `${tag} ${depth}: ${dieRows.join('|')}`).toBe(own.join(''));
          }
          // The header's pips stop before the wheel.
          expect(rows[hand.y]!.indexOf('●●●●●') + 5, tag).toBeLessThanOrEqual(wh.rect.x);
        }
      }
    }
  });
});

describe('quack-bluff renderer', () => {
  for (const [name, st, mode] of states()) {
    for (const tier of [0, 1, 2] as const) {
      for (const depth of ['truecolor', '16', 'mono'] as const) {
        if (tier > 0 && depth === '16') continue;
        it(`draws ${name} at every size (G${tier}, ${depth}) without gaps or broken cells`, () => {
          for (const [w, h] of SIZES) {
            const s = surface(w, h, tier, depth);
            s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
            quackBluff.render(st, s, ctx(mode, mode === 'attract' ? -1 : 0));
            expect(s.toText().includes(SENTINEL), `${name} ${w}x${h}`).toBe(false);
            expect(checkSurfaceInvariants(s.storage)).toEqual([]);
            if (tier === 0) expect(s.toText()).toMatch(/^[\x20-\x7e\n]*$/);
          }
        });
      }
    }
  }

  const text = (st: QbGame, w: number, h: number, mode: 'vs-ai' | 'attract' = 'vs-ai', depth: ColorDepth = 'truecolor'): string => {
    const s = surface(w, h, 1, depth);
    quackBluff.render(st, s, ctx(mode, mode === 'attract' ? -1 : 0));
    return s.toText();
  };
  const find = (name: string): QbGame => states().find(([n]) => n === name)![1];

  it('shows the bid, whose it is, my turn, my read and the controls', () => {
    const st = find('six ducks, my turn');
    for (const [w, h] of [
      [80, 24],
      [120, 40],
      [200, 60],
    ] as const) {
      const t = text(st, w, h);
      expect(t, `${w}×${h}`).toContain('Seven 2s, bid by');
      expect(t).toContain('Your turn: raise, or call Bluff!');
      expect(t).toMatch(/BLUFF/);
      expect(t).toContain('BID');
      expect(t).toContain('You');
    }
    expect(text(st, 120, 40)).toMatch(/From your dice: about \d+% likely/);
    // The controls carry their keys.
    for (const key of ['Enter', '▲', '▼', '◄', '►']) expect(text(st, 80, 24)).toContain(key);
    expect(text(st, 160, 48)).toMatch(/BID \d+×\d/);
    // Never anyone else's dice before a call: only the faces I hold appear in my hand row.
    expect(text(st, 120, 40)).not.toMatch(/\+\d/);
  });

  it('shows the count, the reveal and the verdict', () => {
    const c = find('counting');
    expect(text(c, 120, 40)).toMatch(/called Bluff! on/);
    expect(text(c, 120, 40)).toMatch(/Counting 5s and 1s: \d+/);
    const v = find('verdict');
    const vt = text(v, 120, 40);
    expect(vt).toContain(verdictText(v, ['You', ...v.cast.slice(1).map(() => '')]).split(':')[0]!);
    expect(vt).toMatch(/NEXT/);
    const o = text(find('over'), 120, 40);
    expect(o).toMatch(/wins|You win/);
  });

  it('opens the how-to-play card, and draws the compact card on small views', () => {
    const t = text(find('help'), 120, 40);
    expect(t).toContain('How to play');
    expect(t).toContain(HOW_TO_PLAY[0]!.slice(0, 20));
    const small = text(find('six ducks, my turn'), 44, 16);
    expect(small).toMatch(/7.?×?.?2|seven 2s|Seven 2s/i);
  });

  it('reads the same in mono, with marks instead of colour', () => {
    const t = text(find('counting'), 120, 40, 'vs-ai', 'mono');
    expect(t).toMatch(/\[\d\]/);
    expect(t).toContain('BID');
  });

  it('marks my counted and unmatched dice by shape in mono, not only by weight (medium and large)', () => {
    for (const [w, h] of [
      [120, 40],
      [200, 60],
    ] as const) {
      const st = settle(game(4, 7));
      st.dice[0] = [5, 5, 2, 3, 1];
      st.counts[0] = 5;
      st.turn = 0;
      act(st, 0, { kind: 'bid', qty: 3, face: 5 });
      act(st, 1, { kind: 'call' });
      while (st.call !== null && st.phase === 'reveal' && st.phaseFrames <= st.call.verdictAt + 1) stepQb(st, []);
      expect(st.phase).toBe('reveal');
      const lay = qbLayout(w, h, 4, 0);
      expect(lay.handDie === 'medium' || lay.handDie === 'large', `${w}×${h}`).toBe(true);
      const s = surface(w, h, 1, 'mono');
      quackBluff.render(st, s, ctx());
      const r = lay.hand!;
      let stars = 0;
      let dimBrackets = 0;
      let inverse = 0;
      for (let y = r.y + 1; y < r.y + r.height; y++) {
        for (let x = r.x; x < r.x + r.width; x++) {
          const c = s.cellAt(x, y)!;
          if (c.glyph === '*' && (c.attrs & Attr.Inverse) !== 0) stars++;
          if (c.glyph === '[' && (c.attrs & Attr.Dim) !== 0) dimBrackets++;
          if ((c.attrs & Attr.Inverse) !== 0) inverse++;
        }
      }
      // 5, 5 and the wild 1 are counted (a star each); the 2 and the 3 are hollow (no inverse cells).
      expect(stars, `${w}×${h}`).toBe(3);
      expect(dimBrackets, `${w}×${h}`).toBe(2);
      const cells = lay.handDie === 'large' ? 50 : 15;
      expect(inverse, `${w}×${h}`).toBe(3 * cells);
    }
  });

  it('draws the title card at every size', () => {
    for (const [w, h] of SIZES) {
      const s = surface(w, h);
      s.fill({ x: 0, y: 0, width: w, height: h }, { fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }, SENTINEL);
      quackBluff.titleCard!(s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false });
      expect(s.toText().includes(SENTINEL), `${w}×${h}`).toBe(false);
      if (h >= 10) expect(s.toText()).toContain('QUACK BLUFF');
    }
  });

  it('moves while the dice roll and holds still with reduced motion', () => {
    const cells = (st: QbGame, timeMs: number, reducedMotion: boolean): string => {
      const s = surface(157, 47);
      quackBluff.render(st, s, { ...ctx(), timeMs, reducedMotion });
      let out = '';
      for (let y = 0; y < 47; y++) for (let x = 0; x < 157; x++) out += `${s.cellAt(x, y)!.glyph}${s.cellAt(x, y)!.fg},${s.cellAt(x, y)!.bg};`;
      return out;
    };
    const st = find('six ducks, my turn');
    expect(cells(st, 0, false)).not.toBe(cells(st, 1500, false));
    for (const name of ['opening', 'six ducks, my turn', 'counting', 'verdict', 'over']) expect(cells(find(name), 0, true), name).toBe(cells(find(name), 5321, true));
    // Rolling, reduced motion shows the cups down and the dice as they fell.
    const roll = game(4);
    stepQb(roll, []);
    const first = cells(roll, 0, true);
    for (let i = 0; i < 6; i++) stepQb(roll, []);
    expect(cells(roll, 200, true)).toBe(first);
  });

  it('shows a rival\'s dice only once the cups are up, and never by the picture', () => {
    const st = find('six ducks, my turn');
    const swapped = { ...st, dice: st.dice.map((d, p) => (p === 0 ? d : d.map((v) => (v % 6) + 1))) };
    const a = surface(157, 47);
    const b = surface(157, 47);
    quackBluff.render(st, a, ctx());
    quackBluff.render(swapped, b, ctx());
    for (let y = 0; y < 47; y++) for (let x = 0; x < 157; x++) expect(a.cellAt(x, y)).toEqual(b.cellAt(x, y));
  });

  /** The game's own answer to a press, in a view of w × h. */
  const press = (st: QbGame, ev: InputEvent, w: number, h: number): QbGame => {
    const one = structuredClone(st);
    const input = qbInput(ev, { actions: fakeTracker([QB_KEYMAP]).feed(ev), view: { width: w, height: h }, player: 0 });
    stepQb(one, input === null ? [] : [{ player: 0, input }]);
    return one;
  };

  it('lays the rules above the bid wheel, whole, and a click beside the wheel closes them', () => {
    for (const [w, h] of SIZES.filter(([, rows]) => rows >= 18)) {
      for (const st of [find('help'), { ...find('help'), rules: { wild: false, exact: false, startDice: 5 } }]) {
        const lay = qbLayout(w, h, 4, 0);
        for (const [tier, depth] of [
          [1, 'truecolor'],
          [1, 'mono'],
          [0, '16'],
        ] as const) {
          const s = surface(w, h, tier, depth);
          quackBluff.render(st, s, ctx());
          const rows = s.toText().split('\n');
          const at = `${w}×${h} ${tier} ${depth}`;
          const foot = rows.findIndex((r) => r.includes('? or click: close'));
          expect(foot, at).toBeGreaterThan(0);
          expect(foot, at).toBeLessThan(lay.wheel!.rect.y);
          expect(rows.join('\n'), at).toContain('BID');
          const lines = HOW_TO_PLAY.filter((l) => st.rules.exact || !l.startsWith('SPOT')).filter((l) => st.rules.wild || !/^(Wild|half as)/.test(l));
          for (const l of lines) expect(rows.join('\n'), at).toContain(l);
        }
        expect(press(st, mouse('down', 2, 1), w, h).helpOpen[0]).toBe(false);
        expect(press(st, mouse('down', lay.pond.x + 9, lay.pond.y + 2), w, h).helpOpen[0]).toBe(false);
        // The buttons under them go on working.
        const bid = press({ ...st, turn: 0, phase: 'bid' }, mouse('down', lay.wheel!.bid.x + 1, lay.wheel!.bid.y), w, h);
        expect([bid.history.length, bid.helpOpen[0]]).toEqual([st.history.length + 1, true]);
      }
    }
  });

  it('shows NEXT and PLAY AGAIN from the step on which they answer, not before', () => {
    const counting = structuredClone(find('counting'));
    const ending = settle(game(2, 9));
    ending.counts = [1, 1];
    ending.dice = [[3], [5]];
    act(ending, 0, { kind: 'bid', qty: 1, face: 5 });
    act(ending, 1, { kind: 'call' });
    for (const [st, word, where] of [
      [counting, 'NEXT', 'bid'],
      [ending, 'PLAY AGAIN', 'wide'],
    ] as const) {
      let lit = 0;
      for (let i = 0; i < 130; i++) {
        stepQb(st, []);
        if (word === 'NEXT' && st.phase !== 'reveal') break;
        for (const [w, h] of [
          [57, 19],
          [157, 47],
        ] as const) {
          const r = qbLayout(w, h, 2, 0).wheel![where];
          const goes = (one: QbGame): boolean => one.round !== st.round || one.match !== st.match;
          const shown = text(st, w, h).includes(word);
          expect(goes(press(st, key('enter'), w, h)), `${word} ${w} step ${i}`).toBe(shown);
          expect(goes(press(st, mouse('down', r.x + 1, r.y + 1), w, h)), `${word} ${w} step ${i}`).toBe(shown);
          if (shown) lit++;
        }
      }
      expect(lit, word).toBeGreaterThan(20);
    }
    // Over the network the card over the table says how it goes on.
    const s = surface(157, 47);
    quackBluff.render(ending, s, { ...ctx(), mode: 'lan' });
    expect(s.toText()).not.toContain('PLAY AGAIN');
  });

  it('the crown comes down as the match ends, and lies still in a match that had ended before', () => {
    const st = settle(game(2, 9));
    st.counts = [1, 1];
    st.dice = [[3], [5]];
    act(st, 0, { kind: 'bid', qty: 1, face: 5 });
    act(st, 1, { kind: 'call' });
    const lay = qbLayout(157, 47, 2, 0);
    let timeMs = 0;
    // The first row of the felt with gold on it.
    const top = (one: QbGame): number => {
      const s = surface(157, 47);
      quackBluff.render(one, s, { ...ctx(), timeMs });
      for (let y = lay.pond.y; y < lay.pond.y + lay.pond.height; y++) for (let x = lay.pond.x + 60; x < lay.pond.x + 96; x++) if ([s.cellAt(x, y)!.fg, s.cellAt(x, y)!.bg].includes(hex('#FFD15C'))) return y;
      return -1;
    };
    for (; st.phase !== 'over'; timeMs += 33) {
      stepQb(st, []);
      top(st);
    }
    const seen = [top(st)];
    expect(top(structuredClone(st))).toBeGreaterThan(seen[0]!);
    for (let i = 0; i < 20; i++) {
      stepQb(st, []);
      timeMs += 33;
      seen.push(top(st));
    }
    expect(new Set(seen).size).toBeGreaterThan(2);
    expect(seen.at(-1)).toBe(top(structuredClone(st)));
    // It is cheered for a while, then the game rests.
    expect(quackBluff.idle!(st)).toBe(false);
    while (!quackBluff.idle!(st)) stepQb(st, []);
    expect(st.phaseFrames).toBe(CHEER_FRAMES + 1);
  });

  it('writes every name whole, whatever the table: beside its pips, or beside its number of dice', () => {
    for (const [w, h] of SIZES.filter(([, rows]) => rows >= 18)) {
      for (const n of [2, 4, 5, 6]) {
        for (let seed = 1; seed <= 6; seed++) {
          const st = settle(game(n, seed));
          st.turn = 0;
          const check = (what: string): void => {
            const row = text(st, w, h).split('\n')[qbLayout(w, h, n, 0).cards[0]!.countY]!;
            for (let p = 1; p < n; p++) expect(row, `${what} ${w}×${h}, ${n} ducks`).toMatch(new RegExp(`${CHARACTERS[st.cast[p]!]!.name}[ +]`));
            const plain = text(st, w, h, 'vs-ai', 'mono');
            for (let p = 1; p < n; p++) expect(plain, `${what} ${w}×${h}, ${n} ducks, mono`).toContain(CHARACTERS[st.cast[p]!]!.name);
          };
          check('bidding');
          act(st, 0, { kind: 'bid', qty: 3, face: 5 });
          act(st, 1, { kind: 'call' });
          for (let i = 0; i < 20; i++) stepQb(st, []);
          check('counting');
        }
      }
    }
  });

  it('speaks of your bid as yours', () => {
    expect(text(find('verdict'), 120, 40)).toMatch(/says your bid is spot on/);
  });
});

describe('a bid and the words with it', () => {
  it('never cover each other, and an answer to the quick chat stands where a quip does', () => {
    const rows = (st: QbGame, w: number, h: number, talk?: string): string[] => {
      const s = surface(w, h, 2);
      const said = talk === undefined ? {} : { talk: { seat: 1, name: 'Dotty', who: 'local' as const, mood: 'calm' as const, text: talk, shown: talk.length, thinking: false, ageMs: 9000 } };
      quackBluff.render(st, s, { ...ctx(), seats: seats(3), menuOpen: false, ...said });
      return s.toText().split('\n');
    };
    const table = (words?: string): QbGame => {
      const st = settle(game(3));
      act(st, 0, { kind: 'bid', qty: 3, face: 4 });
      act(st, 1, { kind: 'bid', qty: 7, face: 4 });
      if (words !== undefined) act(st, 1, { kind: 'quip', text: words });
      return st;
    };
    for (const [w, h] of [[157, 47], [97, 29], [77, 23]] as const) {
      const bid = rows(table(), w, h).findIndex((row) => row.includes('7× 4'));
      expect(bid, `${w}x${h}`).toBeGreaterThanOrEqual(0);
      for (const [words, seen] of [['Feel lucky?', rows(table('Feel lucky?'), w, h)], ['The numbers say yes.', rows(table(), w, h, 'The numbers say yes.')]] as const) {
        // The bid stays whole; the words follow it, or stand in the row under it where the card is narrow.
        expect(seen[bid], `${w}x${h}`).toContain('7× 4');
        const at = seen.findIndex((row) => row.includes(words));
        expect(w >= 157 ? [0] : [0, 1], `${w}x${h}: ${words}`).toContain(at - bid);
        if (at === bid) expect(seen[at]!.indexOf(words)).toBeGreaterThan(seen[at]!.indexOf('7× 4') + 4);
      }
    }
  });
});
