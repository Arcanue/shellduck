// Table tests for the two blasters and the three pests: damage, ranges, line of sight, alerting
// without sound, and going home again. Every number comes from sim-tuning.ts, so a tuning change
// moves the expectation with it; the pinned rows at the top make such a change deliberate.
import { describe, expect, it } from 'vitest';
import { fixedAtan2, toFixed } from '../../engine/contracts/index.js';
import { ENEMY_KINDS, type EnemyKind } from './level.js';
import { CUE } from './module-cues.js';
import { LEVEL, drainFeatherstorm, stepFeatherstorm } from './module-state.js';
import { enemySees } from './sim-enemies.js';
import { cornerHelp, slideMove } from './sim-grid.js';
import { AMMO, DOOR, ENEMIES, PELLET, PLAYER, WEAPONS, W_CANNON, W_POPPER } from './sim-tuning.js';
import { BTN, MODE, type FsState } from './sim-types.js';
import { aimCone, aimLine, fireWeapon } from './sim-weapons.js';
import { EAST, NORTH, ROSTER, SOUTH, WEST, bench, run, runUntil, stand, tiles, wake } from './test-bench.js';

const popper = WEAPONS[W_POPPER]!;
const cannon = WEAPONS[W_CANNON]!;
const KINDS: readonly EnemyKind[] = ENEMY_KINDS;

/** Gives the player the Squirt Cannon with `water` in the tank. */
function arm(state: FsState, water = cannon.capacity): void {
  state.player.hasCannon = true;
  state.player.weapon = W_CANNON;
  state.player.water = water;
}

/** The index of the level's door at tile `(x, y)`. */
function doorAt(x: number, y: number): number {
  return LEVEL.doorAt[y * LEVEL.w + x]!;
}

describe('the tables', () => {
  it('pins both blasters', () => {
    const row = (w: typeof popper) => [w.name, w.damage, w.cooldown, tiles(w.range), w.stun, w.cost, w.capacity, w.pierce];
    expect(row(popper)).toEqual(['Crumb Popper', 2, 16, 24, 4, 1, 12, false]);
    expect(row(cannon)).toEqual(['Squirt Cannon', 1, 5, 3.75, 7, 1, 60, true]);
    // What makes them feel different: reach against width, a tap against a stream, and the shove.
    expect(popper.range).toBeGreaterThan(cannon.range * 6);
    expect(popper.cooldown).toBeGreaterThan(cannon.cooldown * 3);
    expect(popper.push).toBe(0);
    expect(cannon.push).toBeGreaterThan(0);
    expect(cannon.stun).toBeGreaterThanOrEqual(cannon.cooldown);
  });

  it('pins the three pests', () => {
    const row = (k: EnemyKind) => {
      const e = ENEMIES[k];
      return [e.hp, tiles(e.sight), e.reaction, e.windup, e.damage, e.recover, e.giveUp, e.score, e.ranged];
    };
    expect(row('gnatling')).toEqual([2, 9, 12, 8, 6, 34, 240, 100, false]);
    expect(row('snapjaw')).toEqual([8, 8, 24, 18, 14, 40, 300, 250, false]);
    expect(row('heron')).toEqual([5, 12, 30, 36, 10, 50, 240, 200, true]);
    // The rusher outruns the player, the patroller does not, and only the sentry attacks from afar.
    expect(ENEMIES.gnatling.chase).toBeGreaterThan(PLAYER.walk);
    expect(ENEMIES.snapjaw.chase).toBeLessThan(PLAYER.walk);
    expect(ENEMIES.heron.attackRange).toBeGreaterThan(ENEMIES.snapjaw.attackRange * 10);
  });

  it('has every kind in the level, by the index the bench uses', () => {
    for (const kind of KINDS) {
      expect(ROSTER[kind].length, kind).toBeGreaterThan(0);
      for (const i of ROSTER[kind]) expect(LEVEL.enemies[i]!.kind).toBe(kind);
    }
  });
});

