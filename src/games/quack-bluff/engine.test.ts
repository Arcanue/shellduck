// Quack Bluff through its module: the contract checks, the step's turn and call handling, die loss,
// elimination, who starts next, the end of a match and its one result; house ducks; quips; saves;
// golden replays and determinism; idle; XP; the keys and the mouse wheel.
import { describe, expect, it } from 'vitest';
import type { GameEvent, GameResultEvent, InputEvent, SeatInfo } from '../../engine/contracts/index.js';
import { validateGame } from '../../engine/contracts/index.js';
import { baseXpFor } from '../../engine/game/events.js';
import { canonicalHash, checkDeterminism, runSimulation } from '../../engine/game/sim.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { quackBluff } from './engine.js';
import { QB_GOLDEN, checkGolden } from './golden.js';
import { qbLayout } from './layout.js';
import { QB_META } from './meta.js';
import { QB_KEYMAP, isQbInput } from './module-keymap.js';
import { deserializeQb, serializeQb } from './module-save.js';
import { bubbleText } from './render.js';
import { DEFAULT_TABLE, MAX_QUIP, MAX_THINK, tableSize, type QbGame, type QbInput } from './state.js';
import { CUE, QB_XP, cleanQuip, drainQb, newQb, qbIdle, qbXp, stepQb } from './step.js';

const seats = (n: number, level: 'easy' | 'normal' | 'hard' = 'normal'): SeatInfo[] => Array.from({ length: n }, (_, i) => (i === 0 ? { kind: 'local', name: 'You' } : { kind: 'bot', name: 'Bot', level }));
const by = (player: number, input: QbInput): { player: number; input: QbInput }[] => [{ player, input }];

/** A match of `n` local-controlled seats (no house ducks), in its bidding. */
function table(n: number, seed = 1, options: Record<string, boolean | number> = {}): QbGame {
  const st = newQb(seed, { mode: 'lan', seats: seats(n), options: { table: n, ...options } });
  while (st.phase !== 'bid') stepQb(st, []);
  drainQb(st);
  return st;
}

/** Steps until the verdict of the current reveal has landed, returning the events. */
function toVerdict(st: QbGame): GameEvent[] {
  const out: GameEvent[] = [];
  while (st.phase === 'reveal' && st.call !== null && st.phaseFrames <= st.call.verdictAt) {
    stepQb(st, []);
    out.push(...drainQb(st));
  }
  return out;
}

const plain = (st: QbGame): unknown => JSON.parse(JSON.stringify(st, (_k, v: unknown) => (v instanceof Uint32Array ? [...v] : v)));

