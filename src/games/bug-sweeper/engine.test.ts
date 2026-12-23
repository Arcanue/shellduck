import { describe, expect, it } from 'vitest';
import type { GameEvent, GameResultEvent, InputEvent } from '../../engine/contracts/index.js';
import { validateGame } from '../../engine/contracts/index.js';
import { baseXpFor } from '../../engine/game/events.js';
import { canonicalHash, checkDeterminism, runSimulation } from '../../engine/game/sim.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { DIFFICULTIES, clearScore, lossScore } from './difficulty.js';
import { bugSweeper } from './engine.js';
import { SWEEP_GOLDEN, checkGolden } from './golden.js';
import { COVERED, FLAGGED, REVEALED } from './logic.js';
import { SWEEP_META } from './meta.js';
import { SWEEP_KEYMAP, isSweepInput } from './module-keymap.js';
import { deserializeSweep, serializeSweep } from './module-save.js';
import {
  ACHIEVEMENT,
  CUE,
  INTRO_FRAMES,
  LOSS_ANIM,
  RETRY_DELAY,
  SIM_HZ,
  bugLayout,
  drainSweep,
  initSweep,
  secondsOf,
  stepSweep,
  sweepIdle,
  sweepViewport,
  sweepXp,
  type SweepGame,
  type SweepInput,
} from './module-state.js';
import { menuLayout, sweepLayout, tileRect, clampCamera, buttonAt } from './surface-layout.js';

/** Applies inputs one step each and returns every event. */
export function feed(st: SweepGame, ...inputs: SweepInput[]): GameEvent[] {
  const out: GameEvent[] = [];
  for (const input of inputs) {
    stepSweep(st, [{ player: 0, input }]);
    out.push(...drainSweep(st));
  }
  return out;
}

function idle(st: SweepGame, steps: number): GameEvent[] {
  const out: GameEvent[] = [];
  for (let i = 0; i < steps; i++) {
    stepSweep(st, []);
    out.push(...drainSweep(st));
  }
  return out;
}

const fresh = (diff = 'beginner', seed = 11, best?: number): SweepGame => initSweep(seed, { mode: 'solo', options: { difficulty: diff }, viewport: { width: 80, height: 24 }, ...(best !== undefined ? { best } : {}) });

/** Opens every safe tile by `cell` inputs (the board must have had its first reveal). */
function clearAll(st: SweepGame): GameEvent[] {
  const out: GameEvent[] = [];
  for (let i = 0; i < st.board.bug.length && st.phase === 'play'; i++) {
    if (!st.board.bug[i] && st.board.state[i] === COVERED) out.push(...feed(st, { kind: 'cell', op: 'reveal', cell: i }));
  }
  return out;
}

const results = (ev: readonly GameEvent[]): GameResultEvent[] => ev.filter((e): e is GameResultEvent => e.type === 'result');

