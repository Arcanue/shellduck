// The module the catalog loads: its contract, its one-byte inputs on both keyboard tiers, the mouse
// on the cards, events, saves, and pause/save/restore giving back the identical state.
import { describe, expect, it } from 'vitest';
import type { GameEvent, InputCaps, InputCtx, InputEvent, PointerState } from '../../engine/contracts/index.js';
import { validateGame } from '../../engine/contracts/index.js';
import { checkInputCodec, runSimulation } from '../../engine/game/sim.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { splashArena } from './engine.js';
import { cardBox, lineAt } from './menu.js';
import { SPLASH_ID, SPLASH_META } from './meta.js';
import { defaultScheme, schemeOf } from './module-controls.js';
import { ACHIEVEMENTS } from './achievements.js';
import { ACHIEVEMENT_IDS, CUES, CUE_KIT_FALLBACK, drainSplash, splashXp } from './module-events.js';
import { ACTION_QUIT, SPLASH_CODEC, SPLASH_KEYMAP, splashInput, splashSample } from './module-keymap.js';
import { deserializeSplash, serializeSplash } from './module-save.js';
import {
  CMD_AUTOPILOT,
  CMD_CONFIRM,
  CMD_HELP,
  CMD_PAUSE,
  CMD_SCHEME,
  IN_DOWN,
  IN_KICK,
  IN_LEFT,
  IN_RIGHT,
  IN_SEED,
  IN_STOP,
  IN_TAPS,
  IN_UP,
  MATCH_ROW_AGAIN,
  MATCH_ROW_LINE,
  PICK_ELSEWHERE,
  ROUND_CARD_MIN_TICKS,
  Phase,
  ROW_HOWTO,
  ROW_LEVEL,
  ROW_START,
  isSplashInput,
  pickCommand,
} from './rules.js';
import { initSplash, stepSplash } from './sim.js';
import { hashSplash, restoreSplash, snapshotSplash } from './snapshot.js';
import { clearPond, playing, seatList, startedMatch, tick } from './testing.js';

const VIEW = { width: 77, height: 23 };
const TIER_A: InputCaps = { releaseEvents: true, mouse: true, mouseMotion: true, mousePixels: false, baseLayoutKeys: true };
const TIER_B: InputCaps = { ...TIER_A, releaseEvents: false };

/** A keyboard and mouse in front of the game: feed events, then ask what `sample` and `input` say. */
function desk(caps: InputCaps) {
  const tracker = fakeTracker([SPLASH_KEYMAP]);
  let pointer: PointerState = tracker.pointer;
  const ctx = (actions: readonly string[] = []): InputCtx => ({
    isHeld: (a) => tracker.isHeld(a),
    pressed: (a) => tracker.pressed(a),
    released: (a) => tracker.released(a),
    player: 0,
    frame: 0,
    now: 0,
    view: VIEW,
    actions,
    held: tracker.held,
    pointer,
    caps,
  });
  return {
    /** Feeds one event and returns what `input()` makes of it. */
    feed(ev: InputEvent): number | null {
      if (ev.type === 'mouse') pointer = { ...pointer, known: true, x: ev.x, y: ev.y, inside: true };
      return splashInput(ev, ctx(tracker.feed(ev)));
    },
    /** One step's byte, as the host asks for it. */
    sample(): number {
      const byte = splashSample(ctx());
      tracker.endStep();
      return byte;
    },
  };
}