describe('quack-bluff module', () => {
  it('passes the contract checks', () => {
    expect(validateGame(quackBluff)).toEqual([]);
    expect(quackBluff.meta).toBe(QB_META);
    for (const cue of quackBluff.events?.cues ?? []) expect(quackBluff.events?.cueFallbacks?.[cue], cue).toBeDefined();
  });

  it('sizes the table from the seats, the option, or four against bots', () => {
    expect(tableSize({ mode: 'vs-ai', seats: seats(2), options: {} })).toBe(DEFAULT_TABLE);
    expect(tableSize({ mode: 'lan', seats: seats(2), options: {} })).toBe(2);
    expect(tableSize({ mode: 'vs-ai', seats: seats(3), options: {} })).toBe(3);
    expect(tableSize({ mode: 'vs-ai', seats: seats(2), options: { table: 6 } })).toBe(6);
    expect(tableSize({ mode: 'vs-ai', seats: seats(5), options: { table: 2 } })).toBe(5);
    expect(tableSize({ mode: 'vs-ai', seats: seats(2), options: { table: 9 } })).toBe(DEFAULT_TABLE);
    const st = newQb(1, { mode: 'vs-ai', seats: seats(2), options: { table: 4 } });
    expect(st.house).toEqual([false, false, true, true]);
    expect(new Set(st.cast).size).toBe(4);
  });

  it('only the seat to move bids or calls, and only legal raises land', () => {
    const st = table(3);
    expect(st.turn).toBe(0);
    stepQb(st, by(1, { kind: 'bid', qty: 2, face: 3 }));
    expect(st.bid).toBeNull();
    stepQb(st, by(0, { kind: 'call' }));
    expect(st.phase).toBe('bid');
    stepQb(st, by(0, { kind: 'bid', qty: 2, face: 1 }));
    expect(drainQb(st)).toContainEqual({ type: 'cue', cue: CUE.bump, volume: 0.6 });
    expect(st.bid).toBeNull();
    stepQb(st, by(0, { kind: 'bid', qty: 2, face: 3 }));
    expect(st.bid).toEqual({ qty: 2, face: 3, by: 0 });
    expect(st.turn).toBe(1);
    stepQb(st, by(1, { kind: 'bid', qty: 2, face: 2 }));
    expect(st.bid?.by).toBe(0);
    stepQb(st, by(1, { kind: 'bid', qty: 16, face: 6 }));
    expect(st.bid?.by).toBe(0);
    stepQb(st, by(1, { kind: 'bid', qty: 2, face: 5 }));
    expect(st.bid).toEqual({ qty: 2, face: 5, by: 1 });
    expect(st.history).toHaveLength(2);
    stepQb(st, by(9, { kind: 'call' }));
    expect(st.phase).toBe('bid');
  });

  it('a Bluff! call reveals, counts, and takes a die from the loser, who starts next', () => {
    const st = table(3, 2);
    st.dice = [
      [1, 2, 3, 3, 6],
      [3, 4, 4, 5, 6],
      [2, 2, 3, 5, 5],
    ];
    stepQb(st, by(0, { kind: 'bid', qty: 4, face: 3 }));
    stepQb(st, by(1, { kind: 'call' }));
    expect(st.phase).toBe('reveal');
    // 3s: two + one + one, plus the wild 1: five. The bid holds; the caller (seat 1) loses a die.
    expect(st.call).toMatchObject({ kind: 'bluff', by: 1, against: 0, count: 5, bidStood: true, loser: 1, gainer: -1 });
    const ev = toVerdict(st);
    expect(st.counts).toEqual([5, 4, 5]);
    expect(ev.filter((e) => e.type === 'cue' && e.cue === CUE.tick)).toHaveLength(5);
    expect(ev).toContainEqual({ type: 'score', player: 1, score: 4 });
    expect(st.starter).toBe(1);
    expect(st.told).toEqual([1, 0, 0]);
    expect(st.honest).toEqual([1, 0, 0]);
    // On to the next round: everyone rolls, seat 1 opens.
    stepQb(st, by(2, { kind: 'next' }));
    expect(st.phase).toBe('roll');
    expect(st.round).toBe(2);
    expect(st.turn).toBe(1);
    expect(st.dice[1]).toHaveLength(4);
  });

  it('a failed bid costs the bidder; without wild ones 1s count only as 1s', () => {
    const st = table(2, 3, { wildOnes: false });
    st.dice = [
      [1, 1, 3, 4, 6],
      [1, 2, 3, 5, 6],
    ];
    stepQb(st, by(0, { kind: 'bid', qty: 3, face: 3 }));
    stepQb(st, by(1, { kind: 'call' }));
    expect(st.call).toMatchObject({ count: 2, bidStood: false, loser: 0 });
    toVerdict(st);
    expect(st.counts).toEqual([4, 5]);
    expect(st.starter).toBe(0);
  });

  it('the exact call: right gives a die back, wrong takes one; the caller starts next', () => {
    const st = table(3, 4);
    st.counts = [5, 3, 5];
    st.dice = [
      [2, 4, 4, 5, 6],
      [1, 4, 6],
      [2, 3, 3, 5, 6],
    ];
    // 4s: two, one, and seat 1's wild 1: exactly four.
    stepQb(st, by(0, { kind: 'bid', qty: 4, face: 4 }));
    stepQb(st, by(1, { kind: 'exact' }));
    expect(st.call).toMatchObject({ kind: 'exact', count: 4, bidStood: true, loser: -1, gainer: 1 });
    toVerdict(st);
    expect(st.counts).toEqual([5, 4, 5]);
    expect(st.starter).toBe(1);
    // Wrong.
    const w = table(3, 4);
    w.dice = [
      [2, 4, 4, 5, 6],
      [1, 4, 6, 6, 6],
      [2, 3, 3, 5, 6],
    ];
    stepQb(w, by(0, { kind: 'bid', qty: 3, face: 6 }));
    stepQb(w, by(1, { kind: 'exact' }));
    expect(w.call).toMatchObject({ kind: 'exact', count: 6, bidStood: false, loser: 1 });
    toVerdict(w);
    expect(w.counts).toEqual([5, 4, 5]);
    expect(w.starter).toBe(1);
    // Turned off: ignored.
    const off = table(3, 4, { exactCall: false });
    stepQb(off, by(0, { kind: 'bid', qty: 3, face: 6 }));
    stepQb(off, by(1, { kind: 'exact' }));
    expect(off.phase).toBe('bid');
  });

  it('elimination, the next starter after an elimination, and one result at the end', () => {
    const st = table(3, 5);
    st.counts = [1, 1, 2];
    st.dice = [[6], [2], [3, 3]];
    // Seat 0 bids 2 3s; seat 1 calls; it holds (two 3s): seat 1 goes out, seat 2 starts.
    stepQb(st, by(0, { kind: 'bid', qty: 2, face: 3 }));
    stepQb(st, by(1, { kind: 'call' }));
    toVerdict(st);
    expect(st.counts).toEqual([1, 0, 2]);
    expect(st.out).toEqual([1]);
    expect(st.starter).toBe(2);
    stepQb(st, by(0, { kind: 'next' }));
    while (st.phase !== 'bid') stepQb(st, []);
    drainQb(st);
    expect(st.turn).toBe(2);
    st.dice = [[4], [], [5, 5]];
    stepQb(st, by(2, { kind: 'bid', qty: 1, face: 4 }));
    // Seat 1 is out: the turn skips it.
    expect(st.turn).toBe(0);
    stepQb(st, by(1, { kind: 'bid', qty: 2, face: 4 }));
    expect(st.bid?.by).toBe(2);
    stepQb(st, by(0, { kind: 'bid', qty: 3, face: 4 }));
    stepQb(st, by(2, { kind: 'call' }));
    const ev = toVerdict(st);
    expect(st.phase).toBe('over');
    expect(st.winner).toBe(2);
    const results = ev.filter((e): e is GameResultEvent => e.type === 'result');
    expect(results).toEqual([{ type: 'result', outcome: 'win', winner: 2, scores: [1, 0, 2], stats: { rounds: 2, players: 3, callsWon: 1 } }]);
    // Nothing more in this match; a new one after a pause.
    stepQb(st, by(0, { kind: 'bid', qty: 1, face: 2 }));
    expect(st.phase).toBe('over');
    stepQb(st, by(0, { kind: 'next' }));
    expect(st.phase).toBe('over');
    while (st.phaseFrames < 30) stepQb(st, []);
    stepQb(st, by(0, { kind: 'confirm' }));
    expect(st.phase).toBe('roll');
    expect(st.match).toBe(1);
    expect(st.counts).toEqual([5, 5, 5]);
    expect(st.turn).toBe(1);
  });

  it('house ducks fill the table and play through the bot', () => {
    const r = runSimulation({ game: quackBluff, seed: 8, steps: 30 * 120, opts: { mode: 'vs-ai', seats: [{ kind: 'bot', name: 'A', level: 'hard' }, { kind: 'bot', name: 'B', level: 'hard' }], options: {} } });
    const st = r.state;
    expect(st.n).toBe(4);
    const bidders = new Set(r.inputs.flat().map((i) => i.player));
    expect([...bidders].every((p) => p < 2)).toBe(true);
    // Seats 2 and 3 bid all the same, from inside the step.
    expect(st.log.some((e) => e.seat >= 2) || st.history.some((b) => b.by >= 2)).toBe(true);
  });

  it('a quip only fills a speech bubble, cleaned and capped', () => {
    const st = table(3, 6);
    const before = plain(st) as Record<string, unknown>;
    stepQb(st, by(1, { kind: 'quip', text: '\u001b[31mHi\u202e there\u0007 duck, I will raise you a hundred feathers and then some more!' }));
    const b = st.bubbles[1]!;
    expect(b.kind).toBe('quip');
    expect(b.quip).not.toMatch(/[\u0000-\u001f\u202e]/);
    expect(Array.from(b.quip).length).toBeLessThanOrEqual(MAX_QUIP);
    const after = plain(st) as Record<string, unknown>;
    for (const k of Object.keys(before)) if (k !== 'bubbles' && k !== 'phaseFrames' && k !== 'turnFrames' && k !== 'musicOn' && k !== 'events') expect(after[k], k).toEqual(before[k]);
    expect(cleanQuip(42)).toBe('');
    expect(cleanQuip('   ')).toBe('');
  });

  it("a quip stands under the bid or call it came with, which stays in the bubble", () => {
    const st = table(3);
    const first = st.turn;
    stepQb(st, by(first, { kind: 'bid', qty: 2, face: 3 }));
    stepQb(st, by(first, quackBluff.quip!.input('Feel lucky?')!));
    expect(st.bubbles[first]).toMatchObject({ kind: 'bid', qty: 2, face: 3, quip: 'Feel lucky?' });
    expect(bubbleText(st.bubbles[first]!)).toContain('Feel lucky?');
    expect(bubbleText(st.bubbles[first]!)).toMatch(/^Two 3s/);
    const next = st.turn;
    stepQb(st, by(next, { kind: 'call' }));
    stepQb(st, by(next, quackBluff.quip!.input('No way.')!));
    expect(bubbleText(st.bubbles[next]!)).toBe('Bluff! No way.');
    expect(quackBluff.quip!.input('\u0007 ')).toBeNull();
  });

  it('saves, and restores to the identical match at every phase', () => {
    const opts = { mode: 'vs-ai' as const, seats: seats(3, 'hard').map((s): SeatInfo => ({ ...s, kind: 'bot', level: 'hard' })), options: {} };
    const r = runSimulation({ game: quackBluff, seed: 12, steps: 30 * 40, opts });
    const phases = new Set<string>();
    let st = newQb(12, opts);
    expect(serializeQb(st)).toBeNull();
    for (const inputs of r.inputs) {
      stepQb(st, inputs);
      drainQb(st);
      const data = serializeQb(st);
      if (data === null) continue;
      const back = deserializeQb(JSON.parse(JSON.stringify(data)));
      const want = plain(st) as Record<string, unknown>;
      const got = plain(back) as Record<string, unknown>;
      want['musicOn'] = false;
      expect(got).toEqual(want);
      phases.add(st.phase);
      st = back;
      st.musicOn = true;
    }
    expect([...phases].sort()).toEqual(['bid', 'reveal', 'roll']);
  });

  it('restores a match saved after a duck lost its last die, up to the end of it', () => {
    const st = table(2, 4);
    st.counts = [1, 1];
    st.dice = [[3], [5]];
    stepQb(st, by(0, { kind: 'bid', qty: 2, face: 5 }));
    stepQb(st, by(1, { kind: 'call' }));
    while (st.phase !== 'over') stepQb(st, []);
    drainQb(st);
    expect(st.counts).toEqual([0, 1]);
    const back = deserializeQb(JSON.parse(JSON.stringify(serializeQb(st))));
    expect(plain(back)).toEqual({ ...plain(st) as Record<string, unknown>, musicOn: false });
  });

  it('refuses malformed and impossible saves', () => {
    const st = table(3, 7);
    stepQb(st, by(0, { kind: 'bid', qty: 3, face: 4 }));
    const good = JSON.parse(JSON.stringify(serializeQb(st))) as Record<string, unknown>;
    expect(() => deserializeQb(good as never)).not.toThrow();
    const bad = (patch: Record<string, unknown>): void => {
      expect(() => deserializeQb({ ...good, ...patch } as never)).toThrow(/save/);
    };
    bad({ n: 7 });
    bad({ counts: [5, 5] });
    bad({ dice: [[1, 2, 3, 4, 5], [1, 2, 3, 4, 9], [1, 2, 3, 4, 5]] });
    bad({ dice: [[1, 2, 3, 4], [1, 2, 3, 4, 5], [1, 2, 3, 4, 5]] });
    bad({ turn: 3 });
    bad({ history: [{ qty: 3, face: 4, by: 0 }, { qty: 2, face: 4, by: 1 }] });
    bad({ bid: null });
    bad({ phase: 'reveal' });
    bad({ cast: [0, 0, 1] });
    bad({ diceRng: [[1, 2, 3], [1, 2, 3, 4], [1, 2, 3, 4]] });
    bad({ winner: 1 });
    expect(() => deserializeQb(null)).toThrow();
    expect(() => deserializeQb([] as never)).toThrow();
  });

  it('replays its golden runs, deterministically', () => {
    expect(QB_GOLDEN.length).toBeGreaterThanOrEqual(4);
    expect(checkGolden()).toEqual([]);
    const report = checkDeterminism({ game: quackBluff, seed: 99, steps: 2400, opts: { mode: 'vs-ai', seats: seats(4, 'hard').map((s) => ({ ...s, kind: 'bot' as const })), options: {} } });
    expect(report.ok).toBe(true);
    // Replaying the recorded inputs without bots reproduces the match.
    const a = runSimulation({ game: quackBluff, seed: 5, steps: 3000, opts: { mode: 'vs-ai', seats: seats(3).map((s) => ({ ...s, kind: 'bot' as const, level: 'hard' as const })), options: {} } });
    const script = a.inputs.flatMap((step, frame) => step.map((si) => ({ frame, player: si.player, input: si.input })));
    const b = runSimulation({ game: quackBluff, seed: 5, steps: 3000, bots: false, inputs: script, opts: { mode: 'vs-ai', seats: seats(3).map((s) => ({ ...s, kind: 'bot' as const, level: 'hard' as const })), options: {} } });
    expect(canonicalHash(b.state)).toBe(canonicalHash(a.state));
  });

  it('idles on a person’s turn and after a match, never mid-roll, mid-reveal or on a house duck’s turn', () => {
    // The table a hub match deals once its setup card is closed: four ducks, two of them house ducks.
    const st = newQb(3, { mode: 'vs-ai', seats: seats(2), options: { table: 4 } });
    expect(qbIdle(st)).toBe(false);
    while (st.phase !== 'bid') stepQb(st, []);
    expect(st.turn).toBe(0);
    while (st.turnFrames <= MAX_THINK + 2) stepQb(st, []);
    expect(qbIdle(st)).toBe(true);
    stepQb(st, by(0, { kind: 'bid', qty: 2, face: 4 }));
    expect(qbIdle(st)).toBe(false);
    const attract = newQb(3, { mode: 'attract', seats: seats(2), options: {} });
    for (let i = 0; i < 200; i++) stepQb(attract, []);
    expect(qbIdle(attract)).toBe(false);
  });

  it('gives XP by how far the local seat got, none for an abandoned match', () => {
    const win: GameResultEvent = { type: 'result', outcome: 'win', winner: 0, scores: [3, 0, 2, 1] };
    expect(qbXp(win, 0)).toBe(QB_XP.win);
    expect(qbXp(win, 2)).toBe(QB_XP.played + 2 * QB_XP.perOutlasted);
    expect(qbXp(win, 1)).toBe(QB_XP.played);
    expect(qbXp({ type: 'result', outcome: 'abandoned' }, 0)).toBe(0);
    expect(baseXpFor(quackBluff, win, 0)).toBe(QB_XP.win);
  });
});

