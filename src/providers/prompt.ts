/**
 * What a model is told and what it may answer (synthesis §3.6).
 *
 * - The prompt is built from exactly three things: the game's rules text (`MatchSpec.rules`, from the
 *   game's own how-to-play text), `publicState` (what the provider's seat may know) and the legal
 *   candidates (id, label, engine score). Nothing else has a way in: no game state object, no seat
 *   names, no chat, no LAN peer's text. `buildMovePrompt` takes a `MoveRequest` and reads only those
 *   fields, so a caller cannot leak hidden state through it by accident.
 * - The answer is one JSON object, `{"choiceId":"<id>"}`, constrained by a JSON Schema where the CLI
 *   supports one. Whatever comes back is checked here again: not JSON, no `choiceId`, or an id that is
 *   not a candidate is a failure (the local Normal bot then moves, with a toast).
 * - When the player likes the opponent to talk, the same answer also carries `say`, one short line to
 *   them: no request of its own, about twenty tokens more per move. It is decoration: missing, empty,
 *   far too long or not text at all, it never costs the move.
 * - Text from the game is cleaned of control characters and capped, so a game bug cannot turn into a
 *   megabyte prompt.
 */

import type { CandidateView, MatchSpec, MoveRequest } from '../engine/contracts/index.js';
import { ProviderError } from './types.js';

/** Characters of `publicState` sent at most. */
export const MAX_STATE_CHARS = 4_000;
/** Characters of the rules text sent at most. */
export const MAX_RULES_CHARS = 2_000;
/** Candidates listed at most (they come best first, so the rest are the weakest moves). */
export const MAX_CANDIDATES = 40;
/** Characters of one candidate label (Pond Push describes the move of every duck in one). */
export const MAX_LABEL_CHARS = 160;

/** Characters of a spoken line the model is asked to stay within, where the game has no smaller limit. */
export const MAX_SAY_CHARS = 80;
/** Characters of an answer read at most. A line far too long is cut later; the move in front of it still counts. */
const MAX_ANSWER_CHARS = 32_768;

/** Control characters (C0 without tab and newline, DEL, C1), bidi overrides and zero-width marks. */
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** Text safe to put in a prompt: no control characters, capped. */
export function cleanPromptText(text: string, max: number): string {
  const cleaned = text.replace(/\r\n?/g, '\n').replace(UNSAFE, '');
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
}

/** The candidates a prompt lists: the best MAX_CANDIDATES, labels cleaned. */
export function listedCandidates(candidates: readonly CandidateView[]): readonly CandidateView[] {
  return candidates.slice(0, MAX_CANDIDATES);
}

/** How the opponent talks: added to the system prompt when the player likes it to. */
const talkPrompt = (maxChars: number): readonly string[] => [
  `With every move you also say one short line to the player, in "say": about ${maxChars >= 70 ? '8 to 12' : '4 to 8'} words, never more than ${maxChars} characters.`,
  'Be good company at the table: quick, warm, a little cocky. You play to win and enjoy it. Tease the move, never the person.',
  'Talk about this move or this position, and only say what is true of it. Plain words. No emoji, no quotation marks, no move ids. Say something new each time.',
  'Never give away anything the player cannot see: what you hold, what you have secretly chosen, what you plan next.',
  'The move matters more than the line. If nothing good comes to mind, "say" is an empty string.',
];

/** The answer format, with or without a line to the player. */
const answerShape = (id: string, talk: boolean): string => (talk ? `{"choiceId":"${id}","say":"<your line>"}` : `{"choiceId":"${id}"}`);

/** The system prompt of a match: who the model is here, the rules, and the answer format. */
export function buildSystemPrompt(spec: Pick<MatchSpec, 'game' | 'rules' | 'talk'>): string {
  return [
    `You are the opponent in a small terminal game ("${cleanPromptText(spec.game, 64)}") inside Ducky Games.`,
    'Each message gives you the position as your seat may see it, and the list of legal moves with ids.',
    'Choose exactly one move from the list. Play to win.',
    `Answer with one JSON object and nothing else: ${answerShape('<an id from the list>', spec.talk !== undefined)}.`,
    'Never invent an id, never explain, never use tools.',
    ...(spec.talk !== undefined ? talkPrompt(spec.talk.maxChars) : []),
    '',
    'Rules of the game:',
    cleanPromptText(spec.rules, MAX_RULES_CHARS),
  ].join('\n');
}

/** One move's prompt: the public state and the candidates. Reads nothing else of the request. */
export function buildMovePrompt(request: Pick<MoveRequest, 'publicState' | 'candidates' | 'talk'>): string {
  const listed = listedCandidates(request.candidates);
  const lines = listed.map((c) => `- ${c.id}: ${cleanPromptText(c.label, MAX_LABEL_CHARS).replace(/\n/g, ' ')} (score ${formatScore(c.score)})`);
  return [
    'Position:',
    cleanPromptText(request.publicState, MAX_STATE_CHARS),
    '',
    `Legal moves, best engine score first (${listed.length}${listed.length < request.candidates.length ? ` of ${request.candidates.length}` : ''}):`,
    ...lines,
    '',
    `Answer with ${answerShape('<id>', request.talk === true)}.`,
  ].join('\n');
}

