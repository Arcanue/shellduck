/**
 * The game model for secrets, for two players: each side knows something the other one must not (its dice, the word),
 * and no computer is trusted with both. A game goes in deals:
 *
 * ```text
 *  1. SEAL    SHA-256("ducky/secret/v1" | match | deal | seat | nonce | shown | secret), and `shown`,
 *             the part of the secret everybody may see (how long the word is)
 *  2. SALT    16 random bytes, sent only once the other side's seal is here
 *  3. ACT     what a player does, open to both; ANSWER: what the other side says to it
 *  4. OPEN    nonce and secret, once the deal is over: checked against the seal
 * ```
 *
 * A seal says nothing about the secret and fixes it. The salts make chance fair: a seat's `seed` is
 * SHA-256 over its own secret and the other side's salt, so the owner could not choose it (the secret
 * was sealed before the salt came) and the other side cannot know it before the secret is opened.
 *
 * This file keeps the order of the messages and the arithmetic. What an act means, whether it is
 * allowed and when a deal is over is the game's business (src/net/games/secret-screen.ts).
 */

import { sha256, type RandomSource } from '../crypto/primitives.js';
import { ByteReader, ByteWriter, bytesEqual } from '../transport/bytes.js';
import { Listeners } from './link.js';
import type { MatchLink } from './table.js';

export interface SecretsOptions {
  readonly random: RandomSource;
  /** The longest secret, act or answer, bytes (default 64, at most 255). */
  readonly maxBytes?: number;
}

export type SecretsEvent =
  /** Both sealed and salted. `seed`: this player's own 32 bytes of fair chance. */
  | { readonly kind: 'dealt'; readonly seed: Uint8Array; readonly shown: readonly Uint8Array[] }
  | { readonly kind: 'act'; readonly bytes: Uint8Array }
  | { readonly kind: 'answer'; readonly bytes: Uint8Array }
  /** Both secrets, checked against their seals, and both seeds, by seat. */
  | { readonly kind: 'opened'; readonly secrets: readonly Uint8Array[]; readonly seeds: readonly Uint8Array[] };

export interface SecretsSession {
  /** Deals sealed by this player so far. */
  readonly deal: number;
  /** Per seat: sealed for the open deal. */
  readonly sealed: readonly boolean[];
  /** This player's secret for the next deal. `shown` goes to the other side at once. */
  seal(secret: Uint8Array, shown?: Uint8Array): void;
  act(bytes: Uint8Array): void;
  answer(bytes: Uint8Array): void;
  /** The deal is over: opens this player's secret. */
  open(): void;
  /** What the other side did. */
  onEvent(listener: (event: SecretsEvent) => void): () => void;
  dispose(): void;
}

const MSG = { seal: 1, salt: 2, act: 3, answer: 4, open: 5 } as const;
const SEAL_DOMAIN = new TextEncoder().encode('ducky/secret/v1');
const SEED_DOMAIN = new TextEncoder().encode('ducky/secret-seed/v1');
const RANDOM_BYTES = 16;
const DIGEST_BYTES = 32;

const head = (matchId: number, deal: number, seat: number, length: number): Uint8Array => new ByteWriter(new Uint8Array(11)).u32(matchId).u32(deal).u8(seat).u16(length).toBytes();

interface Sealed {
  readonly digest: Uint8Array;
  readonly shown: Uint8Array;
}

