/**
 * Beak Brawl as a module: the contract, the input number, the two control schemes, the screens
 * around the fight (keys and mouse), pause, saves, snapshots, results, and the preview's opening.
 */

import { describe, expect, it } from 'vitest';
import type { GameEvent, InputCaps, InputEvent, SeatInput } from '../../engine/contracts/index.js';
import { MAX_SNAPSHOT_BYTES, validateGame } from '../../engine/contracts/index.js';
import { checkDeterminism, checkInputCodec, rollbackSyncTest, runSimulation } from '../../engine/game/sim.js';
import { HOLD_SCHEME, TAPS_SCHEME, TAP_DOWN_FRAMES, newPadMemo, schemeFor, type PadKey, type PadRead } from './controls.js';
import { B_BRACE, B_DOWN, B_HEAVY, B_LEFT, B_LIGHT, B_RIGHT, B_SPECIAL, B_UP, CHORD_THROW, INTRO_FRAMES, MATCH_END_FRAMES, Phase, St } from './data.js';
import { DEMO_SEEDS } from './demo.js';
import { DEMO_SCRIPT_END, demoScripted } from './demo-script.js';
import { beakBrawl } from './engine.js';
import { FIGHTER_COUNT, Hot, menuLayout, pauseLayout, resultLayout, selectLayout, type Spot } from './layout.js';
import { MODES } from './modes.js';
import { brawlXp, resultOf } from './module-events.js';
import {
  ACTION_PAUSE,
  BEAK_BRAWL_KEYMAP,
  BRAWL_CODEC,
  Cmd,
  argOfInput,
  brawlInput,
  brawlSample,
  buttons2OfInput,
  buttonsOfInput,
  cmdOfInput,
  isBrawlInput,
  packInput,
  packXY,
  padAction,
  type BrawlInput,
} from './module-keymap.js';
import { deserializeBrawl, serializeBrawl } from './module-save.js';
import { RESULT_LOCK_FRAMES, Row, Screen, brawlBot, brawlIdle, hashBrawl, initBrawl, restoreBrawl, snapshotBrawl, stepBrawl, type BrawlState } from './module-state.js';
import { Banner, Ev } from './state.js';

const cmd = (c: number, arg = 0): BrawlInput => packInput(0, 0, c, arg);
const NAV = { up: 0, down: 1, left: 2, right: 3 } as const;

/** One step with seat 0's input (and optionally seat 1's). */
function step(s: BrawlState, in0: BrawlInput = 0, in1: BrawlInput = 0): void {
  stepBrawl(s, [
    { player: 0, input: in0 },
    { player: 1, input: in1 },
  ]);
}

/** Steps a fight with the computer in seat 1 and `mine` in seat 0 until `done`, at most `max` steps. */
function play(s: BrawlState, mine: (s: BrawlState) => BrawlInput, done: (s: BrawlState) => boolean, max = 30_000): number {
  for (let i = 0; i < max; i++) {
    if (done(s)) return i;
    step(s, mine(s), brawlBot(s, 1));
  }
  throw new Error('never got there');
}

function middle(spot: Spot): number {
  return packXY(spot.x + (spot.w >> 1), spot.y + (spot.h >> 1));
}

/** A fresh game whose seat 0 has said it has a mouse, a 100 × 30 view and, if `release`, key releases. */
function opened(options: Record<string, string> = {}, release = true): BrawlState {
  const s = initBrawl(11, { options });
  step(s, cmd(Cmd.CAPS, (release ? 1 : 0) | 2));
  step(s, cmd(Cmd.VIEW, 100 | (30 << 12)));
  return s;
}

describe('the module contract', () => {
  it('is a valid two-seat rollback game that plays on Tier C without key releases', () => {
    expect(validateGame(beakBrawl)).toEqual([]);
    const meta = beakBrawl.meta;
    expect(meta.id).toBe('beak-brawl');
    expect(meta.simHz).toBe(60);
    expect(meta.net).toBe('rollback');
    expect(meta.modes).toEqual(['vs-ai']);
    expect(meta.needsReleaseEvents).toBe(false);
    expect(meta.minTier).toBe('C');
    expect([meta.minCols, meta.minRows]).toEqual([56, 18]);
  });

  it('every pad key of both sides has an action, a binding and a place in help', () => {
    const ids = new Set(BEAK_BRAWL_KEYMAP.actions.map((a) => a.id));
    const bound = new Set(BEAK_BRAWL_KEYMAP.bindings.map((b) => b.action));
    for (let side = 0; side < 2; side++) {
      for (const key of ['up', 'down', 'left', 'right', 'light', 'heavy', 'special', 'brace', 'throw', 'ex', 'super'] as const) {
        expect(ids.has(padAction(side, key))).toBe(true);
        expect(bound.has(padAction(side, key))).toBe(true);
      }
    }
    for (const id of ids) expect(bound.has(id), id).toBe(true);
    // No key is bound twice.
    const chords = BEAK_BRAWL_KEYMAP.bindings.flatMap((b) => b.chords.map((c) => JSON.stringify(c)));
    expect(new Set(chords).size).toBe(chords.length);
  });
});

