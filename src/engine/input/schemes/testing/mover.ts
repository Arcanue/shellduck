/**
 * Mover: the control schemes' test game (not in the catalog). A duck-yellow `@` in a small fixed arena,
 * moved by `ctx.controls` under whichever scheme is active, with the scheme, position and help printed
 * on top so a pty test can read what happened. `mover-play.ts` runs it on a real pty.
 *
 * Testing fixture only: it imports the schemes' help text directly, which a catalog game could not
 * (games see contracts only; the host draws the help there).
 */

import { defineGame, parseChord, type ControlFrame, type GameModule, type Keymap } from '../../../contracts/index.js';
import { SCHEME_NAMES, schemeHelp } from '../choose.js';

/** Arena size in cells (fixed, so positions are the same at every window size). */
export const ARENA = Object.freeze({ width: 40, height: 10 });

type Facing = ControlFrame['facing'];
const VEC: Readonly<Record<Facing, readonly [number, number]>> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
const LEFT_OF: Readonly<Record<Facing, Facing>> = { up: 'left', left: 'down', down: 'right', right: 'up' };
const RIGHT_OF: Readonly<Record<Facing, Facing>> = { up: 'right', right: 'down', down: 'left', left: 'up' };

export interface MoverState {
  x: number;
  y: number;
  heading: Facing;
  /** Cruise: sub-cell progress in quarter cells. */
  progress: number;
  lastSteer: number;
  target: { x: number; y: number } | undefined;
  /** Cells moved so far. */
  moved: number;
  /** Undefined until the first step (the controls runtime is made then). */
  scheme: ControlFrame['scheme'] | undefined;
  inferred: boolean;
}

/** The step input: the parts of the control frame the mover uses. */
export type MoverInput = Pick<ControlFrame, 'scheme' | 'inferred' | 'moveX' | 'moveY' | 'facing' | 'advance' | 'speed' | 'steer' | 'target'>;

export const MOVER_KEYMAP: Keymap = {
  context: 'game:controls-mover',
  actions: [
    { id: 'mover.up', label: 'Up', group: 'nav', repeat: true, hint: false },
    { id: 'mover.down', label: 'Down', group: 'nav', repeat: true, hint: false },
    { id: 'mover.left', label: 'Left', group: 'nav', repeat: true, hint: false },
    { id: 'mover.right', label: 'Move', group: 'nav', repeat: true, chip: { ascii: 'WASD', unicode: '←↑↓→' }, priority: 1 },
    { id: 'mover.stop', label: 'Stop', group: 'primary' },
    { id: 'mover.cycle', label: 'Controls', group: 'context' },
    { id: 'game.quit', label: 'Quit', group: 'back' },
  ],
  bindings: [
    { action: 'mover.up', chords: [parseChord('up'), parseChord('code:w')] },
    { action: 'mover.down', chords: [parseChord('down'), parseChord('code:s')] },
    { action: 'mover.left', chords: [parseChord('left'), parseChord('code:a')] },
    { action: 'mover.right', chords: [parseChord('right'), parseChord('code:d')] },
    { action: 'mover.stop', chords: [parseChord('space')] },
    { action: 'mover.cycle', chords: [parseChord('c')] },
    { action: 'game.quit', chords: [parseChord('q')] },
  ],
};

/** First arena row inside the box (status line, two help lines, the box's top edge). */
const TOP = 4;

/** Splits `text` at spaces into at most `rows` lines of `width` cells (the last one cut). */
function wrap(text: string, width: number, rows: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line !== '' && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line === '' ? word : `${line} ${word}`;
  }
  lines.push(line);
  return lines.slice(0, rows);
}

const clampX = (v: number): number => Math.max(0, Math.min(ARENA.width - 1, v));
const clampY = (v: number): number => Math.max(0, Math.min(ARENA.height - 1, v));

