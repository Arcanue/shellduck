// Splat Standoff as a module: commit and reveal as separate steps, the planning timer on the step
// counter, sets, dusk, Last Feather and the match; the drill; saves; inputs; and the proof that what
// one duck hides never reaches the other seat's view, its agent prompt or its candidates.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import type { GameEvent, InputEvent, SeatInput } from '../../engine/contracts/index.js';
import { Mod, createRng, validateGame } from '../../engine/contracts/index.js';
import { baseXpFor } from '../../engine/game/events.js';
import { canonicalHash, checkDeterminism, runSimulation } from '../../engine/game/sim.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { splatBot } from './bot.js';
import { splatStandoff } from './engine.js';
import { SPLAT_GOLDEN, checkGolden } from './golden.js';
import { SPLAT_META } from './meta.js';
import { planId, splatCandidates, splatPublicState } from './module-agent.js';
import { SPLAT_KEYMAP, decodeRelay, encodeRelay, isSplatInput } from './module-keymap.js';
import { deserializeSplat, serializeSplat } from './module-save.js';
import {
  ACHIEVEMENT,
  CUE,
  HOWTO_BRACE,
  HOWTO_INTRO,
  HOWTO_LOB,
  HOWTO_OUTRO,
  HOWTO_PLACE,
  HOWTO_SHOOT,
  NEXT_DELAY,
  PLAN_SECONDS,
  REVEAL_HOLD,
  SIM_HZ,
  SPLAT_XP,
  T_DONE,
  T_FIRE,
  T_LAND,
  draftPlan,
  drainSplat,
  initSplat,
  revealLength,
  scoreOf,
  splatIdle,
  splatXp,
  stepSplat,
  timeLeft,
  timerRuns,
  type SplatGame,
  type SplatInput,
} from './module-state.js';
import { ROUND_LIMIT, arenaOf, isLegalPlan, legalPlans, spotsOf, type ActionKind, type Plan } from './rules.js';
import { splatLayout } from './surface-layout.js';
import { viewOf } from './view.js';

const plan = (spot: number, action: ActionKind, target = -1): Plan => ({ spot, action, target });
const by = (player: number, input: SplatInput): SeatInput<SplatInput>[] => [{ player, input }];

/** A match against the computer with no drill; `seconds` sets the planning timer (0 = none). */
function fresh(seconds = 0, mode: 'vs-ai' | 'lan' | 'attract' = 'vs-ai'): SplatGame {
  const st = initSplat(1, { mode, options: { howto: 'off', planSeconds: seconds } });
  stepSplat(st, []);
  drainSplat(st);
  return st;
}

/** Both seats lock a plan in on the same step; returns the events. */
function both(st: SplatGame, a: Plan, b: Plan): GameEvent[] {
  stepSplat(st, [
    { player: 0, input: { kind: 'commit', plan: a } },
    { player: 1, input: { kind: 'commit', plan: b } },
  ]);
  return [...drainSplat(st)];
}

/** Presses "next" through the reveal on show (once to finish its play, once to move on). */
function pastReveal(st: SplatGame): GameEvent[] {
  const out: GameEvent[] = [];
  for (let i = 0; i < 2 && st.phase === 'reveal'; i++) {
    stepSplat(st, by(0, { kind: 'next' }));
    out.push(...drainSplat(st));
  }
  return out;
}

function round(st: SplatGame, a: Plan, b: Plan): GameEvent[] {
  return [...both(st, a, b), ...pastReveal(st)];
}

function next(st: SplatGame): GameEvent[] {
  for (let i = 0; i <= NEXT_DELAY; i++) stepSplat(st, []);
  stepSplat(st, by(0, { kind: 'next' }));
  return [...drainSplat(st)];
}

/** Seat 0 on spot 0 drenches seat 1 on spot 4 in three rounds (seat 1 fires wide every time). */
function winSet(st: SplatGame): GameEvent[] {
  const out = both(st, plan(0, 'place'), plan(4, 'place'));
  for (let i = 0; i < 3; i++) out.push(...round(st, plan(0, 'shoot', 4), plan(4, 'shoot', 2)));
  return out;
}

describe('splat-standoff module', () => {
  it('passes the contract checks', () => {
    expect(validateGame(splatStandoff)).toEqual([]);
    expect(splatStandoff.meta).toBe(SPLAT_META);
    expect(SPLAT_META).toMatchObject({ id: 'splat-standoff', pacing: 'turn-based', net: 'commit-reveal', simHz: SIM_HZ, players: { min: 2, max: 2 } });
    for (const cue of splatStandoff.events?.cues ?? []) expect(splatStandoff.events?.cueFallbacks?.[cue], cue).toBeDefined();
    expect(splatStandoff.events?.achievements?.map((a) => a.id)).toEqual(expect.arrayContaining(Object.values(ACHIEVEMENT)));
    // The layout fits the smallest view the meta promises.
    const lay = splatLayout(SPLAT_META.minCols, SPLAT_META.minRows);
    expect(lay.mini).toBe(false);
    expect(lay.buttons).toHaveLength(5);
  });

  it('reaches only the engine contracts, util and its own files (the engine-game layer rule)', () => {
    const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
    const gameDir = join(SRC, 'games', 'splat-standoff');
    const seen = new Set<string>();
    const queue = [join(gameDir, 'engine.ts'), join(gameDir, 'meta.ts')];
    const problems: string[] = [];
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      // No clock and no unseeded randomness anywhere in the module.
      if (/Date\.now|Math\.random|performance\.now|setTimeout|setInterval/.test(text)) problems.push(`${relative(SRC, file)} reads a clock or Math.random`);
      for (const m of text.matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+)'/g)) {
        const target = resolve(dirname(file), m[1]!).replace(/\.js$/, '.ts');
        const rel = relative(join(SRC, 'engine'), target);
        if (rel.startsWith('contracts') || rel.startsWith('util')) continue;
        if (!relative(gameDir, target).startsWith('..') && existsSync(target)) queue.push(target);
        else problems.push(`${relative(SRC, file)} → ${relative(SRC, target)}`);
      }
    }
    expect(problems).toEqual([]);
    expect(seen.size).toBeGreaterThanOrEqual(14);
  });
});

