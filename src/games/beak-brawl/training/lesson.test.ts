/**
 * The how-to-play lesson played through the module from its first step to its end by a scripted
 * player, the lesson panel's buttons by mouse, and the move list generated from the frame data.
 */

import { describe, expect, it } from 'vitest';

import type { InputEvent } from '../../../engine/contracts/index.js';
import { key, mouse } from '../../../engine/game/testing/fakes.js';
import { reachOf } from '../bot.js';
import { B_BRACE, B_DOWN, B_HEAVY, B_LEFT, B_LIGHT, B_RIGHT, B_SPECIAL, B_UP, St, type FighterDef, type MoveDef } from '../data.js';
import { FIGHTERS } from '../fighters.js';
import { hudRows, scaleFor } from '../layout.js';
import { ACTION_BACK, ACTION_CONFIRM, BACK_CLICK, CONFIRM_KEY, CONFIRM_SPACE, Cmd, argOfInput, brawlInput, brawlSample, cmdOfInput, packInput, packXY } from '../module-keymap.js';
import { modeIndex } from '../modes.js';
import { Screen, initBrawl, restoreBrawl, snapshotBrawl, type BrawlState } from '../module-state.js';
import { defOf } from '../state.js';
import { renderBrawl } from '../surface-render.js';
import { VIEW_SIZES, cmd, drawCtx, makeView, stepWith } from '../test-view.js';
import { relative } from './dummy.js';
import { PanelAct, hudTop, panelActs, panelLayout } from './layout.js';
import { LESSON_DONE, LESSON_STEPS, Step, lessonCard } from './lesson.js';
import { roomOf } from './mode.js';
import { moveListLines, moveListRows } from './move-list.js';
import type { TrainingRoom } from './room.js';

/** The lesson opened at 100 × 30, `release`: whether the terminal reports key releases. */
function lesson(release: boolean, fighter = 'quill', options: Record<string, string> = {}): BrawlState {
  const s = initBrawl(41, { options: { start: 'lesson', fighter, ...options } });
  stepWith(s, cmd(Cmd.CAPS, (release ? 1 : 0) | 2));
  stepWith(s, cmd(Cmd.VIEW, 100 | (30 << 12)));
  return s;
}

/** A player who reads the lesson card and does what it says. Buttons for the frame, relative to facing. */
function pupil(s: BrawlState, r: TrainingRoom, n: number): number {
  const f = s.fight;
  const me = f.p[0];
  const gap = Math.abs(f.p[1].x - me.x) >> 8;
  const def = defOf(f, 0);
  const foeHalf = defOf(f, 1).halfWidth;
  const free = me.st === St.STAND;
  const fwd = relative(B_RIGHT, me.face);
  const back = relative(B_LEFT, me.face);
  const near = (m: MoveDef): boolean => gap <= reachOf(m, foeHalf, false) - 3;
  switch (r.lesson) {
    case Step.MOVE:
      if (r.la < 25) return fwd;
      if (r.lb < 25) return back;
      return n % 2 === 0 ? B_UP : 0;
    case Step.STRIKE: {
      const m = def.moves[r.la === 0 ? 0 : 1]!;
      if (!near(m)) return free ? fwd : 0;
      return free && n % 8 === 0 ? (r.la === 0 ? B_LIGHT : B_HEAVY) : 0;
    }
    case Step.BRACE:
      // The hold scheme: keep T down, every strike is guarded.
      return B_BRACE;
    case Step.THROW: {
      if (gap > def.halfWidth + foeHalf + def.moves[5]!.range - 1) return free ? fwd : 0;
      return free && n % 6 === 0 ? B_LIGHT | B_HEAVY : 0;
    }
    case Step.SPECIAL:
      if (!free || n % 40 !== 0) return 0;
      return [B_SPECIAL, B_SPECIAL | fwd, B_SPECIAL | back, B_SPECIAL | B_DOWN][(n / 40) % 4]!;
    default:
      return 0;
  }
}

