// Sessions: who comes first, what a key does, and that it fits every window.
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Color } from '../../../engine/contracts/index.js';
import { BUILTIN_THEMES, contrastRatio, GLYPH_CONTRAST } from '../../../tui/index.js';
import { DEMO_SESSIONS, FAKE_NOW, fakeClock, type FakeSessionSpec } from '../testing/fakes.js';
import { closePagesAfterEach, openPage, type Page } from '../testing/pages.js';
import { duckMinds, NO_SESSIONS, SEEN_AFTER_MS, sessionsLayout } from './sessions.js';

closePagesAfterEach();
afterEach(() => void vi.useRealTimers());

const open = (options: Parameters<typeof openPage>[1] = {}): Page => openPage('sessions', options);
/** The row of the list that names `project`: never the bar's chip on row 0. */
const rowOf = (s: Page, project: string): string => s.lines().slice(1).find((l) => l.includes(`${project} `) && !l.includes('needs you ↗'))?.replace(/[▀▄]/g, ' ') ?? '';
const yOf = (s: Page, project: string): number => s.lines().findIndex((l, y) => y > 0 && l.includes(`${project} `));
const toastsOf = (s: Page): string[] => {
  const out: string[] = [];
  s.services.bus.onNotice((n) => void (n.type === 'toast' && out.push(n.toast.text)));
  return out;
};

const OLD: FakeSessionSpec = { agent: 'claude', id: 's-old', state: 'gone', ago: 90, cwd: '/Users/pip/code/old-project', title: 'Closed the terminal', precision: 'exact' };
const IDLE = DEMO_SESSIONS.find((s) => s.id === 's-notes') ?? DEMO_SESSIONS[4]!;

describe('the list', () => {
  it('has whoever needs you first and chosen; each row is a project and a few words', () => {
    const s = open();
    const rows = ['web-app', 'duck-camera', 'infra', 'api-server', 'notes'].map((p) => yOf(s, p));
    expect(rows.every((y) => y > 0)).toBe(true);
    expect([...rows].sort((a, b) => a - b)).toEqual(rows);
    expect(rowOf(s, 'web-app')).toMatch(/▲ +web-app +needs you/);
    expect(rowOf(s, 'infra')).toMatch(/● +infra +working 31 s/);
    expect(rowOf(s, 'notes')).toMatch(/○ +notes +idle 2 h/);
    // Only what the chosen one needs is said beside the list.
    expect(s.text()).toContain('Allow `npm test`?');
    expect(s.text()).not.toContain('Running terraform plan');
    s.keys('down', 'down');
    expect(s.text()).toContain('Running terraform plan');
    expect(s.text()).not.toContain('Allow `npm test`?');
  });

  it('says it under the list in a small window', () => {
    const s = open({ width: 80, height: 24 });
    const ask = s.find('Allow `npm test`?')!;
    expect(ask.y).toBeGreaterThan(yOf(s, 'notes'));
    expect(ask.y).toBeLessThan(23);
  });

  it('Enter jumps to the chosen one, a click chooses, a click on the chosen one jumps', () => {
    const s = open();
    s.keys('enter', 'down', 'enter');
    expect(s.sent('session.jump').map((c) => c.key)).toEqual(['codex-s-web', 'claude-s-sudocade']);
    s.press('infra');
    expect(s.sent('session.jump')).toHaveLength(2);
    expect(s.text()).toContain('Running terraform plan');
    s.press('infra');
    expect(s.sent('session.jump').at(-1)!.key).toBe('claude-s-infra');
  });

  it('J jumps to whoever needs you most, wherever the choice is', () => {
    const s = open();
    s.keys('down', 'down', 'J');
    expect(s.sent('session.jump').map((c) => c.key)).toEqual(['codex-s-web']);
  });

  it('says that a jump is under way on its row', () => {
    const s = open({ asyncJumps: true });
    s.services.registry.jumpResult = () => ({ ok: true, precision: 'tab', attempts: [] });
    s.ui.key('enter');
    expect(rowOf(s, 'web-app')).toContain('jumping');
  });

  // The choice belongs to a session, not to a row: Enter must never land on another one because the list sorted itself.
  it('keeps the chosen session when another moves ahead of it', () => {
    const s = open();
    expect(s.text()).toContain('Allow `npm test`?');
    s.keys('down');
    s.services.registry.setState('claude-s-api', 'needs-input', { waitingFor: 'Which branch?' });
    s.ui.paint();
    expect(yOf(s, 'api-server')).toBeLessThan(yOf(s, 'duck-camera'));
    s.keys('enter');
    expect(s.sent('session.jump').map((c) => c.key)).toEqual(['claude-s-sudocade']);
  });

  it('follows the registry: a new question shows without a key', () => {
    const s = open();
    s.services.registry.setState('claude-s-infra', 'needs-input', { waitingFor: 'Which region?' });
    expect(rowOf(s, 'infra')).toContain('needs you');
    s.press('infra');
    expect(s.text()).toContain('Which region?');
  });

  it('a finished session that stays chosen for a moment counts as seen, and not before', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const s = open();
    s.keys('down');
    vi.advanceTimersByTime(SEEN_AFTER_MS - 50);
    expect(s.sent('session.seen')).toEqual([]);
    vi.advanceTimersByTime(60);
    expect(s.sent('session.seen')).toEqual([{ type: 'session.seen', key: 'claude-s-sudocade' }]);
  });
});

