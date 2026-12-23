/**
 * AI opponents (synthesis §3.6, decision O1): the provider abstraction that lets Claude, Codex, the
 * local bots and plugin providers sit in a seat.
 *
 * The rules a provider can rely on and must keep:
 * - The model never makes up a move. The game offers engine-scored legal candidates
 *   (`GameModule.candidates`) and the model answers with one `choiceId`; anything else, a timeout or
 *   an error means the local Normal bot moves instead, with a visible toast (never silently).
 * - Prompts contain only `publicState` (no hidden information) and never any LAN peer's text, and
 *   nothing remote can trigger a model call.
 * - One warm process per match (`startMatch`), closed when the match ends.
 *
 * Implementations live outside the engine (`src/providers/`); they register in the provider
 * registry (registry.ts), so a plugin can add a provider without touching the hub.
 */

import type { Candidate } from './game.js';

/** A provider id: 'local', 'claude', 'codex', or a plugin's namespaced id ('acme.llama'). */
export type ProviderId = 'local' | 'claude' | 'codex' | (string & {});

/** How long a provider may take for one move before the local bot moves instead (synthesis §3.6). */
export const PROVIDER_TIMEOUT_MS = 15_000;

/** A model a provider can use, from its probe (`codex debug models`, the Claude model list). */
export interface ModelInfo {
  /** The id passed back in MatchSpec.model. */
  readonly id: string;
  /** Display name in Settings › Providers. */
  readonly label: string;
  /** The provider's recommended model for games (fast and cheap). */
  readonly default?: boolean;
}

/** What a provider's probe found. Probing never spends tokens and never reads credential files. */
export interface ProviderProbe {
  /** The CLI is installed and logged in. */
  readonly ok: boolean;
  /** Why not, as one line for the Providers screen ("codex is not logged in: run `codex login`"). */
  readonly reason?: string;
  readonly models: readonly ModelInfo[];
}

/** One match against a provider. */
export interface MatchSpec {
  /** `GameMeta.id`. */
  readonly game: string;
  /** The game's `simAbi`, so prompts can be cached per rules version. */
  readonly simAbi: string;
  /** The provider's seat. */
  readonly player: number;
  /** `ModelInfo.id`, or the provider's default when absent. */
  readonly model?: string;
  /** A persona for quips ("smug duck"); never affects move choice. */
  readonly persona?: string;
  /** Rules summary for the system prompt (from the game's how-to-play text). */
  readonly rules: string;
  /** The player likes the opponent to talk: tell the model how, and how long a line may be (`MoveRequest.talk`). */
  readonly talk?: { readonly maxChars: number };
}

/** A candidate as the model sees it: the game's `input` stays on our side. */
export type CandidateView = Omit<Candidate<unknown>, 'input'>;

/** One move request. */
export interface MoveRequest {
  /** `GameMeta.id`. */
  readonly game: string;
  /** `GameModule.publicState(state, player)`: what the provider's seat may know. */
  readonly publicState: string;
  /** Legal moves, best engine score first. Never empty (the host does not ask when there is one move). */
  readonly candidates: readonly CandidateView[];
  readonly persona?: string;
  /** Ask for a line to the player along with the move (`MoveDecision.quip`). Never a request of its own. */
  readonly talk?: boolean;
}

/** The provider's answer. */
export interface MoveDecision {
  /** One of the request's candidate ids; anything else is treated as a failure. */
  readonly choiceId: string;
  /** A short line for the speech bubble, as the model wrote it: the host cleans and cuts it before it is shown. */
  readonly quip?: string;
  /** Tokens spent on this move, when the CLI reports them (shown in Providers). */
  readonly tokens?: number;
}

/** A running match: one warm process. */
export interface MatchSession {
  /**
   * Picks a move. Must reject promptly when `signal` aborts (the host aborts after
   * PROVIDER_TIMEOUT_MS, on pause and when the match ends).
   */
  decide(request: MoveRequest, signal: AbortSignal): Promise<MoveDecision>;
  /** Ends the match and its process. Idempotent. */
  close(): Promise<void>;
}

/** An opponent provider. */
export interface OpponentProvider {
  readonly id: ProviderId;
  /** Display name ('Claude', 'Codex'). */
  readonly name: string;
  /** Checks installation and login, and lists models. Cheap; cached by the hub. */
  probe(): Promise<ProviderProbe>;
  /** Starts a warm session for one match. */
  startMatch(spec: MatchSpec): Promise<MatchSession>;
}
