import { describe, expect, it } from 'vitest';
import type { GameEvent, InputEvent, SeatInput } from '../../engine/contracts/index.js';
import { createRng, validateGame } from '../../engine/contracts/index.js';
import { baseXpFor } from '../../engine/game/events.js';
import { checkDeterminism, runSimulation } from '../../engine/game/sim.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { chooseThrow, predictedCounter, rpsBot, thinkFrames } from './bot.js';
import { rps } from './engine.js';
import { RPS_GOLDEN, checkGolden } from './golden.js';
import { RPS_META } from './meta.js';
import { RPS_KEYMAP, isRpsInput } from './module-keymap.js';
import { deserializeRps, serializeRps } from './module-save.js';
import {
  ACHIEVEMENT,
  COUNT_FRAMES,
  CUE,
  DRAW_STREAK,
  MAX_THINK,
  NEXT_DELAY,
  REVEAL_AUTO,
  REVEAL_MIN,
  RPS_XP,
  TARGET,
  beatsMove,
  canReveal,
  drainRps,
  initRps,
  judgeThrows,
  rpsIdle,
  rpsXp,
  stepRps,
  type RpsGame,
  type RpsInput,
} from './module-state.js';
import { buttonAt, rpsLayout } from './surface-layout.js';

const ROCK = 0;
const PAPER = 1;
const SCISSORS = 2;

const by = (player: number, input: RpsInput): SeatInput<RpsInput>[] => [{ player, input }];

/** Steps `n` times with no input, collecting events. */
function idle(st: RpsGame, n: number): GameEvent[] {
  const out: GameEvent[] = [];
  for (let i = 0; i < n; i++) {
    stepRps(st, []);
    out.push(...drainRps(st));
  }
  return out;
}

/** Both seats throw, the count runs, and the round is revealed. Returns the events. */
function round(st: RpsGame, a: number, b: number): GameEvent[] {
  const out: GameEvent[] = [];
  stepRps(st, by(0, { kind: 'throw', move: a }));
  stepRps(st, by(1, { kind: 'throw', move: b }));
  out.push(...drainRps(st));
  out.push(...idle(st, COUNT_FRAMES + 1));
  return out;
}

/** Goes on after a reveal (waits out the minimum first). */
function next(st: RpsGame): void {
  idle(st, Math.max(REVEAL_MIN, NEXT_DELAY));
  stepRps(st, by(0, { kind: 'next' }));
  drainRps(st);
}

