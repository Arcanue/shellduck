// The module as the engine sees it: the contract, the level's rules (doors, the gate and its valve
// wheel, the secret, pickups, the hatch, the cards), determinism and the golden replays, saves, and
// the layer and no-wall-clock rules.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import type { GameEvent, GameResultEvent, JsonValue } from '../../engine/contracts/index.js';
import { createRng, validateGame } from '../../engine/contracts/index.js';
import { canonicalHash, checkDeterminism, runSimulation, stateHash } from '../../engine/game/sim.js';
import { botGoal, featherstormBot } from './bot.js';
import { featherstorm } from './engine.js';
import { CHECKPOINT_STEPS, FEATHERSTORM_GOLDEN, LATCH_SCRIPT, checkGolden } from './golden.js';
import { WATERWORKS, validateLevel } from './level.js';
import { FEATHERSTORM_ID, FEATHERSTORM_META, FEATHERSTORM_SIM_ABI } from './meta.js';
import { CUE } from './module-cues.js';
import { deserializeFeatherstorm, serializeFeatherstorm } from './module-save.js';
import { ACHIEVEMENT, LEVEL, drainFeatherstorm, featherstormIdle, featherstormXp, initFeatherstorm, stepFeatherstorm } from './module-state.js';
import { hurtPlayer } from './sim-enemies.js';
import { AMMO, CARD_DELAY, DOOR, ENEMIES, LATCH, PLAYER, SCORE, START_HUSH, WEAPONS, W_CANNON, W_POPPER } from './sim-tuning.js';
import { BTN, BTN_START, MODE, SCHEME_HOLD, SCHEME_LATCH, SCHEME_UNKNOWN, isFsInput, type FsState } from './sim-types.js';
import { EAST, NORTH, SOUTH, WEST, bench, press, run, runUntil, stand, started, tiles } from './test-bench.js';

const bot = (level: 'easy' | 'normal' | 'hard' = 'normal') => ({ seats: [{ kind: 'bot' as const, name: 'Bot', level }] });
const cues = (events: readonly GameEvent[]): string[] => events.flatMap((e) => (e.type === 'cue' ? [e.cue] : []));
const door = (x: number, y: number): number => LEVEL.doorAt[y * LEVEL.w + x]!;
const pickup = (kind: string, x: number, y: number): number => LEVEL.pickups.findIndex((p) => p.kind === kind && p.x === x && p.y === y);

describe('featherstorm module', () => {
  it('passes the contract checks', () => {
    expect(validateGame(featherstorm)).toEqual([]);
    expect(featherstorm.meta).toBe(FEATHERSTORM_META);
    expect(featherstorm.meta.id).toBe(FEATHERSTORM_ID);
    expect(featherstorm.meta.simAbi).toBe(FEATHERSTORM_SIM_ABI);
    expect(featherstorm.meta.needsReleaseEvents).toBe(false);
    expect(featherstorm.meta.minTier).toBe('C');
    expect(featherstorm.meta.pixelModes).toEqual(['half']);
  });

  it('declares every cue and achievement it sends', () => {
    const declared = new Set<string>(featherstorm.events!.cues);
    for (const cue of Object.values(CUE)) expect(declared.has(cue), cue).toBe(true);
    const ids = new Set<string>(featherstorm.events!.achievements!.map((a) => a.id));
    for (const id of Object.values(ACHIEVEMENT)) expect(ids.has(id), id).toBe(true);
    const sent = new Set<string>();
    for (const seed of [1, 2]) for (const e of runSimulation({ game: featherstorm, seed, steps: 2400, opts: bot() }).events) if (e.event.type === 'cue') sent.add(e.event.cue);
    for (const cue of sent) expect(declared.has(cue) || cue.startsWith('game.'), cue).toBe(true);
    expect(sent.size).toBeGreaterThan(8);
  });
});