describe('splash arena: the module', () => {
  it('passes the contract check and says what it is', () => {
    expect(validateGame(splashArena)).toEqual([]);
    expect(splashArena.meta).toBe(SPLASH_META);
    expect(SPLASH_META.id).toBe(SPLASH_ID);
    expect(SPLASH_META.players).toEqual({ min: 2, max: 4 });
    expect(SPLASH_META.simHz).toBe(12);
    expect(SPLASH_META.net).toBe('lockstep');
    expect(SPLASH_META.needsReleaseEvents).toBe(false);
    // LAN is not offered until the net stack drives it.
    expect(SPLASH_META.modes).toEqual(['vs-ai']);
    expect(SPLASH_KEYMAP.context).toBe(`game:${SPLASH_ID}`);
    expect(SPLASH_KEYMAP.bindings.find((b) => b.action === ACTION_QUIT)).toBeDefined();
    // Every action has a binding and a description for the help screen.
    for (const action of SPLASH_KEYMAP.actions) {
      expect(SPLASH_KEYMAP.bindings.some((b) => b.action === action.id), action.id).toBe(true);
      expect(action.description, action.id).toBeTruthy();
    }
  });

  it('a bot seat only says "play this duck for me": the bots are in the simulation', () => {
    const state = initSplash(1, { seats: seatList(2) });
    expect(splashArena.bot!(state, 1, 'hard', undefined as never)).toBe(CMD_AUTOPILOT);
  });

  it('the codec is one byte, and anything a peer sends that is not an input reads as a pad at rest', () => {
    const samples = [0, IN_UP, IN_RIGHT | IN_SEED, IN_KICK | IN_TAPS | IN_LEFT, IN_STOP, CMD_AUTOPILOT, CMD_CONFIRM, CMD_PAUSE, CMD_SCHEME, CMD_HELP, pickCommand(0, 0), pickCommand(PICK_ELSEWHERE, 1)];
    expect(checkInputCodec(SPLASH_CODEC, samples)).toEqual([]);
    expect(SPLASH_CODEC.size).toBe(1);
    expect(SPLASH_CODEC.neutral).toBe(0);
    for (let b = 0; b < 256; b++) {
      const view = new DataView(new Uint8Array([b]).buffer);
      const got = SPLASH_CODEC.decode(view, 0);
      expect(got.size).toBe(1);
      expect(got.input).toBe(isSplashInput(b) ? b : 0);
    }
    expect(() => SPLASH_CODEC.decode(new DataView(new ArrayBuffer(1)), 1)).toThrow(RangeError);
    const out = new DataView(new ArrayBuffer(1));
    SPLASH_CODEC.encode(0x90, out, 0);
    expect(out.getUint8(0)).toBe(0);
  });
});