describe('rps module', () => {
  it('passes the contract checks', () => {
    expect(validateGame(rps)).toEqual([]);
    expect(rps.meta).toBe(RPS_META);
    expect(rps.meta.id).toBe('rps');
    expect(rps.meta.pacing).toBe('turn-based');
    expect(rps.meta.needsReleaseEvents).toBe(false);
    for (const cue of rps.events?.cues ?? []) expect(rps.events?.cueFallbacks?.[cue], cue).toBeDefined();
  });

  it('judges throws like the classic rules', () => {
    expect(beatsMove(PAPER, ROCK)).toBe(true);
    expect(beatsMove(SCISSORS, PAPER)).toBe(true);
    expect(beatsMove(ROCK, SCISSORS)).toBe(true);
    expect(beatsMove(ROCK, PAPER)).toBe(false);
    expect(judgeThrows(ROCK, ROCK)).toBe(-1);
    expect(judgeThrows(ROCK, SCISSORS)).toBe(0);
    expect(judgeThrows(ROCK, PAPER)).toBe(1);
  });

  it('keeps choosing, counting and revealing as separate steps with separate state', () => {
    const st = initRps(1, {});
    stepRps(st, by(0, { kind: 'throw', move: PAPER }));
    expect(st.phase).toBe('choose');
    expect(st.locked).toEqual([true, false]);
    expect(st.hidden).toEqual([PAPER, -1]);
    expect(st.shown).toEqual([-1, -1]);
    expect(canReveal(st)).toBe(false);
    stepRps(st, by(1, { kind: 'throw', move: ROCK }));
    expect(st.phase).toBe('count');
    expect(canReveal(st)).toBe(true);
    // Nothing is revealed during the count, and nothing can change.
    stepRps(st, by(0, { kind: 'throw', move: SCISSORS }));
    expect(drainRps(st)).toContainEqual({ type: 'cue', cue: CUE.bump, volume: 0.5 });
    expect(st.hidden).toEqual([PAPER, ROCK]);
    expect(st.shown).toEqual([-1, -1]);
    idle(st, COUNT_FRAMES - 2);
    expect(st.phase).toBe('count');
    idle(st, 3);
    expect(st.phase).toBe('reveal');
    expect(st.shown).toEqual([PAPER, ROCK]);
    expect(st.hidden).toEqual([-1, -1]);
    expect(st.roundWinner).toBe(0);
    expect(st.score).toEqual([1, 0]);
    expect(st.history).toEqual([[PAPER], [ROCK]]);
  });

  it('waits for both throws before the reveal (the commit-reveal seam)', () => {
    const st = initRps(1, {});
    st.phase = 'count';
    st.locked = [true, true];
    st.hidden = [ROCK, -1]; // the peer's throw not known here yet (as over LAN before its reveal)
    idle(st, COUNT_FRAMES + 10);
    expect(st.phase).toBe('count');
    expect(st.shown).toEqual([-1, -1]);
    st.hidden[1] = SCISSORS;
    idle(st, 1);
    expect(st.phase).toBe('reveal');
    expect(st.roundWinner).toBe(0);
  });

  it('lets each seat throw only for itself and only once a round', () => {
    const st = initRps(1, {});
    stepRps(st, by(2, { kind: 'throw', move: ROCK }));
    stepRps(st, by(-1, { kind: 'throw', move: ROCK }));
    expect(st.locked).toEqual([false, false]);
    stepRps(st, by(0, { kind: 'throw', move: 3 }));
    expect(st.locked).toEqual([false, false]);
    stepRps(st, by(0, { kind: 'throw', move: ROCK }));
    stepRps(st, by(0, { kind: 'throw', move: PAPER }));
    expect(st.hidden).toEqual([ROCK, -1]);
    expect(st.locked).toEqual([true, false]);
  });

  it('plays a match to three with score events and one result naming the winner', () => {
    const st = initRps(1, {});
    const ev: GameEvent[] = [];
    ev.push(...round(st, PAPER, ROCK));
    next(st);
    ev.push(...round(st, ROCK, ROCK));
    next(st);
    ev.push(...round(st, ROCK, PAPER));
    next(st);
    ev.push(...round(st, SCISSORS, PAPER));
    next(st);
    expect(st.phase).toBe('choose');
    ev.push(...round(st, ROCK, SCISSORS));
    expect(st.phase).toBe('over');
    expect(st.score).toEqual([3, 1]);
    expect(st.matchWinner).toBe(0);
    expect(st.matches).toEqual([1, 0]);
    expect(st.round).toBe(5);
    expect(st.draws).toBe(1);
    expect(ev.filter((e) => e.type === 'result')).toEqual([{ type: 'result', outcome: 'win', winner: 0, scores: [3, 1], stats: { rounds: 5, draws: 1, match: 1 } }]);
    expect(ev.filter((e) => e.type === 'score')).toEqual([
      { type: 'score', player: 0, score: 1 },
      { type: 'score', player: 1, score: 1 },
      { type: 'score', player: 0, score: 2 },
      { type: 'score', player: 0, score: 3 },
    ]);
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.match });
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.tie });
    expect(ev).toContainEqual({ type: 'music', track: 'bgm.calm' });
    // No throws after the end until the next match starts.
    stepRps(st, by(1, { kind: 'throw', move: ROCK }));
    expect(st.hidden).toEqual([-1, -1]);
    expect(st.shown).toEqual([ROCK, SCISSORS]);
    expect(st.phase).toBe('over');
  });

  it('starts the next match after a short pause, keeping the tally', () => {
    const st = initRps(1, {});
    for (let i = 0; i < TARGET; i++) {
      round(st, ROCK, PAPER);
      if (i < TARGET - 1) next(st);
    }
    expect(st.phase).toBe('over');
    expect(st.matchWinner).toBe(1);
    stepRps(st, by(0, { kind: 'next' }));
    expect(st.phase).toBe('over');
    idle(st, NEXT_DELAY);
    // A throw after the match starts the next match and locks it.
    stepRps(st, by(0, { kind: 'throw', move: SCISSORS }));
    expect(st.phase).toBe('choose');
    expect(st.match).toBe(1);
    expect(st.score).toEqual([0, 0]);
    expect(st.round).toBe(0);
    expect(st.matches).toEqual([0, 1]);
    expect(st.hidden[0]).toBe(SCISSORS);
  });

  it('goes on after a reveal on its own, by next, or by a throw', () => {
    const st = initRps(1, {});
    round(st, ROCK, ROCK);
    stepRps(st, by(0, { kind: 'next' }));
    expect(st.phase).toBe('reveal');
    idle(st, REVEAL_AUTO);
    expect(st.phase).toBe('choose');
    round(st, ROCK, ROCK);
    idle(st, REVEAL_MIN);
    stepRps(st, by(0, { kind: 'throw', move: PAPER }));
    expect(st.phase).toBe('choose');
    expect(st.locked).toEqual([true, false]);
    expect(st.hidden[0]).toBe(PAPER);
  });

  it('unlocks "mirror minds" on three draws in a row', () => {
    const st = initRps(1, {});
    const ev: GameEvent[] = [];
    for (let i = 0; i < DRAW_STREAK; i++) {
      ev.push(...round(st, i % 3, i % 3));
      next(st);
    }
    expect(ev.filter((e) => e.type === 'achievement')).toEqual([{ type: 'achievement', id: ACHIEVEMENT.mirror }]);
  });

  it('reports a new personal best (matches won) once', () => {
    const st = initRps(1, { mode: 'vs-ai', best: 0 });
    const ev: GameEvent[] = [];
    for (let i = 0; i < TARGET; i++) {
      ev.push(...round(st, PAPER, ROCK));
      if (i < TARGET - 1) next(st);
    }
    expect(ev.filter((e) => e.type === 'best')).toEqual([{ type: 'best', player: 0, score: 1, previous: 0 }]);
    expect(initRps(1, { mode: 'attract', best: 3 }).best).toBe(-1);
    expect(initRps(1, { mode: 'lan', best: 3 }).best).toBe(-1);
  });

  it('moves the cursor with wraparound and throws it on confirm', () => {
    const st = initRps(1, {});
    stepRps(st, by(0, { kind: 'move', dir: -1 }));
    expect(st.cursor[0]).toBe(SCISSORS);
    stepRps(st, by(0, { kind: 'move', dir: 1 }));
    stepRps(st, by(0, { kind: 'move', dir: 1 }));
    expect(st.cursor[0]).toBe(PAPER);
    stepRps(st, by(0, { kind: 'confirm' }));
    expect(st.hidden[0]).toBe(PAPER);
  });

  it("idles while a person has to throw or a match has settled, never in attract", () => {
    const st = initRps(1, {});
    expect(rpsIdle(st)).toBe(false);
    idle(st, MAX_THINK + 3);
    expect(rpsIdle(st)).toBe(true);
    stepRps(st, by(0, { kind: 'throw', move: ROCK }));
    expect(rpsIdle(st)).toBe(false);
    expect(rpsIdle(initRps(1, { mode: 'attract' }))).toBe(false);
  });

  it('gives base XP for a won or lost match and none for an abandoned one', () => {
    const won = { type: 'result', outcome: 'win', winner: 0, scores: [3, 1] } as const;
    const lost = { type: 'result', outcome: 'win', winner: 1, scores: [2, 3] } as const;
    expect(rps.events?.xpFor).toBe(rpsXp);
    expect(baseXpFor(rps, won, 0)).toBe(RPS_XP.win);
    expect(baseXpFor(rps, lost, 0)).toBe(RPS_XP.loss);
    expect(baseXpFor(rps, won, 1)).toBe(RPS_XP.loss);
    expect(baseXpFor(rps, { type: 'result', outcome: 'abandoned' }, 0)).toBe(0);
  });

  it('is deterministic over many bot matches', () => {
    const seats = [
      { kind: 'bot' as const, name: 'L', level: 'hard' as const },
      { kind: 'bot' as const, name: 'R', level: 'easy' as const },
    ];
    expect(checkDeterminism({ game: rps, seed: 5, steps: 90 * 30, opts: { seats, mode: 'attract' } })).toEqual({ ok: true });
  });

  it('replays the golden matches to their pinned hashes', () => {
    for (const run of RPS_GOLDEN) expect(run.hashes.length).toBe(run.steps / 300);
    expect(checkGolden()).toEqual([]);
  });
});

