/**
 * Quack Bluff's pure step: inputs, house ducks, timers and phase changes, and the events they make.
 *
 * Phases: 'roll' (cups rattle, everyone has new dice) → 'bid' (turns until somebody calls) →
 * 'reveal' (cups lift, the matching dice are counted one by one, the verdict lands and a die goes)
 * → the next round's 'roll', or 'over' when one player has dice left. Every input names its seat
 * and is checked here: only the seat to move bids or calls, a bid must be a legal raise, a seat that
 * is out only watches. So a replay, a LAN relay or a model's answer can never play out of turn.
 *
 * Results are neutral: one result event per match, outcome 'win' with the winning seat; the host
 * turns it into win or loss for whoever is local. Scores are how many players each seat outlasted.
 */

import type { GameEvent, GameResultEvent } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { decideTurn, qbBot, styleOf } from './bot.js';
import { TALK } from './characters.js';
import { QB_ID } from './meta.js';
import { SETUP_COME, SETUP_START, setupClick, setupKey, setupOptions } from './setup.js';
import { type Rules, countMatching, isRaise, matchWinner, minQty, nextAlive, settleBluff, settleExact, starterAfter } from './rules.js';
import {
  AUTO_NEXT,
  CHEER_FRAMES,
  LIFT_FRAMES,
  LOG_KEEP,
  MAX_QUIP,
  MAX_THINK,
  POP_FRAMES,
  ROLL_FRAMES,
  SPECTATE_NEXT,
  VERDICT_PAUSE,
  canNext,
  canSkip,
  countStepFor,
  initQb,
  emptyBubble,
  seatView,
  totalDice,
  type Bubble,
  type LogEntry,
  type QbGame,
  type QbInput,
} from './state.js';

/** Cues (namespaced `quack-bluff/<name>`). */
export const CUE = Object.freeze({
  rattle: `${QB_ID}/rattle`,
  bid: `${QB_ID}/bid`,
  bluff: `${QB_ID}/bluff`,
  exact: `${QB_ID}/exact`,
  lift: `${QB_ID}/lift`,
  tick: `${QB_ID}/tick`,
  lose: `${QB_ID}/lose`,
  gain: `${QB_ID}/gain`,
  out: `${QB_ID}/out`,
  win: `${QB_ID}/win`,
  bump: `${QB_ID}/bump`,
} as const);

export const CUES = Object.freeze(Object.values(CUE));

/** Achievement ids (stored as `quack-bluff/<id>`). */
export const ACHIEVEMENT = Object.freeze({ pokerBill: 'poker-bill', lastCup: 'last-cup' } as const);

/** Kit stand-ins until the game has its own sounds. */
export const CUE_KIT_FALLBACK = Object.freeze({
  [CUE.rattle]: 'sfx.step',
  [CUE.bid]: 'ui.confirm',
  [CUE.bluff]: 'sfx.hit',
  [CUE.exact]: 'sfx.powerup',
  [CUE.lift]: 'sfx.jump',
  [CUE.tick]: 'sfx.coin',
  [CUE.lose]: 'sfx.hurt',
  [CUE.gain]: 'sfx.powerup',
  [CUE.out]: 'sfx.lose',
  [CUE.win]: 'sfx.win',
  [CUE.bump]: 'ui.error',
} as const);

// ─── Rounds ──────────────────────────────────────────────────────────────────────────────────────

/** Everyone still in rolls their own dice from their own stream; a new round begins with `starter`. */
export function beginRound(st: QbGame): void {
  st.round++;
  for (let p = 0; p < st.n; p++) {
    const rng = createRng(st.diceRng[p]!);
    const hand: number[] = [];
    for (let k = 0; k < st.counts[p]!; k++) hand.push(1 + rng.int(6));
    hand.sort((a, b) => a - b);
    st.dice[p] = hand;
  }
  st.bid = null;
  st.history = [];
  st.phase = 'roll';
  st.phaseFrames = 0;
  st.turn = st.starter;
  st.turnFrames = 0;
  for (let p = 0; p < st.n; p++) {
    st.bubbles[p] = emptyBubble();
    st.said[p] = false;
  }
  resetPicks(st);
  st.events.push({ type: 'cue', cue: CUE.rattle });
}

