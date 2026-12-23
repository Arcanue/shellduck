/** The opponent's picture and speech bubble: what fits where, on every kind of terminal. */

import { describe, expect, it } from 'vitest';
import type { ColorDepth, DuckStageId, GlyphTier, OwnTalkView, PixelMode, Rect, RenderCtx, RootSurface, TalkView } from '../contracts/index.js';
import { DUCK_THEME } from '../app/theme.js';
import { createSurface } from '../render/surface.js';
import { defaultMeasure } from '../render/text-measure.js';
import { PORTRAIT_SIZE, portrait } from './rival-art.js';
import { duckPortrait } from './duck-art.js';
import { MIN_TEXT, OWN_LINE, OWN_WORDS, TALK_FACE, TALK_LINES, drawAcross, drawOwnTalk, drawOwnTalkFace, drawOwnTalkLabel, drawTalk, drawTalkFace, drawTalkLabel, fitTalk, talkAcross, talkBeside, talkHeight, talkLayout, versusPlaces, wrapTalk } from './talk-bubble.js';
import { QUICK_SAYS } from './quick-says.js';

const LINE = 'Okay, that rook stung. Do it again and I will tell my mother…';
const said = (over: Partial<TalkView> = {}): TalkView => ({ seat: 1, name: 'Claude', who: 'claude', mood: 'lost', text: LINE, shown: LINE.length, thinking: false, ageMs: 9000, ...over });

function surface(width: number, height: number, colorDepth: ColorDepth = 'truecolor', glyphTier: GlyphTier = 2): RootSurface {
  const pixelModes: PixelMode[] = glyphTier >= 1 ? ['cell', 'half'] : ['cell'];
  return createSurface({ size: { width, height }, caps: { colorDepth, glyphTier, pixelModes }, measure: defaultMeasure });
}
const ctx = (talk: TalkView | undefined, reducedMotion = false, tokens = DUCK_THEME.tokens): Pick<RenderCtx, 'talk' | 'theme' | 'reducedMotion' | 'seats'> => ({ theme: tokens, reducedMotion, seats: [], ...(talk === undefined ? {} : { talk }) });
const rows = (s: ReturnType<typeof surface>): string[] =>
  Array.from({ length: s.height }, (_, y) =>
    Array.from({ length: s.width }, (__, x) => s.cellAt(x, y)?.glyph || ' ')
      .join('')
      .replace(/[\u2580-\u259f]/g, ' '),
  );
const words = (s: ReturnType<typeof surface>): string => rows(s).join(' ').replace(/\s+/g, ' ').trim();
/** Everything on the surface, to compare two pictures. */
const picture = (s: ReturnType<typeof surface>): string => JSON.stringify(Array.from({ length: s.width * s.height }, (_, i) => s.cellAt(i % s.width, Math.floor(i / s.width))));

describe('what fits', () => {
  it('goes from head and shoulders down to nothing', () => {
    expect(talkLayout(33, 20).form).toBe('bust');
    expect(talkLayout(33, 12).form).toBe('face');
    expect(talkLayout(22, 20).form).toBe('face');
    expect(talkLayout(37, 6).form).toBe('side');
    expect(talkLayout(22, 6).form).toBe('bubble');
    expect(talkLayout(33, 1).form).toBe('line');
    expect(talkLayout(10, 20).form).toBe('none');
    expect(talkLayout(33, 0).form).toBe('none');
    // A narrow place with room below has more, shorter lines, so that a joke keeps its second half.
    expect(talkLayout(17, 18)).toMatchObject({ form: 'face', text: 15, lines: 5 });
    expect(talkLayout(17, 11)).toMatchObject({ form: 'face', lines: 4 });
    expect(talkLayout(33, 18).lines).toBe(TALK_LINES);
    // Without half blocks or colours: the words alone, on as many lines as a bubble has.
    expect(talkLayout(33, 20, false)).toMatchObject({ form: 'line', lines: TALK_LINES });
  });

  it('stays inside its place in every size, and takes the rows it said', () => {
    for (let w = 1; w <= 40; w++) {
      for (let h = 1; h <= 16; h++) {
        const lay = talkLayout(w, h);
        for (const r of [lay.face, lay.bubble]) {
          if (r === undefined) continue;
          expect(r.x + r.width, `${w}x${h}`).toBeLessThanOrEqual(w);
          expect(r.y + r.height, `${w}x${h}`).toBeLessThanOrEqual(h);
        }
        expect(talkHeight(surface(1, 1), w, h)).toBeLessThanOrEqual(h);
      }
    }
  });
});