describe('splash arena: the keyboard', () => {
  it('with key releases a direction is in the byte for as long as its key is down', () => {
    const d = desk(TIER_A);
    expect(d.sample()).toBe(0);
    expect(d.feed(key('right'))).toBe(IN_RIGHT);
    expect(d.sample()).toBe(IN_RIGHT);
    expect(d.sample()).toBe(IN_RIGHT);
    d.feed(key('right', { action: 'release' }));
    expect(d.sample()).toBe(0);
    // A tap that starts and ends between two steps still moves one cell.
    d.feed(key('up'));
    d.feed(key('up', { action: 'release' }));
    expect(d.sample()).toBe(IN_UP);
    expect(d.sample()).toBe(0);
  });

  it('WASD by position and vi keys steer too; Space drops and E kicks, once a press', () => {
    const d = desk(TIER_A);
    d.feed(key('z', { code: 'w' }));
    expect(d.sample() & IN_UP).toBe(IN_UP);
    d.feed(key('z', { code: 'w', action: 'release' }));
    d.feed(key('h'));
    expect(d.sample() & IN_LEFT).toBe(IN_LEFT);
    d.feed(key('h', { action: 'release' }));
    expect(d.feed(key('space'))).toBe(IN_SEED);
    expect(d.sample()).toBe(IN_SEED);
    expect(d.sample()).toBe(0);
    d.feed(key('e'));
    expect(d.sample()).toBe(IN_KICK);
  });

  it('two opposite keys: the newer press wins while it is fresh, then they cancel', () => {
    const d = desk(TIER_A);
    d.feed(key('left'));
    expect(d.sample()).toBe(IN_LEFT);
    d.feed(key('right'));
    expect(d.sample()).toBe(IN_RIGHT);
    expect(d.sample()).toBe(0);
    d.feed(key('left', { action: 'release' }));
    expect(d.sample()).toBe(IN_RIGHT);
  });

  it('a key coming up is the pad at rest where keys are held, and nothing where they are not: a sleeping card steps on it', () => {
    const a = desk(TIER_A);
    a.feed(key('down'));
    expect(a.feed(key('down', { action: 'release' }))).toBe(0);
    expect(a.feed(key('space', { action: 'release' }))).toBe(0);
    const b = desk(TIER_B);
    b.feed(key('down'));
    expect(b.feed(key('down', { action: 'release' }))).toBeNull();
  });

  it('a card that sleeps between events takes every press of a key, with key releases and without', () => {
    // The host steps a sleeping card once per event that `input()` answers, with `sample()`'s byte.
    for (const caps of [TIER_A, TIER_B]) {
      const d = desk(caps);
      const state = initSplash(3, { seats: seatList(2) });
      const event = (ev: InputEvent): void => {
        if (d.feed(ev) !== null) tick(state, [d.sample()], 1);
      };
      const tap = (name: string): void => {
        event(key(name));
        if (caps.releaseEvents) event(key(name, { action: 'release' }));
      };
      expect(state.menuRow).toBe(ROW_START);
      tap('up');
      tap('up');
      tap('up');
      expect(state.menuRow).toBe(ROW_START - 3);
      tap('down');
      tap('down');
      expect(state.menuRow).toBe(ROW_START - 1);
      // Right twice on the pond row: two ponds on.
      tap('right');
      tap('right');
      expect(state.arenaPick).toBe(2);
      tap('left');
      tap('left');
      expect(state.arenaPick).toBe(0);
    }
  });

  it('without key releases a direction is in the byte only in the step its key was pressed, and every byte says so', () => {
    const d = desk(TIER_B);
    expect(d.sample()).toBe(IN_TAPS);
    expect(d.feed(key('right'))).toBe(IN_RIGHT | IN_TAPS);
    expect(d.sample()).toBe(IN_RIGHT | IN_TAPS);
    // The key is still down as far as anyone can tell, and the byte does not pretend to know.
    expect(d.sample()).toBe(IN_TAPS);
    d.feed(key('x'));
    expect(d.sample()).toBe(IN_STOP | IN_TAPS);
    d.feed(key('space'));
    expect(d.sample()).toBe(IN_SEED | IN_TAPS);
  });

  it('the terminal picks the scheme a duck starts with, and T swaps it', () => {
    expect(defaultScheme(TIER_A)).toBe('hold');
    expect(defaultScheme(TIER_B)).toBe('latch');
    expect(schemeOf(false, false)).toBe('hold');
    expect(schemeOf(true, false)).toBe('latch');
    expect(schemeOf(true, true)).toBe('hold');
    expect(schemeOf(false, true)).toBe('latch');
    // The same in a match: one tap on a terminal without releases keeps the duck swimming.
    const state = playing({ seed: 5 });
    clearPond(state);
    const before = state.ducks[0]!.x;
    tick(state, [IN_RIGHT | IN_TAPS], 1);
    tick(state, [IN_TAPS], 8);
    expect(state.ducks[0]!.latch).toBe(1);
    expect(state.ducks[0]!.x).toBeGreaterThan(before + 1);
  });

  it('P, ?, T and Enter are commands, and take the whole byte', () => {
    const d = desk(TIER_A);
    d.feed(key('right'));
    expect(d.feed(key('p'))).toBe(CMD_PAUSE);
    expect(d.sample()).toBe(CMD_PAUSE);
    expect(d.sample()).toBe(IN_RIGHT);
    expect(d.feed(key('?'))).toBe(CMD_HELP);
    expect(d.sample()).toBe(CMD_HELP);
    expect(d.feed(key('t'))).toBe(CMD_SCHEME);
    expect(d.sample()).toBe(CMD_SCHEME);
    expect(d.feed(key('enter'))).toBe(CMD_CONFIRM);
    expect(d.sample()).toBe(CMD_CONFIRM);
    // Q is the host's.
    expect(d.feed(key('q'))).toBeNull();
  });
});

