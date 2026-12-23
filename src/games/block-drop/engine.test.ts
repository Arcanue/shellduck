import { describe, expect, it } from 'vitest';
import type { GameEvent, GameResultEvent, InputEvent, JsonValue, SeatInput } from '../../engine/contracts/index.js';
import { createRng, validateGame } from '../../engine/contracts/index.js';
import { canonicalHash, checkDeterminism, runSimulation } from '../../engine/game/sim.js';
import { blockDropBot, placements } from './bot.js';
import { blockDrop } from './engine.js';
import { BLOCK_DROP_GOLDEN, checkGolden } from './golden.js';
import { BLOCK_DROP_META } from './meta.js';
import {
  ACTION_DROP,
  ACTION_GO,
  ACTION_LEFT,
  ACTION_POCKET,
  ACTION_POINT,
  ACTION_RIGHT,
  ACTION_SINK,
  ACTION_TURN,
  ACTION_TURN_BACK,
  ACTION_WHEEL_SINK,
  ACTION_WHEEL_TURN,
  BLOCK_DROP_KEYMAP,
  INPUT,
  blockDropInput,
  isBlockDropInput,
  pointAt,
  type BlockDropInput,
} from './module-keymap.js';
import { deserializeBlockDrop, serializeBlockDrop } from './module-save.js';
import {
  ACHIEVEMENT,
  CARD_DELAY,
  CUE,
  RETRY_DELAY,
  blockDropIdle,
  blockDropXp,
  drainBlockDrop,
  initBlockDrop,
  pieceMiddle,
  runSeed,
  stepBlockDrop,
  type BlockDropGame,
} from './module-state.js';
import { CLEAR_FRAMES, POND_H, POND_W, cellsOf, spawnPiece } from './rules.js';
import { cellRect, pondLayout } from './surface-layout.js';

const at = (input: BlockDropInput): SeatInput<BlockDropInput>[] => [{ player: 0, input }];

function started(seed = 1, best?: number): BlockDropGame {
  const st = initBlockDrop(seed, { mode: 'solo', ...(best !== undefined ? { best } : {}) });
  stepBlockDrop(st, at(INPUT.go));
  drainBlockDrop(st);
  return st;
}

function run(st: BlockDropGame, steps: number, input?: BlockDropInput): GameEvent[] {
  const out: GameEvent[] = [];
  for (let i = 0; i < steps; i++) {
    stepBlockDrop(st, input !== undefined ? at(input) : []);
    out.push(...drainBlockDrop(st));
  }
  return out;
}

/** Drops pieces where they appear until the pond fills. */
function fill(st: BlockDropGame): GameEvent[] {
  const out: GameEvent[] = [];
  for (let guard = 0; st.phase === 'play' && guard < 5000; guard++) {
    stepBlockDrop(st, at(INPUT.drop));
    out.push(...drainBlockDrop(st));
  }
  return out;
}

/** The state minus what a save drops on purpose (juice, pending events, the music latch). */
function core(st: BlockDropGame): unknown {
  return { ...st, bubbles: null, popups: null, banner: null, glint: null, wake: null, events: null, musicOn: null };
}

