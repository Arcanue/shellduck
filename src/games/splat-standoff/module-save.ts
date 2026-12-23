/**
 * Continue-shelf saves for Splat Standoff: the whole match as plain JSON, so a restored match is
 * the same state, timer and reveal included (only the pending events and the "music started" flag
 * start over). There is nothing to save before the first plan of a fresh match, on the final card,
 * or in the practice drill.
 *
 * `deserialize` checks every field: saves come from disk. A save holds both ducks' spots and locked
 * plans (it is the local player's own file); views, not saves, are what keep those from the rival.
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { DRAFT_ACTIONS, HISTORY_MAX, initSplat, type Draft, type NoteCode, type Phase, type SeatStats, type SplatGame } from './module-state.js';
import { ACTIONS, COVER_HP, FEATHERS, PELLETS, SETS_TO_WIN, SPOTS, arenaMask, arenaOf, isLegalPlan, type ActionKind, type Duck, type Plan, type RoundRecord, type SetVerdict, type ShotResult, type SideRecord } from './rules.js';

type Json = { readonly [key: string]: JsonValue };

const PHASES: readonly Phase[] = ['place', 'plan', 'reveal', 'set-over', 'match-over'];
const NOTES: readonly NoteCode[] = ['', 'no-pellets', 'no-charge', 'full', 'no-brace', 'range', 'locked', 'lesson', 'late'];
const RESULTS: readonly ShotResult[] = ['none', 'hit', 'blocked', 'near', 'miss'];

/** `GameModule.serialize`: the match, or null when there is nothing to lose. */
export function serializeSplat(state: SplatGame): JsonValue | null {
  if (state.howto >= 0 || state.phase === 'howto' || state.phase === 'match-over') return null;
  const fresh = state.match === 0 && state.set === 0 && state.round === 0 && state.history.length === 0 && state.commits[0] === null && state.commits[1] === null && !state.lastFeather;
  if (fresh) return null;
  const { events: _events, musicOn: _musicOn, ...rest } = state;
  return JSON.parse(JSON.stringify(rest)) as JsonValue;
}

/** `GameModule.deserialize`. Throws on a malformed or impossible save. */
export function deserializeSplat(data: JsonValue): SplatGame {
  const o = obj(data, 'save');
  const attract = bool(o, 'attract');
  const planFrames = int(o, 'planFrames', 0, 60 * 30);
  const soloSeat = int(o, 'soloSeat', -1, 1);
  const base = initSplat(int(o, 'seed', 0, 0xffffffff), { mode: attract ? 'attract' : soloSeat >= 0 ? 'vs-ai' : 'lan', options: { howto: 'off' } });
  const phase = o['phase'];
  if (typeof phase !== 'string' || !PHASES.includes(phase as Phase)) throw new Error('save: bad phase');
  const lastFeather = bool(o, 'lastFeather');
  const arena = arenaOf(lastFeather);
  const ducks = pair(o, 'ducks', (v) => duck(v));
  const masks = pair(o, 'masks', (v) => num(v, 'mask', 0, arenaMask(arena)));
  for (let seat = 0; seat < 2; seat++) {
    const d = ducks[seat]!;
    if (masks[seat] === 0 || (masks[seat]! & ~arenaMask(arena)) !== 0) throw new Error('save: bad mask');
    if (d.pos >= 0 && (d.pos < arena.lo || d.pos > arena.hi || (masks[seat]! & (1 << d.pos)) === 0)) throw new Error('save: a duck stands where it cannot be');
  }
  const commits = pair(o, 'commits', (v) => (v === null ? null : plan(v)));
  const placing = phase === 'place';
  if (placing !== (ducks[0].pos < 0) || placing !== (ducks[1].pos < 0)) throw new Error('save: placement does not match the phase');
  for (let seat = 0; seat < 2; seat++) {
    const c = commits[seat];
    if (c === null || c === undefined) continue;
    if ((phase !== 'place' && phase !== 'plan') || !isLegalPlan(ducks[seat]!, arena, c)) throw new Error('save: an illegal locked plan');
  }
  const sets = pair(o, 'sets', (v) => num(v, 'sets', 0, SETS_TO_WIN));
  const last = o['last'] === null ? null : record(o['last']);
  if ((phase === 'reveal' || phase === 'set-over') && last === null) throw new Error('save: a reveal without a round');
  const history = arr(o['history'], 'history', 0, HISTORY_MAX).map((v) => record(v));
  const state: SplatGame = {
    ...base,
    attract,
    planFrames,
    soloSeat,
    phase: phase as Phase,
    phaseFrames: int(o, 'phaseFrames', 0, 0x7fff),
    match: int(o, 'match', 0, 1_000_000),
    set: int(o, 'set', 0, SETS_TO_WIN * 2 - 2),
    round: int(o, 'round', 0, 10_000),
    lastFeather,
    suddenDeaths: int(o, 'suddenDeaths', 0, 10_000),
    sets,
    ducks,
    masks,
    commits: [commits[0] ?? null, commits[1] ?? null],
    sealed: pair(o, 'sealed', (v) => flag(v, 'sealed')),
    late: pair(o, 'late', (v) => flag(v, 'late')),
    drafts: pair(o, 'drafts', (v) => draft(v)),
    last,
    from: pair(o, 'from', (v) => num(v, 'from', -1, SPOTS - 1)),
    history,
    verdict: verdict(o['verdict']),
    setWinner: int(o, 'setWinner', -1, 1),
    matchWinner: int(o, 'matchWinner', -1, 1),
    stats: pair(o, 'stats', (v) => stats(v)),
    note: pair(o, 'note', (v) => {
      if (typeof v !== 'string' || !NOTES.includes(v as NoteCode)) throw new Error('save: bad note');
      return v as NoteCode;
    }),
    noteAge: pair(o, 'noteAge', (v) => num(v, 'noteAge', 0, 0x7fff)),
    help: pair(o, 'help', (v) => flag(v, 'help')),
    howto: -1,
    musicOn: false,
    events: [],
  };
  if (state.sets[0] >= SETS_TO_WIN || state.sets[1] >= SETS_TO_WIN) throw new Error('save: a finished match');
  if (phase === 'set-over' && state.setWinner < 0) throw new Error('save: a set card without a winner');
  return state;
}

