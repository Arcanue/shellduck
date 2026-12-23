import { describe, expect, it } from 'vitest';
import { createRng } from '../../engine/contracts/index.js';
import {
  CHAIN_POINTS,
  CLEAN_POINTS,
  CLEAR_FRAMES,
  CLEAR_POINTS,
  FALL_FRAMES,
  KIND_COUNT,
  LINES_PER_LEVEL,
  LOCK_FRAMES,
  MAX_LOCK_RESETS,
  POND_H,
  POND_W,
  QUEUE_LEN,
  cellsOf,
  clearPoints,
  collides,
  drawKind,
  fallFrames,
  hardDrop,
  landingY,
  newPond,
  shape,
  shift,
  softDrop,
  spawnPiece,
  tick,
  turn,
  usePocket,
  type PondRules,
  type RuleEvent,
} from './rules.js';

const rng = (seed = 1) => createRng(seed);

/** A pond with rows filled from the bottom (`#` filled, `.` open), the piece set as given. */
function pond(rows: readonly string[], piece: PondRules['piece'], seed = 1): PondRules {
  const r = newPond(rng(seed));
  r.board = Array.from({ length: POND_W * POND_H }, () => 0);
  rows.forEach((line, i) => {
    const y = POND_H - rows.length + i;
    [...line].forEach((ch, x) => {
      if (ch === '#') r.board[y * POND_W + x] = 3;
    });
  });
  r.piece = piece;
  return r;
}

const FULL_BUT = (gap: number): string => [...'############'].map((c, i) => (i === gap ? '.' : c)).join('');

describe('block-drop rules: our own pond and numbers', () => {
  it('is a 12×18 pond, not the 10×20 well', () => {
    expect(POND_W).toBe(12);
    expect(POND_H).toBe(18);
    expect(newPond(rng()).board).toHaveLength(12 * 18);
  });

  it('pays 40·n·(n+1) per clear times the level, and its own speed table', () => {
    expect(CLEAR_POINTS).toEqual([0, 80, 240, 480, 800]);
    for (let n = 1; n <= 4; n++) expect(clearPoints(n, 3)).toBe(40 * n * (n + 1) * 3);
    expect(fallFrames(1)).toBe(50);
    expect(fallFrames(100)).toBe(FALL_FRAMES[FALL_FRAMES.length - 1]);
    for (let i = 1; i < FALL_FRAMES.length; i++) expect(FALL_FRAMES[i]).toBeLessThan(FALL_FRAMES[i - 1]!);
    expect(LINES_PER_LEVEL).toBe(8);
  });

  it('has seven four-cell shapes whose turns come back after four quarter turns', () => {
    for (let k = 0; k < KIND_COUNT; k++) {
      expect(shape(k, 0)).toHaveLength(4);
      expect(shape(k, 4)).toEqual(shape(k, 0));
      expect(shape(k, -1)).toEqual(shape(k, 3));
    }
  });

  it('spawns every kind centred in the top row, inside the pond', () => {
    for (let k = 0; k < KIND_COUNT; k++) {
      const cells = cellsOf(spawnPiece(k));
      expect(Math.min(...cells.map((c) => c.y))).toBe(0);
      const mid = (Math.min(...cells.map((c) => c.x)) + Math.max(...cells.map((c) => c.x))) / 2;
      expect(Math.abs(mid - (POND_W - 1) / 2)).toBeLessThanOrEqual(1);
    }
  });
});

describe('block-drop randomiser (drought weights)', () => {
  it('is deterministic per seed and different across seeds', () => {
    const run = (seed: number): number[] => {
      const since = Array.from({ length: KIND_COUNT }, () => 3);
      const r = rng(seed);
      return Array.from({ length: 50 }, () => drawKind(since, r));
    };
    expect(run(5)).toEqual(run(5));
    expect(run(5)).not.toEqual(run(6));
  });

  it('deals every kind, never lets one go missing for long, and rarely repeats', () => {
    const since = Array.from({ length: KIND_COUNT }, () => 3);
    const r = rng(42);
    const seq = Array.from({ length: 7000 }, () => drawKind(since, r));
    const counts = Array.from({ length: KIND_COUNT }, (_, k) => seq.filter((v) => v === k).length);
    for (const c of counts) expect(c).toBeGreaterThan(800);
    let longest = 0;
    const last = Array.from({ length: KIND_COUNT }, () => -1);
    let repeats = 0;
    seq.forEach((k, i) => {
      longest = Math.max(longest, i - last[k]!);
      last[k] = i;
      if (i > 0 && seq[i - 1] === k) repeats++;
    });
    expect(longest).toBeLessThan(30);
    // A uniform draw repeats one time in seven; the weights make it much rarer.
    expect(repeats / seq.length).toBeLessThan(0.05);
  });

  it('keeps a queue of three ahead', () => {
    const r = newPond(rng(3));
    expect(r.queue).toHaveLength(QUEUE_LEN);
    expect(r.dealt).toBe(1);
  });
});

