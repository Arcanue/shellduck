// Pond Push as a GameModule: the contract, the phases of a round, the keyboard and mouse inputs,
// pause, Continue-shelf saves that restore the identical state, events, XP, idling and the agent seat.
import { describe, expect, it } from 'vitest';
import type { InputEvent } from '../../engine/contracts/index.js';
import { FIXED_ONE, fixedFromInt, validateGame } from '../../engine/contracts/index.js';
import { canonicalHash, runSimulation } from '../../engine/game/sim.js';
import { TEST_THEME } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { pondPush } from './engine.js';
import { pondCandidates, pondPublicState } from './module-agent.js';
import { POND_KEYMAP, ACTION_LOCK, ACTION_NEXT_DUCK, ACTION_PAUSE, ACTION_PREV_DUCK, ACTION_RIGHT, ACTION_UP, DUCK_ACTIONS, pondInput } from './module-keymap.js';
import { deserializePond, serializePond } from './module-save.js';
import {
  CUES,
  CUE_KIT_FALLBACK,
  FLOE_R0,
  OVER_DELAY,
  REVEAL_FRAMES,
  SIM_HZ,
  drainPond,
  drawnOrder,
  duckIndex,
  initPond,
  moveFromDrag,
  pondIdle,
  pondXp,
  stepPond,
  type PondInput,
  type PondState,
} from './module-state.js';
import { duckShape, duckSprite } from './sprites.js';
import { cellToWorld, duckNumbers, footOf, lastDrawn, pausePanel, pondLayout, toPixel } from './surface-layout.js';
import { duckTags, facing } from './view-state.js';

const TWO = [
  { kind: 'local' as const, name: 'You' },
  { kind: 'bot' as const, name: 'Bot', level: 'normal' as const },
];

function game(seats = TWO, planSeconds = 10): PondState {
  return initPond(42, { mode: 'vs-ai', seats, options: { planSeconds } });
}

const go = (st: PondState, player: number, input: PondInput): void => stepPond(st, [{ player, input }]);

/** Steps until `pred` holds (or throws after `max` steps). */
function until(st: PondState, pred: (s: PondState) => boolean, max = 5000, inputs: (s: PondState) => { player: number; input: PondInput }[] = () => []): void {
  for (let i = 0; i < max; i++) {
    if (pred(st)) return;
    stepPond(st, inputs(st));
  }
  throw new Error(`condition not reached in ${max} steps (phase ${st.phase})`);
}

describe('pond push module', () => {
  it('passes the contract validation', () => {
    expect(validateGame(pondPush)).toEqual([]);
    expect(pondPush.meta.net).toBe('commit-reveal');
    expect(pondPush.meta.players).toEqual({ min: 2, max: 4 });
  });

  it('lists every cue it emits, each with a kit fallback', () => {
    for (const cue of CUES) expect(CUE_KIT_FALLBACK[cue as keyof typeof CUE_KIT_FALLBACK]).toBeDefined();
    const run = runSimulation({ game: pondPush, seed: 3, steps: 3000, opts: { seats: TWO.map((s) => ({ ...s, kind: 'bot' as const, level: 'hard' as const })), mode: 'attract' } });
    const cues = new Set(run.events.flatMap((e) => (e.event.type === 'cue' ? [e.event.cue] : [])));
    for (const cue of cues) expect(CUES).toContain(cue);
    expect(cues.has('pond-push/splash')).toBe(true);
    expect(cues.has('pond-push/crack')).toBe(true);
  });

  it('seats two to four players: four ducks each in a duel, three each in a crowd', () => {
    expect(game().ducks.length).toBe(8);
    const four = initPond(1, { mode: 'vs-ai', seats: [...TWO, ...TWO] });
    expect(four.players).toBe(4);
    expect(four.ducks.length).toBe(12);
    // Every duck starts on the floe, apart from the others.
    for (const d of four.ducks) expect(Math.hypot(d.x, d.y) / FIXED_ONE).toBeLessThan(FLOE_R0 / FIXED_ONE - 2);
  });
});

