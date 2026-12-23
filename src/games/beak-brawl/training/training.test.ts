/**
 * The training room: every dummy setting, record and replay, the hitbox overlay and the frame-data
 * readout checked against the fighters' tables, the Brace readout, refills, the training card by
 * keys and mouse, and snapshots of the room.
 */

import { describe, expect, it } from 'vitest';

import { buttonsOf, reachOf } from '../bot.js';
import {
  B_BRACE,
  B_HEAVY,
  B_LEFT,
  B_LIGHT,
  B_RIGHT,
  F_AIR,
  F_BURST,
  F_KNOCKDOWN,
  F_LAUNCH,
  F_NO_HIT,
  F_PARRY,
  F_THROW,
  MAX_HEALTH,
  METER_MAX,
  PERFECT_FRAMES,
  Phase,
  SLOT_NAMES,
  St,
  onGuard,
  onHit,
  type MoveDef,
} from '../data.js';
import { FIGHTERS } from '../fighters.js';
import { Cmd, packInput, packXY } from '../module-keymap.js';
import { Screen, initBrawl, restoreBrawl, snapshotBrawl, type BrawlState } from '../module-state.js';
import { stepFight } from '../sim.js';
import { defOf, type Fight } from '../state.js';
import { lab, place, settle } from '../test-lab.js';
import { renderBrawl } from '../surface-render.js';
import { cmd, drawCtx, makeView, stepWith } from '../test-view.js';
import { REFILL_AFTER, STRIKE_RESTS, relative, stepRoom } from './dummy.js';
import { BoxKind, boxesOf, overlaps } from './hitboxes.js';
import { Item, cardItems, panelLayout, roomCardLayout } from './layout.js';
import { itemLabel, roomOf } from './mode.js';
import { BraceNote, Contact, Dummy, HIST, REC_GAP, REC_MAX, Refill, Show, loadRoom, newRoom, saveRoom, type TrainingRoom } from './room.js';
import { braceText, frameReadout, inputText } from './view.js';

const isStrike = (m: MoveDef): boolean => m.box !== undefined && (m.flags & (F_NO_HIT | F_THROW | F_PARRY | F_BURST)) === 0;

/** A room on a bench fight: you (seat 0) and the dummy `gap` pixels apart, past the intro. */
function bench(me: number, foe: number, gap: number, dummy: number = Dummy.STAND): { r: TrainingRoom; f: Fight } {
  const f = lab(me, foe, { gap });
  settle(f);
  const r = newRoom(me, foe, 0, false);
  r.dummy = dummy;
  return { r, f };
}

/** Steps the room `n` frames with `b0` held. */
function run(r: TrainingRoom, f: Fight, b0: number, n = 1): void {
  for (let i = 0; i < n; i++) stepRoom(r, f, b0);
}

/** A game opened in the training room, seat 0 at 100 × 30 with key releases and a mouse. */
function opened(options: Record<string, string> = {}): BrawlState {
  const s = initBrawl(31, { options: { start: 'training', ...options } });
  stepWith(s, cmd(Cmd.CAPS, 3));
  stepWith(s, cmd(Cmd.VIEW, 100 | (30 << 12)));
  return s;
}

const press = (b: number): number => packInput(b);