// ─── Field readers ───────────────────────────────────────────────────────────────────────────────

function obj(v: JsonValue | undefined, what: string): Json {
  if (v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) throw new Error(`save: ${what} is not an object`);
  return v as Json;
}

function arr(v: JsonValue | undefined, what: string, min: number, max: number): readonly JsonValue[] {
  if (!Array.isArray(v) || v.length < min || v.length > max) throw new Error(`save: bad ${what}`);
  return v as readonly JsonValue[];
}

function num(v: JsonValue | undefined, what: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new Error(`save: bad ${what}`);
  return v;
}

function int(o: Json, key: string, min: number, max: number): number {
  return num(o[key], key, min, max);
}

function flag(v: JsonValue | undefined, what: string): boolean {
  if (typeof v !== 'boolean') throw new Error(`save: bad ${what}`);
  return v;
}

function bool(o: Json, key: string): boolean {
  return flag(o[key], key);
}

function pair<T>(o: Json, key: string, read: (v: JsonValue) => T): [T, T] {
  const a = arr(o[key], key, 2, 2);
  return [read(a[0]!), read(a[1]!)];
}

function duck(v: JsonValue): Duck {
  const o = obj(v, 'duck');
  return {
    feathers: int(o, 'feathers', 0, FEATHERS),
    pellets: int(o, 'pellets', 0, PELLETS),
    charge: int(o, 'charge', 0, 1),
    pos: int(o, 'pos', -1, SPOTS - 1),
    cover: arr(o['cover'], 'cover', SPOTS, SPOTS).map((c) => num(c, 'cover', 0, COVER_HP)),
  };
}

function action(v: JsonValue | undefined): ActionKind {
  if (typeof v !== 'string' || !ACTIONS.includes(v as ActionKind)) throw new Error('save: bad action');
  return v as ActionKind;
}

function plan(v: JsonValue): Plan {
  const o = obj(v, 'plan');
  return { spot: int(o, 'spot', 0, SPOTS - 1), action: action(o['action']), target: int(o, 'target', -1, SPOTS - 1) };
}

function draft(v: JsonValue): Draft {
  const o = obj(v, 'draft');
  const a = o['action'];
  const known = DRAFT_ACTIONS.find((d) => d === a);
  if (known === undefined) throw new Error('save: bad draft');
  return { spot: int(o, 'spot', 0, SPOTS - 1), action: known, target: int(o, 'target', 0, SPOTS - 1), far: bool(o, 'far') };
}

function side(v: JsonValue): SideRecord {
  const o = obj(v, 'side');
  const result = o['result'];
  if (typeof result !== 'string' || !RESULTS.includes(result as ShotResult)) throw new Error('save: bad result');
  return {
    action: action(o['action']),
    target: int(o, 'target', -1, SPOTS - 1),
    result: result as ShotResult,
    at: int(o, 'at', -1, SPOTS - 1),
    dive: int(o, 'dive', -1, 1),
    hurt: bool(o, 'hurt'),
    chipped: bool(o, 'chipped'),
    late: bool(o, 'late'),
  };
}

function record(v: JsonValue | undefined): RoundRecord {
  const o = obj(v, 'round');
  const sides = arr(o['sides'], 'sides', 2, 2);
  return { set: int(o, 'set', 0, SETS_TO_WIN * 2 - 2), round: int(o, 'round', 1, 10_000), lastFeather: bool(o, 'lastFeather'), sides: [side(sides[0]!), side(sides[1]!)] };
}

function verdict(v: JsonValue | undefined): SetVerdict {
  const o = obj(v, 'verdict');
  const kind = o['kind'];
  const reason = o['reason'];
  if (kind === 'continue') return { kind };
  if (kind === 'won' && (reason === 'drenched' || reason === 'dusk')) return { kind, winner: int(o, 'winner', 0, 1), reason };
  if (kind === 'last-feather' && (reason === 'both-drenched' || reason === 'dusk-level')) return { kind, reason };
  throw new Error('save: bad verdict');
}

function stats(v: JsonValue): SeatStats {
  const o = obj(v, 'stats');
  const c = (key: string): number => int(o, key, 0, 1_000_000);
  return { shots: c('shots'), hits: c('hits'), blocks: c('blocks'), lobs: c('lobs'), acted: c('acted'), late: c('late'), hiddenRun: c('hiddenRun'), hitRun: c('hitRun'), setBlocks: c('setBlocks'), ghost: bool(o, 'ghost') };
}
