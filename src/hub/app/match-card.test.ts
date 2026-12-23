// The cards over a match with a friend: their words in every window, with pictures and without, and
// the seconds left where the game wrote nothing.
import { describe, expect, it } from 'vitest';

import type { DrawCtx, OwnTalkView, Rect, TalkView } from '../../engine/contracts/index.js';
import { quickChatRows } from '../../engine/app/index.js';
import { createGlyphMeasure, createSurface } from '../../engine/render/index.js';
import { BUILTIN_THEMES, contrastRatio, DUCK, TEXT_CONTRAST } from '../../tui/index.js';
import { PixelPainter } from '../../tui/pixel/index.js';
import type { LanMatchCard } from '../contracts/index.js';
import { CARD_CLOSES_MS, cardCloses, cardMoves, drawMatchCard, drawTimeLeft, talkUnderCard } from './match-card.js';

const END: LanMatchCard = { kind: 'end', title: 'You won', line: 'Bo gave up.', outcome: 'win' };
const HELD: LanMatchCard = { kind: 'held', title: 'Bo paused', leftMs: 84_000 };

function surface(width: number, height: number, tier: 0 | 1 = 1) {
  return createSurface({ size: { width, height }, caps: { glyphTier: tier, pixelModes: ['cell'], colorDepth: 'truecolor' }, measure: createGlyphMeasure() });
}
const ctx = (over: Partial<DrawCtx> = {}): DrawCtx => ({ timeMs: 0, theme: DUCK, reducedMotion: false, ...over }) as DrawCtx;

function drawn(card: LanMatchCard, width: number, height: number, tier: 0 | 1 = 1, age = 5000): string {
  const view = surface(width, height, tier);
  drawMatchCard(view, ctx(), card, age, new PixelPainter());
  return view.toText();
}