describe('Crumb Popper', () => {
  it.each(KINDS.map((k) => [k, Math.ceil(ENEMIES[k].hp / popper.damage)] as const))('pops a %s in %i crumbs', (kind, shots) => {
    const state = bench();
    stand(state, 12.5, 13.5, EAST);
    const e = wake(state, ROSTER[kind][0]!, 16.5, 13.5, WEST);
    for (let i = 1; i < shots; i++) {
      expect(fireWeapon(state, LEVEL)).toBe(1);
      expect(e.mode).not.toBe(MODE.GONE);
      expect(e.hp).toBe(ENEMIES[kind].hp - popper.damage * i);
    }
    expect(fireWeapon(state, LEVEL)).toBe(1);
    expect(e.mode).toBe(MODE.GONE);
    expect(state.pops).toBe(1);
    expect(state.score).toBe(ENEMIES[kind].score);
    expect(drainFeatherstorm(state).filter((ev) => ev.type === 'cue' && ev.cue === CUE.pop)).toHaveLength(1);
  });

  it('reaches across the longest room and hits only the nearest pest on the line', () => {
    const state = bench();
    stand(state, 12.5, 13.5, EAST);
    const far = wake(state, ROSTER.gnatling[0]!, 25.5, 13.5, WEST);
    expect(fireWeapon(state, LEVEL)).toBe(1);
    expect(far.mode).toBe(MODE.GONE);

    const near = wake(state, ROSTER.snapjaw[0]!, 15.5, 13.5, WEST);
    const behind = wake(state, ROSTER.gnatling[1]!, 20.5, 13.5, WEST);
    expect(fireWeapon(state, LEVEL)).toBe(1);
    expect(near.hp).toBe(ENEMIES.snapjaw.hp - popper.damage);
    expect(behind.hp).toBe(ENEMIES.gnatling.hp);
  });

  it.each([
    ['inside its range', 5, 6, true],
    ['beyond its range', 5, 4, false],
  ] as const)('a pest %s: hit %s', (_name, at, range, hit) => {
    const state = bench();
    const i = ROSTER.heron[0]!;
    wake(state, i, 12.5 + at, 13.5, WEST);
    const aim = aimLine(LEVEL, state.doorOpen, state.enemies, toFixed(12.5), toFixed(13.5), EAST, toFixed(range), popper.spread);
    expect(aim.enemy).toBe(hit ? i : -1);
  });

  it.each(KINDS)('helps the aim by its spread around a %s and no further', (kind) => {
    const state = bench();
    const i = ROSTER[kind][0]!;
    const reach = tiles(ENEMIES[kind].radius + popper.spread);
    const aim = (across: number): number => {
      wake(state, i, 16.5, 13.5 + across, WEST);
      return aimLine(LEVEL, state.doorOpen, state.enemies, toFixed(12.5), toFixed(13.5), EAST, popper.range, popper.spread).enemy;
    };
    expect(aim(reach - 0.01)).toBe(i);
    expect(aim(-(reach - 0.01))).toBe(i);
    expect(aim(reach + 0.01)).toBe(-1);
    expect(aim(-(reach + 0.01))).toBe(-1);
  });

  it('is stopped by a wall and by a shut door, and passes an open one', () => {
    const state = bench();
    stand(state, 2.5, 6.5, EAST);
    const e = wake(state, ROSTER.snapjaw[0]!, 8.5, 6.5, WEST);
    expect(fireWeapon(state, LEVEL)).toBe(0);
    expect(e.hp).toBe(ENEMIES.snapjaw.hp);
    state.doorOpen[doorAt(5, 6)] = DOOR.travel;
    expect(fireWeapon(state, LEVEL)).toBe(1);
    expect(e.hp).toBe(ENEMIES.snapjaw.hp - popper.damage);
    // One row up there is brick between them whatever the door does.
    stand(state, 2.5, 5.5, EAST);
    const other = wake(state, ROSTER.gnatling[0]!, 8.5, 5.5, WEST);
    expect(fireWeapon(state, LEVEL)).toBe(0);
    expect(other.hp).toBe(ENEMIES.gnatling.hp);
  });

  it('fires once per cooldown while the button is held, one crumb a shot', () => {
    const state = bench();
    stand(state, 12.5, 13.5, EAST);
    run(state, 1, BTN.FIRE);
    expect(state.shots).toBe(1);
    expect(state.player.crumbs).toBe(popper.capacity - 1);
    run(state, popper.cooldown - 1, BTN.FIRE);
    expect(state.shots).toBe(1);
    run(state, 1, BTN.FIRE);
    expect(state.shots).toBe(2);
    run(state, popper.cooldown * 2, BTN.FIRE);
    expect(state.shots).toBe(4);
  });

  it('runs dry after its pocket of crumbs, says so, and refills by itself', () => {
    const state = bench();
    stand(state, 12.5, 13.5, EAST);
    const p = state.player;
    p.crumbs = 1;
    p.crumbRegen = AMMO.crumbRegen;
    run(state, 1, BTN.FIRE);
    expect(p.crumbs).toBe(0);
    const events = run(state, popper.cooldown, BTN.FIRE);
    expect(events.some((ev) => ev.type === 'cue' && ev.cue === CUE.dry)).toBe(true);
    expect(state.message).toMatch(/Out of crumbs/);
    expect(state.shots).toBe(1);
    run(state, AMMO.crumbRegen * 3);
    expect(p.crumbs).toBeGreaterThanOrEqual(3);
    run(state, AMMO.crumbRegen * popper.capacity);
    expect(p.crumbs).toBe(popper.capacity);
  });
});

