// The match-setup card and house ducks: the hub seats you and one bot (meta.players.min), and the
// how-to-play card before the first turn turns that into two to four ducks, a level for every bot
// duck and a turn limit, by keys and by the mouse. Ducks beyond the host's seats are house ducks the
// step plays itself. Also: achievements go to the person, whatever seat the person sits in.
import { describe, expect, it } from 'vitest';
import type { BotLevel, GameEvent, InputEvent, SeatInfo, SeatInput } from '../../engine/contracts/index.js';
import { Attr, createRng } from '../../engine/contracts/index.js';
import { defaultSeats } from '../../engine/app/index.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { TEST_THEME, fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { createSurface } from '../../engine/render/surface.js';
import { defaultMeasure } from '../../engine/render/text-measure.js';
import { BOT_AIM_AT, botLevelOf, lobBot, planBest } from './bot.js';
import { breadLobbers } from './engine.js';
import { act, arena, settle } from './fixtures.js';
import { houseInput, stepMatch } from './house.js';
import { LOB_KEYMAP, isLobInput } from './module-keymap.js';
import { LOB_CODEC } from './module-net.js';
import { deserializeLob, serializeLob } from './module-save.js';
import { ACHIEVEMENT, OPTION, drainLob, initLob, setupOpen } from './module-state.js';
import { CRUMB, SIM_HZ, TURN_SECONDS } from './rules.js';
import { lobLayout, setupLayout, type SetupChip } from './surface-layout.js';
import { renderLob, type LobRenderCtx } from './surface-render.js';
import {
  CTRL_BOT,
  CTRL_HOUSE,
  CTRL_PERSON,
  IN_PLAY,
  LEVELS,
  SETUP_DUCKS,
  SETUP_LEVEL,
  SETUP_TIMER,
  TURN_CHOICES,
  cloneLob,
  setupPick,
  type LobGame,
  type LobInput,
} from './types.js';

/** What the hub seats today: you and one Normal bot. */
const HUB = defaultSeats(breadLobbers.meta);
const VIEW = { width: 80, height: 24 };

function hubMatch(seed = 7): LobGame {
  return breadLobbers.init(seed, { mode: HUB.mode, seats: HUB.seats, viewport: VIEW, options: {}, perks: [] });
}

/** A key or mouse event through the game's own keymap and `input()`, applied in one step for seat 0. */
function press(st: LobGame, ev: InputEvent, view = VIEW): LobInput | null {
  const tracker = fakeTracker([LOB_KEYMAP]);
  const input = breadLobbers.input!(ev, { actions: tracker.feed(ev), view } as never);
  breadLobbers.step(st, input === null ? [] : [{ player: 0, input }], 0);
  drainLob(st);
  return input;
}

function chipOf(view: { width: number; height: number }, item: number, value: number): SetupChip {
  const chip = setupLayout(view.width, view.height)!.chips.find((c) => c.item === item && c.value === value);
  if (chip === undefined) throw new Error(`no chip ${item}/${value}`);
  return chip;
}

function click(st: LobGame, x: number, y: number, view = VIEW): LobInput | null {
  const input = press(st, mouse('down', x, y), view);
  press(st, mouse('up', x, y), view);
  return input;
}