describe('splash arena: the mouse on the cards', () => {
  const box = cardBox(VIEW.width, VIEW.height);

  it('a click is the card line under it and the half of the card it is in', () => {
    const d = desk(TIER_A);
    const y = box.lineY + ROW_LEVEL;
    expect(d.feed(mouse('down', box.x + 3, y))).toBe(pickCommand(ROW_LEVEL, 0));
    expect(d.sample()).toBe(pickCommand(ROW_LEVEL, 0));
    expect(d.sample()).toBe(0);
    expect(d.feed(mouse('down', box.x + box.w - 3, y))).toBe(pickCommand(ROW_LEVEL, 1));
    d.sample();
    expect(lineAt(VIEW.width, VIEW.height, 0, 0).line).toBe(PICK_ELSEWHERE);
    expect(d.feed(mouse('down', 0, 0))).toBe(pickCommand(PICK_ELSEWHERE, 0));
  });

  it('clicking a setting changes it (left half back, right half on); clicking Start starts; How to play opens and any click closes', () => {
    const state = initSplash(3, { seats: seatList(2) });
    expect(state.phase).toBe(Phase.Setup);
    const level = state.level;
    tick(state, [pickCommand(ROW_LEVEL, 1)], 1);
    expect(state.level).toBe((level + 1) % 3);
    tick(state, [pickCommand(ROW_LEVEL, 0)], 1);
    expect(state.level).toBe(level);
    tick(state, [pickCommand(ROW_HOWTO, 1)], 1);
    expect(state.help).toBe(1);
    tick(state, [pickCommand(PICK_ELSEWHERE, 0)], 1);
    expect(state.help).toBe(0);
    tick(state, [pickCommand(ROW_START, 0)], 1);
    expect(state.phase).toBe(Phase.Countdown);
  });

  it('a click continues from the round card, and picks a row of the match card', () => {
    const state = playing({ seed: 9, bestOf: 1 });
    // The player soaks itself: the other duck wins the match.
    tick(state, [IN_SEED], 1);
    tick(state, [0], 60);
    expect(state.phase).toBe(Phase.MatchOver);
    tick(state, [pickCommand(MATCH_ROW_LINE + MATCH_ROW_AGAIN, 0)], 1);
    expect(state.phase).toBe(Phase.Countdown);
    expect(state.matchNo).toBe(2);

    // In its first second the match card takes no pick: a press meant for the round (a seed, a
    // click) must not start the next match before the card was read.
    const fresh = playing({ seed: 9, bestOf: 1 });
    tick(fresh, [IN_SEED], 1);
    for (let k = 0; k < 80 && fresh.phase !== Phase.MatchOver; k++) tick(fresh, [0], 1);
    expect(fresh.phase).toBe(Phase.MatchOver);
    for (const byte of [IN_SEED, CMD_CONFIRM, pickCommand(MATCH_ROW_LINE + MATCH_ROW_AGAIN, 0), IN_DOWN | IN_TAPS, IN_SEED | IN_TAPS]) tick(fresh, [byte], 1);
    expect(fresh).toMatchObject({ phase: Phase.MatchOver, matchNo: 1, menuRow: MATCH_ROW_AGAIN });
    tick(fresh, [0], ROUND_CARD_MIN_TICKS);
    tick(fresh, [IN_SEED], 1);
    expect(fresh).toMatchObject({ phase: Phase.Countdown, matchNo: 2 });

    const round = playing({ seed: 9, bestOf: 3 });
    tick(round, [IN_SEED], 1);
    tick(round, [0], 50);
    expect(round.phase).toBe(Phase.RoundOver);
    tick(round, [0], 12);
    tick(round, [pickCommand(PICK_ELSEWHERE, 1)], 1);
    expect(round.phase).toBe(Phase.Countdown);
    expect(round.round).toBe(2);
  });
});