describe('Squirt Cannon', () => {
  it.each([
    ['inside its reach', tiles(cannon.range) - 0.25, 1],
    ['beyond its reach', tiles(cannon.range) + 0.25, 0],
  ] as const)('a pest %s is soaked: %i', (_name, at, hits) => {
    const state = bench();
    stand(state, 12.5, 13.5, EAST);
    arm(state);
    const e = wake(state, ROSTER.snapjaw[0]!, 12.5 + at, 13.5, WEST);
    expect(fireWeapon(state, LEVEL)).toBe(hits);
    expect(e.hp).toBe(ENEMIES.snapjaw.hp - hits * cannon.damage);
  });

  it.each(KINDS)('widens with distance: the cone around a %s', (kind) => {
    const state = bench();
    const i = ROSTER[kind][0]!;
    const cone = (along: number, across: number): number[] => {
      wake(state, i, 12.5 + along, 15.5 + across, WEST);
      return aimCone(LEVEL, state.doorOpen, state.enemies, toFixed(12.5), toFixed(15.5), EAST, cannon.range, cannon.spread);
    };
    for (const along of [1, 2, 3]) {
      const half = tiles(ENEMIES[kind].radius) + tiles(cannon.spread) * along;
      expect(cone(along, half - 0.02), `${along} tiles, inside`).toEqual([i]);
      expect(cone(along, -(half - 0.02)), `${along} tiles, inside`).toEqual([i]);
      expect(cone(along, half + 0.02), `${along} tiles, outside`).toEqual([]);
    }
    expect(cone(-1, 0), 'behind').toEqual([]);
  });

  it('soaks every pest in the cone at once, where the Popper hits one', () => {
    const state = bench();
    stand(state, 12.5, 13.5, EAST);
    arm(state);
    const a = wake(state, ROSTER.snapjaw[0]!, 14.5, 13.5, WEST);
    const b = wake(state, ROSTER.snapjaw[1]!, 15.5, 13.9, WEST);
    expect(fireWeapon(state, LEVEL)).toBe(2);
    expect([a.hp, b.hp]).toEqual([ENEMIES.snapjaw.hp - 1, ENEMIES.snapjaw.hp - 1]);
    state.player.weapon = W_POPPER;
    expect(fireWeapon(state, LEVEL)).toBe(1);
    expect([a.hp, b.hp]).toEqual([ENEMIES.snapjaw.hp - 1 - popper.damage, ENEMIES.snapjaw.hp - 1]);
  });

  it('shoves what it soaks straight back and stops it acting', () => {
    const state = bench();
    stand(state, 12.5, 13.5, EAST);
    arm(state);
    const e = wake(state, ROSTER.snapjaw[0]!, 14.5, 13.5, WEST);
    fireWeapon(state, LEVEL);
    expect(e.x - toFixed(14.5)).toBe(cannon.push);
    expect(e.y).toBe(toFixed(13.5));
    expect(e.stun).toBe(cannon.stun);
    // Against a wall there is nowhere to go: it stays put and is soaked all the same.
    e.mode = MODE.GONE;
    const cornered = wake(state, ROSTER.snapjaw[1]!, 12.4, 13.5, EAST);
    stand(state, 14.4, 13.5, WEST);
    for (let i = 0; i < 6; i++) fireWeapon(state, LEVEL);
    expect(cornered.x).toBe(toFixed(12.4));
    expect(cornered.hp).toBe(ENEMIES.snapjaw.hp - 6);
  });

  it('streams a tick per cooldown and a unit of water per tick', () => {
    const state = bench();
    stand(state, 14.5, 13.5, EAST);
    arm(state, 40);
    run(state, cannon.cooldown * 5, BTN.FIRE);
    expect(state.shots).toBe(5);
    expect(state.player.water).toBe(35);
  });

  it('holds a Snapjaw off for as long as the water lasts: it never gets its bite in', () => {
    const state = bench();
    stand(state, 12.5, 13.5, EAST);
    arm(state);
    const e = wake(state, ROSTER.snapjaw[0]!, 14.0, 13.5, WEST);
    const frames = runUntil(state, () => e.mode === MODE.GONE, 600, BTN.FIRE);
    expect(frames).toBeGreaterThan(0);
    expect(state.player.hp).toBe(PLAYER.maxHp);
    expect(state.player.water).toBeLessThan(cannon.capacity);
  });

  it('runs dry, says so, hands over to the Crumb Popper, and refills while the player wades', () => {
    const state = bench();
    stand(state, 14.5, 13.5, EAST);
    arm(state, 1);
    const crumbs = state.player.crumbs;
    const events = run(state, 30, BTN.FIRE);
    expect(state.player.water).toBe(0);
    expect(events.filter((ev) => ev.type === 'cue' && ev.cue === CUE.dry)).toHaveLength(1);
    expect(state.message).toMatch(/dry/);
    // The Popper is out, and the held trigger went on with it.
    expect(state.player.weapon).toBe(W_POPPER);
    expect(events.filter((ev) => ev.type === 'cue' && ev.cue === CUE.popper).length).toBeGreaterThanOrEqual(1);
    expect(state.player.crumbs).toBeLessThan(crumbs);
    run(state, 60);
    expect(state.player.water).toBe(0);
    // The Cannon is still the player's: it comes back with 2 once there is water in it.
    expect(state.player.hasCannon).toBe(true);
    stand(state, 14.5, 15.5, EAST);
    run(state, AMMO.wadeRefill * 10);
    expect(state.player.water).toBe(10);
    run(state, AMMO.wadeRefill * cannon.capacity * 2);
    expect(state.player.water).toBe(cannon.capacity);
    run(state, 1, BTN.WEAPON_2);
    expect(state.player.weapon).toBe(W_CANNON);
  });

  it('a tapped shot on a dry Cannon is not lost: the Popper takes it', () => {
    const state = bench();
    stand(state, 14.5, 13.5, EAST);
    arm(state, 0);
    const e = wake(state, ROSTER.gnatling[0]!, 17.5, 13.5, WEST);
    e.mode = MODE.RECOVER;
    e.timer = 600;
    const events = run(state, 1, BTN.LATCH | BTN.TAP_FIRE);
    expect(state.player.weapon).toBe(W_POPPER);
    events.push(...run(state, 20, BTN.LATCH));
    expect(events.filter((ev) => ev.type === 'cue' && ev.cue === CUE.dry)).toHaveLength(1);
    expect(events.filter((ev) => ev.type === 'cue' && ev.cue === CUE.popper)).toHaveLength(1);
    expect(e.mode).toBe(MODE.GONE);
  });
});