describe('the dummy', () => {
  it('Stand: presses nothing and stays where it is', () => {
    const { r, f } = bench(0, 1, 30);
    const x = f.p[1].x;
    run(r, f, 0, 120);
    expect(f.p[1].x).toBe(x);
    expect(f.p[1].st).toBe(St.STAND);
  });

  it('Guard: Braces through every strike, and a throw still takes it', () => {
    const { r, f } = bench(0, 1, 20, Dummy.GUARD);
    run(r, f, 0, 20);
    expect(f.p[1].st).toBe(St.GUARD);
    for (let i = 0; i < 5; i++) {
      place(f, connectGap(0, FIGHTERS[0]!.moves[0]!));
      run(r, f, B_LIGHT);
      run(r, f, 0, 30);
    }
    expect(f.p[1].hp).toBeGreaterThan(MAX_HEALTH - 30);
    expect(r.mvContact).toBe(Contact.GUARD);
    place(f, 16);
    run(r, f, B_LIGHT | B_HEAVY);
    run(r, f, 0, 40);
    expect(f.p[1].hp).toBeLessThan(MAX_HEALTH);
    expect(f.p[0].throwsLanded).toBe(1);
  });

  it('Jump: leaves the floor again and again', () => {
    const { r, f } = bench(0, 1, 40, Dummy.JUMP);
    let jumps = 0;
    let air = false;
    for (let i = 0; i < 300; i++) {
      run(r, f, 0);
      const up = f.p[1].y > 0;
      if (up && !air) jumps++;
      air = up;
    }
    expect(jumps).toBeGreaterThanOrEqual(4);
  });

  it('Strike: walks into reach, then strikes after each rest in turn, every third a Heavy', () => {
    const { r, f } = bench(0, 1, 50, Dummy.STRIKE);
    const starts: { frame: number; slot: number }[] = [];
    for (let i = 0; i < 600; i++) {
      const before = f.p[1].st;
      run(r, f, 0);
      if (f.p[1].st === St.ATTACK && before !== St.ATTACK) starts.push({ frame: f.frame, slot: f.p[1].slot });
    }
    expect(starts.length).toBeGreaterThanOrEqual(4);
    expect(Math.abs(f.p[1].x - f.p[0].x) >> 8).toBeLessThanOrEqual(reachOf(defOf(f, 1).moves[0]!, defOf(f, 0).halfWidth, false));
    expect(starts.slice(0, 3).map((s) => SLOT_NAMES[s.slot])).toEqual(['L', 'L', 'H']);
    // The rests come in turn (STRIKE_RESTS), counted from when the last strike was over.
    expect(new Set(STRIKE_RESTS).size).toBe(STRIKE_RESTS.length);
  });

  it('Record and Playback: your keys drive the dummy, then it does the same again, facing you', () => {
    const { r, f } = bench(0, 1, 40);
    // Record: forward for 20 frames (towards you), then a Light. Your own fighter does not move.
    const meX = f.p[0].x;
    const startX = f.p[1].x;
    stopAfterRecording(r, f, [...new Array<number>(20).fill(B_RIGHT), B_LIGHT, ...new Array<number>(30).fill(0)]);
    expect(f.p[0].x).toBe(meX);
    expect(f.p[1].x).toBeLessThan(startX);
    expect(r.recLen).toBe(51);
    expect(r.dummy).toBe(Dummy.PLAYBACK);
    // Played back from the same spot: the dummy walks at you again and swings.
    place(f, 40);
    const from = f.p[1].x;
    let swung = 0;
    for (let i = 0; i < 51; i++) {
      run(r, f, 0);
      if (f.p[1].st === St.ATTACK && f.p[1].t === 1) swung++;
    }
    expect(f.p[1].x).toBeLessThan(from);
    expect(swung).toBe(1);
    // A pause between two playbacks, then it starts over.
    run(r, f, 0, REC_GAP);
    expect(r.recAt).toBe(0);
  });

  it('a recording stops by itself at five seconds', () => {
    const { r, f } = bench(0, 1, 40);
    stopAfterRecording(r, f, new Array<number>(REC_MAX + 20).fill(0));
    expect(r.recLen).toBe(REC_MAX);
    expect(r.recording).toBe(0);
  });

  it('left and right become back and forward, and back again', () => {
    expect(relative(B_RIGHT, 1)).toBe(B_RIGHT);
    expect(relative(B_RIGHT, -1)).toBe(B_LEFT);
    expect(relative(B_LEFT | B_LIGHT, -1)).toBe(B_RIGHT | B_LIGHT);
    expect(relative(relative(B_LEFT | B_HEAVY, -1), -1)).toBe(B_LEFT | B_HEAVY);
  });
});