describe('the bubble', () => {
  it('draws the whole line inside its place and nothing outside it', () => {
    for (const below of [false, true]) {
      for (const [w, h] of [[34, 13], [22, 10], [36, 5], [22, 5]] as const) {
        const s = surface(60, 30);
        const clean = surface(60, 30);
        s.clear({ bg: DUCK_THEME.tokens.surface.base });
        clean.clear({ bg: DUCK_THEME.tokens.surface.base });
        drawTalk(s, { x: 10, y: 8, width: w, height: h }, ctx(said()), { below });
        for (let y = 0; y < 30; y++) for (let x = 0; x < 60; x++) if (x < 10 || y < 8 || x >= 10 + w || y >= 8 + h) expect(s.cellAt(x, y)).toEqual(clean.cellAt(x, y));
        expect(words(s)).toContain('Okay, that rook');
      }
    }
  });

  it('keeps the picture where it is whether something is said or not', () => {
    const at = { x: 0, y: 0, width: 34, height: 13 };
    const talking = surface(34, 13);
    const silent = surface(34, 13);
    drawTalk(talking, at, ctx(said()));
    drawTalk(silent, at, ctx(said({ text: '', shown: 0, ageMs: 0 })));
    // The tail of the bubble reaches into the last rows of the tile; the head above is the same.
    for (let y = 0; y < 6; y++) for (let x = 0; x < 34; x++) expect(talking.cellAt(x, y)).toEqual(silent.cellAt(x, y));
    expect(words(silent)).toBe('');
  });

  it('types the line out in a bubble that has its full size at once', () => {
    const some = surface(34, 13);
    const all = surface(34, 13);
    drawTalk(some, { x: 0, y: 0, width: 34, height: 13 }, ctx(said({ shown: 5 })));
    drawTalk(all, { x: 0, y: 0, width: 34, height: 13 }, ctx(said()));
    expect(words(some)).toBe('Okay,');
    expect(words(all)).toBe(LINE);
    for (let x = 0; x < 34; x++) expect(some.cellAt(x, 11)?.bg).toBe(all.cellAt(x, 11)?.bg);
  });

  it('stands still with reduced motion, at any age', () => {
    const at = { x: 0, y: 0, width: 34, height: 13 };
    const seen = new Set<string>();
    const moving = new Set<string>();
    for (let ageMs = 0; ageMs < 1500; ageMs += 60) {
      const s = surface(34, 13);
      const m = surface(34, 13);
      drawTalk(s, at, ctx(said({ mood: 'win', ageMs }), true));
      drawTalk(m, at, ctx(said({ mood: 'win', ageMs })));
      seen.add(picture(s));
      moving.add(picture(m));
    }
    expect(seen.size).toBe(1);
    expect(moving.size).toBeGreaterThan(2);
  });

  it('has the words on every terminal, and plain signs where there are no others', () => {
    for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
      for (const tier of [0, 1, 2, 3] as const) {
        const s = surface(34, 13, depth, tier);
        drawTalk(s, { x: 0, y: 0, width: 34, height: 13 }, ctx(said(), false, depth === '16' ? (DUCK_THEME.tokens16 ?? DUCK_THEME.tokens) : DUCK_THEME.tokens));
        expect(words(s), `${depth}, tier ${tier}`).toBe(tier === 0 ? LINE.replace('…', '...') : LINE);
        if (tier === 0) expect(rows(s).join('')).toMatch(/^[\x20-\x7e]*$/);
      }
    }
  });

  it('puts a single line on a strip, where the game wants it but never outside', () => {
    const at = (centre: number): string => {
      const s = surface(60, 1);
      drawTalk(s, { x: 0, y: 0, width: 60, height: 1 }, ctx(said({ text: 'Respect.', shown: 8 })), { centre });
      return rows(s)[0]!;
    };
    expect(at(30).indexOf('Respect.')).toBe(26);
    expect(at(0).indexOf('Respect.')).toBe(1);
    expect(at(60).trimEnd()).toHaveLength(59);
  });

  it('draws nothing when nobody talks', () => {
    const s = surface(34, 13);
    const was = picture(s);
    drawTalk(s, { x: 0, y: 0, width: 34, height: 13 }, ctx(undefined));
    drawTalk(s, { x: 0, y: 0, width: 0, height: 0 }, ctx(said()));
    expect(picture(s)).toBe(was);
  });
});

