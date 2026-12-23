/**
 * Continue-shelf saves for Token Muncher (contracts/game.ts `serialize`/`deserialize`,
 * `meta.saveVersion` 2: the classic rules; version 1 saves of the redesigned port are discarded by
 * the host, and their shape is refused here too).
 *
 * A run is worth saving once it has started: in the READY! countdown, in play, while the spark is
 * caught and while a cleared level flashes. The title screen and the game-over card restart for
 * free, so `serialize` returns null there. The save holds the whole of the rules' state (the maze as
 * its rows of tiles, both actors, every timer, the RNG, the pop-ups) and the engine's counters, so a
 * restored run plays on exactly as the saved one would have. A resumed run comes back unpaused (the
 * host holds it behind its own pause menu) and starts its music again.
 *
 * Saves come from disk, so `deserialize` checks every field and throws on anything malformed: it
 * never builds a state the rules could choke on (an actor in a wall, a token where the maze has
 * none, a count that disagrees with the maze).
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { BONUSES, buildMaze, type Bonus, type Bug, type BugState, type Dir, type Phase, type Player, type Popup, type State } from './logic.js';
import { MAZES } from './mazes.js';
import { ACHIEVEMENT, BUG_COUNT, TITLE_SETTLE, TRAIL_LEN, initTokenMuncher, type TmGame, type TrailPoint } from './module-state.js';

type Json = { readonly [key: string]: JsonValue };

/** The phases a save may hold. */
const SAVABLE: ReadonlySet<Phase> = new Set<Phase>(['ready', 'play', 'dying', 'clear']);

/** `GameModule.serialize`: a save of a started run, or null when there is nothing worth resuming. */
export function serializeTokenMuncher(state: TmGame): JsonValue | null {
  const s = state.core;
  if (state.waiting || !SAVABLE.has(s.phase) || s.lives <= 0) return null;
  const p = s.player;
  return {
    seed: state.seed,
    run: state.run,
    titleT: state.titleT,
    ticks: state.ticks,
    frames: state.frames,
    goal: state.goal,
    trail: state.trail.map((t) => ({ x: t.x, y: t.y, dir: t.dir, q: t.q })),
    deathsThisBoard: state.deathsThisBoard,
    tokens: state.tokens,
    squashed: state.squashed,
    bonuses: state.bonuses,
    streak: state.streak,
    bestStreak: state.bestStreak,
    playFrames: state.playFrames,
    best: state.best,
    newBest: state.newBest,
    bestCalled: state.bestCalled,
    awarded: [...state.awarded],
    core: {
      level: s.level,
      score: s.score,
      lives: s.lives,
      extraGiven: s.extraGiven,
      maze: s.maze.index,
      tiles: s.maze.tiles.map((row) => row.join('')),
      player: { x: p.x, y: p.y, px: p.px, py: p.py, dir: p.dir, want: p.want, acc: p.acc, moving: p.moving },
      bugs: s.bugs.map((b) => ({ x: b.x, y: b.y, px: b.px, py: b.py, dir: b.dir, acc: b.acc, state: b.state, frightened: b.frightened, releaseAt: b.releaseAt, reverse: b.reverse })),
      phase: s.phase,
      phaseT: s.phaseT,
      readyMs: s.readyMs,
      roundT: s.roundT,
      modeIdx: s.modeIdx,
      modeT: s.modeT,
      frightT: s.frightT,
      frightTotal: s.frightTotal,
      chain: s.chain,
      bonus: s.bonus === null ? null : { kind: s.bonus.kind, x: s.bonus.x, y: s.bonus.y, t: s.bonus.t },
      bonusesSpawned: s.bonusesSpawned,
      eaten: s.eaten,
      collected: [...s.collected],
      popups: s.popups.map((q) => ({ x: q.x, y: q.y, text: q.text, color: q.color, t: q.t, born: q.born })),
      freezeT: s.freezeT,
      rng: s.rng,
      time: s.time,
    },
  };
}

