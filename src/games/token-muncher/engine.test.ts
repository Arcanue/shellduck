import { describe, expect, it } from 'vitest';
import type { GameEvent, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { createRng, validateGame } from '../../engine/contracts/index.js';
import { canonicalHash, checkDeterminism, runSimulation } from '../../engine/game/sim.js';
import { tokenMuncher } from './engine.js';
import { TM_GOLDEN, checkGolden } from './golden.js';
import { CLEAR_MS, DYING_MS, FIRST_READY_MS, START_LIVES, newGame, setWant, tick, type Dir } from './logic.js';
import { MAZES } from './mazes.js';
import { TOKEN_MUNCHER_META, TOKEN_MUNCHER_SIM_ABI } from './meta.js';
import { turnInput, type TmInput } from './module-keymap.js';
import {
  ACHIEVEMENT,
  CARD_DELAY,
  CUE,
  STEP_MS,
  TITLE_SETTLE,
  TRAIL_LEN,
  distFrom,
  drainTokenMuncher,
  initTokenMuncher,
  nearestOpen,
  runSeed,
  stepMs,
  stepTokenMuncher,
  tokenMuncherIdle,
  tokenMuncherXp,
  type TmGame,
} from './module-state.js';

const at = (input: TmInput): SeatInput<TmInput>[] => [{ player: 0, input }];
const BOT = (level: 'easy' | 'normal' | 'hard') => ({ seats: [{ kind: 'bot' as const, name: 'Bot', level }] });

function run(st: TmGame, steps: number, input?: TmInput): GameEvent[] {
  const out: GameEvent[] = [];
  for (let i = 0; i < steps; i++) {
    stepTokenMuncher(st, i === 0 && input !== undefined ? at(input) : []);
    out.push(...drainTokenMuncher(st));
  }
  return out;
}

function until(st: TmGame, done: (st: TmGame) => boolean, guard = 60 * 120): GameEvent[] {
  const out: GameEvent[] = [];
  for (let i = 0; i < guard && !done(st); i++) {
    stepTokenMuncher(st, []);
    out.push(...drainTokenMuncher(st));
  }
  expect(done(st)).toBe(true);
  return out;
}

/** A run past the title screen, in its READY! countdown. */
function started(seed = 1, best = 0): TmGame {
  const st = initTokenMuncher(seed, { mode: 'solo', best });
  stepTokenMuncher(st, at({ kind: 'go' }));
  drainTokenMuncher(st);
  return st;
}

/** Every bug parked in the pen for good, so a test decides what happens. */
function calm(st: TmGame): void {
  for (const b of st.core.bugs) {
    b.state = 'house';
    b.releaseAt = 1e9;
  }
}

const cues = (events: readonly GameEvent[]): string[] => events.flatMap((e) => (e.type === 'cue' ? [e.cue] : []));
const results = (events: readonly GameEvent[]): GameResultEvent[] => events.filter((e): e is GameResultEvent => e.type === 'result');

describe('token-muncher module', () => {
  it('passes the contract checks', () => {
    expect(validateGame(tokenMuncher)).toEqual([]);
    expect(tokenMuncher.meta).toBe(TOKEN_MUNCHER_META);
    expect(tokenMuncher.meta.id).toBe('token-muncher');
    expect(tokenMuncher.meta.saveVersion).toBe(2);
    expect(TOKEN_MUNCHER_SIM_ABI).toBe('token-muncher/2');
    for (const cue of tokenMuncher.events?.cues ?? []) {
      if (cue.startsWith('token-muncher/')) expect(tokenMuncher.events?.cueFallbacks?.[cue], cue).toBeDefined();
    }
    // The game's own achievements stay, with the same ids.
    expect(tokenMuncher.events?.achievements?.map((a) => a.id)).toEqual(expect.arrayContaining(Object.values(ACHIEVEMENT)));
  });

  it('starts the same whatever the viewport, and seeds each run differently', () => {
    const opts = (width: number, height: number) => ({ mode: 'solo' as const, seats: [{ kind: 'local' as const, name: 'You' }], viewport: { width, height }, options: {}, perks: [] });
    const a = tokenMuncher.init(5, opts(200, 60));
    const b = tokenMuncher.init(5, opts(35, 20));
    expect(canonicalHash(a)).toBe(canonicalHash(b));
    expect(runSeed(5, 0)).not.toBe(runSeed(5, 1));
    expect(runSeed(5, 0)).not.toBe(runSeed(6, 0));
  });

  it('plays the original mazes: the bug pen with its pink door, the bugs inside it', () => {
    const st = started();
    const m = st.core.maze;
    expect(m.def.name).toBe(MAZES[0]!.name);
    expect(m.w).toBe(33);
    expect(m.h).toBe(17);
    expect(m.tiles.flat().filter((c) => c === '-').length).toBeGreaterThan(0);
    expect(st.core.bugs.filter((b) => b.state === 'house').length).toBe(3);
    expect(st.core.lives).toBe(START_LIVES);
  });
});

describe('the clock', () => {
  it('steps 17, 17, 16 ms in turn: three steps are 50 ms and a second is 60 steps', () => {
    expect(STEP_MS.reduce((a, b) => a + b, 0)).toBe(50);
    expect([0, 1, 2, 3, 4, 5].map(stepMs)).toEqual([17, 17, 16, 17, 17, 16]);
    // The step that takes the start key is the rules' first tick.
    const st = started();
    expect(st.core.time).toBe(17);
    run(st, 59);
    expect(st.core.time).toBe(1000);
    expect(st.ticks).toBe(60);
    run(st, 61);
    expect(st.core.time).toBe(2017);
  });

  it('drives the rules exactly as logic.ts alone would, with the same turns at the same ticks', () => {
    const st = started(9);
    const core = newGame(runSeed(9, 0));
    tick(core, STEP_MS[0]!);
    const turns: Record<number, Dir> = { 200: 'left', 260: 'up', 330: 'right', 420: 'down', 500: 'left', 600: 'up' };
    for (let i = 1; i < 900; i++) {
      const d = turns[i];
      stepTokenMuncher(st, d !== undefined ? at(turnInput(d)) : []);
      drainTokenMuncher(st);
      if (d !== undefined) setWant(core, d);
      tick(core, STEP_MS[i % 3]!);
    }
    expect(st.core.time).toBe(core.time);
    expect(canonicalHash({ ...st.core, events: [] })).toBe(canonicalHash({ ...core, events: [] }));
    expect(st.core.score).toBeGreaterThan(0);
  });
});

describe('title, pause and restart', () => {
  it('holds the title screen until a key, then counts down READY! as the original did', () => {
    const st = initTokenMuncher(1, { mode: 'solo' });
    expect(st.waiting).toBe(true);
    run(st, 120);
    expect(st.core.time).toBe(0);
    // Pause and restart do nothing on the title screen.
    run(st, 1, { kind: 'pause' });
    run(st, 1, { kind: 'restart' });
    expect(st.paused).toBe(false);
    expect(st.waiting).toBe(true);
    const ev = run(st, 1, turnInput('up'));
    expect(st.waiting).toBe(false);
    expect(st.core.player.want).toBe('up');
    expect(cues(ev)).toContain(CUE.start);
    expect(st.core.phase).toBe('ready');
    until(st, (s) => s.core.phase === 'play');
    expect(st.core.time).toBeGreaterThanOrEqual(FIRST_READY_MS);
  });

  it('the title screen settles, then the loop may sleep', () => {
    const st = initTokenMuncher(1, { mode: 'solo' });
    expect(tokenMuncherIdle(st)).toBe(false);
    run(st, TITLE_SETTLE);
    expect(tokenMuncherIdle(st)).toBe(true);
    expect(tokenMuncherIdle(initTokenMuncher(1, { mode: 'attract' }))).toBe(false);
  });

  it('attract mode skips the title and never idles', () => {
    const st = initTokenMuncher(1, { mode: 'attract' });
    expect(st.waiting).toBe(false);
    expect(st.attract).toBe(true);
  });

  it('pause freezes everything; any key that means go resumes', () => {
    const st = started();
    until(st, (s) => s.core.phase === 'play');
    run(st, 30);
    const ev = run(st, 1, { kind: 'pause' });
    expect(cues(ev)).toContain('game.pause');
    const before = canonicalHash(st.core);
    run(st, 200);
    run(st, 1, turnInput('left'));
    expect(canonicalHash(st.core)).toBe(before);
    expect(tokenMuncherIdle(st)).toBe(true);
    expect(cues(run(st, 1, { kind: 'go' }))).toContain('game.resume');
    expect(st.paused).toBe(false);
    run(st, 1, { kind: 'pause' });
    run(st, 1, { kind: 'goto', x: 1, y: 1 });
    expect(st.paused).toBe(false);
    expect(st.goal).toBe(-1);
  });

  it('restart abandons the run, reports it once, and starts the next run straight at READY!', () => {
    const st = started(3);
    until(st, (s) => s.core.score > 0);
    const ev = run(st, 1, { kind: 'restart' });
    const r = results(ev);
    expect(r).toHaveLength(1);
    expect(r[0]!.outcome).toBe('abandoned');
    expect(st.run).toBe(1);
    expect(st.core.score).toBe(0);
    expect(st.core.phase).toBe('ready');
    expect(st.waiting).toBe(false);
    expect(st.best).toBeGreaterThan(0);
    expect(cues(ev)).toContain(CUE.start);
  });
});

describe('a run to game over', () => {
  /** Plays with no keys at all until the bugs have caught the spark three times. */
  function overRun(): { st: TmGame; events: GameEvent[] } {
    const st = started(5, 1);
    const events = until(st, (s) => s.core.phase === 'over', 60 * 300);
    return { st, events };
  }

  it('loses three lives, reports the result once, and only then shows the card', () => {
    const { st, events } = overRun();
    expect(cues(events).filter((c) => c === CUE.death)).toHaveLength(START_LIVES);
    const r = results(events);
    expect(r).toHaveLength(1);
    expect(r[0]!.outcome).toBe('complete');
    expect(r[0]!.scores).toEqual([st.core.score]);
    expect(r[0]!.stats?.['level']).toBe(1);
    expect(st.trail).toEqual([]);
    // The card comes up CARD_DELAY steps later, with its sound.
    const card = run(st, CARD_DELAY);
    expect(cues(card)).toEqual([CUE.over]);
  });

  it('waits before taking a key, then plays again; then the loop may sleep', () => {
    const { st } = overRun();
    run(st, 1, { kind: 'go' });
    run(st, 1, { kind: 'restart' });
    run(st, 1, turnInput('left'));
    expect(st.core.phase).toBe('over');
    expect(tokenMuncherIdle(st)).toBe(false);
    until(st, (s) => tokenMuncherIdle(s));
    expect(st.overFrames).toBeGreaterThan(CARD_DELAY);
    // Pause does nothing on the card.
    run(st, 1, { kind: 'pause' });
    expect(st.paused).toBe(false);
    const ev = run(st, 1, turnInput('up'));
    expect(results(ev)).toEqual([]);
    expect(st.run).toBe(1);
    expect(st.core.phase).toBe('ready');
    expect(st.core.player.want).toBe('up');
  });

  it('a death clears the trail and holds the spark for the dying animation', () => {
    const st = started(5);
    until(st, (s) => s.core.phase === 'dying');
    expect(st.trail).toEqual([]);
    const t0 = st.core.time;
    until(st, (s) => s.core.phase !== 'dying');
    expect(st.core.time - t0).toBeGreaterThanOrEqual(DYING_MS - 17);
  });
});

describe('click to walk', () => {
  it('snaps clicks on walls and the pen to the nearest corridor, and refuses clicks off the maze', () => {
    const m = started().core.maze;
    expect(nearestOpen(m, -1, 0)).toBe(-1);
    expect(nearestOpen(m, 33, 0)).toBe(-1);
    expect(nearestOpen(m, 1.5, 1)).toBe(-1);
    const corner = nearestOpen(m, 0, 0);
    expect(m.tiles[Math.floor(corner / m.w)]![corner % m.w]).not.toBe('#');
    const pen = nearestOpen(m, m.door.x, m.door.y + 1);
    expect(['-', 'n', '#']).not.toContain(m.tiles[Math.floor(pen / m.w)]![pen % m.w]);
  });

  it('walks the spark to a clicked tile along the maze, using only the turns a key would', () => {
    for (const [x, y] of [
      [1, 1],
      [31, 15],
      [1, 15],
      [16, 3],
    ] as const) {
      const st = started(2);
      calm(st);
      until(st, (s) => s.core.phase === 'play');
      const goal = nearestOpen(st.core.maze, x, y);
      run(st, 1, { kind: 'goto', x, y });
      expect(st.goal).toBe(goal);
      const far = distFrom(st.core.maze, goal)[st.core.player.y * st.core.maze.w + st.core.player.x]!;
      until(st, (s) => s.goal === -1, 60 * 30);
      const p = st.core.player;
      expect(p.y * st.core.maze.w + p.x, `to ${x},${y} (${far} tiles)`).toBe(goal);
    }
  });

  it('a key cancels a walk', () => {
    const st = started(2);
    calm(st);
    until(st, (s) => s.core.phase === 'play');
    run(st, 1, { kind: 'goto', x: 1, y: 1 });
    expect(st.goal).toBeGreaterThanOrEqual(0);
    run(st, 1, turnInput('right'));
    expect(st.goal).toBe(-1);
  });

  it('a click on the title screen starts and walks', () => {
    const st = initTokenMuncher(1, { mode: 'solo' });
    run(st, 1, { kind: 'goto', x: 1, y: 1 });
    expect(st.waiting).toBe(false);
    expect(st.goal).toBeGreaterThanOrEqual(0);
  });
});

describe('the trail', () => {
  it('keeps the last few spark positions, oldest first, and only while it moves', () => {
    const st = started();
    until(st, (s) => s.core.phase === 'play');
    run(st, 60);
    expect(st.trail.length).toBe(TRAIL_LEN);
    const last = st.trail[st.trail.length - 1]!;
    expect([last.x, last.y]).toEqual([st.core.player.x, st.core.player.y]);
  });
});

describe('scoring, achievements and XP', () => {
  it('emits score events and calls a new best once', () => {
    const st = started(1, 30);
    const ev = until(st, (s) => s.core.score > 60);
    expect(ev.filter((e) => e.type === 'score').length).toBeGreaterThan(3);
    expect(ev.filter((e) => e.type === 'best')).toHaveLength(1);
    expect(cues(ev).filter((c) => c === CUE.best)).toHaveLength(1);
    expect(st.newBest).toBe(true);
  });

  it('awards Zero Regressions and Deep Stack on a cleared maze, and only when earned', () => {
    const st = started(4);
    calm(st);
    until(st, (s) => s.core.phase === 'play');
    st.core.level = 4;
    const m = st.core.maze;
    // Leave one token, right in front of the spark.
    const p = st.core.player;
    for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) if (m.tiles[y]![x] === '.' || m.tiles[y]![x] === 'o') m.tiles[y]![x] = ' ';
    m.tiles[p.y]![p.x - 1] = '.';
    st.core.eaten = m.total - 1;
    setWant(st.core, 'left');
    const ev = until(st, (s) => s.core.level === 5 && s.core.phase !== 'clear');
    const got = ev.flatMap((e) => (e.type === 'achievement' ? [e.id] : []));
    expect(got).toEqual([ACHIEVEMENT.flawless, ACHIEVEMENT.deepStack]);
    expect(cues(ev)).toEqual(expect.arrayContaining([CUE.clear, CUE.level]));
    expect(ev.find((e) => e.type === 'stat' && e.key === 'boards')).toBeDefined();
    expect(st.core.time).toBeGreaterThan(CLEAR_MS);
  });

  it('awards each achievement only when its condition holds, over many bot runs', () => {
    let seen = 0;
    for (const seed of [1, 2, 3]) {
      runSimulation({
        game: tokenMuncher,
        seed,
        steps: 60 * 150,
        opts: BOT('hard'),
        onStep: (s, _f, events) => {
          for (const e of events) {
            if (e.type !== 'achievement') continue;
            seen++;
            if (e.id === ACHIEVEMENT.cleanBuild) expect(s.core.chain).toBe(4);
            if (e.id === ACHIEVEMENT.longStreak) expect(s.streak).toBeGreaterThanOrEqual(40);
            if (e.id === ACHIEVEMENT.flawless) expect(s.deathsThisBoard).toBe(0);
            if (e.id === ACHIEVEMENT.deepStack) expect(s.core.level).toBeGreaterThanOrEqual(5);
          }
        },
      });
    }
    expect(seen).toBeGreaterThan(0);
  });

  it('XP: nothing for an abandoned or empty run, then tokens, bugs, levels and a new best', () => {
    const base = { type: 'result' as const, scores: [100] };
    expect(tokenMuncherXp({ ...base, outcome: 'abandoned', stats: { tokens: 100 } })).toBe(0);
    expect(tokenMuncherXp({ ...base, outcome: 'complete', stats: { tokens: 0 } })).toBe(0);
    expect(tokenMuncherXp({ ...base, outcome: 'complete', stats: { tokens: 100, bugs: 3, level: 2, newBest: 1 } })).toBe(10 + 6 + 5 + 10);
  });
});