describe('what a pest sees', () => {
  // The pest stands in a corner of the Settling Basin and looks down the room's diagonal.
  const HOME = [12.5, 13.5] as const;
  const DIAGONAL = fixedAtan2(toFixed(5), toFixed(13));
  const rad = (DIAGONAL / 4096) * 2 * Math.PI;
  const turns = (degrees: number): number => Math.round((degrees / 360) * 4096);

  /** `dist` tiles down the diagonal from the pest, which faces `off` degrees away from the player. */
  function sees(kind: EnemyKind, dist: number, off: number, mode: number = MODE.POST): boolean {
    const state = bench();
    const e = wake(state, ROSTER[kind][0]!, HOME[0], HOME[1], (DIAGONAL + turns(off) + 4096) % 4096);
    e.mode = mode;
    return enemySees(LEVEL, state.doorOpen, e, ENEMIES[kind], toFixed(HOME[0] + dist * Math.cos(rad)), toFixed(HOME[1] + dist * Math.sin(rad)));
  }

  it.each([
    // kind, distance, degrees off its facing, seen
    ['gnatling', 8.5, 0, true],
    ['gnatling', 9.5, 0, false],
    ['gnatling', 5, 100, true],
    ['gnatling', 5, 120, false],
    ['gnatling', 5, -120, false],
    ['gnatling', 1.5, 180, true],
    ['gnatling', 2.5, 180, false],
    ['snapjaw', 7.5, 0, true],
    ['snapjaw', 8.5, 0, false],
    ['snapjaw', 5, 65, true],
    ['snapjaw', 5, 85, false],
    ['snapjaw', 1.2, 180, true],
    ['snapjaw', 2, 180, false],
    ['heron', 11.5, 0, true],
    ['heron', 12.5, 0, false],
    ['heron', 6, 80, true],
    ['heron', 6, 100, false],
    ['heron', 1.2, 180, true],
    ['heron', 2, 180, false],
  ] as const)('a %s at its post, player %f tiles away and %i° off: sees %s', (kind, dist, off, seen) => {
    expect(sees(kind, dist, off)).toBe(seen);
  });

  it.each(KINDS)('an alerted %s follows the player with its eyes, a little beyond its sight', (kind) => {
    const sight = tiles(ENEMIES[kind].sight);
    expect(sees(kind, Math.min(13, sight * 1.2), 180, MODE.CHASE)).toBe(true);
    if (sight * 1.3 < 13.5) expect(sees(kind, sight * 1.3, 0, MODE.CHASE)).toBe(false);
    expect(sees(kind, sight * 0.9, 180, MODE.POST)).toBe(false);
  });

  it.each(KINDS)('a %s sees through no wall and no shut door, and through an open one', (kind) => {
    const state = bench();
    const e = wake(state, ROSTER[kind][0]!, 8.5, 6.5, WEST);
    const see = (x: number, y: number): boolean => enemySees(LEVEL, state.doorOpen, e, ENEMIES[kind], toFixed(x), toFixed(y));
    expect(see(3.5, 6.5)).toBe(false);
    state.doorOpen[doorAt(5, 6)] = DOOR.see - 1;
    expect(see(3.5, 6.5)).toBe(false);
    state.doorOpen[doorAt(5, 6)] = DOOR.see;
    expect(see(3.5, 6.5)).toBe(true);
    // Off the doorway's line the hall wall is in the way.
    expect(see(3.5, 4.5)).toBe(false);
  });
});