export const mover: GameModule<MoverState, MoverInput> = defineGame<MoverState, MoverInput>({
  meta: {
    id: 'controls-mover',
    title: 'Mover',
    tagline: 'Control schemes test.',
    kind: 'arcade',
    pacing: 'realtime',
    players: { min: 1, max: 1 },
    modes: ['solo'],
    net: 'local',
    simHz: 20,
    minTier: 'B',
    needsReleaseEvents: false,
    minCols: ARENA.width + 2,
    minRows: ARENA.height + TOP + 1,
    simAbi: 'controls-mover/1',
    saveVersion: 1,
  },
  keymap: MOVER_KEYMAP,
  controls: {
    schemes: ['hold', 'latch', 'cruise', 'turn'],
    actions: { up: 'mover.up', down: 'mover.down', left: 'mover.left', right: 'mover.right', stop: 'mover.stop', cycle: 'mover.cycle' },
    cruise: { min: 0, max: 4 },
    mouse: { clickToMove: true },
  },
  init: () => ({ x: 4, y: 4, heading: 'right', progress: 0, lastSteer: 0, target: undefined, moved: 0, scheme: undefined, inferred: false }),
  step(state, inputs) {
    for (const { input } of inputs) {
      state.scheme = input.scheme;
      state.inferred = input.inferred;
      const before = [state.x, state.y];
      if (input.target !== undefined) state.target = { x: clampX(input.target.x - 1), y: clampY(input.target.y - TOP) };
      if (input.scheme === 'cruise') {
        if (input.steer !== 0 && state.lastSteer === 0) state.heading = input.steer < 0 ? LEFT_OF[state.heading] : RIGHT_OF[state.heading];
        state.lastSteer = input.steer;
        state.progress += input.speed;
        while (state.progress >= 4) {
          state.progress -= 4;
          state.x = clampX(state.x + VEC[state.heading][0]);
          state.y = clampY(state.y + VEC[state.heading][1]);
        }
      } else {
        state.heading = input.facing;
        const [ax, ay] = input.advance ? VEC[input.facing] : [0, 0];
        state.x = clampX(state.x + input.moveX + ax);
        state.y = clampY(state.y + input.moveY + ay);
      }
      if (input.moveX !== 0 || input.moveY !== 0 || input.advance) state.target = undefined;
      else if (state.target !== undefined) {
        state.x += Math.sign(state.target.x - state.x);
        state.y += Math.sign(state.target.y - state.y);
        if (state.x === state.target.x && state.y === state.target.y) state.target = undefined;
      }
      state.moved += Math.abs(state.x - before[0]!) + Math.abs(state.y - before[1]!);
    }
  },
  render(state, view, ctx) {
    const t = ctx.theme;
    view.clear({ bg: t.surface.base });
    const caps = { releaseEvents: !state.inferred };
    if (state.scheme === undefined) {
      view.text(0, 0, 'Starting…', { fg: t.text.muted });
      return;
    }
    view.text(0, 0, `Scheme: ${SCHEME_NAMES[state.scheme]}  pos ${state.x},${state.y}  facing ${state.heading}  moved ${state.moved}  ${state.inferred ? 'inferred holds' : 'real holds'}`, {
      fg: t.text.primary,
    });
    const help = schemeHelp(state.scheme, mover.controls!, caps, { keymap: MOVER_KEYMAP, tier: view.caps.glyphTier });
    wrap(help[0] ?? '', view.width, 2).forEach((line, i) => view.text(0, 1 + i, line, { fg: t.text.secondary }, view.width));
    view.box({ x: 0, y: TOP - 1, width: ARENA.width + 2, height: ARENA.height + 2 }, { style: { fg: t.border.normal } });
    if (state.target !== undefined) view.set(1 + state.target.x, TOP + state.target.y, '+', { fg: t.accent.secondary });
    view.set(1 + state.x, TOP + state.y, '@', { fg: t.brand.duckYellow });
  },
  input: () => null,
  sample(ctx) {
    const c = ctx.controls;
    if (c === undefined) return null;
    return { scheme: c.scheme, inferred: c.inferred, moveX: c.moveX, moveY: c.moveY, facing: c.facing, advance: c.advance, speed: c.speed, steer: c.steer, ...(c.target ? { target: c.target } : {}) };
  },
  demo: { kind: 'static' },
});
