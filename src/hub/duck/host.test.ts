/**
 * Real play results reach the duck: the real game host (a toy engine game, a library in a temporary
 * folder) hands every finished run to the real progression service, and what the run earned joins
 * the result toast. Covers the "best before the run" across restarts and Exit game, and the play
 * count Profile and Games show: runs, not launches.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { measureUnicodeOf, surfaceCapsOf } from '../../engine/app/index.js';
import type { AnyGameModule, FrameStats, GameEvent, Rect } from '../../engine/contracts/index.js';
import { rect } from '../../engine/contracts/index.js';
import { TEST_THEME, fakeInput, key } from '../../engine/game/testing/fakes.js';
import { walker } from '../../engine/game/testing/toy-games.js';
import { createGlyphMeasure, createSurface } from '../../engine/index.js';
import { manualClock } from '../../engine/loop/index.js';
import { testCaps } from '../../engine/render/present-fixture.js';
import { createHubPauseOverlay } from '../app/index.js';
import { classicHubEntry, createHubBus, engineHubEntry, type HubGameEntry, type HubNotice } from '../contracts/index.js';
import { createGameHost, type GameHostDeps, type GameRunResult } from '../game-host.js';
import { createAtomicWriter } from '../home/index.js';
import { openGameLibrary } from '../library.js';
import { emptyDuckFile, memoryDuckStore } from './model.js';
import { createDuckProgress, type DuckProgress } from './progress.js';
import { xpAtLevel } from './rules.js';

let dirs: string[] = [];
let libraries: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const l of libraries) await l.close().catch(() => undefined);
  for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  dirs = [];
  libraries = [];
});

const STATS: FrameStats = { frameId: 1, bytes: 10, cellsChanged: 1, encodeMs: 0, fullRepaint: false, skipped: false, fenced: false };
const AREA: Rect = rect(2, 1, 40, 12);

/** What the toy game does in its current run: a score on the way, then how it ends. */
interface Plan {
  /** The score it reports at tick 3 and ends with. */
  score: number;
  /** The tick the run ends at. */
  end: number;
  result: Extract<GameEvent, { type: 'result' }>;
  /** The game plays again by itself: a run ends every `end` ticks (as a game's own "play again" does). */
  repeat?: boolean;
}

/** A toy game that plays out a plan (the walker, with a score on the way and a result at the end). */
function plannedGame(id: string, title: string, plan: Plan, xpFor?: () => number): HubGameEntry {
  const meta = { ...walker.meta, id, title };
  const game = {
    ...walker,
    meta,
    step(state: Parameters<typeof walker.step>[0], inputs: Parameters<typeof walker.step>[1], frame: number) {
      walker.step(state, inputs, frame);
      if (state.ticks === 3 && plan.score > 0) state.events.push({ type: 'score', player: 0, score: plan.score });
      if (plan.repeat === true ? state.ticks % plan.end === 0 : state.ticks === plan.end) state.events.push(plan.result);
    },
    events: { ...walker.events, ...(xpFor !== undefined ? { xpFor } : {}) },
  };
  return engineHubEntry({ meta, load: async () => game as unknown as AnyGameModule }, { controls: 'Arrows walk' });
}

async function setup(entries: readonly HubGameEntry[], onResult: GameHostDeps['onResult']) {
  const dir = await mkdtemp(join(tmpdir(), 'sudocade-duck-host-'));
  dirs.push(dir);
  const library = await openGameLibrary({ paths: { store: dir, saves: dir }, writer: createAtomicWriter(), now: () => 1_000, debounceMs: 0 });
  libraries.push(library);
  const clock = manualClock();
  const caps = testCaps();
  const root = createSurface({ size: { width: 80, height: 24 }, caps: surfaceCapsOf(caps), measure: createGlyphMeasure(measureUnicodeOf(caps)) });
  const bus = createHubBus();
  const notices: HubNotice[] = [];
  bus.onNotice((n) => notices.push(n));
  const input = fakeInput();
  const host = createGameHost({
    catalog: { get: (id) => entries.find((e) => e.info.id === id), unavailable: () => undefined },
    library,
    bus,
    clock,
    now: () => 5_000,
    root: () => root,
    present: () => STATS,
    backpressure: () => false,
    input,
    caps: () => caps,
    theme: () => TEST_THEME,
    reducedMotion: () => false,
    overlay: createHubPauseOverlay(bus),
    runClassic: async () => ({ kind: 'exited' }),
    requestFrame: () => undefined,
    log: () => undefined,
    seed: () => 42,
    ...(onResult !== undefined ? { onResult } : {}),
  });
  bus.onCommand((cmd) => host.handle(cmd));
  const tick = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  const results = (): string[] => notices.flatMap((n) => (n.type === 'game.result' ? [n.summary] : []));
  /** Launches (or continues) the game and plays until its run has ended. */
  const playOut = async (id: string): Promise<void> => {
    const before = results().length;
    await host.launch(id);
    host.placed(AREA, false);
    // A continued run comes back paused, with its menu open: the player resumes it.
    if (host.slot().status === 'paused') bus.command({ type: 'game.resume' });
    for (let i = 0; i < 40 && results().length === before; i++) {
      clock.advance(100);
      await tick();
    }
    expect(results().length, 'the run ended').toBe(before + 1);
  };
  /** Restarts the ended run from the pause menu and plays it out. */
  const again = async (): Promise<void> => {
    const before = results().length;
    host.handle({ type: 'game.pause', reason: 'menu' });
    input.emit(key('r'));
    await tick();
    for (let i = 0; i < 40 && results().length === before; i++) {
      clock.advance(100);
      await tick();
    }
    expect(results().length, 'the run ended').toBe(before + 1);
  };
  const saveAndReturn = async (): Promise<void> => {
    bus.command({ type: 'game.quit', save: true });
    for (let i = 0; i < 200 && host.slot().status !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5));
    expect(host.slot().status).toBe('idle');
  };
  return { host, bus, library, clock, input, notices, results, playOut, again, saveAndReturn, tick };
}

