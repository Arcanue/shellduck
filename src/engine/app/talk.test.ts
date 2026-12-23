import { describe, expect, it } from 'vitest';
import type { TalkCue, TalkView } from '../contracts/index.js';
import { READ_MS, TALK_MOTION_MS, THINK_AFTER_MS, THINK_LINE_MS, createTalker, talkerFor, talkingSeat, type Talker } from './talk.js';

const LINES = ['one {piece}', 'two {piece}', 'three {piece}'];
const cue = (id: string, more: Partial<TalkCue> = {}): TalkCue => ({ id, mood: 'took', lines: LINES, words: { piece: 'rook' }, big: true, ...more });
const thinking = { lines: ['Counting {n} futures', 'Hmm, {n}', 'No number here'], from: 1000, pace: 5000 };

/** A talker with a predictable "random" (it cycles through `values`). */
function talker(values: readonly number[] = [0], more: { resumed?: boolean } = {}): Talker {
  let i = 0;
  return createTalker({ seat: 1, name: 'Bot', who: 'local', random: () => values[i++ % values.length]!, ...more });
}

const numberIn = (text: string): number => Number(/\d[\d,]*/.exec(text)![0].replaceAll(',', ''));

/** The view long after the line began. */
const settled = (t: Talker, c: TalkCue, now: number): TalkView => {
  t.view(c, now, false);
  return t.view(c, now + 3000, false)!;
};

describe('who talks', () => {
  const you = { kind: 'local', name: 'You' } as const;
  const bot = { kind: 'bot', name: 'Bot', level: 'normal' } as const;
  const claude = { kind: 'provider', name: 'Claude', provider: 'claude' } as const;

  it('is the provider, else the first bot', () => {
    expect(talkingSeat({ mode: 'vs-ai', seats: [you, bot] })).toMatchObject({ seat: 1, name: 'Bot' });
    expect(talkingSeat({ mode: 'vs-ai', seats: [you, bot, claude] })).toMatchObject({ seat: 2, provider: 'claude' });
    expect(talkerFor({ mode: 'vs-ai', seats: [claude, you] })!.view(cue('a'), 0, true)).toMatchObject({ seat: 0, name: 'Claude', who: 'claude' });
    expect(talkerFor({ mode: 'vs-ai', seats: [you, bot] })!.view(cue('a'), 0, true)).toMatchObject({ name: 'Bot', who: 'local' });
  });

  it('is nobody against a person, in a demo or alone', () => {
    expect(talkerFor({ mode: 'lan', seats: [you, bot] })).toBeUndefined();
    expect(talkerFor({ mode: 'vs-ai', seats: [you, { kind: 'remote', name: 'Sam' }, bot] })).toBeUndefined();
    expect(talkerFor({ mode: 'attract', seats: [bot, bot] })).toBeUndefined();
    expect(talkerFor({ mode: 'solo', seats: [you] })).toBeUndefined();
    expect(talkerFor({ mode: 'vs-ai', seats: [bot, bot] })).toBeUndefined();
  });
});