describe('wrapTalk', () => {
  const view = { measure: defaultMeasure };
  it('breaks between words, and cuts what does not fit with an ellipsis', () => {
    expect(wrapTalk(view, 'Knock knock. Check.', 12, 3)).toEqual(['Knock knock.', 'Check.']);
    expect(wrapTalk(view, 'one two three four five six', 8, 2)).toEqual(['one two', 'three f…']);
    expect(wrapTalk(view, 'Donaudampfschifffahrt', 10, 3)).toEqual(['Donaudamp…']);
    expect(wrapTalk(view, '', 10, 3)).toEqual([]);
  });
});

describe('fitTalk', () => {
  const view = { measure: defaultMeasure };
  it('says the whole sentences that fit rather than half of one more', () => {
    expect(fitTalk(view, 'The middle. Of course. Everybody wants the middle.', 13, 3)).toEqual(['The middle.', 'Of course.']);
    expect(fitTalk(view, "Good luck! You'll need it. Kidding.", 13, 1)).toEqual(['Good luck!']);
    expect(fitTalk(view, 'Let me think\u2026 1,190,814 ways this could go.', 13, 1)).toEqual(['Let me think\u2026']);
    // All of it where it fits, and the start of a sentence that never does.
    expect(fitTalk(view, 'Knock knock. Check.', 12, 3)).toEqual(['Knock knock.', 'Check.']);
    expect(fitTalk(view, 'A sentence without an end or a stop', 13, 1)).toEqual(['A sentence w\u2026']);
  });
});

describe('beside a board', () => {
  it('stands to the right of it, never on it or outside the view', () => {
    for (let width = 40; width <= 170; width++) {
      for (const w of [30, 44, 80]) {
        const board = { x: Math.max(0, (width - w) >> 1), y: 2, width: w, height: 20 };
        const at = talkBeside(surface(width, 24), board, 0);
        if (at === undefined) continue;
        expect(at.x, `${width} columns, a board of ${w}`).toBeGreaterThan(board.x + w);
        expect(at.x + at.width).toBeLessThan(width);
        expect(at.y + at.height).toBeLessThanOrEqual(board.y + board.height);
      }
    }
  });

  it('has a face and a bubble at 80 columns with the sessions strip open, and a row over the board where the margin is too narrow', () => {
    const at = talkBeside(surface(77, 23), { x: 16, y: 2, width: 44, height: 21 }, 0)!;
    expect(at).toMatchObject({ x: 61, y: 2, width: MIN_TEXT + 2 });
    expect(talkLayout(at.width, at.height).form).toBe('face');
    expect(talkBeside(surface(60, 24), { x: 6, y: 3, width: 48, height: 20 }, 2)).toEqual({ x: 0, y: 1, width: 60, height: 1 });
    expect(talkBeside(surface(60, 24), { x: 6, y: 0, width: 48, height: 20 }, 0)).toBeUndefined();
  });
});

