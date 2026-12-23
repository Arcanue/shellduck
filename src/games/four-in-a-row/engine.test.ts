import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { GameEvent, InputEvent, SeatInput } from '../../engine/contracts/index.js';
import { blue, createRng, green, red, validateGame } from '../../engine/contracts/index.js';
import { baseXpFor } from '../../engine/game/events.js';
import { canonicalHash, checkDeterminism } from '../../engine/game/sim.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { SLICE, clearSearchMemo, fiarBot, searchProgress } from './bot.js';
import { fourInARow } from './engine.js';
import { FIAR_GOLDEN, checkGolden } from './golden.js';
import { COLS } from './logic.js';
import { FIAR_META, FIAR_SAVE_VERSION } from './meta.js';
import { FIAR_KEYMAP, isFiarInput } from './module-keymap.js';
import { deserializeFiar, serializeFiar } from './module-save.js';
import { CUE, FIAR_XP, MAX_THINK, NEXT_DELAY, drainFiar, fiarIdle, fiarXp, initFiar, stepFiar, type FiarGame, type FiarInput } from './module-state.js';
import { ART, DISC } from './palette.js';
import { colX, fiarLayout } from './surface-layout.js';

const by = (player: number, input: FiarInput): SeatInput<FiarInput>[] => [{ player, input }];

/** Drops `cols` alternately from the side to move, draining events. */
function play(st: FiarGame, cols: readonly number[]): GameEvent[] {
  const out: GameEvent[] = [];
  for (const c of cols) {
    stepFiar(st, by(st.turn, { kind: 'drop', col: c }));
    out.push(...drainFiar(st));
  }
  return out;
}

/** A full board with no line of four (found by search; cream opens). */
export const DRAW_GAME: readonly number[] = Object.freeze([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 4, 3, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 5, 5, 5, 5, 5, 5, 6, 6, 6, 6, 6, 6]);

