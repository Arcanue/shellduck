import { describe, expect, it } from 'vitest';

import type { SessionView } from '../../contracts/index.js';
import { ageTickDelay, ageWords, holdSessionsVisible, nextAgeChange, sessionAsk, stateWords } from './live.js';

const view = (shown: SessionView['shown'], extra: Partial<SessionView['record']> = {}, seen = false): SessionView =>
  ({ key: 'k', shown, seen, hidden: false, record: { v: 1, agent: 'claude', id: 'x', seq: 1, state: shown, since: 0, cwd: '/w', env: {}, source: 'hook', ...extra } }) as SessionView;

describe('what is said about a session', () => {
  it('its state takes at most three words', () => {
    const now = 4 * 60_000 + 5_000;
    expect(stateWords(view('needs-permission'), now)).toBe('needs you');
    expect(stateWords(view('needs-input'), now)).toBe('needs you');
    expect(stateWords(view('working'), now)).toBe('working 4 min');
    expect(stateWords(view('idle'), 3 * 3_600_000)).toBe('idle 3 h');
    expect(stateWords(view('done'), now)).toBe('done');
    expect(stateWords(view('error'), now)).toBe('stopped');
    expect(stateWords(view('gone'), now)).toBe('ended');
  });

  it('its one line is what it asks, why it stopped, or what it is on', () => {
    expect(sessionAsk(view('needs-permission', { waitingFor: 'Allow Bash?', title: 'Fix it' }))).toBe('Allow Bash?');
    expect(sessionAsk(view('needs-permission'))).toBe('Waits for your permission.');
    expect(sessionAsk(view('needs-input'))).toBe('Waits for your answer.');
    expect(sessionAsk(view('working', { title: 'Fix it' }))).toBe('Fix it');
    expect(sessionAsk(view('error', { title: 'Fix it' }))).toBe('Fix it');
    expect(sessionAsk(view('gone', { title: 'Fix it' }))).toBe('This session has ended.');
    for (const shown of ['working', 'done', 'idle', 'error'] as const) expect(sessionAsk(view(shown))).not.toBe('');
  });

  it('an age is a number and a word', () => {
    expect([0, 59_999, 60_000, 59 * 60_000, 3_600_000, 47 * 3_600_000, 48 * 3_600_000, -5].map(ageWords)).toEqual(['0 s', '59 s', '1 min', '59 min', '1 h', '47 h', '2 days', '0 s']);
  });
});

describe('ages on screen (SE-09)', () => {
  it('tick only while they are shown, and only when a label turns over', () => {
    expect(ageTickDelay([])).toBeUndefined();
    expect(nextAgeChange(12_300)).toBe(700);
    expect(nextAgeChange(59_999)).toBe(1);
    expect(nextAgeChange(60_000)).toBe(60_000);
    expect(nextAgeChange(4 * 60_000 + 10_000)).toBe(50_000);
    expect(nextAgeChange(2 * 3_600_000 + 1_000)).toBe(3_600_000 - 1_000);
    expect(nextAgeChange(3 * 86_400_000)).toBe(86_400_000);
    expect(ageTickDelay([7_200_000, 12_300, 240_000])).toBe(700);
    // The play sidebar ticks coarsely.
    expect(ageTickDelay([12_300], 15_000)).toBe(15_000);
  });
});

describe('sessions on screen (SE-04, DEC-11)', () => {
  it("holds visibility with the registry's counted hold when it has one, else toggles it", () => {
    const holds: string[] = [];
    const counted = { holdVisible: () => (holds.push('hold'), () => void holds.push('release')), setVisible: (v: boolean) => void holds.push(`set ${v}`) };
    const release = holdSessionsVisible(counted as never);
    release();
    expect(holds).toEqual(['hold', 'release']);
    const plain = { setVisible: (v: boolean) => void holds.push(`set ${v}`) };
    const r2 = holdSessionsVisible(plain as never);
    r2();
    r2();
    expect(holds.slice(2)).toEqual(['set true', 'set false']);
  });
});