describe('bug-sweeper module', () => {
  it('passes the contract checks', () => {
    expect(validateGame(bugSweeper)).toEqual([]);
    expect(bugSweeper.meta).toBe(SWEEP_META);
    expect(bugSweeper.meta.id).toBe('bug-sweeper');
    expect(bugSweeper.meta.needsReleaseEvents).toBe(false);
    for (const cue of bugSweeper.events?.cues ?? []) {
      if (cue.startsWith('bug-sweeper/')) expect(bugSweeper.events?.cueFallbacks?.[cue], cue).toBeDefined();
    }
  });

  it('opens on the size menu without a difficulty option, and starts a board from it', () => {
    const st = initSweep(1, { mode: 'solo' });
    expect(st.phase).toBe('menu');
    feed(st, { kind: 'move', dir: 'down' }, { kind: 'move', dir: 'down' });
    expect(st.menuSel).toBe(2);
    feed(st, { kind: 'move', dir: 'up' });
    feed(st, { kind: 'reveal' });
    expect(st.phase).toBe('play');
    expect(st.diff).toBe(1);
    expect(st.board.w).toBe(16);
    expect(st.round).toBe(0);
    // Digits pick directly; a click on an entry starts it.
    const a = initSweep(1, { mode: 'solo' });
    feed(a, { kind: 'pick', diff: 3 });
    expect(a.board.w).toBe(48);
    const b = initSweep(1, { mode: 'solo', viewport: { width: 80, height: 24 } });
    const e = menuLayout(80, 24).entries[2]!;
    feed(b, { kind: 'click', x: e.x + 3, y: e.y, vw: 80, vh: 24, button: 'left' });
    expect(b.diff).toBe(2);
    expect(b.phase).toBe('play');
  });

  it('makes the first reveal safe with an opening, and starts the clock there', () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      for (const d of DIFFICULTIES) {
        const st = fresh(d.id, seed);
        const c = st.cursor;
        expect(st.board.status).toBe('ready');
        idle(st, 20);
        expect(st.frames).toBe(0);
        const ev = feed(st, { kind: 'reveal' });
        expect(st.board.status).not.toBe('lost');
        expect(st.board.adj[c]).toBe(0);
        expect(st.board.bug.filter(Boolean)).toHaveLength(d.bugs);
        expect(ev).toContainEqual({ type: 'cue', cue: CUE.start });
        idle(st, SIM_HZ * 2);
        expect(secondsOf(st)).toBe(2);
      }
    }
  });

  it('takes the layout from the seed, the board number and the first reveal only', () => {
    const a = fresh('intermediate', 99);
    const b = fresh('intermediate', 99);
    // b wanders, flags, waits and resizes before the same first reveal.
    feed(b, { kind: 'move', dir: 'left' }, { kind: 'flag' }, { kind: 'move', dir: 'up' }, { kind: 'flag' }, { kind: 'flag' }, { kind: 'move', dir: 'down' }, { kind: 'move', dir: 'right' });
    idle(b, 77);
    sweepViewport(b, { width: 120, height: 40 });
    feed(a, { kind: 'cell', op: 'reveal', cell: 5 * 16 + 9 });
    feed(b, { kind: 'cell', op: 'reveal', cell: 5 * 16 + 9 });
    expect(b.board.bug).toEqual(a.board.bug);
    const bugs = bugLayout(99, 0, 1, 5 * 16 + 9);
    expect(bugs).toEqual(a.board.bug.flatMap((v, i) => (v ? [i] : [])));
    // Another first tile, another seed or the next board give other layouts.
    expect(bugLayout(99, 0, 1, 0)).not.toEqual(bugs);
    expect(bugLayout(98, 0, 1, 5 * 16 + 9)).not.toEqual(bugs);
    expect(bugLayout(99, 1, 1, 5 * 16 + 9)).not.toEqual(bugs);
  });

  it('flags, unflags, chords and bumps through its inputs', () => {
    const st = fresh('beginner', 4);
    feed(st, { kind: 'reveal' });
    const b = st.board;
    // A number next to exactly one covered bug: flag it, then chord the number.
    let num = -1;
    let bug = -1;
    for (let i = 0; i < b.state.length && num < 0; i++) {
      if (b.state[i] !== REVEALED || b.adj[i] !== 1) continue;
      const ns = [i - 10, i - 9, i - 8, i - 1, i + 1, i + 8, i + 9, i + 10].filter((n) => n >= 0 && n < 81 && Math.abs((n % 9) - (i % 9)) <= 1);
      const bugs = ns.filter((n) => b.bug[n]);
      if (bugs.length === 1) {
        num = i;
        bug = bugs[0]!;
      }
    }
    expect(num).toBeGreaterThanOrEqual(0);
    // A chord without its flag does nothing but bump.
    expect(feed(st, { kind: 'cell', op: 'chord', cell: num })).toContainEqual({ type: 'cue', cue: CUE.bump, volume: 0.5 });
    const ev = feed(st, { kind: 'cell', op: 'flag', cell: bug });
    expect(st.board.state[bug]).toBe(FLAGGED);
    expect(ev.some((e) => e.type === 'cue' && e.cue === CUE.flag)).toBe(true);
    // Revealing a flagged tile is refused.
    expect(feed(st, { kind: 'cell', op: 'reveal', cell: bug })).toContainEqual({ type: 'cue', cue: CUE.bump, volume: 0.5 });
    const opened = st.board.opened;
    feed(st, { kind: 'cell', op: 'reveal', cell: num });
    expect(st.board.opened).toBeGreaterThanOrEqual(opened);
    expect(st.chords).toBe(1);
    expect(st.board.status).not.toBe('lost');
    feed(st, { kind: 'cell', op: 'flag', cell: bug });
    expect(st.board.state[bug]).toBe(COVERED);
  });

  it('plays a board to a clear: score, best, achievements and one result', () => {
    const st = fresh('beginner', 21, 50);
    feed(st, { kind: 'reveal' });
    idle(st, SIM_HZ * 10);
    const ev = clearAll(st);
    expect(st.phase).toBe('over');
    expect(st.board.status).toBe('won');
    const score = clearScore(DIFFICULTIES[0]!, 10);
    expect(st.score).toBe(score);
    expect(ev).toContainEqual({ type: 'score', player: 0, score });
    expect(ev).toContainEqual({ type: 'best', player: 0, score, previous: 50 });
    expect(ev).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.noFlags });
    expect(ev).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.speedy });
    const r = results(ev);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ outcome: 'win', scores: [score], stats: { difficulty: 0, seconds: 10, cleared: 100, newBest: 1 } });
    expect(baseXpFor(bugSweeper, r[0]!, 0)).toBe(sweepXp(r[0]!));
    expect(sweepXp(r[0]!)).toBe(10 + 2 + 5);
  });

  it('plays a board to a loss: bugs shown nearest first, the over cue, one result', () => {
    const st = fresh('intermediate', 5);
    feed(st, { kind: 'reveal' });
    const bug = st.board.bug.indexOf(true);
    const ev = feed(st, { kind: 'cell', op: 'reveal', cell: bug });
    expect(st.phase).toBe('over');
    expect(st.board.status).toBe('lost');
    expect(st.board.hit).toBe(bug);
    expect(st.lossOrder).toHaveLength(39);
    expect(ev).toContainEqual(expect.objectContaining({ type: 'cue', cue: CUE.boom }));
    const r = results(ev);
    expect(r).toHaveLength(1);
    expect(r[0]!.outcome).toBe('loss');
    expect(r[0]!.scores).toEqual([lossScore(DIFFICULTIES[1]!, st.board.opened)]);
    const later = idle(st, LOSS_ANIM);
    expect(later).toContainEqual({ type: 'cue', cue: CUE.over, volume: 0.7 });
    // Enter is held off for a moment, then starts the next board.
    const st2 = fresh('intermediate', 5);
    feed(st2, { kind: 'reveal' });
    feed(st2, { kind: 'cell', op: 'reveal', cell: st2.board.bug.indexOf(true) });
    feed(st2, { kind: 'reveal' });
    expect(st2.phase).toBe('over');
    idle(st2, RETRY_DELAY);
    feed(st2, { kind: 'reveal' });
    expect(st2.phase).toBe('play');
    expect(st2.round).toBe(1);
    expect(st2.board.status).toBe('ready');
  });

  it('abandons a board in play on New or Menu, but not one never started', () => {
    const st = fresh('beginner', 3);
    expect(results(feed(st, { kind: 'new' }))).toEqual([]);
    expect(st.round).toBe(1);
    feed(st, { kind: 'reveal' });
    const ev = feed(st, { kind: 'new' });
    expect(results(ev)).toHaveLength(1);
    expect(results(ev)[0]!.outcome).toBe('abandoned');
    expect(baseXpFor(bugSweeper, results(ev)[0]!, 0)).toBe(0);
    expect(st.round).toBe(2);
    feed(st, { kind: 'reveal' });
    const m = feed(st, { kind: 'menu' });
    expect(results(m)[0]!.outcome).toBe('abandoned');
    expect(st.phase).toBe('menu');
    expect(st.menuSel).toBe(0);
  });

  it('pauses: the clock stops, the board ignores moves, and a click resumes', () => {
    const st = fresh('beginner', 8);
    expect(feed(st, { kind: 'pause' })).toEqual([{ type: 'music', track: 'bgm.calm' }]);
    expect(st.paused).toBe(false); // nothing to pause before the first reveal
    feed(st, { kind: 'reveal' });
    expect(feed(st, { kind: 'pause' })).toContainEqual({ type: 'cue', cue: 'game.pause' });
    const frames = st.frames;
    const cursor = st.cursor;
    idle(st, 90);
    feed(st, { kind: 'move', dir: 'left' }, { kind: 'flag' });
    expect(st.frames).toBe(frames);
    expect(st.cursor).toBe(cursor);
    expect(sweepIdle(st)).toBe(true);
    expect(feed(st, { kind: 'click', x: 0, y: 0, vw: 80, vh: 24, button: 'left' })).toContainEqual({ type: 'cue', cue: 'game.resume' });
    idle(st, 30);
    expect(st.frames).toBe(frames + 31);
  });

  it('is idle only when nothing can change without input', () => {
    const menu = initSweep(1, { mode: 'solo' });
    expect(sweepIdle(menu)).toBe(false); // the title settles
    idle(menu, INTRO_FRAMES);
    expect(sweepIdle(menu)).toBe(true);
    const st = fresh('beginner', 2);
    idle(st, 30);
    expect(sweepIdle(st)).toBe(true);
    feed(st, { kind: 'reveal' });
    expect(sweepIdle(st)).toBe(false);
    expect(sweepIdle(initSweep(1, { mode: 'attract' }))).toBe(false);
  });

  it('gives XP by how a board went', () => {
    const win = (difficulty: number, newBest = 0): GameResultEvent => ({ type: 'result', outcome: 'win', stats: { difficulty, newBest, actions: 30 } });
    expect(sweepXp(win(0))).toBe(12);
    expect(sweepXp(win(2))).toBe(34);
    expect(sweepXp(win(3, 1))).toBe(10 + 70 + 5);
    expect(sweepXp({ type: 'result', outcome: 'loss', stats: { difficulty: 2, cleared: 50, actions: 40 } })).toBe(8);
    expect(sweepXp({ type: 'result', outcome: 'loss', stats: { difficulty: 2, cleared: 50, actions: 1 } })).toBe(0);
    expect(sweepXp({ type: 'result', outcome: 'abandoned', stats: { difficulty: 2 } })).toBe(0);
  });

  it('is deterministic over many bot boards', () => {
    const seats = [{ kind: 'bot' as const, name: 'Bot', level: 'normal' as const }];
    expect(checkDeterminism({ game: bugSweeper, seed: 5, steps: 60 * SIM_HZ, opts: { seats, mode: 'attract', options: { difficulty: 'beginner' } } })).toEqual({ ok: true });
    expect(checkDeterminism({ game: bugSweeper, seed: 6, steps: 40 * SIM_HZ, opts: { seats, mode: 'attract', options: { difficulty: 'monorepo' }, viewport: { width: 80, height: 24 } } })).toEqual({ ok: true });
  });

  it('replays a recorded run (no bots) to the same hash', () => {
    const seats = [{ kind: 'bot' as const, name: 'Bot', level: 'hard' as const }];
    const a = runSimulation({ game: bugSweeper, seed: 31, steps: 30 * SIM_HZ, opts: { seats, mode: 'attract', options: { difficulty: 'intermediate' } } });
    const recording = a.inputs.flatMap((list, frame) => list.map((si) => ({ frame, player: si.player, input: si.input })));
    const b = runSimulation({ game: bugSweeper, seed: 31, steps: 30 * SIM_HZ, bots: false, inputs: recording, opts: { seats, mode: 'attract', options: { difficulty: 'intermediate' } } });
    expect(b.hash).toBe(a.hash);
  });

  it('replays the golden runs to their pinned hashes', () => {
    for (const run of SWEEP_GOLDEN) expect(run.hashes.length).toBe(run.steps / 300);
    expect(checkGolden()).toEqual([]);
  });
});

