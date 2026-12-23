/**
 * Games in which each player knows something the other must not (Quack Bluff's dice, Hangman's word),
 * played with a friend on the game's own screen: the picture (screen.ts) over the
 * session of src/net/session/secrets.ts.
 *
 * Neither computer has the other's secret, so the two never hold the same state. What is the same is
 * its public part (`snapshot`): a hash of it goes with every move. The secrets are opened when a deal
 * is over, before the move that ends it is played, and must fit everything that was said until then.
 */

import type { GameEvent, GameModule, GameResultEvent, SeatInput } from '../../engine/contracts/index.js';
import { hash32 } from '../../engine/contracts/index.js';
import { createSecretsSession, createStageClock, type MatchLink, type SecretsOptions } from '../session/index.js';
import { lookAhead, MAX_FINALE_STEPS, resultWhenSeen, sameBytes, type NetScreen } from './screen.js';
import { openNetState, seatsOfLink } from './turn-seat.js';

/** What the opened secrets of a deal were, by seat. `seeds`: the fair chance each player had. */
export interface Opened {
  readonly secrets: readonly Uint8Array[];
  readonly seeds: readonly Uint8Array[];
}

/** What a game adds to be played with friends when its players have secrets. `S` is this computer's state: its own secret, none of the other's. */
export interface NetSecretSpec<S, I> {
  /** Version of the rules and bytes below; part of what two computers must agree on (`netSimAbi`). */
  readonly netAbi: string;
  /** The longest secret, act or answer, bytes (1..251). */
  readonly maxActBytes: number;
  /** How long anything may take that a player has to do, ms (default 90 s); then the match is lost by time. */
  readonly actLimitMs?: number;
  /** Sets the match up after `module.init`, past any setup card. `chance`: 32 bytes only this computer has. */
  start(state: S, setup: { readonly round: number; readonly seed: number; readonly seats: number; readonly me: number; readonly chance: Uint8Array }): void;
  /** What the game waits for when `deals` have been dealt: a new deal, the seat to act, or nothing (something plays out, or it is over). */
  waits(state: S, deals: number): 'deal' | number | undefined;
  /** Once over: the winning seat or 'draw'. */
  winner(state: S): number | 'draw' | undefined;
  /** This player's secret for the next deal, and what the other may see of it. Asked without an input first; undefined while the player has to choose it. */
  secret(state: S, seat: number, input: I | undefined, random: (count: number) => Uint8Array): { readonly secret: Uint8Array; readonly shown?: Uint8Array } | undefined;
  /** Whether `shown` is something the other player's secret can look like. */
  fits(shown: Uint8Array, state: S, seat: number): boolean;
  /** Puts a deal in place. May return an input the step then plays for this player. */
  deal(state: S, seat: number, dealt: { readonly secret: Uint8Array; readonly seed: Uint8Array; readonly shown: readonly Uint8Array[] }): I | undefined;
  /** `input` as something `seat` does now, or undefined when it does nothing the other player should know of. */
  act(input: I, state: S, seat: number): Uint8Array | undefined;
  /** Whether `seat` may do that now. The bytes come from the other computer. */
  legal(act: Uint8Array, state: S, seat: number): boolean;
  /** What the other player's computer has to say to an act, from its secret. */
  answer?(act: Uint8Array, state: S): Uint8Array;
  /** Whether an answer can be true, as far as this computer can tell. */
  plausible?(answer: Uint8Array, act: Uint8Array, state: S): boolean;
  /** Whether this act (with its answer) ends the deal, so that the secrets are opened. */
  opens(act: Uint8Array, answer: Uint8Array | undefined, state: S): boolean;
  /** Whether the opened secret of `seat` fits all it showed and answered in this deal. */
  honest(opened: Opened, seat: number, last: { readonly act: Uint8Array; readonly answer: Uint8Array | undefined }, state: S): boolean;
  /** Prepares the state for an act and returns the input that plays it. */
  play(state: S, seat: number, act: Uint8Array, answer: Uint8Array | undefined, opened: Opened | undefined): I;
  /** Called after every step while a deal is due: what must not happen, or be seen, before it is there. */
  undealt?(state: S): void;
  /** Why it ended, in a few words, when the board does not say it. */
  ending?(state: S): string | undefined;
  /** The picture has shown all of a finished match: it stops there. Default: once `idle`. */
  shown?(state: S): boolean;
  /** Everything both players may know, as canonical bytes: no secrets, no counters that are only drawn. */
  snapshot(state: S): Uint8Array;
}