/** Plays the lesson to its end. Returns the frames it took. */
function playLesson(s: BrawlState): number {
  const r = roomOf(s)!;
  for (let n = 0; n < 20_000; n++) {
    if (r.lesson === LESSON_DONE) return n;
    stepWith(s, packInput(pupil(s, r, n)));
  }
  throw new Error(`the lesson stuck at step ${r.lesson}: ${JSON.stringify(lessonCard(r, true).goals)}`);
}

describe('the how-to-play lesson', () => {
  it.each([
    ['with key releases', true],
    ['without key releases', false],
  ] as const)('can be played from the first step to the end, %s', (_name, release) => {
    const s = lesson(release);
    const r = roomOf(s)!;
    expect(s.screen).toBe(Screen.FIGHT);
    expect(r.lesson).toBe(Step.MOVE);
    const seen: number[] = [];
    for (let n = 0; n < 20_000 && r.lesson !== LESSON_DONE; n++) {
      if (seen[seen.length - 1] !== r.lesson) seen.push(r.lesson);
      stepWith(s, packInput(pupil(s, r, n)));
    }
    expect(seen).toEqual([1, 2, 3, 4, 5]);
    expect(r.lesson).toBe(LESSON_DONE);
    expect(lessonCard(r, release).title).toBe('LESSON COMPLETE');
    expect(panelActs(r).map(([a]) => a)).toEqual([PanelAct.FIGHT, PanelAct.LEAVE]);
  });

  it('the LESSON COMPLETE card fits two 78-column rows, so 80x24 never cuts it', () => {
    const card = lessonCard(roomOf(lesson(true))!, true);
    const done = lessonCard({ ...roomOf(lesson(true))!, lesson: LESSON_DONE } as never, true);
    expect(done.title).toBe('LESSON COMPLETE');
    expect(card.how.length).toBeGreaterThan(0);
    for (const line of done.how) expect(line.length).toBeLessThanOrEqual(78);
    expect(done.goals).toEqual([]);
  });

  it('each step\'s card says what to do in the scheme the terminal has', () => {
    const s = lesson(true);
    const r = roomOf(s)!;
    for (let step = 1; step <= LESSON_STEPS; step++) {
      r.lesson = step;
      const hold = lessonCard(r, true);
      const taps = lessonCard(r, false);
      expect(hold.goals.length).toBeGreaterThan(0);
      expect(hold.goals.every(([, done]) => !done)).toBe(true);
      if (step === Step.MOVE) {
        expect(hold.how.join(' ')).toContain('Hold D');
        expect(taps.how.join(' ')).toContain('no key releases');
      }
    }
  });

  it('works for every fighter', () => {
    for (const def of FIGHTERS) {
      const s = lesson(true, def.id);
      expect(playLesson(s)).toBeLessThan(20_000);
    }
  });

  it('the panel\'s buttons work by mouse: Skip step through to the end, then a fight against the computer', () => {
    const s = lesson(false);
    const r = roomOf(s)!;
    const click = (i: number): void => {
      const b = panelLayout(100, 30, r).buttons[i]!;
      stepWith(s, cmd(Cmd.CLICK, packXY(b.x + 1, b.y)));
    };
    for (let step = 1; step <= LESSON_STEPS; step++) {
      expect(r.lesson).toBe(step);
      click(0);
    }
    expect(r.lesson).toBe(LESSON_DONE);
    click(0);
    expect(s.mode).toBe(modeIndex('versus'));
    expect(s.screen).toBe(Screen.SELECT);
  });

  it('the panel\'s Leave goes to the mode menu, and the lesson is in the mode menu', () => {
    const s = lesson(true);
    const r = roomOf(s)!;
    const b = panelLayout(100, 30, r).buttons[1]!;
    stepWith(s, cmd(Cmd.CLICK, packXY(b.x + 1, b.y)));
    expect(s.screen).toBe(Screen.MENU);
  });

  it('the keys on the buttons: Enter skips a step, Backspace leaves; Space and the right button do neither', () => {
    const s = lesson(true);
    const r = roomOf(s)!;
    for (let step = 1; step <= LESSON_STEPS; step++) {
      stepWith(s, cmd(Cmd.CONFIRM, CONFIRM_SPACE));
      stepWith(s, cmd(Cmd.CONFIRM, 0));
      stepWith(s, cmd(Cmd.BACK, BACK_CLICK));
      expect([r.lesson, s.screen, s.paused]).toEqual([step, Screen.FIGHT, 0]);
      stepWith(s, cmd(Cmd.CONFIRM, CONFIRM_KEY));
      expect(r.lesson).toBe(step + 1);
    }
    // Done: Enter goes on to a fight against the computer. It led into an endless room with a dummy.
    stepWith(s, cmd(Cmd.CONFIRM, CONFIRM_KEY));
    expect([s.mode, s.screen]).toEqual([modeIndex('versus'), Screen.SELECT]);
    // In the free room neither key means anything.
    const room = initBrawl(4, { options: { start: 'training' } });
    const at = [room.screen, room.paused];
    stepWith(room, cmd(Cmd.CONFIRM, CONFIRM_KEY));
    stepWith(room, cmd(Cmd.BACK));
    expect([room.screen, room.paused]).toEqual(at);
    const again = lesson(true);
    stepWith(again, cmd(Cmd.BACK));
    expect(again.screen).toBe(Screen.MENU);
    // What the keyboard sends for each of them.
    const sent = (ev: InputEvent, action: string): number => {
      const ctx = { held: {} as never, actions: [action], view: { width: 100, height: 30 }, caps: { releaseEvents: true, mouse: true }, isHeld: () => false, pressed: () => false, frame: 0 };
      brawlInput(ev, ctx as never);
      for (let i = 0; i < 6; i++) {
        const input = brawlSample(ctx as never);
        if (cmdOfInput(input) === Cmd.CONFIRM || cmdOfInput(input) === Cmd.BACK) return argOfInput(input);
      }
      return -1;
    };
    expect([sent(key('enter'), ACTION_CONFIRM), sent(key('space'), ACTION_CONFIRM), sent(key('backspace'), ACTION_BACK), sent(mouse('down', 1, 1, { button: 'right' }), ACTION_BACK)]).toEqual([CONFIRM_KEY, CONFIRM_SPACE, 0, BACK_CLICK]);
  });

  it('says every line whole, with its buttons where a click finds them, in every view and both schemes', () => {
    for (const [w, h] of [...VIEW_SIZES, [92, 34], [96, 34], [104, 36], [157, 47]] as const) {
      for (const release of [true, false]) {
        const s = lesson(release);
        const r = roomOf(s)!;
        for (let step = 1; step <= LESSON_DONE; step++) {
          r.lesson = step;
          const where = `${w}x${h} step ${step} ${release ? 'hold' : 'taps'}`;
          const lay = panelLayout(w, h, r);
          const view = makeView(w, h);
          renderBrawl(s, view, drawCtx());
          const rows = view.toText().split('\n');
          const panel = rows.slice(lay.box.y, lay.box.y + lay.box.h).map((l) => l.slice(lay.box.x, lay.box.x + lay.box.w)).join(' ').replace(/\s+/g, ' ');
          const card = lessonCard(r, release);
          for (const line of card.how) expect(panel, where).toContain(line);
          for (const [goal] of card.goals) expect(panel, where).toContain(goal);
          panelActs(r).forEach(([, label, key], i) => {
            const b = lay.buttons[i]!;
            expect(rows[b.y]!.slice(b.x, b.x + b.w), where).toContain(`${label} ${key}`);
          });
          // The dock ends above the heads of the two.
          if (lay.dock) expect(lay.box.y + lay.box.h, where).toBeLessThan(h - 9 * scaleFor(w, h));
        }
      }
    }
  });

  it('the panel sits under the HUD (its row count is kept in step with layout.ts)', () => {
    for (const w of [76, 91, 92, 160]) for (let h = 11; h <= 80; h++) expect(hudTop(w, h)).toBe(hudRows(w, h));
  });

  it('a first launch opens on the lesson', () => {
    const s = initBrawl(1, { options: { firstLaunch: true } });
    expect(roomOf(s)?.lesson).toBe(Step.MOVE);
    expect(initBrawl(1, { options: {} }).screen).toBe(Screen.MENU);
  });

  it('snapshots part-way through the lesson restore to the identical state', () => {
    const s = lesson(true);
    const r = roomOf(s)!;
    for (let n = 0; n < 400; n++) stepWith(s, packInput(pupil(s, r, n)));
    const bytes = snapshotBrawl(s);
    expect(snapshotBrawl(restoreBrawl(bytes))).toEqual(bytes);
    expect(roomOf(restoreBrawl(bytes))).toEqual(r);
  });
});