/** A new match at the same table: everyone back to full dice. */
function beginMatch(st: QbGame): void {
  st.match++;
  st.round = 0;
  st.counts = st.counts.map(() => st.rules.startDice);
  st.out = [];
  st.winner = -1;
  st.call = null;
  st.callsWon = st.callsWon.map(() => 0);
  st.log = [];
  st.starter = st.match % st.n;
  beginRound(st);
}

/** Every wheel back to the smallest raise on its own face (or the next face that has one). */
function resetPicks(st: QbGame): void {
  const total = totalDice(st);
  for (let p = 0; p < st.n; p++) {
    const [, face] = st.pick[p]!;
    st.pick[p] = smallestOn(st.bid, face, total, st.rules);
  }
}

/** The smallest legal bid on `face`, else on the next faces up (wrapping). */
export function smallestOn(prev: QbGame['bid'], face: number, total: number, rules: Rules): [number, number] {
  for (let k = 0; k < 6; k++) {
    const f = ((face - 1 + k) % 6) + 1;
    const q = minQty(prev, f, rules);
    if (q !== undefined && q <= total) return [Math.max(1, q), f];
  }
  return [Math.min(total, Math.max(1, prev?.qty ?? 1)), face];
}

// ─── Step ────────────────────────────────────────────────────────────────────────────────────────

/** `GameModule.step`. */
export function stepQb(st: QbGame, inputs: readonly { readonly player: number; readonly input: QbInput }[]): void {
  if (!st.musicOn) {
    st.musicOn = true;
    st.events.push({ type: 'music', track: 'bgm.party' });
  }
  if (st.setup !== null) {
    for (const si of inputs) applySetup(st, si.player, si.input);
    if (st.setup !== null && st.setup.shown < SETUP_COME) st.setup.shown++;
    return;
  }
  for (const si of inputs) apply(st, si.player, si.input);
  // House ducks play through the same bot as the host's bot seats.
  for (let p = 0; p < st.n; p++) {
    if (!st.house[p]) continue;
    const input = qbBot(st, p, st.houseLevel, createRng(st.houseRng[p]!));
    if (input !== null) apply(st, p, input);
  }
  tick(st);
}

function tick(st: QbGame): void {
  st.phaseFrames = Math.min(st.phaseFrames + 1, 0x7fff);
  if (st.phase === 'bid') st.turnFrames = Math.min(st.turnFrames + 1, 0x7fff);
  for (const b of st.bubbles) if (b.frames < 255) b.frames++;
  if (st.phase === 'roll' && st.phaseFrames >= ROLL_FRAMES) {
    st.phase = 'bid';
    st.phaseFrames = 0;
    st.turnFrames = 0;
    return;
  }
  if (st.phase === 'reveal' && st.call !== null) {
    const c = st.call;
    const f = st.phaseFrames;
    if (f === LIFT_FRAMES - 4) st.events.push({ type: 'cue', cue: CUE.lift });
    if (f >= LIFT_FRAMES && f < c.verdictAt - VERDICT_PAUSE && (f - LIFT_FRAMES) % c.countStep === 0) {
      const k = (f - LIFT_FRAMES) / c.countStep;
      if (k < c.count) st.events.push({ type: 'cue', cue: CUE.tick, pitch: Math.min(12, k) });
    }
    if (f === c.verdictAt) verdict(st);
    else if (f >= c.verdictAt + autoNext(st)) nextRound(st);
  }
}

/** How long a verdict stays before the next round: shorter once the person only watches. */
export function autoNext(st: QbGame): number {
  return st.person >= 0 && st.counts[st.person] === 0 ? SPECTATE_NEXT : AUTO_NEXT;
}