describe('the label', () => {
  const at = { x: 10, y: 3, width: 40, height: 3 };
  const label = (over: Partial<TalkView>, options: Parameters<typeof drawTalkLabel>[3], area = at, depth: ColorDepth = 'truecolor', tier: GlyphTier = 2): RootSurface => {
    const s = surface(60, 9, depth, tier);
    drawTalkLabel(s, area, ctx(said(over)), options);
    return s;
  };
  const SHORT = { text: 'Toast. I hear toast.', shown: 20 };

  it('sits at the plate it belongs to, with a tail to it', () => {
    const left = label(SHORT, { toward: 'left' });
    expect(rows(left)[3]!.indexOf('Toast.')).toBe(12);
    expect(left.cellAt(10, 3)?.glyph).toMatch(/[\u2580\u2584]/);
    const right = label(SHORT, { toward: 'right' });
    expect(rows(right)[3]!.trimEnd()).toHaveLength(48);
    expect(right.cellAt(49, 3)?.glyph).toMatch(/[\u2580\u2584]/);
  });

  it('says who talks where no plate does, from the first letter on', () => {
    const s = label({ ...SHORT, shown: 0 }, { centre: 30 });
    expect(words(s)).toBe('Claude:');
    expect(words(label(SHORT, { centre: 30 }))).toBe('Claude: Toast. I hear toast.');
    // In the middle of its rows.
    expect(rows(s)[4]).toContain('Claude:');
  });

  it('says whole sentences or nothing', () => {
    expect(words(label(SHORT, { toward: 'left' }, { ...at, width: 17, height: 1 }))).toBe('Toast.');
    expect(words(label({ text: 'Something long without a stop in it', shown: 35 }, { toward: 'left' }, { ...at, width: 20, height: 1 }))).toBe('');
    expect(words(label(SHORT, { toward: 'left' }, { ...at, width: 9 }))).toBe('');
    expect(words(label({ text: '', shown: 0 }, { centre: 30 }))).toBe('');
  });

  it('stays inside its place, on every terminal', () => {
    for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
      for (const tier of [0, 1, 2, 3] as const) {
        for (const options of [{ toward: 'left' }, { toward: 'right' }, { centre: 0 }, { centre: 60 }] as const) {
          for (let width = 1; width <= 40; width += 3) {
            const s = label({}, options, { ...at, width }, depth, tier);
            const clean = surface(60, 9, depth, tier);
            for (let y = 0; y < 9; y++) for (let x = 0; x < 60; x++) if (x < 10 || y < 3 || y >= 6 || x >= 10 + width) expect(s.cellAt(x, y), `${depth} ${tier} ${width}`).toEqual(clean.cellAt(x, y));
            if (width === 40) expect(words(s)).toContain('that rook stung');
          }
        }
      }
    }
  });
});

describe('the portraits', () => {
  const poses = [{}, { eyes: 'up' }, { eyes: 'shut' }, { open: true }] as const;
  it('have their size for everybody, and move an eye or the bill and nothing else', () => {
    for (const id of ['local', 'claude', 'codex', 'somebody.new', 'x']) {
      for (const size of ['face', 'bust'] as const) {
        const { width, height } = PORTRAIT_SIZE[size];
        const plain = portrait(id, size);
        for (const pose of poses) {
          const s = portrait(id, size, pose);
          expect(s.length).toBe(height + 2);
          for (const r of s) expect(r.length, `${id} ${size}`).toBe(width);
          const changed = s.reduce((n, r, y) => n + [...r].filter((ch, x) => ch !== plain[y]![x]).length, 0);
          expect(changed).toBeLessThanOrEqual(20);
          if (Object.keys(pose).length > 0) expect(changed, `${id} ${size} ${JSON.stringify(pose)}`).toBeGreaterThan(0);
        }
        expect(portrait(id, size, { eyes: 'shut' }).join('')).not.toMatch(/[Ee]/);
      }
    }
  });
});