describe('bread-lobbers match setup: the hub seats one bot, the card makes it up to three', () => {
  it('starts as the hub seated it: you and one Normal bot seat, a 20 s turn, the card focused on Ducks', () => {
    const st = hubMatch();
    expect(HUB.seats.map((s) => s.kind)).toEqual(['local', 'bot']);
    expect([st.seats, st.ctrl, st.levels.map((l) => LEVELS[l]), st.turnSteps / SIM_HZ, st.phase, setupOpen(st), st.setupRow]).toEqual([2, [CTRL_PERSON, CTRL_BOT], ['normal', 'normal'], TURN_SECONDS, 'ready', true, SETUP_DUCKS]);
  });

  it('by keys: Right adds ducks, Down moves to the next row that can change, Left and Right set each level and the turn limit', () => {
    const st = hubMatch();
    press(st, key('right'));
    press(st, key('right'));
    press(st, key('right')); // four is the most
    expect([st.seats, st.ctrl]).toEqual([4, [CTRL_PERSON, CTRL_BOT, CTRL_HOUSE, CTRL_HOUSE]]);
    // Down skips your own row: the bot seat is next.
    press(st, key('down'));
    expect(st.setupRow).toBe(SETUP_LEVEL + 1);
    press(st, key('left'));
    press(st, key('down'));
    expect(st.setupRow).toBe(SETUP_LEVEL + 2);
    press(st, key('right'));
    press(st, key('down'));
    press(st, key('down'));
    expect(st.setupRow).toBe(SETUP_TIMER);
    press(st, key('right'));
    press(st, key('right'));
    expect(st.levels.map((l) => LEVELS[l])).toEqual(['normal', 'easy', 'hard', 'normal']);
    expect(st.turnSteps).toBe(45 * SIM_HZ);
    expect(st.timer).toBe(45 * SIM_HZ);
    // Up goes back the same way, and Left takes a duck away again.
    for (let i = 0; i < 6; i++) press(st, key('up'));
    expect(st.setupRow).toBe(SETUP_DUCKS);
    press(st, key('left'));
    expect([st.seats, st.ctrl, st.levels.length, st.wins]).toEqual([3, [CTRL_PERSON, CTRL_BOT, CTRL_HOUSE], 3, [0, 0, 0]]);
    expect(st.phase).toBe('ready');
    // Space starts the match with that setup, and the setup is closed from then on.
    press(st, key('space'));
    expect([st.phase, setupOpen(st), st.seats]).toEqual(['aim', false, 3]);
    press(st, key('right'));
    expect(st.seats).toBe(3);
  });

  it('a match set up on the card is the very match `options.ducks` starts: the same banks, ducks and wind', () => {
    const st = hubMatch(4242);
    press(st, key('right'));
    press(st, key('right'));
    const opted = breadLobbers.init(4242, { mode: HUB.mode, seats: HUB.seats, viewport: VIEW, options: { [OPTION.ducks]: 4 }, perks: [] });
    // (The card's match has stepped, so its music has started; nothing else differs.)
    expect(canonicalHash({ ...st, musicOn: false })).toBe(canonicalHash(opted));
    expect(st.ducks.map((d) => [d.x, d.y])).toEqual(opted.ducks.map((d) => [d.x, d.y]));
  });

  it.each([
    [57, 19],
    [64, 20],
    [80, 24],
    [120, 40],
    [200, 60],
  ])('by the mouse at %i×%i: a click on a chip or an arrow sets it, START starts, and nothing else answers', (width, height) => {
    const view = { width, height };
    const st = hubMatch();
    const three = chipOf(view, SETUP_DUCKS, 3);
    const got = click(st, three.rect.x + 1, three.rect.y, view);
    expect(got).toMatchObject({ kind: 'pull', phase: 'start', pick: setupPick(SETUP_DUCKS, 3) });
    expect([st.seats, st.phase]).toEqual([3, 'ready']);
    const hard = chipOf(view, SETUP_LEVEL + 2, 2);
    click(st, hard.rect.x + hard.rect.width - 1, hard.rect.y, view);
    const easy = chipOf(view, SETUP_LEVEL + 1, 0);
    click(st, easy.rect.x, easy.rect.y, view);
    const none = chipOf(view, SETUP_TIMER, TURN_CHOICES.indexOf(0));
    click(st, none.rect.x + 2, none.rect.y, view);
    expect([st.levels.map((l) => LEVELS[l]), st.turnSteps, st.setupRow, st.phase]).toEqual([['normal', 'easy', 'hard'], 0, SETUP_TIMER, 'ready']);
    // Your own row and the rows of ducks not in the match take no level.
    const mine = chipOf(view, SETUP_LEVEL, 2);
    click(st, mine.rect.x, mine.rect.y, view);
    const absent = chipOf(view, SETUP_LEVEL + 3, 2);
    click(st, absent.rect.x, absent.rect.y, view);
    expect([st.levels, st.seats, st.phase]).toEqual([[1, 0, 2], 3, 'ready']);
    // The arrows beside START move the focus, the arrows at the focused row's ends change it.
    const sl = setupLayout(width, height)!;
    click(st, sl.moves.x + 1, sl.moves.y, view);
    expect(st.setupRow).toBe(SETUP_LEVEL + 2);
    click(st, sl.less[SETUP_LEVEL + 2]!.x, sl.rowY[SETUP_LEVEL + 2]!, view);
    click(st, sl.more[SETUP_LEVEL + 1]!.x, sl.rowY[SETUP_LEVEL + 1]!, view); // not drawn: that row has no focus
    expect(st.levels).toEqual([1, 0, 1]);
    click(st, sl.moves.x + 3, sl.moves.y, view);
    expect(st.setupRow).toBe(SETUP_TIMER);
    click(st, sl.start.x + sl.start.width - 1, sl.start.y, view);
    expect(st.phase).toBe('aim');
  });

  it.each([
    [57, 19],
    [77, 23],
    [157, 47],
  ])('at %i×%i no cell but START starts the match: not the labels, not the bar under the card, not the pond', (width, height) => {
    const view = { width, height };
    const { start } = setupLayout(width, height)!;
    const tracker = fakeTracker([LOB_KEYMAP]);
    const st = hubMatch();
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (x >= start.x && x < start.x + start.width && y >= start.y && y < start.y + start.height) continue;
        const ev = mouse('down', x, y);
        const input = breadLobbers.input!(ev, { actions: tracker.feed(ev), view } as never);
        if (input !== null) breadLobbers.step(st, [{ player: 0, input }], 0);
        expect(st.phase, `${x},${y}`).toBe('ready');
      }
    }
  });

  it('what is clicked is what is drawn: the arrows and START stand in the picture where the layout has them', () => {
    const st = hubMatch();
    for (const [w, h] of [[57, 19], [77, 23], [157, 47]] as const) {
      const sl = setupLayout(w, h)!;
      const s = createSurface({ size: { width: w, height: h }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
      renderLob(st, s, { timeMs: 0, theme: TEST_THEME, reducedMotion: true, mode: 'vs-ai', player: 0, seats: HUB.seats });
      const at = (x: number, y: number): string => s.toText().split('\n')[y]!.slice(x, x + 1);
      expect([at(sl.less[SETUP_DUCKS]!.x, sl.rowY[SETUP_DUCKS]!), at(sl.more[SETUP_DUCKS]!.x, sl.rowY[SETUP_DUCKS]!), at(sl.moves.x + 1, sl.moves.y), at(sl.moves.x + 3, sl.moves.y)], `${w}×${h}`).toEqual(['←', '→', '↑', '↓']);
      expect(s.toText().split('\n')[sl.start.y + (sl.start.height >> 1)]!.slice(sl.start.x, sl.start.x + sl.start.width)).toContain('START');
    }
  });

  it('only a local match has a setup: in LAN the card is the plain how-to-play and a press starts', () => {
    const lan = initLob(5, { mode: 'lan', seats: [{ kind: 'local', name: 'A' }, { kind: 'remote', name: 'B' }] });
    expect([setupOpen(lan), lan.ctrl]).toEqual([false, [CTRL_PERSON, CTRL_PERSON]]);
    stepMatch(lan, [{ player: 0, input: { kind: 'aim', da: -1, dp: 0 } }]);
    expect(lan.seats).toBe(2);
    stepMatch(lan, [{ player: 0, input: { kind: 'pull', phase: 'start', x: 0, y: 0, pick: setupPick(SETUP_DUCKS, 4) } }]);
    expect([lan.seats, lan.phase]).toEqual([2, 'aim']);
    // Previews have no card at all.
    expect(setupOpen(initLob(5, { mode: 'attract', seats: HUB.seats }))).toBe(false);
  });

  it('a host that seats three or four keeps them: the card never removes a seat, it only adds house ducks', () => {
    const seats: SeatInfo[] = [
      { kind: 'local', name: 'You' },
      { kind: 'bot', name: 'Bot', level: 'hard' },
      { kind: 'provider', name: 'Claude', provider: 'claude', level: 'normal' },
    ];
    const st = initLob(9, { mode: 'vs-ai', seats });
    expect(st.ctrl).toEqual([CTRL_PERSON, CTRL_BOT, 2]);
    stepMatch(st, [{ player: 0, input: { kind: 'aim', da: 1, dp: 0 } }]);
    expect(st.seats).toBe(3);
    stepMatch(st, [{ player: 0, input: { kind: 'pull', phase: 'start', x: 0, y: 0, pick: setupPick(SETUP_DUCKS, 2) } }]);
    expect(st.seats).toBe(3);
    // The agent seat's level is the host's fallback, not the card's.
    stepMatch(st, [{ player: 0, input: { kind: 'pull', phase: 'start', x: 0, y: 0, pick: setupPick(SETUP_LEVEL + 2, 0) } }]);
    expect(st.levels[2]).toBe(1);
    const four = initLob(9, { mode: 'vs-ai', seats: [...seats, { kind: 'bot', name: 'Bot', level: 'easy' }] });
    stepMatch(four, [{ player: 0, input: { kind: 'aim', da: -1, dp: 0 } }]);
    expect([four.seats, four.ctrl.includes(CTRL_HOUSE)]).toEqual([4, false]);
  });

  it('options a future Options screen may pass: `ducks` and `level` seat house ducks, `turnSeconds` the limit', () => {
    const st = initLob(3, { mode: 'vs-ai', seats: HUB.seats, options: { [OPTION.ducks]: 4, [OPTION.level]: 'hard', [OPTION.turnSeconds]: 30 } });
    expect([st.seats, st.ctrl, st.levels.map((l) => LEVELS[l]), st.turnSteps]).toEqual([4, [CTRL_PERSON, CTRL_BOT, CTRL_HOUSE, CTRL_HOUSE], ['normal', 'normal', 'hard', 'hard'], 30 * SIM_HZ]);
    // Without a `level`, house ducks play at the host's bot level.
    const easy = initLob(3, { mode: 'vs-ai', seats: defaultSeats(breadLobbers.meta, { level: 'easy' }).seats, options: { [OPTION.ducks]: 3 } });
    expect(easy.levels.map((l) => LEVELS[l]).slice(1)).toEqual(['easy', 'easy']);
  });
});

