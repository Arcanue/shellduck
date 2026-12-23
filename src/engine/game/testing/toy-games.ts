/**
 * Tiny games for the host's tests: a real-time walker (held keys, sample, bots, cues, music, results,
 * saves), a turn-based game that goes idle, and a rollback-ready duel (codec, snapshot/restore).
 */

import type { GameEvent, GameMeta, GameModule, Keymap, OptionValue } from '../../contracts/index.js';
import { createRng, defineGame, parseChord, seedRng } from '../../contracts/index.js';

// ─── Walker: real-time ───────────────────────────────────────────────────────────────────────────

export interface WalkerState {
  x: number;
  jumps: number;
  ticks: number;
  width: number;
  endAt: number;
  readonly rng: Uint32Array;
  /** `frame:player:input` for every input applied, in order. */
  log: string[];
  events: GameEvent[];
}

export type WalkerInput = 'left' | 'right' | 'jump';

export const WALKER_META: GameMeta = Object.freeze({
  id: 'walker',
  title: 'Walker',
  tagline: 'Walk left and right.',
  kind: 'arcade' as const,
  pacing: 'realtime' as const,
  players: { min: 1, max: 2 },
  modes: ['solo', 'vs-ai'] as const,
  net: 'local' as const,
  simHz: 30,
  minTier: 'B' as const,
  needsReleaseEvents: false,
  minCols: 20,
  minRows: 6,
  simAbi: 'walker/1',
  saveVersion: 1,
  icon: { g0: 'W' },
});

export const WALKER_KEYMAP: Keymap = {
  context: 'game:walker',
  actions: [
    { id: 'walker.left', label: 'Left', group: 'nav' },
    { id: 'walker.right', label: 'Right', group: 'nav' },
    { id: 'walker.jump', label: 'Jump', group: 'primary' },
  ],
  bindings: [
    { action: 'walker.left', chords: [parseChord('code:a'), parseChord('left')] },
    { action: 'walker.right', chords: [parseChord('code:d'), parseChord('right')] },
    { action: 'walker.jump', chords: [parseChord('space')] },
  ],
};

const num = (v: OptionValue | undefined, d: number): number => (typeof v === 'number' ? v : d);

export const walker = defineGame<WalkerState, WalkerInput>({
  meta: WALKER_META,
  keymap: WALKER_KEYMAP,
  init: (seed, opts) => ({
    x: 0,
    jumps: 0,
    ticks: 0,
    width: opts.viewport.width,
    endAt: num(opts.options['endAt'], 0),
    rng: seedRng(seed),
    log: [],
    events: [],
  }),
  step(state, inputs, frame) {
    if (frame === 0) state.events.push({ type: 'music', track: 'bgm.arcade' });
    for (const { player, input } of inputs) {
      state.log.push(`${frame}:${player}:${input}`);
      if (input === 'left') state.x--;
      else if (input === 'right') state.x++;
      else {
        state.jumps++;
        state.events.push({ type: 'cue', cue: 'sfx.jump', pitch: state.jumps });
      }
    }
    // Cosmetic randomness from the state's own RNG, so it replays.
    createRng(state.rng).u32();
    state.ticks++;
    if (state.ticks % 30 === 0) state.events.push({ type: 'stat', key: 'seconds', delta: 1 });
    if (state.endAt > 0 && state.ticks === state.endAt) state.events.push({ type: 'result', outcome: 'complete', scores: [state.jumps * 10] });
  },
  render(state, view, ctx) {
    view.clear({ bg: ctx.theme.surface.base });
    view.text(0, 0, `x=${state.x} t=${state.ticks} f=${ctx.frame} a=${ctx.alpha.toFixed(2)}`, { fg: ctx.theme.text.primary });
    view.text(0, 1, `${ctx.mode} p${ctx.player} ${view.width}x${view.height}`);
    view.set(Math.max(0, Math.min(view.width - 1, state.x + 5)), 2, '@', { fg: ctx.theme.players[0] });
  },
  input: (_ev, ctx) => (ctx.actions.includes('walker.jump') ? 'jump' : null),
  sample(ctx) {
    if (ctx.isHeld('walker.left')) return 'left';
    if (ctx.isHeld('walker.right')) return 'right';
    return null;
  },
  bot: (_state, _player, _level, rng) => (rng.chance(0.5) ? 'left' : 'right'),
  onViewport(state, size) {
    state.width = size.width;
    state.log.push(`viewport:${size.width}x${size.height}`);
  },
  serialize: (state) => ({ x: state.x, jumps: state.jumps, ticks: state.ticks }),
  deserialize(data) {
    const d = data as { x: number; jumps: number; ticks: number };
    return { x: d.x, jumps: d.jumps, ticks: d.ticks, width: 80, endAt: 0, rng: seedRng(0), log: [], events: [] };
  },
  demo: { kind: 'bot', seeds: [1, 2, 3], fps: 10, loopMs: 2000 },
  events: {
    drain(state) {
      const out = state.events;
      state.events = [];
      return out;
    },
    cues: ['sfx.jump'],
  },
});

// ─── Turn game: idles between moves ──────────────────────────────────────────────────────────────

export interface TurnState {
  moves: number[];
  /** Animation frames left after a move; the game is idle at 0. */
  anim: number;
  steps: number;
}