function apply(st: QbGame, seat: number, input: QbInput): void {
  if (!Number.isInteger(seat) || seat < 0 || seat >= st.n) return;
  // The rules lie over the table, down to the bid wheel: a click beside the wheel puts them away.
  if (st.helpOpen[seat] && (input.kind === 'next' || input.kind === 'setup' || input.kind === 'tap')) {
    st.helpOpen[seat] = false;
    return;
  }
  // Out of dice there is no wheel, only the button that goes to the end; Enter is that button.
  if (seat === st.person && st.counts[seat] === 0 && st.phase !== 'over') {
    if (input.kind === 'help') st.helpOpen[seat] = !st.helpOpen[seat];
    else if (canSkip(st, seat) && onWideButton(input)) playOut(st);
    return;
  }
  // Once the match is over the same button starts the next one.
  if (st.phase === 'over' && onWideButton(input)) {
    next(st);
    return;
  }
  switch (input.kind) {
    case 'bid':
      if (!myTurn(st, seat)) return;
      bid(st, seat, input.qty, input.face, lineOf(input.line));
      return;
    case 'confirm':
      if (st.phase === 'reveal') {
        next(st);
        return;
      }
      if (!myTurn(st, seat)) return;
      bid(st, seat, st.pick[seat]![0], st.pick[seat]![1], -1);
      return;
    case 'call':
    case 'exact':
      if (!myTurn(st, seat) || st.bid === null || st.bid.by === seat) return;
      if (input.kind === 'exact' && !st.rules.exact) return;
      call(st, seat, input.kind === 'call' ? 'bluff' : 'exact', lineOf(input.line));
      return;
    case 'adjust': {
      if (!Number.isInteger(input.dq) || !Number.isInteger(input.df) || Math.abs(input.dq) > 30 || Math.abs(input.df) > 6) return;
      const total = Math.max(1, totalDice(st));
      const [q, f] = st.pick[seat]!;
      st.pick[seat] = [Math.max(1, Math.min(total, q + input.dq)), ((((f - 1 + input.df) % 6) + 6) % 6) + 1];
      return;
    }
    case 'pick': {
      const total = Math.max(1, totalDice(st));
      const [q, f] = st.pick[seat]!;
      const nq = input.qty !== undefined && Number.isInteger(input.qty) ? Math.max(1, Math.min(total, input.qty)) : q;
      const nf = input.face !== undefined && Number.isInteger(input.face) && input.face >= 1 && input.face <= 6 ? input.face : f;
      st.pick[seat] = [nq, nf];
      return;
    }
    case 'next':
      next(st);
      return;
    case 'say': {
      const line = lineOf(input.line);
      if (line < 0) return;
      st.bubbles[seat] = { kind: 'line', qty: 0, face: 0, line, quip: '', frames: 0 };
      st.said[seat] = true;
      return;
    }
    case 'quip': {
      const text = cleanQuip(input.text);
      if (text === '') return;
      // It comes right after the seat's bid or call and stands under it: the bid must stay readable.
      const b = st.bubbles[seat]!;
      const made = b.kind === 'bid' || b.kind === 'call' || b.kind === 'exact';
      st.bubbles[seat] = { ...b, kind: made ? b.kind : 'quip', line: -1, quip: text, frames: 0 };
      return;
    }
    case 'help':
      st.helpOpen[seat] = !st.helpOpen[seat];
      return;
    case 'setup':
      // The card is gone: a click where a choice was is a click on the pond (or nothing).
      if (input.pond === true) next(st);
      return;
    default:
      return;
  }
}

/** Enter, or a click anywhere on the wide button (which covers the places of the other three). */
function onWideButton(input: QbInput): boolean {
  return input.kind === 'confirm' || input.kind === 'wide' || ((input.kind === 'call' || input.kind === 'exact') && input.by === 'click');
}

/**
 * Plays the rest of the match at once, for a person who is out: every seat still in decides with the
 * same bot code, only nobody waits. The host's own bot seat is played too, since it is not asked in
 * between. Of what happened only the end is heard.
 */