describe('bot', () => {
  it('is the classic Markov reader, seeded: same rng, same throw', () => {
    const h = [ROCK, PAPER, ROCK, PAPER, ROCK, PAPER, ROCK];
    for (const level of ['easy', 'normal', 'hard'] as const) {
      for (let s = 0; s < 10; s++) expect(chooseThrow(h, level, createRng(s))).toBe(chooseThrow(h, level, createRng(s)));
    }
    // After rock the pattern says paper: hard counters with scissors (bar its 20% random throws).
    expect(predictedCounter(h)).toBe(SCISSORS);
    const picks = Array.from({ length: 50 }, (_, s) => chooseThrow(h, 'hard', createRng(s)));
    expect(picks.filter((p) => p === SCISSORS).length).toBeGreaterThan(35);
    // Normal counters the most frequent throw (rock): paper.
    for (let s = 0; s < 10; s++) expect(chooseThrow(h, 'normal', createRng(s))).toBe(PAPER);
    // Easy is random.
    expect(new Set(Array.from({ length: 40 }, (_, s) => chooseThrow(h, 'easy', createRng(s)))).size).toBe(3);
  });

  it("thinks for a moment, then throws from the opponent's revealed throws only", () => {
    const st = initRps(4, {});
    round(st, ROCK, PAPER);
    next(st);
    round(st, ROCK, PAPER);
    next(st);
    expect(rpsBot(st, 1, 'hard', createRng(1))).toBeNull();
    const wait = thinkFrames(st, 'hard');
    expect(wait).toBeLessThanOrEqual(MAX_THINK);
    idle(st, wait);
    // The person locks a throw: the bot's choice must not depend on it.
    const a = structuredClone(st);
    const b = structuredClone(st);
    stepRps(a, by(0, { kind: 'throw', move: ROCK }));
    stepRps(b, by(0, { kind: 'throw', move: SCISSORS }));
    for (let s = 0; s < 20; s++) expect(rpsBot(a, 1, 'hard', createRng(s))).toEqual(rpsBot(b, 1, 'hard', createRng(s)));
    expect(rpsBot(a, 1, 'hard', createRng(1))).toMatchObject({ kind: 'throw' });
    expect(rpsBot(a, 0, 'hard', createRng(1))).toBeNull();
  });

  it('leaves the next match to the person, but goes on by itself in attract', () => {
    const st = initRps(4, {});
    for (let i = 0; i < TARGET; i++) {
      round(st, ROCK, PAPER);
      if (i < TARGET - 1) next(st);
    }
    idle(st, 200);
    expect(rpsBot(st, 1, 'hard', createRng(1))).toBeNull();
    expect(rpsBot(st, 0, 'hard', createRng(1))).toBeNull();
    const at = initRps(4, { mode: 'attract' });
    Object.assign(at, { ...structuredClone(st), attract: true });
    expect(rpsBot(at, 0, 'hard', createRng(1))).toEqual({ kind: 'next' });
  });

  it('hard beats a player stuck in a pattern; easy against easy is even-ish', () => {
    const run = (levels: readonly ['easy' | 'normal' | 'hard', 'easy' | 'normal' | 'hard']) =>
      runSimulation({
        game: rps,
        seed: 3,
        steps: 30 * 300,
        opts: {
          seats: [
            { kind: 'bot', name: 'L', level: levels[0] },
            { kind: 'bot', name: 'R', level: levels[1] },
          ],
          mode: 'attract',
        },
      }).state.matches;
    // Normal counters the most frequent throw, so it is itself predictable: hard reads it.
    const hn = run(['hard', 'normal']);
    expect(hn[0]).toBeGreaterThan(hn[1]);
    const ee = run(['easy', 'easy']);
    expect(ee[0] + ee[1]).toBeGreaterThan(5);
  });
});