/** Steps `frames` and returns each change of `e.mode` as `[mode, frame]`. */
function modes(state: FsState, index: number, frames: number, each?: (frame: number) => void): [number, number][] {
  const out: [number, number][] = [];
  let last = state.enemies[index]!.mode;
  for (let f = 1; f <= frames; f++) {
    stepFeatherstorm(state, []);
    const now = state.enemies[index]!.mode;
    if (now !== last) {
      out.push([now, f]);
      last = now;
    }
    each?.(f);
  }
  return out;
}

describe('the state machines', () => {
  it.each([
    ['gnatling', ROSTER.gnatling[4]!, [15.5, 14.5]],
    ['snapjaw', ROSTER.snapjaw[1]!, [19.5, 18.5]],
  ] as const)('a %s notices, reacts, closes in, telegraphs its bite, lands it and rests', (kind, index, where) => {
    const spec = ENEMIES[kind];
    const state = bench();
    stand(state, where[0], where[1], EAST);
    wake(state, index);
    let hpAtBite = -1;
    const seen = modes(state, index, 400, () => {
      if (hpAtBite < 0 && state.enemies[index]!.mode === MODE.RECOVER) hpAtBite = state.player.hp;
    });
    expect(seen.slice(0, 5).map((m) => m[0])).toEqual([MODE.ALERT, MODE.CHASE, MODE.WINDUP, MODE.RECOVER, MODE.CHASE]);
    // It looks every fourth frame, so it notices within four.
    expect(seen[0]![1]).toBeLessThanOrEqual(4);
    expect(seen[1]![1] - seen[0]![1]).toBe(spec.reaction);
    expect(seen[3]![1] - seen[2]![1]).toBe(spec.windup);
    expect(seen[4]![1] - seen[3]![1]).toBe(spec.recover);
    expect(hpAtBite).toBe(PLAYER.maxHp - spec.damage);
    // When the bite began it was within its reach.
    expect(state.player.hp).toBeLessThan(PLAYER.maxHp);
  });

  it('a bite misses a player who stepped out of reach during the wind-up', () => {
    const index = ROSTER.snapjaw[1]!;
    const state = bench();
    stand(state, 19.5, 18.5, EAST);
    wake(state, index);
    expect(runUntil(state, (s) => s.enemies[index]!.mode === MODE.WINDUP, 400)).toBeGreaterThan(0);
    stand(state, 19.5, 14.5, EAST);
    expect(runUntil(state, (s) => s.enemies[index]!.mode === MODE.RECOVER, 60)).toBeGreaterThan(0);
    expect(state.player.hp).toBe(PLAYER.maxHp);
  });

  it('a Heron Sentry holds its post, winds up where all can see, and throws mud that a sidestep dodges', () => {
    const spec = ENEMIES.heron;
    const index = ROSTER.heron[0]!;
    const post = LEVEL.enemies[index]!;
    const state = bench();
    stand(state, post.x + 0.5, post.y + 0.5 - 5, EAST);
    wake(state, index);
    let thrownAt = -1;
    const seen = modes(state, index, 400, (f) => {
      if (thrownAt < 0 && state.pellets.length > 0) thrownAt = f;
    });
    expect(seen.slice(0, 4).map((m) => m[0])).toEqual([MODE.ALERT, MODE.CHASE, MODE.WINDUP, MODE.RECOVER]);
    expect(seen[1]![1] - seen[0]![1]).toBe(spec.reaction);
    expect(seen[3]![1] - seen[2]![1]).toBe(spec.windup);
    expect(thrownAt).toBe(seen[3]![1]);
    const e = state.enemies[index]!;
    expect([tiles(e.x), tiles(e.y)]).toEqual([post.x + 0.5, post.y + 0.5]);
    // Standing still, every pellet from five tiles lands.
    expect(state.player.hp).toBeLessThan(PLAYER.maxHp);
    expect((PLAYER.maxHp - state.player.hp) % spec.damage).toBe(0);

    // A player who steps aside once the mud is in the air is missed.
    const dodge = bench();
    stand(dodge, post.x + 0.5, post.y + 0.5 - 5, EAST);
    wake(dodge, index);
    expect(runUntil(dodge, (s) => s.pellets.length > 0, 200)).toBeGreaterThan(0);
    dodge.enemies[index]!.mode = MODE.GONE;
    stand(dodge, post.x + 0.5 + 1.5, post.y + 0.5 - 5, EAST);
    run(dodge, PELLET.life + 2);
    expect(dodge.pellets).toHaveLength(0);
    expect(dodge.player.hp).toBe(PLAYER.maxHp);
  });

  it('a Heron Sentry does not throw at a player it cannot see', () => {
    const index = ROSTER.heron[1]!;
    const state = bench();
    // In the Sluice Run, well inside its range but behind the basin's wall: nothing happens.
    stand(state, 18.5, 11.2, SOUTH);
    wake(state, index);
    run(state, 300);
    expect(state.enemies[index]!.mode).toBe(MODE.POST);
    expect(state.pellets).toHaveLength(0);
    expect(state.player.hp).toBe(PLAYER.maxHp);
  });

  it.each(KINDS)('a %s that loses the player gives up after its patience and goes home to its post', (kind) => {
    const spec = ENEMIES[kind];
    const index = kind === 'gnatling' ? ROSTER.gnatling[4]! : ROSTER[kind][0]!;
    const post = LEVEL.enemies[index]!;
    const state = bench();
    // In front of it, three tiles off (the Pump Room's Snapjaw faces south, the others their room).
    const ahead: Record<number, readonly [number, number]> = { [EAST]: [3, 0], [SOUTH]: [0, 3], [WEST]: [-3, 0], [NORTH]: [0, -3] };
    const [ax, ay] = ahead[post.facing]!;
    stand(state, post.x + 0.5 + ax, post.y + 0.5 + ay, EAST);
    wake(state, index);
    expect(runUntil(state, (s) => s.enemies[index]!.mode === MODE.CHASE, 100)).toBeGreaterThan(0);
    // The player vanishes to the Intake Hall, behind walls and a shut door.
    stand(state, 2.5, 5.5, EAST);
    const seen = modes(state, index, spec.giveUp + 900);
    const order = seen.map((m) => m[0]);
    expect(order).toContain(MODE.RETURN);
    expect(order[order.length - 1]).toBe(MODE.POST);
    const gaveUp = seen.find((m) => m[0] === MODE.RETURN)![1];
    expect(gaveUp).toBeGreaterThan(spec.giveUp);
    expect(gaveUp).toBeLessThan(spec.giveUp + 200);
    const e = state.enemies[index]!;
    expect(state.player.hp).toBe(PLAYER.maxHp);
    if (post.route.length > 0) return;
    expect(Math.abs(tiles(e.x) - (post.x + 0.5))).toBeLessThan(0.15);
    expect(Math.abs(tiles(e.y) - (post.y + 0.5))).toBeLessThan(0.15);
    expect(e.angle).toBe(post.facing);
    // Home again it is what it was: it notices the player once more.
    stand(state, post.x + 0.5 + ax, post.y + 0.5 + ay, EAST);
    expect(runUntil(state, (s) => s.enemies[index]!.mode === MODE.ALERT, 8)).toBeGreaterThan(0);
  });

  it('a Snapjaw walks its round, waypoint after waypoint, while nobody is about', () => {
    const index = ROSTER.snapjaw[1]!;
    const post = LEVEL.enemies[index]!;
    const state = bench();
    stand(state, 2.5, 5.5, EAST);
    const e = wake(state, index);
    run(state, 200);
    expect(e.mode).toBe(MODE.POST);
    expect(tiles(e.y)).toBe(post.y + 0.5);
    expect(Math.abs(tiles(e.x) - (post.x + 0.5 - 200 * tiles(ENEMIES.snapjaw.walk)))).toBeLessThan(0.05);
    expect(runUntil(state, () => e.routeAt === 1, 400)).toBeGreaterThan(0);
    expect(Math.abs(tiles(e.x) - (post.route[0]![0] + 0.5))).toBeLessThan(0.15);
    const turned = tiles(e.x);
    run(state, 100);
    expect(tiles(e.x)).toBeGreaterThan(turned + 1);
  });

  it('alerting needs no sound: a pest with its back turned stays put through a miss and wakes when hit', () => {
    const index = ROSTER.snapjaw[1]!;
    const state = bench();
    const e = wake(state, index, 20.5, 18.5, WEST);
    // Behind it, beyond what it senses.
    stand(state, 23.5, 18.5, NORTH);
    run(state, 1, BTN.FIRE);
    expect(state.shots).toBe(1);
    run(state, 24);
    expect(e.mode).toBe(MODE.POST);
    state.player.angle = WEST;
    state.player.cooldown = 0;
    run(state, 1, BTN.FIRE);
    expect(e.hp).toBe(ENEMIES.snapjaw.hp - popper.damage);
    expect(e.mode).toBe(MODE.CHASE);
    expect([e.lastX, e.lastY]).toEqual([state.player.x, state.player.y]);
  });

  it('a pest never walks into the player, and the player is never pushed', () => {
    const index = ROSTER.gnatling[4]!;
    const state = bench();
    stand(state, 15.5, 14.5, EAST);
    wake(state, index);
    const keep = tiles(ENEMIES.gnatling.radius + PLAYER.radius);
    for (let f = 0; f < 600; f++) {
      stepFeatherstorm(state, []);
      const e = state.enemies[index]!;
      const gap = Math.hypot(tiles(e.x) - 15.5, tiles(e.y) - 14.5);
      expect(gap).toBeGreaterThan(keep - 0.08);
      if (state.phase !== 'play') break;
    }
    expect([tiles(state.player.x), tiles(state.player.y)]).toEqual([15.5, 14.5]);
  });
});

