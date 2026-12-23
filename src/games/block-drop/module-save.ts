/**
 * Continue-shelf saves for Block Drop (contracts/game.ts `serialize`/`deserialize`, `meta.saveVersion`).
 *
 * Only a run in play is worth saving; the ready screen and the game-over card restart for free, so
 * `serialize` returns null there. The save keeps the whole rules state (pond, piece, queue, the
 * randomiser's memory, pocket, timers, an evaporation in progress), both RNG streams and the run's
 * counters, and drops the juice (bubbles, popups, banner, glint, wake), which lasts about a second.
 * A resumed run comes back unpaused: the host holds it (the engine session opens its pause menu for a
 * real-time game continued from a save), so the player gets one pause screen, the host's.
 *
 * Saves come from disk, so `deserialize` checks every field and throws on anything malformed: it
 * never builds a state that `step` could choke on.
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { ACHIEVEMENT, initBlockDrop, type BlockDropGame } from './module-state.js';
import { CLEAR_FRAMES, KIND_COUNT, LOCK_FRAMES, MAX_LOCK_RESETS, POND_H, POND_W, QUEUE_LEN, collides, fullRows, type Piece, type PondRules } from './rules.js';

type Json = { readonly [key: string]: JsonValue };

/** `GameModule.serialize`: a save of a run in play, or null when there is nothing worth resuming. */
export function serializeBlockDrop(state: BlockDropGame): JsonValue | null {
  if (state.phase !== 'play' || state.rules.over) return null;
  const r = state.rules;
  return {
    seed: state.seed,
    run: state.run,
    best: state.best,
    newBest: state.newBest,
    bestCalled: state.bestCalled,
    tidals: state.tidals,
    bestChain: state.bestChain,
    awarded: [...state.awarded],
    frames: state.frames,
    playFrames: state.playFrames,
    deal: [...state.deal],
    fx: [...state.fx],
    rules: {
      board: [...r.board],
      piece: r.piece === null ? null : [r.piece.kind, r.piece.rot, r.piece.x, r.piece.y],
      queue: [...r.queue],
      since: [...r.since],
      pocket: r.pocket,
      pocketUsed: r.pocketUsed,
      score: r.score,
      lines: r.lines,
      level: r.level,
      chain: r.chain,
      fallAcc: r.fallAcc,
      lockFrames: r.lockFrames,
      lockResets: r.lockResets,
      lowestY: r.lowestY,
      clearing: [...r.clearing],
      clearAge: r.clearAge,
      dealt: r.dealt,
    },
  };
}

/** `GameModule.deserialize`: the saved run (unpaused; the host pauses it). Throws on a malformed save. */
export function deserializeBlockDrop(data: JsonValue): BlockDropGame {
  const o = obj(data, 'save');
  const st = initBlockDrop(int(o, 'seed', 0, 0xffffffff), { mode: 'solo' });
  const ro = obj(o['rules'], 'rules');
  const board = ints(ro['board'], 'rules.board', POND_W * POND_H, POND_W * POND_H, 0, KIND_COUNT);
  const clearing = ints(ro['clearing'], 'rules.clearing', 0, 4, 0, POND_H - 1);
  const piece = pieceOf(ro['piece']);
  if (piece === null && clearing.length === 0) throw new Error('save: no piece and no clear in progress');
  if (piece !== null && collides(board, piece)) throw new Error('save: piece overlaps the pond');
  const full = fullRows(board);
  if (full.length !== clearing.length || full.some((y, i) => y !== clearing[i])) throw new Error('save: bad rules.clearing');
  const rules: PondRules = {
    board,
    piece,
    queue: ints(ro['queue'], 'rules.queue', QUEUE_LEN, QUEUE_LEN, 0, KIND_COUNT - 1),
    since: ints(ro['since'], 'rules.since', KIND_COUNT, KIND_COUNT, 0, 99),
    pocket: int(ro, 'pocket', -1, KIND_COUNT - 1),
    pocketUsed: bool(ro, 'pocketUsed'),
    score: int(ro, 'score', 0),
    lines: int(ro, 'lines', 0, 1_000_000),
    level: int(ro, 'level', 1, 10_000),
    chain: int(ro, 'chain', -1, 1_000_000),
    fallAcc: int(ro, 'fallAcc', 0, 60),
    lockFrames: int(ro, 'lockFrames', 0, LOCK_FRAMES),
    lockResets: int(ro, 'lockResets', 0, MAX_LOCK_RESETS),
    lowestY: int(ro, 'lowestY', -2, POND_H),
    clearing,
    clearAge: int(ro, 'clearAge', 0, CLEAR_FRAMES),
    dealt: int(ro, 'dealt', 1),
    over: false,
  };
  const awardedData = o['awarded'];
  const known = new Set<string>(Object.values(ACHIEVEMENT));
  if (!Array.isArray(awardedData) || !awardedData.every((a) => typeof a === 'string' && known.has(a))) throw new Error('save: bad awarded');
  st.run = int(o, 'run', 0);
  st.best = int(o, 'best', 0);
  st.newBest = bool(o, 'newBest');
  st.bestCalled = bool(o, 'bestCalled');
  st.tidals = int(o, 'tidals', 0);
  st.bestChain = int(o, 'bestChain', 0);
  st.awarded = [...(awardedData as string[])];
  st.frames = int(o, 'frames', 0);
  st.playFrames = int(o, 'playFrames', 0);
  st.deal.set(rngState(o['deal'], 'deal'));
  st.fx.set(rngState(o['fx'], 'fx'));
  st.rules = rules;
  st.phase = 'play';
  st.paused = false;
  st.musicOn = false;
  return st;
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

function bool(o: Json, key: string): boolean {
  const v = o[key];
  if (typeof v !== 'boolean') throw new Error(`save: bad ${key}`);
  return v;
}

function ints(v: JsonValue | undefined, what: string, minLen: number, maxLen: number, min: number, max: number): number[] {
  if (!Array.isArray(v) || v.length < minLen || v.length > maxLen) throw new Error(`save: bad ${what}`);
  return (v as readonly JsonValue[]).map((n) => {
    if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) throw new Error(`save: bad ${what}`);
    return n;
  });
}

function pieceOf(v: JsonValue | undefined): Piece | null {
  if (v === null) return null;
  const [kind, rot, x, y] = ints(v, 'rules.piece', 4, 4, -4, POND_W + 4);
  if (kind! < 0 || kind! >= KIND_COUNT || rot! < 0 || rot! > 3 || y! > POND_H) throw new Error('save: bad rules.piece');
  return { kind: kind!, rot: rot!, x: x!, y: y! };
}

function rngState(v: JsonValue | undefined, what: string): Uint32Array {
  if (!Array.isArray(v) || v.length !== 4 || !v.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 0xffffffff)) throw new Error(`save: bad ${what}`);
  return Uint32Array.from(v as number[]);
}