describe('splat-standoff: commit, then reveal', () => {
  it('keeps a locked plan to itself until both are in', () => {
    const st = fresh();
    both(st, plan(1, 'place'), plan(3, 'place'));
    expect(st.phase).toBe('plan');
    expect(st.round).toBe(1);
    const before = JSON.stringify(viewOf(st, 1));
    const ducks = JSON.stringify(st.ducks);
    stepSplat(st, by(0, { kind: 'commit', plan: plan(1, 'shoot', 3) }));
    // Step 1: the plan is in `commits`, and nothing public has moved.
    expect(st.commits).toEqual([plan(1, 'shoot', 3), null]);
    expect(st.phase).toBe('plan');
    expect(JSON.stringify(st.ducks)).toBe(ducks);
    expect(st.last).toBeNull();
    expect(st.history).toEqual([]);
    // The other seat learns one thing: that a plan is locked.
    const after = viewOf(st, 1);
    expect(after.rival.locked).toBe(true);
    expect(after.myPlan).toBeNull();
    expect(JSON.stringify({ ...after, rival: { ...after.rival, locked: false }, phaseFrames: 0 })).toBe(JSON.stringify({ ...JSON.parse(before), phaseFrames: 0 }));
    expect(drainSplat(st)).toContainEqual({ type: 'cue', cue: CUE.lock, pitch: 0 });
    // Step 2: the second plan arrives and the round is resolved and put on show.
    stepSplat(st, by(1, { kind: 'commit', plan: plan(3, 'brace') }));
    expect(st.phase).toBe('reveal');
    expect(st.commits).toEqual([null, null]);
    expect(st.last).toMatchObject({ set: 0, round: 1, sides: [{ action: 'shoot', target: 3, result: 'blocked', at: 1 }, { action: 'brace', chipped: true, at: 3 }] });
    expect(st.history).toHaveLength(1);
    expect(st.ducks[1].cover[3]).toBe(1);
    expect(st.ducks[0].pellets).toBe(2);
    expect(drainSplat(st)).toContainEqual({ type: 'cue', cue: CUE.reveal });
  });

  it('takes one plan per seat per round, drops illegal ones, and ignores strangers', () => {
    const st = fresh();
    both(st, plan(1, 'place'), plan(3, 'place'));
    stepSplat(st, by(0, { kind: 'commit', plan: plan(1, 'brace') }));
    stepSplat(st, by(0, { kind: 'commit', plan: plan(1, 'shoot', 3) }));
    expect(st.commits[0]).toEqual(plan(1, 'brace'));
    // Illegal plans from outside: a Lob without the Charge, a step of two with an action, garbage.
    for (const bad of [plan(3, 'lob', 1), plan(1, 'brace'), plan(3, 'reload'), plan(9, 'brace'), plan(3, 'place'), null as unknown as Plan, { spot: 3 } as unknown as Plan]) {
      stepSplat(st, by(1, { kind: 'commit', plan: bad }));
      expect(st.commits[1], JSON.stringify(bad)).toBeNull();
    }
    stepSplat(st, [{ player: 2, input: { kind: 'commit', plan: plan(3, 'brace') } }, { player: -1, input: { kind: 'lock' } }, { player: 1, input: null as unknown as SplatInput }, { player: 1, input: { kind: 'bogus' } as unknown as SplatInput }]);
    expect(st.commits[1]).toBeNull();
    expect(st.phase).toBe('plan');
  });

  it('plays the reveal as a timeline with a cue on every beat, then moves on by itself', () => {
    const st = fresh();
    both(st, plan(1, 'place'), plan(3, 'place'));
    both(st, plan(1, 'shoot', 3), plan(3, 'reload'));
    // Reload needs an empty slot: the plan was dropped, so the round is still open.
    expect(st.phase).toBe('plan');
    stepSplat(st, by(1, { kind: 'commit', plan: plan(3, 'shoot', 0) }));
    drainSplat(st);
    expect(st.phase).toBe('reveal');
    expect(revealLength(st.last)).toBe(T_DONE);
    const cues: [number, string][] = [];
    for (let f = 1; st.phase === 'reveal'; f++) {
      stepSplat(st, []);
      for (const e of drainSplat(st)) if (e.type === 'cue') cues.push([f, e.cue]);
      expect(f).toBeLessThanOrEqual(T_DONE + REVEAL_HOLD);
    }
    expect(cues).toEqual([
      [T_FIRE, CUE.shot],
      [T_FIRE, CUE.shot],
      [T_LAND, CUE.splat],
      [T_LAND, CUE.plop],
      [T_DONE + REVEAL_HOLD, CUE.round],
    ]);
    expect(st.phase).toBe('plan');
    expect(st.round).toBe(2);
    expect(st.ducks[1].feathers).toBe(2);
  });

  it('a seal marks a seat as committed elsewhere: the timer leaves it alone', () => {
    const st = fresh(5, 'lan');
    both(st, plan(1, 'place'), plan(3, 'place'));
    stepSplat(st, by(1, { kind: 'seal' }));
    expect(viewOf(st, 0).rival.locked).toBe(true);
    for (let i = 0; i < 5 * SIM_HZ + 30; i++) stepSplat(st, []);
    // Seat 0 got the default; seat 1's plan is still to come, so nothing is resolved.
    expect(st.commits[0]).toEqual(plan(1, 'brace'));
    expect(st.late).toEqual([true, false]);
    expect(st.phase).toBe('plan');
    stepSplat(st, by(1, { kind: 'commit', plan: plan(3, 'shoot', 1) }));
    expect(st.phase).toBe('reveal');
    expect(st.last?.sides[1]).toMatchObject({ result: 'blocked', late: false });
    expect(st.last?.sides[0]).toMatchObject({ action: 'brace', late: true });
  });
});

describe('splat-standoff: the planning timer', () => {
  it('is 15 seconds of steps by default, 5 to 60 by option, and off at 0 and in attract', () => {
    expect(initSplat(1, { options: { howto: 'off' } }).planFrames).toBe(PLAN_SECONDS * SIM_HZ);
    expect(PLAN_SECONDS * SIM_HZ).toBe(450);
    expect(fresh(5).planFrames).toBe(150);
    expect(fresh(1).planFrames).toBe(150);
    expect(fresh(600).planFrames).toBe(60 * SIM_HZ);
    expect(fresh(0).planFrames).toBe(0);
    expect(initSplat(1, { mode: 'attract' }).planFrames).toBe(0);
  });

  it('runs out on exactly its last step: a duck that has not planned stays and Braces', () => {
    const st = fresh(5);
    both(st, plan(1, 'place'), plan(3, 'place'));
    expect(timerRuns(st)).toBe(true);
    expect(timeLeft(st)).toBe(150);
    const ticks: number[] = [];
    for (let i = 1; i < 150; i++) {
      stepSplat(st, []);
      for (const e of drainSplat(st)) if (e.type === 'cue' && e.cue === CUE.tick) ticks.push(timeLeft(st));
      expect(st.phase).toBe('plan');
    }
    // A tick at three, two and one second left.
    expect(ticks).toEqual([90, 60, 30]);
    expect(timeLeft(st)).toBe(1);
    stepSplat(st, []);
    expect(st.phase).toBe('reveal');
    expect(st.last?.sides.map((s) => [s.action, s.late])).toEqual([
      ['brace', true],
      ['brace', true],
    ]);
    expect(st.ducks.map((d) => [d.pos, d.charge])).toEqual([
      [1, 1],
      [3, 1],
    ]);
    expect(st.stats.map((s) => [s.late, s.acted])).toEqual([
      [1, 1],
      [1, 1],
    ]);
    expect(st.note).toEqual(['late', 'late']);
  });

  it('keeps a plan that was locked in time and defaults only the other duck', () => {
    const st = fresh(5);
    both(st, plan(1, 'place'), plan(3, 'place'));
    stepSplat(st, by(0, { kind: 'commit', plan: plan(1, 'shoot', 3) }));
    for (let i = 0; i < 150; i++) stepSplat(st, []);
    expect(st.last?.sides).toMatchObject([{ action: 'shoot', result: 'blocked', late: false }, { action: 'brace', late: true }]);
  });

  it('puts an unplaced duck on the middle spot, and ignores the draft', () => {
    const st = fresh(5);
    stepSplat(st, by(0, { kind: 'digit', spot: 0 }));
    expect(st.drafts[0].spot).toBe(0);
    for (let i = 0; i < 150; i++) stepSplat(st, []);
    expect(st.phase).toBe('plan');
    expect(st.ducks.map((d) => d.pos)).toEqual([2, 2]);
  });

  it('stops under the rules card against the computer, never between two people', () => {
    const solo = fresh(5);
    both(solo, plan(1, 'place'), plan(3, 'place'));
    for (let i = 0; i < 40; i++) stepSplat(solo, []);
    stepSplat(solo, by(0, { kind: 'help', cmd: 'toggle' }));
    const left = solo.planFrames - solo.phaseFrames;
    expect(timerRuns(solo)).toBe(false);
    expect(timeLeft(solo)).toBe(-1);
    for (let i = 0; i < 400; i++) stepSplat(solo, []);
    expect(solo.phase).toBe('plan');
    stepSplat(solo, by(0, { kind: 'lock' }));
    // Enter closed the card (it did not lock a plan in), and the clock is where it was.
    expect(solo.help[0]).toBe(false);
    expect(solo.commits[0]).toBeNull();
    expect(timeLeft(solo)).toBe(left - 1);

    const lan = fresh(5, 'lan');
    both(lan, plan(1, 'place'), plan(3, 'place'));
    stepSplat(lan, by(0, { kind: 'help', cmd: 'toggle' }));
    expect(timerRuns(lan)).toBe(true);
    for (let i = 0; i < 150; i++) stepSplat(lan, []);
    expect(lan.phase).toBe('reveal');
  });
});