describe('agent seats', () => {
  it('lists the three throws while choosing, scored from revealed habits, then next', () => {
    const st = initRps(1, {});
    const c0 = rps.candidates!(st, 1);
    expect(c0.map((c) => c.id).sort()).toEqual(['paper', 'rock', 'scissors']);
    for (const c of c0) expect(c.score).toBe(0);
    for (let i = 0; i < 2; i++) {
      round(st, ROCK, PAPER);
      next(st);
    }
    const c = rps.candidates!(st, 1);
    expect(c[0]).toMatchObject({ id: 'paper', label: 'Paper', score: 1, input: { kind: 'throw', move: PAPER } });
    for (const x of c) expect(Math.abs(x.score)).toBeLessThanOrEqual(1);
    stepRps(st, by(1, { kind: 'throw', move: PAPER }));
    expect(rps.candidates!(st, 1)).toEqual([]);
    expect(rps.candidates!(st, 0).length).toBe(3);
    stepRps(st, by(0, { kind: 'throw', move: PAPER }));
    expect(rps.candidates!(st, 0)).toEqual([]);
    idle(st, COUNT_FRAMES + 1);
    expect(rps.candidates!(st, 0)).toEqual([]);
    idle(st, REVEAL_MIN);
    expect(rps.candidates!(st, 0)).toEqual([{ id: 'next', label: 'Start the next round', score: 0, input: { kind: 'next' } }]);
  });

  it('describes the match in text and never names a hidden throw', () => {
    const st = initRps(1, {});
    round(st, PAPER, ROCK);
    next(st);
    stepRps(st, by(1, { kind: 'throw', move: SCISSORS }));
    stepRps(st, by(0, { kind: 'throw', move: SCISSORS }));
    for (const p of [0, 1]) {
      const text = rps.publicState!(st, p);
      expect(text).not.toMatch(/scissors vs|vs scissors|threw scissors/i);
    }
    const t0 = rps.publicState!(st, 0);
    expect(t0).toContain('Score this match: you 1, opponent 0');
    expect(t0).toContain('paper vs rock');
    expect(t0).toContain('Both throws are locked in');
    const t1 = rps.publicState!(st, 1);
    expect(t1).toContain('rock vs paper');
    // While choosing: who has locked in is public, the throw is not.
    const ch = initRps(1, {});
    stepRps(ch, by(1, { kind: 'throw', move: SCISSORS }));
    const t = rps.publicState!(ch, 0);
    expect(t).toContain('The opponent has locked in a throw (hidden until the reveal).');
    expect(t).not.toMatch(/scissors vs|threw/i);
    idle(st, COUNT_FRAMES + 1);
    expect(rps.publicState!(st, 0)).toContain('you threw scissors, the opponent threw scissors: a draw');
  });
});