function playOut(st: QbGame): void {
  const rng = createRng(seedRng(hash32(`${QB_ID}/rest/${st.seed}/${st.match}/${st.round}/${st.history.length}`)));
  const level = st.botLevel ?? st.houseLevel;
  // A round takes a die from somebody at least now and then; the bound only keeps a mistake from hanging.
  for (let i = 0; i < 5000 && st.phase !== 'over'; i++) {
    if (st.phase === 'bid') apply(st, st.turn, decideTurn(seatView(st, st.turn), level, styleOf(st, st.turn), rng));
    else if (st.phase === 'roll') {
      st.phase = 'bid';
      st.phaseFrames = 0;
      st.turnFrames = 0;
    } else if (st.phaseFrames < st.call!.verdictAt) {
      st.phaseFrames = st.call!.verdictAt;
      verdict(st);
    } else nextRound(st);
  }
  st.events = st.events.filter((e) => e.type !== 'cue' || e.cue === CUE.win);
}

// ─── The setup card ──────────────────────────────────────────────────────────────────────────────

/** Inputs while the setup card is up: change a choice, show the rules, or start. */
function applySetup(st: QbGame, seat: number, input: QbInput): void {
  const s = st.setup;
  if (s === null || !Number.isInteger(seat) || seat < 0 || seat >= st.n || st.house[seat]) return;
  const click = input.kind === 'setup' || input.kind === 'next' || input.kind === 'wide' || input.kind === 'tap' || ('by' in input && input.by === 'click');
  if (st.helpOpen[seat]) {
    // The rules cover the card: a click, Enter or their own key puts them away, and nothing else happens.
    if (click || input.kind === 'help' || input.kind === 'confirm') st.helpOpen[seat] = false;
    return;
  }
  // The table's own controls are not on the screen yet: where they will be, nothing answers.
  if (input.kind !== 'setup' && (click || ('by' in input && input.by === 'wheel'))) return;
  switch (input.kind) {
    case 'adjust':
      if (!Number.isInteger(input.dq) || !Number.isInteger(input.df)) return;
      // ↑ (dq +1) moves up a row, ↓ down; ←/→ step the row's value.
      if (setupKey(s, -Math.sign(input.dq), Math.sign(input.df))) changed(st);
      return;
    case 'setup':
      if (input.item === SETUP_START) startFromSetup(st);
      else if (setupClick(s, input.item, input.value)) changed(st);
      return;
    case 'confirm':
      startFromSetup(st);
      return;
    case 'help':
      st.helpOpen[seat] = true;
      return;
    default:
      return;
  }
}

/** A choice changed: a click, and the table behind the card follows it. */
function changed(st: QbGame): void {
  st.events.push({ type: 'cue', cue: CUE.bid, volume: 0.4 });
  rebuild(st);
}

/**
 * Lays the table the card describes behind it: exactly the match `init` makes for `setupOptions`
 * (the same cast, dice and house ducks), with every bot at the chosen level. The card stays up.
 */
function rebuild(st: QbGame): void {
  const s = st.setup!;
  const seats = Array.from({ length: s.seated }, () => ({ kind: 'bot' as const, name: '', level: s.level }));
  const fresh = newQb(st.seed, { mode: 'vs-ai', seats, options: setupOptions(s) });
  const helpOpen = fresh.helpOpen.map((_, p) => st.helpOpen[p] === true);
  Object.assign(st, fresh, { events: st.events, musicOn: st.musicOn, setup: s, botLevel: s.level, helpOpen, person: st.person });
}

/** Deals: the table the card describes, without the card. */
function startFromSetup(st: QbGame): void {
  rebuild(st);
  st.setup = null;
  st.helpOpen = st.helpOpen.map(() => false);
  st.events.push({ type: 'cue', cue: CUE.rattle });
}

function myTurn(st: QbGame, seat: number): boolean {
  return st.phase === 'bid' && st.turn === seat && st.counts[seat]! > 0;
}

function lineOf(line: number | undefined): number {
  return line !== undefined && Number.isInteger(line) && line >= 0 && line < TALK.length ? line : -1;
}

/**
 * A quip from a provider seat, made safe once more (the provider layer cleans it first with
 * `cleanUntrustedText`): controls and invisible characters dropped, whitespace collapsed, at most
 * MAX_QUIP code points. It only ever fills a speech bubble.
 */