describe('splat-standoff: sets and the match', () => {
  it('ends a set when a duck is drenched, with a card that waits for the player', () => {
    const st = fresh();
    const ev = winSet(st);
    expect(st.phase).toBe('set-over');
    expect(st.setWinner).toBe(0);
    expect(st.sets).toEqual([1, 0]);
    expect(st.ducks[1].feathers).toBe(0);
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.set });
    expect(ev).toContainEqual({ type: 'score', player: 0, score: 130 });
    expect(ev).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.mindReader });
    expect(ev.filter((e) => e.type === 'result')).toEqual([]);
    expect(scoreOf(st, 0)).toBe(130);
    // "Next" is not taken before the card has been up for a moment.
    stepSplat(st, by(0, { kind: 'next' }));
    expect(st.phase).toBe('set-over');
    next(st);
    expect(st).toMatchObject({ phase: 'place', set: 1, round: 0, sets: [1, 0], lastFeather: false });
    expect(st.ducks.map((d) => [d.feathers, d.pellets, d.charge, d.pos])).toEqual([
      [3, 3, 0, -1],
      [3, 3, 0, -1],
    ]);
    expect(st.ducks[1].cover).toEqual([2, 2, 2, 2, 2]);
  });

  it('ends the match at two sets with one result naming the winner, then starts a new one', () => {
    const st = fresh();
    winSet(st);
    next(st);
    const ev = winSet(st);
    expect(st.phase).toBe('match-over');
    expect(st.matchWinner).toBe(0);
    const results = ev.filter((e) => e.type === 'result');
    expect(results).toEqual([
      { type: 'result', outcome: 'win', winner: 0, scores: [260, 0], stats: { rounds: 6, sets0: 2, sets1: 0, splats0: 6, splats1: 0, blocks0: 0, blocks1: 0, acted0: 8, acted1: 8 } },
    ]);
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.match });
    const result = results[0] as Extract<GameEvent, { type: 'result' }>;
    expect(splatStandoff.events?.xpFor).toBe(splatXp);
    expect(baseXpFor(splatStandoff, result, 0)).toBe(SPLAT_XP.win);
    expect(baseXpFor(splatStandoff, result, 1)).toBe(SPLAT_XP.loss);
    expect(splatXp({ ...result, stats: { ...result.stats, acted0: 0 } }, 0)).toBe(0);
    expect(splatXp({ type: 'result', outcome: 'abandoned' }, 0)).toBe(0);
    next(st);
    expect(st).toMatchObject({ phase: 'place', match: 1, set: 0, sets: [0, 0], matchWinner: -1 });
    expect(st.history).toEqual([]);
    expect(st.stats[0].hits).toBe(0);
  });

  it('a best of three can go to a third set', () => {
    const st = fresh();
    winSet(st);
    next(st);
    both(st, plan(0, 'place'), plan(4, 'place'));
    for (let i = 0; i < 3; i++) round(st, plan(0, 'shoot', 2), plan(4, 'shoot', 0));
    expect(st).toMatchObject({ phase: 'set-over', sets: [1, 1], setWinner: 1 });
    next(st);
    expect(st.set).toBe(2);
    const ev = winSet(st);
    expect(st).toMatchObject({ phase: 'match-over', sets: [2, 1], matchWinner: 0 });
    expect(ev.filter((e) => e.type === 'result')).toHaveLength(1);
  });

  it(`ends a set at dusk after ${ROUND_LIMIT} rounds: more dry feathers wins`, () => {
    const st = fresh();
    both(st, plan(0, 'place'), plan(4, 'place'));
    round(st, plan(0, 'shoot', 4), plan(4, 'shoot', 2));
    for (let r = 2; r <= ROUND_LIMIT; r++) {
      expect(st.phase).toBe('plan');
      expect(st.round).toBe(r);
      round(st, plan(0, 'brace'), plan(4, 'brace'));
    }
    expect(st).toMatchObject({ phase: 'set-over', setWinner: 0, sets: [1, 0] });
    expect(st.ducks.map((d) => d.feathers)).toEqual([3, 2]);
  });

  it('goes to Last Feather when dusk finds the ducks level', () => {
    const st = fresh();
    both(st, plan(0, 'place'), plan(4, 'place'));
    for (let r = 1; r <= ROUND_LIMIT; r++) round(st, plan(0, 'brace'), plan(4, 'brace'));
    expect(st).toMatchObject({ phase: 'place', lastFeather: true, round: 0, suddenDeaths: 1, set: 0, sets: [0, 0] });
    expect(st.ducks.map((d) => [d.feathers, d.pellets, d.charge, d.pos])).toEqual([
      [1, 3, 0, -1],
      [1, 3, 0, -1],
    ]);
    expect(spotsOf(st.masks[0])).toEqual([1, 2, 3]);
    // Only the middle three spots, and no Brace.
    stepSplat(st, by(0, { kind: 'commit', plan: plan(0, 'place') }));
    expect(st.commits[0]).toBeNull();
    both(st, plan(1, 'place'), plan(3, 'place'));
    stepSplat(st, by(0, { kind: 'commit', plan: plan(1, 'brace') }));
    expect(st.commits[0]).toBeNull();
    // Both splatted at once: another Last Feather.
    round(st, plan(1, 'shoot', 3), plan(3, 'shoot', 1));
    expect(st).toMatchObject({ phase: 'place', lastFeather: true, suddenDeaths: 2 });
    both(st, plan(1, 'place'), plan(3, 'place'));
    const ev = round(st, plan(1, 'shoot', 3), plan(3, 'shoot', 2));
    expect(st).toMatchObject({ phase: 'set-over', setWinner: 0, sets: [1, 0] });
    expect(ev).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.lastFeather });
  });

  it('goes to Last Feather when both ducks are drenched in the same round', () => {
    const st = fresh();
    both(st, plan(1, 'place'), plan(3, 'place'));
    for (let i = 0; i < 3; i++) round(st, plan(1, 'shoot', 3), plan(3, 'shoot', 1));
    expect(st).toMatchObject({ phase: 'place', lastFeather: true, sets: [0, 0] });
  });

  it('awards the hidden-play and blocking achievements to the player only', () => {
    const st = fresh();
    both(st, plan(0, 'place'), plan(4, 'place'));
    const ev: GameEvent[] = [];
    // Two blocks in one set (Thunk Thunk); the bot blocking earns nothing.
    ev.push(...round(st, plan(0, 'brace'), plan(4, 'shoot', 0)));
    ev.push(...round(st, plan(1, 'brace'), plan(4, 'shoot', 1)));
    expect(ev.filter((e) => e.type === 'achievement')).toEqual([{ type: 'achievement', id: ACHIEVEMENT.thunkThunk }]);
    ev.length = 0;
    ev.push(...round(st, plan(1, 'shoot', 4), plan(4, 'brace')));
    ev.push(...round(st, plan(1, 'shoot', 4), plan(4, 'brace')));
    expect(ev.filter((e) => e.type === 'achievement')).toEqual([]);
  });

  it("idles only when nothing can change without the player's input", () => {
    const st = fresh();
    expect(splatIdle(st)).toBe(false);
    for (let i = 0; i < 60; i++) stepSplat(st, []);
    expect(splatIdle(st)).toBe(true);
    const timed = fresh(5);
    for (let i = 0; i < 60; i++) stepSplat(timed, []);
    expect(splatIdle(timed)).toBe(false);
    const done = fresh();
    winSet(done);
    for (let i = 0; i < NEXT_DELAY + 4; i++) stepSplat(done, []);
    expect(splatIdle(done)).toBe(true);
    expect(splatIdle(initSplat(1, { mode: 'attract' }))).toBe(false);
  });

  it('starts the music once and is deterministic over many bot rounds', () => {
    const st = initSplat(3, { options: { howto: 'off' } });
    stepSplat(st, []);
    expect(drainSplat(st)).toContainEqual({ type: 'music', track: 'bgm.party' });
    stepSplat(st, []);
    expect(drainSplat(st)).toEqual([]);
    const seats = [
      { kind: 'bot' as const, name: 'A', level: 'hard' as const },
      { kind: 'bot' as const, name: 'B', level: 'easy' as const },
    ];
    expect(checkDeterminism({ game: splatStandoff, seed: 5, steps: 60 * 30, opts: { seats, mode: 'attract' } })).toEqual({ ok: true });
  });

  it('replays the golden matches to their pinned hashes', () => {
    for (const run of SPLAT_GOLDEN) expect(run.hashes.length).toBe(run.steps / 300);
    expect(checkGolden()).toEqual([]);
  });

  it('gives the same hash for the same seed and inputs, and another for another seed', () => {
    const seats = [
      { kind: 'bot' as const, name: 'A', level: 'normal' as const },
      { kind: 'bot' as const, name: 'B', level: 'normal' as const },
    ];
    const run = (seed: number) => runSimulation({ game: splatStandoff, seed, steps: 900, opts: { seats, mode: 'attract' } });
    const a = run(11);
    const b = run(11);
    expect(a.hash).toBe(b.hash);
    expect(run(12).hash).not.toBe(a.hash);
    // The recorded inputs alone reproduce the run, with the bots switched off.
    const replayed = runSimulation({ game: splatStandoff, seed: 11, steps: 900, opts: { seats, mode: 'attract' }, bots: false, inputs: (frame) => a.inputs[frame] });
    expect(replayed.hash).toBe(a.hash);
  });
});