describe('the input number', () => {
  it('packs buttons, the second side, a command and its argument, and unpacks them', () => {
    const input = packInput(B_LIGHT | B_RIGHT, B_BRACE, Cmd.CLICK, packXY(123, 45));
    expect(buttonsOfInput(input)).toBe(B_LIGHT | B_RIGHT);
    expect(buttons2OfInput(input)).toBe(B_BRACE);
    expect(cmdOfInput(input)).toBe(Cmd.CLICK);
    expect(argOfInput(input)).toBe(123 | (45 << 12));
    expect(isBrawlInput(input)).toBe(true);
    expect(isBrawlInput(-1)).toBe(false);
    expect(isBrawlInput(packInput(0, 0, 31, 0))).toBe(false);
    expect(isBrawlInput(1.5)).toBe(false);
  });

  it('round-trips through its six-byte codec and refuses what it could not have written', () => {
    const samples = [0, packInput(255, 255, Cmd.NAV, 7), packInput(1, 2, Cmd.VIEW, 0xffffff), packInput(B_UP, 0, Cmd.HOVER, packXY(4095, 4095)), cmd(Cmd.PAUSE)];
    expect(checkInputCodec(BRAWL_CODEC, samples)).toEqual([]);
    expect(BRAWL_CODEC.size).toBe(6);
    expect(BRAWL_CODEC.neutral).toBe(0);
    const bytes = new DataView(new ArrayBuffer(6));
    bytes.setUint8(2, 200);
    expect(() => BRAWL_CODEC.decode(bytes, 0)).toThrow(RangeError);
    expect(() => BRAWL_CODEC.decode(new DataView(new ArrayBuffer(4)), 0)).toThrow(RangeError);
  });
});