describe('hiding', () => {
  it('x hides the chosen one and chooses its neighbour; u shows the hidden ones, x brings one back', () => {
    const s = open();
    s.keys('x');
    expect(s.sent('session.hide')).toEqual([{ type: 'session.hide', key: 'codex-s-web' }]);
    expect(rowOf(s, 'web-app')).toBe('');
    // The next one is chosen now.
    s.keys('enter');
    expect(s.sent('session.jump').map((c) => c.key)).toEqual(['claude-s-sudocade']);
    s.keys('u');
    expect(rowOf(s, 'web-app')).toContain('hidden');
    s.press('web-app');
    s.keys('x');
    expect(s.sent('session.unhide')).toEqual([{ type: 'session.unhide', key: 'codex-s-web' }]);
    expect(rowOf(s, 'web-app')).toContain('needs you');
  });

  it('with every session hidden it says so and offers to show them', () => {
    const s = open({ services: { sessions: [IDLE] } });
    s.keys('x');
    expect(s.text()).toContain('1 hidden, nobody else here');
    expect(s.text()).toContain('Show hidden');
    s.keys('u');
    expect(rowOf(s, 'notes')).toContain('hidden');
  });
});

describe('sessions that ended (SE-05, DEC-1)', () => {
  it('are not listed when they were over before you came', () => {
    const s = open({ services: { sessions: [...DEMO_SESSIONS, OLD] } });
    expect(rowOf(s, 'old-project')).toBe('');
    expect(rowOf(s, 'notes')).not.toBe('');
  });

  it('one that ends while you look stays on its row; Enter says so and jumps nowhere', () => {
    const s = open();
    const toasts = toastsOf(s);
    s.keys('down', 'down');
    s.services.registry.setState('claude-s-infra', 'gone');
    s.ui.paint();
    expect(rowOf(s, 'infra')).toContain('ended');
    expect(s.text()).toContain('This session has ended.');
    s.keys('enter');
    expect(s.sent('session.jump')).toEqual([]);
    expect(s.sent('game.pause')).toEqual([]);
    expect(toasts).toEqual(['Claude in infra has ended; there is no window to switch to.']);
    // It cannot be hidden either: it leaves by itself.
    s.keys('x');
    expect(s.sent('session.hide')).toEqual([]);
  });
});

describe('with nobody there', () => {
  it('is one friendly line and a way back: no jump on offer', () => {
    const s = open({ services: { sessions: [OLD] } });
    const text = s.text();
    expect(text).toContain('Nobody is working');
    expect(text).toContain(NO_SESSIONS);
    expect(text).not.toContain('Jump');
    s.keys('enter');
    expect(s.sent('session.jump')).toEqual([]);
    // Someone turns up while you look.
    s.services.registry.setState('claude-s-old', 'idle');
    expect(rowOf(s, 'old-project')).toContain('idle');
    s.keys('enter');
    expect(s.sent('session.jump')).toHaveLength(1);
  });
});

describe('what it costs', () => {
  it('holds "sessions on screen" only while it shows', () => {
    const s = open();
    expect(s.services.registry.visible).toBe(true);
    expect(s.services.registry.holds).toBe(1);
    s.keys('1');
    expect(s.services.registry.visible).toBe(false);
    s.keys('2');
    expect(s.services.registry.holds).toBe(1);
  });

  it('an age turns over by itself, and an empty list keeps no timer for it', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const s = open();
    expect(rowOf(s, 'infra')).toContain('working 31 s');
    s.services.clock.advance(1_000);
    vi.advanceTimersByTime(1_050);
    expect(rowOf(s, 'infra')).toContain('working 32 s');
    s.services.clock.advance(60_000);
    vi.advanceTimersByTime(1_050);
    expect(rowOf(s, 'infra')).toContain('working 1 min');
    s.done();
    const before = vi.getTimerCount();
    open({ services: { sessions: [] } });
    expect(vi.getTimerCount()).toBe(before);
  });
});