describe('the cards over a match', () => {
  it('say how it ended and lead to the table; who holds it and for how long', () => {
    for (const [w, h] of [[160, 48], [100, 30], [80, 24], [60, 20], [40, 12]] as const) {
      for (const tier of [0, 1] as const) {
        const end = drawn(END, w, h, tier);
        expect(end, `${w}x${h}`).toContain('Bo gave up.');
        expect(end, `${w}x${h}`).toContain('Back to the table');
        const held = drawn(HELD, w, h, tier);
        expect(held, `${w}x${h}`).toContain('1:24');
        expect(held, `${w}x${h}`).not.toContain('Back to the table');
      }
    }
    // Titles are pictures where there is room, words where there is not.
    expect(drawn(END, 80, 24, 0)).toContain('You won');
    expect(drawn(HELD, 40, 12)).toContain('Bo paused');
  });

  it('both players talk under the card, not dim and not covered; the chat opens from there, away from the card', () => {
    const says = (seat: number, name: string, text: string): TalkView => ({ seat, name, who: 'friend', mood: 'win', text, shown: text.length, thinking: false, ageMs: 900 });
    for (const [w, h] of [[160, 48], [100, 30], [80, 24], [60, 20]] as const)
      for (const card of [END, HELD]) {
        const at = `${w}x${h} ${card.kind}`;
        const place: { rect?: Rect; opens?: string | undefined } = {};
        const me: OwnTalkView = { ...says(0, 'Ada', ''), key: '/', placed: (rect, opens) => void Object.assign(place, { rect, opens }) };
        const under = (own: OwnTalkView): string[] => {
          const view = surface(w, h);
          drawMatchCard(view, ctx(), card, 5000, new PixelPainter(), true);
          const before = view.toText().split('\n');
          expect(talkUnderCard(view, { theme: DUCK, talk: says(1, 'Bo', 'Good game!'), me: own }, card, false), at).toBe(true);
          expect(view.toText().split('\n'), at).toEqual(before);
          talkUnderCard(view, { theme: DUCK, talk: says(1, 'Bo', 'Good game!'), me: own }, card);
          const after = view.toText().split('\n');
          // One row of its own, with nothing of the card in it.
          const changed = after.flatMap((l, y) => (l === before[y] ? [] : [y]));
          expect(changed, at).toHaveLength(1);
          expect(before[changed[0]!]!.trim(), at).toBe('');
          // The quick chat has its rows below that, wherever the window has them at all.
          if (h >= 24) expect(h - changed[0]! - 1, at).toBeGreaterThanOrEqual(quickChatRows(view));
          return [after[changed[0]!]!];
        };
        expect(under(me)[0], at).toMatch(/Bo: Good game!.* \/ +Chat/);
        expect(place.opens, at).toBe('down');
        delete place.opens;
        expect(under({ ...me, text: 'Good game!', shown: 10 })[0], at).toMatch(/Bo: Good game!.*You: Good game!/);
        expect(place.opens, at).toBe('down');
      }
    // No room under it: the game keeps the words.
    expect(talkUnderCard(surface(40, 12), { theme: DUCK, me: { ...says(0, 'Ada', ''), key: '/' } }, END)).toBe(false);
  });

  it('an end card offers its button when a key works, and keeps its size until then', () => {
    for (const [w, h] of [[160, 48], [80, 24], [40, 12]] as const)
      for (const tier of [0, 1] as const) {
        const early = drawn(END, w, h, tier, CARD_CLOSES_MS - 1);
        const late = drawn(END, w, h, tier, CARD_CLOSES_MS);
        expect(early, `${w}x${h}`).not.toContain('Back to the table');
        expect(late, `${w}x${h}`).toContain('Back to the table');
        // The words stand where they stood.
        const row = (text: string): number => text.split('\n').findIndex((l) => l.includes('Bo gave up.'));
        expect(row(early)).toBe(row(late));
      }
    expect(cardCloses(END, CARD_CLOSES_MS - 1)).toBe(false);
    expect(cardCloses(END, CARD_CLOSES_MS)).toBe(true);
    expect(cardCloses(HELD, 60_000)).toBe(false);
  });

  it('grows as one piece: the first frame draws nothing outside its smaller plate', () => {
    const [w, h] = [100, 30];
    const seen = (age: number): Set<string> => {
      const view = surface(w, h);
      view.fill({ x: 0, y: 0, width: w, height: h }, { bg: 0x123456 });
      drawMatchCard(view, ctx({ reducedMotion: false }), HELD, age, new PixelPainter());
      const ground = view.pixelAt(0, 0);
      const out = new Set<string>();
      for (let y = 0; y < 2 * h; y++) for (let x = 0; x < w; x++) if (view.pixelAt(x, y) !== ground) out.add(`${x},${y}`);
      return out;
    };
    const span = (cells: Set<string>): number => Math.max(...[...cells].map((c) => Number(c.split(',')[0]))) - Math.min(...[...cells].map((c) => Number(c.split(',')[0])));
    expect(span(seen(0))).toBeLessThanOrEqual(span(seen(5000)) - 7);
  });

  it('a long name is cut, never the window', () => {
    const long = { ...END, title: `${'Wilhelmina '.repeat(4)}won`, line: `${'Wilhelmina '.repeat(4)}ran out of time.` };
    for (const tier of [0, 1] as const) expect(drawn(long, 60, 20, tier)).toContain('Back to the table');
  });

  it('its words can be read in every theme', () => {
    for (const theme of BUILTIN_THEMES) {
      const view = surface(80, 24);
      drawMatchCard(view, ctx({ theme: theme.tokens }), END, 5000, new PixelPainter());
      for (const words of ['Bo gave up.', 'Back to the table']) {
        const lines = view.toText().split('\n');
        const y = lines.findIndex((l) => l.includes(words));
        const cell = view.cellAt([...lines[y]!.slice(0, lines[y]!.indexOf(words))].length, y)!;
        expect(contrastRatio(cell.fg, cell.bg), `${theme.id}: ${words}`).toBeGreaterThanOrEqual(TEXT_CONTRAST);
      }
    }
  });

  it('come to rest: paper falls for a win only, and nothing moves with reduced motion', () => {
    expect(cardMoves(END, 1000, false)).toBe(true);
    expect(cardMoves(END, 3000, false)).toBe(false);
    expect(cardMoves(HELD, 1000, false)).toBe(false);
    expect(cardMoves(END, 0, true)).toBe(false);
  });

  it('the seconds left stand beside what the game wrote at the top', () => {
    const at = (busy: string): number => {
      const view = surface(60, 20);
      view.text(0, 0, busy, { fg: DUCK.text.primary }, 60);
      drawTimeLeft(view, ctx(), 16, true);
      return view.toText().split('\n')[0]!.indexOf('0:16');
    };
    expect(at('')).toBe(28);
    expect(at(`${' '.repeat(20)}YOU ooo   ooo BO`)).toBe(54);
    expect(at(`${' '.repeat(20)}YOU ooo   ooo BO${' '.repeat(18)}Round`)).toBe(2);
    expect(at('x'.repeat(60))).toBe(28);
  });
});
