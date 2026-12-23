/**
 * Continue-shelf saves for Quack Bluff: the whole match (dice streams included), so a restored match
 * goes on exactly as it would have: the same dice next round, the same house ducks' choices. Worth
 * saving once anything has happened (a bid, a call, or a later round or match). Only the music flag
 * and undrained events are left out: a restored session asks for its music again.
 *
 * `deserialize` checks every field (saves come from disk) and the invariants the step relies on:
 * table size 2–6, a hand per seat as long as its die count, faces 1–6, a turn and starter that hold
 * dice, bids that are legal in order, a call record whose count matches its hands.
 */

import type { BotLevel, JsonValue } from '../../engine/contracts/index.js';
import { CHARACTERS, TALK } from './characters.js';
import { countTable, isRaise, MAX_DICE, MAX_PLAYERS, MIN_PLAYERS, type Rules } from './rules.js';
import { LOG_KEEP, MAX_QUIP, type Bubble, type CallRecord, type LogEntry, type Phase, type QbGame, type TableBid } from './state.js';

type Json = { readonly [key: string]: JsonValue };

/** `GameModule.serialize`: the match, or null when nothing has happened yet. */
export function serializeQb(st: QbGame): JsonValue | null {
  if (st.match === 0 && st.round <= 1 && st.history.length === 0 && st.call === null) return null;
  const bidJson = (b: TableBid): JsonValue => ({ qty: b.qty, face: b.face, by: b.by });
  return {
    seed: st.seed,
    rules: { wild: st.rules.wild, exact: st.rules.exact, startDice: st.rules.startDice },
    n: st.n,
    house: [...st.house],
    houseLevel: st.houseLevel,
    cast: [...st.cast],
    dice: st.dice.map((h) => [...h]),
    diceRng: st.diceRng.map((r) => [...r]),
    houseRng: st.houseRng.map((r) => [...r]),
    counts: [...st.counts],
    phase: st.phase,
    phaseFrames: st.phaseFrames,
    turnFrames: st.turnFrames,
    round: st.round,
    match: st.match,
    turn: st.turn,
    starter: st.starter,
    bid: st.bid === null ? null : bidJson(st.bid),
    history: st.history.map(bidJson),
    call:
      st.call === null
        ? null
        : {
            kind: st.call.kind,
            by: st.call.by,
            against: st.call.against,
            bid: bidJson(st.call.bid),
            count: st.call.count,
            bidStood: st.call.bidStood,
            loser: st.call.loser,
            gainer: st.call.gainer,
            hands: st.call.hands.map((h) => [...h]),
            countStep: st.call.countStep,
            verdictAt: st.call.verdictAt,
          },
    pick: st.pick.map((p) => [...p]),
    bubbles: st.bubbles.map((b) => ({ kind: b.kind, qty: b.qty, face: b.face, line: b.line, quip: b.quip, frames: b.frames })),
    out: [...st.out],
    winner: st.winner,
    told: [...st.told],
    honest: [...st.honest],
    log: st.log.map((e) => ({ round: e.round, kind: e.kind, seat: e.seat, qty: e.qty, face: e.face, n: e.n })),
    callsWon: [...st.callsWon],
    said: [...st.said],
    helpOpen: [...st.helpOpen],
    botLevel: st.botLevel,
    person: st.person,
  };
}

// ─── Reading ─────────────────────────────────────────────────────────────────────────────────────

function fail(what: string): never {
  throw new Error(`save: bad ${what}`);
}

function obj(v: JsonValue | undefined, what: string): Json {
  if (v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) fail(what);
  return v as Json;
}

function arr(v: JsonValue | undefined, what: string, len?: number): readonly JsonValue[] {
  if (!Array.isArray(v) || (len !== undefined && v.length !== len)) fail(what);
  return v as readonly JsonValue[];
}

function int(v: JsonValue | undefined, what: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) fail(what);
  return v;
}

function bool(v: JsonValue | undefined, what: string): boolean {
  if (typeof v !== 'boolean') fail(what);
  return v;
}