describe('determinism', () => {
  for (const level of ['easy', 'normal', 'hard'] as const) {
    it(`the ${level} bot plays the same run twice`, () => {
      const report = checkDeterminism({ game: tokenMuncher, seed: 0xbeef, steps: 60 * 40, opts: BOT(level) });
      expect(report.ok, JSON.stringify(report)).toBe(true);
    });
  }

  it('replaying the recorded inputs without bots reproduces the run', () => {
    const a = runSimulation({ game: tokenMuncher, seed: 11, steps: 60 * 50, opts: BOT('normal') });
    const b = runSimulation({ game: tokenMuncher, seed: 11, steps: 60 * 50, opts: BOT('normal'), bots: false, inputs: (frame) => a.inputs[frame] });
    expect(b.hash).toBe(a.hash);
  });

  it('matches the golden replays', () => {
    for (const g of TM_GOLDEN) expect(g.simAbi, g.name).toBe(TOKEN_MUNCHER_SIM_ABI);
    expect(checkGolden()).toEqual([]);
  });

  it('the bot never changes the state it reads', () => {
    const st = started(6);
    run(st, 300);
    const before = canonicalHash(st);
    const rng = createRng(1);
    for (const level of ['easy', 'normal', 'hard'] as const) tokenMuncher.bot?.(st, 0, level, rng);
    expect(canonicalHash(st)).toBe(before);
  });

  it('the hard bot clears a maze, and loses fewer lives than the easy one', () => {
    const play = (level: 'easy' | 'hard', seed: number): { deaths: number; cleared: boolean } => {
      let deaths = 0;
      let cleared = false;
      runSimulation({
        game: tokenMuncher,
        seed,
        steps: 60 * 120,
        opts: BOT(level),
        onStep: (s, _f, events) => {
          cleared ||= s.core.level > 1;
          deaths += cues(events).filter((c) => c === CUE.death).length;
        },
      });
      return { deaths, cleared };
    };
    const hard = [21, 229, 1].map((seed) => play('hard', seed));
    const easy = [21, 229, 1].map((seed) => play('easy', seed));
    expect(hard.some((r) => r.cleared)).toBe(true);
    const total = (rs: readonly { deaths: number }[]): number => rs.reduce((a, r) => a + r.deaths, 0);
    expect(total(hard)).toBeLessThan(total(easy));
  });
});