/** `GameModule.deserialize`: the saved run (unpaused; the host pauses it). Throws on a malformed save. */
export function deserializeTokenMuncher(data: JsonValue): TmGame {
  const o = obj(data, 'save');
  const st = initTokenMuncher(int(o, 'seed', 0, 0xffffffff), { mode: 'solo' });
  st.core = core(obj(o['core'], 'core'));
  st.waiting = false;
  st.run = int(o, 'run', 0);
  st.titleT = int(o, 'titleT', 0, TITLE_SETTLE);
  st.ticks = int(o, 'ticks', 0);
  st.frames = int(o, 'frames', 0);
  const m = st.core.maze;
  st.goal = int(o, 'goal', -1, m.w * m.h - 1);
  if (st.goal >= 0 && !open(st.core, st.goal % m.w, Math.floor(st.goal / m.w))) throw new Error('save: bad goal');
  st.trail = trail(o['trail'], st.core);
  st.deathsThisBoard = int(o, 'deathsThisBoard', 0);
  st.tokens = int(o, 'tokens', 0);
  st.squashed = int(o, 'squashed', 0);
  st.bonuses = int(o, 'bonuses', 0);
  st.streak = int(o, 'streak', 0);
  st.bestStreak = int(o, 'bestStreak', st.streak);
  st.playFrames = int(o, 'playFrames', 0);
  st.best = int(o, 'best', 0);
  st.newBest = bool(o, 'newBest');
  st.bestCalled = bool(o, 'bestCalled');
  const awarded = o['awarded'];
  const known = new Set<string>(Object.values(ACHIEVEMENT));
  if (!Array.isArray(awarded) || !awarded.every((a) => typeof a === 'string' && known.has(a)) || new Set(awarded).size !== awarded.length) throw new Error('save: bad awarded');
  st.awarded = [...(awarded as string[])];
  st.paused = false;
  st.musicOn = false;
  return st;
}

// ─── The rules' state ────────────────────────────────────────────────────────────────────────────

function core(o: Json): State {
  const level = int(o, 'level', 1, 100_000);
  const index = int(o, 'maze', 0, MAZES.length - 1);
  if (index !== (level - 1) % MAZES.length) throw new Error('save: maze does not match level');
  const maze = buildMaze(MAZES[index]!, index);
  const rows = o['tiles'];
  if (!Array.isArray(rows) || rows.length !== maze.h) throw new Error('save: bad tiles');
  let eaten = 0;
  rows.forEach((row, y) => {
    if (typeof row !== 'string' || [...row].length !== maze.w) throw new Error('save: bad tiles');
    [...row].forEach((c, x) => {
      const fresh = maze.tiles[y]![x]!;
      if (c === fresh) return;
      if ((fresh === '.' || fresh === 'o') && c === ' ') {
        maze.tiles[y]![x] = ' ';
        eaten++;
        return;
      }
      throw new Error('save: bad tiles');
    });
  });
  const phase = o['phase'];
  if (typeof phase !== 'string' || !SAVABLE.has(phase as Phase)) throw new Error('save: bad phase');
  if (int(o, 'eaten', 0, maze.total) !== eaten) throw new Error('save: eaten does not match the maze');
  if (eaten === maze.total && phase !== 'clear') throw new Error('save: an empty maze must be clearing');
  const s: State = {
    mazes: MAZES,
    level,
    score: int(o, 'score', 0),
    lives: int(o, 'lives', 1, 100),
    extraGiven: bool(o, 'extraGiven'),
    maze,
    player: { x: 0, y: 0, px: 0, py: 0, dir: 'left', want: null, acc: 0, moving: false },
    bugs: [],
    phase: phase as Phase,
    phaseT: num(o, 'phaseT', 0, 1e7),
    readyMs: num(o, 'readyMs', 0, 1e5),
    roundT: num(o, 'roundT', 0, 1e9),
    modeIdx: int(o, 'modeIdx', 0, 1000),
    modeT: num(o, 'modeT', 0, 1e9),
    frightT: num(o, 'frightT', 0, 1e5),
    frightTotal: num(o, 'frightTotal', 1, 1e5),
    chain: int(o, 'chain', 0, BUG_COUNT),
    bonus: null,
    bonusesSpawned: int(o, 'bonusesSpawned', 0, 2),
    eaten,
    collected: [],
    popups: [],
    freezeT: num(o, 'freezeT', 0, 1e4),
    rng: int(o, 'rng', -0x80000000, 0x7fffffff),
    time: num(o, 'time', 0, 1e12),
    events: [],
  };
  s.player = player(obj(o['player'], 'player'), s);
  const bugs = o['bugs'];
  if (!Array.isArray(bugs) || bugs.length !== BUG_COUNT) throw new Error('save: bad bugs');
  s.bugs = (bugs as readonly JsonValue[]).map((b, i) => bug(obj(b, `bugs[${i}]`), i, s));
  s.bonus = bonus(o['bonus'], s);
  const got = o['collected'];
  if (!Array.isArray(got) || got.length > 10_000 || !got.every((k) => Number.isInteger(k) && (k as number) >= 0 && (k as number) < BONUSES.length)) throw new Error('save: bad collected');
  s.collected = [...(got as number[])];
  const pops = o['popups'];
  if (!Array.isArray(pops) || pops.length > 64) throw new Error('save: bad popups');
  s.popups = (pops as readonly JsonValue[]).map((v) => popup(obj(v, 'popup'), s));
  return s;
}