describe('the duck', () => {
  it('quacks twice in a cycle while somebody waits, and never when nobody does', () => {
    const poses = (needs: boolean): string[] => Array.from({ length: 24 }, (_, i) => duckMinds(i * 100, needs));
    expect(poses(true).filter((p) => p === 'quack').length).toBeGreaterThan(2);
    expect(poses(true)).toContain('idle');
    expect(poses(false)).not.toContain('quack');
  });
});

const SIZES = [[60, 20], [70, 22], [80, 24], [100, 30], [120, 36], [160, 48], [200, 60]] as const;

describe('every window size', () => {
  const MANY: FakeSessionSpec[] = Array.from({ length: 30 }, (_, i) => ({ agent: i % 2 === 0 ? 'claude' : 'codex', id: `s-${i}`, state: i < 3 ? 'needs-input' : 'working', ago: 60 * i, cwd: `/w/project-${i}-with-a-rather-long-name-that-goes-on`, title: 'A long title that says a great deal about very little and does not end soon at all' }));

  it.each(SIZES)('%i×%i: nothing leaves the window or the list, the chosen row is always on screen', (width, height) => {
    const s = open({ width, height, services: { sessions: MANY } });
    const l = sessionsLayout({ width, height });
    for (const key of ['', 'end', 'home', 'down']) {
      if (key !== '') s.keys(key);
      s.pass(300);
      const lines = s.lines();
      expect(lines).toHaveLength(height);
      // The list keeps clear of the keys, and the state words always fit.
      expect(lines[height - 1]).toContain('Jump');
      const listed = lines.filter((x) => /project-\d+/.test(x.slice(0, 3 + l.listWidth)));
      expect(listed.length, key).toBeGreaterThan(2);
      for (const row of listed) expect([...row].slice(0, 3 + l.listWidth).join('')).toMatch(/needs you|working \d+ (s|min)/);
    }
    if (l.side !== undefined) expect(3 + l.listWidth + l.side).toBeLessThan(width - 2);
  });

  it.each(SIZES)('%i×%i: the empty screen fits too', (width, height) => {
    const s = open({ width, height, services: { sessions: [] } });
    expect(s.text()).toContain(NO_SESSIONS);
  });
});

describe('without colours or pictures', () => {
  it('the chosen row has a mark, and every letter is ASCII at tier 0', () => {
    const s = open({ tier: 0, width: 100, height: 30 });
    const at = (): number => s.lines().findIndex((l) => /^ {2,4}>/.test(l));
    expect(at()).toBe(yOf(s, 'web-app'));
    s.keys('down');
    expect(at()).toBe(yOf(s, 'duck-camera'));
    for (const line of s.lines()) expect(line).toMatch(/^[\x20-\x7e]*$/);
  });
});

describe.each(BUILTIN_THEMES.map((t) => [t.id, t] as const))('in the theme %s', (_, theme) => {
  it.each([2, 13, 19])('every word is readable on the pond at %i h', (hour) => {
    const when = new Date(FAKE_NOW);
    when.setHours(hour, 0, 0, 0);
    for (const size of [{ width: 160, height: 48 }, { width: 80, height: 24 }]) {
      for (const sessions of [DEMO_SESSIONS, []]) {
        const s = open({ ...size, services: { sessions, clock: fakeClock(when.getTime()) } });
        s.ui.setTheme(theme.tokens);
        s.pass(700);
        const faint: string[] = [];
        for (let y = 0; y < size.height; y++) {
          for (let x = 0; x < size.width; x++) {
            const c = s.ui.cell(x, y);
            if (!/[\p{L}\p{N}?]/u.test(c.char)) continue;
            const ratio = contrastRatio(c.fg as Color, c.bg as Color) ?? 0;
            if (ratio < GLYPH_CONTRAST) faint.push(`${c.char} ${ratio.toFixed(2)} at ${x},${y}`);
          }
        }
        expect(faint, `${size.width} ${sessions.length}`).toEqual([]);
        s.done();
      }
    }
  });
});