describe('pond push rounds', () => {
  it('plans, reveals once everyone has locked, slides, cracks the floe, and plans again', () => {
    const st = game();
    go(st, 0, { kind: 'aim', duck: 0, dir: 0, power: 5 });
    go(st, 0, { kind: 'lock' });
    expect(st.phase).toBe('plan');
    expect(st.revealed).toEqual([]);
    go(st, 1, { kind: 'plan', moves: [0, 1, 2, 3].map(() => ({ dir: 8, power: 3 })), lock: true });
    expect(st.phase).toBe('reveal');
    expect(st.revealed[0]![0]).toEqual({ dir: 0, power: 5 });
    until(st, (s) => s.phase === 'slide');
    expect(st.ducks[0]!.vx).toBeGreaterThan(0);
    const r0 = st.floe.r;
    until(st, (s) => s.phase === 'shrink');
    until(st, (s) => s.phase !== 'shrink');
    expect(st.floe.r).toBeLessThan(r0);
    if (st.phase === 'plan') {
      expect(st.round).toBe(1);
      expect(st.locked).toEqual(st.ducks.length > 0 ? [false, false] : []);
    }
  });

  it('reveals the drafts as they stand when the planning timer runs out', () => {
    const st = game(TWO, 5);
    go(st, 0, { kind: 'power', delta: 1 });
    until(st, (s) => s.phase !== 'plan', 5 * SIM_HZ + 2);
    expect(st.phase).toBe('reveal');
    expect(st.revealed[0]![0]!.power).toBe(1);
    expect(st.revealed[1]!.every((m) => m.power === 0)).toBe(true);
  });

  it('only lets a seat change its own draft, only while planning and before it locks', () => {
    const st = game();
    go(st, 0, { kind: 'lock' });
    const before = JSON.stringify(st.plans[0]);
    go(st, 0, { kind: 'power', delta: 1 });
    go(st, 0, { kind: 'aim', duck: 1, dir: 3, power: 4 });
    expect(JSON.stringify(st.plans[0])).toBe(before);
    go(st, 5, { kind: 'lock' });
    go(st, -1, { kind: 'lock' });
    expect(st.locked[1]).toBe(false);
    // Malformed plans are ignored.
    go(st, 1, { kind: 'plan', moves: [{ dir: 1, power: 1 }], lock: true });
    go(st, 1, { kind: 'plan', moves: [null, null, null, null] as never, lock: true });
    expect(st.locked[1]).toBe(false);
  });

  it('keyboard: Tab cycles ducks, arrows turn and set power (clamped 0–5), digits select', () => {
    const st = game();
    go(st, 0, { kind: 'cycle', delta: 1 });
    expect(st.cursor[0]).toBe(1);
    go(st, 0, { kind: 'cycle', delta: -1 });
    go(st, 0, { kind: 'cycle', delta: -1 });
    expect(st.cursor[0]).toBe(3);
    const dir = st.plans[0]![3]!.dir;
    go(st, 0, { kind: 'rotate', delta: 1 });
    expect(st.plans[0]![3]!.dir).toBe((dir + 1) % 16);
    for (let i = 0; i < 9; i++) go(st, 0, { kind: 'power', delta: 1 });
    expect(st.plans[0]![3]!.power).toBe(5);
    for (let i = 0; i < 9; i++) go(st, 0, { kind: 'power', delta: -1 });
    expect(st.plans[0]![3]!.power).toBe(0);
    go(st, 0, { kind: 'select', duck: 2 });
    expect(st.cursor[0]).toBe(2);
  });

  it('mouse: grabbing your duck and dragging aims it; a short drag means stay; rivals cannot be grabbed', () => {
    const st = game();
    const d = st.ducks[duckIndex(st, 0, 1)]!;
    go(st, 0, { kind: 'drag', stage: 'start', x: d.x + (FIXED_ONE >> 2), y: d.y });
    expect(st.drag[0]).toBe(1);
    expect(st.cursor[0]).toBe(1);
    go(st, 0, { kind: 'drag', stage: 'move', x: d.x + fixedFromInt(6), y: d.y });
    expect(st.plans[0]![1]).toEqual({ dir: 0, power: 4 });
    go(st, 0, { kind: 'drag', stage: 'end', x: d.x, y: d.y + fixedFromInt(3) });
    expect(st.plans[0]![1]).toEqual({ dir: 4, power: 2 });
    expect(st.drag[0]).toBe(-1);
    // Dragged out and pulled back onto the duck: stay.
    go(st, 0, { kind: 'drag', stage: 'start', x: d.x, y: d.y });
    go(st, 0, { kind: 'drag', stage: 'move', x: d.x + fixedFromInt(4), y: d.y });
    go(st, 0, { kind: 'drag', stage: 'end', x: d.x + 100, y: d.y });
    expect(st.plans[0]![1]!.power).toBe(0);
    const rival = st.ducks[duckIndex(st, 0 + 1, 0)]!;
    go(st, 0, { kind: 'drag', stage: 'start', x: rival.x, y: rival.y });
    expect(st.drag[0]).toBe(-1);
    expect(moveFromDrag(fixedFromInt(-60), 0)).toEqual({ dir: 8, power: 5 });
  });

  it('pause freezes the timer and the slide; previews and LAN matches cannot pause', () => {
    const st = game();
    for (let i = 0; i < 10; i++) stepPond(st, []);
    go(st, 0, { kind: 'pause' });
    const frozen = canonicalHash({ ...st, events: [] });
    for (let i = 0; i < 100; i++) stepPond(st, []);
    go(st, 0, { kind: 'power', delta: 1 });
    expect(canonicalHash({ ...st, events: [] })).toBe(frozen);
    expect(pondIdle(st)).toBe(true);
    go(st, 0, { kind: 'pause' });
    expect(st.paused).toBe(false);
    const lan = initPond(1, { mode: 'lan', seats: TWO });
    go(lan, 0, { kind: 'pause' });
    expect(lan.paused).toBe(false);
  });

  it('ends with a neutral result when one team is left, then Enter starts the next match', () => {
    const st = game();
    // Seat 0 sends every duck west off the floe at full power; seat 1 stays.
    go(st, 0, { kind: 'plan', moves: [0, 1, 2, 3].map(() => ({ dir: 8, power: 5 })), lock: true });
    const events: unknown[] = [];
    until(st, (s) => s.phase === 'over', 3000, (s) => (s.phase === 'plan' && !s.locked[1] ? [{ player: 1, input: { kind: 'lock' } }] : []));
    events.push(...drainPond(st));
    expect(st.winner).toBe(1);
    expect(st.wins).toEqual([0, 1]);
    go(st, 0, { kind: 'lock' });
    expect(st.phase).toBe('over'); // too soon
    until(st, (s) => s.phaseFrames >= OVER_DELAY);
    go(st, 0, { kind: 'lock' });
    expect(st.phase).toBe('plan');
    expect(st.match).toBe(1);
    expect(st.ducks.every((d) => d.alive)).toBe(true);
  });

  it('pays XP by outcome for the local seat, nothing for abandoned matches', () => {
    expect(pondXp({ type: 'result', outcome: 'win', winner: 0 }, 0)).toBe(18);
    expect(pondXp({ type: 'result', outcome: 'win', winner: 1 }, 0)).toBe(4);
    expect(pondXp({ type: 'result', outcome: 'draw' }, 0)).toBe(8);
    expect(pondXp({ type: 'result', outcome: 'abandoned' }, 0)).toBe(0);
  });

  it('drains events exactly once', () => {
    const st = game();
    stepPond(st, []);
    expect(drainPond(st).length).toBeGreaterThan(0);
    expect(drainPond(st)).toEqual([]);
  });
});