describe('input', () => {
  const view = { width: 80, height: 24 };
  const feed = (ev: InputEvent) => rps.input(ev, { actions: fakeTracker([RPS_KEYMAP]).feed(ev), view } as never);

  it('maps letters, digits, the keypad, arrows and Enter', () => {
    expect(feed(key('r'))).toEqual({ kind: 'throw', move: ROCK });
    expect(feed(key('p'))).toEqual({ kind: 'throw', move: PAPER });
    expect(feed(key('s'))).toEqual({ kind: 'throw', move: SCISSORS });
    expect(feed(key('1'))).toEqual({ kind: 'throw', move: ROCK });
    expect(feed(key('3'))).toEqual({ kind: 'throw', move: SCISSORS });
    expect(feed(key('kp2'))).toEqual({ kind: 'throw', move: PAPER });
    expect(feed(key('left'))).toEqual({ kind: 'move', dir: -1 });
    expect(feed(key('l'))).toEqual({ kind: 'move', dir: 1 });
    expect(feed(key('enter'))).toEqual({ kind: 'confirm' });
    expect(feed(key('space'))).toEqual({ kind: 'confirm' });
    expect(feed(key('q'))).toBeNull();
  });

  it('throws on a clicked button and goes on with a click elsewhere', () => {
    const lay = rpsLayout(view.width, view.height);
    expect(lay.buttons).toHaveLength(3);
    for (let m = 0; m < 3; m++) {
      const r = lay.buttons[m]!;
      expect(buttonAt(lay, r.x + 1, r.y)).toBe(m);
      expect(feed(mouse('down', r.x + 1, r.y))).toEqual({ kind: 'throw', move: m });
    }
    expect(feed(mouse('down', 0, 0))).toEqual({ kind: 'next' });
  });

  it('validates untrusted inputs', () => {
    expect(isRpsInput({ kind: 'throw', move: 2 })).toBe(true);
    expect(isRpsInput({ kind: 'throw', move: 3 })).toBe(false);
    expect(isRpsInput({ kind: 'move', dir: 1 })).toBe(true);
    expect(isRpsInput({ kind: 'move', dir: 2 })).toBe(false);
    expect(isRpsInput({ kind: 'next' })).toBe(true);
    expect(isRpsInput({ kind: 'wat' })).toBe(false);
    expect(isRpsInput(null)).toBe(false);
  });
});