describe('the Waterworks', () => {
  it('is a sound level: finishable, the valve before the gate, the secret behind its reeds, nobody awake at the start', () => {
    expect(validateLevel(WATERWORKS)).toEqual([]);
    expect(WATERWORKS.doors.filter((d) => d.kind === 'gate')).toHaveLength(1);
    expect(WATERWORKS.doors.filter((d) => d.kind === 'secret')).toHaveLength(1);
    expect(WATERWORKS.pickups.filter((p) => p.kind === 'valve')).toHaveLength(1);
    expect(WATERWORKS.pickups.filter((p) => p.kind === 'cannon')).toHaveLength(1);
    expect(new Set(WATERWORKS.enemies.map((e) => e.kind))).toEqual(new Set(['gnatling', 'snapjaw', 'heron']));
    expect(WATERWORKS.zones.filter((z) => z.secret === true).map((z) => z.name)).toEqual(['Reed Cache']);
  });

  it('waits on the ready card for a key that moves or fires, and that key only starts the run', () => {
    const state = initFeatherstorm(1, {});
    expect(state.phase).toBe('ready');
    for (const b of [0, BTN.MAP, BTN.PAUSE, BTN.RESTART, BTN.TURN_L, BTN.TAP_STOP, BTN.WEAPON_2]) {
      stepFeatherstorm(state, press(b));
      expect(state.phase, `bit ${b}`).toBe('ready');
    }
    expect(BTN_START & BTN.TAP_FIRE).not.toBe(0);
    stepFeatherstorm(state, press(BTN.FIRE));
    expect(state.phase).toBe('play');
    expect(state.shots).toBe(0);
    expect(state.frame).toBe(0);
    const events = drainFeatherstorm(state);
    expect(events).toContainEqual({ type: 'music', track: 'bgm.action' });
    expect(events).toContainEqual({ type: 'stat', key: 'runs', delta: 1 });
  });

  it('opens a door on Use, lets a walker through, and shuts it again once the doorway is clear', () => {
    const state = bench();
    const d = door(5, 6);
    stand(state, 4.5, 6.5, EAST);
    run(state, 30, BTN.FWD);
    expect(tiles(state.player.x)).toBeLessThan(5 - tiles(PLAYER.radius) + 0.01);
    const events = run(state, 1, BTN.USE);
    expect(cues(events)).toContain(CUE.door);
    expect(state.doorMove[d]).toBe(1);
    run(state, DOOR.travel);
    expect(state.doorOpen[d]).toBe(DOOR.travel);
    expect(runUntil(state, (s) => tiles(s.player.x) > 6.5, 120, BTN.FWD)).toBeGreaterThan(0);
    stand(state, 8.5, 6.5, EAST);
    run(state, DOOR.hold + DOOR.travel + 2);
    expect(state.doorOpen[d]).toBe(0);
    // Use from too far away, or facing a wall, does nothing.
    stand(state, 3.0, 6.5, EAST);
    run(state, 1, BTN.USE);
    expect(state.doorMove[d]).toBe(0);
    stand(state, 4.5, 6.5, NORTH);
    run(state, 1, BTN.USE);
    expect(state.doorMove[d]).toBe(0);
  });

  it('never shuts a door on whoever stands in it', () => {
    const state = bench();
    const d = door(5, 6);
    stand(state, 4.5, 6.5, EAST);
    run(state, 1, BTN.USE);
    run(state, DOOR.travel);
    stand(state, 5.5, 6.5, EAST);
    run(state, DOOR.hold * 3);
    expect(state.doorOpen[d]).toBe(DOOR.travel);
    stand(state, 8.5, 6.5, EAST);
    run(state, DOOR.hold + DOOR.travel + 2);
    expect(state.doorOpen[d]).toBe(0);
  });

  it('keeps the sluice gate shut without the valve wheel, and turns it for good with it', () => {
    const state = bench();
    const g = door(18, 10);
    expect(LEVEL.doors[g]!.kind).toBe('gate');
    stand(state, 18.5, 9.5, SOUTH);
    let events = run(state, 1, BTN.USE);
    expect(cues(events)).toContain(CUE.locked);
    expect(state.message).toMatch(/needs a valve wheel/);
    run(state, 60, BTN.FWD);
    expect(state.doorOpen[g]).toBe(0);
    expect(tiles(state.player.y)).toBeLessThan(10);

    // The wheel is in the Filter Vault.
    stand(state, 25.5, 4.5, EAST);
    events = run(state, 1);
    expect(state.player.valve).toBe(true);
    expect(cues(events)).toContain(CUE.valve);
    stand(state, 18.5, 9.5, SOUTH);
    events = run(state, 1, BTN.USE);
    expect(cues(events)).toContain(CUE.gate);
    expect(runUntil(state, (s) => tiles(s.player.y) > 13.2, 200, BTN.FWD)).toBeGreaterThan(0);
    run(state, DOOR.hold * 3);
    expect(state.doorOpen[g]).toBe(DOOR.travel);
  });

  it('hides the Reed Cache behind loose reeds: found once, with points and an achievement', () => {
    const state = bench();
    const r = door(8, 4);
    expect(LEVEL.doors[r]!.kind).toBe('secret');
    stand(state, 8.5, 5.5, NORTH);
    run(state, 1, BTN.USE);
    expect(state.message).toMatch(/loose reeds/);
    const events: GameEvent[] = [];
    for (let f = 0; f < 200 && state.secrets === 0; f++) events.push(...run(state, 1, BTN.FWD));
    expect(state.secrets).toBe(1);
    expect(state.score).toBe(SCORE.secret);
    expect(state.message).toMatch(/A secret: the Reed Cache/);
    expect(events).toContainEqual({ type: 'achievement', id: ACHIEVEMENT.secret });
    expect(cues(events)).toContain(CUE.secret);
    // Leaving and coming back does not count twice.
    stand(state, 8.5, 6.5, NORTH);
    run(state, 2);
    stand(state, 8.5, 2.5, NORTH);
    run(state, 2);
    expect(state.secrets).toBe(1);
    expect(state.score).toBe(SCORE.secret);
  });

  it('picks things up by walking over them, and leaves what would be wasted', () => {
    const state = bench();
    const p = state.player;
    // Bread: not at full fluff, then 25 back, never above the top.
    stand(state, 9.5, 7.5);
    run(state, 2);
    expect(state.taken[pickup('bread', 9, 7)]).toBe(false);
    p.hp = 50;
    run(state, 1);
    expect(p.hp).toBe(50 + AMMO.bread);
    expect(state.taken[pickup('bread', 9, 7)]).toBe(true);
    p.hp = 90;
    stand(state, 6.5, 2.5);
    run(state, 1);
    expect(p.hp).toBe(PLAYER.maxHp);
    // A canister before the cannon is kept for later; the cannon comes loaded and in hand.
    stand(state, 10.5, 2.5);
    run(state, 1);
    expect(p.water).toBe(AMMO.canister);
    expect(state.message).toMatch(/yet to find/);
    expect(p.weapon).toBe(W_POPPER);
    stand(state, 16.5, 8.5);
    const events = run(state, 1);
    expect(p.hasCannon).toBe(true);
    expect(p.weapon).toBe(W_CANNON);
    expect(p.water).toBe(AMMO.cannonStart);
    expect(events).toContainEqual({ type: 'stat', key: 'pickup-cannon', delta: 1 });
    stand(state, 20.5, 9.5);
    run(state, 1);
    expect(p.water).toBe(WEAPONS[W_CANNON]!.capacity);
    // A full tank leaves the next canister where it is.
    stand(state, 12.5, 13.5);
    run(state, 2);
    expect(state.taken[pickup('canister', 12, 13)]).toBe(false);
    // The golden crumb is points.
    const before = state.score;
    stand(state, 8.5, 1.5);
    run(state, 1);
    expect(state.score - before).toBeGreaterThanOrEqual(SCORE.crumb);
  });

  it('switches blasters only once the second one is found', () => {
    const state = bench();
    stand(state, 3.5, 5.5);
    run(state, 1, BTN.WEAPON_2);
    expect(state.player.weapon).toBe(W_POPPER);
    expect(state.message).toMatch(/No second blaster/);
    run(state, 1, BTN.WEAPON_NEXT);
    expect(state.player.weapon).toBe(W_POPPER);
    state.player.hasCannon = true;
    expect(cues(run(state, 1, BTN.WEAPON_NEXT))).toContain(CUE.swap);
    expect(state.player.weapon).toBe(W_CANNON);
    run(state, 1, BTN.WEAPON_1);
    expect(state.player.weapon).toBe(W_POPPER);
    run(state, 1, BTN.WEAPON_2);
    expect(state.player.weapon).toBe(W_CANNON);
  });

  it('ends at the outflow hatch on Use: the score, the result and the achievements', () => {
    const state = bench();
    state.player.hp = 80;
    state.secrets = 1;
    stand(state, 19.5, 18.5, SOUTH);
    run(state, 119);
    const events = run(state, 1, BTN.USE);
    expect(state.phase).toBe('won');
    const seconds = 2;
    const score = SCORE.finish + (LEVEL.parSeconds - seconds) * SCORE.perSecondUnderPar + 80 * SCORE.perHp;
    expect(state.score).toBe(score);
    const result = events.find((e): e is GameResultEvent => e.type === 'result')!;
    expect(result).toEqual({ type: 'result', outcome: 'win', scores: [score], stats: { pops: 0, enemies: 9, secrets: 1, seconds, underPar: 1, hp: 80, shots: 0, hits: 0 } });
    expect(cues(events)).toContain(CUE.win);
    expect(events).toContainEqual({ type: 'music', track: null });
    const earned = events.flatMap((e) => (e.type === 'achievement' ? [e.id] : []));
    expect(earned).toEqual([ACHIEVEMENT.quick, ACHIEVEMENT.dry]);
    // The card holds for a moment, then a press of Fire starts the level again with the best score kept.
    run(state, CARD_DELAY - 3);
    run(state, 1, BTN.FIRE);
    expect(state.phase).toBe('won');
    run(state, 2);
    const again = run(state, 1, BTN.FIRE);
    expect(state.phase).toBe('ready');
    expect(state.run).toBe(1);
    expect(state.best).toBe(score);
    expect(again.filter((e) => e.type === 'result')).toHaveLength(0);
  });

  it('ends soaked when the fluff runs out: a loss, reported once', () => {
    const state = bench();
    stand(state, 3.5, 5.5);
    hurtPlayer(state, 30, 0, 0);
    expect(state.player.hp).toBe(PLAYER.maxHp - 30);
    hurtPlayer(state, 500, 0, 0);
    expect(state.player.hp).toBe(0);
    const events = [...drainFeatherstorm(state), ...run(state, 1)];
    expect(state.phase).toBe('lost');
    expect(cues(events)).toContain(CUE.hurt);
    expect(cues(events)).toContain(CUE.lose);
    expect(events.filter((e) => e.type === 'result')).toEqual([expect.objectContaining({ outcome: 'loss' })]);
    expect(run(state, CARD_DELAY + 5).filter((e) => e.type === 'result')).toHaveLength(0);
    run(state, 1, BTN.USE);
    expect(state.phase).toBe('ready');
    expect(state.player.hp).toBe(PLAYER.maxHp);
  });

  it('a fire key still held when a run ends answers neither the end card nor the start card', () => {
    for (const end of ['lost', 'won'] as const) {
      const state = bench();
      run(state, 60, BTN.FIRE | BTN.FWD);
      state.phase = end;
      state.endT = 0;
      // Held for ten seconds: the card stays for as long.
      run(state, 600, BTN.FIRE | BTN.FWD);
      expect(state.phase, end).toBe(end);
      expect(state.endT, end).toBe(600);
      // Let go for one step, pressed again: the start card, which the same press does not skip either.
      run(state, 1);
      run(state, 1, BTN.FIRE);
      expect(state.phase, end).toBe('ready');
      run(state, 600, BTN.FIRE | BTN.FWD);
      expect(state.phase, end).toBe('ready');
      run(state, 1);
      run(state, 1, BTN.FIRE);
      expect(state.phase, end).toBe('play');
    }
  });

  it('nor does one that a terminal without key releases repeats', () => {
    const L = BTN.LATCH;
    const state = bench();
    /** A key held on such a terminal: a press, a wait of `first` steps, then a repeat every `every`. */
    const holdFire = (steps: number, first: number, every: number): void => {
      for (let i = 0; i < steps; i++) run(state, 1, L | (i === 0 || (i >= first && (i - first) % every === 0) ? BTN.TAP_FIRE : 0));
    };
    holdFire(40, 24, 5);
    state.phase = 'lost';
    state.endT = 0;
    holdFire(600, 0, 5);
    expect(state.phase).toBe('lost');
    // A fifth of a second without it is letting go. The next press goes on, and held it stops at the start card.
    run(state, 12, L);
    holdFire(300, 24, 5);
    expect(state.phase).toBe('ready');
    run(state, 12, L);
    run(state, 1, L | BTN.TAP_FIRE);
    expect(state.phase).toBe('play');
  });

  it('takes a click on the pause card for Go on or Start again, and only while it is up', () => {
    const state = started();
    run(state, 30, BTN.FWD);
    run(state, 1, BTN.CLICK_AGAIN | BTN.CLICK_GO);
    expect([state.phase, state.paused, state.run]).toEqual(['play', false, 0]);
    run(state, 1, BTN.PAUSE);
    // The click that goes on is not a shot, however long the button is down for it.
    const crumbs = state.player.crumbs;
    expect(cues(run(state, 1, BTN.CLICK_GO | BTN.FIRE))).toEqual(['game.resume']);
    run(state, 8, BTN.FIRE);
    run(state, 20);
    expect([state.paused, state.player.crumbs]).toEqual([false, crumbs]);
    run(state, 1, BTN.PAUSE);
    const events = run(state, 1, BTN.CLICK_AGAIN | BTN.FIRE);
    expect(events.filter((e) => e.type === 'result')).toEqual([expect.objectContaining({ outcome: 'abandoned' })]);
    run(state, 30, BTN.FIRE);
    expect([state.phase, state.run, state.paused]).toEqual(['ready', 1, false]);
  });

  it('restarts mid-run only from the pause card, and reports the run it cut short', () => {
    const state = started();
    run(state, 30, BTN.FWD);
    expect(run(state, 1, BTN.RESTART).filter((e) => e.type === 'result')).toHaveLength(0);
    expect(state.run).toBe(0);
    run(state, 1, BTN.PAUSE);
    const events = run(state, 1, BTN.RESTART);
    expect(events.filter((e) => e.type === 'result')).toEqual([expect.objectContaining({ outcome: 'abandoned' })]);
    expect(state.run).toBe(1);
    expect(state.phase).toBe('ready');
    expect(state.paused).toBe(false);
  });

  it('pauses on P: nothing moves, the host may stop ticking, and P resumes where it stopped', () => {
    const state = started(5);
    run(state, 200, BTN.FWD);
    expect(featherstormIdle(state)).toBe(false);
    expect(cues(run(state, 1, BTN.PAUSE))).toEqual(['game.pause']);
    expect(featherstormIdle(state)).toBe(true);
    const frozen = canonicalHash(state);
    run(state, 300);
    run(state, 50, BTN.FWD | BTN.FIRE);
    expect(canonicalHash(state)).toBe(frozen);
    // The same run, never paused, is where this one is after resuming.
    const twin = started(5);
    run(twin, 200, BTN.FWD);
    run(twin, 1);
    expect(cues(run(state, 1, BTN.PAUSE))).toEqual(['game.resume']);
    run(state, 100, BTN.FWD);
    run(twin, 100, BTN.FWD);
    expect({ ...state, paused: false }).toEqual({ ...twin, paused: false });
  });

  it.each([
    [{ type: 'result', outcome: 'abandoned', scores: [900], stats: { pops: 9 } }, 0],
    [{ type: 'result', outcome: 'loss', scores: [0], stats: { pops: 0 } }, 0],
    [{ type: 'result', outcome: 'loss', scores: [400], stats: { pops: 3 } }, 6],
    [{ type: 'result', outcome: 'loss', scores: [900], stats: { pops: 9 } }, 15],
    [{ type: 'result', outcome: 'win', scores: [2000], stats: { pops: 0, secrets: 0, underPar: 0 } }, 40],
    [{ type: 'result', outcome: 'win', scores: [4500], stats: { pops: 9, secrets: 1, underPar: 1 } }, 40 + 27 + 10 + 15],
  ] as const)('XP for %j is %i', (result, xp) => {
    expect(featherstormXp(result as unknown as GameResultEvent)).toBe(xp);
    expect(featherstorm.events!.xpFor?.(result as unknown as GameResultEvent)).toBe(xp);
  });
});