describe('pond push saves', () => {
  it('keeps a drag in progress across a save (a click restored mid-press still keeps the push)', () => {
    const st = game();
    go(st, 0, { kind: 'aim', duck: 1, dir: 6, power: 3 });
    const d = st.ducks[duckIndex(st, 0, 1)]!;
    go(st, 0, { kind: 'drag', stage: 'start', x: d.x + FIXED_ONE, y: d.y });
    drainPond(st);
    const back = deserializePond(JSON.parse(JSON.stringify(serializePond(st))));
    expect(canonicalHash(back)).toBe(canonicalHash(st));
    go(back, 0, { kind: 'drag', stage: 'end', x: d.x + FIXED_ONE, y: d.y });
    expect(back.plans[0]![1]).toEqual({ dir: 6, power: 3 });
    // A save from before the press point existed still loads; its held drag aims as it used to.
    const old = JSON.parse(JSON.stringify(serializePond(st))) as Record<string, unknown>;
    delete old['press'];
    delete old['aimed'];
    const legacy = deserializePond(old as never);
    expect(legacy.aimed).toEqual([true, false]);
    expect(() => deserializePond({ ...old, press: [0, 0, 0] } as never)).toThrow();
  });

  it('saves and restores the identical state in every phase, which then plays on identically', () => {
    const st = game();
    const seen = new Set<string>();
    const rivalPlan = { kind: 'plan' as const, moves: [0, 1, 2, 3].map((k) => ({ dir: 8 + k, power: 4 })), lock: true };
    for (let i = 0; i < 4000 && seen.size < 5; i++) {
      if (!seen.has(st.phase)) {
        seen.add(st.phase);
        drainPond(st);
        const back = deserializePond(JSON.parse(JSON.stringify(serializePond(st))));
        expect(canonicalHash(back)).toBe(canonicalHash(st));
        // Both continue the same way.
        const a = structuredClone(st);
        for (let k = 0; k < 120; k++) {
          stepPond(a, []);
          stepPond(back, []);
        }
        drainPond(a);
        drainPond(back);
        expect(canonicalHash(back)).toBe(canonicalHash(a));
      }
      const inputs = st.phase === 'plan' && st.phaseFrames === 3 ? [{ player: 0, input: { kind: 'plan' as const, moves: [0, 1, 2, 3].map(() => ({ dir: 0, power: 3 })), lock: true } }, { player: 1, input: rivalPlan }] : [];
      stepPond(st, inputs);
      if (st.phase === 'over' && st.phaseFrames > OVER_DELAY) go(st, 0, { kind: 'next' });
    }
    expect(seen.size).toBe(5);
  });

  it('never saves previews or LAN matches', () => {
    expect(serializePond(initPond(1, { mode: 'attract', seats: TWO }))).toBeNull();
    expect(serializePond(initPond(1, { mode: 'lan', seats: TWO }))).toBeNull();
  });

  it('throws on malformed saves', () => {
    const good = serializePond(game()) as Record<string, unknown>;
    const bad = (patch: Record<string, unknown>) => () => deserializePond({ ...good, ...patch } as never);
    expect(bad({ players: 9 })).toThrow();
    expect(bad({ phase: 'party' })).toThrow();
    expect(bad({ ducks: [] })).toThrow();
    expect(bad({ rng: [1, 2] })).toThrow();
    expect(bad({ cursor: [9, 0] })).toThrow();
    expect(bad({ plans: [[[0, 9], [0, 0], [0, 0], [0, 0]], [[0, 0], [0, 0], [0, 0], [0, 0]]] })).toThrow();
    expect(() => deserializePond(null)).toThrow();
    expect(() => deserializePond([1, 2] as never)).toThrow();
  });
});