function duck(xp = 0): DuckProgress {
  const progress = createDuckProgress({ store: memoryDuckStore({ ...emptyDuckFile(), xp }), now: () => Date.UTC(2026, 11, 20, 12), day: () => '2026-12-20' });
  progress.hatch('Pip', 'pekin');
  return progress;
}

/** The wiring of hub/main.ts: a finished run is booked, and what it earned joins the toast. */
const book =
  (progress: DuckProgress, seen?: GameRunResult[]): NonNullable<GameHostDeps['onResult']> =>
  (run) => {
    seen?.push(run);
    const earned = progress.gameResult(run);
    return earned.note !== undefined ? { note: earned.note } : undefined;
  };

describe('a finished run reaches the duck through the game host', () => {
  it('awards XP for the run, says so in the result toast, and counts a best once', async () => {
    const plan: Plan = { score: 70, end: 5, result: { type: 'result', outcome: 'complete', scores: [70] } };
    const progress = duck();
    const seen: GameRunResult[] = [];
    const t = await setup([plannedGame('ender', 'Ender', plan)], book(progress, seen));
    // The first run: any score above 0 is a personal best.
    await t.playOut('ender');
    expect(t.results()).toEqual(['Ender: 70 · new best · +40 XP · +13 coins']);
    expect(seen[0]).toMatchObject({ gameId: 'ender', result: { outcome: 'complete', scores: [70] } });
    expect(seen[0]!.previousBest).toBeUndefined();
    expect(progress.view()).toMatchObject({ totalXp: 40, games: { ender: { finishes: 1, bests: 1, xp: 40 } } });
    // Regression: the host writes the score into the library while the run is on, so judged against
    // the library the run that set the best could never be one. Judged against the best from before the run:
    // the same score again is no best (a finished run, 12 XP)...
    await t.again();
    expect(seen[1]!.previousBest).toBe(70);
    expect(t.results()[1]).toBe('Ender: 70 · +12 XP · +4 coins');
    // ...and a higher one is.
    plan.score = 90;
    plan.result = { type: 'result', outcome: 'complete', scores: [90] };
    await t.again();
    expect(seen[2]!.previousBest).toBe(70);
    // 92 XP in all by now: the run also took the duck to level 2, and the toast says so.
    expect(t.results()[2]).toBe('Ender: 90 · new best · +40 XP · +23 coins · level 2!');
    expect(progress.view()).toMatchObject({ totalXp: 92, level: 2, games: { ender: { finishes: 3, bests: 2, xp: 92 } } });
    expect(t.library.stats('ender')).toMatchObject({ best: 90 });
  });

  it('wins, losses and draws earn their amounts, and a run that scores nothing earns nothing', async () => {
    const plan: Plan = { score: 0, end: 5, result: { type: 'result', outcome: 'win', winner: 0 } };
    const progress = duck();
    const t = await setup([plannedGame('duel', 'Duel', plan)], book(progress));
    await t.playOut('duel');
    plan.result = { type: 'result', outcome: 'win', winner: 1 };
    await t.again();
    plan.result = { type: 'result', outcome: 'draw' };
    await t.again();
    plan.result = { type: 'result', outcome: 'complete', scores: [0] };
    await t.again();
    expect(t.results()).toEqual(['Duel: you won · +30 XP · +10 coins', 'Duel: you lost · +8 XP · +3 coins', 'Duel: a draw · +15 XP · +5 coins', 'Duel: 0 · no points, no XP']);
    expect(progress.view()).toMatchObject({ totalXp: 53, games: { duel: { wins: 1, losses: 1, draws: 1, xp: 53 } } });
  });

  it("a game's own xpFor of 0 means the run was not really played: no XP", async () => {
    const plan: Plan = { score: 0, end: 5, result: { type: 'result', outcome: 'win', winner: 0 } };
    const progress = duck();
    const seen: GameRunResult[] = [];
    const t = await setup([plannedGame('idle-win', 'Idle Win', plan, () => 0)], book(progress, seen));
    await t.playOut('idle-win');
    expect(seen[0]!.rating).toBe(0);
    expect(t.results()).toEqual(['Idle Win: you won · too short for XP']);
    expect(progress.view().totalXp).toBe(0);
  });

  it('the best from before the run travels with Exit game: a continued run can still set the best', async () => {
    const plan: Plan = { score: 50, end: 5, result: { type: 'result', outcome: 'complete', scores: [50] } };
    // Level 30 (600 XP a level): none of these runs crosses a level.
    const progress = duck(xpAtLevel(30));
    const seen: GameRunResult[] = [];
    const t = await setup([plannedGame('ender', 'Ender', plan)], book(progress, seen));
    await t.playOut('ender');
    expect(t.library.stats('ender')).toMatchObject({ best: 50 });
    // A new run that reports 80 on the way (the library's best is 80 from then on), saved before its end.
    plan.score = 80;
    plan.end = 30;
    plan.result = { type: 'result', outcome: 'complete', scores: [80] };
    t.host.handle({ type: 'game.pause', reason: 'menu' });
    t.input.emit(key('r'));
    await t.tick();
    for (let i = 0; i < 20 && (t.library.stats('ender')?.best ?? 0) < 80; i++) {
      t.clock.advance(50);
      await t.tick();
    }
    expect(t.library.stats('ender')).toMatchObject({ best: 80 });
    expect(t.results()).toHaveLength(1);
    await t.saveAndReturn();
    expect(t.library.shelfContext().continue).toEqual(['ender']);
    // Continued (a new session, as after a hub restart): it ends on 80, which beats the 50 from before the run.
    await t.playOut('ender');
    expect(seen[1]!.previousBest).toBe(50);
    expect(t.results()[1]).toBe('Ender: 80 · new best · +40 XP · +13 coins');
    // The run after that starts from 80.
    await t.again();
    expect(seen[2]!.previousBest).toBe(80);
    expect(t.results()[2]).toBe('Ender: 80 · +12 XP · +4 coins');
  });

  it('says the new level in the toast when the run levels the duck up', async () => {
    const plan: Plan = { score: 0, end: 5, result: { type: 'result', outcome: 'win', winner: 0 } };
    const progress = duck(xpAtLevel(5) - 20);
    const t = await setup([plannedGame('duel', 'Duel', plan)], book(progress));
    await t.playOut('duel');
    expect(t.results()).toEqual(['Duel: you won · +30 XP · +20 coins · level 5!']);
    expect(progress.view()).toMatchObject({ level: 5, stage: 'Fledgling', levelUp: { from: 4, level: 5, stage: 'Fledgling' } });
  });

  it('Zen mode: the result is counted, nothing is earned, and the toast is the plain result', async () => {
    const plan: Plan = { score: 0, end: 5, result: { type: 'result', outcome: 'win', winner: 0 } };
    const progress = duck();
    progress.setZen(true);
    const t = await setup([plannedGame('duel', 'Duel', plan)], book(progress));
    await t.playOut('duel');
    expect(t.results()).toEqual(['Duel: you won']);
    expect(progress.view()).toMatchObject({ totalXp: 0, games: { duel: { wins: 1, xp: 0 } } });
  });

  it('half XP after ten plays of one game in a day, and the toast says why', async () => {
    const plan: Plan = { score: 0, end: 5, result: { type: 'result', outcome: 'win', winner: 0 } };
    // Level 30 (600 XP a level): none of these runs crosses a level.
    const progress = duck(xpAtLevel(30));
    const t = await setup([plannedGame('duel', 'Duel', plan)], book(progress));
    await t.playOut('duel');
    for (let i = 0; i < 10; i++) await t.again();
    expect(t.results()[9]).toBe('Duel: you won · +30 XP · +10 coins');
    expect(t.results()[10]).toBe('Duel: you won · +15 XP · +5 coins (half: over 10 plays today)');
    expect(progress.view().games.duel).toMatchObject({ wins: 11, playsToday: 11, halved: true, xp: 315 });
  });

  it('a result hook that throws never reaches the game: the run still ends with its toast', async () => {
    const plan: Plan = { score: 30, end: 5, result: { type: 'result', outcome: 'complete', scores: [30] } };
    const t = await setup([plannedGame('ender', 'Ender', plan)], () => {
      throw new Error('boom');
    });
    await t.playOut('ender');
    expect(t.results()).toEqual(['Ender: 30']);
    expect(t.host.slot()).toMatchObject({ status: 'running', gameId: 'ender', over: true });
    // And without a hook at all the host is as it was.
    const plain = await setup([plannedGame('ender', 'Ender', plan)], undefined);
    await plain.playOut('ender');
    expect(plain.results()).toEqual(['Ender: 30']);
  });
});