describe('four-in-a-row module', () => {
  it('passes the contract checks and keeps its id', () => {
    expect(validateGame(fourInARow)).toEqual([]);
    expect(fourInARow.meta).toBe(FIAR_META);
    expect(fourInARow.meta.id).toBe('four-in-a-row');
    expect(fourInARow.meta.pacing).toBe('turn-based');
    expect(fourInARow.meta.needsReleaseEvents).toBe(false);
    expect(fourInARow.meta.saveVersion).toBe(FIAR_SAVE_VERSION);
    for (const cue of fourInARow.events?.cues ?? []) expect(fourInARow.events?.cueFallbacks?.[cue], cue).toBeDefined();
  });

  it('drops discs to the lowest free row, only for the seat to move', () => {
    const st = initFiar(1, {});
    stepFiar(st, by(1, { kind: 'drop', col: 3 }));
    expect(st.board.every((v) => v === 0)).toBe(true);
    stepFiar(st, by(0, { kind: 'drop', col: 3 }));
    expect(st.board[5 * COLS + 3]).toBe(1);
    expect(st.turn).toBe(1);
    stepFiar(st, by(1, { kind: 'drop', col: 3 }));
    expect(st.board[4 * COLS + 3]).toBe(2);
    stepFiar(st, by(0, { kind: 'drop', col: 7 }));
    stepFiar(st, by(0, { kind: 'drop', col: -1 }));
    stepFiar(st, by(5, { kind: 'drop', col: 2 }));
    expect(st.moves).toBe(2);
  });

  it('bumps on a full column and keeps the turn', () => {
    const st = initFiar(1, {});
    play(st, [2, 2, 2, 2, 2, 2]);
    expect(st.turn).toBe(0);
    stepFiar(st, by(0, { kind: 'drop', col: 2 }));
    expect(drainFiar(st)).toContainEqual({ type: 'cue', cue: CUE.bump, volume: 0.6 });
    expect(st.turn).toBe(0);
    expect(st.moves).toBe(6);
  });

  it('ends a round on four in a row (across, down, both slants) with one result naming the winning seat', () => {
    const across = initFiar(1, {});
    const ev = play(across, [0, 0, 1, 1, 2, 2, 3]);
    expect(across.phase).toBe('over');
    expect(across.winner).toBe(0);
    expect(across.line).toEqual([35, 36, 37, 38]);
    expect(across.tally).toEqual([1, 0, 0]);
    expect(ev.filter((e) => e.type === 'result')).toEqual([{ type: 'result', outcome: 'win', winner: 0, scores: [1, 0], stats: { round: 1, moves: 7 } }]);
    expect(ev).toContainEqual({ type: 'cue', cue: CUE.line });
    expect(ev).toContainEqual({ type: 'score', player: 0, score: 1 });
    // No moves after the end.
    stepFiar(across, by(1, { kind: 'drop', col: 5 }));
    expect(across.moves).toBe(7);

    const down = initFiar(1, {});
    play(down, [0, 1, 0, 1, 0, 1, 6, 1]);
    expect(down.winner).toBe(1);
    expect(down.line).toEqual([15, 22, 29, 36]);

    const rising = initFiar(1, {});
    play(rising, [0, 1, 1, 2, 2, 3, 2, 3, 3, 6, 3]);
    expect(rising.winner).toBe(0);
    expect([...rising.line!].sort((a, b) => a - b)).toEqual([17, 23, 29, 35]);

    const falling = initFiar(1, {});
    play(falling, [6, 5, 5, 4, 4, 3, 4, 3, 3, 0, 3]);
    expect(falling.winner).toBe(0);
    expect([...falling.line!].sort((a, b) => a - b)).toEqual([17, 25, 33, 41]);
  });

  it('calls a full board without a line a draw', () => {
    const st = initFiar(1, {});
    const ev = play(st, DRAW_GAME);
    expect(st.phase).toBe('over');
    expect(st.winner).toBe(-1);
    expect(st.moves).toBe(42);
    expect(ev.filter((e) => e.type === 'result')).toEqual([{ type: 'result', outcome: 'draw', scores: [0, 0], stats: { round: 1, moves: 42 } }]);
    expect(ev).toContainEqual({ type: 'achievement', id: 'full-board' });
    expect(st.tally).toEqual([0, 0, 1]);
  });

  it('reports a new personal best once, outside LAN only', () => {
    const st = initFiar(1, { mode: 'vs-ai', best: 0 });
    const ev = play(st, [0, 0, 1, 1, 2, 2, 3]);
    expect(ev).toContainEqual({ type: 'best', player: 0, score: 1, previous: 0 });
    const lan = initFiar(1, { mode: 'lan', best: 0 });
    expect(play(lan, [0, 0, 1, 1, 2, 2, 3]).some((e) => e.type === 'best')).toBe(false);
    const none = initFiar(1, { mode: 'vs-ai' });
    expect(play(none, [0, 0, 1, 1, 2, 2, 3]).some((e) => e.type === 'best')).toBe(false);
  });

  it('gives base XP by how the round went for the local seat, and none for an abandoned round', () => {
    const won = { type: 'result', outcome: 'win', winner: 0, stats: { round: 1, moves: 7 } } as const;
    const lost = { type: 'result', outcome: 'win', winner: 1, stats: { round: 1, moves: 8 } } as const;
    const draw = { type: 'result', outcome: 'draw', stats: { round: 1, moves: 42 } } as const;
    expect(fourInARow.events?.xpFor).toBe(fiarXp);
    expect(baseXpFor(fourInARow, won, 0)).toBe(FIAR_XP.win);
    expect(baseXpFor(fourInARow, lost, 0)).toBe(FIAR_XP.loss);
    expect(baseXpFor(fourInARow, won, 1)).toBe(FIAR_XP.loss);
    expect(baseXpFor(fourInARow, draw, 0)).toBe(FIAR_XP.draw);
    expect(baseXpFor(fourInARow, { type: 'result', outcome: 'abandoned', stats: { round: 1, moves: 3 } }, 0)).toBe(0);
    expect(FIAR_XP.win).toBeGreaterThan(FIAR_XP.draw);
    expect(FIAR_XP.draw).toBeGreaterThan(FIAR_XP.loss);
  });

  it('starts the next round after a short pause, with the other seat opening', () => {
    const st = initFiar(1, {});
    play(st, [0, 0, 1, 1, 2, 2, 3]);
    stepFiar(st, by(0, { kind: 'next' }));
    expect(st.phase).toBe('over');
    while (st.overFrames < NEXT_DELAY) stepFiar(st, []);
    stepFiar(st, by(1, { kind: 'confirm' }));
    expect(st.phase).toBe('play');
    expect(st.round).toBe(1);
    expect(st.turn).toBe(1);
    expect(st.board.every((v) => v === 0)).toBe(true);
    expect(st.tally).toEqual([1, 0, 0]);
  });

  it('moves the cursor with wraparound, aims, and drops at it on confirm', () => {
    const st = initFiar(1, {});
    for (let i = 0; i < 4; i++) stepFiar(st, by(0, { kind: 'move', dir: 'right' }));
    expect(st.cursor[0]).toBe(0);
    stepFiar(st, by(0, { kind: 'move', dir: 'left' }));
    expect(st.cursor[0]).toBe(6);
    stepFiar(st, by(0, { kind: 'aim', col: 2 }));
    expect(st.cursor[0]).toBe(2);
    stepFiar(st, by(0, { kind: 'aim', col: 9 }));
    expect(st.cursor[0]).toBe(2);
    stepFiar(st, by(0, { kind: 'confirm' }));
    expect(st.board[5 * COLS + 2]).toBe(1);
  });

  it("idles on a person's turn once the disc has landed, never in attract mode", () => {
    const st = initFiar(1, {});
    expect(fiarIdle(st)).toBe(false);
    for (let i = 0; i <= MAX_THINK + 2; i++) stepFiar(st, []);
    expect(fiarIdle(st)).toBe(true);
    stepFiar(st, by(0, { kind: 'drop', col: 4 }));
    expect(fiarIdle(st)).toBe(false);
    expect(fiarIdle(initFiar(1, { mode: 'attract' }))).toBe(false);
  });

  it('is deterministic over many bot rounds (attract budgets) and a full-budget vs-ai round', () => {
    const seats = [
      { kind: 'bot' as const, name: 'A', level: 'normal' as const },
      { kind: 'bot' as const, name: 'B', level: 'hard' as const },
    ];
    expect(checkDeterminism({ game: fourInARow, seed: 5, steps: 60 * 30, opts: { seats, mode: 'attract' } })).toEqual({ ok: true });
    expect(checkDeterminism({ game: fourInARow, seed: 6, steps: 40 * 30, opts: { seats, mode: 'vs-ai' } })).toEqual({ ok: true });
  });

  it('replays the golden matches to their pinned hashes', () => {
    for (const run of FIAR_GOLDEN) expect(run.hashes.length).toBe(run.steps / 300);
    expect(checkGolden()).toEqual([]);
  });
});