export function createSecretsSession(link: MatchLink, options: SecretsOptions): SecretsSession {
  if (link.names.length !== 2) throw new RangeError('secrets are kept between two players');
  const me = link.localSeat;
  const other = 1 - me;
  const max = Math.max(1, Math.min(255, options.maxBytes ?? 64));
  const events = new Listeners<SecretsEvent>();
  let deal = 0;
  let mine: { readonly secret: Uint8Array; readonly nonce: Uint8Array; readonly salt: Uint8Array; readonly shown: Uint8Array } | undefined;
  let theirs: Sealed | undefined;
  let theirSalt: Uint8Array | undefined;
  let salted = false;
  let opened = false;
  /** The other side's opened secret, kept until this one is open too. */
  let theirSecret: Uint8Array | undefined;
  let disposed = false;

  const digest = (seat: number, nonce: Uint8Array, shown: Uint8Array, secret: Uint8Array): Uint8Array => sha256(SEAL_DOMAIN, head(link.matchId, deal, seat, shown.length), nonce, shown, secret);
  const seedOf = (seat: number, secret: Uint8Array, salt: Uint8Array): Uint8Array => sha256(SEED_DOMAIN, head(link.matchId, deal, seat, salt.length), salt, secret);
  const send = (type: number, ...parts: readonly Uint8Array[]): void => {
    const out = new ByteWriter(new Uint8Array(5 + parts.reduce((n, p) => n + p.length, 0))).u8(type).u32(deal);
    for (const p of parts) out.put(p);
    link.send(out.toBytes());
  };
  const cheat = (): void => link.abort('misbehaved', link.isHost ? other : 0);

  const progress = (): void => {
    if (mine === undefined || theirs === undefined) return;
    if (!salted) {
      salted = true;
      send(MSG.salt, mine.salt);
    }
    if (theirSalt === undefined) return;
    events.emit({ kind: 'dealt', seed: seedOf(me, mine.secret, theirSalt), shown: me === 0 ? [mine.shown, theirs.shown] : [theirs.shown, mine.shown] });
  };
  const settle = (): void => {
    if (!opened || theirSecret === undefined || mine === undefined || theirSalt === undefined) return;
    const pair = <T>(a: T, b: T): readonly T[] => (me === 0 ? [a, b] : [b, a]);
    const event: SecretsEvent = { kind: 'opened', secrets: pair(mine.secret, theirSecret), seeds: pair(seedOf(me, mine.secret, theirSalt), seedOf(other, theirSecret, mine.salt)) };
    mine = undefined;
    theirs = undefined;
    theirSalt = undefined;
    theirSecret = undefined;
    salted = false;
    opened = false;
    events.emit(event);
  };

  const handle = (payload: Uint8Array): void => {
    const r = new ByteReader(payload);
    const type = r.u8();
    const at = r.u32();
    if (r.failed) return cheat();
    if (type === MSG.seal) {
      // The other side may be the first to seal the next deal.
      if (at !== (mine === undefined ? deal + 1 : deal) || theirs !== undefined) return cheat();
      const sealed = r.take(DIGEST_BYTES).slice();
      const shown = r.take(r.remaining).slice();
      if (r.failed || shown.length > max) return cheat();
      theirs = { digest: sealed, shown };
      return progress();
    }
    if (at !== deal || mine === undefined || theirs === undefined) return cheat();
    if (type === MSG.salt) {
      const salt = r.take(RANDOM_BYTES).slice();
      if (r.failed || r.remaining !== 0 || theirSalt !== undefined) return cheat();
      theirSalt = salt;
      return progress();
    }
    if (theirSalt === undefined || theirSecret !== undefined) return cheat();
    if (type === MSG.act || type === MSG.answer) {
      const bytes = r.take(r.remaining).slice();
      if (bytes.length < 1 || bytes.length > max) return cheat();
      return events.emit({ kind: type === MSG.act ? 'act' : 'answer', bytes });
    }
    if (type === MSG.open) {
      const nonce = r.take(RANDOM_BYTES).slice();
      const secret = r.take(r.remaining).slice();
      // Nobody opens before this side knows that the deal is over.
      if (r.failed || !opened || secret.length < 1 || secret.length > max || !bytesEqual(digest(other, nonce, theirs.shown, secret), theirs.digest)) return cheat();
      theirSecret = secret;
      return settle();
    }
    cheat();
  };

  const stop = link.onMessage((_from, payload, channel) => {
    if (!disposed && channel === 'reliable') handle(payload);
  });

  return {
    get deal() {
      return deal;
    },
    get sealed() {
      return me === 0 ? [mine !== undefined, theirs !== undefined] : [theirs !== undefined, mine !== undefined];
    },
    seal(secret, shown = new Uint8Array(0)) {
      if (mine !== undefined || link.ended !== undefined) return;
      deal++;
      mine = { secret: secret.slice(), shown: shown.slice(), nonce: options.random(RANDOM_BYTES).slice(0, RANDOM_BYTES), salt: options.random(RANDOM_BYTES).slice(0, RANDOM_BYTES) };
      send(MSG.seal, digest(me, mine.nonce, mine.shown, mine.secret), mine.shown);
      progress();
    },
    act: (bytes) => send(MSG.act, bytes),
    answer: (bytes) => send(MSG.answer, bytes),
    open() {
      if (opened || mine === undefined) return;
      opened = true;
      send(MSG.open, mine.nonce, mine.secret);
      settle();
    },
    onEvent: (listener) => events.add(listener),
    dispose() {
      disposed = true;
      stop();
      events.clear();
    },
  };
}
