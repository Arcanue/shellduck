// The four party games as the catalog and the hub see them (stream party-games, gate G1/G3/G4):
// each loads by id, passes the contract validation, is listed with the truth about bots, agent seats
// and LAN, and has the seam its LAN class needs. The game rules are tested in each game's own folder;
// this file only checks that the four fit together and say what they are.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { createRng, seedRng, validateGame } from '../engine/contracts/index.js';
import { AI_SEATS_LIVE, ENGINE_GAMES, findEngineGame, findHubGame, loadEngineGame } from './catalog.js';
import { LOB_CODEC } from './bread-lobbers/module-net.js';
import { decodePlan, encodePlan } from './pond-push/plan-codec.js';
import { diceSeed, fillRevealed, initQb, type QbInput } from './quack-bluff/state.js';
import { beginRound, newQb, stepQb } from './quack-bluff/step.js';

const PARTY = ['bread-lobbers', 'quack-bluff', 'pond-push', 'splash-arena'] as const;

describe('the party games in the catalog', () => {
  for (const id of PARTY) {
    it(`${id}: loads by id, validates, and the picker lists what the module really is`, async () => {
      const game = await loadEngineGame(id);
      expect(validateGame(game)).toEqual([]);
      const entry = findEngineGame(id)!;
      expect(entry.meta).toBe(game.meta);
      const hub = findHubGame(id)!;
      expect(hub.preview).toBe('live');
      expect(hub.info.pacing).toBe(game.meta.pacing);
      // Bots: the module plays the seats it lists ('vs-ai' needs bot(), checked by validateGame).
      expect(game.meta.modes).toContain('vs-ai');
      expect(typeof game.bot).toBe('function');
      // LAN is listed only where the game really plays over LAN (the net stream adds it).
      expect(game.meta.modes).not.toContain('lan');
      // An agent seat needs candidates() and publicState(); a real-time game has neither.
      const agentCapable = game.candidates !== undefined && game.publicState !== undefined;
      expect(agentCapable, id).toBe(game.meta.pacing === 'turn-based');
      // The hub says "vs Claude or Codex" when AI seats are live and the module can seat one.
      expect(hub.info.vsProviders, id).toBe(agentCapable && AI_SEATS_LIVE);
    });
  }

  it('says four different things about the ducks: four ids, four titles, four accents or icons', () => {
    const metas = PARTY.map((id) => findEngineGame(id)!.meta);
    expect(new Set(metas.map((m) => m.id)).size).toBe(4);
    expect(new Set(metas.map((m) => m.title)).size).toBe(4);
    expect(new Set(metas.map((m) => `${m.icon?.g0}|${m.icon?.g1}`)).size).toBe(4);
  });

  it('gives each party game a picker accent no other engine game uses', () => {
    const key = (c: unknown): string => JSON.stringify(c);
    for (const id of PARTY) {
      const mine = findEngineGame(id)!.meta.accent;
      expect(mine, id).toBeDefined();
      for (const other of ENGINE_GAMES) if (other.meta.id !== id && other.meta.accent !== undefined) expect(key(other.meta.accent), `${id} vs ${other.meta.id}`).not.toBe(key(mine));
    }
  });
});