describe('input', () => {
  const view = { width: 80, height: 24 };
  const map = (ev: InputEvent) => bugSweeper.input(ev, { actions: fakeTracker([SWEEP_KEYMAP]).feed(ev), view } as never);

  it('maps keys', () => {
    expect(map(key('left'))).toEqual({ kind: 'move', dir: 'left' });
    expect(map(key('k'))).toEqual({ kind: 'move', dir: 'up' });
    expect(map(key('w'))).toEqual({ kind: 'move', dir: 'up' });
    expect(map(key('space'))).toEqual({ kind: 'reveal' });
    expect(map(key('enter'))).toEqual({ kind: 'reveal' });
    expect(map(key('f'))).toEqual({ kind: 'flag' });
    expect(map(key('c'))).toEqual({ kind: 'chord' });
    expect(map(key('p'))).toEqual({ kind: 'pause' });
    expect(map(key('n'))).toEqual({ kind: 'new' });
    expect(map(key('r'))).toEqual({ kind: 'new' });
    expect(map(key('m'))).toEqual({ kind: 'menu' });
    expect(map(key('3'))).toEqual({ kind: 'pick', diff: 2 });
    expect(map(key('q'))).toBeNull();
    expect(map(key('x'))).toBeNull();
    // Releases never act (the game is press-only).
    expect(map(key('space', { action: 'release' }))).toBeNull();
  });

  it('maps every mouse button and the wheel to view-relative inputs', () => {
    expect(map(mouse('down', 10, 5))).toEqual({ kind: 'click', x: 10, y: 5, vw: 80, vh: 24, button: 'left' });
    expect(map(mouse('down', 10, 5, { button: 'right' }))).toEqual({ kind: 'click', x: 10, y: 5, vw: 80, vh: 24, button: 'right' });
    expect(map(mouse('down', 10, 5, { button: 'middle' }))).toEqual({ kind: 'click', x: 10, y: 5, vw: 80, vh: 24, button: 'middle' });
    expect(map({ ...mouse('wheel', 3, 3), button: 'none', wheel: 'down', notches: 2 })).toEqual({ kind: 'scroll', dx: 0, dy: 2, vw: 80, vh: 24 });
    expect(map(mouse('up', 10, 5))).toBeNull();
  });

  it('resolves clicks on tiles with the layout the renderer draws: left reveals, right flags, both chord on numbers', () => {
    const st = fresh('beginner', 4);
    const lay = sweepLayout(80, 24, 9, 9);
    const cam = clampCamera(lay, 9, 9, st.camX, st.camY);
    const at = (tx: number, ty: number): { x: number; y: number } => {
      const r = tileRect(lay, cam, tx, ty)!;
      return { x: r.x + 1, y: r.y };
    };
    const c = at(4, 4);
    feed(st, { kind: 'click', ...c, vw: 80, vh: 24, button: 'left' });
    expect(st.board.state[4 * 9 + 4]).toBe(REVEALED);
    const bug = st.board.bug.findIndex((v, i) => v && st.board.state[i] === COVERED);
    const p = at(bug % 9, Math.floor(bug / 9));
    feed(st, { kind: 'click', ...p, vw: 80, vh: 24, button: 'right' });
    expect(st.board.state[bug]).toBe(FLAGGED);
    expect(st.cursor).toBe(bug);
    // A click off the board does nothing.
    const before = canonicalHash(st.board);
    feed(st, { kind: 'click', x: 0, y: 23, vw: 80, vh: 24, button: 'right' });
    expect(canonicalHash(st.board)).toBe(before);
  });

  it('presses the panel buttons with a click', () => {
    const st = fresh('beginner', 4, undefined);
    sweepViewport(st, { width: 120, height: 40 });
    feed(st, { kind: 'reveal' });
    const lay = sweepLayout(120, 40, 9, 9);
    const neu = lay.buttons.find((b) => b.id === 'new')!;
    expect(buttonAt(lay, neu.rect.x + 1, neu.rect.y)).toBe('new');
    feed(st, { kind: 'click', x: neu.rect.x, y: neu.rect.y, vw: 120, vh: 40, button: 'left' });
    expect(st.round).toBe(1);
    const menu = lay.buttons.find((b) => b.id === 'menu')!;
    feed(st, { kind: 'click', x: menu.rect.x, y: menu.rect.y, vw: 120, vh: 40, button: 'left' });
    expect(st.phase).toBe('menu');
  });

  it('keeps New and Boards working while paused (they are drawn as buttons), at 80x24 and 120x40', () => {
    for (const [vw, vh] of [
      [80, 24],
      [120, 40],
    ] as const) {
      const lay = sweepLayout(vw, vh, 9, 9);
      const at = (id: string) => {
        const b = lay.buttons.find((x) => x.id === id);
        expect(b, `${id} button at ${vw}x${vh}`).toBeDefined();
        return { x: b!.rect.x, y: b!.rect.y, vw, vh, button: 'left' as const };
      };
      // Boards while paused goes to the menu (it used to just resume the board).
      const st = fresh('beginner', 4, undefined);
      sweepViewport(st, { width: vw, height: vh });
      feed(st, { kind: 'reveal' }, { kind: 'pause' });
      expect(st.paused).toBe(true);
      feed(st, { kind: 'click', ...at('menu') });
      expect(st.phase).toBe('menu');
      expect(st.paused).toBe(false);
      // New while paused deals the next board, unpaused.
      const st2 = fresh('beginner', 4, undefined);
      sweepViewport(st2, { width: vw, height: vh });
      feed(st2, { kind: 'reveal' }, { kind: 'pause' });
      const round = st2.round;
      feed(st2, { kind: 'click', ...at('new') });
      expect(st2.round).toBe(round + 1);
      expect(st2.phase).toBe('play');
      expect(st2.paused).toBe(false);
      // A click anywhere else still resumes.
      feed(st2, { kind: 'reveal' }, { kind: 'pause' });
      feed(st2, { kind: 'click', x: 0, y: 0, vw, vh, button: 'left' });
      expect(st2.paused).toBe(false);
    }
  });

  it('scrolls a big board with the wheel and follows the keyboard cursor', () => {
    const st = fresh('monorepo', 4);
    const lay = sweepLayout(80, 24, 48, 30);
    expect(lay.scroll).toBe(true);
    const cam0 = { x: st.camX, y: st.camY };
    // The cursor starts mid-board and is on screen.
    expect(tileRect(lay, cam0, st.cursor % 48, Math.floor(st.cursor / 48))).toBeDefined();
    feed(st, { kind: 'scroll', dx: 0, dy: 1, vw: 80, vh: 24 });
    expect(st.camY).toBe(Math.min(cam0.y + 3, 30 - lay.visRows));
    feed(st, { kind: 'scroll', dx: 0, dy: -50, vw: 80, vh: 24 });
    expect(st.camY).toBe(0);
    for (let i = 0; i < 40; i++) feed(st, { kind: 'move', dir: 'right' });
    expect(st.cursor % 48).toBe(47);
    expect(st.camX).toBe(48 - lay.visCols);
    for (let i = 0; i < 40; i++) feed(st, { kind: 'move', dir: 'down' });
    expect(st.camY).toBe(30 - lay.visRows);
    // A click on the visible bottom-right tile reveals that very tile.
    const r = tileRect(lay, { x: st.camX, y: st.camY }, 47, 29)!;
    feed(st, { kind: 'click', x: r.x, y: r.y, vw: 80, vh: 24, button: 'left' });
    expect(st.board.state[29 * 48 + 47]).toBe(REVEALED);
  });

  it('validates untrusted inputs', () => {
    expect(isSweepInput({ kind: 'click', x: 1, y: 2, vw: 80, vh: 24, button: 'right' })).toBe(true);
    expect(isSweepInput({ kind: 'click', x: 1, y: 2, vw: 0, vh: 24, button: 'right' })).toBe(false);
    expect(isSweepInput({ kind: 'cell', op: 'flag', cell: 3 })).toBe(true);
    expect(isSweepInput({ kind: 'cell', op: 'boom', cell: 3 })).toBe(false);
    expect(isSweepInput({ kind: 'pick', diff: 4 })).toBe(false);
    expect(isSweepInput({ kind: 'move', dir: 'north' })).toBe(false);
    expect(isSweepInput(null)).toBe(false);
    // The step ignores out-of-range tiles too.
    const st = fresh('beginner', 1);
    const before = canonicalHash(st.board);
    feed(st, { kind: 'cell', op: 'reveal', cell: 81 }, { kind: 'cell', op: 'reveal', cell: -1 });
    expect(canonicalHash(st.board)).toBe(before);
  });
});