describe('the latch scheme in the simulation (terminals without key release)', () => {
  const L = BTN.LATCH;

  it('remembers which scheme the last input came from', () => {
    const state = initFeatherstorm(1, {});
    // Nobody has said yet; a step without input does not say either.
    expect(state.scheme).toBe(SCHEME_UNKNOWN);
    stepFeatherstorm(state, []);
    expect(state.scheme).toBe(SCHEME_UNKNOWN);
    stepFeatherstorm(state, press(L));
    expect(state.scheme).toBe(SCHEME_LATCH);
    expect(state.phase).toBe('ready');
    stepFeatherstorm(state, []);
    expect(state.scheme).toBe(SCHEME_LATCH);
    stepFeatherstorm(state, press(BTN.FWD));
    expect(state.scheme).toBe(SCHEME_HOLD);
    // An input that does nothing still says which keyboard it came from.
    const other = initFeatherstorm(1, {});
    stepFeatherstorm(other, press(0));
    expect(other.scheme).toBe(SCHEME_HOLD);
    expect(other.phase).toBe('ready');
  });

  it('keeps the scheme over a restart: the next ready card shows the same keys', () => {
    for (const [bit, scheme] of [[L, SCHEME_LATCH], [0, SCHEME_HOLD]] as const) {
      const state = initFeatherstorm(1, {});
      run(state, 1, bit | BTN.USE);
      expect(state.phase).toBe('play');
      run(state, 1, bit | BTN.PAUSE);
      run(state, 1, bit | BTN.RESTART);
      expect(state.phase).toBe('ready');
      expect(state.run).toBe(1);
      expect(state.scheme).toBe(scheme);
      // With no further input at all.
      run(state, 30);
      expect(state.scheme).toBe(scheme);
    }
  });

  it('the W that starts a run goes on walking, as a held W would; Space only starts it', () => {
    const walk = initFeatherstorm(1, {});
    run(walk, 1, L | BTN.TAP_FWD);
    expect(walk.phase).toBe('play');
    expect(walk.player.latchMove).toBe(1);
    const x0 = walk.player.x;
    run(walk, 30);
    expect(walk.player.x).toBeGreaterThan(x0 + 20 * PLAYER.walk);
    const back = initFeatherstorm(1, {});
    run(back, 1, L | BTN.TAP_BACK);
    expect(back.player.latchMove).toBe(-1);
    const fire = initFeatherstorm(1, {});
    const events = run(fire, 1, L | BTN.TAP_FIRE);
    expect(fire.phase).toBe('play');
    expect(fire.player.latchMove).toBe(0);
    expect(fire.player.crumbs).toBe(WEAPONS[0]!.capacity);
    expect(events.filter((e) => e.type === 'cue')).toEqual([]);
    run(fire, 30);
    expect(fire.player.x).toBe(x0);
    expect(fire.player.crumbs).toBe(WEAPONS[0]!.capacity);
  });

  it('a click or a tap on Space that starts the run spends no crumb; held on, it fires', () => {
    // A tap: the button is down for a tenth of a second.
    const tap = initFeatherstorm(1, {});
    const tapped = [...run(tap, 6, BTN.FIRE), ...run(tap, 40)];
    expect(tap.phase).toBe('play');
    expect(tap.player.crumbs).toBe(WEAPONS[0]!.capacity);
    expect(tapped.filter((e) => e.type === 'cue')).toEqual([]);
    // The next press fires at once.
    run(tap, 1, BTN.FIRE);
    expect(tap.player.crumbs).toBe(WEAPONS[0]!.capacity - 1);
    // Held: quiet for START_HUSH frames, then it fires.
    const held = initFeatherstorm(1, {});
    run(held, START_HUSH, BTN.FIRE);
    expect(held.player.crumbs).toBe(WEAPONS[0]!.capacity);
    run(held, 2, BTN.FIRE);
    expect(held.player.crumbs).toBe(WEAPONS[0]!.capacity - 1);
    expect(START_HUSH).toBeLessThan(CARD_DELAY);
  });

  it('walks on after one tap until the stop key, and S stops before it backs up', () => {
    const state = bench();
    stand(state, 13.5, 16.5, EAST);
    run(state, 1, L | BTN.TAP_FWD);
    run(state, 99);
    expect(tiles(state.player.x)).toBeGreaterThan(13.5 + 95 * tiles(PLAYER.walk));
    run(state, 1, L | BTN.TAP_STOP);
    run(state, 30);
    const stopped = state.player.x;
    run(state, 30);
    expect(state.player.x).toBe(stopped);
    expect([state.player.vx, state.player.vy]).toEqual([0, 0]);
    // S: first a stop, then backwards.
    run(state, 1, L | BTN.TAP_FWD);
    run(state, 20);
    run(state, 1, L | BTN.TAP_BACK);
    expect(state.player.latchMove).toBe(0);
    run(state, 1, L | BTN.TAP_BACK);
    expect(state.player.latchMove).toBe(-1);
    const from = state.player.x;
    run(state, 60);
    expect(state.player.x).toBeLessThan(from);
    // A wall stops a latched walk without ending it; the stop key does.
    run(state, 1, L | BTN.TAP_FWD);
    run(state, 400);
    expect(tiles(state.player.x)).toBeCloseTo(26 - tiles(PLAYER.radius), 1);
    expect(state.player.latchMove).toBe(1);
  });

  it('aims by a quarter of a turn step per tap, at once, and slowly while an aim key is held', () => {
    const state = bench();
    stand(state, 18.5, 16.5, EAST);
    run(state, 1, L | BTN.TAP_AIM_R);
    expect(state.player.angle).toBe(LATCH.aimTap);
    expect(state.player.turnPending).toBe(0);
    run(state, 1, L | BTN.TAP_AIM_R);
    run(state, 1, L | BTN.TAP_AIM_R);
    run(state, 1, L | BTN.TAP_AIM_R);
    expect(state.player.angle).toBe(LATCH.turnTap);
    for (let i = 0; i < 5; i++) run(state, 1, L | BTN.TAP_AIM_L);
    expect(state.player.angle).toBe(4096 - LATCH.aimTap);
    // Both at once cancel.
    run(state, 1, L | BTN.TAP_AIM_L | BTN.TAP_AIM_R);
    expect(state.player.angle).toBe(4096 - LATCH.aimTap);
    // Held (the hold scheme): a slow, even turn.
    stand(state, 18.5, 16.5, EAST);
    run(state, 10, BTN.AIM_R);
    expect(state.player.angle).toBe(10 * PLAYER.turnAim);
    run(state, 20, BTN.AIM_L);
    expect(state.player.angle).toBe(4096 - 10 * PLAYER.turnAim);
    expect(PLAYER.turnAim * 4).toBeLessThan(PLAYER.turnHold);
    // Fine enough for a Heron across the Basin: half a tap is well inside what the Popper forgives at 11 tiles.
    const forgiven = Math.atan2(tiles(ENEMIES.heron.radius + WEAPONS[W_POPPER]!.spread), tiles(ENEMIES.heron.attackRange));
    expect(((LATCH.aimTap / 2) / 4096) * 2 * Math.PI).toBeLessThan(forgiven / 2);
    expect(((LATCH.turnTap / 2) / 4096) * 2 * Math.PI).toBeGreaterThan(forgiven);
  });

  it('turns by exact steps: sixteen taps are a quarter turn, however fast they come', () => {
    expect(LATCH.turnTap * 16).toBe(1024);
    const state = bench();
    stand(state, 18.5, 16.5, EAST);
    for (let i = 0; i < 16; i++) {
      run(state, 1, L | BTN.TAP_TURN_R);
      run(state, 3);
    }
    run(state, 10);
    expect(state.player.angle).toBe(SOUTH);
    for (let i = 0; i < 32; i++) {
      run(state, 1, L | BTN.TAP_TURN_L);
      run(state, 5);
    }
    run(state, 10);
    expect(state.player.angle).toBe(NORTH);
    // A held key repeats at about 30 a second: the turn keeps up and stops within a tap of the release.
    stand(state, 18.5, 16.5, EAST);
    for (let i = 0; i < 30; i++) {
      run(state, 1, L | BTN.TAP_TURN_R);
      run(state, 1);
    }
    run(state, 12);
    expect(state.player.turnPending).toBe(0);
    expect(state.player.angle % 16).toBe(0);
    expect(state.player.angle).toBeGreaterThan(900);
  });

  it('sidesteps a fixed stride per tap', () => {
    const state = bench();
    stand(state, 18.5, 16.5, EAST);
    run(state, 1, L | BTN.TAP_RIGHT);
    run(state, 60);
    const stride = tiles(state.player.y) - 16.5;
    expect(stride).toBeGreaterThan(0.5);
    expect(stride).toBeLessThan(0.8);
    expect(tiles(state.player.x)).toBe(18.5);
    run(state, 1, L | BTN.TAP_LEFT);
    run(state, 60);
    expect(tiles(state.player.y)).toBeCloseTo(16.5, 2);
  });

  it('fires a tapped crumb as soon as the Popper is ready, and a tapped stream for a moment', () => {
    const state = bench();
    stand(state, 18.5, 16.5, EAST);
    run(state, 1, L | BTN.TAP_FIRE);
    expect(state.shots).toBe(1);
    // A second tap during the cooldown waits for it instead of being lost.
    run(state, 8);
    run(state, 1, L | BTN.TAP_FIRE);
    expect(state.shots).toBe(1);
    run(state, LATCH.fireBuffer);
    expect(state.shots).toBe(2);
    run(state, 60);
    expect(state.shots).toBe(2);
    state.player.hasCannon = true;
    state.player.water = 40;
    run(state, 1, L | BTN.WEAPON_2);
    run(state, 20);
    const before = state.shots;
    run(state, 1, L | BTN.TAP_FIRE);
    run(state, 60);
    const ticks = state.shots - before;
    expect(ticks).toBeGreaterThanOrEqual(4);
    expect(ticks).toBeLessThanOrEqual(Math.ceil(LATCH.streamFrames / WEAPONS[W_CANNON]!.cooldown) + 1);
  });

  it('clamps a mouse turn to what one step may turn', () => {
    const state = bench();
    stand(state, 18.5, 16.5, EAST);
    run(state, 1, 0, 5000);
    expect(state.player.angle).toBe(PLAYER.turnInputMax);
    run(state, 1, 0, -100);
    expect(state.player.angle).toBe(PLAYER.turnInputMax - 100);
    stand(state, 18.5, 16.5, WEST);
    run(state, 1, 0, -5000);
    expect(state.player.angle).toBe(WEST - PLAYER.turnInputMax);
  });

  it('ignores inputs that are not well formed', () => {
    expect(isFsInput({ b: BTN.FWD, t: 0 })).toBe(true);
    expect(isFsInput({ b: -1, t: 0 })).toBe(false);
    expect(isFsInput({ b: 1 << 30, t: 0 })).toBe(false);
    expect(isFsInput({ b: 1.5, t: 0 })).toBe(false);
    expect(isFsInput({ b: 1, t: 99999 })).toBe(false);
    expect(isFsInput(null)).toBe(false);
    const state = started();
    const twin = started();
    stepFeatherstorm(state, [{ player: 0, input: null as never }, { player: 0, input: { b: 'x', t: Number.NaN } as never }, { player: 1, input: { b: BTN.FIRE, t: 0 } }]);
    stepFeatherstorm(twin, press(0));
    expect(state.shots).toBe(0);
    expect(canonicalHash(state)).toBe(canonicalHash(twin));
  });
});