function oneOf<T extends string>(v: JsonValue | undefined, what: string, allowed: readonly T[]): T {
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) fail(what);
  return v as T;
}

function ints(v: JsonValue | undefined, what: string, len: number | undefined, min: number, max: number): number[] {
  return arr(v, what, len).map((x) => int(x, what, min, max));
}

function rngState(v: JsonValue | undefined, what: string): Uint32Array {
  return Uint32Array.from(ints(v, what, 4, 0, 0xffffffff));
}

const sum = (list: readonly number[]): number => list.reduce((a, b) => a + b, 0);

function readBid(v: JsonValue | undefined, what: string, n: number, total: number): TableBid {
  const o = obj(v, what);
  return { qty: int(o['qty'], what, 1, Math.max(1, total)), face: int(o['face'], what, 1, 6), by: int(o['by'], what, 0, n - 1) };
}

/** `GameModule.deserialize`. Throws on a malformed or impossible save. */
export function deserializeQb(data: JsonValue): QbGame {
  const o = obj(data, 'save');
  const r = obj(o['rules'], 'rules');
  const rules: Rules = Object.freeze({ wild: bool(r['wild'], 'rules'), exact: bool(r['exact'], 'rules'), startDice: int(r['startDice'], 'rules', 1, MAX_DICE) });
  const n = int(o['n'], 'n', MIN_PLAYERS, MAX_PLAYERS);
  const counts = ints(o['counts'], 'counts', n, 0, rules.startDice);
  const dice = arr(o['dice'], 'dice', n).map((h, p) => ints(h, 'dice', counts[p], 1, 6));
  const cast = ints(o['cast'], 'cast', n, 0, CHARACTERS.length - 1);
  if (new Set(cast).size !== n) fail('cast');
  const phase = oneOf<Phase>(o['phase'], 'phase', ['roll', 'bid', 'reveal', 'over']);
  const turn = int(o['turn'], 'turn', 0, n - 1);
  const starter = int(o['starter'], 'starter', 0, n - 1);
  const winner = int(o['winner'], 'winner', -1, n - 1);
  const alive = counts.filter((c) => c > 0).length;
  if (phase === 'over' ? winner < 0 || alive !== 1 || counts[winner] === 0 : winner !== -1 || alive < 2) fail('winner');
  if (phase === 'bid' && counts[turn] === 0) fail('turn');
  if (phase !== 'over' && counts[starter] === 0) fail('starter');
  let call: CallRecord | null = null;
  if (o['call'] !== null) {
    const c = obj(o['call'], 'call');
    const hands = arr(c['hands'], 'call', n).map((h) => ints(h, 'call', undefined, 1, 6));
    if (hands.some((h) => h.length > MAX_DICE)) fail('call');
    const cb = readBid(c['bid'], 'call', n, 30);
    const count = int(c['count'], 'call', 0, 30);
    if (count !== countTable(hands, cb.face, rules)) fail('call count');
    call = {
      kind: oneOf(c['kind'], 'call', ['bluff', 'exact'] as const),
      by: int(c['by'], 'call', 0, n - 1),
      against: int(c['against'], 'call', 0, n - 1),
      bid: cb,
      count,
      bidStood: bool(c['bidStood'], 'call'),
      loser: int(c['loser'], 'call', -1, n - 1),
      gainer: int(c['gainer'], 'call', -1, n - 1),
      hands,
      countStep: int(c['countStep'], 'call', 1, 30),
      verdictAt: int(c['verdictAt'], 'call', 1, 2000),
    };
  }
  if (phase === 'reveal' && call === null) fail('call');
  // The bids were made with the dice of their round: after the verdict one of them is gone.
  const held = call !== null && (phase === 'reveal' || phase === 'over') ? call.hands.map((h) => h.length) : counts;
  const history = arr(o['history'], 'history').map((b) => readBid(b, 'history', n, sum(held)));
  let prev: TableBid | null = null;
  for (const b of history) {
    if (!isRaise(prev, b, sum(held), rules) || held[b.by] === 0) fail('history');
    prev = b;
  }
  const bid = o['bid'] === null ? null : readBid(o['bid'], 'bid', n, sum(held));
  if ((bid === null) !== (history.length === 0) || (bid !== null && (bid.qty !== prev!.qty || bid.face !== prev!.face || bid.by !== prev!.by))) fail('bid');
  const bubbles: Bubble[] = arr(o['bubbles'], 'bubbles', n).map((v) => {
    const b = obj(v, 'bubbles');
    const quip = b['quip'];
    if (typeof quip !== 'string' || Array.from(quip).length > MAX_QUIP) fail('bubbles');
    return {
      kind: oneOf(b['kind'], 'bubbles', ['none', 'bid', 'call', 'exact', 'line', 'quip'] as const),
      qty: int(b['qty'], 'bubbles', 0, 30),
      face: int(b['face'], 'bubbles', 0, 6),
      line: int(b['line'], 'bubbles', -1, TALK.length - 1),
      quip,
      frames: int(b['frames'], 'bubbles', 0, 255),
    };
  });
  const log: LogEntry[] = arr(o['log'], 'log')
    .slice(-LOG_KEEP)
    .map((v) => {
      const e = obj(v, 'log');
      return {
        round: int(e['round'], 'log', 0, 1_000_000),
        kind: oneOf(e['kind'], 'log', ['bid', 'call', 'exact', 'lose', 'gain', 'out', 'win'] as const),
        seat: int(e['seat'], 'log', 0, n - 1),
        qty: int(e['qty'], 'log', 0, 30),
        face: int(e['face'], 'log', 0, 6),
        n: int(e['n'], 'log', 0, 30),
      };
    });
  const house = arr(o['house'], 'house', n).map((v) => bool(v, 'house'));
  const houseLevel = oneOf<BotLevel>(o['houseLevel'], 'houseLevel', ['easy', 'normal', 'hard']);
  const pick = arr(o['pick'], 'pick', n).map((v) => {
    const [q, f] = ints(v, 'pick', 2, 1, 30);
    return [q!, int(f, 'pick', 1, 6)] as [number, number];
  });
  const out = ints(o['out'], 'out', undefined, 0, n - 1);
  if (new Set(out).size !== out.length || out.some((s) => counts[s] !== 0)) fail('out');
  return {
    seed: int(o['seed'], 'seed', 0, 0xffffffff),
    rules,
    n,
    house,
    houseLevel,
    cast,
    dice,
    diceRng: arr(o['diceRng'], 'diceRng', n).map((v) => rngState(v, 'diceRng')),
    houseRng: arr(o['houseRng'], 'houseRng', n).map((v) => rngState(v, 'houseRng')),
    counts,
    phase,
    phaseFrames: int(o['phaseFrames'], 'phaseFrames', 0, 0x7fff),
    turnFrames: int(o['turnFrames'], 'turnFrames', 0, 0x7fff),
    round: int(o['round'], 'round', 1, 1_000_000),
    match: int(o['match'], 'match', 0, 1_000_000),
    turn,
    starter,
    bid,
    history,
    call,
    pick,
    bubbles,
    out,
    winner,
    told: ints(o['told'], 'told', n, 0, 1_000_000),
    honest: ints(o['honest'], 'honest', n, 0, 1_000_000),
    log,
    callsWon: ints(o['callsWon'], 'callsWon', n, 0, 1_000_000),
    said: arr(o['said'], 'said', n).map((v) => bool(v, 'said')),
    helpOpen: arr(o['helpOpen'], 'helpOpen', n).map((v) => bool(v, 'helpOpen')),
    // A save is made once play has begun, so the setup card is never up in one. Saves from before
    // the card carry no bot level: each seat plays at its own.
    setup: null,
    botLevel: o['botLevel'] === undefined || o['botLevel'] === null ? null : oneOf<BotLevel>(o['botLevel'], 'botLevel', ['easy', 'normal', 'hard']),
    // Saves before the field were local matches with the person in seat 0.
    person: o['person'] === undefined ? 0 : int(o['person'], 'person', -1, n - 1),
    attract: false,
    // The music is asked for again by the restored session's first step.
    musicOn: false,
    events: [],
  };
}