function stopAfterRecording(r: TrainingRoom, f: Fight, keys: readonly number[]): void {
  r.recording = 1;
  r.recLen = 0;
  r.dummy = Dummy.RECORD;
  for (const b of keys) {
    if (r.recording === 0) break;
    run(r, f, b);
  }
  if (r.recording === 1) {
    r.recording = 0;
    r.recAt = 0;
    r.dummy = Dummy.PLAYBACK;
  }
}

describe('the room never ends a round, and puts health and Bread back', () => {
  it('a knockout is undone on the spot: still fighting, health back, no KO reported', () => {
    const { r, f } = bench(0, 1, connectGap(0, FIGHTERS[0]!.moves[1]!));
    f.p[1].hp = 1;
    run(r, f, B_HEAVY);
    let ko = false;
    for (let i = 0; i < 60; i++) {
      run(r, f, 0);
      if (f.ev.some((e) => (e & 255) === 14)) ko = true;
    }
    expect(f.phase).toBe(Phase.FIGHT);
    expect(f.p[1].hp).toBe(MAX_HEALTH);
    expect(f.p[0].wins + f.p[1].wins).toBe(0);
    expect(ko).toBe(false);
  });

  it('health comes back once a fighter is left alone; Refill Off keeps the damage; Bread stays full', () => {
    const heavy = connectGap(0, FIGHTERS[0]!.moves[1]!);
    const { r, f } = bench(0, 1, heavy);
    run(r, f, B_HEAVY);
    run(r, f, 0, 10);
    expect(f.p[1].hp).toBeLessThan(MAX_HEALTH);
    expect(f.p[0].meter).toBe(METER_MAX);
    run(r, f, 0, REFILL_AFTER + 40);
    expect(f.p[1].hp).toBe(MAX_HEALTH);
    r.refill = Refill.OFF;
    place(f, heavy);
    run(r, f, B_HEAVY);
    run(r, f, 0, REFILL_AFTER + 60);
    expect(f.p[1].hp).toBeLessThan(MAX_HEALTH);
    // No clock.
    expect(f.timer).toBeGreaterThan(59 * 60);
  });
});

// ─── Hitboxes and frame data against the tables ─────────────────────────────────────────────────

const PLAIN = FIGHTERS.flatMap((def, fi) => def.moves.map((m, slot) => ({ def, fi, m, slot }))).filter(
  ({ m }) => isStrike(m) && m.hits === 1 && (m.flags & F_AIR) === 0 && m.rise === undefined && m.cost === 0,
);
const label = (row: (typeof PLAIN)[number]): string => `${row.def.name} ${SLOT_NAMES[row.slot]} (${row.m.name})`;

/** The gap at which the move connects on its first active frame (as fighters.test.ts finds it). */
function connectGap(fi: number, m: MoveDef): number {
  const half = FIGHTERS[1]!.halfWidth;
  return Math.max(FIGHTERS[fi]!.halfWidth + half, reachOf(m, half, false) - 2);
}