describe("the player's own duck", () => {
  const own = (over: Partial<OwnTalkView> = {}): OwnTalkView => ({ seat: 0, name: 'You', who: 'you', duck: { stage: 'grown', breed: 'mallard' }, mood: 'calm', text: '', shown: 0, thinking: false, ageMs: 9000, key: '/', ...over });
  const mine = (me: OwnTalkView) => ({ theme: DUCK_THEME.tokens, reducedMotion: false, seats: [], me });

  it('has a portrait in every stage, in both sizes, on the frame of the others', () => {
    for (const stage of ['egg', 'duckling', 'fledgling', 'grown', 'seasoned', 'legend'] satisfies DuckStageId[]) {
      for (const size of ['face', 'bust'] as const) {
        const ahead = duckPortrait({ stage }, size);
        expect(ahead).toHaveLength(PORTRAIT_SIZE[size].height + 2);
        for (const row of ahead) expect(row).toHaveLength(PORTRAIT_SIZE[size].width);
        const shown = ahead.slice(0, PORTRAIT_SIZE[size].height).join('');
        expect(shown).toMatch(/E/);
        expect(shown).toMatch(/O/);
        expect(duckPortrait({ stage }, size, { eyes: 'shut' }).join('')).not.toMatch(/e/);
        expect(duckPortrait({ stage }, size, { open: true })).not.toEqual(ahead);
      }
    }
  });

  it('shows the key of the quick chat while it is silent, and says where it stands', () => {
    for (const [w, h] of [[36, 13], [36, 5], [20, 10], [20, 3], [30, 1]] as const) {
      const s = surface(w, h);
      let at: Rect | undefined;
      drawOwnTalk(s, { x: 0, y: 0, width: w, height: h }, mine(own({ placed: (r) => (at = r) })));
      expect(words(s), `${w}x${h}`).toContain('/ Chat');
      expect(at, `${w}x${h}`).toBeDefined();
      expect(at!.x + at!.width).toBeLessThanOrEqual(w);
      expect(at!.y + at!.height).toBeLessThanOrEqual(h);
    }
    const talking = surface(36, 13);
    drawOwnTalk(talking, { x: 0, y: 0, width: 36, height: 13 }, mine(own({ text: 'Good luck!', shown: 10 })));
    expect(words(talking)).toBe('Good luck!');
  });

  it('shows an emote as a picture where there is room, and as words elsewhere', () => {
    const said = own({ text: 'Ha ha!', shown: 6, emote: 'laugh' });
    const big = surface(36, 13);
    drawOwnTalk(big, { x: 0, y: 0, width: 36, height: 13 }, mine(said));
    expect(words(big)).toBe('');
    const low = surface(36, 1);
    drawOwnTalk(low, { x: 0, y: 0, width: 36, height: 1 }, mine(said));
    expect(words(low)).toBe('Ha ha!');
    const mono = surface(36, 13, 'mono');
    drawOwnTalk(mono, { x: 0, y: 0, width: 36, height: 13 }, mine(said));
    expect(words(mono)).toBe('Ha ha!');
    const label = surface(36, 3);
    drawOwnTalkLabel(label, { x: 0, y: 0, width: 36, height: 3 }, mine(said), { toward: 'left' });
    expect(words(label)).toBe('Ha ha!');
  });

  it('shares a column with the opponent, both in the same form', () => {
    const view = surface(40, 48);
    for (let height = 1; height <= 48; height++) {
      const { them, me } = versusPlaces(view, { x: 2, y: 0, width: 37, height });
      if (me === undefined) continue;
      expect(me.height).toBe(them!.height);
      expect(them!.y + them!.height).toBeLessThan(me.y);
      expect(me.y + me.height).toBe(height);
      expect(talkLayout(37, me.height).form).toBe(talkLayout(37, them!.height).form);
    }
    expect(talkLayout(37, versusPlaces(view, { x: 0, y: 0, width: 37, height: 40 }).me!.height).form).toBe('bust');
  });

  it('looks the other way as a mirror image, with its words in front of it', () => {
    for (const [w, h] of [[36, 13], [20, 10], [36, 5]] as const) {
      const area = { x: 0, y: 0, width: w, height: h };
      const right = surface(w, h);
      const left = surface(w, h);
      drawTalk(right, area, ctx(said({ text: '', shown: 0 })));
      drawTalk(left, area, ctx(said({ text: '', shown: 0 })), { looks: 'left', align: 'right' });
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) expect(left.cellAt(w - 1 - x, y)?.fg, `${w}x${h} at ${x},${y}`).toEqual(right.cellAt(x, y)?.fg);
      const talking = surface(w, h);
      drawTalk(talking, area, ctx(said({ text: 'Nice move!', shown: 10 })), { looks: 'left', align: 'right' });
      expect(words(talking)).toBe('Nice move!');
    }
    // Side by side the picture is behind its words: to their left when it looks right.
    const row = (looks: 'left' | 'right'): number => {
      const s = surface(36, 5);
      drawTalk(s, { x: 0, y: 0, width: 36, height: 5 }, ctx(said({ text: 'Oops!', shown: 5 })), { looks, align: looks === 'left' ? 'right' : 'left' });
      return Math.max(...rows(s).map((r) => r.indexOf('Oops!')));
    };
    expect(row('right')).toBeGreaterThan(TALK_FACE.width);
    expect(row('left')).toBeLessThan(36 - TALK_FACE.width);
  });

  it('sits across the board from the opponent, on the side of its name, in the same form', () => {
    const board = { x: 40, y: 3, width: 60, height: 30 };
    const view = surface(140, 40);
    for (const seat of [0, 1]) {
      const { them, me } = talkAcross(view, board, seat, [2], [34]);
      expect([me!.width, me!.height]).toEqual([them!.width, them!.height]);
      expect(them!.y).toBe(board.y);
      expect(me!.y + me!.height).toBe(board.y + board.height);
      const [left, right] = seat === 0 ? [me!, them!] : [them!, me!];
      expect(left.x).toBeGreaterThanOrEqual(0);
      expect(left.x + left.width).toBeLessThan(board.x);
      expect(right.x).toBeGreaterThan(board.x + board.width - 1);
      expect(right.x + right.width).toBeLessThanOrEqual(view.width);
    }
    // No margins: a line over the board and one under it, where the view has them.
    const narrow = surface(66, 34);
    expect(talkAcross(narrow, { ...board, x: 3 }, 0, [-1, 2], [34, 33])).toEqual({ them: { x: 0, y: 2, width: 66, height: 1 }, me: { x: 0, y: 33, width: 66, height: 1 } });
    expect(talkAcross(narrow, { ...board, x: 3 }, 0, [-1], [34])).toEqual({});
  });

  it('keeps every picture whole and free of words: they may wear a hat', () => {
    const board = { x: 40, y: 3, width: 60, height: 30 };
    const base = { theme: DUCK_THEME.tokens, reducedMotion: true, seats: [] };
    const talk = said({ text: 'Good luck!', shown: 10, mood: 'calm' });
    for (const seat of [0, 1]) {
      for (const width of [18, 24, 40]) {
        const at = { ...board, x: width };
        const view = (): RootSurface => surface(at.width + 2 * width, 40);
        const places = talkAcross(view(), at, seat, [2], [34]);
        let spot: Rect | undefined;
        const silent = view();
        drawAcross(silent, places, seat, { ...base, talk: { ...talk, seat: 1 - seat, text: '', shown: 0 }, me: own({ seat, placed: (r) => (spot = r) }) });
        const talking = view();
        drawAcross(talking, places, seat, { ...base, talk: { ...talk, seat: 1 - seat }, me: own({ seat, text: 'Good game!', shown: 10 }) });
        expect(words(talking)).toContain('Good luck!');
        expect(words(talking)).toContain('Good game!');
        // The rows of the head, from its first: the same with words and without.
        const { height } = PORTRAIT_SIZE[talkLayout(places.me!.width, places.me!.height).form === 'bust' ? 'bust' : 'face'];
        const cells = height / 2;
        for (const [who, top] of [['them', places.them!.y], ['me', places.me!.y + places.me!.height - cells]] as const) {
          const other: string[] = [];
          for (let y = top; y < top + cells - 1; y++) for (let x = 0; x < silent.width; x++) if (JSON.stringify(talking.cellAt(x, y)) !== JSON.stringify(silent.cellAt(x, y))) other.push(`${x},${y - top}`);
          // At most the tip of the tail, in the first row and past the bill.
          expect(other.length, `${who} in seat ${seat}, margin ${width}: ${other.join(' ')}`).toBeLessThanOrEqual(who === 'me' ? 1 : 0);
        }
        expect(spot).toBeDefined();
      }
    }
  });

  it('shows a face alone, which an emote takes the place of', () => {
    const s = surface(TALK_FACE.width, TALK_FACE.height);
    let at: Rect | undefined;
    const face = drawOwnTalkFace(s, 0, 0, mine(own({ placed: (r) => (at = r) })));
    expect(face).toEqual({ x: 0, y: 0, ...TALK_FACE });
    expect(at).toEqual(face);
    const laughing = surface(TALK_FACE.width, TALK_FACE.height);
    drawOwnTalkFace(laughing, 0, 0, mine(own({ text: 'Ha ha!', shown: 6, emote: 'laugh' })));
    expect(picture(laughing)).not.toBe(picture(s));
    // No pictures, nobody there: nothing, and no place.
    expect(drawOwnTalkFace(surface(14, 5, 'mono'), 0, 0, mine(own()))).toBeUndefined();
    expect(drawTalkFace(s, 0, 0, ctx(undefined))).toBeUndefined();
  });

  it('has a label under its plate, and none where its longest words would not fit', () => {
    for (const { text } of QUICK_SAYS) expect(text.length + 2).toBeLessThanOrEqual(OWN_WORDS);
    const label = (width: number, height: number, me: Partial<OwnTalkView>): { s: RootSurface; at: Rect | undefined } => {
      const s = surface(30, 4);
      let at: Rect | undefined;
      drawOwnTalkLabel(s, { x: 2, y: 1, width, height }, mine(own({ ...me, placed: (r) => (at = r) })), { toward: 'up' });
      return { s, at };
    };
    // The chip stands where the words will, one row down when there is a row for the tail.
    expect(rows(label(20, 2, {}).s)[2]!.slice(2)).toMatch(/^ \/ {2}Chat/);
    expect(rows(label(20, 1, {}).s)[1]!.slice(2)).toMatch(/^ \/ {2}Chat/);
    expect(label(20, 2, {}).at).toMatchObject({ x: 2, y: 2, height: 1 });
    expect(rows(label(20, 2, { text: 'Let me think…', shown: 13 }).s)[2]!.indexOf('Let me think…')).toBe(3);
    expect(words(label(OWN_WORDS, 2, {}).s)).toBe('');
    expect(label(OWN_WORDS, 2, {}).at).toBeUndefined();
    expect(words(label(OWN_WORDS + 1, 1, { text: 'Let me think…', shown: 13 }).s)).toBe('Let me think…');
  });

  it('has a label at the right end of its place, and "You" before the words where there is no plate', () => {
    const s = surface(40, 2);
    drawOwnTalkLabel(s, { x: 0, y: 0, width: 40, height: 1 }, mine(own({ text: 'Quack!', shown: 6 })), { toward: 'up', align: 'right' });
    expect(rows(s)[0]).toBe(' '.repeat(33) + 'Quack! ');
    // The name a friend's screen has for the player is not the one here.
    const line = (width: number, tier: GlyphTier): string => {
      const at = surface(40, 1, 'truecolor', tier);
      drawOwnTalkLabel(at, { x: 0, y: 0, width, height: 1 }, mine(own({ name: 'Marguerite', text: 'Let me think…', shown: 15 })), { centre: 0 });
      return words(at);
    };
    expect(line(OWN_LINE, 2)).toBe('You: Let me think…');
    // Without a sign for the three dots the words go without them, not unsaid.
    expect(line(OWN_LINE, 0)).toBe('You: Let me think');
    expect(line(OWN_LINE - 1, 2)).toBe('');
  });
});
