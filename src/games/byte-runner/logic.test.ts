import { describe, expect, it } from 'vitest';
import { LEVELS, THEMES, type LevelDef } from './levels.js';
import {
  createGame,
  firewallState,
  HERO_H,
  PHYS,
  pressDir,
  pressDown,
  pressJump,
  step,
  type Game,
} from './logic.js';
import { solveLevel } from './reach.js';

const DT = 1 / 30;

function level(map: string[]): LevelDef {
  return { name: 'TEST', tip: '', par: 60, theme: THEMES.BOOT, map };
}

function run(g: Game, seconds: number, each?: (f: number) => void): void {
  const frames = Math.round(seconds / DT);
  for (let f = 0; f < frames; f++) {
    each?.(f);
    step(g, DT);
  }
}

const FLAT = level([
  '                              ',
  '                              ',
  '                              ',
  '                              ',
  '  P                           ',
  '##############################',
]);

describe('movement', () => {
  it('falls and lands on the ground', () => {
    const g = createGame(level(['', '  P', '', '', '', '##########']));
    run(g, 1);
    expect(g.player.onGround).toBe(true);
    expect(g.player.y).toBeCloseTo(5 - HERO_H, 5);
    expect(g.player.vy).toBe(0);
  });

  it('runs while key-repeat arrives, then glides to a stop', () => {
    const g = createGame(FLAT);
    run(g, 0.1);
    run(g, 0.5, () => pressDir(g, 1)); // held key: a press every frame
    expect(g.player.vx).toBeCloseTo(PHYS.runSpeed, 5);
    const x = g.player.x;
    run(g, 0.15);
    expect(g.player.vx).toBeGreaterThan(0); // still moving: the hold window has not expired
    run(g, 0.6);
    expect(g.player.vx).toBe(0);
    expect(g.player.x).toBeGreaterThan(x + 1);
  });

  it('a single tap moves a few cells, not forever', () => {
    const g = createGame(FLAT);
    run(g, 0.1);
    const x = g.player.x;
    pressDir(g, 1);
    run(g, 1.5);
    expect(g.player.vx).toBe(0);
    expect(g.player.x - x).toBeGreaterThan(2);
    expect(g.player.x - x).toBeLessThan(8);
  });

  it('stops at walls', () => {
    const g = createGame(level(['', '', '  P     #', '        #', '#########']));
    run(g, 2, () => pressDir(g, 1));
    expect(g.player.x).toBeCloseTo(6, 5);
    expect(g.player.vx).toBe(0);
  });

  it('bonks its head on ceilings', () => {
    const g = createGame(level(['', '#######', '', '', ' P', '#######']));
    run(g, 0.1);
    pressJump(g);
    let minY = Infinity;
    run(g, 1, () => (minY = Math.min(minY, g.player.y)));
    expect(minY).toBeGreaterThanOrEqual(2 - 1e-6);
  });

  it('jumps about four rows high', () => {
    const g = createGame(FLAT);
    run(g, 0.1);
    const y0 = g.player.y;
    pressJump(g);
    let minY = y0;
    run(g, 1.2, () => (minY = Math.min(minY, g.player.y)));
    expect(y0 - minY).toBeGreaterThan(3.8);
    expect(y0 - minY).toBeLessThan(4.8);
    expect(g.player.onGround).toBe(true);
  });

  it('double jump needs a fresh press in the air, not key-repeat', () => {
    const tall = level(['', '', '', '', '', '', '', '', '', '', '  P', '##########']);
    const g = createGame(tall);
    run(g, 0.1);
    const y0 = g.player.y;
    let minY = y0;
    // Holding the jump key: repeat events every frame must not trigger the double jump.
    run(g, 1.2, () => {
      pressJump(g);
      minY = Math.min(minY, g.player.y);
    });
    expect(y0 - minY).toBeLessThan(4.8);

    const g2 = createGame(tall);
    run(g2, 0.1);
    pressJump(g2);
    let min2 = y0;
    run(g2, 1.2, (f) => {
      if (f === 9) pressJump(g2);
      min2 = Math.min(min2, g2.player.y);
    });
    expect(y0 - min2).toBeGreaterThan(5.5);
  });

  it('allows coyote time after walking off a ledge', () => {
    const g = createGame(level(['', '', '', '', '', '  P', '#####               ', '#####', '', '', '']));
    run(g, 0.1);
    let jumped = false;
    run(g, 1, () => {
      pressDir(g, 1);
      // Press jump on the second frame after leaving the ledge.
      if (!jumped && !g.player.onGround && g.player.airTime > 0.03) {
        pressJump(g);
        jumped = true;
      }
    });
    expect(jumped).toBe(true);
    expect(g.events.some((e) => e.type === 'jump')).toBe(true);
  });

  it('buffers a jump pressed just before landing', () => {
    const g = createGame(level(['', '  P', '', '', '', '', '', '##########']));
    run(g, 2 / 30);
    // Fall until just above the ground, then press.
    while (g.player.y + HERO_H < 6.6) step(g, DT);
    pressJump(g);
    run(g, 0.3);
    expect(g.events.filter((e) => e.type === 'jump').length).toBe(1);
  });

  it('jumps up through one-way platforms and lands on them', () => {
    const g = createGame(level(['', '', '', '', '    -----', '', '    P', '##########']));
    run(g, 0.1);
    pressJump(g);
    run(g, 1.2);
    expect(g.player.onGround).toBe(true);
    expect(g.player.y).toBeCloseTo(4 - HERO_H, 5);
    pressDown(g);
    run(g, 1);
    expect(g.player.y).toBeCloseTo(7 - HERO_H, 5);
  });

  it('springs launch higher than a jump', () => {
    const g = createGame(level(Array.from({ length: 14 }, () => '').concat(['  P  s', '#######'])));
    run(g, 0.1);
    const y0 = g.player.y;
    let minY = y0;
    run(g, 2, (f) => {
      if (f < 8) pressDir(g, 1);
      minY = Math.min(minY, g.player.y);
    });
    expect(y0 - minY).toBeGreaterThan(7);
  });

  it('conveyors carry you', () => {
    const g = createGame(level(['', '', '  P', '>>>>>>>>>>>>>>>>>>>']));
    run(g, 1);
    expect(g.player.x).toBeGreaterThan(5);
  });
});