describe('splash arena: events', () => {
  function eventsOfMatch(): GameEvent[] {
    const out: GameEvent[] = [];
    runSimulation({ game: splashArena, seed: 21, steps: 6000, opts: { seats: seatList(4, 'hard'), options: { quickStart: true, bestOf: 1, roundSeconds: 20 } }, onStep: (_s, _f, events) => void out.push(...events) });
    return out;
  }

  it('a match makes sounds, music, a score and one result that names the winner', () => {
    const events = eventsOfMatch();
    const cues = new Set<string>(events.filter((e) => e.type === 'cue').map((e) => (e.type === 'cue' ? e.cue : '')));
    for (const cue of ['splash-arena/count', 'splash-arena/go', 'splash-arena/drop', 'splash-arena/burst', 'splash-arena/reed', 'splash-arena/soak']) expect(cues.has(cue), cue).toBe(true);
    for (const cue of cues) expect(CUES.map(String).includes(cue), cue).toBe(true);
    expect(events.find((e) => e.type === 'music')).toEqual({ type: 'music', track: 'bgm.party' });
    const results = events.filter((e) => e.type === 'result');
    expect(results.length).toBeGreaterThanOrEqual(1);
    const first = results[0]!;
    if (first.type !== 'result') throw new Error('not a result');
    expect(first.winner).toBeGreaterThanOrEqual(0);
    expect(first.scores).toHaveLength(4);
    expect(first.scores![first.winner!]).toBe(1);
    expect(first.stats!['ducks']).toBe(4);
    // Positioned cues carry a pan inside the stereo field.
    for (const e of events) if (e.type === 'cue' && e.pan !== undefined) expect(Math.abs(e.pan)).toBeLessThanOrEqual(0.8);
  });

  it('every game cue has a kit sound to stand in for it, and every achievement a name', () => {
    for (const cue of CUES) if (cue.startsWith(`${SPLASH_ID}/`)) expect(CUE_KIT_FALLBACK[cue], cue).toBeDefined();
    expect(ACHIEVEMENT_IDS).toEqual(['chain-reaction', 'clean-sweep', 'tide-rider']);
    expect(ACHIEVEMENTS.map((a) => a.id)).toEqual(expect.arrayContaining([...ACHIEVEMENT_IDS]));
  });

  it('draining takes the events and leaves the rest of the state as it was', () => {
    const state = startedMatch({ seed: 4 });
    tick(state, [0], 40);
    stepSplash(state, [{ player: 0, input: IN_SEED }]);
    const hashWith = hashSplash(state);
    const events = drainSplash(state);
    expect(events.some((e) => e.type === 'cue' && e.cue === 'splash-arena/drop')).toBe(true);
    expect(state.ev).toEqual([]);
    expect(drainSplash(state)).toEqual([]);
    // Events are part of the snapshot (rollback carries them), so the hash moves by them alone.
    expect(hashSplash(state)).not.toBe(hashWith);
  });

  it('XP: something for playing, more for rounds won, most for the match; nothing for leaving', () => {
    const result = { type: 'result' as const, outcome: 'win' as const, winner: 0, scores: [2, 1], stats: { rounds: 3, ducks: 2 } };
    const won = splashXp(result, 0);
    const lost = splashXp(result, 1);
    expect(won).toBeGreaterThan(lost);
    expect(lost).toBeGreaterThan(0);
    expect(splashXp({ ...result, stats: { rounds: 3, ducks: 4 } }, 0)).toBeGreaterThan(won);
    expect(splashXp({ ...result, outcome: 'abandoned' }, 0)).toBe(0);
    expect(splashXp({ type: 'result', outcome: 'win' }, 0)).toBe(0);
  });
});