export const turnGame = defineGame<TurnState, number>({
  meta: {
    ...WALKER_META,
    id: 'turn',
    title: 'Turn',
    tagline: 'Press a digit.',
    kind: 'board',
    pacing: 'turn-based',
    simHz: 10,
    minCols: 10,
    minRows: 3,
    minTier: 'D',
    simAbi: 'turn/1',
  },
  init: () => ({ moves: [], anim: 0, steps: 0 }),
  step(state, inputs) {
    state.steps++;
    for (const { input } of inputs) {
      state.moves.push(input);
      state.anim = 3;
    }
    if (inputs.length === 0 && state.anim > 0) state.anim--;
  },
  idle: (state) => state.anim === 0,
  render(state, view) {
    view.clear();
    view.text(0, 0, `moves ${state.moves.join(',')} anim ${state.anim}`);
  },
  input: (ev) => (ev.type === 'key' && ev.action === 'press' && /^[0-9]$/.test(ev.key) ? Number(ev.key) : null),
  bot: () => 1,
  demo: { kind: 'static' },
});

// ─── Duel: rollback-ready ────────────────────────────────────────────────────────────────────────

export interface DuelState {
  readonly pos: Int32Array;
  readonly hp: Uint8Array;
  readonly rng: Uint32Array;
  /** Pending hit events: the player who was hit. Part of the state, so snapshots carry them. */
  hits: number[];
}

/** Bit mask: 1 left, 2 right, 4 punch. */
export type DuelInput = number;

const DUEL_META: GameMeta = {
  id: 'duel',
  title: 'Duel',
  tagline: 'Two dots punch.',
  kind: 'action',
  pacing: 'realtime',
  players: { min: 2, max: 2 },
  modes: ['vs-ai', 'lan'],
  net: 'rollback',
  simHz: 60,
  minTier: 'A',
  needsReleaseEvents: false,
  minCols: 30,
  minRows: 5,
  simAbi: 'duel/1',
  saveVersion: 1,
};

const DUEL_SNAPSHOT_BYTES = 8 + 2 + 16 + 1;

function duelStep(state: DuelState, inputs: readonly { readonly player: number; readonly input: number }[], wobble: number): void {
  const rng = createRng(state.rng);
  for (const { player, input } of inputs) {
    if (input & 1) state.pos[player]! -= 1;
    if (input & 2) state.pos[player]! += 1;
    if (input & 4 && Math.abs(state.pos[0]! - state.pos[1]!) < 3) {
      const other = 1 - player;
      if (state.hp[other]! > 0) state.hp[other]! -= 1;
      state.pos[other]! += (rng.int(3) - 1) * 2 + wobble;
      state.hits.push(other);
    }
  }
}

function makeDuel(leak: () => number): GameModule<DuelState, DuelInput> {
  return defineGame<DuelState, DuelInput>({
    meta: DUEL_META,
    init: (seed) => ({ pos: Int32Array.from([-4, 4]), hp: Uint8Array.from([9, 9]), rng: seedRng(seed), hits: [] }),
    step: (state, inputs) => duelStep(state, inputs, leak()),
    render(state, view) {
      view.clear();
      view.text(0, 0, `${state.pos[0]} ${state.pos[1]} hp ${state.hp[0]}/${state.hp[1]}`);
    },
    input: () => null,
    sample(ctx) {
      return (ctx.isHeld('duel.left') ? 1 : 0) | (ctx.isHeld('duel.right') ? 2 : 0) | (ctx.pressed('duel.punch') ? 4 : 0);
    },
    bot: (_s, _p, _l, rng) => rng.int(8),
    codec: {
      size: 1,
      neutral: 0,
      encode(input, out, offset) {
        out.setUint8(offset, input & 7);
        return 1;
      },
      decode(src, offset) {
        const v = src.getUint8(offset);
        if (v > 7) throw new RangeError(`bad duel input ${v}`);
        return { input: v, size: 1 };
      },
    },
    snapshot(state) {
      const bytes = new Uint8Array(DUEL_SNAPSHOT_BYTES + state.hits.length);
      const dv = new DataView(bytes.buffer);
      dv.setInt32(0, state.pos[0]!, true);
      dv.setInt32(4, state.pos[1]!, true);
      bytes[8] = state.hp[0]!;
      bytes[9] = state.hp[1]!;
      for (let i = 0; i < 4; i++) dv.setUint32(10 + i * 4, state.rng[i]!, true);
      bytes[26] = state.hits.length;
      state.hits.forEach((h, i) => (bytes[27 + i] = h));
      return bytes;
    },
    restore(bytes) {
      if (bytes.length < DUEL_SNAPSHOT_BYTES) throw new RangeError('duel snapshot too short');
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const count = bytes[26]!;
      if (bytes.length !== DUEL_SNAPSHOT_BYTES + count) throw new RangeError('duel snapshot length mismatch');
      const hits = [...bytes.subarray(27)];
      if (hits.some((h) => h > 1) || bytes[8]! > 9 || bytes[9]! > 9) throw new RangeError('duel snapshot out of range');
      const rng = new Uint32Array(4);
      for (let i = 0; i < 4; i++) rng[i] = dv.getUint32(10 + i * 4, true);
      return { pos: Int32Array.from([dv.getInt32(0, true), dv.getInt32(4, true)]), hp: Uint8Array.from([bytes[8]!, bytes[9]!]), rng, hits };
    },
    demo: { kind: 'bot', seeds: [7] },
    events: {
      drain(state) {
        const out: GameEvent[] = state.hits.map((p) => ({ type: 'cue', cue: 'sfx.hit', pan: p === 0 ? -1 : 1 }));
        state.hits = [];
        return out;
      },
    },
  });
}

/** A correct rollback game. */
export const duel = makeDuel(() => 0);

/**
 * The same game with a module-level counter leaking into `step`: exactly the bug the determinism
 * harness exists to catch (replays and resimulation diverge).
 */
export function leakyDuel(): GameModule<DuelState, DuelInput> {
  let counter = 0;
  return makeDuel(() => (counter++ % 3 === 0 ? 1 : 0));
}
