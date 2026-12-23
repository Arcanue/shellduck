import { describe, expect, it } from 'vitest';

import { buildMovePrompt, buildSystemPrompt, cleanPromptText, DECISION_SCHEMA, decisionSchemaFor, MAX_CANDIDATES, MAX_SAY_CHARS, MAX_STATE_CHARS, parseDecision, spokenLine, TALK_DECISION_SCHEMA } from './prompt.js';
import { ProviderError } from './types.js';

const candidates = [
  { id: 'cell-5', label: 'Centre (5)', score: 0.5 },
  { id: 'cell-1', label: 'Top left (1)', score: 0 },
  { id: 'cell-2', label: 'Top (2)', score: -0.25 },
];

describe('the prompt', () => {
  it('holds the public state and each candidate id, label and score, and asks for one choiceId', () => {
    const prompt = buildMovePrompt({ publicState: 'You play O.\n X | 2 | 3', candidates });
    expect(prompt).toContain('You play O.\n X | 2 | 3');
    expect(prompt).toContain('- cell-5: Centre (5) (score 0.50)');
    expect(prompt).toContain('- cell-2: Top (2) (score -0.25)');
    expect(prompt).toContain('Answer with {"choiceId":"<id>"}.');
  });

  it("never carries a candidate's input, nor anything else of the request", () => {
    // The host keeps `input` on its side (CandidateView); even when a caller passes whole candidates
    // and extra fields, only publicState, id, label and score reach the text.
    const whole = candidates.map((c) => ({ ...c, input: { kind: 'place', note: 'INPUT-SECRET' } }));
    const request = { game: 'toy', publicState: 'public only', candidates: whole, persona: 'PERSONA-SECRET', hidden: 'STATE-SECRET' };
    const prompt = buildMovePrompt(request);
    expect(prompt).not.toMatch(/SECRET/);
    expect(prompt).not.toContain('kind');
  });

  it('cleans control characters and caps what a game hands over', () => {
    expect(cleanPromptText('a\u001b[31mb\u0007c\u202ed\r\ne', 100)).toBe('a[31mbcd\ne');
    const long = buildMovePrompt({ publicState: 'x'.repeat(MAX_STATE_CHARS + 500), candidates });
    expect(long.length).toBeLessThan(MAX_STATE_CHARS + 400);
    const many = Array.from({ length: MAX_CANDIDATES + 10 }, (_, i) => ({ id: `m${i}`, label: `Move ${i}`, score: 0 }));
    const listed = buildMovePrompt({ publicState: 's', candidates: many });
    expect(listed).toContain(`(${MAX_CANDIDATES} of ${MAX_CANDIDATES + 10})`);
    expect(listed).not.toContain(`- m${MAX_CANDIDATES}:`);
  });

  it('builds the system prompt from the game id and the rules text alone', () => {
    const system = buildSystemPrompt({ game: 'tic-tac-toe', rules: 'Tic-Tac-Toe. Three in a row.' });
    expect(system).toContain('"tic-tac-toe"');
    expect(system).toContain('Tic-Tac-Toe. Three in a row.');
    expect(system).toContain('{"choiceId":"<an id from the list>"}');
  });

  it('constrains the answer with a JSON Schema', () => {
    expect(DECISION_SCHEMA).toMatchObject({ type: 'object', required: ['choiceId'], additionalProperties: false });
    expect(decisionSchemaFor(candidates)).toEqual({ type: 'object', properties: { choiceId: { type: 'string', enum: ['cell-5', 'cell-1', 'cell-2'] } }, required: ['choiceId'], additionalProperties: false });
  });
});

describe('asking for a line to the player', () => {
  it('is left out of everything unless the player wants it', () => {
    const plain = [buildSystemPrompt({ game: 'chess', rules: 'r' }), buildMovePrompt({ publicState: 's', candidates }), JSON.stringify(DECISION_SCHEMA), JSON.stringify(decisionSchemaFor(candidates))];
    for (const text of plain) expect(text).not.toMatch(/say/i);
  });

  it('says how long, in what voice, and to keep what is hidden to itself', () => {
    const system = buildSystemPrompt({ game: 'rps', rules: 'r', talk: { maxChars: MAX_SAY_CHARS } });
    expect(system).toContain('"say"');
    expect(system).toContain(`${MAX_SAY_CHARS} characters`);
    expect(system).toMatch(/never the person/);
    expect(system).toMatch(/Never give away anything the player cannot see: what you hold, what you have secretly chosen/);
    expect(system).toMatch(/No emoji/);
    expect(buildMovePrompt({ publicState: 's', candidates, talk: true })).toContain('Answer with {"choiceId":"<id>","say":"<your line>"}.');
  });

  it('needs every property in the schema of one move, and none but the move in the schema of a match', () => {
    expect(decisionSchemaFor(candidates, true)).toMatchObject({ properties: { say: { type: 'string' } }, required: ['choiceId', 'say'], additionalProperties: false });
    expect(TALK_DECISION_SCHEMA).toMatchObject({ properties: { say: { type: 'string' } }, required: ['choiceId'], additionalProperties: false });
  });
});

