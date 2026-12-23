/**
 * The local provider: the games' own bots (decision D9: the default opponent, and what every other
 * provider falls back to). Nothing leaves the computer and nothing is spent.
 *
 * In a match the hub seats it as a plain 'bot' seat, so the game's own `bot()` plays at the chosen
 * strength with the host's seeded RNG (replays stay deterministic). The provider object exists so the
 * registry, the Providers section and plugins see the built-in bot the same way they see any other
 * opponent; its `startMatch` session picks the best engine-scored candidate, for hosts that drive a
 * seat through the provider interface alone.
 */

import type { BotLevel, MatchSession, ModelInfo } from '../engine/contracts/index.js';
import { abortError, ProviderError, type DescribedProvider, type ProviderProbeDetail } from './types.js';

/** The provider id of the built-in bots. */
export const LOCAL_PROVIDER_ID = 'local';

/** The strengths, as the local provider's "models". */
export const LOCAL_LEVELS: readonly (ModelInfo & { readonly id: BotLevel })[] = Object.freeze([
  Object.freeze({ id: 'easy', label: 'Easy' }),
  Object.freeze({ id: 'normal', label: 'Normal', default: true }),
  Object.freeze({ id: 'hard', label: 'Hard' }),
]);

/** What a match against the built-in bot costs. */
export const LOCAL_COST_NOTE = 'Free. The built-in bot runs on this computer and never calls a model.';

/** The local provider. */
export function createLocalProvider(): DescribedProvider {
  return {
    id: LOCAL_PROVIDER_ID,
    name: 'Built-in bot',
    cost: { kind: 'free', note: LOCAL_COST_NOTE },
    async probe(): Promise<ProviderProbeDetail> {
      return { ok: true, state: 'ready', models: LOCAL_LEVELS };
    },
    async startMatch(): Promise<MatchSession> {
      let closed = false;
      return {
        async decide(request, signal) {
          if (signal.aborted) throw abortError();
          if (closed) throw new ProviderError('failed', 'the match is over');
          // Candidates come best first; the comparison keeps that true for a host that did not sort.
          const best = request.candidates.reduce<(typeof request.candidates)[number] | undefined>((a, c) => (a === undefined || c.score > a.score ? c : a), undefined);
          if (best === undefined) throw new ProviderError('failed', 'there is no legal move');
          return { choiceId: best.id };
        },
        async close() {
          closed = true;
        },
      };
    },
  };
}