describe('block-drop module', () => {
  it('passes the contract checks', () => {
    expect(validateGame(blockDrop)).toEqual([]);
    expect(blockDrop.meta).toBe(BLOCK_DROP_META);
    expect(blockDrop.meta.id).toBe('block-drop');
    expect(blockDrop.meta.needsReleaseEvents).toBe(false);
    expect(blockDrop.events?.cues).toContain(CUE.clear);
    for (const cue of blockDrop.events?.cues ?? []) {
      if (cue.startsWith('block-drop/')) expect(blockDrop.events?.cueFallbacks?.[cue], cue).toBeDefined();
    }
  });

  it('starts on a fixed pond whatever the viewport, seeded per match and per run', () => {
    const opts = (w: number, h: number) => ({ mode: 'solo' as const, seats: [{ kind: 'local' as const, name: 'You' }], viewport: { width: w, height: h }, options: {}, perks: [] });
    const a = blockDrop.init(5, opts(200, 60));
    const b = blockDrop.init(5, opts(30, 11));
    expect(a.rules.board).toHaveLength(POND_W * POND_H);
    expect(canonicalHash(a)).toBe(canonicalHash(b));
    const firsts = new Set([1, 2, 3, 4, 5, 6, 7, 8].map((seed) => initBlockDrop(seed, {}).rules.queue.join()));
    expect(firsts.size).toBeGreaterThan(4);
    expect(runSeed(5, 0)).not.toBe(runSeed(5, 1));
  });

  it('waits on the ready card (idle), then a steering key starts the run and steers', () => {
    const st = initBlockDrop(1, {});
    expect(run(st, 60)[0]).toEqual({ type: 'music', track: 'bgm.arcade' });
    expect(st.phase).toBe('ready');
    expect(blockDropIdle(st)).toBe(true);
    const x = st.rules.piece!.x;
    stepBlockDrop(st, at(INPUT.left));
    expect(st.phase).toBe('play');
    expect(st.rules.piece!.x).toBe(x - 1);
    const ev = drainBlockDrop(st);
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.start });
    expect(ev).toContainEqual({ type: 'stat', key: 'runs', delta: 1 });
  });

  it('a drop or a click on the ready card only starts the run', () => {
    for (const input of [INPUT.drop, { kind: 'aim', col: 0, row: POND_H - 1 } as const]) {
      const st = initBlockDrop(1, {});
      const before = structuredClone(st.rules.piece);
      stepBlockDrop(st, at(input));
      expect(st.phase).toBe('play');
      expect(st.rules.piece).toEqual(before);
    }
  });

  it('pauses: nothing moves until resumed, and P, Enter or a click resume', () => {
    for (const resume of [INPUT.pause, INPUT.go, { kind: 'aim', col: 3, row: 3 } as const]) {
      const st = started();
      run(st, 10);
      stepBlockDrop(st, at(INPUT.pause));
      expect(st.paused).toBe(true);
      expect(drainBlockDrop(st)).toContainEqual({ type: 'cue', cue: 'game.pause' });
      const hash = canonicalHash(core(st));
      run(st, 500, INPUT.left);
      expect(canonicalHash(core(st))).toBe(hash);
      expect(blockDropIdle(st)).toBe(true);
      stepBlockDrop(st, at(resume));
      expect(st.paused).toBe(false);
      expect(drainBlockDrop(st)).toContainEqual({ type: 'cue', cue: 'game.resume' });
    }
  });

  it('plays to an end: one result when the pond fills, the freeze, the card, then play again', () => {
    const st = started(3, 100_000);
    const ev = fill(st);
    expect(st.phase).toBe('over');
    expect(st.overAt).not.toBeNull();
    const results = ev.filter((e): e is GameResultEvent => e.type === 'result');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ outcome: 'complete', scores: [st.rules.score], stats: { lines: 0, level: 1, newBest: 0 } });
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.fill });
    const after = run(st, CARD_DELAY, INPUT.go);
    expect(after).toContainEqual({ type: 'cue', cue: CUE.over });
    expect(st.phase).toBe('over');
    run(st, RETRY_DELAY);
    while (!blockDropIdle(st)) run(st, 1);
    stepBlockDrop(st, at(INPUT.go));
    expect(st.phase).toBe('play');
    expect(st.run).toBe(1);
    expect(st.rules.score).toBe(0);
    expect(st.best).toBe(100_000);
  });

  it('restart mid-run reports the run as abandoned and deals a new pond', () => {
    const st = started(3);
    run(st, 30, INPUT.sink);
    stepBlockDrop(st, at(INPUT.restart));
    const ev = drainBlockDrop(st);
    expect(ev.find((e) => e.type === 'result')).toMatchObject({ outcome: 'abandoned' });
    expect(st.phase).toBe('ready');
    expect(st.run).toBe(1);
    expect(blockDropXp(ev.find((e) => e.type === 'result') as GameResultEvent)).toBe(0);
  });

  it('calls a new best once, only over a real record', () => {
    const st = started(1, 30);
    const ev: GameEvent[] = [];
    for (let i = 0; i < 6 && st.phase === 'play'; i++) {
      ev.push(...run(st, 1, INPUT.drop));
      ev.push(...run(st, 2));
    }
    const bests = ev.filter((e) => e.type === 'best');
    expect(bests).toHaveLength(1);
    expect(bests[0]).toMatchObject({ player: 0, previous: 30 });
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.best });
    expect(st.banner?.text).toBe('NEW BEST!');
  });

  it('clears rows with bubbles, a popup, cues, stats and an achievement for four at once', () => {
    const st = started(2);
    const r = st.rules;
    for (let y = POND_H - 4; y < POND_H; y++) for (let x = 0; x < POND_W; x++) r.board[y * POND_W + x] = x === 4 ? 0 : 2;
    r.piece = { kind: 0, rot: 1, x: 2, y: 2 };
    const ev = run(st, 1, INPUT.drop);
    expect(st.rules.lines).toBe(4);
    expect(st.bubbles.length).toBeGreaterThan(0);
    expect(st.popups.map((p) => p.text)).toContain('TIDAL!');
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.tidal, pitch: 12 });
    expect(ev).toContainEqual({ type: 'stat', key: 'lines', delta: 4 });
    expect(ev).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.tidal });
    expect(ev).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.clearWater });
    expect(ev.some((e) => e.type === 'score')).toBe(true);
    run(st, CLEAR_FRAMES + 1);
    expect(st.rules.piece).not.toBeNull();
  });

  it('scores XP from lines, four-row clears, depth and a new best; a run without a cleared row was still played', () => {
    expect(blockDropXp({ type: 'result', outcome: 'complete', scores: [500], stats: { lines: 0 } })).toBe(1);
    expect(blockDropXp({ type: 'result', outcome: 'complete', scores: [12], stats: { lines: 0 } })).toBe(0);
    expect(blockDropXp({ type: 'result', outcome: 'abandoned', scores: [500], stats: { lines: 3 } })).toBe(0);
    expect(blockDropXp({ type: 'result', outcome: 'complete', scores: [500], stats: { lines: 10, tidal: 1, level: 2, newBest: 1 } })).toBe(20 + 6 + 3 + 10);
  });
});

