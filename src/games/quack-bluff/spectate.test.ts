// Once the person is out of dice the bots finish the match on their own: no key or click is needed
// to go through their verdicts, and each verdict stays a shorter while (SPECTATE_NEXT) than while the
// person still plays (AUTO_NEXT). Whoever does not want to watch has one button, in place of the bid
// wheel, that goes straight to the result.
import { describe, expect, it } from 'vitest';
import type { GameEvent, GameResultEvent, InputEvent } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME, fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { qbBot } from './bot.js';
import { quackBluff } from './engine.js';
import { qbLayout } from './layout.js';
import { QB_KEYMAP, qbInput } from './module-keymap.js';
import { deserializeQb, serializeQb } from './module-save.js';
import { AUTO_NEXT, NEXT_DELAY, SPECTATE_NEXT, canSkip, type QbGame } from './state.js';
import { CUE, autoNext, drainQb, newQb, stepQb } from './step.js';

function table(ducks = 4, seed = 3): QbGame {
  return newQb(seed, { mode: 'vs-ai', seats: [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Bot', level: 'hard' }], options: { table: ducks } });
}

/** The same table with the person out of dice. */
function out(ducks = 4, seed = 3): QbGame {
  const st = table(ducks, seed);
  st.counts[0] = 0;
  st.dice[0] = [];
  st.out = [0];
  if (st.turn === 0) st.turn = 1;
  st.starter = st.turn;
  return st;
}

const VIEWS = [
  { width: 157, height: 47 },
  { width: 97, height: 29 },
  { width: 77, height: 23 },
  { width: 57, height: 19 },
];

function text(st: QbGame, view: { width: number; height: number }, colorDepth: 'truecolor' | 'mono' = 'truecolor'): string {
  const s = createSurface({ size: view, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth }, measure: defaultMeasure });
  quackBluff.render(st, s, { timeMs: 0, theme: TEST_THEME, reducedMotion: false, alpha: 0, frame: 0, player: 0, mode: 'vs-ai', quitKey: 'menu' });
  return s.toText();
}

/** One step with what the person did, and what came out of it. */
function press(st: QbGame, ev: InputEvent, view = VIEWS[2]!): readonly GameEvent[] {
  const input = qbInput(ev, { actions: fakeTracker([QB_KEYMAP]).feed(ev), view, player: 0 });
  stepQb(st, input === null ? [] : [{ player: 0, input }]);
  return drainQb(st);
}

/** Steps with only the host's bot seat (1) given input; seat 0, the person, never acts. */
function watch(st: QbGame, steps: number): { verdictGaps: number[] } {
  const gaps: number[] = [];
  let verdictAt = -1;
  for (let i = 0; i < steps && st.phase !== 'over'; i++) {
    const roundBefore = st.round;
    const b = qbBot(st, 1, 'hard', createRng(i));
    stepQb(st, b === null ? [] : [{ player: 1, input: b }]);
    drainQb(st);
    if (st.phase === 'reveal' && st.call !== null && st.phaseFrames === st.call.verdictAt) verdictAt = i;
    if (st.round !== roundBefore && verdictAt >= 0) {
      gaps.push(i - verdictAt);
      verdictAt = -1;
    }
  }
  return { verdictGaps: gaps };
}

describe('quack-bluff when you are out', () => {
  it('the bots play the match to its end with no input from you, at the spectator pace', () => {
    const st = out();
    expect(autoNext(st)).toBe(SPECTATE_NEXT);
    const { verdictGaps } = watch(st, 30 * 600);
    expect(st.phase).toBe('over');
    expect(verdictGaps.length).toBeGreaterThan(3);
    for (const g of verdictGaps) expect(g).toBe(SPECTATE_NEXT);
  });

  it('keeps the longer verdict pause while you still hold dice', () => {
    const st = table();
    expect(autoNext(st)).toBe(AUTO_NEXT);
    expect(SPECTATE_NEXT).toBeLessThan(AUTO_NEXT);
  });

  it('one button, or Enter, goes straight to the result: one result, everybody ranked, nothing heard but the end', () => {
    for (let seed = 1; seed <= 25; seed++) {
      for (const ducks of [3, 6]) {
        const st = out(ducks, seed);
        // From any moment of the bots' round.
        for (let i = 0; i < seed * 7; i++) stepQb(st, []);
        drainQb(st);
        if (st.phase === 'over' || !canSkip(st, 0)) continue;
        const events = press(st, key('enter'));
        expect(st.phase, `seed ${seed}`).toBe('over');
        expect(st.counts.filter((c) => c > 0)).toHaveLength(1);
        expect(st.winner).toBe(st.counts.findIndex((c) => c > 0));
        expect(st.winner).not.toBe(0);
        const results = events.filter((e): e is GameResultEvent => e.type === 'result');
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({ winner: st.winner });
        expect(results[0]!.scores![0]).toBe(0);
        expect(events.filter((e) => e.type === 'cue').map((e) => (e as { cue: string }).cue)).toEqual([CUE.win]);
        // What it left is a match like any other: it can be saved, and goes on to the next one.
        expect(canonicalHash({ ...deserializeQb(JSON.parse(JSON.stringify(serializeQb(st)))), events: [], musicOn: true })).toBe(canonicalHash({ ...st, events: [], musicOn: true }));
      }
    }
  });

  it('ends the same from the same moment', () => {
    const a = out(5, 11);
    for (let i = 0; i < 90; i++) stepQb(a, []);
    const b = structuredClone(a);
    press(a, key('enter'));
    press(b, key('enter'));
    expect(canonicalHash(a)).toBe(canonicalHash(b));
  });

  it('draws that button in place of the wheel, and the mouse finds it there and nowhere else', () => {
    for (const view of VIEWS) {
      const st = out();
      while (st.phase !== 'bid') stepQb(st, []);
      for (const depth of ['truecolor', 'mono'] as const) {
        const shown = text(st, view, depth);
        expect(shown, `${view.width}`).toContain('SEE WHO WINS');
        for (const word of ['BID', 'BLUFF!', 'SPOT ON', 'EXACT', '▲', '►']) expect(shown.includes(`${word} `), `${view.width} ${word}`).toBe(false);
      }
      const r = qbLayout(view.width, view.height, 2, 0).wheel!.wide;
      for (let y = 0; y < view.height; y++) {
        for (let x = 0; x < view.width; x += y >= r.y - 1 ? 1 : 3) {
          const one = structuredClone(st);
          press(one, mouse('down', x, y), view);
          expect(one.phase === 'over', `${view.width}×${view.height} ${x},${y}`).toBe(x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height);
        }
      }
      // The keys of the bids are gone with the wheel.
      for (const k of ['b', 'e', 'up', '3']) {
        const one = structuredClone(st);
        press(one, key(k), view);
        expect([one.phase, one.pick[0]]).toEqual(['bid', st.pick[0]]);
      }
    }
  });

  it('is not there in the first moment after the last die: an Enter meant for the verdict skips nothing', () => {
    const st = table(4);
    while (st.phase !== 'bid') stepQb(st, []);
    st.counts[0] = 1;
    st.dice = st.dice.map((_, p) => (p === 0 ? [2] : [3, 3, 3, 3, 3]));
    st.turn = 0;
    stepQb(st, [{ player: 0, input: { kind: 'bid', qty: 9, face: 6 } }]);
    stepQb(st, [{ player: 1, input: { kind: 'call' } }]);
    while (st.phaseFrames <= st.call!.verdictAt) stepQb(st, []);
    expect([st.phase, st.counts[0], st.call!.loser]).toEqual(['reveal', 0, 0]);
    const early = structuredClone(st);
    expect(text(early, VIEWS[2]!)).not.toMatch(/SEE WHO WINS|NEXT/);
    press(early, key('enter'));
    expect(early.phase).toBe('reveal');
    while (st.phaseFrames < st.call!.verdictAt + NEXT_DELAY) stepQb(st, []);
    expect(text(st, VIEWS[2]!)).toContain('SEE WHO WINS');
    press(st, key('enter'));
    expect(st.phase).toBe('over');
  });
});