describe('the hitbox overlay is the box the simulation tests', () => {
  it.each(PLAIN.map((row) => [label(row), row] as const))('%s: drawn where it hits, and not where it misses', (_name, { fi, slot, m }) => {
    for (const [gap, connects] of [
      [connectGap(fi, m), true],
      [reachOf(m, FIGHTERS[1]!.halfWidth, false) + 4, false],
    ] as const) {
      const { r, f } = bench(fi, 1, gap);
      r.show = Show.HITBOXES;
      stepRoom(r, f, buttonsOf(slot));
      // Up to the first active frame.
      while (f.p[0].st === St.ATTACK && f.p[0].t <= m.startup) stepRoom(r, f, 0);
      const boxes = boxesOf(f);
      const hit = boxes.find((b) => b.kind === BoxKind.HIT && b.p === 0);
      const hurt = boxes.find((b) => b.kind === BoxKind.HURT && b.p === 1)!;
      expect(hit, 'a hitbox in the active frames').toBeDefined();
      // Its size is the table's.
      expect(hit!.x1 - hit!.x0).toBe(m.box![1] - m.box![0]);
      expect(hit!.y1 - hit!.y0).toBe(m.box![3] - m.box![2]);
      expect(hurt.x1 - hurt.x0).toBe(2 * (FIGHTERS[1]!.halfWidth + 1));
      expect(hurt.y1 - hurt.y0).toBe(FIGHTERS[1]!.height);
      expect(overlaps(hit!, hurt)).toBe(connects);
      // And the simulation agrees on the next frame.
      expect(f.p[0].touched !== 0).toBe(connects);
    }
  });

  it('outside the active frames there is no hitbox, and a throw shows its reach', () => {
    const { r, f } = bench(0, 1, 16);
    stepRoom(r, f, B_LIGHT);
    expect(boxesOf(f).some((b) => b.kind === BoxKind.HIT)).toBe(false);
    const { r: r2, f: f2 } = bench(0, 1, 16);
    stepRoom(r2, f2, B_LIGHT | B_HEAVY);
    const throwMove = FIGHTERS[0]!.moves[5]!;
    while (f2.p[0].st === St.ATTACK && f2.p[0].t <= throwMove.startup) stepRoom(r2, f2, 0);
    if (f2.p[0].touched === 0) expect(boxesOf(f2).some((b) => b.kind === BoxKind.GRAB)).toBe(true);
    else expect(f2.p[0].touched).toBe(3);
  });

  it('a shot in flight has its box', () => {
    const { r, f } = bench(0, 1, 50);
    stepRoom(r, f, buttonsOf(6));
    for (let i = 0; i < 30 && f.shot[0].live === 0; i++) stepRoom(r, f, 0);
    expect(boxesOf(f).filter((b) => b.kind === BoxKind.SHOT)).toHaveLength(1);
  });
});

describe('the frame-data readout matches the tables', () => {
  const readable = PLAIN.filter(({ m }) => (m.flags & (F_KNOCKDOWN | F_LAUNCH)) === 0);

  it.each(readable.map((row) => [label(row), row] as const))('%s: on hit and on guard, as its row says', (_name, { fi, slot, m }) => {
    for (const guard of [false, true]) {
      const { r, f } = bench(fi, 1, connectGap(fi, m), guard ? Dummy.GUARD : Dummy.STAND);
      run(r, f, 0, 12);
      place(f, connectGap(fi, m));
      stepRoom(r, f, buttonsOf(slot));
      for (let i = 0; i < 200 && r.mvState !== 3; i++) stepRoom(r, f, 0);
      expect(r.mvSlot).toBe(slot);
      expect(r.mvContact).toBe(guard ? Contact.GUARD : Contact.HIT);
      expect(r.mvHasAdv).toBe(1);
      expect(r.mvAdv).toBe(guard ? onGuard(m) : onHit(m));
      const [table, last] = frameReadout(r)!;
      expect(table).toContain(`startup ${m.startup}`);
      expect(table).toContain(`active ${m.active}`);
      expect(table).toContain(`recovery ${m.recovery}`);
      const adv = guard ? onGuard(m) : onHit(m);
      expect(last).toContain(`${adv > 0 ? '+' : ''}${adv} frames`);
    }
  });

  it('a move that touches nothing reads as missed', () => {
    const { r, f } = bench(0, 1, 60);
    run(r, f, B_HEAVY);
    run(r, f, 0, 60);
    expect(r.mvContact).toBe(Contact.WHIFF);
    expect(frameReadout(r)![1]).toBe('Last: missed');
  });
});