// Regression (verify-duck-1): the library counted every launch, so one run of Snake that was saved
// and continued read "2 plays" in Profile and "Played 2 times" in Games.
describe('the play count is runs, through the real game host', () => {
  /** Launches the game, puts it on screen and lets it run for `ms`. */
  async function start(t: Awaited<ReturnType<typeof setup>>, id: string, ms: number): Promise<void> {
    await t.host.launch(id);
    t.host.placed(AREA, false);
    if (t.host.slot().status === 'paused') t.bus.command({ type: 'game.resume' });
    t.clock.advance(ms);
    await t.tick();
  }

  it('one run that is saved and continued is one play; a restart from the pause menu is the next', async () => {
    const plan: Plan = { score: 20, end: 30, result: { type: 'result', outcome: 'complete', scores: [20] } };
    const t = await setup([plannedGame('ender', 'Ender', plan)], undefined);
    await start(t, 'ender', 200);
    expect(t.library.stats('ender')).toMatchObject({ plays: 1 });
    // Exit game, continue, save again, continue and play to the end: the same run all along.
    await t.saveAndReturn();
    expect(t.library.shelfContext().continue).toEqual(['ender']);
    await start(t, 'ender', 200);
    expect(t.results()).toEqual([]);
    await t.saveAndReturn();
    await t.playOut('ender');
    expect(t.results()).toEqual(['Ender: 20']);
    expect(t.library.stats('ender')).toEqual({ plays: 1, best: 20 });
    // Restart from the pause menu: a second run, a second play.
    await t.again();
    expect(t.library.stats('ender')).toEqual({ plays: 2, best: 20 });
  });

  it('a launch that never got on screen is no play, and a fresh start over a save is one', async () => {
    const plan: Plan = { score: 20, end: 30, result: { type: 'result', outcome: 'complete', scores: [20] } };
    const t = await setup([plannedGame('ender', 'Ender', plan)], undefined);
    // Launched, never placed (the window was too small, or the player went elsewhere first).
    await t.host.launch('ender');
    t.bus.command({ type: 'game.quit' });
    await t.tick();
    expect(t.library.stats('ender')).toBeUndefined();
    // Recent knows it all the same.
    expect(t.library.shelfContext().recent).toEqual(['ender']);
    // A run, saved; then "new game" over the save: another run.
    await start(t, 'ender', 200);
    await t.saveAndReturn();
    await t.host.launch('ender', { fresh: true });
    t.host.placed(AREA, false);
    expect(t.library.stats('ender')).toMatchObject({ plays: 2 });
  });

  it('runs the game starts by itself count as they end, also when one is saved in between', async () => {
    // A run ends every 5 ticks and the game plays on (a "play again" the hub does not see).
    const plan: Plan = { score: 0, end: 5, result: { type: 'result', outcome: 'win', winner: 0 }, repeat: true };
    const t = await setup([plannedGame('rounds', 'Rounds', plan)], undefined);
    const until = async (n: number): Promise<void> => {
      for (let i = 0; i < 60 && t.results().length < n; i++) {
        t.clock.advance(34);
        await t.tick();
      }
      expect(t.results()).toHaveLength(n);
    };
    await start(t, 'rounds', 0);
    expect(t.library.stats('rounds')).toEqual({ plays: 1 });
    await until(1);
    expect(t.library.stats('rounds')).toEqual({ plays: 1 });
    await until(3);
    expect(t.library.stats('rounds')).toEqual({ plays: 3 });
    // The fourth run is on, uncounted so far: saved, continued (a new session), and counted at its end.
    await t.saveAndReturn();
    expect(t.library.stats('rounds')).toEqual({ plays: 3 });
    await start(t, 'rounds', 0);
    expect(t.library.stats('rounds')).toEqual({ plays: 3 });
    await until(4);
    expect(t.library.stats('rounds')).toEqual({ plays: 4 });
  });

  it("a classic game's launch is its play (the hub sees nothing of its runs)", async () => {
    const plan: Plan = { score: 0, end: 5, result: { type: 'result', outcome: 'complete', scores: [0] } };
    const t = await setup([classicHubEntry(plannedGame('oldie', 'Oldie', plan).info)], undefined);
    await t.host.launch('oldie');
    await t.tick();
    expect(t.library.stats('oldie')).toEqual({ plays: 1 });
    await t.host.launch('oldie');
    await t.tick();
    expect(t.library.stats('oldie')).toEqual({ plays: 2 });
  });
});