describe('the autopilot', () => {
  it.each([1, 2, 3, 7, 99, 0xbeef])('finishes the level on seed %i: the secret, the valve wheel, every pest', (seed) => {
    const r = runSimulation({ game: featherstorm, seed, steps: 3600, opts: bot() });
    const st = r.state;
    expect(st.phase).toBe('won');
    expect(st.secrets).toBe(1);
    expect(st.pops).toBe(LEVEL.enemies.length);
    expect(st.enemies.every((e) => e.mode === MODE.GONE)).toBe(true);
    expect(st.frame).toBeLessThan(LEVEL.parSeconds * 60);
    const result = r.events.map((e) => e.event).find((e): e is GameResultEvent => e.type === 'result')!;
    expect(result.outcome).toBe('win');
    expect(result.stats).toMatchObject({ pops: 9, secrets: 1, underPar: 1 });
    const sent = new Set(r.events.flatMap((e) => (e.event.type === 'cue' ? [e.event.cue] : [])));
    expect(sent.has(CUE.popper)).toBe(true);
    expect(sent.has(CUE.valve) && sent.has(CUE.gate) && sent.has(CUE.secret) && sent.has(CUE.win)).toBe(true);
  });

  it('uses both blasters: the Squirt Cannon once a pest is close and there is water', () => {
    const squirts = [1, 2, 3, 7, 99, 0xbeef].map((seed) => runSimulation({ game: featherstorm, seed, steps: 2400, opts: bot() }).events.filter((e) => e.event.type === 'cue' && e.event.cue === CUE.squirt).length);
    expect(squirts.filter((n) => n > 0).length).toBeGreaterThanOrEqual(2);
  });

  it('does not change the state it looks at, and waits while paused or on a card', () => {
    const rng = createRng(1);
    const st = runSimulation({ game: featherstorm, seed: 4, steps: 700, opts: bot() }).state;
    expect(st.phase).toBe('play');
    const before = canonicalHash(st);
    for (const level of ['easy', 'normal', 'hard'] as const) featherstormBot(st, 0, level, rng);
    botGoal(st, LEVEL);
    expect(canonicalHash(st)).toBe(before);
    st.paused = true;
    expect(featherstormBot(st, 0, 'normal', rng)).toBeNull();
    st.paused = false;
    expect(featherstormBot(st, 1, 'normal', rng)).toBeNull();
    st.phase = 'won';
    expect(featherstormBot(st, 0, 'normal', rng)).toBeNull();
    expect(featherstormBot(initFeatherstorm(1, {}), 0, 'normal', rng)).toMatchObject({ b: BTN.FWD });
  });
});