describe('the Brace readout: Perfect, early, held, late', () => {
  /** The dummy strikes; you Brace `lead` frames before its Light would land (0: no Brace; -1: hold it). */
  function braceAt(lead: number): TrainingRoom {
    const { r, f } = bench(0, 1, 20, Dummy.STRIKE);
    const light = FIGHTERS[1]!.moves[0]!;
    for (let i = 0; i < 400; i++) {
      const b = lead < 0 ? B_BRACE : 0;
      stepRoom(r, f, b);
      if (f.p[1].st === St.ATTACK && f.p[1].t === 1 && f.p[1].slot === 0) {
        // The strike lands on the step after its startup: frame startup + 1 of the move.
        const land = light.startup + 1;
        for (let t = 2; t <= land + 2; t++) stepRoom(r, f, lead < 0 || (lead > 0 && t === land - lead + 1) ? B_BRACE : 0);
        break;
      }
    }
    run(r, f, 0, 30);
    return r;
  }

  it('a tap just before the hit is a Perfect Brace', () => {
    const r = braceAt(2);
    expect(r.brKind).toBe(BraceNote.PERFECT);
    expect(braceText(r)).toBe('PERFECT BRACE!');
  });

  it('a tap too soon guards, and says by how many frames', () => {
    // The dummy's Light lands on its 6th frame, so leads up to 5 can be pressed after it starts.
    const notes = [1, 2, 3, 4, 5].map((lead) => braceAt(lead));
    // The Perfect window is PERFECT_FRAMES frames wide.
    expect(notes.slice(0, PERFECT_FRAMES).every((r) => r.brKind === BraceNote.PERFECT)).toBe(true);
    const early = notes[PERFECT_FRAMES]!;
    expect(early.brKind).toBe(BraceNote.EARLY);
    expect(early.brN).toBe(1);
    expect(braceText(early)).toContain('1f early');
  });

  it('a held Brace guards but is never Perfect', () => {
    const r = braceAt(-1);
    expect(r.brKind).toBe(BraceNote.HELD);
  });

  it('no Brace at all is a hit', () => {
    const r = braceAt(0);
    expect(r.brKind).toBe(BraceNote.LATE);
  });
});

describe('the input display', () => {
  it('lists your inputs newest first, with how long each was held', () => {
    const { r, f } = bench(0, 1, 40);
    run(r, f, B_RIGHT, 5);
    run(r, f, B_RIGHT | B_LIGHT, 1);
    run(r, f, 0, 3);
    expect(Array.from(r.hist.subarray(0, 3)).map(inputText)).toEqual(['.', '>L', '>']);
    expect(Array.from(r.histT.subarray(0, 3))).toEqual([3, 1, 5]);
    for (let i = 0; i < 30; i++) run(r, f, i & 1 ? B_LEFT : 0);
    expect(r.histN).toBe(HIST);
  });
});

// ─── Through the module ──────────────────────────────────────────────────────────────────────────