describe('picking a line', () => {
  it('fills in the words', () => {
    expect(settled(talker(), cue('a'), 0).text).toBe('one rook');
  });

  it('uses every line before one comes again, and never the same twice in a row', () => {
    const t = createTalker({ seat: 1, name: 'Bot', who: 'local' });
    const said: string[] = [];
    for (let i = 0; i < 60; i++) said.push(settled(t, cue(`m${i}`), i * 10_000).text);
    expect(new Set(said.slice(0, 3)).size).toBe(3);
    for (let i = 1; i < said.length; i++) expect(said[i]).not.toBe(said[i - 1]);
  });

  it('says one thing per moment, however often it is drawn', () => {
    const t = talker([0, 0.5, 0.9]);
    const first = settled(t, cue('a'), 0).text;
    expect(t.view(cue('a'), 60_000, false)!.text).toBe(first);
  });

  it('always speaks at a big moment and lets some small ones pass', () => {
    const t = createTalker({ seat: 1, name: 'Bot', who: 'local' });
    let calm = 0;
    for (let i = 0; i < 300; i++) if (settled(t, cue(`c${i}`, { big: false, mood: 'calm' }), i * 10_000).ageMs === 3000) calm++;
    expect(calm).toBeGreaterThan(60);
    expect(calm).toBeLessThan(200);
    for (let i = 0; i < 50; i++) expect(settled(t, cue(`b${i}`), 4e6 + i * 10_000).ageMs).toBe(3000);
  });

  it('lets an old line be read before it goes', () => {
    const t = talker([0.99]);
    t.view(cue('a'), 0, false);
    expect(t.view(cue('b', { big: false, mood: 'calm' }), 500, false)!.text).toBe('three rook');
    expect(t.view(cue('b', { big: false, mood: 'calm' }), 500 + READ_MS, false)!.text).toBe('');
  });

  it("takes a quiet line back at once when it waited for you and you moved: 'your move' is not true any more", () => {
    const small = { big: false, mood: 'calm' } as const;
    const said = (mood: TalkCue['mood'], waits: boolean): string => {
      const t = talker([0, 0.99]);
      t.view(cue('a', { mood, ...(waits ? {} : { thinking }) }), 0, false);
      return t.view(cue('b', { ...small, ...(waits ? { thinking } : {}) }), 300, false)!.text;
    };
    expect(said('calm', true)).toBe('');
    // What it said about the game is still true, and so is a word about your move once it has made its own.
    expect(said('threat', true)).toBe('one rook');
    expect(said('calm', false)).toBe('one rook');
  });

  it('says something else when a move was taken back', () => {
    const t = talker();
    t.view(cue('a'), 0, false);
    t.view(cue('b'), 9000, false);
    expect(settled(t, cue('a', { again: ['Rewound.'] }), 20_000).text).toBe('Rewound.');
    // What happens next is new again.
    expect(settled(t, cue('b'), 30_000).text).toBe('three rook');
  });

  it('welcomes you back to a saved match instead of repeating old news', () => {
    expect(settled(talker([0], { resumed: true }), cue('a'), 0).text).toContain('Welcome back');
    expect(settled(talker([0], { resumed: true }), cue('a', { mood: 'win' }), 0).text).toBe('one rook');
    const t = talker([0], { resumed: true });
    t.restart();
    expect(settled(t, cue('a'), 0).text).toBe('one rook');
  });

  it('is gone while nobody sits at the table', () => {
    const t = talker();
    t.view(cue('a'), 0, false);
    expect(t.view(undefined, 100, false)).toBeUndefined();
    expect(t.nextAt(100)).toBeUndefined();
  });
});

describe('typing', () => {
  it('comes out letter by letter, then rests: no more frames are asked for', () => {
    const t = talker();
    const c = cue('a', { lines: ['A line of forty letters, more or less.'] });
    const early = t.view(c, 1000, false)!;
    expect(early.shown).toBeLessThan(5);
    expect(early.text).toHaveLength(38);
    expect(t.nextAt(1000)).toBe(1033);
    let now = 1000;
    let frames = 0;
    for (let at = t.nextAt(now); at !== undefined; at = t.nextAt(now)) {
      now = at;
      t.view(c, now, false);
      if (++frames > 100) break;
    }
    expect(t.view(c, now, false)!.shown).toBe(38);
    expect(now - 1000).toBeLessThan(TALK_MOTION_MS + 100);
    expect(frames).toBeLessThan(50);
  });

  it('is there at once with reduced motion', () => {
    const t = talker();
    const v = t.view(cue('a'), 0, true)!;
    expect(v.shown).toBe(v.text.length);
    expect(t.nextAt(0)).toBeUndefined();
  });
});