describe('splat-standoff: planning by keys and clicks', () => {
  const placed = (): SplatGame => {
    const st = fresh();
    both(st, plan(2, 'place'), plan(2, 'place'));
    return st;
  };
  const send = (st: SplatGame, ...inputs: SplatInput[]): void => {
    for (const input of inputs) stepSplat(st, by(0, input));
  };

  it('picks a start spot with the cursor, a digit or a click, and Enter locks it', () => {
    const st = fresh();
    expect(st.drafts[0].spot).toBe(2);
    send(st, { kind: 'cursor', dir: 1 }, { kind: 'cursor', dir: 1 }, { kind: 'cursor', dir: 1 });
    expect(st.drafts[0].spot).toBe(4);
    send(st, { kind: 'digit', spot: 0 });
    expect(draftPlan(st, 0)).toEqual(plan(0, 'place'));
    send(st, { kind: 'tap', zone: 'near', index: 3 }, { kind: 'action', action: 'shoot' }, { kind: 'tap', zone: 'far', index: 1 });
    expect(draftPlan(st, 0)).toEqual(plan(3, 'place'));
    send(st, { kind: 'lock' });
    expect(st.commits[0]).toEqual(plan(3, 'place'));
    send(st, { kind: 'digit', spot: 0 }, { kind: 'lock' });
    expect(st.commits[0]).toEqual(plan(3, 'place'));
    expect(st.note[0]).toBe('locked');
  });

  it('starts every round on "stay and Brace"', () => {
    const st = placed();
    expect(draftPlan(st, 0)).toEqual(plan(2, 'brace'));
    expect(st.drafts[0].far).toBe(false);
  });

  it('Shoot moves the cursor to the far bank; arrows, digits and clicks aim', () => {
    const st = placed();
    send(st, { kind: 'action', action: 'shoot' });
    expect(st.drafts[0].far).toBe(true);
    send(st, { kind: 'cursor', dir: -1 }, { kind: 'cursor', dir: -1 }, { kind: 'cursor', dir: -1 });
    expect(draftPlan(st, 0)).toEqual(plan(2, 'shoot', 0));
    send(st, { kind: 'digit', spot: 4 });
    expect(draftPlan(st, 0)).toEqual(plan(2, 'shoot', 4));
    send(st, { kind: 'focus', bank: 'near' }, { kind: 'cursor', dir: 1 });
    expect(draftPlan(st, 0)).toEqual(plan(3, 'shoot', 4));
    send(st, { kind: 'focus', bank: 'toggle' }, { kind: 'cursor', dir: -1 });
    expect(draftPlan(st, 0)).toEqual(plan(3, 'shoot', 3));
    send(st, { kind: 'lock' });
    expect(st.commits[0]).toEqual(plan(3, 'shoot', 3));
  });

  it('a click on a far cover aims (and chooses Shoot), a click on a near cover moves, buttons act, LOCK IN locks', () => {
    const st = placed();
    send(st, { kind: 'tap', zone: 'far', index: 4 });
    expect(draftPlan(st, 0)).toEqual(plan(2, 'shoot', 4));
    send(st, { kind: 'tap', zone: 'near', index: 1 });
    expect(draftPlan(st, 0)).toEqual(plan(1, 'shoot', 4));
    send(st, { kind: 'tap', zone: 'action', index: 1 });
    expect(draftPlan(st, 0)).toEqual(plan(1, 'brace'));
    send(st, { kind: 'tap', zone: 'far', index: 0 }, { kind: 'clear' });
    expect(draftPlan(st, 0)).toEqual(plan(1, 'brace'));
    send(st, { kind: 'tap', zone: 'none', index: 0 });
    expect(st.commits[0]).toBeNull();
    send(st, { kind: 'tap', zone: 'lock', index: 0 });
    expect(st.commits[0]).toEqual(plan(1, 'brace'));
  });

  it('Shift+arrows aim a Dive, which leaves no action', () => {
    const st = placed();
    send(st, { kind: 'action', action: 'shoot' }, { kind: 'dive', dir: 1 });
    expect(draftPlan(st, 0)).toEqual(plan(4, 'dive'));
    send(st, { kind: 'dive', dir: -1 });
    expect(draftPlan(st, 0)).toEqual(plan(0, 'dive'));
    send(st, { kind: 'tap', zone: 'near', index: 4 }, { kind: 'lock' });
    expect(st.commits[0]).toEqual(plan(4, 'dive'));
  });

  it('refuses what the duck cannot do and says why', () => {
    const st = placed();
    const refused = (input: SplatInput, note: string): void => {
      drainSplat(st);
      send(st, input);
      expect(st.note[0]).toBe(note);
      expect(drainSplat(st)).toContainEqual({ type: 'cue', cue: CUE.bump, volume: 0.6 });
    };
    refused({ kind: 'action', action: 'lob' }, 'no-charge');
    refused({ kind: 'action', action: 'reload' }, 'full');
    expect(draftPlan(st, 0)).toEqual(plan(2, 'brace'));
    st.ducks[0].pellets = 0;
    refused({ kind: 'primary' }, 'no-pellets');
    refused({ kind: 'tap', zone: 'far', index: 1 }, 'no-pellets');
    // Out of pellets but holding the Charge: a click on a far cover aims a Lob.
    st.ducks[0].charge = 1;
    send(st, { kind: 'tap', zone: 'far', index: 1 });
    expect(draftPlan(st, 0)).toEqual(plan(2, 'lob', 1));
    // The note fades.
    st.note[0] = 'full';
    st.noteAge[0] = 0;
    for (let i = 0; i < 80; i++) stepSplat(st, []);
    expect(st.note[0]).toBe('');
  });

  it('the first Enter in a reveal skips to its end (cues and all), the second moves on', () => {
    const st = placed();
    both(st, plan(2, 'shoot', 2), plan(2, 'brace'));
    stepSplat(st, by(0, { kind: 'lock' }));
    expect(st.phase).toBe('reveal');
    // The animation is over (the step that skipped it also counted itself).
    expect(st.phaseFrames).toBe(T_DONE + 1);
    expect(drainSplat(st).filter((e) => e.type === 'cue').map((e) => (e as { cue: string }).cue)).toEqual([CUE.shot, CUE.thunk]);
    stepSplat(st, by(0, { kind: 'tap', zone: 'none', index: 0 }));
    expect(st.phase).toBe('plan');
    expect(st.round).toBe(2);
  });

  it('maps keys and clicks to inputs', () => {
    const view = { width: 117, height: 39 };
    const feed = (ev: InputEvent): SplatInput | null => {
      const tracker = fakeTracker([SPLAT_KEYMAP]);
      return splatStandoff.input(ev, { actions: tracker.feed(ev), view } as never);
    };
    const table: [InputEvent, SplatInput | null][] = [
      [key('left'), { kind: 'cursor', dir: -1 }],
      [key('right'), { kind: 'cursor', dir: 1 }],
      [key('q', { code: 'a' }), { kind: 'cursor', dir: -1 }],
      [key('d'), { kind: 'cursor', dir: 1 }],
      [key('left', { mods: Mod.Shift }), { kind: 'dive', dir: -1 }],
      [key('right', { mods: Mod.Shift }), { kind: 'dive', dir: 1 }],
      [key('1'), { kind: 'digit', spot: 0 }],
      [key('5'), { kind: 'digit', spot: 4 }],
      [key('tab'), { kind: 'focus', bank: 'toggle' }],
      [key('up'), { kind: 'focus', bank: 'far' }],
      [key('down'), { kind: 'focus', bank: 'near' }],
      [key('f'), { kind: 'action', action: 'shoot' }],
      [key('b'), { kind: 'action', action: 'brace' }],
      [key('r'), { kind: 'action', action: 'reload' }],
      [key('l'), { kind: 'action', action: 'lob' }],
      [key('space'), { kind: 'primary' }],
      [key('enter'), { kind: 'lock' }],
      [key('h'), { kind: 'help', cmd: 'toggle' }],
      [key('x'), { kind: 'help', cmd: 'skip' }],
      [key('6'), null],
      [key('z'), null],
      [mouse('down', 0, 0, { button: 'right' }), { kind: 'clear' }],
    ];
    for (const [ev, want] of table) expect(feed(ev), JSON.stringify(ev)).toEqual(want);
    // Q is the host's: the keymap binds it to 'game.quit' and the game makes nothing of it.
    expect(SPLAT_KEYMAP.bindings.find((b) => b.action === 'game.quit')).toBeDefined();
    // Clicks land on what the layout drew there.
    const lay = splatLayout(view.width, view.height);
    for (let i = 0; i < 5; i++) {
      const cx = lay.spotX[i]! + Math.floor(lay.spotW / 2);
      expect(feed(mouse('down', cx, lay.nearBank.y + 1))).toEqual({ kind: 'tap', zone: 'near', index: i });
      expect(feed(mouse('down', cx, lay.nearBank.y + lay.nearBank.height - 1))).toEqual({ kind: 'tap', zone: 'near', index: i });
      expect(feed(mouse('down', cx, lay.farBank.y + lay.farBank.height - 1))).toEqual({ kind: 'tap', zone: 'far', index: i });
      const b = lay.buttons[i]!;
      expect(feed(mouse('down', b.x + 1, b.y))).toEqual(i === 4 ? { kind: 'tap', zone: 'lock', index: 0 } : { kind: 'tap', zone: 'action', index: i });
    }
    expect(feed(mouse('down', 3, lay.pond.y))).toEqual({ kind: 'tap', zone: 'none', index: 0 });
    expect(feed(mouse('up', 3, lay.pond.y))).toBeNull();
    // The drill's chips say which one they are: the step knows whether they are on screen.
    const [drill, skip] = lay.chips as [typeof lay.chips[number], typeof lay.chips[number]];
    expect(feed(mouse('down', drill.x, drill.y))).toMatchObject({ kind: 'tap', chip: 'drill' });
    expect(feed(mouse('down', skip.x + skip.width - 1, skip.y))).toMatchObject({ kind: 'tap', chip: 'skip' });
    expect(feed(mouse('down', drill.x - 1, drill.y))).not.toHaveProperty('chip');
    expect(feed(mouse('down', view.width - 2, 0))).toEqual({ kind: 'tap', zone: 'none', index: 0, chip: 'leave' });
  });

  it('validates inputs from untrusted replays and peers', () => {
    const good: SplatInput[] = [
      { kind: 'digit', spot: 4 },
      { kind: 'cursor', dir: -1 },
      { kind: 'dive', dir: 1 },
      { kind: 'focus', bank: 'toggle' },
      { kind: 'action', action: 'lob' },
      { kind: 'primary' },
      { kind: 'clear' },
      { kind: 'tap', zone: 'far', index: 2 },
      { kind: 'tap', zone: 'none', index: 0, chip: 'skip' },
      { kind: 'lock' },
      { kind: 'next' },
      { kind: 'commit', plan: plan(2, 'shoot', 4) },
      { kind: 'seal' },
      { kind: 'help', cmd: 'skip' },
    ];
    for (const g of good) expect(isSplatInput(g), JSON.stringify(g)).toBe(true);
    const bad: unknown[] = [null, 3, {}, { kind: 'fly' }, { kind: 'digit', spot: 5 }, { kind: 'cursor', dir: 2 }, { kind: 'focus', bank: 'sky' }, { kind: 'action', action: 'dive' }, { kind: 'tap', zone: 'far', index: 9 }, { kind: 'tap', zone: 'far', index: 1, chip: 'fly' }, { kind: 'commit' }, { kind: 'commit', plan: { spot: 1, action: 'nuke', target: -1 } }, { kind: 'help', cmd: 'all' }];
    for (const b of bad) expect(isSplatInput(b), JSON.stringify(b)).toBe(false);
  });

  it('packs the three relayed inputs into two bytes and rejects anything else', () => {
    for (const input of [{ kind: 'next' }, { kind: 'seal' }, { kind: 'commit', plan: plan(3, 'lob', 1) }, { kind: 'commit', plan: plan(0, 'place') }] as SplatInput[]) {
      const bytes = encodeRelay(input)!;
      expect(bytes).toHaveLength(2);
      expect(decodeRelay(bytes)).toEqual(input);
    }
    // Draft edits stay on the machine that made them.
    expect(encodeRelay({ kind: 'cursor', dir: 1 })).toBeUndefined();
    expect(encodeRelay({ kind: 'lock' })).toBeUndefined();
    for (const junk of [[], [1], [9, 0], [3, 200], [1, 1], [3, 7, 7]]) expect(decodeRelay(Uint8Array.from(junk))).toBeUndefined();
  });
});