describe('control schemes', () => {
  /** A pad whose keys are down or were just pressed, as a test says. */
  function pad(held: readonly PadKey[], pressed: readonly PadKey[] = held): PadRead {
    return { held: (k) => held.includes(k), pressed: (k) => pressed.includes(k) };
  }
  const NOTHING = pad([]);

  it('follows the terminal: hold with key releases, taps without', () => {
    expect(schemeFor({ releaseEvents: true })).toBe(HOLD_SCHEME);
    expect(schemeFor({ releaseEvents: false })).toBe(TAPS_SCHEME);
  });

  it('hold: a key is down for as long as it is held, and a tap between two steps still counts', () => {
    const memo = newPadMemo();
    expect(HOLD_SCHEME.sample(pad(['right', 'brace']), memo)).toBe(B_RIGHT | B_BRACE);
    expect(HOLD_SCHEME.sample(pad(['right', 'brace'], []), memo)).toBe(B_RIGHT | B_BRACE);
    expect(HOLD_SCHEME.sample(NOTHING, memo)).toBe(0);
    // Pressed and let go between two steps: held says no, pressed says yes.
    expect(HOLD_SCHEME.sample(pad([], ['light']), memo)).toBe(B_LIGHT);
    expect(HOLD_SCHEME.sample(NOTHING, memo)).toBe(0);
    // One key for two buttons; left and right together are neither.
    expect(HOLD_SCHEME.sample(pad(['throw'], []), memo)).toBe(CHORD_THROW);
    expect(HOLD_SCHEME.sample(pad(['left', 'right'], []), memo)).toBe(0);
  });

  it('hold: a button pressed again on the very next step is two presses, not one hold', () => {
    const memo = newPadMemo();
    const bytes = [pad([], ['light']), pad([], ['light']), NOTHING, NOTHING].map((r) => HOLD_SCHEME.sample(r, memo) & B_LIGHT);
    expect(bytes).toEqual([B_LIGHT, 0, B_LIGHT, 0]);
  });

  it('taps: a direction tap walks until the same tap, Down or a Brace stops it', () => {
    const memo = newPadMemo();
    expect(TAPS_SCHEME.sample(pad([], ['right']), memo)).toBe(B_RIGHT);
    for (let i = 0; i < 30; i++) expect(TAPS_SCHEME.sample(NOTHING, memo)).toBe(B_RIGHT);
    expect(TAPS_SCHEME.sample(pad([], ['left']), memo)).toBe(B_LEFT);
    expect(TAPS_SCHEME.sample(pad([], ['left']), memo)).toBe(0);
    expect(TAPS_SCHEME.sample(pad([], ['right']), memo)).toBe(B_RIGHT);
    expect(TAPS_SCHEME.sample(pad([], ['brace']), memo)).toBe(B_BRACE);
    expect(TAPS_SCHEME.sample(NOTHING, memo)).toBe(0);
    // Down stops, and counts as held for a moment: Down then Heavy is the sweep.
    TAPS_SCHEME.sample(pad([], ['right']), memo);
    expect(TAPS_SCHEME.sample(pad([], ['down']), memo)).toBe(B_DOWN);
    expect(TAPS_SCHEME.sample(pad([], ['heavy']), memo)).toBe(B_DOWN | B_HEAVY);
    let downFrames = 2;
    while ((TAPS_SCHEME.sample(NOTHING, memo) & B_DOWN) !== 0) downFrames++;
    expect(downFrames).toBe(TAP_DOWN_FRAMES);
  });

  it('taps: every button is one frame long, a walking Special keeps its direction, Up is a short press', () => {
    const memo = newPadMemo();
    expect(TAPS_SCHEME.sample(pad([], ['special']), memo)).toBe(B_SPECIAL);
    expect(TAPS_SCHEME.sample(NOTHING, memo)).toBe(0);
    TAPS_SCHEME.sample(pad([], ['right']), memo);
    expect(TAPS_SCHEME.sample(pad([], ['special']), memo)).toBe(B_SPECIAL | B_RIGHT);
    expect(TAPS_SCHEME.sample(pad([], ['up']), memo)).toBe(B_UP | B_RIGHT);
    expect(TAPS_SCHEME.sample(NOTHING, memo)).toBe(B_UP | B_RIGHT);
    expect(TAPS_SCHEME.sample(NOTHING, memo)).toBe(B_RIGHT);
    // Two taps on two steps in a row are two presses: the second waits a frame.
    const fresh = newPadMemo();
    const bytes = [pad([], ['light']), pad([], ['light']), NOTHING, NOTHING].map((r) => TAPS_SCHEME.sample(r, fresh));
    expect(bytes).toEqual([B_LIGHT, 0, B_LIGHT, 0]);
  });

  /** What `sample` and `input` are given, for one desk. */
  function desk(caps: Partial<InputCaps>, held: PadKey[] = []) {
    const pressed = new Set<string>();
    const ctx = {
      held: {} as never,
      view: { width: 77, height: 23 },
      caps: { releaseEvents: true, mouse: true, mouseMotion: true, mousePixels: false, baseLayoutKeys: true, ...caps },
      frame: -1,
      actions: [] as string[],
      isHeld: (action: string) => held.some((k) => padAction(0, k) === action),
      pressed: (action: string) => pressed.has(action),
    };
    return { ctx, pressed };
  }

  it('sample: says what the terminal can do and how big the view is first, then one command a step', () => {
    const { ctx } = desk({ releaseEvents: false });
    const first = brawlSample(ctx);
    expect([cmdOfInput(first), argOfInput(first)]).toEqual([Cmd.CAPS, 2]);
    const second = brawlSample({ ...ctx, frame: 0 });
    expect([cmdOfInput(second), argOfInput(second)]).toEqual([Cmd.VIEW, 77 | (23 << 12)]);
    expect(brawlSample({ ...ctx, frame: 1 })).toBe(0);
    // A resize is said again; so is everything when a new match starts (the frame goes back).
    const resized = brawlSample({ ...ctx, frame: 2, view: { width: 120, height: 40 } });
    expect(cmdOfInput(resized)).toBe(Cmd.CAPS);
    expect(cmdOfInput(brawlSample({ ...ctx, frame: 3, view: { width: 120, height: 40 } }))).toBe(Cmd.VIEW);
    expect(cmdOfInput(brawlSample({ ...ctx, frame: -1, view: { width: 120, height: 40 } }))).toBe(Cmd.CAPS);
  });

  it('input: notes commands and wakes the match with the neutral input; sample hands them over in order', () => {
    const { ctx } = desk({});
    brawlSample(ctx);
    brawlSample({ ...ctx, frame: 0 });
    const keyEvent = { type: 'key' } as unknown as InputEvent;
    expect(brawlInput(keyEvent, { ...ctx, actions: [] })).toBeNull();
    expect(brawlInput(keyEvent, { ...ctx, actions: [ACTION_PAUSE] })).toBe(0);
    expect(brawlInput(keyEvent, { ...ctx, actions: [padAction(1, 'left')] })).toBe(0);
    const click = { type: 'mouse', action: 'down', button: 'left', x: 30, y: 12 } as unknown as InputEvent;
    expect(brawlInput(click, { ...ctx, actions: [] })).toBe(0);
    const got = [1, 2, 3, 4].map((frame) => brawlSample({ ...ctx, frame }));
    expect(got.map(cmdOfInput)).toEqual([Cmd.PAUSE, Cmd.NAV, Cmd.CLICK, Cmd.NONE]);
    expect(argOfInput(got[1]!)).toBe(NAV.left | (1 << 2));
    expect(argOfInput(got[2]!)).toBe(packXY(30, 12));
  });

  it('sample: both sides of the keyboard are read, each into its own byte', () => {
    const { ctx, pressed } = desk({}, ['right']);
    brawlSample(ctx);
    brawlSample({ ...ctx, frame: 0 });
    pressed.add(padAction(1, 'heavy'));
    const input = brawlSample({ ...ctx, frame: 1 });
    expect(buttonsOfInput(input)).toBe(B_RIGHT);
    expect(buttons2OfInput(input)).toBe(B_HEAVY);
  });
});