describe('quack-bluff controls', () => {
  const input = (ev: InputEvent, w = 80, h = 24): QbInput | null => quackBluff.input(ev, { actions: fakeTracker([QB_KEYMAP]).feed(ev), view: { width: w, height: h }, player: 0 } as never);

  it('maps the keys of the design', () => {
    expect(input(key('up'))).toEqual({ kind: 'adjust', dq: 1, df: 0 });
    expect(input(key('down'))).toEqual({ kind: 'adjust', dq: -1, df: 0 });
    expect(input(key('right'))).toEqual({ kind: 'adjust', dq: 0, df: 1 });
    expect(input(key('left'))).toEqual({ kind: 'adjust', dq: 0, df: -1 });
    expect(input(key('enter'))).toEqual({ kind: 'confirm' });
    expect(input(key('b'))).toEqual({ kind: 'call' });
    expect(input(key('e'))).toEqual({ kind: 'exact' });
    expect(input(key('5'))).toEqual({ kind: 'pick', face: 5 });
    expect(input(key('?'))).toEqual({ kind: 'help' });
  });

  it('maps clicks and the scroll wheel on the bid wheel and buttons, at every size', () => {
    for (const [w, h] of [
      [56, 18],
      [57, 19],
      [60, 20],
      [80, 24],
      [120, 40],
      [200, 60],
    ] as const) {
      const lay = qbLayout(w, h, 4, 0);
      const wh = lay.wheel!;
      const at = (r: { x: number; y: number; width: number; height: number }): [number, number] => [r.x + Math.floor(r.width / 2), r.y + Math.floor(r.height / 2)];
      const click = (r: { x: number; y: number; width: number; height: number }): QbInput | null => input(mouse('down', ...at(r)), w, h);
      expect(click(wh.qtyUp), `${w}×${h}`).toEqual({ kind: 'adjust', dq: 1, df: 0, by: 'click' });
      expect(click(wh.qtyDown)).toEqual({ kind: 'adjust', dq: -1, df: 0, by: 'click' });
      expect(click(wh.faceUp)).toEqual({ kind: 'adjust', dq: 0, df: 1, by: 'click' });
      expect(click(wh.faceDown)).toEqual({ kind: 'adjust', dq: 0, df: -1, by: 'click' });
      expect(click(wh.bid)).toEqual({ kind: 'confirm', by: 'click' });
      expect(click(wh.bluff)).toEqual({ kind: 'call', by: 'click' });
      expect(click(wh.exact)).toEqual({ kind: 'exact', by: 'click' });
      expect(click(lay.help!)).toEqual({ kind: 'help', by: 'click' });
      expect(input(mouse('down', lay.pond.x + 3, lay.pond.y + 2), w, h)).toEqual({ kind: 'next' });
      const [qx, qy] = at(wh.qty);
      expect(input({ ...mouse('wheel', qx, qy, { button: 'none' }), wheel: 'up', notches: 2 }, w, h)).toEqual({ kind: 'adjust', dq: 2, df: 0, by: 'wheel' });
      const [fx, fy] = at(wh.face);
      expect(input({ ...mouse('wheel', fx, fy, { button: 'none' }), wheel: 'down', notches: 1 }, w, h)).toEqual({ kind: 'adjust', dq: 0, df: -1, by: 'wheel' });
    }
  });

  it('accepts only well-formed inputs from untrusted sources', () => {
    expect(isQbInput({ kind: 'bid', qty: 3, face: 4 })).toBe(true);
    expect(isQbInput({ kind: 'bid', qty: 3, face: 7 })).toBe(false);
    expect(isQbInput({ kind: 'adjust', dq: 1, df: 0 })).toBe(true);
    expect(isQbInput({ kind: 'adjust', dq: 1.5, df: 0 })).toBe(false);
    expect(isQbInput({ kind: 'quip', text: 'hi' })).toBe(true);
    expect(isQbInput({ kind: 'nope' })).toBe(false);
    expect(isQbInput(null)).toBe(false);
  });
});