describe('block-drop pointing (mouse)', () => {
  it('a press on the piece turns it', () => {
    const st = started(4);
    const r = st.rules;
    r.piece = spawnPiece(2);
    r.piece = { ...r.piece, y: 4 };
    const c = cellsOf(r.piece)[1]!;
    stepBlockDrop(st, at({ kind: 'aim', col: c.x, row: c.y }));
    expect(st.rules.piece!.rot).toBe(1);
  });

  it('a press above the landing spot steers the piece under it; at or below it, also drops it there', () => {
    const st = started(4);
    st.rules.piece = { ...spawnPiece(2), y: 1 };
    stepBlockDrop(st, at({ kind: 'aim', col: 1, row: 6 }));
    expect(pieceMiddle(st.rules)).toBe(1);
    expect(st.rules.lines).toBe(0);
    const dealt = st.rules.dealt;
    stepBlockDrop(st, at({ kind: 'aim', col: 9, row: POND_H - 1 }));
    expect(st.rules.dealt).toBe(dealt + 1);
    const settled = st.rules.board.map((v, i) => (v !== 0 ? i % POND_W : -1)).filter((x) => x >= 0);
    expect(Math.max(...settled)).toBeGreaterThanOrEqual(9);
  });

  it('a press above the pond steers without dropping', () => {
    const st = started(4);
    const dealt = st.rules.dealt;
    stepBlockDrop(st, at({ kind: 'aim', col: 0, row: -1 }));
    expect(st.rules.dealt).toBe(dealt);
    expect(Math.min(...cellsOf(st.rules.piece!).map((c) => c.x))).toBe(0);
  });

  it('maps clicks through the same layout the renderer draws with', () => {
    for (const [w, h] of [
      [80, 23],
      [120, 39],
      [200, 59],
      [44, 18],
    ] as const) {
      const lay = pondLayout(w, h, true);
      const cell = cellRect(lay, 7, 12);
      // At one half-row per cell a text row holds two pond rows: the lower one is aimed at.
      expect(pointAt(cell.x, cell.y, w, h), `${w}x${h}`).toEqual({ kind: 'aim', col: 7, row: lay.chHalf === 1 ? 13 : 12 });
      const panel = lay.panel!;
      expect(pointAt(panel.pocket!.x + 1, panel.pocket!.y + 1, w, h)).toEqual(INPUT.pocket);
      expect(pointAt(0, 0, w, h)).toEqual(INPUT.go);
    }
  });

  it('plays a whole run with the mouse alone, through input()', () => {
    const w = 80;
    const h = 23;
    const lay = pondLayout(w, h, true);
    const st = initBlockDrop(9, {});
    const press = (x: number, y: number): void => {
      const ev: InputEvent = { type: 'mouse', action: 'down', button: 'left', x, y, mods: 0, time: 0 } as InputEvent;
      const input = blockDropInput(ev, { actions: [ACTION_POINT], view: { width: w, height: h } });
      stepBlockDrop(st, input === null ? [] : at(input));
      drainBlockDrop(st);
    };
    // Start with a click anywhere, then click below each piece's landing spot in turn across the pond.
    press(0, 0);
    expect(st.phase).toBe('play');
    for (let i = 0; i < 400 && st.phase === 'play'; i++) {
      const bottom = cellRect(lay, (i * 5) % POND_W, POND_H - 1);
      press(bottom.x, bottom.y);
      stepBlockDrop(st, []);
      drainBlockDrop(st);
      for (let k = 0; k < CLEAR_FRAMES && st.rules.piece === null && st.phase === 'play'; k++) stepBlockDrop(st, []);
    }
    expect(st.phase).toBe('over');
    while (st.overFrames < RETRY_DELAY) stepBlockDrop(st, []);
    press(1, 1);
    expect(st.phase).toBe('play');
    expect(st.run).toBe(1);
  });
});