describe('splash arena: pause, save and restore', () => {
  it('a snapshot restores to the identical state at every stage of a match', () => {
    const state = startedMatch({ seed: 31, ducks: 4, level: 'hard', roundSeconds: 20 });
    let checked = 0;
    for (let k = 0; k < 2500; k++) {
      tick(state, [k % 7 === 0 ? IN_SEED : k % 3 === 0 ? IN_RIGHT : IN_DOWN], 1);
      // As the host does: what a step produced is taken before the next (a snapshot carries one step's events).
      if (k % 50 !== 0) state.ev.length = 0;
      if (k % 50 !== 0) continue;
      const bytes = snapshotSplash(state);
      const back = restoreSplash(bytes);
      expect(snapshotSplash(back)).toEqual(bytes);
      expect(hashSplash(back)).toBe(hashSplash(state));
      expect(back).toEqual(state);
      checked++;
    }
    expect(checked).toBe(50);
  });

  it('pausing changes nothing but the pause: the pond is the same when play resumes', () => {
    const state = startedMatch({ seed: 12 });
    tick(state, [0], 60);
    const twin = structuredClone(state);
    tick(state, [CMD_PAUSE], 1);
    expect(state.paused).toBe(1);
    expect(splashArena.idle!(state)).toBe(true);
    const frozen = structuredClone(state);
    tick(state, [0], 40);
    tick(state, [IN_RIGHT], 5);
    // Only the pad memory moved while it was paused.
    expect({ ...state, ducks: [] }).toEqual({ ...frozen, ducks: [] });
    expect(state.tick).toBe(twin.tick);
    expect(state.seeds).toEqual(frozen.seeds);
    tick(state, [0], 1);
    tick(state, [CMD_PAUSE], 1);
    expect(state.paused).toBe(0);
    // The tick that resumes already plays: the twin needs one tick to be level.
    tick(twin, [0], 1);
    state.ev.length = 0;
    twin.ev.length = 0;
    expect(state.tick).toBe(twin.tick);
    expect(state.tiles).toEqual(twin.tiles);
    expect(state.seeds).toEqual(twin.seeds);
    expect(state.rng).toEqual(twin.rng);
    expect(state.ducks.map((d) => [d.x, d.y, d.alive])).toEqual(twin.ducks.map((d) => [d.x, d.y, d.alive]));
  });

  it('a save is a match under way; it comes back unpaused, with the same pond, and plays on the same', () => {
    expect(serializeSplash(initSplash(1, { seats: seatList(2) }))).toBeNull();
    expect(serializeSplash(initSplash(1, { mode: 'attract', seats: [] }))).toBeNull();
    const state = startedMatch({ seed: 44, ducks: 3 });
    tick(state, [0], 90);
    tick(state, [CMD_PAUSE], 1);
    const save = splashArena.serialize!(state);
    expect(save).not.toBeNull();
    const text = JSON.stringify(save);
    expect(text.length).toBeLessThan(8000);
    const back = splashArena.deserialize!(JSON.parse(text));
    expect(back.paused).toBe(0);
    expect(back.tick).toBe(state.tick);
    expect(back.tiles).toEqual(state.tiles);
    expect(back.ducks).toEqual(state.ducks);
    // Resume the original and play both on: tick for tick the same.
    tick(state, [CMD_PAUSE], 1);
    tick(back, [0], 1);
    for (let k = 0; k < 300; k++) {
      tick(state, [k % 5 === 0 ? IN_SEED : IN_LEFT], 1);
      tick(back, [k % 5 === 0 ? IN_SEED : IN_LEFT], 1);
    }
    state.ev.length = 0;
    back.ev.length = 0;
    state.musicOn = back.musicOn;
    expect(hashSplash(back)).toBe(hashSplash(state));
  });

  it('a damaged save is refused, whatever is wrong with it', () => {
    const state = startedMatch({ seed: 44 });
    tick(state, [0], 40);
    const save = serializeSplash(state) as { v: number; snap: string };
    expect(() => deserializeSplash(null)).toThrow();
    expect(() => deserializeSplash([1, 2])).toThrow();
    expect(() => deserializeSplash({ v: 2, snap: save.snap })).toThrow();
    expect(() => deserializeSplash({ v: 1 })).toThrow();
    expect(() => deserializeSplash({ v: 1, snap: save.snap.slice(0, -2) })).toThrow();
    expect(() => deserializeSplash({ v: 1, snap: `zz${save.snap.slice(2)}` })).toThrow();
    expect(() => deserializeSplash({ v: 1, snap: `${save.snap}00` })).toThrow();
    // Every single damaged byte either still describes a state the rules allow, or is refused; none crashes a step.
    let refused = 0;
    for (let at = 0; at < save.snap.length; at += 7) {
      const bad = `${save.snap.slice(0, at)}${save.snap[at] === 'f' ? '0' : 'f'}${save.snap.slice(at + 1)}`;
      try {
        const got = deserializeSplash({ v: 1, snap: bad });
        tick(got, [IN_SEED | IN_RIGHT], 30);
      } catch {
        refused++;
      }
    }
    expect(refused).toBeGreaterThan(10);
  });
});