describe('pond push inputs from events', () => {
  const ctx = (actions: string[], view = { width: 120, height: 40 }) => ({ actions, view });
  const key: InputEvent = { type: 'key', key: 'x', action: 'press', mods: 0 } as InputEvent;

  it('maps resolved actions to inputs', () => {
    expect(pondInput(key, ctx([ACTION_NEXT_DUCK]))).toEqual({ kind: 'cycle', delta: 1 });
    expect(pondInput(key, ctx([ACTION_NEXT_DUCK, ACTION_PREV_DUCK]))).toEqual({ kind: 'cycle', delta: -1 });
    expect(pondInput(key, ctx([ACTION_RIGHT]))).toEqual({ kind: 'rotate', delta: 1 });
    expect(pondInput(key, ctx([ACTION_UP]))).toEqual({ kind: 'power', delta: 1 });
    expect(pondInput(key, ctx([ACTION_LOCK]))).toEqual({ kind: 'lock' });
    expect(pondInput(key, ctx([ACTION_PAUSE]))).toEqual({ kind: 'pause' });
    expect(pondInput(key, ctx([DUCK_ACTIONS[2]!]))).toEqual({ kind: 'select', duck: 2 });
    expect(pondInput(key, ctx([]))).toBeNull();
  });

  it('repeats aim, power and duck keys while held (regression: Terminal.app ate quick repeated presses)', () => {
    const repeating = POND_KEYMAP.actions.filter((a) => a.repeat === true).map((a) => a.id);
    for (const id of [ACTION_NEXT_DUCK, ACTION_PREV_DUCK, ACTION_RIGHT, ACTION_UP]) expect(repeating).toContain(id);
    expect(repeating).not.toContain(ACTION_LOCK);
  });

  it('a plain click on your duck selects it and keeps the push already set (centre or edge, with or without a move event)', () => {
    const st = game();
    go(st, 0, { kind: 'aim', duck: 2, dir: 5, power: 4 });
    go(st, 0, { kind: 'select', duck: 0 });
    const d = st.ducks[duckIndex(st, 0, 2)]!;
    // On the centre: press and release on the same spot.
    go(st, 0, { kind: 'drag', stage: 'start', x: d.x, y: d.y });
    expect(st.cursor[0]).toBe(2);
    go(st, 0, { kind: 'drag', stage: 'end', x: d.x, y: d.y });
    expect(st.plans[0]![2]).toEqual({ dir: 5, power: 4 });
    expect(st.drag[0]).toBe(-1);
    // Near the edge of the grab circle (far enough from the centre to read as a power-1 aim), with a
    // move event on the same spot and a jitter smaller than the click slop.
    const ex = d.x + fixedFromInt(2);
    go(st, 0, { kind: 'drag', stage: 'start', x: ex, y: d.y });
    go(st, 0, { kind: 'drag', stage: 'move', x: ex, y: d.y });
    go(st, 0, { kind: 'drag', stage: 'end', x: ex + (FIXED_ONE >> 3), y: d.y });
    expect(st.plans[0]![2]).toEqual({ dir: 5, power: 4 });
    // A real drag from the same press still aims.
    go(st, 0, { kind: 'drag', stage: 'start', x: ex, y: d.y });
    go(st, 0, { kind: 'drag', stage: 'end', x: ex, y: d.y + fixedFromInt(6) });
    expect(st.plans[0]![2]).toEqual({ dir: 4, power: 4 });
  });

  /** The view's cells with a duck on them, and whose pixels they show (two rows: one duck or two). */
  const cellsOfDucks = (st: PondState, w: number, h: number): Map<string, Set<number>> => {
    const lay = pondLayout(w, h);
    const pixels = new Map<string, number>();
    for (const i of drawnOrder(st, duckIndex(st, 0, st.cursor[0]!))) {
      const d = st.ducks[i]!;
      if (!d.alive) continue;
      const p = toPixel(lay, d.x / FIXED_ONE, d.y / FIXED_ONE);
      const sprite = duckSprite(facing(st, i, 0), lay.scale);
      const left = Math.round(p.px - sprite.width / 2);
      const top = Math.round(p.py + footOf(lay)) - sprite.height + 1;
      sprite.rows.forEach((row, r) => {
        for (let q = 0; q < sprite.width; q++) if (row[q] !== '.') pixels.set(`${left + q},${top + r}`, i);
      });
    }
    const out = new Map<string, Set<number>>();
    for (const [at, i] of pixels) {
      const [x, y] = at.split(',').map(Number) as [number, number];
      const cell = `${x},${Math.floor(y / 2)}`;
      out.set(cell, (out.get(cell) ?? new Set()).add(i));
    }
    return out;
  };

  it('a press takes the duck that is drawn under the pointer: its head, its body, the front one of a row', () => {
    for (const players of [2, 3, 4]) {
      for (const [w, h] of [[157, 47], [97, 29], [77, 23], [57, 19]] as const) {
        for (let chosen = 0; chosen < (players === 2 ? 4 : 3); chosen++) {
          const st = initPond(3, { mode: 'vs-ai', seats: [...TWO, ...TWO].slice(0, players), options: { planSeconds: 30 } });
          go(st, 0, { kind: 'select', duck: chosen });
          const at = `${players} players ${w}x${h}, duck ${chosen + 1} chosen`;
          const taken = new Set<number>();
          let own = 0;
          let wrong = 0;
          for (const [cell, there] of cellsOfDucks(st, w, h)) {
            const [x, y] = cell.split(',').map(Number) as [number, number];
            const press = pondInput({ type: 'mouse', action: 'down', button: 'left', x, y } as InputEvent, ctx([], { width: w, height: h }));
            const next = structuredClone(st);
            stepPond(next, [{ player: 0, input: press! }]);
            if ([...there].some((i) => st.ducks[i]!.owner !== 0)) {
              expect(next.drag[0], `${at}, a rival at ${cell}`).toBe(-1);
              continue;
            }
            own++;
            if (there.has(next.drag[0]!)) taken.add(next.drag[0]!);
            else wrong++;
            expect(next.drag[0], `${at}, nothing taken at ${cell}`).not.toBe(-1);
          }
          // Every duck can be taken; only in the round corners of a duck does the one behind show and not answer.
          expect(taken.size, at).toBe(st.ducksPer);
          expect(wrong / own, at).toBeLessThan(0.15);
        }
      }
    }
  });

  it('a duck taken by its head aims the way the pointer goes, and its number on the screen selects it', () => {
    for (const [w, h] of [[157, 47], [77, 23], [57, 19]] as const) {
      const view = { width: w, height: h };
      const lay = pondLayout(w, h);
      const st = game();
      const mouse = (action: 'down' | 'drag' | 'up', x: number, y: number): void => {
        stepPond(st, [{ player: 0, input: pondInput({ type: 'mouse', action, button: 'left', x, y } as InputEvent, ctx([], view))! }]);
      };
      const far = st.ducks[duckIndex(st, 0, 3)]!;
      const p = toPixel(lay, far.x / FIXED_ONE, far.y / FIXED_ONE);
      const head = { x: Math.floor(p.px), y: Math.floor((Math.round(p.py + footOf(lay)) - duckShape(lay.scale).height + 2) / 2) };
      mouse('down', head.x, head.y);
      expect(st.drag[0], `${w}x${h}`).toBe(3);
      mouse('drag', head.x + Math.round(6 * lay.scale), head.y);
      mouse('up', head.x + Math.round(6 * lay.scale), head.y);
      expect(st.plans[0]![3], `${w}x${h}`).toEqual({ dir: 0, power: 4 });
      // The numbers in the controls, and those beside the ducks.
      const row = duckNumbers(lay)!;
      for (const k of [2, 0, 1, 3]) {
        mouse('down', row.x + 1 + 2 * k, row.y);
        expect(st.cursor[0], `${w}x${h} number ${k + 1}`).toBe(k);
        for (const tag of duckTags(st, lay, 0)) {
          const other = structuredClone(st);
          stepPond(other, [{ player: 0, input: pondInput({ type: 'mouse', action: 'down', button: 'left', x: tag.x + (tag.width >> 1), y: tag.y } as InputEvent, ctx([], view))! }]);
          expect(other.cursor[0], `${w}x${h} tag ${tag.k + 1}, ${k + 1} chosen`).toBe(tag.k);
        }
      }
    }
  });

  it('drawn in characters, a press takes the number under the pointer', () => {
    const st = game();
    for (const [w, h] of [[157, 47], [77, 23], [57, 19]] as const) {
      const s = createSurface({ size: { width: w, height: h }, caps: { glyphTier: 0, pixelModes: ['cell'], colorDepth: 'mono' }, measure: defaultMeasure });
      pondPush.render(st, s, { alpha: 0, frame: 0, player: 0, mode: 'vs-ai', timeMs: 0, theme: TEST_THEME, reducedMotion: false, quitKey: 'menu' });
      const lay = pondLayout(w, h);
      try {
        for (let k = 0; k < 4; k++) {
          const d = st.ducks[k]!;
          const p = toPixel(lay, d.x / FIXED_ONE, d.y / FIXED_ONE);
          const cell = { x: Math.floor(p.px), y: Math.floor(p.py / 2) };
          expect(s.cellAt(cell.x, cell.y)!.glyph).toBe(String(k + 1));
          stepPond(st, [{ player: 0, input: pondInput({ type: 'mouse', action: 'down', button: 'left', ...cell } as InputEvent, ctx([], { width: w, height: h }))! }]);
          expect(st.cursor[0], `${w}x${h}`).toBe(k);
        }
      } finally {
        lastDrawn.figures = true;
      }
    }
  });

  it('a click on the pause card goes on; one beside it does not', () => {
    const st = game();
    const view = { width: 77, height: 23 };
    const r = pausePanel(pondLayout(view.width, view.height));
    const click = (x: number, y: number): void => stepPond(st, [{ player: 0, input: pondInput({ type: 'mouse', action: 'down', button: 'left', x, y } as InputEvent, ctx([], view))! }]);
    go(st, 0, { kind: 'pause' });
    click(r.x - 3, r.y + 1);
    expect(st.paused).toBe(true);
    click(r.x + 3, r.y + 1);
    expect(st.paused).toBe(false);
    // The same place while playing is only the ice.
    click(r.x + 3, r.y + 1);
    expect(st.paused).toBe(false);
  });

  it('a click through the real input mapping keeps the push (mouse down and up on one cell)', () => {
    const view = { width: 120, height: 40 };
    const lay = pondLayout(view.width, view.height);
    const st = game();
    go(st, 0, { kind: 'aim', duck: 0, dir: 3, power: 5 });
    const d = st.ducks[0]!;
    const p = toPixel(lay, d.x / FIXED_ONE, d.y / FIXED_ONE);
    const cell = { x: Math.floor(p.px), y: Math.floor(p.py / 2) };
    for (const action of ['down', 'up'] as const) {
      const ev = pondInput({ type: 'mouse', action, button: 'left', x: cell.x, y: cell.y } as InputEvent, ctx([], view));
      if (ev !== null) stepPond(st, [{ player: 0, input: ev }]);
    }
    expect(st.plans[0]![0]).toEqual({ dir: 3, power: 5 });
    expect(st.drag[0]).toBe(-1);
  });

  it('turns a drag on the view into floe units with the renderer layout, and the button into lock', () => {
    const view = { width: 120, height: 40 };
    const lay = pondLayout(view.width, view.height);
    const st = game();
    const d = st.ducks[0]!;
    const p = toPixel(lay, d.x / FIXED_ONE, d.y / FIXED_ONE);
    const cell = { x: Math.floor(p.px), y: Math.floor(p.py / 2) };
    const down = pondInput({ type: 'mouse', action: 'down', button: 'left', x: cell.x, y: cell.y } as InputEvent, ctx([], view));
    expect(down?.kind).toBe('drag');
    stepPond(st, [{ player: 0, input: down! }]);
    expect(st.drag[0]).toBe(0);
    const w = cellToWorld(lay, cell.x, cell.y);
    expect(Math.abs(w.x - d.x / FIXED_ONE)).toBeLessThan(1);
    const button = pondInput({ type: 'mouse', action: 'down', button: 'left', x: lay.lock.x + 1, y: lay.lock.y + 1 } as InputEvent, ctx([], view));
    expect(button).toEqual({ kind: 'lock', by: 'click' });
    stepPond(st, [{ player: 0, input: button! }]);
    expect(st.locked[0]).toBe(true);
  });
});