describe('block-drop moves', () => {
  it('shifts until a wall and reports the columns moved', () => {
    const r = pond([], spawnPiece(2));
    const out: RuleEvent[] = [];
    expect(shift(r, -20, out)).toBeLessThan(0);
    expect(Math.min(...cellsOf(r.piece!).map((c) => c.x))).toBe(0);
    expect(shift(r, -1, out)).toBe(0);
  });

  it('turns with our own nudges off a wall, and never into sediment', () => {
    // The long piece upright against the right wall turns flat by moving left.
    const r = pond([], { kind: 0, rot: 1, x: POND_W - 3, y: 4 });
    expect(Math.max(...cellsOf(r.piece!).map((c) => c.x))).toBe(POND_W - 1);
    const out: RuleEvent[] = [];
    expect(turn(r, 1, out)).toBe(true);
    expect(collides(r.board, r.piece!)).toBe(false);
    expect(out).toContainEqual({ type: 'rotate', nudged: true });
    // Boxed in: no nudge fits.
    const tight = pond(['#.##########', '#.##########', '#.##########', '#.##########'], { kind: 0, rot: 1, x: -1, y: POND_H - 4 });
    expect(collides(tight.board, tight.piece!)).toBe(false);
    expect(turn(tight, 1, [])).toBe(false);
  });

  it('the square does not turn', () => {
    const r = pond([], spawnPiece(1));
    expect(turn(r, 1, [])).toBe(false);
  });

  it('sinks a row for a point and drops for two a row', () => {
    const r = pond([], spawnPiece(2));
    expect(softDrop(r, [])).toBe(true);
    expect(r.score).toBe(1);
    const y = r.piece!.y;
    const land = landingY(r.board, r.piece!);
    const out: RuleEvent[] = [];
    hardDrop(r, rng(), out);
    expect(r.score).toBe(1 + 2 * (land - y));
    expect(out.map((e) => e.type)).toEqual(['drop', 'lock', 'spawn']);
  });

  it('falls one row every fallFrames(level) frames and settles after the lock wait', () => {
    const r = pond([], spawnPiece(2));
    const y0 = r.piece!.y;
    for (let i = 0; i < fallFrames(1); i++) tick(r, rng(), []);
    expect(r.piece!.y).toBe(y0 + 1);
    r.piece = { ...r.piece!, y: landingY(r.board, r.piece!) };
    const out: RuleEvent[] = [];
    for (let i = 0; i < LOCK_FRAMES - 1; i++) tick(r, rng(), out);
    expect(out.some((e) => e.type === 'lock')).toBe(false);
    tick(r, rng(), out);
    expect(out.some((e) => e.type === 'lock')).toBe(true);
  });

  it('moving a resting piece restarts the lock wait only so often', () => {
    const r = pond([], spawnPiece(2));
    r.piece = { ...r.piece!, x: 4, y: landingY(r.board, r.piece!) };
    let locked = false;
    for (let i = 0; i < MAX_LOCK_RESETS + 2 && !locked; i++) {
      const out: RuleEvent[] = [];
      for (let f = 0; f < LOCK_FRAMES - 2; f++) tick(r, rng(), out);
      shift(r, i % 2 === 0 ? 1 : -1, out);
      locked = out.some((e) => e.type === 'lock');
    }
    const out: RuleEvent[] = [];
    for (let f = 0; f < LOCK_FRAMES; f++) tick(r, rng(), out);
    expect(locked || out.some((e) => e.type === 'lock')).toBe(true);
  });

  it('the pocket keeps a piece once per piece', () => {
    const r = pond([], spawnPiece(2));
    const next = r.queue[0];
    expect(usePocket(r, rng(), [])).toBe(true);
    expect(r.pocket).toBe(2);
    expect(r.piece!.kind).toBe(next);
    expect(usePocket(r, rng(), [])).toBe(false);
    hardDrop(r, rng(), []);
    const kind = r.piece!.kind;
    expect(usePocket(r, rng(), [])).toBe(true);
    expect(r.piece!.kind).toBe(2);
    expect(r.pocket).toBe(kind);
  });
});