describe('the screens around the fight', () => {
  it('starts on the mode menu and lists every mode', () => {
    const s = opened();
    expect(s.screen).toBe(Screen.MENU);
    expect(MODES.map((m) => m.id)).toEqual(['versus', 'tactics', 'arcade', 'training', 'lesson']);
    expect(menuLayout(100, 30).items).toHaveLength(MODES.length);
  });

  it('keys: menu, select one choice at a time (fighter, rival, stage, level), then the fight', () => {
    const s = opened();
    step(s, cmd(Cmd.CONFIRM));
    expect(s.screen).toBe(Screen.SELECT);
    expect(s.row).toBe(Row.FIGHTER);
    step(s, cmd(Cmd.NAV, NAV.right));
    step(s, cmd(Cmd.NAV, NAV.right));
    expect(s.pick).toBe(2);
    step(s, cmd(Cmd.CONFIRM));
    step(s, cmd(Cmd.NAV, NAV.right));
    step(s, cmd(Cmd.NAV, NAV.right));
    expect([s.row, s.foe]).toEqual([Row.FOE, 2]);
    step(s, cmd(Cmd.CONFIRM));
    step(s, cmd(Cmd.NAV, NAV.right));
    expect([s.row, s.stage]).toEqual([Row.STAGE, 1]);
    step(s, cmd(Cmd.NAV, NAV.down));
    step(s, cmd(Cmd.NAV, NAV.left));
    expect([s.row, s.level]).toEqual([Row.LEVEL, 0]);
    // Back and Up go to the step before, Down and Enter to the next; the ends hold.
    step(s, cmd(Cmd.BACK));
    expect([s.screen, s.row]).toEqual([Screen.SELECT, Row.STAGE]);
    step(s, cmd(Cmd.NAV, NAV.up));
    expect(s.row).toBe(Row.FOE);
    for (let i = 0; i < 4; i++) step(s, cmd(Cmd.NAV, NAV.down));
    expect([s.screen, s.row]).toEqual([Screen.SELECT, Row.LEVEL]);
    step(s, cmd(Cmd.CONFIRM));
    expect(s.screen).toBe(Screen.FIGHT);
    expect(s.fight.who).toEqual([2, 1]);
    expect(s.fight.stage).toBe(1);
    expect(s.fight.level).toEqual([0, 0]);
    // Back from the first step goes to the menu.
    const t = opened({ start: 'select' });
    step(t, cmd(Cmd.BACK));
    expect(t.screen).toBe(Screen.MENU);
  });

  it('mouse: every spot does what it shows, and the pointer highlights what it is over', () => {
    const s = opened();
    const menu = menuLayout(100, 30);
    step(s, cmd(Cmd.HOVER, middle(menu.items[1]!)));
    expect(s.hover[0]).toBe(Hot.MODE + 1);
    step(s, cmd(Cmd.CLICK, middle(menu.items[0]!)));
    expect(s.screen).toBe(Screen.SELECT);
    // A tile: one click chooses it, a click on the chosen one goes on; so does the button.
    const tile = (i: number): number => middle(selectLayout(100, 30, s.row).tiles[i]!);
    step(s, cmd(Cmd.CLICK, tile(3)));
    expect([s.pick, s.row]).toEqual([3, Row.FIGHTER]);
    step(s, cmd(Cmd.CLICK, tile(3)));
    expect([s.pick, s.row]).toEqual([3, Row.FOE]);
    step(s, cmd(Cmd.CLICK, tile(1)));
    expect(s.foe).toBe(1);
    step(s, cmd(Cmd.CLICK, middle(selectLayout(100, 30, s.row).start)));
    step(s, cmd(Cmd.CLICK, tile(1)));
    expect([s.stage, s.row]).toEqual([1, Row.STAGE]);
    // A dot goes back to a step already made, not ahead to one that is not.
    step(s, cmd(Cmd.CLICK, middle(selectLayout(100, 30, s.row).steps[3]!)));
    expect(s.row).toBe(Row.STAGE);
    step(s, cmd(Cmd.CLICK, middle(selectLayout(100, 30, s.row).steps[1]!)));
    expect(s.row).toBe(Row.FOE);
    step(s, cmd(Cmd.CONFIRM));
    step(s, cmd(Cmd.CONFIRM));
    step(s, cmd(Cmd.CLICK, tile(2)));
    expect(s.level).toBe(2);
    const lay = selectLayout(100, 30, Row.LEVEL);
    step(s, cmd(Cmd.HOVER, middle(lay.start)));
    expect(s.hover[0]).toBe(Hot.START);
    step(s, cmd(Cmd.CLICK, packXY(0, 29)));
    expect(s.screen).toBe(Screen.SELECT);
    step(s, cmd(Cmd.CLICK, middle(lay.start)));
    expect(s.screen).toBe(Screen.FIGHT);
    expect(s.fight.who).toEqual([3, 0]);
    expect(s.fight.level[1]).toBe(2);
    // The pause card and the help card are clickable too.
    step(s, cmd(Cmd.PAUSE));
    const card = pauseLayout(100, 30);
    step(s, cmd(Cmd.CLICK, middle(card.items[1]!)));
    expect(s.help).toBe(1);
    step(s, cmd(Cmd.CLICK, packXY(0, 0)));
    expect(s.help).toBe(0);
    step(s, cmd(Cmd.CLICK, middle(card.items[0]!)));
    expect(s.paused).toBe(0);
    step(s, cmd(Cmd.PAUSE));
    // The move list opens over the card, and closes by its Close button.
    step(s, cmd(Cmd.CLICK, middle(card.items[2]!)));
    expect(s.moves).toBe(1);
    step(s, cmd(Cmd.CLICK, packXY(0, 0)));
    expect([s.moves, s.paused]).toEqual([0, 1]);
    step(s, cmd(Cmd.CLICK, middle(card.items[3]!)));
    expect(s.screen).toBe(Screen.MENU);
  });

  it('a random opponent is drawn from the seed: the same seed gives the same one', () => {
    const who = (seed: number): number => {
      const s = initBrawl(seed, { options: { start: 'fight' } });
      return s.fight.who[1];
    };
    expect(who(3)).toBe(who(3));
    expect(new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(who)).size).toBeGreaterThan(1);
  });

  it('no couch mode (DECISIONS O5): every mode seats one human, the menu offers nothing two can share', () => {
    for (const m of MODES) expect(m.cpu[0], m.id).toBe(false);
    for (const m of MODES) expect(m.cpu[1], m.id).toBe(true);
    expect(MODES.some((m) => /two players|one keyboard/i.test(`${m.title} ${m.blurb}`))).toBe(false);
    // The arrow side of the keyboard never moves a second pick on the select screen.
    const s = opened({ start: 'select' }, true);
    const foe = s.foe;
    s.row = Row.FOE;
    step(s, cmd(Cmd.NAV, NAV.right | (1 << 2)));
    expect(s.foe).toBe((foe + 1) % (FIGHTER_COUNT + 1));
  });

  it('one player may use either side of the keyboard, or both', () => {
    const s = opened({ start: 'fight', fighter: 'quill', foe: 'bruna' });
    for (let i = 0; i < INTRO_FRAMES + 2; i++) step(s);
    const x0 = s.fight.p[0].x;
    for (let i = 0; i < 6; i++) step(s, packInput(0, B_RIGHT));
    expect(s.fight.p[0].x).toBeGreaterThan(x0);
    step(s, packInput(B_LIGHT, 0));
    step(s);
    expect(s.fight.p[0].st).toBe(St.ATTACK);
  });
});