function formatScore(score: number): string {
  if (!Number.isFinite(score)) return '0';
  const s = (Math.round(score * 100) / 100).toFixed(2);
  return s === '-0.00' ? '0.00' : s;
}

/** The JSON Schema of an answer when the ids are not known up front (one schema per process). */
export const DECISION_SCHEMA: Readonly<Record<string, unknown>> = Object.freeze({
  type: 'object',
  properties: Object.freeze({ choiceId: Object.freeze({ type: 'string', description: 'The id of the chosen move, copied from the list.' }) }),
  required: Object.freeze(['choiceId']),
  additionalProperties: false,
});

/** The same with a line to the player, which may be left out: the player can turn talk off in the middle of a match. */
export const TALK_DECISION_SCHEMA: Readonly<Record<string, unknown>> = Object.freeze({
  type: 'object',
  properties: Object.freeze({
    choiceId: Object.freeze({ type: 'string', description: 'The id of the chosen move, copied from the list.' }),
    say: Object.freeze({ type: 'string', description: `One short line to the player, at most ${MAX_SAY_CHARS} characters. May be empty.` }),
  }),
  required: Object.freeze(['choiceId']),
  additionalProperties: false,
});

/**
 * The JSON Schema of one move's answer: `choiceId` must be one of the listed ids. With `talk` the
 * line to the player is asked for too; it is `required`, as Codex needs every property to be, and an
 * empty one is fine.
 */
export function decisionSchemaFor(candidates: readonly CandidateView[], talk = false): Record<string, unknown> {
  return {
    type: 'object',
    properties: { choiceId: { type: 'string', enum: listedCandidates(candidates).map((c) => c.id) }, ...(talk ? { say: { type: 'string' } } : {}) },
    required: talk ? ['choiceId', 'say'] : ['choiceId'],
    additionalProperties: false,
  };
}

/** Pictures, which a small bubble has no use for and terminals disagree about the width of. */
const PICTURES = /[\p{Extended_Pictographic}\u{1f1e6}-\u{1f1ff}\u{1f3fb}-\u{1f3ff}\ufe0f\u200d]/gu;

/**
 * What a model said, as one line of at most `max` characters: no control characters, pictures, quotation
 * marks around it or markdown. One that is too long ends after its last whole sentence, or else after
 * its last whole word. Empty when nothing is left.
 */
export function spokenLine(raw: string, max: number = MAX_SAY_CHARS): string {
  let text = cleanPromptText(raw.replace(/[\u2028\u2029\t\n\r]/g, ' '), 2_000).replace(PICTURES, '').replace(/[*_`]+/g, '').replace(/\s+/g, ' ').trim();
  text = text.replace(/^["\u201c\u201d']+(.*?)["\u201c\u201d']+$/u, '$1').trim();
  const all = Array.from(text);
  if (all.length <= max) return text;
  const head = all.slice(0, max).join('');
  const sentence = /^.*[.!?\u2026](?=\s)/u.exec(all.slice(0, max + 1).join(''))?.[0];
  if (sentence !== undefined && sentence.length >= max / 4) return sentence;
  const cut = all.slice(0, max - 1).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 && !head.startsWith(`${cut} `) ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, '')}\u2026`;
}

/** An answer whose line broke the JSON around it (a quotation mark in it, a cut end): the move in front still counts. */
const BROKEN_LINE = /^\{\s*"choiceId"\s*:\s*("(?:[^"\\]|\\.)*")\s*,\s*"say"\s*:/;

/**
 * Reads an answer: an object, or JSON text (a code fence around it is tolerated). Throws
 * ProviderError 'garbage' when it is not `{ choiceId: string }`, 'illegal' when the id is not one of
 * the listed candidates. `quip` is the line to the player (`say`) when there is one.
 */
export function parseDecision(raw: unknown, candidates: readonly CandidateView[]): { readonly choiceId: string; readonly quip?: string } {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    if (text === '' || text.length > MAX_ANSWER_CHARS) throw new ProviderError('garbage', 'the answer is not the JSON asked for');
    try {
      value = JSON.parse(text);
    } catch {
      const id = BROKEN_LINE.exec(text)?.[1];
      if (id === undefined) throw new ProviderError('garbage', 'the answer is not JSON');
      value = { choiceId: JSON.parse(id) as unknown };
    }
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new ProviderError('garbage', 'the answer is not a JSON object');
  const choiceId = (value as Record<string, unknown>).choiceId;
  if (typeof choiceId !== 'string' || choiceId === '') throw new ProviderError('garbage', 'the answer has no choiceId');
  if (!listedCandidates(candidates).some((c) => c.id === choiceId)) throw new ProviderError('illegal', 'the answer names a move that is not legal');
  const say = (value as Record<string, unknown>).say;
  const quip = typeof say === 'string' ? say.trim() : '';
  return quip === '' ? { choiceId } : { choiceId, quip };
}