describe('spokenLine', () => {
  it('leaves a good line alone', () => {
    for (const line of ["I'll take that rook, thanks.", 'Your move… no pressure.', "It's a trap? It's a trap.", '"Free pawn", she said.']) expect(spokenLine(line)).toBe(line);
  });

  it('takes away what does not belong in a bubble', () => {
    expect(spokenLine('"Check, my friend."')).toBe('Check, my friend.');
    expect(spokenLine('\u201cCheck, my friend.\u201d')).toBe('Check, my friend.');
    expect(spokenLine('  Boom! \u{1f4a5}\u{1f1f3}\u{1f1f1} **Mine**\nnow \u001b[31m')).toBe('Boom! Mine now [31m');
    expect(spokenLine('\u{1f600}\u202e\u0007')).toBe('');
  });

  it('ends a line that is too long after a whole sentence, or else after a whole word', () => {
    expect(spokenLine('That rook was lonely. I have adopted it and will be sending photographs of its new home.')).toBe('That rook was lonely.');
    const words = spokenLine('that rook was lonely so I have adopted it and will be sending photographs of its new home by the sea');
    expect(words).toBe('that rook was lonely so I have adopted it and will be sending photographs of…');
    expect(Array.from(spokenLine('x'.repeat(500)))).toHaveLength(MAX_SAY_CHARS);
    expect(spokenLine('Sixes again. You are a brave, brave duck to say that here.', 48)).toBe('Sixes again.');
    // A tiny first sentence is not worth keeping alone.
    expect(spokenLine('Oh. I was going to say something about that knight of yours, but it left the board already.')).toMatch(/^Oh\. I was going.*…$/);
  });
});

describe('parseDecision', () => {
  const kind = (run: () => unknown): string => {
    try {
      run();
    } catch (error) {
      return error instanceof ProviderError ? error.kind : 'other';
    }
    return 'ok';
  };

  it('accepts an object, JSON text and fenced JSON that name a candidate', () => {
    expect(parseDecision({ choiceId: 'cell-1' }, candidates)).toEqual({ choiceId: 'cell-1' });
    expect(parseDecision(' {"choiceId":"cell-5"}\n', candidates)).toEqual({ choiceId: 'cell-5' });
    expect(parseDecision('```json\n{"choiceId":"cell-2"}\n```', candidates)).toEqual({ choiceId: 'cell-2' });
  });

  it('hands the line on, and never lets it cost the move', () => {
    const move = { choiceId: 'cell-1' };
    expect(parseDecision({ ...move, say: ' Mine now. ' }, candidates)).toEqual({ ...move, quip: 'Mine now.' });
    for (const say of ['', '   ', 7, null, ['hi'], { text: 'hi' }]) expect(parseDecision({ ...move, say }, candidates), JSON.stringify(say)).toEqual(move);
    // Far too long: read all the same (the host cuts it).
    const long = 'so I said to the rook '.repeat(400);
    expect(parseDecision(JSON.stringify({ ...move, say: long }), candidates)).toEqual({ ...move, quip: long.trim() });
    // A line that broke the JSON around it, or was cut off in the middle.
    expect(parseDecision('{"choiceId":"cell-1","say":"I call this "the duck""}', candidates)).toEqual(move);
    expect(parseDecision('{"choiceId": "cell-1", "say": "And then the kni', candidates)).toEqual(move);
    expect(kind(() => parseDecision('{"choiceId":"cell-9","say":"oh "no""}', candidates))).toBe('illegal');
  });

  it('calls anything that is not {choiceId: string} garbage', () => {
    for (const raw of ['', 'I take the centre!', 'Sure! {"choiceId":"cell-5"} is my move.', '[1]', '{"move":"cell-5"}', '{"choiceId":5}', null, 7, ['cell-5'], 'x'.repeat(5000)]) expect(kind(() => parseDecision(raw, candidates)), String(raw).slice(0, 20)).toBe('garbage');
  });

  it('calls an id that is not a listed candidate illegal', () => {
    expect(kind(() => parseDecision({ choiceId: 'cell-9' }, candidates))).toBe('illegal');
    const many = Array.from({ length: MAX_CANDIDATES + 1 }, (_, i) => ({ id: `m${i}`, label: 'x', score: 0 }));
    // A move the model was never shown is not one it may pick.
    expect(kind(() => parseDecision({ choiceId: `m${MAX_CANDIDATES}` }, many))).toBe('illegal');
  });
});