describe('pause, help and saves', () => {
  function midFight(): BrawlState {
    const s = opened({ start: 'fight', fighter: 'zip', foe: 'mandy', level: 'hard' });
    play(s, () => 0, (t) => t.fight.frame >= 400);
    return s;
  }

  it('pause stops everything: no step changes the state until it is resumed', () => {
    const s = midFight();
    step(s, cmd(Cmd.PAUSE));
    expect(s.paused).toBe(1);
    beakBrawl.events!.drain(s);
    expect(brawlIdle(s)).toBe(true);
    const frozen = snapshotBrawl(s);
    for (let i = 0; i < 120; i++) step(s, packInput(B_LIGHT | B_RIGHT), brawlBot(s, 1));
    const later = snapshotBrawl(s);
    // Only the step counter moved.
    expect(s.fight.frame).toBe(restoreBrawl(frozen).fight.frame);
    expect(hashFightOf(later)).toBe(hashFightOf(frozen));
    step(s, cmd(Cmd.PAUSE));
    expect(s.paused).toBe(0);
    expect(brawlIdle(s)).toBe(false);
    const frame = s.fight.frame;
    step(s);
    expect(s.fight.frame).toBe(frame + 1);
  });

  /** The fight part of a snapshot, as a string to compare. */
  function hashFightOf(bytes: Uint8Array): string {
    return Array.from(restoreBrawl(bytes).fight.p.map((p) => [p.x, p.y, p.hp, p.st, p.t])).join('|') + '|' + restoreBrawl(bytes).fight.frame;
  }

  it('the pause card: Resume, Controls, Move list, Leave; Back resumes; help pauses a fight', () => {
    const s = midFight();
    step(s, cmd(Cmd.HELP));
    expect([s.help, s.paused]).toEqual([1, 1]);
    step(s, cmd(Cmd.HELP));
    expect([s.help, s.paused]).toEqual([0, 1]);
    step(s, cmd(Cmd.NAV, NAV.down));
    expect(s.pauseAt).toBe(1);
    step(s, cmd(Cmd.CONFIRM));
    expect(s.help).toBe(1);
    step(s, cmd(Cmd.BACK));
    expect(s.help).toBe(0);
    step(s, cmd(Cmd.BACK));
    expect(s.paused).toBe(0);
    step(s, cmd(Cmd.PAUSE));
    step(s, cmd(Cmd.NAV, NAV.up));
    expect(s.pauseAt).toBe(3);
    step(s, cmd(Cmd.CONFIRM));
    expect(s.screen).toBe(Screen.MENU);
  });

  it('snapshot and restore return the identical state, at every screen', () => {
    const states = [opened(), opened({ start: 'select' }), midFight()];
    const paused = midFight();
    step(paused, cmd(Cmd.PAUSE));
    states.push(paused);
    for (const s of states) {
      const bytes = snapshotBrawl(s);
      expect(bytes.length).toBeLessThan(MAX_SNAPSHOT_BYTES);
      const back = restoreBrawl(bytes);
      expect(snapshotBrawl(back)).toEqual(bytes);
      expect(hashBrawl(back)).toBe(hashBrawl(s));
      // And they go on identically.
      for (let i = 0; i < 90; i++) {
        const b = brawlBot(s, 1);
        step(s, packInput(i % 7 === 0 ? B_HEAVY : B_LEFT), b);
        step(back, packInput(i % 7 === 0 ? B_HEAVY : B_LEFT), brawlBot(back, 1));
      }
      expect(snapshotBrawl(back)).toEqual(snapshotBrawl(s));
    }
  });

  it('a save exists only during a match, and comes back as the same match, paused', () => {
    expect(serializeBrawl(opened())).toBeNull();
    expect(serializeBrawl(initBrawl(1, { mode: 'attract' }))).toBeNull();
    const s = midFight();
    const save = serializeBrawl(s);
    expect(save).not.toBeNull();
    const text = JSON.stringify(save);
    expect(text.length).toBeLessThan(16_000);
    const back = deserializeBrawl(JSON.parse(text));
    expect(back.paused).toBe(1);
    expect(back.pending).toEqual([]);
    back.paused = 0;
    s.pending.length = 0;
    expect(snapshotBrawl(back)).toEqual(snapshotBrawl(s));
    for (const bad of [null, 3, 'x', [], {}, { v: 2, snap: '' }, { v: 1, snap: 'zz' }, { v: 1, snap: 'b701' }, { v: 1, snap: 12 }]) expect(() => deserializeBrawl(bad as never), JSON.stringify(bad)).toThrow();
  });

  it('refuses snapshots it could not have written', () => {
    const good = snapshotBrawl(midFight());
    expect(() => restoreBrawl(good.subarray(0, good.length - 1))).toThrow(RangeError);
    expect(() => restoreBrawl(new Uint8Array(3))).toThrow(RangeError);
    // Every header byte, set to something no state has.
    for (const at of [0, 1, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31]) {
      const bytes = good.slice();
      bytes[at] = 0xf7;
      expect(() => restoreBrawl(bytes), `byte ${at}`).toThrow(RangeError);
    }
    // Anything else either loads into a state that steps, or is refused: never a crash later.
    let seed = 12345;
    for (let i = 0; i < 400; i++) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      const bytes = good.slice();
      bytes[seed % bytes.length] = (seed >>> 8) & 255;
      let s: BrawlState | undefined;
      try {
        s = restoreBrawl(bytes);
      } catch (e) {
        expect(e).toBeInstanceOf(RangeError);
      }
      if (s !== undefined) for (let k = 0; k < 20; k++) step(s, packInput(B_LIGHT), brawlBot(s, 1));
    }
  });
});