describe('splat-standoff: the first-launch drill', () => {
  it('runs on the first launch against the computer only', () => {
    expect(initSplat(1, {})).toMatchObject({ phase: 'howto', howto: HOWTO_INTRO });
    expect(initSplat(1, { mode: 'vs-ai' }).howto).toBe(HOWTO_INTRO);
    // The hub passes the player's best once there is one (the drill itself leaves a score of 0).
    expect(initSplat(1, { mode: 'vs-ai', best: 0 }).howto).toBe(-1);
    expect(initSplat(1, { mode: 'vs-ai', best: 260 }).phase).toBe('place');
    expect(initSplat(1, { mode: 'vs-ai', best: 260, options: { howto: 'on' } }).howto).toBe(HOWTO_INTRO);
    expect(initSplat(1, { options: { howto: 'off' } }).howto).toBe(-1);
    expect(initSplat(1, { mode: 'attract' }).howto).toBe(-1);
    expect(initSplat(1, { mode: 'lan' }).howto).toBe(-1);
  });

  it('teaches a start spot, Shoot, Brace and Lob with the real controls, then starts the match', () => {
    const st = initSplat(1, { options: { planSeconds: 5 } });
    const go = (...inputs: SplatInput[]): GameEvent[] => {
      const out: GameEvent[] = [];
      for (const input of inputs) {
        stepSplat(st, by(0, input));
        out.push(...drainSplat(st));
      }
      return out;
    };
    const wait = (n: number): void => {
      for (let i = 0; i < n; i++) stepSplat(st, []);
    };
    expect(serializeSplat(st)).toBeNull();
    wait(NEXT_DELAY);
    go({ kind: 'lock' });
    expect(st).toMatchObject({ phase: 'place', howto: HOWTO_PLACE });
    // No timer in the drill, however long the player takes.
    expect(timerRuns(st)).toBe(false);
    wait(600);
    expect(st.phase).toBe('place');
    go({ kind: 'digit', spot: 1 }, { kind: 'lock' });
    expect(st).toMatchObject({ phase: 'plan', howto: HOWTO_SHOOT });
    expect(st.ducks[0].pos).toBe(1);
    // The lesson wants a Shoot: a Brace is refused.
    go({ kind: 'lock' });
    expect(st.note[0]).toBe('lesson');
    expect(st.commits[0]).toBeNull();
    go({ kind: 'action', action: 'shoot' }, { kind: 'digit', spot: 3 }, { kind: 'lock' });
    expect(st.phase).toBe('reveal');
    expect(st.last?.sides).toMatchObject([{ action: 'shoot', target: 3, result: 'blocked' }, { action: 'brace', at: 3, chipped: true }]);
    // The reveal waits for the player in the drill.
    wait(T_DONE + REVEAL_HOLD + 60);
    expect(st.phase).toBe('reveal');
    go({ kind: 'lock' });
    expect(st).toMatchObject({ phase: 'plan', howto: HOWTO_BRACE });
    go({ kind: 'action', action: 'brace' }, { kind: 'lock' });
    expect(st.last?.sides).toMatchObject([{ action: 'brace', chipped: true }, { action: 'shoot', target: 1, result: 'blocked' }]);
    expect(st.ducks[0].charge).toBe(1);
    go({ kind: 'lock' }, { kind: 'lock' });
    expect(st).toMatchObject({ phase: 'plan', howto: HOWTO_LOB });
    go({ kind: 'action', action: 'lob' }, { kind: 'digit', spot: 2 }, { kind: 'lock' });
    expect(st.last?.sides).toMatchObject([{ action: 'lob', target: 2, result: 'hit' }, { action: 'brace', hurt: true }]);
    go({ kind: 'lock' }, { kind: 'lock' });
    expect(st).toMatchObject({ phase: 'howto', howto: HOWTO_OUTRO });
    wait(NEXT_DELAY);
    const ev = go({ kind: 'primary' });
    // The match starts clean: nothing of the drill counts.
    expect(st).toMatchObject({ phase: 'place', howto: -1, set: 0, round: 0, sets: [0, 0], lastFeather: false });
    expect(st.history).toEqual([]);
    expect(st.stats[0]).toMatchObject({ hits: 0, shots: 0, acted: 0 });
    expect(st.ducks.map((d) => [d.feathers, d.pellets, d.charge, d.pos])).toEqual([
      [3, 3, 0, -1],
      [3, 3, 0, -1],
    ]);
    expect(st.ducks[1].cover).toEqual([2, 2, 2, 2, 2]);
    // A score of 0 tells the hub the drill is done; no result, no achievements came out of it.
    expect(ev).toContainEqual({ type: 'score', player: 0, score: 0 });
    expect(timerRuns(st)).toBe(true);
  });

  it('X skips it from any lesson, and the bot leaves the drill alone', () => {
    for (const lessons of [0, 1, 2]) {
      const st = initSplat(1, {});
      for (let i = 0; i < NEXT_DELAY; i++) stepSplat(st, []);
      if (lessons >= 1) stepSplat(st, by(0, { kind: 'lock' }));
      if (lessons >= 2) stepSplat(st, by(0, { kind: 'lock' }));
      const rng = createRng(1);
      for (let i = 0; i < 80; i++) expect(splatBot(st, 1, 'hard', rng)).toBeNull();
      stepSplat(st, by(1, { kind: 'help', cmd: 'skip' }));
      expect(st.howto).toBeGreaterThanOrEqual(0);
      drainSplat(st);
      stepSplat(st, by(0, { kind: 'help', cmd: 'skip' }));
      expect(st).toMatchObject({ phase: 'place', howto: -1, round: 0 });
      expect(drainSplat(st)).toContainEqual({ type: 'score', player: 0, score: 0 });
    }
  });

  it('a click answers the first card on its two chips only, and leaves a lesson on the one in the header', () => {
    const tap = (chip?: 'drill' | 'skip' | 'leave'): SplatInput => ({ kind: 'tap', zone: 'none', index: 0, ...(chip === undefined ? {} : { chip }) });
    const intro = (): SplatGame => {
      const st = initSplat(1, {});
      for (let i = 0; i < NEXT_DELAY; i++) stepSplat(st, []);
      return st;
    };
    const skipped = intro();
    stepSplat(skipped, by(0, tap('skip')));
    expect(skipped).toMatchObject({ phase: 'place', howto: -1 });
    const st = intro();
    // Beside the chips nothing happens, nor where the header will have its own.
    stepSplat(st, by(0, tap()));
    stepSplat(st, by(0, tap('leave')));
    expect(st).toMatchObject({ phase: 'howto', howto: HOWTO_INTRO });
    stepSplat(st, by(0, tap('drill')));
    expect(st).toMatchObject({ phase: 'place', howto: HOWTO_PLACE });
    // The first card's chips are gone now; the rival cannot leave for the player.
    stepSplat(st, by(0, tap('skip')));
    stepSplat(st, by(1, tap('leave')));
    expect(st.howto).toBe(HOWTO_PLACE);
    // In the middle of a reveal, too: `Skip the drill` is still up there.
    stepSplat(st, by(0, { kind: 'lock' }));
    stepSplat(st, by(0, { kind: 'action', action: 'shoot' }));
    stepSplat(st, by(0, { kind: 'lock' }));
    expect(st).toMatchObject({ phase: 'reveal', howto: HOWTO_SHOOT });
    drainSplat(st);
    stepSplat(st, by(0, tap('leave')));
    expect(st).toMatchObject({ phase: 'place', howto: -1, round: 0 });
    expect(drainSplat(st)).toContainEqual({ type: 'score', player: 0, score: 0 });
    // A plan the lesson has just refused is not held against the match.
    const refused = intro();
    stepSplat(refused, by(0, tap('drill')));
    stepSplat(refused, by(0, { kind: 'lock' }));
    stepSplat(refused, by(0, { kind: 'lock' }));
    expect(refused.howto).toBe(HOWTO_SHOOT);
    expect(refused.note[0]).not.toBe('');
    stepSplat(refused, by(0, tap('leave')));
    expect(refused).toMatchObject({ phase: 'place', howto: -1, note: ['', ''] });
    // In a match the same cell is just the header.
    const before = st.phase;
    stepSplat(st, by(0, tap('leave')));
    expect(st.phase).toBe(before);
  });

  it('a right-click on the intro card skips it too, and only there', () => {
    const st = initSplat(1, {});
    for (let i = 0; i < NEXT_DELAY; i++) stepSplat(st, []);
    // The rival seat's right-click does nothing.
    stepSplat(st, by(1, { kind: 'clear' }));
    expect(st).toMatchObject({ phase: 'howto', howto: HOWTO_INTRO });
    drainSplat(st);
    stepSplat(st, by(0, { kind: 'clear' }));
    expect(st).toMatchObject({ phase: 'place', howto: -1 });
    expect(drainSplat(st)).toContainEqual({ type: 'score', player: 0, score: 0 });
    // Inside a lesson a right-click only drops the target: the drill goes on.
    const lesson = initSplat(1, {});
    for (let i = 0; i < NEXT_DELAY; i++) stepSplat(lesson, []);
    stepSplat(lesson, by(0, { kind: 'lock' }));
    expect(lesson.howto).toBe(HOWTO_PLACE);
    stepSplat(lesson, by(0, { kind: 'clear' }));
    expect(lesson.howto).toBe(HOWTO_PLACE);
  });
});

