// Bread Lobbers as a whole: the module passes the engine's contract checks; whole matches play
// through the match core against every bot level and against three bots, with a person's keys and
// a person's slingshot going through `input()` exactly as the host sends them, and with an agent seat
// taking one of its five candidates a turn; the golden replays hold; and the files a match is made of
// keep to the layer rule.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { BotLevel, GameEvent, GameResultEvent, InputEvent, SeatInfo } from '../../engine/contracts/index.js';
import { Mod, validateGame } from '../../engine/contracts/index.js';
import { baseXpFor } from '../../engine/game/events.js';
import { createMatch, type Match } from '../../engine/game/match.js';
import { fakeTracker, key, mouse } from '../../engine/game/testing/fakes.js';
import { BORROWED_NAME_PATTERN } from '../../hub/contracts/catalog.js';
import { BOT_MAX_THINK, planBest } from './bot.js';
import { CUES } from './cues.js';
import { breadLobbers } from './engine.js';
import { arena, dragFor, keysFor, run, settle } from './fixtures.js';
import { CHECKPOINT_STEPS, LOB_GOLDEN, checkGolden, replayGolden } from './golden.js';
import { LOB_ID, LOB_META, LOB_SIM_ABI } from './meta.js';
import { CANDIDATE_COUNT } from './module-agent.js';
import { LOB_KEYMAP } from './module-keymap.js';
import { ACHIEVEMENT, LOB_XP, initLob, lobIdle, lobXp, stepLob } from './module-state.js';
import { BLAST_FRAMES, MAX_DUCKS, MIN_DUCKS, NEXT_DELAY, SIM_HZ, START_HP, TURN_SECONDS, WEAPONS } from './rules.js';
import { lobLayout, setupLayout } from './surface-layout.js';
import { CARD_NONE, IN_PLAY, type LobGame, type LobInput } from './types.js';