describe('a match from the first frame to the result', () => {
  it('the computer wins against a player who does nothing; the result names it and is reported once', () => {
    const s = opened({ start: 'fight', fighter: 'quill', foe: 'zip', level: 'normal' });
    const events: GameEvent[] = [];
    for (let i = 0; i < 30_000 && s.screen === Screen.FIGHT; i++) {
      step(s, 0, brawlBot(s, 1));
      events.push(...beakBrawl.events!.drain(s));
    }
    expect(s.screen).toBe(Screen.RESULT);
    const results = events.filter((e) => e.type === 'result');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ outcome: 'win', winner: 1, scores: [0, 2] });
    expect(results[0]).toEqual(resultOf(s));
    expect(events.some((e) => e.type === 'cue' && e.cue === 'beak-brawl/ko')).toBe(true);
    expect(events.some((e) => e.type === 'cue' && e.cue === 'beak-brawl/lose')).toBe(true);
    expect(events.filter((e) => e.type === 'achievement')).toEqual([]);
    // Every cue it sends is one it declared.
    const declared = new Set<string>(beakBrawl.events!.cues);
    for (const e of events) if (e.type === 'cue') expect(declared.has(e.cue), e.cue).toBe(true);
    // The result screen: rematch starts the same fighters again; the other items go where they say.
    const lay = resultLayout(100, 30);
    // Mashing at the knockout does nothing until the lock has run out.
    step(s, cmd(Cmd.CONFIRM));
    step(s, cmd(Cmd.CLICK, middle(lay.items[0]!)));
    expect(s.screen).toBe(Screen.RESULT);
    // Nor does it move the choice, which is not shown yet.
    step(s, cmd(Cmd.CLICK, middle(lay.items[2]!)));
    expect(s.resultAt).toBe(0);
    step(s, cmd(Cmd.NAV, NAV.right));
    expect(s.resultAt).toBe(0);
    for (let i = 0; i < RESULT_LOCK_FRAMES; i++) step(s, 0, 0);
    step(s, cmd(Cmd.NAV, NAV.right));
    expect(s.resultAt).toBe(1);
    step(s, cmd(Cmd.CLICK, middle(lay.items[0]!)));
    expect(s.screen).toBe(Screen.FIGHT);
    expect(s.fight.who).toEqual([0, 2]);
    expect(s.fight.frame).toBeLessThan(5);
  });

  it('a rematch with a Random rival is against the same duck; a new match from the menu draws again', () => {
    const foes = new Set<number>();
    for (let seed = 1; seed <= 12; seed++) {
      const s = initBrawl(seed, { options: { start: 'fight', fighter: 'quill', foe: 'random' } });
      const foe = s.fight.who[1];
      foes.add(foe);
      for (let again = 0; again < 4; again++) {
        s.screen = Screen.RESULT;
        s.resultAt = 0;
        s.fight.phaseT = MATCH_END_FRAMES + RESULT_LOCK_FRAMES;
        step(s, cmd(Cmd.CONFIRM));
        expect([s.screen, ...s.fight.who], `seed ${seed}, rematch ${again + 1}`).toEqual([Screen.FIGHT, 0, foe]);
      }
    }
    expect(foes.size).toBeGreaterThan(1);
  });

  it('beating the computer earns the achievements and more XP the harder it was', () => {
    // Seat 0 plays with the Hard bot's own buttons against Easy.
    const s = opened({ start: 'fight', fighter: 'bruna', foe: 'quill', level: 'easy' });
    (s.fight.level as unknown as number[])[0] = 2;
    const events: GameEvent[] = [];
    for (let i = 0; i < 30_000 && s.screen === Screen.FIGHT; i++) {
      step(s, brawlBot(s, 0), brawlBot(s, 1));
      events.push(...beakBrawl.events!.drain(s));
    }
    const result = events.find((e) => e.type === 'result');
    expect(result).toMatchObject({ outcome: 'win', winner: 0 });
    expect(events.filter((e) => e.type === 'achievement').map((e) => (e.type === 'achievement' ? e.id : ''))).toContain('first-crumbs');
    const xp = (level: number, winner: number): number => brawlXp({ type: 'result', outcome: 'win', winner, stats: { level } }, 0);
    expect(xp(0, 0)).toBeLessThan(xp(1, 0));
    expect(xp(1, 0)).toBeLessThan(xp(2, 0));
    expect(xp(2, 1)).toBeLessThan(xp(0, 0));
    expect(brawlXp({ type: 'result', outcome: 'abandoned' })).toBe(0);
  });

  it('the host runs it: one input per seat, the bot seat played by the module, deterministic', () => {
    const script = (frame: number): SeatInput<BrawlInput>[] | undefined => {
      // Through the menus by key, then mash a little.
      if (frame >= 2 && frame <= 10 && frame % 2 === 0) return [{ player: 0, input: cmd(Cmd.CONFIRM) }];
      if (frame > 100 && frame % 23 === 0) return [{ player: 0, input: packInput(B_HEAVY | B_RIGHT) }];
      if (frame > 100 && frame % 5 === 0) return [{ player: 0, input: packInput(B_RIGHT) }];
      return undefined;
    };
    const run = runSimulation({ game: beakBrawl, seed: 99, steps: 2400, inputs: script });
    expect(run.state.screen).not.toBe(Screen.MENU);
    expect(run.state.fight.frame).toBeGreaterThan(2000);
    // The computer did something.
    expect(run.state.fight.p[1].hitsLanded + run.state.fight.p[0].hitsLanded).toBeGreaterThan(0);
    expect(checkDeterminism({ game: beakBrawl, seed: 99, steps: 2400, inputs: script }).ok).toBe(true);
    expect(rollbackSyncTest({ game: beakBrawl, seed: 99, steps: 1500, inputs: script })).toEqual([]);
  });
});