describe('thinking', () => {
  const wait = cue('a', { lines: [], thinking });

  it('says nothing about a quick move', () => {
    const t = talker();
    expect(t.view(wait, 0, false)!.text).toBe('');
    expect(t.view(wait, THINK_AFTER_MS - 1, false)!.text).toBe('');
    expect(t.nextAt(0)).toBe(THINK_AFTER_MS);
    expect(t.view(cue('b', { lines: [] }), THINK_AFTER_MS + 10, false)!.text).toBe('');
  });

  it('changes its line every few seconds while the number only climbs', () => {
    const t = createTalker({ seat: 1, name: 'Bot', who: 'local' });
    const numbers: number[] = [];
    const patterns = new Set<string>();
    for (let now = 0; now < 30_000; now += 100) {
      const v = t.view(wait, now, false)!;
      const n = /\d[\d,]*/.exec(v.text)?.[0];
      if (v.shown < v.text.length || !v.thinking) continue;
      patterns.add(v.text.replace(/\d[\d,]*/, 'N'));
      if (n !== undefined) numbers.push(Number(n.replaceAll(',', '')));
    }
    expect(patterns.size).toBe(3);
    expect(numbers.length).toBeGreaterThan(50);
    expect(new Set(numbers).size).toBeGreaterThan(50);
    for (let i = 1; i < numbers.length; i++) expect(numbers[i]!).toBeGreaterThanOrEqual(numbers[i - 1]!);
    expect(numbers[0]!).toBeGreaterThan(1000);
  });

  it('writes big numbers with commas', () => {
    const t = talker();
    t.view(cue('a', { lines: [], thinking: { lines: ['{n}!'], from: 7_214_380, pace: 0 } }), 0, true);
    expect(t.view(cue('a', { lines: [], thinking: { lines: ['{n}!'], from: 7_214_380, pace: 0 } }), 2000, true)!.text).toBe('7,214,380!');
  });

  it('lets what it just said be read first', () => {
    const t = talker();
    const c = cue('a', { thinking });
    expect(t.view(c, 0, false)!.thinking).toBe(false);
    expect(t.view(c, THINK_AFTER_MS + 100, false)!.text).toBe('one rook');
    expect(t.view(c, READ_MS + 300, false)!.thinking).toBe(true);
  });

  it('stops the moment the move is made, and starts a new count for the next', () => {
    const t = talker();
    t.view(wait, 0, false);
    const long = t.view(wait, 9000, false)!;
    expect(long.thinking).toBe(true);
    expect(t.view(cue('b', { lines: [] }), 9100, false)!.text).toBe('');
    t.view(cue('c', { lines: [], thinking }), 20_000, false);
    const fresh = t.view(cue('c', { lines: [], thinking }), 20_000 + THINK_AFTER_MS, false)!;
    expect(fresh.thinking).toBe(true);
    expect(numberIn(long.text)).toBeGreaterThan(100_000);
    expect(numberIn(t.view(cue('c', { lines: [], thinking }), 22_000, false)!.text)).toBeLessThan(20_000);
  });

  it('keeps the number still with reduced motion, but still changes the line', () => {
    const t = talker();
    t.view(wait, 0, true);
    const a = t.view(wait, 2000, true)!.text;
    expect(t.view(wait, 5000, true)!.text).toBe(a);
    expect(t.nextAt(5000)).toBe(2000 + THINK_LINE_MS);
    expect(t.view(wait, 2000 + THINK_LINE_MS, true)!.text).not.toBe(a);
  });
});

describe("the provider's own words", () => {
  it('are said with its move, in place of a built-in line, and once', () => {
    const t = talker();
    t.view(cue('mine', { lines: [], thinking }), 0, false);
    t.say('  Castles are for sleeping. ');
    expect(t.view(cue('mine', { lines: [], thinking }), 100, false)!.text).toBe('');
    expect(settled(t, cue('its'), 200).text).toBe('Castles are for sleeping.');
    expect(settled(t, cue('mine2'), 10_000).text).toBe('one rook');
  });

  it('are not needed: an empty line leaves the built-in one', () => {
    const t = talker();
    t.view(cue('a', { lines: [] }), 0, false);
    t.say('  ');
    expect(settled(t, cue('b'), 100).text).toBe('one rook');
  });

  it('are dropped when the move was taken back', () => {
    const t = talker();
    t.view(cue('a'), 0, false);
    t.view(cue('b'), 5000, false);
    t.say('Too late now.');
    t.view(cue('a'), 9000, false);
    expect(settled(t, cue('c'), 12_000).text).not.toBe('Too late now.');
  });
});