describe('block-drop keys', () => {
  const resolve = (actions: string[]): BlockDropInput | null => blockDropInput({ type: 'key', key: 'x', mods: 0, action: 'press', time: 0 } as InputEvent, { actions, view: { width: 80, height: 23 } });

  it('maps every action to its input', () => {
    expect(resolve([ACTION_LEFT])).toEqual(INPUT.left);
    expect(resolve([ACTION_RIGHT])).toEqual(INPUT.right);
    expect(resolve([ACTION_TURN])).toEqual(INPUT.turn);
    expect(resolve([ACTION_TURN_BACK])).toEqual(INPUT.turnBack);
    expect(resolve([ACTION_SINK])).toEqual(INPUT.sink);
    expect(resolve([ACTION_DROP])).toEqual(INPUT.drop);
    expect(resolve([ACTION_POCKET])).toEqual(INPUT.pocket);
    expect(resolve([ACTION_GO])).toEqual(INPUT.go);
    expect(resolve([ACTION_WHEEL_TURN])).toEqual(INPUT.turn);
    expect(resolve([ACTION_WHEEL_SINK])).toEqual(INPUT.sink);
    expect(resolve([])).toBeNull();
  });

  it('binds every action, repeats steering and sinking, and describes each in help', () => {
    const bound = new Set(BLOCK_DROP_KEYMAP.bindings.map((b) => b.action));
    for (const a of BLOCK_DROP_KEYMAP.actions) {
      expect(bound.has(a.id), a.id).toBe(true);
      expect(a.description, a.id).toBeTruthy();
    }
    const repeats = BLOCK_DROP_KEYMAP.actions.filter((a) => a.repeat === true).map((a) => a.id);
    expect(repeats.sort()).toEqual([ACTION_LEFT, ACTION_RIGHT, ACTION_SINK].sort());
  });

  it('accepts only well-formed inputs from replays and saves', () => {
    for (const v of Object.values(INPUT)) expect(isBlockDropInput(v)).toBe(true);
    expect(isBlockDropInput({ kind: 'aim', col: 3, row: -1 })).toBe(true);
    expect(isBlockDropInput({ kind: 'aim', col: POND_W, row: 0 })).toBe(false);
    expect(isBlockDropInput({ kind: 'shift', dx: 2 })).toBe(false);
    expect(isBlockDropInput({ kind: 'warp' })).toBe(false);
    expect(isBlockDropInput(null)).toBe(false);
  });
});