describe('sync self-test of the whole module', () => {
  it('10,000 frames of menus, fights, pauses and rematches: every frame restored from seven back and simulated again matches', () => {
    let fights = 0;
    let pauses = 0;
    const script = (frame: number, state: BrawlState): SeatInput<BrawlInput>[] | undefined => {
      // Through the menus and back into a fight whenever there is none.
      if (state.screen !== Screen.FIGHT) return frame % 6 === 0 ? [{ player: 0, input: cmd(Cmd.CONFIRM) }] : undefined;
      if (state.fight.frame === 1) fights++;
      // A pause now and then, with a look at the controls, then on.
      const beat = frame % 1700;
      if (beat === 900) pauses++;
      if (beat === 900 || beat === 940) return [{ player: 0, input: cmd(Cmd.PAUSE) }];
      if (beat === 910 || beat === 920) return [{ player: 0, input: cmd(Cmd.HELP) }];
      // A player who walks in and presses things, some of them from the other side of the keyboard.
      const k = (frame >> 2) % 9;
      const buttons = [B_RIGHT, B_RIGHT, B_LIGHT, B_RIGHT | B_HEAVY, B_BRACE, B_SPECIAL, B_DOWN | B_HEAVY, B_UP | B_RIGHT, CHORD_THROW][k]!;
      return [{ player: 0, input: frame % 2 === 0 ? packInput(buttons) : packInput(0, buttons) }];
    };
    const problems = rollbackSyncTest({ game: beakBrawl, seed: 2026, steps: 10_000, inputs: script });
    expect(problems).toEqual([]);
    expect(fights).toBeGreaterThanOrEqual(2);
    expect(pauses).toBeGreaterThanOrEqual(4);
  });
});