describe('saves', () => {
  /** The state minus what a save drops on purpose (pending events, music, the cascade wave, bot pacing). */
  const core = (st: SweepGame) => canonicalHash({ ...st, events: [], musicOn: false, fresh: [], freshOrigin: 0, freshTick: 0, sinceAction: 0 });

  it('saves nothing in the menu, before the first reveal or after the end', () => {
    expect(serializeSweep(initSweep(1, { mode: 'solo' }))).toBeNull();
    const st = fresh('beginner', 3);
    expect(serializeSweep(st)).toBeNull();
    feed(st, { kind: 'reveal' });
    expect(serializeSweep(st)).not.toBeNull();
    feed(st, { kind: 'cell', op: 'reveal', cell: st.board.bug.indexOf(true) });
    expect(serializeSweep(st)).toBeNull();
  });

  it('round-trips a board in play to the identical state, and both play on the same', () => {
    for (const diff of ['beginner', 'expert', 'monorepo']) {
      const st = fresh(diff, 17);
      feed(st, { kind: 'reveal' }, { kind: 'move', dir: 'left' }, { kind: 'flag' }, { kind: 'scroll', dx: 0, dy: 1, vw: 80, vh: 24 });
      idle(st, 95);
      const back = deserializeSweep(JSON.parse(JSON.stringify(serializeSweep(st))));
      expect(core(back)).toBe(core(st));
      const moves: SweepInput[] = [{ kind: 'move', dir: 'down' }, { kind: 'reveal' }, { kind: 'move', dir: 'right' }, { kind: 'flag' }, { kind: 'chord' }];
      feed(st, ...moves);
      feed(back, ...moves);
      idle(st, 40);
      idle(back, 40);
      expect(core(back)).toBe(core(st));
    }
  });

  it('rejects malformed or impossible saves', () => {
    const st = fresh('beginner', 3);
    feed(st, { kind: 'reveal' });
    const good = serializeSweep(st) as Record<string, unknown>;
    const tiles = good['tiles'] as string;
    const bugs = good['bugs'] as number[];
    const bad = [
      null,
      [],
      { ...good, diff: 9 },
      { ...good, bugs: bugs.slice(1) },
      { ...good, bugs: [bugs[0], ...bugs.slice(0, -1)] },
      { ...good, tiles: tiles.slice(1) },
      { ...good, tiles: tiles.replace(/./, 'z') },
      { ...good, tiles: tiles.split('').map((c, i) => (i === bugs[0] ? 'r' : c)).join('') },
      { ...good, tiles: 'c'.repeat(81) },
      { ...good, tiles: tiles.split('').map((_, i) => (bugs.includes(i) ? 'c' : 'r')).join('') },
      { ...good, cursor: 81 },
      { ...good, frames: -1 },
      { ...good, view: [0, 24] },
    ];
    for (const b of bad) expect(() => deserializeSweep(b as never), JSON.stringify(b)?.slice(0, 60)).toThrow(/save/);
  });
});