describe('block-drop saves', () => {
  it('saves only a run in play', () => {
    const st = initBlockDrop(1, {});
    expect(serializeBlockDrop(st)).toBeNull();
    stepBlockDrop(st, at(INPUT.go));
    expect(serializeBlockDrop(st)).not.toBeNull();
    fill(st);
    expect(serializeBlockDrop(st)).toBeNull();
  });

  it('restores to the identical state and plays on identically (also mid-clear, through JSON)', () => {
    const script = (frame: number): readonly SeatInput<BlockDropInput>[] | undefined => {
      const k = frame % 37;
      return k === 0 ? at(INPUT.drop) : k === 9 ? at(INPUT.left) : k === 17 ? at(INPUT.turn) : k === 25 ? at(INPUT.pocket) : undefined;
    };
    const base = runSimulation({ game: blockDrop, seed: 11, steps: 4000, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'hard' }] } }).state;
    expect(base.rules.lines).toBeGreaterThan(0);
    for (const extra of [0, 1, 5]) {
      const a = structuredClone(base);
      // Step into an evaporation when asked, so the save holds a clear in progress.
      for (let i = 0; i < extra * 40 && a.rules.clearing.length === 0; i++) {
        stepBlockDrop(a, at(blockDropBot(a, 0, 'hard', createRng(1)) ?? INPUT.sink));
        drainBlockDrop(a);
      }
      while (a.bubbles.length > 0 || a.popups.length > 0 || a.banner !== null || a.glint !== null || a.wake !== null) {
        if (a.phase !== 'play') break;
        stepBlockDrop(a, []);
        drainBlockDrop(a);
      }
      if (a.phase !== 'play') continue;
      const saved = JSON.parse(JSON.stringify(serializeBlockDrop(a))) as JsonValue;
      const b = deserializeBlockDrop(saved);
      expect(canonicalHash(core(b))).toBe(canonicalHash(core(a)));
      for (let f = 0; f < 1500; f++) {
        const inputs = script(f) ?? [];
        stepBlockDrop(a, inputs);
        stepBlockDrop(b, inputs);
        drainBlockDrop(a);
        drainBlockDrop(b);
      }
      expect(canonicalHash(core(b))).toBe(canonicalHash(core(a)));
    }
  });

  it('rejects malformed saves', () => {
    const st = started(1);
    const good = serializeBlockDrop(st) as { [k: string]: JsonValue };
    const bad = (patch: (o: Record<string, unknown>) => void): void => {
      const copy = JSON.parse(JSON.stringify(good)) as Record<string, unknown>;
      patch(copy);
      expect(() => deserializeBlockDrop(copy as JsonValue)).toThrow(/save/);
    };
    bad((o) => (o['seed'] = -1));
    bad((o) => ((o['rules'] as Record<string, unknown>)['board'] = [1, 2, 3]));
    bad((o) => ((o['rules'] as Record<string, unknown>)['piece'] = [9, 0, 0, 0]));
    bad((o) => ((o['rules'] as Record<string, unknown>)['queue'] = [0, 1]));
    bad((o) => ((o['rules'] as Record<string, unknown>)['clearing'] = [3]));
    bad((o) => (o['awarded'] = ['made-up']));
    bad((o) => (o['deal'] = [1, 2, 3]));
    bad((o) => {
      const rules = o['rules'] as Record<string, unknown>;
      const board = rules['board'] as number[];
      const piece = rules['piece'] as number[];
      const cells = cellsOf({ kind: piece[0]!, rot: piece[1]!, x: piece[2]!, y: piece[3]! });
      const c = cells.find((p) => p.y >= 0)!;
      board[c.y * POND_W + c.x] = 1;
    });
    expect(() => deserializeBlockDrop('nope')).toThrow(/save/);
  });
});

