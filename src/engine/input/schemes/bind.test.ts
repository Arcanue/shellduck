import { describe, expect, it } from 'vitest';
import type { ControlFrame, GameModule, InputCtx } from '../../contracts/index.js';
import { bindControls, withControls } from './bind.js';
import { createControls, type Controls } from './controls.js';

interface S {
  seen: string[];
}
const base: GameModule<S, string> = {
  meta: {
    id: 'bind-test',
    title: 'Bind',
    tagline: '',
    kind: 'arcade',
    pacing: 'realtime',
    players: { min: 1, max: 1 },
    modes: ['solo'],
    net: 'local',
    simHz: 50,
    minTier: 'B',
    needsReleaseEvents: false,
    minCols: 10,
    minRows: 5,
    simAbi: 'bind/1',
    saveVersion: 1,
  },
  controls: { schemes: ['latch'], actions: { up: 'b.up', down: 'b.down', left: 'b.left', right: 'b.right' } },
  init: () => ({ seen: [] }),
  step: () => undefined,
  render: () => undefined,
  input: (_ev, ctx) => (ctx.controls ? `input:${ctx.controls.scheme}` : 'input:none'),
  sample: (ctx) => (ctx.controls ? `sample:${ctx.controls.moveX}` : null),
  demo: { kind: 'static' },
};

const ctx = (now: number, actions: readonly string[] = []): InputCtx => ({
  isHeld: () => false,
  pressed: () => false,
  released: () => false,
  player: 0,
  frame: 0,
  now,
  view: { width: 10, height: 5 },
  actions,
  held: { isHeld: () => false, heldMs: () => 0, held: () => [], inferred: true },
  pointer: { known: false, x: 0, y: 0, inside: false, buttons: new Set(), moveX: 0, moveY: 0, wheelX: 0, wheelY: 0 },
  caps: { releaseEvents: false, mouse: true, mouseMotion: false, mousePixels: false, baseLayoutKeys: false },
});

describe('withControls', () => {
  it('feeds events to the runtime and hands the game ctx.controls in input and sample', () => {
    const controls = createControls(base.controls!, { caps: { releaseEvents: false }, simHz: 50 });
    const game = withControls(base, controls);
    expect(game.meta).toBe(base.meta);
    expect(game.step).toBe(base.step);
    expect(game.input({ type: 'key', action: 'press', key: 'd', code: 'd', mods: 0, source: 'legacy', time: 0 }, ctx(0, ['b.right']))).toBe('input:latch');
    expect(game.sample!(ctx(20))).toBe('sample:1');
    expect(controls.frame.moveX).toBe(1);
  });

  it('a game without sample still gets the runtime updated, and samples nothing', () => {
    const { sample: _s, ...noSample } = base;
    void _s;
    const controls = createControls(base.controls!, { caps: { releaseEvents: true }, simHz: 50 });
    const game = withControls(noSample as GameModule<S, string>, controls);
    expect(game.sample!(ctx(20))).toBeNull();
    expect(controls.frame satisfies ControlFrame).toBeDefined();
  });

  it('bindControls leaves games without controls untouched, and makes the runtime lazily from ctx.caps', () => {
    const { controls: _c, ...plain } = base;
    void _c;
    const made: string[] = [];
    expect(bindControls(plain, () => (made.push('x'), createControls(base.controls!, { caps: { releaseEvents: true }, simHz: 50 })))).toBe(plain);
    expect(made).toEqual([]);
    let created: unknown;
    const bound = bindControls(
      base,
      (spec, caps) => (made.push(caps.releaseEvents ? 'A' : 'B'), createControls(spec, { caps, simHz: 50 })),
      (c) => (created = c),
    );
    expect(bound).not.toBe(base);
    expect(made).toEqual([]);
    bound.sample!(ctx(20));
    bound.sample!(ctx(40));
    expect(made).toEqual(['B']);
    expect((created as { scheme: string }).scheme).toBe('latch');
  });

  it('the wrapper gives the host the active scheme\'s help: none before the runtime exists, then its lines', () => {
    const spec = { ...base.controls!, schemes: ['latch', 'cruise'] as const, actions: { ...base.controls!.actions, cycle: 'b.cycle' } };
    const game: GameModule<S, string> = { ...base, controls: spec };
    expect(base.controlsHelp).toBeUndefined();
    let runtime: Controls | undefined;
    const bound = bindControls(game, (sp, caps) => createControls(sp, { caps, simHz: 50 }), (c) => (runtime = c));
    expect(bound.controlsHelp!()).toEqual([]);
    bound.sample!(ctx(20));
    expect(bound.controlsHelp!()[0]).toMatch(/^Tap .* to start moving that way/);
    runtime!.cycle();
    expect(bound.controlsHelp!()[0]).toMatch(/change speed/);
    const fixed = withControls(game, createControls(spec, { caps: { releaseEvents: true }, simHz: 50 }));
    expect(fixed.controlsHelp!()[0]).toMatch(/^Tap .* to start moving that way/);
  });
});