describe('the preview', () => {
  it('starts in a fight with bots in both seats and no menus; commands do nothing', () => {
    const s = initBrawl(DEMO_SEEDS[0]!, { mode: 'attract' });
    expect([s.attract, s.screen]).toEqual([1, Screen.FIGHT]);
    step(s, cmd(Cmd.PAUSE), cmd(Cmd.HELP));
    expect([s.paused, s.help]).toEqual([0, 0]);
    expect(beakBrawl.demo.kind).toBe('bot');
  });

  it('opens on the scripted exchange: armour through a crumb, a knockdown, then a counter hit, inside four seconds', () => {
    const s = initBrawl(DEMO_SEEDS[0]!, { mode: 'attract' });
    expect(demoScripted(s.seed, 1)).toBe(true);
    expect(s.fight.who).toEqual([0, 1]);
    const seen: string[] = [];
    for (let i = 0; i < 240; i++) {
      step(s, brawlBot(s, 0), brawlBot(s, 1));
      for (const e of s.fight.ev) {
        if ((e & 255) === Ev.ARMOR) seen.push(`armor@${s.fight.frame}`);
        if ((e & 255) === Ev.DOWN) seen.push(`down@${s.fight.frame}`);
      }
      if (s.fight.banner === Banner.COUNTER && s.fight.bannerT === 0) seen.push(`counter@${s.fight.frame}`);
      expect(beakBrawl.events!.drain(s).filter((e) => e.type === 'cue')).toEqual([]);
    }
    expect(seen.map((x) => x.split('@')[0])).toEqual(expect.arrayContaining(['armor', 'counter']));
    expect(seen.findIndex((x) => x.startsWith('armor'))).toBeLessThan(seen.findIndex((x) => x.startsWith('counter')));
    expect(DEMO_SCRIPT_END).toBeLessThan(240);
    // After the script the bots play on, and a preview never stops: the next match follows.
    const first = s.matches;
    for (let i = 0; i < 20_000 && s.matches === first; i++) step(s, brawlBot(s, 0), brawlBot(s, 1));
    expect(s.matches).toBe(first + 1);
    expect(s.screen).toBe(Screen.FIGHT);
    expect(s.fight.phase).toBe(Phase.INTRO);
  });

  it('every demo seed opens on its own pairing', () => {
    const pairs = DEMO_SEEDS.map((seed) => initBrawl(seed, { mode: 'attract' }).fight.who.join('-'));
    expect(new Set(pairs).size).toBe(DEMO_SEEDS.length);
    expect(DEMO_SEEDS.length).toBeGreaterThanOrEqual(3);
  });
});