describe('each game is ready for its LAN class (gate G4)', () => {
  it('Bread Lobbers (turn): a shot is one 6-byte message that every input survives', async () => {
    expect(findEngineGame('bread-lobbers')!.meta.net).toBe('turn');
    const shot = { kind: 'shot', angle: 61, power: 74, weapon: 2 } as const;
    const view = new DataView(new ArrayBuffer(LOB_CODEC.size));
    LOB_CODEC.encode(shot, view, 0);
    expect(LOB_CODEC.size).toBe(6);
    expect(LOB_CODEC.decode(view, 0)).toEqual({ input: shot, size: 6 });
  });

  it('Quack Bluff (turn): the dice of each seat are a stream of their own', () => {
    expect(findEngineGame('quack-bluff')!.meta.net).toBe('turn');
    const opts = (table: number) => ({ mode: 'lan' as const, seats: Array.from({ length: table }, (_, i) => ({ kind: i === 0 ? ('local' as const) : ('remote' as const), name: `P${i}` })), options: { table } });
    const four = newQb(77, opts(4));
    // Another seat's private seed (the LAN seam: a peer seeds only its own stream) and a bigger
    // table change nothing about seat 0's or seat 2's dice.
    const other = initQb(77, opts(4));
    other.diceRng[1] = seedRng(diceSeed(0xbad, 1));
    beginRound(other);
    const six = newQb(77, opts(6));
    for (const seat of [0, 2, 3]) {
      expect(other.dice[seat], `seat ${seat}`).toEqual(four.dice[seat]);
      expect(six.dice[seat], `seat ${seat}`).toEqual(four.dice[seat]);
    }
    expect(other.dice[1]).not.toEqual(four.dice[1]);
  });

  it('Quack Bluff (turn): a peer bids blind to the other cups, fills in the revealed hands, and settles as the host does', () => {
    const opts = { mode: 'lan' as const, seats: [0, 1, 2].map((i) => ({ kind: i === 0 ? ('local' as const) : ('remote' as const), name: `P${i}` })), options: { table: 3 } };
    const host = newQb(41, opts);
    const peer = newQb(41, opts);
    while (host.phase === 'roll') stepQb(host, []);
    while (peer.phase === 'roll') stepQb(peer, []);
    // The peer only knows its own dice: the other cups hold junk in its copy.
    peer.dice = peer.dice.map((h, p) => (p === 0 ? h : h.map(() => 6)));
    const round: { player: number; input: QbInput }[] = [];
    for (let k = 0; k < 3; k++) round.push({ player: (host.turn + k) % 3, input: { kind: 'bid', qty: 2 + k, face: 3 } });
    for (const move of round) {
      stepQb(host, [move]);
      stepQb(peer, [move]);
    }
    expect(host.history).toHaveLength(3);
    expect(peer.history).toEqual(host.history);
    expect(peer.turn).toBe(host.turn);
    // The call: first every revealed hand goes in (checked against the public counts), then it settles.
    expect(() => fillRevealed(peer, 1, [1, 2])).toThrow();
    for (const seat of [1, 2]) fillRevealed(peer, seat, host.dice[seat]!);
    const call = { player: host.turn, input: { kind: 'call' } as QbInput };
    stepQb(host, [call]);
    stepQb(peer, [call]);
    expect(peer.call).toEqual(host.call);
    for (let i = 0; i < 300 && host.phase === 'reveal'; i++) {
      stepQb(host, []);
      stepQb(peer, []);
    }
    expect(peer.counts).toEqual(host.counts);
  });

  it('Pond Push (commit-reveal): a plan travels as bytes apart from the reveal, and bad bytes are refused', async () => {
    expect(findEngineGame('pond-push')!.meta.net).toBe('commit-reveal');
    const rng = createRng(3);
    const plan = Array.from({ length: 4 }, () => ({ dir: rng.int(16), power: rng.int(6) }));
    expect(decodePlan(encodePlan(plan), 4)).toEqual(plan);
    expect(() => decodePlan(new Uint8Array([255]), 4)).toThrow();
  });

  it('Splash Arena (lockstep): one input byte a tick, with step, snapshot, restore and hash', async () => {
    const meta = findEngineGame('splash-arena')!.meta;
    expect(meta.net).toBe('lockstep');
    const game = await loadEngineGame('splash-arena');
    expect(game.codec?.size).toBe(1);
    expect(typeof game.snapshot).toBe('function');
    expect(typeof game.restore).toBe('function');
    expect(typeof game.sample).toBe('function');
    expect(meta.needsReleaseEvents).toBe(false);
    // snapshot -> restore -> same hash, on a fresh state.
    const state = game.init(5, { mode: 'vs-ai', seats: [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Bot', level: 'normal' }], viewport: { width: 80, height: 24 }, options: {}, perks: [] });
    const copy = game.restore!(game.snapshot!(state));
    expect(game.hash ? game.hash(copy) : 0).toBe(game.hash ? game.hash(state) : 0);
    expect(game.snapshot!(copy)).toEqual(game.snapshot!(state));
  });
});

// Gate G6: original in name, look and characters. The choices are written in docs by the stream report;
// this guards the part a test can: no name of an existing game, character or product in the four
// games' own words (genre mechanics only, DECISIONS O12).
describe('originality', () => {
  const BORROWED = /\b(worms|scorched earth|gorillas\.bas|bomberman|bomber man|perudo|dudo|mario|luigi|sonic|pok[eé]mon|pikachu|smash bros|street fighter|mortal kombat|among us|mario party|clash royale|puyo|tetris|pac-?man)\b/i;
  for (const id of PARTY) {
    it(`${id}: no borrowed name in its source, titles or texts`, () => {
      const dir = join(import.meta.dirname, id);
      const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
      expect(files.length).toBeGreaterThan(5);
      for (const f of files) expect(readFileSync(join(dir, f), 'utf8'), `${id}/${f}`).not.toMatch(BORROWED);
    });

    it(`${id}: the originality choices are written down in the module's header`, () => {
      const header = /^\/\*\*[\s\S]*?\*\//.exec(readFileSync(join(import.meta.dirname, id, 'engine.ts'), 'utf8'))?.[0] ?? '';
      expect(header).toMatch(/Originality \(DECISIONS O12\): Genre mechanics only/);
      expect(header).toMatch(/Ours: the name/);
    });
  }
});