describe('walking', () => {
  it('slides along a wall rather than stopping at it', () => {
    const state = bench();
    const m = { x: toFixed(12.3), y: toFixed(14.5) };
    expect(slideMove(LEVEL, state.doorOpen, m, -toFixed(0.2), toFixed(0.1), PLAYER.radius)).toBe(true);
    expect(tiles(m.x)).toBeCloseTo(12.3, 3);
    expect(tiles(m.y)).toBeCloseTo(14.6, 3);
  });

  it('eases a walker that is a little off line into a doorway, and leaves one facing a wall alone', () => {
    const state = bench();
    state.doorOpen[doorAt(5, 6)] = DOOR.travel;
    // Heading east at the open hall door, 0.4 of a tile off its middle.
    const m = { x: toFixed(4.76), y: toFixed(6.9) };
    const step = toFixed(0.05);
    expect(slideMove(LEVEL, state.doorOpen, { ...m }, step, 0, PLAYER.radius)).toBe(false);
    let helped = 0;
    for (let f = 0; f < 60 && tiles(m.x) < 6.3; f++) {
      if (cornerHelp(LEVEL, state.doorOpen, m, step, 0, PLAYER.radius, PLAYER.nudge)) helped++;
      slideMove(LEVEL, state.doorOpen, m, step, 0, PLAYER.radius);
    }
    expect(tiles(m.x)).toBeGreaterThanOrEqual(6.3);
    expect(helped).toBeGreaterThan(0);
    expect(helped).toBeLessThan(10);
    // Facing brick there is nothing to ease into.
    const wall = { x: toFixed(4.76), y: toFixed(5.4) };
    expect(cornerHelp(LEVEL, state.doorOpen, wall, step, 0, PLAYER.radius, PLAYER.nudge)).toBe(false);
    // And a shut door is a wall.
    state.doorOpen[doorAt(5, 6)] = 0;
    expect(cornerHelp(LEVEL, state.doorOpen, { x: toFixed(4.76), y: toFixed(6.9) }, step, 0, PLAYER.radius, PLAYER.nudge)).toBe(false);
  });

  it('walks, backs up and sidesteps at the table speeds, slower on a diagonal', () => {
    const settle = 40;
    const speed = (b: number): number => {
      const state = bench();
      stand(state, 18.5, 16.5, EAST);
      run(state, settle, b);
      const p = state.player;
      const x0 = p.x;
      const y0 = p.y;
      run(state, 10, b);
      return Math.hypot(tiles(p.x - x0), tiles(p.y - y0)) / 10;
    };
    expect(speed(BTN.FWD)).toBeCloseTo(tiles(PLAYER.walk), 3);
    expect(speed(BTN.BACK)).toBeCloseTo(tiles(PLAYER.back), 3);
    expect(speed(BTN.LEFT)).toBeCloseTo(tiles(PLAYER.strafe), 3);
    expect(speed(BTN.FWD | BTN.RIGHT)).toBeLessThan(tiles(PLAYER.walk) * 1.05);
  });
});