describe('the training room through the module', () => {
  it('opens straight into a fight with no intro and no clock; the pause card is the training card', () => {
    const s = opened({ fighter: 'zip', foe: 'mandy' });
    expect(s.screen).toBe(Screen.FIGHT);
    expect(s.fight.phase).toBe(Phase.FIGHT);
    expect(s.fight.who).toEqual([2, 3]);
    stepWith(s, cmd(Cmd.PAUSE));
    expect(s.paused).toBe(1);
    const r = roomOf(s)!;
    expect(cardItems(r)[0]).toBe(Item.RESUME);
    // Down to the dummy line, Right: Guard; Right again: Jump; Left: back to Guard.
    stepWith(s, cmd(Cmd.NAV, 1));
    stepWith(s, cmd(Cmd.NAV, 3));
    expect(r.dummy).toBe(Dummy.GUARD);
    stepWith(s, cmd(Cmd.NAV, 3));
    expect(r.dummy).toBe(Dummy.JUMP);
    stepWith(s, cmd(Cmd.NAV, 2));
    expect(r.dummy).toBe(Dummy.GUARD);
    // Playback is offered only once something was recorded.
    for (let i = 0; i < 6; i++) {
      stepWith(s, cmd(Cmd.NAV, 3));
      expect(r.dummy).not.toBe(Dummy.PLAYBACK);
      expect(r.dummy).not.toBe(Dummy.RECORD);
    }
  });

  it('every line of the training card works by keys', () => {
    const s = opened();
    const r = roomOf(s)!;
    stepWith(s, cmd(Cmd.PAUSE));
    const go = (item: number, dir: 'enter' | 'right' = 'enter'): void => {
      const at = cardItems(r).indexOf(item);
      while (r.card !== at) stepWith(s, cmd(Cmd.NAV, 1));
      stepWith(s, dir === 'enter' ? cmd(Cmd.CONFIRM) : cmd(Cmd.NAV, 3));
    };
    for (const [item, bit] of [
      [Item.HITBOXES, Show.HITBOXES],
      [Item.FRAMES, Show.FRAMES],
      [Item.INPUTS, Show.INPUTS],
    ] as const) {
      const before = r.show & bit;
      go(item);
      expect(r.show & bit).not.toBe(before);
    }
    go(Item.REFILL, 'right');
    expect(r.refill).toBe(Refill.HEALTH);
    go(Item.FIGHTER, 'right');
    expect([r.me, s.fight.who[0], s.paused]).toEqual([1, 1, 1]);
    go(Item.FOE, 'right');
    expect(s.fight.who[1]).toBe(r.foe);
    go(Item.MOVES);
    expect(s.moves).toBe(1);
    stepWith(s, cmd(Cmd.BACK));
    expect([s.moves, s.paused]).toEqual([0, 1]);
    go(Item.CONTROLS);
    expect(s.help).toBe(1);
    stepWith(s, cmd(Cmd.BACK));
    // Record: the game resumes and your keys drive the dummy; the card stops it.
    go(Item.RECORD);
    expect([r.recording, s.paused]).toEqual([1, 0]);
    for (let i = 0; i < 30; i++) stepWith(s, press(B_LEFT));
    stepWith(s, cmd(Cmd.PAUSE));
    go(Item.RECORD);
    // 30 frames of keys, and the frame the card closed on (nothing pressed).
    expect([r.recording, r.dummy, r.recLen]).toEqual([0, Dummy.PLAYBACK, 31]);
    go(Item.RESUME);
    expect(s.paused).toBe(0);
    stepWith(s, cmd(Cmd.PAUSE));
    go(Item.LEAVE);
    expect(s.screen).toBe(Screen.MENU);
  });

  it('every line of the training card works by mouse; a click beside the card resumes', () => {
    const s = opened();
    const r = roomOf(s)!;
    stepWith(s, cmd(Cmd.PAUSE));
    const items = cardItems(r);
    const lay = roomCardLayout(100, 30, items.length);
    const at = (item: number, right = true): number => {
      const spot = lay.items[items.indexOf(item)]!;
      return packXY(right ? spot.x + spot.w - 2 : spot.x + 1, spot.y);
    };
    stepWith(s, cmd(Cmd.HOVER, at(Item.DUMMY)));
    expect(s.hover[0]).toBe(lay.items[1]!.id);
    stepWith(s, cmd(Cmd.CLICK, at(Item.DUMMY)));
    expect(r.dummy).toBe(Dummy.GUARD);
    // The arrow at the left of the value goes back; the line's name goes on, as Enter does.
    const line = lay.items[items.indexOf(Item.DUMMY)]!;
    const back = (): number => packXY(line.x + line.w - 1 - `< ${itemLabel(r, Item.DUMMY)[1]} >`.length, line.y);
    stepWith(s, cmd(Cmd.CLICK, back()));
    expect(r.dummy).toBe(Dummy.STAND);
    stepWith(s, cmd(Cmd.CLICK, at(Item.DUMMY, false)));
    expect(r.dummy).toBe(Dummy.GUARD);
    stepWith(s, cmd(Cmd.CLICK, back()));
    const before = r.show;
    stepWith(s, cmd(Cmd.CLICK, at(Item.HITBOXES)));
    expect(r.show).toBe(before ^ Show.HITBOXES);
    stepWith(s, cmd(Cmd.CLICK, at(Item.MOVES)));
    expect(s.moves).toBe(1);
    stepWith(s, cmd(Cmd.CLICK, packXY(0, 0)));
    expect(s.moves).toBe(0);
    stepWith(s, cmd(Cmd.CLICK, packXY(0, 0)));
    expect(s.paused).toBe(0);
  });

  it('each arrow of the card is drawn where a click on it steps that way', () => {
    for (const [w, h] of [[157, 47], [77, 23], [57, 19]] as const) {
      for (const item of [Item.DUMMY, Item.REFILL, Item.FIGHTER, Item.FOE]) {
        for (const [arrow, steps] of [['<', -1], ['>', 1]] as const) {
          const s = opened();
          stepWith(s, cmd(Cmd.VIEW, w | (h << 12)));
          stepWith(s, cmd(Cmd.PAUSE));
          const r = roomOf(s)!;
          const spot = roomCardLayout(w, h, cardItems(r).length).items[cardItems(r).indexOf(item)];
          // The smallest view has no room for the last lines of the card.
          if (spot === undefined) continue;
          const value = (): string => itemLabel(r, item)[1];
          const want = structuredClone(s);
          stepWith(want, cmd(Cmd.NAV, 1));
          roomOf(want)!.card = cardItems(r).indexOf(item);
          stepWith(want, cmd(Cmd.NAV, steps < 0 ? 2 : 3));
          const view = makeView(w, h);
          renderBrawl(s, view, drawCtx());
          const x = view.rowText(spot.y).indexOf(arrow, spot.x + 2);
          expect(x, `${w}x${h}`).toBeGreaterThan(spot.x);
          const before = value();
          stepWith(s, cmd(Cmd.CLICK, packXY(x, spot.y)));
          expect(value(), `${w}x${h} ${before} ${arrow}`).toBe(itemLabel(roomOf(want)!, item)[1]);
          expect(value()).not.toBe(before);
        }
      }
    }
  });

  it('the button in the free room opens the card, by mouse', () => {
    for (const [w, h] of [[157, 47], [77, 23], [57, 19]] as const) {
      const s = opened();
      stepWith(s, cmd(Cmd.VIEW, w | (h << 12)));
      const b = panelLayout(w, h, roomOf(s)!).buttons[0]!;
      const view = makeView(w, h);
      renderBrawl(s, view, drawCtx());
      expect(view.rowText(b.y).slice(b.x, b.x + b.w)).toContain('Training menu P');
      stepWith(s, cmd(Cmd.CLICK, packXY(b.x + b.w - 1, b.y)));
      expect(s.paused).toBe(1);
    }
  });

  it('snapshot and restore return the identical room, recording and all', () => {
    const s = opened();
    const r = roomOf(s)!;
    r.show = 7;
    stepWith(s, cmd(Cmd.PAUSE));
    for (let i = 0; i < 2; i++) stepWith(s, cmd(Cmd.NAV, 1));
    stepWith(s, cmd(Cmd.CONFIRM));
    for (let i = 0; i < 40; i++) stepWith(s, press(i < 20 ? B_RIGHT : B_LIGHT));
    const bytes = snapshotBrawl(s);
    const back = restoreBrawl(bytes);
    expect(snapshotBrawl(back)).toEqual(bytes);
    expect(roomOf(back)).toEqual(r);
    // The two go on to the same state.
    for (let i = 0; i < 120; i++) {
      stepWith(s, press(i & 4 ? B_HEAVY : 0));
      stepWith(back, press(i & 4 ? B_HEAVY : 0));
    }
    expect(snapshotBrawl(back)).toEqual(snapshotBrawl(s));
    expect(loadRoom(saveRoom(r))).toEqual(r);
    expect(() => loadRoom(saveRoom(r).subarray(2))).toThrow(RangeError);
  });

  it('the bench fights are what the room plays: same steps, same frames', () => {
    // The room's step is the plain fight step with the dummy's buttons and the knockout undone.
    const a = lab(0, 1, { gap: 20 });
    const b = lab(0, 1, { gap: 20 });
    const r = newRoom(0, 1, 0, false);
    r.refill = Refill.OFF;
    for (let i = 0; i < 90; i++) {
      stepRoom(r, a, i % 30 === 0 ? B_LIGHT : 0);
      stepFight(b, i % 30 === 0 ? B_LIGHT : 0, 0);
    }
    expect(a.p[1].hp).toBe(b.p[1].hp);
    expect(a.p[0].x).toBe(b.p[0].x);
  });
});