describe('bread-lobbers house ducks and bot levels', () => {
  it('a bot seat plays at the level chosen on the card, not the host\'s', () => {
    const st = hubMatch(11);
    stepMatch(st, [{ player: 0, input: { kind: 'pull', phase: 'start', x: 0, y: 0, pick: setupPick(SETUP_LEVEL + 1, 2) } }]);
    expect(botLevelOf(st, 1, 'normal')).toBe('hard');
    stepMatch(st, [{ player: 0, input: { kind: 'next' } }]);
    stepMatch(st, [{ player: 0, input: { kind: 'pass' } }]);
    expect([st.turn, st.phase]).toEqual([1, 'aim']);
    // Hard shows its aim sooner than Normal: the host asks for Normal, the duck aims when Hard does.
    let aimedAt = -1;
    for (let i = 0; i < 200 && aimedAt < 0; i++) {
      const input = lobBot(st, 1, 'normal', createRng(99));
      if (input?.kind === 'set') aimedAt = st.turnFrames;
      breadLobbers.step(st, input === null ? [] : [{ player: 1, input }], i);
    }
    expect(aimedAt).toBe(BOT_AIM_AT.hard);
    expect(BOT_AIM_AT.hard).not.toBe(BOT_AIM_AT.normal);
  });

  /** You (planned by the Hard planner, as a careful person) and the hub's bot seat, plus the house ducks, to the round's result. */
  function playHubRound(seed: number, ducks: number, houseLevel: BotLevel): { st: LobGame; throwsBy: number[]; result: GameEvent | undefined } {
    const st = breadLobbers.init(seed, { mode: HUB.mode, seats: HUB.seats, viewport: VIEW, options: {}, perks: [] });
    for (let i = 2; i < ducks; i++) press(st, key('right'));
    if (houseLevel !== 'normal') {
      for (let seat = 2; seat < ducks; seat++) breadLobbers.step(st, [{ player: 0, input: { kind: 'pull', phase: 'start', x: 0, y: 0, pick: setupPick(SETUP_LEVEL + seat, LEVELS.indexOf(houseLevel)) } }], 0);
    }
    press(st, key('space'));
    const rng = createRng(seed);
    const throwsBy = new Array<number>(ducks).fill(0);
    let result: GameEvent | undefined;
    for (let frame = 0; frame < 60 * 60 * SIM_HZ && result === undefined; frame++) {
      const inputs: SeatInput<LobInput>[] = [];
      if (st.phase === 'aim' && st.turn === 0 && st.turnFrames === 10) {
        const plan = planBest(st, 0);
        inputs.push({ player: 0, input: { kind: 'shot', ...plan } });
      }
      const bot = breadLobbers.bot!(st, 1, 'normal', rng);
      if (bot !== null) inputs.push({ player: 1, input: bot });
      const before = st.last;
      breadLobbers.step(st, inputs, frame);
      if (st.last !== null && st.last !== before) throwsBy[st.last.seat]!++;
      for (const e of drainLob(st)) if (e.type === 'result') result = e;
    }
    return { st, throwsBy, result };
  }

  it.each([
    [3, 'easy'],
    [4, 'hard'],
  ] as const)('with %i ducks (house ducks at %s) a round from the hub\'s seating plays to its result, every duck throwing', (ducks, level) => {
    for (const seed of [101, 202]) {
      const { st, throwsBy, result } = playHubRound(seed, ducks, level);
      expect(result, `seed ${seed}`).toBeDefined();
      expect(st.ducks.filter((d) => d.out === IN_PLAY).length).toBeLessThanOrEqual(1);
      // House ducks took their turns (each threw unless it was out before its first turn).
      for (let seat = 2; seat < ducks; seat++) expect(throwsBy[seat], `seed ${seed} seat ${seat}: ${throwsBy.join(',')}`).toBeGreaterThan(0);
    }
  }, 120_000);

  it('a house duck acts only on its own turn, from the state alone: a copy of the match throws the same bread', () => {
    const st = initLob(21, { mode: 'vs-ai', seats: HUB.seats, options: { [OPTION.ducks]: 3, [OPTION.level]: 'hard' } });
    stepMatch(st, [{ player: 0, input: { kind: 'next' } }]);
    expect(houseInput(st)).toBeNull(); // your turn
    stepMatch(st, [{ player: 0, input: { kind: 'pass' } }]);
    expect(st.turn).toBe(1);
    expect(houseInput(st)).toBeNull(); // the host's bot seat
    stepMatch(st, [{ player: 1, input: { kind: 'pass' } }]);
    expect(st.turn).toBe(2);
    let seen: SeatInput<LobInput> | null = null;
    for (let i = 0; i < 200 && st.phase === 'aim'; i++) {
      const copy = cloneLob(st);
      const mine = houseInput(copy);
      // Thinking is a cache: a fresh copy with no thinking on record decides exactly the same.
      if (mine !== null) {
        seen ??= mine;
        expect(houseInput(cloneLob(st))).toEqual(mine);
      }
      stepMatch(st, []);
    }
    expect(seen?.player).toBe(2);
    expect(st.last?.seat).toBe(2);
  });

  it('save and restore in the middle of a house duck\'s turn: the restored match plays on identically', () => {
    const st = initLob(33, { mode: 'vs-ai', seats: HUB.seats, options: { [OPTION.ducks]: 4, [OPTION.level]: 'hard' } });
    stepMatch(st, [{ player: 0, input: { kind: 'next' } }]);
    stepMatch(st, [{ player: 0, input: { kind: 'pass' } }]);
    stepMatch(st, [{ player: 1, input: { kind: 'pass' } }]);
    for (let i = 0; i < 12; i++) stepMatch(st, []);
    drainLob(st);
    const back = deserializeLob(JSON.parse(JSON.stringify(serializeLob(st))));
    expect([back.ctrl, back.levels, Array.from(back.houseRng)]).toEqual([st.ctrl, st.levels, Array.from(st.houseRng)]);
    // A mid-turn save comes back paused; resume both the same way.
    st.card = back.card;
    for (const g of [st, back]) stepMatch(g, [{ player: 0, input: { kind: 'pause' } }]);
    for (let i = 0; i < 400; i++) {
      stepMatch(st, []);
      stepMatch(back, []);
      drainLob(st);
      drainLob(back);
    }
    expect(st.turnCount).toBeGreaterThanOrEqual(4);
    expect(canonicalHash(back)).toBe(canonicalHash(st));
  });

  it('an older save without who-plays-what still loads: seat 0 a person, the rest Normal bot seats', () => {
    const st = initLob(44, { mode: 'vs-ai', seats: HUB.seats });
    stepMatch(st, [{ player: 0, input: { kind: 'next' } }]);
    const old = { ...(serializeLob(st) as Record<string, unknown>) };
    delete old['ctrl'];
    delete old['levels'];
    delete old['houseRng'];
    const back = deserializeLob(old as never);
    expect([back.ctrl, back.levels]).toEqual([[CTRL_PERSON, CTRL_BOT], [1, 1]]);
    expect(() => deserializeLob({ ...old, ctrl: [0, 9] } as never)).toThrow(/ctrl/);
    expect(() => deserializeLob({ ...old, levels: [0] } as never)).toThrow(/levels/);
  });

  it('a setup press goes over the wire in the six bytes and comes back the same; malformed picks are refused', () => {
    const input: LobInput = { kind: 'pull', phase: 'start', x: 12, y: -3, pick: setupPick(SETUP_TIMER, 4) };
    const view = new DataView(new ArrayBuffer(6));
    LOB_CODEC.encode(input, view, 0);
    expect(LOB_CODEC.decode(view, 0).input).toEqual(input);
    LOB_CODEC.encode({ kind: 'pull', phase: 'move', x: 1, y: 2 }, view, 0);
    expect(LOB_CODEC.decode(view, 0).input).toEqual({ kind: 'pull', phase: 'move', x: 1, y: 2 });
    expect(isLobInput(input)).toBe(true);
    expect(isLobInput({ ...input, pick: -1 })).toBe(false);
    expect(isLobInput({ ...input, pick: 1.5 })).toBe(false);
  });
});