export function cleanQuip(text: unknown): string {
  if (typeof text !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/[\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, '').replace(/[\ud800-\udfff]/gu, '').replace(/\s+/g, ' ').trim();
  const cps = Array.from(clean);
  return cps.length <= MAX_QUIP ? clean : `${cps.slice(0, MAX_QUIP - 1).join('')}…`;
}

function bid(st: QbGame, seat: number, qty: number, face: number, line: number): void {
  const total = totalDice(st);
  if (!isRaise(st.bid, { qty, face }, total, st.rules)) {
    st.events.push({ type: 'cue', cue: CUE.bump, volume: 0.6 });
    return;
  }
  const b = { qty, face, by: seat };
  st.bid = b;
  st.history.push(b);
  st.bubbles[seat] = { kind: 'bid', qty, face, line, quip: '', frames: 0 };
  pushLog(st, { round: st.round, kind: 'bid', seat, qty, face, n: 0 });
  st.events.push({ type: 'cue', cue: CUE.bid, pitch: Math.min(12, qty - 1), pan: panOf(st, seat) });
  st.turn = nextAlive(st.counts, seat);
  st.turnFrames = 0;
  resetPicks(st);
}

function call(st: QbGame, seat: number, kind: 'bluff' | 'exact', line: number): void {
  const b = st.bid!;
  const hands = st.dice.map((h) => [...h]);
  const outcome = kind === 'bluff' ? settleBluff(hands, b, b.by, seat, st.rules) : settleExact(hands, b, seat, st.rules);
  const countStep = countStepFor(outcome.count);
  st.call = {
    kind,
    by: seat,
    against: b.by,
    bid: b,
    count: outcome.count,
    bidStood: outcome.bidStood,
    loser: outcome.loser,
    gainer: outcome.gainer,
    hands,
    countStep,
    verdictAt: LIFT_FRAMES + outcome.count * countStep + VERDICT_PAUSE,
  };
  st.phase = 'reveal';
  st.phaseFrames = 0;
  st.bubbles[seat] = { kind: kind === 'bluff' ? 'call' : 'exact', qty: b.qty, face: b.face, line, quip: '', frames: 0 };
  pushLog(st, { round: st.round, kind: kind === 'bluff' ? 'call' : 'exact', seat, qty: b.qty, face: b.face, n: outcome.count });
  st.events.push({ type: 'cue', cue: kind === 'bluff' ? CUE.bluff : CUE.exact, pan: panOf(st, seat) });
}

/** The verdict: a die goes (or comes back), the trust record learns, the match may end. */
function verdict(st: QbGame): void {
  const c = st.call!;
  // Trust: every bid this round, now that the bidders' dice are public.
  for (const b of st.history) {
    st.told[b.by]!++;
    if (countMatching(c.hands[b.by]!, b.face, st.rules) > 0) st.honest[b.by]!++;
  }
  // Poker Bill: the person's bid was called and stood without one matching die of their own.
  if (c.kind === 'bluff' && c.bidStood && c.against === st.person && countMatching(c.hands[st.person] ?? [], c.bid.face, st.rules) === 0) {
    st.events.push({ type: 'achievement', id: ACHIEVEMENT.pokerBill });
  }
  const callerRight = c.kind === 'bluff' ? !c.bidStood : c.bidStood;
  if (callerRight) st.callsWon[c.by]!++;
  else if (c.kind === 'bluff') st.callsWon[c.against]!++;
  st.events.push({ type: 'stat', key: 'rounds', delta: 1 });
  if (c.loser >= 0) {
    st.counts[c.loser]!--;
    st.dice[c.loser]!.pop();
    pushLog(st, { round: st.round, kind: 'lose', seat: c.loser, qty: 0, face: 0, n: st.counts[c.loser]! });
    st.events.push({ type: 'cue', cue: CUE.lose, pan: panOf(st, c.loser) }, { type: 'score', player: c.loser, score: st.counts[c.loser]! });
    if (st.counts[c.loser] === 0) {
      st.out.push(c.loser);
      pushLog(st, { round: st.round, kind: 'out', seat: c.loser, qty: 0, face: 0, n: 0 });
      st.events.push({ type: 'cue', cue: CUE.out });
    }
  }
  if (c.gainer >= 0) {
    st.counts[c.gainer]!++;
    st.dice[c.gainer]!.push(1);
    pushLog(st, { round: st.round, kind: 'gain', seat: c.gainer, qty: 0, face: 0, n: st.counts[c.gainer]! });
    st.events.push({ type: 'cue', cue: CUE.gain }, { type: 'score', player: c.gainer, score: st.counts[c.gainer]! });
  }
  st.starter = starterAfter(st.counts, c.loser >= 0 ? c.loser : c.by);
  const winner = matchWinner(st.counts);
  if (winner >= 0) {
    st.winner = winner;
    st.phase = 'over';
    st.phaseFrames = 0;
    pushLog(st, { round: st.round, kind: 'win', seat: winner, qty: 0, face: 0, n: st.counts[winner]! });
    if (winner === st.person && st.n >= 4) st.events.push({ type: 'achievement', id: ACHIEVEMENT.lastCup });
    st.events.push({ type: 'cue', cue: CUE.win }, resultOf(st));
  }
}

/** The match result: neutral, naming the winner; scores = players each seat outlasted. */
export function resultOf(st: QbGame): GameResultEvent {
  const scores = Array.from({ length: st.n }, (_, p) => {
    const i = st.out.indexOf(p);
    return i < 0 ? st.n - 1 : i;
  });
  return { type: 'result', outcome: 'win', winner: st.winner, scores, stats: { rounds: st.round, players: st.n, callsWon: st.callsWon[st.winner] ?? 0 } };
}

function next(st: QbGame): void {
  if (!canNext(st)) return;
  if (st.phase === 'reveal') nextRound(st);
  else beginMatch(st);
}

function nextRound(st: QbGame): void {
  if (st.phase !== 'reveal') return;
  beginRound(st);
}

function pushLog(st: QbGame, e: LogEntry): void {
  st.log.push(e);
  if (st.log.length > LOG_KEEP) st.log.splice(0, st.log.length - LOG_KEEP);
}

function panOf(st: QbGame, seat: number): number {
  return st.n <= 1 ? 0 : Math.round(((seat / (st.n - 1)) * 2 - 1) * 60) / 100;
}

// ─── Host hooks ──────────────────────────────────────────────────────────────────────────────────

/** `GameEvents.drain`. */
export function drainQb(st: QbGame): readonly GameEvent[] {
  if (st.events.length === 0) return NO_EVENTS;
  const out = st.events;
  st.events = [];
  return out;
}

const NO_EVENTS: readonly GameEvent[] = Object.freeze([]);

/**
 * `GameModule.idle`: nothing changes without input once bubbles have popped and either a person's
 * turn has outlasted any bot's thinking (a house duck's turn never idles) or a finished match has
 * been cheered. The setup card rests once the game's name has dropped into place. Rolls and reveals run on their own; attract matches never idle.
 */
export function qbIdle(st: QbGame): boolean {
  if (st.attract) return false;
  if (st.setup !== null) return st.setup.shown >= SETUP_COME;
  for (const b of st.bubbles) if (b.frames < POP_FRAMES) return false;
  if (st.phase === 'over') return st.phaseFrames > CHEER_FRAMES;
  if (st.phase !== 'bid') return false;
  if (st.house[st.turn]) return false;
  return st.turnFrames > MAX_THINK + 2;
}

/** Base XP of a finished match for `player` (the local seat). */
export const QB_XP = Object.freeze({ win: 30, perOutlasted: 4, played: 3 });

/** `GameEvents.xpFor`: a win, or a little for each player outlasted; nothing when abandoned. */
export function qbXp(result: GameResultEvent, player = 0): number {
  if (result.outcome === 'abandoned') return 0;
  if (result.outcome === 'win' && (result.winner === undefined || result.winner === player)) return QB_XP.win;
  if (result.outcome === 'draw') return QB_XP.played;
  const outlasted = result.scores?.[player] ?? 0;
  return QB_XP.played + QB_XP.perOutlasted * Math.max(0, outlasted);
}

/** Exported for tests and the save. */
export type { Bubble };

/** A new match ready to play: `initQb` plus the first roll (what `GameModule.init` returns). */
export function newQb(seed: number, opts: Parameters<typeof initQb>[1]): QbGame {
  const st = initQb(seed, opts);
  beginRound(st);
  return st;
}