/** What both computers know to have happened. */
type Item =
  | { readonly kind: 'deal'; readonly secret: Uint8Array; readonly seed: Uint8Array; readonly shown: readonly Uint8Array[] }
  | { readonly kind: 'act'; readonly seat: number; readonly act: Uint8Array; readonly answer: Uint8Array | undefined; readonly opened: Opened | undefined };

/** One computer's state and how often it was dealt to. */
interface Copy<S> {
  state: S;
  deals: number;
  frame: number;
}

export interface SecretScreenOptions extends Pick<SecretsOptions, 'random'> {
  readonly actLimitMs?: number;
}

/** Steps something may take to play out: two minutes at 30 Hz. */
const MAX_PLAY_STEPS = 3600;
const HASH_BYTES = 4;
const NOTHING: readonly GameEvent[] = Object.freeze([]);

/** Plays `module` on `link` and draws it for this computer's player. */
export function createSecretScreen<S, I>(module: GameModule<S, I>, spec: NetSecretSpec<S, I>, link: MatchLink, options: SecretScreenOptions): NetScreen<S, I> {
  const me = link.localSeat;
  const other = 1 - me;
  const chance = options.random(32).slice(0, 32);
  const setup = { seed: link.seed, seats: link.names.length, round: link.round, options: link.options };
  const open = (): Copy<S> => {
    const state = openNetState(module, { start: (s: S, at) => spec.start(s, { ...at, me, chance }) }, setup);
    spec.undealt?.(state);
    module.events?.drain(state);
    return { state, deals: 0, frame: 0 };
  };
  /** The confirmed match: moves only when both computers know what happened. */
  const rules = open();
  let drawn = open();
  const session = createSecretsSession(link, { random: options.random, maxBytes: Math.min(255, spec.maxActBytes + HASH_BYTES) });
  const limitMs = options.actLimitMs ?? spec.actLimitMs ?? 90_000;

  /** This player's secret of the open deal. */
  let secret: Uint8Array | undefined;
  /** An act that still needs its answer or the opened secrets. */
  let pending: { readonly seat: number; readonly act: Uint8Array; answer?: Uint8Array } | undefined;
  /** What the picture has not played yet. */
  let queue: Item[] = [];
  let local: I[] = [];
  let unchecked = false;
  let finale = 0;
  let wasIdle = false;
  let played = 0;
  let corrected = 0;
  /** What this player's clock showed when it last did what was asked of it. */
  let didWithMs: number | undefined;
  const changes = new Set<() => void>();
  const result = resultWhenSeen(link);

  const waits = (copy: Copy<S>): 'deal' | number | undefined => (spec.winner(copy.state) !== undefined ? undefined : spec.waits(copy.state, copy.deals));
  const settled = (copy: Copy<S>): boolean => spec.winner(copy.state) !== undefined || waits(copy) !== undefined;
  const quiet = (): boolean => queue.length === 0 && settled(drawn);
  const isOver = (): boolean => spec.winner(drawn.state) !== undefined && quiet() && (wasIdle || finale >= MAX_FINALE_STEPS);
  const blame = link.isHost ? other : 0;

  /** Whose computer has something to do, as far as the protocol goes. */
  const owing = (): readonly number[] => {
    const w = waits(rules);
    if (link.ended !== undefined || w === undefined) return [];
    if (w === 'deal') return session.sealed.flatMap((done, seat) => (done ? [] : [seat]));
    if (pending === undefined) return [w];
    return [spec.answer !== undefined && pending.answer === undefined ? 1 - pending.seat : other];
  };
  const stage = createStageClock(link, () => {
    if (link.isHost) link.timeout(owing()[0] ?? other);
  });
  /** Something new has to happen within the limit (the host's clock decides). */
  const arm = (): void => {
    if (spec.winner(rules.state) !== undefined) stage.stop();
    else stage.start(limitMs);
  };
  const changed = (): void => {
    wasIdle = false;
    for (const l of [...changes]) l();
  };

  const step = (copy: Copy<S>, inputs: readonly SeatInput<I>[]): readonly GameEvent[] => {
    module.step(copy.state, inputs, copy.frame++);
    if (waits(copy) === 'deal') spec.undealt?.(copy.state);
    return module.events?.drain(copy.state) ?? NOTHING;
  };
  const inputOf = (copy: Copy<S>, item: Item): readonly SeatInput<I>[] => {
    if (item.kind === 'act') return [{ player: item.seat, input: spec.play(copy.state, item.seat, item.act, item.answer, item.opened) }];
    copy.deals++;
    const input = spec.deal(copy.state, me, item);
    return input === undefined ? [] : [{ player: me, input }];
  };

  /** Both computers know `item`: the rules play it out, the picture follows. */
  const confirm = (item: Item): void => {
    pending = undefined;
    const events = [...step(rules, inputOf(rules, item))];
    for (let i = 0; i < MAX_PLAY_STEPS && !settled(rules); i++) events.push(...step(rules, []));
    queue.push(item);
    const winner = spec.winner(rules.state);
    if (winner !== undefined) {
      const won = events.find((e): e is GameResultEvent => e.type === 'result');
      if (won !== undefined) result.hold(won);
      link.finish(winner);
    }
    arm();
    trySeal();
  };
  /** The act goes on as far as this computer knows enough. */
  const proceed = (): void => {
    const p = pending!;
    if (spec.answer !== undefined && p.answer === undefined) {
      if (p.seat === me) return arm();
      p.answer = spec.answer(p.act, rules.state);
      didWithMs = stage.leftMs();
      session.answer(p.answer);
    }
    if (!spec.opens(p.act, p.answer, rules.state)) return confirm({ kind: 'act', seat: p.seat, act: p.act, answer: p.answer, opened: undefined });
    arm();
    session.open();
  };
  /** A secret the player need not choose is sealed at once. */
  function trySeal(input?: I): boolean {
    if (link.ended !== undefined || waits(rules) !== 'deal' || session.sealed[me] === true) return false;
    const chosen = spec.secret(input === undefined ? rules.state : lookAhead(module, drawn.state, local, me, drawn.frame), me, input, options.random);
    if (chosen === undefined) return false;
    secret = chosen.secret;
    didWithMs = stage.leftMs();
    session.seal(chosen.secret, chosen.shown);
    return true;
  }
  const doAct = (act: Uint8Array): void => {
    const payload = new Uint8Array(HASH_BYTES + act.length);
    new DataView(payload.buffer).setUint32(0, hash32(spec.snapshot(rules.state)), true);
    payload.set(act, HASH_BYTES);
    pending = { seat: me, act };
    didWithMs = stage.leftMs();
    session.act(payload);
    proceed();
  };

  const stops = [
    session.onEvent((event) => {
      if (link.ended !== undefined) return;
      const w = waits(rules);
      switch (event.kind) {
        case 'dealt':
          if (!spec.fits(event.shown[other]!, rules.state, other)) return link.abort('misbehaved', blame);
          confirm({ kind: 'deal', secret: secret!, seed: event.seed, shown: event.shown });
          break;
        case 'act': {
          const act = event.bytes.subarray(HASH_BYTES);
          if (w !== other || pending !== undefined || act.length < 1) return link.abort('misbehaved', blame);
          if (new DataView(event.bytes.buffer, event.bytes.byteOffset).getUint32(0, true) !== hash32(spec.snapshot(rules.state))) return link.abort('desync');
          if (!spec.legal(act, rules.state, other)) return link.abort('misbehaved', blame);
          pending = { seat: other, act };
          proceed();
          break;
        }
        case 'answer':
          if (spec.answer === undefined || pending === undefined || pending.seat !== me || pending.answer !== undefined || spec.plausible?.(event.bytes, pending.act, rules.state) === false) return link.abort('misbehaved', blame);
          pending.answer = event.bytes;
          proceed();
          break;
        case 'opened': {
          const p = pending!;
          if (!spec.honest(event, other, { act: p.act, answer: p.answer }, rules.state)) return link.abort('misbehaved', blame);
          confirm({ kind: 'act', seat: p.seat, act: p.act, answer: p.answer, opened: event });
          break;
        }
      }
      changed();
    }),
    link.onHeld(changed),
    link.onEnd(changed),
  ];
  // A computer that has done its part owes nothing, but the host may not have heard of it in time.
  link.witness({ winner: () => spec.winner(rules.state), leftMs: () => (owing().includes(me) ? stage.leftMs() : didWithMs) });
  arm();
  trySeal();

  return {
    module,
    link,
    seats: seatsOfLink(link),
    get state() {
      return drawn.state;
    },
    input(input) {
      if (link.held || link.ended !== undefined || spec.winner(drawn.state) !== undefined) return;
      wasIdle = false;
      const w = waits(drawn);
      if (w !== undefined && queue.length === 0) {
        if (w === 'deal' && trySeal(input)) return;
        const now = lookAhead(module, drawn.state, local, me, drawn.frame);
        if (w === me && pending === undefined) {
          const act = spec.act(input, now, me);
          if (act !== undefined) return doAct(act);
        }
        // Everything else may only move what is this player's own.
        const after = lookAhead(module, now, [input], me, drawn.frame);
        if (!sameBytes(spec.snapshot(after), spec.snapshot(now))) return;
      }
      local.push(input);
    },
    step() {
      const over = spec.winner(drawn.state) !== undefined;
      if (!unchecked && quiet() && (link.held || (over && spec.shown?.(drawn.state) === true))) {
        wasIdle = true;
        if (isOver()) result.seen();
        return NOTHING;
      }
      let inputs: readonly SeatInput<I>[] = local.map((input) => ({ player: me, input }));
      local = [];
      if (settled(drawn) && queue.length > 0) {
        inputs = inputOf(drawn, queue.shift()!);
        played++;
        unchecked = true;
      }
      const events = step(drawn, inputs);
      if (quiet()) {
        if (unchecked) {
          unchecked = false;
          if (!sameBytes(spec.snapshot(drawn.state), spec.snapshot(rules.state))) {
            corrected++;
            drawn = { ...rules, state: structuredClone(rules.state) };
          }
        }
        if (spec.winner(drawn.state) !== undefined) finale++;
      }
      wasIdle = module.idle?.(drawn.state) ?? true;
      if (isOver()) result.seen();
      return events;
    },
    get idle() {
      return wasIdle && quiet() && local.length === 0;
    },
    get over() {
      return isOver();
    },
    ending: () => spec.ending?.(rules.state),
    get waitingFor() {
      return quiet() ? owing() : [];
    },
    timeLeftMs: () => (link.held || owing().length === 0 ? undefined : stage.leftMs()),
    get stats() {
      return { played, corrected };
    },
    onResult: (listener) => result.listen(listener),
    onChange(listener) {
      changes.add(listener);
      return () => changes.delete(listener);
    },
    dispose() {
      stage.dispose();
      result.dispose();
      for (const stop of stops) stop();
      session.dispose();
      changes.clear();
    },
  };
}