describe('the move list is generated from the frame data', () => {
  it('lists every move of the fighter with its numbers from the table', () => {
    for (const def of FIGHTERS) {
      const rows = moveListRows(def);
      for (const row of rows) {
        const m = def.moves[row.slot]!;
        expect([row.name, row.startup, row.active, row.recovery]).toEqual([m.name, m.startup, m.active, m.recovery]);
      }
      // Light, Heavy and the throw are always there.
      expect(rows.map((r) => r.input)).toEqual(expect.arrayContaining(['Light', 'Heavy']));
    }
  });

  it('a change to a table value changes the list', () => {
    const def = FIGHTERS[0]!;
    const before = moveListLines(def, 100).lines.join('\n');
    const light = def.moves[0]!;
    const changed: FighterDef = {
      ...def,
      moves: def.moves.map((m, i) => (i === 0 ? { ...light, startup: light.startup + 7, name: 'Big Peck' } : m)),
    };
    const after = moveListLines(changed, 100).lines.join('\n');
    expect(after).not.toBe(before);
    const row = moveListRows(changed).find((r) => r.slot === 0)!;
    expect(row.startup).toBe(light.startup + 7);
    expect(row.name).toBe('Big Peck');
    // Slower startup, same recovery: on hit and on guard are unchanged, the line shows the new startup.
    expect(after).toContain('Big Peck');
    const recov: FighterDef = { ...def, moves: def.moves.map((m, i) => (i === 0 ? { ...light, recovery: light.recovery + 5 } : m)) };
    const was = moveListRows(def).find((r) => r.slot === 0)!;
    const now = moveListRows(recov).find((r) => r.slot === 0)!;
    expect(Number(now.onHit)).toBe(Number(was.onHit) - 5);
    expect(Number(now.onGuard)).toBe(Number(was.onGuard) - 5);
  });

  it('opens from the pause card, pages between you and the foe, and closes by key and by mouse', () => {
    const s = initBrawl(3, { options: { start: 'fight', fighter: 'zip', foe: 'bruna' } });
    stepWith(s, cmd(Cmd.CAPS, 3));
    stepWith(s, cmd(Cmd.VIEW, 100 | (30 << 12)));
    stepWith(s, cmd(Cmd.PAUSE));
    stepWith(s, cmd(Cmd.NAV, 1));
    stepWith(s, cmd(Cmd.NAV, 1));
    stepWith(s, cmd(Cmd.CONFIRM));
    expect(s.moves).toBe(1);
    stepWith(s, cmd(Cmd.NAV, 3));
    expect(s.moves).toBe(2);
    stepWith(s, cmd(Cmd.NAV, 2));
    expect(s.moves).toBe(1);
    stepWith(s, cmd(Cmd.BACK));
    expect([s.moves, s.paused]).toEqual([0, 1]);
    // A save while it is open restores it open.
    stepWith(s, cmd(Cmd.CONFIRM));
    expect(s.moves).toBe(1);
    const bytes = snapshotBrawl(s);
    expect(restoreBrawl(bytes).moves).toBe(1);
    expect(snapshotBrawl(restoreBrawl(bytes))).toEqual(bytes);
  });
});