describe('splat-standoff: only the player paces the show against the computer', () => {
  const NEXT_INPUT: SplatInput = { kind: 'next' };

  it("a bot or agent seat's go-on cannot cut the reveal, skip a card or start a new match", () => {
    const st = fresh();
    both(st, plan(0, 'place'), plan(4, 'place'));
    both(st, plan(0, 'shoot', 4), plan(4, 'shoot', 2));
    expect(st.phase).toBe('reveal');
    for (const input of [NEXT_INPUT, { kind: 'lock' }, { kind: 'primary' }, { kind: 'tap', zone: 'none', index: 0 }] as SplatInput[]) {
      const at = st.phaseFrames;
      stepSplat(st, by(1, input));
      expect(st.phase).toBe('reveal');
      expect(st.phaseFrames).toBe(at + 1);
    }
    // Past the animation the seat still cannot move on; the player can.
    while (st.phaseFrames < revealLength(st.last)) stepSplat(st, []);
    stepSplat(st, by(1, NEXT_INPUT));
    expect(st.phase).toBe('reveal');
    stepSplat(st, by(0, NEXT_INPUT));
    expect(st.phase).toBe('plan');
    // The set card waits for the player alone.
    for (let i = 0; i < 2; i++) round(st, plan(0, 'shoot', 4), plan(4, 'shoot', 2));
    expect(st.phase).toBe('set-over');
    for (let i = 0; i <= NEXT_DELAY; i++) stepSplat(st, []);
    stepSplat(st, by(1, NEXT_INPUT));
    expect(st.phase).toBe('set-over');
    stepSplat(st, by(0, NEXT_INPUT));
    expect(st.phase).toBe('place');
    // The match card too: the agent cannot start a new match.
    winSet(st);
    expect(st.phase).toBe('match-over');
    for (let i = 0; i <= NEXT_DELAY; i++) stepSplat(st, []);
    stepSplat(st, by(1, NEXT_INPUT));
    expect(st.phase).toBe('match-over');
    expect(st.sets).toEqual([2, 0]);
    stepSplat(st, by(0, NEXT_INPUT));
    expect(st.phase).toBe('place');
    expect(st.sets).toEqual([0, 0]);
  });

  it("offers 'next' to the player only, never to the computer's seat", () => {
    const st = fresh();
    both(st, plan(0, 'place'), plan(4, 'place'));
    both(st, plan(0, 'shoot', 4), plan(4, 'shoot', 2));
    while (st.phaseFrames < revealLength(st.last)) stepSplat(st, []);
    expect(splatCandidates(st, 0).map((c) => c.id)).toEqual(['next']);
    expect(splatCandidates(st, 1)).toEqual([]);
    const card = fresh();
    winSet(card);
    for (let i = 0; i <= NEXT_DELAY; i++) stepSplat(card, []);
    expect(card.phase).toBe('set-over');
    expect(splatCandidates(card, 0).map((c) => c.id)).toEqual(['next']);
    expect(splatCandidates(card, 1)).toEqual([]);
    // Between two people either seat may go on.
    const lan = fresh(0, 'lan');
    winSet(lan);
    for (let i = 0; i <= NEXT_DELAY; i++) stepSplat(lan, []);
    expect(splatCandidates(lan, 1).map((c) => c.id)).toEqual(['next']);
    stepSplat(lan, by(1, NEXT_INPUT));
    expect(lan.phase).toBe('place');
  });
});