describe('pond push agent seat', () => {
  it('offers a handful of distinct, scored plans that lock in, plus standing still', () => {
    const st = game();
    const c = pondCandidates(st, 1);
    expect(c.length).toBeGreaterThanOrEqual(3);
    expect(c.length).toBeLessThanOrEqual(6);
    expect(new Set(c.map((x) => x.id)).size).toBe(c.length);
    expect(c.some((x) => x.label.startsWith('Hold still'))).toBe(true);
    for (const x of c) {
      expect(x.input.kind).toBe('plan');
      expect(x.score).toBeGreaterThanOrEqual(-1);
      expect(x.score).toBeLessThanOrEqual(1);
    }
    stepPond(st, [{ player: 1, input: c[0]!.input }]);
    expect(st.locked[1]).toBe(true);
    expect(pondCandidates(st, 1)).toEqual([]);
  });

  it('describes the floe, the ducks and its own draft as text', () => {
    const st = game();
    go(st, 0, { kind: 'aim', duck: 0, dir: 14, power: 3 });
    const text = pondPublicState(st, 0);
    expect(text).toContain('you are seat 1');
    expect(text).toContain('duck 1 NE power 3');
    expect(text).toContain('[planning]');
  });

  it('keeps reveal timing honest: everyone locked reveals at once, then the reveal lasts its frames', () => {
    const st = game();
    go(st, 0, { kind: 'lock' });
    go(st, 1, { kind: 'lock' });
    expect(st.phase).toBe('reveal');
    for (let i = 0; i < REVEAL_FRAMES - 1; i++) stepPond(st, []);
    expect(st.phase).toBe('reveal');
    stepPond(st, []);
    expect(st.phase).toBe('slide');
  });
});