describe('agent seats', () => {
  it('lists the legal columns best first, only on that seat’s turn, and finds the win', () => {
    const st = initFiar(1, {});
    play(st, [0, 6, 1, 6, 2]);
    expect(fourInARow.candidates!(st, 0)).toEqual([]);
    const block = fourInARow.candidates!(st, 1);
    expect(block.length).toBe(7);
    expect(block[0]).toMatchObject({ id: 'col-4', input: { kind: 'drop', col: 3 } });
    for (const c of block) {
      expect(Math.abs(c.score)).toBeLessThanOrEqual(1);
      expect(isFiarInput(c.input)).toBe(true);
    }
    stepFiar(st, by(1, { kind: 'drop', col: 5 }));
    const win = fourInARow.candidates!(st, 0);
    expect(win[0]).toMatchObject({ id: 'col-4', input: { kind: 'drop', col: 3 } });
    expect(win[0]!.score).toBeGreaterThan(0.95);
    // Same position, same scores.
    expect(fourInARow.candidates!(st, 0)).toEqual(win);
  });

  it('skips full columns and offers the next round once a round has ended', () => {
    const st = initFiar(1, {});
    play(st, [2, 2, 2, 2, 2, 2]);
    expect(fourInARow.candidates!(st, 0).map((c) => c.input)).not.toContainEqual({ kind: 'drop', col: 2 });
    const over = initFiar(1, {});
    play(over, [0, 0, 1, 1, 2, 2, 3]);
    expect(fourInARow.candidates!(over, 1)).toEqual([]);
    while (over.overFrames < NEXT_DELAY) stepFiar(over, []);
    expect(fourInARow.candidates!(over, 1)).toEqual([{ id: 'next', label: 'Start the next round', score: 0, input: { kind: 'next' } }]);
  });

  it('describes the position in text', () => {
    const st = initFiar(1, {});
    play(st, [3, 3, 4]);
    const text = fourInARow.publicState!(st, 1);
    expect(text).toContain('You play O (plum)');
    expect(text).toContain('1 2 3 4 5 6 7');
    expect(text).toContain('. . . O . . .');
    expect(text).toContain('. . . X X . .');
    expect(text).toContain('It is your turn (O).');
    expect(text).toContain('Rounds won: X 0, O 0, draws 0.');
  });
});