describe('splat-standoff: hidden information', () => {
  /** Two matches that differ only in what seat `hider` hides: its spot, its locked plan, its draft. */
  function twins(seed: number, hider: number): [SplatGame, SplatGame] | undefined {
    const seats = [
      { kind: 'bot' as const, name: 'A', level: 'normal' as const },
      { kind: 'bot' as const, name: 'B', level: 'hard' as const },
    ];
    let found: SplatGame | undefined;
    runSimulation({
      game: splatStandoff,
      seed,
      steps: 2400,
      opts: { seats, mode: 'lan', options: { planSeconds: 0 } },
      onStep: (state) => {
        // A planning step where the hider has locked in, the other has not, and its spot is not known.
        if (found === undefined && state.phase === 'plan' && state.commits[hider] !== null && state.commits[1 - hider] === null && spotsOf(state.masks[hider]!).length > 1 && state.round >= 2 + (seed % 3)) {
          found = JSON.parse(JSON.stringify(state)) as SplatGame;
        }
      },
    });
    if (found === undefined) return undefined;
    const a = found;
    const b = JSON.parse(JSON.stringify(a)) as SplatGame;
    const duck = b.ducks[hider]!;
    const elsewhere = spotsOf(b.masks[hider]!).filter((s) => s !== duck.pos);
    duck.pos = elsewhere[seed % elsewhere.length]!;
    const plans = legalPlans(duck, arenaOf(b.lastFeather)).filter((p) => JSON.stringify(p) !== JSON.stringify(a.commits[hider]));
    b.commits[hider] = plans[(seed * 7) % plans.length]!;
    b.drafts[hider] = { spot: duck.pos, action: 'shoot', target: (seed + 1) % 5, far: true };
    b.from[hider] = duck.pos;
    return [a, b];
  }

  it('the rival\'s spot, locked plan and draft are not in a seat\'s view, prompt or candidates', () => {
    let checked = 0;
    for (let seed = 1; seed <= 40; seed++) {
      for (const hider of [0, 1]) {
        const pair = twins(seed, hider);
        if (pair === undefined) continue;
        const [a, b] = pair;
        const seat = 1 - hider;
        expect(a.ducks[hider]!.pos).not.toBe(b.ducks[hider]!.pos);
        expect(a.commits[hider]).not.toEqual(b.commits[hider]);
        expect(viewOf(a, seat)).toEqual(viewOf(b, seat));
        expect(splatPublicState(a, seat)).toBe(splatPublicState(b, seat));
        expect(splatCandidates(a, seat)).toEqual(splatCandidates(b, seat));
        expect(splatStandoff.publicState!(a, seat)).toBe(splatStandoff.publicState!(b, seat));
        // The hider's own view does differ: the comparison is not vacuous.
        expect(viewOf(a, hider)).not.toEqual(viewOf(b, hider));
        checked++;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(30);
  });

  it('a view has no field for the rival\'s plan or draft at all', () => {
    const st = fresh();
    both(st, plan(1, 'place'), plan(3, 'place'));
    stepSplat(st, by(1, { kind: 'commit', plan: plan(4, 'shoot', 0) }));
    const view = viewOf(st, 0);
    expect(Object.keys(view.rival).sort()).toEqual(['charge', 'cover', 'feathers', 'from', 'locked', 'mask', 'pellets', 'pos']);
    expect(view.rival).toMatchObject({ pos: -1, from: -1, locked: true });
    expect(view.myPlan).toBeNull();
    const text = JSON.stringify(view);
    expect(text).not.toContain('commits');
    expect(text).not.toContain('drafts');
    // Only an attract preview's spectator sees both ducks.
    expect(viewOf(st, 0, true).rival.pos).toBe(3);
  });

  it('gives an agent seat every legal plan with an engine score, best first, as blind as a bot', () => {
    const st = fresh();
    expect(splatCandidates(st, 0).map((c) => c.id).sort()).toEqual(['start-1', 'start-2', 'start-3', 'start-4', 'start-5']);
    both(st, plan(1, 'place'), plan(3, 'place'));
    round(st, plan(1, 'brace'), plan(3, 'shoot', 4));
    const cands = splatCandidates(st, 0);
    const legal = legalPlans(st.ducks[0], arenaOf(false));
    expect(cands).toHaveLength(legal.length);
    expect(new Set(cands.map((c) => c.id)).size).toBe(cands.length);
    for (const c of cands) {
      expect(c.input.kind).toBe('commit');
      const p = (c.input as { plan: Plan }).plan;
      expect(isLegalPlan(st.ducks[0], arenaOf(false), p)).toBe(true);
      expect(c.id).toBe(planId(p, 1));
      expect(c.score).toBeGreaterThanOrEqual(-1);
      expect(c.score).toBeLessThanOrEqual(1);
      expect(c.label.length).toBeGreaterThan(3);
    }
    for (let i = 1; i < cands.length; i++) expect(cands[i - 1]!.score).toBeGreaterThanOrEqual(cands[i]!.score);
    // The rival fired from 3 last round: shooting where it was seen is among the best ideas.
    expect(cands.slice(0, 12).some((c) => /-(shoot|lob)-[345]$/.test(c.id))).toBe(true);
    // Playing the top candidate is a legal move for the seat.
    stepSplat(st, by(0, cands[0]!.input));
    expect(st.commits[0]).not.toBeNull();
    expect(splatCandidates(st, 0)).toEqual([]);
    expect(splatCandidates(st, 7)).toEqual([]);
    // On a card the one thing to do is go on.
    const done = fresh();
    winSet(done);
    for (let i = 0; i <= NEXT_DELAY; i++) stepSplat(done, []);
    expect(splatCandidates(done, 0).map((c) => c.id)).toEqual(['next']);
  });

  it('describes the match in words from the seat\'s side', () => {
    const st = fresh();
    both(st, plan(1, 'place'), plan(3, 'place'));
    round(st, plan(1, 'shoot', 4), plan(3, 'brace'));
    const mine = splatPublicState(st, 0);
    expect(mine).toContain('Set 1, round 2 of 8');
    expect(mine).toContain('You: on spot 2, feathers 3/3, pellets 2/3, Charge 0');
    expect(mine).toContain('Rival: feathers 3/3, pellets 3/3, Charge 1');
    expect(mine).toContain('The rival knows you are on spot 2 now.');
    expect(mine).toContain('You shot at 5 from 2: miss');
    // The miss ruled spot 5 out; the rest are weighed.
    expect(mine).toMatch(/The rival is on one of these spots now: 1 \(\d+%\), 2 \(\d+%\), 3 \(\d+%\), 4 \(\d+%\);/);
    // The rival braced on 4 unseen: its own text says so, mine cannot.
    const theirs = splatPublicState(st, 1);
    expect(theirs).toContain('You: on spot 4');
    expect(theirs).toContain('The rival is on spot 2 now (it was seen there)');
    expect(theirs).toContain('The rival only knows you are on one of: 1, 2, 3, 4.');
    expect(mine).not.toContain('on spot 4');
  });
});

describe('splat-standoff: saves', () => {
  /** Saves, restores through JSON, and checks the two matches stay the same under the same inputs. */
  function roundTrip(st: SplatGame, name: string): void {
    drainSplat(st);
    const saved = serializeSplat(st);
    expect(saved, name).not.toBeNull();
    const back = deserializeSplat(JSON.parse(JSON.stringify(saved)));
    // The identical state: only the music flag starts over (the host starts the track again).
    expect({ ...back, musicOn: st.musicOn }, name).toEqual(st);
    const seats = [new Array<SeatInput<SplatInput>>(), new Array<SeatInput<SplatInput>>()];
    const rngs = [createRng(9), createRng(9)];
    for (let i = 0; i < 400; i++) {
      for (const [k, s] of [st, back].entries()) {
        const inputs = seats[k]!;
        inputs.length = 0;
        for (const p of [0, 1]) {
          const input = splatBot(s, p, 'normal', rngs[k]!);
          if (input !== null) inputs.push({ player: p, input });
        }
        if (s.phase === 'set-over' && s.phaseFrames > NEXT_DELAY) inputs.push({ player: 0, input: { kind: 'next' } });
        stepSplat(s, inputs);
        drainSplat(s);
      }
    }
    expect(canonicalHash(back), name).toBe(canonicalHash(st));
  }

  it('has nothing to save before the first plan, in the drill, or once the match is over', () => {
    expect(serializeSplat(fresh())).toBeNull();
    expect(serializeSplat(initSplat(1, {}))).toBeNull();
    const done = fresh();
    winSet(done);
    next(done);
    winSet(done);
    expect(done.phase).toBe('match-over');
    expect(serializeSplat(done)).toBeNull();
  });

  it('restores the identical match from every phase', () => {
    const placing = fresh(15);
    stepSplat(placing, by(1, { kind: 'commit', plan: plan(3, 'place') }));
    roundTrip(placing, 'placement with one plan locked');

    const planning = fresh(15);
    both(planning, plan(1, 'place'), plan(3, 'place'));
    round(planning, plan(1, 'shoot', 3), plan(3, 'brace'));
    for (let i = 0; i < 77; i++) stepSplat(planning, []);
    stepSplat(planning, [{ player: 0, input: { kind: 'action', action: 'shoot' } }, { player: 0, input: { kind: 'digit', spot: 4 } }, { player: 1, input: { kind: 'commit', plan: plan(4, 'brace') } }]);
    expect(planning.commits[1]).toEqual(plan(4, 'brace'));
    expect(timeLeft(planning)).toBeLessThan(450);
    roundTrip(planning, 'planning with the timer running and the rival locked in');

    const reveal = fresh(15);
    both(reveal, plan(1, 'place'), plan(3, 'place'));
    both(reveal, plan(1, 'shoot', 3), plan(3, 'shoot', 1));
    for (let i = 0; i < 20; i++) stepSplat(reveal, []);
    expect(reveal.phase).toBe('reveal');
    roundTrip(reveal, 'mid-reveal');

    const card = fresh(15);
    winSet(card);
    expect(card.phase).toBe('set-over');
    roundTrip(card, 'set card');

    const last = fresh(15);
    both(last, plan(1, 'place'), plan(3, 'place'));
    for (let i = 0; i < 3; i++) round(last, plan(1, 'shoot', 3), plan(3, 'shoot', 1));
    both(last, plan(1, 'place'), plan(2, 'place'));
    expect(last).toMatchObject({ lastFeather: true, phase: 'plan' });
    roundTrip(last, 'Last Feather');
  });

  it('goes through the module (serialize, JSON, deserialize) and the host can pause on it', () => {
    const st = fresh(15);
    both(st, plan(1, 'place'), plan(3, 'place'));
    const saved = splatStandoff.serialize!(st);
    const back = splatStandoff.deserialize!(JSON.parse(JSON.stringify(saved)));
    // A paused match is a match nobody steps: the timer is where it was, to the step.
    expect(timeLeft(back)).toBe(timeLeft(st));
    expect(canonicalHash({ ...back, musicOn: true })).toBe(canonicalHash(st));
  });

  it('rejects saves that are malformed or could not have happened', () => {
    const st = fresh(15);
    both(st, plan(1, 'place'), plan(3, 'place'));
    round(st, plan(1, 'shoot', 3), plan(3, 'brace'));
    const good = JSON.parse(JSON.stringify(serializeSplat(st))) as Record<string, unknown>;
    expect(() => deserializeSplat(good as never)).not.toThrow();
    const broken: [string, (s: Record<string, any>) => void][] = [
      ['a phase that does not exist', (s) => (s['phase'] = 'lunch')],
      ['a duck off the bank', (s) => (s['ducks'][0].pos = 7)],
      ['too many feathers', (s) => (s['ducks'][1].feathers = 9)],
      ['a duck outside its mask', (s) => (s['masks'][1] = 1)],
      ['an empty mask', (s) => (s['masks'][0] = 0)],
      ['an illegal locked plan', (s) => (s['commits'][0] = { spot: 1, action: 'lob', target: 2 })],
      ['a finished match', (s) => (s['sets'] = [2, 0])],
      ['a missing field', (s) => delete s['drafts']],
      ['a bad cover', (s) => (s['ducks'][0].cover = [2, 2])],
      ['a bad record', (s) => (s['history'][0].sides[0].result = 'kaboom')],
      ['the drill', (s) => (s['phase'] = 'howto')],
    ];
    for (const [name, breakIt] of broken) {
      const copy = JSON.parse(JSON.stringify(good)) as Record<string, any>;
      breakIt(copy);
      expect(() => deserializeSplat(copy as never), name).toThrow();
    }
    for (const junk of [null, 3, 'x', [], {}]) expect(() => deserializeSplat(junk as never)).toThrow();
  });
});
