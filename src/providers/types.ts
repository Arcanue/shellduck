/**
 * What the provider layer adds on top of the engine contract (`src/engine/contracts/provider.ts`):
 * the state a probe found in words the Providers section can show, what a match costs, what one
 * move cost, and the failure a move ended in. Every addition is optional and structural, so a
 * plugin provider that implements only the engine contract still works: it is then shown as
 * "ready" or "not available" from `probe().ok`, with no cost statement of its own.
 */

import type { MoveDecision, OpponentProvider, ProviderProbe } from '../engine/contracts/index.js';

/**
 * What a probe found:
 * - 'ready': installed and, as far as the CLI itself says, signed in;
 * - 'not-installed': the command is not on PATH;
 * - 'not-signed-in': the CLI says nobody is signed in;
 * - 'error': the CLI is there but could not be asked (it crashed, timed out, or is a kind of file
 *   Shellduck cannot start).
 */
export type ProviderState = 'ready' | 'not-installed' | 'not-signed-in' | 'error';

/** What a match against a provider costs, in the provider's own words. */
export interface ProviderCost {
  /** 'free': nothing leaves the computer. 'tokens': every move is a model request the player pays for. */
  readonly kind: 'free' | 'tokens';
  /** One plain sentence, shown before a match starts and in the Providers section. */
  readonly note: string;
}

/** A probe result with the detail the Providers section shows. Probing never spends tokens. */
export interface ProviderProbeDetail extends ProviderProbe {
  readonly state: ProviderState;
  /** The CLI's version ("2.1.353"). */
  readonly version?: string;
  /** How to fix a state that is not 'ready', as a command or a short step ("Run `codex login`."). */
  readonly fix?: string;
}

/** A move with what it cost. */
export interface MoveDecisionDetail extends MoveDecision {
  /** US dollars this move cost, when the CLI reports it (Claude Code does). */
  readonly costUsd?: number;
}

/** A provider that also says what a match costs. */
export interface DescribedProvider extends OpponentProvider {
  readonly cost?: ProviderCost;
  probe(): Promise<ProviderProbe | ProviderProbeDetail>;
}

/** Why a provider did not produce a legal move. */
export type ProviderFailureKind =
  /** No answer within the time limit. */
  | 'timeout'
  /** The process ended, or could not be started. */
  | 'crashed'
  /** The answer was not the JSON asked for. */
  | 'garbage'
  /** The answer named a move that is not one of the candidates. */
  | 'illegal'
  /** The CLI says nobody is signed in. */
  | 'not-signed-in'
  /** The command is not installed. */
  | 'not-installed'
  /** Anything else the provider reported. */
  | 'failed'
  /** The host gave up waiting (pause, match end): not a failure to report. */
  | 'aborted';

/** What a model request used, when the CLI says. */
export interface Spent {
  readonly tokens?: number;
  readonly costUsd?: number;
}

/**
 * An error with its kind. Providers throw it; anything else thrown counts as 'failed'. A request that
 * was answered, but with something unusable ('garbage', 'illegal'), still cost tokens: `spent` says
 * how much, so the usage shown stays true.
 */
export class ProviderError extends Error {
  readonly kind: ProviderFailureKind;
  readonly spent?: Spent;

  constructor(kind: ProviderFailureKind, message: string, spent?: Spent) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    if (spent !== undefined) this.spent = spent;
  }
}

/** The error a session rejects with when the host's signal aborts. */
export function abortError(): ProviderError {
  return new ProviderError('aborted', 'the request was called off');
}

/** Words a CLI uses when nobody is signed in. */
export const SIGN_IN_PATTERN = /not logged in|log ?in\b|sign ?in\b|\/login|api key|authenticat|unauthori[sz]ed|credential|\b401\b/i;

/** The kind of anything a provider threw. */
export function failureKindOf(error: unknown): ProviderFailureKind {
  if (error instanceof ProviderError) return error.kind;
  if (error instanceof Error && error.name === 'AbortError') return 'aborted';
  return 'failed';
}

/** The detail of a probe, whatever the provider returned (a plain engine probe becomes ready / error). */
export function probeDetail(probe: ProviderProbe | ProviderProbeDetail): ProviderProbeDetail {
  const state = (probe as Partial<ProviderProbeDetail>).state;
  if (state === 'ready' || state === 'not-installed' || state === 'not-signed-in' || state === 'error') return probe as ProviderProbeDetail;
  return { ...probe, state: probe.ok ? 'ready' : 'error' };
}