describe('input', () => {
  const feed = (ev: InputEvent, view = { width: 80, height: 23 }) => fourInARow.input(ev, { actions: fakeTracker([FIAR_KEYMAP]).feed(ev), view } as never);

  it('maps arrows, Enter, Down, digits and the keypad', () => {
    expect(feed(key('left'))).toEqual({ kind: 'move', dir: 'left' });
    expect(feed(key('l'))).toEqual({ kind: 'move', dir: 'right' });
    expect(feed(key('enter'))).toEqual({ kind: 'confirm' });
    expect(feed(key('space'))).toEqual({ kind: 'confirm' });
    expect(feed(key('down'))).toEqual({ kind: 'confirm' });
    expect(feed(key('1'))).toEqual({ kind: 'drop', col: 0 });
    expect(feed(key('7'))).toEqual({ kind: 'drop', col: 6 });
    expect(feed(key('8'))).toBeNull();
    expect(feed(key('kp4'))).toEqual({ kind: 'drop', col: 3 });
    expect(feed(key('q'))).toBeNull();
  });

  it('drops on a clicked column (cells, drop zone or stand), aims on motion, moves on the wheel', () => {
    const lay = fiarLayout(80, 23);
    const x = colX(lay, 5) + 1;
    expect(feed(mouse('down', x, lay.grid.y + 2))).toEqual({ kind: 'drop', col: 5 });
    expect(feed(mouse('down', x, lay.board.y))).toEqual({ kind: 'drop', col: 5 });
    expect(feed(mouse('down', x, lay.base))).toEqual({ kind: 'drop', col: 5 });
    expect(feed(mouse('down', 79, 0))).toEqual({ kind: 'next' });
    expect(feed({ type: 'mouse', action: 'move', button: 'none', x: colX(lay, 1), y: lay.grid.y, mods: 0, time: 0 } as InputEvent)).toEqual({ kind: 'aim', col: 1 });
    expect(feed({ type: 'mouse', action: 'wheel', button: 'none', wheel: 'down', notches: 1, x: 0, y: 0, mods: 0, time: 0 } as InputEvent)).toEqual({ kind: 'move', dir: 'right' });
    expect(feed({ type: 'mouse', action: 'wheel', button: 'none', wheel: 'up', notches: 1, x: 0, y: 0, mods: 0, time: 0 } as InputEvent)).toEqual({ kind: 'move', dir: 'left' });
  });

  it('validates untrusted inputs', () => {
    expect(isFiarInput({ kind: 'drop', col: 6 })).toBe(true);
    expect(isFiarInput({ kind: 'drop', col: 7 })).toBe(false);
    expect(isFiarInput({ kind: 'aim', col: 1.5 })).toBe(false);
    expect(isFiarInput({ kind: 'move', dir: 'up' })).toBe(false);
    expect(isFiarInput({ kind: 'next' })).toBe(true);
    expect(isFiarInput({ kind: 'wat' })).toBe(false);
  });

  it('has a help text entry for every action and binds only presses (no key releases needed)', () => {
    const ids = new Set(FIAR_KEYMAP.actions.map((a) => a.id));
    for (const b of FIAR_KEYMAP.bindings) {
      expect(ids.has(b.action), b.action).toBe(true);
      for (const chord of b.chords) if (chord.kind === 'mouse') expect(chord.action).toBe('down');
    }
    for (const a of FIAR_KEYMAP.actions) expect(a.description?.length ?? 0).toBeGreaterThan(5);
  });
});