describe('block-drop determinism and golden replays', () => {
  it('the same seed and inputs give the same hashes, step by step', () => {
    for (const level of ['easy', 'normal', 'hard'] as const) {
      expect(checkDeterminism({ game: blockDrop, seed: 77, steps: 3000, opts: { seats: [{ kind: 'bot', name: 'Bot', level }] } }).ok).toBe(true);
    }
  });

  it('replays every pinned golden run to its hashes', () => {
    expect(BLOCK_DROP_GOLDEN.length).toBeGreaterThanOrEqual(4);
    expect(checkGolden()).toEqual([]);
  });

  it('the dropper golden run ends and restarts (it covers the end of a run)', () => {
    const r = runSimulation({
      game: blockDrop,
      seed: 0xd0,
      steps: 3600,
      opts: { seats: [{ kind: 'local', name: 'Dropper' }] },
      inputs: (frame) => (frame % 10 === 0 ? at(INPUT.drop) : undefined),
    });
    expect(r.state.run).toBeGreaterThanOrEqual(2);
    expect(r.events.filter((e) => e.event.type === 'result').length).toBe(r.state.run);
  });

  it('uses no wall clock or Math.random in the simulation', async () => {
    const { readFileSync } = await import('node:fs');
    for (const f of ['rules.ts', 'module-state.ts', 'module-keymap.ts', 'module-save.ts', 'bot.ts', 'demo.ts']) {
      const src = readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');
      expect(src, f).not.toMatch(/Math\.random|Date\.now|new Date|performance\.now/);
    }
  });
});

describe('block-drop bot', () => {
  it('plans only placements that fit, best first, and never touches the state', () => {
    const st = started(5);
    const before = canonicalHash(st);
    const plans = placements(st.rules);
    expect(plans.length).toBeGreaterThan(10);
    for (let i = 1; i < plans.length; i++) expect(plans[i]!.score).toBeLessThanOrEqual(plans[i - 1]!.score);
    blockDropBot(st, 0, 'normal', createRng(1));
    expect(canonicalHash(st)).toBe(before);
  });

  it('takes the four-row slot when it is there', () => {
    const st = started(6);
    const r = st.rules;
    for (let y = POND_H - 4; y < POND_H; y++) for (let x = 0; x < POND_W; x++) r.board[y * POND_W + x] = x === 10 ? 0 : 3;
    r.piece = spawnPiece(0);
    for (let i = 0; i < 200 && st.rules.lines === 0; i++) {
      const input = blockDropBot(st, 0, 'hard', createRng(1));
      stepBlockDrop(st, input === null ? [] : at(input));
    }
    expect(st.rules.lines).toBe(4);
  });

  it('a hard bot clears many lines and keeps the pond low', () => {
    const r = runSimulation({ game: blockDrop, seed: 21, steps: 60 * 60, opts: { seats: [{ kind: 'bot', name: 'Bot', level: 'hard' }] } });
    expect(r.state.rules.lines).toBeGreaterThan(40);
    expect(r.state.run).toBe(0);
    const top = r.state.rules.board.findIndex((v) => v !== 0);
    expect(top < 0 || Math.floor(top / POND_W) > POND_H / 3).toBe(true);
  });
});