describe('determinism', () => {
  it('the same seed and inputs give the same hash after every step', () => {
    expect(checkDeterminism({ game: featherstorm, seed: 11, steps: 2400, opts: bot() })).toEqual({ ok: true });
    expect(checkDeterminism({ game: featherstorm, seed: 3, steps: 1200, inputs: LATCH_SCRIPT })).toEqual({ ok: true });
  });

  it('a recorded run replays from its inputs alone', () => {
    const first = runSimulation({ game: featherstorm, seed: 21, steps: 2400, opts: bot(), hashEvery: 300 });
    const script = first.inputs.flatMap((list, frame) => list.map((si) => ({ frame, player: si.player, input: si.input })));
    const again = runSimulation({ game: featherstorm, seed: 21, steps: 2400, inputs: script, bots: false, hashEvery: 300 });
    expect(again.hashes).toEqual(first.hashes);
    expect(again.hash).toBe(first.hash);
    expect(again.state.phase).toBe('won');
  });

  it('different seeds differ, and the viewport never matters', () => {
    const a = runSimulation({ game: featherstorm, seed: 1, steps: 900, opts: bot() });
    const b = runSimulation({ game: featherstorm, seed: 2, steps: 900, opts: bot() });
    expect(a.hash).not.toBe(b.hash);
    const wide = runSimulation({ game: featherstorm, seed: 1, steps: 900, opts: { ...bot(), viewport: { width: 200, height: 60 } } });
    expect(wide.hash).toBe(a.hash);
  });

  it('keeps wall clocks, Math.random and float trigonometry out of everything the simulation runs', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const sim = ['level.ts', 'sim-tuning.ts', 'sim-grid.ts', 'sim-types.ts', 'sim-weapons.ts', 'sim-enemies.ts', 'module-state.ts', 'module-save.ts', 'bot.ts', 'module-cues.ts', 'meta.ts'];
    for (const file of sim) {
      const text = readFileSync(join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      for (const banned of ['Date.now', 'performance.now', 'Math.random', 'new Date', 'Math.sin', 'Math.cos', 'Math.atan', 'Math.sqrt', 'Math.hypot', 'Math.tan', 'setTimeout', 'process.hrtime']) {
        expect(text.includes(banned), `${file}: ${banned}`).toBe(false);
      }
    }
    // The renderer may use floats, but takes no clock of its own either: time comes in through ctx.
    for (const file of ['surface-render.ts', 'surface-world.ts', 'surface-hud.ts', 'raycast.ts', 'detail.ts', 'demo.ts', 'palette.ts', 'textures.ts', 'sprites.ts', 'module-keymap.ts']) {
      const text = readFileSync(join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      for (const banned of ['Date.now', 'performance.now', 'Math.random', 'new Date', 'setTimeout', 'process.hrtime']) expect(text.includes(banned), `${file}: ${banned}`).toBe(false);
    }
  });
});

describe('golden replays', () => {
  it('replay to their pinned hashes and endings under this runtime', () => {
    expect(FEATHERSTORM_GOLDEN.length).toBeGreaterThanOrEqual(3);
    for (const g of FEATHERSTORM_GOLDEN) expect(g.hashes.length, g.name).toBe(g.steps / CHECKPOINT_STEPS);
    expect(FEATHERSTORM_GOLDEN.filter((g) => g.ends.phase === 'won').length).toBeGreaterThanOrEqual(3);
    expect(checkGolden()).toEqual([]);
  });
});

describe('saves', () => {
  const roundTrip = (v: JsonValue | null): JsonValue => JSON.parse(JSON.stringify(v)) as JsonValue;
  const midRun = (steps: number, seed = 12): FsState => {
    const r = runSimulation({ game: featherstorm, seed, steps, opts: bot() });
    expect(r.state.phase).toBe('play');
    return r.state;
  };

  it('has nothing worth saving on the ready card or an end card', () => {
    const st = initFeatherstorm(1, {});
    expect(serializeFeatherstorm(st)).toBeNull();
    expect(serializeFeatherstorm(runSimulation({ game: featherstorm, seed: 1, steps: 2400, opts: bot() }).state)).toBeNull();
  });

  it.each([120, 400, 800, 1100, 1500, 1900])('restores the identical state at step %i (mid-fight, doors moving, mud in the air)', (steps) => {
    const st = midRun(steps);
    const saved = roundTrip(serializeFeatherstorm(st));
    const back = deserializeFeatherstorm(saved);
    // The one difference is the music event that tells the host to start the track again.
    expect(drainFeatherstorm(back)).toEqual([{ type: 'music', track: 'bgm.action' }]);
    expect(back).toEqual(st);
    expect(stateHash(featherstorm, back)).toBe(stateHash(featherstorm, st));
    expect(roundTrip(serializeFeatherstorm(back))).toEqual(saved);
    // And it has the same future: both finish the level the same way.
    const rngA = createRng(9);
    const rngB = createRng(9);
    for (let i = 0; i < 2400 - steps; i++) {
      const a = featherstormBot(st, 0, 'normal', rngA);
      const b = featherstormBot(back, 0, 'normal', rngB);
      expect(b).toEqual(a);
      stepFeatherstorm(st, a === null ? [] : [{ player: 0, input: a }]);
      stepFeatherstorm(back, b === null ? [] : [{ player: 0, input: b }]);
      expect(drainFeatherstorm(back)).toEqual(drainFeatherstorm(st));
    }
    expect(back.phase).toBe('won');
    expect(canonicalHash(back)).toBe(canonicalHash(st));
  });

  it('restores a paused run paused, with its map open and its scheme', () => {
    const st = midRun(600);
    run(st, 1, BTN.LATCH | BTN.MAP);
    run(st, 1, BTN.LATCH | BTN.PAUSE);
    expect([st.paused, st.mapOpen, st.scheme]).toEqual([true, true, SCHEME_LATCH]);
    const back = featherstorm.deserialize!(roundTrip(featherstorm.serialize!(st)));
    drainFeatherstorm(back);
    expect(back).toEqual(st);
    expect([back.paused, back.mapOpen, back.scheme]).toEqual([true, true, SCHEME_LATCH]);
    // Unpausing either continues the same run.
    run(st, 1, BTN.LATCH | BTN.PAUSE);
    run(back, 1, BTN.LATCH | BTN.PAUSE);
    run(st, 120, BTN.LATCH);
    run(back, 120, BTN.LATCH);
    expect(back).toEqual(st);
  });

  it('rejects malformed saves instead of building a state the simulation could choke on', () => {
    const good = roundTrip(serializeFeatherstorm(midRun(900))) as { [k: string]: JsonValue };
    expect(() => deserializeFeatherstorm(good)).not.toThrow();
    const player = good['player'] as number[];
    const enemies = good['enemies'] as number[][];
    const withPlayer = (i: number, v: JsonValue): JsonValue => ({ ...good, player: player.map((x, k) => (k === i ? v : x)) as JsonValue });
    const withEnemy = (i: number, v: JsonValue): JsonValue => ({ ...good, enemies: enemies.map((e, n) => (n === 0 ? e.map((x, k) => (k === i ? v : x)) : e)) as JsonValue });
    const bad: [string, JsonValue][] = [
      ['null', null],
      ['a number', 42],
      ['an array', [1, 2]],
      ['another level', { ...good, level: 'Somewhere Else' }],
      ['a negative seed', { ...good, seed: -1 }],
      ['a short rng', { ...good, rng: [1, 2, 3] }],
      ['a fractional frame', { ...good, frame: 1.5 }],
      ['paused as a string', { ...good, paused: 'yes' }],
      ['an unknown scheme', { ...good, scheme: 7 }],
      ['a scheme below unknown', { ...good, scheme: -2 }],
      ['a short player', { ...good, player: player.slice(0, 5) }],
      ['the player in a wall', withPlayer(0, 0)],
      ['the player off the map', withPlayer(1, 9999 * 65536)],
      ['an angle past a turn', withPlayer(2, 5000)],
      ['more fluff than the top', withPlayer(5, 1000)],
      ['a third weapon', withPlayer(6, 2)],
      ['more crumbs than the pocket', withPlayer(8, 99)],
      ['too many doors', { ...good, doorOpen: [...(good['doorOpen'] as number[]), 0] }],
      ['a door past its travel', { ...good, doorOpen: (good['doorOpen'] as number[]).map(() => 999) }],
      ['too few pickups', { ...good, taken: [1] }],
      ['too few enemies', { ...good, enemies: enemies.slice(1) }],
      ['an enemy of another kind', withEnemy(0, (enemies[0]![0]! + 1) % 3)],
      ['an enemy in a wall', withEnemy(1, 0)],
      ['an enemy mode that does not exist', withEnemy(5, 42)],
      ['a huge pile of pellets', { ...good, pellets: Array.from({ length: 500 }, () => [65536 * 3, 65536 * 6, 0, 0, 10, 10]) }],
      ['a pellet of NaN', { ...good, pellets: [[null, 0, 0, 0, 1, 1]] }],
      ['an effect of no kind', { ...good, fx: [[99, 0, 0, 0, 1]] }],
      ['a seen map of the wrong size', { ...good, seen: '0101' }],
      ['a seen map of other letters', { ...good, seen: 'x'.repeat((good['seen'] as string).length) }],
      ['a zone that does not exist', { ...good, zone: 99 }],
      ['more pops than pests gone', { ...good, pops: 9 }],
      ['secrets that do not add up', { ...good, secrets: 5 }],
      ['a negative score', { ...good, score: -5 }],
      ['a message that is not text', { ...good, message: 5 }],
      ['a very long message', { ...good, message: 'x'.repeat(5000) }],
    ];
    for (const [name, save] of bad) expect(() => deserializeFeatherstorm(save), name).toThrow();
  });
});

describe('layers', () => {
  it('reaches only the contracts, util and its own files from engine.ts and meta.ts', () => {
    const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
    const ENGINE = join(SRC, 'engine');
    const gameDir = join(SRC, 'games', FEATHERSTORM_ID);
    const imports = (file: string): string[] => {
      const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      return [...text.matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+)'/g)].map((m) => {
        const ts = resolve(dirname(file), m[1]!).replace(/\.js$/, '.ts');
        return existsSync(ts) ? ts : ts.replace(/\.ts$/, '.tsx');
      });
    };
    const seen = new Set<string>();
    const queue = [join(gameDir, 'engine.ts'), join(gameDir, 'meta.ts')];
    const problems: string[] = [];
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const target of imports(file)) {
        const rel = relative(ENGINE, target);
        if (rel.startsWith('contracts') || rel.startsWith('util')) continue;
        if (!relative(gameDir, target).startsWith('..')) {
          queue.push(target);
          continue;
        }
        problems.push(`${relative(SRC, file)} → ${relative(SRC, target)}`);
      }
    }
    expect(problems).toEqual([]);
    expect(seen.size).toBeGreaterThan(15);
    for (const file of seen) expect(/test-bench|golden|dev-play|\.test\./.test(file), file).toBe(false);
  });
});