describe('saves', () => {
  /** Everything but the music flag (restarts on Continue) and pending events. */
  const strip = (st: FiarGame) => ({ ...st, musicOn: false, events: [] });

  it('saves nothing before the first disc, then restores the identical match', () => {
    const st = initFiar(9, { mode: 'vs-ai', best: 2 });
    expect(serializeFiar(st)).toBeNull();
    play(st, [3, 3, 2]);
    for (let i = 0; i < 7; i++) stepFiar(st, []);
    const save = JSON.parse(JSON.stringify(serializeFiar(st)));
    expect(save.v).toBe(FIAR_SAVE_VERSION);
    const back = deserializeFiar(save);
    expect(canonicalHash(strip(back))).toBe(canonicalHash(strip(st)));
    // And they play on identically.
    for (const s of [st, back]) {
      stepFiar(s, by(1, { kind: 'drop', col: 4 }));
      drainFiar(s);
    }
    expect(canonicalHash(strip(back))).toBe(canonicalHash(strip(st)));

    const over = initFiar(9, {});
    play(over, [0, 0, 1, 1, 2, 2, 3]);
    const o = deserializeFiar(JSON.parse(JSON.stringify(serializeFiar(over))));
    expect(canonicalHash(strip(o))).toBe(canonicalHash(strip(over)));
    expect(o.phase).toBe('over');
    expect(o.winner).toBe(0);
  });

  it('catches a mid-think bot search up while the save loads, so no step after Continue searches more than a slice', () => {
    /** Steps the hard bot (seat 1) to its move, returning the step it moved on and the most nodes one step searched. */
    const runBot = (s: FiarGame): { step: number; col: number; most: number } => {
      const rng = createRng(5);
      let most = 0;
      for (let k = 0; k < 2 * MAX_THINK; k++) {
        const before = searchProgress(s, 1, 'hard');
        const input = fiarBot(s, 1, 'hard', rng);
        most = Math.max(most, searchProgress(s, 1, 'hard') - before);
        if (input !== null && input.kind === 'drop') return { step: s.turnFrames, col: input.col, most };
        stepFiar(s, []);
      }
      throw new Error('the bot never moved');
    };
    const st = initFiar(9, { mode: 'vs-ai' });
    play(st, [3, 2, 3]);
    for (let i = 0; i < 25; i++) stepFiar(st, []);
    expect(st.turn).toBe(1);
    const save = JSON.parse(JSON.stringify(serializeFiar(st)));
    clearSearchMemo();
    const back = fourInARow.deserialize!(save);
    // The load did the catch-up: the search stands where step 25 of the turn expects it.
    expect(searchProgress(back, 1, 'hard')).toBeGreaterThan(20 * SLICE);
    const restored = runBot(back);
    expect(restored.most).toBeLessThanOrEqual(SLICE);
    // And the move and its step are the ones the uninterrupted match makes, from a cold memo too.
    clearSearchMemo();
    const straight = runBot(st);
    expect({ step: restored.step, col: restored.col }).toEqual({ step: straight.step, col: straight.col });
    expect(canonicalHash(strip(back))).toBe(canonicalHash(strip(st)));
  });

  it('rejects impossible, malformed or other-version saves', () => {
    const st = initFiar(9, {});
    play(st, [3, 3]);
    const good = serializeFiar(st) as Record<string, unknown>;
    const board = (good['board'] as number[]).slice();
    const floating = board.slice();
    floating[0] = 1;
    floating[38] = 0;
    const extra = board.slice();
    extra[35] = 1;
    const bad = [
      null,
      [],
      { ...good, v: 2 },
      { ...good, board: floating },
      { ...good, board: extra },
      { ...good, turn: 1 },
      { ...good, phase: 'over' },
      { ...good, board: board.map((v, i) => (i === 35 ? 3 : v)) },
      { ...good, tally: [1, 2] },
      { ...good, cursor: [0, 7] },
      { ...good, lastCell: 0 },
    ];
    for (const b of bad) expect(() => deserializeFiar(b as never)).toThrow(/save/);
  });
});

describe('originality (risk R9)', () => {
  const here = dirname(fileURLToPath(import.meta.url));

  it('never names the trademarked classic, in code, help, tests or comments', () => {
    // Built from parts so this file does not match itself.
    const banned = new RegExp(['con', 'nect[\\s_-]*(four|4)'].join(''), 'i');
    for (const file of readdirSync(here)) {
      if (!/\.(ts|tsx)$/.test(file)) continue;
      expect(banned.test(readFileSync(join(here, file), 'utf8')), file).toBe(false);
    }
    const words = [FIAR_META.title, FIAR_META.tagline, FIAR_META.description ?? '', ...FIAR_KEYMAP.actions.map((a) => `${a.label} ${a.description}`)].join(' ');
    expect(banned.test(words)).toBe(false);
  });

  it('is not a blue board with yellow and red discs', () => {
    const hue = (c: number) => ({ r: red(c), g: green(c), b: blue(c) });
    const face = hue(ART.face);
    expect(face.b).toBeLessThan(face.g);
    for (const d of DISC) {
      const { r, g, b } = hue(d);
      const yellow = r > 180 && g > 150 && b < 90;
      const redDisc = r > 180 && g < 110 && b < 110;
      expect(yellow || redDisc).toBe(false);
    }
  });
});

describe('determinism hygiene', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  it('keeps clocks and Math.random out of the simulation, the search and the bot', () => {
    for (const file of ['module-state.ts', 'solver.ts', 'bot.ts', 'demo.ts', 'module-agent.ts', 'module-save.ts', 'module-keymap.ts']) {
      const src = readFileSync(join(here, file), 'utf8');
      expect(/Date\.now|Math\.random|performance\.now|setTimeout|new Date/.test(src), file).toBe(false);
    }
  });

  it('a bot rng draws nothing while it waits', () => {
    const rng = createRng(3);
    const copy = createRng(3);
    const st = initFiar(2, {});
    stepFiar(st, by(0, { kind: 'drop', col: 3 }));
    fourInARow.bot!(st, 1, 'easy', rng);
    expect(rng.next()).toBe(copy.next());
  });
});