const DIRS: ReadonlySet<string> = new Set(['up', 'down', 'left', 'right']);
const BUG_STATES: ReadonlySet<string> = new Set<BugState>(['house', 'leaving', 'active', 'eyes', 'entering']);

/** Inside the maze and not in a wall (a bug may stand in the pen or on the door). */
function inMaze(s: State, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < s.maze.w && y < s.maze.h && s.maze.tiles[y]![x] !== '#';
}

function open(s: State, x: number, y: number): boolean {
  const c = x >= 0 && y >= 0 && x < s.maze.w && y < s.maze.h ? s.maze.tiles[y]![x]! : '#';
  return c !== '#' && c !== '-' && c !== 'n';
}

function player(o: Json, s: State): Player {
  const x = int(o, 'x', 0, s.maze.w - 1);
  const y = int(o, 'y', 0, s.maze.h - 1);
  if (!open(s, x, y)) throw new Error('save: player in a wall');
  const px = int(o, 'px', 0, s.maze.w - 1);
  const py = int(o, 'py', 0, s.maze.h - 1);
  const want = o['want'] === null ? null : direction(o['want'], 'player.want');
  return { x, y, px, py, dir: direction(o['dir'], 'player.dir'), want, acc: num(o, 'acc', 0, 1), moving: bool(o, 'moving') };
}

function bug(o: Json, id: number, s: State): Bug {
  const x = int(o, 'x', 0, s.maze.w - 1);
  const y = int(o, 'y', 0, s.maze.h - 1);
  if (!inMaze(s, x, y)) throw new Error(`save: bugs[${id}] in a wall`);
  const state = o['state'];
  if (typeof state !== 'string' || !BUG_STATES.has(state)) throw new Error(`save: bad bugs[${id}].state`);
  return {
    id,
    x,
    y,
    px: int(o, 'px', 0, s.maze.w - 1),
    py: int(o, 'py', 0, s.maze.h - 1),
    dir: direction(o['dir'], `bugs[${id}].dir`),
    acc: num(o, 'acc', 0, 1),
    state: state as BugState,
    frightened: bool(o, 'frightened'),
    releaseAt: num(o, 'releaseAt', 0, 1e6),
    reverse: bool(o, 'reverse'),
  };
}

function bonus(v: JsonValue | undefined, s: State): Bonus | null {
  if (v === null) return null;
  const o = obj(v, 'bonus');
  const x = int(o, 'x', 0, s.maze.w - 1);
  const y = int(o, 'y', 0, s.maze.h - 1);
  if (!open(s, x, y)) throw new Error('save: bonus in a wall');
  return { kind: int(o, 'kind', 0, BONUSES.length - 1), x, y, t: num(o, 't', 0, 1e5) };
}

function popup(o: Json, s: State): Popup {
  const text = o['text'];
  const color = o['color'];
  if (typeof text !== 'string' || !/^[+0-9A-Z ]{1,12}$/.test(text)) throw new Error('save: bad popup text');
  if (typeof color !== 'string' || !/^#[0-9A-Fa-f]{6}$/.test(color)) throw new Error('save: bad popup color');
  return { x: int(o, 'x', 0, s.maze.w - 1), y: int(o, 'y', -1, s.maze.h - 1), text, color, t: num(o, 't', 0, 1e5), born: num(o, 'born', 0, 1e12) };
}

function trail(v: JsonValue | undefined, s: State): TrailPoint[] {
  if (!Array.isArray(v) || v.length > TRAIL_LEN) throw new Error('save: bad trail');
  return (v as readonly JsonValue[]).map((t) => {
    const o = obj(t, 'trail');
    const x = int(o, 'x', 0, s.maze.w - 1);
    const y = int(o, 'y', 0, s.maze.h - 1);
    if (!open(s, x, y)) throw new Error('save: bad trail');
    return { x, y, dir: direction(o['dir'], 'trail.dir'), q: int(o, 'q', 0, 3) };
  });
}

// ─── Validation helpers ──────────────────────────────────────────────────────────────────────────

function obj(v: JsonValue | undefined, what: string): Json {
  if (v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) throw new Error(`save: ${what} is not an object`);
  return v as Json;
}

function int(o: Json, key: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new Error(`save: bad ${key}`);
  return v;
}

/** A finite number in range (the rules' timers and progress are fractional). */
function num(o: Json, key: string, min: number, max: number): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`save: bad ${key}`);
  return v;
}

function bool(o: Json, key: string): boolean {
  const v = o[key];
  if (typeof v !== 'boolean') throw new Error(`save: bad ${key}`);
  return v;
}

function direction(v: JsonValue | undefined, what: string): Dir {
  if (typeof v !== 'string' || !DIRS.has(v)) throw new Error(`save: bad ${what}`);
  return v as Dir;
}