describe('bread-lobbers setup card on screen', () => {
  const ctx = (over: Partial<LobRenderCtx> = {}): LobRenderCtx => ({ timeMs: 0, theme: TEST_THEME, reducedMotion: false, mode: 'vs-ai', player: 0, seats: HUB.seats, ...over });

  it.each([
    [57, 19, 'truecolor'],
    [64, 20, 'truecolor'],
    [80, 24, 'truecolor'],
    [120, 40, 'truecolor'],
    [200, 60, 'truecolor'],
    [80, 24, 'mono'],
  ] as const)('%i×%i %s: every row, the picked choices marked, each chip drawn where input() hit-tests it', (width, height, depth) => {
    const st = hubMatch();
    stepMatch(st, [{ player: 0, input: { kind: 'pull', phase: 'start', x: 0, y: 0, pick: setupPick(SETUP_DUCKS, 4) } }]);
    stepMatch(st, [{ player: 0, input: { kind: 'pull', phase: 'start', x: 0, y: 0, pick: setupPick(SETUP_LEVEL + 3, 2) } }]);
    const s = createSurface({ size: { width, height }, caps: { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: depth }, measure: defaultMeasure });
    renderLob(st, s, ctx());
    const t = s.toText();
    for (const word of ['Ducks', 'You', 'Bot 2', 'Bot 3', 'Bot 4', 'Turn', ' Space ', 'START']) expect(t, word).toContain(word);
    expect(lobLayout(width, height).crop).toBe(false);
    const picked = (item: number, value: number): boolean =>
      item === SETUP_DUCKS ? value === st.seats : item === SETUP_TIMER ? TURN_CHOICES[value] === st.turnSteps / SIM_HZ : st.levels[item - SETUP_LEVEL] === value;
    let chips = 0;
    for (const c of setupLayout(width, height)!.chips) {
      if (c.item === SETUP_LEVEL) continue; // your own row: no chips
      chips++;
      const where = `${c.item}/${c.value} at ${c.rect.x},${c.rect.y}`;
      // The chip's label starts in its second cell, so a click anywhere on it is a click on it.
      expect(s.cellAt(c.rect.x + 1, c.rect.y)?.glyph, where).toBe(c.text.trim()[0]);
      const attrs = s.cellAt(c.rect.x + 1, c.rect.y)?.attrs ?? 0;
      // Without colour the picked choice is inverse.
      if (depth === 'mono') expect((attrs & Attr.Inverse) !== 0, where).toBe(picked(c.item, c.value));
    }
    expect(chips).toBe(3 + 3 * 3 + TURN_CHOICES.length);
  });

  it('house ducks are named like bots in the sky once the match starts', () => {
    const st = initLob(5, { mode: 'vs-ai', seats: HUB.seats, options: { [OPTION.ducks]: 4 } });
    stepMatch(st, [{ player: 0, input: { kind: 'next' } }]);
    stepMatch(st, []);
    const s = createSurface({ size: { width: 200, height: 60 }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
    renderLob(st, s, ctx());
    const top = s.toText().split('\n')[1]!;
    for (const name of ['You', 'Bot 2', 'Bot 3', 'Bot 4']) expect(top).toContain(name);
  });
});

describe('bread-lobbers achievements go to the person, whatever seat the person sits in', () => {
  const botThenYou: SeatInfo[] = [
    { kind: 'bot', name: 'Bot', level: 'normal' },
    { kind: 'local', name: 'You' },
  ];

  it('you in seat 1: your direct hit that wins without a scratch earns Special Delivery and Dry Feathers', () => {
    const st = arena({ ducks: [87, 30], seats: botThenYou });
    st.ducks[0]!.hp = 20;
    act(st, 0, { kind: 'pass' });
    const events = [...act(st, 1, { kind: 'shot', angle: 45, power: 50, weapon: CRUMB }), ...settle(st)];
    expect(st.winner).toBe(1);
    const got = events.flatMap((e) => (e.type === 'achievement' ? [e.id] : []));
    expect(got.sort()).toEqual([ACHIEVEMENT.dryFeathers, ACHIEVEMENT.delivery].sort());
  });

  it('a bot in seat 0 earns nothing for the same throw', () => {
    const st = arena({ ducks: [30, 87], seats: botThenYou });
    st.ducks[1]!.hp = 20;
    const events = [...act(st, 0, { kind: 'shot', angle: 45, power: 50, weapon: CRUMB }), ...settle(st)];
    expect(st.winner).toBe(0);
    expect(events.filter((e) => e.type === 'achievement')).toEqual([]);
  });

  it('a house duck earns nothing either, and a LAN match awards none (the event names no seat)', () => {
    const house = arena({ ducks: [30, 87], seats: [] });
    expect(house.ctrl).toEqual([CTRL_HOUSE, CTRL_HOUSE]);
    house.ducks[1]!.hp = 20;
    const theirs = [...act(house, 0, { kind: 'shot', angle: 45, power: 50, weapon: CRUMB }), ...settle(house)];
    expect(theirs.filter((e) => e.type === 'achievement')).toEqual([]);
    const lan = arena({ ducks: [30, 87], mode: 'lan', seats: [{ kind: 'local', name: 'A' }, { kind: 'remote', name: 'B' }] });
    lan.ducks[1]!.hp = 20;
    const ours = [...act(lan, 0, { kind: 'shot', angle: 45, power: 50, weapon: CRUMB }), ...settle(lan)];
    expect(lan.winner).toBe(0);
    expect(ours.filter((e) => e.type === 'achievement')).toEqual([]);
  });
});
