import { describe, expect, it } from 'vitest';

import { agentLabel, fit, groupDigits, longAge, stateToken } from './format.js';

describe('format', () => {
  it('writes ages in words', () => {
    expect([0, 12_000, 240_000, 7_200_000, 3 * 86_400_000].map(longAge)).toEqual(['just now', '12s ago', '4 min ago', '2 h ago', '3 days ago']);
  });

  it('names agents and state colours', () => {
    expect(agentLabel('claude')).toBe('Claude');
    expect(agentLabel('codex')).toBe('Codex');
    expect(agentLabel('org.example.gemini')).toBe('Gemini');
    expect(stateToken('needs-input')).toBe('session.needsYou');
    expect(stateToken('gone')).toBe('session.idle');
  });

  it('groups digits and fits text to a width', () => {
    expect(groupDigits(12400)).toBe('12 400');
    expect(groupDigits(412)).toBe('412');
    expect(fit('abc', 5)).toBe('abc  ');
    expect(fit('abcdef', 4)).toBe('abc…');
  });
});