describe('bugs and hazards', () => {
  it('stomping a bug kills it, scores and bounces', () => {
    const g = createGame(level(['', '    P', '', '', '', '', '    w', '##########']));
    g.world.enemies[0]!.vx = 0;
    run(g, 0.6);
    expect(g.status).toBe('play');
    expect(g.world.enemies[0]!.alive).toBe(false);
    expect(g.score).toBe(100);
    expect(g.events.some((e) => e.type === 'stomp')).toBe(true);
  });

  it('walking into a bug costs a life', () => {
    const g = createGame(level(['', '', '', '', ' P      w', '##############']));
    g.world.enemies[0]!.vx = 0;
    run(g, 1.5, () => pressDir(g, 1));
    expect(g.status).toBe('dead');
    expect(g.lives).toBe(2);
    expect(g.events.find((e) => e.type === 'die')).toMatchObject({ cause: 'bug' });
  });

  it('walkers turn around at ledges', () => {
    const g = createGame(level(['', '', '    w', '  ######', '', '', '']));
    run(g, 5);
    const e = g.world.enemies[0]!;
    expect(e.x).toBeGreaterThanOrEqual(2);
    expect(e.x).toBeLessThanOrEqual(6);
  });

  it('falling into a pit is fatal', () => {
    const g = createGame(level(['', '', '  P', '#####     #####', '', '', '']));
    run(g, 3, () => pressDir(g, 1));
    expect(g.status).toBe('dead');
    expect(g.events.find((e) => e.type === 'die')).toMatchObject({ cause: 'pit' });
  });

  it('spikes are fatal', () => {
    const g = createGame(level(['', '', ' P    ^', '##########']));
    run(g, 2, () => pressDir(g, 1));
    expect(g.status).toBe('dead');
  });

  it('firewalls cycle on and off', () => {
    const states = new Set<string>();
    for (let t = 0; t < 2; t += 0.05) states.add(firewallState(t, 3));
    expect(states).toEqual(new Set(['on', 'off', 'warn']));
  });

  it('respawns at the last checkpoint', async () => {
    const { respawn } = await import('./logic.js');
    const g = createGame(level(['', '', ' P  c     ^', '#############']));
    run(g, 3, () => pressDir(g, 1));
    expect(g.status).toBe('dead');
    expect(g.respawn.x).toBe(4);
    respawn(g);
    expect(g.player.x).toBe(4);
    expect(g.status).toBe('play');
  });
});

describe('pickups and goal', () => {
  it('collects bits and golden chips', () => {
    const g = createGame(level(['', '', ' P o o *', '##########']));
    run(g, 2, () => pressDir(g, 1));
    expect(g.bits).toBe(2);
    expect(g.lives).toBe(4);
    expect(g.score).toBe(520);
  });

  it('reaching the portal ends the level', () => {
    const g = createGame(level(['', '', '', ' P     O', '############']));
    run(g, 2, () => pressDir(g, 1));
    expect(g.status).toBe('portal');
  });
});

describe('levels', () => {
  it('has at least four levels with a start and a portal', () => {
    expect(LEVELS.length).toBeGreaterThanOrEqual(4);
    for (const l of LEVELS) {
      const text = l.map.join('\n');
      expect(text.split('P').length - 1).toBe(1);
      expect(text.split('O').length - 1).toBe(1);
    }
  });

  it('the solver rejects an impossible level', () => {
    const wall = level(['', '', '', '        #', '        #', '        #', '        #', '        #', ' P      #   O', '#############']);
    expect(solveLevel(wall).ok).toBe(false);
  });

  // The solver is a CPU-bound search (level 3 takes about 2 s alone); under the full suite's load it
  // can pass the default 5 s, so these cases get a timeout of their own.
  it.each(LEVELS.map((l, i) => [i, l.name] as const))('level %i (%s) can be completed', (i) => {
    const r = solveLevel(i);
    expect(r.ok).toBe(true);
  }, 30_000);
});