describe('saves', () => {
  const strip = (st: RpsGame) => ({ ...st, events: [], musicOn: false });

  it('saves nothing before the first throw, then round-trips every phase exactly', () => {
    const st = initRps(9, {});
    expect(serializeRps(st)).toBeNull();
    const check = (s: RpsGame) => {
      const back = deserializeRps(JSON.parse(JSON.stringify(serializeRps(s))));
      expect(strip(back)).toEqual(strip(s));
    };
    stepRps(st, by(0, { kind: 'throw', move: PAPER }));
    check(st);
    stepRps(st, by(1, { kind: 'throw', move: ROCK }));
    idle(st, 5);
    expect(st.phase).toBe('count');
    check(st);
    idle(st, COUNT_FRAMES);
    expect(st.phase).toBe('reveal');
    check(st);
    for (let i = 0; i < 2; i++) {
      next(st);
      round(st, PAPER, ROCK);
    }
    expect(st.phase).toBe('over');
    check(st);
    // A restored count plays on to the same reveal.
    const a = initRps(9, {});
    round(a, ROCK, ROCK);
    next(a);
    stepRps(a, by(0, { kind: 'throw', move: SCISSORS }));
    stepRps(a, by(1, { kind: 'throw', move: PAPER }));
    idle(a, 3);
    const b = deserializeRps(JSON.parse(JSON.stringify(serializeRps(a))));
    idle(a, COUNT_FRAMES);
    idle(b, COUNT_FRAMES);
    expect(strip(b)).toEqual(strip(a));
    expect(b.roundWinner).toBe(0);
  });

  it('rejects impossible or malformed saves', () => {
    const st = initRps(9, {});
    round(st, PAPER, ROCK);
    const good = serializeRps(st) as Record<string, unknown>;
    expect(() => deserializeRps(good as never)).not.toThrow();
    const bad = [
      null,
      [],
      { ...good, phase: 'dance' },
      { ...good, score: [3, 0] },
      { ...good, roundWinner: 1 },
      { ...good, shown: [-1, -1] },
      { ...good, hidden: [1, -1] },
      { ...good, phase: 'choose' },
      { ...good, history: [[1], []] },
      { ...good, round: 7 },
      { ...good, cursor: [3, 0] },
      { ...good, seed: -1 },
    ];
    for (const b of bad) expect(() => deserializeRps(b as never)).toThrow(/save/);
  });
});