describe('bread-lobbers module', () => {
  it('passes the contract checks', () => {
    expect(validateGame(breadLobbers)).toEqual([]);
    expect(breadLobbers.meta).toBe(LOB_META);
    expect(LOB_META.id).toBe(LOB_ID);
    expect(LOB_META.id).toBe('bread-lobbers');
    expect(LOB_META.simAbi).toBe(LOB_SIM_ABI);
    expect(LOB_META.pacing).toBe('turn-based');
    expect(LOB_META.kind).toBe('party');
    expect(LOB_META.players).toEqual({ min: MIN_DUCKS, max: MAX_DUCKS });
    expect(LOB_META.modes).toContain('vs-ai');
    // One small message per turn replays a throw on a peer: LAN class A.
    expect(LOB_META.net).toBe('turn');
    expect(LOB_META.simHz).toBe(SIM_HZ);
    // Plays in 80×24 with room to spare, with keys alone and without key-release events.
    expect(LOB_META.minCols).toBeLessThanOrEqual(77);
    expect(LOB_META.minRows).toBeLessThanOrEqual(23);
    expect(LOB_META.needsReleaseEvents).toBe(false);
    expect(lobLayout(LOB_META.minCols, LOB_META.minRows).crop).toBe(false);
    expect(lobLayout(LOB_META.minCols - 1, LOB_META.minRows).crop).toBe(true);
    expect(lobLayout(LOB_META.minCols, LOB_META.minRows - 1).crop).toBe(true);
  });

  it('is its own game in its own words: no borrowed names, nothing about models or providers', () => {
    const words = `${LOB_META.title} ${LOB_META.tagline} ${LOB_META.description} ${WEAPONS.map((w) => `${w.name} ${w.use}`).join(' ')} ${breadLobbers.events!.achievements!.map((a) => `${a.title} ${a.description}`).join(' ')}`;
    expect(BORROWED_NAME_PATTERN.test(words)).toBe(false);
    expect(words).not.toMatch(/\b(?:worms?|scorched|gorillas?|tanks?|bazooka|grenade|holy|sheep|banana|artillery duel|pocket tanks|angry)\b/i);
    expect(words).not.toMatch(/\b(?:AI|LLM|Claude|Codex|GPT|provider|model)\b/);
    // Friendly: nobody is killed at the pond.
    expect(words).not.toMatch(/\b(?:kill|dead|death|die|blood|gore|destroy|weapon|bomb(?!\b))/i);
    expect(LOB_META.tagline.length).toBeLessThanOrEqual(60);
    expect((LOB_META.description ?? '').length).toBeGreaterThan(40);
    expect((LOB_META.description ?? '').length).toBeLessThanOrEqual(240);
  });

  it('declares every cue it plays with a stand-in from the kit, and every achievement it sends', () => {
    for (const cue of breadLobbers.events?.cues ?? []) {
      expect(cue.startsWith(`${LOB_ID}/`), cue).toBe(true);
      expect(breadLobbers.events?.cueFallbacks?.[cue], cue).toBeDefined();
    }
    expect(breadLobbers.events!.cues).toBe(CUES);
    const ids = breadLobbers.events!.achievements!.map((a) => a.id);
    expect(ids).toEqual(expect.arrayContaining(Object.values(ACHIEVEMENT)));
  });

  it('gives base XP by how the round went for the local seat; none for an abandoned round or one that never got going', () => {
    const stats = { round: 1, turns: 9, ducks: 2 };
    const won: GameResultEvent = { type: 'result', outcome: 'win', winner: 0, stats };
    const lost: GameResultEvent = { type: 'result', outcome: 'win', winner: 1, stats };
    const draw: GameResultEvent = { type: 'result', outcome: 'draw', stats };
    expect(breadLobbers.events?.xpFor).toBe(lobXp);
    expect(baseXpFor(breadLobbers, won, 0)).toBe(LOB_XP.win);
    expect(baseXpFor(breadLobbers, lost, 0)).toBe(LOB_XP.loss);
    expect(baseXpFor(breadLobbers, won, 1)).toBe(LOB_XP.loss);
    expect(baseXpFor(breadLobbers, draw, 0)).toBe(LOB_XP.draw);
    expect(baseXpFor(breadLobbers, { type: 'result', outcome: 'abandoned', stats }, 0)).toBe(0);
    expect(baseXpFor(breadLobbers, { ...won, stats: { ...stats, turns: 1 } }, 0)).toBe(0);
    expect(LOB_XP.win).toBeGreaterThan(LOB_XP.draw);
    expect(LOB_XP.draw).toBeGreaterThan(LOB_XP.loss);
    expect(LOB_XP.loss).toBeGreaterThan(0);
  });

  it('idles while a card is up or a finished round waits, never while anything moves, never in a preview', () => {
    const fresh = initLob(3, { mode: 'vs-ai', seats: [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Bot', level: 'easy' }] });
    expect(lobIdle(fresh)).toBe(true); // the how-to-play card
    stepLob(fresh, [{ player: 0, input: { kind: 'next' } }]);
    expect(lobIdle(fresh)).toBe(false); // the turn timer runs
    stepLob(fresh, [{ player: 0, input: { kind: 'pause' } }]);
    expect(lobIdle(fresh)).toBe(true);
    const over = arena({ ducks: [30, 87] });
    over.ducks[1]!.hp = 5;
    stepLob(over, [{ player: 0, input: { kind: 'shot', angle: 45, power: 50, weapon: 0 } }]);
    expect(lobIdle(over)).toBe(false);
    settle(over);
    expect(over.phase).toBe('over');
    expect(lobIdle(over)).toBe(false); // the last blast is still fading
    run(over, NEXT_DELAY + BLAST_FRAMES + 60);
    expect(lobIdle(over)).toBe(true);
    expect(lobIdle(initLob(3, { mode: 'attract', seats: [{ kind: 'bot', name: 'a' }, { kind: 'bot', name: 'b' }] }))).toBe(false);
  });

  it('replays the golden matches to their pinned hashes: whole rounds with two, three and four ducks', () => {
    for (const g of LOB_GOLDEN) {
      expect(g.hashes.length, g.name).toBe(g.steps / CHECKPOINT_STEPS);
      expect(g.simAbi).toBe(LOB_SIM_ABI);
      // Whole matches: at least one round was played to its end in every run.
      expect(g.wins.reduce((a, b) => a + b, 0) + g.draws, g.name).toBeGreaterThanOrEqual(1);
      expect(new Set(g.hashes).size).toBe(g.hashes.length);
    }
    expect(new Set(LOB_GOLDEN.map((g) => g.levels.length))).toEqual(new Set([2, 3, 4]));
    expect(checkGolden()).toEqual([]);
  }, 60_000);

  it('a golden run that drifted is reported with the second it drifted at', () => {
    const run0 = LOB_GOLDEN[0]!;
    const spoiled = { ...run0, hashes: run0.hashes.map((h, i) => (i === 3 ? h + 1 : h)) };
    expect(checkGolden([spoiled])).toEqual([{ name: run0.name, atSeconds: 40, expected: spoiled.hashes[3], actual: run0.hashes[3] }]);
    expect(checkGolden([{ ...run0, simAbi: 'bread-lobbers/0' }])).toEqual([{ name: run0.name, atSeconds: -1, expected: 'bread-lobbers/0', actual: LOB_SIM_ABI }]);
    expect(checkGolden([{ ...run0, wins: [9, 9] }])[0]).toMatchObject({ atSeconds: -2 });
    expect(replayGolden(run0).hashes).toEqual(run0.hashes);
  }, 60_000);
});

// ─── Whole matches through the match core ────────────────────────────────────────────────────────

const VIEW = { width: 77, height: 23 } as const; // `sudocade play` in an 80×24 terminal
type Hands = 'keys' | 'mouse' | 'agent';

interface Played {
  readonly events: GameEvent[];
  readonly result: GameResultEvent | undefined;
  readonly state: LobGame;
  readonly steps: number;
  /** Throws the person made, and those that hurt another duck. */
  readonly throws: number;
  readonly hits: number;
  /** Raw events sent through `input()`. */
  readonly sent: number;
  /** Kinds of bread the person threw. */
  readonly breads: Set<number>;
}

/** One round from the how-to-play card to its result: a person in seat 0 (played by `hands`), bots in the rest. */
function playRound(seed: number, levels: readonly BotLevel[], hands: Hands, view: { readonly width: number; readonly height: number } = VIEW): Played {
  const seats: SeatInfo[] = [{ kind: 'local', name: 'You' }, ...levels.map((level): SeatInfo => ({ kind: 'bot', name: 'Bot', level }))];
  const match: Match<LobGame, LobInput> = createMatch({ game: breadLobbers, seed, opts: { mode: 'vs-ai', seats, viewport: view, options: {}, perks: [] } });
  const tracker = fakeTracker([LOB_KEYMAP]);
  const lay = lobLayout(view.width, view.height);
  const st = match.state;
  const events: GameEvent[] = [];
  const todo: InputEvent[] = [];
  let sent = 0;
  let planned = -1;
  let throws = 0;
  let hits = 0;
  let counted: unknown = null;
  const breads = new Set<number>();
  const send = (ev: InputEvent): void => {
    sent++;
    const input = breadLobbers.input!(ev, { actions: tracker.feed(ev), view, player: 0 } as never);
    if (input !== null) match.queue(0, input);
    tracker.endStep();
  };
  let steps = 0;
  let result: GameResultEvent | undefined;
  for (; steps < 40000 && result === undefined; steps++) {
    if (todo.length > 0) send(todo.shift()!);
    else if (st.phase === 'ready') {
      // The setup card: Space, or a click on START.
      const { start } = setupLayout(view.width, view.height)!;
      send(hands === 'mouse' ? mouse('down', start.x + 2, start.y) : key('space'));
    } else if (st.phase === 'aim' && st.turn === 0 && st.card === CARD_NONE && planned !== st.turnCount && st.turnFrames >= 6) {
      planned = st.turnCount;
      const me = st.ducks[0]!;
      if (hands === 'agent') {
        // The agent seat: five played-out throws on offer, ONE choice back.
        const offers = breadLobbers.candidates!(st, 0);
        expect(offers).toHaveLength(CANDIDATE_COUNT);
        match.queue(0, offers[0]!.input);
      } else {
        const plan = planBest(st, 0);
        if (hands === 'keys') {
          for (const s of keysFor(me, plan)) todo.push(key(s.key as never, s.shift ? { mods: Mod.Shift } : {}));
          todo.push(key('space'));
        } else {
          if (plan.weapon !== me.weapon) {
            const chip = lay.chips[plan.weapon]!;
            todo.push(mouse('down', chip.x + 1, chip.y), mouse('up', chip.x + 1, chip.y));
          }
          const drag = dragFor(st, 0, lay, plan);
          todo.push(mouse('down', drag.from.x, drag.from.y), mouse('drag', drag.to.x, drag.to.y), mouse('up', drag.to.x, drag.to.y));
        }
      }
    }
    for (const e of match.step()) {
      events.push(e);
      if (e.type === 'result') result = e;
    }
    const last = st.last;
    if (last !== null && last.done && last !== counted) {
      counted = last;
      if (last.seat === 0) {
        throws++;
        breads.add(last.weapon);
        if (last.damage.some((v, i) => v > 0 && i !== 0) || last.outs.some((v, i) => v !== 0 && i !== 0)) hits++;
      }
    }
  }
  return { events, result, state: st, steps, throws, hits, sent, breads };
}

/** What every finished round must look like, whoever won. */
function expectWholeRound(p: Played, ducks: number, label: string): void {
  const st = p.state;
  expect(p.result, `${label}: no result after ${p.steps} steps`).toBeDefined();
  const r = p.result!;
  expect(st.phase).toBe('over');
  expect(['win', 'draw']).toContain(r.outcome);
  const standing = st.ducks.filter((d) => d.out === IN_PLAY).length;
  if (r.outcome === 'win') {
    expect(standing).toBe(1);
    expect(st.ducks[r.winner!]!.out).toBe(IN_PLAY);
    expect(st.wins[r.winner!]).toBe(1);
  } else {
    expect(standing).toBe(0);
    expect(st.draws).toBe(1);
  }
  expect(r.stats).toEqual({ round: 1, turns: st.turnCount, ducks });
  expect(r.scores).toEqual(st.ducks.map((d) => d.dealt));
  expect(st.turnCount).toBeGreaterThanOrEqual(ducks - 1);
  // Health only ever goes down, and what was dealt was taken.
  for (const d of st.ducks) {
    expect(d.hp).toBeGreaterThanOrEqual(0);
    expect(d.hp).toBeLessThanOrEqual(START_HP);
    expect(d.taken).toBeGreaterThanOrEqual(START_HP - d.hp);
  }
  // Exactly one result, the music was asked for once, and every cue is one the module declares.
  expect(p.events.filter((e) => e.type === 'result')).toHaveLength(1);
  expect(p.events.filter((e) => e.type === 'music')).toEqual([{ type: 'music', track: 'bgm.party' }]);
  for (const e of p.events) if (e.type === 'cue') expect(CUES, e.cue).toContain(e.cue);
  expect(p.events.some((e) => e.type === 'cue' && e.cue === `${LOB_ID}/boom`)).toBe(true);
  expect(baseXpFor(breadLobbers, r, 0)).toBe(r.outcome === 'draw' ? LOB_XP.draw : r.winner === 0 ? LOB_XP.win : LOB_XP.loss);
  // Nobody ran out the clock by standing still: a round is minutes, not hours.
  expect(p.steps).toBeLessThan(15 * 60 * SIM_HZ);
}

describe('bread-lobbers: whole matches through input() and the match core', () => {
  const LEVELS: readonly BotLevel[] = ['easy', 'normal', 'hard'];

  it.each(LEVELS)('by keys against a %s bot: arrows, Shift+arrows, digits and Space play a round to its result', (level) => {
    let wins = 0;
    for (const seed of [11, 12, 13]) {
      const p = playRound(seed, [level], 'keys');
      expectWholeRound(p, 2, `keys vs ${level}, seed ${seed}`);
      expect(p.throws).toBeGreaterThanOrEqual(1);
      // Keys reach any angle and power exactly: a careful player lands most throws.
      expect(p.hits / p.throws, `seed ${seed}: ${p.hits}/${p.throws}`).toBeGreaterThanOrEqual(0.5);
      if (p.result!.winner === 0) wins++;
    }
    if (level === 'easy') expect(wins).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it.each(LEVELS)('by the mouse slingshot against a %s bot: click to start, click a bread, drag back and let go', (level) => {
    let hits = 0;
    let throws = 0;
    for (const seed of [21, 22, 23]) {
      const p = playRound(seed, [level], 'mouse');
      expectWholeRound(p, 2, `mouse vs ${level}, seed ${seed}`);
      expect(p.throws).toBeGreaterThanOrEqual(1);
      hits += p.hits;
      throws += p.throws;
    }
    // A cell is a coarse thing to aim with, but the dotted arc shows where each one lands.
    expect(hits / throws, `${hits}/${throws}`).toBeGreaterThanOrEqual(0.4);
  }, 60_000);

  it.each<[Hands, number, number]>([
    ['keys', 77, 23],
    ['mouse', 77, 23],
    ['mouse', 117, 39],
    ['mouse', 197, 59],
  ])('against three bots (easy, normal, hard), by %s in a %i×%i view', (hands, width, height) => {
    for (const seed of [31, 32]) {
      const p = playRound(seed, ['easy', 'normal', 'hard'], hands, { width, height });
      expectWholeRound(p, 4, `${hands} vs three, seed ${seed}`);
      // Everybody got a go before it ended, and three ducks went out (or all four).
      expect(p.state.ducks.filter((d) => d.out !== IN_PLAY).length).toBeGreaterThanOrEqual(3);
    }
  }, 60_000);

  it('an agent seat plays whole rounds from its five candidates, one choice a turn', () => {
    let wins = 0;
    for (const [seed, levels] of [
      [41, ['easy']],
      [42, ['normal']],
      [43, ['hard']],
      [44, ['easy', 'normal', 'hard']],
    ] as const) {
      const p = playRound(seed, levels, 'agent');
      expectWholeRound(p, levels.length + 1, `agent, seed ${seed}`);
      expect(p.sent).toBe(1); // only the Space that started the round: every throw was one candidate
      expect(p.hits / Math.max(1, p.throws)).toBeGreaterThanOrEqual(0.5);
      if (p.result!.winner === 0) wins++;
    }
    expect(wins).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it('a person who never touches anything loses turns to the timer, not the match to a hang: the bots finish the round', () => {
    const seats: SeatInfo[] = [
      { kind: 'local', name: 'You' },
      { kind: 'bot', name: 'Bot', level: 'hard' },
    ];
    const match = createMatch({ game: breadLobbers, seed: 51, opts: { mode: 'vs-ai', seats, viewport: VIEW, options: {}, perks: [] } });
    match.queue(0, { kind: 'next' });
    let timeUps = 0;
    let result: GameResultEvent | undefined;
    let steps = 0;
    for (; steps < 60 * 60 * SIM_HZ && result === undefined; steps++) {
      for (const e of match.step()) {
        if (e.type === 'cue' && e.cue === `${LOB_ID}/time-up`) timeUps++;
        if (e.type === 'result') result = e;
      }
    }
    expect(result).toMatchObject({ outcome: 'win', winner: 1 });
    expect(timeUps).toBeGreaterThanOrEqual(2);
    // Each of the idle turns lasted the full 20 seconds, and the bot's own turns were quick.
    expect(steps).toBeGreaterThan(timeUps * TURN_SECONDS * SIM_HZ);
    expect(BOT_MAX_THINK).toBeLessThan(3 * SIM_HZ);
  }, 60_000);

  it('the next round follows on Space, on a fresh map, with the tally kept', () => {
    const p = playRound(61, ['easy'], 'keys');
    expectWholeRound(p, 2, 'first round');
    const st = p.state;
    const shape = st.shape;
    const cells = Buffer.from(st.cells);
    run(st, NEXT_DELAY + 1);
    const input = breadLobbers.input!(key('space'), { actions: ['bread-lobbers.fire'], view: VIEW, player: 0 } as never);
    expect(input).toEqual({ kind: 'fire' });
    stepLob(st, [{ player: 0, input: input! }]);
    expect(st.phase).toBe('aim');
    expect(st.round).toBe(1);
    expect(st.wins.reduce((a, b) => a + b, 0) + st.draws).toBe(1);
    expect(st.ducks.every((d) => d.hp === START_HP && d.out === IN_PLAY)).toBe(true);
    expect(Buffer.from(st.cells).equals(cells) && st.shape === shape).toBe(false);
  }, 60_000);
});

// ─── Layers ──────────────────────────────────────────────────────────────────────────────────────

describe('bread-lobbers layers', () => {
  const dir = dirname(fileURLToPath(import.meta.url));

  /** Every file reachable from `entry` through relative imports inside this folder, with all its import specifiers. */
  function reach(entry: string): Map<string, string[]> {
    const seen = new Map<string, string[]>();
    const todo = [entry];
    while (todo.length > 0) {
      const file = todo.pop()!;
      if (seen.has(file)) continue;
      const src = readFileSync(join(dir, file), 'utf8');
      const specs = [...src.matchAll(/(?:from|import)\s+'([^']+)'/g)].map((m) => m[1]!);
      seen.set(file, specs);
      for (const s of specs) if (s.startsWith('./')) todo.push(s.slice(2).replace(/\.js$/, '.ts'));
    }
    return seen;
  }

  it('everything a match is made of imports only the engine contracts, engine utilities and its own files', () => {
    const files = reach('engine.ts');
    expect(files.size).toBeGreaterThanOrEqual(18);
    for (const [file, specs] of files) {
      for (const s of specs) {
        const ok = s.startsWith('./') || s === '../../engine/contracts/index.js' || s.startsWith('../../engine/util/');
        expect(ok, `${file} imports ${s}`).toBe(true);
      }
    }
    // Test support and the dev entry stay out of the module.
    for (const outside of ['fixtures.ts', 'dev-play.ts', 'golden.ts']) expect(files.has(outside), outside).toBe(false);
  });

  it('meta.ts stands alone, so the catalog can list the game without loading it', () => {
    const files = reach('meta.ts');
    expect([...files.keys()]).toEqual(['meta.ts']);
    expect([...new Set(files.get('meta.ts'))]).toEqual(['../../engine/contracts/index.js']);
  });

  it('the module is the default export the catalog loads lazily', async () => {
    const loaded = await import('./engine.js');
    expect(loaded.default).toBe(breadLobbers);
  });
});