describe('block-drop clears and scoring', () => {
  it('clears full rows after they evaporate, scoring by rows and level', () => {
    const r = pond([FULL_BUT(5), FULL_BUT(5)], { kind: 0, rot: 1, x: 3, y: 2 });
    r.level = 2;
    const out: RuleEvent[] = [];
    hardDrop(r, rng(), out);
    const clear = out.find((e) => e.type === 'clear');
    expect(clear).toMatchObject({ rows: [POND_H - 2, POND_H - 1], chain: 0, clean: false });
    expect(r.piece).toBeNull();
    expect(r.clearing).toHaveLength(2);
    for (let i = 0; i < CLEAR_FRAMES - 1; i++) tick(r, rng(), []);
    expect(r.piece).toBeNull();
    tick(r, rng(), []);
    expect(r.piece).not.toBeNull();
    expect(r.lines).toBe(2);
    // The upright long piece's top two cells sank into the cleared rows.
    expect(r.board.filter((v) => v !== 0)).toHaveLength(2);
    expect(clear?.type === 'clear' && clear.points).toBe(CLEAR_POINTS[2]! * 2);
  });

  it('pays a chain bonus on consecutive clears and a clear-water bonus for an empty pond', () => {
    const r = pond([FULL_BUT(0)], { kind: 0, rot: 1, x: -2, y: 2 });
    const out: RuleEvent[] = [];
    hardDrop(r, rng(), out);
    for (let i = 0; i < CLEAR_FRAMES; i++) tick(r, rng(), out);
    expect(out.find((e) => e.type === 'clear')).toMatchObject({ chain: 0, clean: false });
    // Three of the long piece's cells are left in column 0; fill rows around them for a second clear.
    for (let y = POND_H - 4; y < POND_H; y++) for (let x = 0; x < POND_W; x++) r.board[y * POND_W + x] = x === 5 ? 0 : 4;
    r.piece = { kind: 0, rot: 1, x: 3, y: 2 };
    const before = r.score;
    const out2: RuleEvent[] = [];
    hardDrop(r, rng(), out2);
    const clear = out2.find((e) => e.type === 'clear');
    expect(clear).toMatchObject({ chain: 1, clean: true });
    expect(clear?.type === 'clear' && clear.points).toBe(clearPoints(4, 1) + CHAIN_POINTS * 1 + CLEAN_POINTS);
    expect(r.score).toBeGreaterThan(before);
  });

  it('gets deeper every 8 lines', () => {
    const r = pond([FULL_BUT(5), FULL_BUT(5), FULL_BUT(5), FULL_BUT(5)], { kind: 0, rot: 1, x: 3, y: 2 });
    r.lines = 6;
    const out: RuleEvent[] = [];
    hardDrop(r, rng(), out);
    expect(r.level).toBe(2);
    expect(out).toContainEqual({ type: 'level', level: 2 });
  });

  it('ends the run when a piece cannot come in, or settles above the surface', () => {
    // Settling partly above the surface.
    const rows = Array.from({ length: POND_H - 1 }, () => '.###########');
    const r = pond(rows, { kind: 1, rot: 0, x: 5, y: -1 });
    const out: RuleEvent[] = [];
    hardDrop(r, rng(), out);
    expect(r.over).toBe(true);
    expect(out.some((e) => e.type === 'over')).toBe(true);
    expect(canMove(r)).toBe(false);
    // A piece that cannot come in at all.
    const full = pond(Array.from({ length: POND_H }, () => '.###########'), spawnPiece(2));
    const out2: RuleEvent[] = [];
    usePocket(full, rng(), out2);
    expect(full.over).toBe(true);
    expect(out2.some((e) => e.type === 'over')).toBe(true);
  });
});

function canMove(r: PondRules): boolean {
  const out: RuleEvent[] = [];
  return shift(r, 1, out) !== 0 || turn(r, 1, out) || softDrop(r, out);
}
