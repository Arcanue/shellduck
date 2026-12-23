import { describe, expect, it } from 'vitest';
import { DEFAULT_RAISE_TEXT, makeRaiseRequest, parseRaiseRequest, RAISE_REQUEST_TTL_MS, raiseRequestFileName } from './raise.js';

describe('raise requests', () => {
  it('names the file after the session and refuses unsafe ids', () => {
    expect(raiseRequestFileName('claude', 'c-1')).toBe('claude-c-1.json');
    expect(raiseRequestFileName('claude', '../x')).toBeUndefined();
    expect(raiseRequestFileName('Bad Agent', 'x')).toBeUndefined();
  });

  it('round-trips a request and cleans its text', () => {
    const req = makeRaiseRequest('claude', 'c-1', 1_000, 'AB-12', 'needs \u001b[2Jyou');
    expect(req).toEqual({ v: 1, agent: 'claude', id: 'c-1', at: 1_000, nonce: 'ab12', text: 'needs  [2Jyou' });
    expect(parseRaiseRequest(JSON.parse(JSON.stringify(req)), 2_000, { agent: 'claude', id: 'c-1' })).toEqual(req);
    expect(makeRaiseRequest('claude', 'c-1', 0, 'n').text).toBe(DEFAULT_RAISE_TEXT);
  });

  it('ignores expired, future, foreign and malformed requests', () => {
    const req = makeRaiseRequest('claude', 'c-1', 10_000, 'n1');
    expect(parseRaiseRequest(req, 10_000 + RAISE_REQUEST_TTL_MS + 1)).toBeUndefined();
    expect(parseRaiseRequest(req, 10_000 - 120_000)).toBeUndefined();
    expect(parseRaiseRequest(req, 10_000, { agent: 'claude', id: 'c-2' })).toBeUndefined();
    expect(parseRaiseRequest({ ...req, v: 2 }, 10_000)).toBeUndefined();
    expect(parseRaiseRequest({ ...req, nonce: 'BAD!' }, 10_000)).toBeUndefined();
    expect(parseRaiseRequest('nope', 10_000)).toBeUndefined();
    expect(parseRaiseRequest({ ...req, text: 42 }, 10_000)?.text).toBe(DEFAULT_RAISE_TEXT);
  });
});
